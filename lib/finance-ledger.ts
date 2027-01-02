// How a Finance entry moves money, seen from one fund. This mirrors the ledger
// entries the database posts, so the lists on screen add up to its balances.

type Row = Record<string, unknown>;

export type LedgerView = "company" | "cash" | "capital" | "working" | "daily" | "project";
export type EntryMovement = { in: number; out: number; transfer: number };

const directions: Record<LedgerView, Record<string, "in" | "out">> = {
  company: {
    capital_contribution: "in",
    project_cash_in: "in",
    project_cash_out: "out",
    project_cash_out_return: "out",
    operating_cash_out: "out",
    commission_payout: "out",
  },
  cash: {
    project_cash_in: "in",
    project_cash_out: "out",
    project_cash_out_return: "out",
    operating_cash_out: "out",
    commission_payout: "out",
  },
  capital: {
    capital_contribution: "in",
    working_to_capital: "in",
    capital_to_working: "out",
  },
  working: {
    capital_to_working: "in",
    working_fund_repayment: "in",
    daily_fund_return: "in",
    working_to_capital: "out",
    working_fund_support: "out",
    daily_fund_allocation: "out",
  },
  daily: {
    daily_fund_allocation: "in",
    operating_cash_out: "out",
    daily_fund_return: "out",
  },
  project: {
    project_cash_in: "in",
    working_fund_support: "in",
    project_cash_out: "out",
    project_cash_out_return: "out",
    commission_payout: "out",
    working_fund_repayment: "out",
  },
};

const cents = (value: number) => Math.round(value * 100) / 100;
const numeric = (value: unknown) => Number(value) || 0;

/** A reversal acts on the kind of entry it reverses. */
export const entryKind = (row: Row) =>
  row.transaction_kind === "adjustment"
    ? String(row.original_kind ?? "adjustment")
    : String(row.transaction_kind ?? "");

/** Reversed entries were posted; their reversal is a second, opposite entry. */
export const movesLedger = (row: Row) =>
  row.status === "approved" || row.status === "voided";

export const belongsToView = (row: Row, view: LedgerView) =>
  Boolean(directions[view][entryKind(row)]);

export function entryMovement(row: Row, view: LedgerView): EntryMovement {
  // Money a supplier gave back lowers Cash Out, and a reversal undoes its entry.
  const opposite = (row.transaction_kind === "adjustment") !== (entryKind(row) === "project_cash_out_return");
  const amount = opposite ? -numeric(row.amount) : numeric(row.amount);
  const direction = directions[view][entryKind(row)];
  return {
    in: direction === "in" ? amount : 0,
    out: direction === "out" ? amount : 0,
    transfer: direction ? 0 : amount,
  };
}

export function ledgerTotals(rows: Row[], view: LedgerView) {
  const totals = { in: 0, out: 0, transfer: 0 };
  rows.filter(movesLedger).forEach((row) => {
    const movement = entryMovement(row, view);
    totals.in += movement.in;
    totals.out += movement.out;
    totals.transfer += movement.transfer;
  });
  return {
    in: cents(totals.in),
    out: cents(totals.out),
    transfer: cents(totals.transfer),
    net: cents(totals.in - totals.out),
  };
}

export function projectMoney(project: Row | null | undefined) {
  const difference = cents(numeric(project?.total_quotation) - numeric(project?.client_cash_in));
  return { toCollect: Math.max(difference, 0), overpaid: Math.max(-difference, 0) };
}

/** The words the CRM uses for each commission share. */
export const commissionRoleLabel = (role: unknown) =>
  role === "sales_agent" ? "Sales Agent" : role === "costing_se" ? "Co-Worker"
    : role === "self_handled_se" ? "Sales Origin (self-handled)"
      : role === "originating_se" ? "Sales Origin"
      : role === "team_main_se" || role === "team_se" ? "Pricing team"
        : financeStatusLabel(role);

const outgoingKinds = ["project_cash_out", "operating_cash_out", "commission_payout"];

/** Money out may be recorded first and get its receipt later. */
export const missingReceipt = (row: Row) =>
  outgoingKinds.includes(String(row.transaction_kind))
  && ["pending", "approved"].includes(String(row.status))
  && !row.receipt_storage_path;

