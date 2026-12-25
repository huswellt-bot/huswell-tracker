-- Connects Production, Finance and Commissions, and removes the Finance dead ends:
-- 1. Finance knows a project is finished from its Production job.
-- 2. Commissions read client payments from Finance Cash In, without waiting for
--    Production, and say why a share is not paid yet.
-- 3. Money going out can be saved without a receipt; the receipt is added later.
-- 4. The GM can reject any pending entry; the person who sent it can cancel it.
-- Existing amounts and balances are not changed. Functions that already existed
-- keep their current definition except for these points.

begin;

create or replace function private.finance_revised_project_completed(p_project_fund_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.project_funds fund
    where fund.id = p_project_fund_id
      and (
        fund.status = 'closed'
        or (
          exists (
            select 1
            from public.production_jobs job
            where job.organization_id = fund.organization_id
              and (job.quotation_id = fund.quotation_id or job.id = fund.production_job_id)
              and (
                job.status::text in ('completed', 'delivered')
                or job.completed_at is not null
                or job.delivered_at is not null
              )
          )
          -- A project with another job still running is not finished.
          and not exists (
            select 1
            from public.production_jobs job
            where job.organization_id = fund.organization_id
              and (job.quotation_id = fund.quotation_id or job.id = fund.production_job_id)
              and job.production_archived_at is null
              and job.status::text not in ('completed', 'delivered')
              and job.completed_at is null
              and job.delivered_at is null
          )
        )
        or exists (
          select 1
          from public.project_schedules schedule
          where schedule.id = fund.project_schedule_id
            and schedule.completed_at is not null
        )
      )
  );
$$;

create or replace function public.commission_summary_rows_v3(
  p_organization_id uuid
)
returns table (
  id uuid,
  organization_id uuid,
  quotation_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  grand_total numeric,
  client_payment_status text,
  client_paid_amount numeric,
  client_pending_payment_amount numeric,
  client_remaining_balance numeric,
  status text,
  created_at timestamptz,
  updated_at timestamptz,
  my_commission_type text,
  my_commission_amount numeric,
  my_officer_name text,
  allocations jsonb
)
language sql
stable
security definer
set search_path = public, private
as $$
with access as (
  select private.has_text_role(
    p_organization_id,
    array['super_admin', 'owner', 'admin', 'accountant']
  ) as can_view_all
),
project_ledger as (
  select
    fund.quotation_id,
    round(coalesce(sum(case when entry.direction = 'in' then entry.amount else -entry.amount end)
      filter (where entry.entry_type = 'project_cash_in'), 0), 2) as client_paid,
    round(coalesce(sum(case when entry.direction = 'in' then entry.amount else -entry.amount end), 0), 2) as balance
  from public.project_funds fund
  join public.finance_revised_ledger_entries entry
    on entry.project_fund_id = fund.id
    and entry.organization_id = fund.organization_id
    and entry.ledger_type = 'project'
  where fund.organization_id = p_organization_id
  group by fund.quotation_id
),
pending_collections as (
  select fund.quotation_id, round(sum(entry.amount), 2) as amount
  from public.finance_revised_transactions entry
  join public.project_funds fund on fund.id = entry.project_fund_id
  where entry.organization_id = p_organization_id
    and entry.transaction_kind = 'project_cash_in'
    and entry.status = 'pending'
  group by fund.quotation_id
)
select
  summary.id,
  summary.organization_id,
  summary.quotation_id,
  summary.quotation_no,
  summary.project_name,
  summary.client_name,
  money.total,
  case
    when money.total > 0 and money.paid + 0.001 >= money.total then 'fully_paid'
    when money.paid > 0 then 'partially_paid'
    when money.pending > 0 then 'pending_review'
    else 'unpaid'
  end,
  money.paid,
  money.pending,
  round(greatest(money.total - money.paid, 0), 2),
  summary.status,
  summary.created_at,
  summary.updated_at,
  visible.my_type,
  coalesce(visible.my_amount, 0),
  visible.my_name,
  visible.allocation_rows
from public.commission_summaries summary
cross join access
left join public.quotations quotation
  on quotation.id = summary.quotation_id
  and quotation.organization_id = summary.organization_id
