// One color per meaning, so the same action looks the same on every page.
export type ActionTone = "primary" | "blue" | "green" | "amber" | "red";

const meanings: [RegExp, ActionTone][] = [
  // Red is checked first: "Delete supplier view" must never look harmless.
  [/\b(delete|remove|reject|cancel|archive|ban|deactivate|void|discard)\b/i, "red"],
  [/\b(approve|verify|restore|unban|unlock|pay|repay|paid|release)\b/i, "green"],
  [/\b(edit|update|save|submit|resubmit|correct|change|return|revision|reverse|reallocate|request|undo|unsubmit|record|issue|mark|lock)\b/i, "amber"],
  [/\b(view|open|close|hide|download|print|preview|transfer|endorse|review|manage|details|history|pdf|breakdown|receipt|generate|move)\b/i, "blue"],
];

export function actionTone(label: string): ActionTone | undefined {
  // The first word names the action: "View revision note" only looks.
  const first = label.trim().split(/\s+/)[0] ?? "";
  const match = meanings.find(([pattern]) => pattern.test(first))
    ?? meanings.find(([pattern]) => pattern.test(label));
  return match?.[1];
}

/**
 * Order in a row, lowest first: a decision must stay visible next to its
 * opposite, and delete or archive goes to the end, out of easy reach.
 */
export const actionRank = (label: string) =>
  isDestructive(label) ? 2 : /^(approve|verify|reject|return)\b/i.test(label.trim()) ? 0 : 1;

/** Actions that remove a record. */
export const isDestructive = (label: string) => /^(delete|remove|archive|deactivate|ban)\b/i.test(label.trim());
