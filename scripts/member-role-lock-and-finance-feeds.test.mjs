import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const migration = read("supabase/migrations/20261227090000_member_role_lock_and_faster_finance_feeds.sql");
const workspace = read("components/huswell-workspace.tsx");
const finance = read("components/finance-revised-workspace.tsx");

test("workspace roles cannot be changed directly through the API", () => {
  assert.match(migration, /drop policy if exists "members: admins update"/);
  assert.match(migration, /drop policy if exists "members: admins delete"/);
  assert.match(migration, /revoke update, delete, truncate on public\.organization_members from anon, authenticated;/);
  const policies = migration.match(/create policy[\s\S]*?;/g);
  assert.equal(policies.length, 1);
  assert.match(policies[0], /for insert/);
  assert.match(policies[0], /role::text = 'owner'/);
  assert.doesNotMatch(policies[0], /is_org_admin/);
});

test("every Finance list that reads as its owner checks access", () => {
  const views = migration.match(/create or replace view private\.[\s\S]*?;/g);
  assert.equal(views.length, 3);
  for (const view of views) {
    assert.match(view, /security_barrier = true/);
    assert.match(view, /member\.user_id = \(select auth\.uid\(\)\)\s+and private\.finance_revised_can_operate\(member\.organization_id\)/);
  }
  assert.equal(migration.match(/with \(security_invoker = true\)/g).length, 3);
  assert.match(migration, /revoke all on private\.finance_revised_transaction_rows,[\s\S]*?from public, anon;/);
});

test("Finance and the sidebar do not pile up background requests", () => {
  assert.match(finance, /document\.visibilityState === "visible" && !loadsRunning\.current\) void load\(\)/);
  assert.match(workspace, /document\.visibilityState === "visible"\) void refreshSidebarQueueCounts\(\)/);
});

test("a returned quotation can be opened from the list and shows the General Manager's note", () => {
  assert.match(workspace, /isPricingOfficerRevision\(quote\) && isPricedByOfficer\([\s\S]{0,120}\n\s*<ActionIcon label="Open GM revision"/);
  assert.match(workspace, /\{pricingRevision && text\(quotation\.revision_note, ""\)\.trim\(\) \? \([\s\S]*?General Manager instructions/);
});
