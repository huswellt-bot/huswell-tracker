// Shapes and wording for Purchase Requests. The database does the counting;
// the form repeats only what it must show while someone is choosing items.

export type PurchaseProject = {
  /** Null when the project cannot be bought for yet; block_reason says why. */
  project_fund_id: string | null;
  production_job_id: string | null;
  project_name: string;
  client_name: string | null;
  quotation_no: string | null;
  spending_limit: number;
  purchases_spent: number;
  labor_spent: number;
  other_spent: number;
  pending: number;
  spent: number;
  remaining: number;
  is_completed: boolean;
  not_final: boolean;
  may_be_incomplete: boolean;
  budget_status: "no_limit" | "within_limit" | "over_limit" | "under_budget" | "on_budget" | "over_budget";
  block_reason: string | null;
};

/** One costing line inside a product, to show where its cost comes from. */
export type ProductCostLine = {
  item_key: string;
  description: string;
  calculation_type: "quantity_unit_cost" | "fixed_amount";
  quantity: number;
  unit_cost: number;
  line_total: number;
  is_labor: boolean;
};

/** A quotation product, or something bought that is not one of them. */
export type PurchaseMaterial = {
  item_key: string;
  product_description: string | null;
  description: string;
  calculation_type: "quantity_unit_cost" | "fixed_amount";
  in_costing: boolean;
  is_labor: boolean;
  unit_cost: number;
  /** A quantity, or pesos for a fixed cost. The same goes for bought, pending and remaining. */
  costed: number;
  costed_total: number;
  bought: number;
  pending: number;
  bought_cost: number;
  remaining: number;
  cost_difference: number;
  leftover_reason: LeftoverReason | null;
  /** Pesos in requests made from costing lines, before the list followed the quotation. */
  earlier_amount: number;
  costing: ProductCostLine[];
  purchases: {
    request_id: string; request_no: string; supplier_name: string; status: PurchaseRequestStatus; quantity: number;
    unit_price: number; line_total: number; reason: string | null; created_by_name: string; created_at: string;
  }[];
  status: "labor" | "not_in_costing" | "over_quantity" | "higher_price" | "fully_bought" | "partly_bought" | "not_bought" | "earlier_request";
};

export type PurchaseRequestStatus =
  | "waiting_finance" | "waiting_gm" | "released" | "completed" | "returned" | "rejected" | "cancelled" | "reversed";

export type PurchaseRequestRow = {
  id: string;
  request_no: string;
  project_fund_id: string;
  project_name: string;
  client_name: string | null;
  quotation_no: string | null;
  supplier_name: string;
  total_amount: number;
  status: PurchaseRequestStatus;
  created_by_name: string;
  is_mine: boolean;
  created_at: string;
};

export type PurchaseRequestItem = {
  id: string;
  item_key: string;
  in_costing: boolean;
  product_description: string | null;
  description: string;
  calculation_type: PurchaseMaterial["calculation_type"];
  costed_quantity: number;
  costed_unit_cost: number;
  quantity: number;
  unit_price: number;
  line_total: number;
  reason: string | null;
  /** The product's costing now. Null for items that are not a quotation product. */
  costing: ProductCostLine[] | null;
};

export type PurchaseRequestDetails = PurchaseRequestRow & {
  note: string | null;
  limit_reason: string | null;
  version: number;
  transaction_id: string | null;
  transaction_date: string | null;
  reference_number: string | null;
  receipt_storage_path: string | null;
  returned_amount: number;
  pending_return_amount: number;
  items: PurchaseRequestItem[];
  events: { id: string; action: string; note: string | null; amount: number | null; created_at: string; actor_name: string }[];
  project: PurchaseProject;
  project_balance: number | null;
  can_edit: boolean;
  can_cash_out: boolean;
  can_undo_cash_out: boolean;
  can_review: boolean;
  can_reverse: boolean;
  can_add_receipt: boolean;
  can_return_leftover: boolean;
};

export type PurchaseProjectDetails = {
  project: PurchaseProject;
  materials: PurchaseMaterial[];
  requests: PurchaseRequestRow[];
  labor_payments: { id: string; date: string; amount: number; box_maker_name: string | null; reference: string | null }[];
  can_request: boolean;
  can_mark_leftover: boolean;
  can_mark_labor: boolean;
};

const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

type Tone = "approved" | "pending" | "rejected" | "neutral";
type StatusLabel = { status: Tone; label: string };

export const purchaseStatus = (status: PurchaseRequestStatus): StatusLabel => ({
  waiting_finance: { status: "pending", label: "Waiting for Finance" },
  waiting_gm: { status: "pending", label: "Waiting for GM" },
  released: { status: "approved", label: "Released, receipt needed" },
  completed: { status: "approved", label: "Completed" },
  returned: { status: "rejected", label: "Returned, needs changes" },
  rejected: { status: "rejected", label: "Rejected" },
  cancelled: { status: "neutral", label: "Cancelled" },
  reversed: { status: "neutral", label: "Reversed" },
} satisfies Record<PurchaseRequestStatus, StatusLabel>)[status];

