import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("layer blocks are not pasted into the middle of a selector", () => {
  for (const match of css.matchAll(/@layer/g)) {
    const before = css.slice(css.lastIndexOf("\n", match.index) + 1, match.index);
    assert.equal(before.trim(), "", `@layer must start its own line, found after "${before.trim()}"`);
  }
});

test("buttons with an icon keep it beside the name, and the spinner replaces it", () => {
  assert.match(css, /:is\(button, a\):has\(> \.button-icon\) \{\s*display: inline-flex;/);
  assert.match(css, /:has\(> \.animate-spin:not\(\.button-icon\)\) > \.button-icon,/);
});

test("shared popups give their buttons icons", () => {
  for (const file of ["confirmation-dialog", "notification-dialog"]) {
    const source = readFileSync(new URL(`../components/ui/${file}.tsx`, import.meta.url), "utf8");
    assert.match(source, /className="button-icon"/, file);
  }
});
