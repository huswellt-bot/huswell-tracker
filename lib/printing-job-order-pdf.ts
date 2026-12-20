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
};

const fallbackColumns: PdfColumn[] = [
  { key: "description", label: "Description", field_type: "text", sort_order: 10, is_active: true },
  { key: "quantity", label: "Qty", field_type: "number", sort_order: 20, is_active: true },
  { key: "unit", label: "Unit", field_type: "dropdown", sort_order: 30, is_active: true },
  { key: "remarks", label: "Remarks", field_type: "text", sort_order: 40, is_active: true },
];

const asRecord = (input: unknown): PdfRecord =>
  input && typeof input === "object" && !Array.isArray(input)
    ? (input as PdfRecord)
    : {};

const text = (input: unknown, fallback = "-") => {
  if (input === null || input === undefined) return fallback;
  const result = String(input).trim();
  return result || fallback;
};

const escapeHtml = (input: unknown) =>
  text(input).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });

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
  if (!raw) return "-";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium",
    timeZone: "Asia/Manila",
  }).format(parsed);
};

const renderValue = (values: PdfRecord, key: string) =>
  escapeHtml(values[key] === null || values[key] === undefined ? "-" : values[key]);

export function renderPrintingJobOrderHtml(input: PrintingJobOrderPdfInput) {
  const columns = normalizeColumns(input.form_schema_snapshot);
  const rows = normalizeRows(input.product_rows);
  const headerCells = columns
    .map((column) => `<th>${escapeHtml(column.label)}</th>`)
    .join("");
  const bodyRows = rows.length
    ? rows
        .map(
          (values) =>
            `<tr>${columns.map((column) => `<td>${renderValue(values, column.key)}</td>`).join("")}</tr>`,
        )
        .join("")
    : `<tr><td class="empty" colspan="${columns.length}">No product specifications recorded.</td></tr>`;

  const documentNumber = text(input.job_order_no, "Printing Job Order");
  const title = `${documentNumber} - Printing Job Order`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>${escapeHtml(title)}</title>
    <style>
      @page { size: 8.5in 14in; margin: 0.4in; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; color: #17202a; font-family: Arial, Helvetica, sans-serif; font-size: 10px; }
      body { line-height: 1.35; }
      .document-header { border-bottom: 2px solid #17202a; padding-bottom: 10px; }
      .brand { font-size: 17px; font-weight: 700; letter-spacing: 0.08em; }
      h1 { margin: 5px 0 0; font-size: 15px; letter-spacing: 0.04em; }
      .document-number { color: #4b5563; font-size: 10px; margin-top: 3px; }
      .summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 14px 0; }
      .summary-item { min-width: 0; }
      .label { color: #667085; font-size: 8px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
      .value { margin-top: 2px; overflow-wrap: anywhere; }
      .address { grid-column: span 2; }
      .section-title { border-bottom: 1px solid #98a2b3; font-size: 10px; margin: 13px 0 7px; padding-bottom: 4px; }
      table { border-collapse: collapse; table-layout: fixed; width: 100%; }
      th, td { border: 1px solid #98a2b3; overflow-wrap: anywhere; padding: 5px; text-align: left; vertical-align: top; white-space: pre-wrap; }
      th { background: #f2f4f7; font-size: 8px; text-transform: uppercase; }
      td { font-size: 9px; min-height: 22px; }
      td.empty { color: #667085; text-align: center; }
      .notes { border: 1px solid #98a2b3; min-height: 45px; padding: 7px; white-space: pre-wrap; }
      .signoff { border-top: 1px solid #17202a; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin-top: 24px; page-break-inside: avoid; }
      .signoff-column { min-width: 0; padding: 9px 9px 0; }
      .signoff-column + .signoff-column { border-left: 1px dotted #667085; }
      .signoff-heading { font-size: 9px; font-weight: 700; letter-spacing: 0.04em; margin: 0 0 16px; text-transform: uppercase; }
      .entry { align-items: flex-end; display: flex; gap: 4px; margin-top: 12px; }
      .entry-label { flex: 0 0 auto; font-size: 8px; font-weight: 700; }
      .entry-line { border-bottom: 1px solid #17202a; flex: 1 1 auto; height: 13px; min-width: 0; }
    </style>
  </head>
  <body>
    <header class="document-header">
      <div class="brand">HUSWELL TRADING</div>
      <h1>PRINTING JOB ORDER</h1>
      <div class="document-number">${escapeHtml(documentNumber)}</div>
    </header>

    <section class="summary">
      ${input.receipt_no ? `<div class="summary-item"><div class="label">Receipt No.</div><div class="value">${escapeHtml(input.receipt_no)}</div></div>` : ""}
      <div class="summary-item"><div class="label">Requestor</div><div class="value">${escapeHtml(input.requester_name)}</div></div>
      <div class="summary-item"><div class="label">Date</div><div class="value">${escapeHtml(formatDate(input.submitted_at ?? input.created_at))}</div></div>
      <div class="summary-item"><div class="label">Client</div><div class="value">${escapeHtml(input.client_name)}</div></div>
      <div class="summary-item"><div class="label">Company</div><div class="value">${escapeHtml(input.company_name)}</div></div>
      <div class="summary-item"><div class="label">Contact Number</div><div class="value">${escapeHtml(input.contact_number)}</div></div>
      <div class="summary-item address"><div class="label">Delivery Address</div><div class="value">${escapeHtml(input.delivery_address)}</div></div>
    </section>

    <h2 class="section-title">Product Specifications</h2>
    <table>
      <thead><tr>${headerCells}</tr></thead>
      <tbody>${bodyRows}</tbody>
    </table>

    <h2 class="section-title">Notes / Remarks</h2>
    <div class="notes">${escapeHtml(input.notes)}</div>

    <section class="signoff" aria-label="Job Order processing record">
      <div class="signoff-column">
        <h3 class="signoff-heading">Prepared By</h3>
        <div class="entry"><span class="entry-label">Name:</span><span class="entry-line"></span></div>
        <div class="entry"><span class="entry-label">Date:</span><span class="entry-line"></span></div>
      </div>
      <div class="signoff-column">
        <h3 class="signoff-heading">Checked By</h3>
        <div class="entry"><span class="entry-label">Name:</span><span class="entry-line"></span></div>
        <div class="entry"><span class="entry-label">Date:</span><span class="entry-line"></span></div>
      </div>
      <div class="signoff-column">
        <h3 class="signoff-heading">Approved By</h3>
        <div class="entry"><span class="entry-label">Name:</span><span class="entry-line"></span></div>
        <div class="entry"><span class="entry-label">Date:</span><span class="entry-line"></span></div>
      </div>
      <div class="signoff-column">
        <h3 class="signoff-heading">Received By</h3>
        <div class="entry"><span class="entry-label">Name:</span><span class="entry-line"></span></div>
        <div class="entry"><span class="entry-label">Date:</span><span class="entry-line"></span></div>
      </div>
    </section>
  </body>
</html>`;
}
