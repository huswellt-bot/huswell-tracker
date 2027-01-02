-- The Sales Agent account.
--
-- A Sales Agent adds leads that are worked under the organization's Sales
-- Origin (business_settings.lead_transfer_origin_user_id). Quotations, Finance
-- and every other screen keep showing that officer, who is also the one
-- Finance pays. Who really added the lead is kept in sales_agent_leads, and
-- only the agent, that Sales Origin and management can read it, through the
-- functions below. Commission percentages and payouts are not changed.

alter type public.member_role add value if not exists 'sales_agent';

begin;

-- 1. Who added the lead -----------------------------------------------------

create table if not exists public.sales_agent_leads (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_user_id uuid not null references auth.users(id) on delete restrict,
  origin_user_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (agent_user_id <> origin_user_id)
);
create index if not exists sales_agent_leads_agent_idx on public.sales_agent_leads (organization_id, agent_user_id);
create index if not exists sales_agent_leads_origin_idx on public.sales_agent_leads (organization_id, origin_user_id);

-- No policies: the table is read only through the functions in this file.
alter table public.sales_agent_leads enable row level security;
revoke all on public.sales_agent_leads from public, anon, authenticated;

create or replace function private.is_sales_agent()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select exists (
    select 1 from public.organization_members member
    where member.user_id = (select auth.uid()) and member.role::text = 'sales_agent'
  );
$function$;

