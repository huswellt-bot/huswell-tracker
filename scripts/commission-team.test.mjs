import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  commissionPlan, commissionPlanFromSettings, commissionPlanText, commissionShares, commissionTeamOptions, isCommissionTeamMember,
} from "../lib/commission-team.ts";

const workspace = (await readFile(new URL("../components/huswell-workspace.tsx", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const plan = { selfRate: 5, originRate: 3, teamRate: 5 };
const split = (sellingPrice, memberIds = [], selfHandled = false) =>
  commissionShares({ plan, sellingPrice, selfHandled, originId: "o", mainId: "m", memberIds }).map((share) => share.amount);

test("the shares follow the selling price before VAT", () => {
  assert.deepEqual(split(100000, [], true), [5000]);
  assert.deepEqual(split(100000), [3000, 5000]);
  assert.deepEqual(split(100000, ["a"]), [3000, 2500, 2500]);
});

test("leftover centavos go to the main officer and the total stays exact", () => {
  assert.deepEqual(split(100000, ["a", "b"]), [3000, 1666.68, 1666.66, 1666.66]);
  assert.deepEqual(split(33333.33, ["a", "b"]), [1000, 555.57, 555.55, 555.55]);
  assert.deepEqual(split(0.1, ["a"]), [0, 0.01, 0]);
  assert.deepEqual(split(0), [0, 0]);
  for (let price = 1; price < 90000; price += 371.37) {
    const [, ...team] = split(price, ["a", "b", "c"]);
    const total = Math.round(Math.round(price * 100) * 5 / 100);
    assert.equal(team.reduce((sum, amount) => sum + Math.round(amount * 100), 0), total);
    assert.ok(team[0] >= team[1]);
  }
});

test("a quotation without a saved plan keeps the earlier commission choices", () => {
  assert.equal(commissionPlan(null), null);
  assert.equal(commissionPlan(undefined), null);
  assert.deepEqual(commissionPlan({ self_rate: 6, origin_rate: 4, team_rate: 2.5 }), { selfRate: 6, originRate: 4, teamRate: 2.5 });
  assert.deepEqual(commissionPlanFromSettings(undefined), plan);
});

test("the form says who receives what", () => {
  assert.match(commissionPlanText(plan, true, 1), /^Sales Origin receives 5% /);
  assert.match(commissionPlanText(plan, false, 1), /3% and the main pricing officer receives 5%/);
  assert.match(commissionPlanText(plan, false, 3), /shares 5% equally \(3 officers, 1\.67% each\)/);
});

test("a chosen member who is no longer eligible still shows, so they can be removed", () => {
  const eligible = [{ value: "m", label: "Main" }, { value: "a", label: "Ana" }];
  assert.deepEqual(commissionTeamOptions(eligible, "m", ["a", "x"], (id) => "Name " + id),
    [{ value: "a", label: "Ana" }, { value: "x", label: "Name x" }]);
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

test("only the General Manager sees the profit breakdown and edits the percentages", () => {
  assert.match(workspace, /plan && commissionAssignmentVisible && finalApproval && showInternalMarkups && !sensitiveValuesHidden && <CommissionBreakdown/);
  assert.match(workspace, /\{memberRole\(role\) && <Panel title="Commission"/);
  assert.match(workspace, /\{!plan && finalApproval && !readOnly && <label[^>]*>Commission division/);
});
