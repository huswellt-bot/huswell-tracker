-- Commission as an automatic markup on the total direct cost.
--
-- Every Price Quotation costing gets one Commission markup from the system:
-- 5% of the direct cost when Self-handled, 8% when Shared (3% Sales Origin and
-- 5% for the pricing team). The amount in the price is the amount paid out.
-- Nobody can add or edit it, and it is no longer in Settings.
--
-- Printing quotations and approved quotations are not changed.

-- 1. The rule ---------------------------------------------------------------

create or replace function private.automatic_commission_plan()
returns jsonb
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select jsonb_build_object('basis', 'direct_cost', 'self_rate', 5, 'origin_rate', 3, 'team_rate', 5);
$function$;

/* The markup percentage for Self-handled or Shared, or null before one is chosen. */
create or replace function private.automatic_commission_rate(p_handling_mode text)
returns numeric
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select case p_handling_mode
    when 'self_handled' then (plan ->> 'self_rate')::numeric
    when 'shared' then (plan ->> 'origin_rate')::numeric + (plan ->> 'team_rate')::numeric
  end
  from private.automatic_commission_plan() plan;
$function$;

/* A commission row by its category or its name, including misspelled names. */
create or replace function private.is_commission_markup(p_key text, p_label text)
returns boolean
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select private.canonical_pricing_markup_key(p_key) in ('sales_commission', 'va_commission')
    or coalesce(p_label, '') ~* '\mcom+is+ions?\M';
$function$;

/* Direct Price Quotations, without the printing quotations. */
create or replace function private.has_automatic_commission(p_quote public.quotations)
returns boolean
language sql
immutable
set search_path to 'public', 'private'
as $function$
  select p_quote.document_type = 'price_quotation'
    and p_quote.costing_source_id is null
    and coalesce(p_quote.quotation_source, 'standard') <> 'lead_costing_printing';
$function$;

/* Costings as submitted, with the system's Commission row and no other. */
create or replace function private.with_automatic_commission(p_quotation_id uuid, p_costings jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_quote public.quotations%rowtype;
  v_rate numeric;
begin
  select * into v_quote from public.quotations quotation where quotation.id = p_quotation_id;
  if not found or not private.has_automatic_commission(v_quote)
    or coalesce(jsonb_typeof(p_costings), '') <> 'array' then
    return p_costings;
  end if;
  v_rate := private.automatic_commission_rate(v_quote.commission_handling_mode);

  return (
    select coalesce(jsonb_agg(
      case when jsonb_typeof(costing.value) <> 'object'
        or coalesce(jsonb_typeof(costing.value -> 'markups'), 'null') not in ('array', 'null')
      then costing.value
      else costing.value || jsonb_build_object('markups', (
        select coalesce(jsonb_agg(markup.value order by markup.place), '[]'::jsonb)
        from jsonb_array_elements(coalesce(nullif(costing.value -> 'markups', 'null'::jsonb), '[]'::jsonb))
          with ordinality as markup(value, place)
        where not private.is_commission_markup(
          coalesce(nullif(btrim(markup.value ->> 'markup_key'), ''), markup.value ->> 'label'),
          markup.value ->> 'label'
        )
      ) || case when v_rate is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
        'markup_key', 'sales_commission',
        'label', 'Commission',
        'calculation_type', 'percentage',
        'value', v_rate,
        'rate', v_rate,
        'amount', 0,
        'locked', true
      )) end)
      end order by costing.place
    ), '[]'::jsonb)
    from jsonb_array_elements(p_costings) with ordinality as costing(value, place)
  );
end;
$function$;

/* Everyone's share of the commission that is in the price. The Sales Origin gets
   their percentage; the team gets the rest in equal whole centavos, and the main
   officer gets the centavos left over, so the shares always add up. */
