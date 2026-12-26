/** The CRM pages, their addresses and the names shown in the browser tab. */
export const WORKSPACE_PAGES = [
  { view: "Dashboard", slug: "dashboard", title: "Dashboard" },
  { view: "Approvals", slug: "approvals", title: "Approvals" },
  { view: "Leads", slug: "leads", title: "Leads" },
  { view: "Lead Costing", slug: "lead-costing", title: "Lead Costing" },
  { view: "Price Quotations", slug: "price-quotations", title: "Price Quotations" },
  { view: "Price Quotation Review", slug: "quotation-review", title: "Quotation Review Queue" },
  { view: "Quotation Costing Overview", slug: "quotation-costing", title: "Quotation Costing" },
  { view: "Production", slug: "production", title: "Production" },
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

export const workspacePageView = (path: string): WorkspacePageView | undefined =>
  WORKSPACE_PAGES.find((item) => `/${item.slug}` === path)?.view ?? MOVED_ADDRESSES.get(path);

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
