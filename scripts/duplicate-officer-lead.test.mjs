import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const workspace = read("components/huswell-workspace.tsx");
const migration = read("supabase/migrations/20261216020520_block_duplicate_officer_leads.sql");

test("duplicate matching mirrors the import rule", () => {
  assert.match(migration, /lower\(btrim\(coalesce\(existing\.email, ''\)\)\) = v_email/);
  assert.match(migration, /regexp_replace\(coalesce\(existing\.phone, ''\), '\[\^0-9\]', '', 'g'\) = v_phone/);
  assert.match(migration, /if v_email is null and v_phone is null/);
  assert.match(migration, /where existing\.organization_id = p_organization_id/);
});

test("only manual officer inserts are blocked, serialized per organization", () => {
  assert.match(migration, /before insert on public\.leads/);
  assert.match(migration, /coalesce\(new\.lead_source, 'manual'\) <> 'manual'/);
  assert.match(migration, /private\.has_text_role\(new\.organization_id, array\['project_manager'\]\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
});

test("errors are generic and never reveal the existing lead", () => {
  assert.match(migration, /A lead with this email already exists\./);
  assert.match(migration, /hint = 'duplicate_lead:' \|\| v_match/);
  assert.doesNotMatch(migration, /lead_no[^\n]*raise|raise[^\n]*lead_no/);
});

test("helpers are not callable by anon and the pre-check is officer-only", () => {
  assert.match(migration, /revoke all on function private\.lead_duplicate_match\([^)]*\) from public, anon, authenticated/);
  assert.match(migration, /revoke all on function public\.check_duplicate_lead\([^)]*\) from public, anon/);
  assert.match(migration, /grant execute on function public\.check_duplicate_lead\([^)]*\) to authenticated/);
  assert.match(migration, /not private\.has_text_role\(p_organization_id, array\['project_manager'\]\)/);
});

test("the add form warns inline, blocks submit and maps the insert-time error", () => {
  assert.match(workspace, /rpc\("check_duplicate_lead"/);
  assert.match(workspace, /duplicateLeadCheckOrgId=\{\s*module\.table === "leads" && !editing && isProjectOfficerRole\(role\)/);
  assert.match(workspace, /role="alert"/);
  assert.match(workspace, /aria-invalid=\{fieldErrors\?\.\[f\.key\] \? true : undefined\}/);
  assert.match(workspace, /duplicate_lead:\(\\w\+\)/);
});
