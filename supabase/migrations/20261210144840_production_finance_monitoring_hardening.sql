-- Production and Finance monitoring hardening.
-- Keep protected Production tables RPC-only while closing stale-list and
-- completion-boundary gaps discovered during the monitoring review.

begin;

create index if not exists finance_revised_transactions_org_date_idx
  on public.finance_revised_transactions (organization_id, transaction_date desc, created_at desc);

create index if not exists finance_working_fund_requests_org_requested_idx
  on public.finance_working_fund_requests (organization_id, requested_at desc);

create index if not exists finance_daily_fund_requests_org_fund_date_idx
  on public.finance_daily_fund_requests (organization_id, fund_date desc, requested_at desc);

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

revoke all on function public.complete_production_operator_project(uuid, uuid) from public, anon;
grant execute on function public.complete_production_operator_project(uuid, uuid) to authenticated;

create or replace function public.list_production_operator_projects(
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
  payment_receipt_storage_path text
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
      when job.production_completed_at is not null then 'completed'
      else 'in_progress'
    end,
    case
      when job.production_added_at is null then 'Pending'
      when job.production_completed_at is not null then 'Production Completed'
      else 'In Progress'
    end,
    null::uuid,
    case when job.production_added_at is not null then job.production_operator_remark end,
    (job.production_added_at is not null),
    (quotation.status::text = 'approved' and quotation.archived_at is null),
    case when job.production_added_at is not null then job.production_completed_at end,
    case when job.production_added_at is not null then job.production_completed_by end,
    case when job.production_added_at is not null then coalesce(job.production_completed_at, job.completed_at) end,
    case when job.production_added_at is not null then job.delivered_at end,
    case when job.production_added_at is not null then job.delivery_proof_storage_path end,
    case when job.production_added_at is not null then job.payment_receipt_storage_path end
  from public.quotations quotation
  left join public.production_jobs job
    on job.quotation_id = quotation.id
   and job.organization_id = quotation.organization_id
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

-- This function was historically left executable by anon in the hosted
-- project despite the intended authenticated-only boundary.
revoke all on function public.list_labor_payment_summary_projects(uuid) from public, anon;
grant execute on function public.list_labor_payment_summary_projects(uuid) to authenticated;

commit;
