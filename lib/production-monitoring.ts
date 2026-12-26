export type ProductionQuotationItem = { box_name: string; quantity: number; remaining: number };

export type ProductionProjectContext = {
  ordered_quantity: number;
  entered_quantity: number;
  quantity_confirmed: boolean;
  quantity_note: string | null;
  client_payment: "unpaid" | "partial" | "paid";
  quotation_under_revision: boolean;
  quotation_reapproved_at: string | null;
  items: ProductionQuotationItem[];
  pending_change_box_ids: string[];
  labor_notes: Record<string, string>;
  due_date_changes: { note: string; changed_at: string; changed_by: string }[];
};

type SearchableProject = {
  quotation_no?: string | null;
  project_name?: string | null;
  client_name?: string | null;
};

export const matchesProductionSearch = (project: SearchableProject, query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = [project.quotation_no, project.project_name, project.client_name].filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => haystack.includes(word));
};

/** One row per quotation item that still has boxes to enter. Labor is left for staff to fill in. */
export const boxDraftsFromQuotation = (items: ProductionQuotationItem[]) =>
  items
    .filter((item) => Math.floor(item.remaining) > 0)
    .map((item) => ({
      box_name: item.box_name,
      quantity: String(Math.floor(item.remaining)),
      labor_cost: "",
      labor_note: "",
    }));

/** An empty labor cost is a missing answer, not zero. */
export const boxDraftProblem = (draft: { box_name: string; quantity: string; labor_cost: string; labor_note: string }) => {
  const quantity = Number(draft.quantity);
  const labor = Number(draft.labor_cost);
  if (!draft.box_name.trim() || !Number.isInteger(quantity) || quantity <= 0) return "details";
  if (!draft.labor_cost.trim() || !Number.isFinite(labor) || labor < 0) return "details";
  if (labor === 0 && !draft.labor_note.trim()) return "labor_note";
  return null;
};

export const isWaitingTooLong = (submittedAt: string | null | undefined, now: number, days = 2) => {
  const since = new Date(submittedAt ?? "").getTime();
  return !Number.isNaN(since) && now - since > days * 86_400_000;
};
