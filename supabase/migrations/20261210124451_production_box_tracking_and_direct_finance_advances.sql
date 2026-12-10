-- Production Monitoring: project box tracking, progress, GM-reviewed edits,
-- and direct Finance advance requests.
--
-- The legacy tier and assignment payment model remains available for
-- historical records. New Production work uses the box-level records below.

begin;

alter table public.production_jobs
  add column if not exists production_completed_at timestamptz,
  add column if not exists production_completed_by uuid references auth.users(id) on delete set null;

create index if not exists production_jobs_org_completion_idx
  on public.production_jobs (organization_id, production_completed_at);

create table if not exists public.production_box_maker_boxes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  box_name text not null check (length(btrim(box_name)) between 1 and 160),
  quantity integer not null check (quantity > 0),
  completed_quantity integer not null default 0,
  labor_cost numeric(14,2) not null check (labor_cost >= 0),
  total_labor_cost numeric(14,2)
    generated always as (round(quantity::numeric * labor_cost, 2)) stored,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint production_box_maker_boxes_completed_quantity_check
    check (completed_quantity <= quantity)
);

create index if not exists production_box_maker_boxes_org_job_idx
  on public.production_box_maker_boxes (organization_id, production_job_id, assignment_id, created_at);
create index if not exists production_box_maker_boxes_assignment_idx
  on public.production_box_maker_boxes (assignment_id, created_at);

alter table public.production_cash_advance_requests
  alter column project_fund_id drop not null,
  add column if not exists box_id uuid,
  add column if not exists approval_path text not null default 'legacy_gm';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.production_cash_advance_requests'::regclass
      and conname = 'production_cash_advance_box_fk'
  ) then
    alter table public.production_cash_advance_requests
      add constraint production_cash_advance_box_fk
      foreign key (box_id)
      references public.production_box_maker_boxes(id)
      on delete restrict;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.production_cash_advance_requests'::regclass
      and conname = 'production_cash_advance_approval_path_check'
  ) then
    alter table public.production_cash_advance_requests
      add constraint production_cash_advance_approval_path_check
      check (approval_path in ('legacy_gm', 'direct_finance'));
  end if;
end;
$$;

create table if not exists public.production_box_edit_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  box_id uuid not null references public.production_box_maker_boxes(id) on delete restrict,
  current_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  proposed_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  proposed_box_name text not null check (length(btrim(proposed_box_name)) between 1 and 160),
  proposed_quantity integer not null check (proposed_quantity > 0),
  proposed_labor_cost numeric(14,2) not null check (proposed_labor_cost >= 0),
  request_note text not null check (length(btrim(request_note)) between 1 and 2000),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'needs_revision')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists production_box_edit_requests_pending_box_key
  on public.production_box_edit_requests (box_id)
  where status = 'pending';
create index if not exists production_box_edit_requests_org_status_idx
  on public.production_box_edit_requests (organization_id, status, requested_at desc);

create index if not exists production_cash_advance_box_queue_idx
  on public.production_cash_advance_requests (box_id, status, cashout_status, requested_at desc)
  where box_id is not null;

create unique index if not exists production_cash_advance_pending_box_key
  on public.production_cash_advance_requests (box_id)
  where box_id is not null
    and (
      status = 'pending'
      or (status = 'approved' and cashout_status = 'awaiting_cashout')
    );

alter table public.production_box_maker_boxes enable row level security;
alter table public.production_box_edit_requests enable row level security;
revoke all on public.production_box_maker_boxes from public, anon, authenticated;
revoke all on public.production_box_edit_requests from public, anon, authenticated;

-- The former stage guard prevented new box records from being added to
-- historical projects whose old status was completed or delivered. Stages are
-- no longer a Production Monitoring workflow boundary; the status values and
-- historical timestamps remain preserved.
drop trigger if exists production_project_tiers_final_stage_guard
  on public.production_project_tiers;
drop trigger if exists production_box_maker_assignments_final_stage_guard
  on public.production_box_maker_assignments;
drop trigger if exists production_assignment_tiers_final_stage_guard
  on public.production_box_maker_assignment_tiers;
drop trigger if exists production_cash_advance_requests_final_stage_guard
  on public.production_cash_advance_requests;

