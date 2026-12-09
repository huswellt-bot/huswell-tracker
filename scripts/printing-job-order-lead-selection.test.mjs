import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const printingWorkspace = readFileSync(
  join(root, "components", "printing-workspace.tsx"),
  "utf8",
);
const migration = readFileSync(
  join(
    root,
    "supabase",
    "migrations",
    "20261209100000_printing_job_request_lead_selection.sql",
  ),
  "utf8",
);

test("Printing Job Order selects role-visible Leads and stores the selected lead", () => {
  assert.match(
    printingWorkspace,
    /\.from\("leads"\)\s*\.select\(\s*"id,lead_no,client_name,contact_name,phone,email,project_name,address,status"\s*,?\s*\)/,
  );
  assert.doesNotMatch(
    printingWorkspace,
    /get_printing_job_order_customers|p_customer_id|customerOptions|selectCustomer/,
  );
  assert.match(printingWorkspace, /save_printing_job_request_with_lead/);
  assert.match(printingWorkspace, /lead_id: string \| null/);
  assert.match(printingWorkspace, /p_lead_id: formDraft\.leadId/);
  assert.match(printingWorkspace, /noResultsLabel="No leads found\."/);

  assert.match(
    migration,
    /add column if not exists lead_id uuid\s+references public\.leads\(id\)/,
  );
  assert.match(migration, /private\.printing_can_use_lead/);
  assert.match(migration, /public\.save_printing_job_request_with_lead/);
  assert.match(migration, /p_lead_id uuid/);
  assert.match(migration, /from public\.leads lead/);
  assert.match(migration, /v_request\.lead_id/);
});
