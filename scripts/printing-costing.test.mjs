import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const load = (path) => import(new URL(path, import.meta.url));
const { computePrintingCosting, costPattern, printingMarkupError, printingStage, specificationsRepeatCosts } = await load("../lib/printing-costing.ts");
const { renderPrintingBreakdownHtml, renderPrintingJobOrderHtml } = await load("../lib/printing-job-order-pdf.ts");
const migration = read("../supabase/migrations/20261224090000_printing_costing_workflow.sql");
const workspace = read("../components/huswell-workspace.tsx");
const costing = read("../components/printing-costing.tsx");
const printing = read("../components/printing-workspace.tsx");

const percent = (label, value) => ({ label, calculation_type: "percentage", value });
const fixed = (label, value) => ({ label, calculation_type: "fixed_amount", value });

test("total = direct cost + markups + VAT, with percentages based on the direct cost", () => {
  const result = computePrintingCosting(
    [{ quantity: 10, unitCost: "50" }, { quantity: 5, unitCost: "100" }],
    [percent("Overhead", "20"), fixed("Delivery", "100")],
    12,
  );
  assert.equal(result.directTotal, 1000);
  assert.deepEqual(result.markupAmounts, [200, 100]);
  assert.equal(result.subtotal, 1300);
  assert.equal(result.vatAmount, 156);
  assert.equal(result.total, 1456);
  assert.deepEqual(result.finalTotals, [650, 650]);
});

test("no markups and no VAT leaves the direct cost, and empty costs do not crash", () => {
  assert.equal(computePrintingCosting([{ quantity: 3, unitCost: "33.33" }], [], 0).total, 99.99);
  const empty = computePrintingCosting([{ quantity: 3, unitCost: "" }], [percent("Overhead", "20")], 12);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.finalTotals, [0]);
});

test("item prices always add up to the subtotal", () => {
  const result = computePrintingCosting(
    [{ quantity: 1, unitCost: "33.33" }, { quantity: 1, unitCost: "33.33" }, { quantity: 1, unitCost: "33.34" }],
    [percent("Overhead", "7.77")],
    0,
  );
  const sum = result.finalTotals.reduce((total, item) => total + Math.round(item * 100), 0);
  assert.equal(sum, Math.round(result.subtotal * 100));
});

test("costs and markups are validated", () => {
  for (const good of ["0", "12", "12.5", "12.3456"]) assert.ok(costPattern.test(good));
  for (const bad of ["", "-1", "1e5", "12.34567", "abc"]) assert.ok(!costPattern.test(bad));
  assert.equal(printingMarkupError([]), null);
  assert.equal(printingMarkupError([percent("Overhead", "20"), fixed("Delivery", "50")]), null);
  assert.match(printingMarkupError([percent(" ", "20")]), /name/);
  assert.match(printingMarkupError([percent("A", "1"), fixed("a", "1")]), /more than once/);
  assert.match(printingMarkupError([percent("A", "-1")]), /valid value/);
  assert.match(printingMarkupError([percent("A", "1001")]), /1000%/);
});

test("every request shows one clear stage", () => {
  const stage = (status, costing_status = null, receipt_no = "PR-2026-0001") =>
    printingStage({ status, costing_status, receipt_no }).label;
  assert.equal(stage("draft", null, null), "Draft");
  assert.equal(stage("pending_review", null, null), "Pending Review");
  assert.equal(stage("revision_requested", null, null), "Revision Requested");
  assert.equal(stage("revision_requested"), "Revision Requested – Do not print");
  assert.equal(stage("approved"), "Old Request");
  assert.equal(stage("approved", "for_costing"), "For Costing");
  assert.equal(stage("approved", "pending_gm"), "Pending GM Approval");
  assert.equal(stage("approved", "returned"), "Costing Revision");
  assert.equal(stage("approved", "approved"), "Price Approved");
  assert.equal(stage("cancelled"), "Cancelled");
});

const jobOrder = {
  job_order_no: "JO-2026-0007",
  receipt_no: "PR-2026-0051",
  client_name: "Ana Client",
  company_name: "Client Co",
  contact_number: "0917",
  delivery_address: "Manila",
  requester_name: "Officer",
  product_rows: [{ values: { description: "Sticker", quantity: "10", unit: "pc", remarks: "Matte" } }],
  form_schema_snapshot: [],
  notes: null,
  created_at: "2026-12-20T01:00:00Z",
  submitted_at: "2026-12-21T02:00:00Z",
  reviewed_at: "2026-12-22T03:00:00Z",
};
const line = { description: "Sticker", quantity: 10, unit: "pc", remarks: "Matte", final_unit_price: 130, final_total: 1300 };
const final = { subtotal: 1300, vat_rate: 12, vat_amount: 156, total: 1456, price_revision: 1, approved_at: "2026-12-23T03:00:00Z", lines: [line] };

