-- Add the project-level Box Maker Payroll history surface and allow Finance
-- to cash out a complete payment form on any day.

begin;

create or replace function public.cashout_production_box_maker_payments(
  p_organization_id uuid,
  p_request_ids uuid[],
  p_reference_number text default null,
  p_note text default null,
  p_receipt_storage_path text default null,
  p_receipt_file_name text default null,
  p_receipt_content_type text default null,
  p_receipt_file_size bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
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
  perform private.finance_revised_validate_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size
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
$$;

revoke all on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text, text, text, text, bigint) from public, anon;
grant execute on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text, text, text, text, bigint) to authenticated;

create or replace function public.list_production_box_maker_payroll_projects(
  p_organization_id uuid
)
returns table (
  production_job_id uuid,
  quotation_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  company_name text,
  box_maker_names text,
  control_numbers text,
  box_maker_count bigint,
  form_count bigint,
  total_requested numeric,
  total_paid numeric,
  last_cashout_date date,
  last_activity_at timestamptz,
  status text
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;

  return query
  with project_makers as (
    select
      form.production_job_id,
      string_agg(distinct maker.name, ', ' order by maker.name) as box_maker_names,
      count(distinct request.assignment_id)::bigint as box_maker_count
    from public.production_payment_forms form
    join public.production_cash_advance_requests request
      on request.payment_form_id = form.id
     and request.organization_id = p_organization_id
    join public.production_box_maker_assignments assignment
      on assignment.id = request.assignment_id
     and assignment.organization_id = p_organization_id
    join public.production_box_makers maker
      on maker.id = assignment.box_maker_id
     and maker.organization_id = p_organization_id
    where form.organization_id = p_organization_id
      and form.status in ('awaiting_finance', 'returned', 'paid')
    group by form.production_job_id
  ), form_activity as (
    select
      form.id as form_id,
      form.production_job_id,
      quotation.id as quotation_id,
      quotation.quotation_no,
      coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no) as project_name,
      quotation.client_name,
      customer.company_name,
      form.control_number,
      form.total_requested,
      form.status,
      form.requested_at,
      form.returned_at,
      form.paid_at,
      cashout.transaction_date as cashout_date,
      coalesce(form.paid_at, form.returned_at, form.requested_at) as activity_at
    from public.production_payment_forms form
    join public.production_jobs job
      on job.id = form.production_job_id
     and job.organization_id = p_organization_id
    join public.quotations quotation
      on quotation.id = job.quotation_id
     and quotation.organization_id = p_organization_id
    left join public.customers customer
      on customer.id = quotation.customer_id
     and customer.organization_id = p_organization_id
    left join public.production_box_maker_cashout_batches cashout
      on cashout.id = form.cashout_batch_id
     and cashout.organization_id = p_organization_id
    where form.organization_id = p_organization_id
      and form.status in ('awaiting_finance', 'returned', 'paid')
    group by
      form.id,
      form.production_job_id,
      quotation.id,
      quotation.quotation_no,
      quotation.project_name,
      quotation.client_name,
      customer.company_name,
      form.control_number,
      form.total_requested,
      form.status,
      form.requested_at,
      form.returned_at,
      form.paid_at,
      cashout.transaction_date
  )
  select
    activity.production_job_id,
    activity.quotation_id,
    activity.quotation_no,
    activity.project_name,
    activity.client_name,
    activity.company_name,
    coalesce(max(makers.box_maker_names), ''),
    string_agg(distinct activity.control_number, ', ' order by activity.control_number),
    coalesce(max(makers.box_maker_count), 0)::bigint,
    count(*)::bigint,
    sum(activity.total_requested)::numeric(14,2),
    sum(case when activity.status = 'paid' then activity.total_requested else 0 end)::numeric(14,2),
    max(activity.cashout_date),
    max(activity.activity_at),
    (array_agg(activity.status order by activity.activity_at desc, activity.form_id desc))[1]
  from form_activity activity
  left join project_makers makers on makers.production_job_id = activity.production_job_id
  group by
    activity.production_job_id,
    activity.quotation_id,
    activity.quotation_no,
    activity.project_name,
    activity.client_name,
    activity.company_name
  order by max(activity.activity_at) desc, activity.quotation_no asc;
end;
$$;

revoke all on function public.list_production_box_maker_payroll_projects(uuid) from public, anon;
grant execute on function public.list_production_box_maker_payroll_projects(uuid) to authenticated;

