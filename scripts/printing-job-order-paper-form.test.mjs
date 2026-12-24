import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read(
  "../supabase/migrations/20261222090000_printing_job_order_paper_form.sql",
);
const workspace = read("../components/printing-workspace.tsx");
const signatureRoute = read("../app/api/super-admin/users/signature/route.ts");
const console_ = read("../components/super-admin-console.tsx");

const fn = (name) => {
  const start = migration.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name + " is defined");
  return migration.slice(start, migration.indexOf("$$;", start));
};

test("Job Orders store how the client was entered and the signatories", () => {
  assert.match(migration, /add column if not exists client_entry text/);
  assert.match(migration, /client_entry in \('lead', 'manual'\)/);
  for (const column of [
    "prepared_by_signature_url",
    "operated_by_name",
    "operated_by_signature_url",
  ]) {
    assert.match(migration, new RegExp("add column if not exists " + column + " text"));
  }
});

test("save accepts manual client details with server-side limits", () => {
  const save = fn("public.save_printing_job_request_with_lead");
  assert.match(save, /p_client_entry text default null/);
  assert.match(save, /v_client_entry = 'manual' and p_lead_id is not null/);
  assert.match(save, /length\(v_client_name\) > 200/);
  assert.match(save, /length\(v_delivery_address\) > 500/);
  assert.match(save, /customer_id = case when v_client_entry = 'manual' then null/);
  assert.match(
    migration,
    /drop function if exists public\.save_printing_job_request_with_lead\(uuid, uuid, uuid, text, text, text, text, jsonb, text\)/,
  );
  assert.match(
    migration,
    /grant execute on function public\.save_printing_job_request_with_lead\(uuid, uuid, uuid, text, text, text, text, jsonb, text, text\)\s+to authenticated/,
  );
});

test("submit allows manual clients and snapshots the requestor signature", () => {
  const submit = fn("public.submit_printing_job_request");
  assert.match(submit, /elsif v_request\.client_entry = 'manual' then/);
  assert.match(submit, /Select a Client \/ Company from Leads before submitting/);
  assert.match(submit, /Complete the Client Name, Company Name, and Contact Number/);
  assert.match(submit, /prepared_by_signature_url = v_signature/);
  assert.match(submit, /operated_by_name = null/);
  assert.match(submit, /operated_by_signature_url = null/);
});

test("approval snapshots the operator name and signature", () => {
  const review = fn("public.review_printing_job_request");
  assert.match(review, /Only the HP Operator or authorized General Manager can review/);
  assert.match(review, /operated_by_name = case when v_next_status = 'approved'/);
  assert.match(review, /operated_by_signature_url = case when v_next_status = 'approved'/);
});

test("the Product Specifications table is fixed to the four defaults", () => {
  const update = fn("public.update_printing_form_schema");
  assert.match(update, /raise exception 'The Product Specifications table is fixed/);
  assert.match(
    migration,
    /revoke execute on function public\.update_printing_form_schema\(uuid, integer, jsonb\)\s+from public, anon, authenticated/,
  );
  assert.match(migration, /set is_active = false[\s\S]*where not column_def\.is_system/);
  assert.match(migration, /\('description', 'Description', 10\)/);
  assert.match(migration, /\('remarks', 'Remarks', 40\)/);
});

test("approved Job Orders are backfilled without reordering the queue", () => {
  assert.match(migration, /disable trigger printing_job_requests_updated_at/);
  assert.match(migration, /enable trigger printing_job_requests_updated_at/);
  assert.match(migration, /where request\.status = 'approved'/);
});

test("the form offers Leads or Manual entry and no table editor", () => {
  assert.match(workspace, /Select from Leads/);
  assert.match(workspace, /Manual entry/);
  assert.match(workspace, /p_client_entry: formDraft\.clientEntry/);
  assert.match(workspace, /clientEntry: ClientEntry/);
  assert.match(workspace, /readOnly=\{!isManual\}/);
  assert.doesNotMatch(workspace, /SchemaEditor|update_printing_form_schema|Edit table|openSchemaEditor/);
  assert.match(workspace, /create_printing_unit_option/);
});

test("Super Admin can save a signature for every Printing role", async () => {
  const { canHaveSignature } = await import("../lib/signature-roles.ts");
  for (const role of [
    "project_manager", "admin", "sales_pricing_officer", "accountant",
    "hp_operator", "sales", "production", "warehouse", "payroll", "viewer",
  ]) {
    assert.equal(canHaveSignature(role), true, role);
  }
  for (const role of ["owner", "super_admin", "lead_coordinator", "", "anything"]) {
    assert.equal(canHaveSignature(role), false, role);
  }
  assert.match(signatureRoute, /canHaveSignature\(membership\.role\)/);
  assert.match(signatureRoute, /signature-\$\{Date\.now\(\)\}/);
  assert.match(console_, /canHaveSignature\(editValues\.role\)/);
  assert.match(console_, /canHaveSignature\(values\.role\)/);
});
