-- One pricing team, without a main pricing officer.
--
-- Everyone ticked on a quotation may do its costing. The first officer to edit
-- it reserves it, and the others can only view it until it is released.
--
-- The officer doing the costing is kept in commission_co_worker_user_id and
-- assigned_pricing_officer_user_id, and the rest of the team in
-- commission_team_member_ids. The existing checks and the commission shares
-- therefore keep working. Approved quotations are not changed.

-- 1. Who is doing a costing, and what they saved -----------------------------

create table if not exists public.price_quotation_costing_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  quotation_id uuid not null unique references public.quotations(id) on delete cascade,
  officer_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  active_at timestamptz not null default now(),
  saved_at timestamptz
);
comment on table public.price_quotation_costing_sessions is
  'The officer who reserved a costing. It ends when released, or after 30 minutes without an edit when saved_at is null.';
create index if not exists price_quotation_costing_sessions_org_idx
  on public.price_quotation_costing_sessions (organization_id, created_at desc);
create index if not exists price_quotation_costing_sessions_officer_idx
  on public.price_quotation_costing_sessions (officer_id);

create table if not exists public.price_quotation_costing_drafts (
  quotation_id uuid primary key references public.quotations(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  draft jsonb not null check (jsonb_typeof(draft) = 'object'),
  saved_by uuid references auth.users(id) on delete set null,
  saved_at timestamptz not null default now()
);
comment on table public.price_quotation_costing_drafts is
  'An unfinished costing as typed. It is removed when the costing is submitted to the General Manager.';
create index if not exists price_quotation_costing_drafts_org_idx
  on public.price_quotation_costing_drafts (organization_id);
create index if not exists price_quotation_costing_drafts_saved_by_idx
  on public.price_quotation_costing_drafts (saved_by);

alter table public.price_quotation_costing_sessions enable row level security;
alter table public.price_quotation_costing_drafts enable row level security;
revoke all on public.price_quotation_costing_sessions, public.price_quotation_costing_drafts from public, anon, authenticated;
grant select on public.price_quotation_costing_sessions, public.price_quotation_costing_drafts to authenticated;

/* Management, and the officers on the quotation's pricing team. */
create or replace function private.can_read_costing_work(p_quotation_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select exists (
    select 1 from public.quotations quote
    where quote.id = p_quotation_id
      and (
        private.has_text_role(quote.organization_id, array['super_admin', 'owner', 'admin'])
        or (
          private.has_text_role(quote.organization_id, array['pricing_officer'])
          and (
            private.is_assigned_pricing_officer_quotation_visible(
              quote.assigned_pricing_officer_user_id, quote.status::text, quote.revision_requested_to
            )
            or private.is_commission_team_quotation_visible(
              quote.commission_team_member_ids, quote.status::text, quote.revision_requested_to
            )
            or (
              quote.assigned_pricing_officer_user_id is null
              and quote.status::text in ('pending', 'needs_revision')
              and private.is_pricing_officer_assigned(quote.organization_id, (select auth.uid()), quote.project_types)
            )
          )
        )
      )
  );
$function$;
revoke all on function private.can_read_costing_work(uuid) from public;
grant execute on function private.can_read_costing_work(uuid) to authenticated;

drop policy if exists "costing sessions: team and management read" on public.price_quotation_costing_sessions;
create policy "costing sessions: team and management read" on public.price_quotation_costing_sessions
for select to authenticated using (private.can_read_costing_work(quotation_id));
drop policy if exists "costing drafts: team and management read" on public.price_quotation_costing_drafts;
create policy "costing drafts: team and management read" on public.price_quotation_costing_drafts
for select to authenticated using (private.can_read_costing_work(quotation_id));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables)
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public'
        and tablename = 'price_quotation_costing_sessions'
    ) then
    alter publication supabase_realtime add table public.price_quotation_costing_sessions;
  end if;
end $$;

-- 2. The rules ---------------------------------------------------------------

/* A reservation with nothing saved ends after 30 minutes without an edit. */
create or replace function private.costing_session_is_open(p_session public.price_quotation_costing_sessions)
returns boolean
language sql
stable
set search_path to 'public', 'private'
as $function$
  select p_session.saved_at is not null or p_session.active_at > now() - interval '30 minutes';
$function$;

