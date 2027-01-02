"use client";

import { LongText } from "@/components/ui/long-text";
import { TableActions, ActionIcon } from "@/components/ui/table-actions";
import {
  Check,
  Eye,
  FileText,
  LoaderCircle,
  Paperclip,
  Pencil,
  Plus,
  ReceiptText,
  RotateCcw,
  Save,
  Send,
  Undo2,
  Upload,
  X,
  XCircle,
  Search,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type FormEvent,
  type RefObject,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/loading-state";
import {
  SearchableLeadSelect,
  type SearchableLeadOption,
} from "@/components/ui/searchable-lead-select";
import { loadAllRows } from "@/lib/load-all-rows";
import { printingStage, shownRevision, type PrintingRevision } from "@/lib/printing-costing";
import { createClient } from "@/lib/supabase/client";

const ATTACHMENT_BUCKET = "printing-job-attachments";
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
const allowedAttachmentTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

type FieldType = "text" | "number" | "dropdown";
type ClientEntry = "lead" | "manual";
type RequestStatus =
  | "draft"
  | "pending_review"
  | "revision_requested"
  | "approved"
  | "cancelled";

type PrintingColumn = {
  key: string;
  label: string;
  field_type: FieldType;
  is_required: boolean;
  is_system: boolean;
  options: string[];
  sort_order: number;
  is_active?: boolean;
};

type UnitOption = {
  key: string;
  label: string;
  is_system: boolean;
};

type PrintingSchema = {
  version: number;
  columns: PrintingColumn[];
  unit_options: UnitOption[];
};

type ProductRow = {
  id: string;
  values: Record<string, string>;
};

export type RequestRow = {
  id: string;
  job_order_no: string | null;
  receipt_no: string | null;
  requested_by: string | null;
  requester_name: string | null;
  lead_id: string | null;
  client_entry: ClientEntry | null;
  client_name: string | null;
  company_name: string | null;
  contact_number: string | null;
  delivery_address: string | null;
  product_rows: unknown;
  form_schema_snapshot: unknown;
  notes: string | null;
  status: RequestStatus;
  submitted_at: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  cancelled_at: string | null;
  cancel_reason?: string | null;
  costing_status?: string | null;
  final_total?: number | string | null;
  price_revision?: number | null;
  printing_revision_requests?: PrintingRevision[] | null;
  created_at: string;
  updated_at: string;
};

type LeadRow = {
  id: string;
  lead_no: string;
  client_name: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  project_name: string | null;
  address: string | null;
  status: string;
};

export type AttachmentRow = {
  id: string;
  request_id: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  created_at: string;
};

export type EventRow = {
  id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  actor_id: string | null;
  note: string | null;
  created_at: string;
};

type FormDraft = {
  requestId: string | null;
  jobOrderNo: string | null;
  status: RequestStatus;
  reviewNote: string | null;
  clientEntry: ClientEntry;
  leadId: string | null;
  columns: PrintingColumn[];
  unitOptions: UnitOption[];
  clientName: string;
  companyName: string;
  contactNumber: string;
  deliveryAddress: string;
  notes: string;
  rows: ProductRow[];
};

const clientEntryOptions: { value: ClientEntry; label: string }[] = [
  { value: "lead", label: "Select from Leads" },
  { value: "manual", label: "Manual entry" },
];

export const asRecord = (input: unknown): Record<string, unknown> =>
  input && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};

export const value = (input: unknown, fallback = "") =>
  input === null || input === undefined ? fallback : String(input);

const rowId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

const asStringArray = (input: unknown) =>
  Array.isArray(input)
    ? input
        .map((item) => value(item).trim())
        .filter(Boolean)
        .filter((item, index, items) => items.indexOf(item) === index)
    : [];

const leadLabel = (lead: LeadRow) => {
  const company = lead.client_name?.trim() ?? "";
  const contact = lead.contact_name?.trim() ?? "";
  const identity =
    company && contact
      ? company + " — " + contact
      : company || contact || "Unnamed lead";
  return lead.project_name?.trim()
    ? identity + " · " + lead.project_name.trim()
    : identity;
};

const normalizeColumn = (input: unknown, index: number): PrintingColumn | null => {
  const item = asRecord(input);
  const key = value(item.key).trim();
  const label = value(item.label).trim();
  if (!key || !label) return null;
  const fieldType = value(item.field_type, "text");
  const isSystem =
    item.is_system === true ||
    ["description", "quantity", "unit", "remarks"].includes(key);
  return {
    key,
    label,
    field_type:
      fieldType === "number" || fieldType === "dropdown" ? fieldType : "text",
    is_required: item.is_required === true,
    is_system: isSystem,
    options: asStringArray(item.options),
    sort_order: Number(item.sort_order) || (index + 1) * 10,
    is_active: item.is_active !== false,
  };
};

const normalizeColumns = (input: unknown, fallback: PrintingColumn[] = []) => {
  const parsed = Array.isArray(input)
    ? input
        .map((item, index) => normalizeColumn(item, index))
        .filter((item): item is PrintingColumn => Boolean(item))
    : [];
  return parsed.length ? parsed : fallback;
};

const normalizeSchema = (input: unknown): PrintingSchema => {
  const root = asRecord(Array.isArray(input) ? input[0] : input);
  const units = Array.isArray(root.unit_options)
    ? root.unit_options
        .map((item) => {
          const option = asRecord(item);
          const key = value(option.key).trim();
          const label = value(option.label).trim();
          return key && label
            ? { key, label, is_system: option.is_system === true }
            : null;
        })
        .filter((item): item is UnitOption => Boolean(item))
    : [];
  return {
    version: Math.max(1, Number(root.version) || 1),
    columns: normalizeColumns(root.columns),
    unit_options: units,
  };
};

const columnsFromSnapshot = (input: unknown, fallback: PrintingColumn[]) =>
  normalizeColumns(input, fallback);

const blankRow = (columns: PrintingColumn[], index: number): ProductRow => ({
  id: rowId(),
  values: Object.fromEntries(
    columns.map((column) => [
      column.key,
      column.key === "unit"
        ? "pc"
        : column.key === "quantity" && index === 0
          ? "1"
          : "",
    ]),
  ),
});

const initialRows = (columns: PrintingColumn[]) =>
  Array.from({ length: 5 }, (_, index) => blankRow(columns, index));

const normalizeRows = (input: unknown, columns: PrintingColumn[]) => {
  const parsed = Array.isArray(input)
    ? input.map((item) => {
        const raw = asRecord(item);
        const rawValues = asRecord(raw.values ?? raw);
        const values: Record<string, string> = {};
        for (const [key, itemValue] of Object.entries(rawValues)) {
          values[key] = value(itemValue);
        }
        for (const column of columns) {
          if (!(column.key in values)) {
            values[column.key] = column.key === "unit" ? "pc" : "";
          }
        }
        return { id: rowId(), values };
      })
    : [];
  return parsed.length ? parsed : initialRows(columns);
};

const newForm = (schema: PrintingSchema): FormDraft => ({
  requestId: null,
  jobOrderNo: null,
  status: "draft",
  reviewNote: null,
  clientEntry: "lead",
  leadId: null,
  columns: schema.columns,
  unitOptions: schema.unit_options,
  clientName: "",
  companyName: "",
  contactNumber: "",
  deliveryAddress: "",
  notes: "",
  rows: initialRows(schema.columns),
});

const formFromRequest = (request: RequestRow, schema: PrintingSchema): FormDraft => {
  const columns = columnsFromSnapshot(request.form_schema_snapshot, schema.columns);
  return {
    requestId: request.id,
    jobOrderNo: request.job_order_no,
    status: request.status,
    reviewNote: request.review_note,
    clientEntry: request.client_entry === "manual" ? "manual" : "lead",
    leadId: value(request.lead_id) || null,
    columns,
    unitOptions: schema.unit_options,
    clientName: value(request.client_name),
    companyName: value(request.company_name),
    contactNumber: value(request.contact_number),
    deliveryAddress: value(request.delivery_address),
    notes: value(request.notes),
    rows: normalizeRows(request.product_rows, columns),
  };
};

const statusLabel = (status: unknown) =>
  value(status, "draft")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

