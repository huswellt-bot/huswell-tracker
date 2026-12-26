import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => {
  try {
    return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  } catch {
    return "";
  }
};
const workspace = read("components/huswell-workspace.tsx");
const migration = read("supabase/migrations/20261215090000_production_monitoring_flow_fixes.sql");

test("delivery proof storage rule can read only the columns it needs", () => {
  assert.match(migration, /grant select \(\s*organization_id,\s*proof_storage_path\s*\)\s*on public\.production_delivery_batches to authenticated/);
  assert.match(migration, /on public\.production_delivery_batches for select to authenticated\s*using \(private\.can_view_production\(organization_id\)\)/);
});

test("only an empty Box Maker assignment can be removed", () => {
  assert.match(migration, /function public\.archive_production_box_maker_assignment\(/);
  assert.match(migration, /Only an assignment with no boxes or payment history can be removed/);
  assert.match(workspace, /rpc\("archive_production_box_maker_assignment"/);
});

test("a transferred box gets a numbered name when the receiver already has it", () => {
  assert.match(migration, /v_target_box_name := left\(v_source\.box_name/);
});

test("pending box requests block completion and stuck edits can still be rejected", () => {
  assert.match(migration, /Ask the General Manager to decide pending box edits and transfers/);
  assert.match(migration, /when \(new\.status not in \('rejected', 'needs_revision'\)\)/);
});

test("rejection and return notes are shown, and unfinished requests can be discarded", () => {
  assert.match(migration, /function public\.list_production_box_request_decisions\(/);
  assert.match(workspace, /rpc\("list_production_box_request_decisions"/);
  assert.match(workspace, /Finance returned this form:/);
  assert.match(workspace, /"Unfinished"/);
  assert.match(workspace, /discardUnfinishedPaymentForm/);
});

test("background refresh keeps the projects and details on screen", () => {
  const load = workspace.slice(workspace.indexOf("const load = useCallback(async () => {\n    const requestVersion"));
  const body = workspace.match(/const requestVersion = \+\+loadRequestVersion\.current;[\s\S]*?\}, \[notice, orgId\]\);/)?.[0] ?? load;
  assert.doesNotMatch(body, /setLoading\(true\)/);
  assert.match(workspace, /!detailsProject \|\| !productionDetails \|\| !projectContext \? \(\s*<LoadingState/);
});
