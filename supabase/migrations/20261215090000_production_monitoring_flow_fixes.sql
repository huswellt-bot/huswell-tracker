-- Production Monitoring: fixes for flows that could block or mislead users.

begin;

-- The delivery-proof Storage read policy looks up this table as the caller.
grant select (organization_id, proof_storage_path)
on public.production_delivery_batches to authenticated;

drop policy if exists "production delivery batches: storage authorized select"
  on public.production_delivery_batches;
create policy "production delivery batches: storage authorized select"
on public.production_delivery_batches for select to authenticated
using (private.can_view_production(organization_id));

-- A wrongly assigned Box Maker can be removed while the assignment is empty.
create or replace function public.archive_production_box_maker_assignment(
  p_organization_id uuid,
  p_assignment_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignment public.production_box_maker_assignments%rowtype;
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

  if v_assignment.cash_advance > 0
    or exists (
      select 1 from public.production_box_maker_boxes box
      where box.assignment_id = v_assignment.id
    )
    or exists (
      select 1 from public.production_cash_advance_requests request
      where request.assignment_id = v_assignment.id
    )
    or exists (
      select 1 from public.production_box_transfer_requests request
      where request.target_assignment_id = v_assignment.id
        and request.status = 'pending'
    ) then
    raise exception 'Only an assignment with no boxes or payment history can be removed';
  end if;

  update public.production_box_maker_assignments assignment
  set is_active = false,
      archived_by = (select auth.uid()),
      archived_at = now(),
      updated_by = (select auth.uid())
  where assignment.id = v_assignment.id;

  update public.production_box_maker_assignment_tiers tier
  set is_active = false,
      archived_by = (select auth.uid()),
      archived_at = now(),
      updated_by = (select auth.uid())
  where tier.assignment_id = v_assignment.id
    and tier.is_active;
end;
$$;

revoke all on function public.archive_production_box_maker_assignment(uuid, uuid) from public, anon;
grant execute on function public.archive_production_box_maker_assignment(uuid, uuid) to authenticated;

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
  v_target_box_name text;
  v_name_number integer := 1;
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

  -- Box names are unique per assignment, so number the successor when needed.
  v_target_box_name := left(v_source.box_name, 160);
  while exists (
    select 1
    from public.production_box_maker_boxes existing
    where existing.assignment_id = v_target.id
      and lower(btrim(existing.box_name)) = lower(btrim(v_target_box_name))
  ) loop
    v_name_number := v_name_number + 1;
    v_target_box_name := left(v_source.box_name, 150) || ' (' || v_name_number || ')';
  end loop;

  insert into public.production_box_maker_boxes (
    organization_id, production_job_id, assignment_id,
    box_name, quantity, completed_quantity, labor_cost,
    created_by, updated_by
  )
  values (
    v_request.organization_id,
    v_request.production_job_id,
    v_target.id,
    v_target_box_name,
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

create or replace function public.complete_production_operator_project(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_job public.production_jobs%rowtype;
  v_box_count integer;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select job.*
  into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
  for update;
  if not found then
    raise exception 'The Production project could not be found';
  end if;
  if v_job.production_completed_at is not null then
    raise exception 'Production is already complete';
  end if;

  if exists (
    select 1
    from public.production_box_maker_assignments assignment
    where assignment.organization_id = p_organization_id
      and assignment.production_job_id = p_production_job_id
      and assignment.is_active
      and not exists (
        select 1
        from public.production_box_maker_boxes box
        where box.organization_id = p_organization_id
          and box.production_job_id = p_production_job_id
          and box.assignment_id = assignment.id
      )
  ) then
    raise exception 'Every active Box Maker assignment must have at least one box before completing Production';
  end if;

  select count(*) into v_box_count
  from public.production_box_maker_boxes box
  where box.organization_id = p_organization_id
    and box.production_job_id = p_production_job_id;
  if v_box_count = 0 then
    raise exception 'Add at least one box before completing Production';
  end if;
  if exists (
    select 1
    from public.production_box_maker_boxes box
    where box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id
      and box.completed_quantity < box.quantity
  ) then
    raise exception 'Every assigned box quantity must be complete first';
  end if;

  if exists (
    select 1
    from public.production_box_edit_requests request
    where request.production_job_id = v_job.id
      and request.status = 'pending'
  ) or exists (
    select 1
    from public.production_box_transfer_requests request
    where request.production_job_id = v_job.id
      and request.status = 'pending'
  ) then
    raise exception 'Ask the General Manager to decide pending box edits and transfers before completing Production';
  end if;

  update public.production_jobs job
  set production_completed_at = now(),
      production_completed_by = (select auth.uid()),
      completed_at = coalesce(job.completed_at, now()),
      completed_by = coalesce(job.completed_by, (select auth.uid())),
      status = 'completed'::public.production_status
  where job.id = v_job.id;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    v_job.id,
    'production_completed',
    'Production completed after every active Box Maker assignment and box quantity was completed; delivery remains available.',
    (select auth.uid())
  );
end;
$$;

-- Rejecting a box edit changes no box, so it stays possible after completion.
drop trigger if exists production_box_edit_requests_active_job_guard
  on public.production_box_edit_requests;
create trigger production_box_edit_requests_active_job_guard
before insert or update on public.production_box_edit_requests
for each row
when (new.status not in ('rejected', 'needs_revision'))
execute function private.guard_production_box_job_active();

create or replace function public.list_production_box_request_decisions(
  p_organization_id uuid,
  p_assignment_id uuid
)
returns table (
  id uuid,
  request_type text,
  box_name text,
  status text,
  decision_note text,
  decided_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;

  return query
  select decision.*
  from (
    select request.id, 'edit'::text, box.box_name, request.status,
      request.decision_note, request.decided_at
    from public.production_box_edit_requests request
    join public.production_box_maker_boxes box on box.id = request.box_id
    where request.organization_id = p_organization_id
      and request.current_assignment_id = p_assignment_id
      and request.status in ('rejected', 'needs_revision')
    union all
    select request.id, 'transfer'::text, request.box_name, request.status,
      request.decision_note, request.decided_at
    from public.production_box_transfer_requests request
    where request.organization_id = p_organization_id
      and request.source_assignment_id = p_assignment_id
      and request.status in ('rejected', 'needs_revision')
  ) decision(id, request_type, box_name, status, decision_note, decided_at)
  order by decision.decided_at desc nulls last;
end;
$$;

revoke all on function public.list_production_box_request_decisions(uuid, uuid) from public, anon;
grant execute on function public.list_production_box_request_decisions(uuid, uuid) to authenticated;

commit;
