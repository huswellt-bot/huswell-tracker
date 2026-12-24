import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const accessMigration = readFileSync(
  join(root, "supabase", "migrations", "20261126120000_production_access_payment_status_fixes.sql"),
  "utf8",
);
const gmProductionMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261201090000_gm_production_management_and_auto_cash_advance.sql",
  ),
  "utf8",
);
const productionProjectApprovalDateMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261201140000_production_project_approval_date.sql",
  ),
  "utf8",
);
const productionFinalStageMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261201150000_production_final_stage_guards.sql",
  ),
  "utf8",
);
const productionPaymentReceiptMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261201160000_production_payment_receipt_follow_up.sql",
  ),
  "utf8",
);
const productionReturnToActiveMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261201170000_production_project_return_to_active.sql",
  ),
  "utf8",
);
const productionBoxMakerCashoutMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261204090000_production_box_maker_cashout_and_labor_summary.sql",
  ),
  "utf8",
);
const productionBoxTrackingMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261210124451_production_box_tracking_and_direct_finance_advances.sql",
  ),
  "utf8",
);
const productionBoxBoundaryMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261210124501_production_box_active_boundaries.sql",
  ),
  "utf8",
);
const productionCompletionMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261210125756_production_completion_and_finance_receipts.sql",
  ),
  "utf8",
);
const productionFinanceHardeningMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261210144840_production_finance_monitoring_hardening.sql",
  ),
  "utf8",
);
const productionPaymentFormsMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261210124509_production_payment_forms.sql",
  ),
  "utf8",
);
const printingJobOrderMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261203090000_printing_job_request_workflow.sql",
  ),
  "utf8",
);
const productionMonitoringReliabilityMigration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261202090000_production_monitoring_reliability.sql",
  ),
  "utf8",
);
const costingMigration = readFileSync(
  join(root, "supabase", "migrations", "20261126120001_optimize_quotation_costing_read_policies.sql"),
  "utf8",
);
const workspace = readFileSync(join(root, "components", "huswell-workspace.tsx"), "utf8");
const financeWorkspace = readFileSync(join(root, "components", "finance-revised-workspace.tsx"), "utf8");

test("Production project options include the quotation approval date", () => {
  assert.match(productionProjectApprovalDateMigration, /approved_at timestamptz/);
  assert.match(productionProjectApprovalDateMigration, /quotation\.approved_at/);
  assert.match(workspace, /date: project\.approved_at \? day\(project\.approved_at\) : undefined/);
});

test("Production visibility remains limited to approved users", () => {
  assert.match(accessMigration, /create or replace function private\.can_view_production/);
  assert.match(accessMigration, /member\.role::text = any \(array\['super_admin', 'owner', 'admin', 'accountant'\]\)/);
  assert.match(accessMigration, /organization_member_capabilities/);
  assert.match(accessMigration, /production_operations_permissions/);
  assert.match(accessMigration, /revoke all on function private\.can_view_production\(uuid\) from public, anon/);
  assert.match(workspace, /const canViewProduction =\s*\n\s*!isHpOperator && \(isManagementRole \|\| hasInternalFinanceAccess \|\| productionOperationsEnabled\)/);
});

test("Production tiers and statuses enforce the reviewed lifecycle rules", () => {
  assert.match(accessMigration, /where percentage <> trunc\(percentage\)/);
  assert.match(accessMigration, /Tier percentage must be a whole number greater than 0/);
  assert.match(accessMigration, /Built-in Production statuses cannot be edited/);
  assert.match(accessMigration, /Completed and Delivered projects are final and cannot be removed/);
});

