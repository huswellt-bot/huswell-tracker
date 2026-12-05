-- Separate Box Maker payment approval from Finance cashout.
-- A GM approval creates no ledger entry and does not increase the assignment's
-- paid total. Accounting & Finance cashout is the only posting boundary.

begin;

alter table public.production_cash_advance_requests
  add column if not exists cashout_status text not null default 'awaiting_cashout',
  add column if not exists cashout_completed_at timestamptz,
  add column if not exists cashout_completed_by uuid references auth.users(id) on delete set null,
  add column if not exists cashout_batch_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.production_cash_advance_requests'::regclass
      and conname = 'production_cash_advance_cashout_status_check'
  ) then
    alter table public.production_cash_advance_requests
      add constraint production_cash_advance_cashout_status_check
      check (cashout_status in ('awaiting_cashout', 'paid'));
  end if;
end;
$$;

-- Older approved Project Fund rows were already paid before the new boundary.
update public.production_cash_advance_requests
set cashout_status = 'paid',
    cashout_completed_at = coalesce(cashout_completed_at, decided_at, updated_at)
where status = 'approved'
  and (project_fund_id is not null or daily_fund_transaction_id is not null)
  and cashout_status <> 'paid';

create table if not exists public.production_box_maker_cashout_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete restrict,
  transaction_date date not null default ((now() at time zone 'Asia/Manila')::date),
  reference_number text,
  note text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (
    nullif(btrim(coalesce(reference_number, '')), '') is not null
    or nullif(btrim(coalesce(note, '')), '') is not null
  )
);

alter table public.production_cash_advance_requests
  drop constraint if exists production_cash_advance_cashout_batch_fk;
alter table public.production_cash_advance_requests
  add constraint production_cash_advance_cashout_batch_fk
  foreign key (cashout_batch_id)
  references public.production_box_maker_cashout_batches(id)
  on delete restrict;

create index if not exists production_cash_advance_cashout_queue_idx
  on public.production_cash_advance_requests (
    organization_id, status, cashout_status, requested_at desc
  )
  where project_fund_id is null;

create index if not exists production_cashout_batches_org_job_idx
  on public.production_box_maker_cashout_batches (organization_id, production_job_id, created_at desc);

alter table public.production_box_maker_cashout_batches enable row level security;
revoke all on public.production_box_maker_cashout_batches from public, anon, authenticated;

create or replace function private.has_general_manager_role(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text = 'admin'
  );
$$;

revoke all on function private.has_general_manager_role(uuid) from public, anon;
grant execute on function private.has_general_manager_role(uuid) to authenticated;

