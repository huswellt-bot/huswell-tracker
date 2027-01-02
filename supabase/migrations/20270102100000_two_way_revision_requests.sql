-- Two-way revision requests. Users can ask for a revision of their own approved
-- Printing Job Order, print price or Price Quotation. The record stays approved
-- until the General Manager accepts. Apply before deploying the code.

begin;

create table if not exists public.printing_revision_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.printing_job_requests(id) on delete cascade,
  kind text not null check (kind in ('job_order', 'price')),
  -- closed: the record was reopened or cancelled before this was decided.
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'closed')),
  note text not null check (length(btrim(note)) between 1 and 2000),
  requested_by uuid references auth.users(id) on delete set null,
  requester_name text,
  requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text
);

create unique index if not exists printing_revision_requests_one_pending_idx
  on public.printing_revision_requests (request_id) where status = 'pending';
create index if not exists printing_revision_requests_request_idx
  on public.printing_revision_requests (request_id, requested_at desc);
create index if not exists printing_revision_requests_org_status_idx
  on public.printing_revision_requests (organization_id, status);

alter table public.printing_revision_requests enable row level security;
revoke all on public.printing_revision_requests from public, anon, authenticated;
grant select on public.printing_revision_requests to authenticated;

-- A price request can mention costs, so only the coordinator and the GM read it.
create or replace function private.printing_sees_price_requests(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.printing_is_gm(p_organization_id) or private.printing_is_coster(p_organization_id);
$$;
revoke all on function private.printing_sees_price_requests(uuid) from public, anon;
grant execute on function private.printing_sees_price_requests(uuid) to authenticated;

drop policy if exists "printing revisions: request access read" on public.printing_revision_requests;
create policy "printing revisions: request access read"
on public.printing_revision_requests for select to authenticated
using (
  (
    kind = 'job_order'
    or requested_by = (select auth.uid())
    or (select private.printing_sees_price_requests(organization_id))
  )
  and exists (
    select 1 from public.printing_job_requests request
    where request.id = printing_revision_requests.request_id
      and private.printing_can_view_request(
        request.organization_id, request.requested_by, request.status, request.receipt_no
      )
  )
);

-- A pending request closes when its record is no longer approved.
create or replace function private.close_stale_printing_revision()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  update public.printing_revision_requests
  set status = 'closed', decided_at = now()
  where request_id = new.id
    and status = 'pending'
    and (
      new.status <> 'approved'
      or (kind = 'price' and new.costing_status is distinct from 'approved')
    );
  return null;
end;
$$;
revoke all on function private.close_stale_printing_revision() from public, anon, authenticated;

drop trigger if exists printing_job_requests_close_revision on public.printing_job_requests;
create trigger printing_job_requests_close_revision
after update of status, costing_status on public.printing_job_requests
for each row execute function private.close_stale_printing_revision();

create or replace function public.ask_printing_revision(
  p_request_id uuid,
  p_kind text,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid := (select auth.uid());
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('job_order', 'price') then
    raise exception 'Choose what needs a revision';
  end if;
  if v_note is null or length(v_note) > 2000 then
    raise exception 'A reason between 1 and 2000 characters is required';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;

  if p_kind = 'job_order' then
    if v_request.requested_by is distinct from v_actor
       or not private.printing_can_request(v_request.organization_id) then
      raise exception 'Only the requestor can ask for a revision of this Job Order';
    end if;
    if v_request.status <> 'approved' then
      raise exception 'Only an approved Job Order needs a revision request';
    end if;
  else
    if not private.printing_is_coster(v_request.organization_id) then
      raise exception 'Only the Lead & Costing Coordinator can ask for a price revision';
    end if;
    if v_request.status <> 'approved' or v_request.costing_status is distinct from 'approved' then
      raise exception 'Only an approved price needs a revision request';
    end if;
  end if;

  if exists (
    select 1 from public.printing_revision_requests
    where request_id = p_request_id and status = 'pending'
  ) then
    raise exception 'A revision request for this Job Order is already waiting for the General Manager';
  end if;

  insert into public.printing_revision_requests (
    organization_id, request_id, kind, note, requested_by, requester_name
  ) values (
    v_request.organization_id, p_request_id, p_kind, v_note, v_actor,
    (select profile.full_name from public.profiles profile where profile.id = v_actor)
  )
  returning id into v_id;

  -- Updating the Job Order refreshes the lists that are already open.
  update public.printing_job_requests set updated_at = now() where id = p_request_id;
  perform private.log_printing_event(
    v_request,
    case when p_kind = 'price' then 'price_revision_asked' else 'revision_asked' end,
    v_request.status,
    case when p_kind = 'job_order' then v_note end
  );
  return v_id;
end;
$$;

create or replace function public.withdraw_printing_revision(p_revision_id uuid)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_revision public.printing_revision_requests%rowtype;
  v_request public.printing_job_requests%rowtype;
begin
  -- The Job Order is always locked first, as in every other printing action.
  select request.* into v_request
  from public.printing_job_requests request
  where request.id = (select request_id from public.printing_revision_requests where id = p_revision_id)
  for update;
  select * into v_revision from public.printing_revision_requests where id = p_revision_id for update;
  if not found or v_revision.requested_by is distinct from (select auth.uid()) then
    raise exception 'Only the person who asked can withdraw this revision request';
  end if;
  if v_revision.status <> 'pending' then
    raise exception 'This revision request was already decided';
  end if;
  update public.printing_revision_requests
  set status = 'withdrawn', decided_at = now()
  where id = p_revision_id;
  update public.printing_job_requests set updated_at = now() where id = v_request.id;
  perform private.log_printing_event(v_request, 'revision_request_withdrawn', v_request.status);
end;
$$;

create or replace function public.review_printing_revision(
  p_revision_id uuid,
  p_decision text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_revision public.printing_revision_requests%rowtype;
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_decision is null or p_decision not in ('accepted', 'declined') then
    raise exception 'Accept or decline the revision request';
  end if;
  select request.* into v_request
  from public.printing_job_requests request
  where request.id = (select request_id from public.printing_revision_requests where id = p_revision_id)
  for update;
  if not found or not private.printing_is_gm(v_request.organization_id) then
    raise exception 'Only the General Manager can decide revision requests';
  end if;
  select * into v_revision from public.printing_revision_requests where id = p_revision_id for update;
  if v_revision.status <> 'pending' then
    raise exception 'This revision request is no longer waiting';
  end if;
  if p_decision = 'declined' and (v_note is null or length(v_note) > 2000) then
    raise exception 'A reason between 1 and 2000 characters is required to decline';
  end if;

  update public.printing_revision_requests
  set status = p_decision, decided_by = (select auth.uid()), decided_at = now(), decision_note = v_note
  where id = p_revision_id;

  if p_decision = 'declined' then
    update public.printing_job_requests set updated_at = now() where id = v_request.id;
    perform private.log_printing_event(
      v_request, 'revision_request_declined', v_request.status,
      case when v_revision.kind = 'job_order' then v_note end
    );
  elsif v_revision.kind = 'price' then
    perform public.reopen_printing_costing(v_request.id, v_revision.note);
  else
    perform public.request_printing_job_revision(v_request.id, v_revision.note);
  end if;
end;
$$;

-- The requestor takes back a Job Order that is still waiting for review.
create or replace function public.take_back_printing_job_request(p_request_id uuid)
returns text
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_status text;
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if v_request.requested_by is distinct from (select auth.uid())
     or not private.printing_can_request(v_request.organization_id) then
    raise exception 'Only the requestor can take back this Job Order';
  end if;
  if v_request.status <> 'pending_review' then
    raise exception 'This Job Order was already reviewed, so it can no longer be taken back';
  end if;
  -- A receipt number means it was approved before, so it must stay visible.
  v_status := case when v_request.receipt_no is null then 'draft' else 'revision_requested' end;
  update public.printing_job_requests
  set status = v_status, submitted_at = null, updated_at = now()
  where id = p_request_id;
  perform private.log_printing_event(v_request, 'taken_back', v_status);
  return v_status;
end;
$$;

revoke all on function public.ask_printing_revision(uuid, text, text) from public, anon;
revoke all on function public.withdraw_printing_revision(uuid) from public, anon;
revoke all on function public.review_printing_revision(uuid, text, text) from public, anon;
revoke all on function public.take_back_printing_job_request(uuid) from public, anon;
grant execute on function public.ask_printing_revision(uuid, text, text) to authenticated;
grant execute on function public.withdraw_printing_revision(uuid) to authenticated;
grant execute on function public.review_printing_revision(uuid, text, text) to authenticated;
grant execute on function public.take_back_printing_job_request(uuid) to authenticated;

-- Revision requests count in the GM's Approvals badge.
create or replace function public.printing_queue_counts(p_organization_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, private
as $$
  select jsonb_build_object(
    'print_request', count(*) filter (
      where (request.status = 'pending_review' and private.printing_is_reviewer(p_organization_id))
        or (request.status = 'revision_requested' and request.requested_by = (select auth.uid()))
    ),
    'costing', count(*) filter (
      where request.costing_status in ('for_costing', 'returned') and private.printing_is_coster(p_organization_id)
    ),
    'approvals', count(*) filter (
      where request.costing_status = 'pending_gm' and private.printing_is_gm(p_organization_id)
    ) + (
      select count(*) from public.printing_revision_requests revision
      where revision.organization_id = p_organization_id
        and revision.status = 'pending'
        and private.printing_is_gm(p_organization_id)
    )
  )
  from public.printing_job_requests request
  where request.organization_id = p_organization_id
    and private.is_org_member(p_organization_id);
$$;

-- Price Quotations: the request and the decision now carry a reason.
alter table public.price_quotation_revision_requests
  add column if not exists request_note text,
  add column if not exists decision_note text;

create or replace function private.close_stale_price_quotation_revision()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  update public.price_quotation_revision_requests
  set status = 'cancelled', decided_at = now()
  where quotation_id = new.id and status::text = 'pending';
  return null;
end;
$$;
revoke all on function private.close_stale_price_quotation_revision() from public, anon, authenticated;

drop trigger if exists quotations_close_revision_request on public.quotations;
create trigger quotations_close_revision_request
after update of status on public.quotations
for each row
when (old.status::text = 'approved' and new.status::text <> 'approved')
execute function private.close_stale_price_quotation_revision();

drop function if exists public.request_price_quotation_revision(uuid);
create or replace function public.request_price_quotation_revision(p_quotation_id uuid, p_note text)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_quote public.quotations%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_request_id uuid;
begin
  if v_note is null or length(v_note) > 2000 then
    raise exception 'A reason between 1 and 2000 characters is required';
  end if;
  select * into v_quote from public.quotations where id = p_quotation_id for update;
  if not found or v_quote.document_type <> 'price_quotation' or v_quote.costing_source_id is not null
    or v_quote.status::text <> 'approved' then
    raise exception 'Only an approved Price Quotation can be requested for revision';
  end if;
  if not private.has_text_role(v_quote.organization_id, array['project_manager'])
    or (v_quote.prepared_by_user_id is distinct from (select auth.uid())
      and v_quote.created_by is distinct from (select auth.uid())) then
    raise exception 'Only the officer who prepared this Price Quotation can request a revision';
  end if;
  -- A quotation with a paid commission cannot be approved again, so it would get stuck.
  if exists (
    select 1 from public.commission_summaries summary
    where summary.quotation_id = v_quote.id and summary.status::text = 'paid'
  ) then
    raise exception 'The commission was already paid. Undo the payment first, then ask for a revision';
  end if;
  insert into public.price_quotation_revision_requests (organization_id, quotation_id, submitted_by, request_note)
  values (v_quote.organization_id, v_quote.id, (select auth.uid()), v_note)
  returning id into v_request_id;
  return v_request_id;
exception
  when unique_violation then
    raise exception 'A Price Quotation revision request is already awaiting General Manager approval';
end;
$$;

drop function if exists public.review_price_quotation_revision(uuid, text);
create or replace function public.review_price_quotation_revision(
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.price_quotation_revision_requests%rowtype;
  v_quote public.quotations%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Unsupported Price Quotation revision decision';
  end if;
  select quote.* into v_quote
  from public.quotations quote
  where quote.id = (select quotation_id from public.price_quotation_revision_requests where id = p_request_id)
  for update;
  -- Officers must not decide their own request.
  if not found or not private.has_text_role(v_quote.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can review Price Quotation revisions';
  end if;
  select * into v_request from public.price_quotation_revision_requests where id = p_request_id for update;
  if v_request.status::text <> 'pending' then
    raise exception 'Price Quotation revision request is no longer pending';
  end if;
  if p_decision = 'rejected' and (v_note is null or length(v_note) > 2000) then
    raise exception 'A reason between 1 and 2000 characters is required to decline';
  end if;
  if v_quote.document_type <> 'price_quotation' or v_quote.costing_source_id is not null
    or v_quote.status::text <> 'approved' then
    raise exception 'This Price Quotation is no longer available for revision';
  end if;
  -- The commission may have been paid while the request was waiting.
  if p_decision = 'approved' and exists (
    select 1 from public.commission_summaries summary
    where summary.quotation_id = v_quote.id and summary.status::text = 'paid'
  ) then
    raise exception 'The commission was already paid. Undo the payment first, then accept the revision';
  end if;

  update public.price_quotation_revision_requests
  set status = p_decision::public.approval_status,
      decided_by = (select auth.uid()),
      decided_at = now(),
      decision_note = v_note
  where id = v_request.id;

  if p_decision = 'approved' then
    update public.quotations
    set status = 'needs_revision',
        approved_by = null,
        approved_at = null,
        revision_note = coalesce(v_request.request_note, 'Revision request approved.'),
        revision_requested_by = (select auth.uid()),
        revision_requested_at = now(),
        -- It goes back to the officer who prepared it, not to the pricing officer.
        revision_requested_to = null
    where id = v_quote.id;
  end if;
  return v_quote.id;
end;
$$;

revoke all on function public.request_price_quotation_revision(uuid, text) from public, anon;
revoke all on function public.review_price_quotation_revision(uuid, text, text) from public, anon;
grant execute on function public.request_price_quotation_revision(uuid, text) to authenticated;
grant execute on function public.review_price_quotation_revision(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