left join project_ledger ledger on ledger.quotation_id = summary.quotation_id
left join pending_collections collection on collection.quotation_id = summary.quotation_id
cross join lateral (
  select
    coalesce(quotation.total_amount, summary.grand_total, 0) as total,
    coalesce(ledger.client_paid, 0) as paid,
    coalesce(collection.amount, 0) as pending,
    coalesce(ledger.balance, 0) as balance
) money
join lateral (
  select
    jsonb_agg(
      jsonb_build_object(
        'id', allocation.id,
        'commission_summary_id', allocation.commission_summary_id,
        'quotation_id', allocation.quotation_id,
        'recipient_user_id', allocation.recipient_user_id,
        'recipient_name', coalesce(profile.full_name, 'Sales & Pricing Officer'),
        'allocation_role', allocation.allocation_role,
        'share_rate', allocation.share_rate,
        'amount', allocation.amount,
        'status', allocation.status,
        'eligible_at', allocation.eligible_at,
        'paid_at', allocation.paid_at,
        'paid_by', allocation.paid_by,
        -- Same rules as list_finance_revised_commission_payables.
        'payout_state', case
          when allocation.status <> 'not_yet_paid' then allocation.status
          when payout.status = 'revision_requested' then 'needs_correction'
          when payout.status is not null then 'pending_approval'
          when money.paid + 0.001 < money.total then 'waiting_client'
          when money.balance + 0.001 < allocation.amount then 'insufficient_balance'
          else 'ready'
        end
      ) order by allocation.allocation_role
    ) as allocation_rows,
    round(coalesce(sum(allocation.amount) filter (
      where allocation.recipient_user_id = (select auth.uid())
    ), 0), 2) as my_amount,
    string_agg(
      case allocation.allocation_role
        when 'originating_se' then 'S.E. Origin'
        when 'costing_se' then 'Co-Worker'
        when 'self_handled_se' then 'Self-handled'
        else allocation.allocation_role
      end,
      ', ' order by allocation.allocation_role
    ) filter (where allocation.recipient_user_id = (select auth.uid())) as my_type,
    max(profile.full_name) filter (where allocation.recipient_user_id = (select auth.uid())) as my_name
  from public.commission_summary_allocations allocation
  left join public.profiles profile on profile.id = allocation.recipient_user_id
  left join lateral (
    select entry.status
    from public.finance_revised_transactions entry
    where entry.organization_id = allocation.organization_id
      and entry.commission_allocation_id = allocation.id
      and entry.status not in ('rejected', 'voided')
    order by entry.created_at desc, entry.id desc
    limit 1
  ) payout on true
  where allocation.commission_summary_id = summary.id
    and (
      access.can_view_all
      or allocation.recipient_user_id = (select auth.uid())
    )
) visible on visible.allocation_rows is not null
where summary.organization_id = p_organization_id
order by summary.created_at desc, summary.quotation_no asc;
$$;

revoke all on function public.commission_summary_rows_v3(uuid) from public, anon;
grant execute on function public.commission_summary_rows_v3(uuid) to authenticated;

-- A cancelled entry keeps the "rejected" status that every money rule already
-- ignores; this column is what tells the two apart.
alter table public.finance_revised_transactions
  add column if not exists cancelled_at timestamptz;

create or replace view public.finance_revised_transaction_feed
with (security_invoker = true)
as
 SELECT txn.id,
    txn.organization_id,
    txn.transaction_kind,
    txn.project_fund_id,
    txn.working_fund_request_id,
    txn.daily_fund_request_id,
    txn.commission_allocation_id,
    txn.reversal_of_transaction_id,
    txn.amount,
    txn.transaction_date,
    txn.period_label,
    COALESCE(txn.category, finance_category.name) AS category,
    txn.reference_number,
    txn.note,
    txn.status,
    txn.submitted_by,
    txn.submitted_at,
    txn.approved_by,
    txn.approved_at,
    txn.decision_note,
    txn.created_at,
    txn.updated_at,
    fund.project_name,
    fund.client_name,
    quotation.quotation_no,
    request.purpose AS working_fund_purpose,
    allocation.recipient_user_id AS commission_recipient_user_id,
    COALESCE(profile.full_name, 'Sales & Pricing Officer'::text) AS commission_recipient_name,
    allocation.allocation_role AS commission_allocation_role,
    allocation.share_rate AS commission_share_rate,
    COALESCE(submitted_profile.full_name, (txn.submitted_by)::text) AS submitted_by_name,
    COALESCE(approved_profile.full_name, (txn.approved_by)::text) AS approved_by_name,
    txn.category_id,
    txn.reviewed_by,
    txn.reviewed_at,
    txn.revision_of_transaction_id,
    COALESCE(reviewed_profile.full_name, (txn.reviewed_by)::text) AS reviewed_by_name,
    txn.receipt_storage_path,
    txn.receipt_file_name,
    txn.receipt_content_type,
    txn.receipt_file_size,
    txn.source_production_cash_advance_id,
    txn.cancelled_at
   FROM (((((((((finance_revised_transactions txn
     LEFT JOIN project_funds fund ON ((fund.id = txn.project_fund_id)))
     LEFT JOIN quotations quotation ON ((quotation.id = fund.quotation_id)))
     LEFT JOIN finance_working_fund_requests request ON ((request.id = txn.working_fund_request_id)))
     LEFT JOIN finance_categories finance_category ON (((finance_category.id = txn.category_id) AND (finance_category.organization_id = txn.organization_id))))
     LEFT JOIN commission_summary_allocations allocation ON (((allocation.id = txn.commission_allocation_id) AND (allocation.organization_id = txn.organization_id))))
     LEFT JOIN profiles profile ON ((profile.id = allocation.recipient_user_id)))
     LEFT JOIN profiles submitted_profile ON ((submitted_profile.id = txn.submitted_by)))
     LEFT JOIN profiles approved_profile ON ((approved_profile.id = txn.approved_by)))
     LEFT JOIN profiles reviewed_profile ON ((reviewed_profile.id = txn.reviewed_by)));