create or replace function private.lead_agent_id(p_lead_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select link.agent_user_id from public.sales_agent_leads link where link.lead_id = p_lead_id;
$function$;

/* The officer a Sales Agent's leads are worked under. */
create or replace function private.sales_agent_origin(p_organization_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select settings.lead_transfer_origin_user_id
  from public.business_settings settings
  join public.organization_members member
    on member.organization_id = settings.organization_id
    and member.user_id = settings.lead_transfer_origin_user_id
    and member.role::text = 'sales_pricing_officer'
  where settings.organization_id = p_organization_id;
$function$;

revoke all on function private.is_sales_agent() from public, anon;
revoke all on function private.lead_agent_id(uuid) from public, anon;
revoke all on function private.sales_agent_origin(uuid) from public, anon, authenticated;
grant execute on function private.is_sales_agent() to authenticated, service_role;
grant execute on function private.lead_agent_id(uuid) to authenticated, service_role;

-- 2. Adding and editing leads -----------------------------------------------

create or replace function public.assign_lead_creator()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  actor_id uuid := auth.uid();
  actor_name text;
begin
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
    if coalesce(current_setting('huswell.allow_lead_owner_transfer', true), '') <> 'on'
      and not private.has_text_role(old.organization_id, array['super_admin', 'owner', 'admin']) then
      new.assigned_to := old.assigned_to;
    end if;
    new.outbound_caller := old.outbound_caller;
    return new;
  end if;
  if actor_id is not null then
    if private.has_text_role(new.organization_id, array['sales_agent']) then
      actor_id := private.sales_agent_origin(new.organization_id);
      if actor_id is null then
        raise exception 'Leads cannot be added yet. Please contact the General Manager.';
      end if;
    end if;
    new.created_by := actor_id;
    new.assigned_to := actor_id;
    select nullif(btrim(full_name), '') into actor_name from public.profiles where id = actor_id;
    new.outbound_caller := actor_name;
  else
    -- Service-role lead intake (for example, the chatbot webhook) has no
    -- auth.uid(). Route it to the first Lead Coordinator when one exists;
    -- otherwise it remains available for management assignment.
    select member.user_id into new.assigned_to
    from public.organization_members member
    where member.organization_id = new.organization_id
      and member.role::text = 'lead_coordinator'
    order by member.created_at
    limit 1;
  end if;
  return new;
end;
$function$;

create or replace function public.block_duplicate_officer_lead()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_match text;
begin
  if (select auth.uid()) is null
     or coalesce(new.lead_source, 'manual') <> 'manual'
     or not private.has_text_role(new.organization_id, array['project_manager', 'sales_agent']) then
    return new;
  end if;

  -- Serialize officer inserts per organization so two simultaneous adds of
  -- the same lead cannot both pass the check.
  perform pg_advisory_xact_lock(hashtextextended('officer-lead-duplicate:' || new.organization_id::text, 0));

  v_match := private.lead_duplicate_match(
    new.organization_id, new.email, new.phone, new.contact_name, new.client_name
  );
  if v_match is not null then
    raise exception using
      errcode = 'P0001',
      message = case v_match
        when 'email' then 'A lead with this email already exists.'
        when 'phone' then 'A lead with this contact number already exists.'
        else 'A lead with this contact person and company already exists.'
      end,
      hint = 'duplicate_lead:' || v_match;
  end if;

  return new;
end;
$function$;

/* Adds a lead, or edits one the Sales Agent added. */
create or replace function public.save_agent_lead(p_organization_id uuid, p_lead_id uuid, p_values jsonb)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_lead public.leads%rowtype;
  v_contact_name text := nullif(btrim(p_values ->> 'contact_name'), '');
  v_client_name text := nullif(btrim(p_values ->> 'client_name'), '');
  v_address text := nullif(btrim(p_values ->> 'address'), '');
  v_email text := nullif(btrim(p_values ->> 'email'), '');
  v_phone text := nullif(btrim(p_values ->> 'phone'), '');
  v_method text := nullif(btrim(p_values ->> 'contact_method'), '');
  v_contacted date := nullif(btrim(p_values ->> 'date_contacted'), '')::date;
  v_status integer := nullif(btrim(p_values ->> 'evaluation_number'), '')::integer;
  v_remark text := nullif(btrim(p_values ->> 'lead_remark'), '');
begin
  if v_actor is null or not private.has_text_role(p_organization_id, array['sales_agent']) then
    raise exception 'You don''t have permission to do this.';
  end if;
  if v_contact_name is null or v_address is null or v_phone is null then
    raise exception 'Enter the contact person, company address and contact number.';
  end if;
  if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid email address.';
  end if;
  if greatest(length(v_contact_name), length(v_client_name), length(v_email), length(v_phone)) > 200
    or length(v_address) > 1000 or length(v_remark) > 1000 then
    raise exception 'Some of the text is too long. Please shorten it.';
  end if;

  if p_lead_id is null then
    if v_status = 7 then
      raise exception 'Choose a lead status.';
    end if;
    insert into public.leads (
      organization_id, lead_no, contact_name, client_name, address, email, phone,
      contact_method, date_contacted, evaluation_number, lead_remark, date_sent
    ) values (
      p_organization_id, '', v_contact_name, v_client_name, v_address, v_email, v_phone,
      v_method, v_contacted, v_status, v_remark, (now() at time zone 'Asia/Manila')::date
    ) returning * into v_lead;
    insert into public.sales_agent_leads (lead_id, organization_id, agent_user_id, origin_user_id)
    values (v_lead.id, p_organization_id, v_actor, v_lead.assigned_to);
    return v_lead.id;
  end if;

  select lead_row.* into v_lead
  from public.leads lead_row
  join public.sales_agent_leads link on link.lead_id = lead_row.id
  where lead_row.id = p_lead_id
    and lead_row.organization_id = p_organization_id
    and link.agent_user_id = v_actor
  for update of lead_row;
  if not found then
    raise exception 'Lead not found';
  end if;
  -- Done Deal belongs to the project workflow, so it is never set or removed here.
  if v_lead.evaluation_number = 7 then
    v_status := 7;
  elsif v_status = 7 then
    raise exception 'Choose a lead status.';
  end if;
  update public.leads
  set contact_name = v_contact_name, client_name = v_client_name, address = v_address,
      email = v_email, phone = v_phone, contact_method = v_method,
      date_contacted = v_contacted, evaluation_number = v_status, lead_remark = v_remark,
      updated_at = now()
  where id = v_lead.id;
  return v_lead.id;
end;
$function$;

/* A remark is checked for its editor; the agent who added the lead is one. */
create or replace function private.guard_lead_remark_update()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if new.lead_remark is distinct from old.lead_remark
    and private.lead_agent_id(old.id) is distinct from (select auth.uid())
    and not private.can_edit_lead_remark(
      old.organization_id,
      old.assigned_to,
      old.created_by,
      old.endorsed_to
    ) then
    raise exception 'Only the owner or active endorsed officer can save this lead remark';
  end if;

  return new;
end;
$function$;

/* Only its agent edits the lead. Management may correct details, but nobody may
   move it, because its commission follows it. This runs as the caller, so a
   direct write is told apart from a workflow moving the lead's status. */
create or replace function private.guard_agent_lead()
returns trigger
language plpgsql
set search_path to 'public', 'private'
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_agent uuid;
begin
  if v_actor is null then return new; end if;
  v_agent := private.lead_agent_id(old.id);
  if v_agent is null or v_agent = v_actor then return new; end if;

  if (new.assigned_to, new.endorsed_by, new.endorsed_to, new.transfer_se_origin_user_id, new.transfer_co_worker_user_id, new.organization_id)
    is distinct from
    (old.assigned_to, old.endorsed_by, old.endorsed_to, old.transfer_se_origin_user_id, old.transfer_co_worker_user_id, old.organization_id) then
    raise exception 'This lead cannot be transferred or endorsed.';
  end if;
  if private.has_text_role(old.organization_id, array['super_admin', 'owner', 'admin']) then
    return new;
  end if;
  if current_user = 'authenticated'
    or (new.client_name, new.contact_name, new.email, new.phone, new.address, new.project_name, new.project_description,
        new.notes, new.client_type, new.lead_remark, new.contact_method, new.date_sent, new.date_contacted,
        new.last_contacted_at, new.next_follow_up_at)
      is distinct from
      (old.client_name, old.contact_name, old.email, old.phone, old.address, old.project_name, old.project_description,
        old.notes, old.client_type, old.lead_remark, old.contact_method, old.date_sent, old.date_contacted,
        old.last_contacted_at, old.next_follow_up_at) then
    raise exception 'You cannot edit this lead.';
  end if;
  return new;
end;
$function$;
drop trigger if exists leads_guard_agent_lead on public.leads;
create trigger leads_guard_agent_lead
before update on public.leads
for each row execute function private.guard_agent_lead();

/* The same rule for changes officers send to the General Manager. */
create or replace function private.guard_agent_lead_request()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if private.lead_agent_id((to_jsonb(new) ->> tg_argv[0])::uuid) is not null then
    raise exception 'You cannot edit this lead.';
  end if;
  return new;
end;
$function$;
drop trigger if exists lead_change_requests_guard_agent_lead on public.lead_change_requests;
create trigger lead_change_requests_guard_agent_lead
before insert on public.lead_change_requests
for each row execute function private.guard_agent_lead_request('lead_id');
drop trigger if exists project_edit_requests_guard_agent_lead on public.project_edit_requests;
create trigger project_edit_requests_guard_agent_lead
before insert on public.project_edit_requests
for each row execute function private.guard_agent_lead_request('project_id');

/* Deleting a quoted lead would also delete the commission that follows it. */
create or replace function private.require_unquoted_agent_lead(p_lead_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if private.lead_agent_id(p_lead_id) is not null
    and exists (select 1 from public.quotations quotation where quotation.lead_id = p_lead_id) then
    raise exception 'This lead has a quotation and cannot be deleted.';
  end if;
end;
$function$;

create or replace function private.guard_agent_lead_delete()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if (select auth.uid()) is not null
    and private.lead_agent_id(old.id) is not null
    and not private.has_text_role(old.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'You cannot delete this lead.';
  end if;
  perform private.require_unquoted_agent_lead(old.id);
  return old;
end;
$function$;
drop trigger if exists leads_guard_agent_lead_delete on public.leads;
create trigger leads_guard_agent_lead_delete
before delete on public.leads
for each row execute function private.guard_agent_lead_delete();

create or replace function public.delete_lead_as_general_manager(p_lead_id uuid)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_lead public.leads%rowtype;
begin
  select * into v_lead
  from public.leads
  where id = p_lead_id
  for update;

  if not found then
    raise exception 'Lead not found';
  end if;
  if not private.has_text_role(v_lead.organization_id, array['owner', 'admin']) then
    raise exception 'Only the General Manager can delete a Lead';
  end if;
  -- Checked first, because the linked quotations are deleted before the lead.
  perform private.require_unquoted_agent_lead(v_lead.id);

  perform set_config('huswell.allow_lead_cascade', 'on', true);
  perform private.delete_lead_linked_records(v_lead.id);
  delete from public.leads where id = v_lead.id;

  return v_lead.id;
end;
$function$;

-- 3. The Sales Origin stays the same ----------------------------------------

/* Self-handled and Shared both stay available; only the Sales Origin is fixed. */
create or replace function private.guard_agent_lead_origin()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_origin uuid;
begin
  if new.lead_id is null or new.se_origin_user_id is null then return new; end if;
  select link.origin_user_id into v_origin from public.sales_agent_leads link where link.lead_id = new.lead_id;
  if v_origin is not null and new.se_origin_user_id <> v_origin then
    raise exception 'The Sales Origin of this lead cannot be changed.';
  end if;
  return new;
end;
$function$;
drop trigger if exists quotations_guard_agent_lead_origin on public.quotations;
create trigger quotations_guard_agent_lead_origin
before insert or update of lead_id, se_origin_user_id on public.quotations
for each row execute function private.guard_agent_lead_origin();

-- 4. Reading ----------------------------------------------------------------

/* A Sales Agent's own leads, with the stage of each quotation. No amounts. */
create or replace function public.list_agent_leads(p_organization_id uuid)
returns table(
  id uuid, lead_no text, contact_name text, client_name text, address text, email text, phone text,
  contact_method text, date_contacted date, evaluation_number integer, lead_remark text,
  date_recorded date, created_at timestamptz, projects jsonb
)
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select
    lead_row.id, lead_row.lead_no, lead_row.contact_name, lead_row.client_name, lead_row.address,
    lead_row.email, lead_row.phone, lead_row.contact_method, lead_row.date_contacted,
    lead_row.evaluation_number, lead_row.lead_remark,
    coalesce(lead_row.date_sent, (lead_row.created_at at time zone 'Asia/Manila')::date),
    lead_row.created_at,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', quotation.id,
        'quotation_no', quotation.quotation_no,
        'project_name', coalesce(nullif(btrim(quotation.project_name), ''), quotation.project_types),
        'created_at', quotation.created_at,
        'stage', case
          when job.status::text = 'cancelled' then 'cancelled'
          when job.status::text in ('completed', 'delivered') then job.status::text
          when job.id is not null then 'in_production'
          when quotation.status::text = 'needs_revision' then 'draft'
          else quotation.status::text
        end
      ) order by quotation.created_at desc)
      from public.quotations quotation
      left join lateral (
        select production.id, production.status from public.production_jobs production
        where production.quotation_id = quotation.id and production.production_added_at is not null
        order by production.production_added_at desc limit 1
      ) job on true
      where quotation.lead_id = lead_row.id
        and quotation.document_type = 'price_quotation'
        and quotation.costing_source_id is null
    ), '[]'::jsonb)
  from public.sales_agent_leads link
  join public.leads lead_row on lead_row.id = link.lead_id
  where link.organization_id = p_organization_id
    and link.agent_user_id = (select auth.uid())
    and private.has_text_role(p_organization_id, array['sales_agent'])
  order by lead_row.created_at desc, lead_row.id desc;
