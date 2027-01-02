// Live preview of a print costing. The server repeats this computation
// (private.compute_printing_costing) and only its result is ever saved.

export type PrintingMarkupType = "percentage" | "fixed_amount";
export type PrintingMarkup = { label: string; calculation_type: PrintingMarkupType; value: string };
export type PrintingCostLine = { quantity: number; unitCost: string };

const amount = (input: unknown) => {
  const parsed = Number(input);
  return Number.isFinite(parsed) ? parsed : 0;
};

// Rounds halves up like the database; toFixed(6) first removes float noise (1.005).
export const roundMoney = (input: number) =>
  Number(Math.round(Number(input.toFixed(6) + "e2")) + "e-2");

export function computePrintingCosting(
  lines: PrintingCostLine[],
  markups: PrintingMarkup[],
  vatRate: number,
) {
  const direct = lines.map((line) => roundMoney(line.quantity * amount(line.unitCost)));
  const directTotal = roundMoney(direct.reduce((sum, item) => sum + item, 0));
  const markupAmounts = markups.map((markup) =>
    markup.calculation_type === "fixed_amount"
      ? roundMoney(amount(markup.value))
      : roundMoney((directTotal * amount(markup.value)) / 100),
  );
  const markupTotal = roundMoney(markupAmounts.reduce((sum, item) => sum + item, 0));
  const subtotal = roundMoney(directTotal + markupTotal);
  // Rounding the running total keeps the item prices adding up to the subtotal.
  let running = 0;
  let priced = 0;
  const finalTotals = direct.map((item) => {
    if (!directTotal) return 0;
    running = roundMoney(running + item);
    const next = roundMoney((running * subtotal) / directTotal);
    const share = roundMoney(next - priced);
    priced = next;
    return share;
  });
  const vatAmount = roundMoney((subtotal * vatRate) / 100);
  return {
    direct,
    directTotal,
    markupAmounts,
    markupTotal,
    subtotal,
    finalTotals,
    vatAmount,
    total: roundMoney(subtotal + vatAmount),
  };
}

export const costPattern = /^[0-9]{1,9}([.][0-9]{1,4})?$/;

export function printingMarkupError(markups: PrintingMarkup[]) {
  const seen = new Set<string>();
  for (const markup of markups) {
    const label = markup.label.trim();
    if (!label) return "Enter a name for every markup.";
    if (label.length > 80) return "Markup names must be 80 characters or fewer.";
    if (seen.has(label.toLowerCase())) return `The markup name "${label}" is used more than once.`;
    seen.add(label.toLowerCase());
    if (!costPattern.test(markup.value.trim())) return `Enter a valid value of zero or more for ${label}.`;
    if (markup.calculation_type === "percentage" && Number(markup.value) > 1000) {
      return `${label} cannot be more than 1000%.`;
    }
  }
  return null;
}

const costedColumns = ["description", "quantity", "unit", "remarks"];

/** True when the Direct cost table already shows everything in Product Specifications. */
export function specificationsRepeatCosts(columns: unknown, rows: unknown, lineCount: number) {
  if (!lineCount || !Array.isArray(rows)) return false;
  // Requests without saved columns use the standard ones.
  const keys = (Array.isArray(columns) ? columns : []).map((column) => String(column?.key));
  if (keys.some((key) => !costedColumns.includes(key))) return false;
  const filled = rows.filter((row) =>
    Object.entries(row?.values ?? {}).some(([key, item]) => key !== "unit" && String(item ?? "").trim()),
  );
  return filled.length === lineCount;
}

export type PrintingStageInput = {
  status: string;
  costing_status?: string | null;
  receipt_no?: string | null;
};

export type PrintingRevision = {
  id: string;
  kind: "job_order" | "price";
  status: "pending" | "accepted" | "declined" | "withdrawn" | "closed";
  note: string;
  requested_by: string | null;
  requester_name: string | null;
  requested_at: string;
  decided_at: string | null;
  decision_note: string | null;
};

/**
 * The revision request to show on a record: the waiting one of any kind, or the
 * last one of this kind if it was declined after the record was approved.
 */
export function shownRevision(
  revisions: PrintingRevision[] | null | undefined,
  kind: PrintingRevision["kind"],
  approvedAt?: string | null,
): PrintingRevision | null {
  const pending = (revisions ?? []).find((revision) => revision.status === "pending");
  if (pending) return pending;
  const last = (revisions ?? [])
    .filter((revision) => revision.kind === kind)
    .sort((left, right) => Date.parse(right.requested_at) - Date.parse(left.requested_at))[0];
  if (last?.status !== "declined") return null;
  return !approvedAt || Date.parse(last.decided_at ?? "") > Date.parse(approvedAt) ? last : null;
}

/** One label for where a request is now. A receipt number means it was approved before. */
export function printingStage(request: PrintingStageInput): {
  label: string;
  tone: "default" | "success" | "warning" | "muted";
} {
  if (request.status === "cancelled") return { label: "Cancelled", tone: "muted" };
  if (request.status === "revision_requested") {
    return { label: request.receipt_no ? "Revision Requested – Do not print" : "Revision Requested", tone: "warning" };
  }
  if (request.status === "pending_review") {
    return { label: request.receipt_no ? "Pending Review – Do not print" : "Pending Review", tone: "warning" };
  }
  if (request.status !== "approved") return { label: "Draft", tone: "default" };
  if (request.costing_status === "for_costing") return { label: "For Costing", tone: "muted" };
  if (request.costing_status === "pending_gm") return { label: "Pending GM Approval", tone: "warning" };
  if (request.costing_status === "returned") return { label: "Costing Revision", tone: "warning" };
  if (request.costing_status === "approved") return { label: "Price Approved", tone: "success" };
  return { label: "Old Request", tone: "muted" };
}
