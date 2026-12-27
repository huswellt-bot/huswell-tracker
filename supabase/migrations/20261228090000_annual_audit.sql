-- Annual Audit: the General Manager closes the year. Finance and Production
-- start the next year empty, and the closed year can still be opened, view only.
--
-- 1. Each record carries the audit that closed it. Empty means the open year.
-- 2. The app sends the header "x-annual-audit" to look at a closed year. The
--    same functions then answer for that year, with the same access checks.
-- 3. Closed records cannot be changed, and nothing is saved while looking back.
-- 4. No amount, status or date of an old record is changed by an audit. The
--    first audit also marks unfinished Production projects as completed.

create table if not exists public.annual_audits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  audit_year integer not null,
  next_year integer not null check (next_year = audit_year + 1),
  is_first boolean not null default false,
  summary jsonb not null,
  confirmed_by uuid references auth.users(id) on delete set null,
  confirmed_by_name text not null,
  confirmed_at timestamptz not null default now(),
  unique (organization_id, audit_year)
);
alter table public.annual_audits enable row level security;
-- Read and written only through the functions below.
revoke all on public.annual_audits from anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'finance_revised_transactions', 'finance_revised_ledger_entries',
    'finance_working_fund_requests', 'finance_daily_fund_requests', 'project_funds',
    'production_jobs', 'production_payment_forms', 'production_cash_advance_requests',
    'production_box_edit_requests', 'production_box_transfer_requests', 'purchase_requests',
    'commission_summaries', 'commission_summary_allocations', 'project_schedules', 'invoices'
  ] loop
    execute format('alter table public.%I add column annual_audit_id uuid references public.annual_audits(id) on delete restrict', v_table);
    execute format('create index %I on public.%I (organization_id, annual_audit_id)', v_table || '_annual_audit_idx', v_table);
  end loop;
end $$;

-- The closed year being looked at. Empty for the open year.
create or replace function private.viewed_annual_audit()
returns text
language sql
stable
set search_path to ''
as $$
  select nullif(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-annual-audit', '');
$$;

create or replace function private.viewed_annual_audit_id()
returns uuid
language sql
stable
set search_path to ''
as $$
  select case
    when private.viewed_annual_audit() ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      then private.viewed_annual_audit()::uuid
  end;
$$;

revoke all on function private.viewed_annual_audit() from public, anon;
revoke all on function private.viewed_annual_audit_id() from public, anon;
grant execute on function private.viewed_annual_audit() to authenticated, service_role;
grant execute on function private.viewed_annual_audit_id() to authenticated, service_role;

-- Closed records stay as they are.
create or replace function private.guard_annual_audit()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) else '{}'::jsonb end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) else '{}'::jsonb end;
  v_row jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) else to_jsonb(old) end;
  v_audit public.annual_audits%rowtype;