$function$;

/* Who added a lead, for management and that lead's Sales Origin. Everyone else gets no rows. */
create or replace function public.lead_attributions(p_organization_id uuid)
returns table(lead_id uuid, agent_user_id uuid, agent_name text, origin_user_id uuid)
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select link.lead_id, link.agent_user_id, coalesce(nullif(btrim(profile.full_name), ''), 'Sales Agent'), link.origin_user_id
  from public.sales_agent_leads link
  left join public.profiles profile on profile.id = link.agent_user_id
  where link.organization_id = p_organization_id
    and (
      private.has_text_role(p_organization_id, array['super_admin', 'owner', 'admin'])
      or (link.origin_user_id = (select auth.uid()) and private.has_text_role(p_organization_id, array['sales_pricing_officer']))
    );
$function$;

/* The Sales Origin share of a Sales Agent's leads, which is the agent's. For the
   agent, management, and the Sales Origin who receives it from Finance. */
create or replace function public.commission_attributions(p_organization_id uuid)
returns table(
  allocation_id uuid, quotation_id uuid, quotation_no text, project_name text, client_name text,
  agent_user_id uuid, agent_name text, origin_user_id uuid, origin_name text,
  self_handled boolean, share_rate numeric, amount numeric, released boolean, released_at timestamptz,
  recorded_at timestamptz
)
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select
    allocation.id, quotation.id, quotation.quotation_no,
    coalesce(nullif(btrim(quotation.project_name), ''), quotation.project_types),
    coalesce(nullif(btrim(lead_row.client_name), ''), lead_row.contact_name),
    link.agent_user_id, coalesce(nullif(btrim(agent.full_name), ''), 'Sales Agent'),
    link.origin_user_id, coalesce(nullif(btrim(origin.full_name), ''), 'Sales Origin'),
    allocation.allocation_role = 'self_handled_se', allocation.share_rate, allocation.amount,
    allocation.status = 'paid', allocation.paid_at, allocation.created_at
  from public.sales_agent_leads link
  join public.leads lead_row on lead_row.id = link.lead_id
  join public.quotations quotation on quotation.lead_id = link.lead_id and quotation.organization_id = link.organization_id
  join public.commission_summary_allocations allocation
    on allocation.quotation_id = quotation.id
    and allocation.organization_id = link.organization_id
    and allocation.recipient_user_id = link.origin_user_id
    and allocation.allocation_role in ('originating_se', 'self_handled_se')
    and allocation.status <> 'not_applicable'
  left join public.profiles agent on agent.id = link.agent_user_id
  left join public.profiles origin on origin.id = link.origin_user_id
  where link.organization_id = p_organization_id
    and private.commission_is_shown(allocation.organization_id, allocation.quotation_id, allocation.annual_audit_id, allocation.status)
    and (
      private.has_text_role(p_organization_id, array['super_admin', 'owner', 'admin'])
      or (link.agent_user_id = (select auth.uid()) and private.has_text_role(p_organization_id, array['sales_agent']))
      or (link.origin_user_id = (select auth.uid()) and private.has_text_role(p_organization_id, array['sales_pricing_officer']))
    )
  order by allocation.created_at desc, allocation.id;
