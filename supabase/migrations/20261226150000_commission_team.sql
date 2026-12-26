-- Commission by selling price, with a pricing team.
--
-- New Price Quotations keep a commission plan: Self-handled pays the Sales
-- Origin, Shared pays the Sales Origin and splits the rest equally among a
-- pricing team. Shares are a percentage of the selling price before VAT.
-- Quotations without a plan keep the earlier percentage choices.
--
-- Also: a quotation keeps its own markups when it is approved in bulk.

-- 1. Settings and saved data ------------------------------------------------

alter table public.business_settings
  add column if not exists commission_self_rate numeric(5, 2) not null default 5,
  add column if not exists commission_origin_rate numeric(5, 2) not null default 3,
  add column if not exists commission_team_rate numeric(5, 2) not null default 5;

alter table public.business_settings
  drop constraint if exists business_settings_commission_rates_check;
alter table public.business_settings
  add constraint business_settings_commission_rates_check check (
    commission_self_rate > 0 and commission_self_rate <= 100
    and commission_origin_rate > 0 and commission_team_rate > 0
    and commission_origin_rate + commission_team_rate <= 100
  );

alter table public.quotations
  add column if not exists commission_plan jsonb,
  add column if not exists commission_team_member_ids uuid[] not null default '{}';

comment on column public.quotations.commission_plan is
  'Commission percentages of the selling price before VAT, kept from when the quotation was created. Null means the earlier percentage choices apply.';
comment on column public.quotations.commission_team_member_ids is
  'Pricing team members besides the main officer, who is commission_co_worker_user_id.';

alter table public.commission_summaries
  add column if not exists commission_plan jsonb;

alter table public.quotations drop constraint if exists quotations_commission_split_option_check;
alter table public.quotations add constraint quotations_commission_split_option_check check (
  commission_split_option is null
  or commission_split_option in ('self_handled_100_0', '50_50', '60_40', '70_30', '80_20', 'team')
);
alter table public.commission_summaries drop constraint if exists commission_summaries_split_option_check;
alter table public.commission_summaries add constraint commission_summaries_split_option_check check (
  commission_split_option is null
  or commission_split_option in ('self_handled_100_0', '50_50', '60_40', '70_30', '80_20', 'team')
);

-- The main officer has one row; every other team member has their own.
do $$
declare
  v_name text;
begin
  for v_name in
    select conname from pg_constraint
    where conrelid = 'public.commission_summary_allocations'::regclass
      and (
        (contype = 'u' and pg_get_constraintdef(oid) = 'UNIQUE (commission_summary_id, allocation_role)')
        or (contype = 'c' and pg_get_constraintdef(oid) like '%allocation_role%')
      )
  loop
    execute format('alter table public.commission_summary_allocations drop constraint %I', v_name);
  end loop;
end $$;

alter table public.commission_summary_allocations
  drop constraint if exists commission_summary_allocations_share_positive_check,
  add constraint commission_summary_allocations_allocation_role_check check (
    allocation_role in ('originating_se', 'costing_se', 'self_handled_se', 'team_main_se', 'team_se')
  ),
  add constraint commission_summary_allocations_share_positive_check check (share_rate > 0);

create unique index if not exists commission_summary_allocations_single_role_key
  on public.commission_summary_allocations (commission_summary_id, allocation_role)
  where allocation_role <> 'team_se';
create unique index if not exists commission_summary_allocations_team_member_key
  on public.commission_summary_allocations (commission_summary_id, recipient_user_id)
  where allocation_role = 'team_se';

-- 2. The rule ---------------------------------------------------------------

create or replace function private.commission_split_rates(p_split_option text)
returns table(origin_rate numeric, coworker_rate numeric, self_handled boolean)
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select
    case p_split_option
      when 'self_handled_100_0' then 100::numeric
      when '50_50' then 50::numeric
      when '60_40' then 60::numeric
      when '70_30' then 70::numeric
      when '80_20' then 80::numeric
      -- A team is paid by its commission plan, not by dividing a total.
      when 'team' then 0::numeric
      else null
    end,
    case p_split_option
      when 'self_handled_100_0' then 0::numeric
      when '50_50' then 50::numeric
      when '60_40' then 40::numeric
      when '70_30' then 30::numeric
      when '80_20' then 20::numeric
      when 'team' then 0::numeric
      else null
    end,
    p_split_option = 'self_handled_100_0';
