-- Purchase Requests follow the price quotation: one row for each quoted product,
-- with its quantity and its cost for each piece, instead of one row for each
-- costing line. Box Maker labor is left out, because BM Payroll pays it.
--
-- No existing record is changed. Requests made from costing lines keep their
-- items, still count toward the spending limit, and are shown beside the product
-- as an amount requested earlier. The limit, cash out and approval are unchanged.

begin;

-- The quoted products. The key follows the product name, so earlier purchases
-- still match after a revision that keeps the name.
create or replace function private.purchase_products(p_project_fund_id uuid)
returns table (
  item_key text, description text, quantity numeric, unit_cost numeric, line_total numeric,
  item_position bigint, is_labor boolean, earlier_amount numeric, costing jsonb
)
language sql stable security definer set search_path = public, private as $$
  with lines as (
    -- The same names and order as purchase_costing_items, matched to their product.
    select costed.*, positions.quotation_item_id
    from private.purchase_costing_items(p_project_fund_id) costed
    join (
      select item.id as quotation_item_id,
        row_number() over (order by item.sort_order, item.id, line.sort_order, line.id) as pos
      from public.project_funds fund
      join public.price_quotation_product_costings costing
        on costing.quotation_id = fund.quotation_id and costing.organization_id = fund.organization_id
      join public.quotation_items item
        on item.id = costing.quotation_item_id and item.quotation_id = costing.quotation_id
      join public.price_quotation_costing_lines line
        on line.product_costing_id = costing.id and line.organization_id = fund.organization_id
      where fund.id = p_project_fund_id
    ) positions on positions.pos = costed.item_position
  ), costs as (
    select lines.quotation_item_id,
      coalesce(sum(lines.line_total) filter (where not lines.is_labor), 0) as total,
      bool_and(lines.is_labor) as only_labor,
      jsonb_agg(jsonb_build_object(
        'item_key', lines.item_key, 'description', lines.description, 'calculation_type', lines.calculation_type,
        'quantity', lines.quantity, 'unit_cost', lines.unit_cost, 'line_total', lines.line_total, 'is_labor', lines.is_labor
      ) order by lines.item_position) as detail
    from lines group by lines.quotation_item_id
  ), quoted as (
    select item.id, item.description, private.purchase_text(item.description) as name, round(item.quantity, 3) as quantity,
      row_number() over (order by item.sort_order, item.id) as pos,
      row_number() over (partition by private.purchase_text(item.description) order by item.sort_order, item.id) as copy
    from public.project_funds fund
    join public.quotation_items item on item.quotation_id = fund.quotation_id
    where fund.id = p_project_fund_id
  ), earlier as (
    select private.purchase_text(item.product_description) as name, sum(item.line_total) as amount
    from public.purchase_requests request
    join public.purchase_request_items item on item.request_id = request.id
    where request.project_fund_id = p_project_fund_id
      and request.status in ('waiting_finance', 'waiting_gm', 'returned', 'released')
      and item.in_costing and item.product_description is not null
    group by 1
  )
  select md5('product|' || quoted.name || '|' || quoted.copy), quoted.description, quoted.quantity,
    -- Rounded down, so buying every product at cost never goes over the limit by centavos.
    coalesce(trunc(costs.total / nullif(quoted.quantity, 0), 2), 0),
    coalesce(costs.total, 0), quoted.pos, coalesce(costs.only_labor, false),
    -- Two products with the same name share one amount, so it is shown once.
    case when quoted.copy = 1 then coalesce(earlier.amount, 0) else 0 end,
    coalesce(costs.detail, '[]'::jsonb)
  from quoted
  left join costs on costs.quotation_item_id = quoted.id
  left join earlier on earlier.name = quoted.name;
