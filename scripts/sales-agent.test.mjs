import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { workspaceRoleLabel } from "../lib/role-labels.ts";
import {
  attributeCommissions,
  attributionStatus,
  attributionTotals,
  monthOf,
  projectStage,
} from "../lib/sales-agent.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20270103090000_sales_agent.sql");
const workspace = read("../components/huswell-workspace.tsx");
const agentPages = read("../components/sales-agent-workspace.tsx");
const hooks = read("../lib/use-attributions.ts");

const summary = {
  id: "s1",
  allocations: [
    { id: "a1", allocation_role: "originating_se", recipient_user_id: "origin", recipient_name: "Origin", amount: 300, status: "not_yet_paid" },
    { id: "a2", allocation_role: "team_se", recipient_user_id: "other", recipient_name: "Other", amount: 500, status: "not_yet_paid" },
  ],
};
const attribution = {
  allocation_id: "a1", agent_user_id: "agent", agent_name: "Agent", origin_user_id: "origin", origin_name: "Origin", amount: 300, released: false,
};

test("management sees the share once, under the agent, with the Sales Origin named", () => {
  const [row] = attributeCommissions([summary], [attribution], true);
  assert.equal(row.allocations.length, 2);
  assert.equal(row.allocations[0].recipient_user_id, "agent");
  assert.equal(row.allocations[0].recipient_name, "Agent");
  assert.equal(row.allocations[0].sales_origin_name, "Origin");
  assert.equal(row.allocations.reduce((sum, item) => sum + item.amount, 0), 800);
  assert.deepEqual(row.allocations[1], summary.allocations[1]);
});

test("the Sales Origin does not count the share as their own", () => {
  const own = { id: "s2", allocations: [{ id: "a3", amount: 90 }] };
  const rows = attributeCommissions([summary, own], [attribution], false);
  assert.deepEqual(rows[0].allocations.map((item) => item.id), ["a2"]);
  assert.equal(rows[1], own);
  assert.equal(summary.allocations.length, 2, "the loaded rows are not changed");
});

test("released means released to the Sales Origin, never received", () => {
  assert.equal(attributionStatus(attribution).label, "Not yet released");
  assert.equal(attributionStatus({ ...attribution, released: true }).label, "Released to Origin");
  assert.deepEqual(
    attributionTotals([attribution, { ...attribution, amount: 0.1, released: true }, { ...attribution, amount: 0.2, released: true }]),
    { notYetReleased: 300, released: 0.3 },
  );
  assert.doesNotMatch(agentPages, /received/i);
});

test("a month filter follows the Philippine date", () => {
  assert.equal(monthOf("2027-01-31"), "2027-01");
  assert.equal(monthOf("2027-01-31T15:59:59+00:00"), "2027-01");
  assert.equal(monthOf("2027-01-31T16:00:00+00:00"), "2027-02");
});

test("project stages are plain words, and an unknown one is not shown raw", () => {
  assert.equal(projectStage("in_production").label, "In Production");
  assert.equal(projectStage("pending_gm_approval").label, "Waiting for approval");
  assert.equal(projectStage("something_new").label, "In progress");
});

test("the account opens three pages and loads no whole tables", () => {
  assert.equal(workspaceRoleLabel("sales_agent"), "Sales Agent");
  assert.match(workspace, /sales_agent: \["Leads", "Project Status", "Commissions"\]/);
  assert.match(workspace, /sales_agent: \[\],/);
  assert.match(read("../lib/supabase/workspace-access.ts"), /hasOwnPagesOnly = membership\.role === "hr" \|\| membership\.role === "sales_agent"/);
});

test("only the Super Admin console can create the account", () => {
  assert.match(read("../app/api/super-admin/users/route.ts"), /"sales_agent",/);
  assert.equal(read("../components/super-admin-console.tsx").match(/<option value="sales_agent">Sales Agent<\/option>/g).length, 2);
});

test("only management and pricing officers ask who added a lead", () => {
  assert.match(hooks, /\["super_admin", "owner", "admin", "sales_pricing_officer"\]\.includes\(role\)/);
  for (const name of ["lead_attributions", "commission_attributions"]) {
    const body = migration.slice(migration.indexOf(`function public.${name}(`)).split("$function$;")[0];
    assert.match(body, /has_text_role\(p_organization_id, array\['super_admin', 'owner', 'admin'\]\)/);
    assert.match(body, /link\.origin_user_id = \(select auth\.uid\(\)\)/);
  }
});

test("the record of who added a lead cannot be read from the table", () => {
  assert.match(migration, /alter table public\.sales_agent_leads enable row level security/);
  assert.match(migration, /revoke all on public\.sales_agent_leads from public, anon, authenticated/);
  assert.doesNotMatch(migration, /create policy[^;]+on public\.sales_agent_leads/);
  assert.match(migration, /role::text <> 'sales_agent' or private\.is_org_admin\(organization_id\)/);
});

test("the company KPI figures are closed to the account", () => {
  assert.match(migration, /array\['shared_kpi_dashboard', 'shared_kpi_sales_pipeline'\]/);
  assert.match(migration, /member\.role::text <> ''sales_agent''/);
});

test("messages other accounts can see never mention a Sales Agent", () => {
  const messages = [...migration.matchAll(/raise exception '((?:[^']|'')+)'/g)].map((match) => match[1]);
  assert.ok(messages.length > 8);
  for (const message of messages) assert.doesNotMatch(message, /agent/i);
});

test("the Sales Origin of these leads is fixed and the handling mode is not", () => {
  assert.match(workspace, /const commissionOriginId = fixedOriginId \|\| chosenOriginId/);
  assert.match(workspace, /commissionOriginEditable=\{finalApproval && !transferCommissionLocked && !originFixed\}/);
  assert.match(workspace, /commissionHandlingEditable=\{finalApproval && !transferCommissionLocked\}/);
});

test("only management can delete these leads, also by a direct request", () => {
  const guard = migration.slice(migration.indexOf("function private.guard_agent_lead_delete()")).split("$function$;")[0];
  assert.match(guard, /not private\.has_text_role\(old\.organization_id, array\['super_admin', 'owner', 'admin'\]\)/);
});

test("the officer cannot edit, endorse or ask to delete these leads", () => {
  assert.match(workspace, /const canActOnLead = \(row: Row\) =>\n\s+!isAttributedLead\(row\) &&/);
  assert.match(workspace, /Boolean\(text\(row\.id, ""\)\) &&\n\s+!isAttributedLead\(row\) &&/);
  assert.match(workspace, /isProjectOfficerRole\(role\) &&\n\s+!isAttributedLead\(row\) &&\n\s+\(leadOwnerId/);
});