create or replace function private.direct_cost_commission_shares(
  p_plan jsonb,
  p_direct_cost numeric,
  p_commission numeric,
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
  v_commission numeric := round(greatest(coalesce(p_commission, 0), 0), 2);
  v_team_rate numeric := (p_plan ->> 'team_rate')::numeric;
  v_people integer := 1 + coalesce(cardinality(p_member_ids), 0);
  v_origin numeric;
  v_each numeric;
begin
  if p_handling_mode = 'self_handled' then
    return query select p_origin_user_id, 'self_handled_se'::text, (p_plan ->> 'self_rate')::numeric, v_commission;
    return;
  end if;

  v_origin := least(
    round(greatest(coalesce(p_direct_cost, 0), 0) * (p_plan ->> 'origin_rate')::numeric / 100, 2),
    v_commission
  );
  v_each := trunc((v_commission - v_origin) / v_people, 2);
  return query select p_origin_user_id, 'originating_se'::text, (p_plan ->> 'origin_rate')::numeric, v_origin;
  return query select p_main_user_id, 'team_main_se'::text,
    round(v_team_rate / v_people, 2), v_commission - v_origin - v_each * (v_people - 1);
  return query select member_id, 'team_se'::text, round(v_team_rate / v_people, 2), v_each
    from unnest(p_member_ids) member_id;
end;
$function$;

/* A quotation approved under the earlier selling price rule keeps that rule. */
create or replace function private.quotation_commission_shares(p_quote public.quotations)
returns table(recipient_user_id uuid, allocation_role text, share_rate numeric, amount numeric)
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_commission numeric;
  v_costings jsonb;
begin
  if p_quote.commission_plan ->> 'basis' is distinct from 'direct_cost' then
    return query select * from private.commission_plan_shares(
      p_quote.commission_plan, p_quote.subtotal, p_quote.commission_handling_mode,
      p_quote.se_origin_user_id, p_quote.commission_co_worker_user_id, p_quote.commission_team_member_ids
    );
    return;
  end if;

  select saved.sales_amount, saved.snapshot into v_commission, v_costings
  from private.calculate_markup_commissions(p_quote.id) saved;
  return query select * from private.direct_cost_commission_shares(
    p_quote.commission_plan,
    (select sum((costing ->> 'cogs')::numeric) from jsonb_array_elements(v_costings) costing),
    v_commission, p_quote.commission_handling_mode,
    p_quote.se_origin_user_id, p_quote.commission_co_worker_user_id, p_quote.commission_team_member_ids
  );
end;
$function$;

comment on column public.quotations.commission_plan is
  'Commission percentages. basis direct_cost: of the total direct cost, added to the price as the Commission markup. Without a basis: of the selling price before VAT. Null: the earlier percentage choices apply.';

-- 2. Every saved costing gets the Commission row ----------------------------

do $$
declare
  v_definition text := pg_get_functiondef('private.apply_product_costings_before_va_scope(uuid,uuid,jsonb,uuid)'::regprocedure);
  v_changed text;
begin
  if position('with_automatic_commission' in v_definition) > 0 then
    return;
  end if;
  v_changed := regexp_replace(
    v_definition,
    'begin(\s+if coalesce\(jsonb_typeof\(p_costings\))',
    E'begin\n  p_costings := private.with_automatic_commission(p_quotation_id, p_costings);\\1'
  );
  if v_changed = v_definition then
    raise exception 'apply_product_costings_before_va_scope is not the expected version';
  end if;
  execute v_changed;
end $$;

-- 3. The plan and the approval check ----------------------------------------

create or replace function private.enforce_quotation_commission_assignment()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_open boolean := new.status::text <> 'approved' and (tg_op = 'INSERT' or old.status::text <> 'approved');
begin
  if coalesce(current_setting('huswell.commission_assignment_rpc', true), '') = 'on' then
    -- Every quotation still being worked on follows the direct cost rule.
    if v_open and new.commission_handling_mode is not null and private.has_automatic_commission(new)
      and new.commission_plan ->> 'basis' is distinct from 'direct_cost' then
      new.commission_plan := private.automatic_commission_plan();
    end if;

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

/* However a quotation is approved, its price must hold the right commission. */
create or replace function private.require_automatic_commission()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_rate numeric := private.automatic_commission_rate(new.commission_handling_mode);
begin
  if not private.has_automatic_commission(new) then
    return new;
  end if;
  if v_rate is null then
    raise exception 'Choose Self-handled or Shared before approving this quotation';
  end if;
  if exists (
    select 1 from public.quotation_items item
    where item.quotation_id = new.id
      and not exists (
        select 1 from public.price_quotation_product_costings costing
        where costing.quotation_id = new.id and costing.quotation_item_id = item.id
          and (
            select count(*) = 1 and bool_and(
              private.canonical_pricing_markup_key(markup.markup_key) = 'sales_commission'
              and markup.calculation_type = 'percentage'
              and markup.rate = v_rate
            )
            from public.price_quotation_costing_markups markup
            where markup.product_costing_id = costing.id
              and private.is_commission_markup(coalesce(markup.markup_key, markup.label), markup.label)
          )
      )
  ) then
    raise exception 'The costing does not have the % commission. Open the quotation and save its costing again',
      trim_scale(v_rate) || '%';
  end if;
  return new;
end;
$function$;

drop trigger if exists quotations_require_automatic_commission on public.quotations;
create trigger quotations_require_automatic_commission
before update of status on public.quotations
for each row
when (new.status::text = 'approved' and old.status::text is distinct from 'approved')
execute function private.require_automatic_commission();

-- 4. Recording the shares on approval ---------------------------------------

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
  from private.quotation_commission_shares(v_quote) shares;
end;
$function$;

do $$
declare
  v_definition text := pg_get_functiondef('private.sync_commission_plan_allocations()'::regprocedure);
  v_changed text;
begin
  if position('quotation_commission_shares' in v_definition) > 0 then
    return;
  end if;
  v_changed := regexp_replace(
    v_definition,
    'private\.commission_plan_shares\([^)]*\)',
    'private.quotation_commission_shares(v_quote)'
  );
  if v_changed = v_definition then
    raise exception 'sync_commission_plan_allocations is not the expected version';
  end if;
  execute v_changed;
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
  perform private.validate_commission_team(v_quote.organization_id, v_quote.project_types, v_team);

  -- The guard on this table keeps the commission plan.
  perform set_config('huswell.commission_assignment_rpc', 'on', true);
  update public.quotations
  set commission_team_member_ids = v_team
  where id = v_quote_id;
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
  if p_commission_handling_mode is null then
    raise exception 'Choose Self-handled or Shared before deciding this quotation';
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

-- The percentages are fixed.
drop function if exists public.save_commission_rates(uuid, numeric, numeric, numeric);

-- 6. Settings has no commission markup --------------------------------------

update public.business_settings settings
set pricing_markup_defaults = (
  select coalesce(jsonb_object_agg(entry.key, entry.value), '{}'::jsonb)
  from jsonb_each(settings.pricing_markup_defaults) entry
  where not private.is_commission_markup(entry.key, entry.value ->> 'label')
    and private.pricing_markup_purpose(entry.key, entry.value) <> 'sales_commission'
)
where jsonb_typeof(settings.pricing_markup_defaults) = 'object'
  and exists (
    select 1 from jsonb_each(settings.pricing_markup_defaults) entry
    where private.is_commission_markup(entry.key, entry.value ->> 'label')
      or private.pricing_markup_purpose(entry.key, entry.value) = 'sales_commission'
  );

do $$
declare
  v_definition text := pg_get_functiondef('private.validate_pricing_markup_defaults(jsonb)'::regprocedure);
  v_changed text;
begin
  if position('is_commission_markup' in v_definition) > 0 then
    return;
  end if;
  v_changed := regexp_replace(
    v_definition,
    '(raise exception ''Pricing defaults must be an object'';\s+end if;)',
    E'\\1\n\n  if exists (\n    select 1 from jsonb_each(p_defaults) entry\n    where private.is_commission_markup(entry.key, entry.value ->> ''label'')\n      or private.pricing_markup_purpose(entry.key, entry.value) = ''sales_commission''\n  ) then\n    raise exception ''Commission is added to every quotation automatically and cannot be a markup in Settings'';\n  end if;'
  );
  if v_changed = v_definition then
    raise exception 'validate_pricing_markup_defaults is not the expected version';
  end if;
  execute v_changed;
end $$;

-- 7. Quotations that are not approved yet -----------------------------------

/* The selling price before VAT that a saved costing works out to. Used below only. */
create or replace function private.saved_costing_selling_price(p_costing_id uuid)
returns numeric
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select (private.calculate_product_costing(jsonb_build_object(
    'pricing_model', costing.pricing_model,
    'cost_lines', (
      select jsonb_agg(jsonb_build_object(
        'description', line.description, 'calculation_type', line.calculation_type,
        'quantity', line.quantity, 'unit_cost', line.unit_cost, 'amount', line.unit_cost
      ))
      from public.price_quotation_costing_lines line where line.product_costing_id = costing.id
    ),
    'markups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'markup_key', markup.markup_key, 'label', markup.label, 'calculation_type', markup.calculation_type,
        'rate', markup.rate, 'amount', markup.amount
      ))
      from public.price_quotation_costing_markups markup where markup.product_costing_id = costing.id
    ), '[]'::jsonb)
  )) ->> 'selling_ex_vat')::numeric
  from public.price_quotation_product_costings costing
  where costing.id = p_costing_id;
