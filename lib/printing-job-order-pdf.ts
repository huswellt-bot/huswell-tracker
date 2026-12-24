type PdfRecord = Record<string, unknown>;

type PdfColumn = {
  key: string;
  label: string;
  field_type: "text" | "number" | "dropdown";
  sort_order: number;
  is_active: boolean;
};

export type PrintingJobOrderPdfInput = {
  job_order_no: unknown;
  receipt_no?: unknown;
  requester_name: unknown;
  client_name: unknown;
  company_name: unknown;
  contact_number: unknown;
  delivery_address: unknown;
  product_rows: unknown;
  form_schema_snapshot: unknown;
  notes: unknown;
  created_at: unknown;
  submitted_at: unknown;
  reviewed_at?: unknown;
  operated_by_name?: unknown;
};

/** Final prices only. Costs and markups never reach this type. */
export type PrintingFinalPrice = {
  lines: {
    description: unknown;
    quantity: unknown;
    unit: unknown;
    remarks?: unknown;
    final_unit_price: unknown;
    final_total: unknown;
  }[];
  subtotal: unknown;
  vat_rate: unknown;
  vat_amount: unknown;
  total: unknown;
  price_revision: unknown;
  approved_at?: unknown;
};

/** GM only. */
export type PrintingPriceBreakdown = {
  lines: {
    description: unknown;
    quantity: unknown;
    unit: unknown;
    unit_cost: unknown;
    direct_total: unknown;
    final_total: unknown;
  }[];
  markups: { label: unknown; calculation_type: unknown; value: unknown; amount: unknown }[];
  direct_total: unknown;
  subtotal: unknown;
  vat_rate: unknown;
  vat_amount: unknown;
  total: unknown;
};

/** Images are embedded as data URIs so the PDF renderer never loads remote files. */
export type PrintingJobOrderPdfAssets = {
  logoSrc?: string | null;
  preparedBySignatureSrc?: string | null;
  operatedBySignatureSrc?: string | null;
};

export const SIGNATURE_BUCKET_PATH = "/storage/v1/object/public/staff-signatures/";
const MIN_TABLE_ROWS = 10;

const fallbackColumns: PdfColumn[] = [
  { key: "description", label: "Description", field_type: "text", sort_order: 10, is_active: true },
  { key: "quantity", label: "Qty", field_type: "number", sort_order: 20, is_active: true },
  { key: "unit", label: "Unit", field_type: "dropdown", sort_order: 30, is_active: true },
  { key: "remarks", label: "Remarks", field_type: "text", sort_order: 40, is_active: true },
];

const columnWidths: Record<string, string> = {
  description: "46%",
  quantity: "11%",
  unit: "13%",
};

const asRecord = (input: unknown): PdfRecord =>
  input && typeof input === "object" && !Array.isArray(input)
    ? (input as PdfRecord)
    : {};

const text = (input: unknown, fallback = "-") => {
  if (input === null || input === undefined) return fallback;
  const result = String(input).trim();
  return result || fallback;
};

const escapeHtml = (input: unknown, fallback = "-") =>
  text(input, fallback).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });

const dataImagePattern = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

const imageSrc = (input: string | null | undefined) =>
  input && dataImagePattern.test(input) ? input : null;

/** Signature images may only come from this project's public signature bucket. */
export function isAllowedSignatureUrl(input: unknown, supabaseUrl: string | undefined) {
  if (typeof input !== "string" || !input || !supabaseUrl) return false;
  try {
    const url = new URL(input);
    const base = new URL(supabaseUrl);
    return (
      url.origin === base.origin &&
      url.pathname.startsWith(SIGNATURE_BUCKET_PATH) &&
      !/\.\.|%2e|%2f|%5c/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

const normalizeColumns = (input: unknown) => {
  const columns = (Array.isArray(input) ? input : [])
    .map((item, index): PdfColumn | null => {
      const column = asRecord(item);
      const key = text(column.key, "").trim();
      const label = text(column.label, "").trim();
      if (!key || !label || column.is_active === false) return null;
      const fieldType = text(column.field_type, "text");
      return {
        key,
        label,
        field_type:
          fieldType === "number" || fieldType === "dropdown" ? fieldType : "text",
        sort_order: Number(column.sort_order) || (index + 1) * 10,
        is_active: true,
      };
    })
    .filter((column): column is PdfColumn => Boolean(column))
    .sort((left, right) => left.sort_order - right.sort_order);
  return columns.length ? columns : fallbackColumns;
};

const normalizeRows = (input: unknown) =>
  (Array.isArray(input) ? input : [])
    .map((item) => asRecord(asRecord(item).values))
    .filter((values) => Object.values(values).some((item) => text(item, "") !== ""));

const formatDate = (input: unknown) => {
  const raw = text(input, "");
  if (!raw) return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "Asia/Manila",
  }).format(parsed);
};

const money = (input: unknown, maximumFractionDigits = 2) =>
  "₱" +
  (Number(input) || 0).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits,
  });

