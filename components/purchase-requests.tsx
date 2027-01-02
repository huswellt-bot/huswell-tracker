"use client";

import { ArrowUpFromLine, Ban, Check, Pencil, Plus, ReceiptText, RotateCcw, Save, Send, Trash2, Undo2, Wallet, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { FinanceFacts, FinanceStatus, FinanceTable } from "@/components/finance-table";
import { amount, BalancePreview, dateLabel, EmptyState, EntryDescription, Field, Modal, ModalCancel, NoteBlock, Panel, RowButton, TextArea } from "@/components/finance-ui";
import { FileUploadControl } from "@/components/ui/file-upload-control";
import { LoadingState } from "@/components/ui/loading-state";
import { RecordPage, type RecordNavigation } from "@/components/ui/record-page";
import { RequiredMark } from "@/components/ui/required-mark";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useDiscardGuard } from "@/components/ui/use-discard-guard";
import { viewOnlyInClosedYear } from "@/lib/annual-audit";
import { isReceiptFile, openFinanceReceipt, receiptProblem, uploadFinanceReceipt } from "@/lib/finance-receipt";
import { friendlyMessage } from "@/lib/friendly-message";
import { formatProjectOptionLabel } from "@/lib/project-option-label";
import {
  availableToBuy, budgetFilters, budgetStatus, draftProblem, earlierAmount, eventLabel, filterMaterials, filterProjects, filterRequests,
  goesOverQuotation, isEarlierItem, itemNotFullyBought, leftoverReasons, lineTotal, materialFilters, materialStatus, needsAction,
  purchaseStatus, requestFilters, spendingSummary, startingLine,
  type BudgetFilter, type DraftExtra, type DraftLine, type LeftoverReason, type MaterialFilter, type PurchaseMaterial,
  type ProductCostLine, type PurchaseProject, type PurchaseProjectDetails, type PurchaseRequestDetails, type PurchaseRequestRow, type RequestFilter,
} from "@/lib/purchase-requests";
import { createClient } from "@/lib/supabase/client";
import { purchaseFormPath, purchaseProjectPath, purchaseRecord, purchaseRequestPath } from "@/lib/workspace-pages";

type Notify = (message: string, tone: "success" | "error") => void;

/** Loads from the database, and again when the user comes back to the tab. */
export function usePurchaseData<T>(name: string, args: Record<string, unknown> | null) {
  const client = useMemo(() => createClient(), []);
  const key = args ? JSON.stringify(args) : "";
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: T | null; error: string | null }>({ key: "", data: null, error: null });
  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!key) return;
    let current = true;
    void (async () => {
      const { data, error } = await client.rpc(name, JSON.parse(key));
      if (!current) return;
      // Keep the last good numbers when a refresh fails.
      setLoaded((previous) => error
        ? { key, data: previous.key === key ? previous.data : null, error: error.message }
        : { key, data: viewOnlyInClosedYear(data as T), error: null });
    })();
    return () => { current = false; };
  }, [attempt, client, key, name]);

  useEffect(() => {
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") reload(); };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => document.removeEventListener("visibilitychange", refreshWhenVisible);
  }, [reload]);

  return loaded.key === key ? { data: loaded.data, error: loaded.error, reload } : { data: null, error: null, reload };
}

function Loaded<T>({ source, label, children }: { source: { data: T | null; error: string | null; reload: () => void }; label: string; children: (data: T) => ReactNode }) {
  if (source.data !== null) return <>{children(source.data)}</>;
  if (!source.error) return <LoadingState variant="section" label={label} />;
  return (
    <div className="space-y-3 p-4 text-[12px] sm:p-5" role="alert">
      <p className="text-[var(--color-text-primary)]">{friendlyMessage(source.error)}</p>
      <button type="button" className="button-secondary" onClick={source.reload}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Try again</button>
    </div>
  );
}

const errorText = (caught: unknown) => (caught instanceof Error && caught.message) || "Something went wrong. Please try again.";

const quantityLabel = (item: Pick<PurchaseMaterial, "calculation_type">, value: number) =>
  item.calculation_type === "fixed_amount" ? amount(value) : Number(value).toLocaleString("en-PH", { maximumFractionDigits: 3 });

function Warning({ children }: { children: ReactNode }) {
  return <div role="status" className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--color-warning-text)]">{children}</div>;
}

function FilterSelect<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <label className="block w-full text-[11px] font-medium text-[var(--color-text-primary)] sm:w-auto">
      <span>{label}</span>
      <select className="input mt-1 w-full" value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="block w-full text-[11px] font-medium text-[var(--color-text-primary)] sm:w-64">
      <span>Search</span>
      <input type="search" className="input mt-1 w-full" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    </label>
  );
}

function NoMatches({ clear }: { clear: () => void }) {
  return <EmptyState>Nothing matches your filters. <button type="button" className="font-medium text-[var(--color-accent-text)] underline" onClick={clear}>Clear filters</button></EmptyState>;
}

