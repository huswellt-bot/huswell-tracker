-- Finance can add an optional remark when cashing out a purchase request. The
-- remark is kept in the request's progress, where Production and the GM read it.
-- Everything else in the function is unchanged, and calls without a remark
-- still work. No existing record is changed.

begin;

drop function if exists public.cashout_purchase_request(uuid, integer, uuid, text);
drop function if exists public.cashout_purchase_request(uuid, integer, uuid, text, text);

create function public.cashout_purchase_request(
  p_request_id uuid, p_version integer, p_category_id uuid, p_reference_number text default null,
  p_remark text default null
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
  if length(btrim(p_remark)) > 2000 then
    raise exception 'The remark must be 2000 characters or fewer';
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
  perform private.purchase_log(v_request.id, 'cashed_out', p_remark, v_request.total_amount);
  return v_id;
end;
$$;

revoke all on function public.cashout_purchase_request(uuid, integer, uuid, text, text) from public, anon;
grant execute on function public.cashout_purchase_request(uuid, integer, uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
