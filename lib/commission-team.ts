type Row = Record<string, unknown>;

/** Percentages of the selling price before VAT, kept on each new quotation. */
export type CommissionPlan = { selfRate: number; originRate: number; teamRate: number };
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
    selfRate: rate(plan.self_rate, 5),
    originRate: rate(plan.origin_rate, 3),
    teamRate: rate(plan.team_rate, 5),
  };
};

/** The percentages in Settings, which a new quotation will keep. */
export const commissionPlanFromSettings = (settings: Row | null | undefined): CommissionPlan => ({
  selfRate: rate(settings?.commission_self_rate, 5),
  originRate: rate(settings?.commission_origin_rate, 3),
  teamRate: rate(settings?.commission_team_rate, 5),
});

export const commissionTeamIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id !== "") : [];

/** Who can be ticked: eligible officers, and anyone already chosen so they can be removed. */
export function commissionTeamOptions<Officer extends { value: string; label: string }>(
  eligible: readonly Officer[],
  mainId: string,
  chosenIds: readonly string[],
  nameOf: (userId: string) => string,
): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = eligible.filter((officer) => officer.value !== mainId);
  const missing = chosenIds.filter((id) => !options.some((officer) => officer.value === id));
  return [...options, ...missing.map((id) => ({ value: id, label: nameOf(id) }))];
}

export const percentText = (value: number) => `${Number(value.toFixed(2))}%`;

/** Everyone's share. Leftover centavos go to the main officer, as in the database. */
export function commissionShares({ plan, sellingPrice, selfHandled, originId, mainId, memberIds }: {
  plan: CommissionPlan;
  sellingPrice: number;
  selfHandled: boolean;
  originId: string;
  mainId: string;
  memberIds: readonly string[];
}): CommissionShare[] {
  const priceCents = Math.max(Math.round(sellingPrice * 100), 0);
  const shareCents = (percent: number) => Math.round((priceCents * Math.round(percent * 100)) / 10000);
  if (selfHandled) {
    return [{ role: "self_handled_se", userId: originId, rate: plan.selfRate, amount: shareCents(plan.selfRate) / 100 }];
  }
  const people = memberIds.length + 1;
  const teamCents = shareCents(plan.teamRate);
  const eachCents = Math.floor(teamCents / people);
  const eachRate = Math.round((plan.teamRate / people) * 100) / 100;
  return [
    { role: "originating_se", userId: originId, rate: plan.originRate, amount: shareCents(plan.originRate) / 100 },
    { role: "team_main_se", userId: mainId, rate: eachRate, amount: (teamCents - eachCents * (people - 1)) / 100 },
    ...memberIds.map((userId): CommissionShare => ({ role: "team_se", userId, rate: eachRate, amount: eachCents / 100 })),
  ];
}

/** One sentence that says who gets which percentage. */
export function commissionPlanText(plan: CommissionPlan, selfHandled: boolean, people: number): string {
  if (selfHandled) return `Sales Origin receives ${percentText(plan.selfRate)} of the selling price before VAT.`;
  const team = people > 1
    ? `the pricing team shares ${percentText(plan.teamRate)} equally (${people} officers, ${percentText(plan.teamRate / people)} each)`
    : `the main pricing officer receives ${percentText(plan.teamRate)}`;
  return `Sales Origin receives ${percentText(plan.originRate)} and ${team} of the selling price before VAT.`;
}

/** The rest of the pricing team can open a quotation but not change it. */
export const isCommissionTeamMember = (quote: Row, userId: string | null) =>
  Boolean(userId) &&
  commissionTeamIds(quote.commission_team_member_ids).includes(userId as string) &&
  (["pending", "pending_gm_approval", "approved"].includes(String(quote.status)) ||
    (quote.status === "needs_revision" && quote.revision_requested_to === "pricing_officer"));