create or replace function public.assign_production_box_maker(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_box_maker_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_assignment_id uuid;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if not exists (
    select 1
    from public.production_jobs job
    where job.id = p_production_job_id
      and job.organization_id = p_organization_id
      and job.production_added_at is not null
      and job.production_completed_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;
  if not exists (
    select 1
    from public.production_box_makers maker
    where maker.id = p_box_maker_id
      and maker.organization_id = p_organization_id
      and maker.is_active
  ) then
    raise exception 'Select an active Box Maker';
  end if;

  select assignment.id
  into v_assignment_id
  from public.production_box_maker_assignments assignment
  where assignment.organization_id = p_organization_id
    and assignment.production_job_id = p_production_job_id
    and assignment.box_maker_id = p_box_maker_id
    and assignment.is_active
  for update;

  if v_assignment_id is not null then
    return v_assignment_id;
  end if;

  insert into public.production_box_maker_assignments (
    organization_id, production_job_id, box_maker_id,
    labor_cost, cash_advance, created_by, updated_by
  )
  values (
    p_organization_id, p_production_job_id, p_box_maker_id,
    0, 0, (select auth.uid()), (select auth.uid())
  )
  returning id into v_assignment_id;

  return v_assignment_id;
end;
$$;

create or replace function public.add_production_box_maker_boxes(
  p_organization_id uuid,
  p_assignment_id uuid,
  p_boxes jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_assignment public.production_box_maker_assignments%rowtype;
  v_item record;
  v_count integer := 0;
  v_name text;
  v_quantity integer;
  v_labor_cost numeric(14,2);
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select assignment.*
  into v_assignment
  from public.production_box_maker_assignments assignment
  where assignment.id = p_assignment_id
    and assignment.organization_id = p_organization_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'Box Maker assignment not found or already archived';
  end if;

  if jsonb_typeof(coalesce(p_boxes, '[]'::jsonb)) <> 'array'
    or jsonb_array_length(coalesce(p_boxes, '[]'::jsonb)) = 0 then
    raise exception 'Add at least one box';
  end if;
  if jsonb_array_length(p_boxes) > 100 then
    raise exception 'A maximum of 100 boxes can be added at one time';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text || ':' || v_assignment.production_job_id::text));

  for v_item in
    select *
    from jsonb_to_recordset(p_boxes) as item(
      box_name text,
      quantity integer,
      labor_cost numeric
    )
  loop
    v_name := nullif(btrim(coalesce(v_item.box_name, '')), '');
    v_quantity := v_item.quantity;
    v_labor_cost := round(coalesce(v_item.labor_cost, 0), 2);
    if v_name is null or length(v_name) > 160 then
      raise exception 'Box names must be between 1 and 160 characters';
    end if;
    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Box quantity must be greater than zero';
    end if;
    if v_labor_cost < 0 then
      raise exception 'Labor cost cannot be negative';
    end if;

    insert into public.production_box_maker_boxes (
      organization_id, production_job_id, assignment_id,
      box_name, quantity, labor_cost, created_by, updated_by
    )
    values (
      p_organization_id, v_assignment.production_job_id, v_assignment.id,
      v_name, v_quantity, v_labor_cost, (select auth.uid()), (select auth.uid())
    );
    v_count := v_count + 1;
  end loop;

  -- Existing legacy assignments may already contain paid history that has no
  -- box row. Never lower their assignment labor cost while attaching new box
  -- records; new assignments start at zero and become the sum of their boxes.
  update public.production_box_maker_assignments assignment
  set labor_cost = greatest(
        assignment.labor_cost,
        assignment.cash_advance,
        coalesce((
          select sum(box.total_labor_cost)
          from public.production_box_maker_boxes box
          where box.assignment_id = assignment.id
        ), 0)
      ),
      updated_by = (select auth.uid()),
      updated_at = now()
  where assignment.id = v_assignment.id;

  return v_count;
end;
$$;

create or replace function public.update_production_box_progress(
  p_organization_id uuid,
  p_box_id uuid,
  p_completed_quantity integer
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_box public.production_box_maker_boxes%rowtype;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = p_box_id
    and box.organization_id = p_organization_id
  for update;
  if not found then
    raise exception 'Box not found';
  end if;
  if p_completed_quantity is null
    or p_completed_quantity < 0
    or p_completed_quantity > v_box.quantity then
    raise exception 'Completed quantity must be between zero and the planned quantity';
  end if;

  update public.production_box_maker_boxes box
  set completed_quantity = p_completed_quantity,
      updated_by = (select auth.uid()),
      updated_at = now()
  where box.id = v_box.id;
end;
$$;

create or replace function public.submit_production_box_edit_request(
  p_organization_id uuid,
  p_box_id uuid,
  p_box_name text,
  p_quantity integer,
  p_labor_cost numeric,
  p_target_assignment_id uuid,
  p_request_note text
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_box public.production_box_maker_boxes%rowtype;
  v_target public.production_box_maker_assignments%rowtype;
  v_name text := nullif(btrim(coalesce(p_box_name, '')), '');
  v_labor_cost numeric(14,2) := round(coalesce(p_labor_cost, 0), 2);
  v_id uuid;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if v_name is null or length(v_name) > 160 then
    raise exception 'Box names must be between 1 and 160 characters';
  end if;
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Box quantity must be greater than zero';
  end if;
  if v_labor_cost < 0 then
    raise exception 'Labor cost cannot be negative';
  end if;
  if nullif(btrim(coalesce(p_request_note, '')), '') is null
    or length(btrim(p_request_note)) > 2000 then
    raise exception 'A request note between 1 and 2000 characters is required';
  end if;

  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = p_box_id
    and box.organization_id = p_organization_id
  for update;
  if not found then
    raise exception 'Box not found';
  end if;
  if p_quantity < v_box.completed_quantity then
    raise exception 'Planned quantity cannot be lower than completed quantity';
  end if;
  if exists (
    select 1
    from public.production_box_edit_requests request
    where request.box_id = v_box.id
      and request.status = 'pending'
  ) then
    raise exception 'This box already has an edit request awaiting GM review';
  end if;
  if exists (
    select 1
    from public.production_cash_advance_requests request
    where request.box_id = v_box.id
      and (
        request.status = 'pending'
        or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
      )
  ) then
    raise exception 'Box edits are locked while an advance request is awaiting Finance cashout';
  end if;

  select assignment.*
  into v_target
  from public.production_box_maker_assignments assignment
  where assignment.id = coalesce(p_target_assignment_id, v_box.assignment_id)
    and assignment.organization_id = p_organization_id
    and assignment.production_job_id = v_box.production_job_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'Select an active Box Maker from this project';
  end if;

  if v_box.box_name = v_name
    and v_box.quantity = p_quantity
    and v_box.labor_cost = v_labor_cost
    and v_box.assignment_id = v_target.id then
    raise exception 'No box changes were requested';
  end if;

  insert into public.production_box_edit_requests (
    organization_id, production_job_id, box_id,
    current_assignment_id, proposed_assignment_id,
    proposed_box_name, proposed_quantity, proposed_labor_cost,
    request_note, requested_by
  )
  values (
    p_organization_id, v_box.production_job_id, v_box.id,
    v_box.assignment_id, v_target.id,
    v_name, p_quantity, v_labor_cost,
    btrim(p_request_note), (select auth.uid())
  )
  returning id into v_id;

  return v_id;
end;
$$;

drop function if exists public.list_production_box_edit_requests(uuid);
create function public.list_production_box_edit_requests(
  p_organization_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  box_id uuid,
  quotation_no text,
  project_name text,
  current_assignment_id uuid,
  proposed_assignment_id uuid,
  box_name text,
  current_box_maker_name text,
  proposed_box_maker_name text,
  quantity integer,
  completed_quantity integer,
  proposed_quantity integer,
  labor_cost numeric,
  proposed_labor_cost numeric,
  request_note text,
  requested_by uuid,
  requester_name text,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not private.has_general_manager_role(p_organization_id) then
    raise exception 'Only the General Manager can review Production box edits';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.box_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    request.current_assignment_id,
    request.proposed_assignment_id,
    box.box_name,
    current_maker.name,
    proposed_maker.name,
    box.quantity,
    box.completed_quantity,
    request.proposed_quantity,
    box.labor_cost,
    request.proposed_labor_cost,
    request.request_note,
    request.requested_by,
    coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
    request.requested_at
  from public.production_box_edit_requests request
  join public.production_box_maker_boxes box
    on box.id = request.box_id
   and box.organization_id = p_organization_id
  join public.production_box_maker_assignments current_assignment
    on current_assignment.id = request.current_assignment_id
  join public.production_box_makers current_maker
    on current_maker.id = current_assignment.box_maker_id
  join public.production_box_maker_assignments proposed_assignment
    on proposed_assignment.id = request.proposed_assignment_id
  join public.production_box_makers proposed_maker
    on proposed_maker.id = proposed_assignment.box_maker_id
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.profiles profile on profile.id = request.requested_by
  where request.organization_id = p_organization_id
    and request.status = 'pending'
  order by request.requested_at, request.id;
end;
$$;

create or replace function public.review_production_box_edit_request(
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
  v_request public.production_box_edit_requests%rowtype;
  v_box public.production_box_maker_boxes%rowtype;
  v_target public.production_box_maker_assignments%rowtype;
  v_old_assignment_id uuid;
begin
  select request.*
  into v_request
  from public.production_box_edit_requests request
  where request.id = p_request_id
  for update;
  if not found then
    raise exception 'Production box edit request not found';
  end if;
  if not private.has_general_manager_role(v_request.organization_id) then
    raise exception 'Only the General Manager can review Production box edits';
  end if;
  if p_decision not in ('approved', 'rejected', 'needs_revision')
    or v_request.status <> 'pending' then
    raise exception 'This Production box edit request is no longer awaiting review';
  end if;
  if length(btrim(coalesce(p_decision_note, ''))) > 2000 then
    raise exception 'The decision note cannot exceed 2000 characters';
  end if;
  if p_decision in ('rejected', 'needs_revision')
    and nullif(btrim(coalesce(p_decision_note, '')), '') is null then
    raise exception 'A decision note is required';
  end if;

  if p_decision <> 'approved' then
    update public.production_box_edit_requests request
    set status = p_decision,
        decided_by = (select auth.uid()),
        decided_at = now(),
        decision_note = nullif(btrim(p_decision_note), ''),
        updated_at = now()
    where request.id = v_request.id;
    return;
  end if;

  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = v_request.box_id
    and box.organization_id = v_request.organization_id
  for update;
  if not found then
    raise exception 'The Production box no longer exists';
  end if;
  if v_request.proposed_quantity < v_box.completed_quantity then
    raise exception 'The approved quantity cannot be lower than completed quantity';
  end if;
  if exists (
    select 1
    from public.production_cash_advance_requests payment
    where payment.box_id = v_box.id
      and (
        payment.status = 'pending'
        or (payment.status = 'approved' and payment.cashout_status = 'awaiting_cashout')
      )
  ) then
    raise exception 'The box cannot be edited while an advance request is awaiting Finance cashout';
  end if;

  select assignment.*
  into v_target
  from public.production_box_maker_assignments assignment
  where assignment.id = v_request.proposed_assignment_id
    and assignment.organization_id = v_request.organization_id
    and assignment.production_job_id = v_box.production_job_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'The requested Box Maker assignment is no longer active';
  end if;

  v_old_assignment_id := v_box.assignment_id;
  update public.production_box_maker_boxes box
  set assignment_id = v_target.id,
      box_name = v_request.proposed_box_name,
      quantity = v_request.proposed_quantity,
      labor_cost = v_request.proposed_labor_cost,
      updated_by = (select auth.uid()),
      updated_at = now()
  where box.id = v_box.id;

  -- Recompute only assignments that have box rows. An old assignment with no
  -- box rows keeps its legacy labor total and paid history.
  update public.production_box_maker_assignments assignment
  set labor_cost = greatest(
        assignment.cash_advance,
        coalesce((
          select sum(box.total_labor_cost)
          from public.production_box_maker_boxes box
          where box.assignment_id = assignment.id
        ), 0)
      ),
      updated_by = (select auth.uid()),
      updated_at = now()
  where assignment.id in (v_old_assignment_id, v_target.id)
    and exists (
      select 1
      from public.production_box_maker_boxes box
      where box.assignment_id = assignment.id
    );

  update public.production_box_edit_requests request
  set status = 'approved',
      decided_by = (select auth.uid()),
      decided_at = now(),
      decision_note = nullif(btrim(p_decision_note), ''),
      updated_at = now()
  where request.id = v_request.id;
end;
$$;

create or replace function public.request_production_box_advances(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_items jsonb,
  p_note text
)
returns uuid[]
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_item record;
  v_box public.production_box_maker_boxes%rowtype;
  v_request_id uuid;
  v_amount numeric(14,2);
  v_paid numeric(14,2);
  v_pending numeric(14,2);
  v_remaining numeric(14,2);
  v_ids uuid[] := '{}'::uuid[];
  v_count integer := 0;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if not exists (
    select 1
    from public.production_jobs job
    where job.id = p_production_job_id
      and job.organization_id = p_organization_id
      and job.production_added_at is not null
      and job.production_completed_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array'
    or jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then
    raise exception 'Add at least one advance amount';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null
    or length(btrim(p_note)) > 2000 then
    raise exception 'A shared request note between 1 and 2000 characters is required';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(box_id uuid, requested_amount numeric)
    group by item.box_id
    having count(*) > 1
  ) then
    raise exception 'Each box can appear only once in an advance request';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text || ':' || p_production_job_id::text));

  for v_item in
    select *
    from jsonb_to_recordset(p_items) as item(box_id uuid, requested_amount numeric)
    order by item.box_id
  loop
    v_amount := round(coalesce(v_item.requested_amount, 0), 2);
    if v_amount <= 0 then
      raise exception 'Each requested amount must be greater than zero';
    end if;

    select box.*
    into v_box
    from public.production_box_maker_boxes box
    where box.id = v_item.box_id
      and box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id
  for update;
    if not found then
      raise exception 'One or more selected boxes are not part of this project';
    end if;

    if exists (
      select 1
      from public.production_cash_advance_requests request
      where request.box_id = v_box.id
        and (
          request.status = 'pending'
          or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
        )
    ) then
      raise exception 'One or more selected boxes already has an advance awaiting Finance cashout';
    end if;

    select round(coalesce(sum(coalesce(request.approved_amount, request.requested_amount)), 0), 2)
    into v_paid
    from public.production_cash_advance_requests request
    where request.box_id = v_box.id
      and request.status = 'approved'
      and request.cashout_status = 'paid';

    select round(coalesce(sum(coalesce(request.approved_amount, request.requested_amount)), 0), 2)
    into v_pending
    from public.production_cash_advance_requests request
    where request.box_id = v_box.id
      and (
        request.status = 'pending'
        or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
      );

    v_remaining := greatest(round(v_box.total_labor_cost - v_paid - v_pending, 2), 0);
    if v_amount > v_remaining + 0.001 then
      raise exception 'A requested amount exceeds the selected box remaining amount';
    end if;

    insert into public.production_cash_advance_requests (
      organization_id, production_job_id, assignment_id, box_id, project_fund_id,
      requested_amount, approved_amount, status, approval_path,
      request_note, requested_by, decided_by, decided_at, decision_note,
      cashout_status
    )
    values (
      p_organization_id, p_production_job_id, v_box.assignment_id, v_box.id, null,
      v_amount, v_amount, 'approved', 'direct_finance',
      btrim(p_note), (select auth.uid()), (select auth.uid()), now(),
      'Direct Finance request; GM payment approval is not required.',
      'awaiting_cashout'
    )
    returning id into v_request_id;

    v_ids := array_append(v_ids, v_request_id);
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'Add at least one positive advance amount';
  end if;

  return v_ids;
end;
$$;

drop function if exists public.get_production_operator_details(uuid, uuid);
create function public.get_production_operator_details(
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
          'balance', greatest(round(assignment.labor_cost - assignment.cash_advance, 2), 0),
          'due_date', assignment.due_date,
          'status', case
            when not exists (
              select 1 from public.production_box_maker_boxes box
              where box.assignment_id = assignment.id
            ) then 'Not Started'
            when not exists (
              select 1 from public.production_box_maker_boxes box
              where box.assignment_id = assignment.id
                and box.completed_quantity < box.quantity
            ) then 'Completed'
            when exists (
              select 1 from public.production_box_maker_boxes box
              where box.assignment_id = assignment.id
                and box.completed_quantity > 0
            ) then 'In Progress'
            else 'Not Started'
          end,
          'boxes', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', box.id,
                'box_name', box.box_name,
                'quantity', box.quantity,
                'completed_quantity', box.completed_quantity,
                'remaining_quantity', box.quantity - box.completed_quantity,
                'labor_cost', box.labor_cost,
                'total_labor_cost', box.total_labor_cost,
                'paid_amount', coalesce((
                  select sum(coalesce(request.approved_amount, request.requested_amount))
                  from public.production_cash_advance_requests request
                  where request.box_id = box.id
                    and request.status = 'approved'
                    and request.cashout_status = 'paid'
                ), 0)::numeric(14,2),
                'pending_amount', coalesce((
                  select sum(coalesce(request.approved_amount, request.requested_amount))
                  from public.production_cash_advance_requests request
                  where request.box_id = box.id
                    and (
                      request.status = 'pending'
                      or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
                    )
                ), 0)::numeric(14,2),
                'remaining_amount', greatest(round(
                  box.total_labor_cost
                  - coalesce((
                    select sum(coalesce(request.approved_amount, request.requested_amount))
                    from public.production_cash_advance_requests request
                    where request.box_id = box.id
                      and request.status = 'approved'
                      and request.cashout_status = 'paid'
                  ), 0)
                  - coalesce((
                    select sum(coalesce(request.approved_amount, request.requested_amount))
                    from public.production_cash_advance_requests request
                    where request.box_id = box.id
                      and (
                        request.status = 'pending'
                        or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
                      )
                  ), 0), 2), 0),
                'status', case
                  when box.completed_quantity = 0 then 'Not Started'
                  when box.completed_quantity >= box.quantity then 'Completed'
                  else 'In Progress'
                end,
                'assignment_id', box.assignment_id,
                'box_maker_name', maker.name
              )
              order by box.created_at, box.id
            )
            from public.production_box_maker_boxes box
            where box.assignment_id = assignment.id
          ), '[]'::jsonb)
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
          'box_id', request.box_id,
          'box_name', box.box_name,
          'requested_amount', request.requested_amount,
          'approved_amount', request.approved_amount,
          'status', request.status,
          'approval_path', request.approval_path,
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
            when request.cashout_status = 'paid' and request.box_id is not null then greatest(round(
              box.total_labor_cost - coalesce((
                select sum(coalesce(previous_request.approved_amount, previous_request.requested_amount))
                from public.production_cash_advance_requests previous_request
                where previous_request.box_id = request.box_id
                  and previous_request.status = 'approved'
                  and previous_request.cashout_status = 'paid'
                  and (
                    previous_request.cashout_completed_at < request.cashout_completed_at
                    or (
                      previous_request.cashout_completed_at = request.cashout_completed_at
                      and previous_request.id <= request.id
                    )
                  )
              ), 0), 2), 0)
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
      left join public.production_box_maker_boxes box
        on box.id = request.box_id
      left join public.profiles profile on profile.id = request.requested_by
      where request.organization_id = p_organization_id
        and request.production_job_id = p_production_job_id
    ), '[]'::jsonb)
  );