begin
  if v_old ->> 'annual_audit_id' is not null
    and (tg_op = 'DELETE' or pg_trigger_depth() = 1) then
    raise exception 'This record belongs to a closed year and can only be viewed';
  end if;
  -- Changes made by another record's own rules, such as a deleted user, may pass.
  if tg_op <> 'DELETE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if private.viewed_annual_audit() is not null then
    raise exception 'A closed year can only be viewed. Choose the current year to make changes';
  end if;
  if tg_op <> 'DELETE'
    and v_new ->> 'annual_audit_id' is distinct from v_old ->> 'annual_audit_id' then
    raise exception 'Only the Annual Audit can close a record';
  end if;

  if exists (
      select 1 from public.production_jobs job
      where job.id = (v_row ->> 'production_job_id')::uuid and job.annual_audit_id is not null
    ) or exists (
      select 1 from public.project_funds fund
      where fund.id = (v_row ->> 'project_fund_id')::uuid and fund.annual_audit_id is not null
    ) or exists (
      select 1 from public.finance_working_fund_requests request
      where request.id = (v_row ->> 'working_fund_request_id')::uuid and request.annual_audit_id is not null
    ) or exists (
      select 1 from public.finance_daily_fund_requests request
      where request.id = (v_row ->> 'daily_fund_request_id')::uuid and request.annual_audit_id is not null
    ) or exists (
      select 1 from public.commission_summary_allocations allocation
      where allocation.id = (v_row ->> 'commission_allocation_id')::uuid and allocation.annual_audit_id is not null
    ) then
    raise exception 'This project or request belongs to a closed year and can only be viewed';
  end if;

  if tg_op = 'INSERT' and tg_table_name = 'finance_revised_transactions' then
    select * into v_audit
    from public.annual_audits audit
    where audit.organization_id = new.organization_id
    order by audit.audit_year desc
    limit 1;
    if found and new.transaction_date < (v_audit.confirmed_at at time zone 'Asia/Manila')::date then
      raise exception 'The date cannot be before %, when % started',
        to_char(v_audit.confirmed_at at time zone 'Asia/Manila', 'FMMonth FMDD, YYYY'), v_audit.next_year;
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function private.guard_annual_audit() from public, anon, authenticated;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'finance_revised_transactions', 'finance_revised_ledger_entries',
    'finance_working_fund_requests', 'finance_daily_fund_requests', 'project_funds',
    'production_jobs', 'production_payment_forms', 'production_cash_advance_requests',
    'production_box_edit_requests', 'production_box_transfer_requests', 'purchase_requests',
    'commission_summaries', 'commission_summary_allocations', 'project_schedules', 'invoices',
    -- These have no marker of their own. They follow their Production project.
    'production_box_maker_assignments', 'production_box_maker_boxes',
    'production_delivery_batches', 'production_project_tiers'
  ] loop
    -- Triggers run by name, so this check comes first.
    execute format('create trigger a_annual_audit_guard before insert or update or delete on public.%I for each row execute function private.guard_annual_audit()', v_table);
  end loop;

  -- The lists the app reads straight from the table.
  foreach v_table in array array['commission_summaries', 'commission_summary_allocations', 'project_schedules', 'invoices'] loop
    execute format('create policy "annual audit: year being viewed" on public.%I as restrictive for select to authenticated using (annual_audit_id is not distinct from (select private.viewed_annual_audit_id()))', v_table);
  end loop;
end $$;

-- Existing functions keep their text and only gain the year condition. Each
-- replacement must be found the expected number of times, or nothing is applied.
create function pg_temp.edit_function(p_function regprocedure, p_edits jsonb)
returns void
language plpgsql
as $$
declare
  v_text text := replace(pg_get_functiondef(p_function), E'\r', '');
  v_edit jsonb;
  v_found integer;
begin
  for v_edit in select value from jsonb_array_elements(p_edits) loop
    v_found := (length(v_text) - length(replace(v_text, v_edit ->> 0, ''))) / length(v_edit ->> 0);
    if v_found <> (v_edit ->> 2)::integer then
      raise exception '%: expected % of "%", found %', p_function, v_edit ->> 2, v_edit ->> 0, v_found;
    end if;
    v_text := replace(v_text, v_edit ->> 0, v_edit ->> 1);
  end loop;
  execute v_text;
end;
$$;

-- Adds the year condition for one alias after the text that is found.
create function pg_temp.in_year(p_text text, p_alias text, p_times integer default 1)
returns jsonb
language sql
as $$
  select jsonb_build_array(p_text, p_text || E'\n    and ' || p_alias
    || 'annual_audit_id is not distinct from (select private.viewed_annual_audit_id())', p_times);
$$;