create or replace function public.list_production_box_maker_payroll_forms(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns table (
  id uuid,
  control_number text,
  production_job_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  company_name text,
  total_requested numeric,
  status text,
  requested_by_name text,
  requested_at timestamptz,
  pdf_storage_path text,
  pdf_file_name text,
  item_count bigint,
  box_maker_count bigint,
  paid_at timestamptz,
  returned_at timestamptz,
  return_note text,
  cashout_date date,
  cashout_reference_number text,
  cashout_note text,
  receipt_storage_path text,
  receipt_file_name text
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;

  return query
  select
    form.id,
    form.control_number,
    form.production_job_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    customer.company_name,
    form.total_requested,
    form.status,
    coalesce(nullif(btrim(profile.full_name), ''), 'Production Manager'),
    form.requested_at,
    form.pdf_storage_path,
    form.pdf_file_name,
    count(request.id)::bigint,
    count(distinct request.assignment_id)::bigint,
    form.paid_at,
    form.returned_at,
    form.return_note,
    cashout.transaction_date,
    cashout.reference_number,
    cashout.note,
    cashout.receipt_storage_path,
    cashout.receipt_file_name
  from public.production_payment_forms form
  join public.production_jobs job
    on job.id = form.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.customers customer
    on customer.id = quotation.customer_id
   and customer.organization_id = p_organization_id
  left join public.profiles profile on profile.id = form.requested_by
  left join public.production_box_maker_cashout_batches cashout
    on cashout.id = form.cashout_batch_id
   and cashout.organization_id = p_organization_id
  left join public.production_cash_advance_requests request
    on request.payment_form_id = form.id
   and request.organization_id = p_organization_id
  where form.organization_id = p_organization_id
    and form.production_job_id = p_production_job_id
    and form.status in ('awaiting_finance', 'returned', 'paid')
  group by
    form.id,
    form.control_number,
    form.production_job_id,
    quotation.quotation_no,
    quotation.project_name,
    quotation.client_name,
    customer.company_name,
    form.total_requested,
    form.status,
    profile.full_name,
    form.requested_at,
    form.pdf_storage_path,
    form.pdf_file_name,
    form.paid_at,
    form.returned_at,
    form.return_note,
    cashout.transaction_date,
    cashout.reference_number,
    cashout.note,
    cashout.receipt_storage_path,
    cashout.receipt_file_name
  order by form.requested_at desc, form.id desc;
end;
$$;

revoke all on function public.list_production_box_maker_payroll_forms(uuid, uuid) from public, anon;
grant execute on function public.list_production_box_maker_payroll_forms(uuid, uuid) to authenticated;

create or replace function public.list_production_box_maker_payroll_transactions(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  box_id uuid,
  box_maker_name text,
  box_name text,
  requested_amount numeric,
  approved_amount numeric,
  status text,
  cashout_status text,
  payment_form_id uuid,
  control_number text,
  payment_form_status text,
  requested_at timestamptz,
  decided_at timestamptz,
  payment_date date,
  cashout_reference_number text,
  cashout_note text,
  finance_reference_number text
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.assignment_id,
    request.box_id,
    maker.name,
    box.box_name,
    request.requested_amount,
    request.approved_amount,
    request.status,
    request.cashout_status,
    request.payment_form_id,
    form.control_number,
    form.status,
    request.requested_at,
    request.decided_at,
    case
      when request.cashout_status = 'paid' then coalesce(
        finance_txn.transaction_date,
        cashout.transaction_date,
        (request.cashout_completed_at at time zone 'Asia/Manila')::date
      )
    end,
    cashout.reference_number,
    cashout.note,
    finance_txn.reference_number
  from public.production_cash_advance_requests request
  join public.production_box_maker_assignments assignment
    on assignment.id = request.assignment_id
   and assignment.organization_id = p_organization_id
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = p_organization_id
  left join public.production_box_maker_boxes box
    on box.id = request.box_id
   and box.organization_id = p_organization_id
  join public.production_payment_forms form
    on form.id = request.payment_form_id
   and form.organization_id = p_organization_id
   and form.status in ('awaiting_finance', 'returned', 'paid')
  left join public.production_box_maker_cashout_batches cashout
    on cashout.id = request.cashout_batch_id
   and cashout.organization_id = p_organization_id
  left join public.finance_revised_transactions finance_txn
    on finance_txn.id = request.daily_fund_transaction_id
   and finance_txn.organization_id = p_organization_id
  where request.organization_id = p_organization_id
    and request.production_job_id = p_production_job_id
  order by request.requested_at desc, request.id desc;
end;
$$;

revoke all on function public.list_production_box_maker_payroll_transactions(uuid, uuid) from public, anon;
grant execute on function public.list_production_box_maker_payroll_transactions(uuid, uuid) to authenticated;

-- Keep the Add Boxes duplicate-name rule enforced for every insert path,
-- including direct RPC callers and transfer-created successor boxes.
create or replace function private.prevent_duplicate_production_box_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(new.organization_id::text || ':' || new.assignment_id::text)
  );
  if exists (
    select 1
    from public.production_box_maker_boxes existing
    where existing.assignment_id = new.assignment_id
      and pg_catalog.lower(pg_catalog.btrim(existing.box_name)) =
        pg_catalog.lower(pg_catalog.btrim(new.box_name))
      and existing.id is distinct from new.id
  ) then
    raise exception 'A Box Maker assignment cannot contain duplicate box names';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_duplicate_production_box_name() from public, anon, authenticated;
drop trigger if exists production_box_maker_box_name_guard on public.production_box_maker_boxes;
create trigger production_box_maker_box_name_guard
before insert or update of assignment_id, box_name
on public.production_box_maker_boxes
for each row execute function private.prevent_duplicate_production_box_name();

commit;
