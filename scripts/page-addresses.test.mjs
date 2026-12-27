import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  WORKSPACE_PAGES,
  financeFormPath,
  financeProjectPath,
  financeRecord,
  isRecordPath,
  payrollRecordJobId,
  payrollRecordPath,
  productionRecord,
  productionRecordPath,
  financePurchasePath,
  purchaseFormPath,
  purchaseProjectPath,
  purchaseRecord,
  purchaseRequestPath,
  quotationCostingPath,
  quotationFormPath,
  quotationRecord,
  quotationReviewPath,
  safeReturnPath,
  savedHistoryIndex,
  savedPreviousPath,
  workspacePagePath,
  workspacePageTitle,
  workspacePageView,
} from "../lib/workspace-pages.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const workspace = read("../components/huswell-workspace.tsx");

test("every page has one address and every address opens that page", () => {
  const slugs = WORKSPACE_PAGES.map((page) => page.slug);
  const views = WORKSPACE_PAGES.map((page) => page.view);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.equal(new Set(views).size, views.length);
  for (const page of WORKSPACE_PAGES) {
    assert.match(page.slug, /^[a-z]+(-[a-z]+)*$/);
    assert.equal(workspacePagePath(page.view), `/${page.slug}`);
    assert.equal(workspacePageView(`/${page.slug}`), page.view);
  }
  assert.equal(workspacePagePath("Leads"), "/leads");
  assert.equal(workspacePageTitle("Leads"), "Leads · Huswell");
});

test("unknown addresses do not open a page", () => {
  for (const path of ["/", "/nope", "/leads/1", "/constructor", "/__proto__", ""]) {
    assert.equal(workspacePageView(path), undefined);
  }
});

test("addresses of pages merged into Funds still open it", () => {
  for (const path of ["/funds", "/finance-dashboard", "/capital-working-funds", "/cash-in-cash-out"]) {
    assert.equal(workspacePageView(path), "Finance Overview");
    assert.equal(safeReturnPath(path), path);
  }
});

