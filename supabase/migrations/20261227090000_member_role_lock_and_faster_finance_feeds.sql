-- 1. Workspace roles are changed only by the server.
--    A General Manager or Owner could change organization_members directly
--    through the API, and so make themselves Super Admin or remove the Super
--    Admin. The app changes roles only through server routes and database
--    functions, which do not use these policies.
-- 2. The Finance lists check access once for each workspace, not once for each
--    row of every joined table. The same people see the same rows.

drop policy if exists "members: admins update" on public.organization_members;
drop policy if exists "members: admins delete" on public.organization_members;
drop policy if exists "members: owners bootstrap or admins manage" on public.organization_members;
drop policy if exists "members: owners bootstrap" on public.organization_members;

-- The person who creates a workspace becomes its first owner.
create policy "members: owners bootstrap"
on public.organization_members
for insert
to authenticated
with check (
  user_id = (select auth.uid())
  and role::text = 'owner'
  and exists (
    select 1
    from public.organizations o
    where o.id = organization_members.organization_id
      and o.created_by = (select auth.uid())
  )
);

revoke update, delete, truncate on public.organization_members from anon, authenticated;
revoke insert on public.organization_members from anon;

-- These views read as their owner, so each must keep its access check. They are
-- in the private schema, which the API does not serve.
create or replace view private.finance_revised_transaction_rows
with (security_barrier = true) as
select
  txn.id,
  txn.organization_id,
  txn.transaction_kind,
  txn.project_fund_id,
  txn.working_fund_request_id,
  txn.daily_fund_request_id,
  txn.commission_allocation_id,
  txn.reversal_of_transaction_id,
  txn.amount,
  txn.transaction_date,
  txn.period_label,
  coalesce(txn.category, finance_category.name) as category,
  txn.reference_number,
  txn.note,
  txn.status,
  txn.submitted_by,
  txn.submitted_at,
  txn.approved_by,
  txn.approved_at,
  txn.decision_note,
  txn.created_at,
  txn.updated_at,
  fund.project_name,
  fund.client_name,
  quotation.quotation_no,
  request.purpose as working_fund_purpose,
  allocation.recipient_user_id as commission_recipient_user_id,
  coalesce(profile.full_name, 'Sales & Pricing Officer'::text) as commission_recipient_name,
  allocation.allocation_role as commission_allocation_role,
  allocation.share_rate as commission_share_rate,
  coalesce(submitted_profile.full_name, txn.submitted_by::text) as submitted_by_name,
  coalesce(approved_profile.full_name, txn.approved_by::text) as approved_by_name,
  txn.category_id,
  txn.reviewed_by,
  txn.reviewed_at,
  txn.revision_of_transaction_id,
  coalesce(reviewed_profile.full_name, txn.reviewed_by::text) as reviewed_by_name,
  txn.receipt_storage_path,
  txn.receipt_file_name,
  txn.receipt_content_type,
  txn.receipt_file_size,
  txn.source_production_cash_advance_id,
  txn.cancelled_at,
  txn.source_purchase_request_id
from public.finance_revised_transactions txn
left join public.project_funds fund on fund.id = txn.project_fund_id
left join public.quotations quotation on quotation.id = fund.quotation_id
left join public.finance_working_fund_requests request on request.id = txn.working_fund_request_id
left join public.finance_categories finance_category
  on finance_category.id = txn.category_id
  and finance_category.organization_id = txn.organization_id
left join public.commission_summary_allocations allocation
  on allocation.id = txn.commission_allocation_id
  and allocation.organization_id = txn.organization_id
left join public.profiles profile on profile.id = allocation.recipient_user_id
left join public.profiles submitted_profile on submitted_profile.id = txn.submitted_by
left join public.profiles approved_profile on approved_profile.id = txn.approved_by
left join public.profiles reviewed_profile on reviewed_profile.id = txn.reviewed_by
where txn.organization_id in (
  select member.organization_id
  from public.organization_members member
  where member.user_id = (select auth.uid())
    and private.finance_revised_can_operate(member.organization_id)
);

create or replace view private.finance_revised_working_fund_request_rows
with (security_barrier = true) as
select
  request.id,
  request.organization_id,
  request.project_fund_id,
  request.requested_amount,
  request.approved_amount,
  request.status,
  request.purpose,
  request.note,
  request.requested_by,
  request.requested_at,
  request.approved_by,
  request.approved_at,
  request.decision_note,
  request.support_transaction_id,
  request.created_at,
  request.updated_at,
  fund.project_name,
  fund.client_name,
  quotation.quotation_no,
  coalesce(line_summary.breakdown_total, 0::numeric) as breakdown_total,
  coalesce(line_summary.breakdown_line_count, 0::bigint)::integer as breakdown_line_count,
  coalesce(support_summary.outstanding_amount, 0::numeric) as outstanding_amount,
  coalesce(requested_profile.full_name, request.requested_by::text) as requested_by_name,
  coalesce(approved_profile.full_name, request.approved_by::text) as approved_by_name
