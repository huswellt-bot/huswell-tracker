-- Adding a project to Production used to mark the job as added first and set the
-- due date in a second statement. production_jobs_active_due_date_required
-- rejected the first statement, so no project could be added. Both values are
-- now written together.

begin;

create or replace function public.add_production_operator_project(
  p_organization_id uuid,
  p_quotation_id uuid,
  p_due_date date
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_quotation public.quotations%rowtype;
  v_job public.production_jobs%rowtype;
  v_pending public.production_status_types%rowtype;
  v_status_id uuid;
  v_job_id uuid;
  v_job_no text;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_due_date is null then
    raise exception 'A project due date is required';
  end if;

  select job.* into v_job
  from public.production_jobs job
  where job.organization_id = p_organization_id
    and job.quotation_id = p_quotation_id
  for update;
  if v_job.production_completed_at is not null then
    raise exception 'Production is already complete and cannot be added again';
  end if;

  select * into v_quotation
  from public.quotations
  where id = p_quotation_id
    and organization_id = p_organization_id
    and document_type::text = 'price_quotation'
    and costing_source_id is null
    and archived_at is null
    and status::text = 'approved'
  for update;

  if not found then
    raise exception 'Only an approved direct Price Quotation can be added to Production';
  end if;

  select * into v_pending
  from public.production_status_types
  where organization_id = p_organization_id
    and legacy_status = 'queued'::public.production_status
    and is_active
  order by is_system desc, sort_order
  limit 1;

  if not found then
    raise exception 'Production status types are not configured';
  end if;

  -- Read again now that the quotation is locked, in case a concurrent call
  -- created the job while this one was waiting.
  select job.* into v_job
  from public.production_jobs job
  where job.organization_id = p_organization_id
    and job.quotation_id = p_quotation_id
  for update;

  if not found then
    v_job_no := 'JOB-' || to_char(current_date, 'YYYY') || '-' || substr(replace(v_quotation.id::text, '-', ''), 1, 6);
    while exists (
      select 1 from public.production_jobs
      where organization_id = p_organization_id and job_no = v_job_no
    ) loop
      v_job_no := 'JOB-' || to_char(current_date, 'YYYY') || '-' || substr(replace(v_quotation.id::text, '-', ''), 1, 6) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
    end loop;

    insert into public.production_jobs (
      organization_id,
      job_no,
      quotation_id,
      customer_id,
      title,
      status,
      due_date,
      notes,
      production_status_type_id,
      production_added_at,
      production_added_by,
      production_project_due_date
    )
    values (
      p_organization_id,
      v_job_no,
      v_quotation.id,
      v_quotation.customer_id,
      coalesce(v_quotation.project_name, 'Quotation ' || v_quotation.quotation_no),
      v_pending.legacy_status,
      v_quotation.valid_until,
      v_quotation.notes,
      v_pending.id,
      now(),
      (select auth.uid()),
      p_due_date
    )
    returning id into v_job_id;
  else
    select status_type.id into v_status_id
    from public.production_status_types status_type
    where status_type.organization_id = p_organization_id
      and status_type.legacy_status = v_job.status
      and status_type.is_active
    order by status_type.is_system desc, status_type.sort_order
    limit 1;

    update public.production_jobs
    set production_status_type_id = coalesce(v_job.production_status_type_id, v_status_id, v_pending.id),
        production_added_at = coalesce(v_job.production_added_at, now()),
        production_added_by = coalesce(v_job.production_added_by, (select auth.uid())),
        production_project_due_date = p_due_date,
        production_archived_at = null,
        production_archived_by = null
    where id = v_job.id
      and organization_id = p_organization_id;
    v_job_id := v_job.id;
  end if;

  return v_job_id;
end;
$$;

revoke all on function public.add_production_operator_project(uuid, uuid, date) from public, anon;
grant execute on function public.add_production_operator_project(uuid, uuid, date) to authenticated;

commit;