-- The General Manager role keeps direct Production work capability. Owner and
-- Super Admin retain management visibility, while non-management operators use
-- the dedicated Production Operations permission.
create or replace function private.has_production_operations(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_general_manager_role(p_organization_id)
  or exists (
    select 1
    from public.organization_members member
    join public.production_operations_permissions permission
      on permission.organization_id = member.organization_id
     and permission.user_id = member.user_id
     and permission.is_active
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text <> all (array['super_admin', 'owner', 'admin', 'accountant'])
      and not exists (
        select 1
        from public.organization_member_capabilities capability
        where capability.organization_id = member.organization_id
          and capability.user_id = member.user_id
          and capability.capability::text = 'revised_finance'
      )
  );
$$;

revoke all on function private.has_production_operations(uuid) from public, anon;
grant execute on function private.has_production_operations(uuid) to authenticated;

-- Production requests no longer reserve the Daily Fund. The optional argument
-- remains for rolling clients that still pass it.
create or replace function private.production_daily_fund_available(
  p_organization_id uuid,
  p_exclude_request_id uuid default null
)
returns numeric
language sql
stable
security definer
set search_path = public, private
as $$
  select case
    when not private.is_org_member(p_organization_id) then 0
    else greatest(round(
      coalesce(private.finance_revised_balance(p_organization_id, 'daily'), 0)
      - coalesce((
        select sum(transaction_row.amount)
        from public.finance_revised_transactions transaction_row
        where transaction_row.organization_id = p_organization_id
          and transaction_row.transaction_kind = 'operating_cash_out'
          and transaction_row.status = 'pending'
      ), 0),
      2
    ), 0)
  end;
$$;

revoke all on function private.production_daily_fund_available(uuid, uuid) from public, anon;
grant execute on function private.production_daily_fund_available(uuid, uuid) to authenticated;

-- New Production requests are approval records only. GM-created requests are
-- marked approved immediately, but stay unpaid until Finance cashout.
create or replace function public.request_production_cash_advance(
  p_organization_id uuid,
  p_assignment_id uuid,
  p_requested_amount numeric,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_assignment public.production_box_maker_assignments%rowtype;
  v_job public.production_jobs%rowtype;
  v_amount numeric(14,2) := round(coalesce(p_requested_amount, 0), 2);
  v_remaining numeric(14,2);
  v_id uuid;
  v_auto_approve boolean := private.has_general_manager_role(p_organization_id);
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if v_amount <= 0 then
    raise exception 'Payment request must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null
    or length(btrim(p_note)) > 2000 then
    raise exception 'A payment remark between 1 and 2000 characters is required';
  end if;

  select * into v_assignment
  from public.production_box_maker_assignments assignment
  where assignment.id = p_assignment_id
    and assignment.organization_id = p_organization_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'Box Maker assignment not found or already archived';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  select * into v_job
  from public.production_jobs job
  where job.id = v_assignment.production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;

  if exists (
    select 1
    from public.production_cash_advance_requests request
    where request.assignment_id = v_assignment.id
      and (
        request.status = 'pending'
        or (
          request.status = 'approved'
          and request.cashout_status = 'awaiting_cashout'
        )
      )
  ) then
    raise exception 'This Box Maker already has a payment request awaiting approval or Finance cashout';
  end if;

  v_remaining := round(v_assignment.labor_cost - v_assignment.cash_advance, 2);
  if v_amount > v_remaining + 0.001 then
    raise exception 'Payment cannot exceed the Box Maker balance';
  end if;

  insert into public.production_cash_advance_requests (
    organization_id, production_job_id, assignment_id, project_fund_id,
    requested_amount, approved_amount, status, request_note, requested_by,
    decided_by, decided_at, decision_note
  )
  values (
    p_organization_id, v_job.id, v_assignment.id, null,
    v_amount,
    case when v_auto_approve then v_amount else null end,
    case when v_auto_approve then 'approved' else 'pending' end,
    btrim(p_note),
    (select auth.uid()),
    case when v_auto_approve then (select auth.uid()) else null end,
    case when v_auto_approve then now() else null end,
    case when v_auto_approve then 'Automatically approved by General Manager; Finance cashout is still required.' else null end
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- The GM approves the request only. Legacy Project Fund requests retain their
-- historical posting path so existing financial records remain compatible.
create or replace function public.review_production_cash_advance(
  p_request_id uuid,
  p_decision text,
  p_decision_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.production_cash_advance_requests%rowtype;
  v_assignment public.production_box_maker_assignments%rowtype;
  v_fund public.project_funds%rowtype;
  v_amount numeric(14,2);
  v_available numeric(14,2);
begin
  select * into v_request
  from public.production_cash_advance_requests request
  where request.id = p_request_id;
  if not found then
    raise exception 'Box Maker payment request not found';
  end if;
  if not private.has_general_manager_role(v_request.organization_id) then
    raise exception 'Only the General Manager can review Box Maker payments';
  end if;
  if p_decision is null
    or p_decision not in ('approved', 'rejected', 'needs_revision')
    or v_request.status <> 'pending' then
    raise exception 'This payment request is no longer awaiting approval';
  end if;
  if v_request.requested_by = (select auth.uid()) then
    raise exception 'You cannot review your own payment request';
  end if;
  if length(btrim(coalesce(p_decision_note, ''))) > 2000 then
    raise exception 'The decision remark cannot exceed 2000 characters';
  end if;
  if p_decision in ('rejected', 'needs_revision')
    and nullif(btrim(coalesce(p_decision_note, '')), '') is null then
    raise exception 'A decision remark is required';
  end if;

  if p_decision in ('rejected', 'needs_revision') then
    update public.production_cash_advance_requests request
    set status = p_decision,
        decided_by = (select auth.uid()),
        decided_at = now(),
        decision_note = nullif(btrim(p_decision_note), ''),
        updated_at = now()
    where request.id = p_request_id
      and request.status = 'pending';
    if not found then
      raise exception 'This payment request is no longer awaiting approval';
    end if;
    return;
  end if;

  -- Keep the established assignment-then-request lock order.
  select * into v_assignment
  from public.production_box_maker_assignments assignment
  where assignment.id = v_request.assignment_id
    and assignment.organization_id = v_request.organization_id
    and assignment.production_job_id = v_request.production_job_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'The Box Maker assignment is no longer active';
  end if;

  select * into v_request
  from public.production_cash_advance_requests request
  where request.id = p_request_id
  for update;
  if not found or v_request.status <> 'pending' then
    raise exception 'This payment request is no longer awaiting approval';
  end if;
  if v_request.requested_by = (select auth.uid()) then
    raise exception 'You cannot approve your own payment request';
  end if;

  v_amount := round(v_request.requested_amount, 2);
  if v_assignment.cash_advance + v_amount > v_assignment.labor_cost + 0.001 then
    raise exception 'Payment cannot exceed the Box Maker balance';
  end if;

  if v_request.project_fund_id is not null then
    -- Historical requests remain on their original Project Fund.
    select * into v_fund
    from public.project_funds fund
    where fund.id = v_request.project_fund_id
      and fund.organization_id = v_request.organization_id
    for update;
    if not found or v_fund.status <> 'open' then
      raise exception 'The historical Project Fund is not open';
    end if;
    perform pg_advisory_xact_lock(hashtext(v_fund.id::text));
    select round(coalesce(sum(
      case when entry.direction = 'credit' then entry.amount else -entry.amount end
    ) filter (where not entry.is_voided), 0), 2)
    into v_available
    from public.project_fund_entries entry
    where entry.project_fund_id = v_fund.id;
    if v_amount > greatest(v_available, 0) + 0.001 then
      raise exception 'The historical Project Fund has insufficient available balance for this payment';
    end if;
    if exists (
      select 1 from public.project_fund_entries entry
      where entry.source_production_cash_advance_id = v_request.id
        and not entry.is_voided
    ) then
      raise exception 'This historical payment has already been deducted from the Project Fund';
    end if;

    insert into public.project_fund_entries (
      organization_id, project_fund_id, entry_type, direction, amount,
      entry_date, note, source_production_cash_advance_id, created_by
    ) values (
      v_request.organization_id, v_fund.id, 'project_expense', 'debit', v_amount,
      (now() at time zone 'Asia/Manila')::date, 'Historical Production Box Maker payment', v_request.id,
      (select auth.uid())
    );

    update public.production_box_maker_assignments assignment
    set cash_advance = round(assignment.cash_advance + v_amount, 2),
        updated_by = (select auth.uid())
    where assignment.id = v_assignment.id;
  end if;

  update public.production_cash_advance_requests request
  set status = 'approved',
      approved_amount = v_amount,
      cashout_status = case when v_request.project_fund_id is null then 'awaiting_cashout' else 'paid' end,
      cashout_completed_at = case when v_request.project_fund_id is null then null else now() end,
      cashout_completed_by = case when v_request.project_fund_id is null then null else (select auth.uid()) end,
      decided_by = (select auth.uid()),
      decided_at = now(),
      decision_note = nullif(btrim(p_decision_note), ''),
      updated_at = now()
  where request.id = v_request.id;
end;
$$;

drop function if exists public.list_production_cash_advance_requests(uuid);
create function public.list_production_cash_advance_requests(
  p_organization_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  project_fund_id uuid,
  quotation_no text,
  project_name text,
  project_type text,
  box_maker_name text,
  labor_cost numeric,
  approved_cash_advance numeric,
  box_maker_balance numeric,
  requested_amount numeric,
  approved_amount numeric,
  status text,
  project_fund_available numeric,
  daily_fund_available numeric,
  request_note text,
  decision_note text,
  requested_by uuid,
  requester_name text,
  requested_at timestamptz,
  decided_at timestamptz,
  cashout_status text,
  cashout_completed_at timestamptz
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.has_text_role(p_organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can review Box Maker payments';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.assignment_id,
    request.project_fund_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.project_types,
    maker.name,
    assignment.labor_cost,
    assignment.cash_advance,
    round(assignment.labor_cost - assignment.cash_advance, 2),
    request.requested_amount,
    request.approved_amount,
    request.status,
    coalesce(fund_totals.available_balance, 0)::numeric(14,2),
    private.production_daily_fund_available(p_organization_id),
    request.request_note,
    request.decision_note,
    request.requested_by,
    coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
    request.requested_at,
    request.decided_at,
    request.cashout_status,
    request.cashout_completed_at
  from public.production_cash_advance_requests request
  join public.production_box_maker_assignments assignment
    on assignment.id = request.assignment_id
   and assignment.organization_id = p_organization_id
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = p_organization_id
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.profiles profile on profile.id = request.requested_by
  left join lateral (
    select round(coalesce(sum(
      case when entry.direction = 'credit' then entry.amount else -entry.amount end
    ) filter (where not entry.is_voided), 0), 2) as available_balance
    from public.project_fund_entries entry
    where entry.project_fund_id = request.project_fund_id
  ) fund_totals on true
  where request.organization_id = p_organization_id
  order by case when request.status = 'pending' then 0 else 1 end,
    request.requested_at desc,
    request.id desc;
end;
$$;

-- Details keep showing active Production work, but paid totals now come from
-- Finance cashout instead of GM approval.
create or replace function public.get_production_operator_details(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;
  if not exists (
    select 1
    from public.production_jobs job
    where job.id = p_production_job_id
      and job.organization_id = p_organization_id
      and job.production_added_at is not null
      and job.production_archived_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;

  return jsonb_build_object(
    'daily_fund_available', private.production_daily_fund_available(p_organization_id),
    'daily_fund_reserved', 0::numeric,
    'tiers', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', tier.id, 'tier_number', tier.display_number, 'percentage', tier.percentage)
        order by tier.display_number
      )
      from (
        select tier.id, tier.percentage,
          row_number() over (order by tier.tier_number, tier.created_at, tier.id) as display_number
        from public.production_project_tiers tier
        where tier.organization_id = p_organization_id
          and tier.production_job_id = p_production_job_id
          and tier.is_active
      ) tier
    ), '[]'::jsonb),
    'box_makers', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', maker.id, 'name', maker.name, 'is_active', maker.is_active)
        order by maker.name
      )
      from public.production_box_makers maker
      where maker.organization_id = p_organization_id
    ), '[]'::jsonb),
    'assignments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', assignment.id,
          'box_maker_id', assignment.box_maker_id,
          'box_maker_name', maker.name,
          'tiers', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', assignment_tier.id,
                'tier_number', assignment_tier.tier_number,
                'percentage', assignment_tier.percentage
              ) order by assignment_tier.tier_number
            )
            from public.production_box_maker_assignment_tiers assignment_tier
            where assignment_tier.organization_id = p_organization_id
              and assignment_tier.production_job_id = p_production_job_id
              and assignment_tier.assignment_id = assignment.id
              and assignment_tier.is_active
          ), '[]'::jsonb),
          'labor_cost', assignment.labor_cost,
          'cash_advance', assignment.cash_advance,
          'pending_cash_advance', coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.assignment_id = assignment.id
              and (
                request.status = 'pending'
                or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
              )
          ), 0)::numeric(14,2),
          'balance', round(assignment.labor_cost - assignment.cash_advance, 2),
          'due_date', assignment.due_date
        )
        order by maker.name, assignment.created_at, assignment.id
      )
      from public.production_box_maker_assignments assignment
      join public.production_box_makers maker
        on maker.id = assignment.box_maker_id
       and maker.organization_id = p_organization_id
      where assignment.organization_id = p_organization_id
        and assignment.production_job_id = p_production_job_id
        and assignment.is_active
    ), '[]'::jsonb),
    'cash_advance_requests', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', request.id,
          'assignment_id', request.assignment_id,
          'requested_amount', request.requested_amount,
          'approved_amount', request.approved_amount,
          'status', request.status,
          'cashout_status', request.cashout_status,
          'request_note', request.request_note,
          'decision_note', request.decision_note,
          'requester_name', coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
          'requested_at', request.requested_at,
          'decided_at', request.decided_at,
          'cashout_completed_at', request.cashout_completed_at,
          'payment_date', case
            when request.cashout_status = 'paid'
              then (request.cashout_completed_at at time zone 'Asia/Manila')::date
          end,
          'balance_after_payment', case
            when request.cashout_status = 'paid' then round(
              assignment.labor_cost - coalesce((
                select sum(coalesce(previous_request.approved_amount, previous_request.requested_amount))
                from public.production_cash_advance_requests previous_request
                where previous_request.assignment_id = request.assignment_id
                  and previous_request.cashout_status = 'paid'
                  and (
                    previous_request.cashout_completed_at < request.cashout_completed_at
                    or (
                      previous_request.cashout_completed_at = request.cashout_completed_at
                      and previous_request.id <= request.id
                    )
                  )
              ), 0), 2)
            else null
          end
        )
        order by request.requested_at desc, request.id desc
      )
      from public.production_cash_advance_requests request
      join public.production_box_maker_assignments assignment
        on assignment.id = request.assignment_id
      left join public.profiles profile on profile.id = request.requested_by
      where request.organization_id = p_organization_id
        and request.production_job_id = p_production_job_id
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.list_finance_production_box_maker_cashout_requests(
  p_organization_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  project_type text,
  box_maker_name text,
  labor_cost numeric,
  paid_amount numeric,
  payment_amount numeric,
  request_note text,
  requested_at timestamptz,
  approved_at timestamptz,
  approved_by_name text,
  project_archived_at timestamptz,
  cashout_status text,
  daily_fund_available numeric
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can cash out Box Maker payments';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.assignment_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    maker.name,
    assignment.labor_cost,
    assignment.cash_advance,
    coalesce(request.approved_amount, request.requested_amount),
    request.request_note,
    request.requested_at,
    request.decided_at,
    coalesce(nullif(btrim(profile.full_name), ''), 'General Manager'),
    job.production_archived_at,
    request.cashout_status,
    private.finance_revised_balance(p_organization_id, 'daily')
  from public.production_cash_advance_requests request
  join public.production_box_maker_assignments assignment
    on assignment.id = request.assignment_id
   and assignment.organization_id = p_organization_id
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = p_organization_id
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.profiles profile on profile.id = request.decided_by
  where request.organization_id = p_organization_id
    and request.project_fund_id is null
    and request.status = 'approved'
    and request.cashout_status = 'awaiting_cashout'
  order by quotation.quotation_no, maker.name, request.requested_at, request.id;
end;
$$;

create or replace function public.cashout_production_box_maker_payments(
  p_organization_id uuid,
  p_request_ids uuid[],
  p_reference_number text default null,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_actor uuid := (select auth.uid());
  v_request_ids uuid[];
  v_assignment_ids uuid[] := '{}'::uuid[];
  v_batch_id uuid;
  v_job_id uuid;
  v_request public.production_cash_advance_requests%rowtype;
  v_assignment public.production_box_maker_assignments%rowtype;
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

  select array_agg(distinct request_id order by request_id)
  into v_request_ids
  from unnest(p_request_ids) request_id;

  select array_agg(distinct request.assignment_id order by request.assignment_id)
  into v_assignment_ids
  from public.production_cash_advance_requests request
  where request.organization_id = p_organization_id
    and request.id = any(v_request_ids);

  -- Match the established assignment-then-request lock order used by the
  -- Production request and review functions before taking the organization
  -- ledger lock.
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

  -- Lock all selected requests deterministically before changing any ledger row.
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
    v_total := v_total + round(coalesce(v_request.approved_amount, v_request.requested_amount), 2);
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
    reference_number, note, created_by
  )
  values (
    p_organization_id, v_job_id, (now() at time zone 'Asia/Manila')::date,
    v_reference, v_note, v_actor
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
      organization_id,
      transaction_kind,
      amount,
      transaction_date,
      category,
      reference_number,
      note,
      source_production_cash_advance_id,
      submitted_by
    )
    values (
      p_organization_id,
      'operating_cash_out',
      v_amount,
      (now() at time zone 'Asia/Manila')::date,
      'Box Maker Payment',
      v_reference,
      coalesce(v_note, v_request.request_note),
      v_request.id,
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
  set cash_advance = round(
        assignment.cash_advance + selected_totals.amount,
        2
      ),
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

  return v_batch_id;
end;
$$;

drop function if exists public.list_labor_payment_summary_projects(uuid);
create function public.list_labor_payment_summary_projects(
  p_organization_id uuid
)
returns table (
  production_job_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  project_type text,
  status_label text,
  production_archived_at timestamptz,
  payment_count bigint,
  latest_paid_at timestamptz,
  total_paid numeric
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;

  return query
  select
    job.id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    coalesce(status_type.name, initcap(replace(job.status::text, '_', ' '))),
    job.production_archived_at,
    count(request.id)::bigint,
    max(request.cashout_completed_at),
    round(sum(coalesce(request.approved_amount, request.requested_amount)), 2)
  from public.production_cash_advance_requests request
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.production_status_types status_type
    on status_type.id = job.production_status_type_id
   and status_type.organization_id = p_organization_id
  where request.organization_id = p_organization_id
    and request.project_fund_id is null
    and request.status = 'approved'
    and request.cashout_status = 'paid'
    and request.daily_fund_transaction_id is not null
  group by job.id, quotation.quotation_no, quotation.project_name,
    quotation.client_name, quotation.project_types, status_type.name,
    job.status, job.production_archived_at
  order by max(request.cashout_completed_at) desc, quotation.quotation_no;
end;
$$;

create or replace function public.get_labor_payment_summary(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_job public.production_jobs%rowtype;
  v_quotation public.quotations%rowtype;
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;

  select job.*
  into v_job
  from public.production_jobs job
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and exists (
      select 1
      from public.production_cash_advance_requests request
      where request.organization_id = p_organization_id
        and request.production_job_id = job.id
        and request.project_fund_id is null
        and request.status = 'approved'
        and request.cashout_status = 'paid'
        and request.daily_fund_transaction_id is not null
    );
  if not found then
    raise exception 'No completed Box Maker payment transactions were found for this project';
  end if;

  select quotation.*
  into v_quotation
  from public.quotations quotation
  where quotation.id = v_job.quotation_id
    and quotation.organization_id = p_organization_id;
  if not found then
    raise exception 'No completed Box Maker payment transactions were found for this project';
  end if;

  return jsonb_build_object(
    'production_job_id', v_job.id,
    'quotation_no', v_quotation.quotation_no,
    'project_name', coalesce(nullif(btrim(v_quotation.project_name), ''), v_quotation.quotation_no),
    'client_name', v_quotation.client_name,
    'project_type', v_quotation.project_types,
    'status_label', coalesce((
      select status_type.name
      from public.production_status_types status_type
      where status_type.id = v_job.production_status_type_id
        and status_type.organization_id = p_organization_id
    ), initcap(replace(v_job.status::text, '_', ' '))),
    'production_archived_at', v_job.production_archived_at,
    'report_date', (now() at time zone 'Asia/Manila')::date,
    'box_makers', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'assignment_id', assignment.id,
          'box_maker_name', maker.name,
          'tiers', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'tier_number', assignment_tier.tier_number,
                'percentage', assignment_tier.percentage
              ) order by assignment_tier.tier_number
            )
            from public.production_box_maker_assignment_tiers assignment_tier
            where assignment_tier.organization_id = p_organization_id
              and assignment_tier.production_job_id = v_job.id
              and assignment_tier.assignment_id = assignment.id
          ), coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'tier_number', tier.tier_number,
                'percentage', tier.percentage
              ) order by tier.tier_number
            )
            from public.production_project_tiers tier
            where tier.organization_id = p_organization_id
              and tier.production_job_id = v_job.id
          ), '[]'::jsonb)),
          'labor_cost', assignment.labor_cost,
          'total_paid', round(coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.organization_id = p_organization_id
              and request.assignment_id = assignment.id
              and request.project_fund_id is null
              and request.status = 'approved'
              and request.cashout_status = 'paid'
              and request.daily_fund_transaction_id is not null
          ), 0), 2),
          'available_ca', round(assignment.labor_cost - coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.organization_id = p_organization_id
              and request.assignment_id = assignment.id
              and request.project_fund_id is null
              and request.status = 'approved'
              and request.cashout_status = 'paid'
              and request.daily_fund_transaction_id is not null
          ), 0), 2),
          'over_ca', greatest(round(coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.organization_id = p_organization_id
              and request.assignment_id = assignment.id
              and request.project_fund_id is null
              and request.status = 'approved'
              and request.cashout_status = 'paid'
              and request.daily_fund_transaction_id is not null
          ), 0) - assignment.labor_cost, 2), 0),
          'payments', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', request.id,
                'payment_date', (request.cashout_completed_at at time zone 'Asia/Manila')::date,
                'amount', coalesce(request.approved_amount, request.requested_amount),
                'reference_number', batch.reference_number,
                'note', coalesce(batch.note, request.request_note)
              ) order by request.cashout_completed_at, request.id
            )
            from public.production_cash_advance_requests request
            left join public.production_box_maker_cashout_batches batch
              on batch.id = request.cashout_batch_id
            where request.organization_id = p_organization_id
              and request.assignment_id = assignment.id
              and request.project_fund_id is null
              and request.status = 'approved'
              and request.cashout_status = 'paid'
              and request.daily_fund_transaction_id is not null
          ), '[]'::jsonb)
        ) order by maker.name, assignment.created_at, assignment.id
      )
      from public.production_box_maker_assignments assignment
      join public.production_box_makers maker
        on maker.id = assignment.box_maker_id
       and maker.organization_id = p_organization_id
      where assignment.organization_id = p_organization_id
        and assignment.production_job_id = v_job.id
    ), '[]'::jsonb),
    'total_ca', round(coalesce((
      select sum(coalesce(request.approved_amount, request.requested_amount))
      from public.production_cash_advance_requests request
      where request.organization_id = p_organization_id
        and request.production_job_id = v_job.id
        and request.project_fund_id is null
        and request.status = 'approved'
        and request.cashout_status = 'paid'
        and request.daily_fund_transaction_id is not null
    ), 0), 2),
    'total_po', round(coalesce((
      select sum(assignment.labor_cost)
      from public.production_box_maker_assignments assignment
      where assignment.organization_id = p_organization_id
        and assignment.production_job_id = v_job.id
    ), 0), 2),
    'available_ca', round(
      coalesce((
        select sum(assignment.labor_cost)
        from public.production_box_maker_assignments assignment
        where assignment.organization_id = p_organization_id
          and assignment.production_job_id = v_job.id
      ), 0)
      - coalesce((
        select sum(coalesce(request.approved_amount, request.requested_amount))
        from public.production_cash_advance_requests request
        where request.organization_id = p_organization_id
          and request.production_job_id = v_job.id
          and request.project_fund_id is null
          and request.status = 'approved'
          and request.cashout_status = 'paid'
          and request.daily_fund_transaction_id is not null
      ), 0), 2
    ),
    'over_ca', greatest(round(
      coalesce((
        select sum(coalesce(request.approved_amount, request.requested_amount))
        from public.production_cash_advance_requests request
        where request.organization_id = p_organization_id
          and request.production_job_id = v_job.id
          and request.project_fund_id is null
          and request.status = 'approved'
          and request.cashout_status = 'paid'
          and request.daily_fund_transaction_id is not null
      ), 0)
      - coalesce((
        select sum(assignment.labor_cost)
        from public.production_box_maker_assignments assignment
        where assignment.organization_id = p_organization_id
          and assignment.production_job_id = v_job.id
      ), 0), 2
    ), 0)
  );
