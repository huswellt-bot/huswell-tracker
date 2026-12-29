import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const path = "supabase/migrations/20261229100000_commission_after_production.sql";
const migration = existsSync(new URL(`../${path}`, import.meta.url)) ? read(path) : "";
const workspace = read("components/huswell-workspace.tsx");
const finance = read("components/finance-revised-workspace.tsx");

test("a commission needs an approved quotation and an active Production project", () => {
  const rule = migration.match(/function private\.commission_in_production[\s\S]*?\$\$;/)?.[0] ?? "";
  assert.match(rule, /quotation\.status::text = 'approved'/);
  assert.match(rule, /job\.production_added_at is not null/);
  assert.match(rule, /job\.production_archived_at is null/);
});

test("closed years and paid commissions stay visible", () => {
  const shown = migration.match(/function private\.commission_is_shown[\s\S]*?\$\$;/)?.[0] ?? "";
  assert.match(shown, /p_annual_audit_id is not null/);
  assert.match(shown, /p_status = 'paid'/);
  assert.match(shown, /private\.commission_in_production/);
});

test("every commission list and total uses the same rule", () => {
  for (const name of [
    "public.list_finance_revised_commission_payables(uuid)",
    "public.commission_summary_rows_v3(uuid)",
    "public.get_finance_revised_snapshot(uuid,date,date)",
    "public.list_finance_revised_projects(uuid)",
    "public.shared_kpi_finance_dashboard(uuid,date)",
    "public.sidebar_queue_counts(uuid)",
    "private.annual_audit_overview(uuid)",
  ]) assert.ok(migration.includes(`'${name}'`), name);
  assert.match(migration, /raise exception 'Could not update/);
});

test("payouts are refused when requested, corrected or approved too early", () => {
  assert.match(migration, /before insert or update of status on public\.finance_revised_transactions/);
  assert.match(migration, /new\.status in \('pending', 'approved'\)/);
  assert.match(migration, /not private\.commission_in_production/);
});

test("approving a revised quotation updates the project's contract amount", () => {
  assert.match(migration, /on conflict \(organization_id, quotation_id\) do update\s+set contract_amount = excluded\.contract_amount/);
  assert.match(migration, /project_funds\.annual_audit_id is null/);
});

test("the Commissions pages explain when a commission appears", () => {
  assert.match(workspace, /Your share from approved quotations that are in Production\./);
  assert.match(workspace, /Commission shares from approved quotations that are in Production\./);
  assert.match(workspace, /Your commissions will appear here once the project is in Production\./);
  assert.match(finance, /Commissions appear once the project is in Production\./);
});
