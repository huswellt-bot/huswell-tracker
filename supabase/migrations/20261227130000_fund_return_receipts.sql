-- Working Funds Repayment and Daily Funds Return can carry an optional receipt.
-- The receipt can be sent with the entry or added later. The existing functions
-- still do every check on roles, balances and amounts. No existing record is
-- changed, and calls to the functions without a receipt still work.

begin;

create or replace function public.create_finance_revised_repayment_with_receipt(
  p_request_id uuid,
  p_amount numeric,
  p_transaction_date date default current_date,
  p_note text default null,
  p_receipt_storage_path text default null,
  p_receipt_file_name text default null,
  p_receipt_content_type text default null,
  p_receipt_file_size bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_id uuid;
begin
  v_id := public.create_finance_revised_repayment(p_request_id, p_amount, p_transaction_date, p_note);
  if num_nonnulls(p_receipt_storage_path, p_receipt_file_name, p_receipt_content_type, p_receipt_file_size) > 0 then
    perform public.add_finance_revised_receipt(
      v_id, p_receipt_storage_path, p_receipt_file_name, p_receipt_content_type, p_receipt_file_size
    );
  end if;
  return v_id;
end;
$$;

create or replace function public.create_finance_revised_daily_fund_pool_return_with_receipt(
  p_organization_id uuid,
  p_amount numeric,
  p_transaction_date date default current_date,
  p_note text default null,
  p_receipt_storage_path text default null,
  p_receipt_file_name text default null,
  p_receipt_content_type text default null,
  p_receipt_file_size bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_id uuid;
begin
  v_id := public.create_finance_revised_daily_fund_pool_return(p_organization_id, p_amount, p_transaction_date, p_note);
  if num_nonnulls(p_receipt_storage_path, p_receipt_file_name, p_receipt_content_type, p_receipt_file_size) > 0 then
    perform public.add_finance_revised_receipt(
      v_id, p_receipt_storage_path, p_receipt_file_name, p_receipt_content_type, p_receipt_file_size
    );
  end if;
  return v_id;
end;
$$;

-- Same as before, with the two return kinds added to the entries that use a receipt.
create or replace function public.add_finance_revised_receipt(
  p_transaction_id uuid,
  p_receipt_storage_path text,
  p_receipt_file_name text,
  p_receipt_content_type text,
  p_receipt_file_size bigint
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_transaction public.finance_revised_transactions%rowtype;
  v_batch_id uuid;
begin
  select * into v_transaction
  from public.finance_revised_transactions
  where id = p_transaction_id
  for update;

  if (select auth.uid()) is null
    or not found
    or not private.finance_revised_is_accountant(v_transaction.organization_id) then
    raise exception 'Only Accounting & Finance can add a receipt';
  end if;
  if v_transaction.transaction_kind not in ('project_cash_in', 'project_cash_out', 'operating_cash_out', 'commission_payout', 'working_fund_repayment', 'daily_fund_return') then
    raise exception 'This entry does not use a receipt';
  end if;
  if v_transaction.status not in ('pending', 'approved') then
    raise exception 'A receipt can only be added to a pending or approved entry';
  end if;
  if v_transaction.status = 'approved' and v_transaction.receipt_storage_path is not null then
    raise exception 'The receipt can no longer be replaced after approval';
  end if;

  perform private.finance_revised_validate_receipt(
    v_transaction.organization_id,
    p_receipt_storage_path,
    p_receipt_file_name,
    p_receipt_content_type,
    p_receipt_file_size
  );
  if exists (
    select 1 from public.finance_revised_transactions other
    where other.receipt_storage_path = p_receipt_storage_path
  ) then
    raise exception 'This receipt is already attached to another entry';
  end if;

  update public.finance_revised_transactions
  set receipt_storage_path = p_receipt_storage_path,
      receipt_file_name = btrim(p_receipt_file_name),
      receipt_content_type = p_receipt_content_type,
      receipt_file_size = p_receipt_file_size,
      updated_at = now()
  where id = v_transaction.id;

  -- Box Makers paid together share one receipt, which Production also shows.
  if v_transaction.source_production_cash_advance_id is not null then
    select request.cashout_batch_id into v_batch_id
    from public.production_cash_advance_requests request
    where request.id = v_transaction.source_production_cash_advance_id;

    update public.production_box_maker_cashout_batches batch
    set receipt_storage_path = p_receipt_storage_path,
        receipt_file_name = btrim(p_receipt_file_name),
        receipt_content_type = p_receipt_content_type,
        receipt_file_size = p_receipt_file_size
    where batch.id = v_batch_id
      and batch.receipt_storage_path is null;

    update public.finance_revised_transactions entry
    set receipt_storage_path = p_receipt_storage_path,
        receipt_file_name = btrim(p_receipt_file_name),
        receipt_content_type = p_receipt_content_type,
        receipt_file_size = p_receipt_file_size,
        updated_at = now()
    from public.production_cash_advance_requests request
    where request.cashout_batch_id = v_batch_id
      and entry.source_production_cash_advance_id = request.id
      and entry.receipt_storage_path is null;
  end if;
end;
$$;

revoke all on function public.add_finance_revised_receipt(uuid, text, text, text, bigint) from public, anon;
grant execute on function public.add_finance_revised_receipt(uuid, text, text, text, bigint) to authenticated;

revoke all on function public.create_finance_revised_repayment_with_receipt(uuid, numeric, date, text, text, text, text, bigint) from public, anon;
grant execute on function public.create_finance_revised_repayment_with_receipt(uuid, numeric, date, text, text, text, text, bigint) to authenticated;
revoke all on function public.create_finance_revised_daily_fund_pool_return_with_receipt(uuid, numeric, date, text, text, text, text, bigint) from public, anon;
grant execute on function public.create_finance_revised_daily_fund_pool_return_with_receipt(uuid, numeric, date, text, text, text, text, bigint) to authenticated;

commit;
