import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const renderer = readFileSync(
  join(root, "lib", "printing-job-order-pdf.ts"),
  "utf8",
);
const route = readFileSync(
  join(root, "app", "api", "printing-job-order-pdf", "route.ts"),
  "utf8",
);
const workspace = readFileSync(
  join(root, "components", "printing-workspace.tsx"),
  "utf8",
);

test("Printing Job Order PDF has the approved four-column processing footer", () => {
  assert.match(renderer, /@page \{ size: 8\.5in 14in; margin: 0\.4in; \}/);
  assert.match(renderer, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  for (const heading of ["Prepared By", "Checked By", "Approved By", "Received By"]) {
    assert.match(renderer, new RegExp(`<h3 class=\\"signoff-heading\\">${heading}</h3>`));
  }
  assert.equal((renderer.match(/<span class="entry-label">Name:<\/span>/g) ?? []).length, 4);
  assert.equal((renderer.match(/<span class="entry-label">Date:<\/span>/g) ?? []).length, 4);
  assert.doesNotMatch(renderer, /Signature/i);
  assert.doesNotMatch(renderer, /Date Received/i);
});

test("Printing Job Order PDF is server-authorized and only available after approval", () => {
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /\.from\("printing_job_requests"\)/);
  assert.match(route, /jobOrder\.status !== "approved"/);
  assert.match(route, /renderPrintingJobOrderHtml\(jobOrder\)/);
  assert.doesNotMatch(route, /request\.json\(\)/);
});

test("Printing workspace exposes the approved PDF action and protects system fields", () => {
  assert.match(
    workspace,
    /\/api\/printing-job-order-pdf\?requestId=\" \+ encodeURIComponent\(request\.id\)/,
  );
  assert.match(workspace, /request\.status === "approved"/);
  assert.match(workspace, /onOpenPdf=\{openPdf\}/);
  assert.match(workspace, /disabled=\{saving \|\| column\.is_system\}/);
  assert.match(workspace, /disabled=\{saving \|\| column\.is_system \|\| columns\.length <= 1\}/);
});