from public.finance_working_fund_requests request
join public.project_funds fund on fund.id = request.project_fund_id
left join public.quotations quotation on quotation.id = fund.quotation_id
left join lateral (
  select sum(line.amount) as breakdown_total, count(*) as breakdown_line_count
  from public.finance_working_fund_request_lines line
  where line.request_id = request.id
) line_summary on true
left join lateral (
  select round(coalesce(sum(
    case
      when entry.entry_type in ('working_fund_support', 'working_fund_repayment') and entry.direction = 'in' then entry.amount
      when entry.entry_type in ('working_fund_support', 'working_fund_repayment') and entry.direction = 'out' then -entry.amount
      else 0::numeric
    end
  ), 0::numeric), 2) as outstanding_amount
  from public.finance_revised_ledger_entries entry
  join public.finance_revised_transactions transaction on transaction.id = entry.transaction_id
  where entry.organization_id = request.organization_id
    and entry.project_fund_id = request.project_fund_id
    and entry.ledger_type = 'project'
    and transaction.working_fund_request_id = request.id
) support_summary on true
left join public.profiles requested_profile on requested_profile.id = request.requested_by
left join public.profiles approved_profile on approved_profile.id = request.approved_by
where request.organization_id in (
  select member.organization_id
  from public.organization_members member
  where member.user_id = (select auth.uid())
    and private.finance_revised_can_operate(member.organization_id)
);

create or replace view private.finance_revised_daily_fund_request_rows
with (security_barrier = true) as
with readable as materialized (
  select
    member.organization_id,
    private.finance_revised_balance(member.organization_id, 'daily') as shared_pool_balance
  from public.organization_members member
  where member.user_id = (select auth.uid())
    and private.finance_revised_can_operate(member.organization_id)
),
daily_pool_metrics as (
  select
    entry.organization_id,
    round(coalesce(sum(case when entry.entry_type = 'daily_fund_allocation'
      then case when entry.direction = 'in' then entry.amount else -entry.amount end
      else 0::numeric end), 0::numeric), 2) as shared_pool_allocated_amount,
    round(coalesce(sum(case when entry.entry_type = 'operating_cash_out'
      then case when entry.direction = 'out' then entry.amount else -entry.amount end
      else 0::numeric end), 0::numeric), 2) as shared_pool_spent_amount,
    round(coalesce(sum(case when entry.entry_type = 'daily_fund_return'
      then case when entry.direction = 'out' then entry.amount else -entry.amount end
      else 0::numeric end), 0::numeric), 2) as shared_pool_returned_amount
  from public.finance_revised_ledger_entries entry
  where entry.ledger_type = 'daily'
    and entry.organization_id in (select readable.organization_id from readable)
  group by entry.organization_id
)
select
  request.id,
  request.organization_id,
  request.fund_date,
  request.requested_amount,
  request.approved_amount,
  request.returned_amount,
  request.status,
  request.purpose,
  request.note,
  request.requested_by,
  request.requested_at,
  request.approved_by,
  request.approved_at,
  request.decision_note,
  request.created_at,
  request.updated_at,
  coalesce(private.finance_revised_daily_fund_spent(request.organization_id, request.id), 0::numeric) as spent_amount,
  null::numeric as unused_amount,
  coalesce(requested_profile.full_name, request.requested_by::text) as requested_by_name,
  coalesce(approved_profile.full_name, request.approved_by::text) as approved_by_name,
  readable.shared_pool_balance,
  coalesce(pool.shared_pool_allocated_amount, 0::numeric) as shared_pool_allocated_amount,
  coalesce(pool.shared_pool_spent_amount, 0::numeric) as shared_pool_spent_amount,
  coalesce(pool.shared_pool_returned_amount, 0::numeric) as shared_pool_returned_amount
from public.finance_daily_fund_requests request
join readable on readable.organization_id = request.organization_id
left join public.profiles requested_profile on requested_profile.id = request.requested_by
left join public.profiles approved_profile on approved_profile.id = request.approved_by
left join daily_pool_metrics pool on pool.organization_id = request.organization_id;

revoke all on private.finance_revised_transaction_rows,
  private.finance_revised_working_fund_request_rows,
  private.finance_revised_daily_fund_request_rows from public, anon;
grant select on private.finance_revised_transaction_rows,
  private.finance_revised_working_fund_request_rows,
  private.finance_revised_daily_fund_request_rows to authenticated;

create or replace view public.finance_revised_transaction_feed
with (security_invoker = true) as
select * from private.finance_revised_transaction_rows;

create or replace view public.finance_revised_working_fund_request_feed
with (security_invoker = true) as
select * from private.finance_revised_working_fund_request_rows;

create or replace view public.finance_revised_daily_fund_request_feed
with (security_invoker = true) as
select * from private.finance_revised_daily_fund_request_rows;

notify pgrst, 'reload schema';
