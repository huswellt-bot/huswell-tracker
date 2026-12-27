import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { boxDraftProblem, boxDraftsFromQuotation, isWaitingTooLong, matchesProductionSearch } from "../lib/production-monitoring.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20261226100000_production_payments_and_monitoring.sql");
const workspace = read("../components/huswell-workspace.tsx");
const finance = read("../components/finance-revised-workspace.tsx");

test("search finds a project by client, project or quotation number", () => {
  const project = { quotation_no: "QTN-120926-1A", project_name: "Fleur D' Amour", client_name: "Ana Cruz" };
  assert.ok(matchesProductionSearch(project, ""));
  assert.ok(matchesProductionSearch(project, "fleur"));
  assert.ok(matchesProductionSearch(project, "cruz 1209"));
  assert.ok(!matchesProductionSearch(project, "fleur santos"));
  assert.ok(matchesProductionSearch({ quotation_no: "QTN-1", project_name: null, client_name: null }, "qtn"));
});

test("boxes are filled in from what the quotation still needs, without a labor cost", () => {
  const drafts = boxDraftsFromQuotation([
    { box_name: "Round Box", quantity: 100, remaining: 40 },
    { box_name: "Lid", quantity: 50, remaining: 0 },
  ]);
  assert.deepEqual(drafts, [{ box_name: "Round Box", quantity: "40", labor_cost: "", labor_note: "" }]);
});

test("an empty labor cost is refused and a zero labor cost needs a reason", () => {
  const draft = { box_name: "Box", quantity: "10", labor_cost: "50", labor_note: "" };
  assert.equal(boxDraftProblem(draft), null);
  assert.equal(boxDraftProblem({ ...draft, labor_cost: "" }), "details");
  assert.equal(boxDraftProblem({ ...draft, labor_cost: "-1" }), "details");
  assert.equal(boxDraftProblem({ ...draft, quantity: "1.5" }), "details");
  assert.equal(boxDraftProblem({ ...draft, labor_cost: "0" }), "labor_note");
  assert.equal(boxDraftProblem({ ...draft, labor_cost: "0", labor_note: "Free sample" }), null);
});

test("approvals are highlighted only after two full days", () => {
  const now = Date.parse("2026-12-26T00:00:00Z");
  assert.equal(isWaitingTooLong("2026-12-24T00:00:00Z", now), false);
  assert.equal(isWaitingTooLong("2026-12-23T23:59:00Z", now), true);
  assert.equal(isWaitingTooLong(null, now), false);
  assert.match(workspace, /isWaitingTooLong\(text\(item\.submittedAt, ""\), openedAt\)/);
});

test("labor can be paid after completion, but not while a change or revision waits", () => {
  const request = migration.match(/FUNCTION public\.request_production_box_advances[\s\S]*?\$function\$;/)[0];
  assert.doesNotMatch(request, /production_completed_at is null/);
  assert.match(request, /has a change waiting for the General Manager/);
  assert.match(request, /The quotation is being revised/);
  assert.match(workspace, /recordForm === "request-payment"\s*\? projectContext\?\.quotation_under_revision\s*\? "The quotation is being revised/);
  assert.doesNotMatch(workspace, /recordForm === "request-payment"[^\n]*detailsCanEdit/);
});

test("only new projects reach the counts, and the start date is fixed when applied", () => {
  assert.match(migration, /to_regprocedure\('private\.production_update_started_at\(\)'\) is null/);
  assert.match(migration, /'funnel_completed_projects'[\s\S]*?production_added_at >= private\.production_update_started_at\(\)/);
  assert.match(workspace, /approvedProjects\.filter\(\(project\) => project\.is_new\)/);
  assert.match(workspace, /project\.is_new && isProductionProjectOverdue\(project\)/);
});

test("finishing is automatic and undone when a delivery is voided", () => {
  assert.match(migration, /after insert on public\.production_delivery_items/);
  assert.match(migration, /after update of status on public\.production_delivery_batches/);
  assert.match(migration, /elsif not v_finished and v_job\.production_delivered_on is not null/);
});

test("internal helpers are closed and new screens functions need a login", () => {
  for (const name of ["production_update_started_at()", "production_quantities(uuid)", "sync_production_delivery_state(uuid)"]) {
    assert.ok(migration.includes(`revoke all on function private.${name} from public, anon, authenticated;`), name);
  }
  for (const name of ["get_production_project_context(uuid, uuid)", "change_production_due_date(uuid, uuid, date, text)", "list_production_operator_projects(uuid)", "list_production_box_maker_payroll_projects(uuid)"]) {
    assert.ok(migration.includes(`revoke all on function public.${name} from public, anon;`), name);
  }
});

test("Finance sees finished boxes and BM Payroll shows unpaid labor", () => {
  assert.match(finance, /\{finished\.toLocaleString\(\)\} of \{planned\.toLocaleString\(\)\} finished/);
  assert.match(workspace, /"Unpaid Labor"/);
  assert.match(workspace, /No Payment Form/);
});