end;
$$;

-- Generic Finance correction and void paths must not mutate a Box Maker
-- payment. The source request remains auditable and is corrected only through
-- a separately authorized Production process.
create or replace function private.prevent_production_payment_revision_or_void()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if tg_op = 'INSERT'
    and new.revision_of_transaction_id is not null
    and exists (
      select 1
      from public.finance_revised_transactions original
      where original.id = new.revision_of_transaction_id
        and original.source_production_cash_advance_id is not null
    ) then
    raise exception 'Box Maker payments require the dedicated audited correction process';
  end if;

  if tg_op = 'UPDATE'
    and old.source_production_cash_advance_id is not null
    and new.status in ('voided', 'revision_requested', 'rejected') then
    raise exception 'Box Maker payments require the dedicated audited correction process';
  end if;

  return new;
end;
$$;

revoke all on function private.prevent_production_payment_revision_or_void() from public, anon, authenticated;
drop trigger if exists finance_revised_transactions_block_production_payment_revision_or_void
  on public.finance_revised_transactions;
create trigger finance_revised_transactions_block_production_payment_revision_or_void
before insert or update on public.finance_revised_transactions
for each row execute function private.prevent_production_payment_revision_or_void();

-- Keep the source link visible to the Finance transaction feed without
-- changing any existing feed column positions.
create or replace view public.finance_revised_transaction_feed
with (security_invoker = true)
as
select
  txn.id,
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
  coalesce(txn.category, finance_category.name) as category,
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
  request.purpose as working_fund_purpose,
  allocation.recipient_user_id as commission_recipient_user_id,
  coalesce(profile.full_name, 'Sales & Pricing Officer') as commission_recipient_name,
  allocation.allocation_role as commission_allocation_role,
  allocation.share_rate as commission_share_rate,
  coalesce(submitted_profile.full_name, txn.submitted_by::text) as submitted_by_name,
  coalesce(approved_profile.full_name, txn.approved_by::text) as approved_by_name,
  txn.category_id,
  txn.reviewed_by,
  txn.reviewed_at,
  txn.revision_of_transaction_id,
  coalesce(reviewed_profile.full_name, txn.reviewed_by::text) as reviewed_by_name,
  txn.receipt_storage_path,
  txn.receipt_file_name,
  txn.receipt_content_type,
  txn.receipt_file_size,
  txn.source_production_cash_advance_id
