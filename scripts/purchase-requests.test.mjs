import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  availableToBuy, budgetStatus, draftProblem, earlierAmount, filterMaterials, filterProjects, filterRequests, goesOverQuotation, isEarlierItem, itemNotFullyBought, lineTotal,
  matchesBudget, materialStatus, spendingSummary, startingLine,
} from "../lib/purchase-requests.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261226140000_purchase_requests.sql");
const remarkMigration = read("../supabase/migrations/20261227120000_purchase_cash_out_remark.sql");
const quotationMigration = read("../supabase/migrations/20261228100000_purchase_requests_follow_quotation.sql");
const purchases = read("../components/purchase-requests.tsx");
const finance = read("../components/finance-revised-workspace.tsx");
const workspace = read("../components/huswell-workspace.tsx");

const board = {
  item_key: "board", product_description: "Box", description: "Board", calculation_type: "quantity_unit_cost", in_costing: true, is_labor: false,
  unit_cost: 25, costed: 100, costed_total: 2500, bought: 60, pending: 10, bought_cost: 1500, remaining: 30, cost_difference: 0,
  leftover_reason: null, earlier_amount: 0, costing: [], purchases: [], status: "partly_bought",
};
const delivery = { ...board, item_key: "delivery", description: "Delivery", calculation_type: "fixed_amount", unit_cost: 800, costed: 800, bought: 300, pending: 0 };
const project = { project_name: "Mooncake", client_name: "Ana", quotation_no: "Q-1", spending_limit: 1000, spent: 400, remaining: 600, budget_status: "within_limit" };
const money = (value) => `P${value}`;

test("a new line starts with what was not bought or requested yet", () => {
  assert.equal(availableToBuy(board), 30);
  assert.deepEqual(startingLine(board, 30), { quantity: "30", price: "25", reason: "" });
  assert.equal(availableToBuy({ ...board, bought: 120 }), 0);
  assert.equal(startingLine({ ...board, unit_cost: 0 }, 30).price, "", "a product with no costing needs its cost typed in");
});

test("editing gives back what the request already holds", () => {
  assert.equal(availableToBuy(board, { quantity: 10, line_total: 250 }), 40);
});

test("an amount is quantity times cost, rounded to centavos", () => {
  assert.equal(lineTotal({ quantity: "3", price: "0.335", reason: "" }), 1.01);
  assert.equal(lineTotal({ quantity: "10", price: "145", reason: "" }), 1450);
  assert.equal(lineTotal({ quantity: "", price: "x", reason: "" }), 0);
});

test("buying more than what is left needs a reason, a higher price does not", () => {
  const draft = (line, extra = {}) => draftProblem({ supplier: "ABC", lines: [{ item: board, line, available: 30 }], extras: [], overLimit: false, limitReason: "", ...extra });
  assert.equal(goesOverQuotation({ quantity: "30", price: "99", reason: "" }, 30), false);
  assert.equal(draft({ quantity: "30", price: "99", reason: "" }), null);
  assert.match(draft({ quantity: "31", price: "25", reason: " " }), /reason/);
  assert.equal(draft({ quantity: "31", price: "25", reason: "Wasted" }), null);
  assert.match(draft({ quantity: "0", price: "25", reason: "" }), /quantity/);
  assert.match(draft({ quantity: "1", price: "", reason: "" }), /cost/);
});

test("a request needs items and a supplier, and warns without blocking over the limit", () => {
  const lines = [{ item: board, line: { quantity: "1", price: "25", reason: "" }, available: 30 }];
  const base = { supplier: "ABC", lines, extras: [], overLimit: false, limitReason: "" };
  assert.match(draftProblem({ ...base, lines: [] }), /at least one/);
  assert.match(draftProblem({ ...base, supplier: " " }), /supplier/);
  assert.match(draftProblem({ ...base, overLimit: true }), /spending limit/);
  assert.equal(draftProblem({ ...base, overLimit: true, limitReason: "Rush" }), null);
  const extra = { id: "1", description: "Tape", quantity: "2", price: "50", reason: "" };
  assert.match(draftProblem({ ...base, extras: [extra] }), /not in the quotation/);
  assert.equal(draftProblem({ ...base, extras: [{ ...extra, reason: "Needed" }] }), null);
});

