-- Production Monitoring: one Projects list, explicit production completion,
-- assigned-box delivery totals, and Finance-only payment-form cashout.

begin;

alter table public.production_jobs
  add column if not exists production_completed_at timestamptz,
  add column if not exists production_completed_by uuid references auth.users(id) on delete set null;

create index if not exists production_jobs_org_completion_idx
  on public.production_jobs (organization_id, production_completed_at);

-- Preserve the meaning of historical Completed/Delivered records while the
-- active workflow stops using those stages as editable controls.
update public.production_jobs job
set production_completed_at = coalesce(job.completed_at, job.delivered_at, now()),
    production_completed_by = coalesce(job.completed_by, job.delivered_by)
where job.production_added_at is not null
  and job.production_completed_at is null
  and job.status::text in ('completed', 'delivered');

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
    raise exception 'Production is already complete; box changes are locked';
  end if;
  return new;
end;
$$;

create or replace function private.guard_production_box_job_insert()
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
    raise exception 'Production is already complete; new box work is locked';
  end if;
  return new;
end;
$$;

drop trigger if exists production_cash_advance_open_job_guard
  on public.production_cash_advance_requests;
create trigger production_cash_advance_open_job_guard
before insert on public.production_cash_advance_requests
for each row execute function private.guard_production_box_job_insert();

drop trigger if exists production_payment_form_open_job_guard
  on public.production_payment_forms;
create trigger production_payment_form_open_job_guard
before insert on public.production_payment_forms
for each row execute function private.guard_production_box_job_insert();

drop trigger if exists production_box_maker_assignments_open_job_guard
  on public.production_box_maker_assignments;
create trigger production_box_maker_assignments_open_job_guard
before insert or update of box_maker_id, labor_cost, due_date, is_active
on public.production_box_maker_assignments
for each row execute function private.guard_production_box_job_active();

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
    'Production completed after every assigned box quantity was completed; delivery remains available.',
    (select auth.uid())
  );
end;
$$;

revoke all on function public.complete_production_operator_project(uuid, uuid) from public, anon;
grant execute on function public.complete_production_operator_project(uuid, uuid) to authenticated;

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
      (job.production_added_at is not null and job.status::text <> 'cancelled')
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
  v_job public.production_jobs%rowtype;
  v_job_id uuid;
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

  v_job_id := public.add_production_operator_project(p_organization_id, p_quotation_id);
  update public.production_jobs job
  set production_project_due_date = p_due_date,
      production_archived_at = null,
      production_archived_by = null
  where job.id = v_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null;
  if not found then
    raise exception 'The Production project could not be assigned a due date';
  end if;
  return v_job_id;
end;
$$;