end;
$$;

drop function if exists public.list_finance_production_box_maker_cashout_requests(uuid);
create function public.list_finance_production_box_maker_cashout_requests(
  p_organization_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  box_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  project_type text,
  box_maker_name text,
  box_name text,
  planned_quantity integer,
  completed_quantity integer,
  labor_cost numeric,
  box_total_labor_cost numeric,
  paid_amount numeric,
  box_paid_amount numeric,
  payment_amount numeric,
  box_remaining_amount numeric,
  request_note text,
  requested_at timestamptz,
  approved_at timestamptz,
  approved_by_name text,
  approval_path text,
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
    request.box_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    maker.name,
    box.box_name,
    box.quantity,
    box.completed_quantity,
    assignment.labor_cost,
    box.total_labor_cost,
    case when box.id is null then assignment.cash_advance else coalesce((
      select sum(coalesce(previous.approved_amount, previous.requested_amount))
      from public.production_cash_advance_requests previous
      where previous.box_id = box.id
        and previous.status = 'approved'
        and previous.cashout_status = 'paid'
    ), 0) end,
    case when box.id is null then null else coalesce((
      select sum(coalesce(previous.approved_amount, previous.requested_amount))
      from public.production_cash_advance_requests previous
      where previous.box_id = box.id
        and previous.status = 'approved'
        and previous.cashout_status = 'paid'
    ), 0) end,
    coalesce(request.approved_amount, request.requested_amount),
    case when box.id is null then null else greatest(round(
      box.total_labor_cost - coalesce((
        select sum(coalesce(previous.approved_amount, previous.requested_amount))
        from public.production_cash_advance_requests previous
        where previous.box_id = box.id
          and previous.status = 'approved'
          and previous.cashout_status = 'paid'
      ), 0), 2), 0) end,
    request.request_note,
    request.requested_at,
    request.decided_at,
    coalesce(nullif(btrim(profile.full_name), ''), 'Production Manager'),
    request.approval_path,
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
  left join public.production_box_maker_boxes box
    on box.id = request.box_id
  left join public.profiles profile on profile.id = request.decided_by
  where request.organization_id = p_organization_id
    and request.project_fund_id is null
    and request.status = 'approved'
    and request.cashout_status = 'awaiting_cashout'
  order by quotation.quotation_no, maker.name, box.box_name, request.requested_at, request.id;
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
  if extract(isodow from (now() at time zone 'Asia/Manila')) not in (2, 5) then
    raise exception 'Box Maker cashout is available on Tuesdays and Fridays only';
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
      organization_id, transaction_kind, amount, transaction_date,
      category, reference_number, note,
      source_production_cash_advance_id, submitted_by
    )
    values (
      p_organization_id, 'operating_cash_out', v_amount,
      (now() at time zone 'Asia/Manila')::date,
      'Box Maker Payment', v_reference,
      coalesce(v_note, v_request.request_note),
      v_request.id, v_actor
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

  return v_batch_id;
end;
$$;

revoke all on function public.assign_production_box_maker(uuid, uuid, uuid) from public, anon;
grant execute on function public.assign_production_box_maker(uuid, uuid, uuid) to authenticated;
revoke all on function public.add_production_box_maker_boxes(uuid, uuid, jsonb) from public, anon;
grant execute on function public.add_production_box_maker_boxes(uuid, uuid, jsonb) to authenticated;
revoke all on function public.update_production_box_progress(uuid, uuid, integer) from public, anon;
grant execute on function public.update_production_box_progress(uuid, uuid, integer) to authenticated;
revoke all on function public.submit_production_box_edit_request(uuid, uuid, text, integer, numeric, uuid, text) from public, anon;
grant execute on function public.submit_production_box_edit_request(uuid, uuid, text, integer, numeric, uuid, text) to authenticated;
revoke all on function public.list_production_box_edit_requests(uuid) from public, anon;
grant execute on function public.list_production_box_edit_requests(uuid) to authenticated;
revoke all on function public.review_production_box_edit_request(uuid, text, text) from public, anon;
grant execute on function public.review_production_box_edit_request(uuid, text, text) to authenticated;
revoke all on function public.request_production_box_advances(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.request_production_box_advances(uuid, uuid, jsonb, text) to authenticated;
revoke all on function public.get_production_operator_details(uuid, uuid) from public, anon;
grant execute on function public.get_production_operator_details(uuid, uuid) to authenticated;
revoke all on function public.list_finance_production_box_maker_cashout_requests(uuid) from public, anon;
grant execute on function public.list_finance_production_box_maker_cashout_requests(uuid) to authenticated;
revoke all on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text) from public, anon;
grant execute on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text) to authenticated;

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
      and tablename = 'production_box_maker_boxes'
  ) then
    alter publication supabase_realtime add table public.production_box_maker_boxes;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'production_box_edit_requests'
  ) then
    alter publication supabase_realtime add table public.production_box_edit_requests;
  end if;
end;
$$;

commit;