function Tabs<T extends string>({ label, value, tabs, onChange }: { label: string; value: T; tabs: { key: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <nav role="tablist" aria-label={label} className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
      {tabs.map((tab) => <button key={tab.key} type="button" role="tab" aria-selected={value === tab.key} onClick={() => onChange(tab.key)} className="app-tab whitespace-nowrap">{tab.label}</button>)}
    </nav>
  );
}

export function BudgetStatus({ project }: { project: PurchaseProject }) {
  return <FinanceStatus {...budgetStatus(project, amount)} />;
}

const spendingTone = {
  good: "text-[var(--color-success-text)]",
  bad: "text-[var(--color-danger-text)]",
  neutral: "text-[var(--color-text-primary)]",
};

/** What is left of the limit first, then how it was spent. */
export function PurchaseSummary({ project }: { project: PurchaseProject }) {
  const summary = spendingSummary(project, amount);
  return (
    <section aria-label="Spending" className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-[12px] text-[var(--color-text-secondary)] sm:px-5">
      <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Spending</h3>
      <p className={"mt-1 font-semibold " + spendingTone[summary.tone]}><span className="text-[17px] tabular-nums">{summary.value}</span>{summary.label ? ` ${summary.label}` : ""}</p>
      <p className="mt-0.5 tabular-nums">{summary.detail}</p>
      {summary.breakdown ? <p className="mt-0.5 tabular-nums">{summary.breakdown}</p> : null}
      {summary.notes.length ? <p className="mt-2 text-[11px]">{summary.notes.join(" ")}</p> : null}
    </section>
  );
}

/** Where a product's cost comes from. Finance can mark a line as labor. */
function ProductCosting({ lines, quantity, saving = false, onLabor }: { lines: ProductCostLine[]; quantity: number; saving?: boolean; onLabor?: (key: string, isLabor: boolean) => void }) {
  if (!lines.length) return <p className="text-[12px] text-[var(--color-text-secondary)]">This product has no costing.</p>;
  const total = lines.reduce((sum, line) => sum + (line.is_labor ? 0 : line.line_total), 0);
  return (
    <section aria-label="Costing" className="text-[12px]">
      <h3 className="font-semibold text-[var(--color-text-primary)]">What makes up the cost</h3>
      <ul className="mt-2 divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
        {lines.map((line) => (
          <li key={line.item_key} className="space-y-1.5 px-3 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words font-medium text-[var(--color-text-primary)]">{line.description}</p>
                <p className="text-[11px] tabular-nums text-[var(--color-text-secondary)]">{[line.calculation_type === "fixed_amount" ? "Fixed cost" : `${quantityLabel(line, line.quantity)} at ${amount(line.unit_cost)}`, line.is_labor ? "Labor, paid through BM Payroll" : ""].filter(Boolean).join(" · ")}</p>
              </div>
              <span className={`shrink-0 tabular-nums ${line.is_labor ? "text-[var(--color-text-secondary)]" : "font-semibold text-[var(--color-text-primary)]"}`}>{amount(line.line_total)}</span>
            </div>
            {onLabor ? (
              <label className="flex w-fit items-center gap-2 text-[11px] text-[var(--color-text-primary)]">
                <input type="checkbox" className="size-4" checked={line.is_labor} disabled={saving} onChange={(event) => onLabor(line.item_key, event.target.checked)} />
                This is labor
              </label>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="mt-2 flex justify-between gap-3 px-3 font-semibold text-[var(--color-text-primary)]"><span>{lines.some((line) => line.is_labor) ? "Cost without labor" : "Cost"} for {quantityLabel({ calculation_type: "quantity_unit_cost" }, quantity)}</span><span className="tabular-nums">{amount(total)}</span></p>
    </section>
  );
}

export function PurchaseMaterials({ details, reload, notify, onOpenRequest }: { details: PurchaseProjectDetails; reload: () => void; notify: Notify; onOpenRequest: (id: string) => void }) {
  const client = useMemo(() => createClient(), []);
  const [filter, setFilter] = useState<MaterialFilter>("all");
  const [openKey, setOpenKey] = useState("");
  const [saving, setSaving] = useState(false);
  const rows = filterMaterials(details.materials, filter);
  const item = details.materials.find((row) => row.item_key === openKey);
  const unexplained = details.can_mark_leftover ? details.materials.filter((row) => itemNotFullyBought(row) && !row.leftover_reason).length : 0;

  const saveNote = async (key: string, change: { p_is_labor?: boolean; p_leftover_reason?: LeftoverReason }) => {
    setSaving(true);
    try {
      const { error } = await client.rpc("set_purchase_item_note", { p_project_fund_id: details.project.project_fund_id, p_item_key: key, ...change });
      if (error) throw new Error(error.message);
      reload();
    } catch (caught) {
      notify(errorText(caught), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--color-border)] px-4 py-3 sm:px-5">
        <FilterSelect label="Show" value={filter} options={materialFilters} onChange={setFilter} />
        {unexplained ? <p className="text-[12px] text-[var(--color-warning-text)]">{unexplained} {unexplained === 1 ? "item was" : "items were"} not fully bought. Open each one to say why.</p> : null}
      </div>
      {rows.length ? (
        <FinanceTable
          key={filter}
          label="Products"
          rows={rows}
          rowKey={(row) => row.item_key}
          minWidth={960}
          columns={[
            { label: "Item", card: "title", cell: (row) => <EntryDescription title={row.description} lines={[row.product_description ?? "", row.earlier_amount ? `${amount(row.earlier_amount)} already requested earlier` : "", row.leftover_reason && itemNotFullyBought(row) ? leftoverReasons[row.leftover_reason] : ""]} /> },
            { label: "Quantity", align: "right", cell: (row) => row.in_costing ? quantityLabel(row, row.costed) : null },
            { label: "Bought", align: "right", cell: (row) => row.is_labor ? null : quantityLabel(row, row.bought) },
            { label: "Pending", align: "right", cell: (row) => row.pending ? quantityLabel(row, row.pending) : null },
            { label: "Remaining", align: "right", cell: (row) => row.in_costing && !row.is_labor ? <strong>{quantityLabel(row, row.remaining)}</strong> : null },
            { label: "Costed cost", align: "right", cell: (row) => amount(row.costed_total) },
            { label: "Actual cost", align: "right", cell: (row) => row.is_labor ? null : amount(row.bought_cost) },
            { label: "Difference", align: "right", cell: (row) => row.is_labor || row.status === "earlier_request" || !row.cost_difference ? null : <span className={row.cost_difference > 0 ? "text-[var(--color-danger-text)]" : undefined}>{amount(Math.abs(row.cost_difference))} {row.cost_difference > 0 ? "over" : "not spent"}</span> },
            { label: "Status", card: "status", cell: (row) => <FinanceStatus {...materialStatus(row)} /> },
          ]}
          actions={(row) => <RowButton label="Open" onClick={() => setOpenKey(row.item_key)} />}
        />
      ) : details.materials.length ? <NoMatches clear={() => setFilter("all")} /> : <EmptyState>This quotation has no products.</EmptyState>}

      {item ? (
        <Modal title={item.description} detail={item.product_description ?? undefined} close={() => setOpenKey("")} dismissible>
          <div className="space-y-4">
            <FinanceFacts items={[
              ["Status", <FinanceStatus key="status" {...materialStatus(item)} />],
              ["In quotation", item.in_costing ? `${quantityLabel(item, item.costed)} at ${amount(item.unit_cost)}` : item.status === "earlier_request" ? "From an earlier request" : "Not in the current quotation"],
              ...(item.earlier_amount ? [["Requested earlier", amount(item.earlier_amount)] as [string, ReactNode]] : []),
            ]} />
            {item.in_costing ? <ProductCosting lines={item.costing} quantity={item.costed} saving={saving} onLabor={details.can_mark_labor ? (key, isLabor) => void saveNote(key, { p_is_labor: isLabor }) : undefined} /> : null}
            {item.purchases.length ? (
              <ul className="divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)] text-[12px]">
                {item.purchases.map((purchase) => (
                  <li key={purchase.request_id} className="space-y-1 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button type="button" className="font-semibold text-[var(--color-accent-text)] underline" onClick={() => onOpenRequest(purchase.request_id)}>{purchase.request_no}</button>
                      <FinanceStatus status={purchase.status === "released" ? "approved" : "pending"} label={purchase.status === "released" ? "Bought" : purchaseStatus(purchase.status).label} />
                    </div>
                    <p className="tabular-nums">{item.calculation_type === "fixed_amount" ? amount(purchase.line_total) : `${quantityLabel(item, purchase.quantity)} at ${amount(purchase.unit_price)} = ${amount(purchase.line_total)}`}</p>
                    <p className="text-[var(--color-text-secondary)]">{purchase.supplier_name} · {purchase.created_by_name}, {dateLabel(purchase.created_at)}</p>
                    {purchase.reason ? <p>Reason: {purchase.reason}</p> : null}
                  </li>
                ))}
              </ul>
            ) : item.is_labor ? null : <p className="text-[12px] text-[var(--color-text-secondary)]">Nothing was requested for this yet.</p>}
            {details.can_mark_leftover && itemNotFullyBought(item) ? (
              <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
                <span>Why was this not fully bought?</span>
                <select className="input mt-1 w-full" value={item.leftover_reason ?? ""} disabled={saving} onChange={(event) => void saveNote(openKey, { p_leftover_reason: event.target.value as LeftoverReason })}>
                  <option value="" disabled>Select a reason</option>
                  {Object.entries(leftoverReasons).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function PurchaseRequestTable({ rows, onOpen, showProject = true, emptyLabel = "No purchase requests yet.", controls }: {
  rows: PurchaseRequestRow[];
  onOpen: (id: string) => void;
  showProject?: boolean;
  emptyLabel?: string;
  controls?: ReactNode;
}) {
  const [filter, setFilter] = useState<RequestFilter>("all");
  const [search, setSearch] = useState("");
  const shown = filterRequests(rows, filter, search);
  return (
    <>
      <div className="flex flex-wrap items-end gap-3 border-b border-[var(--color-border)] px-4 py-3 sm:px-5">
        {controls}
        <FilterSelect label="Status" value={filter} options={requestFilters} onChange={setFilter} />
        <SearchField value={search} onChange={setSearch} placeholder={showProject ? "Request, project, or supplier" : "Request or supplier"} />
      </div>
      {shown.length ? (
        <FinanceTable
          key={filter + search}
          label="Purchase requests"
          rows={shown}
          rowKey={(row) => row.id}
          minWidth={900}
          columns={[
            { label: "Request", card: "title", cell: (row) => <EntryDescription title={row.request_no} lines={showProject ? [row.project_name, [row.quotation_no, row.client_name].filter(Boolean).join(" · ")] : []} /> },
            { label: "Supplier", cell: (row) => row.supplier_name },
            { label: "Requested by", cell: (row) => row.is_mine ? "You" : row.created_by_name },
            { label: "Date", cell: (row) => dateLabel(row.created_at) },
            { label: "Total", align: "right", cell: (row) => <strong>{amount(row.total_amount)}</strong> },
            { label: "Status", card: "status", cell: (row) => <FinanceStatus {...purchaseStatus(row.status)} /> },
          ]}
          actions={(row) => <RowButton label="Open" onClick={() => onOpen(row.id)} />}
        />
      ) : rows.length ? <NoMatches clear={() => { setFilter("all"); setSearch(""); }} /> : <EmptyState>{emptyLabel}</EmptyState>}
    </>
  );
}

/** Finance: every purchase request, with those waiting for Finance first. */
export function FinancePurchaseRequests({ organizationId, onOpen }: { organizationId: string; onOpen: (id: string) => void }) {
  const requests = usePurchaseData<PurchaseRequestRow[]>("list_purchase_requests", { p_organization_id: organizationId });
  return (
    <Panel title="Purchase requests">
      <Loaded source={requests} label="Loading purchase requests...">
        {(rows) => <PurchaseRequestTable rows={[...rows].sort((left, right) => Number(right.status === "waiting_finance") - Number(left.status === "waiting_finance"))} onOpen={onOpen} />}
      </Loaded>
    </Panel>
  );
}

type RequestDialog = "cancel" | "return" | "cash_out" | "undo_cash_out" | "receipt" | "leftover" | "reverse" | null;

/** One request as a page. Production, Finance and the GM see the same details and only their own buttons. */
export function PurchaseRequestPage({ organizationId, requestId, backLabel, onBack, onEdit, onRequestWorkingFunds, onChanged, notify, cashOutHere = false }: {
  organizationId: string;
  requestId: string;
  backLabel: string;
  onBack: () => void;
  onEdit?: () => void;
  onRequestWorkingFunds?: (projectFundId: string, shortage: number) => void;
  onChanged: () => void;
  notify: Notify;
  /** Finance cashes out and returns only from Record Transaction. Other pages just show the request. */
  cashOutHere?: boolean;
}) {
  const client = useMemo(() => createClient(), []);
  const source = usePurchaseData<PurchaseRequestDetails>("get_purchase_request", { p_request_id: requestId });
  const request = source.data;
  const canCashOut = cashOutHere && Boolean(request?.can_cash_out);
  const categories = usePurchaseData<{ category_id: string; name: string; direction: string }[]>(
    "list_finance_revised_categories",
    canCashOut ? { p_organization_id: organizationId } : null,
  );
  const expenseCategories = (categories.data ?? []).filter((category) => category.direction === "expense");
  const [dialog, setDialog] = useState<RequestDialog>(null);
  const [openItemId, setOpenItemId] = useState("");
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [reference, setReference] = useState("");
  const [returned, setReturned] = useState("");
  const [chosenCategory, setChosenCategory] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  const { formRef, rememberStart, requestClose, forgetEntries, discardDialog } = useDiscardGuard<HTMLDivElement>(onBack, true);
  const categoryId = chosenCategory || expenseCategories.find((category) => /material/i.test(category.name))?.category_id || "";

  const openDialog = (next: RequestDialog) => {
    setNote("");
    setReference("");
    setReturned("");
    setReceipt(null);
    setDialog(next);
  };

  const run = async (action: () => PromiseLike<{ error: { message: string } | null }>, message: string) => {
    setSaving(true);
    try {
      const { error } = await action();
      if (error) throw new Error(error.message);
      setDialog(null);
      setDecisionNote("");
      forgetEntries();
      source.reload();
      onChanged();
      notify(message, "success");
    } catch (caught) {
      notify(errorText(caught), "error");
    } finally {
      setSaving(false);
    }
  };

  const decide = (decision: "approved" | "revision_requested" | "rejected") => run(
    () => client.rpc("review_finance_revised_transaction", { p_transaction_id: request?.transaction_id, p_decision: decision, p_decision_note: decisionNote.trim() || null }),
    decision === "approved" ? "The purchase was approved and the project fund was deducted."
      : decision === "rejected" ? "The purchase was rejected. Nothing was deducted."
        : "Revision request sent to Production.",
  );

  const saveReceipt = () => run(async () => {
    if (!receipt) return { error: { message: "Choose the receipt image first." } };
    const uploaded = await uploadFinanceReceipt(client, organizationId, receipt);
    const result = await client.rpc("add_purchase_request_receipt", {
      p_request_id: requestId, p_receipt_storage_path: uploaded.path, p_receipt_file_name: uploaded.fileName,
      p_receipt_content_type: uploaded.contentType, p_receipt_file_size: uploaded.fileSize,
    });
    if (result.error) await client.storage.from("finance-receipts").remove([uploaded.path]);
    return result;
  }, "The receipt was added.");

  const submitDialog = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!request) return;
    if (dialog === "cancel") void run(() => client.rpc("cancel_purchase_request", { p_request_id: requestId, p_note: note.trim() || null }), "The request was cancelled.");
    else if (dialog === "return") void run(() => client.rpc("return_purchase_request", { p_request_id: requestId, p_note: note.trim() }), "Revision request sent to Production.");
    else if (dialog === "cash_out") void run(() => client.rpc("cashout_purchase_request", { p_request_id: requestId, p_version: request.version, p_category_id: categoryId || null, p_reference_number: reference.trim() || null, p_remark: note.trim() || null }), "The cash out was submitted for GM approval.");
    else if (dialog === "undo_cash_out") void run(() => client.rpc("cancel_finance_revised_entry", { p_kind: "transaction", p_id: request.transaction_id }), "The cash out was cancelled. The request is waiting for Finance again.");
    else if (dialog === "leftover") void run(() => client.rpc("return_purchase_leftover", { p_request_id: requestId, p_amount: Number(returned), p_note: note.trim() }), "The returned money was submitted for GM approval.");
    else if (dialog === "reverse") void run(() => client.rpc("void_finance_revised_transaction", { p_transaction_id: request.transaction_id, p_reason: note.trim() }), "The purchase was reversed and the money returned to the project fund.");
    else if (dialog === "receipt") void saveReceipt();
  };

  const balance = request?.project_balance ?? 0;
  const shortage = request ? Math.max(request.total_amount - balance, 0) : 0;
  const returnable = request ? request.total_amount - request.returned_amount - request.pending_return_amount : 0;
  const dialogs: Record<Exclude<RequestDialog, null>, { title: string; detail?: string; button: string; danger?: boolean; ready: boolean }> = {
    cancel: { title: "Cancel this request?", detail: "It stays in the list as Cancelled, and its items can be requested again.", button: "Cancel request", danger: true, ready: true },
    return: { title: "Request revision", detail: "The request goes back to Production. Production changes it and sends it again.", button: "Request revision", ready: Boolean(note.trim()) },
    cash_out: { title: "Cash out this purchase", detail: "The project and amount come from the request. The project fund is deducted only after the GM approves.", button: "Submit for GM approval", ready: Boolean(categoryId) && !shortage },
    undo_cash_out: { title: "Cancel the cash out?", detail: "The request goes back to Waiting for Finance. No balance changes.", button: "Cancel cash out", danger: true, ready: true },
    receipt: { title: "Add receipt", detail: "The receipt cannot be changed after you add it.", button: "Save receipt", ready: Boolean(receipt) },
    leftover: { title: "Return leftover money", detail: `Up to ${amount(returnable)} can go back to the project fund after the GM approves.`, button: "Submit for GM approval", ready: Number(returned) > 0 && Number(returned) <= returnable && Boolean(note.trim()) },
    reverse: { title: "Reverse this purchase?", detail: "An opposite entry returns the money to the project fund, and the items can be requested again.", button: "Reverse purchase", danger: true, ready: Boolean(note.trim()) },
  };
  const shownDialog = dialog ? dialogs[dialog] : null;
  const openItem = request?.items.find((item) => item.id === openItemId && item.costing);

  return (
    <>
      <RecordPage backLabel={backLabel} onBack={requestClose}>
        <Loaded source={source} label="Loading purchase request...">
          {(details) => (
            <div ref={formRef} onPointerDownCapture={rememberStart} onKeyDownCapture={rememberStart} onClickCapture={rememberStart} className="space-y-5 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2"><h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">{details.request_no}</h2><FinanceStatus {...purchaseStatus(details.status)} /></div>
                  <p className="break-words text-[12px] text-[var(--color-text-secondary)]">{[details.project_name, details.quotation_no, details.client_name].filter(Boolean).join(" · ")}</p>
                  {details.can_cash_out && !canCashOut ? <p className="text-[12px] text-[var(--color-text-secondary)]">To cash out or request a revision, open Funds, then Record Transaction.</p> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {details.can_edit && onEdit ? <button type="button" className="button-secondary" onClick={onEdit}><Pencil size={14} className="button-icon" aria-hidden="true" />Edit</button> : null}
                  {details.can_edit ? <button type="button" className="button-secondary" onClick={() => openDialog("cancel")}><Ban size={14} className="button-icon" aria-hidden="true" />Cancel request</button> : null}
                  {canCashOut ? <button type="button" className="button-secondary" onClick={() => openDialog("return")}><Undo2 size={14} className="button-icon" aria-hidden="true" />Request revision</button> : null}
                  {canCashOut ? <button type="button" className="button-primary" onClick={() => openDialog("cash_out")}><ArrowUpFromLine size={14} className="button-icon" aria-hidden="true" />Cash out</button> : null}
                  {details.can_undo_cash_out ? <button type="button" className="button-secondary" onClick={() => openDialog("undo_cash_out")}><Ban size={14} className="button-icon" aria-hidden="true" />Cancel cash out</button> : null}
                  {details.receipt_storage_path ? <button type="button" className="button-secondary" onClick={() => void openFinanceReceipt(client, details.receipt_storage_path ?? "").catch((caught) => notify(errorText(caught), "error"))}><ReceiptText size={14} className="button-icon" aria-hidden="true" />View receipt</button> : null}
                  {details.can_add_receipt ? <button type="button" className="button-primary" onClick={() => openDialog("receipt")}><ReceiptText size={14} className="button-icon" aria-hidden="true" />Add receipt</button> : null}
                  {details.can_return_leftover && returnable > 0 ? <button type="button" className="button-secondary" onClick={() => openDialog("leftover")}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Return leftover money</button> : null}
                  {details.can_reverse ? <button type="button" className="button-danger" onClick={() => openDialog("reverse")}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Reverse</button> : null}
                </div>
              </div>

              <FinanceFacts items={[
                ["Supplier", details.supplier_name],
                ["Requested by", `${details.is_mine ? "You" : details.created_by_name}, ${dateLabel(details.created_at)}`],
                ...(details.transaction_id ? [["Reference", details.reference_number] as [string, ReactNode]] : []),
                ...(details.returned_amount || details.pending_return_amount ? [["Returned money", `${amount(details.returned_amount)}${details.pending_return_amount ? ` (${amount(details.pending_return_amount)} waiting for the GM)` : ""}`] as [string, ReactNode]] : []),
              ]} />
              <NoteBlock label="Note" value={details.note} />
              {details.limit_reason ? <Warning><p>This request went over the spending limit.</p><p className="mt-0.5 font-normal">Reason: {details.limit_reason}</p></Warning> : null}

              <PurchaseSummary project={details.project} />

              <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
                <FinanceTable
                  label="Requested items"
                  rows={details.items}
                  rowKey={(item) => item.id}
                  pageSize={200}
                  columns={[
                    { label: "Item", card: "title", cell: (item) => <EntryDescription title={item.description} lines={[item.product_description ?? "", item.in_costing ? "" : "Not in quotation", item.reason ? `Reason: ${item.reason}` : ""]} /> },
                    { label: "Quantity", align: "right", cell: (item) => item.calculation_type === "fixed_amount" ? "Fixed cost" : quantityLabel(item, item.quantity) },
                    { label: "Costing price", align: "right", cell: (item) => item.in_costing ? amount(item.costed_unit_cost) : null },
                    { label: "Actual price", align: "right", cell: (item) => <span className={item.calculation_type !== "fixed_amount" && item.in_costing && item.unit_price > item.costed_unit_cost ? "font-semibold text-[var(--color-danger-text)]" : undefined}>{amount(item.unit_price)}</span> },
                    { label: "Total", align: "right", cell: (item) => <strong>{amount(item.line_total)}</strong> },
                  ]}
                  actions={details.items.some((item) => item.costing) ? (item) => item.costing ? <RowButton label="View cost" onClick={() => setOpenItemId(item.id)} /> : null : undefined}
                />
                <p className="flex justify-end gap-4 border-t border-[var(--color-border)] px-4 py-3 text-[13px] font-semibold text-[var(--color-text-primary)]"><span>Total</span><span className="tabular-nums">{amount(details.total_amount)}</span></p>
              </div>

              {details.can_review ? (
                <section className="space-y-3 rounded-lg border border-[var(--color-border)] p-4" aria-label="GM decision">
                  <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Your decision</h3>
                  <BalancePreview currentLabel="Project balance now" current={balance} afterLabel="After approval" after={balance - details.total_amount} />
                  <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} maxLength={2000} placeholder="Required when rejecting or requesting a revision" />
                  <p className="text-[11px] text-[var(--color-text-secondary)]">Rejecting is final. Request a revision if Production only needs to change something.</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" className="button-secondary" disabled={saving || !decisionNote.trim()} onClick={() => void decide("rejected")}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button>
                    <button type="button" className="button-secondary" disabled={saving || !decisionNote.trim()} onClick={() => void decide("revision_requested")}><Send size={14} className="button-icon" aria-hidden="true" />Request revision</button>
                    <button type="button" className="button-success inline-flex items-center gap-1" disabled={saving || shortage > 0} onClick={() => void decide("approved")}><Check size={14} aria-hidden="true" /> Approve &amp; release</button>
                  </div>
                </section>
              ) : null}

              <section aria-label="Progress">
                <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Progress</h3>
                <ol className="mt-2 divide-y divide-[var(--color-border)] text-[12px]">
                  {details.events.map((event) => (
                    <li key={event.id} className="py-2">
                      <div className="flex flex-wrap justify-between gap-x-4"><span className="font-medium text-[var(--color-text-primary)]">{eventLabel(event.action)}{event.amount ? ` · ${amount(event.amount)}` : ""}</span><span className="text-[var(--color-text-secondary)]">{event.actor_name}, {new Date(event.created_at).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })}</span></div>
                      {event.note ? <p className="mt-0.5 whitespace-pre-wrap break-words text-[var(--color-text-secondary)]">{event.note}</p> : null}
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          )}
        </Loaded>
      </RecordPage>

      {openItem?.costing ? (
        <Modal title={openItem.description} detail="From the quotation's current costing." close={() => setOpenItemId("")} dismissible>
          <ProductCosting lines={openItem.costing} quantity={openItem.costed_quantity} />
        </Modal>
      ) : null}

      {request && dialog && shownDialog ? (
        <Modal title={shownDialog.title} detail={shownDialog.detail} close={() => setDialog(null)}>
          <form className="space-y-4" onSubmit={submitDialog}>
            {dialog === "cash_out" ? (
              <>
                <FinanceFacts items={[["Request", request.request_no], ["Supplier", request.supplier_name], ["Project", request.project_name], ["Amount", amount(request.total_amount)]]} />
                {request.project.remaining < 0 ? <Warning>With this request, the project is {amount(-request.project.remaining)} over its spending limit. You can continue. The GM will see this.</Warning> : null}
                <BalancePreview currentLabel="Project balance now" current={balance} afterLabel="After approval" after={balance - request.total_amount} />
                {shortage > 0 && onRequestWorkingFunds ? <button type="button" className="button-secondary" onClick={() => onRequestWorkingFunds(request.project_fund_id, shortage)}><Wallet size={14} className="button-icon" aria-hidden="true" />Request Project Fund</button> : null}
                <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
                  <span>Category<RequiredMark /></span>
                  <select className="input mt-1 w-full" required value={categoryId} onChange={(event) => setChosenCategory(event.target.value)}>
                    <option value="" disabled>{categories.data ? "Select category" : "Loading categories..."}</option>
                    {expenseCategories.map((category) => <option key={category.category_id} value={category.category_id}>{category.name}</option>)}
                  </select>
                </label>
                <Field label="Reference" value={reference} onChange={setReference} maxLength={160} placeholder={`Voucher number (optional, ${request.request_no} is used if empty)`} />
                <TextArea label="Remark" value={note} onChange={setNote} maxLength={2000} placeholder="Optional. The GM and Production can read this" />
              </>
            ) : null}
            {dialog === "leftover" ? <Field label="Returned amount" type="number" min="0.01" max={String(returnable)} step="0.01" value={returned} onChange={setReturned} required /> : null}
            {dialog === "receipt" ? (
              <div>
                <span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image<RequiredMark /></span>
                <FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={receipt ? [receipt] : []} onFilesSelected={(files) => {
                  const file = files[0] ?? null;
                  if (file && !isReceiptFile(file)) notify(receiptProblem, "error");
                  else setReceipt(file);
                }} />
              </div>
            ) : null}
            {["cancel", "return", "leftover", "reverse"].includes(dialog) ? <TextArea label={dialog === "return" ? "What should Production change?" : dialog === "reverse" ? "Reason" : "Note"} value={note} onChange={setNote} maxLength={2000} required={dialog !== "cancel"} /> : null}
            <div className="flex justify-end gap-2">
              <ModalCancel label={dialog === "cancel" || dialog === "undo_cash_out" ? "Keep it" : undefined} />
              <button type="submit" className={shownDialog.danger ? "button-danger" : "button-primary"} disabled={saving || !shownDialog.ready}>{shownDialog.danger ? <Ban size={14} className="button-icon" aria-hidden="true" /> : <Check size={14} className="button-icon" aria-hidden="true" />}{saving ? "Saving..." : shownDialog.button}</button>
            </div>
          </form>
        </Modal>
      ) : null}
      {discardDialog}
    </>
  );
}

/** Checkbox, description, quantity, cost and amount, in the quotation's order. */
const productRow = "grid-cols-[auto_1fr_1fr_1fr] gap-x-3 gap-y-2 sm:grid-cols-[1rem_minmax(0,1fr)_110px_130px_120px]";
const productInput = "input mt-0 w-full text-right tabular-nums";

function PurchaseRequestFields({ organizationId, details, original, children, onSaved, notify }: {
  organizationId: string;
  details: PurchaseProjectDetails;
  original: PurchaseRequestDetails | null;
  /** The project picker, shown above the items. */
  children?: ReactNode;
  onSaved: (requestId: string) => void;
  notify: Notify;
}) {
  const client = useMemo(() => createClient(), []);
  const originalItem = (key: string) => original?.items.find((item) => item.item_key === key);
  const [lines, setLines] = useState<Record<string, DraftLine>>(() => Object.fromEntries(
    (original?.items ?? []).filter((item) => item.in_costing && details.materials.some((row) => row.item_key === item.item_key && row.in_costing))
      .map((item) => [item.item_key, { quantity: String(item.quantity), price: String(item.unit_price), reason: item.reason ?? "" }]),
  ));
  const [extras, setExtras] = useState<DraftExtra[]>(() => (original?.items ?? []).filter((item) => !item.in_costing)
    .map((item) => ({ id: item.id, description: item.description, quantity: String(item.quantity), price: String(item.unit_price), reason: item.reason ?? "" })));
  const [supplier, setSupplier] = useState(original?.supplier_name ?? "");
  const [note, setNote] = useState(original?.note ?? "");
  const [limitReason, setLimitReason] = useState(original?.limit_reason ?? "");
  const [buyMore, setBuyMore] = useState<PurchaseMaterial | null>(null);
  const [buyMoreReason, setBuyMoreReason] = useState("");
  const [saving, setSaving] = useState(false);

  const costing = details.materials.filter((item) => item.in_costing);
  const dropped = (original?.items ?? []).filter((item) => item.in_costing && !costing.some((row) => row.item_key === item.item_key));
  const fromCostingLines = dropped.some(isEarlierItem);
  const selected = costing.filter((item) => lines[item.item_key] && !item.is_labor)
    .map((item) => ({ item, line: lines[item.item_key], available: availableToBuy(item, originalItem(item.item_key)) }));
  const total = Math.round((selected.reduce((sum, { line }) => sum + lineTotal(line), 0)
    + extras.reduce((sum, extra) => sum + lineTotal(extra), 0)) * 100) / 100;
  const leftBefore = details.project.remaining + (original?.total_amount ?? 0);
  const leftAfter = Math.round((leftBefore - total) * 100) / 100;
  const overLimit = leftAfter < 0;
  const problem = draftProblem({ supplier, lines: selected, extras, overLimit, limitReason });

  const setLine = (key: string, changes: Partial<DraftLine>) => setLines((current) => ({ ...current, [key]: { ...current[key], ...changes } }));
  const toggle = (item: PurchaseMaterial, on: boolean) => setLines((current) => {
    const next = { ...current };
    if (on) next[item.item_key] = startingLine(item, availableToBuy(item, originalItem(item.item_key)));
    else delete next[item.item_key];
    return next;
  });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (problem || saving) {
      if (problem) notify(problem, "error");
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await client.rpc("submit_purchase_request", {
        p_organization_id: organizationId,
        p_project_fund_id: details.project.project_fund_id,
        p_supplier_name: supplier.trim(),
        p_items: [
          ...selected.map(({ item, line }) => ({ item_key: item.item_key, quantity: Number(line.quantity), unit_price: Number(line.price), reason: line.reason.trim() || null })),
          ...extras.map((extra) => ({ item_key: null, description: extra.description.trim(), quantity: Number(extra.quantity), unit_price: Number(extra.price), reason: extra.reason.trim() })),
        ],
        p_note: note.trim() || null,
        p_limit_reason: overLimit ? limitReason.trim() : null,
        p_request_id: original?.id ?? null,
        p_version: original?.version ?? null,
      });
      if (error) throw new Error(error.message);
      onSaved(String(data));
    } catch (caught) {
      notify(errorText(caught), "error");
      setSaving(false);
    }
  };

  const numberInput = "input mt-1 w-full text-right tabular-nums";
  return (
    <>
      <form onSubmit={submit} noValidate>
        <div className="space-y-5 p-4 sm:p-5">
          {children}
          {dropped.length ? <Warning>{fromCostingLines ? "Purchase requests now use the quotation's product list. Choose the products again. These items were taken out: " : "The quotation was revised. These products are no longer in it and were taken out: "}{dropped.map((item) => item.description).join(", ")}.</Warning> : null}
          <fieldset className="overflow-hidden rounded-lg border border-[var(--color-border)]">
            <legend className="sr-only">Products in the quotation</legend>
            <div aria-hidden="true" className={`${productRow} hidden border-b border-[var(--color-border)] bg-[var(--color-surface-muted)] px-4 py-2 text-[11px] font-semibold text-[var(--color-text-secondary)] sm:grid`}>
              <span className="col-start-2">Description</span><span className="text-right">Quantity</span><span className="text-right">Cost / unit</span><span className="text-right">Amount</span>
            </div>
            <ul className="divide-y divide-[var(--color-border)]">
              {costing.map((item) => {
                const line = item.is_labor ? undefined : lines[item.item_key];
                const available = availableToBuy(item, originalItem(item.item_key));
                const locked = !item.is_labor && !line && available <= 0;
                const over = line ? goesOverQuotation(line, available) : false;
                const earlier = earlierAmount(item, original?.items);
                const used = [item.bought ? `Bought ${quantityLabel(item, item.bought)}` : "", item.pending ? `Pending ${quantityLabel(item, item.pending)}` : ""].filter(Boolean);
                const details = item.is_labor ? "Labor only, paid through BM Payroll"
                  : [...used, used.length ? `Remaining ${quantityLabel(item, available)}` : "", earlier ? `${amount(earlier)} already requested earlier` : ""].filter(Boolean).join(" · ");
                return (
                  <li key={item.item_key} className={`${productRow} grid items-center px-4 py-3 text-[12px]`}>
                    <input id={`buy-${item.item_key}`} type="checkbox" className="size-4 self-start sm:self-center" checked={Boolean(line)} disabled={saving || item.is_labor || locked} onChange={(event) => toggle(item, event.target.checked)} />
                    <div className="col-span-3 min-w-0 sm:col-span-1">
                      <label htmlFor={`buy-${item.item_key}`} className="block break-words font-semibold text-[var(--color-text-primary)]">{item.description}</label>
                      {details ? <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">{details}</p> : null}
                      {locked ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <FinanceStatus status="approved" label={item.bought >= item.costed ? "Fully bought" : "Fully requested"} />
                          <RowButton label="Buy more" disabled={saving} onClick={() => { setBuyMoreReason(""); setBuyMore(item); }} />
                        </div>
                      ) : null}
                    </div>
                    <div className="col-start-2 text-right tabular-nums sm:col-start-3">
                      <span aria-hidden="true" className="block text-[11px] text-[var(--color-text-secondary)] sm:hidden">Quantity</span>
                      {line ? <input type="number" inputMode="decimal" min="0" step="any" aria-label={`Quantity of ${item.description}`} className={productInput} value={line.quantity} disabled={saving} onChange={(event) => setLine(item.item_key, { quantity: event.target.value })} /> : quantityLabel(item, item.costed)}
                    </div>
                    <div className="text-right tabular-nums">
                      <span aria-hidden="true" className="block text-[11px] text-[var(--color-text-secondary)] sm:hidden">Cost / unit</span>
                      {line ? <input type="number" inputMode="decimal" min="0" step="0.01" aria-label={`Cost per unit of ${item.description}`} className={productInput} value={line.price} disabled={saving} onChange={(event) => setLine(item.item_key, { price: event.target.value })} /> : amount(item.unit_cost)}
                    </div>
                    <div className="text-right tabular-nums">
                      <span aria-hidden="true" className="block text-[11px] text-[var(--color-text-secondary)] sm:hidden">Amount</span>
                      {line ? <strong className="text-[var(--color-text-primary)]">{amount(lineTotal(line))}</strong> : amount(item.costed_total)}
                    </div>
                    {line && (over || line.reason) ? <label className="col-span-3 col-start-2 text-[11px] font-medium sm:col-span-4">Reason for buying more than the quotation<RequiredMark /><input className="input mt-1 w-full" maxLength={500} value={line.reason} disabled={saving} onChange={(event) => setLine(item.item_key, { reason: event.target.value })} placeholder="Damaged, wasted, or short materials" /></label> : null}
                  </li>
                );
              })}
            </ul>
          </fieldset>

          {extras.map((extra, index) => {
            const change = (changes: Partial<DraftExtra>) => setExtras((current) => current.map((row) => row.id === extra.id ? { ...row, ...changes } : row));
            return (
              <fieldset key={extra.id} className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--color-border)] p-4 text-[11px] font-medium sm:grid-cols-[1fr_120px_140px]">
                <legend className="sr-only">Added item {index + 1}</legend>
                <div className="col-span-2 flex items-center justify-between sm:col-span-3"><FinanceStatus status="rejected" label="Not in quotation" /><button type="button" className="button-secondary" disabled={saving} onClick={() => setExtras((current) => current.filter((row) => row.id !== extra.id))}><Trash2 size={14} className="button-icon" aria-hidden="true" />Remove</button></div>
                <label className="col-span-2 sm:col-span-1">Item<RequiredMark /><input className="input mt-1 w-full" maxLength={500} value={extra.description} disabled={saving} onChange={(event) => change({ description: event.target.value })} /></label>
                <label>Quantity<RequiredMark /><input type="number" inputMode="decimal" min="0" step="any" className={numberInput} value={extra.quantity} disabled={saving} onChange={(event) => change({ quantity: event.target.value })} /></label>
                <label>Unit price<RequiredMark /><input type="number" inputMode="decimal" min="0" step="0.01" className={numberInput} value={extra.price} disabled={saving} onChange={(event) => change({ price: event.target.value })} /></label>
                <label className="col-span-2 sm:col-span-3">Why is this needed?<RequiredMark /><input className="input mt-1 w-full" maxLength={500} value={extra.reason} disabled={saving} onChange={(event) => change({ reason: event.target.value })} /></label>
              </fieldset>
            );
          })}
          <button type="button" className="button-secondary" disabled={saving} onClick={() => setExtras((current) => [...current, { id: crypto.randomUUID(), description: "", quantity: "", price: "", reason: "" }])}><Plus size={14} className="button-icon" aria-hidden="true" />Add item not in quotation</button>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Supplier" value={supplier} onChange={setSupplier} maxLength={160} required placeholder="One supplier for each request" />
            <div className="sm:col-span-2"><TextArea label="Note" value={note} onChange={setNote} maxLength={2000} placeholder="Optional details for Finance and the GM" /></div>
          </div>
        </div>

        <div className="sticky bottom-0 z-10 space-y-3 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 sm:px-5">
          {overLimit ? (
            <div className="space-y-2">
              <Warning>This goes {amount(-leftAfter)} over the spending limit. You can still send it with a reason for the GM.</Warning>
              <Field label="Reason for going over the limit" value={limitReason} onChange={setLimitReason} maxLength={500} required />
            </div>
          ) : null}
          <div className="flex flex-wrap items-end justify-between gap-3">
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-[var(--color-text-secondary)]" aria-live="polite">
              {([["This request", total], ["Already spent or pending", details.project.spending_limit - leftBefore], ["Limit", details.project.spending_limit], ["Left after this", leftAfter]] as const).map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd className={`text-[14px] font-semibold tabular-nums ${value < 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-text-primary)]"}`}>{amount(value)}</dd></div>
              ))}
            </dl>
            <button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />{saving ? "Sending..." : "Submit to Finance"}</button>
          </div>
        </div>
      </form>

      {buyMore ? (
        <Modal title={`Buy more of "${buyMore.description}"?`} detail="The quoted quantity is already bought or requested. Finance and the GM will see your reason." close={() => setBuyMore(null)}>
          <div className="space-y-4">
            <TextArea label="Reason" value={buyMoreReason} onChange={setBuyMoreReason} maxLength={500} required placeholder="Damaged, wasted, or short materials" />
            <div className="flex justify-end gap-2"><ModalCancel /><button type="button" className="button-primary" disabled={!buyMoreReason.trim()} onClick={() => {
              setLines((current) => ({ ...current, [buyMore.item_key]: startingLine(buyMore, 0, buyMoreReason.trim()) }));
              setBuyMore(null);
            }}><Save size={14} className="button-icon" aria-hidden="true" />Add to request</button></div>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

function PurchaseRequestForm({ organizationId, projectFundId, requestId, backLabel, onBack, onSaved, notify }: {
  organizationId: string;
  projectFundId: string | null;
  requestId: string | null;
  backLabel: string;
  onBack: () => void;
  onSaved: (requestId: string) => void;
  notify: Notify;
}) {
  const [chosenProject, setChosenProject] = useState(projectFundId ?? "");
  const projects = usePurchaseData<PurchaseProject[]>("list_purchase_projects", requestId || projectFundId ? null : { p_organization_id: organizationId });
  const request = usePurchaseData<PurchaseRequestDetails>("get_purchase_request", requestId ? { p_request_id: requestId } : null);
  const fundId = request.data?.project_fund_id ?? chosenProject;
  const project = usePurchaseData<PurchaseProjectDetails>("get_purchase_project", fundId ? { p_organization_id: organizationId, p_project_fund_id: fundId } : null);
  const { formRef, rememberStart, requestClose, forgetEntries, discardDialog } = useDiscardGuard<HTMLDivElement>(onBack, true);
  const buyable = (projects.data ?? []).filter((row) => row.project_fund_id && !row.block_reason);
  const blocked = (projects.data ?? []).length - buyable.length;

  const heading = (
    <div className="space-y-4">
      <div>
        <h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">{requestId ? `Edit ${request.data?.request_no ?? "purchase request"}` : "New purchase request"}</h2>
        <p className="mt-1 text-[12px] leading-5 text-[var(--color-text-secondary)]">{project.data ? [project.data.project.project_name, project.data.project.quotation_no, project.data.project.client_name].filter(Boolean).join(" · ") : requestId || projectFundId ? "" : "Choose a project, then select what to buy from its quotation."}</p>
      </div>
      {requestId || projectFundId ? null : (
        <div>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]"><span>Project<RequiredMark /></span>
            <SearchableSelect options={buyable.map((row) => ({ value: row.project_fund_id ?? "", label: formatProjectOptionLabel({ quotationNumber: row.quotation_no ?? "", projectName: row.project_name, companyName: "", clientName: row.client_name ?? "" }) }))} value={chosenProject} onChange={setChosenProject} placeholder={projects.data ? (buyable.length ? "Select project" : "No projects are ready for buying") : "Loading projects..."} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Purchase request project" required clearable={false} disabled={!buyable.length} className="mt-1" />
          </label>
          {blocked ? <p className="mt-1 text-[11px] text-[var(--color-text-secondary)]">{blocked} {blocked === 1 ? "project is" : "projects are"} not ready for buying. The Projects tab shows why.</p> : null}
        </div>
      )}
    </div>
  );
  const blockReason = request.data && !request.data.can_edit ? "This request can no longer be edited."
    : project.data?.project.block_reason ?? (project.data && !project.data.can_request ? "You can view purchases, but only Production can request them." : null);
  const waitingFor = requestId && !request.data ? request : fundId && !project.data ? project : !fundId && projects.error ? projects : null;

  return (
    <>
      <RecordPage backLabel={backLabel} onBack={requestClose}>
        <div ref={formRef} onPointerDownCapture={rememberStart} onKeyDownCapture={rememberStart} onClickCapture={rememberStart}>
          {waitingFor ? <><div className="p-4 sm:p-5">{heading}</div><Loaded<unknown> source={waitingFor} label="Loading quotation...">{() => null}</Loaded></>
            : blockReason ? <><div className="p-4 sm:p-5">{heading}</div><EmptyState>{blockReason}</EmptyState></>
              : project.data ? (
                <PurchaseRequestFields key={fundId} organizationId={organizationId} details={project.data} original={request.data} notify={notify} onSaved={(id) => { forgetEntries(); onSaved(id); }}>{heading}</PurchaseRequestFields>
              ) : <div className="p-4 sm:p-5">{heading}</div>}
        </div>
      </RecordPage>
      {discardDialog}
    </>
  );
}

function ProjectPurchasesPage({ organizationId, projectFundId, onBack, openRecord, notify }: { organizationId: string; projectFundId: string; onBack: () => void; openRecord: (path: string) => void; notify: Notify }) {
  const source = usePurchaseData<PurchaseProjectDetails>("get_purchase_project", { p_organization_id: organizationId, p_project_fund_id: projectFundId });
  const [tab, setTab] = useState<"materials" | "requests">("materials");
  const openRequest = (id: string) => openRecord(purchaseRequestPath(id));
  return (
    <RecordPage backLabel="Purchase Requests" onBack={onBack}>
      <Loaded source={source} label="Loading project purchases...">
        {(details) => (
          <div className="space-y-5 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0"><h2 className="break-words text-[17px] font-semibold text-[var(--color-text-primary)]">{details.project.project_name}</h2><p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{[details.project.quotation_no, details.project.client_name].filter(Boolean).join(" · ")}</p></div>
              {details.can_request ? <button type="button" className="button-primary" onClick={() => openRecord(purchaseFormPath(projectFundId))}><Plus size={14} className="button-icon" aria-hidden="true" />New request</button> : null}
            </div>
            {details.project.block_reason ? <p className="text-[12px] text-[var(--color-text-secondary)]">{details.project.block_reason}</p> : null}
            <PurchaseSummary project={details.project} />
            <div>
              <Tabs label="Project purchases" value={tab} onChange={setTab} tabs={[{ key: "materials", label: "Products" }, { key: "requests", label: "Requests" }]} />
              <div className="overflow-hidden rounded-b-lg border border-t-0 border-[var(--color-border)]">
                {tab === "materials" ? <PurchaseMaterials details={details} reload={source.reload} notify={notify} onOpenRequest={openRequest} />
                  : <PurchaseRequestTable rows={details.requests} showProject={false} onOpen={openRequest} />}
              </div>
            </div>
          </div>
        )}
      </Loaded>
    </RecordPage>
  );
}

/** Production's own page: its requests, and every project's buying. */
export function PurchaseRequestWorkspace({ organizationId, canRequest, notify, onChanged, recordPath, openRecord, closeRecord }: {
  organizationId: string;
  canRequest: boolean;
  notify: (message: string) => void;
  onChanged: () => void;
} & RecordNavigation) {
  const record = purchaseRecord(recordPath);
  const [tab, setTab] = useState<"requests" | "projects">("requests");
  const [mineOnly, setMineOnly] = useState(canRequest);
  const [budget, setBudget] = useState<BudgetFilter>("all");
  const [search, setSearch] = useState("");
  const listArgs = { p_organization_id: organizationId };
  const requests = usePurchaseData<PurchaseRequestRow[]>("list_purchase_requests", listArgs);
  const projects = usePurchaseData<PurchaseProject[]>("list_purchase_projects", listArgs);
  const changed = () => {
    requests.reload();
    projects.reload();
    onChanged();
  };
  const goBack = () => closeRecord(record?.parentPath ?? "/purchase-requests");

  if (record?.kind === "new" || record?.kind === "edit") {
    return <PurchaseRequestForm key={recordPath} organizationId={organizationId} projectFundId={record.projectFundId} requestId={record.requestId} backLabel={record.kind === "edit" ? "request" : record.projectFundId ? "project" : "Purchase Requests"} onBack={goBack} notify={notify} onSaved={() => {
      changed();
      notify(record.kind === "edit" ? "The request was updated and sent to Finance." : "The request was submitted to Finance.");
      // The user may already have gone to another page while this was saving.
      if (window.location.pathname === recordPath) goBack();
    }} />;
  }
  if (record?.kind === "request" && record.requestId) {
    const requestId = record.requestId;
    return <PurchaseRequestPage key={requestId} organizationId={organizationId} requestId={requestId} backLabel="Purchase Requests" onBack={goBack} onEdit={() => openRecord(purchaseRequestPath(requestId, true))} onChanged={changed} notify={notify} />;
  }
  if (record?.projectFundId) {
    return <ProjectPurchasesPage key={record.projectFundId} organizationId={organizationId} projectFundId={record.projectFundId} onBack={goBack} openRecord={openRecord} notify={notify} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0 flex-1"><Tabs label="Purchase Requests" value={tab} onChange={setTab} tabs={[{ key: "requests", label: "Requests" }, { key: "projects", label: "Projects" }]} /></div>
        {canRequest ? <button type="button" className="button-primary" onClick={() => openRecord(purchaseFormPath())}><Plus size={14} className="button-icon" aria-hidden="true" />New request</button> : null}
      </div>
      {tab === "requests" ? (
        <Panel title="Purchase requests">
          <Loaded source={requests} label="Loading purchase requests...">
            {(rows) => (
              <PurchaseRequestTable
                rows={rows.filter((row) => !mineOnly || row.is_mine).sort((left, right) => Number(right.is_mine && needsAction(right)) - Number(left.is_mine && needsAction(left)))}
                onOpen={(id) => openRecord(purchaseRequestPath(id))}
                emptyLabel={mineOnly ? "You have no purchase requests yet." : "No purchase requests yet."}
                controls={canRequest ? (
                  <div role="group" aria-label="Whose requests" className="flex gap-1">
                    {([[true, "My requests"], [false, "All requests"]] as const).map(([value, label]) => <button key={label} type="button" aria-pressed={mineOnly === value} className={mineOnly === value ? "button-primary" : "button-secondary"} onClick={() => setMineOnly(value)}>{label}</button>)}
                  </div>
                ) : null}
              />
            )}
          </Loaded>
        </Panel>
      ) : (
        <Panel title="Projects">
          <div className="flex flex-wrap items-end gap-3 border-b border-[var(--color-border)] px-4 py-3 sm:px-5">
            <FilterSelect label="Budget" value={budget} options={budgetFilters} onChange={setBudget} />
            <SearchField value={search} onChange={setSearch} placeholder="Project, client, or quotation" />
          </div>
          <Loaded source={projects} label="Loading projects...">
            {(rows) => {
              const shown = filterProjects(rows, budget, search);
              return shown.length ? (
                <FinanceTable
                  key={budget + search}
                  label="Project purchases"
                  rows={shown}
                  rowKey={(row) => row.project_fund_id ?? row.production_job_id ?? row.project_name}
                  minWidth={900}
                  columns={[
                    { label: "Project", card: "title", cell: (row) => <EntryDescription title={row.project_name} lines={[[row.quotation_no, row.client_name].filter(Boolean).join(" · "), row.is_completed ? "Production finished" : row.block_reason ?? ""]} /> },
                    { label: "Limit", align: "right", cell: (row) => amount(row.spending_limit) },
                    { label: "Spent", align: "right", cell: (row) => amount(row.spent) },
                    { label: "Pending", align: "right", cell: (row) => amount(row.pending) },
                    { label: "Left", align: "right", cell: (row) => <strong className={row.remaining < 0 ? "text-[var(--color-danger-text)]" : undefined}>{amount(row.remaining)}</strong> },
                    { label: "Status", card: "status", cell: (row) => <div className="flex flex-wrap justify-center gap-1"><BudgetStatus project={row} />{row.not_final ? <FinanceStatus status="pending" label="Not final yet" /> : null}</div> },
                  ]}
                  actions={(row) => <RowButton label="Open" disabled={!row.project_fund_id} onClick={() => openRecord(purchaseProjectPath(row.project_fund_id ?? ""))} />}
                />
              ) : rows.length ? <NoMatches clear={() => { setBudget("all"); setSearch(""); }} /> : <EmptyState>No projects are in Production yet.</EmptyState>;
            }}
          </Loaded>
        </Panel>
      )}
    </div>
  );
}
