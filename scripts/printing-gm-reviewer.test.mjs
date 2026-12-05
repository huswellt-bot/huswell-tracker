import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migration = readFileSync(
  join(root, "supabase", "migrations", "20261205112705_printing_gm_fallback_reviewer.sql"),
  "utf8",
);
const route = readFileSync(
  join(root, "app", "api", "super-admin", "users", "route.ts"),
  "utf8",
);
const workspaceAccess = readFileSync(
  join(root, "lib", "supabase", "workspace-access.ts"),
  "utf8",
);
const workspace = readFileSync(join(root, "components", "huswell-workspace.tsx"), "utf8");
const printingWorkspace = readFileSync(
  join(root, "components", "printing-workspace.tsx"),
  "utf8",
);

test("GM Printing access is additive and review-only", () => {
  assert.match(migration, /'printing_operator'/);
  assert.match(
    migration,
    /member\.role::text = 'admin'[\s\S]*capability\.capability = 'printing_operator'/,
  );
  assert.match(migration, /private\.printing_has_reviewer/);
  assert.match(migration, /if not private\.printing_can_request\(v_request\.organization_id\)/);
  assert.match(migration, /Only the HP Operator or authorized General Manager can review/);

  assert.match(route, /role === "admin" && body\?\.printing_operator_enabled === true/);
  assert.match(route, /capability: "printing_operator"/);
  assert.match(workspaceAccess, /printingOperatorEnabled:/);
  assert.match(workspace, /const canReviewPrinting = isHpOperator \|\| printingOperatorEnabled/);
  assert.match(workspace, /printingOperatorEnabled && !allowedRoleViews\.includes\("Printing"\)/);
  assert.match(printingWorkspace, /const canReviewPrinting = isHpOperator \|\| printingOperatorEnabled/);
  assert.match(printingWorkspace, /!canReviewPrinting &&/);
  assert.match(printingWorkspace, /canReviewPrinting && request\.status === "pending_review"/);
});