export const formatDateTime = (input: unknown) => {
  const raw = value(input);
  if (!raw) return "—";
  const date = new Date(raw);
  return Number.isNaN(date.getTime())
    ? raw
    : new Intl.DateTimeFormat("en-PH", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
};

const formatFileSize = (input: unknown) => {
  const size = Number(input) || 0;
  if (size < 1024) return String(size) + " B";
  if (size < 1024 * 1024) return String(Math.round(size / 1024)) + " KB";
  return (size / (1024 * 1024)).toFixed(1) + " MB";
};

const attachmentExtension = (file: File) => {
  if (file.type === "application/pdf") return "pdf";
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
};

const meaningfulRows = (rows: ProductRow[], columns: PrintingColumn[]) =>
  rows
    .map((row) => {
      const values = Object.fromEntries(
        Object.entries(row.values).map(([key, item]) => [key, item.trim()]),
      );
      const hasNonDefaultValue = Object.entries(values).some(
        ([key, item]) =>
          Boolean(item) &&
          !(
            (key === "quantity" && item === "1") ||
            (key === "unit" && item === "pc")
          ),
      );
      const requiredFieldsComplete = columns
        .filter((column) => column.is_required)
        .every((column) => Boolean(values[column.key]));
      return hasNonDefaultValue || requiredFieldsComplete ? { values } : null;
    })
    .filter((row): row is { values: Record<string, string> } => Boolean(row));

export function StageBadge({ request }: { request: RequestRow }) {
  const stage = printingStage(request);
  return <Badge variant={stage.tone}>{stage.label}</Badge>;
}

/** A waiting or declined revision request. The record itself stays approved. */
export function RevisionNotice({ revision }: { revision: PrintingRevision | null }) {
  if (!revision) return null;
  const pending = revision.status === "pending";
  return (
    <div className="rounded-[var(--radius-control)] border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-warning-text)] [overflow-wrap:anywhere]">
      <strong>{pending ? "Revision requested, waiting for the GM:" : "Revision declined by the GM:"}</strong>{" "}
      {pending ? revision.note : revision.decision_note}
    </div>
  );
}

const jobOrderRevision = (request: RequestRow) =>
  request.status === "approved"
    ? shownRevision(request.printing_revision_requests, "job_order", request.reviewed_at)
    : null;

export const peso = (input: unknown) =>
  "₱" +
  (Number(input) || 0).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export const openPrintingPdf = (
  requestId: string,
  document: "price" | "breakdown",
) =>
  window.open(
    "/api/printing-job-order-pdf?requestId=" +
      encodeURIComponent(requestId) +
      "&document=" +
      document,
    "_blank",
    "noopener,noreferrer",
  );

export async function openPrintingAttachment(
  client: ReturnType<typeof createClient>,
  attachment: AttachmentRow,
  notice: (message: string) => void,
) {
  const { data, error } = await client.storage
    .from(ATTACHMENT_BUCKET)
    .createSignedUrl(attachment.storage_path, 5 * 60);
  if (error || !data?.signedUrl) {
    notice(error?.message ?? "The attachment could not be opened.");
    return;
  }
  window.open(data.signedUrl, "_blank", "noopener,noreferrer");
}

export function FieldLabel({
  label,
  required = false,
  children,
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="block text-[12px] font-medium text-[var(--color-text-primary)]">
      {label}
      {required ? (
        <span className="ml-1 text-[var(--color-danger-text)]">*</span>
      ) : null}
      {children}
    </label>
  );
}

export function ModalShell({
  title,
  description,
  close,
  children,
  footer,
  wide = false,
}: {
  title: string;
  description?: string;
  close: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-[var(--color-overlay)] px-3 py-2 sm:px-5 sm:py-4">
      <section
        className={
          "flex max-h-[calc(100dvh-1rem)] w-full " +
          (wide ? "max-w-5xl" : "max-w-3xl") +
          " flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] shadow-xl sm:max-h-[calc(100dvh-2rem)]"
        }
        role="dialog"
        aria-modal="true"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--color-border)] px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              {title}
            </h2>
            {description ? (
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                {description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={close}
            className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-accent)]"
            aria-label={"Close " + title}
          >
            <X size={18} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">{children}</div>
        {footer ? (
          <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-4 py-3 sm:px-5">
            {footer}
          </footer>
        ) : null}
      </section>
    </div>
  );
}

export function PrintingNoteDialog({
  title,
  description,
  label,
  confirmLabel,
  saving,
  onClose,
  onSubmit,
}: {
  title: string;
  description: string;
  label: string;
  confirmLabel: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  return (
    <ModalShell
      title={title}
      description={description}
      close={() => {
        if (!saving) onClose();
      }}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            <X size={14} className="button-icon" aria-hidden="true" />
            Close
          </Button>
          <Button
            type="button"
            onClick={() => onSubmit(note.trim())}
            disabled={saving || !note.trim()}
          >
            {saving ? <LoaderCircle className="animate-spin" /> : <Check />}
            {confirmLabel}
          </Button>
        </>
      }
    >
      <FieldLabel label={label} required>
        <textarea
          className="input mt-1 min-h-24 resize-y"
          value={note}
          maxLength={2000}
          onChange={(event) => setNote(event.target.value)}
          disabled={saving}
          autoFocus
        />
      </FieldLabel>
    </ModalShell>
  );
}

export type PrintingFinal = {
  subtotal: number;
  vat_rate: number;
  vat_amount: number;
  total: number;
  price_revision: number;
  approved_at: string | null;
  lines: {
    description: string;
    quantity: number;
    unit: string | null;
    remarks: string | null;
    final_unit_price: number;
    final_total: number;
  }[];
};

