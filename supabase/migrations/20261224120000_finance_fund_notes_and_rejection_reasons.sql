-- Capital and Working Funds movements keep a note (required) and a reference
-- (optional), and a rejected fund request keeps its reason. Earlier records are
-- not changed. Only the marked checks and the two saved columns are new; the
-- rest of each function is its current definition.

CREATE OR REPLACE FUNCTION public.create_finance_revised_capital_contribution(p_organization_id uuid, p_amount numeric, p_period_label text DEFAULT NULL::text, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_id uuid;
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_gm(p_organization_id) then
    raise exception 'Only the GM can add Capital Funds';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Capital Funds amount must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'A note is required so this fund movement can be traced';
  end if;
  if length(btrim(p_note)) > 2000 or length(btrim(coalesce(p_reference_number, ''))) > 160 then
    raise exception 'The note can have up to 2000 characters and the reference up to 160';
  end if;


  insert into public.finance_revised_transactions (
    organization_id,
    transaction_kind,
    amount,
    transaction_date,
    period_label,
    category,
    reference_number,
    note,
    submitted_by
  )
  values (
    p_organization_id,
    'capital_contribution',
    round(p_amount, 2),
    private.finance_revised_business_date(),
    null,
    'Owner investment',
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    btrim(p_note),
    (select auth.uid())
  )
  returning id into v_id;

  perform private.post_finance_revised_transaction(v_id, (select auth.uid()), 'GM capital contribution');
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_finance_revised_capital_to_working(p_organization_id uuid, p_amount numeric, p_transaction_date date DEFAULT CURRENT_DATE, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_id uuid;
begin
  if (select auth.uid()) is null
    or not private.finance_revised_is_gm(p_organization_id) then
    raise exception 'Only the GM can transfer Capital Funds to Working Funds';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Working Fund transfer amount must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'A note is required so this fund movement can be traced';
  end if;
  if length(btrim(p_note)) > 2000 or length(btrim(coalesce(p_reference_number, ''))) > 160 then
    raise exception 'The note can have up to 2000 characters and the reference up to 160';
  end if;


  insert into public.finance_revised_transactions (
    organization_id,
    transaction_kind,
    amount,
    transaction_date,
    category,
    reference_number,
    note,
    submitted_by
  )
  values (
    p_organization_id,
    'capital_to_working',
    round(p_amount, 2),
    private.finance_revised_business_date(),
    'Capital to Working Funds',
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    btrim(p_note),
    (select auth.uid())
  )
  returning id into v_id;

  perform private.post_finance_revised_transaction(v_id, (select auth.uid()), 'GM Working Fund transfer');
  return v_id;
end;
$function$;

-- This one had no note or reference inputs, so its signature changes.
drop function public.create_finance_revised_working_to_capital(uuid, numeric);

CREATE OR REPLACE FUNCTION public.create_finance_revised_working_to_capital(p_organization_id uuid, p_amount numeric, p_reference_number text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_id uuid;
  v_actor uuid := (select auth.uid());
  v_amount numeric := round(p_amount, 2);
  v_working_balance numeric;
  v_business_date date := private.finance_revised_business_date();
begin
  if v_actor is null
    or not private.finance_revised_is_gm(p_organization_id) then
    raise exception 'Only the GM can return Working Funds to Capital Funds';
  end if;
  if p_amount is null or p_amount <= 0 or v_amount <= 0 then
    raise exception 'Working Funds return amount must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'A note is required so this fund movement can be traced';
  end if;
  if length(btrim(p_note)) > 2000 or length(btrim(coalesce(p_reference_number, ''))) > 160 then
    raise exception 'The note can have up to 2000 characters and the reference up to 160';
  end if;


  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  v_working_balance := private.finance_revised_balance(p_organization_id, 'working');
  if v_working_balance + 0.001 < v_amount then
    raise exception 'Working Funds balance is not enough for this return';
  end if;

  insert into public.finance_revised_transactions (
    organization_id,
    transaction_kind,
    amount,
    transaction_date,
    category,
    reference_number,
    note,
    status,
    submitted_by,
    approved_by,
    approved_at,
    decision_note
  )
  values (
    p_organization_id,
    'working_to_capital',
    v_amount,
    v_business_date,
    'Working to Capital Funds',
    nullif(btrim(coalesce(p_reference_number, '')), ''),
    btrim(p_note),
    'approved',
    v_actor,
    v_actor,
    now(),
    'GM Working Funds return to Capital Funds'
  )
  returning id into v_id;

  perform private.finance_revised_add_entry(
    p_organization_id,
    v_id,
    'working',
    null,
    'working_to_capital',
    'out',
    v_amount,
    v_business_date,
    null,
    v_actor
  );
  perform private.finance_revised_add_entry(
    p_organization_id,
    v_id,
    'capital',
    null,
    'working_to_capital',
    'in',
    v_amount,
    v_business_date,
    null,
    v_actor
  );

  return v_id;
end;
$function$;

revoke all on function public.create_finance_revised_working_to_capital(uuid, numeric, text, text) from public, anon;
grant execute on function public.create_finance_revised_working_to_capital(uuid, numeric, text, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.review_finance_revised_working_fund_request(p_request_id uuid, p_decision text, p_approved_amount numeric DEFAULT NULL::numeric, p_decision_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_request public.finance_working_fund_requests%rowtype;
  v_transaction_id uuid;
  v_amount numeric;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
begin
  select *
  into v_request
  from public.finance_working_fund_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Working Fund request not found';
  end if;
  if (select auth.uid()) is null
    or not private.finance_revised_is_gm(v_request.organization_id) then
    raise exception 'Only the GM can review Working Fund requests';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'Only pending Working Fund requests can be reviewed';
  end if;
  if v_decision not in ('approved', 'rejected') then
    raise exception 'Unsupported Working Fund request decision';
  end if;
  if v_decision = 'rejected' and nullif(btrim(coalesce(p_decision_note, '')), '') is null then
    raise exception 'A reason is required when rejecting a request';
  end if;


  if v_decision = 'approved' then
    v_amount := round(coalesce(p_approved_amount, v_request.requested_amount), 2);
    if v_amount <= 0 or v_amount > v_request.requested_amount then
      raise exception 'Approved amount must be positive and cannot exceed the request';
    end if;

    update public.finance_working_fund_requests
    set status = 'approved',
        approved_amount = v_amount,
        approved_by = (select auth.uid()),
        approved_at = now(),
        decision_note = nullif(btrim(coalesce(p_decision_note, '')), ''),
        updated_at = now()
    where id = v_request.id;

    insert into public.finance_revised_transactions (
      organization_id,
      transaction_kind,
      project_fund_id,
      working_fund_request_id,
      amount,
      transaction_date,
      category,
      note,
      submitted_by
    )
    values (
      v_request.organization_id,
      'working_fund_support',
      v_request.project_fund_id,
      v_request.id,
      v_amount,
      private.finance_revised_business_date(),
      'Working Fund support',
      coalesce(v_request.note, v_request.purpose),
      v_request.requested_by
    )
    returning id into v_transaction_id;

    update public.finance_working_fund_requests
    set support_transaction_id = v_transaction_id,
        updated_at = now()
    where id = v_request.id;

    perform private.post_finance_revised_transaction(
      v_transaction_id,
      (select auth.uid()),
      p_decision_note
    );
  else
    update public.finance_working_fund_requests
    set status = v_decision,
        approved_amount = null,
        approved_by = (select auth.uid()),
        approved_at = now(),
        decision_note = nullif(btrim(coalesce(p_decision_note, '')), ''),
        updated_at = now()
    where id = v_request.id;
  end if;

  return v_request.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.review_finance_revised_daily_fund_request(p_request_id uuid, p_decision text, p_approved_amount numeric DEFAULT NULL::numeric, p_decision_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_request public.finance_daily_fund_requests%rowtype;
  v_transaction_id uuid;
  v_amount numeric;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
begin
  select *
  into v_request
  from public.finance_daily_fund_requests request
  where request.id = p_request_id
  for update;

  if not found then
    raise exception 'Daily Fund request not found';
  end if;
  if (select auth.uid()) is null
    or not private.finance_revised_is_gm(v_request.organization_id) then
    raise exception 'Only the GM can review Daily Fund requests';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'Only pending Daily Fund requests can be reviewed';
  end if;
  if v_decision not in ('approved', 'rejected') then
    raise exception 'Unsupported Daily Fund request decision';
  end if;
  if v_decision = 'rejected' and nullif(btrim(coalesce(p_decision_note, '')), '') is null then
    raise exception 'A reason is required when rejecting a request';
  end if;


  if v_decision = 'approved' then
    v_amount := round(coalesce(p_approved_amount, v_request.requested_amount), 2);
    if v_amount <= 0 or v_amount > v_request.requested_amount then
      raise exception 'Approved amount must be positive and cannot exceed the request';
    end if;

    update public.finance_daily_fund_requests
    set status = 'approved',
        approved_amount = v_amount,
        approved_by = (select auth.uid()),
        approved_at = now(),
        decision_note = nullif(btrim(coalesce(p_decision_note, '')), ''),
        updated_at = now()
    where id = v_request.id;

    insert into public.finance_revised_transactions (
      organization_id,
      transaction_kind,
      daily_fund_request_id,
      amount,
      transaction_date,
      category,
      note,
      submitted_by
    )
    values (
      v_request.organization_id,
      'daily_fund_allocation',
      v_request.id,
      v_amount,
      v_request.fund_date,
      'Daily Fund allocation',
      coalesce(v_request.note, v_request.purpose),
      v_request.requested_by
    )
    returning id into v_transaction_id;

    perform private.post_finance_revised_transaction(
      v_transaction_id,
      (select auth.uid()),
      p_decision_note
    );
  else
    update public.finance_daily_fund_requests
    set status = v_decision,
        approved_amount = null,
        approved_by = (select auth.uid()),
        approved_at = now(),
        decision_note = nullif(btrim(coalesce(p_decision_note, '')), ''),
        updated_at = now()
    where id = v_request.id;
  end if;

  return v_request.id;
end;
$function$;
