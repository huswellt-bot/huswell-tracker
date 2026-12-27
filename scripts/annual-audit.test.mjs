import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  ANNUAL_AUDIT_HEADER,
  annualAuditFetch,
  closingMonth,
  setViewedAnnualAudit,
  viewOnlyInClosedYear,
  YEAR_VIEWS,
  yearOptions,
} from "../lib/annual-audit.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const migration = read("../supabase/migrations/20261228090000_annual_audit.sql");
const workspace = read("../components/huswell-workspace.tsx");
const finance = read("../components/finance-revised-workspace.tsx");
const dialog = read("../components/annual-audit.tsx");

const audit = (year, confirmed_at) => ({
  id: `id-${year}`, audit_year: year, next_year: year + 1, is_first: year === 2026, confirmed_by_name: "GM", confirmed_at,
});

test("the Year filter grows with each audit and starts on the current year", () => {
  assert.deepEqual(yearOptions([]), []);
  assert.deepEqual(
    yearOptions([audit(2027, "2027-12-30T01:00:00Z"), audit(2026, "2026-12-27T13:00:00Z")]).map((option) => option.label),
    ["2028 (Current)", "2027", "2026"],
  );
});

test("the closing month follows Manila time", () => {
  assert.equal(closingMonth(audit(2026, "2026-12-27T13:00:00Z")), "2026-12");
  assert.equal(closingMonth(audit(2026, "2026-12-31T17:00:00Z")), "2027-01");
});

test("only database requests name the closed year, and only while one is viewed", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    sent.push(new Headers(init?.headers).get(ANNUAL_AUDIT_HEADER));
    return new Response();
  };
  try {
    await annualAuditFetch("https://x.supabase.co/rest/v1/rpc/a", { headers: { apikey: "k" } });
    setViewedAnnualAudit("id-2026");
    await annualAuditFetch("https://x.supabase.co/rest/v1/rpc/a", { headers: { apikey: "k" } });
    await annualAuditFetch("https://x.supabase.co/auth/v1/user", {});
    await annualAuditFetch("https://x.supabase.co/rest/v1/rpc/a", { headers: { [ANNUAL_AUDIT_HEADER]: "" } });
    setViewedAnnualAudit(null);
    await annualAuditFetch("https://x.supabase.co/rest/v1/rpc/a", {});
  } finally {
    setViewedAnnualAudit(null);
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(sent, [null, "id-2026", null, "", null]);
});

test("only the General Manager can preview or run the audit", () => {
  for (const name of ["get_annual_audit_overview", "run_annual_audit"]) {
    const body = migration.slice(migration.indexOf(`function public.${name}(`));
    assert.match(body.slice(0, body.indexOf("$$;")), /if not private\.has_general_manager_role\(p_organization_id\) then/);
    assert.match(migration, new RegExp(`revoke all on function public\\.${name}\\([a-z, ]+\\) from public, anon`));
  }
  assert.match(workspace, /active === "Finance Overview" && role === "admin" && !viewedAudit && !recordPath && \(\s*<AnnualAuditButton/);
});

test("the audit asks for the new year before it runs", () => {
  assert.match(dialog, /year\.trim\(\) !== String\(overview\.next_year\)/);
  assert.match(dialog, /This action cannot be undone/);
  assert.match(migration, /if p_confirm_year is distinct from \(v_overview ->> 'next_year'\)::integer/);
});

test("every closed table is locked", () => {
  const tables = [...migration.matchAll(/'((?:finance|production|purchase|commission|project)_[a-z_]+|invoices)'/g)].map((match) => match[1]);
  const guarded = migration.slice(migration.indexOf("-- These have no marker of their own") - 900, migration.indexOf("create trigger a_annual_audit_guard"));
  const marked = migration.slice(0, migration.indexOf("add column annual_audit_id"));
  for (const table of new Set(tables)) {
    if (marked.includes(`'${table}'`)) assert.ok(guarded.includes(`'${table}'`), `${table} is not locked`);
  }
  assert.match(migration, /This record belongs to a closed year and can only be viewed/);
});

test("triggers turned off for the audit are turned on again", () => {
  assert.equal(migration.match(/disable trigger user/g).length, migration.match(/enable trigger user/g).length);
});

test("a closed year is view only on every page that shows it", () => {
  assert.match(finance, /const gm = !closedMonth && /);
  assert.match(finance, /const canOperate = isAccounting && !closedMonth/);
  assert.match(workspace, /canEdit=\{canEditProduction && !viewedAudit\}/);
  assert.equal(workspace.match(/closedMonth=\{closedMonth\}/g).length, 5);
  for (const view of YEAR_VIEWS) assert.ok(workspace.includes(`"${view}"`), view);
});

test("a closed year turns off every action of a purchase record", () => {
  const record = { can_add_receipt: true, can_review: true, request: { status: "completed" } };
  assert.equal(viewOnlyInClosedYear(record), record);
  setViewedAnnualAudit("a");
  try {
    assert.deepEqual(viewOnlyInClosedYear(record), { can_add_receipt: false, can_review: false, request: { status: "completed" } });
    assert.deepEqual(viewOnlyInClosedYear([record]), [record]);
    assert.equal(viewOnlyInClosedYear(null), null);
  } finally {
    setViewedAnnualAudit(null);
  }
  assert.match(read("../components/purchase-requests.tsx"), /data: viewOnlyInClosedYear\(data as T\)/);
});
