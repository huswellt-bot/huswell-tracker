-- Every commission payout failed with "FOR UPDATE cannot be applied to the
-- nullable side of an outer join". Only the lock line changes ("for update of
-- fund"); the rest of the function is its current definition.

CREATE OR REPLACE FUNCTION public.create_finance_revised_commission_payout_accountant_legacy(p_organization_id uuid, p_commission_allocation_id uuid, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_allocation public.commission_summary_allocations%rowtype;
  v_project_fund_id uuid;
  v_project_status text;
  v_quotation_no text;
  v_recipient_name text;
  v_quotation_total numeric;
  v_client_cash_in numeric;
  v_project_balance numeric;
  v_existing uuid;
  v_id uuid;
begin
  if (select auth.uid()) is null
    or not private.finance_revised_can_operate(p_organization_id) then
    raise exception 'Only Accounting & Finance can submit commission payouts';
  end if;
  if p_commission_allocation_id is null then
    raise exception 'Choose a commission allocation';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  select allocation.*
  into v_allocation
  from public.commission_summary_allocations allocation
  where allocation.id = p_commission_allocation_id
    and allocation.organization_id = p_organization_id
  for update;

  if not found then
    raise exception 'Commission allocation not found';
  end if;
  if v_allocation.status <> 'not_yet_paid' or v_allocation.amount <= 0 then
    raise exception 'The commission allocation is no longer payable';
  end if;

  select
    fund.id,
    fund.status,
    quotation.quotation_no,
    coalesce(quotation.total_amount, summary.grand_total, fund.contract_amount, 0),
    coalesce(profile.full_name, 'Sales & Pricing Officer')
  into
    v_project_fund_id,
    v_project_status,
    v_quotation_no,
    v_quotation_total,
    v_recipient_name
  from public.project_funds fund
  join public.commission_summaries summary
    on summary.organization_id = fund.organization_id
    and summary.quotation_id = fund.quotation_id
    and summary.id = v_allocation.commission_summary_id
  left join public.quotations quotation
    on quotation.id = fund.quotation_id
    and quotation.organization_id = fund.organization_id
  left join public.profiles profile
    on profile.id = v_allocation.recipient_user_id
  where fund.organization_id = p_organization_id
    and fund.quotation_id = v_allocation.quotation_id
  order by fund.created_at, fund.id
  limit 1
  for update of fund;

  if v_project_fund_id is null then
    raise exception 'No project fund is linked to this commission allocation';
  end if;
  if v_project_status not in ('open', 'on_hold', 'closed') then
    raise exception 'Commission payout requires an active project';
  end if;

  select transaction.id
  into v_existing
  from public.finance_revised_transactions transaction
  where transaction.organization_id = p_organization_id
    and transaction.commission_allocation_id = v_allocation.id
    and transaction.status not in ('rejected', 'voided')
  limit 1;
  if v_existing is not null then
    raise exception 'A commission payout is already pending or posted for this allocation';
  end if;

  v_client_cash_in := private.finance_revised_client_cash_in(
    p_organization_id,
    v_project_fund_id
  );
  if v_client_cash_in + 0.001 < coalesce(v_quotation_total, 0) then
    raise exception 'Commission becomes payable after the project is fully collected';
  end if;

  v_project_balance := private.finance_revised_balance(
    p_organization_id,
    'project',
    v_project_fund_id
  );
  if v_project_balance + 0.001 < v_allocation.amount then
    raise exception 'Project balance is not enough for this commission payout. Request Working Funds for this project first';
  end if;

  insert into public.finance_revised_transactions (
    organization_id,
    transaction_kind,
    project_fund_id,
    commission_allocation_id,
    amount,
    transaction_date,
    category,
    reference_number,
    note,
    submitted_by
  )
  values (
    p_organization_id,
    'commission_payout',
    v_project_fund_id,
    v_allocation.id,
    round(v_allocation.amount, 2),
    coalesce(p_transaction_date, current_date),
    'Commission payout',
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Commission payout - ' || coalesce(v_quotation_no, 'Project') || ' - ' || v_recipient_name),
    (select auth.uid())
  )
  returning id into v_id;

  return v_id;
end;
$function$;
