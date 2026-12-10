-- Production Monitoring: Box Maker-first history, delivery-aware project state,
-- and audited partial Box Maker transfers.

begin;

-- A fully transferred source segment can legitimately have zero remaining
-- quantity. Keep that source row as the immutable audit anchor instead of
-- deleting it or rewriting its assignment history.
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname as constraint_name
    from pg_catalog.pg_constraint
    where conrelid = 'public.production_box_maker_boxes'::regclass
      and contype = 'c'
      and pg_catalog.pg_get_constraintdef(oid) like '%quantity > 0%'
  loop
    execute format(
      'alter table public.production_box_maker_boxes drop constraint %I',
      v_constraint.constraint_name
    );
  end loop;

  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conrelid = 'public.production_box_maker_boxes'::regclass
      and conname = 'production_box_maker_boxes_quantity_nonnegative'
  ) then
    alter table public.production_box_maker_boxes
      add constraint production_box_maker_boxes_quantity_nonnegative
      check (quantity >= 0);
  end if;
end;
$$;

create table if not exists public.production_box_transfer_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  source_box_id uuid not null references public.production_box_maker_boxes(id) on delete restrict,
  source_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  target_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  transfer_quantity integer not null check (transfer_quantity > 0),
  box_name text not null check (length(btrim(box_name)) between 1 and 160),
  labor_cost numeric(14,2) not null check (labor_cost >= 0),
  request_note text not null check (length(btrim(request_note)) between 1 and 2000),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'needs_revision')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(btrim(decision_note)) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists production_box_transfer_pending_box_key
  on public.production_box_transfer_requests (source_box_id)
  where status = 'pending';
create index if not exists production_box_transfer_requests_org_status_idx
  on public.production_box_transfer_requests (organization_id, status, requested_at desc);
create index if not exists production_box_transfer_requests_job_idx
  on public.production_box_transfer_requests (production_job_id, requested_at desc);

create table if not exists public.production_box_maker_box_transfers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete restrict,
  request_id uuid not null unique references public.production_box_transfer_requests(id) on delete restrict,
  source_box_id uuid not null references public.production_box_maker_boxes(id) on delete restrict,
  target_box_id uuid not null references public.production_box_maker_boxes(id) on delete restrict,
  source_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  target_assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  box_name text not null,
  transfer_quantity integer not null check (transfer_quantity > 0),
  labor_cost numeric(14,2) not null check (labor_cost >= 0),
  transfer_note text not null check (length(btrim(transfer_note)) between 1 and 2000),
  transferred_by uuid not null references auth.users(id) on delete restrict,
  transferred_at timestamptz not null default now()
);

create index if not exists production_box_transfers_org_job_idx
  on public.production_box_maker_box_transfers (organization_id, production_job_id, transferred_at desc);
create index if not exists production_box_transfers_source_box_idx
  on public.production_box_maker_box_transfers (source_box_id, transferred_at desc);
create index if not exists production_box_transfers_target_box_idx
  on public.production_box_maker_box_transfers (target_box_id, transferred_at desc);

alter table public.production_box_transfer_requests enable row level security;
alter table public.production_box_maker_box_transfers enable row level security;
revoke all on public.production_box_transfer_requests,
  public.production_box_maker_box_transfers
from public, anon, authenticated;