from public.finance_revised_transactions txn
left join public.project_funds fund
  on fund.id = txn.project_fund_id
left join public.quotations quotation
  on quotation.id = fund.quotation_id
left join public.finance_working_fund_requests request
  on request.id = txn.working_fund_request_id
left join public.finance_categories finance_category
  on finance_category.id = txn.category_id
  and finance_category.organization_id = txn.organization_id
left join public.commission_summary_allocations allocation
  on allocation.id = txn.commission_allocation_id
  and allocation.organization_id = txn.organization_id
left join public.profiles profile
  on profile.id = allocation.recipient_user_id
left join public.profiles submitted_profile
  on submitted_profile.id = txn.submitted_by
left join public.profiles approved_profile
  on approved_profile.id = txn.approved_by
left join public.profiles reviewed_profile
  on reviewed_profile.id = txn.reviewed_by;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'production_cash_advance_requests'
  ) then
    alter publication supabase_realtime add table public.production_cash_advance_requests;
  end if;
end;
$$;

revoke all on function public.request_production_cash_advance(uuid, uuid, numeric, text) from public, anon;
grant execute on function public.request_production_cash_advance(uuid, uuid, numeric, text) to authenticated;
revoke all on function public.review_production_cash_advance(uuid, text, text) from public, anon;
grant execute on function public.review_production_cash_advance(uuid, text, text) to authenticated;
revoke all on function public.list_production_cash_advance_requests(uuid) from public, anon;
grant execute on function public.list_production_cash_advance_requests(uuid) to authenticated;
revoke all on function public.get_production_operator_details(uuid, uuid) from public, anon;
grant execute on function public.get_production_operator_details(uuid, uuid) to authenticated;
revoke all on function public.list_finance_production_box_maker_cashout_requests(uuid) from public, anon;
grant execute on function public.list_finance_production_box_maker_cashout_requests(uuid) to authenticated;
revoke all on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text) from public, anon;
grant execute on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text) to authenticated;
revoke all on function public.list_labor_payment_summary_projects(uuid) from public, anon;
grant execute on function public.list_labor_payment_summary_projects(uuid) to authenticated;
revoke all on function public.get_labor_payment_summary(uuid, uuid) from public, anon;
grant execute on function public.get_labor_payment_summary(uuid, uuid) to authenticated;

commit;
