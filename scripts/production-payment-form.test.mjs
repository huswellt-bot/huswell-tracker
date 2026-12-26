import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migration = readFileSync(
  join(root, "supabase", "migrations", "20261210124509_production_payment_forms.sql"),
  "utf8",
);
const storagePermissionMigration = readFileSync(
  join(root, "supabase", "migrations", "20261214090000_fix_production_payment_form_storage_permissions.sql"),
  "utf8",
);
const payrollMigration = readFileSync(
  join(root, "supabase", "migrations", "20261212090000_production_bm_payroll_and_any_day_cashout.sql"),
  "utf8",
);
const productionWorkspace = readFileSync(join(root, "components", "huswell-workspace.tsx"), "utf8");
const financeWorkspace = readFileSync(join(root, "components", "finance-revised-workspace.tsx"), "utf8");
const pdf = readFileSync(join(root, "components", "production-payment-form-pdf.tsx"), "utf8");

test("Production advance requests create private, numbered project payment forms", () => {
  assert.match(migration, /create table if not exists public\.production_payment_forms/);
  assert.match(migration, /HTTP-PA-%s-%s/);
  assert.match(migration, /pg_advisory_xact_lock\(hashtext\(p_organization_id::text \|\| ':payment-form:'/);
  assert.match(migration, /insert into storage\.buckets/);
  assert.match(migration, /'production-payment-forms'/);
  assert.match(migration, /create or replace function public\.attach_production_payment_form_pdf/);
  assert.match(migration, /create or replace function public\.discard_production_payment_form_draft/);
  assert.match(migration, /status = 'awaiting_finance'/);
  assert.match(migration, /request\.payment_form_id/);
  assert.match(migration, /request\.approval_path/);
});

test("Finance cashout operates on complete submitted forms", () => {
  assert.match(migration, /Select the complete payment form/);
  assert.match(migration, /not sibling\.id = any\(v_request_ids\)/);
  assert.match(migration, /create or replace function public\.return_production_payment_form/);
  assert.match(migration, /set status = 'needs_revision'/);
  assert.match(migration, /set status = 'returned'/);
  assert.match(financeWorkspace, /boxMakerPaymentFormGroups/);
  assert.match(financeWorkspace, /Cash out selected forms/);
  assert.match(financeWorkspace, /Return .* for revision/);
  assert.match(financeWorkspace, /Production payment forms/);
});

test("Finance payment-form updates stay RPC-only and refresh without table subscriptions", () => {
  assert.match(financeWorkspace, /client\.rpc\("list_production_payment_forms"/);
  assert.match(financeWorkspace, /const refreshWhenVisible = \(\) =>/);
  assert.match(financeWorkspace, /setInterval\(refreshWhenVisible, 60_000\)/);
  assert.doesNotMatch(financeWorkspace, /table: "production_payment_forms"/);
});

test("Payment-form Storage policies use narrow table access with RLS", () => {
  assert.match(storagePermissionMigration, /grant select \(\s*organization_id,\s*id,\s*requested_by,\s*status,\s*pdf_storage_path\s*\)\s*on public\.production_payment_forms to authenticated/);
  assert.match(storagePermissionMigration, /create policy "production payment forms: storage requester select"/);
  assert.match(storagePermissionMigration, /requested_by = \(select auth\.uid\(\)\)/);
  assert.match(storagePermissionMigration, /create policy "production payment forms: storage authorized select"/);
  assert.match(storagePermissionMigration, /private\.can_view_production\(organization_id\)/);
  assert.doesNotMatch(storagePermissionMigration, /security definer/);
});

test("Incomplete PDF drafts are cleaned up on failure and legacy requests stay out of the Finance queue", () => {
  assert.match(productionWorkspace, /The payment request or PDF could not be saved/);
  assert.match(productionWorkspace, /discard_production_payment_form_draft/);
  assert.match(productionWorkspace, /attach_production_payment_form_pdf/);
  assert.match(migration, /payment_form_id is not null/);
  assert.match(migration, /pdf_storage_path is not null/);
});

test("Finance Box Maker cashout stores the private receipt, or a note when it comes later", () => {
  assert.match(financeWorkspace, /Cashout receipt image/);
  assert.match(financeWorkspace, /callReceiptRpc\(boxMakerCashout\.receiptFile, "cashout_production_box_maker_payments"/);
  assert.match(financeWorkspace, /!boxMakerCashout\.receiptFile && !boxMakerCashout\.note\.trim\(\)/);
  assert.match(migration, /receipt_storage_path/);
  assert.match(migration, /finance_revised_validate_receipt/);
  assert.doesNotMatch(payrollMigration, /extract\(isodow/);
});

test("The generated payment form is a landscape printable PDF with the approved defaults", () => {
  assert.match(pdf, /orientation="landscape"/);
  assert.match(pdf, /PAYMENT FORM/);
  assert.match(pdf, /IN-HOUSE PRODUCTION/);
  assert.match(pdf, /QUEZON CITY/);
  assert.match(pdf, /CONTROL #/);
  assert.match(pdf, /REQUESTED BY:/);
  assert.match(pdf, /FINANCE VERIFIED \/ RECEIVED PAYMENT BY:/);
  // The built-in Helvetica has no peso sign, so the total must use the registered font.
  assert.doesNotMatch(pdf.match(/totalAmount: \{[\s\S]*?\n {2}\},/)?.[0] ?? "Helvetica", /fontFamily: "Helvetica/);
  assert.match(productionWorkspace, /renderProductionPaymentFormPdf\(form\)/);
  assert.match(productionWorkspace, /PRODUCTION_PAYMENT_FORM_BUCKET/);
  assert.match(productionWorkspace, /openFormPdf\(form, \{ download: true \}\)/);
  assert.match(productionWorkspace, /openFormPdf\(form, \{ print: true \}\)/);
  assert.match(productionWorkspace, /BM Payroll/);
  assert.match(productionWorkspace, /Payment Form History/);
});

test("Finance returns the payment form itself, not one of its Box Maker lines", () => {
  const finance = readFileSync(new URL("../components/finance-revised-workspace.tsx", import.meta.url), "utf8");
  assert.match(finance, /setPaymentFormToReturn\(form\.lines\[0\]\)/);
  assert.match(finance, /const formId = textValue\(paymentFormToReturn, "payment_form_id"\);/);
});