test("every sidebar page has an address", () => {
  const nav = workspace.slice(workspace.indexOf("const productionItems"), workspace.indexOf("const nav = navBase"));
  const menu = workspace.slice(workspace.indexOf("const hpLatexItems"), workspace.indexOf("const renderHpLatexMenu"));
  const views = new Set([...(nav + menu).matchAll(/view: "([^"]+)"/g)].map((match) => match[1]));
  assert.ok(views.size > 20);
  for (const view of views) assert.ok(workspacePagePath(view), `${view} has no address`);
});

test("every address belongs to a page some menu opens", () => {
  for (const page of WORKSPACE_PAGES) {
    if (page.view === "Profile") continue;
    assert.match(workspace, new RegExp(`view: "${page.view}"(?: as const)?, (?:label|icon)`), page.view);
  }
});

test("page addresses do not hide an existing route", () => {
  for (const page of WORKSPACE_PAGES) {
    if (page.view === "Profile") continue;
    assert.equal(existsSync(new URL(`../app/${page.slug}`, import.meta.url)), false, page.slug);
  }
});

test("sign-in only returns to the CRM's own pages", () => {
  assert.equal(safeReturnPath("/leads"), "/leads");
  for (const unsafe of [
    null, "", "leads", "//evil.test", "/\\evil.test", "https://evil.test/leads",
    "/leads/../../x", "/leads?x=1", "/leads#x", "javascript:alert(1)", "/auth", "/%2Fevil.test",
  ]) assert.equal(safeReturnPath(unsafe), "/", String(unsafe));
});

const job = "0f8fad5b-d9cb-469f-a165-70867728950e";
const maker = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

test("a Production or BM Payroll record has its own address", () => {
  for (const [path, record] of [
    [productionRecordPath(job), { jobId: job, assignmentId: null, form: null }],
    [productionRecordPath(job, undefined, "record-delivery"), { jobId: job, assignmentId: null, form: "record-delivery" }],
    [productionRecordPath(job, undefined, "request-payment"), { jobId: job, assignmentId: null, form: "request-payment" }],
    [productionRecordPath(job, maker), { jobId: job, assignmentId: maker, form: null }],
    [productionRecordPath(job, maker, "add-boxes"), { jobId: job, assignmentId: maker, form: "add-boxes" }],
  ]) {
    assert.deepEqual(productionRecord(path), record);
    assert.equal(workspacePageView(path), "Production");
    assert.equal(isRecordPath(path), true);
    assert.equal(safeReturnPath(path), path);
  }
  assert.equal(payrollRecordJobId(payrollRecordPath(job)), job);
  assert.equal(workspacePageView(payrollRecordPath(job)), "BM Payroll");
  assert.equal(safeReturnPath(payrollRecordPath(job)), payrollRecordPath(job));
  assert.equal(isRecordPath("/production"), false);
});

test("a malformed record address opens nothing", () => {
  for (const path of [
    "/production/1", `/production/${job}/`, `/production/${job}/nope`, `/production/${job}/add-boxes`,
    `/production/${job}/box-makers`, `/production/${job}/box-makers/${maker}/record-delivery`,
    `/production/${job}/../../x`, `/production/${job}?x=1`, `//production/${job}`,
    `/bm-payroll/${job}/x`, `/leads/${job}`,
    "/project-monitoring/1", `/project-monitoring/${job}/x`, `/funds/${job}`, "/funds/nope",
    "/finance-requests/pay-box-maker", "/finance-approval/request-working-funds", "/funds/pay-box-maker",
    "/price-quotations/edit", `/price-quotations/${job}`, `/price-quotations/${job}/new`, "/price-quotations/new/edit",
    "/quotation-review/1", `/quotation-review/${job}/edit`, `/quotation-costing/${job}/costing`,
    "/purchase-requests/1", `/purchase-requests/${job}/new`, "/purchase-requests/new/edit", `/purchase-requests/project/${job}/edit`,
    `/commission-payables/purchase/${job}`, `/funds/${job}/purchase/${job}`, "/finance-requests/purchase/1", `/finance-requests/purchase/${job}/edit`,
    "/approvals/quotation", `/approvals/${job}`, `/approvals/quotation/${job}/x`,
  ]) {
    assert.equal(workspacePageView(path), undefined, path);
    assert.equal(productionRecord(path), null, path);
    assert.equal(quotationRecord(path), null, path);
    assert.equal(safeReturnPath(path), "/", path);
  }
});

test("Production and BM Payroll records open as pages, not popups", () => {
  const screens = workspace.slice(workspace.indexOf("function ProductionOperator("), workspace.indexOf("function Inventory("))
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  for (const submit of ["submitProductionDelivery", "submitAdvanceRequest", "saveBoxes"]) {
    const form = screens.slice(0, screens.lastIndexOf(`void ${submit}();`)).split("<form").at(-1);
    assert.match(form, /ref=\{formRef\}/, submit);
    assert.doesNotMatch(form, /shadow-xl/, submit);
  }
  assert.doesNotMatch(screens, /production-details-title|box-maker-detail-title|modal-size-data/);
});

test("a Finance project or long form has its own address and returns to its page", () => {
  for (const [path, view, record] of [
    [financeProjectPath(job), "Finance Monitoring", { projectFundId: job, form: null, parentPath: "/project-monitoring", parentTitle: "Projects" }],
    [financeFormPath("Finance Overview", "request-working-funds"), "Finance Overview", { projectFundId: null, form: "request-working-funds", parentPath: "/funds", parentTitle: "Funds" }],
    [financeFormPath("Finance Requests", "request-working-funds"), "Finance Requests", { projectFundId: null, form: "request-working-funds", parentPath: "/finance-requests", parentTitle: "Requests" }],
    [financeFormPath("Finance Commissions", "request-working-funds"), "Finance Commissions", { projectFundId: null, form: "request-working-funds", parentPath: "/commission-payables", parentTitle: "Commissions" }],
  ]) {
    assert.deepEqual(financeRecord(path), record);
    assert.equal(workspacePageView(path), view);
    assert.equal(isRecordPath(path), true);
    assert.equal(safeReturnPath(path), path);
  }
  for (const path of [null, "/funds", "/project-monitoring"]) assert.equal(financeRecord(path), null);
});

const finance = read("../components/finance-revised-workspace.tsx");

test("Finance pages warn before losing entries and only Accounting can use the forms", () => {
  assert.match(finance, /const renderWorkingFundRequest = \(\) => \(\s*<form \{\.\.\.pageFormProps\}/);
  assert.match(finance, /record\.form \? requestClose : /);
  assert.match(finance, /!canOperate \? <EmptyState>Only Accounting can use this form\.<\/EmptyState>\s*: renderWorkingFundRequest\(\)/);
});

test("Pay Box Maker is a popup for Accounting, and its old address opens Funds", () => {
  assert.match(finance, /dialog === "pay_box_maker" && canOperate \? <Modal wide title="Box Maker Payroll"/);
  assert.ok(
    finance.indexOf('dialog === "pay_box_maker" && canOperate') < finance.indexOf("{paymentFormToReturn ? <Modal"),
    "Return for revision opens on top of Pay Box Maker",
  );
  assert.match(read("../next.config.ts"), /source: "\/funds\/pay-box-maker", destination: "\/funds"/);
});

test("a payment form that is no longer listed is not paid", () => {
  const pay = finance.slice(finance.indexOf("const postBoxMakerCashout"), finance.indexOf("const submitBoxMakerCashout"));
  assert.match(pay, /p_request_ids: selectedBoxMakerCashoutRequests\.map/);
  assert.match(finance, /disabled=\{saving \|\| !selectedBoxMakerCashoutRequests\.length\}/);
});

test("a Finance popup does not open another popup", () => {
  assert.doesNotMatch(finance, /categoryEditor \? <Modal/);
  const openReceiptForm = finance.slice(finance.indexOf("const openReceiptForm"), finance.indexOf("const cancelEntry"));
  assert.match(openReceiptForm, /setSelectedTransaction\(null\)/);
});

test("a quotation has its own address and returns to the page it was opened from", () => {
  for (const [path, view, record] of [
    [quotationFormPath(), "Price Quotations", { quotationId: null, mode: "new", parentPath: "/price-quotations" }],
    [quotationFormPath(job), "Price Quotations", { quotationId: job, mode: "edit", parentPath: "/price-quotations" }],
    [quotationReviewPath("Price Quotation Review", job), "Price Quotation Review", { quotationId: job, mode: "review", parentPath: "/quotation-review" }],
    [quotationReviewPath("Approvals", job), "Approvals", { quotationId: job, mode: "review", parentPath: "/approvals" }],
    [quotationCostingPath("Quotation Costing Overview", job), "Quotation Costing Overview", { quotationId: job, mode: "costing", parentPath: "/quotation-costing" }],
    [quotationCostingPath("Price Quotation Review", job), "Price Quotation Review", { quotationId: job, mode: "costing", parentPath: "/quotation-review" }],
  ]) {
    assert.deepEqual(quotationRecord(path), record);
    assert.equal(workspacePageView(path), view);
    assert.equal(isRecordPath(path), true);
    assert.equal(safeReturnPath(path), path);
  }
  for (const path of [null, "/price-quotations", "/approvals", "/quotation-review"]) assert.equal(quotationRecord(path), null);
});

const between = (start, end) => workspace.slice(workspace.indexOf(start), workspace.indexOf(end)).replace(/\/\*[\s\S]*?\*\//g, "");

test("quotation screens are pages that warn before losing entries", () => {
  const editorScreen = between("function PriceQuotationWorkspace(", "function PriceQuotationReviewContentLegacy(");
  assert.match(editorScreen, /<RecordPage[\s\S]*ref=\{editorRef\}/);
  assert.doesNotMatch(editorScreen, /overflow-y-auto bg-/);
  const review = between("function PriceQuotationReview({", "function GeneralManagerCostingReview(");
  const costing = between("function GeneralManagerCostingReview(", "function SubmissionReview(");
  for (const screen of [review, costing]) {
    assert.match(screen, /<RecordPage/);
    assert.match(screen, /ref=\{formRef\}/);
    assert.match(screen, /window\.location\.pathname !== recordPath/);
    assert.doesNotMatch(screen, /fixed inset-0/);
  }
});

test("a refresh in the background does not reload a costing that did not change", () => {
  const review = between("function PriceQuotationReview({", "function GeneralManagerCostingReview(");
  assert.match(review, /JSON\.stringify\(quotationItemsForQuote\(store\.quotation_items, quotation\.id\)\)/);
});

test("a costing under review loads once, after the settings it uses", () => {
  const review = between("function PriceQuotationReview({", "function GeneralManagerCostingReview(");
  assert.match(review, /if \(!settingsChecked\) return;\s*let active = true;\s*setProductCostingsLoading\(true\)/);
});

test("a quotation form is filled only after its products and pictures have loaded", () => {
  assert.match(workspace, /record\?\.quotationId && detailsLoaded/);
  assert.match(workspace, /loadedTables\.current\.has\("quotation_items"\) && loadedTables\.current\.has\("price_quotation_illustrations"\)/);
});

test("only the production approver's own queue is open to them in Approvals", () => {
  const approvals = between("function Submissions({", "function Production({");
  assert.match(approvals, /productionOnly \|\| !detailsLoaded\s*\? undefined/);
});

test("a history entry remembers where the user came from", () => {
  assert.equal(savedPreviousPath({ workspaceFrom: "/production" }), "/production");
  for (const state of [null, undefined, {}, { workspaceFrom: 1 }]) assert.equal(savedPreviousPath(state), undefined);
});

test("a menu click checks for unsaved entries, because forms can now be pages", () => {
  const link = workspace.slice(workspace.indexOf("const openPageLink"), workspace.indexOf("const switchSidebarWorkspace"));
  assert.match(link, /leavePage\(\(\) => navigate\(view\)\)/);
});

test("a history entry without a saved position counts as the first", () => {
  assert.equal(savedHistoryIndex({ workspaceIndex: 3 }), 3);
  for (const state of [null, undefined, {}, { workspaceIndex: "3" }, { workspaceIndex: -1 }]) {
    assert.equal(savedHistoryIndex(state), 0);
  }
});

test("a page the role cannot open falls back to its first page with a message", () => {
  assert.match(workspace, /const canOpenView = /);
  assert.match(workspace, /canOpenView\(safeInitialView\) \? safeInitialView : defaultWorkspaceView/);
  assert.match(workspace, /You don't have access to that page\./);
});

test("Back and Refresh check for unsaved entries", () => {
  assert.match(workspace, /addEventListener\("popstate", openHistoryEntry, true\)/);
  assert.match(workspace, /event\.stopImmediatePropagation\(\)/);
  assert.match(workspace, /addEventListener\("beforeunload"/);
  assert.match(workspace, /findUnsavedForm\(\)/);
});

test("a purchase request, form or project has its own address and returns to its page", () => {
  const request = maker;
  for (const [path, view, record] of [
    [purchaseFormPath(), "Purchase Requests", { kind: "new", requestId: null, projectFundId: null, parentPath: "/purchase-requests" }],
    [purchaseFormPath(job), "Purchase Requests", { kind: "new", requestId: null, projectFundId: job, parentPath: purchaseProjectPath(job) }],
    [purchaseProjectPath(job), "Purchase Requests", { kind: "project", requestId: null, projectFundId: job, parentPath: "/purchase-requests" }],
    [purchaseRequestPath(request), "Purchase Requests", { kind: "request", requestId: request, projectFundId: null, parentPath: "/purchase-requests" }],
    [purchaseRequestPath(request, true), "Purchase Requests", { kind: "edit", requestId: request, projectFundId: null, parentPath: purchaseRequestPath(request) }],
    ...[["/funds", "Finance Overview"], ["/finance-approval", "Finance Approvals"], ["/finance-requests", "Finance Requests"],
      ["/transactions-history", "Finance Transactions History"], ["/project-monitoring", "Finance Monitoring"], [financeProjectPath(job), "Finance Monitoring"]]
      .map(([parentPath, page]) => [financePurchasePath(parentPath, request), page, { kind: "request", requestId: request, projectFundId: null, parentPath }]),
  ]) {
    assert.deepEqual(purchaseRecord(path), record, path);
    assert.equal(workspacePageView(path), view, path);
    assert.equal(isRecordPath(path), true, path);
    assert.equal(financeRecord(path), null, path);
    assert.equal(safeReturnPath(path), path);
  }
});
