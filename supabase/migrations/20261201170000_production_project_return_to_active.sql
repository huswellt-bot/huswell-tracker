-- Allow authorized Production Operations users to return a Completed project
-- to the active Pending stage without changing linked Calendar or CRM state.

begin;

create or replace function public.return_production_project_to_active(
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
  v_pending_status uuid;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select * into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.status = 'delivered'::public.production_status then
    raise exception 'Delivered Production projects cannot be returned to Active';
  end if;
  if v_job.status <> 'completed'::public.production_status then
    raise exception 'Only Completed Production projects can be returned to Active';
  end if;

  select status_type.id into v_pending_status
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
  set status = 'queued'::public.production_status,
      production_status_type_id = v_pending_status,
      completed_at = null,
      completed_by = null
  where job.id = v_job.id;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    v_job.id,
    'project_returned_to_active',
    'Production project returned to Active for continued work',
    (select auth.uid())
  );
end;
$$;

revoke all on function public.return_production_project_to_active(uuid, uuid)
from public, anon;
grant execute on function public.return_production_project_to_active(uuid, uuid)
to authenticated;

commit;