create or replace function private.can_view_production_payment_details(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_production_operations(p_organization_id)
    or exists (
      select 1
      from public.organization_members member
      where member.organization_id = p_organization_id
        and member.user_id = (select auth.uid())
        and member.role::text = any (array['super_admin', 'owner', 'admin', 'accountant'])
    )
    or exists (
      select 1
      from public.organization_member_capabilities capability
      where capability.organization_id = p_organization_id
        and capability.user_id = (select auth.uid())
        and capability.capability::text = 'revised_finance'
    );
$$;

revoke all on function private.can_view_production_payment_details(uuid) from public, anon;
grant execute on function private.can_view_production_payment_details(uuid) to authenticated;

-- A box assignment is now immutable. A transfer creates a successor box
-- segment, so completed, delivered, and paid history never changes owners.
create or replace function private.prevent_production_box_assignment_rewrite()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.assignment_id is distinct from old.assignment_id then
    raise exception 'Use the Box Maker transfer workflow to move remaining work';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_production_box_assignment_rewrite() from public, anon, authenticated;
drop trigger if exists production_box_assignment_immutable on public.production_box_maker_boxes;
create trigger production_box_assignment_immutable
before update of assignment_id on public.production_box_maker_boxes
for each row execute function private.prevent_production_box_assignment_rewrite();

create or replace function private.prevent_production_box_assignment_edit_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.current_assignment_id is distinct from new.proposed_assignment_id then
    raise exception 'Use the Box Maker transfer workflow to move remaining work';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_production_box_assignment_edit_request() from public, anon, authenticated;
drop trigger if exists production_box_assignment_edit_request_immutable
  on public.production_box_edit_requests;
create trigger production_box_assignment_edit_request_immutable
before insert or update of current_assignment_id, proposed_assignment_id
on public.production_box_edit_requests
for each row execute function private.prevent_production_box_assignment_edit_request();

create or replace function public.submit_production_box_transfer_request(
  p_organization_id uuid,
  p_box_id uuid,
  p_target_assignment_id uuid,
  p_transfer_quantity integer,
  p_request_note text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_job public.production_jobs%rowtype;
  v_box public.production_box_maker_boxes%rowtype;
  v_target public.production_box_maker_assignments%rowtype;
  v_paid_amount numeric(14,2);
  v_id uuid;
begin
  if v_actor is null or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_transfer_quantity is null or p_transfer_quantity <= 0 then
    raise exception 'Transfer quantity must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_request_note, '')), '') is null
    or length(btrim(p_request_note)) > 2000 then
    raise exception 'A transfer reason between 1 and 2000 characters is required';
  end if;

  select job.*
  into v_job
  from public.production_jobs job
  where job.id = (
    select box.production_job_id
    from public.production_box_maker_boxes box
    where box.id = p_box_id
      and box.organization_id = p_organization_id
  )
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.production_completed_at is not null then
    raise exception 'Reopen Production before transferring remaining work';
  end if;

  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = p_box_id
    and box.organization_id = p_organization_id
    and box.production_job_id = v_job.id
  for update;
  if not found then
    raise exception 'Box not found';
  end if;
  if not exists (
    select 1
    from public.production_box_maker_assignments assignment
    where assignment.id = v_box.assignment_id
      and assignment.organization_id = p_organization_id
      and assignment.production_job_id = v_job.id
      and assignment.is_active
  ) then
    raise exception 'The source Box Maker assignment is archived';
  end if;
  if p_transfer_quantity > v_box.quantity - v_box.completed_quantity then
    raise exception 'Transfer quantity cannot exceed the remaining quantity to make';
  end if;
  if exists (
    select 1
    from public.production_box_transfer_requests request
    where request.source_box_id = v_box.id
      and request.status = 'pending'
  ) then
    raise exception 'This box already has a transfer request awaiting GM review';
  end if;
  if exists (
    select 1
    from public.production_box_edit_requests request
    where request.box_id = v_box.id
      and request.status = 'pending'
  ) then
    raise exception 'Finish or cancel the pending box edit before requesting a transfer';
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
    raise exception 'Transfer is locked while this box has an advance awaiting Finance cashout';
  end if;

  select assignment.*
  into v_target
  from public.production_box_maker_assignments assignment
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = p_organization_id
   and maker.is_active
  where assignment.id = p_target_assignment_id
    and assignment.organization_id = p_organization_id
    and assignment.production_job_id = v_job.id
    and assignment.is_active
    and assignment.id <> v_box.assignment_id
  for update;
  if not found then
    raise exception 'Select another active Box Maker from this project';
  end if;

  select coalesce(sum(coalesce(request.approved_amount, request.requested_amount)), 0)::numeric(14,2)
  into v_paid_amount
  from public.production_cash_advance_requests request
  where request.box_id = v_box.id
    and request.status = 'approved'
    and request.cashout_status = 'paid';
  if v_paid_amount > round((v_box.quantity - p_transfer_quantity)::numeric * v_box.labor_cost, 2) + 0.01 then
    raise exception 'Transfer quantity would leave the original Box Maker overpaid';
  end if;

  insert into public.production_box_transfer_requests (
    organization_id, production_job_id, source_box_id,
    source_assignment_id, target_assignment_id, transfer_quantity,
    box_name, labor_cost, request_note, requested_by
  )
  values (
    p_organization_id, v_job.id, v_box.id,
    v_box.assignment_id, v_target.id, p_transfer_quantity,
    v_box.box_name, v_box.labor_cost, btrim(p_request_note), v_actor
  )
  returning id into v_id;

  insert into public.production_job_activity (
    organization_id, production_job_id, action, note, actor_id
  )
  values (
    p_organization_id,
    v_job.id,
    'production_box_transfer_requested',
    format('Transfer requested: %s unit(s) of %s to another Box Maker', p_transfer_quantity, v_box.box_name),
    v_actor
  );

  return v_id;
end;
$$;

revoke all on function public.submit_production_box_transfer_request(uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function public.submit_production_box_transfer_request(uuid, uuid, uuid, integer, text) to authenticated;

create or replace function public.list_production_box_transfer_requests(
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
  current_quantity integer,
  completed_quantity integer,
  delivered_quantity integer,
  transfer_quantity integer,
  labor_cost numeric,
  request_note text,
  requested_by uuid,
  requester_name text,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_general_manager_role(p_organization_id) then
    raise exception 'Only the General Manager can review Production Box Maker transfers';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.source_box_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    request.source_assignment_id,
    request.target_assignment_id,
    request.box_name,
    source_maker.name,
    target_maker.name,
    box.quantity,
    box.completed_quantity,
    coalesce(delivered.delivered_quantity, 0)::integer,
    request.transfer_quantity,
    request.labor_cost,
    request.request_note,
    request.requested_by,
    coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
    request.requested_at
  from public.production_box_transfer_requests request
  join public.production_box_maker_boxes box
    on box.id = request.source_box_id
   and box.organization_id = p_organization_id
  join public.production_box_maker_assignments source_assignment
    on source_assignment.id = request.source_assignment_id
  join public.production_box_maker_assignments target_assignment
    on target_assignment.id = request.target_assignment_id
  join public.production_box_makers source_maker
    on source_maker.id = source_assignment.box_maker_id
  join public.production_box_makers target_maker
    on target_maker.id = target_assignment.box_maker_id
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.profiles profile on profile.id = request.requested_by
  left join lateral (
    select coalesce(sum(item.delivered_quantity), 0)::integer as delivered_quantity
    from public.production_delivery_items item
    join public.production_delivery_batches delivery
      on delivery.id = item.delivery_batch_id
     and delivery.organization_id = p_organization_id
     and delivery.status = 'confirmed'
    where item.box_id = box.id
  ) delivered on true
  where request.organization_id = p_organization_id
    and request.status = 'pending'
  order by request.requested_at, request.id;
end;
$$;

revoke all on function public.list_production_box_transfer_requests(uuid) from public, anon;
grant execute on function public.list_production_box_transfer_requests(uuid) to authenticated;

drop function if exists public.review_production_box_transfer_request(uuid, text, text);

create or replace function public.review_production_box_transfer_request(
  p_request_id uuid,
  p_decision text,
  p_decision_note text default null,
  p_labor_cost numeric default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.production_box_transfer_requests%rowtype;
  v_job public.production_jobs%rowtype;
  v_source public.production_box_maker_boxes%rowtype;
  v_target public.production_box_maker_assignments%rowtype;
  v_target_box_id uuid;
  v_paid_amount numeric(14,2);
  v_new_quantity integer;
  v_transfer_labor_cost numeric(14,2);
  v_actor uuid := (select auth.uid());
begin
  select request.*
  into v_request
  from public.production_box_transfer_requests request
  where request.id = p_request_id
  for update;
  if not found then
    raise exception 'Production Box Maker transfer request not found';
  end if;
  if not private.has_general_manager_role(v_request.organization_id) then
    raise exception 'Only the General Manager can review Production Box Maker transfers';
  end if;
  if p_decision not in ('approved', 'rejected', 'needs_revision')
    or v_request.status <> 'pending' then
    raise exception 'This transfer request is no longer awaiting review';
  end if;
  if length(btrim(coalesce(p_decision_note, ''))) > 2000 then
    raise exception 'The decision note cannot exceed 2000 characters';
  end if;
  if p_decision in ('rejected', 'needs_revision')
    and nullif(btrim(coalesce(p_decision_note, '')), '') is null then
    raise exception 'A decision note is required';
  end if;
  if p_decision = 'approved'
    and p_labor_cost is not null
    and (p_labor_cost < 0 or p_labor_cost = 'NaN'::numeric) then
    raise exception 'The transfer labor cost cannot be negative';
  end if;
  v_transfer_labor_cost := coalesce(p_labor_cost, v_request.labor_cost);

  if p_decision <> 'approved' then
    update public.production_box_transfer_requests request
    set status = p_decision,
        decided_by = v_actor,
        decided_at = now(),
        decision_note = nullif(btrim(p_decision_note), ''),
        updated_at = now()
    where request.id = v_request.id;
    return;
  end if;

  select job.*
  into v_job
  from public.production_jobs job
  where job.id = v_request.production_job_id
    and job.organization_id = v_request.organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.production_completed_at is not null then
    raise exception 'Reopen Production before approving this transfer';
  end if;

  select box.*
  into v_source
  from public.production_box_maker_boxes box
  where box.id = v_request.source_box_id
    and box.organization_id = v_request.organization_id
    and box.production_job_id = v_request.production_job_id
  for update;
  if not found then
    raise exception 'The source Production box no longer exists';
  end if;
  if v_source.assignment_id <> v_request.source_assignment_id then
    raise exception 'The source Box Maker assignment changed; review the transfer again';
  end if;
  if not exists (
    select 1
    from public.production_box_maker_assignments assignment
    where assignment.id = v_source.assignment_id
      and assignment.organization_id = v_request.organization_id
      and assignment.production_job_id = v_request.production_job_id
      and assignment.is_active
  ) then
    raise exception 'The source Box Maker assignment is archived';
  end if;
  if v_request.transfer_quantity > v_source.quantity - v_source.completed_quantity then
    raise exception 'The requested transfer quantity is no longer available';
  end if;
  if exists (
    select 1
    from public.production_cash_advance_requests payment
    where payment.box_id = v_source.id
      and (
        payment.status = 'pending'
        or (payment.status = 'approved' and payment.cashout_status = 'awaiting_cashout')
      )
  ) then
    raise exception 'Transfer is locked while this box has an advance awaiting Finance cashout';
  end if;
  if exists (
    select 1
    from public.production_box_edit_requests request
    where request.box_id = v_source.id
      and request.status = 'pending'
  ) then
    raise exception 'Finish or cancel the pending box edit before approving this transfer';
  end if;

  select assignment.*
  into v_target
  from public.production_box_maker_assignments assignment
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = v_request.organization_id
   and maker.is_active
  where assignment.id = v_request.target_assignment_id
    and assignment.organization_id = v_request.organization_id
    and assignment.production_job_id = v_request.production_job_id
    and assignment.is_active
    and assignment.id <> v_source.assignment_id
  for update;
  if not found then
    raise exception 'The requested target Box Maker assignment is no longer active';
  end if;

  v_new_quantity := v_source.quantity - v_request.transfer_quantity;
  select coalesce(sum(coalesce(request.approved_amount, request.requested_amount)), 0)::numeric(14,2)
  into v_paid_amount
  from public.production_cash_advance_requests request
  where request.box_id = v_source.id
    and request.status = 'approved'
    and request.cashout_status = 'paid';
  if v_paid_amount > round(v_new_quantity::numeric * v_source.labor_cost, 2) + 0.01 then
    raise exception 'Transfer quantity would leave the original Box Maker overpaid';
  end if;

  update public.production_box_maker_boxes box
  set quantity = v_new_quantity,
      updated_by = v_actor,
      updated_at = now()
  where box.id = v_source.id;

  insert into public.production_box_maker_boxes (
    organization_id, production_job_id, assignment_id,
    box_name, quantity, completed_quantity, labor_cost,
    created_by, updated_by
  )
  values (
    v_request.organization_id,
    v_request.production_job_id,
    v_target.id,
    v_source.box_name,
    v_request.transfer_quantity,
    0,
     v_transfer_labor_cost,
    v_actor,
    v_actor
  )
  returning id into v_target_box_id;

  update public.production_box_maker_assignments assignment
  set labor_cost = greatest(
        assignment.cash_advance,
        coalesce((
          select sum(box.total_labor_cost)
          from public.production_box_maker_boxes box
          where box.assignment_id = assignment.id
        ), 0)
      ),
      updated_by = v_actor,
      updated_at = now()
  where assignment.id in (v_source.assignment_id, v_target.id);

  insert into public.production_box_maker_box_transfers (
    organization_id, production_job_id, request_id,
    source_box_id, target_box_id, source_assignment_id,
    target_assignment_id, box_name, transfer_quantity,
    labor_cost, transfer_note, transferred_by
  )
  values (
    v_request.organization_id, v_request.production_job_id, v_request.id,
    v_source.id, v_target_box_id, v_source.assignment_id,
    v_target.id, v_source.box_name, v_request.transfer_quantity,
     v_transfer_labor_cost, coalesce(nullif(btrim(p_decision_note), ''), v_request.request_note), v_actor
  );

  update public.production_box_transfer_requests request
  set status = 'approved',
      decided_by = v_actor,
      decided_at = now(),
      decision_note = nullif(btrim(p_decision_note), ''),
      updated_at = now()
  where request.id = v_request.id;

  insert into public.production_job_activity (
    organization_id, production_job_id, action, note, actor_id
  )
  values (
    v_request.organization_id,
    v_request.production_job_id,
    'production_box_transferred',
    format('Transferred %s unit(s) of %s to another Box Maker', v_request.transfer_quantity, v_source.box_name),
    v_actor
  );
end;
$$;

create or replace function public.review_production_box_transfer_request(
  p_request_id uuid,
  p_decision text,
  p_decision_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.review_production_box_transfer_request(p_request_id, p_decision, p_decision_note, null);
end;
$$;

revoke all on function public.review_production_box_transfer_request(uuid, text, text, numeric) from public, anon;
grant execute on function public.review_production_box_transfer_request(uuid, text, text, numeric) to authenticated;
revoke all on function public.review_production_box_transfer_request(uuid, text, text) from public, anon;
grant execute on function public.review_production_box_transfer_request(uuid, text, text) to authenticated;

create or replace function public.get_production_box_maker_assignment_details(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_can_view_payment_details boolean := private.can_view_production_payment_details(p_organization_id);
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
    raise exception 'The Production project could not be found';
  end if;

  return jsonb_build_object(
    'box_makers', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', maker.id,
          'name', maker.name,
          'is_active', maker.is_active
        ) order by maker.name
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
          'box_maker_is_active', maker.is_active,
          'is_active', assignment.is_active,
          'archived_at', assignment.archived_at,
          'labor_cost', case when v_can_view_payment_details then assignment.labor_cost end,
          'cash_advance', case when v_can_view_payment_details then assignment.cash_advance end,
          'due_date', assignment.due_date,
          'assigned_quantity', coalesce((
            select sum(box.quantity) from public.production_box_maker_boxes box
            where box.assignment_id = assignment.id
          ), 0)::integer,
          'completed_quantity', coalesce((
            select sum(box.completed_quantity) from public.production_box_maker_boxes box
            where box.assignment_id = assignment.id
          ), 0)::integer,
          'delivered_quantity', coalesce((
            select sum(item.delivered_quantity)
            from public.production_delivery_items item
            join public.production_delivery_batches delivery
              on delivery.id = item.delivery_batch_id
             and delivery.organization_id = p_organization_id
             and delivery.status = 'confirmed'
            where item.assignment_id = assignment.id
          ), 0)::integer,
          'remaining_to_make', coalesce((
            select sum(greatest(box.quantity - box.completed_quantity, 0))
            from public.production_box_maker_boxes box
            where box.assignment_id = assignment.id
          ), 0)::integer,
          'remaining_to_deliver', greatest(
            coalesce((select sum(box.quantity) from public.production_box_maker_boxes box where box.assignment_id = assignment.id), 0)
            - coalesce((
              select sum(item.delivered_quantity)
              from public.production_delivery_items item
              join public.production_delivery_batches delivery
                on delivery.id = item.delivery_batch_id
               and delivery.organization_id = p_organization_id
               and delivery.status = 'confirmed'
              where item.assignment_id = assignment.id
            ), 0),
            0
          )::integer,
          'total_labor_cost', case when v_can_view_payment_details then greatest(
            assignment.labor_cost,
            coalesce((select sum(box.total_labor_cost) from public.production_box_maker_boxes box where box.assignment_id = assignment.id), 0)
          )::numeric(14,2) end,
          'total_requested_advances', case when v_can_view_payment_details then coalesce((
            select sum(request.requested_amount)
            from public.production_cash_advance_requests request
            where request.assignment_id = assignment.id
          ), 0)::numeric(14,2) end,
          'approved_advances', case when v_can_view_payment_details then coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.assignment_id = assignment.id
              and request.status = 'approved'
          ), 0)::numeric(14,2) end,
          'paid_advances', case when v_can_view_payment_details then coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.assignment_id = assignment.id
              and request.status = 'approved'
              and request.cashout_status = 'paid'
          ), 0)::numeric(14,2) end,
          'pending_advances', case when v_can_view_payment_details then coalesce((
            select sum(coalesce(request.approved_amount, request.requested_amount))
            from public.production_cash_advance_requests request
            where request.assignment_id = assignment.id
              and (
                request.status = 'pending'
                or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
              )
          ), 0)::numeric(14,2) end,
          'outstanding_balance', case when v_can_view_payment_details then greatest(round(
            greatest(
              assignment.labor_cost,
              coalesce((select sum(box.total_labor_cost) from public.production_box_maker_boxes box where box.assignment_id = assignment.id), 0)
            )
            - coalesce((
              select sum(coalesce(request.approved_amount, request.requested_amount))
              from public.production_cash_advance_requests request
              where request.assignment_id = assignment.id
                and request.status = 'approved'
                and request.cashout_status = 'paid'
            ), 0), 2), 0)::numeric(14,2) end,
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
                'labor_cost', case when v_can_view_payment_details then box.labor_cost end,
                'total_labor_cost', case when v_can_view_payment_details then box.total_labor_cost end,
                'paid_amount', case when v_can_view_payment_details then coalesce((
                  select sum(coalesce(request.approved_amount, request.requested_amount))
                  from public.production_cash_advance_requests request
                  where request.box_id = box.id
                    and request.status = 'approved'
                    and request.cashout_status = 'paid'
                ), 0)::numeric(14,2) end,
                'pending_amount', case when v_can_view_payment_details then coalesce((
                  select sum(coalesce(request.approved_amount, request.requested_amount))
                  from public.production_cash_advance_requests request
                  where request.box_id = box.id
                    and (
                      request.status = 'pending'
                      or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout')
                    )
                ), 0)::numeric(14,2) end,
                'remaining_amount', case when v_can_view_payment_details then greatest(round(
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
                  ), 0), 2), 0) end,
                'delivered_quantity', coalesce((
                  select sum(item.delivered_quantity)
                  from public.production_delivery_items item
                  join public.production_delivery_batches delivery
                    on delivery.id = item.delivery_batch_id
                   and delivery.organization_id = p_organization_id
                   and delivery.status = 'confirmed'
                  where item.box_id = box.id
                ), 0)::integer,
                'remaining_to_deliver', greatest(
                  box.quantity - coalesce((
                    select sum(item.delivered_quantity)
                    from public.production_delivery_items item
                    join public.production_delivery_batches delivery
                      on delivery.id = item.delivery_batch_id
                     and delivery.organization_id = p_organization_id
                     and delivery.status = 'confirmed'
                    where item.box_id = box.id
                 ), 0),
                  0
                )::integer,
                'transfer_pending', exists (
                  select 1
                  from public.production_box_transfer_requests transfer
                  where transfer.source_box_id = box.id
                    and transfer.status = 'pending'
                ),
                'status', case
                  when box.quantity = 0 then 'Transferred'
                  when box.completed_quantity = 0 then 'Not Started'
                  when box.completed_quantity >= box.quantity then 'Completed'
                  else 'In Progress'
                end,
                'assignment_id', box.assignment_id,
                'box_maker_name', maker.name
              ) order by box.created_at, box.id
            )
            from public.production_box_maker_boxes box
            where box.assignment_id = assignment.id
          ), '[]'::jsonb)
        ) order by maker.name, assignment.created_at, assignment.id
      )
      from public.production_box_maker_assignments assignment
      join public.production_box_makers maker
        on maker.id = assignment.box_maker_id
       and maker.organization_id = p_organization_id
      where assignment.organization_id = p_organization_id
        and assignment.production_job_id = p_production_job_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_production_box_maker_assignment_details(uuid, uuid) from public, anon;
