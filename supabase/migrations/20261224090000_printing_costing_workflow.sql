-- HP LATEX 700W: costing, GM pricing, revisions and cancellation for Print Requests.
-- * Prices live in tables no client role can read. Every read goes through
--   get_printing_costing, which returns only what the caller's role may see:
--   direct costs for the Lead & Costing Coordinator, final prices for the
--   requestor and HP Operator, and the markup breakdown for the GM only.
-- * printing_job_requests carries only the costing stage, the approved final
--   total and the revision number, so lists and realtime need no price access.
-- * Job Orders approved before this migration keep costing_status = null
--   ("No costing") and are not sent to costing unless they are revised.

begin;

alter table public.printing_job_requests
  add column if not exists costing_status text,
  add column if not exists final_total numeric(16,2),
  add column if not exists price_revision integer,
  add column if not exists cancel_reason text;

alter table public.printing_job_requests
  drop constraint if exists printing_job_requests_costing_status_check;
alter table public.printing_job_requests
  add constraint printing_job_requests_costing_status_check
  check (costing_status is null or costing_status in ('for_costing', 'pending_gm', 'returned', 'approved'));

create index if not exists printing_job_requests_costing_status_idx
  on public.printing_job_requests (organization_id, costing_status)
  where costing_status is not null;

create table if not exists public.printing_costings (
  request_id uuid primary key references public.printing_job_requests(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lines jsonb not null default '[]'::jsonb check (jsonb_typeof(lines) = 'array'),
  -- null until the GM first decides; the Settings defaults apply until then.
  markups jsonb check (markups is null or jsonb_typeof(markups) = 'array'),
  vat_enabled boolean not null default true,
  vat_rate numeric(7,4),
  gm_note text,
  version integer not null default 1,
  submitted_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists printing_costings_org_idx on public.printing_costings (organization_id);

create table if not exists public.printing_markup_defaults (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  label text not null check (length(btrim(label)) between 1 and 80),
  calculation_type text not null check (calculation_type in ('percentage', 'fixed_amount')),
  value numeric(14,4) not null check (value >= 0),
  sort_order integer not null default 0,
  updated_at timestamptz not null default now()
);
create unique index if not exists printing_markup_defaults_label_idx
  on public.printing_markup_defaults (organization_id, lower(btrim(label)));

create table if not exists public.printing_job_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.printing_job_requests(id) on delete cascade,
  version_type text not null check (version_type in ('request', 'price_approved', 'price_returned')),
  price_revision integer,
  snapshot jsonb not null,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists printing_job_versions_request_idx
  on public.printing_job_versions (request_id, created_at desc);

alter table public.printing_costings enable row level security;
alter table public.printing_markup_defaults enable row level security;
alter table public.printing_job_versions enable row level security;
revoke all on public.printing_costings, public.printing_markup_defaults, public.printing_job_versions
from public, anon, authenticated;

-- Roles ---------------------------------------------------------------------

create or replace function private.printing_is_gm(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_text_role(p_organization_id, array['super_admin', 'owner', 'admin']);
$$;

create or replace function private.printing_is_coster(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_text_role(p_organization_id, array['lead_coordinator']);
$$;

-- Requestors see their own requests. The HP Operator and GM see everything that
-- was submitted. The coordinator sees requests that were approved at least once
-- (a receipt number is only ever assigned on approval).
create or replace function private.printing_can_view_request(
  p_organization_id uuid,
  p_requested_by uuid,
  p_status text,
  p_receipt_no text
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select (
      p_requested_by = (select auth.uid())
      and private.printing_can_request(p_organization_id)
    )
    or (
      p_status <> 'draft'
      and (
        private.printing_is_reviewer(p_organization_id)
        or private.printing_is_gm(p_organization_id)
        or (p_receipt_no is not null and private.printing_is_coster(p_organization_id))
      )
    );
$$;

revoke all on function private.printing_is_gm(uuid) from public, anon, authenticated;
revoke all on function private.printing_is_coster(uuid) from public, anon, authenticated;
revoke all on function private.printing_can_view_request(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function private.printing_can_view_request(uuid, uuid, text, text) to authenticated;

drop policy if exists "printing requests: owner or HP Operator read" on public.printing_job_requests;
drop policy if exists "printing requests: participants read" on public.printing_job_requests;
create policy "printing requests: participants read"
on public.printing_job_requests for select to authenticated
using (private.printing_can_view_request(organization_id, requested_by, status, receipt_no));

drop policy if exists "printing events: request access read" on public.printing_job_request_events;
create policy "printing events: request access read"
on public.printing_job_request_events for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_events.organization_id
      and private.printing_can_view_request(
        request.organization_id, request.requested_by, request.status, request.receipt_no
      )
  )
);

drop policy if exists "printing attachments: request access read" on public.printing_job_request_attachments;
create policy "printing attachments: request access read"
on public.printing_job_request_attachments for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_attachments.organization_id
      and private.printing_can_view_request(
        request.organization_id, request.requested_by, request.status, request.receipt_no
      )
  )
);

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
      and private.printing_can_view_request(
        request.organization_id, request.requested_by, request.status, request.receipt_no
      )
  )
);

