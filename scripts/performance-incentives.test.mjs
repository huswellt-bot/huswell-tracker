import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { canSetIncentive, commissionParts, commissionTotals } from "../lib/finance-ledger.ts";
import { attributeCommissions } from "../lib/sales-agent.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20270104090000_performance_incentives.sql");

test("the amount to pay is the commission plus the incentive, to the cent", () => {
  assert.deepEqual(commissionParts({ amount: "6000.30", incentive_amount: "1000.10" }), { commission: 5000.2, incentive: 1000.1, total: 6000.3 });
  assert.deepEqual(commissionParts({ amount: 500 }), { commission: 500, incentive: 0, total: 500 });
});

test("totals include the incentive once", () => {
  const share = { amount: 6000, incentive_amount: 1000 };
  assert.deepEqual(
    commissionTotals([{ ...share, payout_state: "ready" }, { ...share, payout_state: "paid" }, { ...share, payout_state: "waiting_client" }]),
    { paid: 6000, ready: 6000, waiting: 6000 },
  );
});

test("an incentive can change only before a payout is requested", () => {
  for (const state of ["waiting_client", "ready", "insufficient_balance"]) assert.ok(canSetIncentive({ amount: 1, payout_state: state }), state);
  for (const state of ["paid", "pending_approval", "needs_correction", "not_applicable", undefined]) assert.ok(!canSetIncentive({ amount: 1, payout_state: state }), String(state));
  assert.ok(!canSetIncentive({ amount: 0, payout_state: "ready" }));
});

test("management sees the incentive under the Sales Agent", () => {
  const summaries = [{ id: "s", allocations: [{ id: "a", amount: 90, incentive_amount: 40, incentive_note: "Thanks" }] }];
  const [row] = attributeCommissions(summaries, [{ allocation_id: "a", agent_user_id: "agent", agent_name: "Agent", origin_name: "Origin" }], true);
  assert.equal(row.allocations[0].incentive_amount, 40);
  assert.equal(row.allocations[0].incentive_note, "Thanks");
  assert.equal(row.allocations[0].recipient_user_id, "agent");
});

test("the note cannot be read from the table", () => {
  assert.match(migration, /alter table public\.commission_incentives enable row level security/);
  assert.match(migration, /revoke all on public\.commission_incentives from public, anon, authenticated/);
  assert.doesNotMatch(migration, /create policy/);
});

test("only management sets an incentive, and never after a payout starts", () => {
  const body = migration.slice(migration.indexOf("function public.set_commission_incentive(")).split("$function$;")[0];
  assert.match(body, /has_text_role\(allocation\.organization_id, array\['super_admin', 'owner', 'admin'\]\)/);
  assert.match(body, /for update/);
  assert.match(body, /entry\.status not in \('rejected', 'voided'\)/);
  assert.match(body, /p_expected_amount is distinct from v_row\.amount/);
  assert.match(migration, /revoke all on function public\.set_commission_incentive\(uuid, numeric, text, numeric\) from public, anon/);
});

test("messages officers can see never mention a Sales Agent", () => {
  for (const [, message] of migration.matchAll(/raise exception '((?:[^']|'')+)'/g)) assert.doesNotMatch(message, /agent/i);
});