grant execute on function public.get_production_box_maker_assignment_details(uuid, uuid) to authenticated;

create or replace function public.get_production_box_maker_payment_history(
  p_organization_id uuid,
  p_assignment_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  box_id uuid,
  box_name text,
  box_maker_name text,
  requested_amount numeric,
  approved_amount numeric,
  status text,
  approval_path text,
  cashout_status text,
  request_note text,
  decision_note text,
  requester_name text,
  requested_at timestamptz,
  decided_at timestamptz,
  cashout_completed_at timestamptz,
  payment_date date,
  balance_after_payment numeric,
  payment_form_id uuid,
  control_number text,
  payment_form_status text,
  pdf_storage_path text,
  pdf_file_name text,
  cashout_batch_id uuid,
  cashout_reference_number text,
  cashout_note text,
  receipt_storage_path text,
  receipt_file_name text,
  finance_transaction_id uuid,
  finance_transaction_date date,
  finance_reference_number text,
  finance_note text,
  legacy_reference_number text,
  legacy_payment_date date
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;
  if not exists (
    select 1
    from public.production_box_maker_assignments assignment
    where assignment.id = p_assignment_id
      and assignment.organization_id = p_organization_id
  ) then
    raise exception 'Box Maker assignment not found';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.assignment_id,
    request.box_id,
    box.box_name,
    maker.name,
    request.requested_amount,
    request.approved_amount,
    request.status,
    request.approval_path,
    request.cashout_status,
    request.request_note,
    request.decision_note,
    coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
    request.requested_at,
    request.decided_at,
    request.cashout_completed_at,
    case
      when request.cashout_status = 'paid' then coalesce(
        finance_txn.transaction_date,
        legacy_entry.entry_date,
        (request.cashout_completed_at at time zone 'Asia/Manila')::date
      )
    end,
    case
      when request.cashout_status = 'paid' then greatest(round(
        coalesce(box.total_labor_cost, assignment.labor_cost)
        - coalesce(paid_before.amount, 0)
        - coalesce(request.approved_amount, request.requested_amount), 2), 0)
    end,
    request.payment_form_id,
    form.control_number,
    form.status,
    form.pdf_storage_path,
    form.pdf_file_name,
    request.cashout_batch_id,
    cashout.reference_number,
    cashout.note,
    cashout.receipt_storage_path,
    cashout.receipt_file_name,
    finance_txn.id,
    finance_txn.transaction_date,
    finance_txn.reference_number,
    finance_txn.note,
    legacy_entry.reference_no,
    legacy_entry.entry_date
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
  left join public.profiles profile on profile.id = request.requested_by
  left join public.production_payment_forms form
    on form.id = request.payment_form_id
   and form.organization_id = p_organization_id
  left join public.production_box_maker_cashout_batches cashout
    on cashout.id = request.cashout_batch_id
   and cashout.organization_id = p_organization_id
  left join public.finance_revised_transactions finance_txn
    on finance_txn.id = request.daily_fund_transaction_id
   and finance_txn.organization_id = p_organization_id
  left join public.project_fund_entries legacy_entry
    on legacy_entry.source_production_cash_advance_id = request.id
   and legacy_entry.organization_id = p_organization_id
   and not legacy_entry.is_voided
  left join lateral (
    select coalesce(sum(coalesce(previous_request.approved_amount, previous_request.requested_amount)), 0)::numeric(14,2) as amount
    from public.production_cash_advance_requests previous_request
    where previous_request.box_id = request.box_id
      and previous_request.status = 'approved'
      and previous_request.cashout_status = 'paid'
      and (
        previous_request.cashout_completed_at < request.cashout_completed_at
        or (
          previous_request.cashout_completed_at = request.cashout_completed_at
          and previous_request.id < request.id
        )
      )
  ) paid_before on true
  where request.organization_id = p_organization_id
    and request.assignment_id = p_assignment_id
  order by request.requested_at desc, request.id desc;
end;
$$;

revoke all on function public.get_production_box_maker_payment_history(uuid, uuid) from public, anon;
grant execute on function public.get_production_box_maker_payment_history(uuid, uuid) to authenticated;

drop function if exists public.list_production_operator_projects(uuid);
create function public.list_production_operator_projects(
  p_organization_id uuid
)
returns table (
  quotation_id uuid,
  quotation_no text,
  client_name text,
  project_name text,
  project_type text,
  approved_at timestamptz,
  production_job_id uuid,
  job_no text,
  project_schedule_id uuid,
  due_date date,
  status_key text,
  status_label text,
  status_type_id uuid,
  operator_remark text,
  is_added boolean,
  pdf_available boolean,
  production_completed_at timestamptz,
  production_completed_by uuid,
  completed_at timestamptz,
  delivered_at timestamptz,
  delivery_proof_storage_path text,
  payment_receipt_storage_path text,
  is_fully_delivered boolean,
  assigned_quantity integer,
  completed_quantity integer,
  delivered_quantity integer,
  remaining_to_make integer,
  remaining_to_deliver integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;

  return query
  select
    quotation.id,
    quotation.quotation_no,
    nullif(btrim(quotation.client_name), ''),
    nullif(btrim(quotation.project_name), ''),
    quotation.project_types,
    quotation.approved_at,
    case when job.production_added_at is not null then job.id end,
    case when job.production_added_at is not null then job.job_no end,
    case when job.production_added_at is not null then job.project_schedule_id end,
    case when job.production_added_at is not null then job.production_project_due_date end,
    case
      when job.production_added_at is null then 'queued'
      when final_state.is_fully_delivered then 'completed'
      when job.production_completed_at is not null then 'production_complete'
      else 'in_progress'
    end,
    case
      when job.production_added_at is null then 'Pending'
      when final_state.is_fully_delivered then 'Completed'
      when job.production_completed_at is not null then 'Production Complete · Delivery Pending'
      else 'In Production'
    end,
    null::uuid,
    case when job.production_added_at is not null then job.production_operator_remark end,
    (job.production_added_at is not null),
    (quotation.status::text = 'approved' and quotation.archived_at is null),
    case when job.production_added_at is not null then job.production_completed_at end,
    case when job.production_added_at is not null then job.production_completed_by end,
    case
      when job.production_added_at is not null and job.production_completed_at is not null
        then coalesce(job.production_completed_at, job.completed_at)
    end,
    case when job.production_added_at is not null then coalesce(job.delivered_at, delivery_progress.last_delivery_date) end,
    case when job.production_added_at is not null then job.delivery_proof_storage_path end,
    case when job.production_added_at is not null then job.payment_receipt_storage_path end,
    final_state.is_fully_delivered,
    box_progress.assigned_quantity,
    box_progress.completed_quantity,
    delivery_progress.delivered_quantity,
    greatest(box_progress.assigned_quantity - box_progress.completed_quantity, 0),
    greatest(box_progress.assigned_quantity - delivery_progress.delivered_quantity, 0)
  from public.quotations quotation
  left join public.production_jobs job
    on job.quotation_id = quotation.id
   and job.organization_id = quotation.organization_id
  left join lateral (
    select
      coalesce(sum(box.quantity), 0)::integer as assigned_quantity,
      coalesce(sum(box.completed_quantity), 0)::integer as completed_quantity
    from public.production_box_maker_boxes box
    where box.organization_id = p_organization_id
      and box.production_job_id = job.id
  ) box_progress on true
  left join lateral (
    select
      coalesce(sum(item.delivered_quantity), 0)::integer as delivered_quantity,
      max(delivery.delivery_date) filter (where delivery.status = 'confirmed') as last_delivery_date
    from public.production_delivery_items item
    join public.production_delivery_batches delivery
      on delivery.id = item.delivery_batch_id
     and delivery.organization_id = p_organization_id
     and delivery.production_job_id = job.id
      and delivery.status = 'confirmed'
  ) delivery_progress on true
  left join lateral (
    select (
      job.production_added_at is not null
      and box_progress.assigned_quantity > 0
      and delivery_progress.delivered_quantity >= box_progress.assigned_quantity
    ) as is_fully_delivered
  ) final_state on true
  where quotation.organization_id = p_organization_id
    and quotation.document_type::text = 'price_quotation'
    and quotation.costing_source_id is null
    and (
      (
        job.production_added_at is not null
        and job.status::text <> 'cancelled'
        and job.production_archived_at is null
      )
      or (
        job.production_added_at is null
        and quotation.status::text = 'approved'
        and quotation.archived_at is null
      )
    )
  order by quotation.updated_at desc, quotation.quotation_no asc;
end;
$$;

revoke all on function public.list_production_operator_projects(uuid) from public, anon;
grant execute on function public.list_production_operator_projects(uuid) to authenticated;

create or replace function public.reopen_production_operator_project(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_reopen_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.production_jobs%rowtype;
  v_assigned_quantity integer;
  v_delivered_quantity integer;
  v_pending_status uuid;
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if nullif(btrim(coalesce(p_reopen_note, '')), '') is null
    or length(btrim(p_reopen_note)) > 2000 then
    raise exception 'A reopen reason between 1 and 2000 characters is required';
  end if;

  select job.*
  into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project could not be found';
  end if;
  if v_job.production_completed_at is null then
    raise exception 'Production is not currently marked complete';
  end if;

  select coalesce(sum(box.quantity), 0)::integer
  into v_assigned_quantity
  from public.production_box_maker_boxes box
  where box.organization_id = p_organization_id
    and box.production_job_id = p_production_job_id;
  select coalesce(sum(item.delivered_quantity), 0)::integer
  into v_delivered_quantity
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.organization_id = p_organization_id
   and delivery.production_job_id = p_production_job_id
   and delivery.status = 'confirmed';
  if v_assigned_quantity > 0 and v_delivered_quantity >= v_assigned_quantity then
    raise exception 'Fully delivered Production projects cannot be reopened';
  end if;

  select status_type.id
  into v_pending_status
  from public.production_status_types status_type
  where status_type.organization_id = p_organization_id
    and status_type.legacy_status = 'queued'::public.production_status
    and status_type.is_active
  order by status_type.is_system desc, status_type.sort_order, status_type.created_at
  limit 1;
  if v_pending_status is null then
    raise exception 'The active Pending Production status is not configured';
  end if;

  update public.production_jobs job
  set production_completed_at = null,
      production_completed_by = null,
      completed_at = null,
      completed_by = null,
      status = 'queued'::public.production_status,
      production_status_type_id = v_pending_status
  where job.id = v_job.id;

  insert into public.production_job_activity (
    organization_id, production_job_id, action, note, actor_id
  )
  values (
    p_organization_id,
    v_job.id,
    'production_reopened',
    btrim(p_reopen_note),
    v_actor
  );
end;
$$;

revoke all on function public.reopen_production_operator_project(uuid, uuid, text) from public, anon;
grant execute on function public.reopen_production_operator_project(uuid, uuid, text) to authenticated;

commit;