/** The approved price as everyone with access sees it: no markups. */
export function PrintingFinalPriceTable({ final }: { final: PrintingFinal }) {
  return (
    <div className="table-shell mt-3 overflow-x-auto">
      <table className="app-table w-full min-w-[560px] text-left text-[12px]">
        <thead>
          <tr>
            <th className="px-3 py-2.5">Description</th>
            <th className="px-3 py-2.5 text-right">Quantity</th>
            <th className="px-3 py-2.5 text-right">Unit price</th>
            <th className="px-3 py-2.5 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {final.lines.map((line, index) => (
            <tr key={index} className="border-b border-[var(--color-border)] text-[var(--color-text-secondary)]">
              <td className="px-3 py-2.5 text-[var(--color-text-primary)]"><LongText text={line.description || "—"} /></td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right">{line.quantity} {line.unit ?? ""}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{peso(line.final_unit_price)}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{peso(line.final_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="text-[var(--color-text-primary)]">
          <tr>
            <td colSpan={3} className="px-3 pt-2.5 text-right">Subtotal</td>
            <td className="whitespace-nowrap px-3 pt-2.5 text-right tabular-nums">{peso(final.subtotal)}</td>
          </tr>
          {final.vat_rate > 0 ? (
            <tr>
              <td colSpan={3} className="px-3 pt-1 text-right">VAT ({final.vat_rate}%)</td>
              <td className="whitespace-nowrap px-3 pt-1 text-right tabular-nums">{peso(final.vat_amount)}</td>
            </tr>
          ) : null}
          <tr className="font-semibold">
            <td colSpan={3} className="px-3 py-2.5 text-right">Total</td>
            <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{peso(final.total)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function PrintingPriceSection({ request }: { request: RequestRow }) {
  const client = useMemo(() => createClient(), []);
  const [final, setFinal] = useState<PrintingFinal | null>(null);
  const [error, setError] = useState("");
  const approved =
    request.status === "approved" && request.costing_status === "approved";
  useEffect(() => {
    if (!approved) return;
    let active = true;
    void client
      .rpc("get_printing_costing", { p_request_id: request.id })
      .then(({ data, error: loadError }) => {
        if (!active) return;
        if (loadError) setError(loadError.message);
        else setFinal((asRecord(data).final ?? null) as PrintingFinal | null);
      });
    return () => {
      active = false;
    };
  }, [approved, client, request.id]);
  if (request.status !== "approved") return null;
  return (
    <div className="border-t border-[var(--color-border)] pt-4">
      <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
        Final Price{request.price_revision ? " · Rev. " + request.price_revision : ""}
      </h3>
      {approved && final ? (
        <PrintingFinalPriceTable final={final} />
      ) : (
        <p className="mt-2 text-[12px] text-[var(--color-text-secondary)]">
          {error
            ? error
            : approved
              ? "Loading price..."
              : request.costing_status
                ? "The final price appears here after the General Manager approves it."
                : "This Job Order was approved before print costing was added."}
        </p>
      )}
    </div>
  );
}

export async function loadPrintingRequestMeta(
  client: ReturnType<typeof createClient>,
  requestId: string,
  notice: (message: string) => void,
) {
  const [attachmentsResult, eventsResult] = await Promise.all([
    client
      .from("printing_job_request_attachments")
      .select("*")
      .eq("request_id", requestId)
      .order("created_at", { ascending: true }),
    client
      .from("printing_job_request_events")
      .select("*")
      .eq("request_id", requestId)
      .order("created_at", { ascending: true }),
  ]);
  if (attachmentsResult.error) notice(attachmentsResult.error.message);
  if (eventsResult.error) notice(eventsResult.error.message);
  return {
    attachments: (attachmentsResult.data ?? []) as unknown as AttachmentRow[],
    events: (eventsResult.data ?? []) as unknown as EventRow[],
  };
}

export function PrintingWorkspace({
  organizationId,
  role,
  printingOperatorEnabled = false,
  profileName,
  notice,
}: {
  organizationId: string;
  role: string;
  printingOperatorEnabled?: boolean;
  profileName?: string | null;
  notice: (message: string) => void;
}) {
  const client = useMemo(() => createClient(), []);
  const isHpOperator = role === "hp_operator";
  const canReviewPrinting = isHpOperator || printingOperatorEnabled;
  const isGm = ["admin", "owner", "super_admin"].includes(role);
  // Reviewers and management see every Job Order. Of these, only the GM also creates them.
  const seesAll = canReviewPrinting || isGm;
  const canCreate = role === "admin" || !seesAll;
  const [userId, setUserId] = useState<string | null>(null);
  const [schema, setSchema] = useState<PrintingSchema>({
    version: 1,
    columns: [],
    unit_options: [],
  });
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [formDraft, setFormDraft] = useState<FormDraft | null>(null);
  const [formAttachments, setFormAttachments] = useState<AttachmentRow[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [detailsRequest, setDetailsRequest] = useState<RequestRow | null>(null);
  const [detailsAttachments, setDetailsAttachments] = useState<AttachmentRow[]>([]);
  const [detailsEvents, setDetailsEvents] = useState<EventRow[]>([]);
  const [reviewRequest, setReviewRequest] = useState<RequestRow | null>(null);
  const [reviewAttachments, setReviewAttachments] = useState<AttachmentRow[]>([]);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewSaving, setReviewSaving] = useState(false);
  const [tab, setTab] = useState<"orders" | "history">("orders");
  const [historyQuery, setHistoryQuery] = useState("");
  const [noteAction, setNoteAction] = useState<{
    kind: "ask" | "revision" | "cancel";
    request: RequestRow;
  } | null>(null);
  const [unitEditorRowId, setUnitEditorRowId] = useState<string | null>(null);
  const [newUnitLabel, setNewUnitLabel] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      const [schemaResult, requestResult, leadResult, sessionResult] = await Promise.all([
        // View-only accounts cannot read the form setup; saved requests carry their own columns.
        canCreate || canReviewPrinting
          ? client.rpc("get_printing_form_schema", {
              p_organization_id: organizationId,
            })
          : null,
        client
          .from("printing_job_requests")
          .select("*, printing_revision_requests(*)")
          .eq("organization_id", organizationId)
          .order("updated_at", { ascending: false }),
        loadAllRows((from, to) => client
          .from("leads")
          .select(
            "id,lead_no,client_name,contact_name,phone,email,project_name,address,status",
          )
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to)),
        client.auth.getSession(),
      ]);
      setUserId(sessionResult.data.session?.user.id ?? null);
      if (schemaResult?.error) {
        notice(schemaResult.error.message);
      } else if (schemaResult) {
        setSchema(normalizeSchema(schemaResult.data));
      }
      if (requestResult.error) {
        notice(requestResult.error.message);
      } else {
        setRequests((requestResult.data ?? []) as unknown as RequestRow[]);
      }
      if (leadResult.error) {
        notice(leadResult.error.message);
        setLeads([]);
      } else {
        setLeads((leadResult.data ?? []) as unknown as LeadRow[]);
      }
      if (!silent) setLoading(false);
    },
    [canCreate, canReviewPrinting, client, notice, organizationId],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const channel = client
      .channel("printing-workspace-" + organizationId)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "printing_job_requests",
          filter: "organization_id=eq." + organizationId,
        },
        () => void load(true),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "printing_form_columns",
          filter: "organization_id=eq." + organizationId,
        },
        () => void load(true),
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "printing_unit_options",
          filter: "organization_id=eq." + organizationId,
        },
        () => void load(true),
      )
      .subscribe();
    return () => {
      void client.removeChannel(channel);
    };
  }, [client, load, organizationId]);

  const leadOptions = useMemo<SearchableLeadOption[]>(
    () =>
      leads.map((lead) => ({
        value: lead.id,
        label: leadLabel(lead),
        searchText: [
          lead.lead_no,
          lead.client_name,
          lead.contact_name,
          lead.phone,
          lead.email,
          lead.project_name,
          lead.address,
        ]
          .filter(Boolean)
          .join(" "),
      })),
    [leads],
  );

  const selectLead = (leadId: string) => {
    const lead = leads.find((item) => item.id === leadId);
    setFormDraft((current) => {
      if (!current) return current;
      if (!lead) {
        return {
          ...current,
          leadId: null,
          clientName: "",
          companyName: "",
          contactNumber: "",
          deliveryAddress: "",
        };
      }
      return {
        ...current,
        leadId: lead.id,
        clientName: lead.contact_name?.trim() ?? "",
        companyName: lead.client_name?.trim() ?? "",
        contactNumber: lead.phone?.trim() ?? "",
        deliveryAddress: lead.address?.trim() ?? "",
      };
    });
  };

  // Switching between Leads and Manual entry starts the client details over.
  const chooseClientEntry = (clientEntry: ClientEntry) => {
    setFormDraft((current) =>
      current && current.clientEntry !== clientEntry
        ? {
            ...current,
            clientEntry,
            leadId: null,
            clientName: "",
            companyName: "",
            contactNumber: "",
            deliveryAddress: "",
          }
        : current,
    );
  };

  const loadRequestMeta = useCallback(
    (requestId: string) => loadPrintingRequestMeta(client, requestId, notice),
    [client, notice],
  );

  const openDetails = async (request: RequestRow) => {
    setDetailsRequest(request);
    const meta = await loadRequestMeta(request.id);
    setDetailsAttachments(meta.attachments);
    setDetailsEvents(meta.events);
  };

  const openReview = async (request: RequestRow) => {
    setReviewRequest(request);
    setReviewNote("");
    const meta = await loadRequestMeta(request.id);
    setReviewAttachments(meta.attachments);
  };

  const openNewForm = () => {
    if (!canCreate) {
      notice("Your account cannot create Job Orders.");
      return;
    }
    if (!schema.columns.length) {
      notice("The Product Specifications table is not ready yet.");
      return;
    }
    setPendingFiles([]);
    setFormAttachments([]);
    setFormDraft(newForm(schema));
  };

  const openEditForm = async (request: RequestRow) => {
    if (!["draft", "revision_requested"].includes(request.status)) return;
    setPendingFiles([]);
    setFormDraft(formFromRequest(request, schema));
    const meta = await loadRequestMeta(request.id);
    setFormAttachments(meta.attachments);
  };

  const closeForm = useCallback(() => {
    if (saving) return;
    setFormDraft(null);
    setFormAttachments([]);
    setPendingFiles([]);
    setUnitEditorRowId(null);
  }, [saving]);

  useEffect(() => {
    if (!formDraft && !detailsRequest && !reviewRequest && !noteAction) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || saving || reviewSaving) return;
      if (noteAction) {
        setNoteAction(null);
      } else if (reviewRequest) {
        setReviewRequest(null);
        setReviewAttachments([]);
        setReviewNote("");
      } else if (detailsRequest) {
        setDetailsRequest(null);
      } else {
        closeForm();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    detailsRequest,
    formDraft,
    noteAction,
    reviewRequest,
    saving,
    reviewSaving,
    closeForm,
  ]);

  const chooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const validFiles: File[] = [];
    for (const file of files) {
      if (!allowedAttachmentTypes.has(file.type)) {
        notice("Attach only PDF, JPG, JPEG, PNG, or WebP files.");
        continue;
      }
      if (file.size < 1 || file.size > MAX_ATTACHMENT_SIZE) {
        notice("Each attachment must be 10 MB or smaller.");
        continue;
      }
      validFiles.push(file);
    }
    if (validFiles.length) {
      setPendingFiles((current) => [...current, ...validFiles]);
    }
  };

  const removeExistingAttachment = async (attachment: AttachmentRow) => {
    if (saving) return;
    setSaving(true);
    const { error } = await client.rpc("delete_printing_job_attachment", {
      p_attachment_id: attachment.id,
    });
    setSaving(false);
    if (error) {
      notice(error.message);
      return;
    }
    setFormAttachments((current) =>
      current.filter((item) => item.id !== attachment.id),
    );
    notice("Attachment removed.");
  };

  const saveForm = async () => {
    if (!formDraft) throw new Error("The form is no longer open.");
    const { data, error } = await client.rpc(
      "save_printing_job_request_with_lead",
      {
        p_organization_id: organizationId,
        p_request_id: formDraft.requestId,
        p_lead_id: formDraft.leadId,
        p_client_name: formDraft.clientName.trim() || null,
        p_company_name: formDraft.companyName.trim() || null,
        p_contact_number: formDraft.contactNumber.trim() || null,
        p_delivery_address: formDraft.deliveryAddress.trim() || null,
        p_product_rows: meaningfulRows(formDraft.rows, formDraft.columns),
        p_notes: formDraft.notes.trim() || null,
        p_client_entry: formDraft.clientEntry,
      },
    );
    if (error) throw new Error(error.message);
    const payload = asRecord(data);
    const requestId = value(payload.id);
    if (!requestId) throw new Error("The Job Order could not be saved.");

    for (const file of pendingFiles) {
      const storagePath =
        organizationId + "/" + requestId + "/" + rowId() + "." + attachmentExtension(file);
      const uploadResult = await client.storage
        .from(ATTACHMENT_BUCKET)
        .upload(storagePath, file, {
          contentType: file.type,
          upsert: false,
        });
      if (uploadResult.error) throw new Error(uploadResult.error.message);
      const registerResult = await client.rpc(
        "register_printing_job_attachment",
        {
          p_organization_id: organizationId,
          p_request_id: requestId,
          p_storage_path: storagePath,
          p_file_name: file.name,
          p_mime_type: file.type,
          p_file_size: file.size,
        },
      );
      if (registerResult.error) {
        await client.storage.from(ATTACHMENT_BUCKET).remove([storagePath]);
        throw new Error(registerResult.error.message);
      }
      setPendingFiles((current) => current.filter((item) => item !== file));
    }
    setPendingFiles([]);
    const meta = await loadRequestMeta(requestId);
    setFormAttachments(meta.attachments);
    setFormDraft((current) =>
      current
        ? {
            ...current,
            requestId,
            jobOrderNo: value(payload.job_order_no) || current.jobOrderNo,
            status: value(payload.status, current.status) as RequestStatus,
          }
        : current,
    );
    return requestId;
  };

  const validateForm = () => {
    if (!formDraft) return "The form is no longer open.";
    if (formDraft.clientEntry === "manual") {
      if (!formDraft.clientName.trim()) return "Enter the Client Name.";
      if (!formDraft.companyName.trim()) return "Enter the Company Name.";
      if (!formDraft.contactNumber.trim()) return "Enter the Contact Number.";
    } else {
      if (!formDraft.leadId) return "Select a Client / Company from Leads.";
      if (!formDraft.clientName.trim()) {
        return "The selected Lead is missing a Client Name. Update the Lead record first.";
      }
      if (!formDraft.companyName.trim()) {
        return "The selected Lead is missing a Company Name. Update the Lead record first.";
      }
      if (!formDraft.contactNumber.trim()) {
        return "The selected Lead is missing a Contact Number. Update the Lead record first.";
      }
    }
    const rows = meaningfulRows(formDraft.rows, formDraft.columns);
    if (!rows.length) return "Complete at least one Product Specifications row.";
    for (const row of rows) {
      for (const column of formDraft.columns) {
        const item = value(row.values[column.key]).trim();
        if (column.is_required && !item) {
          return "Complete the " + column.label + " field in every product row.";
        }
        if (
          item &&
          column.field_type === "number" &&
          !/^[0-9]+([.][0-9]+)?$/.test(item)
        ) {
          return column.label + " must be a positive number.";
        }
        if (
          item &&
          column.field_type === "dropdown" &&
          column.key !== "unit" &&
          !column.options.includes(item)
        ) {
          return "Choose a valid " + column.label + " option.";
        }
        if (
          item &&
          column.field_type === "dropdown" &&
          column.key === "unit" &&
          !formDraft.unitOptions.some((option) => option.key === item)
        ) {
          return "Choose a valid Unit option.";
        }
      }
      if (row.values.quantity && Number(row.values.quantity) <= 0) {
        return "Quantity must be greater than zero.";
      }
    }
    return null;
  };

  const submitForm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validationError = validateForm();
    if (validationError) {
      notice(validationError);
      return;
    }
    setSaving(true);
    try {
      const requestId = await saveForm();
      const { data, error } = await client.rpc("submit_printing_job_request", {
        p_request_id: requestId,
      });
      if (error) throw new Error(error.message);
      const submitted = asRecord(data);
      notice(
        value(submitted.job_order_no, "Job Order") +
          (submitted.status === "approved"
            ? " approved and sent for costing."
            : " submitted to the HP Operator."),
      );
      closeForm();
      await load();
    } catch (error) {
      notice(
        error instanceof Error
          ? error.message
          : "The Job Order could not be submitted.",
      );
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async () => {
    if (!formDraft) return;
    setSaving(true);
    try {
      await saveForm();
      notice("Draft saved.");
      await load();
    } catch (error) {
      notice(
        error instanceof Error ? error.message : "The draft could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  };

  const cancelDraft = async (request: RequestRow) => {
    if (request.status !== "draft") return;
    setSaving(true);
    const { error } = await client.rpc("cancel_printing_job_draft", {
      p_request_id: request.id,
    });
    setSaving(false);
    if (error) {
      notice(error.message);
      return;
    }
    notice("Draft cancelled.");
    await load();
  };

  const takeBack = async (request: RequestRow) => {
    setSaving(true);
    const { data, error } = await client.rpc("take_back_printing_job_request", {
      p_request_id: request.id,
    });
    setSaving(false);
    if (error) {
      notice(error.message);
    } else {
      notice(
        data === "draft"
          ? "Job Order returned to Draft. Edit it, then submit it again."
          : "Job Order returned to you. Edit it, then submit it again.",
      );
    }
    await load(true);
  };

  const withdrawRevision = async (revision: PrintingRevision) => {
    setSaving(true);
    const { error } = await client.rpc("withdraw_printing_revision", {
      p_revision_id: revision.id,
    });
    setSaving(false);
    notice(error ? error.message : "Revision request withdrawn. The Job Order stays approved.");
    await load(true);
  };

  const review = async (decision: "approved" | "revision_requested") => {
    if (!reviewRequest) return;
    if (decision === "revision_requested" && !reviewNote.trim()) {
      notice("Add a revision note before sending the request back.");
      return;
    }
    setReviewSaving(true);
    const { error } = await client.rpc("review_printing_job_request", {
      p_request_id: reviewRequest.id,
      p_decision: decision,
      p_note: reviewNote.trim() || null,
    });
    setReviewSaving(false);
    if (error) {
      notice(error.message);
      return;
    }
    setReviewRequest(null);
    setReviewAttachments([]);
    setReviewNote("");
    notice(
      decision === "approved"
        ? "Job Order approved and sent for costing."
        : "Revision request sent to the requestor.",
    );
    await load();
  };

  const submitNoteAction = async (note: string) => {
    if (!noteAction || !note) return;
    setSaving(true);
    const { error } =
      noteAction.kind === "cancel"
        ? await client.rpc("cancel_printing_job_request", {
            p_request_id: noteAction.request.id,
            p_reason: note,
          })
        : noteAction.kind === "ask"
          ? await client.rpc("ask_printing_revision", {
              p_request_id: noteAction.request.id,
              p_kind: "job_order",
              p_note: note,
            })
          : await client.rpc("request_printing_job_revision", {
              p_request_id: noteAction.request.id,
              p_note: note,
            });
    setSaving(false);
    if (error) {
      notice(error.message);
      return;
    }
    notice(
      noteAction.kind === "cancel"
        ? "Job Order cancelled."
        : noteAction.kind === "ask"
          ? "Revision request sent to the General Manager. The Job Order stays approved until it is accepted."
          : noteAction.request.requested_by === userId
            ? "Job Order reopened. Edit it, then submit it again."
            : "Revision request sent to the requestor.",
    );
    setNoteAction(null);
    await load(true);
  };

  const openAttachment = (attachment: AttachmentRow) =>
    openPrintingAttachment(client, attachment, notice);

  const openPdf = (request: RequestRow) => {
    if (request.status !== "approved") return;
    window.open(
      "/api/printing-job-order-pdf?requestId=" + encodeURIComponent(request.id),
      "_blank",
      "noopener,noreferrer",
    );
  };

  const addUnit = async (row: ProductRow) => {
    const label = newUnitLabel.trim();
    if (!formDraft || !label) {
      notice("Enter a Unit name.");
      return;
    }
    setSaving(true);
    const { data, error } = await client.rpc("create_printing_unit_option", {
      p_organization_id: organizationId,
      p_label: label,
    });
    setSaving(false);
    if (error) {
      notice(error.message);
      return;
    }
    const optionRecord = asRecord(data);
    const option: UnitOption = {
      key: value(optionRecord.key),
      label: value(optionRecord.label, label),
      is_system: optionRecord.is_system === true,
    };
    setSchema((current) => ({
      ...current,
      unit_options: [
        ...current.unit_options.filter((item) => item.key !== option.key),
        option,
      ],
    }));
    setFormDraft((current) =>
      current
        ? {
            ...current,
            unitOptions: [
              ...current.unitOptions.filter((item) => item.key !== option.key),
              option,
            ],
            rows: current.rows.map((item) =>
              item.id === row.id
                ? { ...item, values: { ...item.values, unit: option.key } }
                : item,
            ),
          }
        : current,
    );
    setNewUnitLabel("");
    setUnitEditorRowId(null);
    notice('Unit "' + option.label + '" is now available to all Printing users.');
  };

  const sortedRequests = useMemo(
    () =>
      [...requests].sort((left, right) => {
        if (canReviewPrinting) {
          const leftPending = left.status === "pending_review" ? 0 : 1;
          const rightPending = right.status === "pending_review" ? 0 : 1;
          if (leftPending !== rightPending) return leftPending - rightPending;
        }
        return value(right.updated_at).localeCompare(value(left.updated_at));
      }),
    [canReviewPrinting, requests],
  );

  const pendingCount = requests.filter(
    (request) => request.status === "pending_review",
  ).length;

  // Approved orders only, newest approval first.
  const historyRequests = useMemo(() => {
    const query = historyQuery.trim().toLowerCase();
    return requests
      .filter(
        (request) =>
          request.status === "approved" &&
          (!query ||
            [request.receipt_no, request.job_order_no, request.client_name, request.company_name]
              .some((field) => value(field).toLowerCase().includes(query))),
      )
      .sort((left, right) => value(right.reviewed_at).localeCompare(value(left.reviewed_at)));
  }, [historyQuery, requests]);

  const requestorCanEdit =
    canCreate &&
    Boolean(formDraft) &&
    ["draft", "revision_requested"].includes(formDraft?.status ?? "");

  const updateRowValue = (
    rowIdValue: string,
    key: string,
    nextValue: string,
  ) => {
    setFormDraft((current) =>
      current
        ? {
            ...current,
            rows: current.rows.map((row) =>
              row.id === rowIdValue
                ? { ...row, values: { ...row.values, [key]: nextValue } }
                : row,
            ),
          }
        : current,
    );
  };

  const addRow = () => {
    setFormDraft((current) =>
      current
        ? {
            ...current,
            rows: [...current.rows, blankRow(current.columns, current.rows.length)],
          }
        : current,
    );
  };

  const removeRow = (id: string) => {
    setFormDraft((current) =>
      current && current.rows.length > 1
        ? { ...current, rows: current.rows.filter((row) => row.id !== id) }
        : current,
    );
  };

  return (
    <div className="space-y-5">
      {formDraft ? (
        <JobOrderForm
          draft={formDraft}
          requestorCanEdit={requestorCanEdit}
          skipsReview={role === "admin"}
          leadOptions={leadOptions}
          saving={saving}
          formAttachments={formAttachments}
          pendingFiles={pendingFiles}
          unitEditorRowId={unitEditorRowId}
          newUnitLabel={newUnitLabel}
          fileInputRef={fileInputRef}
          onClose={closeForm}
          onLeadChange={selectLead}
          onClientEntryChange={chooseClientEntry}
          onSubmit={submitForm}
          onSaveDraft={() => void saveDraft()}
          onSetDraft={setFormDraft}
          onUpdateRow={updateRowValue}
          onAddRow={addRow}
          onRemoveRow={removeRow}
          onChooseFiles={chooseFiles}
          onSetPendingFiles={setPendingFiles}
          onOpenAttachment={(attachment) => void openAttachment(attachment)}
          onRemoveAttachment={(attachment) => void removeExistingAttachment(attachment)}
          onSetUnitEditorRowId={setUnitEditorRowId}
          onSetNewUnitLabel={setNewUnitLabel}
          onAddUnit={(row) => void addUnit(row)}
        />
      ) : null}

      {detailsRequest ? (
        <RequestDetails
          request={detailsRequest}
          profileName={profileName}
          columns={schema.columns}
          attachments={detailsAttachments}
          events={detailsEvents}
          onClose={() => setDetailsRequest(null)}
          onOpenAttachment={(attachment) => void openAttachment(attachment)}
          onOpenPdf={openPdf}
        />
      ) : null}

      {noteAction ? (
        <PrintingNoteDialog
          title={
            (noteAction.kind === "cancel" ? "Cancel " : "Request revision for ") +
            (noteAction.request.job_order_no ?? "Job Order")
          }
          description={
            noteAction.kind === "cancel"
              ? "This stops the Job Order. It cannot be reopened."
              : noteAction.kind === "ask"
                ? "The General Manager decides. Until then the Job Order stays approved and printing can continue. If accepted, you edit it and it goes through review, costing, and approval again."
                : "The requestor edits it, then it goes through HP review, costing, and GM approval again. The current price and PDFs are hidden until then."
          }
          label={noteAction.kind === "revision" ? "Revision note" : "Reason"}
          confirmLabel={
            noteAction.kind === "cancel" ? "Cancel Job Order" : "Request revision"
          }
          saving={saving}
          onClose={() => setNoteAction(null)}
          onSubmit={(note) => void submitNoteAction(note)}
        />
      ) : null}

      {reviewRequest ? (
        <ReviewDialog
          request={reviewRequest}
          columns={schema.columns}
          attachments={
            reviewAttachments
          }
          note={reviewNote}
          saving={reviewSaving}
          onNoteChange={setReviewNote}
          onClose={() => {
            setReviewRequest(null);
            setReviewAttachments([]);
            setReviewNote("");
          }}
          onReview={(decision) => void review(decision)}
          onOpenAttachment={(attachment) => void openAttachment(attachment)}
        />
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">
                {seesAll
                  ? "Printing Job Order queue"
                  : "My Printing Job Orders"}
              </h2>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                {canReviewPrinting
                  ? "Review submitted Job Orders, approve them, or send them back with a revision note."
                  : isGm
                    ? "View every Job Order. After approval you can request a revision, or cancel before the final price is approved."
                    : "Create Job Orders and track their review status here."}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {canCreate ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={openNewForm}
                  disabled={loading || !schema.columns.length}
                >
                  <Plus />
                  New Job Order
                </Button>
              ) : null}
              <span className="text-[12px] text-[var(--color-text-tertiary)]">
                {canReviewPrinting && pendingCount
                  ? String(pendingCount) + " pending review"
                  : String(requests.length) +
                    " request" +
                    (requests.length === 1 ? "" : "s")}
              </span>
            </div>
          </div>
        </CardHeader>
        <CardContent className="border-t border-[var(--color-border)] p-0">
          <div className="app-tabs border-b border-[var(--color-border)] px-4 pt-2">
            <button type="button" onClick={() => setTab("orders")} aria-current={tab === "orders" ? "page" : undefined} className="app-tab">Job Orders</button>
            <button type="button" onClick={() => setTab("history")} aria-current={tab === "history" ? "page" : undefined} className="app-tab">History</button>
          </div>
          {loading ? (
            <LoadingState variant="section" label="Loading Printing..." />
          ) : tab === "history" ? (
            <>
              <div className="border-b border-[var(--color-border)] p-3">
                <label className="relative block max-w-sm">
                  <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]" aria-hidden="true" />
                  <input
                    type="search"
                    value={historyQuery}
                    onChange={(event) => setHistoryQuery(event.target.value)}
                    className="search-input w-full rounded-lg border border-[#d9e0e9] py-2 pl-9 pr-3 text-[12px] outline-none focus:border-[#c43b43]"
                    placeholder="Search receipt, Job Order, client, or company"
                    aria-label="Search receipt, Job Order, client, or company"
                  />
                </label>
              </div>
              {historyRequests.length ? (
                <div className="table-shell overflow-x-auto">
                  <table className="app-table w-full min-w-[640px] text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--color-border)] text-[11px] uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]">
                        <th className="px-4 py-3">Receipt No.</th>
                        <th className="px-4 py-3">Approved</th>
                        <th className="px-4 py-3">Job Order</th>
                        <th className="px-4 py-3">Client / Company</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historyRequests.map((request) => (
                        <tr key={request.id} className="group border-b border-[var(--color-border)] last:border-0 align-top">
                          <td className="whitespace-nowrap px-4 py-3 font-medium text-[var(--color-text-primary)]">{request.receipt_no ?? "—"}</td>
                          <td className="whitespace-nowrap px-4 py-3 text-[var(--color-text-secondary)]">{formatDateTime(request.reviewed_at)}</td>
                          <td className="whitespace-nowrap px-4 py-3 text-[var(--color-text-primary)]">{request.job_order_no ?? "—"}</td>
                          <td className="px-4 py-3 [overflow-wrap:anywhere]">
                            <div className="min-w-[160px] font-medium text-[var(--color-text-primary)]">{request.client_name ?? "—"}</div>
                            <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">{request.company_name ?? "—"}</div>
                          </td>
                          <td className="px-4 py-3"><TableActions>
                            <div className="flex justify-end gap-1">
                              <ActionIcon label="Job Order PDF" confirm={false} onClick={() => openPdf(request)}><FileText size={15} aria-hidden="true" /></ActionIcon>
                              {request.costing_status === "approved" ? (
                                <ActionIcon label="Print Costing PDF" confirm={false} onClick={() => openPrintingPdf(request.id, "price")}><ReceiptText size={15} aria-hidden="true" /></ActionIcon>
                              ) : null}
                            </div>
                          </TableActions></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="px-4 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">
                  {historyQuery.trim() ? "No matching orders." : "No approved Job Orders yet."}
                </div>
              )}
            </>
          ) : sortedRequests.length ? (
            <div className="table-shell overflow-x-auto">
              <table className="app-table w-full min-w-[960px] text-left text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--color-border)] text-[11px] uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]">
                    <th className="px-4 py-3">Job Order</th>
                    {seesAll ? <th className="px-4 py-3">Requester</th> : null}
                    <th className="px-4 py-3">Client / Company</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Updated</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRequests.map((request) => {
                    const editable =
                      canCreate &&
                      request.requested_by === userId &&
                      ["draft", "revision_requested"].includes(request.status);
                    const isRequestor = canCreate && request.requested_by === userId;
                    const revision = jobOrderRevision(request);
                    return (
                      <tr
                        key={request.id}
                        className="group border-b border-[var(--color-border)] last:border-0 align-top"
                      >
                        <td className="px-4 py-3">
                          <div className="font-medium text-[var(--color-text-primary)]">
                            {request.job_order_no ?? "Draft"}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--color-text-tertiary)]">
                            {formatDateTime(request.submitted_at ?? request.created_at)}
                          </div>
                        </td>
                        {seesAll ? (
                          <td className="px-4 py-3 font-medium text-[var(--color-text-primary)]">
                            {request.requester_name ?? "—"}
                          </td>
                        ) : null}
                        <td className="px-4 py-3 [overflow-wrap:anywhere]">
                          <div className="min-w-[160px] font-medium text-[var(--color-text-primary)]">
                            {request.client_name ?? "—"}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">
                            {request.company_name ?? "—"}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StageBadge request={request} />
                          {revision ? (
                            <p className="mt-1 max-w-[220px] [overflow-wrap:anywhere] text-[11px] text-[var(--color-warning-text)]">
                              {revision.status === "pending"
                                ? "Revision requested, waiting for the GM: " + revision.note
                                : "Revision declined by the GM: " + (revision.decision_note ?? "")}
                            </p>
                          ) : null}
                          {request.cancel_reason ? (
                            <p className="mt-1 max-w-[220px] [overflow-wrap:anywhere] text-[11px] text-[var(--color-text-secondary)]">
                              {request.cancel_reason}
                            </p>
                          ) : request.review_note ? (
                            <p className="mt-1 max-w-[220px] [overflow-wrap:anywhere] text-[11px] text-[var(--color-warning-text)]">
                              {request.review_note}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-[var(--color-text-secondary)]">
                          {formatDateTime(request.updated_at)}
                        </td>
                        <td className="px-4 py-3">
                          <TableActions>
                          <div className="flex justify-end gap-1">
                            <ActionIcon label="View" confirm={false} onClick={() => void openDetails(request)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                            {editable ? (
                              <ActionIcon label="Edit Job Order" confirm={false} onClick={() => void openEditForm(request)}><Pencil size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {editable && request.status === "draft" ? (
                              <ActionIcon label="Cancel draft" confirm={false} disabled={saving} onClick={() => void cancelDraft(request)}><XCircle size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {canReviewPrinting && request.status === "pending_review" ? (
                              <Button type="button" size="xs" variant="outline" onClick={() => void openReview(request)}>Review</Button>
                            ) : null}
                            {isRequestor && request.status === "pending_review" ? (
                              <ActionIcon label="Take back Job Order" tone="amber" disabled={saving} confirmationDescription="Take back this Job Order to edit it? It leaves the review list until you submit it again." onClick={() => void takeBack(request)}><Undo2 size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {isRequestor && !seesAll && request.status === "approved" && revision?.status !== "pending" ? (
                              <ActionIcon label="Request revision" confirm={false} onClick={() => setNoteAction({ kind: "ask", request })}><RotateCcw size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {revision?.status === "pending" && revision.requested_by === userId ? (
                              <ActionIcon label="Withdraw revision request" disabled={saving} confirmationDescription="Withdraw this revision request? The Job Order stays approved as it is." onClick={() => void withdrawRevision(revision)}><Undo2 size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {seesAll && request.status === "approved" ? (
                              <ActionIcon label="Request revision" confirm={false} onClick={() => setNoteAction({ kind: "revision", request })}><RotateCcw size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                            {isGm && canCancelRequest(request) ? (
                              <ActionIcon label="Cancel request" tone="red" confirm={false} onClick={() => setNoteAction({ kind: "cancel", request })}><XCircle size={15} aria-hidden="true" /></ActionIcon>
                            ) : null}
                          </div>
                        </TableActions></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="px-4 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">
              {seesAll
                ? "No Job Orders are waiting in the queue."
                : "You have not created a Printing Job Order yet."}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function JobOrderForm({
  draft,
  requestorCanEdit,
  skipsReview,
  leadOptions,
  saving,
  formAttachments,
  pendingFiles,
  unitEditorRowId,
  newUnitLabel,
  fileInputRef,
  onClose,
  onLeadChange,
  onClientEntryChange,
  onSubmit,
  onSaveDraft,
  onSetDraft,
  onUpdateRow,
  onAddRow,
  onRemoveRow,
  onChooseFiles,
  onSetPendingFiles,
  onOpenAttachment,
  onRemoveAttachment,
  onSetUnitEditorRowId,
  onSetNewUnitLabel,
  onAddUnit,
}: {
  draft: FormDraft;
  requestorCanEdit: boolean;
  /** The GM's own Job Order goes straight to costing. */
  skipsReview: boolean;
  leadOptions: SearchableLeadOption[];
  saving: boolean;
  formAttachments: AttachmentRow[];
  pendingFiles: File[];
  unitEditorRowId: string | null;
  newUnitLabel: string;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onLeadChange: (leadId: string) => void;
  onClientEntryChange: (clientEntry: ClientEntry) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onSaveDraft: () => void;
  onSetDraft: Dispatch<SetStateAction<FormDraft | null>>;
  onUpdateRow: (rowId: string, key: string, value: string) => void;
  onAddRow: () => void;
  onRemoveRow: (rowId: string) => void;
  onChooseFiles: (event: ChangeEvent<HTMLInputElement>) => void;
  onSetPendingFiles: Dispatch<SetStateAction<File[]>>;
  onOpenAttachment: (attachment: AttachmentRow) => void;
  onRemoveAttachment: (attachment: AttachmentRow) => void;
  onSetUnitEditorRowId: (rowId: string | null) => void;
  onSetNewUnitLabel: (label: string) => void;
  onAddUnit: (row: ProductRow) => void;
}) {
  const updateField = (key: keyof FormDraft, valueToSet: string) => {
    onSetDraft((current) =>
      current ? { ...current, [key]: valueToSet } : current,
    );
  };
  const isManual = draft.clientEntry === "manual";

  return (
    <ModalShell
      title={
        draft.requestId
          ? draft.status === "revision_requested"
            ? "Revise Job Order"
            : "Edit Job Order"
          : "New Printing Job Order"
      }
      description="Complete the request details, Product Specifications, notes, and any supporting attachments."
      close={onClose}
      wide
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}><X size={14} className="button-icon" aria-hidden="true" />
            Close
          </Button>
          <Button type="button" variant="outline" onClick={onSaveDraft} disabled={saving}>
            {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
            Save draft
          </Button>
          <Button type="submit" form="printing-job-order-form" disabled={saving || !requestorCanEdit}>
            {saving ? <LoaderCircle className="animate-spin" /> : <Send />}
            {skipsReview
              ? "Submit for costing"
              : draft.status === "revision_requested"
                ? "Resubmit for review"
                : "Submit to HP Operator"}
          </Button>
        </>
      }
    >
      <form
        id="printing-job-order-form"
        onSubmit={onSubmit}
        className="space-y-6"
      >
        <section>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]">
                Job Order No.
              </p>
              <p className="mt-1 text-[18px] font-semibold text-[var(--color-text-primary)]">
                {draft.jobOrderNo ?? "Assigned when saved"}
              </p>
            </div>
            {draft.requestId ? (
              <Badge variant={draft.status === "revision_requested" ? "warning" : "default"}>{statusLabel(draft.status)}</Badge>
            ) : (
              <Badge variant="muted">Draft</Badge>
            )}
          </div>
          {draft.status === "revision_requested" && draft.reviewNote ? (
            <div className="mt-4 rounded-[var(--radius-control)] border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-warning-text)]">
              <strong>Revision requested:</strong> {draft.reviewNote}
            </div>
          ) : null}
        </section>

        <section className="border-t border-[var(--color-border)] pt-5">
          <div className="mb-3">
            <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              Client Information
            </h3>
            <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
              {isManual
                ? "Type the client details. Delivery address is optional."
                : "Select a Lead to fill these details automatically. Delivery address is optional."}
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label="Client details source"
            className="mb-3 grid gap-2 sm:grid-cols-2"
          >
            {clientEntryOptions.map((option) => {
              const selected = draft.clientEntry === option.value;
              const disabled = saving || !requestorCanEdit;
              return (
                <label
                  key={option.value}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--color-accent)] ${
                    selected
                      ? "border-[var(--color-accent)] bg-[var(--color-accent-subtle)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)] hover:border-[var(--color-border-strong)]"
                  } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
                >
                  <input
                    type="radio"
                    name="printing-client-entry"
                    value={option.value}
                    checked={selected}
                    onChange={() => onClientEntryChange(option.value)}
                    disabled={disabled}
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`grid size-4 shrink-0 place-items-center rounded-full border ${selected ? "border-[var(--color-accent)] bg-[var(--color-accent)]" : "border-[var(--color-border-strong)]"}`}
                  >
                    {selected ? <span className="size-1.5 rounded-full bg-[var(--color-on-accent)]" /> : null}
                  </span>
                  <span className="text-[12px] font-semibold text-[var(--color-text-primary)]">
                    {option.label}
                  </span>
                </label>
              );
            })}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {!isManual ? (
              <div className="sm:col-span-2">
                <FieldLabel label="Client / Company from Leads" required>
                  <SearchableLeadSelect
                    options={leadOptions}
                    value={draft.leadId ?? ""}
                    onChange={onLeadChange}
                    placeholder="Select a lead"
                    searchPlaceholder="Search company, contact, project, or lead number"
                    noResultsLabel="No leads found."
                    clearLabel="Clear selected lead"
                    disabled={saving || !requestorCanEdit}
                    required
                    clearable
                    ariaLabel="Client / Company from Leads"
                    className="mt-1"
                  />
                </FieldLabel>
              </div>
            ) : null}
            <FieldLabel label="Client Name" required>
              <input
                className="input mt-1"
                value={draft.clientName}
                onChange={(event) => updateField("clientName", event.target.value)}
                readOnly={!isManual}
                aria-readonly={!isManual}
                required={isManual}
                maxLength={200}
                autoComplete="off"
                disabled={saving || !requestorCanEdit}
              />
            </FieldLabel>
            <FieldLabel label="Company Name" required>
              <input
                className="input mt-1"
                value={draft.companyName}
                onChange={(event) => updateField("companyName", event.target.value)}
                readOnly={!isManual}
                aria-readonly={!isManual}
                required={isManual}
                maxLength={200}
                autoComplete="off"
                disabled={saving || !requestorCanEdit}
              />
            </FieldLabel>
            <FieldLabel label="Contact Number" required>
              <input
                className="input mt-1"
                type="tel"
                value={draft.contactNumber}
                onChange={(event) => updateField("contactNumber", event.target.value)}
                readOnly={!isManual}
                aria-readonly={!isManual}
                required={isManual}
                maxLength={200}
                autoComplete="off"
                disabled={saving || !requestorCanEdit}
              />
            </FieldLabel>
            <FieldLabel label="Delivery Address">
              <input
                className="input mt-1"
                value={draft.deliveryAddress}
                onChange={(event) => updateField("deliveryAddress", event.target.value)}
                readOnly={!isManual}
                aria-readonly={!isManual}
                maxLength={500}
                autoComplete="off"
                disabled={saving || !requestorCanEdit}
              />
            </FieldLabel>
          </div>
        </section>

        <section className="border-t border-[var(--color-border)] pt-5">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Product Specifications
              </h3>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                Five rows are ready. Add more rows when the Job Order needs them.
              </p>
            </div>
            {requestorCanEdit ? (
              <Button type="button" variant="outline" size="sm" onClick={onAddRow} disabled={saving}>
                <Plus />
                Add row
              </Button>
            ) : null}
          </div>
          <div className="table-shell overflow-x-auto rounded-[var(--radius-control)] border border-[var(--color-border)]">
            <table className="app-table w-full min-w-[760px] text-left text-[12px]">
              <thead>
                <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[11px] uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]">
                  {draft.columns.map((column) => (
                    <th
                      key={column.key}
                      className="min-w-[150px] px-3 py-2.5 font-medium"
                    >
                      <span>{column.label}</span>
                      {column.is_required ? (
                        <span className="ml-1 text-[var(--color-danger-text)]">*</span>
                      ) : null}
                    </th>
                  ))}
                  {requestorCanEdit ? (
                    <th className="w-10 px-2 py-2.5">
                      <span className="sr-only">Row actions</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {draft.rows.map((row) => (
                  <tr
                    key={row.id}
                    className="group border-b border-[var(--color-border)] last:border-0"
                  >
                    {draft.columns.map((column) => {
                      const currentValue = row.values[column.key] ?? "";
                      if (column.key === "unit") {
                        return (
                          <td key={column.key} className="px-2 py-2 align-top">
                            <div className="flex items-start gap-1">
                              <select
                                className="input min-w-0 flex-1"
                                value={currentValue || "pc"}
                                onChange={(event) => {
                                  if (event.target.value === "__add_new_unit__") {
                                    onSetUnitEditorRowId(row.id);
                                  } else {
                                    onUpdateRow(
                                      row.id,
                                      column.key,
                                      event.target.value,
                                    );
                                  }
                                }}
                                disabled={saving || !requestorCanEdit}
                              >
                                {draft.unitOptions.map((option) => (
                                  <option key={option.key} value={option.key}>
                                    {option.label}
                                  </option>
                                ))}
                                {currentValue &&
                                !draft.unitOptions.some(
                                  (option) => option.key === currentValue,
                                ) ? (
                                  <option value={currentValue}>{currentValue}</option>
                                ) : null}
                                <option value="__add_new_unit__">
                                  Add new unit…
                                </option>
                              </select>
                              {requestorCanEdit ? (
                                <button
                                  type="button"
                                  className="mt-1 grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
                                  onClick={() => onSetUnitEditorRowId(row.id)}
                                  aria-label="Add a shared Unit option"
                                  title="Add a shared Unit option"
                                >
                                  <Plus size={14} />
                                </button>
                              ) : null}
                            </div>
                            {unitEditorRowId === row.id ? (
                              <div className="mt-2 flex gap-1">
                                <input
                                  className="input min-w-0 flex-1"
                                  value={newUnitLabel}
                                  onChange={(event) =>
                                    onSetNewUnitLabel(event.target.value)
                                  }
                                  placeholder="New unit"
                                  autoFocus
                                />
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  onClick={() => onAddUnit(row)}
                                  disabled={saving}
                                  aria-label="Save shared Unit"
                                >
                                  <Check />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  onClick={() => onSetUnitEditorRowId(null)}
                                  aria-label="Cancel new Unit"
                                >
                                  <X />
                                </Button>
                              </div>
                            ) : null}
                          </td>
                        );
                      }
                      if (column.field_type === "dropdown") {
                        return (
                          <td key={column.key} className="px-2 py-2 align-top">
                            <select
                              className="input"
                              value={currentValue}
                              onChange={(event) =>
                                onUpdateRow(
                                  row.id,
                                  column.key,
                                  event.target.value,
                                )
                              }
                              disabled={saving || !requestorCanEdit}
                            >
                              <option value="">Choose…</option>
                              {column.options.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                          </td>
                        );
                      }
                      return (
                        <td key={column.key} className="px-2 py-2 align-top">
                          <input
                            className="input"
                            type={column.field_type === "number" ? "number" : "text"}
                            min={column.field_type === "number" ? "0.01" : undefined}
                            step={column.field_type === "number" ? "0.01" : undefined}
                            value={currentValue}
                            onChange={(event) =>
                              onUpdateRow(
                                row.id,
                                column.key,
                                event.target.value,
                              )
                            }
                            disabled={saving || !requestorCanEdit}
                          />
                        </td>
                      );
                    })}
                    {requestorCanEdit ? (
                      <td className="px-1 py-2 align-top">
                        <TableActions>
                          <ActionIcon label="Remove product row" confirm={false} disabled={saving || draft.rows.length <= 1} onClick={() => onRemoveRow(row.id)}><X size={15} aria-hidden="true" /></ActionIcon>
                        </TableActions>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="border-t border-[var(--color-border)] pt-5">
          <FieldLabel label="Notes / Remarks">
            <textarea
              className="input mt-1 min-h-24 resize-y"
              value={draft.notes}
              onChange={(event) => updateField("notes", event.target.value)}
              disabled={saving || !requestorCanEdit}
              placeholder="Add printing instructions or other remarks."
            />
          </FieldLabel>
        </section>

        <section className="border-t border-[var(--color-border)] pt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                Attachments
              </h3>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                Add as many PDF or image files as needed. Each file can be up to 10 MB.
              </p>
            </div>
            {requestorCanEdit ? (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={onChooseFiles}
                  disabled={saving}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={saving}
                >
                  <Upload />
                  Add attachments
                </Button>
              </>
            ) : null}
          </div>
          {formAttachments.length || pendingFiles.length ? (
            <div className="mt-3 divide-y divide-[var(--color-border)] rounded-[var(--radius-control)] border border-[var(--color-border)]">
              {formAttachments.map((attachment) => (
                <div
                  key={attachment.id}
                  className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[12px]"
                >
                  <Paperclip size={14} className="text-[var(--color-text-tertiary)]" />
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left text-[var(--color-accent-text)] hover:underline"
                    onClick={() => onOpenAttachment(attachment)}
                  >
                    {attachment.file_name}
                  </button>
                  <span className="text-[11px] text-[var(--color-text-tertiary)]">
                    {formatFileSize(attachment.file_size)}
                  </span>
                  {requestorCanEdit ? (
                    <button
                      type="button"
                      className="grid size-7 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-danger-subtle)] hover:text-[var(--color-danger-text)]"
                      onClick={() => onRemoveAttachment(attachment)}
                      disabled={saving}
                      aria-label={"Remove " + attachment.file_name}
                    >
                      <X size={14} />
                    </button>
                  ) : null}
                </div>
              ))}
              {pendingFiles.map((file, index) => (
                <div
                  key={file.name + "-" + String(file.lastModified) + "-" + String(index)}
                  className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[12px]"
                >
                  <Paperclip size={14} className="text-[var(--color-text-tertiary)]" />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <span className="text-[11px] text-[var(--color-text-tertiary)]">
                    {formatFileSize(file.size)} · ready to upload
                  </span>
                  <button
                    type="button"
                    className="grid size-7 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]"
                    onClick={() =>
                      onSetPendingFiles((current) =>
                        current.filter((_, fileIndex) => fileIndex !== index),
                      )
                    }
                    disabled={saving}
                    aria-label={"Remove " + file.name}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-[var(--color-text-tertiary)]">
              No attachments added.
            </p>
          )}
        </section>
      </form>
    </ModalShell>
  );
}

// The General Manager can cancel after HP approval, until the final price is approved.
const canCancelRequest = (request: RequestRow) =>
  Boolean(request.receipt_no) &&
  (request.status === "approved"
    ? Boolean(request.costing_status) && request.costing_status !== "approved"
    : ["revision_requested", "pending_review"].includes(request.status));

export function RequestDetails({
  request,
  profileName,
  columns,
  attachments,
  events,
  onClose,
  onOpenAttachment,
  onOpenPdf,
}: {
  request: RequestRow;
  profileName?: string | null;
  columns: PrintingColumn[];
  attachments: AttachmentRow[];
  events: EventRow[];
  onClose: () => void;
  onOpenAttachment: (attachment: AttachmentRow) => void;
  onOpenPdf: (request: RequestRow) => void;
}) {
  return (
    <ModalShell
      title={(request.job_order_no ?? "Draft Job Order") + " details"}
      description={
        "Submitted by " + (request.requester_name ?? profileName ?? "requestor") + "."
      }
      close={onClose}
      wide
      footer={
        <div className="flex justify-end gap-2">
          {request.status === "approved" ? (
            <Button type="button" variant="outline" onClick={() => onOpenPdf(request)}>
              <FileText />
              Job Order PDF
            </Button>
          ) : null}
          {request.status === "approved" && request.costing_status === "approved" ? (
            <Button type="button" variant="outline" onClick={() => openPrintingPdf(request.id, "price")}>
              <ReceiptText />
              Print Costing PDF
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={onClose}><X size={14} className="button-icon" aria-hidden="true" />
            Close
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <span className="meta-label">Requester</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">
              {request.requester_name ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Client</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">
              {request.client_name ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Company</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">
              {request.company_name ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Status</span>
            <div className="mt-1">
              <StageBadge request={request} />
            </div>
          </div>
          {request.receipt_no ? (
            <div>
              <span className="meta-label">Receipt No.</span>
              <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">{request.receipt_no}</p>
            </div>
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="meta-label">Contact Number</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-secondary)]">
              {request.contact_number ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Delivery Address</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-secondary)]">
              {request.delivery_address ?? "—"}
            </p>
          </div>
        </div>
        {request.cancel_reason ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-text-secondary)]">
            <strong>Cancelled:</strong> {request.cancel_reason}
          </div>
        ) : null}
        <RevisionNotice revision={jobOrderRevision(request)} />
        {request.review_note ? (
          <div className="rounded-[var(--radius-control)] border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-warning-text)]">
            <strong>Review note:</strong> {request.review_note}
          </div>
        ) : null}
        <div className="border-t border-[var(--color-border)] pt-4">
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Product Specifications
          </h3>
          <ReadOnlyProducts request={request} fallbackColumns={columns} />
        </div>
        <PrintingPriceSection request={request} />
        <div className="border-t border-[var(--color-border)] pt-4">
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Notes / Remarks
          </h3>
          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-6 text-[var(--color-text-secondary)]">
            {request.notes ?? "No notes added."}
          </p>
        </div>
        <div className="border-t border-[var(--color-border)] pt-4">
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Attachments
          </h3>
          <AttachmentList
            attachments={attachments}
            onOpen={onOpenAttachment}
          />
        </div>
        <div className="border-t border-[var(--color-border)] pt-4">
          <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            History
          </h3>
          {events.length ? (
            <ol className="mt-2 space-y-2">
              {events.map((event) => (
                <li
                  key={event.id}
                  className="flex flex-wrap items-baseline justify-between gap-2 text-[12px]"
                >
                  <span className="text-[var(--color-text-primary)]">
                    {statusLabel(event.event_type)}
                  </span>
                  <span className="text-[11px] text-[var(--color-text-tertiary)]">
                    {formatDateTime(event.created_at)}
                  </span>
                  {event.note ? (
                    <p className="basis-full text-[var(--color-text-secondary)]">
                      {event.note}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-[12px] text-[var(--color-text-secondary)]">
              No history is available.
            </p>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

function ReviewDialog({
  request,
  columns,
  attachments,
  note,
  saving,
  onNoteChange,
  onClose,
  onReview,
  onOpenAttachment,
}: {
  request: RequestRow;
  columns: PrintingColumn[];
  attachments: AttachmentRow[];
  note: string;
  saving: boolean;
  onNoteChange: (note: string) => void;
  onClose: () => void;
  onReview: (decision: "approved" | "revision_requested") => void;
  onOpenAttachment: (attachment: AttachmentRow) => void;
}) {
  return (
    <ModalShell
      title={request.job_order_no ?? "Review Job Order"}
      description={
        "Review the request from " + (request.requester_name ?? "the requestor") + "."
      }
      close={onClose}
      wide
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}><X size={14} className="button-icon" aria-hidden="true" />
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => onReview("revision_requested")}
            disabled={saving}
          >
            {saving ? <LoaderCircle className="animate-spin" /> : <RotateCcw />}
            Request revision
          </Button>
          <Button
            type="button"
            variant="success"
            onClick={() => onReview("approved")}
            disabled={saving}
          >
            {saving ? <LoaderCircle className="animate-spin" /> : <Check />}
            Approve
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <ReadOnlyProducts request={request} fallbackColumns={columns} />
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="meta-label">Client</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">
              {request.client_name ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Company</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">
              {request.company_name ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Contact Number</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-secondary)]">
              {request.contact_number ?? "—"}
            </p>
          </div>
          <div>
            <span className="meta-label">Delivery Address</span>
            <p className="mt-1 text-[13px] text-[var(--color-text-secondary)]">
              {request.delivery_address ?? "—"}
            </p>
          </div>
        </div>
        <div>
          <span className="meta-label">Notes / Remarks</span>
          <p className="mt-1 whitespace-pre-wrap text-[13px] leading-6 text-[var(--color-text-secondary)]">
            {request.notes ?? "No notes added."}
          </p>
        </div>
        <div>
          <span className="meta-label">Attachments</span>
          <AttachmentList
            attachments={attachments}
            onOpen={onOpenAttachment}
          />
        </div>
        <FieldLabel label="Review note">
          <textarea
            className="input mt-1 min-h-24 resize-y"
            value={note}
            onChange={(event) => onNoteChange(event.target.value)}
            placeholder="Explain what needs to change when requesting a revision."
            disabled={saving}
          />
        </FieldLabel>
      </div>
    </ModalShell>
  );
}

export function AttachmentList({
  attachments,
  onOpen,
}: {
  attachments: AttachmentRow[];
  onOpen: (attachment: AttachmentRow) => void;
}) {
  if (!attachments.length) {
    return (
      <p className="mt-2 text-[12px] text-[var(--color-text-secondary)]">
        No attachments added.
      </p>
    );
  }
  return (
    <div className="mt-2 divide-y divide-[var(--color-border)] rounded-[var(--radius-control)] border border-[var(--color-border)]">
      {attachments.map((attachment) => (
        <div
          key={attachment.id}
          className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-[12px]"
        >
          <Paperclip size={14} className="text-[var(--color-text-tertiary)]" />
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-[var(--color-accent-text)] hover:underline"
            onClick={() => onOpen(attachment)}
          >
            {attachment.file_name}
          </button>
          <span className="text-[11px] text-[var(--color-text-tertiary)]">
            {formatFileSize(attachment.file_size)}
          </span>
        </div>
      ))}
    </div>
  );
}

export function ReadOnlyProducts({
  request,
  fallbackColumns,
}: {
  request: RequestRow;
  fallbackColumns: PrintingColumn[];
}) {
  const columns = columnsFromSnapshot(
    request.form_schema_snapshot,
    fallbackColumns,
  );
  const rows = normalizeRows(request.product_rows, columns).filter((row) =>
    Object.values(row.values).some((item) => item.trim()),
  );
  return rows.length ? (
    <div className="table-shell mt-3 overflow-x-auto">
      <table className="app-table w-full min-w-[680px] text-left text-[12px]">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} className="px-3 py-2.5">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className="border-b border-[var(--color-border)] last:border-0"
            >
              {columns.map((column) => (
                <td
                  key={column.key}
                  className="px-3 py-2.5 text-[var(--color-text-secondary)]"
                >
                  {row.values[column.key] || "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="mt-2 text-[12px] text-[var(--color-text-secondary)]">
      No product rows added.
    </p>
  );
}