const plainNumber = (input: unknown) =>
  (Number(input) || 0).toLocaleString("en-PH", { maximumFractionDigits: 4 });

const revisionLabel = (input: unknown) =>
  Number(input) > 0 ? "Rev. " + Number(input) : "";

const totalRow = (label: string, amount: string, strong = false) =>
  `<div class="total-row${strong ? " total-row--final" : ""}"><span>${label}</span><span>${amount}</span></div>`;

const signatureBlock = (
  label: string,
  name: unknown,
  date: unknown,
  signatureSrc: string | null,
) => `<div class="signatory">
        <div class="signatory-label">${label}</div>
        <div class="signature-area">
          ${signatureSrc ? `<img class="signature-image" src="${signatureSrc}" alt="">` : ""}
          <div class="signature-name">${text(name, "") ? escapeHtml(name) : "&nbsp;"}</div>
        </div>
        <div class="signature-date-line"><span class="field-label">Date:</span>
          <span class="signature-date">${escapeHtml(formatDate(date), "")}</span></div>
      </div>`;

const PRICE_STYLES = `      .right { text-align: right; }
      .line-remarks { color: #57606a; font-size: 7px; }
      .revision { font-size: 9px; font-weight: 700; }
      .totals { margin: 6px 0 0 auto; page-break-inside: avoid; width: 52%; }
      .total-row { display: flex; font-size: 8.5px; justify-content: space-between; padding: 2px 4px; }
      .total-row--final { border-top: 1.2px solid #1f2328; font-size: 10px; font-weight: 700; margin-top: 2px; padding-top: 4px; }`;

