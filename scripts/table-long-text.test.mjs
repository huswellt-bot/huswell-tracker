import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
// These old screens are not opened by any page.
const unused = ["costing-request-workspace.tsx", "finance-foundation-workspace.tsx", "finance-workspace.tsx", "lead-costing-workspace.tsx"];
const screens = readdirSync(new URL("../components", import.meta.url))
  .filter((name) => name.endsWith(".tsx") && !name.endsWith("-pdf.tsx") && !unused.includes(name));

test("table text wraps by default", () => {
  // Outside the layer this rule would beat whitespace-nowrap, and dates would break over two lines.
  assert.match(css, /@layer components \{\s*\.app-table td \{[^}]*white-space: normal;/);
  assert.match(css, /\.long-text-body \{[^}]*overflow-wrap: anywhere;/);
  for (const [, selector, body] of css.matchAll(/\n([^{}\n][^{}]*)\{([^{}]*)\}/g)) {
    if (/table[^,{]* (td|tbody)|table :is\([^)]*td/.test(selector)) {
      assert.doesNotMatch(body, /text-overflow: ellipsis/, `${selector.trim()} cuts table text off`);
    }
  }
});

test("table cells do not cut text off or list many names on one line", () => {
  for (const name of screens) {
    const source = read(`components/${name}`);
    const cells = [...source.matchAll(/<td\b[\s\S]*?<\/td>/g), ...source.matchAll(/^ *\{ label: "[^\n]*cell: [^\n]*$/gm)];
    for (const [cell] of cells) {
      assert.doesNotMatch(cell, /[" ]truncate[" ]|line-clamp-/, `${name} cuts off: ${cell.slice(0, 160)}`);
      assert.doesNotMatch(cell, />\{[^}]*\.map\([^\n]*\.join\(", "\)/, `${name} joins a list: ${cell.slice(0, 160)}`);
      assert.doesNotMatch(cell, /=> \[\.\.\.new Set\([^\n]*\.join\(/, `${name} joins a list: ${cell.slice(0, 160)}`);
    }
  }
});

test("long text can be read in full", () => {
  const source = read("components/ui/long-text.tsx");
  assert.match(source, /"Show less" : "Show more"/);
  assert.match(source, /aria-expanded=\{open\}/);
});

test("Pay Box Maker ticks a single form and never picks between several", () => {
  const source = read("components/finance-revised-workspace.tsx");
  assert.match(source, /boxMakerCashout\.requestIds\s*\?\? \(visibleBoxMakerPaymentFormGroups\.length === 1 \? visibleBoxMakerPaymentFormGroups\[0\]\.requestIds : \[\]\)/);
});

test("Record Transaction shows a count only where work is waiting", () => {
  const source = read("components/finance-revised-workspace.tsx");
  const record = source.slice(source.indexOf('title="Record Transaction"'), source.indexOf('title="Request Fund"'));
  assert.equal(record.match(/waiting:/g)?.length, 3);
  assert.match(record, /Purchase Request", waiting: purchasesToCashOut/);
  assert.match(record, /Box Maker Payroll", waiting: boxMakerPaymentFormGroups\.length/);
  assert.match(record, /Working Funds Repayment", waiting: repayableRequests\?\.length/);
});