-- Computation ---------------------------------------------------------------

create or replace function private.normalize_printing_markups(p_markups jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public, private
as $$
declare
  v_item jsonb;
  v_label text;
  v_type text;
  v_value text;
  v_seen text[] := '{}';
  v_result jsonb := '[]'::jsonb;
begin
  if p_markups is null or jsonb_typeof(p_markups) <> 'array' then
    raise exception 'The markup list is invalid';
  end if;
  if jsonb_array_length(p_markups) > 30 then
    raise exception 'Use 30 markups or fewer';
  end if;
  for v_item in select item from jsonb_array_elements(p_markups) as entry(item) loop
    v_label := btrim(coalesce(v_item->>'label', ''));
    v_type := v_item->>'calculation_type';
    v_value := btrim(coalesce(v_item->>'value', ''));
    if length(v_label) not between 1 and 80 then
      raise exception 'Every markup needs a name of 80 characters or fewer';
    end if;
    if lower(v_label) = any (v_seen) then
      raise exception 'The markup name "%" is used more than once', v_label;
    end if;
    v_seen := v_seen || lower(v_label);
    if v_type is null or v_type not in ('percentage', 'fixed_amount') then
      raise exception 'Choose percentage or fixed amount for %', v_label;
    end if;
    if v_value !~ '^[0-9]{1,9}([.][0-9]{1,4})?$' then
      raise exception 'Enter a valid value of zero or more for %', v_label;
    end if;
    if v_type = 'percentage' and v_value::numeric > 1000 then
      raise exception '% cannot be more than 1000 percent', v_label;
    end if;
    v_result := v_result || jsonb_build_object(
      'label', v_label, 'calculation_type', v_type, 'value', v_value::numeric
    );
  end loop;
  return v_result;
end;
$$;

-- Percentages are based on the direct cost, as in the Price Quotation. The
-- markups are spread over the items by their share of the direct cost; rounding
-- the running total keeps the item prices adding up to the subtotal exactly.
create or replace function private.compute_printing_costing(
  p_lines jsonb,
  p_markups jsonb,
  p_vat_rate numeric
)
returns jsonb
language sql
immutable
set search_path = public, private
as $$
  with item as (
    select entry.ord, entry.line,
      (entry.line->>'quantity')::numeric as quantity,
      round((entry.line->>'quantity')::numeric * coalesce((entry.line->>'unit_cost')::numeric, 0), 2) as direct
    from jsonb_array_elements(p_lines) with ordinality as entry(line, ord)
  ),
  direct as (
    select coalesce(sum(item.direct), 0) as total from item
  ),
  markup as (
    select entry.ord, entry.markup,
      case when entry.markup->>'calculation_type' = 'fixed_amount'
        then round((entry.markup->>'value')::numeric, 2)
        else round(direct.total * (entry.markup->>'value')::numeric / 100, 2)
      end as amount
    from jsonb_array_elements(coalesce(p_markups, '[]'::jsonb)) with ordinality as entry(markup, ord)
    cross join direct
  ),
  totals as (
    select direct.total as direct_total,
      coalesce((select sum(markup.amount) from markup), 0) as markup_total,
      direct.total + coalesce((select sum(markup.amount) from markup), 0) as subtotal
    from direct
  ),
  running as (
    select item.*, sum(item.direct) over (order by item.ord) as direct_to_here
    from item
  ),
  priced as (
    select running.ord, running.line, running.quantity, running.direct,
      case when totals.direct_total = 0 then 0
        else round(running.direct_to_here * totals.subtotal / totals.direct_total, 2)
           - round((running.direct_to_here - running.direct) * totals.subtotal / totals.direct_total, 2)
      end as final_total
    from running cross join totals
  )
  select jsonb_build_object(
    'direct_total', totals.direct_total,
    'markup_total', totals.markup_total,
    'subtotal', totals.subtotal,
    'vat_rate', coalesce(p_vat_rate, 0),
    'vat_amount', round(totals.subtotal * coalesce(p_vat_rate, 0) / 100, 2),
    'total', totals.subtotal + round(totals.subtotal * coalesce(p_vat_rate, 0) / 100, 2),
    'markups', coalesce((
      select jsonb_agg(markup.markup || jsonb_build_object('amount', markup.amount) order by markup.ord)
      from markup
    ), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(
        priced.line || jsonb_build_object(
          'direct_total', priced.direct,
          'final_total', priced.final_total,
          'final_unit_price', round(priced.final_total / nullif(priced.quantity, 0), 4)
        ) order by priced.ord
      )
      from priced
    ), '[]'::jsonb)
  )
  from totals;
