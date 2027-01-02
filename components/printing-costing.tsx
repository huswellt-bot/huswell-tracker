"use client";

import {
  Check,
  Eye,
  FileText,
  LoaderCircle,
  Plus,
  ReceiptText,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AttachmentList,
  ModalShell,
  PrintingFinalPriceTable,
  PrintingNoteDialog,
  ReadOnlyProducts,
  RequestDetails,
  RevisionNotice,
  StageBadge,
  asRecord,
  formatDateTime,
  loadPrintingRequestMeta,
  openPrintingAttachment,
  openPrintingPdf,
  peso,
  value,
  type AttachmentRow,
  type EventRow,
  type PrintingFinal,
  type RequestRow,
} from "@/components/printing-workspace";
import { LongText } from "@/components/ui/long-text";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { LoadingState } from "@/components/ui/loading-state";
import { SegmentedToggle, markupBasisOptions } from "@/components/ui/segmented-toggle";
import { ActionIcon, TableActions } from "@/components/ui/table-actions";
import { friendlyMessage } from "@/lib/friendly-message";
import {
  computePrintingCosting,
  costPattern,
  printingMarkupError,
  shownRevision,
  specificationsRepeatCosts,
  type PrintingMarkup,
  type PrintingMarkupType,
} from "@/lib/printing-costing";
import { createClient } from "@/lib/supabase/client";

type Notice = (message: string) => void;

const isGmRole = (role: string) => ["admin", "owner", "super_admin"].includes(role);
const headRow =
  "border-b border-[var(--color-border)] text-[11px] uppercase tracking-[0.04em] text-[var(--color-text-tertiary)]";
const bodyRow = "border-b border-[var(--color-border)] last:border-0 align-top";

export function usePrintingRequests(organizationId: string, notice: Notice, channel: string) {
  const client = useMemo(() => createClient(), []);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    const { data, error } = await client
      .from("printing_job_requests")
      .select("*, printing_revision_requests(*)")
      .eq("organization_id", organizationId)
      .order("updated_at", { ascending: false });
    if (error) notice(error.message);
    else setRequests((data ?? []) as unknown as RequestRow[]);
    setLoading(false);
  }, [client, notice, organizationId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void reload(), 0);
    const subscription = client
      .channel(channel + "-" + organizationId)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "printing_job_requests",
          filter: "organization_id=eq." + organizationId,
        },
        () => void reload(),
      )
      .subscribe();
    return () => {
      window.clearTimeout(timer);
      void client.removeChannel(subscription);
    };
  }, [channel, client, organizationId, reload]);
  return { client, requests, loading, reload };
}

const matchesSearch = (request: RequestRow, query: string) => {
  const needle = query.trim().toLowerCase();
  return (
    !needle ||
    [
      request.receipt_no,
      request.job_order_no,
      request.client_name,
      request.company_name,
      request.requester_name,
    ].some((field) => value(field).toLowerCase().includes(needle))
  );
};

function SearchBox({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  const label = "Search receipt, Job Order, client, or requester";
  return (
    <label className="relative block max-w-sm">
      <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]" aria-hidden="true" />
      <input
        type="search"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        className="search-input w-full rounded-lg border border-[#d9e0e9] py-2 pl-9 pr-3 text-[12px] outline-none focus:border-[#c43b43]"
        placeholder={label}
        aria-label={label}
      />
    </label>
  );
}

function RequestIdentity({ request }: { request: RequestRow }) {
  return (
    <>
      <td className="whitespace-nowrap px-4 py-3">
        <div className="font-medium text-[var(--color-text-primary)]">{request.job_order_no ?? "—"}</div>
        <div className="mt-0.5 text-[11px] text-[var(--color-text-tertiary)]">{request.receipt_no ?? "—"}</div>
      </td>
      <td className="px-4 py-3 text-[var(--color-text-primary)]">{request.requester_name ?? "—"}</td>
      <td className="px-4 py-3 [overflow-wrap:anywhere]">
        <div className="min-w-[160px] font-medium text-[var(--color-text-primary)]">{request.client_name ?? "—"}</div>
        <div className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">{request.company_name ?? "—"}</div>
      </td>
    </>
  );
}

const finalPrice = (request: RequestRow) =>
  request.costing_status === "approved" && request.final_total !== null && request.final_total !== undefined
    ? peso(request.final_total)
    : "—";