create or replace function private.finance_revised_check_outgoing_receipt(
  p_organization_id uuid,
  p_receipt_storage_path text,
  p_receipt_file_name text,
  p_receipt_content_type text,
  p_receipt_file_size bigint,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if p_receipt_storage_path is null
    and p_receipt_file_name is null
    and p_receipt_content_type is null
    and p_receipt_file_size is null then
    if nullif(btrim(coalesce(p_note, '')), '') is null then
      raise exception 'Add a note saying why there is no receipt yet';
    end if;
    return;
  end if;
  perform private.finance_revised_validate_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size
  );
end;
$$;

revoke all on function private.finance_revised_check_outgoing_receipt(uuid, text, text, text, bigint, text)
from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_finance_revised_cash_out_with_receipt(p_organization_id uuid, p_project_fund_id uuid DEFAULT NULL::uuid, p_amount numeric DEFAULT NULL::numeric, p_category_id uuid DEFAULT NULL::uuid, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_receipt_storage_path text DEFAULT NULL::text, p_receipt_file_name text DEFAULT NULL::text, p_receipt_content_type text DEFAULT NULL::text, p_receipt_file_size bigint DEFAULT NULL::bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_id uuid;
  v_kind text;
  v_status text;
  v_balance numeric;
  v_category public.finance_categories%rowtype;
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can record Cash Out';
  end if;

  perform private.finance_revised_check_outgoing_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size,
    p_note
  );

  if p_amount is null or p_amount <= 0 then
    raise exception 'Cash Out amount must be greater than zero';
  end if;

  select *
  into v_category
  from public.finance_categories category
  where category.id = p_category_id
    and category.organization_id = p_organization_id
    and category.direction = 'expense'
    and category.is_active
  for share;

  if not found then
    raise exception 'Choose an active Cash Out category';
  end if;

  if p_project_fund_id is null then
    v_kind := 'operating_cash_out';
    v_balance := private.finance_revised_balance(p_organization_id, 'daily');
    if v_balance < round(p_amount, 2) then
      raise exception 'Daily Fund balance is not enough for this non-project Cash Out';
    end if;
  else
    v_kind := 'project_cash_out';
    select status
    into v_status
    from public.project_funds
    where id = p_project_fund_id
      and organization_id = p_organization_id;

    if not found or v_status not in ('open', 'on_hold') then
      raise exception 'Choose an open project for project Cash Out';
    end if;

    v_balance := private.finance_revised_balance(
      p_organization_id,
      'project',
      p_project_fund_id
    );
    if v_balance < round(p_amount, 2) then
      raise exception 'Project balance is not enough. Request Working Funds for this project first';
    end if;
  end if;

  insert into public.finance_revised_transactions (
    organization_id,
    transaction_kind,
    project_fund_id,
    daily_fund_request_id,
    category_id,
    amount,
    transaction_date,
    category,
    reference_number,
    note,
    receipt_storage_path,
    receipt_file_name,
    receipt_content_type,
    receipt_file_size,
    submitted_by
  )
  values (
    p_organization_id,
    v_kind,
    p_project_fund_id,
    null,
    v_category.id,
    round(p_amount, 2),
    coalesce(p_transaction_date, current_date),
    v_category.name,
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    nullif(btrim(coalesce(p_note, '')), ''),
    p_receipt_storage_path,
    nullif(btrim(p_receipt_file_name), ''),
    p_receipt_content_type,
    p_receipt_file_size,
    (select auth.uid())
  )
  returning id into v_id;

  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_finance_revised_commission_payout_with_receipt(p_organization_id uuid, p_commission_allocation_id uuid, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_receipt_storage_path text DEFAULT NULL::text, p_receipt_file_name text DEFAULT NULL::text, p_receipt_content_type text DEFAULT NULL::text, p_receipt_file_size bigint DEFAULT NULL::bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_id uuid;
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can submit commission payouts';
  end if;

  perform private.finance_revised_check_outgoing_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size,
    p_note
  );

  v_id := public.create_finance_revised_commission_payout_accountant_legacy(
    p_organization_id,
    p_commission_allocation_id,
    p_transaction_date,
    p_reference_number,
    p_note
  );

  update public.finance_revised_transactions
  set receipt_storage_path = p_receipt_storage_path,
      receipt_file_name = nullif(btrim(p_receipt_file_name), ''),
      receipt_content_type = p_receipt_content_type,
      receipt_file_size = p_receipt_file_size,
      updated_at = now()
  where id = v_id
    and organization_id = p_organization_id;

  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cashout_production_box_maker_payments(p_organization_id uuid, p_request_ids uuid[], p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_receipt_storage_path text DEFAULT NULL::text, p_receipt_file_name text DEFAULT NULL::text, p_receipt_content_type text DEFAULT NULL::text, p_receipt_file_size bigint DEFAULT NULL::bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_request_ids uuid[];
  v_assignment_ids uuid[];
  v_batch_id uuid;
  v_job_id uuid;
  v_request public.production_cash_advance_requests%rowtype;
  v_assignment public.production_box_maker_assignments%rowtype;
  v_box public.production_box_maker_boxes%rowtype;
  v_transaction_id uuid;
  v_amount numeric(14,2);
  v_total numeric(14,2) := 0;
  v_count integer := 0;
  v_daily_balance numeric(14,2);
  v_reference text := nullif(btrim(coalesce(p_reference_number, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_actor is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can cash out Box Maker payments';
  end if;
  if p_request_ids is null or cardinality(p_request_ids) = 0 then
    raise exception 'Select at least one approved Box Maker payment';
  end if;
  if v_reference is null and v_note is null then
    raise exception 'Enter a reference or note for this Box Maker cashout';
  end if;
  if v_reference is not null and length(v_reference) > 160 then
    raise exception 'The Box Maker cashout reference cannot exceed 160 characters';
  end if;
  if v_note is not null and length(v_note) > 2000 then
    raise exception 'The Box Maker cashout note cannot exceed 2000 characters';
  end if;
  perform private.finance_revised_check_outgoing_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size,
    p_note
  );

  select array_agg(distinct request_id order by request_id)
  into v_request_ids
  from unnest(p_request_ids) request_id;

  select array_agg(distinct request.assignment_id order by request.assignment_id)
  into v_assignment_ids
  from public.production_cash_advance_requests request
  where request.organization_id = p_organization_id
    and request.id = any(v_request_ids);

  for v_assignment in
    select assignment.*
    from public.production_box_maker_assignments assignment
    where assignment.organization_id = p_organization_id
      and assignment.id = any(v_assignment_ids)
    order by assignment.id
    for update
  loop
    null;
  end loop;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  for v_request in
    select request.*
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    order by request.assignment_id, request.id
    for update
  loop
    v_count := v_count + 1;
    if v_request.project_fund_id is not null
      or v_request.status <> 'approved'
      or v_request.cashout_status <> 'awaiting_cashout'
      or v_request.daily_fund_transaction_id is not null then
      raise exception 'Every selected payment must be approved and awaiting Finance cashout';
    end if;
    if v_job_id is null then
      v_job_id := v_request.production_job_id;
    elsif v_job_id <> v_request.production_job_id then
      raise exception 'Select Box Maker payments from one project at a time';
    end if;
    if v_request.payment_form_id is null then
      raise exception 'Legacy Box Maker requests must be replaced by a submitted payment form';
    end if;
    if exists (
      select 1
      from public.production_payment_forms form
      where form.id = v_request.payment_form_id
        and (
          form.status <> 'awaiting_finance'
          or form.pdf_storage_path is null
        )
    ) then
      raise exception 'Every selected payment form must be ready for Finance cashout';
    end if;
    if exists (
      select 1
      from public.production_cash_advance_requests sibling
      where sibling.payment_form_id = v_request.payment_form_id
        and sibling.status = 'approved'
        and sibling.cashout_status = 'awaiting_cashout'
        and not sibling.id = any(v_request_ids)
    ) then
      raise exception 'Select the complete payment form. Finance cannot cash out only part of a submitted form';
    end if;
    v_amount := round(coalesce(v_request.approved_amount, v_request.requested_amount), 2);

    if v_request.box_id is not null then
      select box.*
      into v_box
      from public.production_box_maker_boxes box
      where box.id = v_request.box_id
        and box.organization_id = p_organization_id
        and box.production_job_id = v_request.production_job_id
        and box.assignment_id = v_request.assignment_id
      for update;
      if not found then
        raise exception 'A selected box payment no longer matches its Box Maker assignment';
      end if;
      if v_amount > greatest(round(
        v_box.total_labor_cost - coalesce((
          select sum(coalesce(previous.approved_amount, previous.requested_amount))
          from public.production_cash_advance_requests previous
          where previous.box_id = v_box.id
            and previous.status = 'approved'
            and previous.cashout_status = 'paid'
        ), 0), 2), 0) + 0.001 then
        raise exception 'A selected payment exceeds the box remaining amount';
      end if;
    end if;

    v_total := v_total + v_amount;
  end loop;

  if v_count <> cardinality(v_request_ids) then
    raise exception 'One or more selected Box Maker payments were not found';
  end if;

  for v_assignment in
    select assignment.*
    from public.production_box_maker_assignments assignment
    where assignment.organization_id = p_organization_id
      and assignment.id = any(v_assignment_ids)
    order by assignment.id
    for update
  loop
    if v_assignment.cash_advance + coalesce((
      select sum(round(coalesce(request.approved_amount, request.requested_amount), 2))
      from public.production_cash_advance_requests request
      where request.organization_id = p_organization_id
        and request.id = any(v_request_ids)
        and request.assignment_id = v_assignment.id
    ), 0) > v_assignment.labor_cost + 0.001 then
      raise exception 'A selected payment exceeds the Box Maker balance';
    end if;
  end loop;

  if not exists (
    select 1
    from public.production_jobs job
    where job.id = v_job_id
      and job.organization_id = p_organization_id
  ) then
    raise exception 'The Production project could not be found';
  end if;

  v_daily_balance := round(coalesce(private.finance_revised_balance(p_organization_id, 'daily'), 0), 2);
  if v_daily_balance + 0.001 < v_total then
    raise exception 'Daily Fund balance is not enough for the selected Box Maker payments';
  end if;

  insert into public.production_box_maker_cashout_batches (
    organization_id, production_job_id, transaction_date,
    reference_number, note,
    receipt_storage_path, receipt_file_name, receipt_content_type, receipt_file_size,
    created_by
  )
  values (
    p_organization_id, v_job_id, (now() at time zone 'Asia/Manila')::date,
    v_reference, v_note,
    p_receipt_storage_path, btrim(p_receipt_file_name), p_receipt_content_type, p_receipt_file_size,
    v_actor
  )
  returning id into v_batch_id;

  for v_request in
    select request.*
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    order by request.assignment_id, request.id
  loop
    v_amount := round(coalesce(v_request.approved_amount, v_request.requested_amount), 2);

    insert into public.finance_revised_transactions (
      organization_id, transaction_kind, amount, transaction_date,
      category, reference_number, note,
      source_production_cash_advance_id,
      receipt_storage_path, receipt_file_name, receipt_content_type, receipt_file_size,
      submitted_by
    )
    values (
      p_organization_id, 'operating_cash_out', v_amount,
      (now() at time zone 'Asia/Manila')::date,
      'Box Maker Payment', v_reference,
      coalesce(v_note, v_request.request_note),
      v_request.id,
      p_receipt_storage_path, btrim(p_receipt_file_name), p_receipt_content_type, p_receipt_file_size,
      v_actor
    )
    returning id into v_transaction_id;

    perform private.post_finance_revised_transaction_pool_v2(
      v_transaction_id,
      v_actor,
      'Finance cashout for approved Box Maker payment'
    );

    update public.production_cash_advance_requests request
    set cashout_status = 'paid',
        cashout_completed_at = now(),
        cashout_completed_by = v_actor,
        cashout_batch_id = v_batch_id,
        daily_fund_transaction_id = v_transaction_id,
        updated_at = now()
    where request.id = v_request.id;
  end loop;

  update public.production_box_maker_assignments assignment
  set cash_advance = round(assignment.cash_advance + selected_totals.amount, 2),
      updated_by = v_actor,
      updated_at = now()
  from (
    select request.assignment_id,
      sum(round(coalesce(request.approved_amount, request.requested_amount), 2)) as amount
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    group by request.assignment_id
  ) selected_totals
  where assignment.id = selected_totals.assignment_id
    and assignment.organization_id = p_organization_id;

  update public.production_payment_forms form
  set status = 'paid',
      paid_by = v_actor,
      paid_at = now(),
      cashout_batch_id = v_batch_id,
      updated_at = now()
  where form.id in (
    select distinct request.payment_form_id
    from public.production_cash_advance_requests request
    where request.id = any(v_request_ids)
      and request.payment_form_id is not null
  )
    and not exists (
      select 1
      from public.production_cash_advance_requests request
      where request.payment_form_id = form.id
        and request.status = 'approved'
        and request.cashout_status = 'awaiting_cashout'
    );

  return v_batch_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.resubmit_finance_revised_transaction_with_receipt(p_original_transaction_id uuid, p_project_fund_id uuid, p_amount numeric, p_category_id uuid, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text, p_receipt_storage_path text DEFAULT NULL::text, p_receipt_file_name text DEFAULT NULL::text, p_receipt_content_type text DEFAULT NULL::text, p_receipt_file_size bigint DEFAULT NULL::bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_original public.finance_revised_transactions%rowtype;
  v_category public.finance_categories%rowtype;
  v_actor uuid := (select auth.uid());
  v_id uuid;
  v_balance numeric;
begin
  select *
  into v_original
  from public.finance_revised_transactions transaction
  where transaction.id = p_original_transaction_id
  for update;

  if not found then
    raise exception 'Original Finance transaction not found';
  end if;
  if v_actor is null
    or not private.finance_revised_is_accountant(v_original.organization_id) then
    raise exception 'Only Accounting & Finance can resubmit Finance transactions';
  end if;
  if v_original.status <> 'revision_requested' then
    raise exception 'Only a transaction marked for revision can be resubmitted';
  end if;
  if v_original.transaction_kind not in ('project_cash_in', 'project_cash_out', 'operating_cash_out', 'commission_payout') then
    raise exception 'Only Cash In and Cash Out transactions can be resubmitted';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Finance transaction amount must be greater than zero';
  end if;

  if v_original.transaction_kind = 'project_cash_in' then
    perform private.finance_revised_validate_receipt(
      v_original.organization_id,
      p_receipt_storage_path,
      p_receipt_file_name,
      p_receipt_content_type,
      p_receipt_file_size
    );
  elsif p_receipt_storage_path is null and v_original.receipt_storage_path is not null then
    -- No new image: the correction keeps the receipt already on file.
    p_receipt_storage_path := v_original.receipt_storage_path;
    p_receipt_file_name := v_original.receipt_file_name;
    p_receipt_content_type := v_original.receipt_content_type;
    p_receipt_file_size := v_original.receipt_file_size;
  else
    perform private.finance_revised_check_outgoing_receipt(
      v_original.organization_id,
      p_receipt_storage_path,
      p_receipt_file_name,
      p_receipt_content_type,
      p_receipt_file_size,
      p_note
    );
  end if;

  if exists (
    select 1
    from public.finance_revised_transactions replacement
    where replacement.revision_of_transaction_id = v_original.id
      and replacement.status not in ('rejected', 'voided')
  ) then
    raise exception 'This Finance transaction already has an active correction';
  end if;

  if v_original.transaction_kind = 'operating_cash_out' then
    if p_project_fund_id is not null then
      raise exception 'A corrected non-project Cash Out cannot select a project';
    end if;

    select *
    into v_category
    from public.finance_categories category
    where category.id = p_category_id
      and category.organization_id = v_original.organization_id
      and category.direction = 'expense'
      and category.is_active
    for share;

    if not found then
      raise exception 'Choose an active Cash Out category for the correction';
    end if;

    v_balance := private.finance_revised_balance(v_original.organization_id, 'daily');
    if v_balance < round(p_amount, 2) then
      raise exception 'Daily Fund balance is not enough for the corrected Cash Out';
    end if;

    insert into public.finance_revised_transactions (
      organization_id,
      transaction_kind,
      project_fund_id,
      daily_fund_request_id,
      category_id,
      amount,
      transaction_date,
      category,
      reference_number,
      note,
      receipt_storage_path,
      receipt_file_name,
      receipt_content_type,
      receipt_file_size,
      submitted_by,
      revision_of_transaction_id
    )
    values (
      v_original.organization_id,
      'operating_cash_out',
      null,
      null,
      v_category.id,
      round(p_amount, 2),
      coalesce(p_transaction_date, current_date),
      v_category.name,
      nullif(btrim(coalesce(p_reference_number, '')), ''),
      nullif(btrim(coalesce(p_note, '')), ''),
      p_receipt_storage_path,
      nullif(btrim(p_receipt_file_name), ''),
      p_receipt_content_type,
      p_receipt_file_size,
      v_actor,
      v_original.id
    )
    returning id into v_id;
  else
    v_id := public.resubmit_finance_revised_transaction_accountant_legacy(
      p_original_transaction_id,
      p_project_fund_id,
      p_amount,
      p_category_id,
      p_transaction_date,
      p_reference_number,
      p_note,
      null
    );

    update public.finance_revised_transactions
    set receipt_storage_path = p_receipt_storage_path,
        receipt_file_name = nullif(btrim(p_receipt_file_name), ''),
        receipt_content_type = p_receipt_content_type,
        receipt_file_size = p_receipt_file_size,
        updated_at = now()
    where id = v_id
      and organization_id = v_original.organization_id;
  end if;

  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_finance_revised_transaction(p_transaction_id uuid, p_decision text, p_decision_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_transaction public.finance_revised_transactions%rowtype;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
  v_actor uuid := (select auth.uid());
  v_note text := nullif(btrim(coalesce(p_decision_note, '')), '');
begin
  select *
  into v_transaction
  from public.finance_revised_transactions
  where id = p_transaction_id
  for update;

  if not found then
    raise exception 'Finance transaction not found';
  end if;
  if v_actor is null
    or not private.finance_revised_is_gm(v_transaction.organization_id) then
    raise exception 'Only the GM can approve Finance transactions';
  end if;
  if v_transaction.status <> 'pending' then
    raise exception 'Only pending Finance transactions can be reviewed';
  end if;
  if v_decision not in ('approved', 'revision_requested', 'rejected') then
    raise exception 'Use approve, request revision, or reject for Finance transactions';
  end if;

  if v_decision = 'revision_requested' then
    if v_transaction.transaction_kind not in ('project_cash_in', 'project_cash_out', 'operating_cash_out', 'commission_payout') then
      raise exception 'Only Cash In and Cash Out transactions can request revision';
    end if;
    if v_note is null then
      raise exception 'A revision note is required';
    end if;

    update public.finance_revised_transactions
    set status = 'revision_requested',
        reviewed_by = v_actor,
        reviewed_at = now(),
        decision_note = v_note,
        updated_at = now()
    where id = v_transaction.id;
  elsif v_decision = 'rejected' then
    if v_note is null then
      raise exception 'A reason is required when rejecting an entry';
    end if;

    -- A rejection is final, so the returned entries it corrected close with it.
    with recursive corrected as (
      select v_transaction.revision_of_transaction_id as id
      union
      select earlier.revision_of_transaction_id
      from public.finance_revised_transactions earlier
      join corrected on corrected.id = earlier.id
    )
    update public.finance_revised_transactions entry
    set status = 'rejected', updated_at = now()
    where entry.status = 'revision_requested'
      and entry.id in (select corrected.id from corrected);

    update public.finance_revised_transactions
    set status = 'rejected',
        reviewed_by = v_actor,
        reviewed_at = now(),
        decision_note = v_note,
        updated_at = now()
    where id = v_transaction.id;
  else
    perform private.post_finance_revised_transaction_pool_v2(
      v_transaction.id,
      v_actor,
      v_note
    );

    update public.finance_revised_transactions
    set reviewed_by = v_actor,
        reviewed_at = now(),
        updated_at = now()
    where id = v_transaction.id;
  end if;

  return v_transaction.id;
end;
$function$;

-- Adds a receipt later. Before approval it can also replace the one on file.
create or replace function public.add_finance_revised_receipt(
  p_transaction_id uuid,
  p_receipt_storage_path text,
  p_receipt_file_name text,
  p_receipt_content_type text,
  p_receipt_file_size bigint
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_transaction public.finance_revised_transactions%rowtype;
  v_batch_id uuid;
begin
  select * into v_transaction
  from public.finance_revised_transactions
  where id = p_transaction_id
  for update;

  if (select auth.uid()) is null
    or not found
    or not private.finance_revised_is_accountant(v_transaction.organization_id) then
    raise exception 'Only Accounting & Finance can add a receipt';
  end if;
  if v_transaction.transaction_kind not in ('project_cash_in', 'project_cash_out', 'operating_cash_out', 'commission_payout') then
    raise exception 'This entry does not use a receipt';
  end if;
  if v_transaction.status not in ('pending', 'approved') then
    raise exception 'A receipt can only be added to a pending or approved entry';
  end if;
  if v_transaction.status = 'approved' and v_transaction.receipt_storage_path is not null then
    raise exception 'The receipt can no longer be replaced after approval';
  end if;

  perform private.finance_revised_validate_receipt(
    v_transaction.organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size
  );
  if exists (
    select 1 from public.finance_revised_transactions other
    where other.receipt_storage_path = p_receipt_storage_path
  ) then
    raise exception 'This receipt is already attached to another entry';
  end if;

  update public.finance_revised_transactions
  set receipt_storage_path = p_receipt_storage_path,
      receipt_file_name = btrim(p_receipt_file_name),
      receipt_content_type = p_receipt_content_type,
      receipt_file_size = p_receipt_file_size,
      updated_at = now()
  where id = v_transaction.id;

  -- Box Makers paid together share one receipt, which Production also shows.
  if v_transaction.source_production_cash_advance_id is not null then
    select request.cashout_batch_id into v_batch_id
    from public.production_cash_advance_requests request
    where request.id = v_transaction.source_production_cash_advance_id;

    update public.production_box_maker_cashout_batches batch
    set receipt_storage_path = p_receipt_storage_path,
        receipt_file_name = btrim(p_receipt_file_name),
        receipt_content_type = p_receipt_content_type,
        receipt_file_size = p_receipt_file_size
    where batch.id = v_batch_id
      and batch.receipt_storage_path is null;

    update public.finance_revised_transactions entry
    set receipt_storage_path = p_receipt_storage_path,
        receipt_file_name = btrim(p_receipt_file_name),
        receipt_content_type = p_receipt_content_type,
        receipt_file_size = p_receipt_file_size,
        updated_at = now()
    from public.production_cash_advance_requests request
    where request.cashout_batch_id = v_batch_id
      and entry.source_production_cash_advance_id = request.id
      and entry.receipt_storage_path is null;
  end if;
end;
$$;

revoke all on function public.add_finance_revised_receipt(uuid, text, text, text, bigint) from public, anon;
grant execute on function public.add_finance_revised_receipt(uuid, text, text, text, bigint) to authenticated;

-- Only the person who sent a pending entry or request can cancel it.
create or replace function public.cancel_finance_revised_entry(
  p_kind text,
  p_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_actor uuid := (select auth.uid());
  v_organization_id uuid;
  v_sender uuid;
  v_status text;
begin
  if p_kind = 'transaction' then
    select organization_id, submitted_by, status into v_organization_id, v_sender, v_status
    from public.finance_revised_transactions where id = p_id for update;
  elsif p_kind = 'working_request' then
    select organization_id, requested_by, status into v_organization_id, v_sender, v_status
    from public.finance_working_fund_requests where id = p_id for update;
  elsif p_kind = 'daily_request' then
    select organization_id, requested_by, status into v_organization_id, v_sender, v_status
    from public.finance_daily_fund_requests where id = p_id for update;
  else
    raise exception 'Choose a Finance entry or request to cancel';
  end if;

  if v_actor is null
    or v_sender is distinct from v_actor
    or not private.finance_revised_is_accountant(v_organization_id) then
    raise exception 'Only the person who submitted this can cancel it';
  end if;
  if v_status <> 'pending' then
    raise exception 'This was already reviewed, so it can no longer be cancelled';
  end if;

  if p_kind = 'transaction' then
    update public.finance_revised_transactions
    set status = 'rejected', cancelled_at = now(), updated_at = now()
    where id = p_id;
  elsif p_kind = 'working_request' then
    update public.finance_working_fund_requests
    set status = 'cancelled', updated_at = now()
    where id = p_id;
  else
    update public.finance_daily_fund_requests
    set status = 'cancelled', updated_at = now()
    where id = p_id;
  end if;
end;
$$;

revoke all on function public.cancel_finance_revised_entry(text, uuid) from public, anon;
grant execute on function public.cancel_finance_revised_entry(text, uuid) to authenticated;

commit;
