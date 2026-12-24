-- Printing Job Order: paper-form update.
-- * Client details come from a Lead or are typed in manually (client_entry).
-- * The PDF signatories are Prepared by (requestor, signed on submit) and
--   Operated by (approver, signed on approval). Names and signature URLs are
--   saved on the Job Order so later profile changes do not alter old PDFs.
-- * The Product Specifications table is fixed to Description, Qty, Unit,
--   Remarks. Job Orders that already saved other columns keep them.

begin;

alter table public.printing_job_requests
  add column if not exists client_entry text,
  add column if not exists prepared_by_signature_url text,
  add column if not exists operated_by_name text,
  add column if not exists operated_by_signature_url text;

alter table public.printing_job_requests
  drop constraint if exists printing_job_requests_client_entry_check;
alter table public.printing_job_requests
  add constraint printing_job_requests_client_entry_check
  check (client_entry is null or client_entry in ('lead', 'manual'));

-- Save: p_client_entry is added last, so callers that omit it keep working
-- (treated as 'lead', the only option before this change).
drop function if exists public.save_printing_job_request_with_lead(uuid, uuid, uuid, text, text, text, text, jsonb, text);

create or replace function public.save_printing_job_request_with_lead(
  p_organization_id uuid,
  p_request_id uuid default null,
  p_lead_id uuid default null,
  p_client_name text default null,
  p_company_name text default null,
  p_contact_number text default null,
  p_delivery_address text default null,
  p_product_rows jsonb default '[]'::jsonb,
  p_notes text default null,
  p_client_entry text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_lead public.leads%rowtype;
  v_schema jsonb;
  v_event_type text;
  v_actor uuid := (select auth.uid());
  v_requester_name text;
  v_job_order_no text;
  v_client_entry text := coalesce(nullif(btrim(coalesce(p_client_entry, '')), ''), 'lead');
  v_client_name text;
  v_company_name text;
  v_contact_number text;
  v_delivery_address text;
begin
  if not private.printing_can_request(p_organization_id) then
    raise exception 'Only Printing request users can create job orders';
  end if;
  if jsonb_typeof(coalesce(p_product_rows, '[]'::jsonb)) <> 'array' then
    raise exception 'Product Specifications rows are invalid';
  end if;
  if v_client_entry not in ('lead', 'manual') then
    raise exception 'Choose Select from Leads or Manual entry for the client details';
  end if;
  if v_client_entry = 'manual' and p_lead_id is not null then
    raise exception 'Manual client details cannot be linked to a Lead';
  end if;

  if p_lead_id is not null then
    select * into v_lead
    from public.leads lead
    where lead.id = p_lead_id
      and lead.organization_id = p_organization_id
    for share;
    if not found then
      raise exception 'Select a Lead from this organization';
    end if;
    if not private.printing_can_use_lead(
      v_lead.organization_id,
      v_lead.created_by,
      v_lead.assigned_to,
      v_lead.endorsed_to
    ) then
      raise exception 'You are not authorized to use this Lead';
    end if;
    v_client_name := nullif(btrim(coalesce(v_lead.contact_name, '')), '');
    v_company_name := nullif(btrim(coalesce(v_lead.client_name, '')), '');
    v_contact_number := nullif(btrim(coalesce(v_lead.phone, '')), '');
    v_delivery_address := nullif(btrim(coalesce(v_lead.address, '')), '');
  else
    v_client_name := nullif(btrim(coalesce(p_client_name, '')), '');
    v_company_name := nullif(btrim(coalesce(p_company_name, '')), '');
    v_contact_number := nullif(btrim(coalesce(p_contact_number, '')), '');
    v_delivery_address := nullif(btrim(coalesce(p_delivery_address, '')), '');
    if v_client_entry = 'manual' then
      if length(v_client_name) > 200 then
        raise exception 'Client Name must be 200 characters or fewer';
      end if;
      if length(v_company_name) > 200 then
        raise exception 'Company Name must be 200 characters or fewer';
      end if;
      if length(v_contact_number) > 200 then
        raise exception 'Contact Number must be 200 characters or fewer';
      end if;
      if length(v_delivery_address) > 500 then
        raise exception 'Delivery Address must be 500 characters or fewer';
      end if;
    end if;
  end if;

  if p_request_id is null then
    select coalesce(
      (select jsonb_agg(
        jsonb_build_object(
          'key', column_def.column_key,
          'label', column_def.label,
          'field_type', column_def.field_type,
          'is_required', column_def.is_required,
          'is_system', column_def.is_system,
          'options', column_def.options,
          'sort_order', column_def.sort_order,
          'is_active', column_def.is_active
        )
        order by column_def.sort_order, column_def.created_at, column_def.id
      )
      from public.printing_form_columns column_def
      where column_def.organization_id = p_organization_id
        and column_def.is_active), '[]'::jsonb)
    into v_schema;

    select coalesce(nullif(btrim(profile.full_name), ''), v_actor::text)
    into v_requester_name
    from public.profiles profile
    where profile.id = v_actor;

    v_job_order_no := private.allocate_printing_job_order_no(p_organization_id);

    insert into public.printing_job_requests (
      organization_id, requested_by, requester_name, lead_id, client_entry,
      client_name, company_name, contact_number, delivery_address,
      product_rows, form_schema_snapshot, notes, status, job_order_no
    ) values (
      p_organization_id, v_actor, coalesce(v_requester_name, v_actor::text), p_lead_id, v_client_entry,
      v_client_name, v_company_name, v_contact_number, v_delivery_address,
      coalesce(p_product_rows, '[]'::jsonb), v_schema,
      nullif(btrim(coalesce(p_notes, '')), ''), 'draft', v_job_order_no
    ) returning * into v_request;
    v_event_type := 'created';
  else
    select * into v_request
    from public.printing_job_requests
    where id = p_request_id
    for update;
    if not found then
      raise exception 'Printing Job Order not found';
    end if;
    if v_request.requested_by <> v_actor then
      raise exception 'Only the requestor can edit this Job Order';
    end if;
    if v_request.status not in ('draft', 'revision_requested') then
      raise exception 'Only a draft or revision-requested Job Order can be edited';
    end if;
    if v_request.organization_id <> p_organization_id then
      raise exception 'This Job Order belongs to a different organization';
    end if;

    if v_request.job_order_no is null then
      v_request.job_order_no := private.allocate_printing_job_order_no(v_request.organization_id);
    end if;

    update public.printing_job_requests
    set job_order_no = v_request.job_order_no,
        lead_id = p_lead_id,
        client_entry = v_client_entry,
        customer_id = case when v_client_entry = 'manual' then null else customer_id end,
        client_name = v_client_name,
        company_name = v_company_name,
        contact_number = v_contact_number,
        delivery_address = v_delivery_address,
        product_rows = coalesce(p_product_rows, '[]'::jsonb),
        notes = nullif(btrim(coalesce(p_notes, '')), ''),
        updated_at = now()
    where id = p_request_id
    returning * into v_request;
    v_event_type := case when v_request.status = 'revision_requested' then 'edited_revision' else 'saved' end;
  end if;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, v_request.id, v_event_type,
    case when v_event_type = 'created' then null else v_request.status end,
    v_request.status, v_actor
  );

  return jsonb_build_object(
    'id', v_request.id,
    'job_order_no', v_request.job_order_no,
    'status', v_request.status,
    'lead_id', v_request.lead_id,
    'client_entry', v_request.client_entry,
    'form_schema_snapshot', v_request.form_schema_snapshot
  );