test("filters show what the label says", () => {
  const row = (request_no, status) => ({ request_no, status, project_name: "Mooncake", client_name: null, quotation_no: "Q-1", supplier_name: "ABC" });
  const rows = ["waiting_finance", "waiting_gm", "released", "completed", "returned", "rejected", "cancelled", "reversed"].map((status, index) => row(`PR-${index}`, status));
  const shown = (filter, search = "") => filterRequests(rows, filter, search).map((item) => item.status);
  assert.deepEqual(shown("action"), ["released", "returned"]);
  assert.deepEqual(shown("closed"), ["completed", "rejected", "cancelled", "reversed"]);
  assert.deepEqual(shown("all", "pr-1"), ["waiting_gm"]);
  assert.deepEqual(filterMaterials([board, { ...board, status: "higher_price", bought: 100 }], "open"), [board]);
  assert.equal(filterMaterials([board, { ...board, status: "not_in_costing" }], "exceeded").length, 1);
  assert.equal(filterProjects([project, { ...project, budget_status: "over_limit" }], "over", "moon").length, 1);
  assert.equal(matchesBudget(undefined, "within"), false);
  assert.equal(matchesBudget({ budget_status: "no_limit" }, "within"), false);
});

test("requests made from costing lines are kept apart from quotation products", () => {
  assert.equal(isEarlierItem({ in_costing: true, product_description: "Box" }), true);
  assert.equal(isEarlierItem({ in_costing: true, product_description: null }), false);
  assert.equal(isEarlierItem({ in_costing: false, product_description: null }), false);
  const earlier = { ...board, bought: 0, status: "earlier_request", earlier_amount: 500 };
  assert.equal(itemNotFullyBought(earlier), false);
  // An earlier request being edited does not count against itself.
  assert.equal(earlierAmount({ ...earlier, description: "Gift  Box" }, [{ in_costing: true, product_description: "gift box", line_total: 300 }, { in_costing: true, product_description: "Other", line_total: 100 }]), 200);
  assert.equal(earlierAmount(earlier), 500);
  assert.deepEqual(materialStatus(earlier), { status: "neutral", label: "Requested earlier" });
});

test("the list follows the quotation at cost, without labor or the selling price", () => {
  const products = quotationMigration.slice(quotationMigration.indexOf("function private.purchase_products"), quotationMigration.indexOf("function public.get_purchase_project"));
  assert.match(products, /filter \(where not lines\.is_labor\)/);
  assert.match(products, /trunc\(costs\.total \/ nullif\(quoted\.quantity, 0\), 2\)/);
  assert.doesNotMatch(products, /selling_price|item\.unit_cost|item\.line_total,/);
  assert.match(products, /revoke all on function private\.purchase_products\(uuid\) from public, anon, authenticated/);
  const submit = quotationMigration.slice(quotationMigration.indexOf("function public.submit_purchase_request"), quotationMigration.indexOf("function public.set_purchase_item_note"));
  assert.doesNotMatch(submit, /purchase_costing_items/);
  // Saved requests are never rewritten by the update itself.
  assert.doesNotMatch(quotationMigration.replace(submit, ""), /(update|delete from|insert into) public\.purchase_request/);
});

test("budget and item labels say what happened", () => {
  assert.equal(budgetStatus({ ...project, remaining: -50, budget_status: "over_limit" }, money).label, "Over limit by P50");
  assert.equal(budgetStatus({ ...project, budget_status: "under_budget" }, money).label, "Under budget by P600");
  assert.equal(budgetStatus({ ...project, spent: 1200, budget_status: "over_budget" }, money).label, "Over budget by P200");
  assert.equal(materialStatus({ ...delivery, status: "over_quantity" }).label, "Over amount");
});

test("the spending box leads with one number and leaves out what is zero", () => {
  const spending = { ...project, purchases_spent: 0, labor_spent: 0, other_spent: 400, pending: 0, not_final: false, may_be_incomplete: false };
  const shown = (changes) => spendingSummary({ ...spending, ...changes }, money);
  assert.deepEqual(shown({}), { value: "P600", label: "left to spend", tone: "good", detail: "P400 spent of P1000 limit", breakdown: "Other project cash-outs P400", notes: [] });
  assert.equal(shown({ pending: 100, remaining: 500 }).detail, "P400 spent of P1000 limit · P100 pending");
  assert.equal(shown({ purchases_spent: 150, labor_spent: 250, other_spent: 0 }).breakdown, "Purchases P150 · Box Maker labor P250");
  assert.equal(shown({ spent: 0, other_spent: 0, remaining: 1000 }).breakdown, "");

  const main = (changes) => { const { value, label, tone } = shown(changes); return [value, label, tone]; };
  assert.deepEqual(main({ remaining: -50, budget_status: "over_limit" }), ["P50", "over the limit", "bad"]);
  assert.deepEqual(main({ budget_status: "under_budget" }), ["P600", "under budget", "good"]);
  assert.deepEqual(main({ spent: 1000, remaining: 0, budget_status: "on_budget" }), ["On budget", "", "good"]);
  assert.deepEqual(main({ spent: 1200, remaining: -200, budget_status: "over_budget" }), ["P200", "over budget", "bad"]);

  const noCosting = shown({ spending_limit: 0, remaining: -400, pending: 100, budget_status: "no_limit" });
  assert.deepEqual([noCosting.value, noCosting.label, noCosting.tone, noCosting.detail], ["P400", "spent", "neutral", "No costing yet · P100 pending"]);
  assert.equal(shown({ not_final: true, may_be_incomplete: true }).notes.length, 2);
});