revoke all on function public.add_production_operator_project(uuid, uuid, date) from public, anon;
grant execute on function public.add_production_operator_project(uuid, uuid, date) to authenticated;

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
  ) then
    raise exception 'The Production project could not be found';
  end if;

  return jsonb_build_object(
    'daily_fund_available', private.production_daily_fund_available(p_organization_id),
    'daily_fund_reserved', 0::numeric,
    'tiers', '[]'::jsonb,
    'box_makers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', maker.id, 'name', maker.name, 'is_active', maker.is_active
      ) order by maker.name)
      from public.production_box_makers maker
      where maker.organization_id = p_organization_id
    ), '[]'::jsonb),
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', assignment.id,
        'box_maker_id', assignment.box_maker_id,
        'box_maker_name', maker.name,
        'tiers', '[]'::jsonb,
        'labor_cost', assignment.labor_cost,
        'cash_advance', assignment.cash_advance,
        'pending_cash_advance', coalesce((
          select sum(coalesce(request.approved_amount, request.requested_amount))
          from public.production_cash_advance_requests request
          where request.assignment_id = assignment.id
            and (request.status = 'pending' or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout'))
        ), 0)::numeric(14,2),
        'balance', greatest(round(assignment.labor_cost - assignment.cash_advance, 2), 0),
        'due_date', assignment.due_date,
        'status', case
          when not exists (select 1 from public.production_box_maker_boxes box where box.assignment_id = assignment.id) then 'Not Started'
          when not exists (select 1 from public.production_box_maker_boxes box where box.assignment_id = assignment.id and box.completed_quantity < box.quantity) then 'Completed'
          when exists (select 1 from public.production_box_maker_boxes box where box.assignment_id = assignment.id and box.completed_quantity > 0) then 'In Progress'
          else 'Not Started'
        end,
        'boxes', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', box.id,
            'box_name', box.box_name,
            'quantity', box.quantity,
            'completed_quantity', box.completed_quantity,
            'remaining_quantity', box.quantity - box.completed_quantity,
            'labor_cost', box.labor_cost,
            'total_labor_cost', box.total_labor_cost,
            'paid_amount', coalesce((select sum(coalesce(request.approved_amount, request.requested_amount)) from public.production_cash_advance_requests request where request.box_id = box.id and request.status = 'approved' and request.cashout_status = 'paid'), 0)::numeric(14,2),
            'pending_amount', coalesce((select sum(coalesce(request.approved_amount, request.requested_amount)) from public.production_cash_advance_requests request where request.box_id = box.id and (request.status = 'pending' or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout'))), 0)::numeric(14,2),
            'remaining_amount', greatest(round(box.total_labor_cost - coalesce((select sum(coalesce(request.approved_amount, request.requested_amount)) from public.production_cash_advance_requests request where request.box_id = box.id and request.status = 'approved' and request.cashout_status = 'paid'), 0) - coalesce((select sum(coalesce(request.approved_amount, request.requested_amount)) from public.production_cash_advance_requests request where request.box_id = box.id and (request.status = 'pending' or (request.status = 'approved' and request.cashout_status = 'awaiting_cashout'))), 0), 2), 0),
            'status', case when box.completed_quantity = 0 then 'Not Started' when box.completed_quantity >= box.quantity then 'Completed' else 'In Progress' end,
            'assignment_id', box.assignment_id,
            'box_maker_name', maker.name
          ) order by box.created_at, box.id)
          from public.production_box_maker_boxes box
          where box.assignment_id = assignment.id
        ), '[]'::jsonb)
      ) order by maker.name, assignment.created_at, assignment.id)
      from public.production_box_maker_assignments assignment
      join public.production_box_makers maker
        on maker.id = assignment.box_maker_id
       and maker.organization_id = p_organization_id
      where assignment.organization_id = p_organization_id
        and assignment.production_job_id = p_production_job_id
        and assignment.is_active
    ), '[]'::jsonb),
    'cash_advance_requests', coalesce((
      select jsonb_agg(jsonb_build_object(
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
        'payment_date', case when request.cashout_status = 'paid' then (request.cashout_completed_at at time zone 'Asia/Manila')::date end
      ) order by request.requested_at desc, request.id desc)
      from public.production_cash_advance_requests request
      join public.production_box_maker_assignments assignment on assignment.id = request.assignment_id
      left join public.production_box_maker_boxes box on box.id = request.box_id
      left join public.profiles profile on profile.id = request.requested_by
      where request.organization_id = p_organization_id
        and request.production_job_id = p_production_job_id
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.get_production_operator_details(uuid, uuid) from public, anon;
grant execute on function public.get_production_operator_details(uuid, uuid) to authenticated;

create or replace function public.finance_sidebar_queue_counts(
  p_organization_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_counts jsonb;
  v_finance bigint := 0;
  v_box_maker_payments bigint := 0;
begin
  v_counts := public.sidebar_queue_counts(p_organization_id);
  if private.finance_revised_can_operate(p_organization_id) then
    select
      coalesce((select count(*) from public.finance_revised_transactions transaction_row where transaction_row.organization_id = p_organization_id and transaction_row.status = 'pending'), 0)
      + coalesce((select count(*) from public.finance_working_fund_requests request where request.organization_id = p_organization_id and request.status = 'pending'), 0)
      + coalesce((select count(*) from public.finance_daily_fund_requests request where request.organization_id = p_organization_id and request.status = 'pending'), 0)
    into v_finance;
    if private.finance_revised_is_accountant(p_organization_id) then
      select count(*)
      into v_box_maker_payments
      from public.production_payment_forms form
      where form.organization_id = p_organization_id
        and form.status = 'awaiting_finance'
        and form.pdf_storage_path is not null;
    end if;
  end if;

  v_counts := jsonb_set(v_counts, '{finance}', to_jsonb(greatest(v_finance, 0)), true);
  return jsonb_set(v_counts, '{box_maker_payments}', to_jsonb(greatest(v_box_maker_payments, 0)), true);
end;
$$;

revoke all on function public.finance_sidebar_queue_counts(uuid) from public, anon, authenticated;
grant execute on function public.finance_sidebar_queue_counts(uuid) to authenticated;

commit;
