import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { messageTitle } from "../lib/friendly-message.ts";
import { shownRevision } from "../lib/printing-costing.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20270102100000_two_way_revision_requests.sql");
const shortcut = read("../supabase/migrations/20270102110000_close_quotation_revision_shortcut.sql");
const printing = read("../components/printing-workspace.tsx");
const costing = read("../components/printing-costing.tsx");
const workspace = read("../components/huswell-workspace.tsx");

const fn = (name, source = migration) => {
  const start = source.indexOf(`create or replace function ${name}(`);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf("\n$$;", start));
};

const revision = (values) => ({
  id: "1", kind: "job_order", status: "pending", note: "Wrong size", requested_by: "a", requester_name: "A",
  requested_at: "2027-01-02T01:00:00Z", decided_at: null, decision_note: null, ...values,
});

test("a record shows its waiting request, or the last one if it was declined", () => {
  assert.equal(shownRevision(null, "job_order"), null);
  // Any waiting request blocks a new one, whatever its kind.
  assert.equal(shownRevision([revision({ kind: "price" })], "job_order").kind, "price");
  const declined = revision({ status: "declined", decided_at: "2027-01-02T02:00:00Z", decision_note: "Already printed" });
  assert.equal(shownRevision([declined], "job_order", "2027-01-01T00:00:00Z"), declined);
  assert.equal(shownRevision([declined], "price"), null);
  // Approved again after the decline: the old reason no longer applies.
  assert.equal(shownRevision([declined], "job_order", "2027-01-03T00:00:00Z"), null);
  const withdrawn = revision({ id: "2", status: "withdrawn", requested_at: "2027-01-02T03:00:00Z" });
  assert.equal(shownRevision([declined, withdrawn], "job_order"), null);
});

test("only the General Manager decides a revision request", () => {
  assert.match(fn("public.review_printing_revision"), /not private\.printing_is_gm/);
  const review = fn("public.review_price_quotation_revision");
  assert.match(review, /array\['super_admin', 'owner', 'admin'\]/);
  assert.doesNotMatch(review, /'pricing_officer'/);
});

test("only the owner of the record asks, with a reason", () => {
  const ask = fn("public.ask_printing_revision");
  assert.match(ask, /v_request\.requested_by is distinct from v_actor/);
  assert.match(ask, /not private\.printing_is_coster/);
  assert.match(ask, /v_note is null or length\(v_note\) > 2000/);
  assert.match(fn("public.request_price_quotation_revision"), /v_note is null or length\(v_note\) > 2000/);
  assert.match(migration, /unique index[^;]+on public\.printing_revision_requests \(request_id\) where status = 'pending'/);
});

test("the quotation shortcut that skipped the General Manager is closed", () => {
  assert.match(fn("public.begin_price_quotation_revision", shortcut), /raise exception/);
  assert.match(shortcut, /old\.status::text = 'approved'\s+and new\.status::text = 'needs_revision'/);
  assert.doesNotMatch(workspace, /begin_price_quotation_revision/);
  assert.match(workspace, /rpc\("request_price_quotation_revision"/);
});

test("revision requests are in Approvals and cannot be decided in bulk", () => {
  const items = workspace.slice(workspace.indexOf("...visiblePendingPriceQuotationRevisions.map"));
  assert.match(items.slice(0, 1200), /selectable: false/);
  assert.match(workspace, /\.\.\.visiblePrintingRevisions\.map/);
  assert.match(workspace, /disabled=\{saving \|\| !note\.trim\(\)\}[^\n]+Decline<\/Button>/);
});

test("users can ask, withdraw, and take back from the printing screens", () => {
  assert.match(printing, /rpc\("ask_printing_revision"/);
  assert.match(printing, /rpc\("withdraw_printing_revision"/);
  assert.match(printing, /rpc\("take_back_printing_job_request"/);
  assert.match(costing, /p_kind: "price"/);
  assert.match(costing, /asking === "withdraw" && revision\) \{\s+void run\(\s+\(\) => client\.rpc\("withdraw_printing_revision"/);
  // Approving a price must never be the fallback of another confirmation.
  assert.match(costing, /asking === "approve"\) void decide\("approved", null\)/);
  for (const source of [printing, costing])
    assert.match(source, /select\("\*, printing_revision_requests\(\*\)"\)/);
});

test("every sent-back action is named Request revision", () => {
  const finance = read("../components/finance-revised-workspace.tsx");
  const purchases = read("../components/purchase-requests.tsx");
  for (const source of [workspace, finance, purchases, costing, printing]) {
    assert.doesNotMatch(source, /Return for revision|return(?:ed|ing) for revision|Request Revision|Return form<|Return to Production/);
  }
});

test("finished revision actions are announced as Done, refusals are not", () => {
  const all = [workspace, printing, costing].join("\n");
  const done = [...all.matchAll(/"((?:Revision (?:request|accepted)|Job Order returned)[^"]+\.)"/g)].map((match) => match[1]);
  assert.ok(done.length >= 12, String(done.length));
  for (const message of done) assert.equal(messageTitle(message, "info"), "Done", message);
  const refused = [...migration.matchAll(/raise exception '([^']+)'/g)].map((match) => match[1]);
  for (const message of refused) assert.equal(messageTitle(message, "info"), "Please check", message);
});

test("sending back a Box Maker transfer always names the labor cost", () => {
  // Two versions of the function exist, so a call without it is refused.
  assert.match(workspace, /request\.request_kind === "transfer" \? \{ p_labor_cost: decision === "approved" \? laborCost \?\? null : null \} : \{\}/);
});

test("a quotation with a paid commission cannot be reopened, because it could not be approved again", () => {
  for (const name of ["public.request_price_quotation_revision", "public.review_price_quotation_revision"])
    assert.match(fn(name), /summary\.status::text = 'paid'[\s\S]*The commission was already paid/);
});
