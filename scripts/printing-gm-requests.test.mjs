import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20261229090000_gm_printing_requests.sql");
const printing = read("../components/printing-workspace.tsx");

const fn = (name) => {
  const start = migration.indexOf(`create or replace function ${name}(`);
  assert.ok(start >= 0, name);
  return migration.slice(start, migration.indexOf("$function$;", start));
};

test("the GM can create Job Orders, but the Owner and Super Admin cannot", () => {
  const canRequest = fn("private.printing_can_request");
  assert.match(canRequest, /not in \(\s*'super_admin', 'owner', 'lead_coordinator', 'hp_operator'\s*\)/);
  assert.match(printing, /const canCreate = role === "admin" \|\| !seesAll;/);
});

test("only the GM's own Job Order is approved on submit", () => {
  const submit = fn("public.submit_printing_job_request");
  assert.match(submit, /v_request\.requested_by <> v_actor/);
  assert.match(submit, /v_own_approval boolean/);
  assert.match(submit, /v_own_approval := private\.has_text_role\(v_request\.organization_id, array\['admin'\]\)/);
  assert.match(submit, /if not v_own_approval and not private\.printing_has_reviewer/);
  assert.match(submit, /if v_own_approval then[\s\S]*private\.approve_printing_job_order\(\s*v_request, null, 'Approved automatically \(GM request\)'\s*\)/);
  // The same checks run before the approval.
  assert.ok(submit.indexOf("validate_printing_product_rows") < submit.indexOf("approve_printing_job_order"));
});

test("a review and the GM's own request share one approval", () => {
  const review = fn("public.review_printing_job_request");
  assert.match(review, /if not private\.printing_is_reviewer/);
  assert.match(review, /private\.approve_printing_job_order\(v_request, v_note, v_note\)/);
  const approve = fn("private.approve_printing_job_order");
  assert.match(approve, /costing_status = 'for_costing'/);
  assert.match(approve, /operated_by_name = v_name/);
  assert.match(approve, /operated_by_signature_url = v_signature/);
  assert.match(
    migration,
    /revoke all on function private\.approve_printing_job_order\(public\.printing_job_requests, text, text\)\s+from public, anon, authenticated;/,
  );
});

test("the GM edits only their own Job Orders", () => {
  assert.match(printing, /canCreate &&\s+request\.requested_by === userId &&/);
  assert.match(printing, /"Submit for costing"/);
});