end;
$$;

revoke execute on function public.save_printing_job_request_with_lead(uuid, uuid, uuid, text, text, text, text, jsonb, text, text)
from public, anon;
grant execute on function public.save_printing_job_request_with_lead(uuid, uuid, uuid, text, text, text, text, jsonb, text, text)
to authenticated;

-- Submit: accepts manual client details and saves the requestor's signature.
create or replace function public.submit_printing_job_request(
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_lead public.leads%rowtype;
  v_customer public.customers%rowtype;
  v_error text;
  v_signature text;
  v_actor uuid := (select auth.uid());
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_can_request(v_request.organization_id)
     or v_request.requested_by <> v_actor then
    raise exception 'Only the requestor can submit this Job Order';
  end if;
  if v_request.status not in ('draft', 'revision_requested') then
    raise exception 'Only a draft or revision-requested Job Order can be submitted';
  end if;
  if not private.printing_has_reviewer(v_request.organization_id) then
    raise exception 'Assign an HP Operator or enable GM Printing review before submitting this Job Order';
  end if;
  if v_request.lead_id is not null then
    select * into v_lead
    from public.leads lead
    where lead.id = v_request.lead_id
      and lead.organization_id = v_request.organization_id;
    if not found then
      raise exception 'The selected Lead is no longer available';
    end if;
    if not private.printing_can_use_lead(
      v_lead.organization_id,
      v_lead.created_by,
      v_lead.assigned_to,
      v_lead.endorsed_to
    ) then
      raise exception 'You are no longer authorized to use this Lead';
    end if;
  elsif v_request.customer_id is not null then
    select * into v_customer
    from public.customers customer
    where customer.id = v_request.customer_id
      and customer.organization_id = v_request.organization_id
      and customer.is_active;
    if not found then
      raise exception 'The selected CRM client is no longer active';
    end if;
  elsif v_request.client_entry = 'manual' then
    null;
  else
    raise exception 'Select a Client / Company from Leads before submitting';
  end if;
  if nullif(btrim(coalesce(v_request.client_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.company_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.contact_number, '')), '') is null then
    if v_request.lead_id is not null then
      raise exception 'The selected Lead must have a Client Name, Company Name, and Contact Number';
    end if;
    if v_request.client_entry = 'manual' then
      raise exception 'Complete the Client Name, Company Name, and Contact Number before submitting';
    end if;
    raise exception 'The selected CRM client must have a Client Name, Company Name, and Contact Number';
  end if;

  v_error := private.validate_printing_product_rows(
    v_request.organization_id,
    v_request.product_rows,
    v_request.form_schema_snapshot
  );
  if v_error is not null then
    raise exception using message = v_error;
  end if;

  if v_request.job_order_no is null then
    v_request.job_order_no := private.allocate_printing_job_order_no(v_request.organization_id);
  end if;

  select nullif(btrim(coalesce(profile.signature_url, '')), '')
  into v_signature
  from public.profiles profile
  where profile.id = v_actor;

  update public.printing_job_requests
  set job_order_no = v_request.job_order_no,
      status = 'pending_review',
      submitted_at = now(),
      prepared_by_signature_url = v_signature,
      reviewed_by = null,
      reviewed_at = null,
      review_note = null,
      operated_by_name = null,
      operated_by_signature_url = null,
      cancelled_at = null,
      updated_at = now()
  where id = p_request_id;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, p_request_id, 'submitted',
    v_request.status, 'pending_review', v_actor
  );

  return jsonb_build_object(
    'id', p_request_id,
    'job_order_no', v_request.job_order_no,
    'status', 'pending_review'
  );
