import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { workspaceRoleLabel } from "../lib/role-labels.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const workspace = read("components/huswell-workspace.tsx");

const confirmationFor = (() => {
  const source = read("components/ui/table-actions.tsx").match(/export const confirmationFor = [\s\S]*?\n};/)[0];
  const plain = source.replace("export const confirmationFor =", "return").replace("(label: string, description?: string)", "(label, description)");
  return new Function(plain)();
})();

test("confirmations read as sentences", () => {
  const ask = (label) => confirmationFor(label);
  assert.equal(ask("Edit record"), "Are you sure you want to edit this record?");
  assert.equal(ask("Approve"), "Are you sure you want to approve this?");
  assert.equal(ask("Edit & resubmit"), "Are you sure you want to edit and resubmit?");
  assert.equal(ask("Return for correction"), "Are you sure you want to return for correction?");
  assert.equal(ask("Submit to Sales & Pricing Officer"), "Are you sure you want to submit to Sales and Pricing Officer?");
  assert.equal(confirmationFor("Delete", "Delete this file?"), "Delete this file?");
});

test("every role is shown capitalised", () => {
  for (const role of ["production", "payroll", "admin", "hp_operator", "some_new_role"])
    assert.match(workspaceRoleLabel(role), /^[A-Z]/);
});

test("the Finance History person filter never shows an ID", () => {
  const finance = read("components/finance-revised-workspace.tsx");
  const body = finance.match(/const knownName = [\s\S]*?const personName = [\s\S]*?\n};/)[0]
    .replace("(name: string)", "(name)").replace("(row: Row, ...keys: string[])", "(row, ...keys)");
  const personName = new Function(`const textValue = (row, key) => String(row?.[key] ?? ""); ${body} return personName;`)();
  const id = "10000000-0000-4000-8000-000000000001";
  assert.equal(personName({ approved_by: id, approved_by_name: id }, "approved_by"), "Unknown user");
  assert.equal(personName({ approved_by: id, approved_by_name: "Ana" }, "approved_by"), "Ana");
  assert.equal(personName({}, "approved_by"), "");
  assert.equal(finance.match(/const (submittedBy|approvedBy) = knownName\(/g).length, 6);
});

test("loading problems do not show table names or database errors", () => {
  assert.doesNotMatch(workspace, /`\$\{result\.table\}: \$\{result\.result\.error/);
});

test("full-width pages cancel exactly the page padding", () => {
  assert.match(workspace, /"p-2 sm:p-3 lg:p-4"/);
  assert.doesNotMatch(workspace, /-m-3 min-h|lg:-m-5/);
});