$$;

-- One line per filled product row. Costs carry over from the previous costing
-- when the description and unit are unchanged, so only changed items need work.
create or replace function private.build_printing_costing_lines(
  p_product_rows jsonb,
  p_previous jsonb
)
returns jsonb
language plpgsql
stable
set search_path = public, private
as $$
declare
  v_values jsonb;
  v_description text;
  v_unit text;
  v_quantity text;
  v_match bigint;
  v_cost jsonb;
  v_used bigint[] := '{}';
  v_lines jsonb := '[]'::jsonb;
begin
  for v_values in
    select entry.item->'values'
    from jsonb_array_elements(coalesce(p_product_rows, '[]'::jsonb)) with ordinality as entry(item, ord)
    where jsonb_typeof(entry.item->'values') = 'object'
    order by entry.ord
  loop
    v_description := btrim(coalesce(v_values->>'description', ''));
    v_quantity := btrim(coalesce(v_values->>'quantity', ''));
    v_unit := btrim(coalesce(v_values->>'unit', ''));
    if v_description = '' and v_quantity = '' then
      continue;
    end if;
    if v_quantity !~ '^[0-9]+([.][0-9]+)?$' or v_quantity::numeric <= 0 then
      raise exception 'Every item needs a quantity before it can be costed';
    end if;

    select previous.ord, previous.line->'unit_cost' into v_match, v_cost
    from jsonb_array_elements(coalesce(p_previous, '[]'::jsonb)) with ordinality as previous(line, ord)
    where lower(btrim(previous.line->>'description')) = lower(v_description)
      and coalesce(previous.line->>'unit', '') = v_unit
      and previous.ord <> all (v_used)
    order by previous.ord
    limit 1;
    if found then
      v_used := v_used || v_match;
    else
      v_cost := 'null'::jsonb;
    end if;

    v_lines := v_lines || jsonb_build_object(
      'description', v_description,
      'quantity', v_quantity::numeric,
      'unit', v_unit,
      'remarks', btrim(coalesce(v_values->>'remarks', '')),
      'unit_cost', coalesce(v_cost, 'null'::jsonb),
      'submitted_unit_cost', null
    );
  end loop;
  if jsonb_array_length(v_lines) = 0 then
    raise exception 'This Job Order has no items to cost';
  end if;
  return v_lines;
end;
$$;

create or replace function private.apply_printing_unit_costs(
  p_lines jsonb,
  p_costs jsonb,
  p_require_all boolean
)
returns jsonb
language plpgsql
immutable
set search_path = public, private
as $$
declare
  v_line jsonb;
  v_ord bigint;
  v_cost text;
  v_result jsonb := '[]'::jsonb;
