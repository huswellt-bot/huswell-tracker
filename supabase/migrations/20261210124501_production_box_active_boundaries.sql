-- Keep box-level Production mutations limited to projects still present in
-- Production Monitoring. Historical status values remain readable, while
-- archived projects are immutable through the new box tables.

begin;

create or replace function private.guard_production_box_job_active()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if not exists (
    select 1
    from public.production_jobs job
    where job.id = new.production_job_id
      and job.organization_id = new.organization_id
      and job.production_added_at is not null
      and job.production_completed_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;
  return new;
end;
$$;

drop trigger if exists production_box_maker_boxes_active_job_guard
  on public.production_box_maker_boxes;
create trigger production_box_maker_boxes_active_job_guard
before insert or update on public.production_box_maker_boxes
for each row execute function private.guard_production_box_job_active();

drop trigger if exists production_box_edit_requests_active_job_guard
  on public.production_box_edit_requests;
create trigger production_box_edit_requests_active_job_guard
before insert or update on public.production_box_edit_requests
for each row execute function private.guard_production_box_job_active();

revoke all on function private.guard_production_box_job_active() from public, anon, authenticated;

commit;