export function renderPrintingJobOrderHtml(
  input: PrintingJobOrderPdfInput,
  assets: PrintingJobOrderPdfAssets = {},
  price?: PrintingFinalPrice | null,
) {
  const columns = normalizeColumns(input.form_schema_snapshot);
  const rows = normalizeRows(input.product_rows);
  const colgroup = columns
    .map((column) =>
      columnWidths[column.key]
        ? `<col style="width: ${columnWidths[column.key]}">`
        : "<col>",
    )
    .join("");
  const headerCells = columns
    .map((column) => `<th>${escapeHtml(column.label)}</th>`)
    .join("");
  const filledRows = rows.map(
    (values) =>
      `<tr>${columns.map((column) => `<td>${escapeHtml(values[column.key], "")}</td>`).join("")}</tr>`,
  );
  const blankRows = Array.from(
    { length: Math.max(0, MIN_TABLE_ROWS - filledRows.length) },
    () => `<tr>${columns.map(() => "<td>&nbsp;</td>").join("")}</tr>`,
  );

  const logoSrc = imageSrc(assets.logoSrc);
  const title = `${text(input.job_order_no, "Printing Job Order")} - ${price ? "Printing Price" : "Printing Job Order"}`;
  const revision = price ? revisionLabel(price.price_revision) : "";
  const productTable = price
    ? `<table>
      <colgroup><col><col style="width: 10%"><col style="width: 11%"><col style="width: 17%"><col style="width: 19%"></colgroup>
      <thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Unit Price</th><th>Amount</th></tr></thead>
      <tbody>${price.lines
        .map(
          (line) =>
            `<tr><td>${escapeHtml(line.description, "")}${text(line.remarks, "") ? `<div class="line-remarks">${escapeHtml(line.remarks)}</div>` : ""}</td><td class="right">${plainNumber(line.quantity)}</td><td>${escapeHtml(line.unit, "")}</td><td class="right">${money(line.final_unit_price, 4)}</td><td class="right">${money(line.final_total)}</td></tr>`,
        )
        .join("")}</tbody>
    </table>
    <div class="totals">
      ${totalRow("Subtotal", money(price.subtotal))}
      ${Number(price.vat_rate) > 0 ? totalRow(`VAT (${plainNumber(price.vat_rate)}%)`, money(price.vat_amount)) : ""}
      ${totalRow("Total", money(price.total), true)}
    </div>`
    : `<table>
      <colgroup>${colgroup}</colgroup>
      <thead><tr>${headerCells}</tr></thead>
      <tbody>${[...filledRows, ...blankRows].join("")}</tbody>
    </table>`;
  const preparedDate = input.submitted_at ?? input.created_at;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(title)}</title>
    <style>
      @page { size: 148mm 210mm; margin: 8mm 8mm 7mm; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; color: #1f2328; font-family: Arial, Helvetica, sans-serif; font-size: 8.5px; }
      body { line-height: 1.3; }
      .header { align-items: center; display: flex; gap: 10px; }
      .logo-column { border-right: 1.5px solid #1f2328; flex: 0 0 52%; padding-right: 10px; }
      .logo { display: block; max-height: 64px; max-width: 100%; object-fit: contain; }
      .brand-fallback { font-size: 20px; font-weight: 700; letter-spacing: 0.06em; }
      .company { flex: 1 1 auto; min-width: 0; }
      .company-name { font-size: 11px; font-weight: 700; margin-bottom: 3px; }
      .company-line { font-size: 7.5px; margin-top: 1.5px; }
      .number { align-items: baseline; display: flex; gap: 6px; margin-top: 5px; }
      .number-second { margin-top: 1px; }
      .number-label { color: #b42318; font-size: 9px; font-weight: 700; }
      .receipt-no { color: #b42318; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; }
      .date-line { align-items: flex-end; display: flex; gap: 4px; margin-top: 9px; width: 45%; }
      .field-label { flex: 0 0 auto; font-weight: 700; }
      .field-value { border-bottom: 1px solid #1f2328; flex: 1 1 auto; min-height: 11px; min-width: 0; overflow-wrap: anywhere; padding: 0 2px; }
      .section-title { align-items: center; display: flex; font-size: 9px; font-weight: 700; gap: 6px; letter-spacing: 0.02em; margin: 11px 0 6px; text-transform: uppercase; }
      .section-title::after { border-bottom: 1px solid #1f2328; content: ""; flex: 1 1 auto; }
      .client-grid { display: grid; gap: 4px 12px; grid-template-columns: 1fr 1fr; }
      .field { align-items: flex-end; display: flex; gap: 4px; }
      table { border: 1.2px solid #1f2328; border-collapse: collapse; table-layout: fixed; width: 100%; }
      th, td { border: 1px solid #1f2328; overflow-wrap: anywhere; padding: 2.5px 4px; text-align: left; vertical-align: top; white-space: pre-wrap; }
      th { background: #e9ecef; font-size: 8px; text-align: center; }
      td { font-size: 8px; height: 22px; }
      tr { page-break-inside: avoid; }
${PRICE_STYLES}
      .notes { border: 1.2px solid #1f2328; border-radius: 6px; min-height: 66px; padding: 5px 7px; }
      .notes-label { font-weight: 700; margin-bottom: 2px; }
      .notes-text { overflow-wrap: anywhere; white-space: pre-wrap; }
      .signatures { display: grid; grid-template-columns: 1fr 1fr; page-break-inside: avoid; }
      .signatory { padding: 2px 10px 0; }
      .signatory + .signatory { border-left: 1px dotted #1f2328; }
      .signatory-label { font-weight: 700; }
      .signature-area { align-items: center; display: flex; flex-direction: column; justify-content: flex-end; min-height: 48px; }
      .signature-image { display: block; height: 30px; margin-bottom: -2px; max-width: 75%; object-fit: contain; }
      .signature-name { border-bottom: 1px solid #1f2328; padding-bottom: 1px; text-align: center; width: 100%; }
      .signature-date-line { align-items: flex-end; display: flex; gap: 4px; margin-top: 5px; }
      .signature-date { border-bottom: 1px solid #1f2328; flex: 1 1 auto; min-height: 11px; padding: 0 2px; }
    </style>
  </head>
  <body>
    <header class="header">
      <div class="logo-column">${logoSrc ? `<img class="logo" src="${logoSrc}" alt="Huswell Trading">` : `<div class="brand-fallback">Huswell</div>`}</div>
      <div class="company">
        <div class="company-name">HUSWELL TRADING</div>
        <div class="company-line">www.huswelltrading.com</div>
        <div class="company-line">sales@huswelltrading.com</div>
        <div class="company-line">0917-318-3354 / 0917-169-7153</div>
        <div class="number"><span class="number-label">Job Order No.</span>
          <span class="receipt-no">${escapeHtml(input.job_order_no, "")}</span></div>
        <div class="number number-second"><span class="number-label">Receipt No.</span>
          <span class="receipt-no">${escapeHtml(input.receipt_no, "")}</span>${revision ? `<span class="revision">${revision}</span>` : ""}</div>
      </div>
    </header>

    <div class="date-line"><span class="field-label">Date:</span>
      <span class="field-value">${escapeHtml(formatDate(preparedDate), "")}</span></div>

    <h2 class="section-title">Client Information</h2>
    <section class="client-grid">
      <div class="field"><span class="field-label">Client Name:</span><span class="field-value">${escapeHtml(input.client_name, "")}</span></div>
      <div class="field"><span class="field-label">Contact Number:</span><span class="field-value">${escapeHtml(input.contact_number, "")}</span></div>
      <div class="field"><span class="field-label">Company Name:</span><span class="field-value">${escapeHtml(input.company_name, "")}</span></div>
      <div class="field"><span class="field-label">Delivery Address:</span><span class="field-value">${escapeHtml(input.delivery_address, "")}</span></div>
    </section>

    <h2 class="section-title">Product Specifications</h2>
    ${productTable}

    <h2 class="section-title">Notes</h2>
    <div class="notes">
      <div class="notes-label">Notes / Remarks</div>
      <div class="notes-text">${escapeHtml(input.notes, "")}</div>
    </div>

    <h2 class="section-title">Signatures</h2>
    <section class="signatures" aria-label="Signatures">
      ${signatureBlock("Prepared by", input.requester_name, preparedDate, imageSrc(assets.preparedBySignatureSrc))}
      ${signatureBlock("Operated by", input.operated_by_name, input.reviewed_at, imageSrc(assets.operatedBySignatureSrc))}
    </section>
  </body>
</html>`;
}

/** The GM's copy: direct costs and every markup. The route refuses every other role. */
export function renderPrintingBreakdownHtml(
  input: Pick<PrintingJobOrderPdfInput, "job_order_no" | "receipt_no" | "client_name" | "company_name">,
  breakdown: PrintingPriceBreakdown,
  priceRevision: unknown,
  approvedAt: unknown,
) {
  const revision = revisionLabel(priceRevision);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(text(input.job_order_no, "Printing Job Order") + " - GM Breakdown")}</title>
    <style>
      @page { size: 148mm 210mm; margin: 8mm 8mm 7mm; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; color: #1f2328; font-family: Arial, Helvetica, sans-serif; font-size: 8.5px; }
      body { line-height: 1.3; }
      h1 { font-size: 13px; margin: 0; }
      .notice { color: #b42318; font-size: 8px; font-weight: 700; margin-top: 2px; }
      .meta { display: grid; gap: 3px 12px; grid-template-columns: 1fr 1fr; margin: 10px 0; }
      .meta b { display: inline-block; min-width: 62px; }
      table { border: 1.2px solid #1f2328; border-collapse: collapse; table-layout: fixed; width: 100%; }
      th, td { border: 1px solid #1f2328; font-size: 8px; overflow-wrap: anywhere; padding: 3px 4px; text-align: left; vertical-align: top; }
      th { background: #e9ecef; text-align: center; }
      tr { page-break-inside: avoid; }
${PRICE_STYLES}
      .totals { width: 64%; }
    </style>
  </head>
  <body>
    <h1>Print Costing Breakdown</h1>
    <div class="notice">GENERAL MANAGER COPY - INTERNAL ONLY</div>
    <section class="meta">
      <div><b>Job Order No.:</b> ${escapeHtml(input.job_order_no)}</div>
      <div><b>Receipt No.:</b> ${escapeHtml(input.receipt_no)}${revision ? " · " + revision : ""}</div>
      <div><b>Client:</b> ${escapeHtml(input.client_name)}</div>
      <div><b>Company:</b> ${escapeHtml(input.company_name)}</div>
      <div><b>Approved:</b> ${escapeHtml(formatDate(approvedAt))}</div>
    </section>
    <table>
      <colgroup><col><col style="width: 10%"><col style="width: 10%"><col style="width: 17%"><col style="width: 18%"><col style="width: 18%"></colgroup>
      <thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Unit Cost</th><th>Direct Cost</th><th>Price before VAT</th></tr></thead>
      <tbody>${breakdown.lines
        .map(
          (line) =>
            `<tr><td>${escapeHtml(line.description, "")}</td><td class="right">${plainNumber(line.quantity)}</td><td>${escapeHtml(line.unit, "")}</td><td class="right">${money(line.unit_cost, 4)}</td><td class="right">${money(line.direct_total)}</td><td class="right">${money(line.final_total)}</td></tr>`,
        )
        .join("")}</tbody>
    </table>
    <div class="totals">
      ${totalRow("Direct cost", money(breakdown.direct_total))}
      ${breakdown.markups
        .map((markup) =>
          totalRow(
            escapeHtml(markup.label) +
              (markup.calculation_type === "percentage" ? ` (${plainNumber(markup.value)}%)` : ""),
            money(markup.amount),
          ),
        )
        .join("")}
      ${totalRow("Subtotal", money(breakdown.subtotal))}
      ${Number(breakdown.vat_rate) > 0 ? totalRow(`VAT (${plainNumber(breakdown.vat_rate)}%)`, money(breakdown.vat_amount)) : ""}
      ${totalRow("Total", money(breakdown.total), true)}
    </div>
  </body>
</html>`;
}
