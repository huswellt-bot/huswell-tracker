-- Keep historical Delivered rows compatible while requiring due dates for
-- newly added and currently active Production projects.

begin;

alter table public.production_jobs
  drop constraint if exists production_jobs_active_due_date_required;

alter table public.production_jobs
  add constraint production_jobs_active_due_date_required
  check (
    production_added_at is null
    or production_archived_at is not null
    or coalesce(status::text, '') in ('delivered', 'cancelled', 'archived')
    or production_project_due_date is not null
  );

commit;