end;
$$;

-- Review: approval saves the operator's name and signature.
create or replace function public.review_printing_job_request(
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid := (select auth.uid());
  v_next_status text;
  v_operator_name text;
  v_operator_signature text;
begin
  if p_decision not in ('approved', 'revision_requested') then
    raise exception 'Use Approve or Request Revision for Printing Job Orders';
  end if;
  if p_decision = 'revision_requested' and (v_note is null or length(v_note) > 2000) then
    raise exception 'A revision note between 1 and 2000 characters is required';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_reviewer(v_request.organization_id) then
    raise exception 'Only the HP Operator or authorized General Manager can review Printing Job Orders';
  end if;
  if v_request.status <> 'pending_review' then
    raise exception 'Only a pending Printing Job Order can be reviewed';
  end if;

  select nullif(btrim(coalesce(profile.full_name, '')), ''),
         nullif(btrim(coalesce(profile.signature_url, '')), '')
  into v_operator_name, v_operator_signature
  from public.profiles profile
  where profile.id = v_actor;

  v_next_status := p_decision;
  update public.printing_job_requests
  set status = v_next_status,
      reviewed_by = v_actor,
      reviewed_at = now(),
      review_note = v_note,
      operated_by_name = case when v_next_status = 'approved' then v_operator_name else null end,
      operated_by_signature_url = case when v_next_status = 'approved' then v_operator_signature else null end,
      updated_at = now()
  where id = p_request_id;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id, note
  ) values (
    v_request.organization_id, p_request_id, p_decision,
    'pending_review', v_next_status, v_actor, v_note
  );
end;
$$;

-- The Product Specifications table can no longer be edited.
create or replace function public.update_printing_form_schema(
  p_organization_id uuid,
  p_expected_version integer,
  p_columns jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
begin
  raise exception 'The Product Specifications table is fixed and can no longer be edited';
end;
$$;

revoke execute on function public.update_printing_form_schema(uuid, integer, jsonb)
from public, anon, authenticated;

-- New Job Orders use only the four built-in columns, with their default names.
update public.printing_form_columns column_def
set is_active = false,
    updated_at = now()
where not column_def.is_system
  and column_def.is_active;

update public.printing_form_columns column_def
set label = defaults.label,
    sort_order = defaults.sort_order,
    is_active = true,
    updated_at = now()
from (
  values
    ('description', 'Description', 10),
    ('quantity', 'Qty', 20),
    ('unit', 'Unit', 30),
    ('remarks', 'Remarks', 40)
) as defaults(column_key, label, sort_order)
where column_def.column_key = defaults.column_key
  and column_def.is_system;

update public.printing_form_settings
set version = version + 1,
    updated_at = now();

-- Backfill existing Job Orders without changing their position in the queue.
alter table public.printing_job_requests disable trigger printing_job_requests_updated_at;

update public.printing_job_requests request
set client_entry = 'lead'
where request.client_entry is null
  and request.customer_id is null;

update public.printing_job_requests request
set prepared_by_signature_url = (
  select nullif(btrim(coalesce(profile.signature_url, '')), '')
  from public.profiles profile
  where profile.id = request.requested_by
)
where request.status in ('pending_review', 'approved')
  and request.prepared_by_signature_url is null;

update public.printing_job_requests request
set operated_by_name = (
      select nullif(btrim(coalesce(profile.full_name, '')), '')
      from public.profiles profile
      where profile.id = request.reviewed_by
    ),
    operated_by_signature_url = (
      select nullif(btrim(coalesce(profile.signature_url, '')), '')
      from public.profiles profile
      where profile.id = request.reviewed_by
    )
where request.status = 'approved'
  and request.operated_by_name is null;

alter table public.printing_job_requests enable trigger printing_job_requests_updated_at;

commit;
