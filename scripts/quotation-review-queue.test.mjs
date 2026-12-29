import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = readFileSync(
  join(repoRoot, "components", "huswell-workspace.tsx"),
  "utf8",
);

test("the approval queue is one table that keeps the request separate from the project and party", () => {
  assert.match(workspace, /"Select", "Type", "Request", "Project \/ Client", "Requested by", "Waiting", "Review"/);
  assert.match(workspace, /<ProjectIdentity projectName=\{item\.detail\} clientName=\{item\.party\}/);
  assert.match(workspace, /label: "View Pricing Officer note", open: \(\) => setSubmissionNoteQuotation\(quotation\)/);
});

test("GM quotations show only the approved section, unless a costing can be released", () => {
  assert.match(workspace, /const quotationSectionTabs = isGeneralManager\s*\? \(costingInProgress \? \(\["approved", "costing"\] as const\) : \(\["approved"\] as const\)\)/);
});

test("project and party use the shared conditional stacked renderer", () => {
  assert.match(workspace, /import \{ ClientCompanyNames, ProjectIdentity \} from "@\/components\/ui\/client-company-names"/);
  assert.doesNotMatch(workspace, /"Client's Name", "Company Name"/);
  assert.match(workspace, /<ProjectIdentity projectName=\{item\.detail\} clientName=\{item\.party\}/);
});
