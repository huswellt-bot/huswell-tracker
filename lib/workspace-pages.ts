/** The CRM pages, their addresses and the names shown in the browser tab. */
export const WORKSPACE_PAGES = [
  { view: "Dashboard", slug: "dashboard", title: "Dashboard" },
  { view: "Approvals", slug: "approvals", title: "Approvals" },
  { view: "Leads", slug: "leads", title: "Leads" },
  { view: "Project Status", slug: "project-status", title: "Project Status" },
  { view: "Lead Costing", slug: "lead-costing", title: "Lead Costing" },
  { view: "Price Quotations", slug: "price-quotations", title: "Price Quotations" },
  { view: "Price Quotation Review", slug: "quotation-review", title: "Quotation Review Queue" },
  { view: "Quotation Costing Overview", slug: "quotation-costing", title: "Quotation Costing" },
  { view: "Production", slug: "production", title: "Production" },
  { view: "Purchase Requests", slug: "purchase-requests", title: "Purchase Requests" },
  { view: "BM Payroll", slug: "bm-payroll", title: "BM Payroll" },
  { view: "Labor Payment Summary", slug: "labor-payment-summary", title: "Labor Payment Summary" },
  { view: "Printing Summary", slug: "print-summary", title: "Print Summary" },
  { view: "Printing", slug: "print-requests", title: "Print Requests" },
  { view: "Printing Costing", slug: "print-costing", title: "Print Costing" },
  { view: "Printing Suppliers", slug: "print-suppliers", title: "Suppliers" },
  { view: "Finance Overview", slug: "funds", title: "Funds" },
  { view: "Finance Approvals", slug: "finance-approval", title: "Finance Approval" },
  { view: "Finance Monitoring", slug: "project-monitoring", title: "Projects" },
  { view: "Finance Requests", slug: "finance-requests", title: "Requests" },
  { view: "Finance Commissions", slug: "commission-payables", title: "Commissions" },
  { view: "Finance Transactions History", slug: "transactions-history", title: "History" },
  { view: "Commissions", slug: "commissions", title: "Commissions" },
  { view: "Supplier's List", slug: "suppliers", title: "Suppliers" },
  { view: "Announcements", slug: "announcements", title: "Announcements" },
  { view: "Policy", slug: "policy", title: "Policy" },
  { view: "Attendance", slug: "attendance", title: "Attendance" },
  { view: "Salary", slug: "salary", title: "Salary" },
  { view: "Letter Request", slug: "letter-requests", title: "Letter Request" },
  { view: "Settings", slug: "settings", title: "Settings" },
  { view: "Profile", slug: "profile", title: "Profile" },
] as const;

export type WorkspacePageView = (typeof WORKSPACE_PAGES)[number]["view"];

/** Old addresses people may have saved. They open the page that replaced them. */
const MOVED_ADDRESSES = new Map<string, WorkspacePageView>([
  ["/finance-dashboard", "Finance Overview"],
  ["/capital-working-funds", "Finance Overview"],
  ["/cash-in-cash-out", "Finance Overview"],
]);

export const workspacePagePath = (view: string) => {
  const page = WORKSPACE_PAGES.find((item) => item.view === view);
  return page && `/${page.slug}`;
};

const RECORD_ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const PRODUCTION_RECORD = new RegExp(
  `^/production/(${RECORD_ID})(?:/(record-delivery|request-payment)|/box-makers/(${RECORD_ID})(?:/(add-boxes))?)?$`,
);
const PAYROLL_RECORD = new RegExp(`^/bm-payroll/(${RECORD_ID})$`);
const FINANCE_RECORD = new RegExp(
  `^/(?:(project-monitoring)/(${RECORD_ID})|(funds|finance-requests|commission-payables|project-monitoring|transactions-history)/(request-working-funds))$`,
);

export type ProductionRecordForm = "record-delivery" | "request-payment" | "add-boxes";

export const productionRecordPath = (jobId: string, assignmentId?: string, form?: ProductionRecordForm) =>
  ["/production", jobId, assignmentId && `box-makers/${assignmentId}`, form].filter(Boolean).join("/");

export const payrollRecordPath = (jobId: string) => `/bm-payroll/${jobId}`;

/** Reads the project, Box Maker and form from a Production address. */
export const productionRecord = (path: string | null) => {
  const match = path?.match(PRODUCTION_RECORD);
  if (!match) return null;
  return {
    jobId: match[1],
    assignmentId: match[3] ?? null,
    form: (match[2] ?? match[4] ?? null) as ProductionRecordForm | null,
  };
};

export const payrollRecordJobId = (path: string | null) => path?.match(PAYROLL_RECORD)?.[1] ?? null;

export type FinanceRecordForm = "request-working-funds";

export const financeProjectPath = (projectFundId: string) => `/project-monitoring/${projectFundId}`;

/** A Finance form opens inside the page it was started from. */
export const financeFormPath = (view: WorkspacePageView, form: FinanceRecordForm) =>
  `${workspacePagePath(view)}/${form}`;

/** Reads the project or form, and the page it returns to, from a Finance address. */
export const financeRecord = (path: string | null) => {
  const match = path?.match(FINANCE_RECORD);
  if (!match) return null;
  const parentPath = `/${match[1] ?? match[3]}`;
  return {
    projectFundId: match[2] ?? null,
    form: (match[4] ?? null) as FinanceRecordForm | null,
    parentPath,
    parentTitle: WORKSPACE_PAGES.find((item) => `/${item.slug}` === parentPath)?.title ?? "Finance",
  };
};

export type QuotationRecordMode = "new" | "edit" | "review" | "costing";

