-- The General Manager can create Printing Job Orders.
--
-- The GM is the one who approves requests, so their own request is approved when
-- they submit it and goes straight to costing. Everyone else's request still
-- waits for the HP Operator or an authorized GM. The Owner and Super Admin
-- still cannot create requests.

create or replace function private.printing_can_request(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text not in (
        'super_admin', 'owner', 'lead_coordinator', 'hp_operator'
      )
  );
$function$;

/* Approves a Job Order for the signed-in person and sends it to costing. The
   caller has locked the row and checked that this person may approve it. */
create or replace function private.approve_printing_job_order(
  p_request public.printing_job_requests,
  p_review_note text,
  p_event_note text
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_name text;
  v_signature text;
  v_previous jsonb;
begin
  select nullif(btrim(coalesce(profile.full_name, '')), ''),
         nullif(btrim(coalesce(profile.signature_url, '')), '')
  into v_name, v_signature
  from public.profiles profile
  where profile.id = v_actor;

  select costing.lines into v_previous
  from public.printing_costings costing
  where costing.request_id = p_request.id
  for update;

  insert into public.printing_costings (request_id, organization_id, lines)
  values (
    p_request.id, p_request.organization_id,
    private.build_printing_costing_lines(p_request.product_rows, v_previous)
  )
  on conflict (request_id) do update
  set lines = excluded.lines,
      gm_note = null,
      submitted_by = null,
      submitted_at = null,
      version = public.printing_costings.version + 1,
      updated_at = now();

  update public.printing_job_requests
  set status = 'approved',
      reviewed_by = v_actor,
      reviewed_at = now(),
      review_note = p_review_note,
      operated_by_name = v_name,
      operated_by_signature_url = v_signature,
      costing_status = 'for_costing',
      final_total = null,
      updated_at = now()
  where id = p_request.id;

  -- The clock time keeps this after a submit recorded in the same transaction.
  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id, note, created_at
  ) values (
    p_request.organization_id, p_request.id, 'approved',
    p_request.status, 'approved', v_actor, p_event_note, clock_timestamp()
  );
end;
$function$;

revoke all on function private.approve_printing_job_order(public.printing_job_requests, text, text)
  from public, anon, authenticated;

create or replace function public.review_printing_job_request(
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_decision is null or p_decision not in ('approved', 'revision_requested') then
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

  if p_decision = 'approved' then
    perform private.approve_printing_job_order(v_request, v_note, v_note);
    return;
  end if;

  update public.printing_job_requests
  set status = p_decision,
      reviewed_by = (select auth.uid()),
      reviewed_at = now(),
      review_note = v_note,
      operated_by_name = null,
      operated_by_signature_url = null,
      costing_status = null,
      final_total = null,
      updated_at = now()
  where id = p_request_id;

  perform private.log_printing_event(v_request, p_decision, p_decision, v_note);
end;
$function$;

create or replace function public.submit_printing_job_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_request public.printing_job_requests%rowtype;
  v_lead public.leads%rowtype;
  v_customer public.customers%rowtype;
  v_error text;
  v_signature text;
  v_actor uuid := (select auth.uid());
  v_own_approval boolean;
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
  -- The GM would only be approving their own request.
  v_own_approval := private.has_text_role(v_request.organization_id, array['admin']);
  if not v_own_approval and not private.printing_has_reviewer(v_request.organization_id) then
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

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, p_request_id, 'submitted',
    v_request.status, 'pending_review', v_actor
  );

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
  where id = p_request_id
  returning * into v_request;

  if v_own_approval then
    perform private.approve_printing_job_order(
      v_request, null, 'Approved automatically (GM request)'
    );
  end if;

  return jsonb_build_object(
    'id', p_request_id,
    'job_order_no', v_request.job_order_no,
    'status', case when v_own_approval then 'approved' else 'pending_review' end
  );
end;
$function$;

notify pgrst, 'reload schema';
