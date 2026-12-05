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

test("Completed and Delivered Production projects are read-only", () => {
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
  assert.match(
    workspace,
    /label=\{canEdit && !isFinalProductionStage\(project\) \? "Manage Production Details" : "View Production Details"\}/,
  );
  assert.match(workspace, /const detailsCanEdit = canManageProductionDetails\(\);/);
  assert.match(workspace, /\{detailsCanEdit && boxMakerEditor && \(/);
  assert.match(workspace, /canManage=\{detailsCanEdit\}/);
  assert.match(workspace, /project\.status_key === "completed"/);
});

test("Completed Production projects can return to Active without changing linked CRM or Calendar state", () => {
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
  assert.match(workspace, /return_production_project_to_active/);
  assert.match(workspace, /Return to Active/);
  assert.match(workspace, /Linked Project Calendar completion and CRM status will remain unchanged/);
});

test("Production delivery allows a missing receipt and supports one permanent follow-up upload", () => {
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
  assert.match(workspace, /Proof of Delivery is required\./);
  assert.match(workspace, /Client Payment Receipt <span className=.*optional/);
  assert.match(workspace, /add_production_project_payment_receipt/);
  assert.match(workspace, /AlertTriangle/);
  assert.match(workspace, /deliveredMonthFilter/);
  assert.match(workspace, /Delivered project month and year/);
  assert.match(workspace, /All months and years/);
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
  assert.match(
    workspace,
    /production-monitoring:\$\{orgId\}/,
  );
  assert.match(
    workspace,
    /table: "production_jobs"[\s\S]*filter: `organization_id=eq\.\$\{orgId\}`/,
  );
  assert.match(workspace, /isProductionProjectOverdue/);
  assert.match(workspace, /Overdue/);
  assert.match(workspace, /Please log in again to continue\./);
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
  assert.match(workspace, /cashAdvanceAutoApprove = role === "admin";/);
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

test("General Manager cash advances approve without posting until Finance cashout", () => {
  assert.match(
    productionBoxMakerCashoutMigration,
    /v_auto_approve boolean := private\.has_general_manager_role\(p_organization_id\);/,
  );
  assert.match(productionBoxMakerCashoutMigration, /organization_id, production_job_id, assignment_id, project_fund_id,\s*requested_amount, approved_amount, status, request_note/);
  assert.match(productionBoxMakerCashoutMigration, /p_organization_id, v_job\.id, v_assignment\.id, null,\s*v_amount,\s*case when v_auto_approve then v_amount else null end,\s*case when v_auto_approve then 'approved' else 'pending' end/);
  assert.match(productionBoxMakerCashoutMigration, /cashout_status = case when v_request\.project_fund_id is null then 'awaiting_cashout' else 'paid' end/);
  assert.match(productionBoxMakerCashoutMigration, /create or replace function public\.cashout_production_box_maker_payments\(/);
  assert.match(productionBoxMakerCashoutMigration, /daily_fund_transaction_id = v_transaction_id/);
  assert.match(productionBoxMakerCashoutMigration, /Finance cashout for approved Box Maker payment/);
  assert.match(accessMigration, /You cannot approve your own payment request/);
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