-- Finance balances. A project keeps its whole history, so a project carried
-- into the next year keeps its balance.
select pg_temp.edit_function('private.finance_revised_balance(uuid, text, uuid)', jsonb_build_array(
  jsonb_build_array('or (p_ledger_type <> ''project'' and entry.project_fund_id is null)',
    'or (p_ledger_type <> ''project'' and entry.project_fund_id is null
        and entry.annual_audit_id is not distinct from (select private.viewed_annual_audit_id()))', 1)));
select pg_temp.edit_function('public.get_finance_revised_current_balances(uuid)', jsonb_build_array(
  pg_temp.in_year('and entry.ledger_type = ''capital''', 'entry.'),
  pg_temp.in_year('and entry.ledger_type = ''working''', 'entry.')));
select pg_temp.edit_function('public.get_finance_revised_daily_fund_snapshot(uuid)', jsonb_build_array(
  pg_temp.in_year('and entry.ledger_type = ''daily''', 'entry.'),
  pg_temp.in_year('and request.status = ''pending''', 'request.')));
select pg_temp.edit_function('public.get_finance_revised_snapshot(uuid, date, date)', jsonb_build_array(
  pg_temp.in_year('where organization_id = p_organization_id', '', 3),
  pg_temp.in_year('where entry.organization_id = p_organization_id', 'entry.'),
  pg_temp.in_year('and transaction.status = ''pending''', 'transaction.'),
  pg_temp.in_year('and request.status = ''pending''', 'request.', 2),
  pg_temp.in_year('and allocation.status = ''not_yet_paid''', 'allocation.')));
select pg_temp.edit_function('private.production_daily_fund_available(uuid, uuid)', jsonb_build_array(
  pg_temp.in_year('and transaction_row.status = ''pending''', 'transaction_row.')));

-- Finance lists and counts.
select pg_temp.edit_function('public.list_finance_revised_projects(uuid)', jsonb_build_array(
  pg_temp.in_year('where fund.organization_id = p_organization_id', 'fund.')));
select pg_temp.edit_function('public.list_finance_revised_commission_payables(uuid)', jsonb_build_array(
  pg_temp.in_year('where allocation.organization_id = p_organization_id', 'allocation.')));
select pg_temp.edit_function('public.list_finance_production_box_maker_cashout_requests(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));
select pg_temp.edit_function('public.finance_sidebar_queue_counts(uuid)', jsonb_build_array(
  pg_temp.in_year('and transaction_row.status = ''pending''', 'transaction_row.'),
  pg_temp.in_year('and request.status = ''pending''', 'request.', 2),
  pg_temp.in_year('and form.status = ''awaiting_finance''', 'form.')));
select pg_temp.edit_function('public.sidebar_queue_counts(uuid)', jsonb_build_array(
  pg_temp.in_year('where schedule.organization_id = p_organization_id', 'schedule.', 2),
  pg_temp.in_year('where allocation.organization_id = p_organization_id', 'allocation.')));
select pg_temp.edit_function('public.commission_summary_rows_v3(uuid)', jsonb_build_array(
  pg_temp.in_year('where summary.organization_id = p_organization_id', 'summary.')));
select pg_temp.edit_function('public.shared_kpi_finance_dashboard(uuid, date)', jsonb_build_array(
  pg_temp.in_year('on entry.organization_id = p_organization_id', 'entry.'),
  jsonb_build_array('and entry.ledger_type in (''project'', ''daily'')',
    'and case entry.ledger_type
        when ''daily'' then entry.annual_audit_id is not distinct from (select private.viewed_annual_audit_id())
        when ''project'' then exists (
          select 1 from public.project_funds fund
          where fund.id = entry.project_fund_id
            and fund.annual_audit_id is not distinct from (select private.viewed_annual_audit_id()))
        else false end', 1),
  pg_temp.in_year('and entry.entry_date < v_next_month', 'entry.', 2),
  pg_temp.in_year('and transaction.status = ''pending''', 'transaction.'),
  pg_temp.in_year('and request.status = ''pending''', 'request.', 2),
  pg_temp.in_year('and allocation.status = ''not_yet_paid''', 'allocation.')));

-- Production lists and counts. A closed project reads as completed.
select pg_temp.edit_function('public.list_production_operator_projects(uuid)', jsonb_build_array(
  pg_temp.in_year('where quotation.organization_id = p_organization_id', 'job.'),
  jsonb_build_array('when final_state.is_fully_delivered then',
    'when final_state.is_fully_delivered or job.annual_audit_id is not null then', 2)));
select pg_temp.edit_function('public.list_production_payment_forms(uuid, uuid)', jsonb_build_array(
  pg_temp.in_year('where form.organization_id = p_organization_id', 'form.')));
select pg_temp.edit_function('public.list_production_box_edit_requests(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));
select pg_temp.edit_function('public.list_production_box_transfer_requests(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));
select pg_temp.edit_function('public.list_production_cash_advance_requests(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));
select pg_temp.edit_function('public.count_pending_production_cash_advance_requests(uuid)', jsonb_build_array(
  pg_temp.in_year('and request.status = ''pending''', 'request.')));
select pg_temp.edit_function('public.list_production_box_maker_payroll_projects(uuid)', jsonb_build_array(
  pg_temp.in_year('where form.organization_id = p_organization_id', 'form.', 2),
  pg_temp.in_year('where job.organization_id = p_organization_id', 'job.')));
select pg_temp.edit_function('public.list_labor_payment_summary_projects(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));

-- Purchase Requests.
select pg_temp.edit_function('private.purchase_project_totals(uuid, uuid, uuid)', jsonb_build_array(
  jsonb_build_array('and (p_project_fund_id is null or fund.id = p_project_fund_id)',
    'and case when p_project_fund_id is not null then fund.id = p_project_fund_id
        else fund.annual_audit_id is not distinct from (select private.viewed_annual_audit_id()) end', 1),
  pg_temp.in_year('where p_project_fund_id is null', 'jobs.')));
select pg_temp.edit_function('private.purchase_requests_json(uuid, uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.')));
select pg_temp.edit_function('public.purchase_request_counts(uuid)', jsonb_build_array(
  pg_temp.in_year('where request.organization_id = p_organization_id', 'request.', 2)));

-- Approving an old quotation again leaves its closed commission as it was.
select pg_temp.edit_function('private.ensure_commission_summary_from_approved_quotation(uuid, numeric)', jsonb_build_array(
  jsonb_build_array(E'\nbegin\n', '
begin
  select summary.id into v_summary_id
  from public.commission_summaries summary
  where summary.quotation_id = p_quotation_id
    and summary.annual_audit_id is not null;
  if found then
    return v_summary_id;
  end if;

', 1)));

-- The lists behind the Finance feeds. "all" is for the page of one project,
-- which shows its whole history.
do $$
declare
  v_year constant text := '.annual_audit_id is not distinct from (select private.viewed_annual_audit_id())';
  v_text text;
begin
  v_text := rtrim(pg_get_viewdef('private.finance_revised_transaction_rows'::regclass), '; ');
  execute 'create or replace view private.finance_revised_transaction_rows with (security_barrier = true) as '
    || v_text || ' and ((select private.viewed_annual_audit()) = ''all'' or txn' || v_year || ')';

  v_text := rtrim(pg_get_viewdef('private.finance_revised_working_fund_request_rows'::regclass), '; ');
  execute 'create or replace view private.finance_revised_working_fund_request_rows with (security_barrier = true) as '
    || v_text || ' and request' || v_year;

  v_text := rtrim(pg_get_viewdef('private.finance_revised_daily_fund_request_rows'::regclass), '; ');
  if (length(v_text) - length(replace(v_text, '(entry.ledger_type = ''daily''::text)', ''))) <> length('(entry.ledger_type = ''daily''::text)') then
    raise exception 'The Daily Fund list has changed';
  end if;
  v_text := replace(v_text, '(entry.ledger_type = ''daily''::text)', '(entry.ledger_type = ''daily''::text) and entry' || v_year);
  execute 'create or replace view private.finance_revised_daily_fund_request_rows with (security_barrier = true) as '
    || v_text || ' where request' || v_year;
end $$;

-- After the first audit, a project moves to the next year while it is
-- unfinished, or while money is still owed on it.
create or replace function private.annual_audit_carried_projects(p_organization_id uuid)
returns table (project_fund_id uuid, production_job_id uuid, quotation_id uuid)
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  with pairs as (
    select fund.id as fund_id, job.id as job_id
    from public.project_funds fund
    left join public.production_jobs job
      on (job.quotation_id = fund.quotation_id or job.id = fund.production_job_id)
      and job.organization_id = fund.organization_id
      and job.annual_audit_id is null
    where fund.organization_id = p_organization_id and fund.annual_audit_id is null
    union all
    select null, job.id
    from public.production_jobs job
    where job.organization_id = p_organization_id and job.annual_audit_id is null
      and not exists (
        select 1 from public.project_funds fund
        where fund.organization_id = p_organization_id
          and (fund.quotation_id = job.quotation_id or fund.production_job_id = job.id))
  ), projects as (
    select pairs.fund_id, pairs.job_id, coalesce(fund.quotation_id, job.quotation_id) as quote_id,
      job.status::text as job_status, fund.status as fund_status,
      coalesce(quotation.total_amount, fund.contract_amount, 0) as total,
      case when fund.id is not null then private.finance_revised_project_completed(fund.id)
        else job.completed_at is not null or job.delivered_at is not null
          or job.status::text in ('completed', 'delivered') end as finished
    from pairs
    left join public.project_funds fund on fund.id = pairs.fund_id
    left join public.production_jobs job on job.id = pairs.job_id
    left join public.quotations quotation on quotation.id = coalesce(fund.quotation_id, job.quotation_id)
  )
  select project.fund_id, project.job_id, project.quote_id
  from projects project
  where (project.job_status is distinct from 'cancelled' and not project.finished)
    -- The client still owes.
    or (project.fund_id is not null and project.fund_status <> 'closed' and project.job_status is distinct from 'cancelled'
      and private.finance_revised_client_cash_in(p_organization_id, project.fund_id) + 0.001 < project.total)
    -- Commission is still unpaid.
    or exists (
      select 1 from public.commission_summary_allocations allocation
      where allocation.organization_id = p_organization_id
        and allocation.quotation_id = project.quote_id
        and allocation.annual_audit_id is null
        and allocation.status = 'not_yet_paid' and allocation.amount > 0)
    -- Working Funds are not yet returned.
    or exists (
      select 1 from public.finance_revised_ledger_entries entry
      where entry.project_fund_id = project.fund_id
        and entry.entry_type in ('working_fund_support', 'working_fund_repayment')
      having sum(case when entry.direction = 'in' then entry.amount else -entry.amount end) > 0.001)
    -- Box Makers are not yet paid in full.
    or (select coalesce(sum(box.total_labor_cost), 0) from public.production_box_maker_boxes box where box.production_job_id = project.job_id)
      > 0.001 + (select coalesce(sum(coalesce(request.approved_amount, request.requested_amount)), 0)
        from public.production_cash_advance_requests request
        where request.production_job_id = project.job_id and request.status = 'approved' and request.cashout_status = 'paid');
$$;
revoke all on function private.annual_audit_carried_projects(uuid) from public, anon, authenticated;

-- What the General Manager sees before confirming, and what the audit saves.
create or replace function private.annual_audit_overview(p_organization_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
declare
  v_today date := private.finance_revised_business_date();
  v_last public.annual_audits%rowtype;
  v_first boolean;
  v_year integer;
  v_opens date;
  v_pending jsonb;
begin
  select * into v_last
  from public.annual_audits audit
  where audit.organization_id = p_organization_id
  order by audit.audit_year desc
  limit 1;
  v_first := not found;
  -- A first audit in December or January closes the year that is ending.
  v_year := case when v_first then extract(year from v_today - 31)::integer else v_last.next_year end;
  v_opens := case when v_first then v_today else make_date(v_year, 12, 1) end;

  select coalesce(jsonb_agg(jsonb_build_object('label', item.label, 'count', item.total) order by item.place) filter (where item.total > 0), '[]'::jsonb)
  into v_pending
  from (
    select 1 as place, 'Finance entries waiting for approval' as label, count(*) as total
    from public.finance_revised_transactions entry
    where entry.organization_id = p_organization_id and entry.annual_audit_id is null and entry.status = 'pending'
    union all
    select 2, 'Finance entries to correct', count(*)
    from public.finance_revised_transactions entry
    where entry.organization_id = p_organization_id and entry.annual_audit_id is null and entry.status = 'revision_requested'
      and not exists (
        select 1 from public.finance_revised_transactions later
        where later.revision_of_transaction_id = entry.id and later.status not in ('rejected', 'voided'))
    union all
    select 3, 'Working Fund requests', count(*)
    from public.finance_working_fund_requests request
    where request.organization_id = p_organization_id and request.annual_audit_id is null and request.status = 'pending'
    union all
    select 4, 'Daily Fund requests', count(*)
    from public.finance_daily_fund_requests request
    where request.organization_id = p_organization_id and request.annual_audit_id is null and request.status = 'pending'
    union all
    select 5, 'Box Maker payment forms', count(*)
    from public.production_payment_forms form
    where form.organization_id = p_organization_id and form.annual_audit_id is null and form.status = 'awaiting_finance'
    union all
    select 6, 'Box edits and transfers', (
      select count(*) from public.production_box_edit_requests request
      where request.organization_id = p_organization_id and request.annual_audit_id is null and request.status = 'pending'
    ) + (
      select count(*) from public.production_box_transfer_requests request
      where request.organization_id = p_organization_id and request.annual_audit_id is null and request.status = 'pending')
    union all
    select 7, 'Purchase Requests', count(*)
    from public.purchase_requests request
    where request.organization_id = p_organization_id and request.annual_audit_id is null
      and request.status in ('waiting_finance', 'waiting_gm', 'returned')
  ) item;

  return jsonb_build_object(
    'audit_year', v_year,
    'next_year', v_year + 1,
    'is_first', v_first,
    'opens_on', v_opens,
    'available', v_today >= v_opens,
    'balances', jsonb_build_object(
      'capital', private.finance_revised_balance(p_organization_id, 'capital'),
      'working', private.finance_revised_balance(p_organization_id, 'working'),
      'daily', private.finance_revised_balance(p_organization_id, 'daily'),
      'projects', (
        select round(coalesce(sum(case when entry.direction = 'in' then entry.amount else -entry.amount end), 0), 2)
        from public.finance_revised_ledger_entries entry
        join public.project_funds fund on fund.id = entry.project_fund_id
        where entry.organization_id = p_organization_id and entry.ledger_type = 'project' and fund.annual_audit_id is null)
    ),
    'pending', v_pending,
    'projects', (
      select count(*) from public.project_funds fund
      where fund.organization_id = p_organization_id and fund.annual_audit_id is null),
    'unfinished_projects', (
      select count(*) from public.production_jobs job
      where job.organization_id = p_organization_id and job.annual_audit_id is null
        and job.production_added_at is not null and job.production_archived_at is null
        and job.status::text not in ('completed', 'delivered', 'cancelled')),
    'unused_jobs', (
      select count(*) from public.production_jobs job
      where job.organization_id = p_organization_id and job.annual_audit_id is null and job.production_added_at is null),
    'unpaid_commissions', (
      select count(*) from public.commission_summary_allocations allocation
      where allocation.organization_id = p_organization_id and allocation.annual_audit_id is null
        and allocation.status = 'not_yet_paid' and allocation.amount > 0),
    'carried_projects', case when v_first then 0 else (
      select count(distinct coalesce(carried.project_fund_id, carried.production_job_id))
      from private.annual_audit_carried_projects(p_organization_id) carried) end
  );
end;
$$;
revoke all on function private.annual_audit_overview(uuid) from public, anon, authenticated;

create or replace function public.get_annual_audit_overview(p_organization_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
begin
  if not private.has_general_manager_role(p_organization_id) then
    raise exception 'Only the General Manager can run the Annual Audit';
  end if;
  return private.annual_audit_overview(p_organization_id);
end;
$$;

-- The years people can choose. Each page still checks who may open it.
create or replace function public.list_annual_audits(p_organization_id uuid)
returns table (id uuid, audit_year integer, next_year integer, is_first boolean, confirmed_by_name text, confirmed_at timestamptz)
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select audit.id, audit.audit_year, audit.next_year, audit.is_first, audit.confirmed_by_name, audit.confirmed_at
  from public.annual_audits audit
  where audit.organization_id = p_organization_id
    and private.is_org_member(p_organization_id)
  order by audit.audit_year desc;
$$;

create or replace function public.run_annual_audit(p_organization_id uuid, p_confirm_year integer)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
set lock_timeout to '5s'
as $$
declare
  v_tables constant text[] := array[
    'finance_revised_transactions', 'finance_revised_ledger_entries',
    'finance_working_fund_requests', 'finance_daily_fund_requests', 'project_funds',
    'production_jobs', 'production_payment_forms', 'production_cash_advance_requests',
    'production_box_edit_requests', 'production_box_transfer_requests', 'purchase_requests',
    'commission_summaries', 'commission_summary_allocations', 'project_schedules', 'invoices'
  ];
  v_table text;
  v_actor uuid := (select auth.uid());
  v_overview jsonb;
  v_first boolean;
  v_audit uuid;
  v_funds uuid[] := '{}';
  v_jobs uuid[] := '{}';
  v_quotes uuid[] := '{}';
begin
  if not private.has_general_manager_role(p_organization_id) then
    raise exception 'Only the General Manager can run the Annual Audit';
  end if;
  if private.viewed_annual_audit() is not null then
    raise exception 'Choose the current year before running the Annual Audit';
  end if;

  -- Nobody can record anything while the year is being closed.
  foreach v_table in array v_tables loop
    execute format('lock table public.%I in share row exclusive mode', v_table);
  end loop;

  v_overview := private.annual_audit_overview(p_organization_id);
  v_first := (v_overview ->> 'is_first')::boolean;
  if p_confirm_year is distinct from (v_overview ->> 'next_year')::integer then
    raise exception 'Enter % to confirm', v_overview ->> 'next_year';
  end if;
  if not (v_overview ->> 'available')::boolean then
    raise exception 'The % Annual Audit opens on %', v_overview ->> 'audit_year',
      to_char((v_overview ->> 'opens_on')::date, 'FMMonth FMDD, YYYY');
  end if;
  if not v_first then
    if jsonb_array_length(v_overview -> 'pending') > 0 then
      raise exception 'Settle the pending items before running the Annual Audit';
    end if;
    select
      coalesce(array_agg(carried.project_fund_id) filter (where carried.project_fund_id is not null), '{}'),
      coalesce(array_agg(carried.production_job_id) filter (where carried.production_job_id is not null), '{}'),
      coalesce(array_agg(carried.quotation_id) filter (where carried.quotation_id is not null), '{}')
    into v_funds, v_jobs, v_quotes
    from private.annual_audit_carried_projects(p_organization_id) carried;
  end if;

  insert into public.annual_audits (organization_id, audit_year, next_year, is_first, summary, confirmed_by, confirmed_by_name)
  values (
    p_organization_id, (v_overview ->> 'audit_year')::integer, (v_overview ->> 'next_year')::integer, v_first, v_overview, v_actor,
    coalesce((select nullif(btrim(profile.full_name), '') from public.profiles profile where profile.id = v_actor), 'General Manager')
  ) returning id into v_audit;

  -- Only the marker changes, so the other rules on these tables must not
  -- recalculate old records. The tables stay locked until this is saved.
  foreach v_table in array v_tables loop
    execute format('alter table public.%I disable trigger user', v_table);
  end loop;

  if v_first then
    insert into public.production_job_activity (organization_id, production_job_id, action, note, actor_id)
    select job.organization_id, job.id, 'project_completed',
      'Completed at the ' || (v_overview ->> 'audit_year') || ' Annual Audit', v_actor
    from public.production_jobs job
    where job.organization_id = p_organization_id and job.annual_audit_id is null
      and job.production_added_at is not null and job.production_archived_at is null
      and job.status::text not in ('completed', 'delivered', 'cancelled');

    update public.production_jobs job
    set status = 'completed',
        production_status_type_id = coalesce((
          select status_type.id from public.production_status_types status_type
          where status_type.organization_id = p_organization_id and status_type.legacy_status::text = 'completed'
          order by status_type.is_system desc, status_type.is_active desc, status_type.sort_order
          limit 1), job.production_status_type_id),
        completed_at = coalesce(job.completed_at, now()),
        completed_by = coalesce(job.completed_by, v_actor),
        production_completed_at = coalesce(job.production_completed_at, now()),
        production_completed_by = coalesce(job.production_completed_by, v_actor)
    where job.organization_id = p_organization_id and job.annual_audit_id is null
      and job.production_added_at is not null and job.production_archived_at is null
      and job.status::text not in ('completed', 'delivered', 'cancelled');
  end if;

  update public.finance_revised_transactions set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null;
  update public.finance_revised_ledger_entries set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null;
  update public.finance_daily_fund_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null;

  update public.project_funds set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and id <> all (v_funds);
  update public.finance_working_fund_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and project_fund_id <> all (v_funds);
  update public.purchase_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and project_fund_id <> all (v_funds);

  update public.production_jobs set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and id <> all (v_jobs);
  update public.production_payment_forms set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and production_job_id <> all (v_jobs);
  update public.production_cash_advance_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and production_job_id <> all (v_jobs);
  update public.production_box_edit_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and production_job_id <> all (v_jobs);
  update public.production_box_transfer_requests set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and production_job_id <> all (v_jobs);

  update public.commission_summaries set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and quotation_id <> all (v_quotes);
  update public.commission_summary_allocations set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and quotation_id <> all (v_quotes);
  update public.project_schedules set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and (quotation_id is null or quotation_id <> all (v_quotes));
  update public.invoices set annual_audit_id = v_audit
  where organization_id = p_organization_id and annual_audit_id is null and (v_first or status::text in ('paid', 'cancelled'));

  foreach v_table in array v_tables loop
    execute format('alter table public.%I enable trigger user', v_table);
  end loop;
  return v_audit;
end;
$$;

-- A quotation approved again after an audit starts in the current year, but only
-- when its old project was never started and has no money or purchases on it.
create or replace function private.reopen_unstarted_project_on_approval()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
begin
  if new.document_type is distinct from 'price_quotation'
    or new.status::text <> 'approved' or old.status::text = 'approved' then
    return null;
  end if;
  if exists (
      select 1 from public.production_jobs job
      where job.quotation_id = new.id and job.production_added_at is not null
    ) or exists (
      select 1 from public.project_funds fund
      where fund.quotation_id = new.id and (
        exists (select 1 from public.finance_revised_transactions entry where entry.project_fund_id = fund.id)
        or exists (select 1 from public.finance_revised_ledger_entries entry where entry.project_fund_id = fund.id)
        or exists (select 1 from public.finance_working_fund_requests request where request.project_fund_id = fund.id)
        or exists (select 1 from public.purchase_requests request where request.project_fund_id = fund.id))
    ) or exists (
      select 1 from public.commission_summary_allocations allocation
      where allocation.quotation_id = new.id and allocation.status <> 'not_yet_paid'
    ) then
    return null;
  end if;
  update public.production_jobs set annual_audit_id = null where quotation_id = new.id and annual_audit_id is not null;
  update public.project_funds set annual_audit_id = null where quotation_id = new.id and annual_audit_id is not null;
  update public.project_schedules set annual_audit_id = null where quotation_id = new.id and annual_audit_id is not null;
  update public.commission_summaries set annual_audit_id = null where quotation_id = new.id and annual_audit_id is not null;
  update public.commission_summary_allocations set annual_audit_id = null where quotation_id = new.id and annual_audit_id is not null;
  return null;
end;
$$;
revoke all on function private.reopen_unstarted_project_on_approval() from public, anon, authenticated;

-- Runs before the other approval rules, which work by name.
create trigger a_annual_audit_reopen after update of status on public.quotations
for each row execute function private.reopen_unstarted_project_on_approval();

revoke all on function public.get_annual_audit_overview(uuid) from public, anon;
revoke all on function public.list_annual_audits(uuid) from public, anon;
revoke all on function public.run_annual_audit(uuid, integer) from public, anon;
grant execute on function public.get_annual_audit_overview(uuid) to authenticated;
grant execute on function public.list_annual_audits(uuid) to authenticated;
grant execute on function public.run_annual_audit(uuid, integer) to authenticated;

notify pgrst, 'reload schema';
