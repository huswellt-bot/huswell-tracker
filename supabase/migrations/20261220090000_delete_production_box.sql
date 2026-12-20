-- Production Monitoring: delete a box that was entered by mistake.
-- Only a box with no work, delivery, payment, edit or transfer history can be
-- removed. Error messages are shown to users as written.

begin;

create or replace function public.delete_production_box_maker_box(
  p_organization_id uuid,
  p_box_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.production_jobs%rowtype;
  v_box public.production_box_maker_boxes%rowtype;
  v_assignment public.production_box_maker_assignments%rowtype;
  v_maker_name text;
  v_previous_total numeric(14,2);
  v_remaining_total numeric(14,2);
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null or not private.has_production_operations(p_organization_id) then
    raise exception 'You don''t have permission to delete boxes.';
  end if;

  -- "no key update" lets a concurrent box insert keep its foreign key check.
  select job.*
  into v_job
  from public.production_jobs job
  where job.organization_id = p_organization_id
    and job.id = (
      select box.production_job_id
      from public.production_box_maker_boxes box
      where box.id = p_box_id
        and box.organization_id = p_organization_id
    )
  for no key update;
  if not found then
    raise exception 'This box was already deleted. Please close this window and open it again.';
  end if;
  if v_job.production_added_at is null or v_job.production_archived_at is not null then
    raise exception 'This project is archived, so its boxes can''t be deleted.';
  end if;
  if v_job.production_completed_at is not null then
    raise exception 'This project is already completed. Reopen it first to delete a box.';
  end if;

  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = p_box_id
    and box.organization_id = p_organization_id
  for update;
  if not found then
    raise exception 'This box was already deleted. Please close this window and open it again.';
  end if;

  select assignment.*
  into v_assignment
  from public.production_box_maker_assignments assignment
  where assignment.id = v_box.assignment_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'This Box Maker was removed from the project, so the box can''t be deleted.';
  end if;

  if v_box.completed_quantity > 0 or exists (
    select 1 from public.production_delivery_items item where item.box_id = v_box.id
  ) then
    raise exception 'This box can''t be deleted because work has already been recorded on it.';
  end if;
  if exists (
    select 1 from public.production_cash_advance_requests request where request.box_id = v_box.id
  ) then
    raise exception 'This box can''t be deleted because it has a payment or advance record.';
  end if;
  if exists (
    select 1 from public.production_box_edit_requests request where request.box_id = v_box.id
  ) or exists (
    select 1 from public.production_box_transfer_requests request where request.source_box_id = v_box.id
  ) or exists (
    select 1 from public.production_box_maker_box_transfers transfer
    where transfer.source_box_id = v_box.id or transfer.target_box_id = v_box.id
  ) then
    raise exception 'This box can''t be deleted because it has an edit or transfer record.';
  end if;

  select coalesce(sum(box.total_labor_cost), 0)
  into v_previous_total
  from public.production_box_maker_boxes box
  where box.assignment_id = v_assignment.id;
  v_remaining_total := v_previous_total - v_box.total_labor_cost;

  delete from public.production_box_maker_boxes box where box.id = v_box.id;

  -- An assignment labor cost above its box total is older payment history that
  -- did not come from boxes, so it is kept.
  update public.production_box_maker_assignments assignment
  set labor_cost = greatest(
        case
          when assignment.labor_cost > v_previous_total then assignment.labor_cost
          else v_remaining_total
        end,
        assignment.cash_advance
      ),
      updated_by = v_actor,
      updated_at = now()
  where assignment.id = v_assignment.id;

  select maker.name
  into v_maker_name
  from public.production_box_makers maker
  where maker.id = v_assignment.box_maker_id;

  insert into public.production_job_activity (
    organization_id, production_job_id, action, note, actor_id
  )
  values (
    p_organization_id,
    v_job.id,
    'production_box_deleted',
    format(
      'Deleted box "%s" (%s pcs, labor cost %s) from %s',
      v_box.box_name, v_box.quantity, v_box.total_labor_cost, v_maker_name
    ),
    v_actor
  );
end;
$$;

revoke all on function public.delete_production_box_maker_box(uuid, uuid) from public, anon;
grant execute on function public.delete_production_box_maker_box(uuid, uuid) to authenticated;

commit;
