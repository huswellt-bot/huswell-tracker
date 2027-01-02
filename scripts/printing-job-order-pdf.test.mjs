import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const route = readFileSync(
  join(root, "app", "api", "printing-job-order-pdf", "route.ts"),
  "utf8",
);
const workspace = readFileSync(
  join(root, "components", "printing-workspace.tsx"),
  "utf8",
);
const { renderPrintingJobOrderHtml, isAllowedSignatureUrl } = await import(
  "../lib/printing-job-order-pdf.ts"
);

const pngDataUri = "data:image/png;base64,iVBORw0KGgo=";
const baseInput = {
  job_order_no: "JO-2026-0007",
  receipt_no: "PR-2026-0051",
  requester_name: "Dianne Cruz",
  client_name: "Cio Heizel",
  company_name: "Heizel Prints",
  contact_number: "0917 000 0000",
  delivery_address: "Quezon City",
  product_rows: [
    { values: { description: "11x11 inches Blush Grey Solid", quantity: "4", unit: "pc", remarks: "" } },
  ],
  form_schema_snapshot: [],
  notes: "Rush",
  created_at: "2026-12-20T01:00:00Z",
  submitted_at: "2026-12-21T02:00:00Z",
  reviewed_at: "2026-12-22T03:00:00Z",
  operated_by_name: "Mark Operator",
};

const bodyRowCount = (html) =>
  (html.split("<tbody>")[1].split("</tbody>")[0].match(/<tr>/g) ?? []).length;

test("Job Order PDF is A5 portrait and follows the paper form", () => {
  const html = renderPrintingJobOrderHtml(baseInput, { logoSrc: pngDataUri });
  assert.match(html, /@page \{ size: 148mm 210mm;/);
  assert.match(html, /<div class="company-name">HUSWELL TRADING<\/div>/);
  assert.equal((html.match(/<svg class="contact-icon"/g) ?? []).length, 3);
  assert.doesNotMatch(html, /72 Adrian St\.|document-title|Rev\. /);
  assert.match(html, /www\.huswelltrading\.com/);
  assert.match(html, /sales@huswelltrading\.com/);
  assert.match(html, /0917-318-3354 \/ 0917-169-7153/);
  assert.match(html, /<img class="logo" src="data:image\/png;base64,/);
  assert.match(html, />Job Order No\.<\/span>\s*<span>JO-2026-0007<\/span>/);
  assert.doesNotMatch(html, /Receipt No|PR-2026-0051/);
  for (const label of ["Client Name", "Company Name", "Contact Number", "Delivery Address"]) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /<td class="center">4<\/td><td class="center">pc<\/td>/);
  assert.match(html, /Notes \/ Remarks/);
  assert.doesNotMatch(html, /Requestor/);
  assert.doesNotMatch(html, /Checklist|Checked by|Approved by|Received by|Client Approval/i);
});

test("product table is padded to ten rows and grows past ten", () => {
  assert.equal(bodyRowCount(renderPrintingJobOrderHtml(baseInput)), 10);
  const many = Array.from({ length: 12 }, (_, index) => ({
    values: { description: "Item " + index, quantity: "1", unit: "pc" },
  }));
  assert.equal(
    bodyRowCount(renderPrintingJobOrderHtml({ ...baseInput, product_rows: many })),
    12,
  );
});

test("older Job Orders print their own saved columns", () => {
  const html = renderPrintingJobOrderHtml({
    ...baseInput,
    form_schema_snapshot: [
      { key: "description", label: "Description", field_type: "text", sort_order: 10 },
      { key: "paper", label: "Paper Stock", field_type: "text", sort_order: 15 },
    ],
    product_rows: [{ values: { description: "Flyer", paper: "C2S 120gsm" } }],
  });
  assert.match(html, /<th>Paper Stock<\/th>/);
  assert.match(html, /C2S 120gsm/);
});

test("signatures sit over the printed names with their dates", () => {
  const html = renderPrintingJobOrderHtml(baseInput, {
    preparedBySignatureSrc: pngDataUri,
    operatedBySignatureSrc: pngDataUri,
  });
  assert.match(html, /Prepared by/);
  assert.match(html, /Operated by/);
  assert.equal((html.match(/<img class="signature-image"/g) ?? []).length, 2);
  assert.match(html, /<img class="signature-image"[^>]*>\s*<div class="signature-name line-below">Dianne Cruz<\/div>/);
  assert.match(html, /<img class="signature-image"[^>]*>\s*<div class="signature-name line-below">Mark Operator<\/div>/);
  assert.match(html, /Date:<\/span>\s*<span class="signature-date line-below">Dec 21, 2026<\/span>/);
  assert.match(html, /Date:<\/span>\s*<span class="signature-date line-below">Dec 22, 2026<\/span>/);
});

test("missing signatures still print the name and date over a blank line", () => {
  const html = renderPrintingJobOrderHtml(baseInput);
  assert.doesNotMatch(html, /<img class="signature-image"/);
  assert.match(html, /<div class="signature-name line-below">Dianne Cruz<\/div>/);
  assert.match(html, /<div class="signature-name line-below">Mark Operator<\/div>/);
});

test("only embedded image data is used and text is escaped", () => {
  const html = renderPrintingJobOrderHtml(
    { ...baseInput, client_name: "<script>alert(1)</script>" },
    {
      logoSrc: "https://attacker.example/logo.png",
      preparedBySignatureSrc: "javascript:alert(1)",
      operatedBySignatureSrc: 'data:image/png;base64,AAAA" onerror="x',
    },
  );
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /attacker\.example|javascript:|onerror/);
});

test("signature URLs are fetched only from this project's signature bucket", () => {
  const base = "https://abc.supabase.co";
  assert.equal(
    isAllowedSignatureUrl(base + "/storage/v1/object/public/staff-signatures/org/user/signature-1.png?v=1", base),
    true,
  );
  for (const url of [
    "https://evil.example/storage/v1/object/public/staff-signatures/a.png",
    base + "/storage/v1/object/public/other-bucket/a.png",
    base + "/storage/v1/object/public/staff-signatures/../other/a.png",
    "http://abc.supabase.co/storage/v1/object/public/staff-signatures/a.png",
    "not a url",
    "",
    null,
  ]) {
    assert.equal(isAllowedSignatureUrl(url, base), false, String(url));
  }
});

test("PDF route is server-authorized, approval-only and embeds the images", () => {
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /\.from\("printing_job_requests"\)/);
  assert.match(route, /jobOrder\.status !== "approved"/);
  assert.match(route, /prepared_by_signature_url/);
  assert.match(route, /operated_by_signature_url/);
  assert.match(route, /operated_by_name/);
  assert.match(route, /reviewed_at/);
  assert.match(route, /isAllowedSignatureUrl\(/);
  assert.match(route, /huswell-quotation-logo\.png/);
  assert.match(route, /renderPrintingJobOrderHtml\(jobOrder, \{/);
  assert.doesNotMatch(route, /request\.json\(\)/);
});

test("Printing workspace exposes the approved PDF action", () => {
  assert.match(
    workspace,
    /\/api\/printing-job-order-pdf\?requestId=\" \+ encodeURIComponent\(request\.id\)/,
  );
  assert.match(workspace, /request\.status === "approved"/);
  assert.match(workspace, /onOpenPdf=\{openPdf\}/);
});