/** Repayments and returns move money between funds, so their receipt is optional and never shown as missing. */
export const canAddReceipt = (row: Row) =>
  missingReceipt(row)
  || (["working_fund_repayment", "daily_fund_return"].includes(String(row.transaction_kind))
    && ["pending", "approved"].includes(String(row.status))
    && !row.receipt_storage_path);

/** A returned entry that was resubmitted is done, and a cancelled one was not rejected. */
export const entryStatus = (row: Row) => {
  if (row.status === "revision_requested" && row.has_active_revision_child === true) return "corrected";
  if (row.status === "rejected" && row.cancelled_at) return "cancelled";
  return String(row.status ?? "");
};

/** Why a commission share is or is not paid yet, in words the officer can use. */
export const commissionPayoutStatus = (state: unknown, clientOwes: string) => {
  const states: Record<string, { status: string; label: string }> = {
    paid: { status: "paid", label: "Paid" },
    ready: { status: "ready", label: "Ready to pay" },
    pending_approval: { status: "pending", label: "Waiting for GM approval" },
    needs_correction: { status: "pending", label: "Accounting is correcting the payout" },
    insufficient_balance: { status: "pending", label: "Waiting for project funds" },
    waiting_client: { status: "neutral", label: "Client still owes " + clientOwes },
    not_applicable: { status: "neutral", label: "No payout required" },
  };
  return states[String(state)] ?? { status: "pending", label: "Not yet paid" };
};

/** A share's amount is the full amount to pay: the commission plus the GM's incentive. */
export function commissionParts(share: Row) {
  const total = cents(numeric(share.amount));
  const incentive = cents(numeric(share.incentive_amount));
  return { commission: cents(total - incentive), incentive, total };
}

/** The incentive can change until Accounting requests the payout. The database checks the same thing. */
export const canSetIncentive = (share: Row) =>
  numeric(share.amount) > 0 && ["waiting_client", "ready", "insufficient_balance"].includes(String(share.payout_state));

/** Unpaid shares split by whether the client has already paid in full. */
export function commissionTotals(shares: Row[]) {
  const totals = { paid: 0, ready: 0, waiting: 0 };
  shares.forEach((share) => {
    const state = String(share.payout_state ?? share.status);
    if (state === "not_applicable") return;
    totals[state === "paid" ? "paid" : state === "waiting_client" ? "waiting" : "ready"] += numeric(share.amount);
  });
  return { paid: cents(totals.paid), ready: cents(totals.ready), waiting: cents(totals.waiting) };
}

const statusLabels: Record<string, string> = {
  revision_requested: "Needs correction",
  voided: "Reversed",
  partially_repaid: "Partly repaid",
  partially_returned: "Partly returned",
  awaiting_finance: "Awaiting Finance",
  open: "Active",
  on_hold: "On hold",
};

export const financeStatusLabel = (status: unknown) => {
  const value = String(status ?? "").trim();
  if (!value) return "Unknown";
  const words = value.replaceAll("_", " ");
  return statusLabels[value] ?? words.charAt(0).toUpperCase() + words.slice(1);
};

export const financeStatusTone = (status: unknown): "success" | "warning" | "danger" | "neutral" => {
  const value = String(status ?? "");
  if (["approved", "paid", "repaid", "ready", "open"].includes(value)) return "success";
  if (["pending", "revision_requested", "awaiting_finance", "partially_repaid", "on_hold"].includes(value)) return "warning";
  if (["rejected", "returned"].includes(value)) return "danger";
  return "neutral";
};

/**
 * The fund's balance after each entry. It works back from the balance today,
 * so an older month also needs the entries dated after it.
 */
export function fundRunningBalances(newestFirst: Row[], view: LedgerView, balanceNow: number, later: Row[] = []) {
  const end = cents(balanceNow - ledgerTotals(later, view).net);
  const after = new Map<string, number>();
  let balance = end;
  newestFirst.filter((row) => belongsToView(row, view) && movesLedger(row)).forEach((row) => {
    after.set(String(row.id), balance);
    const movement = entryMovement(row, view);
    balance = cents(balance - movement.in + movement.out);
  });
  return { start: balance, end, after };
}
