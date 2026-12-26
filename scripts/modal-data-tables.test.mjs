import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const css = read("../app/globals.css");
const workspace = read("../components/huswell-workspace.tsx");
const count = (source, pattern) => (source.match(pattern) ?? []).length;

test("data modal sizes stay within the screen", () => {
  assert.match(css, /\.modal-size-data \{\s*max-width: min\(1280px, calc\(100vw - 2rem\)\);\s*\}/);
  assert.match(css, /\.modal-size-data-full \{\s*max-width: min\(95vw, calc\(100vw - 2rem\)\);\s*\}/);
});

test("fixed edge columns show a divider and shadow only while the table scrolls", () => {
  assert.match(css, /\.table-scroll-edges \{\s*container-type: scroll-state;/);
  assert.match(css, /@container scroll-state\(scrollable: x\)/);
  assert.match(css, /@container scroll-state\(scrollable: left\)[^@]*\.sticky-edge-start::after/);
  assert.match(css, /@container scroll-state\(scrollable: right\)[^@]*\.sticky-edge-end::after/);
});

test("the wide modal tables use the data sizes", () => {
  assert.equal(count(workspace, /modal-size-data-full/g), 1);
  assert.equal(count(workspace, /modal-size-data(?!-full)/g), 2);
  assert.match(workspace, /modal-size-data-full[^"]*"[\s\S]{0,400}aria-labelledby="lead-import-title"|aria-labelledby="lead-import-title"[\s\S]{0,400}modal-size-data-full/);
  assert.match(read("../components/finance-revised-workspace.tsx"), /dataSize=\{cashOut\.source === "box_maker"\}/);
});
