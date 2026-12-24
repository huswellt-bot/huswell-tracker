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

export type PrintingStageInput = {
  status: string;
  costing_status?: string | null;
  receipt_no?: string | null;
};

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
  if (request.costing_status === "for_costing") return { label: "For Costing", tone: "default" };
  if (request.costing_status === "pending_gm") return { label: "Pending GM Approval", tone: "warning" };
  if (request.costing_status === "returned") return { label: "Costing Revision", tone: "warning" };
  if (request.costing_status === "approved") return { label: "Price Approved", tone: "success" };
  return { label: "Old Request", tone: "muted" };
}