$function$;

/* Every share of one quotation. Team members get equal whole centavos and the
   main officer gets the centavos left over, so the shares always add up. */
create or replace function private.commission_plan_shares(
  p_plan jsonb,
  p_selling_price numeric,
  p_handling_mode text,
  p_origin_user_id uuid,
  p_main_user_id uuid,
  p_member_ids uuid[]
)
returns table(recipient_user_id uuid, allocation_role text, share_rate numeric, amount numeric)
language plpgsql
immutable
set search_path to 'public', 'private'
as $function$
declare
  v_price numeric := greatest(coalesce(p_selling_price, 0), 0);
  v_team_rate numeric := (p_plan ->> 'team_rate')::numeric;
  v_people integer := 1 + coalesce(cardinality(p_member_ids), 0);
  v_team_total numeric;
  v_each numeric;
begin
  if p_handling_mode = 'self_handled' then
    return query select p_origin_user_id, 'self_handled_se'::text,
      (p_plan ->> 'self_rate')::numeric,
      round(v_price * (p_plan ->> 'self_rate')::numeric / 100, 2);
    return;
  end if;

  v_team_total := round(v_price * v_team_rate / 100, 2);
  v_each := trunc(v_team_total / v_people, 2);
  return query select p_origin_user_id, 'originating_se'::text,
    (p_plan ->> 'origin_rate')::numeric,
    round(v_price * (p_plan ->> 'origin_rate')::numeric / 100, 2);
  return query select p_main_user_id, 'team_main_se'::text,
    round(v_team_rate / v_people, 2),
    v_team_total - v_each * (v_people - 1);
  return query select member_id, 'team_se'::text, round(v_team_rate / v_people, 2), v_each
    from unnest(p_member_ids) member_id;
end;
$function$;