test("the database checks access, and nobody reads or writes the tables directly", () => {
  for (const table of ["purchase_requests", "purchase_request_items", "purchase_request_events", "purchase_item_notes"]) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.doesNotMatch(migration, new RegExp(`grant [a-z, ]+ on (table )?public\\.${table}`), table);
  }
  const names = [...migration.matchAll(/create or replace function public\.(\w+)/g)].map((match) => match[1]);
  assert.ok(names.length >= 12);
  // One block at the end takes access from everyone, then gives signed-in users only these.
  const access = migration.slice(migration.lastIndexOf("do $do$"));
  assert.match(access, /revoke all on function ' \|\| v_function\.signature \|\| ' from public, anon, authenticated'/);
  for (const name of new Set(names)) assert.ok(access.includes(`'${name}'`), name);
  for (const [, name] of migration.matchAll(/create or replace function private\.(\w+)/g)) {
    if (name !== "post_finance_revised_transaction_pool_v2" && name !== "purchase_requests_started_at") assert.ok(access.includes(`'${name}'`), name);
  }
  assert.doesNotMatch(migration, /to anon\b/);
});

test("the GM opens a purchase as a page, while other cash-outs keep the popup", () => {
  const review = finance.slice(finance.indexOf("const openTransactionReview"), finance.indexOf("// Pending work is listed"));
  assert.match(review, /source_purchase_request_id"\) && textValue\(transaction, "transaction_kind"\) === "project_cash_out"\) \{\s+openPurchase\([\s\S]+?return;\s+\}\s+setReviewTransaction\(transaction\)/);
  for (const tab of ["approvals", "history"]) assert.match(workspace, new RegExp(`initialTab="${tab}" recordPath=\\{recordPath\\}`), tab);
});

test("a purchase is cashed out or returned only from Record Transaction", () => {
  assert.match(finance, /label: "Purchase Request", waiting: purchasesToCashOut[^\n]*setDialog\("purchase_requests"\)/);
  assert.match(finance, /cashOutHere=\{purchase\.parentPath === workspacePagePath\("Finance Overview"\)\}/);
  assert.match(purchases, /cashOutHere = false/);
  assert.match(purchases, /const canCashOut = cashOutHere && Boolean\(request\?\.can_cash_out\)/);
  for (const dialog of ["return", "cash_out"]) assert.match(purchases, new RegExp(`\\{canCashOut \\? <button[^\\n]*openDialog\\("${dialog}"\\)`), dialog);
  // The tab is a list, so the number waiting is not shown there.
  assert.match(finance, /key: "purchases", label: "Purchases", count: 0/);
});

test("the cash out remark is optional, limited and kept in the progress", () => {
  assert.match(remarkMigration, /p_remark text default null/);
  assert.match(remarkMigration, /length\(btrim\(p_remark\)\) > 2000/);
  assert.match(remarkMigration, /purchase_log\(v_request\.id, 'cashed_out', p_remark, v_request\.total_amount\)/);
  // Two versions of the function would make the old call ambiguous.
  assert.match(remarkMigration, /drop function if exists public\.cashout_purchase_request\(uuid, integer, uuid, text\)/);
  assert.match(remarkMigration, /revoke all on function public\.cashout_purchase_request\(uuid, integer, uuid, text, text\) from public, anon/);
  assert.match(purchases, /p_remark: note\.trim\(\) \|\| null/);
});

test("only people who can view Production open Purchase Requests", () => {
  assert.match(workspace, /if \(canViewProduction && !allowedRoleViews\.includes\("Purchase Requests"\)\)/);
  assert.equal(workspace.match(/\["Production", "Purchase Requests", "Labor Payment Summary", "BM Payroll"\]/g).length, 2);
  assert.match(workspace, /canRequest=\{canEditProduction && !viewedAudit\}/);
});