export type RequestFilter = "all" | "action" | "waiting_finance" | "waiting_gm" | "released" | "closed";
export const requestFilters: { value: RequestFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "action", label: "Needs action" },
  { value: "waiting_finance", label: "Waiting for Finance" },
  { value: "waiting_gm", label: "Waiting for GM" },
  { value: "released", label: "Released" },
  { value: "closed", label: "Closed" },
];

/** Returned requests and missing receipts are what Production still has to do. */
export const needsAction = (row: Pick<PurchaseRequestRow, "status">) => ["returned", "released"].includes(row.status);

const matches = (search: string, values: (string | null)[]) => {
  const wanted = search.trim().toLowerCase();
  return !wanted || values.some((value) => value?.toLowerCase().includes(wanted));
};

export const filterRequests = (rows: PurchaseRequestRow[], filter: RequestFilter, search: string) =>
  rows.filter((row) =>
    (filter === "all"
      || (filter === "action" ? needsAction(row)
        : filter === "closed" ? ["completed", "rejected", "cancelled", "reversed"].includes(row.status)
          : row.status === filter))
    && matches(search, [row.request_no, row.project_name, row.client_name, row.quotation_no, row.supplier_name]));

export type BudgetFilter = "all" | "within" | "over";
export const budgetFilters: { value: BudgetFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "within", label: "Within limit" },
  { value: "over", label: "Over limit" },
];

export const matchesBudget = (project: Pick<PurchaseProject, "budget_status"> | undefined, filter: BudgetFilter) => {
  if (filter === "all") return true;
  const over = ["over_limit", "over_budget"].includes(project?.budget_status ?? "");
  return filter === "over" ? over : Boolean(project) && project?.budget_status !== "no_limit" && !over;
};

export const filterProjects = (rows: PurchaseProject[], filter: BudgetFilter, search: string) =>
  rows.filter((row) => matchesBudget(row, filter) && matches(search, [row.project_name, row.client_name, row.quotation_no]));

export const budgetStatus = (project: PurchaseProject, money: (value: number) => string): StatusLabel => {
  const saved = cents(project.spending_limit - project.spent);
  const labels: Record<PurchaseProject["budget_status"], StatusLabel> = {
    no_limit: { status: "neutral", label: "No costing" },
    within_limit: { status: "approved", label: "Within limit" },
    over_limit: { status: "rejected", label: `Over limit by ${money(-project.remaining)}` },
    under_budget: { status: "approved", label: `Under budget by ${money(saved)}` },
    on_budget: { status: "approved", label: "On budget" },
    over_budget: { status: "rejected", label: `Over budget by ${money(-saved)}` },
  };
  return labels[project.budget_status];
};

export type SpendingSummary = {
  value: string;
  label: string;
  tone: "good" | "bad" | "neutral";
  detail: string;
  breakdown: string;
  notes: string[];
};

/** One main number for the spending box. Zero amounts are left out. */
export const spendingSummary = (project: PurchaseProject, money: (value: number) => string): SpendingSummary => {
  const saved = cents(project.spending_limit - project.spent);
  const main: Record<PurchaseProject["budget_status"], Pick<SpendingSummary, "value" | "label" | "tone">> = {
    no_limit: { value: money(project.spent), label: "spent", tone: "neutral" },
    within_limit: { value: money(project.remaining), label: "left to spend", tone: "good" },
    over_limit: { value: money(-project.remaining), label: "over the limit", tone: "bad" },
    under_budget: { value: money(saved), label: "under budget", tone: "good" },
    on_budget: { value: "On budget", label: "", tone: "good" },
    over_budget: { value: money(-saved), label: "over budget", tone: "bad" },
  };
  const sources: [string, number][] = [
    ["Purchases", project.purchases_spent],
    ["Box Maker labor", project.labor_spent],
    ["Other project cash-outs", project.other_spent],
  ];
  return {
    ...main[project.budget_status],
    detail: [
      project.budget_status === "no_limit" ? "No costing yet" : `${money(project.spent)} spent of ${money(project.spending_limit)} limit`,
      project.pending ? `${money(project.pending)} pending` : "",
    ].filter(Boolean).join(" · "),
    breakdown: sources.filter(([, value]) => value).map(([label, value]) => `${label} ${money(value)}`).join(" · "),
    notes: [
      project.not_final ? "Not final: payments are pending or Box Maker labor is not fully paid." : "",
      project.may_be_incomplete ? "Earlier spending may not be recorded." : "",
    ].filter(Boolean),
  };
};

export type MaterialFilter = "all" | "open" | "exceeded";
export const materialFilters: { value: MaterialFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "open", label: "Not fully bought" },
  { value: "exceeded", label: "Exceeded" },
];

export const itemExceeded = (item: PurchaseMaterial) => ["over_quantity", "higher_price", "not_in_costing"].includes(item.status);
/** Counts what the GM already released, so an item still waiting is not bought yet. */
export const itemNotFullyBought = (item: PurchaseMaterial) => item.in_costing && !item.is_labor && item.status !== "earlier_request" && item.bought < item.costed;