begin
  if p_costs is null or jsonb_typeof(p_costs) <> 'array'
     or jsonb_array_length(p_costs) <> jsonb_array_length(p_lines) then
    raise exception 'The unit costs do not match the items. Reopen the costing and try again';
  end if;
  for v_line, v_ord in
    select entry.line, entry.ord
    from jsonb_array_elements(p_lines) with ordinality as entry(line, ord)
    order by entry.ord
  loop
    v_cost := nullif(btrim(coalesce(p_costs->>((v_ord - 1)::integer), '')), '');
    if v_cost is not null and v_cost !~ '^[0-9]{1,9}([.][0-9]{1,4})?$' then
      raise exception 'Enter a valid unit cost for item %', v_ord;
    end if;
    if p_require_all and (v_cost is null or v_cost::numeric <= 0) then
      raise exception 'Enter a unit cost above zero for item %', v_ord;
    end if;
    v_result := v_result || jsonb_set(v_line, '{unit_cost}', coalesce(to_jsonb(v_cost::numeric), 'null'::jsonb));
  end loop;
  return v_result;
end;
$$;

-- Same VAT source as the Price Quotation.
create or replace function private.printing_vat_rate(p_organization_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public, private
as $$
  select greatest(least(coalesce((
    select coalesce(
      (
        select nullif(entry.value->>'value', '')::numeric
        from jsonb_each(coalesce(settings.pricing_markup_defaults, '{}'::jsonb)) entry(key, value)
        where private.pricing_markup_purpose(entry.key, entry.value) = 'vat'
        limit 1
      ),
      settings.vat_rate
    )
    from public.business_settings settings
    where settings.organization_id = p_organization_id
  ), 12), 100), 0);
$$;

create or replace function private.printing_default_markups(p_organization_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, private
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object('label', markup.label, 'calculation_type', markup.calculation_type, 'value', markup.value)
    order by markup.sort_order, markup.label
  ), '[]'::jsonb)
  from public.printing_markup_defaults markup
  where markup.organization_id = p_organization_id;
$$;

create or replace function private.log_printing_event(
  p_request public.printing_job_requests,
  p_event_type text,
  p_to_status text,
  p_note text default null
)
returns void
language sql
security definer
set search_path = public, private
as $$
  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id, note
  ) values (
    p_request.organization_id, p_request.id, p_event_type, p_request.status, p_to_status,
    (select auth.uid()), p_note
  );
$$;

