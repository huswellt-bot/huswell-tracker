type Row = Record<string, unknown>;

/** A reservation with nothing saved ends after this long without an edit, as in the database. */
export const COSTING_IDLE_MS = 30 * 60_000;
/** How often editing tells the database that the officer is still working. */
export const COSTING_TOUCH_MS = 2 * 60_000;

export type CostingHolder = { officerId: string; startedAt: string };

/** Who reserved this quotation's costing, or null when any team member may start. */
export function costingHolder(sessions: readonly Row[], quotationId: unknown, now: number): CostingHolder | null {
  const session = sessions.find((row) => row.quotation_id === quotationId);
  if (!session || typeof session.officer_id !== "string") return null;
  const idle = now - new Date(String(session.active_at)).getTime();
  if (!session.saved_at && idle >= COSTING_IDLE_MS) return null;
  return { officerId: session.officer_id, startedAt: String(session.created_at ?? "") };
}

const waiting = (quote: Row) =>
  quote.status === "pending" || (quote.status === "needs_revision" && quote.revision_requested_to === "pricing_officer");

/** The General Manager can release a costing only while it is still being worked on. */
export const isCostingInProgress = (quote: Row, sessions: readonly Row[], now: number) =>
  waiting(quote) && costingHolder(sessions, quote.id, now) !== null;

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A saved costing draft, or null when it cannot be used. */
export function readCostingDraft(value: unknown): (Row & { costings: Row[] }) | null {
  if (!isRow(value) || value.version !== 1 || !Array.isArray(value.costings)) return null;
  return {
    ...value,
    costings: value.costings.filter((costing): costing is Row =>
      isRow(costing) && typeof costing.key === "string" && typeof costing.quotationItemId === "string" &&
      Array.isArray(costing.costLines) && costing.costLines.every(isRow) &&
      Array.isArray(costing.markups) && costing.markups.every(isRow)),
  };
}

/** The draft's costing of each product, then the saved one. Removed products are left out. */
export const mergeDraftCostings = <Costing extends { quotationItemId: string }>(
  itemIds: readonly string[],
  drafts: readonly Costing[],
  saved: readonly Costing[],
): Costing[] => itemIds.flatMap((id) => {
  const costing = drafts.find((row) => row.quotationItemId === id) ?? saved.find((row) => row.quotationItemId === id);
  return costing ? [costing] : [];
});