export function PrintingSummary({
  organizationId,
  role,
  profileName,
  notice,
}: {
  organizationId: string;
  role: string;
  profileName?: string | null;
  notice: Notice;
}) {
  const { client, requests, loading } = usePrintingRequests(organizationId, notice, "printing-summary");
  const [query, setQuery] = useState("");
  const [details, setDetails] = useState<{
    request: RequestRow;
    attachments: AttachmentRow[];
    events: EventRow[];
  } | null>(null);
  // A receipt number is issued when the HP Operator approves a request.
  const approved = requests
    .filter((request) => request.receipt_no && request.status !== "cancelled")
    .sort((left, right) => value(right.reviewed_at).localeCompare(value(left.reviewed_at)));
  const rows = approved.filter((request) => matchesSearch(request, query));

  const openDetails = async (request: RequestRow) => {
    setDetails({ request, attachments: [], events: [] });
    const meta = await loadPrintingRequestMeta(client, request.id, notice);
    setDetails((current) => (current?.request.id === request.id ? { request, ...meta } : current));
  };
  useEscape(details ? () => setDetails(null) : null);

  return (
    <>
      {details ? (
        <RequestDetails
          request={details.request}
          profileName={profileName}
          columns={[]}
          attachments={details.attachments}
          events={details.events}
          onClose={() => setDetails(null)}
          onOpenAttachment={(attachment) => void openPrintingAttachment(client, attachment, notice)}
          onOpenPdf={(request) =>
            window.open(
              "/api/printing-job-order-pdf?requestId=" + encodeURIComponent(request.id),
              "_blank",
              "noopener,noreferrer",
            )
          }
        />
      ) : null}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Approved print requests</h2>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                Requests approved by the HP Operator, with their costing status and final price.
              </p>
            </div>
            <div className="w-full sm:w-80">
              <SearchBox query={query} onChange={setQuery} />
            </div>
          </div>
        </CardHeader>
        <CardContent className="border-t border-[var(--color-border)] p-0">
          {loading ? (
            <LoadingState variant="section" label="Loading Summary..." />
          ) : rows.length ? (
            <div className="table-shell overflow-x-auto">
              <table className="app-table w-full min-w-[880px] text-left text-[12px]">
                <thead>
                  <tr className={headRow}>
                    <th className="px-4 py-3">Job Order</th>
                    <th className="px-4 py-3">Requester</th>
                    <th className="px-4 py-3">Client / Company</th>
                    <th className="px-4 py-3">Approved</th>
                    <th className="px-4 py-3">Costing status</th>
                    <th className="px-4 py-3 text-right">Final price</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((request) => (
                    <tr key={request.id} className={bodyRow}>
                      <RequestIdentity request={request} />
                      <td className="whitespace-nowrap px-4 py-3 text-[var(--color-text-secondary)]">{formatDateTime(request.reviewed_at)}</td>
                      <td className="px-4 py-3"><StageBadge request={request} /></td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-medium tabular-nums text-[var(--color-text-primary)]">{finalPrice(request)}</td>
                      <td className="px-4 py-3">
                        <TableActions>
                          <ActionIcon label="View" confirm={false} onClick={() => void openDetails(request)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                          {request.costing_status === "approved" ? (
                            <ActionIcon label="Print Costing PDF" confirm={false} onClick={() => openPrintingPdf(request.id, "price")}><ReceiptText size={15} aria-hidden="true" /></ActionIcon>
                          ) : null}
                          {isGmRole(role) && request.costing_status === "approved" ? (
                            <ActionIcon label="Breakdown PDF" confirm={false} onClick={() => openPrintingPdf(request.id, "breakdown")}><FileText size={15} aria-hidden="true" /></ActionIcon>
                          ) : null}
                        </TableActions>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-4 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">
              {query.trim() ? "No matching requests." : "No approved print requests yet."}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}

export function PrintingCosting({
  organizationId,
  role,
  notice,
}: {
  organizationId: string;
  role: string;
  notice: Notice;
}) {
  const { requests, loading, reload } = usePrintingRequests(organizationId, notice, "printing-costing");
  const isGm = isGmRole(role);
  const [tab, setTab] = useState<"open" | "all">("open");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<RequestRow | null>(null);
  const costings = requests.filter((request) => request.costing_status);
  const isOpen = (request: RequestRow) => ["for_costing", "returned"].includes(value(request.costing_status));
  const openCount = costings.filter(isOpen).length;
  const rows = costings.filter(
    (request) => (isGm || tab === "all" || isOpen(request)) && matchesSearch(request, query),
  );
  // Work waiting for costs reads oldest first; the full list reads newest first.
  if (!isGm && tab === "open") rows.sort((left, right) => value(left.reviewed_at).localeCompare(value(right.reviewed_at)));

  return (
    <>
      {selected ? (
        <PrintingCostingDialog
          key={selected.id}
          request={requests.find((request) => request.id === selected.id) ?? selected}
          notice={notice}
          onClose={() => setSelected(null)}
          onChanged={reload}
        />
      ) : null}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Print costings</h2>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
                {isGm
                  ? "Every print costing. Costings awaiting your approval are also in Approvals."
                  : "Enter the direct cost of every item, then submit it to the General Manager."}
              </p>
            </div>
            <div className="w-full sm:w-80">
              <SearchBox query={query} onChange={setQuery} />
            </div>
          </div>
        </CardHeader>
        <CardContent className="border-t border-[var(--color-border)] p-0">
          {!isGm ? (
            <div className="app-tabs border-b border-[var(--color-border)] px-4 pt-2">
              <button type="button" onClick={() => setTab("open")} aria-current={tab === "open" ? "page" : undefined} className="app-tab">To cost{openCount ? ` (${openCount})` : ""}</button>
              <button type="button" onClick={() => setTab("all")} aria-current={tab === "all" ? "page" : undefined} className="app-tab">All costings</button>
            </div>
          ) : null}
          {loading ? (
            <LoadingState variant="section" label="Loading Costing..." />
          ) : rows.length ? (
            <div className="table-shell overflow-x-auto">
              <table className="app-table w-full min-w-[820px] text-left text-[12px]">
                <thead>
                  <tr className={headRow}>
                    <th className="px-4 py-3">Job Order</th>
                    <th className="px-4 py-3">Requester</th>
                    <th className="px-4 py-3">Client / Company</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Final price</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((request) => (
                    <tr key={request.id} className={bodyRow}>
                      <RequestIdentity request={request} />
                      <td className="px-4 py-3">
                        <StageBadge request={request} />
                        {request.printing_revision_requests?.some((revision) => revision.status === "pending") ? (
                          <div className="mt-1 text-[11px] text-[var(--color-warning-text)]">Revision requested, waiting for the GM</div>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums text-[var(--color-text-primary)]">{finalPrice(request)}</td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            size="sm"
                            variant={!isGm && isOpen(request) ? "default" : "outline"}
                            onClick={() => setSelected(request)}
                          >
                            {!isGm && isOpen(request)
                              ? "Enter costs"
                              : isGm && request.costing_status === "pending_gm"
                                ? "Review"
                                : "View"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-4 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">
              {query.trim()
                ? "No matching costings."
                : !isGm && tab === "open"
                  ? "Nothing is waiting for costing."
                  : "No print costings yet."}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}

/** Closes the top window with Escape and stops the page behind from scrolling. */
function useEscape(close: (() => void) | null) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  const open = Boolean(close);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current?.();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
}

type CostingLine = {
  description: string;
  quantity: number;
  unit: string | null;
  remarks: string | null;
  unit_cost: number | null;
  submitted_unit_cost?: number | null;
  direct_total: number;
};
type Breakdown = {
  direct_total: number;
  markup_total: number;
  subtotal: number;
  vat_rate: number;
  vat_amount: number;
  total: number;
  markups: { label: string; calculation_type: PrintingMarkupType; value: number | string; amount: number }[];
  lines: (CostingLine & { final_total: number; final_unit_price: number })[];
};
type VersionRow = {
  id: string;
  version_type: "request" | "price_approved" | "price_returned";
  price_revision: number | null;
  snapshot: unknown;
  note: string | null;
  created_by_name: string | null;
  created_at: string;
};
type Costing = {
  access: "viewer" | "coster" | "gm";
  costing_status: string | null;
  version?: number;
  gm_note?: string | null;
  submitted_at?: string | null;
  vat_enabled?: boolean;
  vat_setting?: number;
  breakdown?: Breakdown;
  lines?: CostingLine[];
  final: PrintingFinal | null;
  versions?: VersionRow[] | null;
};

const markupText = (markup: { label: string; calculation_type: string; value: number | string }) =>
  markup.calculation_type === "percentage" ? `${markup.label} (${markup.value}%)` : markup.label;

function TotalLine({ label, amount, strong = false }: { label: string; amount: number; strong?: boolean }) {
  return (
    <div className={"flex justify-between gap-4 text-[12px] " + (strong ? "border-t border-[var(--color-border)] pt-2 text-[13px] font-semibold text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]")}>
      <span className="min-w-0 break-words">{label}</span>
      <span className="shrink-0 tabular-nums">{peso(amount)}</span>
    </div>
  );
}

function Totals({
  direct,
  markups,
  subtotal,
  vatRate,
  vat,
  total,
}: {
  direct: number;
  markups: { label: string; amount: number }[];
  subtotal: number;
  vatRate: number;
  vat: number;
  total: number;
}) {
  return (
    <div className="ml-auto w-full max-w-sm space-y-1.5">
      <TotalLine label="Total direct cost" amount={direct} />
      {markups.map((markup, index) => (
        <TotalLine key={index} label={markup.label || "Markup"} amount={markup.amount} />
      ))}
      <TotalLine label="Subtotal" amount={subtotal} />
      {vatRate > 0 ? <TotalLine label={`VAT (${vatRate}%)`} amount={vat} /> : null}
      <TotalLine label="Total" amount={total} strong />
    </div>
  );
}

function MarkupRows({
  markups,
  onChange,
  disabled = false,
}: {
  markups: PrintingMarkup[];
  onChange: (markups: PrintingMarkup[]) => void;
  disabled?: boolean;
}) {
  const update = (index: number, change: Partial<PrintingMarkup>) =>
    onChange(markups.map((markup, position) => (position === index ? { ...markup, ...change } : markup)));
  return (
    <div className="space-y-2">
      {markups.map((markup, index) => (
        <div key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_auto_110px_auto]">
          <input
            className="input col-span-3 sm:col-span-1"
            value={markup.label}
            maxLength={80}
            placeholder="Markup name"
            aria-label={`Markup ${index + 1} name`}
            disabled={disabled}
            onChange={(event) => update(index, { label: event.target.value })}
          />
          <SegmentedToggle
            ariaLabel={`${markup.label.trim() || `Markup ${index + 1}`} calculation basis`}
            value={markup.calculation_type}
            options={markupBasisOptions}
            disabled={disabled}
            onChange={(type) => update(index, { calculation_type: type as PrintingMarkupType })}
            className="mt-[var(--space-2)] w-20"
          />
          <input
            className="input text-right tabular-nums"
            inputMode="decimal"
            value={markup.value}
            placeholder="0"
            aria-label={`Markup ${index + 1} value`}
            disabled={disabled}
            onChange={(event) => update(index, { value: event.target.value })}
          />
          <button
            type="button"
            className="table-action table-action--danger mt-[var(--space-2)] self-center"
            aria-label={`Remove ${markup.label.trim() || `markup ${index + 1}`}`}
            title="Remove"
            disabled={disabled}
            onClick={() => onChange(markups.filter((_, position) => position !== index))}
          >
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </div>
      ))}
      {!markups.length ? (
        <p className="text-[12px] text-[var(--color-text-secondary)]">No markups added.</p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || markups.length >= 30}
        onClick={() => onChange([...markups, { label: "", calculation_type: "percentage", value: "" }])}
      >
        <Plus />
        Add markup
      </Button>
    </div>
  );
}

const sectionTitle = "text-[13px] font-semibold text-[var(--color-text-primary)]";

function CostTable({
  lines,
  costs,
  onCost,
  finals,
  disabled,
}: {
  lines: CostingLine[];
  costs: string[];
  /** Leave out for a read-only table. */
  onCost?: (index: number, cost: string) => void;
  /** Item prices with markups, for the General Manager only. */
  finals?: number[];
  disabled?: boolean;
}) {
  const direct = computePrintingCosting(
    lines.map((line, index) => ({ quantity: line.quantity, unitCost: costs[index] ?? "" })),
    [],
    0,
  ).direct;
  return (
    <div className="table-shell mt-3 overflow-x-auto">
      <table className="app-table w-full min-w-[720px] text-left text-[12px]">
        <thead>
          <tr>
            <th className="px-3 py-2.5">Item</th>
            <th className="px-3 py-2.5 text-right">Quantity</th>
            <th className="px-3 py-2.5">Remarks</th>
            <th className="px-3 py-2.5 text-right">Unit cost</th>
            <th className="px-3 py-2.5 text-right">Direct cost</th>
            {finals ? <th className="px-3 py-2.5 text-right">Price before VAT</th> : null}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const submitted = line.submitted_unit_cost;
            return (
              <tr key={index} className={bodyRow}>
                <td className="px-3 py-2.5 text-[var(--color-text-primary)]">
                  <LongText text={line.description || "—"} />
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{line.quantity} {line.unit ?? ""}</td>
                <td className="px-3 py-2.5 text-[var(--color-text-secondary)]"><LongText text={line.remarks || "—"} /></td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {onCost ? (
                    <div className="mx-auto w-32">
                      <input
                        className="input mt-0 text-right tabular-nums"
                        inputMode="decimal"
                        value={costs[index] ?? ""}
                        placeholder="0.00"
                        aria-label={`Unit cost for ${line.description || `item ${index + 1}`}`}
                        disabled={disabled}
                        onChange={(event) => onCost(index, event.target.value)}
                      />
                    </div>
                  ) : (
                    peso(costs[index])
                  )}
                  {finals && submitted !== null && submitted !== undefined && Number(costs[index]) !== Number(submitted) ? (
                    <div className="mt-0.5 text-[11px] text-[var(--color-text-tertiary)]">Submitted: {peso(submitted)}</div>
                  ) : null}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{peso(direct[index])}</td>
                {finals ? <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-[var(--color-text-primary)]">{peso(finals[index])}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function VersionHistory({ versions }: { versions: VersionRow[] }) {
  if (!versions.length) return null;
  const title = (version: VersionRow) =>
    version.version_type === "request"
      ? "Request before revision"
      : version.version_type === "price_approved"
        ? `Price approved${version.price_revision ? ` · Rev. ${version.price_revision}` : ""}`
        : "Costing returned";
  return (
    <div className="border-t border-[var(--color-border)] pt-4">
      <h3 className={sectionTitle}>Previous versions</h3>
      <div className="mt-2 divide-y divide-[var(--color-border)] rounded-[var(--radius-control)] border border-[var(--color-border)]">
        {versions.map((version) => {
          const snapshot = asRecord(version.snapshot);
          const breakdown = version.version_type === "request" ? null : (version.snapshot as Breakdown);
          return (
            <details key={version.id} className="px-3 py-2.5 text-[12px]">
              <summary className="cursor-pointer text-[var(--color-text-primary)]">
                {title(version)}
                <span className="ml-2 text-[11px] text-[var(--color-text-tertiary)]">
                  {formatDateTime(version.created_at)}{version.created_by_name ? ` · ${version.created_by_name}` : ""}
                </span>
              </summary>
              {version.note ? <p className="mt-2 text-[var(--color-text-secondary)]">{version.note}</p> : null}
              {breakdown ? (
                <>
                  <CostTable
                    lines={breakdown.lines}
                    costs={breakdown.lines.map((line) => value(line.unit_cost))}
                    finals={breakdown.lines.map((line) => line.final_total)}
                  />
                  <div className="mt-3">
                    <Totals
                      direct={breakdown.direct_total}
                      markups={breakdown.markups.map((markup) => ({ label: markupText(markup), amount: markup.amount }))}
                      subtotal={breakdown.subtotal}
                      vatRate={breakdown.vat_rate}
                      vat={breakdown.vat_amount}
                      total={breakdown.total}
                    />
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-2 text-[var(--color-text-secondary)]">
                    {[snapshot.client_name, snapshot.company_name, snapshot.contact_number, snapshot.delivery_address]
                      .map((item) => value(item))
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <ReadOnlyProducts request={snapshot as unknown as RequestRow} fallbackColumns={requestColumns} />
                  {snapshot.notes ? <p className="mt-2 whitespace-pre-wrap text-[var(--color-text-secondary)]">{value(snapshot.notes)}</p> : null}
                </>
              )}
            </details>
          );
        })}
      </div>
    </div>
  );
}

// Old versions keep only the values, so they are shown with the standard columns.
const requestColumns = [
  ["description", "Description"],
  ["quantity", "Quantity"],
  ["unit", "Unit"],
  ["remarks", "Remarks"],
].map(([key, label], index) => ({
  key,
  label,
  field_type: "text" as const,
  is_required: false,
  is_system: true,
  options: [],
  sort_order: index,
}));

/** Lead coordinator: enter costs. General Manager: review and price. Otherwise read-only. */
export function PrintingCostingDialog({
  request,
  notice,
  onClose,
  onChanged,
}: {
  request: RequestRow;
  notice: Notice;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const client = useMemo(() => createClient(), []);
  const [costing, setCosting] = useState<Costing | null>(null);
  const [attachments, setAttachments] = useState<AttachmentRow[]>([]);
  const [error, setError] = useState("");
  const [costs, setCosts] = useState<string[]>([]);
  const [markups, setMarkups] = useState<PrintingMarkup[]>([]);
  const [vatEnabled, setVatEnabled] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [asking, setAsking] = useState<"" | "discard" | "submit" | "approve" | "return" | "reopen" | "ask" | "withdraw">("");

  const load = useCallback(async () => {
    const { data, error: loadError } = await client.rpc("get_printing_costing", { p_request_id: request.id });
    if (loadError) {
      setError(loadError.message);
      return;
    }
    const next = data as unknown as Costing;
    const nextLines = next.breakdown?.lines ?? next.lines ?? [];
    setCosting(next);
    setCosts(nextLines.map((line) => value(line.unit_cost)));
    setMarkups(
      (next.breakdown?.markups ?? []).map((markup) => ({
        label: markup.label,
        calculation_type: markup.calculation_type,
        value: value(markup.value),
      })),
    );
    setVatEnabled(next.vat_enabled !== false);
    setDirty(false);
  }, [client, request.id]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
      void client.auth.getSession().then(({ data }) => setUserId(data.session?.user.id ?? null));
      void loadPrintingRequestMeta(client, request.id, notice).then((meta) => setAttachments(meta.attachments));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [client, load, notice, request.id]);

  const status = costing?.costing_status ?? null;
  const entering = costing?.access === "coster" && (status === "for_costing" || status === "returned");
  const reviewing = costing?.access === "gm" && status === "pending_gm";
  const revision = status === "approved"
    ? shownRevision(request.printing_revision_requests, "price", costing?.final?.approved_at)
    : null;
  const revisionWaiting = revision?.status === "pending";
  const lines = costing?.breakdown?.lines ?? costing?.lines ?? [];
  const vatRate = vatEnabled ? Number(costing?.vat_setting) || 0 : 0;
  const result = computePrintingCosting(
    lines.map((line, index) => ({ quantity: line.quantity, unitCost: costs[index] ?? "" })),
    markups,
    vatRate,
  );

  const footerTotal = entering
    ? { label: "Total direct cost", amount: result.directTotal }
    : reviewing
      ? { label: "Total", amount: result.total }
      : null;
  const hideSpecifications = specificationsRepeatCosts(request.form_schema_snapshot, request.product_rows, lines.length);

  const requestClose = () => {
    if (saving) return;
    if (dirty) setAsking("discard");
    else onClose();
  };
  useEscape(() => {
    if (saving) return;
    if (asking) setAsking("");
    else requestClose();
  });

  const setCost = (index: number, cost: string) => {
    setCosts((current) => current.map((item, position) => (position === index ? cost : item)));
    setDirty(true);
  };

  const costError = (requireAll: boolean) => {
    for (const [index, line] of lines.entries()) {
      const cost = (costs[index] ?? "").trim();
      const name = line.description || `item ${index + 1}`;
      if (cost && !costPattern.test(cost)) return `Enter a valid unit cost for ${name}.`;
      if (requireAll && !(Number(cost) > 0)) return `Enter a unit cost above zero for ${name}.`;
    }
    return null;
  };

  const run = async (
    action: () => PromiseLike<{ error: { message: string } | null }>,
    message: string,
  ) => {
    setSaving(true);
    const { error: actionError } = await action();
    setSaving(false);
    setAsking("");
    if (actionError) {
      notice(actionError.message);
      return false;
    }
    // Refresh the list behind the window before saying it is done.
    await onChanged();
    notice(message);
    return true;
  };

  const save = async (submit: boolean) => {
    const saved = await run(
      () =>
        client.rpc("save_printing_costing", {
          p_request_id: request.id,
          p_expected_version: costing?.version,
          p_unit_costs: costs.map((cost) => cost.trim()),
          p_submit: submit,
        }),
      submit ? "Costing submitted to the General Manager." : "Draft saved.",
    );
    if (!saved) return;
    if (submit) onClose();
    else await load();
  };

  const decide = async (decision: "approved" | "returned", note: string | null) => {
    const saved = await run(
      () =>
        client.rpc("review_printing_costing", {
          p_request_id: request.id,
          p_expected_version: costing?.version,
          p_decision: decision,
          p_unit_costs: costs.map((cost) => cost.trim()),
          p_markups: markups.map((markup) => ({ ...markup, label: markup.label.trim(), value: markup.value.trim() })),
          p_vat_enabled: vatEnabled,
          p_note: note,
        }),
      decision === "approved" ? "Final price approved." : "Revision request sent to the Lead & Costing Coordinator.",
    );
    if (saved) onClose();
  };

  const ask = (next: "submit" | "approve" | "return") => {
    const problem = costError(true) ?? (next === "submit" ? null : printingMarkupError(markups));
    if (problem) notice(problem);
    else setAsking(next);
  };

  return (
    <>
      <ModalShell
        title={(request.job_order_no ?? "Job Order") + " costing"}
        description={
          entering
            ? "Enter the direct unit cost of every item. The General Manager adds the markups."
            : reviewing
              ? "Check the costs and markups, then approve the final price."
              : "Requested by " + (request.requester_name ?? "—") + "."
        }
        close={requestClose}
        wide
        footer={
          <>
            {footerTotal ? (
              <p className="flex w-full items-baseline justify-between gap-3 self-center text-[13px] text-[var(--color-text-secondary)] sm:mr-auto sm:w-auto">
                {footerTotal.label}
                <strong className="text-[15px] font-semibold tabular-nums text-[var(--color-text-primary)]">{peso(footerTotal.amount)}</strong>
              </p>
            ) : null}
            <Button type="button" variant="outline" onClick={requestClose} disabled={saving}>
              <X size={14} className="button-icon" aria-hidden="true" />
              Close
            </Button>
            {entering ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || !dirty}
                  onClick={() => {
                    const problem = costError(false);
                    if (problem) notice(problem);
                    else void save(false);
                  }}
                >
                  {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
                  Save draft
                </Button>
                <Button type="button" disabled={saving} onClick={() => ask("submit")}>
                  <Send />
                  Submit to GM
                </Button>
              </>
            ) : null}
            {reviewing ? (
              <>
                <Button type="button" variant="outline" disabled={saving} onClick={() => ask("return")}>
                  <RotateCcw />
                  Request revision
                </Button>
                <Button type="button" variant="success" disabled={saving} onClick={() => ask("approve")}>
                  <Check />
                  Approve
                </Button>
              </>
            ) : null}
            {status === "approved" ? (
              <>
                {costing?.access === "gm" ? (
                  <>
                    <Button type="button" variant="outline" disabled={saving} onClick={() => setAsking("reopen")}>
                      <RotateCcw />
                      Request revision
                    </Button>
                    <Button type="button" variant="outline" onClick={() => openPrintingPdf(request.id, "breakdown")}>
                      <FileText />
                      Breakdown PDF
                    </Button>
                  </>
                ) : null}
                {costing?.access === "coster" && !revisionWaiting ? (
                  <Button type="button" variant="outline" disabled={saving} onClick={() => setAsking("ask")}>
                    <RotateCcw />
                    Request revision
                  </Button>
                ) : null}
                {costing?.access === "coster" && revisionWaiting && revision.requested_by === userId ? (
                  <Button type="button" variant="outline" disabled={saving} onClick={() => setAsking("withdraw")}>
                    <Undo2 />
                    Withdraw request
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={() => openPrintingPdf(request.id, "price")}>
                  <ReceiptText />
                  Print Costing PDF
                </Button>
              </>
            ) : null}
          </>
        }
      >
        {error ? (
          <p className="py-8 text-center text-[12px] text-[var(--color-danger-text)]">{friendlyMessage(error)}</p>
        ) : !costing ? (
          <LoadingState variant="section" label="Loading costing..." />
        ) : (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-4">
              {[
                ["Requester", request.requester_name],
                ["Client", request.client_name],
                ["Company", request.company_name],
                ["Receipt No.", request.receipt_no],
              ].map(([label, item]) => (
                <div key={label}>
                  <span className="meta-label">{label}</span>
                  <p className="mt-1 text-[13px] text-[var(--color-text-primary)]">{item || "—"}</p>
                </div>
              ))}
            </div>
            <RevisionNotice revision={revision} />
            {costing.gm_note && status !== "approved" ? (
              <div className="rounded-[var(--radius-control)] border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2.5 text-[12px] text-[var(--color-warning-text)]">
                <strong>{status === "returned" ? "Revision requested:" : "Last revision note:"}</strong> {costing.gm_note}
              </div>
            ) : null}
            {!hideSpecifications || request.notes || attachments.length ? <div>
              <h3 className={sectionTitle}>{hideSpecifications ? "Notes and attachments" : "Product Specifications"}</h3>
              {hideSpecifications ? null : <ReadOnlyProducts request={request} fallbackColumns={requestColumns} />}
              {request.notes ? <p className="mt-2 whitespace-pre-wrap text-[12px] text-[var(--color-text-secondary)]">{request.notes}</p> : null}
              {attachments.length ? (
                <AttachmentList
                  attachments={attachments}
                  onOpen={(attachment) => void openPrintingAttachment(client, attachment, notice)}
                />
              ) : null}
            </div> : null}
            {lines.length ? (
              <div className="border-t border-[var(--color-border)] pt-4">
                <h3 className={sectionTitle}>Direct cost</h3>
                <CostTable
                  lines={lines}
                  costs={costs}
                  onCost={entering || reviewing ? setCost : undefined}
                  finals={costing.access === "gm" ? result.finalTotals : undefined}
                  disabled={saving}
                />
                {costing.access !== "gm" && !entering ? (
                  <div className="mt-3 ml-auto max-w-sm"><TotalLine label="Total direct cost" amount={result.directTotal} strong /></div>
                ) : null}
              </div>
            ) : null}
            {costing.access === "gm" && lines.length ? (
              <div className="border-t border-[var(--color-border)] pt-4">
                <h3 className={sectionTitle}>Markups and total</h3>
                <div className="mt-3 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
                  {reviewing ? (
                    <div className="space-y-3">
                      <MarkupRows
                        markups={markups}
                        disabled={saving}
                        onChange={(next) => {
                          setMarkups(next);
                          setDirty(true);
                        }}
                      />
                      <label className="flex items-center gap-2 text-[12px] text-[var(--color-text-primary)]">
                        <input
                          type="checkbox"
                          checked={vatEnabled}
                          disabled={saving}
                          onChange={(event) => {
                            setVatEnabled(event.target.checked);
                            setDirty(true);
                          }}
                        />
                        Add VAT ({Number(costing.vat_setting) || 0}%)
                      </label>
                    </div>
                  ) : (
                    <p className="text-[12px] text-[var(--color-text-secondary)]">
                      {status === "approved"
                        ? "Only the General Manager can see this breakdown."
                        : "Markups can be changed when the costing is submitted for approval."}
                    </p>
                  )}
                  <Totals
                    direct={result.directTotal}
                    markups={markups.map((markup, index) => ({ label: markupText(markup), amount: result.markupAmounts[index] }))}
                    subtotal={result.subtotal}
                    vatRate={vatRate}
                    vat={result.vatAmount}
                    total={result.total}
                  />
                </div>
              </div>
            ) : null}
            {costing.final && costing.access !== "gm" ? (
              <div className="border-t border-[var(--color-border)] pt-4">
                <h3 className={sectionTitle}>Final Price{costing.final.price_revision ? ` · Rev. ${costing.final.price_revision}` : ""}</h3>
                <PrintingFinalPriceTable final={costing.final} />
              </div>
            ) : null}
            {!lines.length && !costing.final ? (
              <p className="text-[12px] text-[var(--color-text-secondary)]">This request has no active costing.</p>
            ) : null}
            {costing.versions ? <VersionHistory versions={costing.versions} /> : null}
          </div>
        )}
      </ModalShell>
      {asking === "return" || asking === "reopen" || asking === "ask" ? (
        <PrintingNoteDialog
          title={"Request revision for " + (request.job_order_no ?? "Job Order")}
          description={
            asking === "return"
              ? "The Lead & Costing Coordinator will see this note and correct the costs. Your markups are kept."
              : asking === "ask"
                ? "The General Manager decides. Until then the approved price stays in use. If accepted, you correct the costs and submit them again."
                : "The approved price and its PDFs are hidden until the Lead & Costing Coordinator resubmits and you approve again."
          }
          label={asking === "ask" ? "Reason" : "Revision note"}
          confirmLabel="Request revision"
          saving={saving}
          onClose={() => setAsking("")}
          onSubmit={(note) =>
            asking === "return"
              ? void decide("returned", note)
              : asking === "ask"
                ? void run(
                    () => client.rpc("ask_printing_revision", { p_request_id: request.id, p_kind: "price", p_note: note }),
                    "Revision request sent to the General Manager. The price stays approved until it is accepted.",
                  )
                : void run(
                  () => client.rpc("reopen_printing_costing", { p_request_id: request.id, p_note: note }),
                  "Revision request sent to the Lead & Costing Coordinator.",
                ).then((saved) => saved && onClose())
          }
        />
      ) : null}
      <ConfirmationDialog
        open={["discard", "submit", "approve", "withdraw"].includes(asking) && !saving}
        zIndexClassName="z-[90]"
        title={asking === "discard" ? "Discard changes?" : asking === "withdraw" ? "Withdraw revision request?" : asking === "submit" ? "Submit costing" : "Approve final price"}
        description={
          asking === "discard"
            ? "Your unsaved changes will be lost."
            : asking === "withdraw"
              ? "The approved price stays as it is."
            : asking === "submit"
              ? `Submit a total direct cost of ${peso(result.directTotal)} to the General Manager?`
              : `Approve a final price of ${peso(result.total)}? Everyone with access to this Job Order will see it.`
        }
        confirmLabel={asking === "discard" ? "Discard" : asking === "withdraw" ? "Withdraw" : asking === "submit" ? "Submit" : "Approve"}
        destructive={asking === "discard"}
        onCancel={() => setAsking("")}
        onConfirm={() => {
          if (asking === "discard") onClose();
          else if (asking === "submit") void save(true);
          else if (asking === "approve") void decide("approved", null);
          else if (asking === "withdraw" && revision) {
            void run(
              () => client.rpc("withdraw_printing_revision", { p_revision_id: revision.id }),
              "Revision request withdrawn. The price stays approved.",
            );
          }
        }}
      />
    </>
  );
}

/** GM Settings: the markups every new print costing starts with. */
export function PrintingMarkupSettings({
  organizationId,
  notice,
  hidden,
}: {
  organizationId: string;
  notice: Notice;
  hidden: boolean;
}) {
  const client = useMemo(() => createClient(), []);
  const [saved, setSaved] = useState<PrintingMarkup[] | null>(null);
  const [draft, setDraft] = useState<PrintingMarkup[] | null>(null);
  const [saving, setSaving] = useState(false);
  const read = (data: unknown): PrintingMarkup[] =>
    (Array.isArray(data) ? data : []).map((item) => {
      const markup = asRecord(item);
      return {
        label: value(markup.label),
        calculation_type: markup.calculation_type === "fixed_amount" ? "fixed_amount" : "percentage",
        value: value(markup.value),
      };
    });
  useEffect(() => {
    let active = true;
    void client.rpc("get_printing_markup_defaults", { p_organization_id: organizationId }).then(({ data, error }) => {
      if (!active) return;
      if (error) notice(error.message);
      setSaved(read(data));
    });
    return () => {
      active = false;
    };
  }, [client, notice, organizationId]);
  const close = () => {
    if (!saving) setDraft(null);
  };
  useEscape(draft ? close : null);

  const save = async () => {
    if (!draft) return;
    const problem = printingMarkupError(draft);
    if (problem) return notice(problem);
    setSaving(true);
    const { error } = await client.rpc("save_printing_markup_defaults", {
      p_organization_id: organizationId,
      p_markups: draft.map((markup) => ({ ...markup, label: markup.label.trim(), value: markup.value.trim() })),
    });
    setSaving(false);
    if (error) return notice(error.message);
    setSaved(draft.map((markup) => ({ ...markup, label: markup.label.trim(), value: markup.value.trim() })));
    setDraft(null);
    notice("Printing Markups saved. New print costings will use these values.");
  };

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-semibold text-[var(--color-text-primary)]">Printing Markups</h2>
          <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
            Added to every new HP Latex 700W print costing. You can still change them while reviewing. Approved prices keep their saved markups.
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={hidden || !saved} onClick={() => setDraft(saved ?? [])}>
          <Settings />
          Edit Printing Markups
        </Button>
      </CardHeader>
      <CardContent className="border-t border-[var(--color-border)] p-0">
        {!saved ? (
          <LoadingState variant="section" label="Loading Printing Markups..." />
        ) : saved.length ? (
          <table className="app-table w-full text-left text-[12px]">
            <thead>
              <tr className={headRow}>
                <th className="px-4 py-3">Markup</th>
                <th className="px-4 py-3 text-right">Default value</th>
              </tr>
            </thead>
            <tbody>
              {saved.map((markup, index) => (
                <tr key={index} className={bodyRow}>
                  <td className="px-4 py-3 font-medium">{hidden ? "Hidden markup" : markup.label}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {hidden ? "Hidden" : markup.calculation_type === "percentage" ? `${markup.value}%` : peso(markup.value)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="px-4 py-6 text-center text-[12px] text-[var(--color-text-secondary)]">No Printing Markups yet.</p>
        )}
      </CardContent>
      {draft && !hidden ? (
        <ModalShell
          title="Printing Markups"
          description="Percentages are based on the total direct cost."
          close={close}
          footer={
            <>
              <Button type="button" variant="outline" onClick={close} disabled={saving}>
                <X size={14} className="button-icon" aria-hidden="true" />
                Cancel
              </Button>
              <Button type="button" onClick={() => void save()} disabled={saving}>
                {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
                Save Printing Markups
              </Button>
            </>
          }
        >
          <MarkupRows markups={draft} onChange={setDraft} disabled={saving} />
        </ModalShell>
      ) : null}
    </Card>
  );
}
