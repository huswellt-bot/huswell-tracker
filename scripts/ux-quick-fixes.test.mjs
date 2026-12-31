import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { formSnapshot } from "../lib/form-snapshot.ts";
import { payrollProjectStatus } from "../lib/payroll-status.ts";
import { printingStage } from "../lib/printing-costing.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const workspace = read("../components/huswell-workspace.tsx");
const finance = read("../components/finance-revised-workspace.tsx");

test("a project is partly paid only when paid is below requested", () => {
  assert.equal(payrollProjectStatus("paid", 5000, 12500), "partly_paid");
  assert.equal(payrollProjectStatus("paid", 12500, 12500), "paid");
  // These need someone to act, so they stay visible.
  assert.equal(payrollProjectStatus("awaiting_finance", 5000, 12500), "awaiting_finance");
  assert.equal(payrollProjectStatus("returned", 5000, 12500), "returned");
});

test("typing counts as an edit, an emptied number box does not", () => {
  const text = (value) => [{ kind: "text", value }];
  assert.notEqual(formSnapshot(text("")), formSnapshot(text("abc")));
  assert.equal(formSnapshot(text("")), formSnapshot(text("0")));
  assert.notEqual(formSnapshot(text("0")), formSnapshot(text("10")));
  assert.notEqual(
    formSnapshot([{ kind: "choice", value: "0" }]),
    formSnapshot([{ kind: "choice", value: "" }]),
  );
  assert.notEqual(formSnapshot(text("a")), formSnapshot([...text("a"), ...text("")]));
});

test("waiting for costing is not shown as an error", () => {
  assert.equal(printingStage({ status: "approved", costing_status: "for_costing" }).tone, "muted");
});

test("every account gets labelled sidebar groups", () => {
  assert.doesNotMatch(workspace, /\{isManagementRole && \(\s*<p className=\{`px-2\.5/);
  assert.match(workspace, /nav\.length > 1 && \(/);
  const menus = workspace.slice(workspace.indexOf("const productionItems"), workspace.indexOf("const nav = navBase"));
  const labels = new Set([...menus.matchAll(/label: "([^"]+)"/g)].map((match) => match[1]));
  assert.deepEqual([...labels].sort(), ["Accounting & Finance", "Company", "HR", "Operations", "Printing", "Sales & Marketing"]);
});

test("only HP Operators keep Suppliers in the HP LATEX 700W menu", () => {
  assert.match(workspace, /\.\.\.\(isHpOperator \? \["Printing Suppliers" as const\] : \[\]\)/);
});

test("finance forms close through the unsaved-changes check", () => {
  // The remove-category question has nothing to type, so it keeps a plain Cancel.
  assert.doesNotMatch(finance, /className="button-secondary" onClick[^\n]*\/>Cancel<\/button>/);
  assert.match(finance, /useDiscardGuard/);
  assert.equal([...finance.matchAll(/className="button-success[^\n]*?Decision\("approved"\)/g)].length, 3);
});

test("no escaped ampersand reaches the screen", () => {
  assert.doesNotMatch(workspace, /"[^"<>\n]*&amp;[^"<>\n]*"/);
});

test("a blank lead status is saved as no status, not 0", () => {
  // The database accepts 1 to 9 or nothing, so 0 made the save fail.
  const source = workspace.match(/payload\.evaluation_number =(?!=)\s*([^;]+);/)?.[1];
  assert.ok(source);
  const saved = new Function("payload", `return ${source.replace(/,\s*$/, "")}`);
  assert.equal(saved({ evaluation_number: "" }), null);
  assert.equal(saved({ evaluation_number: "4|Follow up" }), 4);
  assert.equal(saved({ evaluation_number: "7" }), 7);
});
