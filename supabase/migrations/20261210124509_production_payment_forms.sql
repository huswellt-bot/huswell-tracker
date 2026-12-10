-- Create one immutable, printable payment form for each project-level
-- Production advance request. The cash advance rows remain the ledger source;
-- the form is the grouped document sent to Finance.

begin;

alter table public.production_box_maker_cashout_batches
  add column if not exists receipt_storage_path text,
  add column if not exists receipt_file_name text,
  add column if not exists receipt_content_type text,
  add column if not exists receipt_file_size bigint;

create table if not exists public.production_payment_forms (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  control_year integer not null,
  control_sequence integer not null,
  control_number text not null,
  payee text not null default 'IN-HOUSE PRODUCTION',
  address text not null default 'QUEZON CITY',
  purpose text not null default 'BOX MAKER ADVANCE PAYMENT',
  request_note text not null check (length(btrim(request_note)) between 1 and 2000),
  total_requested numeric(14,2) not null,
  status text not null default 'awaiting_pdf'
    check (status in ('awaiting_pdf', 'awaiting_finance', 'returned', 'paid', 'superseded')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  pdf_storage_path text,
  pdf_file_name text,
  pdf_content_type text,
  pdf_file_size bigint,
  pdf_generated_at timestamptz,
  returned_by uuid references auth.users(id) on delete set null,
  returned_at timestamptz,
  return_note text check (return_note is null or length(btrim(return_note)) between 1 and 2000),
  paid_by uuid references auth.users(id) on delete set null,
  paid_at timestamptz,
  cashout_batch_id uuid references public.production_box_maker_cashout_batches(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint production_payment_forms_control_key
    unique (organization_id, control_year, control_sequence),
  constraint production_payment_forms_number_key
    unique (organization_id, control_number),
  constraint production_payment_forms_total_check
    check (total_requested > 0 or status = 'awaiting_pdf'),
  constraint production_payment_forms_pdf_metadata_check
    check (
      (pdf_storage_path is null and pdf_generated_at is null and pdf_file_name is null)
      or (
        pdf_storage_path is not null
        and pdf_generated_at is not null
        and pdf_file_name is not null
        and pdf_content_type = 'application/pdf'
        and pdf_file_size is not null
        and pdf_file_size > 0
      )
    )
);

create index if not exists production_payment_forms_org_job_idx
  on public.production_payment_forms (organization_id, production_job_id, requested_at desc);
create index if not exists production_payment_forms_org_status_idx
  on public.production_payment_forms (organization_id, status, requested_at desc);

alter table public.production_cash_advance_requests
  add column if not exists payment_form_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.production_cash_advance_requests'::regclass
      and conname = 'production_cash_advance_payment_form_fk'
  ) then
    alter table public.production_cash_advance_requests
      add constraint production_cash_advance_payment_form_fk
      foreign key (payment_form_id)
      references public.production_payment_forms(id)
      on delete restrict;
  end if;
end;
$$;

create index if not exists production_cash_advance_payment_form_idx
  on public.production_cash_advance_requests (payment_form_id, requested_at desc)
  where payment_form_id is not null;

alter table public.production_payment_forms enable row level security;
revoke all on public.production_payment_forms from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'production-payment-forms',
  'production-payment-forms',
  false,
  10485760,
  array['application/pdf']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "production payment forms: requester upload" on storage.objects;
create policy "production payment forms: requester upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'production-payment-forms'
  and name ~* '^[0-9a-f-]{36}/payment-forms/[0-9a-f-]{36}\.pdf$'
  and exists (
    select 1
    from public.production_payment_forms form
    where form.organization_id::text = split_part(name, '/', 1)
      and form.id::text = split_part(split_part(name, '/', 3), '.', 1)
      and form.requested_by = (select auth.uid())
      and form.status = 'awaiting_pdf'
      and form.pdf_storage_path is null
      and private.has_production_operations(form.organization_id)
  )
);

drop policy if exists "production payment forms: authorized read" on storage.objects;
create policy "production payment forms: authorized read"
on storage.objects for select to authenticated
using (
  bucket_id = 'production-payment-forms'
  and exists (
    select 1
    from public.production_payment_forms form
    where form.pdf_storage_path = storage.objects.name
      and private.can_view_production(form.organization_id)
  )
);