revoke all on function private.normalize_printing_markups(jsonb) from public, anon, authenticated;
revoke all on function private.compute_printing_costing(jsonb, jsonb, numeric) from public, anon, authenticated;
revoke all on function private.build_printing_costing_lines(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.apply_printing_unit_costs(jsonb, jsonb, boolean) from public, anon, authenticated;
revoke all on function private.printing_vat_rate(uuid) from public, anon, authenticated;
revoke all on function private.printing_default_markups(uuid) from public, anon, authenticated;
revoke all on function private.log_printing_event(public.printing_job_requests, text, text, text) from public, anon, authenticated;

-- HP Operator review: approval now opens the costing --------------------------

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
  v_operator_name text;
  v_operator_signature text;
  v_previous jsonb;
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

  if p_decision = 'approved' then
    select costing.lines into v_previous
    from public.printing_costings costing
    where costing.request_id = p_request_id
    for update;

    insert into public.printing_costings (request_id, organization_id, lines)
    values (
      p_request_id, v_request.organization_id,
      private.build_printing_costing_lines(v_request.product_rows, v_previous)
    )
    on conflict (request_id) do update
    set lines = excluded.lines,
        gm_note = null,
        submitted_by = null,
        submitted_at = null,
        version = public.printing_costings.version + 1,
        updated_at = now();
  end if;

  update public.printing_job_requests
  set status = p_decision,
      reviewed_by = v_actor,
      reviewed_at = now(),
      review_note = v_note,
      operated_by_name = case when p_decision = 'approved' then v_operator_name else null end,
      operated_by_signature_url = case when p_decision = 'approved' then v_operator_signature else null end,
      costing_status = case when p_decision = 'approved' then 'for_costing' else null end,
      final_total = null,
      updated_at = now()
  where id = p_request_id;

  perform private.log_printing_event(v_request, p_decision, p_decision, v_note);
end;
$$;

-- Revising a request after it was approved --------------------------------------

create or replace function public.request_printing_job_revision(
  p_request_id uuid,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_note is null or length(v_note) > 2000 then
    raise exception 'A revision note between 1 and 2000 characters is required';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_reviewer(v_request.organization_id)
     and not private.printing_is_gm(v_request.organization_id) then
    raise exception 'Only the HP Operator or General Manager can request a revision after approval';
  end if;
  if v_request.status <> 'approved' then
    raise exception 'Only an approved Job Order can be sent back for revision here';
  end if;

  insert into public.printing_job_versions (
    organization_id, request_id, version_type, price_revision, snapshot, note, created_by
  ) values (
    v_request.organization_id, p_request_id, 'request', v_request.price_revision,
    jsonb_build_object(
      'client_name', v_request.client_name,
      'company_name', v_request.company_name,
      'contact_number', v_request.contact_number,
      'delivery_address', v_request.delivery_address,
      'product_rows', v_request.product_rows,
      'notes', v_request.notes
    ),
    v_note, (select auth.uid())
  );

  update public.printing_job_requests
  set status = 'revision_requested',
      costing_status = null,
      final_total = null,
      review_note = v_note,
      updated_at = now()
  where id = p_request_id;
  perform private.log_printing_event(v_request, 'revision_after_approval', 'revision_requested', v_note);
end;
$$;

create or replace function public.cancel_printing_job_request(
  p_request_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_reason is null or length(v_reason) > 2000 then
    raise exception 'A reason between 1 and 2000 characters is required to cancel';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_gm(v_request.organization_id) then
    raise exception 'Only the General Manager can cancel an approved Job Order';
  end if;
  if v_request.costing_status = 'approved' then
    raise exception 'The price is already approved. Request a revision first, then cancel';
  end if;
  -- A receipt number means it was approved at least once.
  if v_request.receipt_no is null
     or v_request.status not in ('approved', 'revision_requested', 'pending_review')
     or (v_request.status = 'approved' and v_request.costing_status is null) then
    raise exception 'This Job Order cannot be cancelled here';
  end if;

  update public.printing_job_requests
  set status = 'cancelled',
      costing_status = null,
      final_total = null,
      cancel_reason = v_reason,
      cancelled_at = now(),
      updated_at = now()
  where id = p_request_id;
  perform private.log_printing_event(v_request, 'cancelled', 'cancelled', v_reason);
end;
$$;

-- Costing by the Lead & Costing Coordinator -------------------------------------

create or replace function public.save_printing_costing(
  p_request_id uuid,
  p_expected_version integer,
  p_unit_costs jsonb,
  p_submit boolean default false
)
returns integer
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_costing public.printing_costings%rowtype;
  v_lines jsonb;
  v_submit boolean := coalesce(p_submit, false);
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_coster(v_request.organization_id) then
    raise exception 'Only the Lead & Costing Coordinator can enter printing costs';
  end if;
  if v_request.status <> 'approved'
     or v_request.costing_status is null
     or v_request.costing_status not in ('for_costing', 'returned') then
    raise exception 'This Job Order is not waiting for costing';
  end if;
  select * into v_costing
  from public.printing_costings
  where request_id = p_request_id
  for update;
  if v_costing.version is distinct from p_expected_version then
    raise exception 'This costing was changed by someone else. Reopen it and try again';
  end if;

  v_lines := private.apply_printing_unit_costs(v_costing.lines, p_unit_costs, v_submit);
  if v_submit then
    if (private.compute_printing_costing(v_lines, '[]'::jsonb, 0)->>'direct_total')::numeric <= 0 then
      raise exception 'The total direct cost must be above zero';
    end if;
    select jsonb_agg(entry.line || jsonb_build_object('submitted_unit_cost', entry.line->'unit_cost') order by entry.ord)
    into v_lines
    from jsonb_array_elements(v_lines) with ordinality as entry(line, ord);
  end if;

  update public.printing_costings
  set lines = v_lines,
      version = version + 1,
      submitted_by = case when v_submit then (select auth.uid()) else submitted_by end,
      submitted_at = case when v_submit then now() else submitted_at end,
      updated_at = now()
  where request_id = p_request_id
  returning version into v_costing.version;

  if v_submit then
    update public.printing_job_requests
    set costing_status = 'pending_gm', updated_at = now()
    where id = p_request_id;
    perform private.log_printing_event(v_request, 'costing_submitted', 'approved');
  end if;
  return v_costing.version;
end;
$$;

-- GM decision on a submitted costing --------------------------------------------

create or replace function public.review_printing_costing(
  p_request_id uuid,
  p_expected_version integer,
  p_decision text,
  p_unit_costs jsonb,
  p_markups jsonb,
  p_vat_enabled boolean,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_costing public.printing_costings%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_lines jsonb;
  v_markups jsonb;
  v_rate numeric;
  v_result jsonb;
  v_revision integer;
begin
  if p_decision is null or p_decision not in ('approved', 'returned') then
    raise exception 'Use Approve or Request Revision for a print costing';
  end if;
  if length(v_note) > 2000 or (p_decision = 'returned' and v_note is null) then
    raise exception 'A revision note between 1 and 2000 characters is required';
  end if;
  if p_vat_enabled is null then
    raise exception 'Choose whether VAT is included';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_gm(v_request.organization_id) then
    raise exception 'Only the General Manager can review a print costing';
  end if;
  if v_request.costing_status is distinct from 'pending_gm' then
    raise exception 'This print costing is not awaiting GM approval';
  end if;
  select * into v_costing
  from public.printing_costings
  where request_id = p_request_id
  for update;
  if v_costing.version is distinct from p_expected_version then
    raise exception 'This costing was changed by someone else. Reopen it and try again';
  end if;

  v_lines := private.apply_printing_unit_costs(v_costing.lines, p_unit_costs, true);
  v_markups := private.normalize_printing_markups(p_markups);
  v_rate := case when p_vat_enabled then private.printing_vat_rate(v_request.organization_id) else 0 end;
  v_result := private.compute_printing_costing(v_lines, v_markups, v_rate);
  if (v_result->>'direct_total')::numeric <= 0 then
    raise exception 'The total direct cost must be above zero';
  end if;

  if p_decision = 'approved' then
    select count(*) into v_revision
    from public.printing_job_versions version
    where version.request_id = p_request_id
      and version.version_type = 'price_approved';
  end if;

  update public.printing_costings
  set lines = v_lines,
      markups = v_markups,
      vat_enabled = p_vat_enabled,
      vat_rate = v_rate,
      gm_note = case when p_decision = 'returned' then v_note else null end,
      decided_by = (select auth.uid()),
      decided_at = now(),
      version = version + 1,
      updated_at = now()
  where request_id = p_request_id;

  insert into public.printing_job_versions (
    organization_id, request_id, version_type, price_revision, snapshot, note, created_by
  ) values (
    v_request.organization_id, p_request_id,
    case when p_decision = 'approved' then 'price_approved' else 'price_returned' end,
    v_revision, v_result, v_note, (select auth.uid())
  );

  update public.printing_job_requests
  set costing_status = p_decision,
      final_total = case when p_decision = 'approved' then (v_result->>'total')::numeric else null end,
      price_revision = coalesce(v_revision, price_revision),
      updated_at = now()
  where id = p_request_id;

  -- The note may mention markups, so it is not copied to the shared history.
  perform private.log_printing_event(
    v_request,
    case when p_decision = 'approved' then 'costing_approved' else 'costing_returned' end,
    'approved'
  );
  return v_result;
end;
$$;

create or replace function public.reopen_printing_costing(
  p_request_id uuid,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_note is null or length(v_note) > 2000 then
    raise exception 'A revision note between 1 and 2000 characters is required';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_gm(v_request.organization_id) then
    raise exception 'Only the General Manager can revise an approved price';
  end if;
  if v_request.costing_status is distinct from 'approved' then
    raise exception 'Only an approved price can be sent back to costing here';
  end if;

  update public.printing_costings
  set gm_note = v_note, version = version + 1, updated_at = now()
  where request_id = p_request_id;
  update public.printing_job_requests
  set costing_status = 'returned', final_total = null, updated_at = now()
  where id = p_request_id;
  perform private.log_printing_event(v_request, 'costing_returned', 'approved');
end;
$$;

-- The only way to read prices ---------------------------------------------------

create or replace function public.get_printing_costing(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_costing public.printing_costings%rowtype;
  v_access text;
  v_approved boolean;
  v_markups jsonb;
  v_rate numeric;
  v_result jsonb;
  v_final jsonb;
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id;
  if not found or not private.printing_can_view_request(
    v_request.organization_id, v_request.requested_by, v_request.status, v_request.receipt_no
  ) then
    raise exception 'You do not have access to this Job Order';
  end if;

  v_access := case
    when private.printing_is_gm(v_request.organization_id) then 'gm'
    when private.printing_is_coster(v_request.organization_id) then 'coster'
    else 'viewer'
  end;
  select * into v_costing from public.printing_costings where request_id = p_request_id;
  if not found or v_request.status <> 'approved' or v_request.costing_status is null then
    return jsonb_build_object(
      'access', v_access, 'costing_status', null, 'final', null,
      'versions', case when v_access = 'gm' then private.printing_versions(p_request_id) end
    );
  end if;

  v_approved := v_request.costing_status = 'approved';
  v_markups := coalesce(v_costing.markups, private.printing_default_markups(v_request.organization_id));
  v_rate := case when v_approved then v_costing.vat_rate else private.printing_vat_rate(v_request.organization_id) end;
  v_result := private.compute_printing_costing(
    v_costing.lines, v_markups,
    case when v_costing.vat_enabled then v_rate else 0 end
  );

  if v_approved then
    v_final := jsonb_build_object(
      'subtotal', v_result->'subtotal',
      'vat_rate', v_result->'vat_rate',
      'vat_amount', v_result->'vat_amount',
      'total', v_result->'total',
      'price_revision', coalesce(v_request.price_revision, 0),
      'approved_at', v_costing.decided_at,
      'lines', (
        select jsonb_agg(jsonb_build_object(
          'description', entry.line->'description',
          'quantity', entry.line->'quantity',
          'unit', entry.line->'unit',
          'remarks', entry.line->'remarks',
          'final_unit_price', entry.line->'final_unit_price',
          'final_total', entry.line->'final_total'
        ) order by entry.ord)
        from jsonb_array_elements(v_result->'lines') with ordinality as entry(line, ord)
      )
    );
  end if;

  if v_access = 'viewer' then
    return jsonb_build_object(
      'access', v_access, 'costing_status', v_request.costing_status, 'final', v_final
    );
  end if;

  if v_access = 'coster' then
    return jsonb_build_object(
      'access', v_access,
      'costing_status', v_request.costing_status,
      'version', v_costing.version,
      'gm_note', v_costing.gm_note,
      'submitted_at', v_costing.submitted_at,
      'direct_total', v_result->'direct_total',
      'lines', (
        select jsonb_agg(jsonb_build_object(
          'description', entry.line->'description',
          'quantity', entry.line->'quantity',
          'unit', entry.line->'unit',
          'remarks', entry.line->'remarks',
          'unit_cost', entry.line->'unit_cost',
          'direct_total', entry.line->'direct_total'
        ) order by entry.ord)
        from jsonb_array_elements(v_result->'lines') with ordinality as entry(line, ord)
      ),
      'final', v_final
    );
  end if;

  return jsonb_build_object(
    'access', v_access,
    'costing_status', v_request.costing_status,
    'version', v_costing.version,
    'gm_note', v_costing.gm_note,
    'submitted_at', v_costing.submitted_at,
    'vat_enabled', v_costing.vat_enabled,
    'vat_setting', case when v_approved and v_costing.vat_enabled then v_costing.vat_rate
      else private.printing_vat_rate(v_request.organization_id) end,
    'breakdown', v_result,
    'final', v_final,
    'versions', private.printing_versions(p_request_id)
  );
end;
$$;

create or replace function private.printing_versions(p_request_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, private
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', version.id,
    'version_type', version.version_type,
    'price_revision', version.price_revision,
    'snapshot', version.snapshot,
    'note', version.note,
    'created_by_name', (
      select profile.full_name from public.profiles profile where profile.id = version.created_by
    ),
    'created_at', version.created_at
  ) order by version.created_at desc), '[]'::jsonb)
  from public.printing_job_versions version
  where version.request_id = p_request_id;
$$;
revoke all on function private.printing_versions(uuid) from public, anon, authenticated;

-- GM Settings: Printing Markups ---------------------------------------------------

create or replace function public.get_printing_markup_defaults(p_organization_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
begin
  if not private.printing_is_gm(p_organization_id) then
    raise exception 'Only the General Manager can view Printing Markups';
  end if;
  return private.printing_default_markups(p_organization_id);
end;
$$;

create or replace function public.save_printing_markup_defaults(
  p_organization_id uuid,
  p_markups jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_markups jsonb;
begin
  if not private.printing_is_gm(p_organization_id) then
    raise exception 'Only the General Manager can change Printing Markups';
  end if;
  v_markups := private.normalize_printing_markups(p_markups);
  -- Serialize saves for one organization so two edits cannot interleave.
  perform pg_advisory_xact_lock(hashtextextended('printing_markups:' || p_organization_id::text, 0));
  delete from public.printing_markup_defaults where organization_id = p_organization_id;
  insert into public.printing_markup_defaults (organization_id, label, calculation_type, value, sort_order)
  select p_organization_id, entry.item->>'label', entry.item->>'calculation_type',
    (entry.item->>'value')::numeric, entry.ord::integer
  from jsonb_array_elements(v_markups) with ordinality as entry(item, ord);
  return private.printing_default_markups(p_organization_id);
end;
$$;

-- Items waiting for the caller, for the sidebar badges.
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
    )
  )
  from public.printing_job_requests request
  where request.organization_id = p_organization_id
    and private.is_org_member(p_organization_id);
$$;

do $$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.review_printing_job_request(uuid, text, text)',
    'public.request_printing_job_revision(uuid, text)',
    'public.cancel_printing_job_request(uuid, text)',
    'public.save_printing_costing(uuid, integer, jsonb, boolean)',
    'public.review_printing_costing(uuid, integer, text, jsonb, jsonb, boolean, text)',
    'public.reopen_printing_costing(uuid, text)',
    'public.get_printing_costing(uuid)',
    'public.get_printing_markup_defaults(uuid)',
    'public.save_printing_markup_defaults(uuid, jsonb)',
    'public.printing_queue_counts(uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', v_signature);
    execute format('grant execute on function %s to authenticated', v_signature);
  end loop;
end;
$$;

-- Suppliers: the coordinator can add and edit, but not delete. This is separate
-- from supplier_list_can_manage because that also opens business_settings,
-- which holds the GM's quotation markups.
create or replace function private.supplier_list_can_edit(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.supplier_list_can_manage(p_organization_id)
    or private.has_text_role(p_organization_id, array['lead_coordinator']);
$$;
revoke all on function private.supplier_list_can_edit(uuid) from public, anon, authenticated;
grant execute on function private.supplier_list_can_edit(uuid) to authenticated;

drop policy if exists "suppliers: managers insert" on public.suppliers;
create policy "suppliers: managers insert"
on public.suppliers for insert to authenticated
with check (private.supplier_list_can_edit(organization_id));
drop policy if exists "suppliers: managers update" on public.suppliers;
create policy "suppliers: managers update"
on public.suppliers for update to authenticated
using (private.supplier_list_can_edit(organization_id))
with check (private.supplier_list_can_edit(organization_id));
drop policy if exists "supplier supplies: managers insert" on public.supplier_supplies;
create policy "supplier supplies: managers insert"
on public.supplier_supplies for insert to authenticated
with check (private.supplier_list_can_edit(organization_id));
drop policy if exists "supplier supplies: managers update" on public.supplier_supplies;
create policy "supplier supplies: managers update"
on public.supplier_supplies for update to authenticated
using (private.supplier_list_can_edit(organization_id))
with check (private.supplier_list_can_edit(organization_id));

create or replace function public.get_supplier_countries(p_organization_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
begin
  if not private.supplier_list_can_edit(p_organization_id) then
    raise exception 'You have view-only access to the Supplier''s List';
  end if;
  return coalesce((
    select to_jsonb(settings.supplier_countries)
    from public.business_settings settings
    where settings.organization_id = p_organization_id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.get_supplier_countries(uuid) from public, anon;
grant execute on function public.get_supplier_countries(uuid) to authenticated;

-- Printing Quotations are retired. Saved records and GM approval of quotations
-- that were already submitted keep working; new ones can no longer be made.
revoke execute on function public.save_lead_costing_printing_quotation(uuid, uuid, text, date, jsonb, text)
from public, anon, authenticated;
revoke execute on function public.submit_lead_costing_printing_quotation(uuid)
from public, anon, authenticated;

commit;
