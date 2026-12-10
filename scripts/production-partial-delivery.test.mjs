import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migration = readFileSync(
  join(root, "supabase", "migrations", "20261210125747_production_partial_deliveries.sql"),
  "utf8",
);
const workspace = readFileSync(join(root, "components", "huswell-workspace.tsx"), "utf8");

test("Partial deliveries are tracked per box with server-side quantity guards", () => {
  assert.match(migration, /create table if not exists public\.production_delivery_batches/);
  assert.match(migration, /create table if not exists public\.production_delivery_items/);
  assert.match(migration, /delivered_quantity integer not null/);
  assert.match(migration, /create or replace function public\.record_production_delivery\(/);
  assert.match(migration, /v_delivered_quantity \+ v_quantity > v_box\.completed_quantity/);
  assert.match(migration, /v_delivered_quantity \+ v_total_delivery_quantity > v_target_quantity/);
  assert.match(migration, /create or replace function public\.get_production_delivery_details\(/);
  assert.match(migration, /create or replace function public\.void_production_delivery\(/);
  assert.match(migration, /status = 'voided'/);
  assert.match(migration, /create or replace function public\.update_production_box_progress\(/);
  assert.match(migration, /Completed quantity cannot be lower than the quantity already delivered/);
});

test("Production UI records delivery batches and shows delivery history", () => {
  assert.match(workspace, /id="production-delivery-tab"/);
  assert.match(workspace, /id="production-delivery-panel"/);
  assert.match(workspace, /get_production_delivery_details/);
  assert.match(workspace, /record_production_delivery/);
  assert.match(workspace, /production-delivery-batches/);
  assert.match(workspace, /Record Delivery/);
  assert.match(workspace, /Delivery history/);
  assert.match(workspace, /Correct delivery record/);
  assert.match(workspace, /Void for correction/);
  assert.match(workspace, /available_to_deliver/);
  assert.match(workspace, /Proof of Delivery/);
});