drop policy if exists "production payment forms: pending requester read" on storage.objects;
create policy "production payment forms: pending requester read"
on storage.objects for select to authenticated
using (
  bucket_id = 'production-payment-forms'
  and owner_id = (select auth.uid())::text
  and exists (
    select 1
    from public.production_payment_forms form
    where form.organization_id::text = split_part(name, '/', 1)
      and form.id::text = split_part(split_part(name, '/', 3), '.', 1)
      and form.requested_by = (select auth.uid())
      and form.status = 'awaiting_pdf'
      and form.pdf_storage_path is null
  )
);

drop policy if exists "production payment forms: pending requester delete" on storage.objects;
create policy "production payment forms: pending requester delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'production-payment-forms'
  and owner_id = (select auth.uid())::text
  and exists (
    select 1
    from public.production_payment_forms form
    where form.organization_id::text = split_part(name, '/', 1)
      and form.id::text = split_part(split_part(name, '/', 3), '.', 1)
      and form.requested_by = (select auth.uid())
      and form.status = 'awaiting_pdf'
      and form.pdf_storage_path is null
  )
);

drop function if exists public.request_production_box_advances(uuid, uuid, jsonb, text);
create function public.request_production_box_advances(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_items jsonb,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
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
      and job.production_completed_at is null
  ) then
    raise exception 'The Production project is no longer active';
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
$$;

