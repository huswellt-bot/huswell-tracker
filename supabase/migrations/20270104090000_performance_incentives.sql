-- The General Manager can add a performance incentive, with a note, to one
-- officer's commission on one project.
--
-- commission_summary_allocations.amount stays the full amount to pay: the
-- commission share plus the incentive. Payouts, balances and totals already read
-- it, so they include the incentive. Only the functions that recalculate a share
-- need to add it again.

create table if not exists public.commission_incentives (
  commission_summary_id uuid not null references public.commission_summaries(id) on delete cascade,
  recipient_user_id uuid not null references auth.users(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  amount numeric(14,2) not null check (amount > 0),
  note text not null check (btrim(note) <> '' and char_length(note) <= 500),
  set_by uuid references auth.users(id) on delete set null,
  set_at timestamptz not null default now(),
  primary key (commission_summary_id, recipient_user_id)
);

create index if not exists commission_incentives_organization_idx on public.commission_incentives (organization_id);
create index if not exists commission_incentives_recipient_idx on public.commission_incentives (recipient_user_id);
create index if not exists commission_incentives_set_by_idx on public.commission_incentives (set_by);

-- Read only through the functions below. A Sales Origin can read the share they
-- pass on to a Sales Agent, but not the note written for the agent.
alter table public.commission_incentives enable row level security;
revoke all on public.commission_incentives from public, anon, authenticated;

create or replace function private.commission_incentive_amount(p_summary_id uuid, p_recipient_user_id uuid)
returns numeric
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select coalesce((
    select incentive.amount from public.commission_incentives incentive
    where incentive.commission_summary_id = p_summary_id
      and incentive.recipient_user_id = p_recipient_user_id
  ), 0);
$function$;

revoke all on function private.commission_incentive_amount(uuid, uuid) from public, anon, authenticated;

-- 1. Recalculating a share keeps the incentive ------------------------------

do $patch$
declare
  v_target record;
  v_definition text;
begin
  for v_target in
    select * from (values
      ('private.sync_commission_plan_allocations()',
       E'    select * into v_row\n    from public.commission_summary_allocations allocation',
       E'    if v_share.amount > 0 then\n      v_share.amount := v_share.amount + private.commission_incentive_amount(new.id, v_share.recipient_user_id);\n    end if;\n    select * into v_row\n    from public.commission_summary_allocations allocation'),
      ('private.upsert_commission_summary_allocation(uuid,uuid,uuid,text,uuid,numeric,numeric)',
       E'begin\n  select * into v_existing',
       E'begin\n  if v_amount > 0 then\n    v_amount := v_amount + private.commission_incentive_amount(p_summary_id, p_recipient_user_id);\n  end if;\n  select * into v_existing')
    ) as target(function_name, anchor, replacement)
  loop
    v_definition := replace(pg_get_functiondef(v_target.function_name::regprocedure), E'\r\n', E'\n');
    continue when position('private.commission_incentive_amount(' in v_definition) > 0;
    if (length(v_definition) - length(replace(v_definition, v_target.anchor, ''))) <> length(v_target.anchor) then
      raise exception 'Could not update %', v_target.function_name;
    end if;
    execute replace(v_definition, v_target.anchor, v_target.replacement);
  end loop;
end;
$patch$;

/* An officer who no longer has a commission on the project has no incentive either. */
create or replace function private.remove_unused_commission_incentives()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
begin
  delete from public.commission_incentives incentive
  where incentive.commission_summary_id = new.id
    and not exists (
      select 1 from public.commission_summary_allocations allocation
      where allocation.commission_summary_id = new.id
        and allocation.recipient_user_id = incentive.recipient_user_id
        and allocation.amount > 0
    );
  return null;
end;
$function$;

revoke all on function private.remove_unused_commission_incentives() from public, anon, authenticated;

-- Triggers run in name order, so this one runs after the shares are recalculated.
drop trigger if exists commission_summary_remove_unused_incentives on public.commission_summaries;
create trigger commission_summary_remove_unused_incentives
after update on public.commission_summaries
for each row execute function private.remove_unused_commission_incentives();

-- 2. What the General Manager calls -----------------------------------------

/* Adds, changes or removes (amount 0) one officer's incentive on one project.
   p_expected_amount is the total the manager was looking at. */
create or replace function public.set_commission_incentive(
  p_allocation_id uuid, p_amount numeric, p_note text, p_expected_amount numeric
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $function$
declare
  v_row public.commission_summary_allocations%rowtype;
  v_amount numeric := coalesce(p_amount, 0);
  v_note text := btrim(coalesce(p_note, ''));
  v_commission numeric;
begin
  -- The lock makes a payout request for this share wait, and the reverse.
  select * into v_row from public.commission_summary_allocations allocation
  where allocation.id = p_allocation_id
    and private.has_text_role(allocation.organization_id, array['super_admin', 'owner', 'admin'])
  for update;
  if not found then
    raise exception 'Only the General Manager can set a performance incentive';
  end if;
  if v_row.annual_audit_id is not null then
    raise exception 'This commission belongs to a closed year and can only be viewed';
  end if;
  if v_row.status = 'paid' then
    raise exception 'This commission is already paid, so its incentive cannot change';
  end if;
  if v_row.status <> 'not_yet_paid' or v_row.amount <= 0 then
    raise exception 'This officer has no commission on this project';
  end if;
  if not private.commission_is_shown(v_row.organization_id, v_row.quotation_id, v_row.annual_audit_id, v_row.status) then
    raise exception 'An incentive can be set only while the project is in Production';
  end if;
  if exists (
    select 1 from public.finance_revised_transactions entry
    where entry.organization_id = v_row.organization_id
      and entry.commission_allocation_id = v_row.id
      and entry.status not in ('rejected', 'voided')
  ) then
    raise exception 'A payout for this commission is already in progress, so its incentive cannot change';
  end if;
  if p_expected_amount is distinct from v_row.amount then
    raise exception 'This commission has changed. Close this window and open it again to see the latest amount';
  end if;
  -- This also refuses values that are not numbers.
  if not (v_amount >= 0 and v_amount <= 999999999) then
    raise exception 'Enter an incentive amount of 0.01 or more';
  end if;
  if v_amount > 0 and round(v_amount, 2) = 0 then
    raise exception 'Enter an incentive amount of 0.01 or more';
  end if;
  v_amount := round(v_amount, 2);

  v_commission := v_row.amount - private.commission_incentive_amount(v_row.commission_summary_id, v_row.recipient_user_id);
  if v_amount = 0 then
    delete from public.commission_incentives incentive
    where incentive.commission_summary_id = v_row.commission_summary_id
      and incentive.recipient_user_id = v_row.recipient_user_id;
  else
    if v_note = '' then
      raise exception 'Add a note for the performance incentive';
    end if;
    if char_length(v_note) > 500 then
      raise exception 'Keep the note to 500 characters or fewer';
    end if;
    insert into public.commission_incentives (
      commission_summary_id, recipient_user_id, organization_id, amount, note, set_by
    ) values (
      v_row.commission_summary_id, v_row.recipient_user_id, v_row.organization_id, v_amount, v_note, (select auth.uid())
    ) on conflict (commission_summary_id, recipient_user_id) do update
      set amount = excluded.amount, note = excluded.note, set_by = excluded.set_by, set_at = now();
  end if;

  update public.commission_summary_allocations
  set amount = v_commission + v_amount
  where id = v_row.id;
end;
$function$;

revoke all on function public.set_commission_incentive(uuid, numeric, text, numeric) from public, anon;
grant execute on function public.set_commission_incentive(uuid, numeric, text, numeric) to authenticated;

-- 3. What the screens show ---------------------------------------------------

/* The Sales Origin passes this share on to a Sales Agent. */
create or replace function private.commission_is_agents(
  p_organization_id uuid, p_quotation_id uuid, p_recipient_user_id uuid, p_allocation_role text
)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select p_allocation_role in ('originating_se', 'self_handled_se') and exists (
    select 1
    from public.sales_agent_leads link
    join public.quotations quotation on quotation.lead_id = link.lead_id and quotation.organization_id = link.organization_id
    where quotation.id = p_quotation_id
      and link.organization_id = p_organization_id
      and link.origin_user_id = p_recipient_user_id
  );
$function$;

revoke all on function private.commission_is_agents(uuid, uuid, uuid, text) from public, anon, authenticated;

do $patch$
declare
  v_definition text;
  v_step record;
begin
  v_definition := replace(pg_get_functiondef('public.commission_summary_rows_v3(uuid)'::regprocedure), E'\r\n', E'\n');
  if position('public.commission_incentives' in v_definition) = 0 then
    for v_step in
      select * from (values
        (E'        ''amount'', allocation.amount,\n',
         E'        ''amount'', allocation.amount,\n        ''incentive_amount'', coalesce(incentive.amount, 0),\n        ''incentive_note'', case when access.can_view_all or not private.commission_is_agents(allocation.organization_id, allocation.quotation_id, allocation.recipient_user_id, allocation.allocation_role) then incentive.note end,\n'),
        (E'  left join public.profiles profile on profile.id = allocation.recipient_user_id\n',
         E'  left join public.profiles profile on profile.id = allocation.recipient_user_id\n  left join public.commission_incentives incentive on incentive.commission_summary_id = allocation.commission_summary_id and incentive.recipient_user_id = allocation.recipient_user_id\n')
      ) as step(anchor, replacement)
    loop
      if (length(v_definition) - length(replace(v_definition, v_step.anchor, ''))) <> length(v_step.anchor) then
        raise exception 'commission_summary_rows_v3 is not the expected version';
      end if;
      v_definition := replace(v_definition, v_step.anchor, v_step.replacement);
    end loop;
    execute v_definition;
  end if;

  -- A new result column needs the function to be created again.
  v_definition := replace(pg_get_functiondef('public.list_finance_revised_commission_payables(uuid)'::regprocedure), E'\r\n', E'\n');
  if position('public.commission_incentives' in v_definition) = 0 then
    for v_step in
      select * from (values
        ('eligibility_note text)', 'eligibility_note text, incentive_amount numeric, incentive_note text)'),
        (E'      else ''Ready for GM approval''\n    end\n',
         E'      else ''Ready for GM approval''\n    end,\n    coalesce(incentive.amount, 0),\n    incentive.note\n'),
        (E'  left join project_ledger ledger\n',
         E'  left join public.commission_incentives incentive\n    on incentive.commission_summary_id = allocation.commission_summary_id\n    and incentive.recipient_user_id = allocation.recipient_user_id\n  left join project_ledger ledger\n')
      ) as step(anchor, replacement)
    loop
      if (length(v_definition) - length(replace(v_definition, v_step.anchor, ''))) <> length(v_step.anchor) then
        raise exception 'list_finance_revised_commission_payables is not the expected version';
      end if;
      v_definition := replace(v_definition, v_step.anchor, v_step.replacement);
    end loop;
    drop function public.list_finance_revised_commission_payables(uuid);
    execute v_definition;
  end if;

  -- The agent and management read the note. The Sales Origin sees only the amount to pass on.
  v_definition := replace(pg_get_functiondef('public.commission_attributions(uuid)'::regprocedure), E'\r\n', E'\n');
  if position('public.commission_incentives' in v_definition) = 0 then
    for v_step in
      select * from (values
        ('recorded_at timestamp with time zone)', 'recorded_at timestamp with time zone, incentive_amount numeric, incentive_note text)'),
        (E'allocation.paid_at, allocation.created_at\n',
         E'allocation.paid_at, allocation.created_at,\n    coalesce(incentive.amount, 0),\n    case when link.agent_user_id = (select auth.uid()) or private.has_text_role(p_organization_id, array[''super_admin'', ''owner'', ''admin'']) then incentive.note end\n'),
        (E'  left join public.profiles agent on agent.id = link.agent_user_id\n',
         E'  left join public.commission_incentives incentive\n    on incentive.commission_summary_id = allocation.commission_summary_id\n    and incentive.recipient_user_id = allocation.recipient_user_id\n  left join public.profiles agent on agent.id = link.agent_user_id\n')
      ) as step(anchor, replacement)
    loop
      if (length(v_definition) - length(replace(v_definition, v_step.anchor, ''))) <> length(v_step.anchor) then
        raise exception 'commission_attributions is not the expected version';
      end if;
      v_definition := replace(v_definition, v_step.anchor, v_step.replacement);
    end loop;
    drop function public.commission_attributions(uuid);
    execute v_definition;
  end if;
end;
$patch$;

revoke all on function public.list_finance_revised_commission_payables(uuid) from public, anon;
grant execute on function public.list_finance_revised_commission_payables(uuid) to authenticated;
revoke all on function public.commission_attributions(uuid) from public, anon;
grant execute on function public.commission_attributions(uuid) to authenticated;

notify pgrst, 'reload schema';
