-- Purchase Requests: Production asks to buy items from a project's costing,
-- Finance cashes the request out, and the GM approves it. Approval posts a
-- normal project Cash Out, so every existing balance and report includes it.
-- The total direct cost is a limit that warns and asks for a reason. It never
-- blocks. No existing record is changed.

begin;

do $do$
begin
  if to_regprocedure('private.purchase_requests_started_at()') is null then
    execute format(
      'create function private.purchase_requests_started_at() returns timestamptz language sql immutable set search_path = '''' as $f$ select %L::timestamptz $f$',
      now()
    );
  end if;
end
$do$;
revoke all on function private.purchase_requests_started_at() from public, anon, authenticated;

create table if not exists public.purchase_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_number integer not null check (request_number > 0),
  project_fund_id uuid not null references public.project_funds(id) on delete restrict,
  supplier_name text not null check (btrim(supplier_name) <> '' and length(supplier_name) <= 160),
  note text check (length(note) <= 2000),
  limit_reason text check (length(limit_reason) <= 500),
  total_amount numeric(14,2) not null check (total_amount > 0),
  status text not null default 'waiting_finance' check (status in (
    'waiting_finance', 'waiting_gm', 'released', 'returned', 'rejected', 'cancelled', 'reversed'
  )),
  finance_transaction_id uuid references public.finance_revised_transactions(id) on delete restrict,
  version integer not null default 1,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, request_number)
);
create index if not exists purchase_requests_fund_idx on public.purchase_requests (project_fund_id, status);
create index if not exists purchase_requests_org_idx on public.purchase_requests (organization_id, created_at desc);
create index if not exists purchase_requests_transaction_idx on public.purchase_requests (finance_transaction_id);

-- Each request keeps its own copy of what was costed, because a quotation
-- revision replaces the costing lines.
create table if not exists public.purchase_request_items (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.purchase_requests(id) on delete cascade,
  item_key text not null,
  in_costing boolean not null,
  product_description text,
  description text not null check (btrim(description) <> '' and length(description) <= 500),
  calculation_type text not null check (calculation_type in ('quantity_unit_cost', 'fixed_amount')),
  costed_quantity numeric(14,3) not null default 0,
  costed_unit_cost numeric(14,2) not null default 0,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  line_total numeric(14,2) not null check (line_total >= 0),
  reason text check (length(reason) <= 500),
  sort_order integer not null default 0,
  unique (request_id, item_key)
);

create table if not exists public.purchase_request_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.purchase_requests(id) on delete cascade,
  action text not null,
  note text,
  amount numeric(14,2),
  actor_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists purchase_request_events_request_idx on public.purchase_request_events (request_id, created_at);

-- Finance corrections to which costing items are labor, and what Production
-- said about items that were never fully bought.
create table if not exists public.purchase_item_notes (
  project_fund_id uuid not null references public.project_funds(id) on delete cascade,
  item_key text not null,
  is_labor boolean,
  leftover_reason text check (leftover_reason in ('not_needed', 'existing_stock', 'not_recorded')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (project_fund_id, item_key)
);

-- Read and written only through the functions below.
alter table public.purchase_requests enable row level security;
alter table public.purchase_request_items enable row level security;
alter table public.purchase_request_events enable row level security;
alter table public.purchase_item_notes enable row level security;
revoke all on public.purchase_requests, public.purchase_request_items,
  public.purchase_request_events, public.purchase_item_notes from public, anon, authenticated;

alter table public.finance_revised_transactions
  add column if not exists source_purchase_request_id uuid references public.purchase_requests(id) on delete restrict;
create index if not exists finance_revised_transactions_purchase_idx
  on public.finance_revised_transactions (source_purchase_request_id)
  where source_purchase_request_id is not null;

alter table public.finance_revised_transactions
  drop constraint if exists finance_revised_transactions_transaction_kind_check;
alter table public.finance_revised_transactions
  add constraint finance_revised_transactions_transaction_kind_check
  check (transaction_kind in (
    'capital_contribution', 'capital_to_working', 'working_to_capital',
    'project_cash_in', 'project_cash_out', 'project_cash_out_return',
    'working_fund_support', 'working_fund_repayment', 'operating_cash_out',
    'daily_fund_allocation', 'daily_fund_return', 'commission_payout', 'adjustment'
  ));

create or replace view public.finance_revised_transaction_feed
with (security_invoker = true)
as
 SELECT txn.id,
    txn.organization_id,
    txn.transaction_kind,
    txn.project_fund_id,
    txn.working_fund_request_id,
    txn.daily_fund_request_id,
    txn.commission_allocation_id,
    txn.reversal_of_transaction_id,
    txn.amount,
    txn.transaction_date,
    txn.period_label,
    COALESCE(txn.category, finance_category.name) AS category,
    txn.reference_number,
    txn.note,
    txn.status,
    txn.submitted_by,
    txn.submitted_at,
    txn.approved_by,
    txn.approved_at,
    txn.decision_note,
    txn.created_at,
    txn.updated_at,
    fund.project_name,
    fund.client_name,
    quotation.quotation_no,
    request.purpose AS working_fund_purpose,
    allocation.recipient_user_id AS commission_recipient_user_id,
    COALESCE(profile.full_name, 'Sales & Pricing Officer'::text) AS commission_recipient_name,
    allocation.allocation_role AS commission_allocation_role,
    allocation.share_rate AS commission_share_rate,
    COALESCE(submitted_profile.full_name, (txn.submitted_by)::text) AS submitted_by_name,
    COALESCE(approved_profile.full_name, (txn.approved_by)::text) AS approved_by_name,
    txn.category_id,
    txn.reviewed_by,
    txn.reviewed_at,
    txn.revision_of_transaction_id,
    COALESCE(reviewed_profile.full_name, (txn.reviewed_by)::text) AS reviewed_by_name,
    txn.receipt_storage_path,
    txn.receipt_file_name,
    txn.receipt_content_type,
    txn.receipt_file_size,
    txn.source_production_cash_advance_id,
    txn.cancelled_at,
    txn.source_purchase_request_id
   FROM (((((((((finance_revised_transactions txn
     LEFT JOIN project_funds fund ON ((fund.id = txn.project_fund_id)))
     LEFT JOIN quotations quotation ON ((quotation.id = fund.quotation_id)))
     LEFT JOIN finance_working_fund_requests request ON ((request.id = txn.working_fund_request_id)))
     LEFT JOIN finance_categories finance_category ON (((finance_category.id = txn.category_id) AND (finance_category.organization_id = txn.organization_id))))
     LEFT JOIN commission_summary_allocations allocation ON (((allocation.id = txn.commission_allocation_id) AND (allocation.organization_id = txn.organization_id))))
     LEFT JOIN profiles profile ON ((profile.id = allocation.recipient_user_id)))
     LEFT JOIN profiles submitted_profile ON ((submitted_profile.id = txn.submitted_by)))
     LEFT JOIN profiles approved_profile ON ((approved_profile.id = txn.approved_by)))
     LEFT JOIN profiles reviewed_profile ON ((reviewed_profile.id = txn.reviewed_by)));

create or replace function private.can_view_purchases(p_organization_id uuid)
returns boolean language sql stable security definer set search_path = public, private as $$
  select private.can_view_production(p_organization_id)
    or private.finance_revised_can_operate(p_organization_id);
$$;

create or replace function private.purchase_text(p_value text)
returns text language sql immutable set search_path = '' as $$
  select lower(regexp_replace(btrim(coalesce(p_value, '')), '\s+', ' ', 'g'));
$$;

create or replace function private.purchase_is_labor_name(p_value text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_value, '') ~* '\ylabou?rs?\y';
$$;

-- The current costing. The key follows the product and item names, so earlier
-- purchases still match after a revision that keeps those names.
create or replace function private.purchase_costing_items(p_project_fund_id uuid)
returns table (
  item_key text, product_description text, description text, calculation_type text,
  quantity numeric, unit_cost numeric, line_total numeric, item_position bigint, is_labor boolean
)
language sql stable security definer set search_path = public, private as $$
  with lines as (
    select
      fund.id as fund_id, item.description as product, line.description as name,
      case when line.calculation_type = 'fixed_amount' then 'fixed_amount' else 'quantity_unit_cost' end as kind,
      line.quantity, line.unit_cost,
      row_number() over (order by item.sort_order, item.id, line.sort_order, line.id) as pos
    from public.project_funds fund
    join public.price_quotation_product_costings costing
      on costing.quotation_id = fund.quotation_id and costing.organization_id = fund.organization_id
    join public.quotation_items item
      on item.id = costing.quotation_item_id and item.quotation_id = costing.quotation_id
    join public.price_quotation_costing_lines line
      on line.product_costing_id = costing.id and line.organization_id = fund.organization_id
    where fund.id = p_project_fund_id
  ), keyed as (
    select lines.*, md5(kind || '|' || private.purchase_text(product) || '|' || private.purchase_text(name) || '|' ||
      row_number() over (partition by kind, private.purchase_text(product), private.purchase_text(name) order by pos)) as key
    from lines
  )
  select keyed.key, keyed.product, keyed.name, keyed.kind,
    case when keyed.kind = 'fixed_amount' then 1 else keyed.quantity end,
    keyed.unit_cost,
    case when keyed.kind = 'fixed_amount' then round(keyed.unit_cost, 2) else round(keyed.quantity * keyed.unit_cost, 2) end,
    keyed.pos,
    coalesce(notes.is_labor, private.purchase_is_labor_name(keyed.name))
  from keyed
  left join public.purchase_item_notes notes on notes.project_fund_id = keyed.fund_id and notes.item_key = keyed.key;
$$;

-- What was bought and what is still waiting, by item. A fixed cost is counted
-- in pesos, everything else in quantity.
create or replace function private.purchase_item_usage(p_project_fund_id uuid, p_except uuid default null)
returns table (item_key text, bought numeric, pending numeric, bought_cost numeric)
language sql stable security definer set search_path = public, private as $$
  select item.item_key,
    coalesce(sum(case when item.calculation_type = 'fixed_amount' then item.line_total else item.quantity end)
      filter (where request.status = 'released'), 0),
    coalesce(sum(case when item.calculation_type = 'fixed_amount' then item.line_total else item.quantity end)
      filter (where request.status <> 'released'), 0),
    coalesce(sum(item.line_total) filter (where request.status = 'released'), 0)
  from public.purchase_requests request
  join public.purchase_request_items item on item.request_id = request.id
  where request.project_fund_id = p_project_fund_id
    and request.status in ('waiting_finance', 'waiting_gm', 'returned', 'released')
    and request.id is distinct from p_except
  group by item.item_key;
$$;

-- One calculation for every screen.
create or replace function private.purchase_project_totals(
  p_organization_id uuid, p_project_fund_id uuid default null, p_except uuid default null
)
returns table (
  project_fund_id uuid, production_job_id uuid, project_name text, client_name text, quotation_no text,
  spending_limit numeric, purchases_spent numeric, labor_spent numeric, other_spent numeric,
  pending numeric, spent numeric, remaining numeric, is_completed boolean, not_final boolean,
  may_be_incomplete boolean, budget_status text, block_reason text
)
language sql stable security definer set search_path = public, private as $$
  with jobs as (
    select job.*, (job.status::text in ('completed', 'delivered') or job.completed_at is not null
      or job.delivered_at is not null) as finished
    from public.production_jobs job
    where job.organization_id = p_organization_id
      and job.production_added_at is not null
      and job.production_archived_at is null
  ), base as (
    select fund.id as fund_id, job.id as job_id, fund.project_name, fund.client_name, fund.quotation_id,
      fund.status as fund_status, job.finished, coalesce(job.created_at, fund.created_at) as started_at
    from public.project_funds fund
    left join lateral (
      select jobs.id, jobs.finished, jobs.created_at from jobs
      where jobs.quotation_id = fund.quotation_id or jobs.id = fund.production_job_id
      order by jobs.finished, jobs.production_added_at desc, jobs.id
      limit 1
    ) job on true
    where fund.organization_id = p_organization_id
      and (p_project_fund_id is null or fund.id = p_project_fund_id)
    union all
    select null, jobs.id, coalesce(nullif(btrim(quotation.project_name), ''), quotation.quotation_no, jobs.job_no::text, 'Project'),
      quotation.client_name, jobs.quotation_id, null, jobs.finished, jobs.created_at
    from jobs
    left join public.quotations quotation on quotation.id = jobs.quotation_id
    where p_project_fund_id is null
      and not exists (
        select 1 from public.project_funds fund
        where fund.organization_id = p_organization_id
          and (fund.quotation_id = jobs.quotation_id or fund.production_job_id = jobs.id)
      )
  ), money as (
    select base.*, quotation.quotation_no as quote_no, quotation.status::text as quote_status,
      coalesce(cost.total, 0) as cost_limit,
      coalesce(cash.purchases, 0) as purchases, coalesce(cash.other, 0) as other,
      coalesce(cash.pending, 0) + coalesce(request.pending, 0) as waiting,
      coalesce(cash.pending_returns, 0) as waiting_returns,
      coalesce(labor.paid, 0) as labor, coalesce(labor.unpaid, 0) as labor_unpaid
    from base
    left join public.quotations quotation on quotation.id = base.quotation_id
    left join lateral (
      select round(sum(case when line.calculation_type = 'fixed_amount' then round(line.unit_cost, 2)
        else round(line.quantity * line.unit_cost, 2) end), 2) as total
      from public.price_quotation_product_costings costing
      join public.price_quotation_costing_lines line on line.product_costing_id = costing.id
      where costing.organization_id = p_organization_id and costing.quotation_id = base.quotation_id
    ) cost on true
    left join lateral (
      select
        coalesce(sum(entry.amount) filter (where entry.status = 'approved' and entry.transaction_kind = 'project_cash_out' and entry.source_purchase_request_id is not null), 0)
          - coalesce(sum(entry.amount) filter (where entry.status = 'approved' and entry.transaction_kind = 'project_cash_out_return'), 0) as purchases,
        sum(entry.amount) filter (where entry.status = 'approved' and entry.transaction_kind = 'project_cash_out' and entry.source_purchase_request_id is null) as other,
        -- A purchase waiting for the GM is counted from its request.
        sum(entry.amount) filter (where entry.status = 'pending' and entry.transaction_kind = 'project_cash_out' and entry.source_purchase_request_id is null) as pending,
        sum(entry.amount) filter (where entry.status = 'pending' and entry.transaction_kind = 'project_cash_out_return') as pending_returns
      from public.finance_revised_transactions entry
      where entry.project_fund_id = base.fund_id
    ) cash on true
    left join lateral (
      select sum(waiting.total_amount) as pending
      from public.purchase_requests waiting
      where waiting.project_fund_id = base.fund_id
        and waiting.status in ('waiting_finance', 'waiting_gm', 'returned')
        and waiting.id is distinct from p_except
    ) request on true
    left join lateral (
      select paid.amount as paid, greatest(coalesce(boxes.amount, 0) - paid.amount, 0) as unpaid
      from (
        -- Only labor paid from the Daily Fund. Labor paid from the project is already a Cash Out.
        select coalesce(sum(entry.amount), 0) as amount
        from public.production_cash_advance_requests advance
        join public.finance_revised_transactions entry on entry.source_production_cash_advance_id = advance.id
        where advance.production_job_id = base.job_id
          and entry.status = 'approved' and entry.transaction_kind = 'operating_cash_out'
      ) paid
      cross join (
        select sum(box.total_labor_cost) as amount
        from public.production_box_maker_boxes box where box.production_job_id = base.job_id
      ) boxes
    ) labor on true
  ), totals as (
    select money.*, round(purchases + labor + other, 2) as total_spent,
      round(cost_limit - purchases - labor - other - waiting, 2) as left_to_spend
    from money
  )
  select fund_id, job_id, totals.project_name, totals.client_name, quote_no,
    cost_limit, purchases, labor, other, waiting, total_spent, left_to_spend,
    coalesce(finished, false),
    coalesce(finished, false) and (waiting > 0 or waiting_returns > 0 or labor_unpaid > 0),
    started_at < private.purchase_requests_started_at(),
    case
      when cost_limit <= 0 then 'no_limit'
      when coalesce(finished, false) then case
        when total_spent > cost_limit then 'over_budget'
        when total_spent < cost_limit then 'under_budget'
        else 'on_budget' end
      when left_to_spend < 0 then 'over_limit'
      else 'within_limit'
    end,
    case
      when totals.quotation_id is null then 'This project has no quotation, so there is no costing to buy from.'
      when quote_status is distinct from 'approved' then 'The quotation is not approved or is being revised.'
      when fund_id is null then 'This project has no project fund yet.'
      when fund_status not in ('open', 'on_hold') then 'The project fund is closed.'
      when job_id is null then 'This project is not active in Production.'
      when finished then 'Production is finished. Return the project to active to buy more.'
      when cost_limit <= 0 then 'This quotation has no costing.'
    end
  from totals;
$$;

create or replace function private.purchase_log(p_request_id uuid, p_action text, p_note text default null, p_amount numeric default null)
returns void language sql security definer set search_path = public, private as $$
  insert into public.purchase_request_events (request_id, action, note, amount, actor_id)
  values (p_request_id, p_action, nullif(btrim(coalesce(p_note, '')), ''), p_amount, (select auth.uid()));
$$;

-- Locks the project first and the request second, the order approval uses.
create or replace function private.purchase_lock(p_request_id uuid)
returns public.purchase_requests language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
begin
  perform 1 from public.project_funds fund
  where fund.id = (select request.project_fund_id from public.purchase_requests request where request.id = p_request_id)
  for update;
  select * into v_request from public.purchase_requests where id = p_request_id for update;
  if not found or not private.can_view_purchases(v_request.organization_id) then
    raise exception 'Purchase request not found';
  end if;
  return v_request;
end;
$$;

create or replace function private.purchase_requests_json(p_organization_id uuid, p_project_fund_id uuid default null)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', request.id,
    'request_no', 'PR-' || lpad(request.request_number::text, 4, '0'),
    'project_fund_id', request.project_fund_id,
    'project_name', fund.project_name,
    'client_name', fund.client_name,
    'quotation_no', quotation.quotation_no,
    'supplier_name', request.supplier_name,
    'total_amount', request.total_amount,
    'status', case when request.status = 'released' and entry.receipt_storage_path is not null then 'completed' else request.status end,
    'created_by_name', coalesce(nullif(btrim(profile.full_name), ''), 'Team member'),
    'is_mine', request.created_by = (select auth.uid()),
    'created_at', request.created_at
  ) order by request.created_at desc, request.id), '[]'::jsonb)
  from public.purchase_requests request
  join public.project_funds fund on fund.id = request.project_fund_id
  left join public.quotations quotation on quotation.id = fund.quotation_id
  left join public.finance_revised_transactions entry on entry.id = request.finance_transaction_id
  left join public.profiles profile on profile.id = request.created_by
  where request.organization_id = p_organization_id
    and (p_project_fund_id is null or request.project_fund_id = p_project_fund_id);
$$;

create or replace function public.list_purchase_requests(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
begin
  if not private.can_view_purchases(p_organization_id) then
    raise exception 'Production or Finance access is required';
  end if;
  return private.purchase_requests_json(p_organization_id);
end;
$$;

create or replace function public.list_purchase_projects(p_organization_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
begin
  if not private.can_view_purchases(p_organization_id) then
    raise exception 'Production or Finance access is required';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(totals) order by totals.is_completed, totals.project_name, totals.quotation_no)
    from private.purchase_project_totals(p_organization_id) totals
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_purchase_project(p_organization_id uuid, p_project_fund_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_totals jsonb;
begin
  if not private.can_view_purchases(p_organization_id) then
    raise exception 'Production or Finance access is required';
  end if;
  select to_jsonb(totals) into v_totals
  from private.purchase_project_totals(p_organization_id, p_project_fund_id) totals;
  if v_totals is null then
    raise exception 'This project was not found';
  end if;

  return jsonb_build_object(
    'project', v_totals,
    'materials', coalesce((
      with used as (
        select * from private.purchase_item_usage(p_project_fund_id)
      ), costed as (
        select * from private.purchase_costing_items(p_project_fund_id)
      ), extra as (
        -- Bought items that are not in the costing now, named by their latest request.
        select distinct on (item.item_key) item.item_key, item.product_description, item.description, item.calculation_type
        from public.purchase_request_items item
        join public.purchase_requests request on request.id = item.request_id
        join used on used.item_key = item.item_key
        where request.project_fund_id = p_project_fund_id
          and not exists (select 1 from costed where costed.item_key = item.item_key)
        order by item.item_key, request.created_at desc
      ), listed as (
        select costed.item_key, costed.product_description, costed.description, costed.calculation_type, true as in_costing,
          costed.is_labor, costed.quantity, costed.unit_cost, costed.line_total, costed.item_position
        from costed
        union all
        select extra.item_key, extra.product_description, extra.description, extra.calculation_type, false, false, 0, 0, 0, null
        from extra
      ), counted as (
        select listed.*, notes.leftover_reason,
          case when listed.calculation_type = 'fixed_amount' then listed.line_total else listed.quantity end as costed_amount,
          coalesce(used.bought, 0) as bought, coalesce(used.pending, 0) as pending, coalesce(used.bought_cost, 0) as bought_cost
        from listed
        left join used on used.item_key = listed.item_key
        left join public.purchase_item_notes notes
          on notes.project_fund_id = p_project_fund_id and notes.item_key = listed.item_key
      )
      select jsonb_agg(jsonb_build_object(
        'item_key', counted.item_key, 'product_description', counted.product_description, 'description', counted.description,
        'calculation_type', calculation_type, 'in_costing', in_costing, 'is_labor', is_labor,
        'unit_cost', unit_cost, 'costed', costed_amount, 'costed_total', line_total,
        'bought', bought, 'pending', pending, 'bought_cost', bought_cost,
        'remaining', greatest(costed_amount - bought - pending, 0),
        'cost_difference', bought_cost - line_total,
        'leftover_reason', leftover_reason,
        'purchases', coalesce((
          select jsonb_agg(jsonb_build_object(
            'request_id', request.id, 'request_no', 'PR-' || lpad(request.request_number::text, 4, '0'),
            'supplier_name', request.supplier_name, 'status', request.status, 'quantity', item.quantity,
            'unit_price', item.unit_price, 'line_total', item.line_total, 'reason', item.reason,
            'created_by_name', coalesce(nullif(btrim(profile.full_name), ''), 'Team member'), 'created_at', request.created_at
          ) order by request.created_at desc)
          from public.purchase_request_items item
          join public.purchase_requests request on request.id = item.request_id
          left join public.profiles profile on profile.id = request.created_by
          where request.project_fund_id = p_project_fund_id and item.item_key = counted.item_key
            and request.status in ('waiting_finance', 'waiting_gm', 'returned', 'released')
        ), '[]'::jsonb),
        'status', case
          when is_labor then 'labor'
          when not in_costing then 'not_in_costing'
          when bought > costed_amount then 'over_quantity'
          when calculation_type <> 'fixed_amount' and bought_cost > round(bought * unit_cost, 2) then 'higher_price'
          when bought >= costed_amount then 'fully_bought'
          when bought > 0 then 'partly_bought'
          else 'not_bought'
        end
      ) order by counted.item_position nulls last, counted.description) from counted
    ), '[]'::jsonb),
    'requests', private.purchase_requests_json(p_organization_id, p_project_fund_id),
    'labor_payments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', entry.id, 'date', entry.transaction_date, 'amount', entry.amount,
        'box_maker_name', maker.name, 'reference', entry.reference_number
      ) order by entry.transaction_date desc, entry.created_at desc)
      from public.production_cash_advance_requests advance
      join public.finance_revised_transactions entry on entry.source_production_cash_advance_id = advance.id
      left join public.production_box_maker_assignments assignment on assignment.id = advance.assignment_id
      left join public.production_box_makers maker on maker.id = assignment.box_maker_id
      where advance.production_job_id = (v_totals ->> 'production_job_id')::uuid
        and entry.status = 'approved' and entry.transaction_kind = 'operating_cash_out'
    ), '[]'::jsonb),
    'can_request', private.has_production_operations(p_organization_id) and v_totals ->> 'block_reason' is null,
    'can_mark_leftover', private.has_production_operations(p_organization_id) and (v_totals ->> 'is_completed')::boolean,
    'can_mark_labor', private.finance_revised_is_accountant(p_organization_id)
  );
end;
$$;

create or replace function public.get_purchase_request(p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
  v_entry public.finance_revised_transactions%rowtype;
  v_mine boolean;
  v_production boolean;
  v_finance boolean;
begin
  select * into v_request from public.purchase_requests where id = p_request_id;
  if not found or not private.can_view_purchases(v_request.organization_id) then
    raise exception 'Purchase request not found';
  end if;
  select * into v_entry from public.finance_revised_transactions where id = v_request.finance_transaction_id;
  v_mine := v_request.created_by = (select auth.uid());
  v_production := private.has_production_operations(v_request.organization_id);
  v_finance := private.finance_revised_is_accountant(v_request.organization_id);

  return (
    select summary.value from jsonb_array_elements(
      private.purchase_requests_json(v_request.organization_id, v_request.project_fund_id)
    ) summary where summary.value ->> 'id' = v_request.id::text
  ) || jsonb_build_object(
    'note', v_request.note,
    'limit_reason', v_request.limit_reason,
    'version', v_request.version,
    'transaction_id', v_entry.id,
    'transaction_date', v_entry.transaction_date,
    'reference_number', v_entry.reference_number,
    'receipt_storage_path', v_entry.receipt_storage_path,
    'receipt_file_name', v_entry.receipt_file_name,
    'returned_amount', coalesce((
      select sum(entry.amount) from public.finance_revised_transactions entry
      where entry.source_purchase_request_id = v_request.id
        and entry.transaction_kind = 'project_cash_out_return' and entry.status = 'approved'), 0),
    'pending_return_amount', coalesce((
      select sum(entry.amount) from public.finance_revised_transactions entry
      where entry.source_purchase_request_id = v_request.id
        and entry.transaction_kind = 'project_cash_out_return' and entry.status = 'pending'), 0),
    'items', (
      select jsonb_agg(to_jsonb(item) - 'request_id' order by item.sort_order, item.id)
      from public.purchase_request_items item where item.request_id = v_request.id
    ),
    'events', (
      select jsonb_agg(jsonb_build_object(
        'id', event.id, 'action', event.action, 'note', event.note, 'amount', event.amount, 'created_at', event.created_at,
        'actor_name', coalesce(nullif(btrim(profile.full_name), ''), 'Team member')
      ) order by event.created_at, event.id)
      from public.purchase_request_events event
      left join public.profiles profile on profile.id = event.actor_id
      where event.request_id = v_request.id
    ),
    'project', (
      select to_jsonb(totals)
      from private.purchase_project_totals(v_request.organization_id, v_request.project_fund_id) totals
    ),
    -- Production does not see the project balance.
    'project_balance', case when private.finance_revised_can_operate(v_request.organization_id)
      then private.finance_revised_balance(v_request.organization_id, 'project', v_request.project_fund_id) end,
    'can_edit', v_mine and v_production and v_request.status in ('waiting_finance', 'returned'),
    'can_cash_out', v_finance and v_request.status = 'waiting_finance',
    'can_undo_cash_out', v_finance and v_request.status = 'waiting_gm' and v_entry.submitted_by = (select auth.uid()),
    'can_review', v_request.status = 'waiting_gm' and private.finance_revised_is_gm(v_request.organization_id),
    'can_reverse', v_request.status = 'released' and private.finance_revised_is_gm(v_request.organization_id),
    'can_add_receipt', v_request.status = 'released' and v_entry.receipt_storage_path is null
      and (v_finance or (v_mine and v_production)),
    'can_return_leftover', v_finance and v_request.status = 'released'
  );
end;
$$;

-- Creates a request, or saves an edit and sends it to Finance again.
create or replace function public.submit_purchase_request(
  p_organization_id uuid, p_project_fund_id uuid, p_supplier_name text, p_items jsonb,
  p_note text default null, p_limit_reason text default null,
  p_request_id uuid default null, p_version integer default null
)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare
  v_actor uuid := (select auth.uid());
  v_request public.purchase_requests%rowtype;
  v_project record;
  v_supplier text := nullif(btrim(coalesce(p_supplier_name, '')), '');
  v_limit_reason text := nullif(btrim(coalesce(p_limit_reason, '')), '');
  v_item record;
  v_costed record;
  v_used numeric;
  v_quantity numeric;
  v_price numeric;
  v_line numeric;
  v_amount numeric;
  v_total numeric := 0;
  v_rows jsonb := '[]'::jsonb;
  v_row jsonb;
  v_id uuid := p_request_id;
begin
  if v_actor is null or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  -- Requests for one project are handled one at a time, so two people cannot
  -- both take the same remaining quantity.
  perform 1 from public.project_funds fund
  where fund.id = p_project_fund_id and fund.organization_id = p_organization_id for update;
  if not found then
    raise exception 'This project was not found';
  end if;

  if p_request_id is not null then
    v_request := private.purchase_lock(p_request_id);
    if v_request.created_by <> v_actor then
      raise exception 'Only the person who made this request can edit it';
    end if;
    if v_request.status not in ('waiting_finance', 'returned') then
      raise exception 'This request was already cashed out or closed, so it can no longer be edited';
    end if;
    if v_request.version is distinct from p_version then
      raise exception 'This request changed after you opened it. Refresh the page and try again';
    end if;
    if v_request.project_fund_id <> p_project_fund_id then
      raise exception 'The project of a request cannot be changed. Cancel it and make a new one';
    end if;
  end if;

  select * into v_project
  from private.purchase_project_totals(p_organization_id, p_project_fund_id, p_request_id);
  if v_project.block_reason is not null then
    raise exception '%', v_project.block_reason;
  end if;
  if v_supplier is null or length(v_supplier) > 160 then
    raise exception 'Enter a supplier name of 160 characters or fewer';
  end if;
  if length(coalesce(p_note, '')) > 2000 or length(coalesce(v_limit_reason, '')) > 500 then
    raise exception 'The note or reason is too long';
  end if;
  if jsonb_typeof(coalesce(p_items, 'null'::jsonb)) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Select at least one item to buy';
  end if;

  for v_item in
    select entry.item_key, entry.description, entry.quantity, entry.unit_price,
      nullif(btrim(coalesce(entry.reason, '')), '') as reason, entry.position
    from rows from (jsonb_to_recordset(p_items)
      as (item_key text, description text, quantity numeric, unit_price numeric, reason text)) with ordinality
      as entry(item_key, description, quantity, unit_price, reason, position)
  loop
    if v_item.quantity is null or v_item.unit_price is null
      or not v_item.quantity between 0.001 and 99999999 or not v_item.unit_price between 0 and 99999999 then
      raise exception 'Every item needs a quantity above zero and a valid price';
    end if;
    if length(coalesce(v_item.reason, '')) > 500 then
      raise exception 'A reason must be 500 characters or fewer';
    end if;
    v_quantity := round(v_item.quantity, 3);
    v_price := round(v_item.unit_price, 2);

    if v_item.item_key is not null then
      select * into v_costed from private.purchase_costing_items(p_project_fund_id) costing
      where costing.item_key = v_item.item_key;
      if not found then
        raise exception 'The costing changed after you opened this form. Refresh the page and choose the items again';
      end if;
      if v_costed.is_labor then
        raise exception '"%" is labor. Labor is paid through BM Payroll', v_costed.description;
      end if;
      if v_costed.calculation_type = 'fixed_amount' then v_quantity := 1; end if;
      v_line := round(v_quantity * v_price, 2);
      v_amount := case when v_costed.calculation_type = 'fixed_amount' then v_line else v_quantity end;
      select coalesce(sum(usage.bought + usage.pending), 0) into v_used
      from private.purchase_item_usage(p_project_fund_id, p_request_id) usage
      where usage.item_key = v_item.item_key;
      if v_used + v_amount > (case when v_costed.calculation_type = 'fixed_amount' then v_costed.line_total else v_costed.quantity end)
        and v_item.reason is null then
        raise exception 'Add a reason for buying more of "%" than the costing', v_costed.description;
      end if;
      v_row := jsonb_build_object(
        'item_key', v_costed.item_key, 'in_costing', true, 'product_description', v_costed.product_description,
        'description', left(v_costed.description, 500), 'calculation_type', v_costed.calculation_type,
        'costed_quantity', v_costed.quantity, 'costed_unit_cost', v_costed.unit_cost);
    else
      if nullif(btrim(coalesce(v_item.description, '')), '') is null or length(btrim(v_item.description)) > 500 then
        raise exception 'Every added item needs a name';
      end if;
      if private.purchase_is_labor_name(v_item.description) then
        raise exception 'Labor is paid through BM Payroll, so it cannot be added here';
      end if;
      if exists (
        select 1 from private.purchase_costing_items(p_project_fund_id) costing
        where private.purchase_text(costing.description) = private.purchase_text(v_item.description)
      ) then
        raise exception '"%" is in the costing. Choose it from the list instead', btrim(v_item.description);
      end if;
      if v_item.reason is null then
        raise exception 'Add a reason for "%", which is not in the costing', btrim(v_item.description);
      end if;
      v_line := round(v_quantity * v_price, 2);
      v_row := jsonb_build_object(
        'item_key', md5('extra|' || private.purchase_text(v_item.description)), 'in_costing', false,
        'product_description', null, 'description', btrim(v_item.description),
        'calculation_type', 'quantity_unit_cost', 'costed_quantity', 0, 'costed_unit_cost', 0);
    end if;
    if exists (select 1 from jsonb_array_elements(v_rows) added where added ->> 'item_key' = v_row ->> 'item_key') then
      raise exception 'Each item can be added only once';
    end if;
    v_total := v_total + v_line;
    v_rows := v_rows || jsonb_build_array(v_row || jsonb_build_object(
      'quantity', v_quantity, 'unit_price', v_price, 'line_total', v_line,
      'reason', v_item.reason, 'sort_order', v_item.position));
  end loop;

  if v_total <= 0 then
    raise exception 'The request total must be greater than zero';
  end if;
  if v_total > v_project.remaining then
    if v_limit_reason is null then
      raise exception 'This goes over the project spending limit. Add a reason for the GM';
    end if;
  else
    v_limit_reason := null;
  end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('purchase_request_number:' || p_organization_id::text));
    insert into public.purchase_requests (
      organization_id, request_number, project_fund_id, supplier_name, note, limit_reason, total_amount, created_by
    )
    select p_organization_id, coalesce(max(request.request_number), 0) + 1, p_project_fund_id, v_supplier,
      nullif(btrim(coalesce(p_note, '')), ''), v_limit_reason, v_total, v_actor
    from public.purchase_requests request where request.organization_id = p_organization_id
    returning id into v_id;
  else
    delete from public.purchase_request_items where request_id = v_id;
    update public.purchase_requests
    set supplier_name = v_supplier, note = nullif(btrim(coalesce(p_note, '')), ''), limit_reason = v_limit_reason,
        total_amount = v_total, status = 'waiting_finance', finance_transaction_id = null,
        version = version + 1, updated_at = now()
    where id = v_id;
  end if;

  insert into public.purchase_request_items (
    request_id, item_key, in_costing, product_description, description, calculation_type,
    costed_quantity, costed_unit_cost, quantity, unit_price, line_total, reason, sort_order
  )
  select v_id, item.item_key, item.in_costing, item.product_description, item.description, item.calculation_type,
    item.costed_quantity, item.costed_unit_cost, item.quantity, item.unit_price, item.line_total, item.reason, item.sort_order
  from jsonb_to_recordset(v_rows) as item(
    item_key text, in_costing boolean, product_description text, description text, calculation_type text,
    costed_quantity numeric, costed_unit_cost numeric, quantity numeric, unit_price numeric,
    line_total numeric, reason text, sort_order integer
  );
  perform private.purchase_log(v_id,
    case when p_request_id is null then 'submitted' when v_request.status = 'returned' then 'resubmitted' else 'edited' end,
    null, v_total);
  return v_id;
end;
$$;

create or replace function public.cancel_purchase_request(p_request_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
begin
  v_request := private.purchase_lock(p_request_id);
  if v_request.created_by is distinct from (select auth.uid())
    or not private.has_production_operations(v_request.organization_id) then
    raise exception 'Only the person who made this request can cancel it';
  end if;
  if v_request.status not in ('waiting_finance', 'returned') then
    raise exception 'This request was already cashed out or closed, so it can no longer be cancelled';
  end if;
  update public.purchase_requests set status = 'cancelled', version = version + 1, updated_at = now() where id = v_request.id;
  perform private.purchase_log(v_request.id, 'cancelled', left(p_note, 2000));
end;
$$;

create or replace function public.return_purchase_request(p_request_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
begin
  v_request := private.purchase_lock(p_request_id);
  if not private.finance_revised_is_accountant(v_request.organization_id) then
    raise exception 'Only Accounting & Finance can return a purchase request';
  end if;
  if v_request.status <> 'waiting_finance' then
    raise exception 'Only a request waiting for Finance can be returned';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null or length(p_note) > 2000 then
    raise exception 'Add a note of 2000 characters or fewer saying what to change';
  end if;
  update public.purchase_requests set status = 'returned', version = version + 1, updated_at = now() where id = v_request.id;
  perform private.purchase_log(v_request.id, 'returned_by_finance', p_note);
end;
$$;

-- The project and amount come from the request, never from the caller.
create or replace function public.cashout_purchase_request(
  p_request_id uuid, p_version integer, p_category_id uuid, p_reference_number text default null
)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
  v_category public.finance_categories%rowtype;
  v_fund_status text;
  v_quotation_status text;
  v_number text;
  v_id uuid;
begin
  v_request := private.purchase_lock(p_request_id);
  if not private.finance_revised_is_accountant(v_request.organization_id) then
    raise exception 'Only Accounting & Finance can cash out a purchase request';
  end if;
  if v_request.status <> 'waiting_finance' then
    raise exception 'Only a request waiting for Finance can be cashed out';
  end if;
  if v_request.version is distinct from p_version then
    raise exception 'This request changed after you opened it. Refresh the page and try again';
  end if;
  select * into v_category from public.finance_categories category
  where category.id = p_category_id and category.organization_id = v_request.organization_id
    and category.direction = 'expense' and category.is_active for share;
  if not found then
    raise exception 'Choose an active Cash Out category';
  end if;
  select fund.status, quotation.status::text into v_fund_status, v_quotation_status
  from public.project_funds fund left join public.quotations quotation on quotation.id = fund.quotation_id
  where fund.id = v_request.project_fund_id;
  if v_fund_status not in ('open', 'on_hold') then
    raise exception 'The project fund is closed';
  end if;
  if v_quotation_status is distinct from 'approved' then
    raise exception 'The quotation is being revised. Cash out can continue after it is approved again';
  end if;
  if private.finance_revised_balance(v_request.organization_id, 'project', v_request.project_fund_id) < v_request.total_amount then
    raise exception 'Project balance is not enough. Request Working Funds for this project first';
  end if;

  v_number := 'PR-' || lpad(v_request.request_number::text, 4, '0');
  insert into public.finance_revised_transactions (
    organization_id, transaction_kind, project_fund_id, category_id, category, amount, transaction_date,
    reference_number, note, submitted_by, source_purchase_request_id
  ) values (
    v_request.organization_id, 'project_cash_out', v_request.project_fund_id, v_category.id, v_category.name,
    v_request.total_amount, private.finance_revised_business_date(),
    coalesce(nullif(btrim(left(coalesce(p_reference_number, ''), 160)), ''), v_number),
    'Purchase request ' || v_number || ' · ' || v_request.supplier_name,
    (select auth.uid()), v_request.id
  ) returning id into v_id;
  update public.purchase_requests
  set status = 'waiting_gm', finance_transaction_id = v_id, version = version + 1, updated_at = now()
  where id = v_request.id;
  perform private.purchase_log(v_request.id, 'cashed_out', null, v_request.total_amount);
  return v_id;
end;
$$;

-- Money that came back from the supplier. The GM approves it like a Cash Out.
create or replace function public.return_purchase_leftover(p_request_id uuid, p_amount numeric, p_note text)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
  v_returned numeric;
  v_id uuid;
begin
  v_request := private.purchase_lock(p_request_id);
  if not private.finance_revised_is_accountant(v_request.organization_id) then
    raise exception 'Only Accounting & Finance can record returned money';
  end if;
  if v_request.status <> 'released' then
    raise exception 'Money can only be returned for a released purchase';
  end if;
  if p_amount is null or round(p_amount, 2) <= 0 then
    raise exception 'The returned amount must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null or length(p_note) > 2000 then
    raise exception 'Add a note about the returned money';
  end if;
  select coalesce(sum(entry.amount), 0) into v_returned
  from public.finance_revised_transactions entry
  where entry.source_purchase_request_id = v_request.id
    and entry.transaction_kind = 'project_cash_out_return' and entry.status in ('pending', 'approved');
  if v_returned + round(p_amount, 2) > v_request.total_amount then
    raise exception 'The returned amount cannot be more than what was released';
  end if;
  insert into public.finance_revised_transactions (
    organization_id, transaction_kind, project_fund_id, category, amount, transaction_date,
    reference_number, note, submitted_by, source_purchase_request_id
  ) values (
    v_request.organization_id, 'project_cash_out_return', v_request.project_fund_id, 'Returned purchase money',
    round(p_amount, 2), private.finance_revised_business_date(),
    'PR-' || lpad(v_request.request_number::text, 4, '0'), btrim(p_note), (select auth.uid()), v_request.id
  ) returning id into v_id;
  perform private.purchase_log(v_request.id, 'leftover_submitted', p_note, round(p_amount, 2));
  return v_id;
end;
$$;

create or replace function public.add_purchase_request_receipt(
  p_request_id uuid, p_receipt_storage_path text, p_receipt_file_name text,
  p_receipt_content_type text, p_receipt_file_size bigint
)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  v_request public.purchase_requests%rowtype;
begin
  v_request := private.purchase_lock(p_request_id);
  if not (
    private.finance_revised_is_accountant(v_request.organization_id)
    or (v_request.created_by is not distinct from (select auth.uid())
      and private.has_production_operations(v_request.organization_id))
  ) then
    raise exception 'Only the person who made this request or Accounting & Finance can add the receipt';
  end if;
  if v_request.status <> 'released' then
    raise exception 'The receipt can be added after the GM approves the release';
  end if;
  perform private.finance_revised_validate_receipt(
    v_request.organization_id, p_receipt_storage_path, p_receipt_file_name, p_receipt_content_type, p_receipt_file_size
  );
  if exists (
    select 1 from public.finance_revised_transactions other where other.receipt_storage_path = p_receipt_storage_path
  ) then
    raise exception 'This receipt is already attached to another entry';
  end if;
  update public.finance_revised_transactions
  set receipt_storage_path = p_receipt_storage_path, receipt_file_name = btrim(p_receipt_file_name),
      receipt_content_type = p_receipt_content_type, receipt_file_size = p_receipt_file_size, updated_at = now()
  where id = v_request.finance_transaction_id and receipt_storage_path is null;
  if not found then
    raise exception 'This request already has a receipt';
  end if;
end;
$$;

create or replace function public.set_purchase_item_note(
  p_project_fund_id uuid, p_item_key text, p_is_labor boolean default null, p_leftover_reason text default null
)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  v_organization_id uuid;
begin
  select fund.organization_id into v_organization_id from public.project_funds fund where fund.id = p_project_fund_id;
  if v_organization_id is null or not exists (
    select 1 from private.purchase_costing_items(p_project_fund_id) costing where costing.item_key = p_item_key
  ) then
    raise exception 'This item is no longer in the costing. Refresh the page';
  end if;
  if (p_is_labor is null) = (p_leftover_reason is null) then
    raise exception 'Choose what to change for this item';
  end if;
  if p_is_labor is not null then
    if not private.finance_revised_is_accountant(v_organization_id) then
      raise exception 'Only Accounting & Finance can change which items are labor';
    end if;
  else
    if not private.has_production_operations(v_organization_id) then
      raise exception 'Production Operations permission is required';
    end if;
    if p_leftover_reason not in ('not_needed', 'existing_stock', 'not_recorded') then
      raise exception 'Choose why the item was not fully bought';
    end if;
    if not (select totals.is_completed from private.purchase_project_totals(v_organization_id, p_project_fund_id) totals) then
      raise exception 'Leftover items can be marked after Production is finished';
    end if;
  end if;
  insert into public.purchase_item_notes as notes (project_fund_id, item_key, is_labor, leftover_reason, updated_by)
  values (p_project_fund_id, p_item_key, p_is_labor, p_leftover_reason, (select auth.uid()))
  on conflict (project_fund_id, item_key) do update
  set is_labor = coalesce(excluded.is_labor, notes.is_labor),
      leftover_reason = coalesce(excluded.leftover_reason, notes.leftover_reason),
      updated_by = excluded.updated_by, updated_at = now();
end;
$$;

create or replace function public.purchase_request_counts(p_organization_id uuid)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object(
    'production', case when private.has_production_operations(p_organization_id) then (
      select count(*) from public.purchase_requests request
      left join public.finance_revised_transactions entry on entry.id = request.finance_transaction_id
      where request.organization_id = p_organization_id and request.created_by = (select auth.uid())
        and (request.status = 'returned' or (request.status = 'released' and entry.receipt_storage_path is null))
    ) else 0 end,
    'finance', case when private.finance_revised_is_accountant(p_organization_id) then (
      select count(*) from public.purchase_requests request
      where request.organization_id = p_organization_id and request.status = 'waiting_finance'
    ) else 0 end
  );
$$;

-- Keeps a request in step with its Finance entry, however that entry changes.
create or replace function private.sync_purchase_request()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare
  v_status text;
  v_action text;
  v_note text := new.decision_note;
begin
  if tg_op = 'INSERT' then
    -- A direct project Cash Out also counts toward the limit.
    if new.transaction_kind = 'project_cash_out' and new.status = 'pending'
      and new.source_purchase_request_id is null and new.source_production_cash_advance_id is null
      and nullif(btrim(coalesce(new.note, '')), '') is null
      and exists (
        select 1 from private.purchase_project_totals(new.organization_id, new.project_fund_id) totals
        where totals.spending_limit > 0 and new.amount > totals.remaining
      ) then
      raise exception 'This goes over the project spending limit. Add a note with the reason for the GM';
    end if;
    return new;
  end if;

  if new.source_purchase_request_id is null or new.status = old.status then
    if new.source_purchase_request_id is not null and old.receipt_storage_path is null
      and new.receipt_storage_path is not null and new.transaction_kind = 'project_cash_out' then
      perform private.purchase_log(new.source_purchase_request_id, 'receipt_added');
    end if;
    return new;
  end if;

  if new.transaction_kind = 'project_cash_out_return' then
    perform private.purchase_log(new.source_purchase_request_id,
      case new.status when 'approved' then 'leftover_approved' when 'voided' then 'leftover_reversed'
        else case when new.cancelled_at is not null then 'leftover_cancelled' else 'leftover_rejected' end end,
      v_note, new.amount);
    return new;
  end if;

  if new.status = 'approved' then
    v_status := 'released'; v_action := 'approved';
  elsif new.status = 'revision_requested' then
    -- Changes are made by Production, so this entry closes and a new Cash Out follows.
    v_status := 'returned'; v_action := 'returned_by_gm';
    new.status := 'rejected';
  elsif new.status = 'rejected' and new.cancelled_at is not null then
    v_status := 'waiting_finance'; v_action := 'cash_out_cancelled'; v_note := null;
  elsif new.status = 'rejected' then
    v_status := 'rejected'; v_action := 'rejected';
  elsif new.status = 'voided' then
    if exists (
      select 1 from public.finance_revised_transactions entry
      where entry.source_purchase_request_id = new.source_purchase_request_id
        and entry.transaction_kind = 'project_cash_out_return' and entry.status in ('pending', 'approved')
    ) then
      raise exception 'Reverse or reject the returned money of this purchase first';
    end if;
    v_status := 'reversed'; v_action := 'reversed';
  else
    return new;
  end if;

  update public.purchase_requests
  set status = v_status, version = version + 1, updated_at = now(),
      finance_transaction_id = case when v_status in ('waiting_finance', 'returned') then null else new.id end
  where id = new.source_purchase_request_id;
  perform private.purchase_log(new.source_purchase_request_id, v_action, v_note, new.amount);
  return new;
end;
$$;

drop trigger if exists finance_revised_transactions_purchase_sync on public.finance_revised_transactions;
create trigger finance_revised_transactions_purchase_sync
before insert or update on public.finance_revised_transactions
for each row execute function private.sync_purchase_request();

-- Same function as before, plus approval of returned purchase money. It posts
-- as a negative Cash Out, so it never counts as a client payment.
create or replace function private.post_finance_revised_transaction_pool_v2(
  p_transaction_id uuid,
  p_actor uuid,
  p_decision_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_transaction public.finance_revised_transactions%rowtype;
  v_daily_balance numeric;
begin
  select *
  into v_transaction
  from public.finance_revised_transactions
  where id = p_transaction_id
  for update;

  if not found then
    raise exception 'Finance transaction not found';
  end if;
  if v_transaction.status <> 'pending' then
    raise exception 'Only pending revised Finance transactions can be posted';
  end if;
  if p_actor is null then
    raise exception 'A signed-in GM is required to post this transaction';
  end if;

  perform pg_advisory_xact_lock(hashtext(v_transaction.organization_id::text));
  v_daily_balance := private.finance_revised_balance(v_transaction.organization_id, 'daily');

  if v_transaction.transaction_kind = 'operating_cash_out'
    and v_transaction.daily_fund_request_id is not null then
    return private.post_finance_revised_transaction(
      p_transaction_id,
      p_actor,
      p_decision_note
    );
  elsif v_transaction.transaction_kind = 'operating_cash_out' then
    if v_transaction.project_fund_id is not null or v_transaction.daily_fund_request_id is not null then
      raise exception 'Non-project Cash Out must use the shared Daily Fund pool';
    end if;
    if v_daily_balance < v_transaction.amount then
      raise exception 'Daily Fund balance is not enough for this non-project Cash Out';
    end if;

    perform private.finance_revised_add_entry(
      v_transaction.organization_id,
      v_transaction.id,
      'daily',
      null,
      'operating_cash_out',
      'out',
      v_transaction.amount,
      v_transaction.transaction_date,
      v_transaction.note,
      v_transaction.submitted_by
    );
  elsif v_transaction.transaction_kind = 'daily_fund_return'
    and v_transaction.daily_fund_request_id is not null then
    return private.post_finance_revised_transaction(
      p_transaction_id,
      p_actor,
      p_decision_note
    );
  elsif v_transaction.transaction_kind = 'daily_fund_return' then
    if v_transaction.project_fund_id is not null or v_transaction.daily_fund_request_id is not null then
      raise exception 'Daily Fund return must use the shared Daily Fund pool';
    end if;
    if v_daily_balance < v_transaction.amount then
      raise exception 'Daily Fund return cannot exceed the available pool balance';
    end if;

    perform private.finance_revised_add_entry(
      v_transaction.organization_id,
      v_transaction.id,
      'daily',
      null,
      'daily_fund_return',
      'out',
      v_transaction.amount,
      v_transaction.transaction_date,
      v_transaction.note,
      v_transaction.submitted_by
    );
    perform private.finance_revised_add_entry(
      v_transaction.organization_id,
      v_transaction.id,
      'working',
      null,
      'daily_fund_return',
      'in',
      v_transaction.amount,
      v_transaction.transaction_date,
      v_transaction.note,
      v_transaction.submitted_by
    );
  elsif v_transaction.transaction_kind = 'project_cash_out_return' then
    if not exists (
      select 1 from public.purchase_requests request
      where request.id = v_transaction.source_purchase_request_id and request.status = 'released'
    ) then
      raise exception 'The purchase this money came from is no longer released';
    end if;
    perform private.finance_revised_add_entry(
      v_transaction.organization_id,
      v_transaction.id,
      'project',
      v_transaction.project_fund_id,
      'project_cash_out',
      'in',
      v_transaction.amount,
      v_transaction.transaction_date,
      v_transaction.note,
      v_transaction.submitted_by
    );
  else
    return private.post_finance_revised_transaction(
      p_transaction_id,
      p_actor,
      p_decision_note
    );
  end if;

  update public.finance_revised_transactions
  set status = 'approved',
      approved_by = p_actor,
      approved_at = now(),
      decision_note = nullif(btrim(coalesce(p_decision_note, '')), ''),
      updated_at = now()
  where id = v_transaction.id;

  return v_transaction.id;
end;
$$;

-- The person who made the request uploads its receipt.
drop policy if exists "finance receipts: purchase request upload" on storage.objects;
create policy "finance receipts: purchase request upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'finance-receipts'
  and name ~* '^[0-9a-f-]{36}/revised-transactions/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'
  and private.has_production_operations(
    case when split_part(name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      then split_part(name, '/', 1)::uuid end
  )
);

create or replace function private.can_read_purchase_receipt(p_path text)
returns boolean language sql stable security definer set search_path = public, private as $$
  select exists (
    select 1 from public.finance_revised_transactions entry
    where entry.receipt_storage_path = p_path
      and entry.source_purchase_request_id is not null
      and private.can_view_purchases(entry.organization_id)
  );
$$;
drop policy if exists "finance receipts: purchase request read" on storage.objects;
create policy "finance receipts: purchase request read"
on storage.objects for select to authenticated
using (bucket_id = 'finance-receipts' and private.can_read_purchase_receipt(name));

do $do$
declare
  v_function record;
begin
  for v_function in
    select procedure.oid::regprocedure::text as signature, space.nspname as schema_name, procedure.proname as name
    from pg_proc procedure join pg_namespace space on space.oid = procedure.pronamespace
    where (space.nspname = 'private' and procedure.proname in (
        'can_view_purchases', 'purchase_text', 'purchase_is_labor_name', 'purchase_costing_items', 'purchase_item_usage',
        'purchase_project_totals', 'purchase_log', 'purchase_lock', 'purchase_requests_json', 'sync_purchase_request',
        'can_read_purchase_receipt'))
      or (space.nspname = 'public' and procedure.proname in (
        'list_purchase_requests', 'list_purchase_projects', 'get_purchase_project', 'get_purchase_request',
        'submit_purchase_request', 'cancel_purchase_request', 'return_purchase_request', 'cashout_purchase_request',
        'return_purchase_leftover', 'add_purchase_request_receipt', 'set_purchase_item_note', 'purchase_request_counts'))
  loop
    execute 'revoke all on function ' || v_function.signature || ' from public, anon, authenticated';
    if v_function.schema_name = 'public' or v_function.name = 'can_read_purchase_receipt' then
      execute 'grant execute on function ' || v_function.signature || ' to authenticated';
    end if;
  end loop;
end
$do$;

notify pgrst, 'reload schema';

commit;
