import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  automaticCommissionPlan, automaticCommissionRate, commissionPlan, commissionPlanText, commissionShares, commissionTeamOptions,
  isCommissionName, isCommissionTeamMember, pricingTeamIds, withAutomaticCommission,
} from "../lib/commission-team.ts";

const workspace = (await readFile(new URL("../components/huswell-workspace.tsx", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const migration = (await readFile(new URL("../supabase/migrations/20261228110000_automatic_commission_markup.sql", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const plan = automaticCommissionPlan;
/** The shares for one product, whose Commission markup is rounded like the price. */
const split = (directCost, memberIds = [], selfHandled = false) => commissionShares({
  plan, directCost, selfHandled, originId: "o", mainId: "m", memberIds,
  commission: Math.round(directCost * (selfHandled ? 5 : 8)) / 100,
}).map((share) => share.amount);

test("self-handled is 5% of the direct cost and shared is 8%", () => {
  assert.equal(automaticCommissionRate("self_handled"), 5);
  assert.equal(automaticCommissionRate("shared"), 8);
  assert.equal(automaticCommissionRate(""), null);
  assert.deepEqual(split(50000, [], true), [2500]);
  assert.deepEqual(split(50000), [1500, 2500]);
  assert.deepEqual(split(50000, ["a"]), [1500, 1250, 1250]);
  assert.deepEqual(split(559960.2), [16798.81, 27998.01]);
});

test("leftover centavos go to the officer who does the costing and the shares equal the commission in the price", () => {
  assert.deepEqual(split(100000, ["a", "b"]), [3000, 1666.68, 1666.66, 1666.66]);
  assert.deepEqual(split(0.1, ["a"]), [0, 0.01, 0]);
  assert.deepEqual(split(0), [0, 0]);
  for (let cost = 1; cost < 90000; cost += 371.37) {
    const directCost = Math.round(cost * 100) / 100;
    const shares = split(directCost, ["a", "b", "c"]);
    assert.equal(shares.reduce((sum, amount) => sum + Math.round(amount * 100), 0), Math.round(directCost * 8));
    assert.ok(shares[1] >= shares[2] && shares[2] >= 0);
  }
});

test("the system adds one Commission row and replaces any other", () => {
  const profit = { key: "p", markupKey: "target_profit_margin", label: "Profit", value: "30" };
  const typed = { key: "x", markupKey: "overhead_allocation", label: "Commision", value: "10" };
  const saved = { key: "y", markupKey: "sales_commission", label: "Sales Executive Commission", value: "10" };
  const shared = withAutomaticCommission([profit, typed, saved], "shared", "row");
  assert.deepEqual(shared.map((markup) => [markup.label, markup.value]), [["Profit", "30"], ["Commission", "8"]]);
  assert.equal(shared[1].locked, true);
  assert.deepEqual(withAutomaticCommission(shared, "self_handled", "row").map((markup) => markup.value), ["30", "5"]);
  assert.deepEqual(withAutomaticCommission(shared, "", "row"), [profit]);
});

test("a commission name is recognized even when misspelled", () => {
  for (const name of ["Commission", "Commision", "comission", "Sales Executive Commission", "COMMISSIONS"]) assert.ok(isCommissionName(name), name);
  for (const name of ["Overhead", "Contingency", "Commissioning", "Permission", "Incentives"]) assert.ok(!isCommissionName(name), name);
});

test("the database uses the same percentages", () => {
  assert.match(migration, /jsonb_build_object\('basis', 'direct_cost', 'self_rate', 5, 'origin_rate', 3, 'team_rate', 5\)/);
  assert.match(migration, /drop function if exists public\.save_commission_rates/);
});

test("a quotation keeps the plan it was approved with", () => {
  assert.equal(commissionPlan(null), null);
  assert.equal(commissionPlan(undefined), null);
  assert.deepEqual(commissionPlan({ self_rate: 6, origin_rate: 4, team_rate: 2.5 }), { basis: "selling_price", selfRate: 6, originRate: 4, teamRate: 2.5 });
  assert.deepEqual(commissionPlan({ basis: "direct_cost", self_rate: 5, origin_rate: 3, team_rate: 5 }), plan);
});

test("the form says who receives what", () => {
  assert.match(commissionPlanText(plan, true, 1), /^Sales Origin receives 5% of the total direct cost\.$/);
  assert.match(commissionPlanText({ ...plan, basis: "selling_price" }, true, 1), /selling price before VAT/);
  assert.match(commissionPlanText(plan, false, 1), /3% and the pricing team receives 5%/);
  assert.match(commissionPlanText(plan, false, 3), /shares 5% equally \(3 officers, 1\.67% each\)/);
});

test("a chosen member who is no longer eligible still shows, so they can be removed", () => {
  const eligible = [{ value: "m", label: "Mia" }, { value: "a", label: "Ana" }];
  assert.deepEqual(commissionTeamOptions(eligible, ["a", "x"], (id) => "Name " + id),
    [...eligible, { value: "x", label: "Name x" }]);
});

test("the pricing team has no main officer on screen", () => {
  assert.deepEqual(pricingTeamIds({ commission_handling_mode: "shared", commission_co_worker_user_id: "m", commission_team_member_ids: ["a", "m"] }), ["m", "a"]);
  assert.deepEqual(pricingTeamIds({ commission_handling_mode: "shared", commission_co_worker_user_id: null, commission_team_member_ids: null }), []);
  assert.deepEqual(pricingTeamIds({ commission_handling_mode: "self_handled", commission_co_worker_user_id: "m" }), []);
  assert.doesNotMatch(workspace, /main pricing officer/i);
});

test("team members can open a submitted quotation, not a draft or another one", () => {
  const quote = { status: "pending", commission_team_member_ids: ["a"] };
  assert.equal(isCommissionTeamMember(quote, "a"), true);
  assert.equal(isCommissionTeamMember(quote, "b"), false);
  assert.equal(isCommissionTeamMember(quote, null), false);
  assert.equal(isCommissionTeamMember({ ...quote, status: "draft" }, "a"), false);
  assert.equal(isCommissionTeamMember({ ...quote, status: "needs_revision" }, "a"), false);
  assert.equal(isCommissionTeamMember({ ...quote, status: "needs_revision", revision_requested_to: "pricing_officer" }, "a"), true);
});

test("only the General Manager sees the profit breakdown", () => {
  assert.match(workspace, /commissionAssignmentVisible && finalApproval && showInternalMarkups && !sensitiveValuesHidden && <CommissionBreakdown/);
});

test("nobody can add a commission markup or change the percentages", () => {
  assert.doesNotMatch(workspace, /save_commission_rates|<Panel title="Commission"|Sales Executive Commission"/);
  assert.doesNotMatch(workspace, /Commission division/);
  assert.match(workspace, /isCommissionName\(newMarkupLabel\)/);
});