create or replace function public.discard_production_payment_form_draft(
  p_organization_id uuid,
  p_form_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_form public.production_payment_forms%rowtype;
  v_actor uuid := (select auth.uid());
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select * into v_form
  from public.production_payment_forms form
  where form.id = p_form_id
    and form.organization_id = p_organization_id
    and form.requested_by = v_actor
  for update;
  if not found or v_form.status <> 'awaiting_pdf' then
    raise exception 'Only an unfinished payment form can be discarded';
  end if;

  update public.production_cash_advance_requests request
  set status = 'cancelled',
      decided_by = v_actor,
      decided_at = now(),
      decision_note = 'Payment form PDF could not be prepared; request was cancelled for retry.',
      updated_at = now()
  where request.payment_form_id = v_form.id;

  update public.production_payment_forms form
  set status = 'superseded',
      updated_at = now()
  where form.id = v_form.id;
end;
$$;

create or replace function public.attach_production_payment_form_pdf(
  p_organization_id uuid,
  p_form_id uuid,
  p_storage_path text,
  p_file_name text,
  p_file_size bigint
)
returns public.production_payment_forms
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_form public.production_payment_forms%rowtype;
  v_expected_path text;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_file_size is null or p_file_size <= 0 or p_file_size > 10485760 then
    raise exception 'The payment form PDF must be between 1 byte and 10 MB';
  end if;
  select * into v_form
  from public.production_payment_forms form
  where form.id = p_form_id
    and form.organization_id = p_organization_id
    and form.requested_by = (select auth.uid())
  for update;
  if not found then
    raise exception 'Payment form not found';
  end if;
  if v_form.status <> 'awaiting_pdf' or v_form.pdf_storage_path is not null then
    raise exception 'This payment form has already been attached or finalized';
  end if;
  v_expected_path := p_organization_id::text || '/payment-forms/' || p_form_id::text || '.pdf';
  if p_storage_path <> v_expected_path then
    raise exception 'The payment form PDF path is invalid';
  end if;
  if nullif(btrim(coalesce(p_file_name, '')), '') is null
    or length(btrim(p_file_name)) > 180 then
    raise exception 'A payment form file name is required';
  end if;

  update public.production_payment_forms form
  set status = 'awaiting_finance',
      pdf_storage_path = p_storage_path,
      pdf_file_name = btrim(p_file_name),
      pdf_content_type = 'application/pdf',
      pdf_file_size = p_file_size,
      pdf_generated_at = now(),
      updated_at = now()
  where form.id = v_form.id
  returning * into v_form;
  return v_form;
end;
$$;

create or replace function public.list_production_payment_forms(
  p_organization_id uuid,
  p_production_job_id uuid default null
)
returns table (
  id uuid,
  control_number text,
  production_job_id uuid,
  quotation_no text,
  project_name text,
  client_name text,
  project_type text,
  payee text,
  address text,
  purpose text,
  request_note text,
  total_requested numeric,
  status text,
  requested_by_name text,
  requested_at timestamptz,
  pdf_storage_path text,
  pdf_file_name text,
  pdf_generated_at timestamptz,
  item_count bigint,
  box_maker_count bigint,
  request_ids uuid[],
  paid_at timestamptz,
  returned_at timestamptz,
  return_note text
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
    form.id,
    form.control_number,
    form.production_job_id,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    form.payee,
    form.address,
    form.purpose,
    form.request_note,
    form.total_requested,
    form.status,
    coalesce(nullif(btrim(profile.full_name), ''), 'Production Manager'),
    form.requested_at,
    form.pdf_storage_path,
    form.pdf_file_name,
    form.pdf_generated_at,
    (
      select count(*)
      from public.production_cash_advance_requests request
      where request.payment_form_id = form.id
    ),
    (
      select count(distinct request.assignment_id)
      from public.production_cash_advance_requests request
      where request.payment_form_id = form.id
    ),
    (
      select array_agg(request.id order by request.id)
      from public.production_cash_advance_requests request
      where request.payment_form_id = form.id
    ),
    form.paid_at,
    form.returned_at,
    form.return_note
  from public.production_payment_forms form
  join public.production_jobs job
    on job.id = form.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.profiles profile on profile.id = form.requested_by
  where form.organization_id = p_organization_id
    and (p_production_job_id is null or form.production_job_id = p_production_job_id)
  order by form.requested_at desc, form.id desc;
end;
$$;

create or replace function public.return_production_payment_form(
  p_organization_id uuid,
  p_form_id uuid,
  p_return_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_form public.production_payment_forms%rowtype;
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can return a payment form';
  end if;
  if nullif(btrim(coalesce(p_return_note, '')), '') is null
    or length(btrim(p_return_note)) > 2000 then
    raise exception 'A return note between 1 and 2000 characters is required';
  end if;

  select * into v_form
  from public.production_payment_forms form
  where form.id = p_form_id
    and form.organization_id = p_organization_id
  for update;
  if not found or v_form.status <> 'awaiting_finance' then
    raise exception 'Only a payment form awaiting Finance can be returned';
  end if;

  if exists (
    select 1
    from public.production_cash_advance_requests request
    where request.payment_form_id = v_form.id
      and (
        request.status <> 'approved'
        or request.cashout_status <> 'awaiting_cashout'
      )
  ) then
    raise exception 'This payment form is no longer available for revision';
  end if;

  update public.production_cash_advance_requests request
  set status = 'needs_revision',
      cashout_status = 'awaiting_cashout',
      decided_by = v_actor,
      decided_at = now(),
      decision_note = btrim(p_return_note),
      updated_at = now()
  where request.payment_form_id = v_form.id;

  update public.production_payment_forms form
  set status = 'returned',
      returned_by = v_actor,
      returned_at = now(),
      return_note = btrim(p_return_note),
      updated_at = now()
  where form.id = v_form.id;
end;
$$;

drop function if exists public.list_finance_production_box_maker_cashout_requests(uuid);
create function public.list_finance_production_box_maker_cashout_requests(
  p_organization_id uuid
)
returns table (
  id uuid,
  production_job_id uuid,
  assignment_id uuid,
  box_id uuid,
  payment_form_id uuid,
  control_number text,
  payment_form_status text,
  pdf_storage_path text,
  pdf_file_name text,
  quotation_no text,
  project_name text,
  client_name text,
  project_type text,
  box_maker_name text,
  box_name text,
  planned_quantity integer,
  completed_quantity integer,
  labor_cost numeric,
  box_total_labor_cost numeric,
  paid_amount numeric,
  box_paid_amount numeric,
  payment_amount numeric,
  box_remaining_amount numeric,
  request_note text,
  requested_at timestamptz,
  approved_at timestamptz,
  approved_by_name text,
  approval_path text,
  project_archived_at timestamptz,
  cashout_status text,
  daily_fund_available numeric
)
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can cash out Box Maker payments';
  end if;

  return query
  select
    request.id,
    request.production_job_id,
    request.assignment_id,
    request.box_id,
    request.payment_form_id,
    form.control_number,
    form.status,
    form.pdf_storage_path,
    form.pdf_file_name,
    quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no),
    quotation.client_name,
    quotation.project_types,
    maker.name,
    box.box_name,
    box.quantity,
    box.completed_quantity,
    assignment.labor_cost,
    box.total_labor_cost,
    case when box.id is null then assignment.cash_advance else coalesce((
      select sum(coalesce(previous.approved_amount, previous.requested_amount))
      from public.production_cash_advance_requests previous
      where previous.box_id = box.id
        and previous.status = 'approved'
        and previous.cashout_status = 'paid'
    ), 0) end,
    case when box.id is null then null else coalesce((
      select sum(coalesce(previous.approved_amount, previous.requested_amount))
      from public.production_cash_advance_requests previous
      where previous.box_id = box.id
        and previous.status = 'approved'
        and previous.cashout_status = 'paid'
    ), 0) end,
    coalesce(request.approved_amount, request.requested_amount),
    case when box.id is null then null else greatest(round(
      box.total_labor_cost - coalesce((
        select sum(coalesce(previous.approved_amount, previous.requested_amount))
        from public.production_cash_advance_requests previous
        where previous.box_id = box.id
          and previous.status = 'approved'
          and previous.cashout_status = 'paid'
      ), 0), 2), 0) end,
    request.request_note,
    request.requested_at,
    request.decided_at,
    coalesce(nullif(btrim(profile.full_name), ''), 'Production Manager'),
    request.approval_path,
    job.production_archived_at,
    request.cashout_status,
    private.finance_revised_balance(p_organization_id, 'daily')
  from public.production_cash_advance_requests request
  join public.production_box_maker_assignments assignment
    on assignment.id = request.assignment_id
   and assignment.organization_id = p_organization_id
  join public.production_box_makers maker
    on maker.id = assignment.box_maker_id
   and maker.organization_id = p_organization_id
  join public.production_jobs job
    on job.id = request.production_job_id
   and job.organization_id = p_organization_id
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  left join public.production_box_maker_boxes box
    on box.id = request.box_id
  left join public.production_payment_forms form
    on form.id = request.payment_form_id
   and form.organization_id = p_organization_id
  left join public.profiles profile on profile.id = request.decided_by
  where request.organization_id = p_organization_id
    and request.project_fund_id is null
    and request.status = 'approved'
    and request.cashout_status = 'awaiting_cashout'
    and request.payment_form_id is not null
    and form.status = 'awaiting_finance'
    and form.pdf_storage_path is not null
  order by quotation.quotation_no, maker.name, box.box_name, request.requested_at, request.id;
end;
$$;

drop function if exists public.cashout_production_box_maker_payments(uuid, uuid[], text, text);
create function public.cashout_production_box_maker_payments(
  p_organization_id uuid,
  p_request_ids uuid[],
  p_reference_number text default null,
  p_note text default null,
  p_receipt_storage_path text default null,
  p_receipt_file_name text default null,
  p_receipt_content_type text default null,
  p_receipt_file_size bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_actor uuid := (select auth.uid());
  v_request_ids uuid[];
  v_assignment_ids uuid[];
  v_batch_id uuid;
  v_job_id uuid;
  v_request public.production_cash_advance_requests%rowtype;
  v_assignment public.production_box_maker_assignments%rowtype;
  v_box public.production_box_maker_boxes%rowtype;
  v_transaction_id uuid;
  v_amount numeric(14,2);
  v_total numeric(14,2) := 0;
  v_count integer := 0;
  v_daily_balance numeric(14,2);
  v_reference text := nullif(btrim(coalesce(p_reference_number, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_actor is null
    or not private.finance_revised_is_accountant(p_organization_id) then
    raise exception 'Only Accounting & Finance can cash out Box Maker payments';
  end if;
  if extract(isodow from (now() at time zone 'Asia/Manila')) not in (2, 5) then
    raise exception 'Box Maker cashout is available on Tuesdays and Fridays only';
  end if;
  if p_request_ids is null or cardinality(p_request_ids) = 0 then
    raise exception 'Select at least one approved Box Maker payment';
  end if;
  if v_reference is null and v_note is null then
    raise exception 'Enter a reference or note for this Box Maker cashout';
  end if;
  if v_reference is not null and length(v_reference) > 160 then
    raise exception 'The Box Maker cashout reference cannot exceed 160 characters';
  end if;
  if v_note is not null and length(v_note) > 2000 then
    raise exception 'The Box Maker cashout note cannot exceed 2000 characters';
  end if;
  perform private.finance_revised_validate_receipt(
    p_organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size
  );

  select array_agg(distinct request_id order by request_id)
  into v_request_ids
  from unnest(p_request_ids) request_id;

  select array_agg(distinct request.assignment_id order by request.assignment_id)
  into v_assignment_ids
  from public.production_cash_advance_requests request
  where request.organization_id = p_organization_id
    and request.id = any(v_request_ids);

  for v_assignment in
    select assignment.*
    from public.production_box_maker_assignments assignment
    where assignment.organization_id = p_organization_id
      and assignment.id = any(v_assignment_ids)
    order by assignment.id
    for update
  loop
    null;
  end loop;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  for v_request in
    select request.*
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    order by request.assignment_id, request.id
    for update
  loop
    v_count := v_count + 1;
    if v_request.project_fund_id is not null
      or v_request.status <> 'approved'
      or v_request.cashout_status <> 'awaiting_cashout'
      or v_request.daily_fund_transaction_id is not null then
      raise exception 'Every selected payment must be approved and awaiting Finance cashout';
    end if;
    if v_job_id is null then
      v_job_id := v_request.production_job_id;
    elsif v_job_id <> v_request.production_job_id then
      raise exception 'Select Box Maker payments from one project at a time';
    end if;
    if v_request.payment_form_id is null then
      raise exception 'Legacy Box Maker requests must be replaced by a submitted payment form';
    end if;
    if exists (
      select 1
      from public.production_payment_forms form
      where form.id = v_request.payment_form_id
        and (
          form.status <> 'awaiting_finance'
          or form.pdf_storage_path is null
        )
    ) then
      raise exception 'Every selected payment form must be ready for Finance cashout';
    end if;
    if exists (
      select 1
      from public.production_cash_advance_requests sibling
      where sibling.payment_form_id = v_request.payment_form_id
        and sibling.status = 'approved'
        and sibling.cashout_status = 'awaiting_cashout'
        and not sibling.id = any(v_request_ids)
    ) then
      raise exception 'Select the complete payment form. Finance cannot cash out only part of a submitted form';
    end if;
    v_amount := round(coalesce(v_request.approved_amount, v_request.requested_amount), 2);

    if v_request.box_id is not null then
      select box.*
      into v_box
      from public.production_box_maker_boxes box
      where box.id = v_request.box_id
        and box.organization_id = p_organization_id
        and box.production_job_id = v_request.production_job_id
        and box.assignment_id = v_request.assignment_id
      for update;
      if not found then
        raise exception 'A selected box payment no longer matches its Box Maker assignment';
      end if;
      if v_amount > greatest(round(
        v_box.total_labor_cost - coalesce((
          select sum(coalesce(previous.approved_amount, previous.requested_amount))
          from public.production_cash_advance_requests previous
          where previous.box_id = v_box.id
            and previous.status = 'approved'
            and previous.cashout_status = 'paid'
        ), 0), 2), 0) + 0.001 then
        raise exception 'A selected payment exceeds the box remaining amount';
      end if;
    end if;

    v_total := v_total + v_amount;
  end loop;

  if v_count <> cardinality(v_request_ids) then
    raise exception 'One or more selected Box Maker payments were not found';
  end if;

  for v_assignment in
    select assignment.*
    from public.production_box_maker_assignments assignment
    where assignment.organization_id = p_organization_id
      and assignment.id = any(v_assignment_ids)
    order by assignment.id
    for update
  loop
    if v_assignment.cash_advance + coalesce((
      select sum(round(coalesce(request.approved_amount, request.requested_amount), 2))
      from public.production_cash_advance_requests request
      where request.organization_id = p_organization_id
        and request.id = any(v_request_ids)
        and request.assignment_id = v_assignment.id
    ), 0) > v_assignment.labor_cost + 0.001 then
      raise exception 'A selected payment exceeds the Box Maker balance';
    end if;
  end loop;

  if not exists (
    select 1
    from public.production_jobs job
    where job.id = v_job_id
      and job.organization_id = p_organization_id
  ) then
    raise exception 'The Production project could not be found';
  end if;

  v_daily_balance := round(coalesce(private.finance_revised_balance(p_organization_id, 'daily'), 0), 2);
  if v_daily_balance + 0.001 < v_total then
    raise exception 'Daily Fund balance is not enough for the selected Box Maker payments';
  end if;

  insert into public.production_box_maker_cashout_batches (
    organization_id, production_job_id, transaction_date,
    reference_number, note,
    receipt_storage_path, receipt_file_name, receipt_content_type, receipt_file_size,
    created_by
  )
  values (
    p_organization_id, v_job_id, (now() at time zone 'Asia/Manila')::date,
    v_reference, v_note,
    p_receipt_storage_path, btrim(p_receipt_file_name), p_receipt_content_type, p_receipt_file_size,
    v_actor
  )
  returning id into v_batch_id;

  for v_request in
    select request.*
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    order by request.assignment_id, request.id
  loop
    v_amount := round(coalesce(v_request.approved_amount, v_request.requested_amount), 2);

    insert into public.finance_revised_transactions (
      organization_id, transaction_kind, amount, transaction_date,
      category, reference_number, note,
      source_production_cash_advance_id,
      receipt_storage_path, receipt_file_name, receipt_content_type, receipt_file_size,
      submitted_by
    )
    values (
      p_organization_id, 'operating_cash_out', v_amount,
      (now() at time zone 'Asia/Manila')::date,
      'Box Maker Payment', v_reference,
      coalesce(v_note, v_request.request_note),
      v_request.id,
      p_receipt_storage_path, btrim(p_receipt_file_name), p_receipt_content_type, p_receipt_file_size,
      v_actor
    )
    returning id into v_transaction_id;

    perform private.post_finance_revised_transaction_pool_v2(
      v_transaction_id,
      v_actor,
      'Finance cashout for approved Box Maker payment'
    );

    update public.production_cash_advance_requests request
    set cashout_status = 'paid',
        cashout_completed_at = now(),
        cashout_completed_by = v_actor,
        cashout_batch_id = v_batch_id,
        daily_fund_transaction_id = v_transaction_id,
        updated_at = now()
    where request.id = v_request.id;
  end loop;

  update public.production_box_maker_assignments assignment
  set cash_advance = round(assignment.cash_advance + selected_totals.amount, 2),
      updated_by = v_actor,
      updated_at = now()
  from (
    select request.assignment_id,
      sum(round(coalesce(request.approved_amount, request.requested_amount), 2)) as amount
    from public.production_cash_advance_requests request
    where request.organization_id = p_organization_id
      and request.id = any(v_request_ids)
    group by request.assignment_id
  ) selected_totals
  where assignment.id = selected_totals.assignment_id
    and assignment.organization_id = p_organization_id;

  update public.production_payment_forms form
  set status = 'paid',
      paid_by = v_actor,
      paid_at = now(),
      cashout_batch_id = v_batch_id,
      updated_at = now()
  where form.id in (
    select distinct request.payment_form_id
    from public.production_cash_advance_requests request
    where request.id = any(v_request_ids)
      and request.payment_form_id is not null
  )
    and not exists (
      select 1
      from public.production_cash_advance_requests request
      where request.payment_form_id = form.id
        and request.status = 'approved'
        and request.cashout_status = 'awaiting_cashout'
    );

  return v_batch_id;
end;
$$;

revoke all on function public.request_production_box_advances(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.request_production_box_advances(uuid, uuid, jsonb, text) to authenticated;
revoke all on function public.discard_production_payment_form_draft(uuid, uuid) from public, anon;
grant execute on function public.discard_production_payment_form_draft(uuid, uuid) to authenticated;
revoke all on function public.attach_production_payment_form_pdf(uuid, uuid, text, text, bigint) from public, anon;
grant execute on function public.attach_production_payment_form_pdf(uuid, uuid, text, text, bigint) to authenticated;
revoke all on function public.list_production_payment_forms(uuid, uuid) from public, anon;
grant execute on function public.list_production_payment_forms(uuid, uuid) to authenticated;
revoke all on function public.return_production_payment_form(uuid, uuid, text) from public, anon;
grant execute on function public.return_production_payment_form(uuid, uuid, text) to authenticated;
revoke all on function public.list_finance_production_box_maker_cashout_requests(uuid) from public, anon;
grant execute on function public.list_finance_production_box_maker_cashout_requests(uuid) to authenticated;
revoke all on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text, text, text, text, bigint) from public, anon;
grant execute on function public.cashout_production_box_maker_payments(uuid, uuid[], text, text, text, text, text, bigint) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'production_payment_forms'
  ) then
    alter publication supabase_realtime add table public.production_payment_forms;
  end if;
end;
$$;

commit;
