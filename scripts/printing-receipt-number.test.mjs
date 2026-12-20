import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261219090000_printing_receipt_numbers.sql");
const workspace = read("../components/printing-workspace.tsx");
const pdf = read("../lib/printing-job-order-pdf.ts");
const route = read("../app/api/printing-job-order-pdf/route.ts");

test("the database issues the receipt number on approval and never changes it", () => {
  assert.match(migration, /before insert or update on public\.printing_job_requests/);
  assert.match(migration, /new\.receipt_no := old\.receipt_no/);
  assert.match(migration, /new\.status = 'approved' and new\.receipt_no is null/);
  assert.match(migration, /format\('PR-%s-%s'/);
  assert.match(migration, /unique index[^;]*\(organization_id, receipt_no\)/);
});

test("Printing has no prices or separate receipt", () => {
  for (const source of [migration, workspace, pdf, route]) {
    assert.doesNotMatch(source, /unit_price|total_amount|printing_receipts|receiptId|formatPeso/);
  }
});

test("History lists approved orders with search and a PDF button", () => {
  assert.match(workspace, /History/);
  assert.match(workspace, /request\.status === "approved"/);
  assert.match(workspace, /Search receipt, Job Order, client, or company/);
  assert.match(workspace, /No matching orders\./);
  assert.match(workspace, /<ActionIcon label="Open PDF"/);
});

test("the Job Order PDF shows the receipt number", () => {
  assert.match(route, /receipt_no/);
  assert.match(pdf, /Receipt No\./);
});