test("Production separates active and completed projects while keeping historical stages out of the workflow", () => {
  assert.match(productionFinalStageMigration, /private\.assert_production_project_editable/);
  assert.match(productionFinalStageMigration, /Final Production stages are read-only/);
  assert.match(
    productionFinalStageMigration,
    /production_box_maker_assignments_final_stage_guard/,
  );
  assert.match(
    productionFinalStageMigration,
    /production_assignment_tiers_final_stage_guard/,
  );
  assert.match(
    productionFinalStageMigration,
    /production_cash_advance_requests_final_stage_guard/,
  );
  assert.match(workspace, /title="Projects"/);
  assert.doesNotMatch(workspace, /productionStageLabels/);
  assert.match(workspace, /<ActionIcon label="Manage"[\s\S]{0,300}openProductionDetails\(project\)/);
  assert.match(workspace, /const detailsCanEdit = canManageProductionDetails\(\);/);
  assert.match(workspace, /\{detailsCanEdit && boxMakerEditor && \(/);
  assert.match(workspace, /const visibleActiveProductionProjects = activeProjects\.filter/);
  assert.match(workspace, /const visibleCompletedProductionProjects = activeProjects\.filter/);
  assert.match(workspace, /productionProjectTab === "completed"/);
  assert.doesNotMatch(workspace, /Manage Box Makers/);
  assert.match(workspace, /label=\{`Edit Box Maker \$\{boxMaker\.name\}`\}/);
  assert.match(workspace, /Mark Production Complete/);
  assert.equal((workspace.match(/Mark Production Complete/g) ?? []).length, 1);
  assert.match(productionCompletionMigration, /create or replace function public\.complete_production_operator_project\(/);
  assert.match(productionCompletionMigration, /Every assigned box quantity must be complete first/);
  assert.match(productionCompletionMigration, /production_completed_at/);
  assert.match(productionCompletionMigration, /Production Completed/);
  assert.match(productionFinanceHardeningMigration, /production_archived_at is null/);
  assert.match(productionFinanceHardeningMigration, /Every active Box Maker assignment must have at least one box/);
  assert.doesNotMatch(workspace, /<Button[^>]*>\s*Deliver\s*<\/Button>/);
});

test("Legacy stage migrations remain available for historical records without a new Production stage control", () => {
  assert.match(
    productionReturnToActiveMigration,
    /create or replace function public\.return_production_project_to_active\(/,
  );
  assert.match(
    productionReturnToActiveMigration,
    /v_job\.status = 'delivered'::public\.production_status/,
  );
  assert.match(
    productionReturnToActiveMigration,
    /legacy_status = 'queued'::public\.production_status[\s\S]*status_type\.is_active/,
  );
  assert.match(
    productionReturnToActiveMigration,
    /status = 'queued'::public\.production_status,[\s\S]*completed_at = null,[\s\S]*completed_by = null/,
  );
  assert.match(productionReturnToActiveMigration, /'project_returned_to_active'/);
  assert.match(
    productionReturnToActiveMigration,
    /revoke all on function public\.return_production_project_to_active\(uuid, uuid\)/,
  );
  assert.doesNotMatch(workspace, /productionStageLabels/);
  assert.doesNotMatch(workspace, /return_production_project_to_active/);
});

test("Production boxes track progress, GM edits, and direct Finance advances", () => {
  assert.match(productionBoxTrackingMigration, /create table if not exists public\.production_box_maker_boxes/);
  assert.match(productionBoxTrackingMigration, /completed_quantity integer not null default 0/);
  assert.match(productionBoxTrackingMigration, /generated always as \(round\(quantity::numeric \* labor_cost, 2\)\)/);
  assert.match(productionBoxTrackingMigration, /create table if not exists public\.production_box_edit_requests/);
  assert.match(productionBoxTrackingMigration, /create or replace function public\.update_production_box_progress/);
  assert.match(productionBoxTrackingMigration, /create or replace function public\.submit_production_box_edit_request/);
  assert.match(productionBoxTrackingMigration, /create or replace function public\.review_production_box_edit_request/);
  assert.match(productionBoxTrackingMigration, /create or replace function public\.request_production_box_advances/);
  assert.match(productionBoxTrackingMigration, /approval_path.*direct_finance/);
  assert.match(productionBoxTrackingMigration, /v_amount, v_amount, 'approved', 'direct_finance'/);
  assert.match(productionBoxBoundaryMigration, /guard_production_box_job_active/);
  assert.match(productionBoxBoundaryMigration, /production_box_maker_boxes_active_job_guard/);
  assert.match(productionBoxBoundaryMigration, /production_box_edit_requests_active_job_guard/);
  assert.match(workspace, /Box Makers/);
  assert.match(workspace, /Add another box/);
  assert.match(workspace, /Update progress/);
  assert.match(workspace, /const submitAdvanceRequest = async \(\) =>/);
  assert.match(workspace, /client\.rpc\("request_production_box_advances"/);
  assert.match(workspace, /Confirm requests/);
  assert.match(workspace, /Request Advance Payment/);
  assert.match(workspace, /directly to Finance; GM payment approval is not required/);
});

test("Historical delivery receipt data remains readable without restoring delivery stages", () => {
  assert.match(
    productionPaymentReceiptMigration,
    /p_payment_receipt_storage_path is null[\s\S]*p_payment_receipt_file_name is null[\s\S]*p_payment_receipt_content_type is null[\s\S]*p_payment_receipt_file_size is null/,
  );
  assert.match(
    productionPaymentReceiptMigration,
    /create or replace function public\.add_production_project_payment_receipt\(/,
  );
  assert.match(productionPaymentReceiptMigration, /v_job\.status <> 'delivered'::public\.production_status/);
  assert.match(productionPaymentReceiptMigration, /v_job\.payment_receipt_storage_path is not null/);
  assert.match(productionPaymentReceiptMigration, /select \* into v_job[\s\S]*for update;/);
  assert.doesNotMatch(workspace, /add_production_project_payment_receipt/);
  assert.doesNotMatch(workspace, /openDeliveryEvidence/);
  assert.match(workspace, /Proof of Delivery/);
  assert.match(workspace, /record_production_delivery/);
  assert.doesNotMatch(workspace, /Save and deliver/);
});

test("Production completion keeps delivery open and Finance receives only complete payment forms", () => {
  assert.match(productionCompletionMigration, /production_completed_at is null/);
  assert.match(productionCompletionMigration, /production_completed_at is not null/);
  assert.match(productionCompletionMigration, /production_payment_form_open_job_guard/);
  assert.match(productionCompletionMigration, /production_cash_advance_open_job_guard/);
  assert.match(productionCompletionMigration, /box_maker_payments/);
  assert.match(productionCompletionMigration, /pdf_storage_path is not null/);
  assert.match(workspace, /Assigned quantity/);
  assert.match(workspace, /Retry/);
  assert.match(workspace, /Mark Production Complete/);
  assert.match(workspace, /Delivery can still be recorded in partial batches/);
});

test("Finance cashout requires a private receipt for each Box Maker batch", () => {
  assert.match(productionPaymentFormsMigration, /receipt_storage_path/);
  assert.match(productionPaymentFormsMigration, /finance_revised_validate_receipt/);
  assert.match(productionPaymentFormsMigration, /payment_form_id is not null/);
  assert.match(workspace, /box_maker_payments/);
});

test("Production payment workflows lock active projects and cancel pending requests on archive", () => {
  assert.match(accessMigration, /status = 'cancelled'/);
  assert.match(accessMigration, /Request cancelled because the Production project was removed/);
  assert.match(accessMigration, /The Production project is no longer active/);
  assert.match(accessMigration, /select \* into v_job[\s\S]*for update;/);
});

test("Production Monitoring stays current, flags overdue work, and preserves historical due-date gaps", () => {
  assert.match(
    productionMonitoringReliabilityMigration,
    /production_jobs_active_due_date_required/,
  );
  assert.match(
    productionMonitoringReliabilityMigration,
    /coalesce\(status::text, ''\) in \('delivered', 'cancelled', 'archived'\)/,
  );
  assert.match(workspace, /isProductionProjectOverdue/);
  assert.match(workspace, /Overdue/);
  assert.match(workspace, /Please log in again to continue\./);
  assert.doesNotMatch(workspace, /\.channel\(`production-monitoring:/);
  assert.match(workspace, /window\.setInterval\(refreshWhenVisible, 30_000\)/);
});

test("Finance monitoring uses bounded activity queries, polling, and pagination", () => {
  assert.match(financeWorkspace, /type FinanceDataPeriod = "month" \| "all"/);
  assert.match(financeWorkspace, /orPending\("transaction_date", dataWindow\.start, dataWindow\.nextStart\)/);
  assert.match(financeWorkspace, /orPending\("requested_at", dataWindow\.startAt, dataWindow\.nextStartAt\)/);
  assert.match(financeWorkspace, /orPending\("fund_date", dataWindow\.start, dataWindow\.nextStart\)/);
  assert.doesNotMatch(financeWorkspace, /\.channel\(`finance-box-maker-cashout:/);
  assert.match(financeWorkspace, /window\.setInterval\(refreshWhenVisible, 60_000\)/);
  assert.match(financeWorkspace, /<FinanceTable/);
  assert.match(readFileSync(new URL("../components/finance-table.tsx", import.meta.url), "utf8"), /<TablePagination/);
});

test("Production return notes and the labor summary RPC remain authenticated-only", () => {
  assert.match(workspace, /Finance returned this form:/);
  assert.match(productionFinanceHardeningMigration, /revoke all on function public\.list_labor_payment_summary_projects\(uuid\) from public, anon/);
  assert.match(productionFinanceHardeningMigration, /grant execute on function public\.list_labor_payment_summary_projects\(uuid\) to authenticated/);
});

test("General Manager Production work stays distinct from management view access", () => {
  assert.match(
    gmProductionMigration,
    /member\.role::text <> all \(array\['super_admin', 'owner', 'accountant'\]\)/,
  );
  assert.match(
    workspace,
    /const productionViewOnly = isManagementRole \|\| hasInternalFinanceAccess;/,
  );
  assert.match(workspace, /const canEditProduction =\s+!isHpOperator && \(role === "admin" \|\| \(productionOperationsEnabled && !productionViewOnly\)\);/);
  assert.match(workspace, /const submitAdvanceRequest = async \(\) =>/);
  assert.doesNotMatch(workspace, /const cashAdvanceAutoApprove = role === "admin";/);
  const productionOperationsHelper = productionBoxMakerCashoutMigration.match(
    /create or replace function private\.has_production_operations\([\s\S]*?revoke all on function private\.has_production_operations\(uuid\)/,
  )?.[0] ?? "";
  assert.ok(productionOperationsHelper, "the Production Operations helper should be present");
  assert.match(
    productionBoxMakerCashoutMigration,
    /create or replace function private\.has_general_manager_role\([\s\S]*?member\.role::text = 'admin'/,
  );
  assert.match(productionOperationsHelper, /private\.has_general_manager_role\(p_organization_id\)/);
  assert.doesNotMatch(productionOperationsHelper, /private\.has_text_role/);
});

test("Project advances create a complete payment form for Finance without GM payment approval", () => {
  assert.match(productionPaymentFormsMigration, /create function public\.request_production_box_advances\(/);
  assert.match(productionPaymentFormsMigration, /status = 'awaiting_finance'/);
  assert.match(productionPaymentFormsMigration, /payment_form_id/);
  assert.match(workspace, /Finance cashout/);
  assert.match(workspace, /Daily Fund is deducted only when Finance completes the cashout/);
});

test("Printing form system columns and realtime updates remain protected", () => {
  assert.match(printingJobOrderMigration, /'is_system', column_def\.is_system/);
  assert.match(
    printingJobOrderMigration,
    /Built-in Product Specifications columns cannot change type/,
  );
  assert.match(
    printingJobOrderMigration,
    /Built-in Product Specifications columns cannot change required status/,
  );
  assert.match(
    printingJobOrderMigration,
    /Built-in Product Specifications columns cannot be removed/,
  );
  assert.match(
    printingJobOrderMigration,
    /alter publication supabase_realtime add table public\.printing_job_requests/,
  );
  assert.match(
    productionBoxMakerCashoutMigration,
    /alter publication supabase_realtime add table public\.production_cash_advance_requests/,
  );
});

test("quotation costing reads use one guarded helper per costing table", () => {
  assert.match(costingMigration, /create or replace function private\.can_read_price_quotation_costing/);
  assert.match(costingMigration, /security definer/);
  assert.equal((costingMigration.match(/create policy .*authorized read/g) ?? []).length, 3);
  assert.match(costingMigration, /private\.can_read_price_quotation_costing\(/);
  assert.match(costingMigration, /grant execute on function private\.can_read_price_quotation_costing\(uuid, uuid\)\s+to authenticated/);
});

test("Adding a Production project saves its due date together with the added marker", () => {
  const migration = readFileSync(
    join(root, "supabase", "migrations", "20261217024459_fix_add_production_project_due_date.sql"),
    "utf8",
  );
  const insert = migration.match(/insert into public\.production_jobs \([\s\S]*?returning id into v_job_id;/)?.[0] ?? "";
  const update = migration.match(/update public\.production_jobs\s+set [\s\S]*?where id = v_job\.id/)?.[0] ?? "";
  for (const statement of [insert, update]) {
    assert.match(statement, /production_added_at/);
    assert.match(statement, /production_project_due_date/);
  }
  assert.doesNotMatch(migration, /public\.add_production_operator_project\(p_organization_id, p_quotation_id\)/);
  assert.doesNotMatch(migration, /drop constraint/);
});