export const filterMaterials = (rows: PurchaseMaterial[], filter: MaterialFilter) =>
  rows.filter((row) => filter === "all" || (filter === "open" ? itemNotFullyBought(row) : itemExceeded(row)));

export const materialStatus = (item: PurchaseMaterial): StatusLabel => ({
  labor: { status: "neutral", label: "Labor" },
  not_in_costing: { status: "rejected", label: "Not in quotation" },
  over_quantity: { status: "rejected", label: item.calculation_type === "fixed_amount" ? "Over amount" : "Over quantity" },
  higher_price: { status: "rejected", label: "Higher price" },
  fully_bought: { status: "approved", label: "Fully bought" },
  partly_bought: { status: "pending", label: "Partly bought" },
  not_bought: { status: "neutral", label: "Not bought" },
  earlier_request: { status: "neutral", label: "Requested earlier" },
} satisfies Record<PurchaseMaterial["status"], StatusLabel>)[item.status];

export type LeftoverReason = "not_needed" | "existing_stock" | "not_recorded";
export const leftoverReasons: Record<LeftoverReason, string> = {
  not_needed: "Not needed",
  existing_stock: "Used existing stock",
  not_recorded: "Bought but not recorded",
};

const eventLabels: Record<string, string> = {
  submitted: "Submitted to Finance",
  resubmitted: "Changed and sent to Finance again",
  edited: "Edited",
  cancelled: "Cancelled",
  returned_by_finance: "Returned by Finance",
  cashed_out: "Cashed out by Finance, sent to the GM",
  cash_out_cancelled: "Cash out cancelled by Finance",
  approved: "Approved by the GM and released",
  returned_by_gm: "Returned by the GM",
  rejected: "Rejected by the GM",
  reversed: "Reversed by the GM",
  receipt_added: "Receipt added",
  leftover_submitted: "Returned money recorded, sent to the GM",
  leftover_approved: "Returned money approved",
  leftover_rejected: "Returned money rejected",
  leftover_cancelled: "Returned money entry cancelled",
  leftover_reversed: "Returned money reversed",
};
export const eventLabel = (action: string) => eventLabels[action] ?? action.replaceAll("_", " ");

/** One line of the form. */
export type DraftLine = { quantity: string; price: string; reason: string };
export type DraftExtra = DraftLine & { id: string; description: string };

export const lineTotal = (line: DraftLine) => cents((Number(line.quantity) || 0) * (Number(line.price) || 0));

/** Requests made from costing lines name the product they belong to. Quotation products do not. */
export const isEarlierItem = (item: Pick<PurchaseRequestItem, "in_costing" | "product_description">) =>
  item.in_costing && item.product_description !== null;

/** What other requests took for this product before the list followed the quotation. */
export const earlierAmount = (item: PurchaseMaterial, original: PurchaseRequestItem[] = []) => {
  const name = (value: string | null) => (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const own = original.filter((row) => isEarlierItem(row) && name(row.product_description) === name(item.description));
  return Math.max(cents(item.earlier_amount - own.reduce((sum, row) => sum + row.line_total, 0)), 0);
};

/** What is left to take, giving back what the request being edited already holds. */
export const availableToBuy = (item: PurchaseMaterial, original?: PurchaseRequestItem) =>
  Math.max(Math.round((item.costed - item.bought - item.pending + (original?.quantity ?? 0)) * 1000) / 1000, 0);

export const startingLine = (item: PurchaseMaterial, available: number, reason = ""): DraftLine => ({
  quantity: available > 0 ? String(available) : "",
  price: item.unit_cost > 0 ? String(item.unit_cost) : "",
  reason,
});

export const goesOverQuotation = (line: DraftLine, available: number) => (Number(line.quantity) || 0) > available;

/** The first thing to fix before sending, or null. The server checks again. */
export const draftProblem = (draft: {
  supplier: string;
  lines: { item: PurchaseMaterial; line: DraftLine; available: number }[];
  extras: DraftExtra[];
  overLimit: boolean;
  limitReason: string;
}) => {
  if (!draft.lines.length && !draft.extras.length) return "Select at least one product to buy.";
  for (const { item, line, available } of draft.lines) {
    if (!(Number(line.quantity) > 0) || !(Number(line.price) >= 0) || line.price.trim() === "")
      return `Enter a quantity and cost for "${item.description}".`;
    if (goesOverQuotation(line, available) && !line.reason.trim()) return `Add a reason for buying more of "${item.description}" than the quotation.`;
  }
  for (const extra of draft.extras) {
    if (!extra.description.trim() || !(Number(extra.quantity) > 0) || !(Number(extra.price) > 0)) return "Every added item needs a name, quantity and price.";
    if (!extra.reason.trim()) return `Add a reason for "${extra.description.trim()}", which is not in the quotation.`;
  }
  if (!draft.supplier.trim()) return "Enter the supplier.";
  if (draft.overLimit && !draft.limitReason.trim()) return "Add a reason for going over the spending limit.";
  return null;
};