test("the price PDF shows final prices, VAT, and total without markups", () => {
  const html = renderPrintingJobOrderHtml(jobOrder, { logoSrc: "data:image/png;base64,AAAA" }, final);
  for (const shown of ["1,300.00", "156.00", "1,456.00"]) assert.ok(html.includes(shown), shown);
  assert.match(html, />Job Order No\.<\/span>\s*<span>JO-2026-0007<\/span>/);
  assert.doesNotMatch(html, /Rev\. /);
  assert.doesNotMatch(html, /document-title/);
  assert.match(html, /<td class="center">10<\/td><td class="center">pc<\/td>/);
  assert.doesNotMatch(html, /markup|direct cost|discount/i);
});

test("the unpriced Job Order PDF never shows a price", () => {
  const html = renderPrintingJobOrderHtml(jobOrder, { logoSrc: "data:image/png;base64,AAAA" });
  assert.doesNotMatch(html, /Subtotal|Unit Price|₱|1,456/);
});

test("the breakdown PDF lists every markup and escapes its name", () => {
  const html = renderPrintingBreakdownHtml(
    jobOrder,
    {
      direct_total: 1000, markup_total: 300, subtotal: 1300, vat_rate: 12, vat_amount: 156, total: 1456,
      markups: [{ ...percent("<b>Overhead</b>", 20), amount: 200 }, { ...fixed("Delivery", 100), amount: 100 }],
      lines: [{ ...line, unit_cost: 100, direct_total: 1000 }],
    },
    1,
    final.approved_at,
  );
  for (const shown of ["1,000.00", "200.00", "Delivery", "1,456.00"]) assert.ok(html.includes(shown), shown);
  assert.ok(!html.includes("<b>Overhead</b>"));
  assert.ok(html.includes("&lt;b&gt;Overhead"));
});

test("cost and markup tables cannot be read directly, only through the role-checked function", () => {
  for (const table of ["printing_costings", "printing_markup_defaults", "printing_job_versions"]) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(migration, new RegExp(`revoke all on [^;]*public\\.${table}[^;]*from public, anon, authenticated;`));
    for (const source of [workspace, costing, printing]) {
      assert.ok(!source.includes(`from("${table}")`), table);
    }
  }
});

test("the HP LATEX 700W menu follows the roles", () => {
  assert.match(workspace, /const label = "HP LATEX 700W";/);
  assert.match(workspace, /isManagementRole \|\| isLeadCoordinator \? \["Printing Costing" as const\]/);
  assert.match(workspace, /hpLatexMenuViews\.includes\(targetView\)/);
  assert.match(workspace, /if \(!canDelete \|\| !supplier\.id\) return;/);
});

test("print costings are reviewed one by one in Approvals", () => {
  const start = workspace.indexOf("...visiblePendingPrintings.map(");
  const item = workspace.slice(start, workspace.indexOf("})),", start));
  assert.match(item, /selectable: false/);
  assert.match(item, /setPrintingReview\(request\)/);
  assert.doesNotMatch(item, /bulkAction/);
  assert.match(workspace, /!productionOnly &&\s+request\.costing_status === "pending_gm"/);
});

const standardColumns = ["description", "quantity", "unit", "remarks"].map((key) => ({ key }));
const specRow = (values) => ({ values: { description: "Sticker", quantity: "10", unit: "pc", remarks: "", ...values } });

test("Product Specifications is hidden only when the Direct cost table repeats all of it", () => {
  assert.equal(specificationsRepeatCosts(standardColumns, [specRow()], 1), true);
  // Older requests saved no columns and use the standard ones.
  assert.equal(specificationsRepeatCosts(null, [specRow()], 1), true);
  assert.equal(specificationsRepeatCosts([], [specRow()], 1), true);
  // Blank form rows are not costed and do not count.
  assert.equal(specificationsRepeatCosts(standardColumns, [specRow(), { values: { unit: "pc" } }], 1), true);
});

test("Product Specifications stays when it says more than the Direct cost table", () => {
  assert.equal(specificationsRepeatCosts([...standardColumns, { key: "size" }], [specRow({ size: "A4" })], 1), false);
  assert.equal(specificationsRepeatCosts(standardColumns, [specRow()], 0), false, "no active costing");
  assert.equal(specificationsRepeatCosts(standardColumns, [specRow(), { values: { remarks: "Rush" } }], 1), false, "a row was not costed");
  assert.equal(specificationsRepeatCosts(standardColumns, null, 1), false);
});
