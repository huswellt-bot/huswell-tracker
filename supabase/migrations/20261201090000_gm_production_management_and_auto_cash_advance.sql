-- Allow the delegated General Manager to operate Production without changing
-- the account's primary role. GM-created Box Maker cash advances are posted
-- immediately; requests from other Production users keep the GM review flow.

begin;

create or replace function private.has_production_operations(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    join public.production_operations_permissions permission
      on permission.organization_id = member.organization_id
     and permission.user_id = member.user_id
     and permission.is_active
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text <> all (array['super_admin', 'owner', 'accountant'])
      and not exists (
        select 1
        from public.organization_member_capabilities capability
        where capability.organization_id = member.organization_id
          and capability.user_id = member.user_id
          and capability.capability::text = 'revised_finance'
      )
  );
$$;

revoke all on function private.has_production_operations(uuid) from public, anon;
grant execute on function private.has_production_operations(uuid) to authenticated;

create or replace function public.request_production_cash_advance(
  p_organization_id uuid,
  p_assignment_id uuid,
  p_requested_amount numeric,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_assignment public.production_box_maker_assignments%rowtype;
  v_job public.production_jobs%rowtype;
  v_amount numeric(14,2) := round(coalesce(p_requested_amount, 0), 2);
  v_remaining numeric(14,2);
  v_daily_available numeric(14,2);
  v_id uuid;
  v_transaction_id uuid;
  v_auto_approve boolean := private.has_text_role(p_organization_id, array['admin']);
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if v_amount <= 0 then
    raise exception 'Payment request must be greater than zero';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null
    or length(btrim(p_note)) > 2000 then
    raise exception 'A payment remark between 1 and 2000 characters is required';
  end if;

  select * into v_assignment
  from public.production_box_maker_assignments assignment
  where assignment.id = p_assignment_id
    and assignment.organization_id = p_organization_id
    and assignment.is_active
  for update;
  if not found then
    raise exception 'Box Maker assignment not found or already archived';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));

  select * into v_job
  from public.production_jobs job
  where job.id = v_assignment.production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;

  if exists (
    select 1
    from public.production_cash_advance_requests request
    where request.assignment_id = v_assignment.id
      and request.status = 'pending'
  ) then
    raise exception 'This Box Maker already has a payment request awaiting approval';
  end if;

  v_remaining := round(v_assignment.labor_cost - v_assignment.cash_advance, 2);
  if v_amount > v_remaining + 0.001 then
    raise exception 'Payment cannot exceed the Box Maker balance';
  end if;

  v_daily_available := private.production_daily_fund_available(p_organization_id);
  if v_daily_available + 0.001 < v_amount then
    raise exception 'Daily Fund has insufficient available balance for this payment';
  end if;

  insert into public.production_cash_advance_requests (
    organization_id, production_job_id, assignment_id, project_fund_id,
    requested_amount, request_note, requested_by
  )
  values (
    p_organization_id, v_job.id, v_assignment.id, null,
    v_amount, btrim(p_note), (select auth.uid())
  )
  returning id into v_id;

  if v_auto_approve then
    -- The request was reserved above. Exclude this row while rechecking the
    -- available Daily Fund before posting the immediate GM transaction.
    v_daily_available := private.production_daily_fund_available(
      p_organization_id,
      v_id
    );
    if v_daily_available + 0.001 < v_amount then
      raise exception 'Daily Fund has insufficient available balance for this payment';
    end if;
    if exists (
      select 1
      from public.finance_revised_transactions transaction_row
      where transaction_row.source_production_cash_advance_id = v_id
    ) then
      raise exception 'This payment has already been posted to the Daily Fund';
    end if;

    insert into public.finance_revised_transactions (
      organization_id,
      transaction_kind,
      amount,
      transaction_date,
      category,
      note,
      source_production_cash_advance_id,
      submitted_by
    )
    values (
      p_organization_id,
      'operating_cash_out',
      v_amount,
      current_date,
      'Box Maker Payment - Daily Fund Cash Out',
      btrim(p_note),
      v_id,
      (select auth.uid())
    )
    returning id into v_transaction_id;

    perform private.post_finance_revised_transaction_pool_v2(
      v_transaction_id,
      (select auth.uid()),
      'Automatically approved for General Manager Production Operations'
    );

    update public.production_box_maker_assignments assignment
    set cash_advance = round(assignment.cash_advance + v_amount, 2),
        updated_by = (select auth.uid())
    where assignment.id = v_assignment.id;

    update public.production_cash_advance_requests request
    set status = 'approved',
        approved_amount = v_amount,
        daily_fund_transaction_id = v_transaction_id,
        decided_by = (select auth.uid()),
        decided_at = now(),
        decision_note = 'Automatically approved for General Manager Production Operations',
        updated_at = now()
    where request.id = v_id;
  end if;

  return v_id;
end;
$$;

commit;