$function$;

-- 5. What a Sales Agent cannot open, and who cannot see the account ----------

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
        'super_admin', 'owner', 'lead_coordinator', 'hp_operator', 'hr', 'sales_agent'
      )
  );
$function$;

do $do$
declare
  v_table text;
begin
  foreach v_table in array array['suppliers', 'supplier_supplies', 'announcements', 'policies'] loop
    execute format('drop policy if exists "own pages only" on public.%I', v_table);
    execute format(
      'create policy "own pages only" on public.%I as restrictive for all to authenticated using (not (select private.is_sales_agent())) with check (not (select private.is_sales_agent()))',
      v_table
    );
  end loop;
end;
$do$;

/* The company KPI figures let any member in, so a Sales Agent is named as the exception. */
do $do$
declare
  v_name text;
  v_definition text;
  v_changed text;
begin
  foreach v_name in array array['shared_kpi_dashboard', 'shared_kpi_sales_pipeline'] loop
    v_definition := pg_get_functiondef(format('public.%I(uuid, date)', v_name)::regprocedure);
    continue when v_definition like '%sales_agent%';
    v_changed := regexp_replace(
      v_definition,
      '(and member\.user_id = \(select auth\.uid\(\)\))(\s+\) then)',
      '\1 and member.role::text <> ''sales_agent''\2'
    );
    if v_changed = v_definition then
      raise exception '% is not the expected version', v_name;
    end if;
    execute v_changed;
  end loop;
