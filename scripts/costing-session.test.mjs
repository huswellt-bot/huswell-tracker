import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { COSTING_IDLE_MS, costingHolder, isCostingInProgress, mergeDraftCostings, readCostingDraft } from "../lib/costing-session.ts";

const migration = (await readFile(new URL("../supabase/migrations/20261230090000_pricing_team_costing.sql", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const workspace = (await readFile(new URL("../components/huswell-workspace.tsx", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const start = Date.parse("2026-12-29T06:15:00Z");
const session = { quotation_id: "q", officer_id: "ana", created_at: "2026-12-29T06:15:00Z", active_at: "2026-12-29T06:15:00Z", saved_at: null };

test("a costing is reserved until 30 minutes without an edit", () => {
  assert.deepEqual(costingHolder([session], "q", start + COSTING_IDLE_MS - 1), { officerId: "ana", startedAt: session.created_at });
  assert.equal(costingHolder([session], "q", start + COSTING_IDLE_MS), null);
  assert.equal(costingHolder([session], "other", start), null);
  assert.equal(costingHolder([], "q", start), null);
  assert.match(migration, /interval '30 minutes'/);
});

test("a saved draft keeps the reservation until it is released", () => {
  const saved = { ...session, saved_at: session.created_at };
  assert.equal(costingHolder([saved], "q", start + 30 * 86_400_000)?.officerId, "ana");
});

test("the General Manager releases only a costing that is still being worked on", () => {
  assert.equal(isCostingInProgress({ id: "q", status: "pending" }, [session], start), true);
  assert.equal(isCostingInProgress({ id: "q", status: "needs_revision", revision_requested_to: "pricing_officer" }, [session], start), true);
  assert.equal(isCostingInProgress({ id: "q", status: "needs_revision" }, [session], start), false);
  assert.equal(isCostingInProgress({ id: "q", status: "pending_gm_approval" }, [session], start), false);
  assert.equal(isCostingInProgress({ id: "q", status: "pending" }, [], start), false);
});

test("a draft that cannot be read is ignored", () => {
  const costing = { key: "k", quotationItemId: "i", costLines: [{ description: "Board" }], markups: [] };
  assert.deepEqual(readCostingDraft({ version: 1, costings: [costing] })?.costings, [costing]);
  assert.deepEqual(readCostingDraft({ version: 1, costings: [null, { key: "k" }, { ...costing, costLines: [null] }] })?.costings, []);
  for (const value of [null, undefined, [], "x", {}, { version: 2, costings: [] }, { version: 1 }]) assert.equal(readCostingDraft(value), null);
});

test("a draft fills its own products, and removed products are left out", () => {
  const of = (quotationItemId, from) => ({ quotationItemId, from });
  assert.deepEqual(mergeDraftCostings(["a", "b", "c"], [of("a", "draft"), of("gone", "draft")], [of("a", "saved"), of("b", "saved")]), [of("a", "draft"), of("b", "saved")]);
});

test("the costing page asks the database before anything is saved", () => {
  assert.match(workspace, /if \(canDoCosting && !\(await askForCosting\(\)\)\) return false;/);
  assert.match(workspace, /title="Costing already in progress"/);
});
