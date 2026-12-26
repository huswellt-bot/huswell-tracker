import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import {
  WORKSPACE_PAGES,
  safeReturnPath,
  savedHistoryIndex,
  workspacePagePath,
  workspacePageTitle,
  workspacePageView,
} from "../lib/workspace-pages.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const workspace = read("../components/huswell-workspace.tsx");

test("every page has one address and every address opens that page", () => {
  const slugs = WORKSPACE_PAGES.map((page) => page.slug);
  const views = WORKSPACE_PAGES.map((page) => page.view);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.equal(new Set(views).size, views.length);
  for (const page of WORKSPACE_PAGES) {
    assert.match(page.slug, /^[a-z]+(-[a-z]+)*$/);
    assert.equal(workspacePagePath(page.view), `/${page.slug}`);
    assert.equal(workspacePageView(`/${page.slug}`), page.view);
  }
  assert.equal(workspacePagePath("Leads"), "/leads");
  assert.equal(workspacePageTitle("Leads"), "Leads · Huswell");
});

test("unknown addresses do not open a page", () => {
  for (const path of ["/", "/nope", "/leads/1", "/constructor", "/__proto__", ""]) {
    assert.equal(workspacePageView(path), undefined);
  }
});

test("addresses of pages merged into Funds still open it", () => {
  for (const path of ["/funds", "/finance-dashboard", "/capital-working-funds", "/cash-in-cash-out"]) {
    assert.equal(workspacePageView(path), "Finance Overview");
    assert.equal(safeReturnPath(path), path);
  }
});

test("every sidebar page has an address", () => {
  const nav = workspace.slice(workspace.indexOf("const productionItems"), workspace.indexOf("const nav = navBase"));
  const menu = workspace.slice(workspace.indexOf("const hpLatexItems"), workspace.indexOf("const renderHpLatexMenu"));
  const views = new Set([...(nav + menu).matchAll(/view: "([^"]+)"/g)].map((match) => match[1]));
  assert.ok(views.size > 20);
  for (const view of views) assert.ok(workspacePagePath(view), `${view} has no address`);
});

test("every address belongs to a page some menu opens", () => {
  for (const page of WORKSPACE_PAGES) {
    if (page.view === "Profile") continue;
    assert.match(workspace, new RegExp(`view: "${page.view}"(?: as const)?, (?:label|icon)`), page.view);
  }
});

test("page addresses do not hide an existing route", () => {
  for (const page of WORKSPACE_PAGES) {
    if (page.view === "Profile") continue;
    assert.equal(existsSync(new URL(`../app/${page.slug}`, import.meta.url)), false, page.slug);
  }
});

test("sign-in only returns to the CRM's own pages", () => {
  assert.equal(safeReturnPath("/leads"), "/leads");
  for (const unsafe of [
    null, "", "leads", "//evil.test", "/\\evil.test", "https://evil.test/leads",
    "/leads/../../x", "/leads?x=1", "/leads#x", "javascript:alert(1)", "/auth", "/%2Fevil.test",
  ]) assert.equal(safeReturnPath(unsafe), "/", String(unsafe));
});

test("a history entry without a saved position counts as the first", () => {
  assert.equal(savedHistoryIndex({ workspaceIndex: 3 }), 3);
  for (const state of [null, undefined, {}, { workspaceIndex: "3" }, { workspaceIndex: -1 }]) {
    assert.equal(savedHistoryIndex(state), 0);
  }
});

test("a page the role cannot open falls back to its first page with a message", () => {
  assert.match(workspace, /const canOpenView = /);
  assert.match(workspace, /canOpenView\(safeInitialView\) \? safeInitialView : defaultWorkspaceView/);
  assert.match(workspace, /You don't have access to that page\./);
});

test("Back and Refresh check for unsaved entries", () => {
  assert.match(workspace, /addEventListener\("popstate", openHistoryEntry, true\)/);
  assert.match(workspace, /event\.stopImmediatePropagation\(\)/);
  assert.match(workspace, /addEventListener\("beforeunload"/);
  assert.match(workspace, /findUnsavedForm\(\)/);
});