const QUOTATION_RECORDS: { address: RegExp; mode: QuotationRecordMode }[] = [
  { address: /^\/(price-quotations)\/new$/, mode: "new" },
  { address: new RegExp(`^/(price-quotations)/(${RECORD_ID})/edit$`), mode: "edit" },
  { address: new RegExp(`^/(quotation-review|approvals/quotation)/(${RECORD_ID})$`), mode: "review" },
  { address: new RegExp(`^/(quotation-costing)/(${RECORD_ID})$`), mode: "costing" },
  { address: new RegExp(`^/(quotation-review)/(${RECORD_ID})/costing$`), mode: "costing" },
];

/** The form for a new Price Quotation, or for editing one. */
export const quotationFormPath = (quotationId?: string) =>
  quotationId ? `/price-quotations/${quotationId}/edit` : "/price-quotations/new";

/** A review opens inside the queue it was started from. */
export const quotationReviewPath = (view: "Price Quotation Review" | "Approvals", quotationId: string) =>
  view === "Approvals" ? `/approvals/quotation/${quotationId}` : `/quotation-review/${quotationId}`;

export const quotationCostingPath = (view: "Price Quotation Review" | "Quotation Costing Overview", quotationId: string) =>
  view === "Price Quotation Review" ? `/quotation-review/${quotationId}/costing` : `/quotation-costing/${quotationId}`;

/** Reads the quotation, the screen and the page it returns to, from a quotation address. */
export const quotationRecord = (path: string | null) => {
  for (const { address, mode } of QUOTATION_RECORDS) {
    const match = path?.match(address);
    if (match) return { quotationId: match[2] ?? null, mode, parentPath: `/${match[1].split("/")[0]}` };
  }
  return null;
};

export type PurchaseRecord = {
  kind: "request" | "new" | "edit" | "project";
  requestId: string | null;
  projectFundId: string | null;
  parentPath: string;
};

const PURCHASE_PAGE = "/purchase-requests";
const PURCHASE_FORM = new RegExp(`^/purchase-requests(?:/project/(${RECORD_ID}))?/new$`);
const PURCHASE_PROJECT = new RegExp(`^/purchase-requests/project/(${RECORD_ID})$`);
const PURCHASE_REQUEST = new RegExp(`^/purchase-requests/(${RECORD_ID})(/edit)?$`);
// Finance and the GM open a request inside the page they started from.
const FINANCE_PURCHASE = new RegExp(
  `^(/(?:funds|finance-approval|finance-requests|transactions-history|project-monitoring(?:/${RECORD_ID})?))/purchase/(${RECORD_ID})$`,
);

export const purchaseProjectPath = (projectFundId: string) => `${PURCHASE_PAGE}/project/${projectFundId}`;
export const purchaseFormPath = (projectFundId?: string) => `${projectFundId ? purchaseProjectPath(projectFundId) : PURCHASE_PAGE}/new`;
export const purchaseRequestPath = (requestId: string, edit = false) => `${PURCHASE_PAGE}/${requestId}${edit ? "/edit" : ""}`;
export const financePurchasePath = (parentPath: string, requestId: string) => `${parentPath}/purchase/${requestId}`;

/** Reads the request, form or project, and the page it returns to, from a purchase address. */
export const purchaseRecord = (path: string | null): PurchaseRecord | null => {
  const form = path?.match(PURCHASE_FORM);
  if (form) return { kind: "new", requestId: null, projectFundId: form[1] ?? null, parentPath: form[1] ? purchaseProjectPath(form[1]) : PURCHASE_PAGE };
  const project = path?.match(PURCHASE_PROJECT);
  if (project) return { kind: "project", requestId: null, projectFundId: project[1], parentPath: PURCHASE_PAGE };
  const request = path?.match(PURCHASE_REQUEST);
  if (request) return { kind: request[2] ? "edit" : "request", requestId: request[1], projectFundId: null, parentPath: request[2] ? purchaseRequestPath(request[1]) : PURCHASE_PAGE };
  const finance = path?.match(FINANCE_PURCHASE);
  if (finance) return { kind: "request", requestId: finance[2], projectFundId: null, parentPath: finance[1] };
  return null;
};

/** True for an address that opens one record inside a page. */
export const isRecordPath = (path: string) =>
  PRODUCTION_RECORD.test(path) || PAYROLL_RECORD.test(path) || FINANCE_RECORD.test(path) || quotationRecord(path) !== null || purchaseRecord(path) !== null;

export const workspacePageView = (path: string): WorkspacePageView | undefined => {
  if (PRODUCTION_RECORD.test(path)) return "Production";
  if (PAYROLL_RECORD.test(path)) return "BM Payroll";
  const parent = (financeRecord(path) ?? quotationRecord(path) ?? purchaseRecord(path))?.parentPath ?? path;
  // A record can sit inside another record, such as a request inside its project.
  const page = parent === path ? path : `/${parent.split("/")[1]}`;
  return WORKSPACE_PAGES.find((item) => `/${item.slug}` === page)?.view ?? MOVED_ADDRESSES.get(page);
};

export const workspacePageTitle = (view: string) =>
  `${WORKSPACE_PAGES.find((item) => item.view === view)?.title ?? "Workspace"} · Huswell`;

/** Where to go after sign-in. Anything that is not a CRM page goes home. */
export const safeReturnPath = (path: string | null) =>
  path && workspacePageView(path) ? path : "/";

/** The position of a page in the browser history, saved with each entry. */
export const savedHistoryIndex = (state: unknown) => {
  const index = (state as { workspaceIndex?: unknown } | null | undefined)?.workspaceIndex;
  return typeof index === "number" && index > 0 ? index : 0;
};

/** The address the user came from, saved with each entry. */
export const savedPreviousPath = (state: unknown) => {
  const path = (state as { workspaceFrom?: unknown } | null | undefined)?.workspaceFrom;
  return typeof path === "string" ? path : undefined;
};
