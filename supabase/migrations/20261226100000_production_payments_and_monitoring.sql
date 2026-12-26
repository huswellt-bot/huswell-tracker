-- Production, Updates 1 and 2: safer payments, automatic finishing, and the
-- quotation, BM Payroll, Finance and KPI connections.
-- "New" means approved or added to Production from the moment this is applied.
-- No existing record is changed. Functions that already existed keep their
-- current definition except for the points described beside them.

begin;

-- The moment this update started, fixed when it is applied.
do $do$
begin
  if to_regprocedure('private.production_update_started_at()') is null then
    execute format(
      'create function private.production_update_started_at() returns timestamptz language sql immutable set search_path = '''' as $f$ select %L::timestamptz $f$',
      now()
    );
  end if;
end
$do$;
revoke all on function private.production_update_started_at() from public, anon, authenticated;

alter table public.production_jobs
  add column if not exists production_delivered_on date,
  add column if not exists production_quantity_note text,
  add column if not exists production_quantity_note_for text;
alter table public.production_box_maker_boxes
  add column if not exists labor_note text;

comment on column public.production_jobs.production_delivered_on is
  'Date the last box was delivered. Set and cleared automatically from deliveries.';
comment on column public.production_jobs.production_quantity_note_for is
  'Ordered and entered quantities the reason was given for. A different pair needs a new reason.';

-- What the quotation ordered against what Production entered.
create or replace function private.production_quantities(p_production_job_id uuid)
returns table(ordered numeric, entered numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((
      select sum(item.quantity) from public.quotation_items item
      join public.production_jobs job on job.quotation_id = item.quotation_id
      where job.id = p_production_job_id
    ), 0)::numeric,
    coalesce((
      select sum(box.quantity) from public.production_box_maker_boxes box
      where box.production_job_id = p_production_job_id
    ), 0)::numeric;
$$;

create or replace function private.production_quantity_confirmed(p_production_job_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select amounts.ordered = 0
    or amounts.ordered = amounts.entered
    or coalesce(job.production_quantity_note_for = trim_scale(amounts.ordered)::text || ':' || trim_scale(amounts.entered)::text, false)
  from public.production_jobs job
  cross join lateral private.production_quantities(job.id) amounts
  where job.id = p_production_job_id;
$$;

-- Finishes a project when everything is delivered, and undoes it when a
-- delivery is voided. Jobs finished the old way have no delivered-on date, so
-- they are never undone here.
create or replace function private.sync_production_delivery_state(p_production_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.production_jobs%rowtype;
  v_assigned numeric;
  v_delivered numeric;
  v_last_date date;
  v_finished boolean;
begin
  select job.* into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.production_added_at is not null
    and job.production_archived_at is null
    and job.status::text <> 'cancelled'
  for update;
  if not found then return; end if;

  select coalesce(sum(box.quantity), 0) into v_assigned
  from public.production_box_maker_boxes box
  where box.production_job_id = v_job.id;

  select coalesce(sum(item.delivered_quantity), 0), max(delivery.delivery_date)
  into v_delivered, v_last_date
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.status = 'confirmed'
  where item.production_job_id = v_job.id;

  v_finished := v_assigned > 0
    and v_delivered >= v_assigned
    and (v_job.production_completed_at is not null or private.production_quantity_confirmed(v_job.id))
    and not exists (
      select 1 from public.production_box_edit_requests request
      where request.production_job_id = v_job.id and request.status = 'pending'
    )
    and not exists (
      select 1 from public.production_box_transfer_requests request
      where request.production_job_id = v_job.id and request.status = 'pending'
    );

  if v_finished and v_job.status::text <> 'delivered' then
    update public.production_jobs job
    set status = 'delivered'::public.production_status,
        production_completed_at = coalesce(job.production_completed_at, now()),
        production_completed_by = coalesce(job.production_completed_by, (select auth.uid())),
        completed_at = coalesce(job.completed_at, now()),
        completed_by = coalesce(job.completed_by, (select auth.uid())),
        delivered_at = coalesce(job.delivered_at, now()),
        delivered_by = coalesce(job.delivered_by, (select auth.uid())),
        production_delivered_on = v_last_date
    where job.id = v_job.id;
  elsif v_finished and v_job.production_delivered_on is distinct from v_last_date
    and v_job.production_delivered_on is not null then
    update public.production_jobs job
    set production_delivered_on = v_last_date
    where job.id = v_job.id;
  elsif not v_finished and v_job.production_delivered_on is not null then
    update public.production_jobs job
    set status = 'completed'::public.production_status,
        delivered_at = null,
        delivered_by = null,
        production_delivered_on = null
    where job.id = v_job.id;
  end if;
end;
$$;

create or replace function private.sync_production_delivery_state_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sync_production_delivery_state(new.production_job_id);
  return null;
end;
$$;

revoke all on function private.production_quantities(uuid) from public, anon, authenticated;
revoke all on function private.production_quantity_confirmed(uuid) from public, anon, authenticated;
revoke all on function private.sync_production_delivery_state(uuid) from public, anon, authenticated;
revoke all on function private.sync_production_delivery_state_trigger() from public, anon, authenticated;

drop trigger if exists production_delivery_items_finish_project on public.production_delivery_items;
create trigger production_delivery_items_finish_project
after insert on public.production_delivery_items
for each row execute function private.sync_production_delivery_state_trigger();

drop trigger if exists production_delivery_batches_finish_project on public.production_delivery_batches;
create trigger production_delivery_batches_finish_project
after update of status on public.production_delivery_batches
for each row execute function private.sync_production_delivery_state_trigger();

drop trigger if exists production_box_edit_requests_finish_project on public.production_box_edit_requests;
create trigger production_box_edit_requests_finish_project
after update of status on public.production_box_edit_requests
for each row execute function private.sync_production_delivery_state_trigger();

-- Used by payment forms and payment requests only: labor can still be owed
-- after Production is complete. Box changes keep their own lock.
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
      and job.production_archived_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;
  return new;
end;
$$;

-- Payment after completion; no payment on a box with a change waiting for the
-- GM or while the quotation is being revised.
CREATE OR REPLACE FUNCTION public.request_production_box_advances(p_organization_id uuid, p_production_job_id uuid, p_items jsonb, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_item record;
  v_box public.production_box_maker_boxes%rowtype;
  v_form public.production_payment_forms%rowtype;
  v_request_id uuid;
  v_amount numeric(14,2);
  v_paid numeric(14,2);
  v_pending numeric(14,2);
  v_remaining numeric(14,2);
  v_total numeric(14,2) := 0;
  v_count integer := 0;
  v_year integer := extract(year from (now() at time zone 'Asia/Manila'))::integer;
  v_sequence integer;
  v_control_number text;
  v_requested_by_name text;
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
      and job.production_archived_at is null
  ) then
    raise exception 'The Production project is no longer active';
  end if;
  if exists (
    select 1
    from public.production_jobs job
    join public.quotations quotation on quotation.id = job.quotation_id
    where job.id = p_production_job_id
      and quotation.status::text <> 'approved'
  ) then
    raise exception 'The quotation is being revised. Payment forms can continue after it is approved again';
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
  perform pg_advisory_xact_lock(hashtext(p_organization_id::text || ':payment-form:' || v_year::text));

  select coalesce(max(form.control_sequence), 0) + 1
  into v_sequence
  from public.production_payment_forms form
  where form.organization_id = p_organization_id
    and form.control_year = v_year;
  v_control_number := format('HTTP-PA-%s-%s', v_year, lpad(v_sequence::text, 4, '0'));

  insert into public.production_payment_forms (
    organization_id, production_job_id, control_year, control_sequence,
    control_number, payee, address, purpose, request_note, total_requested,
    status, requested_by
  )
  values (
    p_organization_id, p_production_job_id, v_year, v_sequence,
    v_control_number, 'IN-HOUSE PRODUCTION', 'QUEZON CITY',
    'BOX MAKER ADVANCE PAYMENT', btrim(p_note), 0,
    'awaiting_pdf', (select auth.uid())
  )
  returning * into v_form;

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
      select 1 from public.production_box_edit_requests request
      where request.box_id = v_box.id and request.status = 'pending'
    ) or exists (
      select 1 from public.production_box_transfer_requests request
      where request.source_box_id = v_box.id and request.status = 'pending'
    ) then
      raise exception '"%" has a change waiting for the General Manager. Request payment after it is decided', v_box.box_name;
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
      organization_id, production_job_id, assignment_id, box_id, payment_form_id, project_fund_id,
      requested_amount, approved_amount, status, approval_path,
      request_note, requested_by, decided_by, decided_at, decision_note,
      cashout_status
    )
    values (
      p_organization_id, p_production_job_id, v_box.assignment_id, v_box.id, v_form.id, null,
      v_amount, v_amount, 'approved', 'direct_finance',
      btrim(p_note), (select auth.uid()), (select auth.uid()), now(),
      'Direct Finance request; GM payment approval is not required.',
      'awaiting_cashout'
    )
    returning id into v_request_id;

    v_total := round(v_total + v_amount, 2);
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    raise exception 'Add at least one positive advance amount';
  end if;

  update public.production_payment_forms form
  set total_requested = v_total,
      updated_at = now()
  where form.id = v_form.id;

  select coalesce(nullif(btrim(profile.full_name), ''), 'Production Manager')
  into v_requested_by_name
  from public.profiles profile
  where profile.id = (select auth.uid());
  v_requested_by_name := coalesce(v_requested_by_name, 'Production Manager');

  return jsonb_build_object(
    'id', v_form.id,
    'control_number', v_form.control_number,
    'payee', v_form.payee,
    'address', v_form.address,
    'purpose', v_form.purpose,
    'requested_by_name', v_requested_by_name,
    'requested_at', v_form.requested_at,
    'total_requested', v_total,
    'request_ids', coalesce((
      select jsonb_agg(request.id order by request.id)
      from public.production_cash_advance_requests request
      where request.payment_form_id = v_form.id
    ), '[]'::jsonb)
  );
end;
$function$;

-- A reason is required when the labor cost is zero.
CREATE OR REPLACE FUNCTION public.add_production_box_maker_boxes(p_organization_id uuid, p_assignment_id uuid, p_boxes jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_assignment public.production_box_maker_assignments%rowtype;
  v_item record;
  v_count integer := 0;
  v_name text;
  v_quantity integer;
  v_labor_cost numeric(14,2);
  v_labor_note text;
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
      labor_cost numeric,
      labor_note text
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
    v_labor_note := nullif(btrim(coalesce(v_item.labor_note, '')), '');
    if v_labor_cost = 0 and v_labor_note is null then
      raise exception 'Add a reason for "%" because its labor cost is zero', v_name;
    end if;
    if length(v_labor_note) > 500 then
      raise exception 'The zero labor reason must be 500 characters or fewer';
    end if;

    insert into public.production_box_maker_boxes (
      organization_id, production_job_id, assignment_id,
      box_name, quantity, labor_cost, labor_note, created_by, updated_by
    )
    values (
      p_organization_id, v_assignment.production_job_id, v_assignment.id,
      v_name, v_quantity, v_labor_cost,
      case when v_labor_cost = 0 then v_labor_note end, (select auth.uid()), (select auth.uid())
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
$function$;

CREATE OR REPLACE FUNCTION public.review_production_box_edit_request(p_request_id uuid, p_decision text, p_decision_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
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
      labor_note = case when v_request.proposed_labor_cost = 0
        then coalesce(box.labor_note, left(v_request.request_note, 500)) end,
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
$function$;

-- No future delivery dates.
CREATE OR REPLACE FUNCTION public.record_production_delivery(p_organization_id uuid, p_production_job_id uuid, p_delivery_id uuid, p_delivery_date date, p_recipient text, p_delivery_note text, p_proof_storage_path text, p_proof_file_name text, p_proof_content_type text, p_proof_file_size bigint, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_job public.production_jobs%rowtype;
  v_item jsonb;
  v_box public.production_box_maker_boxes%rowtype;
  v_box_id uuid;
  v_quantity integer;
  v_item_count integer;
  v_unique_box_count integer;
  v_delivered_quantity integer;
  v_total_delivery_quantity integer := 0;
  v_target_quantity numeric;
  v_box_target_quantity numeric;
  v_delivery_sequence integer;
begin
  if (select auth.uid()) is null
    or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_delivery_id is null then
    raise exception 'A delivery identifier is required';
  end if;
  if p_delivery_date is null then
    raise exception 'A delivery date is required';
  end if;
  if p_delivery_date > (now() at time zone 'Asia/Manila')::date then
    raise exception 'The delivery date cannot be in the future';
  end if;
  if nullif(btrim(coalesce(p_recipient, '')), '') is null
    or length(btrim(p_recipient)) > 160 then
    raise exception 'A delivery recipient is required';
  end if;
  if length(coalesce(p_delivery_note, '')) > 2000 then
    raise exception 'Delivery notes must be 2000 characters or fewer';
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'Add at least one box quantity to the delivery';
  end if;
  select count(*), count(distinct nullif(element ->> 'box_id', ''))
  into v_item_count, v_unique_box_count
  from jsonb_array_elements(p_items) element;
  if v_item_count = 0 or v_item_count <> v_unique_box_count then
    raise exception 'Add each box only once with a positive delivery quantity';
  end if;
  if exists (
    select 1
    from public.production_delivery_batches delivery
    where delivery.id = p_delivery_id
  ) then
    raise exception 'This delivery is already recorded';
  end if;

  select * into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;

  perform private.validate_production_delivery_batch_image(
    p_organization_id,
    p_production_job_id,
    p_delivery_id,
    p_proof_storage_path,
    p_proof_file_name,
    p_proof_content_type,
    p_proof_file_size
  );

  select quotation.project_quantity
  into v_target_quantity
  from public.quotations quotation
  where quotation.id = v_job.quotation_id
    and quotation.organization_id = p_organization_id;

  select coalesce(sum(box.quantity), 0)
  into v_box_target_quantity
  from public.production_box_maker_boxes box
  where box.organization_id = p_organization_id
    and box.production_job_id = p_production_job_id;
  v_target_quantity := v_box_target_quantity;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_box_id := (v_item ->> 'box_id')::uuid;
      v_quantity := (v_item ->> 'quantity')::integer;
    exception when invalid_text_representation then
      raise exception 'Each delivery item needs a valid box and quantity';
    end;
    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Each delivery quantity must be greater than zero';
    end if;

    select box.* into v_box
    from public.production_box_maker_boxes box
    where box.id = v_box_id
      and box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id
    for update;
    if not found then
      raise exception 'One selected box is no longer available for this project';
    end if;

    select coalesce(sum(item.delivered_quantity), 0)
    into v_delivered_quantity
    from public.production_delivery_items item
    join public.production_delivery_batches delivery
      on delivery.id = item.delivery_batch_id
     and delivery.organization_id = p_organization_id
     and delivery.production_job_id = p_production_job_id
     and delivery.status = 'confirmed'
    where item.box_id = v_box.id;

    if v_delivered_quantity + v_quantity > v_box.completed_quantity then
      raise exception 'Delivery quantity for % cannot exceed its completed quantity', v_box.box_name;
    end if;
    v_total_delivery_quantity := v_total_delivery_quantity + v_quantity;
  end loop;

  select coalesce(sum(item.delivered_quantity), 0)
  into v_delivered_quantity
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.organization_id = p_organization_id
   and delivery.production_job_id = p_production_job_id
   and delivery.status = 'confirmed';
  if v_target_quantity is not null
    and v_delivered_quantity + v_total_delivery_quantity > v_target_quantity then
    raise exception 'This delivery would exceed the project quantity';
  end if;

  select coalesce(max(delivery.delivery_sequence), 0) + 1
  into v_delivery_sequence
  from public.production_delivery_batches delivery
  where delivery.production_job_id = p_production_job_id;

  insert into public.production_delivery_batches (
    id, organization_id, production_job_id, delivery_sequence,
    delivery_date, recipient, delivery_note,
    proof_storage_path, proof_file_name, proof_content_type, proof_file_size,
    created_by
  ) values (
    p_delivery_id, p_organization_id, p_production_job_id, v_delivery_sequence,
    p_delivery_date, btrim(p_recipient), nullif(btrim(p_delivery_note), ''),
    p_proof_storage_path, p_proof_file_name, p_proof_content_type, p_proof_file_size,
    (select auth.uid())
  );

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_box_id := (v_item ->> 'box_id')::uuid;
    v_quantity := (v_item ->> 'quantity')::integer;
    select box.* into v_box
    from public.production_box_maker_boxes box
    where box.id = v_box_id
      and box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id;

    insert into public.production_delivery_items (
      organization_id, production_job_id, delivery_batch_id, box_id, assignment_id,
      box_name, box_maker_name, box_quantity, completed_quantity_at_delivery,
      delivered_quantity
    )
    select
      p_organization_id,
      p_production_job_id,
      p_delivery_id,
      v_box.id,
      v_box.assignment_id,
      v_box.box_name,
      maker.name,
      v_box.quantity,
      v_box.completed_quantity,
      v_quantity
    from public.production_box_maker_assignments assignment
    join public.production_box_makers maker
      on maker.id = assignment.box_maker_id
     and maker.organization_id = p_organization_id
    where assignment.id = v_box.assignment_id
      and assignment.organization_id = p_organization_id;
  end loop;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    p_production_job_id,
    'project_partial_delivery_recorded',
    format('Delivery #%s recorded for %s unit(s)', v_delivery_sequence, v_total_delivery_quantity),
    (select auth.uid())
  );

  return jsonb_build_object(
    'id', p_delivery_id,
    'delivery_sequence', v_delivery_sequence,
    'delivered_quantity', v_total_delivery_quantity
  );
end;
$function$;

-- A quantity that differs from the quotation needs a reason first.
CREATE OR REPLACE FUNCTION public.complete_production_operator_project(p_organization_id uuid, p_production_job_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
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
  if not private.production_quantity_confirmed(v_job.id) then
    raise exception 'The boxes entered do not match the quotation. Add a reason before completing Production';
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
  perform private.sync_production_delivery_state(v_job.id);
end;
$function$;

-- Everything the project window needs that the quotation and Finance know.
-- Client payment is a word, not an amount: Production staff cannot see money in.
create or replace function public.get_production_project_context(p_organization_id uuid, p_production_job_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_job public.production_jobs%rowtype;
  v_quotation public.quotations%rowtype;
  v_ordered numeric;
  v_entered numeric;
  v_client_paid numeric;
begin
  if (select auth.uid()) is null or not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;
  select job.* into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null;
  if not found then
    raise exception 'The Production project could not be found';
  end if;
  select quotation.* into v_quotation
  from public.quotations quotation
  where quotation.id = v_job.quotation_id
    and quotation.organization_id = p_organization_id;
  select amounts.ordered, amounts.entered into v_ordered, v_entered
  from private.production_quantities(v_job.id) amounts;
  select coalesce(sum(case when entry.direction = 'in' then entry.amount else -entry.amount end), 0)
  into v_client_paid
  from public.finance_revised_ledger_entries entry
  join public.project_funds fund on fund.id = entry.project_fund_id
  where fund.organization_id = p_organization_id
    and fund.quotation_id = v_job.quotation_id
    and entry.entry_type = 'project_cash_in';

  return jsonb_build_object(
    'ordered_quantity', v_ordered,
    'entered_quantity', v_entered,
    'quantity_confirmed', private.production_quantity_confirmed(v_job.id),
    'quantity_note', case when private.production_quantity_confirmed(v_job.id) and v_ordered <> v_entered
      then v_job.production_quantity_note end,
    'client_payment', case
      when v_client_paid <= 0 then 'unpaid'
      when v_client_paid + 0.01 < coalesce(v_quotation.total_amount, 0) then 'partial'
      else 'paid'
    end,
    'quotation_under_revision', coalesce(v_quotation.status::text <> 'approved', false),
    'quotation_reapproved_at', case when v_quotation.status::text = 'approved'
      and v_quotation.approved_at > v_job.production_added_at then v_quotation.approved_at end,
    -- The first line of each quotation item is its box name.
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'box_name', item.box_name,
        'quantity', item.quantity,
        'remaining', greatest(item.quantity - item.entered, 0)
      ) order by item.position)
      from (
        select named.box_name, named.quantity, named.position, coalesce((
          select sum(box.quantity) from public.production_box_maker_boxes box
          where box.production_job_id = v_job.id
            and (
              lower(btrim(box.box_name)) = lower(named.box_name)
              or lower(regexp_replace(btrim(box.box_name), ' \(\d+\)$', '')) = lower(named.box_name)
            )
        ), 0)::numeric as entered
        from (
          select min(lines.box_name) as box_name, sum(lines.quantity)::numeric as quantity, min(lines.position) as position
          from (
            select left(regexp_replace(btrim(item.description), '\s+', ' ', 'g'), 150) as box_name,
              item.quantity,
              row_number() over (order by item.sort_order, item.created_at, item.id) as position
            from public.quotation_items item
            where item.quotation_id = v_job.quotation_id
              and nullif(btrim(item.description), '') is not null
              and item.quantity > 0
          ) lines
          group by lower(lines.box_name)
        ) named
      ) item
    ), '[]'::jsonb),
    'pending_change_box_ids', coalesce((
      select jsonb_agg(distinct pending.box_id)
      from (
        select request.box_id from public.production_box_edit_requests request
        where request.production_job_id = v_job.id and request.status = 'pending'
        union
        select request.source_box_id from public.production_box_transfer_requests request
        where request.production_job_id = v_job.id and request.status = 'pending'
      ) pending
    ), '[]'::jsonb),
    'labor_notes', coalesce((
      select jsonb_object_agg(box.id, box.labor_note)
      from public.production_box_maker_boxes box
      where box.production_job_id = v_job.id and box.labor_cost = 0 and box.labor_note is not null
    ), '{}'::jsonb),
    'due_date_changes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'note', activity.note,
        'changed_at', activity.created_at,
        'changed_by', coalesce(nullif(btrim(profile.full_name), ''), 'Team member')
      ) order by activity.created_at desc)
      from public.production_job_activity activity
      left join public.profiles profile on profile.id = activity.actor_id
      where activity.production_job_id = v_job.id and activity.action = 'due_date_changed'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.set_production_quantity_note(p_organization_id uuid, p_production_job_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_ordered numeric;
  v_entered numeric;
begin
  if (select auth.uid()) is null or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if v_note is null or length(v_note) > 500 then
    raise exception 'A reason between 1 and 500 characters is required';
  end if;
  perform 1 from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  select amounts.ordered, amounts.entered into v_ordered, v_entered
  from private.production_quantities(p_production_job_id) amounts;
  if v_entered = 0 then
    raise exception 'Add the boxes before giving a reason';
  end if;
  if v_ordered = v_entered then
    raise exception 'The boxes already match the quotation';
  end if;

  update public.production_jobs job
  set production_quantity_note = v_note,
      production_quantity_note_for = trim_scale(v_ordered)::text || ':' || trim_scale(v_entered)::text
  where job.id = p_production_job_id;
  insert into public.production_job_activity (organization_id, production_job_id, action, note, actor_id)
  values (p_organization_id, p_production_job_id, 'quantity_difference_explained',
    format('Ordered %s, entered %s: %s', trim_scale(v_ordered), trim_scale(v_entered), v_note), (select auth.uid()));
  perform private.sync_production_delivery_state(p_production_job_id);
end;
$$;

create or replace function public.change_production_due_date(
  p_organization_id uuid, p_production_job_id uuid, p_due_date date, p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.production_jobs%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if (select auth.uid()) is null or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_due_date is null then
    raise exception 'A project due date is required';
  end if;
  if v_reason is null or length(v_reason) > 500 then
    raise exception 'A reason between 1 and 500 characters is required';
  end if;
  select job.* into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.status::text in ('delivered', 'cancelled') then
    raise exception 'The due date cannot be changed after the project is finished';
  end if;
  if v_job.production_project_due_date = p_due_date then
    raise exception 'Choose a different due date';
  end if;

  update public.production_jobs job
  set production_project_due_date = p_due_date
  where job.id = v_job.id;
  insert into public.production_job_activity (organization_id, production_job_id, action, note, actor_id)
  values (p_organization_id, v_job.id, 'due_date_changed',
    format('%s to %s: %s', coalesce(to_char(v_job.production_project_due_date, 'Mon FMDD, YYYY'), 'No date'),
      to_char(p_due_date, 'Mon FMDD, YYYY'), v_reason), (select auth.uid()));
end;
$$;

-- The older version changed the due date without a reason. No screen uses it.
revoke execute on function public.update_production_operator_project(uuid, uuid, uuid, text, date) from authenticated;

revoke all on function public.get_production_project_context(uuid, uuid) from public, anon;
revoke all on function public.set_production_quantity_note(uuid, uuid, text) from public, anon;
revoke all on function public.change_production_due_date(uuid, uuid, date, text) from public, anon;
grant execute on function public.get_production_project_context(uuid, uuid) to authenticated, service_role;
grant execute on function public.set_production_quantity_note(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.change_production_due_date(uuid, uuid, date, text) to authenticated, service_role;

-- Says which projects are new, which quotation is being revised, and which
-- delivered project still needs a quantity reason. New columns need a new function.
drop function if exists public.list_production_operator_projects(uuid);
CREATE OR REPLACE FUNCTION public.list_production_operator_projects(p_organization_id uuid)
 RETURNS TABLE(quotation_id uuid, quotation_no text, client_name text, project_name text, project_type text, approved_at timestamp with time zone, production_job_id uuid, job_no text, project_schedule_id uuid, due_date date, status_key text, status_label text, status_type_id uuid, operator_remark text, is_added boolean, pdf_available boolean, production_completed_at timestamp with time zone, production_completed_by uuid, completed_at timestamp with time zone, delivered_at timestamp with time zone, delivery_proof_storage_path text, payment_receipt_storage_path text, is_fully_delivered boolean, assigned_quantity integer, completed_quantity integer, delivered_quantity integer, remaining_to_make integer, remaining_to_deliver integer, production_added_at timestamp with time zone, is_new boolean, quotation_under_revision boolean, quantity_check_needed boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      when final_state.quantity_check_needed then 'Quantity Check Needed'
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
    greatest(box_progress.assigned_quantity - delivery_progress.delivered_quantity, 0),
    job.production_added_at,
    coalesce(case when job.production_added_at is not null then job.production_added_at else quotation.approved_at end
      >= private.production_update_started_at(), false),
    (job.production_added_at is not null and quotation.status::text <> 'approved'),
    final_state.quantity_check_needed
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
    select
      (all_delivered.yes and quantity.confirmed) as is_fully_delivered,
      (all_delivered.yes and not quantity.confirmed) as quantity_check_needed
    from (
      select (
        job.production_added_at is not null
        and box_progress.assigned_quantity > 0
        and delivery_progress.delivered_quantity >= box_progress.assigned_quantity
      ) as yes
    ) all_delivered
    cross join lateral (
      -- Work finished before this check existed stays finished.
      select case when all_delivered.yes and job.production_completed_at is null
        then private.production_quantity_confirmed(job.id) else true end as confirmed
    ) quantity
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
$function$;
revoke all on function public.list_production_operator_projects(uuid) from public, anon;
grant execute on function public.list_production_operator_projects(uuid) to authenticated, service_role;

-- Shows labor still owed on new projects, even before the first payment form.
drop function if exists public.list_production_box_maker_payroll_projects(uuid);
CREATE OR REPLACE FUNCTION public.list_production_box_maker_payroll_projects(p_organization_id uuid)
 RETURNS TABLE(production_job_id uuid, quotation_id uuid, quotation_no text, project_name text, client_name text, company_name text, box_maker_names text, control_numbers text, box_maker_count bigint, form_count bigint, total_requested numeric, total_paid numeric, last_cashout_date date, last_activity_at timestamp with time zone, status text, unpaid_labor numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
#variable_conflict use_column
begin
  if not private.can_view_production_payment_details(p_organization_id) then
    raise exception 'Production or Finance payment access is required';
  end if;

  return query
  with project_makers as (
    select
      form.production_job_id,
      string_agg(distinct maker.name, ', ' order by maker.name) as box_maker_names,
      count(distinct request.assignment_id)::bigint as box_maker_count
    from public.production_payment_forms form
    join public.production_cash_advance_requests request
      on request.payment_form_id = form.id
     and request.organization_id = p_organization_id
    join public.production_box_maker_assignments assignment
      on assignment.id = request.assignment_id
     and assignment.organization_id = p_organization_id
    join public.production_box_makers maker
      on maker.id = assignment.box_maker_id
     and maker.organization_id = p_organization_id
    where form.organization_id = p_organization_id
      and form.status in ('awaiting_finance', 'returned', 'paid')
    group by form.production_job_id
  ), form_activity as (
    select
      form.id as form_id,
      form.production_job_id,
      quotation.id as quotation_id,
      quotation.quotation_no,
      coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no) as project_name,
      quotation.client_name,
      customer.company_name,
      form.control_number,
      form.total_requested,
      form.status,
      form.requested_at,
      form.returned_at,
      form.paid_at,
      cashout.transaction_date as cashout_date,
      coalesce(form.paid_at, form.returned_at, form.requested_at) as activity_at
    from public.production_payment_forms form
    join public.production_jobs job
      on job.id = form.production_job_id
     and job.organization_id = p_organization_id
    join public.quotations quotation
      on quotation.id = job.quotation_id
     and quotation.organization_id = p_organization_id
    left join public.customers customer
      on customer.id = quotation.customer_id
     and customer.organization_id = p_organization_id
    left join public.production_box_maker_cashout_batches cashout
      on cashout.id = form.cashout_batch_id
     and cashout.organization_id = p_organization_id
    where form.organization_id = p_organization_id
      and form.status in ('awaiting_finance', 'returned', 'paid')
    group by
      form.id,
      form.production_job_id,
      quotation.id,
      quotation.quotation_no,
      quotation.project_name,
      quotation.client_name,
      customer.company_name,
      form.control_number,
      form.total_requested,
      form.status,
      form.requested_at,
      form.returned_at,
      form.paid_at,
      cashout.transaction_date
  ), new_labor as (
    -- Labor still owed on projects added since this update, with or without a form.
    select
      job.id as production_job_id,
      quotation.id as quotation_id,
      quotation.quotation_no,
      coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no) as project_name,
      quotation.client_name,
      customer.company_name,
      makers.names,
      makers.maker_count,
      job.production_added_at,
      greatest(totals.labor - coalesce(paid.amount, 0), 0)::numeric(14,2) as unpaid
    from public.production_jobs job
    join public.quotations quotation
      on quotation.id = job.quotation_id
     and quotation.organization_id = p_organization_id
    left join public.customers customer
      on customer.id = quotation.customer_id
     and customer.organization_id = p_organization_id
    cross join lateral (
      select coalesce(sum(box.total_labor_cost), 0) as labor
      from public.production_box_maker_boxes box
      where box.production_job_id = job.id
    ) totals
    cross join lateral (
      select string_agg(distinct maker.name, ', ' order by maker.name) as names,
        count(distinct assignment.id)::bigint as maker_count
      from public.production_box_maker_assignments assignment
      join public.production_box_makers maker on maker.id = assignment.box_maker_id
      where assignment.production_job_id = job.id
        and exists (
          select 1 from public.production_box_maker_boxes box where box.assignment_id = assignment.id
        )
    ) makers
    left join lateral (
      select sum(coalesce(request.approved_amount, request.requested_amount)) as amount
      from public.production_cash_advance_requests request
      where request.production_job_id = job.id
        and request.status = 'approved'
        and request.cashout_status = 'paid'
    ) paid on true
    where job.organization_id = p_organization_id
      and job.production_added_at >= private.production_update_started_at()
      and job.production_archived_at is null
      and job.status::text <> 'cancelled'
      and totals.labor > 0
  ), listed as (
  select
    activity.production_job_id,
    activity.quotation_id,
    activity.quotation_no,
    activity.project_name,
    activity.client_name,
    activity.company_name,
    coalesce(max(makers.box_maker_names), '') as box_maker_names,
    string_agg(distinct activity.control_number, ', ' order by activity.control_number) as control_numbers,
    coalesce(max(makers.box_maker_count), 0)::bigint as box_maker_count,
    count(*)::bigint as form_count,
    sum(activity.total_requested)::numeric(14,2) as total_requested,
    sum(case when activity.status = 'paid' then activity.total_requested else 0 end)::numeric(14,2) as total_paid,
    max(activity.cashout_date) as last_cashout_date,
    max(activity.activity_at) as last_activity_at,
    (array_agg(activity.status order by activity.activity_at desc, activity.form_id desc))[1] as status
  from form_activity activity
  left join project_makers makers on makers.production_job_id = activity.production_job_id
  group by
    activity.production_job_id,
    activity.quotation_id,
    activity.quotation_no,
    activity.project_name,
    activity.client_name,
    activity.company_name
  )
  select listed.production_job_id, listed.quotation_id, listed.quotation_no, listed.project_name,
    listed.client_name, listed.company_name, listed.box_maker_names, listed.control_numbers,
    listed.box_maker_count, listed.form_count, listed.total_requested, listed.total_paid,
    listed.last_cashout_date, listed.last_activity_at, listed.status, new_labor.unpaid
  from listed
  left join new_labor on new_labor.production_job_id = listed.production_job_id
  union all
  select new_labor.production_job_id, new_labor.quotation_id, new_labor.quotation_no, new_labor.project_name,
    new_labor.client_name, new_labor.company_name, coalesce(new_labor.names, ''), '',
    new_labor.maker_count, 0::bigint, 0::numeric(14,2), 0::numeric(14,2),
    null::date, new_labor.production_added_at, 'no_payment_form'::text, new_labor.unpaid
  from new_labor
  where new_labor.unpaid > 0
    and not exists (select 1 from listed where listed.production_job_id = new_labor.production_job_id)
  order by 14 desc, 3 asc;
end;
$function$;
revoke all on function public.list_production_box_maker_payroll_projects(uuid) from public, anon;
grant execute on function public.list_production_box_maker_payroll_projects(uuid) to authenticated, service_role;

-- Uses the same status words as the Production page.
CREATE OR REPLACE FUNCTION public.list_labor_payment_summary_projects(p_organization_id uuid)
 RETURNS TABLE(production_job_id uuid, quotation_no text, project_name text, client_name text, project_type text, status_label text, production_archived_at timestamp with time zone, payment_count bigint, latest_paid_at timestamp with time zone, total_paid numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;

  return query
  select
    job.id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    case
      when job.status::text = 'delivered' then 'Completed'
      when job.production_completed_at is not null or job.status::text = 'completed' then 'Production Complete'
      else 'In Production'
    end,
    job.production_archived_at,
    count(request.id)::bigint,
    max(request.cashout_completed_at),
    round(sum(coalesce(request.approved_amount, request.requested_amount)), 2)
  from public.production_cash_advance_requests request
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  where request.organization_id = p_organization_id
    and request.project_fund_id is null
    and request.status = 'approved'
    and request.cashout_status = 'paid'
    and request.daily_fund_transaction_id is not null
  group by job.id, quotation.quotation_no, quotation.project_name,
    quotation.client_name, quotation.project_types,
    job.status, job.production_completed_at, job.production_archived_at
  order by max(request.cashout_completed_at) desc, quotation.quotation_no;
end;
$function$;

-- Completed Projects also counts new projects in the month they are fully delivered.
CREATE OR REPLACE FUNCTION public.shared_kpi_sales_pipeline(p_organization_id uuid, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_month_start date := date_trunc('month', coalesce(p_month, current_date))::date;
  v_next_month date := (date_trunc('month', coalesce(p_month, current_date)) + interval '1 month')::date;
  v_dashboard jsonb;
  v_result jsonb;
begin
  if not exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
  ) then
    raise exception 'Not authorized for this organization';
  end if;

  v_dashboard := public.shared_kpi_dashboard(p_organization_id, p_month);

  with base_leads as (
    select
      lead.id,
      coalesce(lead.date_sent, (lead.created_at at time zone 'Asia/Manila')::date) as generated_on
    from public.leads lead
    where lead.organization_id = p_organization_id
  )
  select jsonb_build_object(
    'kpi_version', coalesce(v_dashboard->'kpi_version', '2'::jsonb),
    'reporting_month', v_month_start,
    'leads_generated', coalesce(v_dashboard->'leads_generated', '0'::jsonb),
    'leads_contacted', coalesce(v_dashboard->'leads_contacted', '0'::jsonb),
    'quoted_leads', coalesce(v_dashboard->'quoted_leads', '0'::jsonb),
    'funnel_paid_leads', coalesce(v_dashboard->'funnel_paid_leads', '0'::jsonb),
    'funnel_completed_projects', coalesce((
      select count(distinct schedule.id)
      from public.project_schedules schedule
      join public.quotations quotation
        on quotation.id = schedule.quotation_id
       and quotation.organization_id = p_organization_id
      join base_leads lead on lead.id = quotation.lead_id
      where schedule.organization_id = p_organization_id
        and schedule.completed_at is not null
        and (schedule.completed_at at time zone 'Asia/Manila')::date >= v_month_start
        and (schedule.completed_at at time zone 'Asia/Manila')::date < v_next_month
        and lead.generated_on >= v_month_start
        and lead.generated_on < v_next_month
    ), 0) + coalesce((
      select count(distinct job.quotation_id)
      from public.production_jobs job
      where job.organization_id = p_organization_id
        and job.production_added_at >= private.production_update_started_at()
        and job.production_archived_at is null
        and job.production_delivered_on >= v_month_start
        and job.production_delivered_on < v_next_month
        and not exists (
          select 1 from public.project_schedules schedule
          where schedule.quotation_id = job.quotation_id
            and schedule.completed_at is not null
        )
    ), 0),
    'pipeline_scope', 'organization'
  )
  into v_result;

  return v_result;
end;
$function$;

notify pgrst, 'reload schema';

commit;
