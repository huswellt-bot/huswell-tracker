-- A commission counts only while its quotation is approved and its project is
-- in Production. Amounts are still saved at approval; they stay hidden until then.

create or replace function private.commission_in_production(p_organization_id uuid, p_quotation_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select exists (
    select 1
    from public.quotations quotation
    join public.production_jobs job
      on job.quotation_id = quotation.id
      and job.organization_id = quotation.organization_id
    where quotation.id = p_quotation_id
      and quotation.organization_id = p_organization_id
      and quotation.status::text = 'approved'
      and job.production_added_at is not null
      and job.production_archived_at is null
  );
$$;

-- Closed years stay as they were recorded, and paid commissions are never hidden.
create or replace function private.commission_is_shown(
  p_organization_id uuid, p_quotation_id uuid, p_annual_audit_id uuid, p_status text
)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select p_annual_audit_id is not null
    or p_status = 'paid'
    or private.commission_in_production(p_organization_id, p_quotation_id);
$$;

revoke all on function private.commission_in_production(uuid, uuid) from public, anon, authenticated;
revoke all on function private.commission_is_shown(uuid, uuid, uuid, text) from public, anon, authenticated;

-- Every list and total of commissions follows the same rule.
do $patch$
declare
  v_target record;
  v_definition text;
  v_rule constant text := ' and private.commission_is_shown(allocation.organization_id, allocation.quotation_id, allocation.annual_audit_id, allocation.status)';
begin
  for v_target in
    select * from (values
      ('public.list_finance_revised_commission_payables(uuid)', 'and allocation.amount > 0'),
      ('public.commission_summary_rows_v3(uuid)', 'where allocation.commission_summary_id = summary.id'),
      ('public.get_finance_revised_snapshot(uuid,date,date)', 'and allocation.amount > 0'),
      ('public.list_finance_revised_projects(uuid)', 'and allocation.amount > 0'),
      ('public.shared_kpi_finance_dashboard(uuid,date)', 'and allocation.status = ''not_yet_paid'''),
      ('public.sidebar_queue_counts(uuid)', 'and private.quotation_is_fully_paid(allocation.quotation_id)'),
      ('private.annual_audit_overview(uuid)', 'and allocation.status = ''not_yet_paid''')
    ) as target(function_name, anchor)
  loop
    v_definition := pg_get_functiondef(v_target.function_name::regprocedure);
    continue when position('private.commission_is_shown(' in v_definition) > 0;
    if (length(v_definition) - length(replace(v_definition, v_target.anchor, ''))) <> length(v_target.anchor) then
      raise exception 'Could not update %', v_target.function_name;
    end if;
    execute replace(v_definition, v_target.anchor, v_target.anchor || v_rule);
  end loop;
end;
$patch$;

-- Covers a new payout, a corrected payout and the GM's approval.
create or replace function private.require_commission_in_production()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_quotation_id uuid;
begin
  if new.transaction_kind = 'commission_payout'
    and new.status in ('pending', 'approved')
    and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    select allocation.quotation_id into v_quotation_id
    from public.commission_summary_allocations allocation
    where allocation.id = new.commission_allocation_id
      and allocation.organization_id = new.organization_id;
    if not private.commission_in_production(new.organization_id, v_quotation_id) then
      raise exception 'Commission can be paid only when the quotation is approved and the project is in Production';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.require_commission_in_production() from public, anon, authenticated;

drop trigger if exists finance_revised_transactions_commission_in_production on public.finance_revised_transactions;
create trigger finance_revised_transactions_commission_in_production
before insert or update of status on public.finance_revised_transactions
for each row execute function private.require_commission_in_production();

-- Approving a revised quotation also updates the project's contract amount.
create or replace function private.foundation_project_fund_from_quotation()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
begin
  if new.status::text = 'approved'
    and new.document_type = 'price_quotation' then
    insert into public.project_funds (
      organization_id, quotation_id, project_name, client_name, contract_amount, created_by
    ) values (
      new.organization_id,
      new.id,
      coalesce(nullif(btrim(new.project_name), ''), new.quotation_no, 'Project'),
      nullif(btrim(new.client_name), ''),
      coalesce(new.total_amount, 0),
      coalesce(new.created_by, (select auth.uid()))
    ) on conflict (organization_id, quotation_id) do update
      set contract_amount = excluded.contract_amount
      where project_funds.annual_audit_id is null
        and project_funds.contract_amount is distinct from excluded.contract_amount;
  end if;
  return new;
end;
$$;
