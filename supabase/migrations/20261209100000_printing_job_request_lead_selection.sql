-- Use the Lead Tracker as the source for Printing Job Order client details.
-- Existing customer_id data and snapshots remain untouched for history.

begin;

alter table public.printing_job_requests
  add column if not exists lead_id uuid
  references public.leads(id) on delete set null;

create index if not exists printing_job_requests_lead_idx
  on public.printing_job_requests (organization_id, lead_id);

create or replace function private.printing_can_use_lead(
  p_organization_id uuid,
  p_created_by uuid,
  p_assigned_to uuid,
  p_endorsed_to uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select
    private.has_text_role(
      p_organization_id,
      array['super_admin', 'owner', 'admin', 'accountant', 'internal_finance', 'external_finance']
    )
    or private.has_text_role(p_organization_id, array['project_manager'])
    or (
      private.has_text_role(p_organization_id, array['sales_pricing_officer'])
      and (
        coalesce(p_assigned_to, p_created_by) = (select auth.uid())
        or p_endorsed_to = (select auth.uid())
      )
    )
    or (
      private.has_text_role(p_organization_id, array['lead_coordinator'])
      and p_assigned_to = (select auth.uid())
    );
$$;

revoke all on function private.printing_can_use_lead(uuid, uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function private.printing_can_use_lead(uuid, uuid, uuid, uuid)
to authenticated;

create or replace function public.save_printing_job_request_with_lead(
  p_organization_id uuid,
  p_request_id uuid default null,
  p_lead_id uuid default null,
  p_client_name text default null,
  p_company_name text default null,
  p_contact_number text default null,
  p_delivery_address text default null,
  p_product_rows jsonb default '[]'::jsonb,
  p_notes text default null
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
      organization_id, requested_by, requester_name, lead_id,
      client_name, company_name, contact_number, delivery_address,
      product_rows, form_schema_snapshot, notes, status, job_order_no
    ) values (
      p_organization_id, v_actor, coalesce(v_requester_name, v_actor::text), p_lead_id,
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
    'form_schema_snapshot', v_request.form_schema_snapshot
  );
end;
$$;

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
  else
    raise exception 'Select a Client / Company from Leads before submitting';
  end if;
  if nullif(btrim(coalesce(v_request.client_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.company_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.contact_number, '')), '') is null then
    if v_request.lead_id is not null then
      raise exception 'The selected Lead must have a Client Name, Company Name, and Contact Number';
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

  update public.printing_job_requests
  set job_order_no = v_request.job_order_no,
      status = 'pending_review',
      submitted_at = now(),
      reviewed_by = null,
      reviewed_at = null,
      review_note = null,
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

revoke execute on function public.save_printing_job_request_with_lead(uuid, uuid, uuid, text, text, text, text, jsonb, text)
from public, anon;
grant execute on function public.save_printing_job_request_with_lead(uuid, uuid, uuid, text, text, text, text, jsonb, text)
to authenticated;

commit;
