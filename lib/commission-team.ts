type Row = Record<string, unknown>;

/** The commission percentages of a quotation, and the amount they are taken from. */
export type CommissionPlan = {
  basis: "direct_cost" | "selling_price";
  selfRate: number;
  originRate: number;
  teamRate: number;
};

/** The fixed rule for every quotation that is not approved yet, as in the database. */
export const automaticCommissionPlan: CommissionPlan = { basis: "direct_cost", selfRate: 5, originRate: 3, teamRate: 5 };
export type CommissionShare = {
  role: "self_handled_se" | "originating_se" | "team_main_se" | "team_se";
  userId: string;
  rate: number;
  amount: number;
};

const rate = (value: unknown, fallback: number) => {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) && number > 0 ? number : fallback;
};

/** The quotation's own percentages, or null when it uses the earlier choices. */
export const commissionPlan = (value: unknown): CommissionPlan | null => {
  if (!value || typeof value !== "object") return null;
  const plan = value as Row;
  return {
    basis: plan.basis === "direct_cost" ? "direct_cost" : "selling_price",
    selfRate: rate(plan.self_rate, 5),
    originRate: rate(plan.origin_rate, 3),
    teamRate: rate(plan.team_rate, 5),
  };
};

/** The commission percentage in the price, or null before Self-handled or Shared is chosen. */
export const automaticCommissionRate = (mode: string): number | null =>
  mode === "self_handled" ? automaticCommissionPlan.selfRate
  : mode === "shared" ? automaticCommissionPlan.originRate + automaticCommissionPlan.teamRate
  : null;

type MarkupRow = { key: string; markupKey?: string; label: string };
export type AutomaticCommissionMarkup = {
  key: string;
  markupKey: "sales_commission";
  label: string;
  calculationType: "percentage";
  value: string;
  locked: true;
};

/** A markup called commission, however it is spelled. Only the system adds one. */
export const isCommissionName = (label: string) => /\bcom+is+ions?\b/i.test(label);
export const isCommissionMarkup = (markup: { markupKey?: string; label: string }) =>
  markup.markupKey === "sales_commission" || isCommissionName(markup.label);

/** The markups with the system's Commission row and no other commission. */
export function withAutomaticCommission<Markup extends MarkupRow>(
  markups: Markup[],
  mode: string,
  rowKey: string,
): (Markup | AutomaticCommissionMarkup)[] {
  const others = markups.filter((markup) => !isCommissionMarkup(markup));
  const commissionRate = automaticCommissionRate(mode);
  if (commissionRate === null) return others;
  return [...others, {
    key: rowKey,
    markupKey: "sales_commission",
    label: "Commission",
    calculationType: "percentage",
    value: String(commissionRate),
    locked: true,
  }];
}

export const commissionTeamIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id !== "") : [];

/** Everyone on the pricing team. The officer doing the costing is stored apart from the rest. */
export const pricingTeamIds = (quote: Row): string[] => {
  if (quote.commission_handling_mode !== "shared") return [];
  return [...new Set([...commissionTeamIds([quote.commission_co_worker_user_id]), ...commissionTeamIds(quote.commission_team_member_ids)])];
};

/** Who can be ticked: eligible officers, and anyone already chosen so they can be removed. */
export function commissionTeamOptions<Officer extends { value: string; label: string }>(
  eligible: readonly Officer[],
  chosenIds: readonly string[],
  nameOf: (userId: string) => string,
): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = [...eligible];
  const missing = chosenIds.filter((id) => !options.some((officer) => officer.value === id));
  return [...options, ...missing.map((id) => ({ value: id, label: nameOf(id) }))];
}

export const percentText = (value: number) => `${Number(value.toFixed(2))}%`;

/**
 * Everyone's share of the commission in the price, as in the database. The team
 * gets what the Sales Origin does not; leftover centavos go to the officer who
 * does the costing (mainId).
 */
export function commissionShares({ plan, directCost, commission, selfHandled, originId, mainId, memberIds }: {
  plan: CommissionPlan;
  directCost: number;
  /** The Commission markup of every product, added up. */
  commission: number;
  selfHandled: boolean;
  originId: string;
  mainId: string;
  memberIds: readonly string[];
}): CommissionShare[] {
  const commissionCents = Math.max(Math.round(commission * 100), 0);
  if (selfHandled) {
    return [{ role: "self_handled_se", userId: originId, rate: plan.selfRate, amount: commissionCents / 100 }];
  }
  const directCostCents = Math.max(Math.round(directCost * 100), 0);
  const originCents = Math.min(Math.round((directCostCents * Math.round(plan.originRate * 100)) / 10000), commissionCents);
  const people = memberIds.length + 1;
  const teamCents = commissionCents - originCents;
  const eachCents = Math.floor(teamCents / people);
  const eachRate = Math.round((plan.teamRate / people) * 100) / 100;
  return [
    { role: "originating_se", userId: originId, rate: plan.originRate, amount: originCents / 100 },
    { role: "team_main_se", userId: mainId, rate: eachRate, amount: (teamCents - eachCents * (people - 1)) / 100 },
    ...memberIds.map((userId): CommissionShare => ({ role: "team_se", userId, rate: eachRate, amount: eachCents / 100 })),
  ];
}

/** One sentence that says who gets which percentage. */
export function commissionPlanText(plan: CommissionPlan, selfHandled: boolean, people: number): string {
  const base = plan.basis === "direct_cost" ? "the total direct cost" : "the selling price before VAT";
  if (selfHandled) return `Sales Origin receives ${percentText(plan.selfRate)} of ${base}.`;
  const team = people > 1
    ? `the pricing team shares ${percentText(plan.teamRate)} equally (${people} officers, ${percentText(plan.teamRate / people)} each)`
    : `the pricing team receives ${percentText(plan.teamRate)}`;
  return `Sales Origin receives ${percentText(plan.originRate)} and ${team} of ${base}.`;
}

/** Team members other than the officer doing the costing. They can open the quotation too. */
export const isCommissionTeamMember = (quote: Row, userId: string | null) =>
  Boolean(userId) &&
  commissionTeamIds(quote.commission_team_member_ids).includes(userId as string) &&
  (["pending", "pending_gm_approval", "approved"].includes(String(quote.status)) ||
    (quote.status === "needs_revision" && quote.revision_requested_to === "pricing_officer"));