/* Refuses anyone who is not on the team, or while another officer has it. */
create or replace function private.require_costing_access(p_quotation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_session public.price_quotation_costing_sessions%rowtype;
begin
  select * into v_quote from public.quotations quotation where quotation.id = p_quotation_id;
  if v_quote.assigned_pricing_officer_user_id is not null
    and v_quote.assigned_pricing_officer_user_id is distinct from (select auth.uid())
    and not ((select auth.uid()) = any(v_quote.commission_team_member_ids)) then
    raise exception 'Only the pricing team of this quotation can do its costing';
  end if;
  select * into v_session from public.price_quotation_costing_sessions session
  where session.quotation_id = p_quotation_id;
  if found and v_session.officer_id is distinct from (select auth.uid())
    and private.costing_session_is_open(v_session) then
    raise exception 'Another officer already started this costing breakdown';
  end if;
end;
$function$;

/* Everyone on the team. The officer who received a transferred lead is always on it. */
create or replace function private.pricing_team_people(p_lead_id uuid, p_main_user_id uuid, p_member_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select private.clean_commission_team(
    array[p_main_user_id] || coalesce(p_member_ids, '{}'::uuid[]) || array[(
      select lead_row.transfer_co_worker_user_id from public.leads lead_row
      where lead_row.id = p_lead_id and lead_row.transfer_se_origin_user_id is not null
    )],
    null
  );
$function$;

/* Who holds the costing place: whoever reserved it, then whoever had it last. */
create or replace function private.pricing_team_costing_officer(p_quotation_id uuid, p_people uuid[])
returns uuid
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select coalesce(
    (select session.officer_id from public.price_quotation_costing_sessions session
      where session.quotation_id = p_quotation_id and session.officer_id = any(p_people)),
    (select quotation.commission_co_worker_user_id from public.quotations quotation
      where quotation.id = p_quotation_id and quotation.commission_co_worker_user_id = any(p_people)),
    p_people[1]
  );
$function$;

/* A transferred lead keeps its Sales Origin, and its receiver stays on the team. */
create or replace function private.apply_lead_transfer_commission_assignment()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_lead public.leads%rowtype;
begin
  if new.lead_id is null then
    return new;
  end if;

  select * into v_lead
  from public.leads lead_row
  where lead_row.id = new.lead_id;

  if v_lead.transfer_se_origin_user_id is null then
    return new;
  end if;

  perform private.validate_lead_transfer_commission_assignment(
    v_lead.organization_id,
    v_lead.transfer_se_origin_user_id,
    v_lead.transfer_co_worker_user_id,
    null
  );

  if new.commission_split_option = 'self_handled_100_0' then
    raise exception 'Transferred leads require a shared commission division';
  end if;

  new.se_origin_user_id := v_lead.transfer_se_origin_user_id;
  new.commission_handling_mode := 'shared';
  if new.commission_plan is null
    or new.commission_co_worker_user_id is null
    or new.commission_co_worker_user_id = new.se_origin_user_id then
    new.commission_co_worker_user_id := v_lead.transfer_co_worker_user_id;
  end if;
  if new.commission_plan is not null then
    new.commission_team_member_ids := array_remove(
      private.clean_commission_team(
        new.commission_team_member_ids || v_lead.transfer_co_worker_user_id,
        new.commission_co_worker_user_id
      ),
      new.se_origin_user_id
    );
  end if;
  new.assigned_pricing_officer_user_id := new.commission_co_worker_user_id;
  return new;
end;
$function$;

/* A reservation belongs to the assigned officer. Taking that officer off the
   team, or giving the quotation to someone else, ends it. A draft stays. */
create or replace function private.end_costing_session_on_reassignment()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  delete from public.price_quotation_costing_sessions session
  where session.quotation_id = new.id
    and session.officer_id is distinct from new.assigned_pricing_officer_user_id;
  return null;
end;
$function$;
drop trigger if exists quotations_end_costing_session on public.quotations;
create trigger quotations_end_costing_session
after update of assigned_pricing_officer_user_id, commission_co_worker_user_id, commission_handling_mode, se_origin_user_id
on public.quotations
for each row
when (new.assigned_pricing_officer_user_id is not null)
execute function private.end_costing_session_on_reassignment();

/* However a pricing officer decides, it must be the one doing the costing. */
create or replace function private.record_costing_decision()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null
    or not private.has_automatic_commission(new)
    or not private.has_text_role(new.organization_id, array['pricing_officer'])
    or private.has_text_role(new.organization_id, array['super_admin', 'owner', 'admin']) then
    return new;
  end if;
  perform private.require_costing_access(new.id);
  insert into public.price_quotation_costing_sessions as session
    (organization_id, quotation_id, officer_id, saved_at)
  values (new.organization_id, new.id, v_actor, now())
  on conflict (quotation_id) do update
    set officer_id = excluded.officer_id,
        created_at = case when session.officer_id = excluded.officer_id then session.created_at else now() end,
        active_at = now(),
        saved_at = now();
  if new.status::text = 'pending_gm_approval' then
    delete from public.price_quotation_costing_drafts draft where draft.quotation_id = new.id;
  end if;
  return new;
end;
$function$;
drop trigger if exists quotations_record_costing_decision on public.quotations;
create trigger quotations_record_costing_decision
before update of status on public.quotations
for each row
when (
  old.status::text in ('pending', 'needs_revision')
  and new.status::text in ('pending_gm_approval', 'needs_revision')
  and old.status is distinct from new.status
)
execute function private.record_costing_decision();

-- 3. What the costing page calls ----------------------------------------------

/* Reserves the costing for the caller, or says who has it. Also keeps the
   caller's own reservation alive while they edit. */
create or replace function public.claim_price_quotation_costing(p_quotation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_quote public.quotations%rowtype;
  v_session public.price_quotation_costing_sessions%rowtype;
begin
  -- The lock makes two officers who start together wait for each other.
  select * into v_quote from public.quotations quotation
  where quotation.id = p_quotation_id for update;
  if v_actor is null or not found or not private.has_automatic_commission(v_quote) then
    raise exception 'Price Quotation not found';
  end if;
  if not private.has_text_role(v_quote.organization_id, array['pricing_officer'])
    or not private.is_pricing_officer_assigned(v_quote.organization_id, v_actor, v_quote.project_types)
    or (
      v_quote.assigned_pricing_officer_user_id is not null
      and v_quote.assigned_pricing_officer_user_id <> v_actor
      and not (v_actor = any(v_quote.commission_team_member_ids))
    ) then
    raise exception 'Only the pricing team of this quotation can do its costing';
  end if;
  if not (
    v_quote.status::text = 'pending'
    or (v_quote.status::text = 'needs_revision' and v_quote.revision_requested_to = 'pricing_officer')
  ) then
    raise exception 'This quotation is not waiting for its costing';
  end if;

  select * into v_session from public.price_quotation_costing_sessions session
  where session.quotation_id = v_quote.id;
  if found and v_session.officer_id <> v_actor and private.costing_session_is_open(v_session) then
    return jsonb_build_object(
      'granted', false,
      'officer_id', v_session.officer_id,
      'officer_name', (select profile.full_name from public.profiles profile where profile.id = v_session.officer_id),
      'started_at', v_session.created_at
    );
  end if;

  if v_quote.commission_handling_mode = 'shared'
    and v_quote.commission_co_worker_user_id is distinct from v_actor then
    perform set_config('huswell.commission_assignment_rpc', 'on', true);
    update public.quotations
    set commission_co_worker_user_id = v_actor,
        assigned_pricing_officer_user_id = v_actor,
        commission_team_member_ids = private.clean_commission_team(
          v_quote.commission_team_member_ids || v_quote.commission_co_worker_user_id, v_actor
        )
    where id = v_quote.id;
    perform set_config('huswell.commission_assignment_rpc', '', true);
  end if;

  insert into public.price_quotation_costing_sessions as session
    (organization_id, quotation_id, officer_id)
  values (v_quote.organization_id, v_quote.id, v_actor)
  on conflict (quotation_id) do update
    set officer_id = excluded.officer_id,
        created_at = case when session.officer_id = excluded.officer_id then session.created_at else now() end,
        saved_at = case when session.officer_id = excluded.officer_id then session.saved_at end,
        active_at = now()
  returning * into v_session;
  return jsonb_build_object('granted', true, 'officer_id', v_actor, 'started_at', v_session.created_at);
end;
$function$;

create or replace function public.save_price_quotation_costing_draft(p_quotation_id uuid, p_draft jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_claim jsonb;
begin
  if coalesce(jsonb_typeof(p_draft), '') <> 'object' or length(p_draft::text) > 1000000 then
    raise exception 'The costing draft could not be read';
  end if;
  v_claim := public.claim_price_quotation_costing(p_quotation_id);
  if not (v_claim ->> 'granted')::boolean then
    return v_claim;
  end if;
  insert into public.price_quotation_costing_drafts (quotation_id, organization_id, draft, saved_by)
  select quotation.id, quotation.organization_id, p_draft, (select auth.uid())
  from public.quotations quotation where quotation.id = p_quotation_id
  on conflict (quotation_id) do update
    set draft = excluded.draft, saved_by = excluded.saved_by, saved_at = now();
  update public.price_quotation_costing_sessions
  set saved_at = now()
  where quotation_id = p_quotation_id;
  return v_claim;
end;
$function$;

/* Lets another officer on the team continue. The saved draft stays. */
create or replace function public.release_price_quotation_costing(p_quotation_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_officer_id uuid;
begin
  select * into v_quote from public.quotations quotation
  where quotation.id = p_quotation_id for update;
  if not found then
    raise exception 'Price Quotation not found';
  end if;
  select session.officer_id into v_officer_id
  from public.price_quotation_costing_sessions session
  where session.quotation_id = v_quote.id;
  if v_officer_id is distinct from (select auth.uid())
    and not private.has_text_role(v_quote.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the officer doing this costing or the General Manager can release it';
  end if;
  if v_quote.status::text not in ('pending', 'needs_revision') then
    raise exception 'This quotation is not waiting for its costing';
  end if;
  delete from public.price_quotation_costing_sessions session where session.quotation_id = v_quote.id;
end;
$function$;

revoke all on function public.claim_price_quotation_costing(uuid) from public, anon;
revoke all on function public.save_price_quotation_costing_draft(uuid, jsonb) from public, anon;
revoke all on function public.release_price_quotation_costing(uuid) from public, anon;
grant execute on function public.claim_price_quotation_costing(uuid) to authenticated;
grant execute on function public.save_price_quotation_costing_draft(uuid, jsonb) to authenticated;
grant execute on function public.release_price_quotation_costing(uuid) to authenticated;

-- 4. Saving and deciding with a team only ------------------------------------

/* The team is p_commission_team_member_ids. p_commission_co_worker_user_id may
   be null, and is read as one more team member. */
create or replace function public.save_price_quotation_draft_with_commission_team(
  p_quotation_id uuid,
  p_lead_id uuid,
  p_project_type text,
  p_items jsonb,
  p_has_illustrations boolean,
  p_quotation_illustrations jsonb,
  p_se_origin_user_id uuid,
  p_commission_handling_mode text,
  p_commission_co_worker_user_id uuid,
  p_commission_team_member_ids uuid[] default '{}'
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote_id uuid;
  v_quote public.quotations%rowtype;
  v_people uuid[] := private.pricing_team_people(p_lead_id, p_commission_co_worker_user_id, p_commission_team_member_ids);
  v_officer uuid;
  v_session public.price_quotation_costing_sessions%rowtype;
begin
  if p_commission_handling_mode = 'shared' then
    if cardinality(v_people) = 0 then
      raise exception 'Choose at least one pricing team member';
    end if;
    if p_se_origin_user_id = any(v_people) then
      raise exception 'The Sales Origin cannot also be on the pricing team';
    end if;
    v_officer := private.pricing_team_costing_officer(p_quotation_id, v_people);
  end if;
  select * into v_session from public.price_quotation_costing_sessions session
  where session.quotation_id = p_quotation_id;

  -- Checks who may save, the officers and the products.
  v_quote_id := public.save_price_quotation_draft_with_commission_v2(
    p_quotation_id, p_lead_id, p_project_type, p_items, p_has_illustrations,
    p_quotation_illustrations, p_se_origin_user_id, p_commission_handling_mode, v_officer
  );
  select * into v_quote from public.quotations quotation where quotation.id = v_quote_id for update;

  -- The guard on this table keeps the commission plan.
  perform set_config('huswell.commission_assignment_rpc', 'on', true);
  if v_quote.commission_handling_mode = 'shared' then
    if v_quote.se_origin_user_id = any(v_people) then
      raise exception 'The Sales Origin cannot also be on the pricing team';
    end if;
    -- A transfer made the assigned officer its receiver; that one was checked.
    perform private.validate_commission_team(
      v_quote.organization_id, v_quote.project_types,
      array_remove(v_people, v_quote.commission_co_worker_user_id)
    );
    v_officer := coalesce(v_officer, v_quote.commission_co_worker_user_id);
    update public.quotations
    set commission_co_worker_user_id = v_officer,
        assigned_pricing_officer_user_id = v_officer,
        commission_team_member_ids = private.clean_commission_team(v_people, v_officer)
    where id = v_quote_id;
    if v_session.officer_id = v_officer then
      insert into public.price_quotation_costing_sessions select v_session.*
      on conflict do nothing;
    end if;
  else
    update public.quotations set commission_team_member_ids = '{}' where id = v_quote_id;
  end if;
  return v_quote_id;
end;
$function$;

create or replace function public.final_approve_price_quotation_with_commission_team(
  p_quotation_id uuid,
  p_se_origin_user_id uuid,
  p_vat_rate numeric,
  p_terms_conditions text,
  p_bank_details jsonb,
  p_costings jsonb,
  p_vat_calculation_type text,
  p_vat_fixed_amount numeric,
  p_payment_terms_option text,
  p_pdc_term_days integer,
  p_commission_handling_mode text,
  p_commission_co_worker_user_id uuid,
  p_commission_team_member_ids uuid[] default '{}'
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_people uuid[];
  v_officer uuid;
begin
  if p_commission_handling_mode = 'shared' then
    v_people := private.pricing_team_people(
      (select quotation.lead_id from public.quotations quotation where quotation.id = p_quotation_id),
      p_commission_co_worker_user_id, p_commission_team_member_ids
    );
    v_officer := private.pricing_team_costing_officer(p_quotation_id, v_people);
  end if;
  perform private.set_final_commission_team(
    p_quotation_id, p_se_origin_user_id, p_commission_handling_mode, v_officer, v_people
  );
  perform public.final_approve_price_quotation_with_commission_v2(
    p_quotation_id, p_se_origin_user_id, p_vat_rate, p_terms_conditions, p_bank_details,
    p_costings, p_vat_calculation_type, p_vat_fixed_amount, p_payment_terms_option,
    p_pdc_term_days, p_commission_handling_mode, v_officer,
    case when p_commission_handling_mode = 'self_handled' then 'self_handled_100_0' else 'team' end
  );
end;
$function$;

create or replace function public.return_price_quotation_from_gm_with_commission_team(
  p_quotation_id uuid,
  p_se_origin_user_id uuid,
  p_note text,
  p_vat_rate numeric,
  p_terms_conditions text,
  p_bank_details jsonb,
  p_costings jsonb,
  p_vat_calculation_type text,
  p_vat_fixed_amount numeric,
  p_payment_terms_option text,
  p_pdc_term_days integer,
  p_commission_handling_mode text,
  p_commission_co_worker_user_id uuid,
  p_commission_team_member_ids uuid[] default '{}'
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_people uuid[];
  v_officer uuid;
begin
  if p_commission_handling_mode = 'shared' then
    v_people := private.pricing_team_people(
      (select quotation.lead_id from public.quotations quotation where quotation.id = p_quotation_id),
      p_commission_co_worker_user_id, p_commission_team_member_ids
    );
    v_officer := private.pricing_team_costing_officer(p_quotation_id, v_people);
  end if;
  perform private.set_final_commission_team(
    p_quotation_id, p_se_origin_user_id, p_commission_handling_mode, v_officer, v_people
  );
  perform public.return_price_quotation_from_gm_with_edits_and_costings_v2(
    p_quotation_id, p_se_origin_user_id, p_note, p_vat_rate, p_terms_conditions, p_bank_details,
    p_costings, p_vat_calculation_type, p_vat_fixed_amount, p_payment_terms_option,
    p_pdc_term_days, p_commission_handling_mode, v_officer, null
  );
end;
$function$;

/* The General Manager's final Sales Origin and team. */
do $$
declare
  v_definition text := pg_get_functiondef('private.set_final_commission_team(uuid,uuid,text,uuid,uuid[])'::regprocedure);
  v_known text := '    if p_se_origin_user_id = any(v_team) then';
begin
  if position('Choose at least one pricing team member' in v_definition) > 0 then
    return;
  end if;
  if position(v_known in v_definition) = 0 then
    raise exception 'set_final_commission_team is not the expected version';
  end if;
  execute replace(v_definition, v_known, '    if p_commission_co_worker_user_id is null then
      raise exception ''Choose at least one pricing team member'';
    end if;
    if p_se_origin_user_id = p_commission_co_worker_user_id or p_se_origin_user_id = any(v_team) then');
end $$;

/* Approving a transferred lead put its receiver back in the costing place. */
do $$
declare
  v_definition text := pg_get_functiondef('public.final_approve_price_quotation_with_commission_v2(uuid,uuid,numeric,text,jsonb,jsonb,text,numeric,text,integer,text,uuid,text)'::regprocedure);
  v_known text := 'v_co_worker_user_id := v_lead.transfer_co_worker_user_id;';
begin
  if position('v_quote.commission_co_worker_user_id' in v_definition) > 0 then
    return;
  end if;
  if position(v_known in v_definition) = 0 then
    raise exception 'final_approve_price_quotation_with_commission_v2 is not the expected version';
  end if;
  execute replace(v_definition, v_known,
    'v_co_worker_user_id := coalesce(v_quote.commission_co_worker_user_id, v_lead.transfer_co_worker_user_id);');
end $$;

-- 5. The same access for the whole team ---------------------------------------

do $$
declare
  v_definition text := pg_get_functiondef('public.set_price_quotation_vat_preferences(uuid,boolean,numeric)'::regprocedure);
  v_known text := '    v_rate := v_default_rate;';
begin
  if position('require_costing_access' in v_definition) = 0 then
    if position(v_known in v_definition) = 0 then
      raise exception 'set_price_quotation_vat_preferences is not the expected version';
    end if;
    execute replace(v_definition, v_known, '    perform private.require_costing_access(p_quotation_id);
' || v_known);
  end if;

  v_definition := pg_get_functiondef('public.sidebar_queue_counts(uuid)'::regprocedure);
  v_known := 'quotation.assigned_pricing_officer_user_id = (select auth.uid())';
  if position('commission_team_member_ids' in v_definition) = 0 then
    if position(v_known in v_definition) = 0 then
      raise exception 'sidebar_queue_counts is not the expected version';
    end if;
    execute replace(v_definition, v_known,
      v_known || ' or (select auth.uid()) = any(quotation.commission_team_member_ids)');
  end if;
end $$;

/* Payments and revision requests were readable by the main officer only. */
do $$
declare
  v_policy record;
  v_changed integer := 0;
begin
  for v_policy in
    select tablename, policyname, qual from pg_policies
    where schemaname = 'public' and permissive = 'RESTRICTIVE'
      and policyname = 'price quotation submissions: child exact reviewer read'
      and tablename in ('quotation_payment_records', 'price_quotation_revision_requests')
  loop
    v_changed := v_changed + 1;
    continue when position('is_commission_team_quotation_visible' in v_policy.qual) > 0;
    execute format(
      'alter policy %I on public.%I using ((%s) or exists (select 1 from public.quotations team_quote where team_quote.id = %I.quotation_id and private.is_commission_team_quotation_visible(team_quote.commission_team_member_ids, team_quote.status::text, team_quote.revision_requested_to)))',
      v_policy.policyname, v_policy.tablename, v_policy.qual, v_policy.tablename
    );
  end loop;
  if v_changed <> 2 then
    raise exception 'The quotation read policies are not the expected version';
  end if;
end $$;

-- 6. Quotations that are not approved yet -------------------------------------

/* A costing already with the General Manager goes back to whoever made it. */
insert into public.price_quotation_costing_sessions
  (organization_id, quotation_id, officer_id, created_at, active_at, saved_at)
select quotation.organization_id, quotation.id, quotation.pricing_reviewed_by,
  coalesce(quotation.pricing_reviewed_at, now()), coalesce(quotation.pricing_reviewed_at, now()),
  coalesce(quotation.pricing_reviewed_at, now())
from public.quotations quotation
where private.has_automatic_commission(quotation)
  and quotation.pricing_reviewed_by is not null
  and quotation.pricing_reviewed_by = quotation.assigned_pricing_officer_user_id
  and (
    quotation.status::text = 'pending_gm_approval'
    or (quotation.status::text = 'needs_revision' and quotation.revision_requested_to = 'pricing_officer')
  )
on conflict (quotation_id) do nothing;
