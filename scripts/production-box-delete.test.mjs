import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => {
  try {
    return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  } catch {
    return "";
  }
};
const workspace = read("components/huswell-workspace.tsx");
const menu = read("components/ui/row-actions-menu.tsx");
const migration = read("supabase/migrations/20261220090000_delete_production_box.sql");

test("only a permitted user can delete, and only signed-in users can call it", () => {
  assert.match(migration, /function public\.delete_production_box_maker_box\(/);
  assert.match(migration, /private\.has_production_operations\(p_organization_id\)/);
  assert.match(migration, /revoke all on function public\.delete_production_box_maker_box\(uuid, uuid\) from public, anon/);
});

test("a box with any history is refused", () => {
  for (const table of [
    "production_delivery_items",
    "production_cash_advance_requests",
    "production_box_edit_requests",
    "production_box_transfer_requests",
    "production_box_maker_box_transfers",
  ]) {
    assert.match(migration, new RegExp(`from public\\.${table} `));
  }
  assert.match(migration, /completed_quantity > 0/);
  assert.match(migration, /production_completed_at is not null/);
});

test("deleting is logged and does not wipe an older labor cost", () => {
  assert.match(migration, /'production_box_deleted'/);
  assert.match(migration, /when assignment\.labor_cost > v_previous_total then assignment\.labor_cost/);
});

test("the box row offers Delete in the more menu and asks first", () => {
  assert.match(menu, /@base-ui\/react\/menu/);
  assert.match(workspace, /<RowActionsMenu/);
  assert.match(workspace, /rpc\("delete_production_box_maker_box"/);
  assert.match(workspace, /title="Delete this box\?"/);
});

test("the Box name stays in view, and phones get every action by name", () => {
  const css = read("app/globals.css");
  assert.match(css, /\.table-sticky-first tbody td:first-child:not\(\[colspan\]\)/);
  assert.match(workspace, /className="table-sticky-first"/);
  assert.match(workspace, /<span className="sm:hidden">/);
  assert.match(workspace, /actions=\{boxRowActions\(box\)\}/);
});