end;
$do$;

drop policy if exists "own pages only" on public.organization_members;
create policy "own pages only" on public.organization_members as restrictive for select to authenticated
using (
  user_id = (select auth.uid())
  or (
    not (select private.is_sales_agent())
    and (role::text <> 'sales_agent' or private.is_org_admin(organization_id))
  )
);

drop policy if exists "own pages only" on storage.objects;
create policy "own pages only" on storage.objects as restrictive for all to authenticated
using (not (select private.is_sales_agent())) with check (not (select private.is_sales_agent()));

/* Staff names: a Sales Agent reads only their own, and only management reads theirs. */
create or replace function private.can_read_staff_profile(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select not exists (
    select 1 from public.organization_members member
    where member.user_id = p_user_id
      and member.role::text = 'sales_agent'
      and not private.is_org_admin(member.organization_id)
  );
$function$;
drop policy if exists "own pages only" on public.profiles;
create policy "own pages only" on public.profiles as restrictive for select to authenticated
using (
  id = (select auth.uid())
  or (not (select private.is_sales_agent()) and private.can_read_staff_profile(id))
);

revoke all on function private.can_read_staff_profile(uuid) from public, anon;
grant execute on function private.can_read_staff_profile(uuid) to authenticated, service_role;
revoke all on function private.guard_agent_lead() from public, anon, authenticated;
revoke all on function private.guard_agent_lead_request() from public, anon, authenticated;
revoke all on function private.guard_agent_lead_delete() from public, anon, authenticated;
revoke all on function private.guard_agent_lead_origin() from public, anon, authenticated;
revoke all on function private.require_unquoted_agent_lead(uuid) from public, anon, authenticated;
revoke all on function public.save_agent_lead(uuid, uuid, jsonb) from public, anon;
revoke all on function public.list_agent_leads(uuid) from public, anon;
revoke all on function public.lead_attributions(uuid) from public, anon;
revoke all on function public.commission_attributions(uuid) from public, anon;
grant execute on function public.save_agent_lead(uuid, uuid, jsonb) to authenticated;
grant execute on function public.list_agent_leads(uuid) to authenticated;
grant execute on function public.lead_attributions(uuid) to authenticated;
grant execute on function public.commission_attributions(uuid) to authenticated;

commit;
