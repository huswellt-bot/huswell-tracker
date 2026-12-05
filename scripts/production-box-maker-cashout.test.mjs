import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migration = readFileSync(
  join(root, "supabase", "migrations", "20261204090000_production_box_maker_cashout_and_labor_summary.sql"),
  "utf8",
);
const accessBoundaryMigration = readFileSync(
  join(root, "supabase", "migrations", "20261204235237_hp_operator_production_access_boundary.sql"),
  "utf8",
);
const financeWorkspace = readFileSync(join(root, "components", "finance-revised-workspace.tsx"), "utf8");
const productionWorkspace = readFileSync(join(root, "components", "huswell-workspace.tsx"), "utf8");
const summary = readFileSync(join(root, "components", "labor-payment-summary.tsx"), "utf8");
const workspaceAccess = readFileSync(join(root, "lib", "supabase", "workspace-access.ts"), "utf8");

test("Box Maker cashout is a Finance-only, multi-selection posting boundary", () => {
  assert.match(migration, /create table if not exists public\.production_box_maker_cashout_batches/);
  assert.match(migration, /create or replace function public\.list_finance_production_box_maker_cashout_requests\(/);
  assert.match(migration, /create or replace function public\.cashout_production_box_maker_payments\(\s*p_organization_id uuid,\s*p_request_ids uuid\[\]/);
  assert.match(migration, /private\.finance_revised_is_accountant\(p_organization_id\)/);
  assert.match(migration, /Select Box Maker payments from one project at a time/);
  assert.match(migration, /now\(\) at time zone 'Asia\/Manila'\)\:\:date/);
  assert.match(migration, /transaction_date,\s*category,\s*reference_number,\s*note,\s*source_production_cash_advance_id/);
  assert.match(financeWorkspace, /type CashOutSource = "project" \| "non_project" \| "box_maker"/);
  assert.match(financeWorkspace, /cashout_production_box_maker_payments/);
  assert.match(financeWorkspace, /Select one or more Box Makers from the same project/);
  const boxMakerBranch = financeWorkspace.match(/cashOut\.source === "box_maker" \? \(([\s\S]*?)\) : \(/)?.[1] ?? "";
  assert.ok(boxMakerBranch, "the Finance modal should have a dedicated Box Maker branch");
  assert.doesNotMatch(boxMakerBranch, /Receipt image/);
});

test("Labor Payment Summary is limited to completed cashouts and supports the reference layout", () => {
  assert.match(migration, /create function public\.list_labor_payment_summary_projects\(/);
  assert.match(migration, /request\.cashout_status = 'paid'/);
  assert.match(migration, /create or replace function public\.get_labor_payment_summary\(/);
  assert.match(migration, /'tiers'/);
  assert.match(migration, /'payments'/);
  assert.match(migration, /'total_ca'/);
  assert.match(migration, /'total_po'/);
  assert.match(migration, /'available_ca'/);
  assert.match(migration, /'over_ca'/);
  assert.match(productionWorkspace, /"Labor Payment Summary"/);
  assert.match(productionWorkspace, /<LaborPaymentSummary[\s\S]*organizationId=\{organizationId\}/);
  assert.match(summary, /const matrixDate/);
  assert.match(summary, /TOTAL CA \/ PAID/);
  assert.doesNotMatch(summary, /Completed Box Maker payments grouped by project/);
  assert.match(summary, /Download PDF/);
  assert.match(summary, /maker\.over_ca/);
  assert.match(summary, /OVER CA/);
  assert.match(summary, /const createMatrixRows/);
  assert.match(summary, /PAYMENT SUMMARY/);
  assert.match(summary, /<Text style=\{pdfStyles\.rowLabel\}>PAYMENTS<\/Text>/);
  assert.match(summary, /const makerWidth/);
  assert.doesNotMatch(summary, /PAYMENT ENTRIES/);
  assert.doesNotMatch(summary, /totalLabel: \{ width: "32%"/);
  assert.doesNotMatch(summary, /[ÂÃâ]/);
});

test("Completed payment correction paths stay blocked from generic Finance revision", () => {
  assert.match(migration, /prevent_production_payment_revision_or_void/);
  assert.match(migration, /Box Maker payments require the dedicated audited correction process/);
  assert.match(financeWorkspace, /!textValue\(row, "source_production_cash_advance_id"\)/);
  assert.match(financeWorkspace, /textValue\(selectedTransaction, "status"\) === "approved" && !textValue\(selectedTransaction, "source_production_cash_advance_id"\)/);
});

test("HP Operator cannot inherit Production access from stale capabilities", () => {
  assert.match(accessBoundaryMigration, /member\.role::text <> 'hp_operator'/);
  assert.match(accessBoundaryMigration, /'super_admin', 'owner', 'admin', 'accountant', 'hp_operator'/);
  assert.match(workspaceAccess, /const isHpOperator = membership\.role === "hp_operator"/);
  assert.match(workspaceAccess, /productionApprovalEnabled:\s*!isHpOperator/);
  assert.match(workspaceAccess, /productionOperationsEnabled:\s*\n\s*!isHpOperator/);
  assert.match(productionWorkspace, /const isHpOperator = role === "hp_operator"/);
  assert.match(productionWorkspace, /const canViewProduction =\s*\n\s*!isHpOperator/);
});

test("Box Maker payment review stays GM-only while management retains view access", () => {
  assert.match(productionWorkspace, /canReviewCashAdvances = false/);
  assert.match(productionWorkspace, /View-only management access/);
  assert.match(productionWorkspace, /Only the General Manager can review Box Maker payments/);
  assert.match(productionWorkspace, /<X size=\{14\} \/> Reject request/);
  assert.match(productionWorkspace, /canReviewCashAdvances=\{role === "admin"\}/);
});

test("Payment History separates paid and awaiting-cashout requests", () => {
  assert.match(productionWorkspace, /cashAdvanceHistoryStatus, setCashAdvanceHistoryStatus\] = useState\("awaiting_cashout"\)/);
  assert.match(productionWorkspace, /cashAdvanceHistoryStatus === "paid"/);
  assert.match(productionWorkspace, /cashAdvanceHistoryStatus === "awaiting_cashout"/);
  assert.match(productionWorkspace, /<option value="paid">Paid<\/option>/);
  assert.match(productionWorkspace, /<option value="awaiting_cashout">Awaiting cashout<\/option>/);
});

test("Labor Payment Summary refreshes after approval and cashout changes", () => {
  assert.match(summary, /channel\(`labor-payment-summary:\$\{organizationId\}`\)/);
  assert.match(summary, /table: "production_cash_advance_requests"/);
  assert.match(summary, /table: "finance_revised_transactions"/);
  assert.match(summary, /if \(selectedProjectId\) await loadSummary\(selectedProjectId\)/);
  assert.match(accessBoundaryMigration, /tablename = 'finance_revised_transactions'/);
});
