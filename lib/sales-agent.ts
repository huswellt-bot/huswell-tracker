/** Leads worked under the Sales Origin, and the commission that follows them. */

type Row = Record<string, unknown>;

export type LeadAttribution = {
  lead_id: string;
  agent_user_id: string;
  agent_name: string;
  origin_user_id: string;
};

export type CommissionAttribution = {
  allocation_id: string;
  quotation_id: string;
  quotation_no: string;
  project_name: string | null;
  client_name: string | null;
  agent_user_id: string;
  agent_name: string;
  origin_user_id: string;
  origin_name: string;
  self_handled: boolean;
  share_rate: number;
  amount: number;
  released: boolean;
  released_at: string | null;
  recorded_at: string;
  /** Part of `amount`. The note is null for the Sales Origin. */
  incentive_amount: number;
  incentive_note: string | null;
};

/** The month a date falls in, in the Philippines, as a month input writes it. */
export const monthOf = (value: string) =>
  value.length === 10
    ? value.slice(0, 7)
    : new Date(new Date(value).getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);

const cents = (value: number) => Math.round(value * 100) / 100;

export const releasedLabel = (originName: string) => `Released to ${originName}`;
export const NOT_YET_RELEASED = "Not yet released";

export const attributionStatus = (row: CommissionAttribution) =>
  row.released
    ? { status: "paid", label: releasedLabel(row.origin_name) }
    : { status: "pending", label: NOT_YET_RELEASED };

export function attributionTotals(rows: CommissionAttribution[]) {
  const sum = (released: boolean) =>
    cents(rows.filter((row) => row.released === released).reduce((total, row) => total + (Number(row.amount) || 0), 0));
  return { notYetReleased: sum(false), released: sum(true) };
}

/**
 * Puts each share under the person it belongs to, so it is counted once.
 * Management sees it under the agent. The Sales Origin who only passes it on
 * does not see it among their own shares.
 */
export function attributeCommissions(summaries: Row[], attributions: CommissionAttribution[], manager: boolean): Row[] {
  if (!attributions.length) return summaries;
  const byAllocation = new Map(attributions.map((row) => [row.allocation_id, row]));
  return summaries.map((summary) => {
    const allocations = (Array.isArray(summary.allocations) ? summary.allocations : []) as Row[];
    if (!allocations.some((allocation) => byAllocation.has(String(allocation.id)))) return summary;
    return {
      ...summary,
      allocations: allocations.flatMap((allocation) => {
        const owner = byAllocation.get(String(allocation.id));
        if (!owner) return [allocation];
        if (!manager) return [];
        return [{
          ...allocation,
          recipient_user_id: owner.agent_user_id,
          recipient_name: owner.agent_name,
          allocation_role: "sales_agent",
          sales_origin_name: owner.origin_name,
        }];
      }),
    };
  });
}

const stages: Record<string, { status: string; label: string }> = {
  draft: { status: "neutral", label: "Preparing quotation" },
  pending: { status: "pending", label: "Costing in progress" },
  pending_gm_approval: { status: "pending", label: "Waiting for approval" },
  approved: { status: "approved", label: "Quotation approved" },
  rejected: { status: "rejected", label: "Quotation not approved" },
  in_production: { status: "pending", label: "In Production" },
  delivered: { status: "approved", label: "Delivered" },
  completed: { status: "approved", label: "Completed" },
  cancelled: { status: "rejected", label: "Cancelled" },
};

/** Where a project is now. An unknown stage reads as still being worked on. */
export const projectStage = (stage: unknown) =>
  stages[String(stage)] ?? { status: "neutral", label: "In progress" };