$function$;

-- Only a signed-in General Manager or officer may change a price, and nobody is
-- signed in while this file runs. The guard is back on before it ends.
alter table public.quotation_items disable trigger price_quotation_item_preparation_guard;

do $$
declare
  v_quote public.quotations%rowtype;
  v_costing record;
  v_item record;
  v_rate numeric;
  v_unit numeric;
  v_subtotal numeric;
  v_total numeric;
  v_prices jsonb;
  v_price_follows boolean;
  v_share record;
  v_summary public.commission_summaries%rowtype;
  v_result record;
begin
  perform set_config('huswell.commission_assignment_rpc', 'on', true);

  for v_quote in
    select quotation.* from public.quotations quotation
    where private.has_automatic_commission(quotation) and quotation.status::text <> 'approved'
    order by quotation.created_at
    for update
  loop
    -- The guard gives it the direct cost plan.
    if v_quote.commission_handling_mode is not null
      and v_quote.commission_plan ->> 'basis' is distinct from 'direct_cost' then
      update public.quotations
      set commission_split_option = case when v_quote.commission_plan is null then null else commission_split_option end
      where id = v_quote.id
      returning * into v_quote;
    end if;

    v_rate := private.automatic_commission_rate(v_quote.commission_handling_mode);
    v_prices := '{}'::jsonb;
    v_price_follows := true;
    for v_costing in
      select costing.id, costing.quotation_item_id, item.quantity, item.unit_cost,
             private.saved_costing_selling_price(costing.id) as selling_price
      from public.price_quotation_product_costings costing
      join public.quotation_items item on item.id = costing.quotation_item_id
      where costing.quotation_id = v_quote.id
    loop
      v_unit := round(v_costing.selling_price / nullif(v_costing.quantity, 0), 2);
      if v_quote.vat_inclusive and v_quote.vat_rate > 0 then
        v_unit := round(round(v_unit * v_costing.quantity * (1 + v_quote.vat_rate / 100), 2) / v_costing.quantity, 2);
      end if;
      v_price_follows := v_price_follows and v_unit is not distinct from v_costing.unit_cost;

      delete from public.price_quotation_costing_markups markup
      where markup.product_costing_id = v_costing.id
        and private.is_commission_markup(coalesce(markup.markup_key, markup.label), markup.label);
      if v_rate is not null then
        insert into public.price_quotation_costing_markups (
          organization_id, product_costing_id, markup_key, label, calculation_type, rate, amount, locked, sort_order
        )
        select v_quote.organization_id, v_costing.id, 'sales_commission', 'Commission', 'percentage', v_rate, 0, true,
               coalesce(max(markup.sort_order) + 1, 0)
        from public.price_quotation_costing_markups markup
        where markup.product_costing_id = v_costing.id;
      end if;
      v_prices := v_prices || jsonb_build_object(
        v_costing.quotation_item_id::text,
        round(private.saved_costing_selling_price(v_costing.id) / nullif(v_costing.quantity, 0), 2)
      );
    end loop;

    -- Older drafts hold a price from an earlier formula. Their price is worked
    -- out again when the officer prices them, which comes before approval.
    if not v_price_follows or v_prices = '{}'::jsonb or exists (
      select 1 from public.quotation_items item
      where item.quotation_id = v_quote.id and not v_prices ? item.id::text
    ) then
      continue;
    end if;

    v_subtotal := 0;
    v_total := 0;
    for v_item in
      select item.id, item.quantity from public.quotation_items item where item.quotation_id = v_quote.id
    loop
      v_unit := (v_prices ->> v_item.id::text)::numeric;
      v_subtotal := v_subtotal + round(v_unit * v_item.quantity, 2);
      if v_quote.vat_inclusive and v_quote.vat_rate > 0 then
        v_unit := round(round(v_unit * v_item.quantity * (1 + v_quote.vat_rate / 100), 2) / v_item.quantity, 2);
      end if;
      v_total := v_total + round(v_unit * v_item.quantity, 2);
      update public.quotation_items set unit_cost = v_unit where id = v_item.id and unit_cost is distinct from v_unit;
    end loop;
    update public.quotations
    set subtotal = v_subtotal, total_cost = v_subtotal, vat_amount = v_total - v_subtotal, total_amount = v_total
    where id = v_quote.id
      and (subtotal, total_cost, vat_amount, total_amount)
        is distinct from (v_subtotal, v_subtotal, v_total - v_subtotal, v_total);

    -- A reopened quotation can already have shares from the selling price rule.
    -- They are written again on approval; this corrects what shows until then.
    select * into v_summary from public.commission_summaries summary
    where summary.quotation_id = v_quote.id and summary.commission_plan is not null
      and summary.annual_audit_id is null and summary.status <> 'paid'
    for update;
    if found and v_quote.commission_plan is not null then
      for v_share in select * from private.quotation_commission_shares(v_quote) loop
        update public.commission_summary_allocations allocation
        set share_rate = v_share.share_rate, amount = v_share.amount
        where allocation.commission_summary_id = v_summary.id
          and allocation.allocation_role = v_share.allocation_role
          and allocation.recipient_user_id = v_share.recipient_user_id
          and allocation.status = 'not_yet_paid'
          and not exists (
            select 1 from public.finance_revised_transactions entry
            where entry.commission_allocation_id = allocation.id
          );
      end loop;
      select * into v_result from private.calculate_approved_quotation_commissions(v_quote.id);
      update public.commission_summaries
      set sales_commission_markup_amount = v_result.sales_amount,
          commission_rate = v_result.sales_rate,
          commission_markup_snapshot = coalesce(commission_markup_snapshot, '{}'::jsonb) || jsonb_build_object(
            'costings', v_result.snapshot, 'sales_commission_markup_amount', v_result.sales_amount
          )
      where id = v_summary.id;
    end if;
  end loop;

  perform set_config('huswell.commission_assignment_rpc', '', true);
end $$;

alter table public.quotation_items enable trigger price_quotation_item_preparation_guard;
drop function private.saved_costing_selling_price(uuid);

-- 8. Who may call them ------------------------------------------------------

revoke all on function private.automatic_commission_plan() from public, anon, authenticated;
revoke all on function private.automatic_commission_rate(text) from public, anon, authenticated;
revoke all on function private.is_commission_markup(text, text) from public, anon, authenticated;
revoke all on function private.has_automatic_commission(public.quotations) from public, anon, authenticated;
revoke all on function private.with_automatic_commission(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.direct_cost_commission_shares(jsonb, numeric, numeric, text, uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function private.quotation_commission_shares(public.quotations) from public, anon, authenticated;
revoke all on function private.require_automatic_commission() from public, anon, authenticated;

notify pgrst, 'reload schema';