create or replace function private.validate_commission_team(
  p_organization_id uuid,
  p_project_type text,
  p_member_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_member_id uuid;
begin
  foreach v_member_id in array coalesce(p_member_ids, '{}'::uuid[]) loop
    if not exists (
      select 1 from public.organization_members member
      where member.organization_id = p_organization_id
        and member.user_id = v_member_id
        and member.role::text = 'sales_pricing_officer'
    ) or not private.is_pricing_officer_assigned(p_organization_id, v_member_id, p_project_type) then
      raise exception 'Every pricing team member must be an active Sales & Pricing Officer assigned to this project type';
    end if;
  end loop;
end;
$function$;

/* Pricing team as chosen on a form: no blanks or repeats, never the main officer. */
create or replace function private.clean_commission_team(p_member_ids uuid[], p_main_user_id uuid)
returns uuid[]
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select coalesce(array_agg(chosen.member_id order by chosen.place), '{}'::uuid[])
  from (
    select member_id, min(place) as place
    from unnest(p_member_ids) with ordinality as listed(member_id, place)
    where member_id is not null and member_id is distinct from p_main_user_id
    group by member_id
  ) chosen;
$function$;

-- 3. Guards on the quotation ------------------------------------------------

create or replace function private.enforce_quotation_commission_assignment()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if coalesce(current_setting('huswell.commission_assignment_rpc', true), '') = 'on' then
    if new.commission_plan is null then
      if cardinality(new.commission_team_member_ids) > 0 or new.commission_split_option = 'team' then
        raise exception 'This quotation uses the earlier commission choices and cannot have a pricing team';
      end if;
      return new;
    end if;

    if new.commission_split_option not in ('team', 'self_handled_100_0') then
      raise exception 'This quotation uses the new commission division. Refresh the page and try again';
    end if;
    -- A lead transfer can make a team member the Sales Origin or main officer.
    new.commission_team_member_ids := case
      when new.commission_handling_mode is distinct from 'shared' then '{}'::uuid[]
      else array_remove(
        private.clean_commission_team(new.commission_team_member_ids, new.commission_co_worker_user_id),
        new.se_origin_user_id
      )
    end;
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      perform private.validate_commission_team(
        new.organization_id, new.project_types, new.commission_team_member_ids
      );
    end if;
    return new;
  end if;

  -- An unassigned draft may be created before the assignment modal is used.
  -- Once an existing quotation has assignment data, however, a direct client
  -- update must not be able to clear the assignment and bypass the workflow.
  if new.commission_handling_mode is null
    and new.se_origin_user_id is null
    and new.assigned_pricing_officer_user_id is null
    and new.commission_co_worker_user_id is null
    and new.commission_split_option is null
    and new.commission_plan is null
    and cardinality(new.commission_team_member_ids) = 0 then
    if tg_op = 'INSERT' then
      return new;
    end if;
    if old.commission_handling_mode is null
      and old.se_origin_user_id is null
      and old.assigned_pricing_officer_user_id is null
      and old.commission_co_worker_user_id is null
      and old.commission_split_option is null
      and old.commission_plan is null then
      return new;
    end if;
  end if;

  raise exception 'Quotation commission assignment must be changed through its workflow';
end;
$function$;

drop trigger if exists quotation_commission_assignment_guard on public.quotations;
create trigger quotation_commission_assignment_guard
before insert or update of se_origin_user_id, assigned_pricing_officer_user_id, commission_handling_mode,
  commission_co_worker_user_id, commission_split_option, commission_plan, commission_team_member_ids
on public.quotations
for each row execute function private.enforce_quotation_commission_assignment();

/* The division follows from Self-handled or Shared, so approving never asks for it. */
create or replace function private.set_commission_plan_division()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  new.commission_split_option := case
    when new.commission_handling_mode = 'self_handled' then 'self_handled_100_0'
    else 'team'
  end;
  return new;
end;
$function$;

drop trigger if exists quotations_set_commission_plan_division on public.quotations;
create trigger quotations_set_commission_plan_division
before update of status on public.quotations
for each row
when (new.commission_plan is not null and new.status::text = 'approved')
execute function private.set_commission_plan_division();

-- 4. Recording the shares on approval ---------------------------------------

do $$
begin
  if to_regprocedure('private.calculate_markup_commissions(uuid)') is null then
    alter function private.calculate_approved_quotation_commissions(uuid)
      rename to calculate_markup_commissions;
  end if;
end $$;

create or replace function private.calculate_approved_quotation_commissions(p_quotation_id uuid)
returns table(costing_count integer, sales_amount numeric, va_amount numeric, sales_rate numeric, va_rate numeric, snapshot jsonb)
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
begin
  select * into v_quote from public.quotations quotation where quotation.id = p_quotation_id;
  if v_quote.commission_plan is null then
    return query select * from private.calculate_markup_commissions(p_quotation_id);
    return;
  end if;

  return query
  select
    1,
    coalesce(sum(shares.amount), 0),
    0::numeric,
    case when v_quote.commission_handling_mode = 'self_handled'
      then (v_quote.commission_plan ->> 'self_rate')::numeric
      else (v_quote.commission_plan ->> 'origin_rate')::numeric + (v_quote.commission_plan ->> 'team_rate')::numeric
    end,
    null::numeric,
    jsonb_build_array(jsonb_build_object(
      'commission_plan', v_quote.commission_plan,
      'selling_price', v_quote.subtotal,
      'shares', jsonb_agg(to_jsonb(shares))
    ))
  from private.commission_plan_shares(
    v_quote.commission_plan, v_quote.subtotal, v_quote.commission_handling_mode,
    v_quote.se_origin_user_id, v_quote.commission_co_worker_user_id, v_quote.commission_team_member_ids
  ) shares;
end;
$function$;

create or replace function private.sync_commission_summary_assignment_snapshot()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
begin
  select * into v_quote
  from public.quotations quotation
  where quotation.id = new.quotation_id;

  if found and v_quote.commission_handling_mode is not null then
    new.se_origin_user_id := v_quote.se_origin_user_id;
    new.commission_co_worker_user_id := v_quote.commission_co_worker_user_id;
    new.commission_handling_mode := v_quote.commission_handling_mode;
    new.commission_split_option := v_quote.commission_split_option;
    new.commission_plan := v_quote.commission_plan;
  end if;
  return new;
end;
$function$;

/* One row per person for a quotation with a commission plan. */
create or replace function private.sync_commission_plan_allocations()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_share record;
  v_row public.commission_summary_allocations%rowtype;
  v_kept uuid[] := '{}';
  v_id uuid;
begin
  select * into v_quote from public.quotations quotation where quotation.id = new.quotation_id;
  if not found or v_quote.status::text <> 'approved' or new.status = 'paid' then
    return new;
  end if;

  for v_share in
    select * from private.commission_plan_shares(
      v_quote.commission_plan, v_quote.subtotal, v_quote.commission_handling_mode,
      v_quote.se_origin_user_id, v_quote.commission_co_worker_user_id, v_quote.commission_team_member_ids
    )
  loop
    if v_share.recipient_user_id is null then
      raise exception 'The commission is missing its Sales Origin or main pricing officer';
    end if;
    select * into v_row
    from public.commission_summary_allocations allocation
    where allocation.commission_summary_id = new.id
      and allocation.allocation_role = v_share.allocation_role
      and (v_share.allocation_role <> 'team_se' or allocation.recipient_user_id = v_share.recipient_user_id)
    for update;

    if not found then
      insert into public.commission_summary_allocations (
        organization_id, commission_summary_id, quotation_id, recipient_user_id,
        allocation_role, share_rate, amount, status
      ) values (
        new.organization_id, new.id, new.quotation_id, v_share.recipient_user_id,
        v_share.allocation_role, v_share.share_rate, v_share.amount,
        case when v_share.amount = 0 then 'not_applicable' else 'not_yet_paid' end
      ) returning id into v_id;
      v_kept := v_kept || v_id;
      continue;
    end if;

    v_kept := v_kept || v_row.id;
    continue when v_row.recipient_user_id = v_share.recipient_user_id
      and v_row.share_rate = v_share.share_rate
      and v_row.amount = v_share.amount;
    perform private.require_open_commission_allocation(v_row);
    update public.commission_summary_allocations
    set recipient_user_id = v_share.recipient_user_id,
        share_rate = v_share.share_rate,
        amount = v_share.amount,
        status = case when v_share.amount = 0 then 'not_applicable' else 'not_yet_paid' end,
        eligible_at = null
    where id = v_row.id;
  end loop;

  for v_row in
    select * from public.commission_summary_allocations allocation
    where allocation.commission_summary_id = new.id
      and allocation.id <> all(v_kept)
    for update
  loop
    perform private.require_open_commission_allocation(v_row);
    -- Keep a removed share that has a cancelled payout in its history.
    if exists (
      select 1 from public.finance_revised_transactions entry
      where entry.commission_allocation_id = v_row.id
    ) then
      update public.commission_summary_allocations
      set amount = 0, status = 'not_applicable', eligible_at = null
      where id = v_row.id;
    else
      delete from public.commission_summary_allocations where id = v_row.id;
    end if;
  end loop;
  return new;
end;
$function$;

create or replace function private.require_open_commission_allocation(
  p_allocation public.commission_summary_allocations
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if p_allocation.status = 'paid' or exists (
    select 1 from public.finance_revised_transactions entry
    where entry.commission_allocation_id = p_allocation.id
      and entry.status not in ('rejected', 'voided')
  ) then
    raise exception 'A commission for this quotation is already paid or waiting for approval, so the amounts and the team cannot change. Reverse the payout first';
  end if;
end;
$function$;

drop trigger if exists commission_summary_allocations_sync on public.commission_summaries;
create trigger commission_summary_allocations_sync
after insert or update of preparator_user_id, lead_endorser_user_id, lead_endorsed_to_user_id,
  lead_endorsement_at, sales_commission_markup_amount, commission_rate, commission_calculation_source,
  grand_total, se_origin_user_id, commission_co_worker_user_id, commission_handling_mode, commission_split_option
on public.commission_summaries
for each row
when (new.commission_plan is null)
execute function private.sync_commission_summary_allocations();

drop trigger if exists commission_summary_plan_allocations_sync on public.commission_summaries;
create trigger commission_summary_plan_allocations_sync
after insert or update of sales_commission_markup_amount, commission_markup_snapshot, commission_rate, grand_total,
  se_origin_user_id, commission_co_worker_user_id, commission_handling_mode, commission_split_option
on public.commission_summaries
for each row
when (new.commission_plan is not null)
execute function private.sync_commission_plan_allocations();

-- The officer's own label on the Commissions page.
do $$
declare
  v_definition text := pg_get_functiondef('public.commission_summary_rows_v3(uuid)'::regprocedure);
  v_known text := 'when ''self_handled_se'' then ''Self-handled''';
begin
  if position('team_main_se' in v_definition) > 0 then
    return;
  end if;
  if position(v_known in v_definition) = 0 then
    raise exception 'commission_summary_rows_v3 is not the expected version';
  end if;
  execute replace(v_definition, v_known, v_known || '
        when ''team_main_se'' then ''Pricing team (main)''
        when ''team_se'' then ''Pricing team''');
end $$;

-- 5. What the screens call --------------------------------------------------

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
  v_team uuid[];
begin
  -- Checks who may save, the officers and the products.
  v_quote_id := public.save_price_quotation_draft_with_commission_v2(
    p_quotation_id, p_lead_id, p_project_type, p_items, p_has_illustrations,
    p_quotation_illustrations, p_se_origin_user_id, p_commission_handling_mode,
    p_commission_co_worker_user_id
  );
  select * into v_quote from public.quotations quotation where quotation.id = v_quote_id for update;

  v_team := case
    when v_quote.commission_handling_mode = 'shared'
      then private.clean_commission_team(p_commission_team_member_ids, v_quote.commission_co_worker_user_id)
    else '{}'::uuid[]
  end;
  if v_quote.se_origin_user_id = any(v_team) then
    raise exception 'The Sales Origin cannot also be on the pricing team';
  end if;
  if p_quotation_id is not null and v_quote.commission_plan is null and cardinality(v_team) = 0 then
    return v_quote_id;
  end if;
  perform private.validate_commission_team(v_quote.organization_id, v_quote.project_types, v_team);

  perform set_config('huswell.commission_assignment_rpc', 'on', true);
  update public.quotations quotation
  set commission_team_member_ids = v_team,
      commission_plan = case when p_quotation_id is not null then quotation.commission_plan else (
        select jsonb_build_object(
          'self_rate', coalesce(max(settings.commission_self_rate), 5),
          'origin_rate', coalesce(max(settings.commission_origin_rate), 3),
          'team_rate', coalesce(max(settings.commission_team_rate), 5)
        )
        from public.business_settings settings
        where settings.organization_id = v_quote.organization_id
      ) end
  where quotation.id = v_quote_id;
  return v_quote_id;
end;
$function$;

/* The General Manager's final Sales Origin, main officer and team. */
create or replace function private.set_final_commission_team(
  p_quotation_id uuid,
  p_se_origin_user_id uuid,
  p_commission_handling_mode text,
  p_commission_co_worker_user_id uuid,
  p_commission_team_member_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_team uuid[] := '{}';
begin
  select * into v_quote from public.quotations quotation where quotation.id = p_quotation_id for update;
  if not found or v_quote.status::text <> 'pending_gm_approval' then
    raise exception 'Price Quotation is not awaiting General Manager approval';
  end if;
  if not private.has_text_role(v_quote.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can decide this quotation';
  end if;
  if v_quote.commission_plan is null then
    raise exception 'This quotation uses the earlier commission choices';
  end if;
  if p_commission_handling_mode = 'shared' then
    v_team := private.clean_commission_team(p_commission_team_member_ids, p_commission_co_worker_user_id);
    if p_se_origin_user_id = any(v_team) then
      raise exception 'The Sales Origin cannot also be on the pricing team';
    end if;
  end if;
  perform private.validate_commission_team(v_quote.organization_id, v_quote.project_types, v_team);

  perform set_config('huswell.commission_assignment_rpc', 'on', true);
  update public.quotations
  set se_origin_user_id = p_se_origin_user_id,
      commission_handling_mode = p_commission_handling_mode,
      commission_co_worker_user_id = p_commission_co_worker_user_id,
      assigned_pricing_officer_user_id = case
        when p_commission_handling_mode = 'self_handled' then p_se_origin_user_id
        else p_commission_co_worker_user_id
      end,
      commission_team_member_ids = v_team
  where id = p_quotation_id;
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
begin
  perform private.set_final_commission_team(
    p_quotation_id, p_se_origin_user_id, p_commission_handling_mode,
    p_commission_co_worker_user_id, p_commission_team_member_ids
  );
  perform public.final_approve_price_quotation_with_commission_v2(
    p_quotation_id, p_se_origin_user_id, p_vat_rate, p_terms_conditions, p_bank_details,
    p_costings, p_vat_calculation_type, p_vat_fixed_amount, p_payment_terms_option,
    p_pdc_term_days, p_commission_handling_mode, p_commission_co_worker_user_id,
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
begin
  perform private.set_final_commission_team(
    p_quotation_id, p_se_origin_user_id, p_commission_handling_mode,
    p_commission_co_worker_user_id, p_commission_team_member_ids
  );
  perform public.return_price_quotation_from_gm_with_edits_and_costings_v2(
    p_quotation_id, p_se_origin_user_id, p_note, p_vat_rate, p_terms_conditions, p_bank_details,
    p_costings, p_vat_calculation_type, p_vat_fixed_amount, p_payment_terms_option,
    p_pdc_term_days, p_commission_handling_mode, p_commission_co_worker_user_id, null
  );
end;
$function$;

create or replace function public.save_commission_rates(
  p_organization_id uuid,
  p_self_rate numeric,
  p_origin_rate numeric,
  p_team_rate numeric
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  if not private.has_text_role(p_organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can change the commission percentages';
  end if;
  if coalesce(p_self_rate, 0) <= 0 or p_self_rate > 100
    or coalesce(p_origin_rate, 0) <= 0 or coalesce(p_team_rate, 0) <= 0
    or p_origin_rate + p_team_rate > 100 then
    raise exception 'Enter commission percentages above 0 that total 100 or less';
  end if;
  insert into public.business_settings (
    organization_id, commission_self_rate, commission_origin_rate, commission_team_rate
  ) values (
    p_organization_id, round(p_self_rate, 2), round(p_origin_rate, 2), round(p_team_rate, 2)
  )
  on conflict (organization_id) do update
  set commission_self_rate = excluded.commission_self_rate,
      commission_origin_rate = excluded.commission_origin_rate,
      commission_team_rate = excluded.commission_team_rate;
end;
$function$;

-- 6. The rest of the team can view, not change ------------------------------

create or replace function private.is_commission_team_quotation_visible(
  p_member_ids uuid[],
  p_status text,
  p_revision_requested_to text
)
returns boolean
language sql
stable
set search_path to 'public', 'private'
as $function$
  select (select auth.uid()) = any(p_member_ids)
    and (
      p_status in ('pending', 'pending_gm_approval', 'approved')
      or (p_status = 'needs_revision' and p_revision_requested_to = 'pricing_officer')
    );
$function$;
grant execute on function private.is_commission_team_quotation_visible(uuid[], text, text) to authenticated;

/* The restrictive policies list who may see a quotation; add the team to them. */
do $$
declare
  v_policy record;
  v_check text;
begin
  for v_policy in
    select tablename, policyname, qual from pg_policies
    where schemaname = 'public'
      and (tablename, policyname) in (
        ('quotations', 'price quotation submissions: own officer read'),
        ('quotation_items', 'price quotation submissions: child exact reviewer read'),
        ('price_quotation_illustrations', 'price quotation submissions: child exact reviewer read')
      )
  loop
    continue when position('is_commission_team_quotation_visible' in v_policy.qual) > 0;
    v_check := case when v_policy.tablename = 'quotations' then
      'private.is_commission_team_quotation_visible(commission_team_member_ids, status::text, revision_requested_to)'
    else format(
      'exists (select 1 from public.quotations team_quote where team_quote.id = %I.quotation_id and private.is_commission_team_quotation_visible(team_quote.commission_team_member_ids, team_quote.status::text, team_quote.revision_requested_to))',
      v_policy.tablename
    ) end;
    execute format('alter policy %I on public.%I using ((%s) or %s)',
      v_policy.policyname, v_policy.tablename, v_policy.qual, v_check);
  end loop;
  if (
    select count(*) from pg_policies
    where schemaname = 'public' and permissive = 'RESTRICTIVE'
      and qual like '%is_commission_team_quotation_visible%'
  ) <> 3 then
    raise exception 'The quotation read policies are not the expected version';
  end if;
end $$;

drop policy if exists "quotations: commission team read" on public.quotations;
create policy "quotations: commission team read" on public.quotations
for select to authenticated using (
  document_type = 'price_quotation'
  and private.is_commission_team_quotation_visible(commission_team_member_ids, status::text, revision_requested_to)
);
drop policy if exists "quotation items: commission team read" on public.quotation_items;
create policy "quotation items: commission team read" on public.quotation_items
for select to authenticated using (exists (
  select 1 from public.quotations quote
  where quote.id = quotation_items.quotation_id
    and private.is_commission_team_quotation_visible(quote.commission_team_member_ids, quote.status::text, quote.revision_requested_to)
));
drop policy if exists "price quotation illustrations: commission team read" on public.price_quotation_illustrations;
create policy "price quotation illustrations: commission team read" on public.price_quotation_illustrations
for select to authenticated using (exists (
  select 1 from public.quotations quote
  where quote.id = price_quotation_illustrations.quotation_id
    and private.is_commission_team_quotation_visible(quote.commission_team_member_ids, quote.status::text, quote.revision_requested_to)
));

do $$
declare
  v_definition text := pg_get_functiondef('private.can_read_price_quotation_costing(uuid,uuid)'::regprocedure);
  v_known text := '  -- Preserve the restrictive draft policy for management users.';
begin
  if position('is_commission_team_quotation_visible' in v_definition) > 0 then
    return;
  end if;
  if position(v_known in v_definition) = 0 then
    raise exception 'can_read_price_quotation_costing is not the expected version';
  end if;
  execute replace(v_definition, v_known, '  if private.is_commission_team_quotation_visible(
    v_quote.commission_team_member_ids, v_quote.status::text, v_quote.revision_requested_to
  ) then
    return true;
  end if;

' || v_known);
end $$;

-- 7. Bulk approval keeps the quotation's own markups ------------------------

/* Works out the saved prices again from the saved costing before approval. It
   used to replace the markups with the ones in Settings. */
create or replace function public.refresh_gm_price_quotation_markups(p_quotation_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_costings jsonb := '[]'::jsonb;
begin
  select *
  into v_quote
  from public.quotations quotation
  where quotation.id = p_quotation_id
  for update;

  if not found
    or v_quote.document_type <> 'price_quotation'
    or v_quote.costing_source_id is not null then
    raise exception 'Price Quotation not found';
  end if;
  if v_quote.status::text <> 'pending_gm_approval' then
    raise exception 'This Price Quotation is not awaiting General Manager approval';
  end if;
  if not private.has_text_role(v_quote.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can refresh quotation markups';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'quotation_item_id', costing.quotation_item_id,
      'pricing_model', coalesce(costing.pricing_model, 'target_margin'),
      'internal_vat_rate', costing.internal_vat_rate,
      'vat_locked', costing.vat_locked,
      'cost_lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'description', line.description,
          'calculation_type', line.calculation_type,
          'quantity', line.quantity,
          'unit_cost', line.unit_cost,
          'amount', line.unit_cost,
          'sort_order', line.sort_order
        ) order by line.sort_order, line.id)
        from public.price_quotation_costing_lines line
        where line.product_costing_id = costing.id
      ), '[]'::jsonb),
      'markups', coalesce((
        select jsonb_agg(jsonb_build_object(
          'markup_key', markup.markup_key,
          'label', markup.label,
          'calculation_type', markup.calculation_type,
          'value', case when markup.calculation_type = 'fixed_amount' then markup.amount else markup.rate end,
          'rate', markup.rate,
          'amount', markup.amount,
          'locked', markup.locked
        ) order by markup.sort_order, markup.id)
        from public.price_quotation_costing_markups markup
        where markup.product_costing_id = costing.id
      ), '[]'::jsonb)
    ) order by costing.quotation_item_id
  ), '[]'::jsonb)
  into v_costings
  from public.price_quotation_product_costings costing
  where costing.quotation_id = v_quote.id;

  if jsonb_array_length(v_costings) <> (
    select count(*) from public.quotation_items where quotation_id = v_quote.id
  ) then
    raise exception 'Saved costing data is incomplete; review this quotation individually';
  end if;

  perform private.apply_product_costings(
    v_quote.organization_id,
    v_quote.id,
    v_costings,
    (select auth.uid())
  );
end;
$function$;

-- 8. Who may call them ------------------------------------------------------

revoke all on function public.save_price_quotation_draft_with_commission_team(uuid, uuid, text, jsonb, boolean, jsonb, uuid, text, uuid, uuid[]) from public, anon;
revoke all on function public.final_approve_price_quotation_with_commission_team(uuid, uuid, numeric, text, jsonb, jsonb, text, numeric, text, integer, text, uuid, uuid[]) from public, anon;
revoke all on function public.return_price_quotation_from_gm_with_commission_team(uuid, uuid, text, numeric, text, jsonb, jsonb, text, numeric, text, integer, text, uuid, uuid[]) from public, anon;
revoke all on function public.save_commission_rates(uuid, numeric, numeric, numeric) from public, anon;
grant execute on function public.save_price_quotation_draft_with_commission_team(uuid, uuid, text, jsonb, boolean, jsonb, uuid, text, uuid, uuid[]) to authenticated;
grant execute on function public.final_approve_price_quotation_with_commission_team(uuid, uuid, numeric, text, jsonb, jsonb, text, numeric, text, integer, text, uuid, uuid[]) to authenticated;
grant execute on function public.return_price_quotation_from_gm_with_commission_team(uuid, uuid, text, numeric, text, jsonb, jsonb, text, numeric, text, integer, text, uuid, uuid[]) to authenticated;
grant execute on function public.save_commission_rates(uuid, numeric, numeric, numeric) to authenticated;
revoke all on function private.commission_plan_shares(jsonb, numeric, text, uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function private.validate_commission_team(uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function private.clean_commission_team(uuid[], uuid) from public, anon, authenticated;
revoke all on function private.set_final_commission_team(uuid, uuid, text, uuid, uuid[]) from public, anon, authenticated;
revoke all on function private.require_open_commission_allocation(public.commission_summary_allocations) from public, anon, authenticated;
revoke all on function private.calculate_approved_quotation_commissions(uuid) from public, anon, authenticated;
revoke all on function private.set_commission_plan_division() from public, anon, authenticated;
revoke all on function private.sync_commission_plan_allocations() from public, anon, authenticated;

notify pgrst, 'reload schema';