$$;
revoke all on function private.purchase_products(uuid) from public, anon, authenticated;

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
      ), products as (
        select * from private.purchase_products(p_project_fund_id)
      ), extra as (
        -- Items added by hand, products no longer in the quotation, and items from
        -- requests made before this list followed the quotation. Named by their latest request.
        select distinct on (item.item_key) item.item_key, item.product_description, item.description, item.calculation_type,
          item.in_costing and item.product_description is not null as is_earlier
        from public.purchase_request_items item
        join public.purchase_requests request on request.id = item.request_id
        join used on used.item_key = item.item_key
        where request.project_fund_id = p_project_fund_id
          and not exists (select 1 from products where products.item_key = item.item_key)
        order by item.item_key, request.created_at desc
      ), listed as (
        select products.item_key, null::text as product_description, products.description, 'quantity_unit_cost' as calculation_type,
          true as in_costing, products.is_labor, false as is_earlier, products.quantity, products.unit_cost, products.line_total,
          products.item_position, products.earlier_amount, products.costing
        from products
        union all
        select extra.item_key, extra.product_description, extra.description, extra.calculation_type,
          false, false, extra.is_earlier, 0, 0, 0, null, 0, '[]'::jsonb
        from extra
      ), counted as (
        select listed.*, notes.leftover_reason, listed.quantity as costed_amount,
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
        'earlier_amount', earlier_amount, 'costing', costing,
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
          when is_earlier then 'earlier_request'
          when not in_costing then 'not_in_costing'
          when bought > costed_amount then 'over_quantity'
          when calculation_type <> 'fixed_amount' and bought_cost > round(bought * unit_cost, 2) then 'higher_price'
          when bought >= costed_amount then 'fully_bought'
          when bought > 0 then 'partly_bought'
          when earlier_amount > 0 then 'earlier_request'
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
      -- What makes up each product's cost in the quotation now. Null for other items.
      select jsonb_agg(to_jsonb(item) - 'request_id' || jsonb_build_object('costing', product.costing)
        order by item.sort_order, item.id)
      from public.purchase_request_items item
      left join private.purchase_products(v_request.project_fund_id) product on product.item_key = item.item_key
      where item.request_id = v_request.id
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
      select * into v_costed from private.purchase_products(p_project_fund_id) product
      where product.item_key = v_item.item_key;
      if not found then
        raise exception 'The quotation changed after you opened this form. Refresh the page and choose the products again';
      end if;
      if v_costed.is_labor then
        raise exception '"%" is labor. Labor is paid through BM Payroll', v_costed.description;
      end if;
      v_line := round(v_quantity * v_price, 2);
      select coalesce(sum(usage.bought + usage.pending), 0) into v_used
      from private.purchase_item_usage(p_project_fund_id, p_request_id) usage
      where usage.item_key = v_item.item_key;
      if v_used + v_quantity > v_costed.quantity and v_item.reason is null then
        raise exception 'Add a reason for buying more of "%" than the quotation', v_costed.description;
      end if;
      -- A quotation product has no parent product, which tells it apart from
      -- the costing lines that earlier requests were made from.
      v_row := jsonb_build_object(
        'item_key', v_costed.item_key, 'in_costing', true, 'product_description', null,
        'description', left(v_costed.description, 500), 'calculation_type', 'quantity_unit_cost',
        'costed_quantity', v_costed.quantity, 'costed_unit_cost', v_costed.unit_cost);
    else
      if nullif(btrim(coalesce(v_item.description, '')), '') is null or length(btrim(v_item.description)) > 500 then
        raise exception 'Every added item needs a name';
      end if;
      if private.purchase_is_labor_name(v_item.description) then
        raise exception 'Labor is paid through BM Payroll, so it cannot be added here';
      end if;
      if exists (
        select 1 from private.purchase_products(p_project_fund_id) product
        where private.purchase_text(product.description) = private.purchase_text(v_item.description)
      ) then
        raise exception '"%" is in the quotation. Choose it from the list instead', btrim(v_item.description);
      end if;
      if v_item.reason is null then
        raise exception 'Add a reason for "%", which is not in the quotation', btrim(v_item.description);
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

create or replace function public.set_purchase_item_note(
  p_project_fund_id uuid, p_item_key text, p_is_labor boolean default null, p_leftover_reason text default null
)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  v_organization_id uuid;
begin
  select fund.organization_id into v_organization_id from public.project_funds fund where fund.id = p_project_fund_id;
  if (p_is_labor is null) = (p_leftover_reason is null) then
    raise exception 'Choose what to change for this item';
  end if;
  -- Labor is marked on a costing line, a leftover reason on a product.
  if v_organization_id is null or not (case when p_is_labor is not null
    then exists (select 1 from private.purchase_costing_items(p_project_fund_id) costing where costing.item_key = p_item_key)
    else exists (select 1 from private.purchase_products(p_project_fund_id) product where product.item_key = p_item_key) end) then
    raise exception 'This item is no longer in the quotation. Refresh the page';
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

notify pgrst, 'reload schema';

commit;
