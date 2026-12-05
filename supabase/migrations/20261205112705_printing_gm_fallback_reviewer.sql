-- Allow an explicitly enabled General Manager to review Printing Job Orders
-- when the dedicated HP Operator is unavailable. The admin role remains the
-- primary role, and the capability does not grant request creation.

begin;

alter table public.organization_member_capabilities
  drop constraint if exists organization_member_capabilities_capability_check;

alter table public.organization_member_capabilities
  add constraint organization_member_capabilities_capability_check
  check (capability in (
    'internal_finance',
    'revised_finance',
    'supplier_list_manager',
    'printing_operator'
  ));

create or replace function private.printing_is_reviewer(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and (
        member.role::text = 'hp_operator'
        or (
          member.role::text = 'admin'
          and exists (
            select 1
            from public.organization_member_capabilities capability
            where capability.organization_id = member.organization_id
              and capability.user_id = member.user_id
              and capability.capability = 'printing_operator'
          )
        )
      )
  );
$$;

create or replace function private.printing_has_reviewer(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and (
        member.role::text = 'hp_operator'
        or (
          member.role::text = 'admin'
          and exists (
            select 1
            from public.organization_member_capabilities capability
            where capability.organization_id = member.organization_id
              and capability.user_id = member.user_id
              and capability.capability = 'printing_operator'
          )
        )
      )
  );
$$;

create or replace function private.printing_can_access(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.printing_can_request(p_organization_id)
    or private.printing_is_reviewer(p_organization_id);
$$;

revoke all on function private.printing_is_reviewer(uuid)
from public, anon, authenticated;
grant execute on function private.printing_is_reviewer(uuid) to authenticated;
revoke all on function private.printing_has_reviewer(uuid)
from public, anon, authenticated;
revoke all on function private.printing_can_access(uuid)
from public, anon, authenticated;
grant execute on function private.printing_can_access(uuid) to authenticated;

drop policy if exists "printing requests: owner or HP Operator read"
on public.printing_job_requests;
create policy "printing requests: owner or HP Operator read"
on public.printing_job_requests for select to authenticated
using (
  (select private.printing_can_access(organization_id))
  and (
    requested_by = (select auth.uid())
    or (
      (select private.printing_is_reviewer(organization_id))
      and status <> 'draft'
    )
  )
);

drop policy if exists "printing events: request access read"
on public.printing_job_request_events;
create policy "printing events: request access read"
on public.printing_job_request_events for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_events.organization_id
      and (select private.printing_can_access(request.organization_id))
      and (
        request.requested_by = (select auth.uid())
        or (
          (select private.printing_is_reviewer(request.organization_id))
          and request.status <> 'draft'
        )
      )
  )
);

drop policy if exists "printing attachments: request access read"
on public.printing_job_request_attachments;
create policy "printing attachments: request access read"
on public.printing_job_request_attachments for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_attachments.organization_id
      and (select private.printing_can_access(request.organization_id))
      and (
        request.requested_by = (select auth.uid())
        or (
          (select private.printing_is_reviewer(request.organization_id))
          and request.status <> 'draft'
        )
      )
  )
);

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
  if nullif(btrim(coalesce(v_request.client_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.company_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.contact_number, '')), '') is null
     or nullif(btrim(coalesce(v_request.delivery_address, '')), '') is null then
    raise exception 'Complete all Client Information fields before submitting';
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

  v_next_status := p_decision;
  update public.printing_job_requests
  set status = v_next_status,
      reviewed_by = v_actor,
      reviewed_at = now(),
      review_note = v_note,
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

drop policy if exists "printing attachments: authorized read" on storage.objects;
create policy "printing attachments: authorized read"
on storage.objects for select to authenticated
using (
  bucket_id = 'printing-job-attachments'
  and exists (
    select 1
    from public.printing_job_requests request
    where request.organization_id::text = split_part(name, '/', 1)
      and request.id::text = split_part(name, '/', 2)
      and private.printing_can_access(request.organization_id)
      and (
        request.requested_by = (select auth.uid())
        or (
          private.printing_is_reviewer(request.organization_id)
          and request.status <> 'draft'
        )
      )
  )
);

commit;
