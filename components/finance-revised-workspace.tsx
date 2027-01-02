"use client";

import { LongText } from "@/components/ui/long-text";
import { TableActions, ActionIcon } from "@/components/ui/table-actions";
import { RequiredMark } from "@/components/ui/required-mark";
import { useDiscardGuard } from "@/components/ui/use-discard-guard";
import { friendlyMessage } from "@/lib/friendly-message";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Download,
  Eye,
  Pencil,
  Printer,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  Send,
  Undo2,
  Save,
  ArrowRightLeft,
  XCircle,
  Ban,
} from "lucide-react";
import { pdf } from "@react-pdf/renderer";
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FinanceProjectPdf } from "@/components/finance-project-pdf";
import {
  openStoredProductionPaymentFormPdf,
  productionPaymentFormFileName,
} from "@/components/production-payment-form-pdf";
import { FinanceFacts, FinanceStatus, FinanceTable, FinanceTotals } from "@/components/finance-table";
import {
  amount,
  BalancePreview,
  dateLabel,
  EmptyState,
  EntryDescription,
  Field,
  Metric,
  Modal,
  ModalCancel,
  ModalCloseContext,
  NoteBlock,
  Panel,
  RowButton,
  TextArea,
} from "@/components/finance-ui";
import { BudgetStatus, FinancePurchaseRequests, PurchaseMaterials, PurchaseRequestPage, PurchaseRequestTable, PurchaseSummary, usePurchaseData } from "@/components/purchase-requests";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { FileUploadControl } from "@/components/ui/file-upload-control";
import { LoadingState } from "@/components/ui/loading-state";
import { NotificationDialog } from "@/components/ui/notification-dialog";
import { RecordPage, type RecordNavigation } from "@/components/ui/record-page";
import { SearchableSelect, type SearchableOption } from "@/components/ui/searchable-select";
import {
  belongsToView,
  commissionRoleLabel,
  entryKind,
  entryMovement,
  entryStatus,
  financeStatusLabel,
  fundRunningBalances,
  ledgerTotals,
  canAddReceipt,
  missingReceipt,
  movesLedger,
  projectMoney,
  type LedgerView,
} from "@/lib/finance-ledger";
import { isReceiptFile, openFinanceReceipt, receiptProblem, uploadFinanceReceipt } from "@/lib/finance-receipt";
import { formatProjectOptionLabel } from "@/lib/project-option-label";
import { budgetFilters, matchesBudget, type BudgetFilter, type PurchaseProject, type PurchaseProjectDetails, type PurchaseRequestRow } from "@/lib/purchase-requests";
import { ANNUAL_AUDIT_HEADER } from "@/lib/annual-audit";
import { createClient } from "@/lib/supabase/client";
import { financeFormPath, financeProjectPath, financePurchasePath, financeRecord, purchaseRecord, workspacePagePath, workspacePageTitle, type FinanceRecordForm, type WorkspacePageView } from "@/lib/workspace-pages";

type Row = Record<string, unknown>;
type RevisedTab = "funds" | "daily_fund" | "requests" | "approvals" | "projects" | "commissions" | "history";
type DialogKind = "capital" | "add_working" | "transfer" | "return_capital" | "daily_request" | "daily_return" | "cash_in" | "cash_out" | "record" | "request" | "move" | "return_support" | "pay_box_maker" | "purchase_requests" | null;
type CategoryDirection = "income" | "expense";
type FinanceDataPeriod = "month" | "all";
type CategoryEditor = { direction: CategoryDirection; id: string | null; name: string };
type CashOutSource = "project" | "non_project";
type ApprovalTab = "all" | "cash_in" | "cash_out" | "working_funds" | "daily_fund";
type ApprovalItemKind = "transaction" | "working_request" | "daily_request";
type HistoryItemKind = "transaction" | "working_request" | "daily_request";

type FinanceHistoryRow = {
  key: string;
  kind: HistoryItemKind;
  type: string;
  sourceRow: Row;
  activityAt: unknown;
  activityDate: unknown;
  activityTime: unknown;
  activity: string;
  category: string;
  amount: number;
  status: string;
  sourceAccount: string;
  destinationAccount: string;
  projectFundId: string;
  projectName: string;
  clientName: string;
  companyName: string;
  submittedBy: string;
  approvedBy: string;
  searchText: string;
  sortAt: number;
};

type ProductionPaymentFormGroup = {
  key: string;
  id: string;
  paymentFormId: string | null;
  controlNumber: string;
  productionJobId: string;
  quotationNo: string;
  projectName: string;
  clientName: string;
  paymentFormStatus: string;
  pdfStoragePath: string;
  pdfFileName: string;
  requestedAt: unknown;
  totalRequested: number;
  requestIds: string[];
  lines: Row[];
  itemCount: number;
  boxMakerCount: number;
};

type HistoryFilters = {
  search: string;
  type: string;
  status: string;
  project: string;
  actor: string;
};

type FundKey = "capital" | "working" | "daily" | "project";
type RequestTab = "waiting" | "returned" | "purchases" | "done";
/** The page of each tab, whose address a purchase request or a form opens under. */
const tabPages: Record<RevisedTab, WorkspacePageView> = {
  funds: "Finance Overview",
  daily_fund: "Finance Overview",
  requests: "Finance Requests",
  approvals: "Finance Approvals",
  projects: "Finance Monitoring",
  commissions: "Finance Commissions",
  history: "Finance Transactions History",
};
/** One thing Accounting still has to finish. */
type TodoItem = { key: string; transaction?: Row };

type RequestLine = {
  description: string;
  category: string;
  amount: string;
};

const localDate = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

const localMonth = () => localDate().slice(0, 7);

const financeMonthWindow = (month: string) => {
  const [year, monthNumber] = month.split("-").map(Number);
  const start = `${month}-01`;
  const nextStart = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  return {
    start,
    end,
    nextStart,
    startAt: new Date(`${start}T00:00:00+08:00`).toISOString(),
    nextStartAt: new Date(`${nextStart}T00:00:00+08:00`).toISOString(),
  };
};

const numberValue = (row: Row | null | undefined, key: string) => {
  const value = Number(row?.[key]);
  return Number.isFinite(value) ? value : 0;
};

const textValue = (row: Row | null | undefined, key: string, fallback = "") => {
  const value = row?.[key];
  return value === null || value === undefined ? fallback : String(value);
};

const timeLabel = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime())
    ? ""
    : new Intl.DateTimeFormat("en-PH", { timeStyle: "short" }).format(parsed);
};

const titleCase = (value: unknown) =>
  String(value ?? "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

const transactionLabel = (row: Row): string => {
  const kind = textValue(row, "transaction_kind");
  if (kind === "project_cash_in") return "Cash In";
  if (kind === "project_cash_out") return textValue(row, "source_purchase_request_id") ? "Purchase" : "Cash Out (Project Fund)";
  if (kind === "project_cash_out_return") return "Purchase money returned";
  if (kind === "commission_payout") return "Commission payout";
  if (kind === "operating_cash_out" && (textValue(row, "source_production_cash_advance_id") || /box maker/i.test(textValue(row, "category")))) return "Box Maker Payroll";
  if (kind === "operating_cash_out") return "Cash Out (Daily Fund)";
  if (kind === "daily_fund_allocation") return "Daily Fund Request (released)";
  if (kind === "daily_fund_return") return "Daily Funds Return";
  if (kind === "working_fund_support") return "Project Fund Request (released)";
  if (kind === "working_fund_repayment") return "Working Funds Repayment";
  if (kind === "capital_contribution") return "Money added to Capital";
  if (kind === "capital_to_working") return "Capital to Working";
  if (kind === "working_to_capital") return "Working to Capital";
  if (kind === "adjustment") return textValue(row, "original_kind") ? "Reversal of " + transactionLabel({ ...row, transaction_kind: row.original_kind }) : "Reversal";
  return titleCase(kind);
};

/** Some entries are saved with a system category that only repeats the entry name, in its older wording. */
const shownCategory = (row: Row) => {
  const category = textValue(row, "category");
  return /^(box maker payment|working fund (repayment|support))$/i.test(category) ? "" : category;
};

const canRequestTransactionRevision = (row: Row) =>
  row.has_active_revision_child !== true
  && !textValue(row, "source_production_cash_advance_id")
  && ["project_cash_in", "project_cash_out", "operating_cash_out", "commission_payout"].includes(textValue(row, "transaction_kind"));

const transactionSourceLabel = (row: Row) => {
  const projectName = textValue(row, "project_name").trim();
  if (projectName) return projectName;
  const kind = entryKind(row);
  if (["operating_cash_out", "daily_fund_allocation", "daily_fund_return"].includes(kind)) return "Daily Fund";
  if (["working_fund_support", "working_fund_repayment", "capital_to_working", "working_to_capital"].includes(kind)) return "Working Funds";
  if (kind === "capital_contribution") return "Capital Funds";
  return "Unassigned";
};

const withProjectContext = (row: Row, projectById: Map<string, Row>): Row => {
  const project = projectById.get(textValue(row, "project_fund_id"));
  return {
    ...row,
    project_name: textValue(row, "project_name") || textValue(project, "project_name"),
    client_name: textValue(row, "client_name") || textValue(project, "client_name"),
    company_name: textValue(row, "company_name") || textValue(project, "company_name"),
    quotation_number: textValue(row, "quotation_number") || textValue(project, "quotation_number"),
  };
};

const compactDescription = (...values: unknown[]) => {
  const seen = new Set<string>();
  return values
    .map((value) => String(value ?? "").trim())
    .filter((value) => {
      if (!value) return false;
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(" · ");
};

const historyTransactionMovement = (row: Row, projectName: string): { sourceAccount: string; destinationAccount: string } => {
  const kind = textValue(row, "transaction_kind");
  if (kind === "adjustment" && textValue(row, "original_kind")) {
    const original = historyTransactionMovement({ ...row, transaction_kind: row.original_kind }, projectName);
    return { sourceAccount: original.destinationAccount, destinationAccount: original.sourceAccount };
  }
  const project = projectName || "Project";
  const expense = textValue(row, "category") || "Expense";
  if (kind === "capital_contribution") return { sourceAccount: "GM", destinationAccount: "Capital Funds" };
  if (kind === "capital_to_working") return { sourceAccount: "Capital Funds", destinationAccount: "Working Funds" };
  if (kind === "working_to_capital") return { sourceAccount: "Working Funds", destinationAccount: "Capital Funds" };
  if (kind === "project_cash_in") return { sourceAccount: textValue(row, "client_name") || "Client", destinationAccount: project };
  if (kind === "project_cash_out") return { sourceAccount: project, destinationAccount: expense };
  if (kind === "project_cash_out_return") return { sourceAccount: "Production", destinationAccount: project };
  if (kind === "commission_payout") return { sourceAccount: project, destinationAccount: "Commission payout" };
  if (kind === "operating_cash_out") return { sourceAccount: "Daily Fund", destinationAccount: /box maker/i.test(textValue(row, "category")) ? "Box Maker Payroll" : expense };
  if (kind === "daily_fund_allocation") return { sourceAccount: "Working Funds", destinationAccount: "Daily Fund" };
  if (kind === "daily_fund_return") return { sourceAccount: "Daily Fund", destinationAccount: "Working Funds" };
  if (kind === "working_fund_support") return { sourceAccount: "Working Funds", destinationAccount: project };
  if (kind === "working_fund_repayment") return { sourceAccount: project, destinationAccount: "Working Funds" };
  if (kind === "adjustment") return { sourceAccount: "Original transaction", destinationAccount: "Reversal adjustment" };
  return { sourceAccount: "Finance ledger", destinationAccount: "Finance ledger" };
};

const monthLabel = (month: string) =>
  new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric" }).format(new Date(month + "-01T00:00:00"));

/** The saved name of the first person recorded; never their raw ID. */
/** Finance sends the user ID as the name when a person has no saved name. */
const knownName = (name: string) => (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name) ? "" : name);

const personName = (row: Row, ...keys: string[]) => {
  const key = keys.find((item) => textValue(row, item + "_name") || textValue(row, item));
  return key ? knownName(textValue(row, key + "_name")) || "Unknown user" : "";
};

/** What an entry is about, shown the same way when reviewing and when viewing it. */
const transactionFacts = (row: Row): Array<[string, ReactNode]> => {
  const facts: Array<[string, ReactNode]> = [
    ["Date", dateLabel(row.transaction_date)],
    [textValue(row, "project_fund_id") ? "Project" : "Fund", compactDescription(transactionSourceLabel(row), row.client_name, row.company_name)],
    ["Category", shownCategory(row)],
    ["Reference", textValue(row, "reference_number")],
    ["Submitted by", compactDescription(personName(row, "submitted_by"), dateLabel(row.submitted_at))],
  ];
  if (textValue(row, "commission_allocation_id")) {
    facts.push(["Commission for", compactDescription(row.commission_recipient_name, commissionRoleLabel(row.commission_allocation_role))]);
  }
  return facts;
};

const commissionStatus = (commission: Row) => {
  const note = textValue(commission, "eligibility_note").toLowerCase();
  if (textValue(commission, "payout_status") === "pending") return { status: "pending", label: "Waiting for GM approval" };
  if (textValue(commission, "payout_status") === "revision_requested") return { status: "revision_requested" };
  if (commission.ready_for_payout) return { status: "ready", label: "Ready for payout" };
  if (note.includes("project balance")) return { status: "pending", label: "Project balance is not enough" };
  if (note.includes("collection")) return { status: "neutral", label: "Waiting for full client payment" };
  return { status: "neutral", label: textValue(commission, "eligibility_note", "Not ready") };
};

type FundRequestRow = { kind: "working" | "daily"; request: Row; date: string };
type ConfirmAction = { title: string; description: string; confirmLabel: string; cancelLabel?: string; run: () => void };

/** Pages through a query, since one request returns a limited number of rows. */
const fetchAllRows = async (
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
) => {
  const pageSize = 500;
  const rows: Row[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const result = await page(offset, offset + pageSize - 1);
    if (result.error) return { data: rows, error: result.error };
    const loaded = (result.data as Row[] | null) ?? [];
    rows.push(...loaded);
    if (loaded.length < pageSize) return { data: rows, error: null };
  }
};

const historyTimestamp = (row: Row, kind: HistoryItemKind) => {
  if (kind === "transaction") {
    return textValue(row, "approved_at") || textValue(row, "submitted_at") || textValue(row, "created_at") || textValue(row, "transaction_date");
  }
  return textValue(row, "requested_at") || textValue(row, "created_at") || textValue(row, "fund_date");
};

const historyDateValue = (row: Row, kind: HistoryItemKind) =>
  kind === "transaction"
    ? textValue(row, "transaction_date") || textValue(row, "created_at")
    : textValue(row, "fund_date") || textValue(row, "requested_at") || textValue(row, "created_at");

const approvalBucket = (transaction: Row): Exclude<ApprovalTab, "all"> => {
  const kind = textValue(transaction, "transaction_kind");
  if (kind === "project_cash_in") return "cash_in";
  if (["working_fund_support", "working_fund_repayment"].includes(kind)) return "working_funds";
  if (["daily_fund_allocation", "daily_fund_return"].includes(kind)) return "daily_fund";
  return "cash_out";
};

type FinanceApprovalItem = {
  id: string;
  kind: ApprovalItemKind;
  bucket: Exclude<ApprovalTab, "all">;
  type: string;
  date: unknown;
  project: string;
  activity: string;
  category: string;
  amount: number;
  requestedBy: string;
  status: string;
  transaction?: Row;
  request?: Row;
  dailyRequest?: Row;
};

const buildApprovalItems = (
  transactions: Row[],
  requests: Row[],
  dailyFundRequests: Row[],
): FinanceApprovalItem[] => [
  ...transactions.map((transaction) => ({
    id: textValue(transaction, "id"),
    kind: "transaction" as const,
    bucket: approvalBucket(transaction),
    date: transaction.transaction_date,
    project: compactDescription(transactionSourceLabel(transaction), transaction.client_name, transaction.company_name),
    type: transactionLabel(transaction),
    activity: shownCategory(transaction) || transactionLabel(transaction),
    category: shownCategory(transaction) || "—",
    amount: numberValue(transaction, "amount"),
    requestedBy: knownName(textValue(transaction, "submitted_by_name")) || "Unknown user",
    status: textValue(transaction, "status"),
    transaction,
  })),
  ...requests.map((request) => ({
    id: textValue(request, "id"),
    kind: "working_request" as const,
    bucket: "working_funds" as const,
    type: "Project Fund Request",
    date: request.requested_at,
    project: compactDescription(textValue(request, "project_name", "Project"), request.client_name, request.company_name),
    activity: textValue(request, "purpose", "Project Fund Request"),
    category: `${textValue(request, "breakdown_line_count", "0")} lines`,
    amount: numberValue(request, "requested_amount"),
    requestedBy: knownName(textValue(request, "requested_by_name")) || "Unknown user",
    status: textValue(request, "status"),
    request,
  })),
  ...dailyFundRequests.map((request) => ({
    id: textValue(request, "id"),
    kind: "daily_request" as const,
    bucket: "daily_fund" as const,
    type: "Daily Fund Request",
    date: request.requested_at ?? request.fund_date,
    project: "Daily Fund",
    activity: textValue(request, "purpose", "Daily Fund Request"),
    category: "Non-project expenses",
    amount: numberValue(request, "requested_amount"),
    requestedBy: knownName(textValue(request, "requested_by_name")) || "Unknown user",
    status: textValue(request, "status"),
    dailyRequest: request,
  })),
].sort((left, right) => {
  const leftTime = new Date(String(left.date ?? "")).getTime();
  const rightTime = new Date(String(right.date ?? "")).getTime();
  return (Number.isFinite(rightTime) ? rightTime : 0) - (Number.isFinite(leftTime) ? leftTime : 0);
});

type CostingGroup = {
  key: string;
  productDescription: string;
  productQuantity: number;
  totalDirectCost: number;
  lines: Row[];
};

const groupCostingLines = (lines: Row[]): CostingGroup[] => {
  const groups = new Map<string, CostingGroup>();
  lines.forEach((line, index) => {
    const key = textValue(line, "quotation_item_id", "product-" + index);
    const existing = groups.get(key);
    if (existing) {
      existing.lines.push(line);
      existing.totalDirectCost = numberValue(line, "product_total_direct_cost") || existing.totalDirectCost;
      return;
    }
    groups.set(key, {
      key,
      productDescription: textValue(line, "product_description", "Product"),
      productQuantity: numberValue(line, "product_quantity"),
      totalDirectCost: numberValue(line, "product_total_direct_cost"),
      lines: [line],
    });
  });
  return [...groups.values()];
};

function MetricCard({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4">{children}</div>;
}

function FinanceCategoryPicker({
  direction,
  value,
  categories,
  canManage,
  open,
  saving,
  onToggle,
  onSelect,
  onAdd,
  onEdit,
  onDelete,
  editor,
  onEditorChange,
  onEditorSave,
}: {
  direction: CategoryDirection;
  value: string;
  categories: Row[];
  canManage: boolean;
  open: boolean;
  saving: boolean;
  onToggle: () => void;
  onSelect: (categoryId: string) => void;
  onAdd: () => void;
  onEdit: (category: Row) => void;
  onDelete: (category: Row) => void;
  /** The category being added or renamed, shown in place of the list. */
  editor: CategoryEditor | null;
  onEditorChange: (editor: CategoryEditor | null) => void;
  onEditorSave: () => void;
}) {
  const directionLabel = direction === "income" ? "Cash In" : "Cash Out";
  const [search, setSearch] = useState("");
  const directionCategories = categories.filter(
    (category) => textValue(category, "direction") === direction,
  );
  const selectedCategory = directionCategories.find(
    (category) => textValue(category, "category_id") === value,
  );
  const normalizedSearch = search.trim().toLowerCase();
  const availableCategories = directionCategories.filter((category) =>
    !normalizedSearch || textValue(category, "name").toLowerCase().includes(normalizedSearch),
  );

  return (
    <div className="relative mt-1">
      <button
        type="button"
        aria-haspopup="listbox"
        data-form-value={value}
        aria-expanded={open || Boolean(editor)}
        disabled={Boolean(editor)}
        onClick={() => {
          if (open) setSearch("");
          onToggle();
        }}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-left text-[11px] text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-accent)]"
      >
        <span className={selectedCategory ? "truncate" : "truncate text-[var(--color-text-disabled)]"}>
          {textValue(selectedCategory, "name", `Select ${directionLabel} category`)}
        </span>
        <ChevronDown size={14} className="shrink-0 text-[var(--color-text-tertiary)]" />
      </button>
      {editor ? (
        <div className="mt-2 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3">
          <div className="text-[11px] font-medium text-[var(--color-text-primary)]">
            {editor.id ? "Edit category name" : "New category name"}
            <input
              autoFocus
              aria-label={editor.id ? "Edit category name" : "New category name"}
              maxLength={100}
              className="input mt-1 w-full"
              value={editor.name}
              onChange={(event) => onEditorChange({ ...editor, name: event.target.value })}
              onKeyDown={(event) => {
                // Enter saves the category, not the form around it.
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!saving && editor.name.trim()) onEditorSave();
              }}
              placeholder={direction === "income" ? "Downpayment, progress payment..." : "Materials, payroll, rent..."}
            />
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="button-secondary text-[11px]" disabled={saving} onClick={() => onEditorChange(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button>
            <button type="button" className="button-primary text-[11px]" disabled={saving || !editor.name.trim()} onClick={onEditorSave}><Save size={14} className="button-icon" aria-hidden="true" />{editor.id ? "Save name" : "Add category"}</button>
          </div>
        </div>
      ) : open ? (
        <div
          role="listbox"
          aria-label={`${directionLabel} categories`}
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1 shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-[var(--color-border)] px-2 py-1.5">
            <span className="text-[10px] font-semibold text-[var(--color-text-secondary)]">
              {canManage ? "Manage categories" : "Categories"}
            </span>
            {canManage ? (
              <button
                type="button"
                aria-label={`Add ${directionLabel} category`}
                title={`Add ${directionLabel} category`}
                onClick={() => {
                  setSearch("");
                  onAdd();
                }}
                disabled={saving}
                className="grid h-7 w-7 place-items-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]"
              >
                <Plus size={14} />
              </button>
            ) : null}
          </div>
          <div className="px-1 pt-1.5">
            <label className="sr-only" htmlFor={`${direction}-finance-category-search`}>
              Search {directionLabel} categories
            </label>
            <div className="relative">
              <Search
                size={13}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]"
              />
              <input
                id={`${direction}-finance-category-search`}
                type="search"
                autoFocus
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search categories..."
                className="input mt-0 min-h-8 w-full !pl-9 !pr-2 text-[11px]"
              />
            </div>
          </div>
          {availableCategories.map((category) => {
            const categoryId = textValue(category, "category_id");
            const categoryName = textValue(category, "name");
            return (
              <div
                key={categoryId}
                className="flex items-center gap-1 border-b border-[var(--color-border)] last:border-b-0"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={value === categoryId}
                  onClick={() => {
                    setSearch("");
                    onSelect(categoryId);
                  }}
                  className={`min-w-0 flex-1 truncate rounded-[var(--radius-control)] px-2 py-2 text-left text-[11px] hover:bg-[var(--color-surface-subtle)] ${value === categoryId ? "font-semibold text-[var(--color-accent-text)]" : "text-[var(--color-text-primary)]"}`}
                >
                  {categoryName}
                </button>
                {canManage ? (
                  <>
                    <button
                      type="button"
                      aria-label={`Edit ${categoryName} category`}
                      title="Edit category"
                      onClick={() => {
                        setSearch("");
                        onEdit(category);
                      }}
                      disabled={saving}
                      className="grid h-7 w-7 place-items-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]"
                    >
                      <Pencil size={13} />
                    </button>
                    {!Boolean(category.is_system) ? (
                      <button
                        type="button"
                        aria-label={`Remove ${categoryName} category`}
                        title="Remove category"
                        onClick={() => {
                          setSearch("");
                          onDelete(category);
                        }}
                        disabled={saving}
                        className="grid h-7 w-7 place-items-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-danger-subtle)] hover:text-[var(--color-danger-text)]"
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            );
          })}
          {!availableCategories.length ? (
            <p className="px-2 py-3 text-[11px] text-[var(--color-text-secondary)]">
              {normalizedSearch ? `No ${directionLabel} categories match your search.` : `No ${directionLabel} categories are configured.`}
            </p>
          ) : null}
        </div>
      ) : null}
      {saving ? <span className="sr-only">Saving category</span> : null}
    </div>
  );
}

/** The receipt of money going out, which may come after the payment. */
function LaterReceiptField({ label, ariaLabel, file, keepsReceipt = false, hint = "You can add this later. Write a note saying why there is no receipt yet.", onChange, onProblem }: {
  label: string;
  ariaLabel: string;
  file: File | null;
  /** A correction without a new image keeps the receipt already on file. */
  keepsReceipt?: boolean;
  hint?: string;
  onChange: (file: File | null) => void;
  onProblem: (message: string) => void;
}) {
  return (
    <div className="sm:col-span-2">
      <span className="block text-[11px] font-medium text-[var(--color-text-primary)]">{label}</span>
      <FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel={ariaLabel} className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={file ? [file] : []} onFilesSelected={(files) => {
        const chosen = files[0] ?? null;
        if (chosen && !isReceiptFile(chosen)) onProblem(receiptProblem);
        else onChange(chosen);
      }} />
      {file ? null : <p className="mt-1 text-[11px] text-[var(--color-text-secondary)]">{keepsReceipt ? "Leave this empty to keep the current receipt." : hint}</p>}
    </div>
  );
}

function LoadFailed({ retry }: { retry: () => void }) {
  return (
    <div className="space-y-3 text-[12px]">
      <p className="text-[var(--color-text-secondary)]">Nothing was changed. Try again to see the latest numbers.</p>
      <button type="button" className="button-secondary inline-flex items-center gap-2" onClick={retry}><RefreshCw size={14} /> Try again</button>
    </div>
  );
}

function PageFormHeading({ title, detail }: { title: string; detail: string }) {
  return (
    <div>
      <h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
      <p className="mt-1 text-[12px] leading-5 text-[var(--color-text-secondary)]">{detail}</p>
    </div>
  );
}

const emptyBoxMakerCashout = {
  projectId: "",
  // Null until Finance chooses, so a project with one form starts with it ticked.
  requestIds: null as string[] | null,
  reference: "",
  note: "",
  receiptFile: null as File | null,
};

const emptyRequestForm = {
  projectId: "",
  purpose: "",
  note: "",
  lines: [{ description: "", category: "", amount: "" }] as RequestLine[],
};

export function FinanceRevisedWorkspace({
  organizationId,
  role,
  isGm,
  internalFinanceEnabled,
  initialTab,
  closedMonth,
  onShowRequests,
  recordPath = null,
  openRecord = () => {},
  closeRecord = () => {},
}: {
  organizationId: string;
  role: string;
  isGm?: boolean;
  internalFinanceEnabled?: boolean;
  initialTab?: RevisedTab | "overview" | "cash_on_hand" | "accounts" | "budget" | "activity_history" | "supplier_costing" | "payables";
  /** The last month of a closed year. The page then only shows that year. */
  closedMonth?: string;
  /** Opens the Requests page, where Accounting follows what it sent. */
  onShowRequests?: () => void;
} & Partial<RecordNavigation>) {
  const client = useMemo(() => createClient(), []);
  const gm = !closedMonth && (isGm ?? ["super_admin", "owner", "admin"].includes(role));
  // GM reviews and posts submitted Finance activity; Accounting & Finance
  // records Cash In/Cash Out and submits fund requests.
  const isAccounting = role === "accountant" || internalFinanceEnabled === true;
  const canOperate = isAccounting && !closedMonth;
  const tab: RevisedTab =
    initialTab === "daily_fund" || initialTab === "approvals" || initialTab === "projects" || initialTab === "commissions" || initialTab === "requests"
      ? initialTab
      : initialTab === "budget"
        ? "requests"
        : initialTab === "accounts" || initialTab === "supplier_costing" || initialTab === "payables"
          ? "projects"
          : initialTab === "activity_history" || initialTab === "history"
            ? "history"
            : "funds";

  const [month, setMonth] = useState(closedMonth ?? localMonth());
  const [financeDataPeriod, setFinanceDataPeriod] = useState<FinanceDataPeriod>("month");
  const [snapshot, setSnapshot] = useState<Row | null>(null);
  const [currentFundBalances, setCurrentFundBalances] = useState<Row | null>(null);
  const [dailySnapshot, setDailySnapshot] = useState<Row | null>(null);
  const [projects, setProjects] = useState<Row[]>([]);
  const [transactions, setTransactions] = useState<Row[]>([]);
  const [boxMakerCashoutRequests, setBoxMakerCashoutRequests] = useState<Row[]>([]);
  const [productionPaymentForms, setProductionPaymentForms] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Row[]>([]);
  const [dailyFundRequests, setDailyFundRequests] = useState<Row[]>([]);
  const [commissionPayables, setCommissionPayables] = useState<Row[]>([]);
  const [requests, setRequests] = useState<Row[]>([]);
  const [openTransactions, setOpenTransactions] = useState<Row[]>([]);
  // Posted entries dated after the month on screen, needed to work out its balances.
  const [laterTransactions, setLaterTransactions] = useState<Row[]>([]);
  // Returned entries and payments without a receipt, whatever their month.
  const [returnedTransactions, setReturnedTransactions] = useState<Row[]>([]);
  const [withoutReceipt, setWithoutReceipt] = useState<Row[]>([]);
  const [receiptTarget, setReceiptTarget] = useState<Row | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [userId, setUserId] = useState("");
  const [openWorkingRequests, setOpenWorkingRequests] = useState<Row[]>([]);
  const [openDailyFundRequests, setOpenDailyFundRequests] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  // Which month (or "all") the numbers on screen belong to.
  const [loadedPeriod, setLoadedPeriod] = useState("");
  const [snapshotMonth, setSnapshotMonth] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [approvalTab, setApprovalTab] = useState<ApprovalTab>("all");
  const [selectedFund, setSelectedFund] = useState<FundKey>("daily");
  const activityRef = useRef<HTMLDivElement>(null);
  const [repayableRequests, setRepayableRequests] = useState<Row[] | null>(null);
  const record = financeRecord(recordPath);
  const purchase = purchaseRecord(recordPath);
  // A purchase request opened from a project keeps that project's page as it was.
  const purchaseParent = purchase ? financeRecord(purchase.parentPath) : null;
  const recordProjectId = (record ?? purchaseParent)?.projectFundId ?? "";
  const [purchaseProjects, setPurchaseProjects] = useState<PurchaseProject[]>([]);
  const [purchasesToCashOut, setPurchasesToCashOut] = useState(0);
  const [budgetFilter, setBudgetFilter] = useState<BudgetFilter>("all");
  const projectPurchases = usePurchaseData<PurchaseProjectDetails>(
    "get_purchase_project",
    recordProjectId ? { p_organization_id: organizationId, p_project_fund_id: recordProjectId } : null,
  );
  const reloadProjectPurchases = projectPurchases.reload;
  const purchaseList = usePurchaseData<PurchaseRequestRow[]>(
    "list_purchase_requests",
    dialog === "purchase_requests" || dialog === "cash_out" ? { p_organization_id: organizationId } : null,
  );
  const waitingPurchases = (purchaseList.data ?? []).filter((request) => request.status === "waiting_finance");
  // Balances on the page follow each refresh.
  const selectedProject = projects.find((project) => textValue(project, "project_fund_id") === recordProjectId && recordProjectId !== "") ?? null;
  const [projectTab, setProjectTab] = useState<"transactions" | "purchases" | "costing">("transactions");
  const [projectEntries, setProjectEntries] = useState<Row[] | null>(null);
  const [entriesError, setEntriesError] = useState<string | null>(null);
  const [loadedCostingLines, setCostingLines] = useState<Row[] | null>(null);
  const costingLines = loadedCostingLines ?? [];
  const [costingError, setCostingError] = useState<string | null>(null);
  const [costingAttempt, setCostingAttempt] = useState(0);
  const detailLoading = loadedCostingLines === null && !costingError;
  const [selectedTransaction, setSelectedTransaction] = useState<Row | null>(null);
  /** The list an entry was opened from, so its details show the same sign as its row. */
  const [transactionView, setTransactionView] = useState<LedgerView>("company");
  const [selectedDailyHistoryRequest, setSelectedDailyHistoryRequest] = useState<Row | null>(null);
  const [selectedRequest, setSelectedRequest] = useState<Row | null>(null);
  const [requestLines, setRequestLines] = useState<Row[] | null>(null);
  const [requestLinesError, setRequestLinesError] = useState<string | null>(null);
  const linesRequestId = useRef("");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [requestTab, setRequestTab] = useState<RequestTab>("waiting");
  const [historyTab, setHistoryTab] = useState<"transactions" | "payment_forms">("transactions");
  const [projectScope, setProjectScope] = useState<"active" | "all">("active");
  const [reviewRequest, setReviewRequest] = useState<Row | null>(null);
  const [reviewDailyFundRequest, setReviewDailyFundRequest] = useState<Row | null>(null);
  const [reviewTransaction, setReviewTransaction] = useState<Row | null>(null);
  const [revisionSource, setRevisionSource] = useState<Row | null>(null);
  const [voidTransaction, setVoidTransaction] = useState<Row | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [paymentFormToReturn, setPaymentFormToReturn] = useState<Row | null>(null);
  const [paymentFormReturnNote, setPaymentFormReturnNote] = useState("");
  const [paymentFormPdfBusyId, setPaymentFormPdfBusyId] = useState<string | null>(null);
  const [repaymentRequest, setRepaymentRequest] = useState<Row | null>(null);
  const [decisionNote, setDecisionNote] = useState("");
  const [approvalAmount, setApprovalAmount] = useState("");
  const [repaymentAmount, setRepaymentAmount] = useState("");
  const [returnReceiptFile, setReturnReceiptFile] = useState<File | null>(null);
  const [dailyFundReturnRequest, setDailyFundReturnRequest] = useState<Row | null>(null);
  const [dailyFundReturnAmount, setDailyFundReturnAmount] = useState("");
  const [dailyFundForm, setDailyFundForm] = useState({
    amount: "",
    date: localDate(),
    purpose: "",
    note: "",
  });
  const [selectedCommission, setSelectedCommission] = useState<Row | null>(null);
  const [commissionForm, setCommissionForm] = useState({
    date: localDate(),
    reference: "",
    note: "",
    receiptFile: null as File | null,
  });
  const [categoryDropdownDirection, setCategoryDropdownDirection] = useState<CategoryDirection | null>(null);
  const [categoryEditor, setCategoryEditor] = useState<CategoryEditor | null>(null);
  const [deleteCategoryTarget, setDeleteCategoryTarget] = useState<Row | null>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const [historyFilters, setHistoryFilters] = useState<HistoryFilters>({
    search: "",
    type: "all",
    status: "all",
    project: "all",
    actor: "all",
  });
  const [paymentFormSearch, setPaymentFormSearch] = useState("");
  const loadRequestVersion = useRef(0);
  const loadsRunning = useRef(0);

  const changeReportingMonth = (nextMonth: string) => {
    // Clearing the field sends an empty month.
    if (nextMonth) setMonth(nextMonth);
  };

  const changeFinanceDataPeriod = (nextPeriod: FinanceDataPeriod) => setFinanceDataPeriod(nextPeriod);

  const [cashIn, setCashIn] = useState({
    projectId: "",
    categoryId: "",
    amount: "",
    date: localDate(),
    reference: "",
    note: "",
    receiptFile: null as File | null,
  });
  const [cashOut, setCashOut] = useState({
    source: "project" as CashOutSource,
    projectId: "",
    categoryId: "",
    amount: "",
    date: localDate(),
    reference: "",
    note: "",
    receiptFile: null as File | null,
  });
  const [boxMakerCashout, setBoxMakerCashout] = useState(emptyBoxMakerCashout);
  const [fundForm, setFundForm] = useState({ amount: "", reference: "", note: "" });
  const [requestForm, setRequestForm] = useState(emptyRequestForm);
  // The forms that are pages of their own. Cancel and Back ask before losing entries.
  const { formRef, rememberStart, requestClose, forgetEntries, discardDialog } = useDiscardGuard<HTMLFormElement>(
    () => closeRecord(record?.parentPath ?? ""),
    true,
  );
  const pageFormProps = {
    ref: formRef,
    onPointerDownCapture: rememberStart,
    onKeyDownCapture: rememberStart,
    onClickCapture: rememberStart,
  };
  /** Leaves a saved form, unless the user already went to another page. */
  const leaveSavedForm = () => {
    if (!record || window.location.pathname !== recordPath) return;
    forgetEntries();
    closeRecord(record.parentPath);
  };
  const openForm = (form: FinanceRecordForm) => {
    setDialog(null);
    openRecord(financeFormPath(tabPages[tab], form));
  };

  const cashInProjects = projects.filter((project) => ["open", "on_hold", "closed"].includes(textValue(project, "project_status")));
  const openProjects = projects.filter((project) => ["open", "on_hold"].includes(textValue(project, "project_status")));
  const projectOption = (project: Row, includeCompleted = false): SearchableOption => {
    const projectName = textValue(project, "project_name");
    const companyName = textValue(project, "company_name");
    const clientName = textValue(project, "client_name");
    const quotationNumber = textValue(project, "quotation_number") || textValue(project, "quotation_no");
    const statusLabel = includeCompleted && textValue(project, "project_status") === "closed" ? "Completed" : "";
    return {
      value: textValue(project, "project_fund_id"),
      label: formatProjectOptionLabel({ quotationNumber, projectName, companyName, clientName }),
      searchText: [projectName, companyName, clientName, quotationNumber, textValue(project, "project_type"), statusLabel].filter(Boolean).join(" "),
    };
  };
  const cashInProjectOptions = cashInProjects.map((project) => projectOption(project, true));
  const openProjectOptions = openProjects.map((project) => projectOption(project));
  const hasActiveRevisionChild = (transaction: Row) => {
    const transactionId = textValue(transaction, "id");
    return Boolean(transactionId) && transactions.some((candidate) =>
      textValue(candidate, "revision_of_transaction_id") === transactionId
      && !["rejected", "voided"].includes(textValue(candidate, "status"))
    );
  };

  // Adds what a list needs but the feed does not hold: project names, the kind
  // of entry a reversal reversed, and whether a correction was already sent.
  const enrichTransactions = useCallback(async (rows: Row[], projectRows: Row[]) => {
    const projectById = new Map(projectRows.map((project) => [textValue(project, "project_fund_id"), project]));
    const kindById = new Map(rows.map((row) => [textValue(row, "id"), textValue(row, "transaction_kind")]));
    const missingOriginals = [...new Set(rows.map((row) => textValue(row, "reversal_of_transaction_id")).filter((id) => id && !kindById.has(id)))];
    const returnedIds = rows.filter((row) => textValue(row, "status") === "revision_requested").map((row) => textValue(row, "id"));
    const revisedIds = new Set<string>();
    // IDs travel in the request address, so they are sent in small groups.
    for (let start = 0; start < missingOriginals.length; start += 100) {
      const { data, error } = await client.from("finance_revised_transaction_feed").select("id, transaction_kind")
        .eq("organization_id", organizationId).in("id", missingOriginals.slice(start, start + 100));
      if (error) return { data: [] as Row[], error };
      (data as Row[]).forEach((row) => kindById.set(textValue(row, "id"), textValue(row, "transaction_kind")));
    }
    for (let start = 0; start < returnedIds.length; start += 100) {
      const { data, error } = await client.from("finance_revised_transaction_feed").select("revision_of_transaction_id, status")
        .eq("organization_id", organizationId).in("revision_of_transaction_id", returnedIds.slice(start, start + 100));
      if (error) return { data: [] as Row[], error };
      (data as Row[]).filter((row) => !["rejected", "voided"].includes(textValue(row, "status")))
        .forEach((row) => revisedIds.add(textValue(row, "revision_of_transaction_id")));
    }
    return {
      error: null,
      data: rows.map((row): Row => {
        const enriched: Row = {
          ...withProjectContext(row, projectById),
          original_kind: kindById.get(textValue(row, "reversal_of_transaction_id")),
          has_active_revision_child: revisedIds.has(textValue(row, "id")),
        };
        return { ...enriched, project_name: transactionSourceLabel(enriched) };
      }),
    };
  }, [client, organizationId]);

  const load = useCallback(async () => {
    const requestVersion = ++loadRequestVersion.current;
    loadsRunning.current += 1;
    setLoading(true);
    setError(null);
    try {
      const monthWindow = financeMonthWindow(month);
      const periodStart = monthWindow.start;
      const periodEnd = monthWindow.end;
      const dataWindow = financeDataPeriod === "month" ? monthWindow : null;
      // A month view also asks for everything still pending or returned, so an
      // older item is never missed by Approvals or by Accounting. Each list below then keeps its own rows.
      const orPending = (column: string, start: string, end: string) =>
        `and(${column}.gte."${start}",${column}.lt."${end}"),status.in.(pending,revision_requested)`;
      const inWindow = (row: Row, column: string) => {
        const value = Date.parse(textValue(row, column));
        return !dataWindow || (column === "requested_at"
          ? value >= Date.parse(dataWindow.startAt) && value < Date.parse(dataWindow.nextStartAt)
          : value >= Date.parse(dataWindow.start) && value < Date.parse(dataWindow.nextStart));
      };
      const isPending = (row: Row) => textValue(row, "status") === "pending";
      const loadTransactions = () => fetchAllRows((from, to) => {
        let query = client
          .from("finance_revised_transaction_feed")
          .select("*")
          .eq("organization_id", organizationId);
        if (dataWindow) {
          query = query.or(orPending("transaction_date", dataWindow.start, dataWindow.nextStart));
        }
        return query
          .order("transaction_date", { ascending: false })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to);
      });
      const loadWorkingRequests = () => fetchAllRows((from, to) => {
        let query = client
          .from("finance_revised_working_fund_request_feed")
          .select("*")
          .eq("organization_id", organizationId);
        if (dataWindow) {
          query = query.or(orPending("requested_at", dataWindow.startAt, dataWindow.nextStartAt));
        }
        return query
          .order("requested_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to);
      });
      const loadDailyFundRequests = () => fetchAllRows((from, to) => {
        let query = client
          .from("finance_revised_daily_fund_request_feed")
          .select("*")
          .eq("organization_id", organizationId);
        if (dataWindow) {
          query = query.or(orPending("fund_date", dataWindow.start, dataWindow.nextStart));
        }
        return query
          .order("fund_date", { ascending: false })
          .order("requested_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to);
      });
      const loadLaterTransactions = (from: string) => fetchAllRows((start, end) => client
        .from("finance_revised_transaction_feed")
        .select("*")
        .eq("organization_id", organizationId)
        .gte("transaction_date", from)
        .in("status", ["approved", "voided"])
        .order("transaction_date", { ascending: false })
        .order("id", { ascending: false })
        .range(start, end));
      const loadWithoutReceipt = () => fetchAllRows((from, to) => client
        .from("finance_revised_transaction_feed")
        .select("*")
        .eq("organization_id", organizationId)
        .in("transaction_kind", ["project_cash_out", "operating_cash_out", "commission_payout"])
        .in("status", ["pending", "approved"])
        .is("receipt_storage_path", null)
        .order("transaction_date", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to));
      const [snapshotResult, currentFundBalancesResult, dailySnapshotResult, projectResult, transactionResult, requestResult, dailyRequestResult, commissionResult, categoryResult, boxMakerCashoutResult, paymentFormsResult, withoutReceiptResult, laterResult, purchaseProjectsResult, purchaseCountsResult] = await Promise.all([
        client.rpc("get_finance_revised_snapshot", {
          p_organization_id: organizationId,
          p_period_start: periodStart,
          p_period_end: periodEnd,
        }),
        client.rpc("get_finance_revised_current_balances", { p_organization_id: organizationId }),
        client.rpc("get_finance_revised_daily_fund_snapshot", { p_organization_id: organizationId }),
        client.rpc("list_finance_revised_projects", { p_organization_id: organizationId }),
        loadTransactions(),
        loadWorkingRequests(),
        loadDailyFundRequests(),
        client.rpc("list_finance_revised_commission_payables", { p_organization_id: organizationId }),
        client.rpc("list_finance_revised_categories", { p_organization_id: organizationId }),
        isAccounting
          ? client.rpc("list_finance_production_box_maker_cashout_requests", { p_organization_id: organizationId })
          : Promise.resolve({ data: [], error: null }),
        isAccounting
          ? client.rpc("list_production_payment_forms", { p_organization_id: organizationId })
          : Promise.resolve({ data: [], error: null }),
        isAccounting ? loadWithoutReceipt() : Promise.resolve({ data: [] as Row[], error: null }),
        dataWindow ? loadLaterTransactions(dataWindow.nextStart) : Promise.resolve({ data: [] as Row[], error: null }),
        client.rpc("list_purchase_projects", { p_organization_id: organizationId }),
        client.rpc("purchase_request_counts", { p_organization_id: organizationId }),
      ]);

    const loadedProjects = (projectResult.data as Row[] | null) ?? [];
    const projectRows = new Map<string, Row>();
    loadedProjects.forEach((project, index) => {
      const key = textValue(project, "project_fund_id")
        || textValue(project, "quotation_id")
        || `project-row-${index}`;
      if (!projectRows.has(key)) projectRows.set(key, project);
    });
    const loadedProjectRows = [...projectRows.values()];
    const [enrichedTransactions, enrichedWithoutReceipt, enrichedLater] = await Promise.all([
      enrichTransactions(transactionResult.data, loadedProjectRows),
      enrichTransactions(withoutReceiptResult.data, loadedProjectRows),
      enrichTransactions(laterResult.data, loadedProjectRows),
    ]);
    if (requestVersion !== loadRequestVersion.current) return;

    const errors = [snapshotResult.error, currentFundBalancesResult.error, dailySnapshotResult.error, projectResult.error, transactionResult.error, requestResult.error, dailyRequestResult.error, commissionResult.error, categoryResult.error, boxMakerCashoutResult.error, paymentFormsResult.error, withoutReceiptResult.error, enrichedTransactions.error, laterResult.error, enrichedLater.error, purchaseProjectsResult.error, purchaseCountsResult.error]
      .filter(Boolean)
      .map((item) => item?.message ?? "Finance data could not be loaded");
    if (errors.length) {
      // Keep the last good numbers; empty ones would read as "no money".
      setError(errors[0]);
      return;
    }
    setLoadedPeriod(dataWindow ? month : "all");
    setSnapshotMonth(month);
    setSnapshot((snapshotResult.data as Row | null) ?? null);
    setCurrentFundBalances((currentFundBalancesResult.data as Row | null) ?? null);
    setDailySnapshot((dailySnapshotResult.data as Row | null) ?? null);
    setProjects(loadedProjectRows);
    setPurchaseProjects((purchaseProjectsResult.data as PurchaseProject[] | null) ?? []);
    setPurchasesToCashOut(numberValue(purchaseCountsResult.data as Row | null, "finance"));
    const projectById = new Map(
      loadedProjectRows.map((project) => [textValue(project, "project_fund_id"), project]),
    );
    const addProject = (row: Row) => withProjectContext(row, projectById);
    const workingRows = requestResult.data.map(addProject);
    setTransactions(enrichedTransactions.data.filter((row) => inWindow(row, "transaction_date")));
    setOpenTransactions(enrichedTransactions.data.filter(isPending));
    setLaterTransactions(enrichedLater.data);
    setReturnedTransactions(enrichedTransactions.data.filter((row) => textValue(row, "status") === "revision_requested" && !row.has_active_revision_child));
    setWithoutReceipt(enrichedWithoutReceipt.data);
    setRequests(workingRows.filter((row) => inWindow(row, "requested_at")));
    setOpenWorkingRequests(workingRows.filter(isPending));
    setDailyFundRequests(dailyRequestResult.data.filter((row) => inWindow(row, "fund_date")));
    setOpenDailyFundRequests(dailyRequestResult.data.filter(isPending));
    setCommissionPayables(((commissionResult.data as Row[] | null) ?? []).map(addProject));
      setCategories((categoryResult.data as Row[] | null) ?? []);
    setBoxMakerCashoutRequests((boxMakerCashoutResult.data as Row[] | null) ?? []);
    setProductionPaymentForms((paymentFormsResult.data as Row[] | null) ?? []);
    } catch (loadError) {
      if (requestVersion !== loadRequestVersion.current) return;
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Accounting and Finance data could not be loaded.",
      );
    } finally {
      loadsRunning.current -= 1;
      if (requestVersion === loadRequestVersion.current) {
        setLoading(false);
      }
    }
  }, [client, enrichTransactions, financeDataPeriod, isAccounting, loadRequestVersion, month, organizationId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  // Only the person who sent an entry can cancel it.
  useEffect(() => {
    let current = true;
    void client.auth.getUser().then(({ data }) => { if (current) setUserId(data.user?.id ?? ""); });
    return () => { current = false; };
  }, [client]);

  // Popups belong to the page they were opened on.
  useEffect(() => () => {
    setDialog(null);
    setRevisionSource(null);
    setCategoryDropdownDirection(null);
    setCategoryEditor(null);
    setDeleteCategoryTarget(null);
    setConfirmAction(null);
    setSelectedTransaction(null);
    setSelectedRequest(null);
    setSelectedDailyHistoryRequest(null);
    setReceiptTarget(null);
    setReviewTransaction(null);
    setVoidTransaction(null);
    setPaymentFormToReturn(null);
    setPaymentFormReturnNote("");
  }, [recordPath]);

  // A form that was left starts empty next time.
  const recordForm = record?.form;
  useEffect(() => {
    if (!recordForm) return;
    return () => {
      forgetEntries();
      setRequestForm(emptyRequestForm);
    };
  }, [forgetEntries, recordForm]);

  // Another project starts from an empty page.
  useEffect(() => () => {
    setProjectTab("transactions");
    setProjectEntries(null);
    setEntriesError(null);
  }, [recordProjectId]);

  useEffect(() => {
    if (!recordProjectId) return;
    let current = true;
    void (async () => {
      const { data, error: loadError } = await client.rpc("list_finance_revised_costing_breakdown", {
        p_organization_id: organizationId,
        p_project_fund_id: recordProjectId,
      });
      if (!current) return;
      setCostingError(loadError?.message ?? null);
      if (!loadError) setCostingLines((data as Row[] | null) ?? []);
    })();
    return () => {
      current = false;
      setCostingLines(null);
      setCostingError(null);
    };
  }, [client, costingAttempt, organizationId, recordProjectId]);

  // Runs again after every refresh, so the entries always match the balance.
  useEffect(() => {
    if (!recordProjectId) return;
    let current = true;
    void (async () => {
      const loaded = await fetchAllRows((from, to) => client
        .from("finance_revised_transaction_feed")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("project_fund_id", recordProjectId)
        .order("transaction_date", { ascending: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        // A project that continued into a new year shows its earlier entries too.
        .setHeader(ANNUAL_AUDIT_HEADER, "all")
        .range(from, to));
      const entries = loaded.error ? loaded : await enrichTransactions(loaded.data, projects);
      if (!current) return;
      setEntriesError(entries.error?.message ?? null);
      if (!entries.error) setProjectEntries(entries.data);
    })().catch((caught) => {
      if (current) setEntriesError(caught instanceof Error ? caught.message : "The transactions could not be loaded.");
    });
    return () => { current = false; };
  }, [client, enrichTransactions, organizationId, projects, recordProjectId]);

  useEffect(() => {
    const refreshWhenVisible = () => {
      // A slow load is left to finish. Starting another would slow both.
      if (document.visibilityState === "visible" && !loadsRunning.current) void load();
    };
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load]);

  const historyRows = useMemo<FinanceHistoryRow[]>(() => {
    const projectById = new Map(
      projects.map((project) => [textValue(project, "project_fund_id"), project]),
    );
    const projectDetails = (row: Row) => {
      const projectFundId = textValue(row, "project_fund_id");
      const project = projectById.get(projectFundId);
      return {
        projectFundId,
        projectName: textValue(project, "project_name") || (projectFundId ? textValue(row, "project_name", "Project") : ""),
        clientName: textValue(project, "client_name") || textValue(row, "client_name"),
        companyName: textValue(project, "company_name") || textValue(row, "company_name"),
      };
    };

    const transactionRows = transactions.map((transaction): FinanceHistoryRow => {
      const details = projectDetails(transaction);
      const projectName = details.projectName || (textValue(transaction, "transaction_kind") === "operating_cash_out" ? "Non-project" : "");
      const movement = historyTransactionMovement(transaction, projectName);
      const activityAt = historyTimestamp(transaction, "transaction");
      const activityDate = historyDateValue(transaction, "transaction");
      const activityTime = textValue(transaction, "approved_at") || textValue(transaction, "submitted_at") || textValue(transaction, "created_at");
      const submittedBy = knownName(textValue(transaction, "submitted_by_name")) || "Unknown user";
      const approvedBy = knownName(textValue(transaction, "approved_by_name")) || (textValue(transaction, "approved_by") ? "Unknown user" : "Pending");
      return {
        key: "transaction-" + textValue(transaction, "id"),
        kind: "transaction",
        type: textValue(transaction, "transaction_kind"),
        sourceRow: transaction,
        activityAt,
        activityDate,
        activityTime,
        activity: transactionLabel(transaction),
        category: shownCategory(transaction),
        amount: numberValue(transaction, "amount"),
        status: entryStatus(transaction),
        sourceAccount: movement.sourceAccount,
        destinationAccount: movement.destinationAccount,
        projectFundId: details.projectFundId,
        projectName,
        clientName: details.clientName,
        companyName: details.companyName,
        submittedBy,
        approvedBy,
        searchText: [
          transactionLabel(transaction),
          textValue(transaction, "category"),
          movement.sourceAccount,
          movement.destinationAccount,
          projectName,
          details.clientName,
          details.companyName,
          submittedBy,
          approvedBy,
          textValue(transaction, "reference_number"),
          textValue(transaction, "note"),
        ].join(" ").toLowerCase(),
        sortAt: new Date(activityAt || activityDate || 0).getTime() || 0,
      };
    });

    const workingRequestRows = requests
      // An approved request is already listed as its money movement.
      .filter((request) => !textValue(request, "support_transaction_id"))
      .map((request): FinanceHistoryRow => {
        const details = projectDetails(request);
        const activityAt = historyTimestamp(request, "working_request");
        const activityDate = historyDateValue(request, "working_request");
        const activityTime = textValue(request, "requested_at") || textValue(request, "created_at");
        const submittedBy = knownName(textValue(request, "requested_by_name")) || "Unknown user";
        const approvedBy = knownName(textValue(request, "approved_by_name")) || (textValue(request, "approved_by") ? "Unknown user" : "Pending");
        return {
          key: "working-request-" + textValue(request, "id"),
          kind: "working_request",
          type: "working_fund_request",
          sourceRow: request,
          activityAt,
          activityDate,
          activityTime,
          activity: "Project Fund Request",
          category: textValue(request, "purpose"),
          amount: numberValue(request, "approved_amount") || numberValue(request, "requested_amount"),
          status: textValue(request, "status", "unknown"),
          sourceAccount: "Working Funds",
          destinationAccount: details.projectName || "Project",
          projectFundId: details.projectFundId,
          projectName: details.projectName,
          clientName: details.clientName,
          companyName: details.companyName,
          submittedBy,
          approvedBy,
          searchText: [
            "Project Fund Request",
            textValue(request, "purpose"),
            details.projectName,
            details.clientName,
            details.companyName,
            submittedBy,
            approvedBy,
          ].join(" ").toLowerCase(),
          sortAt: new Date(activityAt || activityDate || 0).getTime() || 0,
        };
      });

    const dailyRequestRows = dailyFundRequests
      .filter((request) => numberValue(request, "approved_amount") <= 0)
      .map((request): FinanceHistoryRow => {
        const activityAt = historyTimestamp(request, "daily_request");
        const activityDate = historyDateValue(request, "daily_request");
        const activityTime = textValue(request, "requested_at") || textValue(request, "created_at");
        const submittedBy = knownName(textValue(request, "requested_by_name")) || "Unknown user";
        const approvedBy = knownName(textValue(request, "approved_by_name")) || (textValue(request, "approved_by") ? "Unknown user" : "Pending");
        return {
          key: "daily-request-" + textValue(request, "id"),
          kind: "daily_request",
          type: "daily_fund_request",
          sourceRow: request,
          activityAt,
          activityDate,
          activityTime,
          activity: "Daily Fund Request",
          category: textValue(request, "purpose"),
          amount: numberValue(request, "approved_amount") || numberValue(request, "requested_amount"),
          status: textValue(request, "status", "unknown"),
          sourceAccount: "Working Funds",
          destinationAccount: "Daily Fund",
          projectFundId: "",
          projectName: "Non-project",
          clientName: "",
          companyName: "",
          submittedBy,
          approvedBy,
          searchText: [
            "Daily Fund Request",
            textValue(request, "purpose"),
            "Non-project",
            "Working Funds",
            "Daily Fund",
            submittedBy,
            approvedBy,
          ].join(" ").toLowerCase(),
          sortAt: new Date(activityAt || activityDate || 0).getTime() || 0,
        };
      });

    return [...transactionRows, ...workingRequestRows, ...dailyRequestRows].sort((left, right) => right.sortAt - left.sortAt);
  }, [dailyFundRequests, projects, requests, transactions]);

  const filteredHistoryRows = useMemo(() => {
    const search = historyFilters.search.trim().toLowerCase();
    return historyRows.filter((row) => {
      if (search && !row.searchText.includes(search)) return false;
      if (historyFilters.type !== "all" && row.type !== historyFilters.type) return false;
      if (historyFilters.status === "missing_receipt" ? !missingReceipt(row.sourceRow) : historyFilters.status !== "all" && row.status !== historyFilters.status) return false;
      if (historyFilters.project === "non_project" && row.projectFundId) return false;
      if (historyFilters.project !== "all" && historyFilters.project !== "non_project" && row.projectFundId !== historyFilters.project) return false;
      if (historyFilters.actor !== "all" && row.submittedBy !== historyFilters.actor && row.approvedBy !== historyFilters.actor) return false;
      return true;
    });
  }, [historyFilters, historyRows]);

  const historyActorOptions = useMemo(() => [...new Set(historyRows.flatMap((row) => [row.submittedBy, row.approvedBy]).filter(Boolean))].sort(), [historyRows]);

  const refresh = () => {
    reloadProjectPurchases();
    return load();
  };

  const finish = (message: string) => {
    setNotice(message);
    setError(null);
    return refresh();
  };

  const showError = (value: unknown) => {
    const message = value instanceof Error ? value.message
      : value && typeof value === "object" && "message" in value ? String(value.message)
      : typeof value === "string" ? value : "";
    setError(message || "Something went wrong. Please try again.");
    setNotice(null);
  };

  const uploadRevisedReceipt = (file: File) => uploadFinanceReceipt(client, organizationId, file);

  /** Money going out may be sent without a file; its receipt is added later. */
  const callReceiptRpc = async (file: File | null, functionName: string, params: Record<string, unknown>) => {
    if (!file) {
      const { data, error: requestError } = await client.rpc(functionName, params);
      if (requestError) throw new Error(requestError.message);
      return data;
    }
    const receipt = await uploadRevisedReceipt(file);
    try {
      const { data, error: requestError } = await client.rpc(functionName, {
        ...params,
        p_receipt_storage_path: receipt.path,
        p_receipt_file_name: receipt.fileName,
        p_receipt_content_type: receipt.contentType,
        p_receipt_file_size: receipt.fileSize,
      });
      if (requestError) throw new Error(requestError.message);
      return data;
    } catch (caught) {
      await client.storage.from("finance-receipts").remove([receipt.path]);
      throw caught;
    }
  };

  const openReceipt = (path: string) => openFinanceReceipt(client, path).catch(showError);

  const submitReceipt = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!receiptTarget || !receiptFile) {
      showError("Choose the receipt image first.");
      return;
    }
    const replacedPath = textValue(receiptTarget, "receipt_storage_path");
    setSaving(true);
    try {
      await callReceiptRpc(receiptFile, "add_finance_revised_receipt", { p_transaction_id: textValue(receiptTarget, "id") });
      // The replaced file is no longer used; storage refuses if it still is.
      if (replacedPath) await client.storage.from("finance-receipts").remove([replacedPath]);
      setReceiptTarget(null);
      setSelectedTransaction(null);
      finish(replacedPath ? "The receipt was replaced." : "The receipt was added.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const openReceiptForm = (transaction: Row) => {
    setReceiptFile(null);
    setSelectedTransaction(null);
    setReceiptTarget(transaction);
  };

  const cancelEntry = async (kind: ApprovalItemKind, id: string) => {
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("cancel_finance_revised_entry", { p_kind: kind, p_id: id });
      if (requestError) throw new Error(requestError.message);
      setSelectedTransaction(null);
      setSelectedRequest(null);
      setSelectedDailyHistoryRequest(null);
      finish("Cancelled. No balance was changed.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const cancelButton = (kind: ApprovalItemKind, row: Row) =>
    canOperate && userId && textValue(row, "status") === "pending" && textValue(row, kind === "transaction" ? "submitted_by" : "requested_by") === userId ? (
      <button type="button" className="button-secondary text-[11px]" disabled={saving} onClick={() => setConfirmAction({
        title: kind === "transaction" ? "Cancel this entry?" : "Cancel this request?",
        description: "It will no longer wait for GM approval. It stays in the history as Cancelled, and no balance changes.",
        confirmLabel: kind === "transaction" ? "Cancel entry" : "Cancel request",
        cancelLabel: "Keep it",
        run: () => void cancelEntry(kind, textValue(row, "id")),
      })}><Ban size={14} className="button-icon" aria-hidden="true" />{kind === "transaction" ? "Cancel entry" : "Cancel request"}</button>
    ) : null;

  const closeTransactionDialog = () => {
    setDialog(null);
    setRevisionSource(null);
    setCategoryDropdownDirection(null);
    setCategoryEditor(null);
    setDeleteCategoryTarget(null);
    setCashIn((current) => ({ ...current, receiptFile: null }));
    setCashOut((current) => ({ ...current, receiptFile: null }));
  };

  const beginTransactionRevision = (transaction: Row) => {
    const kind = textValue(transaction, "transaction_kind");
    if (!canRequestTransactionRevision(transaction) || hasActiveRevisionChild(transaction)) return;
    setRevisionSource(transaction);
    setError(null);
    if (kind === "project_cash_in") {
      setCashIn({
        projectId: textValue(transaction, "project_fund_id"),
        categoryId: textValue(transaction, "category_id"),
        amount: textValue(transaction, "amount"),
        date: textValue(transaction, "transaction_date", localDate()),
        reference: textValue(transaction, "reference_number"),
        note: textValue(transaction, "note"),
        receiptFile: null,
      });
      setDialog("cash_in");
      return;
    }
    setCashOut({
      source: ["project_cash_out", "commission_payout"].includes(kind) ? "project" : "non_project",
      projectId: ["project_cash_out", "commission_payout"].includes(kind) ? textValue(transaction, "project_fund_id") : "",
      categoryId: textValue(transaction, "category_id"),
      amount: textValue(transaction, "amount"),
      date: textValue(transaction, "transaction_date", localDate()),
      reference: textValue(transaction, "reference_number"),
      note: textValue(transaction, "note"),
      receiptFile: null,
    });
    setDialog("cash_out");
  };

  const handleCashIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const missing = [!cashIn.projectId && "project", !cashIn.categoryId && "category", !(Number(cashIn.amount) > 0) && "amount", !cashIn.receiptFile && "receipt image"].filter(Boolean);
    if (missing.length || !cashIn.receiptFile) {
      showError(`Add the ${missing.join(", ")} before submitting Cash In.`);
      return;
    }
    setSaving(true);
    try {
      await callReceiptRpc(
        cashIn.receiptFile,
        revisionSource ? "resubmit_finance_revised_transaction_with_receipt" : "create_finance_revised_cash_in_with_receipt",
        revisionSource
          ? {
          p_original_transaction_id: textValue(revisionSource, "id"),
          p_project_fund_id: cashIn.projectId,
          p_amount: Number(cashIn.amount),
          p_category_id: cashIn.categoryId,
          p_transaction_date: cashIn.date,
          p_reference_number: cashIn.reference || null,
          p_note: cashIn.note || null,
          }
          : {
          p_organization_id: organizationId,
          p_project_fund_id: cashIn.projectId,
          p_amount: Number(cashIn.amount),
          p_category_id: cashIn.categoryId,
          p_transaction_date: cashIn.date,
          p_reference_number: cashIn.reference || null,
          p_note: cashIn.note || null,
          },
      );
      const wasRevision = Boolean(revisionSource);
      closeTransactionDialog();
      setCashIn({ projectId: "", categoryId: "", amount: "", date: localDate(), reference: "", note: "", receiptFile: null });
      finish(wasRevision ? "Corrected Project Cash In was resubmitted for GM approval." : "Project Cash In was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const openProductionPaymentFormPdf = async (
    form: Row,
    options: { print?: boolean; download?: boolean } = {},
  ) => {
    const storagePath = textValue(form, "pdf_storage_path");
    if (!storagePath) {
      showError("This payment form does not have a PDF attached yet.");
      return;
    }
    const formId = textValue(form, "id");
    setPaymentFormPdfBusyId(formId || null);
    await openStoredProductionPaymentFormPdf(
      storagePath,
      textValue(form, "pdf_file_name") || productionPaymentFormFileName({
        control_number: textValue(form, "control_number", "payment-form"),
        project_name: textValue(form, "project_name", "project"),
      }),
      { ...options, onError: showError },
    );
    setPaymentFormPdfBusyId(null);
  };

  const handleReturnPaymentForm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formId = textValue(paymentFormToReturn, "payment_form_id");
    const note = paymentFormReturnNote.trim();
    if (!formId || !note) {
      showError("Explain what Production needs to correct before returning this form.");
      return;
    }
    setSaving(true);
    try {
      const { error: returnError } = await client.rpc("return_production_payment_form", {
        p_organization_id: organizationId,
        p_form_id: formId,
        p_return_note: note,
      });
      if (returnError) throw new Error(returnError.message);
      setPaymentFormToReturn(null);
      setPaymentFormReturnNote("");
      setBoxMakerCashout((current) => ({
        ...current,
        requestIds: current.requestIds && current.requestIds.filter(
          (requestId) => textValue(boxMakerCashoutRequests.find((request) => textValue(request, "id") === requestId), "payment_form_id") !== formId,
        ),
      }));
      finish(`Payment form ${textValue(paymentFormToReturn, "control_number", "request")} was sent back to Production for revision.`);
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const postBoxMakerCashout = async () => {
    setSaving(true);
    try {
      await callReceiptRpc(boxMakerCashout.receiptFile, "cashout_production_box_maker_payments", {
        p_organization_id: organizationId,
        // A form another person paid or returned is no longer listed, so it is not sent.
        p_request_ids: selectedBoxMakerCashoutRequests.map((request) => textValue(request, "id")),
        p_reference_number: boxMakerCashout.reference.trim() || null,
        p_note: boxMakerCashout.note.trim() || null,
      });
      const formCount = selectedBoxMakerCashoutForms.length;
      setDialog((current) => current === "pay_box_maker" ? null : current);
      await finish(`${formCount} payment form${formCount === 1 ? "" : "s"} cashed out. Daily Fund updated.`);
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const submitBoxMakerCashout = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validBoxMakerCashoutProjectId) {
      showError("Select a project with submitted payment forms before cashing out.");
      return;
    }
    if (!selectedBoxMakerCashoutRequests.length) {
      showError("Select at least one approved Box Maker payment.");
      return;
    }
    if (!boxMakerCashout.reference.trim() && !boxMakerCashout.note.trim()) {
      showError("Enter a reference or note for this Box Maker cashout.");
      return;
    }
    if (!boxMakerCashout.receiptFile && !boxMakerCashout.note.trim()) {
      showError("Add the receipt image, or a note saying why there is no receipt yet.");
      return;
    }
    const dailyFund = numberValue(dailySnapshot, "daily_fund_balance");
    setConfirmAction({
      title: "Cash out these payment forms?",
      description: `${selectedBoxMakerCashoutForms.length} form${selectedBoxMakerCashoutForms.length === 1 ? "" : "s"}, total ${amount(selectedBoxMakerCashoutTotal)}. Daily Fund: ${amount(dailyFund)} to ${amount(dailyFund - selectedBoxMakerCashoutTotal)}. This posts right away.`,
      confirmLabel: "Cash out",
      run: () => void postBoxMakerCashout(),
    });
  };

  // A correction without a new image keeps the receipt already on file.
  const cashOutKeepsReceipt = Boolean(textValue(revisionSource, "receipt_storage_path"));
  const cashOutBudget = cashOut.source === "project" && textValue(revisionSource, "transaction_kind") !== "commission_payout"
    ? purchaseProjects.find((project) => project.project_fund_id === cashOut.projectId && cashOut.projectId !== "" && project.spending_limit > 0)
    : undefined;
  const cashOutOverLimit = cashOutBudget ? Math.max((Number(cashOut.amount) || 0) - cashOutBudget.remaining, 0) : 0;
  const cashOutWaitingPurchases = cashOut.source === "project" && cashOut.projectId
    ? waitingPurchases.filter((request) => request.project_fund_id === cashOut.projectId).length : 0;
  const cashOutNeedsReceiptNote = !cashOut.receiptFile && !cashOutKeepsReceipt;
  const cashOutNoteRequired = cashOutNeedsReceiptNote || cashOutOverLimit > 0;

  const handleCashOut = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const commissionRevision = revisionSource && textValue(revisionSource, "transaction_kind") === "commission_payout";
    const isProjectCashOut = cashOut.source === "project";
    const missing = [isProjectCashOut && !cashOut.projectId && "project", !cashOut.categoryId && !commissionRevision && "category", !(Number(cashOut.amount) > 0) && "amount", !cashOut.note.trim() && (cashOutOverLimit > 0 ? "note with the reason for going over the spending limit" : cashOutNeedsReceiptNote && "receipt image or a note saying why there is none yet")].filter(Boolean);
    if (missing.length) {
      showError(`Add the ${missing.join(", ")} before submitting Cash Out.`);
      return;
    }
    setSaving(true);
    try {
      await callReceiptRpc(
        cashOut.receiptFile,
        revisionSource ? "resubmit_finance_revised_transaction_with_receipt" : "create_finance_revised_cash_out_with_receipt",
        revisionSource
          ? {
          p_original_transaction_id: textValue(revisionSource, "id"),
          p_project_fund_id: isProjectCashOut ? cashOut.projectId : null,
          p_amount: Number(cashOut.amount),
          p_category_id: cashOut.categoryId || null,
          p_transaction_date: cashOut.date,
          p_reference_number: cashOut.reference || null,
          p_note: cashOut.note || null,
          }
          : {
          p_organization_id: organizationId,
          p_project_fund_id: isProjectCashOut ? cashOut.projectId : null,
          p_amount: Number(cashOut.amount),
          p_category_id: cashOut.categoryId,
          p_transaction_date: cashOut.date,
          p_reference_number: cashOut.reference || null,
          p_note: cashOut.note || null,
          },
      );
      const wasRevision = Boolean(revisionSource);
      closeTransactionDialog();
      setCashOut({ source: "project", projectId: "", categoryId: "", amount: "", date: localDate(), reference: "", note: "", receiptFile: null });
      finish(wasRevision ? "Corrected Cash Out was resubmitted for GM approval." : "Cash Out was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const selectCategory = (direction: CategoryDirection, value: string) => {
    if (direction === "income") {
      setCashIn((current) => ({ ...current, categoryId: value }));
    } else {
      setCashOut((current) => ({ ...current, categoryId: value }));
    }
    setCategoryDropdownDirection(null);
  };

  const openCategoryEditor = (direction: CategoryDirection, category?: Row) => {
    setCategoryDropdownDirection(null);
    setCategoryEditor({
      direction,
      id: category ? textValue(category, "category_id") : null,
      name: category ? textValue(category, "name") : "",
    });
    setDeleteCategoryTarget(null);
    setError(null);
  };

  const saveCategory = async () => {
    if (!categoryEditor || !categoryEditor.name.trim()) return;
    const { direction, id, name } = categoryEditor;
    setSaving(true);
    setError(null);
    try {
      const editing = Boolean(id);
      const { data, error: requestError } = editing
        ? await client.rpc("update_finance_revised_category", {
          p_organization_id: organizationId,
          p_category_id: id,
          p_name: name.trim(),
        })
        : await client.rpc("create_finance_revised_category", {
          p_organization_id: organizationId,
          p_direction: direction,
          p_name: name.trim(),
          p_expense_class: direction === "expense" ? "operating" : null,
        });
      if (requestError) throw new Error(requestError.message);

      const savedId = data ? String(data) : "";
      if (!editing && savedId) {
        if (direction === "income") {
          setCashIn((current) => ({ ...current, categoryId: savedId }));
        } else {
          setCashOut((current) => ({ ...current, categoryId: savedId }));
        }
      }
      setCategoryEditor(null);
      setCategoryDropdownDirection(direction);
      setNotice(editing ? "Finance category was renamed." : "Finance category was added.");
      await load();
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const confirmDeleteCategory = async () => {
    if (!deleteCategoryTarget) return;
    const targetId = textValue(deleteCategoryTarget, "category_id");
    const targetName = textValue(deleteCategoryTarget, "name", "Finance category");
    const targetDirection = textValue(deleteCategoryTarget, "direction") as CategoryDirection;
    setSaving(true);
    setError(null);
    try {
      const { data, error: requestError } = await client.rpc("delete_finance_revised_category", {
        p_organization_id: organizationId,
        p_category_id: targetId,
      });
      if (requestError) throw new Error(requestError.message);
      if (textValue(deleteCategoryTarget, "direction") === "income" && cashIn.categoryId === targetId) {
        setCashIn((current) => ({ ...current, categoryId: "" }));
      }
      if (textValue(deleteCategoryTarget, "direction") === "expense" && cashOut.categoryId === targetId) {
        setCashOut((current) => ({ ...current, categoryId: "" }));
      }
      setDeleteCategoryTarget(null);
      setCategoryDropdownDirection(targetDirection);
      setNotice(data === "archived" ? `${targetName} was archived because it is already in use.` : `${targetName} was archived.`);
      await load();
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const submitDailyFundRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (Number(dailyFundForm.amount) <= 0 || !dailyFundForm.purpose.trim()) return;
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("create_finance_revised_daily_fund_request", {
        p_organization_id: organizationId,
        p_requested_amount: Number(dailyFundForm.amount),
        p_fund_date: dailyFundForm.date,
        p_purpose: dailyFundForm.purpose.trim(),
        p_note: dailyFundForm.note || null,
      });
      if (requestError) throw new Error(requestError.message);
      setDialog(null);
      setDailyFundForm({ amount: "", date: localDate(), purpose: "", note: "" });
      finish("Daily Fund Request was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewDailyFundDecision = async (decision: "approved" | "rejected") => {
    if (!reviewDailyFundRequest) return;
    if (decision === "rejected" && !decisionNote.trim()) {
      showError("Add a reason so Finance knows why the request was rejected.");
      return;
    }
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("review_finance_revised_daily_fund_request", {
        p_request_id: textValue(reviewDailyFundRequest, "id"),
        p_decision: decision,
        p_approved_amount: decision === "approved" ? Number(approvalAmount) : null,
        p_decision_note: decisionNote || null,
      });
      if (requestError) throw new Error(requestError.message);
      setReviewDailyFundRequest(null);
      setApprovalAmount("");
      setDecisionNote("");
      finish(decision === "approved" ? "Daily Fund was approved and allocated." : "Daily Fund Request was rejected. Finance can read your reason.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const submitDailyFundReturn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!dailyFundReturnRequest || Number(dailyFundReturnAmount) <= 0) return;
    setSaving(true);
    try {
      await callReceiptRpc(returnReceiptFile, "create_finance_revised_daily_fund_pool_return_with_receipt", {
        p_organization_id: organizationId,
        p_amount: Number(dailyFundReturnAmount),
        p_transaction_date: localDate(),
        p_note: "Daily Fund returned to Working Funds",
      });
      setDailyFundReturnRequest(null);
      setDailyFundReturnAmount("");
      finish("Daily Funds Return was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const openCommissionPayout = (commission: Row) => {
    setSelectedCommission(commission);
    setCommissionForm({ date: localDate(), reference: "", note: "", receiptFile: null });
  };

  const submitCommissionPayout = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedCommission) return;
    if (!commissionForm.receiptFile && !commissionForm.note.trim()) {
      showError("Add the receipt image, or a note saying why there is no receipt yet.");
      return;
    }
    setSaving(true);
    try {
      await callReceiptRpc(commissionForm.receiptFile, "create_finance_revised_commission_payout_with_receipt", {
        p_organization_id: organizationId,
        p_commission_allocation_id: textValue(selectedCommission, "allocation_id"),
        p_transaction_date: commissionForm.date,
        p_reference_number: commissionForm.reference || null,
        p_note: commissionForm.note || null,
      });
      setSelectedCommission(null);
      setCommissionForm({ date: localDate(), reference: "", note: "", receiptFile: null });
      finish("Commission payout was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const requestWorkingFundsForPurchase = (projectFundId: string, shortage: number) => {
    const projectName = textValue(projects.find((project) => textValue(project, "project_fund_id") === projectFundId), "project_name", "Selected project");
    setRequestForm({
      projectId: projectFundId,
      purpose: `Purchase request - ${projectName}`,
      note: "Project balance is not enough for the purchase request.",
      lines: [{ description: `Purchase request - ${projectName}`, category: "Materials", amount: String(shortage) }],
    });
    openForm("request-working-funds");
  };

  const requestWorkingFundsForCommission = (commission: Row) => {
    const projectName = textValue(commission, "project_name", "Selected project");
    const recipientName = textValue(commission, "recipient_name", "Sales & Pricing Officer");
    setRequestForm({
      projectId: textValue(commission, "project_fund_id"),
      purpose: `Commission payout - ${projectName}`,
      note: `Project balance is insufficient for the ${recipientName} commission payout.`,
      lines: [{
        description: `Commission payout - ${recipientName}`,
        category: "Commission",
        amount: String(numberValue(commission, "commission_amount")),
      }],
    });
    openForm("request-working-funds");
  };

  const openFundDialog = (kind: "capital" | "add_working" | "transfer" | "return_capital") => {
    setFundForm({ amount: "", reference: "", note: "" });
    setDialog(kind);
  };

  const capitalBalance = numberValue(currentFundBalances, "capital_funds");
  const workingBalance = numberValue(currentFundBalances, "working_funds");
  const fundMoves = {
    capital: {
      rpc: "create_finance_revised_capital_contribution",
      title: "Add Capital Funds", action: "Add Capital Funds", icon: <Plus size={14} className="button-icon" aria-hidden="true" />,
      balanceLabel: "Capital Funds now", afterLabel: "After adding", balance: capitalBalance, direction: 1,
      confirmTitle: "Add Capital Funds?", done: "Capital Funds were added to the ledger.",
      effect: (value: number) => `Capital Funds: ${amount(capitalBalance)} to ${amount(capitalBalance + value)}.`,
    },
    add_working: {
      rpc: "create_finance_revised_capital_contribution",
      title: "Add Working Funds", action: "Add Working Funds", icon: <Plus size={14} className="button-icon" aria-hidden="true" />,
      balanceLabel: "Working Funds now", afterLabel: "After adding", balance: workingBalance, direction: 1,
      confirmTitle: "Add Working Funds?", done: "The money was added and is ready to use in Working Funds.",
      effect: (value: number) => `Working Funds: ${amount(workingBalance)} to ${amount(workingBalance + value)}. History shows it added to Capital, then moved to Working.`,
    },
    transfer: {
      rpc: "create_finance_revised_capital_to_working",
      title: "Transfer Capital to Working Funds", action: "Transfer funds", icon: <ArrowRightLeft size={14} className="button-icon" aria-hidden="true" />,
      balanceLabel: "Capital Funds now", afterLabel: "After transfer", balance: capitalBalance, direction: -1,
      confirmTitle: "Transfer to Working Funds?", done: "Capital Funds were transferred to Working Funds.",
      effect: (value: number) => `Capital Funds: ${amount(capitalBalance)} to ${amount(capitalBalance - value)}. Working Funds: ${amount(workingBalance)} to ${amount(workingBalance + value)}.`,
    },
    return_capital: {
      rpc: "create_finance_revised_working_to_capital",
      title: "Return Working Funds to Capital Funds", action: "Return funds", icon: <Undo2 size={14} className="button-icon" aria-hidden="true" />,
      balanceLabel: "Working Funds now", afterLabel: "After return", balance: workingBalance, direction: -1,
      confirmTitle: "Return to Capital Funds?", done: "Working Funds were returned to Capital Funds.",
      effect: (value: number) => `Working Funds: ${amount(workingBalance)} to ${amount(workingBalance - value)}. Capital Funds: ${amount(capitalBalance)} to ${amount(capitalBalance + value)}.`,
    },
  };
  const fundMove = dialog === "capital" || dialog === "add_working" || dialog === "transfer" || dialog === "return_capital" ? fundMoves[dialog] : null;

  const submitFundMove = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = Number(fundForm.amount);
    if (!fundMove || !(value > 0)) return;
    if (!fundForm.note.trim()) {
      showError("Add a note so this fund movement can be traced.");
      return;
    }
    if (fundMove.direction < 0 && value > fundMove.balance) {
      showError(`The amount is more than the available balance of ${amount(fundMove.balance)}.`);
      return;
    }
    setConfirmAction({
      title: fundMove.confirmTitle,
      description: `Amount: ${amount(value)}. ${fundMove.effect(value)}`,
      confirmLabel: fundMove.action,
      run: () => void postFundMove(fundMove.rpc, value, fundMove.done, dialog === "add_working"),
    });
  };

  const postFundMove = async (rpc: string, value: number, done: string, thenMoveToWorking = false) => {
    setSaving(true);
    try {
      const entry = {
        p_organization_id: organizationId,
        p_amount: value,
        p_reference_number: fundForm.reference.trim() || null,
        p_note: fundForm.note.trim(),
      };
      const { error: requestError } = await client.rpc(rpc, entry);
      if (requestError) throw new Error(requestError.message);
      // The first step is saved from here on, so the form closes either way
      // and the same money cannot be added twice.
      setDialog(null);
      if (thenMoveToWorking) {
        const { error: moveError } = await client.rpc("create_finance_revised_capital_to_working", entry);
        if (moveError) {
          void load();
          showError(`${amount(value)} was added to Capital, but it was not moved to Working. Do not add it again. Use Move money, then Capital to Working.`);
          return;
        }
      }
      finish(done);
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const handleRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const lines = requestForm.lines
      .map((line) => ({
        description: line.description.trim(),
        category: line.category.trim() || "Project expense",
        amount: Number(line.amount),
      }))
      .filter((line) => line.description && line.amount > 0);
    if (!requestForm.projectId || !requestForm.purpose.trim() || !lines.length) return;
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("create_finance_working_fund_request", {
        p_organization_id: organizationId,
        p_project_fund_id: requestForm.projectId,
        p_purpose: requestForm.purpose.trim(),
        p_note: requestForm.note || null,
        p_lines: lines,
      });
      if (requestError) throw new Error(requestError.message);
      leaveSavedForm();
      await finish("Project Fund Request was submitted to the GM.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewRequestDecision = async (decision: "approved" | "rejected") => {
    if (!reviewRequest) return;
    if (decision === "rejected" && !decisionNote.trim()) {
      showError("Add a reason so Finance knows why the request was rejected.");
      return;
    }
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("review_finance_revised_working_fund_request", {
        p_request_id: textValue(reviewRequest, "id"),
        p_decision: decision,
        p_approved_amount: decision === "approved" ? Number(approvalAmount || textValue(reviewRequest, "requested_amount")) : null,
        p_decision_note: decisionNote || null,
      });
      if (requestError) throw new Error(requestError.message);
      setReviewRequest(null);
      setDecisionNote("");
      setApprovalAmount("");
      finish(decision === "approved" ? "Project Fund Request was approved and transferred." : "Project Fund Request was rejected. Finance can read your reason.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewTransactionDecision = async (decision: "approved" | "revision_requested" | "rejected") => {
    if (!reviewTransaction) return;
    if (decision !== "approved" && !decisionNote.trim()) {
      showError(new Error(decision === "rejected" ? "Add a reason so Finance knows why the entry was rejected." : "A revision note is required so Finance knows what to correct."));
      return;
    }
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("review_finance_revised_transaction", {
        p_transaction_id: textValue(reviewTransaction, "id"),
        p_decision: decision,
        p_decision_note: decisionNote || null,
      });
      if (requestError) throw new Error(requestError.message);
      setReviewTransaction(null);
      setDecisionNote("");
      finish(decision === "approved" ? "Finance transaction was approved and posted." : decision === "rejected" ? "The entry was rejected. Finance can read your reason." : "Revision requested. The original transaction remains in the audit history.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const submitVoid = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!voidTransaction || !voidReason.trim()) return;
    const isCapitalContribution = textValue(voidTransaction, "transaction_kind") === "capital_contribution";
    const isCapitalTransfer = textValue(voidTransaction, "transaction_kind") === "capital_to_working";
    const isWorkingReturn = textValue(voidTransaction, "transaction_kind") === "working_to_capital";
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("void_finance_revised_transaction", {
        p_transaction_id: textValue(voidTransaction, "id"),
        p_reason: voidReason.trim(),
      });
      if (requestError) throw new Error(requestError.message);
      setVoidTransaction(null);
      setVoidReason("");
      finish(
        isCapitalContribution
          ? "Capital Funds were removed with an audited adjustment."
          : isCapitalTransfer
            ? "Capital to Working Funds transfer was reversed with an audited adjustment."
            : isWorkingReturn
              ? "Working Funds to Capital Funds transfer was reversed with an audited adjustment."
            : "Finance transaction was reversed with an audited adjustment.",
      );
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const loadRequestLines = async (request: Row) => {
    const requestId = textValue(request, "id");
    linesRequestId.current = requestId;
    setRequestLines(null);
    setRequestLinesError(null);
    const { data, error: requestError } = await client
      .from("finance_working_fund_request_lines")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("request_id", requestId)
      .order("sort_order");
    if (linesRequestId.current !== requestId) return;
    setRequestLinesError(requestError?.message ?? null);
    setRequestLines((data as Row[] | null) ?? []);
  };

  const openRequest = async (request: Row) => {
    setSelectedRequest(request);
    await loadRequestLines(request);
  };

  /** The request behind an entry may be from a month that is not on screen. */
  const openLinkedRequest = async (kind: "working" | "daily", requestId: string) => {
    let request = (kind === "working" ? requests : dailyFundRequests).find((item) => textValue(item, "id") === requestId);
    if (!request) {
      const { data, error: requestError } = await client
        .from(kind === "working" ? "finance_revised_working_fund_request_feed" : "finance_revised_daily_fund_request_feed")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("id", requestId)
        .maybeSingle();
      if (requestError || !data) {
        showError(requestError ?? "The request could not be found.");
        return;
      }
      request = data as Row;
    }
    setSelectedTransaction(null);
    if (kind === "working") void openRequest(request);
    else setSelectedDailyHistoryRequest(request);
  };

  /** The balance an entry changes once it is approved. */
  const transactionImpact = (transaction: Row) => {
    const usesProject = belongsToView(transaction, "project");
    const project = projects.find((item) => textValue(item, "project_fund_id") === textValue(transaction, "project_fund_id"));
    const current = usesProject ? numberValue(project, "available_balance") : numberValue(dailySnapshot, "daily_fund_balance");
    const movement = entryMovement(transaction, usesProject ? "project" : "daily");
    return {
      currentLabel: usesProject ? "Project balance now" : "Daily Fund now",
      current,
      afterLabel: "After approval",
      after: current + movement.in - movement.out,
    };
  };

  /** Support that finished projects can return, whatever month it was given. */
  const loadRepayableRequests = async () => {
    setRepayableRequests(null);
    const loaded = await fetchAllRows((from, to) => client
      .from("finance_revised_working_fund_request_feed")
      .select("*")
      .eq("organization_id", organizationId)
      .in("status", ["approved", "partially_repaid"])
      .order("requested_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to));
    if (loaded.error) return loaded.error;
    const projectById = new Map(projects.map((project) => [textValue(project, "project_fund_id"), project]));
    setRepayableRequests(loaded.data.map((request) => withProjectContext(request, projectById)).filter(canRepay));
    return null;
  };

  // Without an answer the choice has no badge. Opening it loads again and reports the problem.
  const openRecordMoney = () => {
    setDialog("record");
    void loadRepayableRequests();
  };

  const openReturnSupport = async () => {
    setDialog("return_support");
    const error = await loadRepayableRequests();
    if (!error) return;
    setDialog((current) => current === "return_support" ? null : current);
    showError(error);
  };

  const openCashOut = () => {
    setCashOut((current) => ({ ...current, source: "project" }));
    setDialog("cash_out");
  };

  const openDailyFundReturn = () => {
    setDialog(null);
    setReturnReceiptFile(null);
    setDailyFundReturnRequest({});
    setDailyFundReturnAmount(String(numberValue(dailySnapshot, "daily_fund_balance")));
  };

  const openPayBoxMaker = () => {
    setBoxMakerCashout(emptyBoxMakerCashout);
    setDialog("pay_box_maker");
  };

  const startRepayment = (request: Row) => {
    setDialog(null);
    setReturnReceiptFile(null);
    setRepaymentRequest(request);
    const project = projects.find((item) => textValue(item, "project_fund_id") === textValue(request, "project_fund_id"));
    const clientAvailableBalance = Math.max(
      numberValue(project, "client_cash_in") - numberValue(project, "cash_out") - numberValue(project, "working_fund_repaid"),
      0,
    );
    setRepaymentAmount(String(Math.min(
      numberValue(request, "outstanding_amount") || numberValue(request, "approved_amount") || numberValue(request, "requested_amount"),
      clientAvailableBalance,
    )));
  };

  const submitRepayment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!repaymentRequest || Number(repaymentAmount) <= 0) return;
    setSaving(true);
    try {
      await callReceiptRpc(returnReceiptFile, "create_finance_revised_repayment_with_receipt", {
        p_request_id: textValue(repaymentRequest, "id"),
        p_amount: Number(repaymentAmount),
        p_transaction_date: localDate(),
        p_note: "Completed project Working Fund repayment",
      });
      setRepaymentRequest(null);
      setRepaymentAmount("");
      finish("Working Funds Repayment was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const generateProjectPdf = async () => {
    if (!selectedProject) return;
    if (costingError || !projectEntries) {
      showError(new Error("Wait for the transactions and costing to load before generating the project PDF."));
      return;
    }
    setSaving(true);
    try {
      const blob = await pdf(
        <FinanceProjectPdf
          project={selectedProject}
          costingLines={costingLines}
          activities={projectEntries}
        />,
      ).toBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "project-finance-" + textValue(selectedProject, "project_name").replace(/[^a-z0-9]+/gi, "-").toLowerCase() + ".pdf";
      link.click();
      URL.revokeObjectURL(url);
      setNotice("Project Finance PDF was generated.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const openWorkingReview = (request: Row) => {
    setReviewRequest(request);
    setApprovalAmount(textValue(request, "requested_amount"));
    setDecisionNote("");
    void loadRequestLines(request);
  };
  const openDailyReview = (request: Row) => {
    setReviewDailyFundRequest(request);
    setApprovalAmount(textValue(request, "requested_amount"));
    setDecisionNote("");
  };
  const openPurchase = (requestId: string) => openRecord(financePurchasePath(
    recordPath && record?.projectFundId ? recordPath : workspacePagePath(tabPages[tab]) ?? "",
    requestId,
  ));
  const openTransactionReview = (transaction: Row, view: LedgerView = "company") => {
    // The GM decides on a purchase with its items and costing on screen.
    // Returned purchase money is a plain amount, so it keeps the popup.
    if (textValue(transaction, "source_purchase_request_id") && textValue(transaction, "transaction_kind") === "project_cash_out") {
      openPurchase(textValue(transaction, "source_purchase_request_id"));
      return;
    }
    setReviewTransaction(transaction);
    setTransactionView(view);
    setDecisionNote("");
  };
  // Pending work is listed whatever its month, so nothing waits unseen.
  const pendingItems = buildApprovalItems(openTransactions, openWorkingRequests, openDailyFundRequests);

  const openTransaction = (transaction: Row, view: LedgerView = "company") => {
    setTransactionView(view);
    setSelectedTransaction(transaction);
  };

  const activityTableProps = {
    canApprove: gm,
    onOpen: openTransaction,
    onReview: openTransactionReview,
    onRevise: canOperate ? beginTransactionRevision : undefined,
    onAddReceipt: canOperate ? openReceiptForm : undefined,
  };

  const financeDataPeriodControl = (
    <div className="flex items-end gap-2">
      <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
        <span>Month</span>
        <input className="input mt-1 min-h-9" type="month" value={month} disabled={financeDataPeriod === "all"} onChange={(event) => changeReportingMonth(event.target.value)} />
      </label>
      <button type="button" className={"button-secondary min-h-9 whitespace-nowrap text-[11px] " + (financeDataPeriod === "all" ? "border-[var(--color-accent-border)] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]" : "")} aria-pressed={financeDataPeriod === "all"} onClick={() => changeFinanceDataPeriod(financeDataPeriod === "all" ? "month" : "all")}>
        All time
      </button>
    </div>
  );

  const boxMakerPaymentFormGroups = useMemo<ProductionPaymentFormGroup[]>(() => {
    const groups = new Map<string, ProductionPaymentFormGroup>();
    boxMakerCashoutRequests.forEach((request) => {
      const requestId = textValue(request, "id");
      if (!requestId) return;
      const paymentFormId = textValue(request, "payment_form_id") || null;
      if (!paymentFormId) return;
      const key = paymentFormId;
      const current = groups.get(key) ?? {
        key,
        id: paymentFormId || requestId,
        paymentFormId,
        controlNumber: textValue(request, "control_number"),
        productionJobId: textValue(request, "production_job_id"),
        quotationNo: textValue(request, "quotation_no", "Project"),
        projectName: textValue(request, "project_name"),
        clientName: textValue(request, "client_name"),
        paymentFormStatus: textValue(request, "payment_form_status", "legacy"),
        pdfStoragePath: textValue(request, "pdf_storage_path"),
        pdfFileName: textValue(request, "pdf_file_name"),
        requestedAt: request.requested_at,
        totalRequested: 0,
        requestIds: [],
        lines: [],
        itemCount: 0,
        boxMakerCount: 0,
      };
      current.lines.push(request);
      current.requestIds.push(requestId);
      current.totalRequested += numberValue(request, "payment_amount");
      current.itemCount = current.lines.length;
      current.boxMakerCount = new Set(current.lines.map((line) => textValue(line, "assignment_id"))).size;
      groups.set(key, current);
    });
    return [...groups.values()].sort((left, right) =>
      String(right.requestedAt ?? "").localeCompare(String(left.requestedAt ?? "")),
    );
  }, [boxMakerCashoutRequests]);
  const boxMakerCashoutProjectOptions = useMemo<SearchableOption[]>(() => {
    const projectsById = new Map<string, SearchableOption>();
    boxMakerPaymentFormGroups.forEach((form) => {
      if (!form.productionJobId || projectsById.has(form.productionJobId)) return;
      const label = formatProjectOptionLabel({
        quotationNumber: form.quotationNo,
        projectName: form.projectName,
        clientName: form.clientName,
      });
      projectsById.set(form.productionJobId, {
        value: form.productionJobId,
        label,
        searchText: [form.quotationNo, form.projectName, form.clientName].filter(Boolean).join(" "),
      });
    });
    return [...projectsById.values()].sort((left, right) => left.label.localeCompare(right.label));
  }, [boxMakerPaymentFormGroups]);

  const periodLoaded = loadedPeriod === (financeDataPeriod === "all" ? "all" : month) && snapshotMonth === month;
  const projectFundsTotal = projects.reduce((total, project) => total + numberValue(project, "available_balance"), 0);
  const funds: Array<{ key: FundKey; label: string; detail: string; balance: number }> = [
    { key: "capital", label: "Capital", detail: "Reserve money", balance: numberValue(currentFundBalances, "capital_funds") },
    { key: "working", label: "Working", detail: "Ready to use", balance: numberValue(currentFundBalances, "working_funds") },
    { key: "daily", label: "Daily", detail: "Expenses and Box Makers", balance: numberValue(dailySnapshot, "daily_fund_balance") },
    { key: "project", label: "Projects", detail: "Money for client projects", balance: projectFundsTotal },
  ];

  const openPendingItem = (item: FinanceApprovalItem) => {
    if (item.transaction) openTransaction(item.transaction);
    else if (item.request) void openRequest(item.request);
    else if (item.dailyRequest) setSelectedDailyHistoryRequest(item.dailyRequest);
  };

  const renderFunds = () => {
    const fund = funds.find((item) => item.key === selectedFund) ?? funds[0];
    const fundTransactions = transactions.filter((transaction) => belongsToView(transaction, fund.key));
    const balances = fundRunningBalances(fundTransactions, fund.key, fund.balance, laterTransactions);
    const allTime = financeDataPeriod === "all";
    const todo: TodoItem[] = [
      ...(boxMakerPaymentFormGroups.length ? [{ key: "box-makers" }] : []),
      ...[...returnedTransactions, ...withoutReceipt].map((transaction) => ({ key: textValue(transaction, "id"), transaction })),
    ];

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? "animate-spin" : undefined} /> Refresh</button>
            {canOperate ? <button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => setDialog("request")}><Send size={14} /> Request Fund</button> : null}
            {gm ? <button type="button" className="button-primary inline-flex items-center gap-2" onClick={() => setDialog("move")}><ArrowRightLeft size={14} /> Move money</button> : null}
            {canOperate ? <button type="button" className="button-primary inline-flex items-center gap-2" onClick={openRecordMoney}><Plus size={14} /> Record Transaction</button> : null}
        </div>

        <section aria-label="Total money" className="grid rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] sm:grid-cols-2">
          <div className="min-w-0 p-4 sm:p-5">
            <h2 className="text-[12px] font-semibold text-[var(--color-text-primary)]">Total money</h2>
            <p className="mt-1 break-words font-bold leading-tight tracking-tight tabular-nums text-[var(--color-text-primary)]" style={{ fontSize: "clamp(22px, 2.4vw, 28px)" }}>{amount(funds.reduce((total, item) => total + item.balance, 0))}</p>
          </div>
          <div className="min-w-0 border-t border-[var(--color-border)] p-4 sm:border-l sm:border-t-0 sm:p-5">
            <h3 className="text-[12px] font-semibold text-[var(--color-text-primary)]">{monthLabel(month)}</h3>
            <dl className="mt-1 grid grid-cols-2 gap-3">
              {([["Clients paid", Number(snapshot?.period_cash_in) || 0], ["Spent", -(Number(snapshot?.period_cash_out) || 0)]] as const).map(([label, change]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-[11px] leading-4 text-[var(--color-text-secondary)]">{label}</dt>
                  <dd className={"break-words text-[15px] font-semibold tabular-nums " + (change > 0 ? "text-[var(--color-success-text)]" : change < 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-text-primary)]")}>{change > 0 ? "+" : change < 0 ? "−" : ""}{amount(Math.abs(change))}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" role="group" aria-label="Funds">
          {funds.map((item) => {
            const selected = item.key === fund.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setSelectedFund(item.key);
                  activityRef.current?.scrollIntoView({ block: "nearest" });
                }}
                className={"min-w-0 rounded-lg border bg-[var(--color-surface)] p-3 text-left transition-colors sm:p-4 " + (selected ? "border-[var(--color-accent)] ring-1 ring-[var(--color-accent)]" : "border-[var(--color-border)] hover:border-[var(--color-border-strong)]")}
              >
                <span className="block text-[12px] font-semibold text-[var(--color-text-primary)]">{item.label}</span>
                <span className={"mt-1 block break-words font-bold leading-tight tracking-tight tabular-nums " + (item.balance < 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-text-primary)]")} style={{ fontSize: "clamp(18px, 2vw, 24px)" }}>{amount(item.balance)}</span>
                <span className="mt-1 block text-[11px] leading-4 text-[var(--color-text-secondary)]">{item.detail}</span>
              </button>
            );
          })}
        </div>

        {canOperate ? (
          <Panel title={`To do${todo.length ? ` (${todo.length})` : ""}`}>
            {todo.length ? (
              <FinanceTable
                label="To do"
                rows={todo}
                pageSize={5}
                rowKey={(item) => item.key}
                columns={[
                  { label: "Date", cell: ({ transaction }) => transaction ? dateLabel(transaction.transaction_date) : null },
                  { label: "Description", card: "title", cell: ({ transaction }) => transaction
                    ? <EntryDescription title={transactionLabel(transaction)} lines={[shownCategory(transaction), textValue(transaction, "project_name")]} />
                    : <EntryDescription title="Box Makers to pay" lines={[`${boxMakerPaymentFormGroups.length} payment ${boxMakerPaymentFormGroups.length === 1 ? "form" : "forms"} from Production`]} /> },
                  { label: "What to do", card: "status", cell: ({ transaction }) => !transaction
                    ? <FinanceStatus status="pending" label="Ready to pay" />
                    : missingReceipt(transaction) ? <FinanceStatus status="pending" label="No receipt yet" /> : <FinanceStatus status={transaction.status} /> },
                  { label: "Amount", align: "right", cell: ({ transaction }) => <strong>{amount(transaction ? transaction.amount : boxMakerPaymentFormGroups.reduce((total, form) => total + form.totalRequested, 0))}</strong> },
                ]}
                actions={({ transaction }) => !transaction ? <RowButton primary label="Pay" onClick={openPayBoxMaker} /> : (
                  <>
                    <RowButton label="Open" onClick={() => openTransaction(transaction)} />
                    {missingReceipt(transaction) ? <RowButton primary label="Add receipt" onClick={() => openReceiptForm(transaction)} /> : <RowButton primary label="Correct & resubmit" onClick={() => beginTransactionRevision(transaction)} />}
                  </>
                )}
              />
            ) : <EmptyState>Nothing to do. All caught up.</EmptyState>}
            {!gm && pendingItems.length ? (
              <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] px-4 py-2.5 text-[12px] text-[var(--color-text-secondary)] sm:px-5">
                <span>{pendingItems.length} {pendingItems.length === 1 ? "item is" : "items are"} waiting for GM approval. Balances change only after approval.</span>
                {onShowRequests ? <button type="button" className="button-secondary text-[11px]" onClick={onShowRequests}>View requests</button> : null}
              </div>
            ) : null}
          </Panel>
        ) : null}

        <div ref={activityRef} className="scroll-mt-20">
          <Panel title={`${fund.label} activity`} action={financeDataPeriodControl}>
            {/* Until the chosen period arrives, the rows still belong to the previous one. */}
            {!periodLoaded ? <LoadingState variant="section" label="Loading activity..." /> : <ActivityTable
              key={fund.key}
              transactions={fundTransactions}
              view={fund.key}
              fund={{ balances, startLabel: allTime ? "Start" : "Start of month", endLabel: allTime || month === (closedMonth ?? localMonth()) ? closedMonth ? "Closing balance" : "Balance now" : "End of month" }}
              {...activityTableProps}
            />}
          </Panel>
        </div>
      </div>
    );
  };

  const fundRequestRows: FundRequestRow[] = [
    ...requests.map((request) => ({ kind: "working" as const, request, date: textValue(request, "requested_at") })),
    ...dailyFundRequests.map((request) => ({ kind: "daily" as const, request, date: textValue(request, "requested_at") || textValue(request, "fund_date") })),
  ].sort((left, right) => (Date.parse(right.date) || 0) - (Date.parse(left.date) || 0));

  const canRepay = (request: Row) => {
    const project = projects.find((item) => textValue(item, "project_fund_id") === textValue(request, "project_fund_id"));
    const clientAvailableBalance = Math.max(numberValue(project, "client_cash_in") - numberValue(project, "cash_out") - numberValue(project, "working_fund_repaid"), 0);
    return canOperate
      && Boolean(project?.is_completed)
      && ["approved", "partially_repaid"].includes(textValue(request, "status"))
      && numberValue(request, "outstanding_amount") > 0
      && clientAvailableBalance > 0;
  };

  const renderFundRequestTable = (rows: FundRequestRow[], emptyLabel: string) => rows.length ? (
    <FinanceTable
      label="Fund requests"
      rows={rows}
      rowKey={(row) => row.kind + textValue(row.request, "id")}
      minWidth={900}
      columns={[
        { label: "Date", cell: (row) => dateLabel(row.date) },
        { label: "Type", cell: (row) => row.kind === "working" ? "Project Fund" : "Daily Fund" },
        {
          label: "Description",
          card: "title",
          cell: (row) => <EntryDescription title={textValue(row.request, "purpose", "Fund request")} lines={[textValue(row.request, "project_name"), compactDescription(row.request.client_name, row.request.company_name)]} />,
        },
        { label: "Status", card: "status", cell: (row) => <FinanceStatus status={row.request.status} /> },
        { label: "Requested", align: "right", cell: (row) => amount(row.request.requested_amount) },
        { label: "Approved", align: "right", cell: (row) => numberValue(row.request, "approved_amount") > 0 ? amount(row.request.approved_amount) : null },
      ]}
      actions={(row) => (
        <>
          <RowButton label="Open" onClick={() => row.kind === "working" ? void openRequest(row.request) : setSelectedDailyHistoryRequest(row.request)} />
          {gm && textValue(row.request, "status") === "pending" ? <RowButton primary label="Review" onClick={() => row.kind === "working" ? openWorkingReview(row.request) : openDailyReview(row.request)} /> : null}
          {row.kind === "working" && canRepay(row.request) ? <RowButton label="Repay" onClick={() => startRepayment(row.request)} /> : null}
        </>
      )}
    />
  ) : <EmptyState>{emptyLabel}</EmptyState>;

  const renderDailyFund = () => (
    <div className="space-y-5">
      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <Metric label="Daily Fund" value={amount(dailySnapshot?.daily_fund_balance)} detail="Available for all non-project Cash Out." tone={numberValue(dailySnapshot, "daily_fund_balance") < 0 ? "negative" : "positive"} />
          <Metric label="Working Funds" value={amount(dailySnapshot?.working_funds_balance)} detail="Source of approved Daily Fund Requests." />
          <Metric label="Pending requests" value={String(numberValue(dailySnapshot, "pending_requests"))} detail="Waiting for GM approval." tone={numberValue(dailySnapshot, "pending_requests") ? "warning" : "positive"} />
        </div>
      </div>
      <Panel title="Daily Fund Requests" action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div><button type="button" className="button-secondary inline-flex items-center gap-2" onClick={openDailyFundReturn} disabled={!canOperate || numberValue(dailySnapshot, "daily_fund_balance") <= 0}><Undo2 size={14} className="button-icon" aria-hidden="true" />Daily Funds Return</button><button type="button" className="button-primary inline-flex items-center gap-2" onClick={() => setDialog("daily_request")} disabled={!canOperate}><Plus size={14} /> Daily Fund Request</button></div>}>
        {renderFundRequestTable(fundRequestRows.filter((row) => row.kind === "daily"), "No Daily Fund Requests for this period.")}
      </Panel>
      <Panel title="Daily Fund activity">
        <ActivityTable transactions={transactions.filter((transaction) => belongsToView(transaction, "daily"))} view="daily" {...activityTableProps} />
      </Panel>
    </div>
  );

  const renderRequests = () => {
    const decided = fundRequestRows.filter((row) => textValue(row.request, "status") !== "pending");
    const tabs: Array<{ key: RequestTab; label: string; count: number }> = [
      { key: "waiting", label: "Waiting", count: pendingItems.length },
      { key: "returned", label: "Returned", count: returnedTransactions.length },
      { key: "purchases", label: "Purchases", count: 0 },
      { key: "done", label: "Done", count: 0 },
    ];
    return (
      <div className="space-y-4">
        <nav role="tablist" aria-label="Request status" className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
          {tabs.map((item) => (
            <button key={item.key} type="button" role="tab" aria-selected={requestTab === item.key} onClick={() => setRequestTab(item.key)} className="app-tab whitespace-nowrap">
              {item.label}{item.count ? <span className="app-tab-count ml-1.5">{item.count > 99 ? "99+" : item.count}</span> : null}
            </button>
          ))}
        </nav>
        {requestTab === "purchases" ? <FinancePurchaseRequests organizationId={organizationId} onOpen={openPurchase} /> : <Panel
          title={requestTab === "waiting" ? "Waiting for GM approval" : requestTab === "returned" ? "Returned for correction" : "Decided fund requests"}
          action={(
            <div className="flex flex-wrap items-end justify-end gap-3">
              {requestTab === "done" ? financeDataPeriodControl : null}
              {canOperate ? <button type="button" className="button-primary inline-flex items-center gap-2" onClick={() => setDialog("request")}><Send size={14} /> Request Fund</button> : null}
            </div>
          )}
        >
          {requestTab === "waiting" ? (
            <ApprovalTable items={pendingItems} canReview={gm} onOpen={openPendingItem} onTransactionReview={openTransactionReview} onWorkingReview={openWorkingReview} onDailyReview={openDailyReview} />
          ) : requestTab === "returned" ? (
            returnedTransactions.length ? (
              <FinanceTable
                label="Returned entries"
                rows={returnedTransactions}
                rowKey={(transaction) => textValue(transaction, "id")}
                columns={[
                  { label: "Date", cell: (transaction) => dateLabel(transaction.transaction_date) },
                  { label: "Description", card: "title", cell: (transaction) => <EntryDescription title={transactionLabel(transaction)} lines={[shownCategory(transaction), textValue(transaction, "project_name")]} /> },
                  { label: "GM note", cell: (transaction) => textValue(transaction, "decision_note") || null },
                  { label: "Amount", align: "right", cell: (transaction) => <strong>{amount(transaction.amount)}</strong> },
                ]}
                actions={(transaction) => (
                  <>
                    <RowButton label="Open" onClick={() => openTransaction(transaction)} />
                    {canOperate ? <RowButton primary label="Correct & resubmit" onClick={() => beginTransactionRevision(transaction)} /> : null}
                  </>
                )}
              />
            ) : <EmptyState>Nothing was returned.</EmptyState>
          ) : renderFundRequestTable(decided, "No decided fund requests for this period.")}
        </Panel>}
      </div>
    );
  };

  const renderCommissions = () => (
    <Panel
      title="Commissions"
      action={<button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? "animate-spin" : undefined} /> Refresh</button>}
    >
      {commissionPayables.length ? (
        <FinanceTable
          label="Commission payables"
          rows={commissionPayables}
          rowKey={(commission) => textValue(commission, "allocation_id")}
          minWidth={960}
          columns={[
            {
              label: "Project",
              card: "title",
              cell: (commission) => <EntryDescription title={textValue(commission, "project_name", "Project")} lines={[textValue(commission, "quotation_number"), compactDescription(commission.client_name, commission.company_name)]} />,
            },
            { label: "Recipient", cell: (commission) => <EntryDescription title={textValue(commission, "recipient_name", "—")} lines={[commissionRoleLabel(commission.allocation_role)]} /> },
            { label: "Client paid", align: "right", cell: (commission) => <>{amount(commission.client_cash_in)}<span className="block text-[11px] text-[var(--color-text-secondary)]">of {amount(commission.total_quotation)}</span></> },
            { label: "Project balance", align: "right", cell: (commission) => amount(commission.project_balance) },
            { label: "Commission", align: "right", cell: (commission) => <><strong>{amount(commission.commission_amount)}</strong>{numberValue(commission, "incentive_amount") > 0 && <span className="block text-[11px] text-[var(--color-text-secondary)]">includes {amount(commission.incentive_amount)} performance incentive</span>}</> },
            { label: "Status", card: "status", cell: (commission) => <FinanceStatus {...commissionStatus(commission)} /> },
          ]}
          actions={(commission) => {
            const pending = textValue(commission, "payout_status") === "pending";
            const insufficient = textValue(commission, "eligibility_note").toLowerCase().includes("project balance");
            if (!canOperate || pending) return "—";
            const returned = returnedTransactions.find((transaction) => textValue(transaction, "commission_allocation_id") === textValue(commission, "allocation_id"));
            if (returned) return <RowButton primary label="Correct & resubmit" disabled={saving} onClick={() => beginTransactionRevision(returned)} />;
            if (commission.ready_for_payout) return <RowButton primary label="Request payout" disabled={saving} onClick={() => openCommissionPayout(commission)} />;
            return insufficient ? <RowButton label="Request Project Fund" disabled={saving} onClick={() => requestWorkingFundsForCommission(commission)} /> : "—";
          }}
        />
      ) : <EmptyState>No unpaid commissions. Commissions appear once the project is in Production.</EmptyState>}
    </Panel>
  );

  const visibleProjects = useMemo(() => {
    const search = projectSearch.trim().toLowerCase();
    const unsettled = (project: Row) =>
      ["open", "on_hold"].includes(textValue(project, "project_status"))
      || projectMoney(project).toCollect > 0
      || numberValue(project, "outstanding_working_fund") > 0;
    const shownProjects = projectScope === "active" ? projects.filter(unsettled) : projects;
    const budgetByFund = new Map(purchaseProjects.map((project) => [project.project_fund_id, project]));
    const budgetProjects = shownProjects.filter((project) => matchesBudget(budgetByFund.get(textValue(project, "project_fund_id")), budgetFilter));
    const filteredProjects = search
      ? budgetProjects.filter((project) => [
          textValue(project, "project_name"),
          textValue(project, "client_name"),
          textValue(project, "company_name"),
          textValue(project, "quotation_number"),
        ].some((value) => value.toLowerCase().includes(search)))
      : budgetProjects;
    const latestApprovedActivity = new Map<string, number>();
    transactions.forEach((transaction) => {
      const projectFundId = textValue(transaction, "project_fund_id");
      if (!projectFundId || textValue(transaction, "status") !== "approved") return;
      const activityAt = (Date.parse(textValue(transaction, "transaction_date")) || 0) + (Date.parse(textValue(transaction, "created_at")) || 0) / 1e6;
      latestApprovedActivity.set(projectFundId, Math.max(latestApprovedActivity.get(projectFundId) ?? 0, activityAt));
    });
    return [...filteredProjects].sort((left, right) =>
      (latestApprovedActivity.get(textValue(right, "project_fund_id")) ?? 0) - (latestApprovedActivity.get(textValue(left, "project_fund_id")) ?? 0)
      || textValue(right, "project_status").localeCompare(textValue(left, "project_status"))
      || textValue(left, "project_name").localeCompare(textValue(right, "project_name")),
    );
  }, [budgetFilter, projectScope, projectSearch, projects, purchaseProjects, transactions]);

  const renderProjects = () => (
    <Panel
      title="Projects"
      action={(
        <div className="flex w-full flex-wrap items-end gap-3 sm:w-auto sm:justify-end">
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Show</span>
            <select className="input mt-1" value={projectScope} onChange={(event) => setProjectScope(event.target.value as "active" | "all")}>
              <option value="active">Active or unsettled</option>
              <option value="all">All projects</option>
            </select>
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Budget</span>
            <select className="input mt-1" value={budgetFilter} onChange={(event) => setBudgetFilter(event.target.value as BudgetFilter)}>
              {budgetFilters.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="block w-full text-[11px] font-medium text-[var(--color-text-primary)] sm:w-72"><span>Search projects</span><input className="input mt-1 w-full" value={projectSearch} onChange={(event) => setProjectSearch(event.target.value)} placeholder="Project, client, or quotation" /></label>
        </div>
      )}
    >
      {visibleProjects.length ? (
        <FinanceTable
          label="Project Monitoring"
          rows={visibleProjects}
          rowKey={(project) => textValue(project, "project_fund_id")}
          minWidth={960}
          columns={[
            {
              label: "Project",
              card: "title",
              cell: (project) => <EntryDescription title={textValue(project, "project_name", "Project")} lines={[textValue(project, "quotation_number"), compactDescription(project.client_name, project.company_name)]} />,
            },
            { label: "Budget", card: "status", cell: (project) => {
              const budget = purchaseProjects.find((item) => item.project_fund_id === textValue(project, "project_fund_id"));
              return budget ? <BudgetStatus project={budget} /> : null;
            } },
            { label: "Quotation total", align: "right", cell: (project) => amount(project.total_quotation) },
            { label: "Cash In", align: "right", cell: (project) => amount(project.client_cash_in) },
            { label: "Still to collect", align: "right", cell: (project) => amount(projectMoney(project).toCollect) },
            { label: "Cash Out", align: "right", cell: (project) => amount(project.cash_out) },
            { label: "Project balance", align: "right", cell: (project) => <strong className={numberValue(project, "available_balance") < 0 ? "text-[var(--color-danger-text)]" : undefined}>{amount(project.available_balance)}</strong> },
            { label: "Working Fund due", align: "right", cell: (project) => numberValue(project, "outstanding_working_fund") ? <span className="text-[var(--color-warning-text)]">{amount(project.outstanding_working_fund)}</span> : null },
          ]}
          actions={(project) => <RowButton label="Open" onClick={() => openRecord(financeProjectPath(textValue(project, "project_fund_id")))} />}
        />
      ) : <EmptyState>{projectSearch.trim() || budgetFilter !== "all" ? "No projects match your filters." : "No projects to show."}</EmptyState>}
    </Panel>
  );

  const renderProductionPaymentFormHistory = () => {
    const search = paymentFormSearch.trim().toLowerCase();
    const visibleForms = productionPaymentForms.filter((form) => {
      if (!search) return true;
      return [
        textValue(form, "control_number"),
        textValue(form, "quotation_no"),
        textValue(form, "project_name"),
        textValue(form, "client_name"),
        textValue(form, "requested_by_name"),
        textValue(form, "status"),
      ].some((value) => value.toLowerCase().includes(search));
    });

    return (
      <Panel
        title="Production payment forms"
        action={(
          <label className="flex min-h-9 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[11px] font-medium text-[var(--color-text-secondary)]">
            <Search size={13} aria-hidden="true" />
            <span className="sr-only">Search production payment forms</span>
            <input
              value={paymentFormSearch}
              onChange={(event) => setPaymentFormSearch(event.target.value)}
              placeholder="Search control or project"
              className="w-44 border-0 bg-transparent p-0 text-[11px] text-[var(--color-text-primary)] outline-none"
            />
          </label>
        )}
      >
        {visibleForms.length ? (
          <FinanceTable
            label="Production payment forms"
            rows={visibleForms}
            rowKey={(form) => textValue(form, "id")}
            minWidth={900}
            columns={[
              { label: "Submitted", cell: (form) => dateLabel(form.requested_at) },
              { label: "Payment form", card: "title", cell: (form) => <EntryDescription title={textValue(form, "control_number", "—")} lines={[compactDescription(form.quotation_no, form.project_name)]} /> },
              { label: "Box Makers", cell: (form) => textValue(form, "box_maker_count", "0") },
              { label: "Boxes", cell: (form) => textValue(form, "item_count", "0") },
              { label: "Status", card: "status", cell: (form) => <FinanceStatus status={form.status} /> },
              { label: "Total", align: "right", cell: (form) => amount(form.total_requested) },
            ]}
            actions={(form) => {
              const disabled = !textValue(form, "pdf_storage_path") || paymentFormPdfBusyId === textValue(form, "id");
              return (
                <TableActions>
                  <ActionIcon label="Open" confirm={false} disabled={disabled} onClick={() => void openProductionPaymentFormPdf(form)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                  <ActionIcon label="Download" confirm={false} disabled={disabled} onClick={() => void openProductionPaymentFormPdf(form, { download: true })}><Download size={15} aria-hidden="true" /></ActionIcon>
                  <ActionIcon label="Print" confirm={false} disabled={disabled} onClick={() => void openProductionPaymentFormPdf(form, { print: true })}><Printer size={15} aria-hidden="true" /></ActionIcon>
                </TableActions>
              );
            }}
          />
        ) : (
          <EmptyState>{productionPaymentForms.length ? "No payment forms match your search." : "No Production payment forms have been submitted yet."}</EmptyState>
        )}
      </Panel>
    );
  };

  const renderHistory = () => (
    <div className="space-y-4">
      {isAccounting ? (
        <nav role="tablist" aria-label="History types" className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
          {([["transactions", "Transactions"], ["payment_forms", "Payment forms"]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={historyTab === key} onClick={() => setHistoryTab(key)} className="app-tab whitespace-nowrap">{label}</button>
          ))}
        </nav>
      ) : null}
      {isAccounting && historyTab === "payment_forms" ? renderProductionPaymentFormHistory() : (
        <Panel title="History" action={financeDataPeriodControl}>
          <TransactionsHistoryTable
            rows={filteredHistoryRows}
            filters={historyFilters}
            projects={projects}
            actors={historyActorOptions}
            canApprove={gm}
            onFilterChange={(changes) => setHistoryFilters((current) => ({ ...current, ...changes }))}
            onOpen={(item) => {
              if (item.kind === "transaction") openTransaction(item.sourceRow);
              else if (item.kind === "working_request") void openRequest(item.sourceRow);
              else setSelectedDailyHistoryRequest(item.sourceRow);
            }}
            onReview={(item) => {
              if (item.kind === "transaction") openTransactionReview(item.sourceRow);
              else if (item.kind === "working_request") openWorkingReview(item.sourceRow);
              else openDailyReview(item.sourceRow);
            }}
            onRevise={canOperate ? beginTransactionRevision : undefined}
            onAddReceipt={canOperate ? openReceiptForm : undefined}
          />
        </Panel>
      )}
    </div>
  );

  const renderApprovals = () => {
    const approvalCounts: Record<ApprovalTab, number> = {
      all: pendingItems.length,
      cash_in: pendingItems.filter((item) => item.bucket === "cash_in").length,
      cash_out: pendingItems.filter((item) => item.bucket === "cash_out").length,
      working_funds: pendingItems.filter((item) => item.bucket === "working_funds").length,
      daily_fund: pendingItems.filter((item) => item.bucket === "daily_fund").length,
    };
    const visibleItems = approvalTab === "all"
      ? pendingItems
      : pendingItems.filter((item) => item.bucket === approvalTab);
    const approvalTabs: Array<{ key: ApprovalTab; label: string }> = [
      { key: "all", label: "All" },
      { key: "cash_in", label: "Cash In" },
      { key: "cash_out", label: "Cash Out" },
      { key: "working_funds", label: "Working Funds" },
      { key: "daily_fund", label: "Daily Fund" },
    ];

    return (
      <div className="space-y-5">
        <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Finance Approval</h2>
        <nav role="tablist" aria-label="Finance approval request types" className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
          {approvalTabs.map((item) => {
            const selected = approvalTab === item.key;
            return <button key={item.key} type="button" role="tab" aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => setApprovalTab(item.key)} className="app-tab whitespace-nowrap">
              {item.label}
              {approvalCounts[item.key] > 0 ? <span className="app-tab-count ml-1.5">{approvalCounts[item.key] > 99 ? "99+" : approvalCounts[item.key]}</span> : null}
            </button>;
          })}
        </nav>
        <Panel title="Waiting for GM approval">
          <ApprovalTable
            items={visibleItems}
            canReview={gm}
            onTransactionReview={openTransactionReview}
            onWorkingReview={openWorkingReview}
            onDailyReview={openDailyReview}
          />
        </Panel>
      </div>
    );
  };

  const expenseCategoryNames = categories.filter((category) => textValue(category, "direction") === "expense").map((category) => textValue(category, "name"));
  const selectedCostingGroups = groupCostingLines(costingLines);
  const selectedCostingTotal = costingLines.length
    ? numberValue(costingLines[0], "total_direct_cost")
    : numberValue(selectedProject, "total_direct_cost");
  const commissionRevisionSource = revisionSource && textValue(revisionSource, "transaction_kind") === "commission_payout";
  const selectedCashInProject = cashInProjects.find((project) => textValue(project, "project_fund_id") === cashIn.projectId);
  const selectedCashOutProject = openProjects.find((project) => textValue(project, "project_fund_id") === cashOut.projectId);
  const cashInCurrentBalance = numberValue(selectedCashInProject, "available_balance");
  const cashInAfterBalance = cashInCurrentBalance + (Number(cashIn.amount) || 0);
  const cashOutCurrentBalance = cashOut.source === "project"
    ? numberValue(selectedCashOutProject, "available_balance")
    : numberValue(dailySnapshot, "daily_fund_balance");
  const cashOutAfterBalance = cashOutCurrentBalance - (Number(cashOut.amount) || 0);
  const validBoxMakerCashoutProjectId = boxMakerCashoutProjectOptions.some((option) => option.value === boxMakerCashout.projectId)
    ? boxMakerCashout.projectId
    : "";
  const visibleBoxMakerPaymentFormGroups = validBoxMakerCashoutProjectId
    ? boxMakerPaymentFormGroups.filter((form) => form.productionJobId === validBoxMakerCashoutProjectId)
    : [];
  const selectedBoxMakerRequestIds = boxMakerCashout.requestIds
    ?? (visibleBoxMakerPaymentFormGroups.length === 1 ? visibleBoxMakerPaymentFormGroups[0].requestIds : []);
  const selectedBoxMakerCashoutRequests = boxMakerCashoutRequests.filter((request) =>
    selectedBoxMakerRequestIds.includes(textValue(request, "id"))
    && (!validBoxMakerCashoutProjectId || textValue(request, "production_job_id") === validBoxMakerCashoutProjectId),
  );
  const selectedBoxMakerCashoutForms = visibleBoxMakerPaymentFormGroups.filter((form) =>
    form.requestIds.some((requestId) => selectedBoxMakerRequestIds.includes(requestId)),
  );
  const selectedBoxMakerCashoutTotal = selectedBoxMakerCashoutRequests.reduce(
    (total, request) => total + numberValue(request, "payment_amount"),
    0,
  );
  const selectedBoxMakerCashoutBoxMakers = new Set(
    selectedBoxMakerCashoutForms.flatMap((form) => form.lines.map((line) => textValue(line, "box_maker_name")).filter(Boolean)),
  ).size;
  const selectedBoxMakerCashoutBoxCount = selectedBoxMakerCashoutForms.reduce(
    (total, form) => total + form.itemCount,
    0,
  );
  const selectedBoxMakerCashoutJobId = selectedBoxMakerCashoutRequests[0]
    ? textValue(selectedBoxMakerCashoutRequests[0], "production_job_id")
    : "";
  const toggleBoxMakerCashoutForm = (form: ProductionPaymentFormGroup) => {
    const selected = form.requestIds.every((requestId) => selectedBoxMakerRequestIds.includes(requestId));
    if (!selected && selectedBoxMakerCashoutJobId && selectedBoxMakerCashoutJobId !== form.productionJobId) {
      showError("Select Box Maker payments from one project at a time.");
      return;
    }
    setBoxMakerCashout((current) => ({
      ...current,
      requestIds: selected
        ? selectedBoxMakerRequestIds.filter((id) => !form.requestIds.includes(id))
        : [...new Set([...selectedBoxMakerRequestIds, ...form.requestIds])],
    }));
  };
  const selectedMovement = historyTransactionMovement(selectedTransaction ?? {}, textValue(selectedTransaction, "project_name", "Project"));
  const voidTransactionKind = textValue(voidTransaction, "transaction_kind");
  const isVoidingCapitalContribution = voidTransactionKind === "capital_contribution";
  const isVoidingCapitalTransfer = voidTransactionKind === "capital_to_working";
  const isVoidingWorkingReturn = voidTransactionKind === "working_to_capital";
  const voidTitle = isVoidingCapitalContribution
    ? "Remove Capital Funds"
    : isVoidingCapitalTransfer
      ? "Reverse Capital to Working Funds transfer"
      : isVoidingWorkingReturn
        ? "Reverse Working Funds to Capital Funds transfer"
      : "Reverse Finance transaction";
  const voidReasonLabel = isVoidingCapitalContribution ? "Removal reason" : "Reversal reason";
  const voidReasonPlaceholder = isVoidingCapitalContribution
    ? "Explain why this Capital Funds entry should be removed"
    : "Explain why this posted transaction must be reversed";
  const voidActionLabel = isVoidingCapitalContribution
    ? "Remove Capital Funds"
    : isVoidingCapitalTransfer
      ? "Reverse transfer"
      : isVoidingWorkingReturn
        ? "Reverse transfer"
      : "Reverse transaction";

  const notifyPurchase = (message: string, tone?: "error" | "success") => {
    if (tone === "error") showError(message);
    else setNotice(message);
  };
  const purchasesFailed = (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-[12px]">
      <span className="text-[var(--color-danger-text)]">The purchases of this project could not be loaded.</span>
      <button type="button" className="button-secondary" onClick={reloadProjectPurchases}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Try again</button>
    </div>
  );

  const renderProjectRecord = () => selectedProject ? (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="break-words text-[17px] font-semibold text-[var(--color-text-primary)]">{textValue(selectedProject, "project_name", "Project")}</h2>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[var(--color-text-secondary)]">
            <FinanceStatus status={selectedProject.project_status} />
            <span>{compactDescription(selectedProject.quotation_number, selectedProject.client_name, selectedProject.company_name)}</span>
          </div>
        </div>
        <button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => void generateProjectPdf()} disabled={saving || detailLoading || Boolean(costingError) || !projectEntries || Boolean(entriesError)}><Download size={14} /> Generate PDF</button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <MetricCard><Metric label="Still to collect" value={amount(projectMoney(selectedProject).toCollect)} detail={projectMoney(selectedProject).overpaid ? `Client paid ${amount(projectMoney(selectedProject).overpaid)} more than the quotation.` : `Quotation ${amount(selectedProject.total_quotation)} less Cash In ${amount(selectedProject.client_cash_in)}.`} /></MetricCard>
        <MetricCard><Metric label="Project balance" value={amount(selectedProject.available_balance)} detail="All money in, less all money out." tone={numberValue(selectedProject, "available_balance") < 0 ? "negative" : "positive"} /></MetricCard>
      </div>
      {numberValue(selectedProject, "working_fund_support") || numberValue(selectedProject, "outstanding_working_fund") ? (
        <p className="text-[12px] text-[var(--color-text-secondary)]">
          {numberValue(selectedProject, "outstanding_working_fund") > 0
            ? <>Working Funds: <strong className="tabular-nums text-[var(--color-text-primary)]">{amount(selectedProject.outstanding_working_fund)}</strong> still due of {amount(selectedProject.working_fund_support)} received</>
            : <>Working Funds <strong className="tabular-nums text-[var(--color-text-primary)]">{amount(selectedProject.working_fund_support)}</strong>, fully repaid</>}
        </p>
      ) : null}
      {projectPurchases.data ? <PurchaseSummary project={projectPurchases.data.project} /> : projectPurchases.error ? purchasesFailed : null}
      <div>
        <nav role="tablist" aria-label="Project details" className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
          {([["transactions", "Transactions"], ["purchases", "Purchases"], ["costing", "Costing"]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={projectTab === key} onClick={() => setProjectTab(key)} className="app-tab whitespace-nowrap">{label}</button>
          ))}
        </nav>
        <div className="overflow-hidden rounded-b-lg border border-t-0 border-[var(--color-border)]">
          {projectTab === "transactions" ? (
            entriesError ? <div className="space-y-3 p-4 text-[12px]"><p className="text-[var(--color-danger-text)]">The transactions could not be loaded.</p><p className="text-[var(--color-text-secondary)]">{friendlyMessage(entriesError)}</p><button type="button" className="button-secondary" onClick={() => void load()} disabled={loading}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Try again</button></div>
              : projectEntries ? (
                <>
                  <ActivityTable transactions={projectEntries} view="project" {...activityTableProps} />
                  {projectPurchases.data?.labor_payments.length ? (
                    <section className="border-t border-[var(--color-border)]" aria-label="Box Maker labor">
                      <div className="px-4 py-3 sm:px-5">
                        <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Box Maker labor</h3>
                        <p className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]">Paid from Daily Fund. It counts toward the spending limit, not the project balance.</p>
                      </div>
                      <FinanceTable
                        label="Box Maker labor"
                        rows={projectPurchases.data.labor_payments}
                        rowKey={(payment) => payment.id}
                        columns={[
                          { label: "Date", cell: (payment) => dateLabel(payment.date) },
                          { label: "Box Maker", card: "title", cell: (payment) => payment.box_maker_name ?? "Box Maker" },
                          { label: "Reference", cell: (payment) => payment.reference },
                          { label: "Amount", align: "right", cell: (payment) => <strong>{amount(payment.amount)}</strong> },
                        ]}
                      />
                    </section>
                  ) : null}
                </>
              ) : <LoadingState variant="section" label="Loading transactions..." />
          ) : projectTab === "purchases" ? (
            projectPurchases.data ? (
              <>
                <PurchaseMaterials details={projectPurchases.data} reload={() => void refresh()} notify={notifyPurchase} onOpenRequest={openPurchase} />
                <h3 className="border-t border-[var(--color-border)] px-4 pt-4 text-[13px] font-semibold text-[var(--color-text-primary)] sm:px-5">Purchase requests</h3>
                <PurchaseRequestTable rows={projectPurchases.data.requests} showProject={false} onOpen={openPurchase} />
              </>
            ) : projectPurchases.error ? <EmptyState>{purchasesFailed}</EmptyState> : <LoadingState variant="section" label="Loading purchases..." />
          ) : detailLoading ? <LoadingState variant="section" label="Loading submitted costing..." />
            : costingError ? <div className="space-y-3 p-4 text-[12px]"><p className="text-[var(--color-danger-text)]">The costing breakdown could not be loaded, so PDF export is disabled.</p><p className="text-[var(--color-text-secondary)]">{friendlyMessage(costingError)}</p><button type="button" className="button-secondary" onClick={() => setCostingAttempt((attempt) => attempt + 1)}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Retry costing</button></div>
              : costingLines.length ? <CostingTable groups={selectedCostingGroups} total={selectedCostingTotal} />
                : <EmptyState>No submitted direct-cost lines are available for this quotation.</EmptyState>}
        </div>
      </div>
    </div>
  ) : <EmptyState>This project was not found. It may have been removed.</EmptyState>;

  const renderPayBoxMaker = () => (
    <form className="space-y-3" onSubmit={submitBoxMakerCashout}>
      <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
        <span>Project<RequiredMark /></span>
        <SearchableSelect
          options={boxMakerCashoutProjectOptions}
          value={validBoxMakerCashoutProjectId}
          onChange={(value) => {
            setBoxMakerCashout((current) => ({ ...current, projectId: value, requestIds: null }));
          }}
          placeholder={boxMakerCashoutProjectOptions.length ? "Select project" : "No projects with payment forms"}
          searchPlaceholder="Search project, client, or quotation"
          noResultsLabel="No project has submitted payment forms for cashout."
          ariaLabel="Box Maker cashout project"
          required
          clearable={false}
          disabled={saving || !boxMakerCashoutProjectOptions.length}
          className="mt-1"
        />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px]">
        <span className="text-[var(--color-text-secondary)]">Submitted payment forms awaiting cashout</span>
        <span className="font-semibold text-[var(--color-text-primary)]">
          {selectedBoxMakerCashoutForms.length
            ? `${selectedBoxMakerCashoutForms.length} form${selectedBoxMakerCashoutForms.length === 1 ? "" : "s"} · ${selectedBoxMakerCashoutBoxMakers} Box Maker${selectedBoxMakerCashoutBoxMakers === 1 ? "" : "s"} · ${selectedBoxMakerCashoutBoxCount} box${selectedBoxMakerCashoutBoxCount === 1 ? "" : "es"} · ${amount(selectedBoxMakerCashoutTotal)}`
            : "No forms selected"}
        </span>
      </div>
      <BalancePreview currentLabel="Daily Fund now" current={numberValue(dailySnapshot, "daily_fund_balance")} afterLabel="After cashout" after={numberValue(dailySnapshot, "daily_fund_balance") - selectedBoxMakerCashoutTotal} />
      <LaterReceiptField label="Cashout receipt image" ariaLabel="Choose Box Maker cashout receipt image" file={boxMakerCashout.receiptFile} onChange={(file) => setBoxMakerCashout((current) => ({ ...current, receiptFile: file }))} onProblem={showError} />
      {visibleBoxMakerPaymentFormGroups.length ? (
        <div className="table-shell">
          <FinanceTable
            label="Payment forms awaiting cashout"
            rows={visibleBoxMakerPaymentFormGroups}
            rowKey={(form) => form.key}
            minWidth={820}
            columns={[
              { label: "Select", card: "status", cell: (form) => <input type="checkbox" className="size-4" checked={form.requestIds.every((requestId) => selectedBoxMakerRequestIds.includes(requestId))} onChange={() => toggleBoxMakerCashoutForm(form)} aria-label={`Select ${form.controlNumber || "Box Maker payment form"}`} /> },
              { label: "Payment form", card: "title", cell: (form) => <EntryDescription title={form.controlNumber || "Payment form"} lines={[dateLabel(form.requestedAt)]} /> },
              { label: "Box Makers", cell: (form) => {
                const names = [...new Set(form.lines.map((line) => textValue(line, "box_maker_name")).filter(Boolean))];
                return names.length > 2 ? `${names.length} Box Makers` : names.map((name) => <span key={name} className="block">{name}</span>);
              } },
              { label: "Boxes", cell: (form) => {
                const types = new Set(form.lines.map((line) => textValue(line, "box_name")).filter(Boolean)).size;
                const finished = form.lines.reduce((total, line) => total + numberValue(line, "completed_quantity"), 0);
                const planned = form.lines.reduce((total, line) => total + numberValue(line, "planned_quantity"), 0);
                return <>{types} box {types === 1 ? "type" : "types"}<span className="block whitespace-nowrap text-[11px] text-[var(--color-text-secondary)]">{finished.toLocaleString()} of {planned.toLocaleString()} finished</span></>;
              } },
              { label: "Total", align: "right", cell: (form) => <strong>{amount(form.totalRequested)}</strong> },
            ]}
            actions={(form) => (
              <TableActions>
                <ActionIcon label="Open" confirm={false} disabled={!form.pdfStoragePath || paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(form.lines[0])}><Eye size={15} aria-hidden="true" /></ActionIcon>
                <ActionIcon label="Download" confirm={false} disabled={!form.pdfStoragePath || paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(form.lines[0], { download: true })}><Download size={15} aria-hidden="true" /></ActionIcon>
                <ActionIcon label="Print" confirm={false} disabled={!form.pdfStoragePath || paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(form.lines[0], { print: true })}><Printer size={15} aria-hidden="true" /></ActionIcon>
                <ActionIcon label="Request revision" confirm={false} disabled={saving || !form.paymentFormId} onClick={() => { setPaymentFormToReturn(form.lines[0]); setPaymentFormReturnNote(""); }}><RotateCcw size={15} aria-hidden="true" /></ActionIcon>
              </TableActions>
            )}
          />
        </div>
      ) : (
        <EmptyState>
          {validBoxMakerCashoutProjectId
            ? "No submitted Box Maker payment forms are awaiting Finance cashout for this project."
            : "Select a project to view its submitted payment forms."}
        </EmptyState>
      )}
      <p className="text-[11px] text-[var(--color-text-secondary)]">Cashout date: <span className="font-medium text-[var(--color-text-primary)]">{dateLabel(localDate())}</span>. Each form is paid in full.</p>
      <Field label="Reference" value={boxMakerCashout.reference} onChange={(value) => setBoxMakerCashout((current) => ({ ...current, reference: value }))} placeholder="Cashout reference (optional if note is filled)" />
      <TextArea label="Note" value={boxMakerCashout.note} onChange={(value) => setBoxMakerCashout((current) => ({ ...current, note: value }))} required={!boxMakerCashout.receiptFile} placeholder="Required when there is no reference or receipt" />
      <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={saving || !selectedBoxMakerCashoutRequests.length}><ArrowUpFromLine size={15} /> Cash out selected forms</button></div>
    </form>
  );

  const renderWorkingFundRequest = () => (
    <form {...pageFormProps} className="space-y-4" onSubmit={handleRequest}>
      <PageFormHeading title="Project Fund Request" detail="Select one project and provide the exact breakdown the GM will review." />
      <div className="grid gap-3 sm:grid-cols-2"><label className="block text-[11px] font-medium text-[var(--color-text-primary)]"><span>Project<RequiredMark /></span><SearchableSelect options={openProjectOptions} value={requestForm.projectId} onChange={(value) => setRequestForm((current) => ({ ...current, projectId: value }))} placeholder={openProjectOptions.length ? "Select project" : "No open projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Project Fund Request project" required clearable={false} disabled={!openProjectOptions.length} className="mt-1" /></label><Field label="Purpose" value={requestForm.purpose} onChange={(value) => setRequestForm((current) => ({ ...current, purpose: value }))} placeholder="Materials needed to continue..." required /></div>
      <TextArea label="Request note" value={requestForm.note} onChange={(value) => setRequestForm((current) => ({ ...current, note: value }))} placeholder="Optional context for the GM" />
      <div className="rounded-lg border border-[var(--color-border)]">
        <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-2"><p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Expense breakdown</p><button type="button" className="button-secondary inline-flex items-center gap-1 text-[10px]" onClick={() => setRequestForm((current) => ({ ...current, lines: [...current.lines, { description: "", category: "", amount: "" }] }))}><Plus size={13} /> Add line</button></div>
        <div className="space-y-2 p-3">
          {requestForm.lines.map((line, index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_170px_140px_auto]"><input className="input" value={line.description} onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, description: event.target.value } : item) }))} placeholder="Expense description" required /><select className="input" aria-label="Expense category" value={line.category} required onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, category: event.target.value } : item) }))}><option value="">Select category</option>{[...new Set([line.category, ...expenseCategoryNames])].filter(Boolean).map((name) => <option key={name} value={name}>{name}</option>)}</select><input className="input" type="number" min="0.01" step="0.01" value={line.amount} onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, amount: event.target.value } : item) }))} placeholder="Amount" required /><button type="button" className="button-secondary px-2" aria-label="Remove line" onClick={() => setRequestForm((current) => ({ ...current, lines: current.lines.length === 1 ? current.lines : current.lines.filter((_, itemIndex) => itemIndex !== index) }))}><X size={14} /></button></div>)}
        </div>
        <div className="flex justify-end border-t border-[var(--color-border)] px-3 py-3 text-[12px] font-semibold text-[var(--color-text-primary)]">Total: {amount(requestForm.lines.reduce((total, line) => total + (Number(line.amount) || 0), 0))}</div>
      </div>
      <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit request</button></div>
    </form>
  );

  if (loading && !loadedPeriod) {
    return <LoadingState variant="section" label="Loading Accounting & Finance..." />;
  }

  return (
    <div className="finance-revised-workspace space-y-5">
      {notice ? <NotificationDialog message={notice} title="Finance update" tone="success" primaryLabel="Close" close={() => setNotice(null)} /> : null}
      {error ? <NotificationDialog message={error} title="Finance error" tone="error" primaryLabel="Close" close={() => setError(null)} /> : null}

      <ConfirmationDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title}
        description={confirmAction?.description}
        confirmLabel={confirmAction?.confirmLabel}
        cancelLabel={confirmAction?.cancelLabel}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => { const action = confirmAction; setConfirmAction(null); action?.run(); }}
      />

      {purchase?.requestId ? (
        <PurchaseRequestPage
          key={purchase.requestId}
          organizationId={organizationId}
          requestId={purchase.requestId}
          backLabel={purchaseParent?.projectFundId ? textValue(selectedProject, "project_name", "Project") : workspacePageTitle(tabPages[tab]).split(" · ")[0]}
          onBack={() => closeRecord(purchase.parentPath)}
          onRequestWorkingFunds={canOperate && tab !== "approvals" ? requestWorkingFundsForPurchase : undefined}
          onChanged={() => void refresh()}
          notify={notifyPurchase}
          cashOutHere={purchase.parentPath === workspacePagePath("Finance Overview")}
        />
      ) : record ? (
        <RecordPage backLabel={record.parentTitle} onBack={record.form ? requestClose : () => closeRecord(record.parentPath)}>
          <ModalCloseContext.Provider value={requestClose}>
            <div className="p-4 sm:p-5">
              {!loadedPeriod ? <><h2 className="mb-3 text-[17px] font-semibold text-[var(--color-text-primary)]">Finance data could not be loaded</h2><LoadFailed retry={() => void load()} /></>
                : !record.form ? renderProjectRecord()
                : !canOperate ? <EmptyState>Only Accounting can use this form.</EmptyState>
                : renderWorkingFundRequest()}
            </div>
          </ModalCloseContext.Provider>
        </RecordPage>
      ) : !periodLoaded && !loading ? (
        <Panel title="Finance data could not be loaded">
          <div className="p-4 sm:p-5"><LoadFailed retry={() => void load()} /></div>
        </Panel>
      ) : tab === "funds" ? renderFunds() : tab === "daily_fund" ? renderDailyFund() : tab === "requests" ? renderRequests() : tab === "approvals" ? renderApprovals() : tab === "projects" ? renderProjects() : tab === "commissions" ? renderCommissions() : renderHistory()}

      {discardDialog}

      {dialog === "cash_in" ? <Modal title={revisionSource ? "Correct and resubmit Cash In" : "Cash In"} close={closeTransactionDialog}>
        <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={handleCashIn}>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px] sm:col-span-2"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2"><span>Project<RequiredMark /></span><SearchableSelect options={cashInProjectOptions} value={cashIn.projectId} onChange={(value) => setCashIn((current) => ({ ...current, projectId: value }))} placeholder={cashInProjectOptions.length ? "Select project" : "No projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Cash In project" required clearable={false} disabled={!cashInProjectOptions.length} className="mt-1" /></label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2">
            <span>Cash In category<RequiredMark /></span>
            <FinanceCategoryPicker
              direction="income"
              value={cashIn.categoryId}
              categories={categories}
              canManage={canOperate}
              open={categoryDropdownDirection === "income"}
              saving={saving}
              onToggle={() => setCategoryDropdownDirection((current) => current === "income" ? null : "income")}
              onSelect={(value) => selectCategory("income", value)}
              onAdd={() => openCategoryEditor("income")}
              onEdit={(category) => openCategoryEditor("income", category)}
              editor={categoryEditor?.direction === "income" ? categoryEditor : null}
              onEditorChange={(editor) => {
                setCategoryEditor(editor);
                if (!editor) setCategoryDropdownDirection("income");
              }}
              onEditorSave={() => void saveCategory()}
              onDelete={(category) => {
                setCategoryDropdownDirection(null);
                setDeleteCategoryTarget(category);
              }}
            />
          </label>
          <Field label="Amount" value={cashIn.amount} onChange={(value) => setCashIn((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <Field label="Collection date" value={cashIn.date} onChange={(value) => setCashIn((current) => ({ ...current, date: value }))} type="date" required />
          {cashIn.projectId ? <BalancePreview currentLabel="Current project balance" current={cashInCurrentBalance} afterLabel="Balance after Cash In" after={cashInAfterBalance} /> : null}
          <Field label="Reference" value={cashIn.reference} onChange={(value) => setCashIn((current) => ({ ...current, reference: value }))} placeholder="Receipt or collection reference" />
          <Field label="Note" value={cashIn.note} onChange={(value) => setCashIn((current) => ({ ...current, note: value }))} placeholder="Optional detail" />
          <div className="sm:col-span-2"><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image<RequiredMark /></span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose Cash In receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={cashIn.receiptFile ? [cashIn.receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError(receiptProblem); return; } setCashIn((current) => ({ ...current, receiptFile: file })); }} /></div>
          <div className="flex justify-end gap-2 sm:col-span-2"><ModalCancel /><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving}><ArrowDownToLine size={15} /> {revisionSource ? "Resubmit Cash In" : "Submit for GM approval"}</button></div>
        </form>
      </Modal> : null}

      {dialog === "cash_out" && !commissionRevisionSource ? <Modal title={revisionSource ? "Correct and resubmit Cash Out" : "Cash Out"} close={closeTransactionDialog}>
        <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={handleCashOut}>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px] sm:col-span-2"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <div className="sm:col-span-2">
            <span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Paid from</span>
            <div className="mt-1 grid grid-cols-2 gap-2" role="group" aria-label="Cash Out source">
              {(["project", "non_project"] as CashOutSource[]).map((source) => (
                <button
                  key={source}
                  type="button"
                  className={(cashOut.source === source ? "button-primary" : "button-secondary") + " text-[11px]"}
                  onClick={() => setCashOut((current) => ({
                    ...current,
                    source,
                    projectId: source === "project" ? current.projectId : "",
                  }))}
                  disabled={Boolean(revisionSource)}
                  aria-pressed={cashOut.source === source}
                >
                  {source === "project" ? "Project Fund" : "Daily Fund"}
                </button>
              ))}
            </div>
          </div>
          {cashOut.source === "project" ? <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2"><span>Project<RequiredMark /></span><SearchableSelect options={openProjectOptions} value={cashOut.projectId} onChange={(value) => setCashOut((current) => ({ ...current, projectId: value }))} placeholder={openProjectOptions.length ? "Select project" : "No open projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Cash Out project" required clearable={false} disabled={Boolean(revisionSource) || !openProjectOptions.length} className="mt-1" /></label> : null}
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2">
            <span>Cash Out category<RequiredMark /></span>
            <FinanceCategoryPicker
              direction="expense"
              value={cashOut.categoryId}
              categories={categories}
              canManage={canOperate}
              open={categoryDropdownDirection === "expense"}
              saving={saving}
              onToggle={() => setCategoryDropdownDirection((current) => current === "expense" ? null : "expense")}
              onSelect={(value) => selectCategory("expense", value)}
              onAdd={() => openCategoryEditor("expense")}
              onEdit={(category) => openCategoryEditor("expense", category)}
              editor={categoryEditor?.direction === "expense" ? categoryEditor : null}
              onEditorChange={(editor) => {
                setCategoryEditor(editor);
                if (!editor) setCategoryDropdownDirection("expense");
              }}
              onEditorSave={() => void saveCategory()}
              onDelete={(category) => {
                setCategoryDropdownDirection(null);
                setDeleteCategoryTarget(category);
              }}
            />
          </label>
          <Field label="Amount" value={cashOut.amount} onChange={(value) => setCashOut((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <Field label="Cash Out date" value={cashOut.date} onChange={(value) => setCashOut((current) => ({ ...current, date: value }))} type="date" required />
          {cashOut.source === "project" && cashOut.projectId ? <BalancePreview currentLabel="Current project balance" current={cashOutCurrentBalance} afterLabel="Balance after Cash Out" after={cashOutAfterBalance} /> : null}
          {cashOutWaitingPurchases ? <p role="status" className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--color-warning-text)] sm:col-span-2">This project has {cashOutWaitingPurchases} purchase {cashOutWaitingPurchases === 1 ? "request" : "requests"} waiting for Finance. To pay for {cashOutWaitingPurchases === 1 ? "it" : "one"}, use Purchase Request in Record Transaction so it is not recorded twice.</p> : null}
          {cashOutOverLimit > 0 ? <p role="status" className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--color-warning-text)] sm:col-span-2">This goes {amount(cashOutOverLimit)} over the project spending limit. You can continue. Write the reason for the GM in the note.</p> : null}
          {cashOut.source === "non_project" ? <BalancePreview currentLabel="Current Daily Fund balance" current={cashOutCurrentBalance} afterLabel="Balance after Cash Out" after={cashOutAfterBalance} /> : null}
          <LaterReceiptField label="Receipt image" ariaLabel="Choose Cash Out receipt image" file={cashOut.receiptFile} keepsReceipt={cashOutKeepsReceipt} onChange={(file) => setCashOut((current) => ({ ...current, receiptFile: file }))} onProblem={showError} />
          <Field label="Reference" value={cashOut.reference} onChange={(value) => setCashOut((current) => ({ ...current, reference: value }))} placeholder="Voucher or receipt reference" />
          <div className="sm:col-span-2"><TextArea label="Note" value={cashOut.note} onChange={(value) => setCashOut((current) => ({ ...current, note: value }))} required={cashOutNoteRequired} placeholder="What is this Cash Out for?" /></div>
          <div className="flex justify-end gap-2 sm:col-span-2"><ModalCancel /><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving}><ArrowUpFromLine size={15} /> {revisionSource ? "Resubmit Cash Out" : "Submit for GM approval"}</button></div>
        </form>
      </Modal> : null}

      {dialog === "pay_box_maker" && canOperate ? <Modal wide title="Box Maker Payroll" detail="Select complete submitted payment forms from one project. The transaction date is always today." close={() => setDialog(null)}>
        {renderPayBoxMaker()}
      </Modal> : null}

      {/* Opens on top of Pay Box Maker, so it stays after it. */}
      {paymentFormToReturn ? <Modal title={`Request revision for ${textValue(paymentFormToReturn, "control_number", "payment form")}`} detail="The complete form goes back to Production. Production must correct the request and submit a new form." close={() => { setPaymentFormToReturn(null); setPaymentFormReturnNote(""); }}>
        <form className="space-y-4" onSubmit={handleReturnPaymentForm}>
          <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px] leading-5 text-[var(--color-text-primary)]">
            This returns all Box Maker payment lines on this project form. Finance cannot return only one line from the submitted form.
          </div>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            Correction note
            <textarea
              required
              maxLength={2000}
              rows={4}
              value={paymentFormReturnNote}
              onChange={(event) => setPaymentFormReturnNote(event.target.value)}
              className="input mt-1 min-h-[96px] w-full resize-y"
              placeholder="Tell Production what needs to be corrected."
            />
          </label>
          <div className="flex justify-end gap-2">
            <ModalCancel />
            <button type="submit" className="button-primary inline-flex items-center gap-2" disabled={saving || !paymentFormReturnNote.trim()}><RotateCcw size={15} /> Request revision</button>
          </div>
        </form>
      </Modal> : null}

      {dialog === "cash_out" && commissionRevisionSource ? <Modal title="Correct and resubmit commission payout" detail="Update the payout date, reference, or note. The project and amount remain tied to the approved commission allocation." close={closeTransactionDialog}>
        <form className="space-y-4" onSubmit={handleCashOut}>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px]"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 sm:grid-cols-3"><Metric label="Project" value={transactionSourceLabel(revisionSource ?? {})} /><Metric label="Expense type" value="Commission payout" /><Metric label="Commission amount" value={amount(cashOut.amount)} /></div>
          <Field label="Cash Out date" value={cashOut.date} onChange={(value) => setCashOut((current) => ({ ...current, date: value }))} type="date" required />
          <Field label="Reference" value={cashOut.reference} onChange={(value) => setCashOut((current) => ({ ...current, reference: value }))} placeholder="Voucher or receipt reference" />
          <TextArea label="Note" value={cashOut.note} onChange={(value) => setCashOut((current) => ({ ...current, note: value }))} required={cashOutNoteRequired} placeholder="What was corrected?" />
          <LaterReceiptField label={cashOutKeepsReceipt ? "Replacement receipt image" : "Receipt image"} ariaLabel="Choose replacement commission receipt image" file={cashOut.receiptFile} keepsReceipt={cashOutKeepsReceipt} onChange={(file) => setCashOut((current) => ({ ...current, receiptFile: file }))} onProblem={showError} />
          <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving}><ArrowUpFromLine size={15} /> Resubmit commission payout</button></div>
        </form>
      </Modal> : null}

      {deleteCategoryTarget ? <Modal title={`Remove ${textValue(deleteCategoryTarget, "name", "category")}?`} close={() => setDeleteCategoryTarget(null)}>
        <div className="space-y-4">
          <p className="text-[12px] text-[var(--color-text-primary)]">Remove this category? Historical transactions will keep their category reference. Categories already in use are archived safely.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="button-secondary text-[11px]" onClick={() => setDeleteCategoryTarget(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button>
            <button type="button" className="button-danger text-[11px]" onClick={() => void confirmDeleteCategory()} disabled={saving}><Trash2 size={14} className="button-icon" aria-hidden="true" />Remove category</button>
          </div>
        </div>
      </Modal> : null}

      {selectedCommission ? <Modal title="Submit commission payout" detail="This payout will be recorded as Cash Out for the selected project after GM approval." close={() => setSelectedCommission(null)}>
        <form className="space-y-4" onSubmit={submitCommissionPayout}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Metric label="Project" value={textValue(selectedCommission, "project_name", "—")} />
            <Metric label="Recipient" value={textValue(selectedCommission, "recipient_name", "—")} />
            <Metric label="Role" value={commissionRoleLabel(selectedCommission.allocation_role)} />
            <Metric label="Quotation total" value={amount(selectedCommission.total_quotation)} />
            <Metric label="Client Cash In" value={amount(selectedCommission.client_cash_in)} tone="positive" />
            <Metric label="Project balance" value={amount(selectedCommission.project_balance)} />
            {numberValue(selectedCommission, "incentive_amount") > 0 ? <>
              <Metric label="Commission" value={amount(numberValue(selectedCommission, "commission_amount") - numberValue(selectedCommission, "incentive_amount"))} />
              <Metric label="Performance incentive" value={amount(selectedCommission.incentive_amount)} />
              <Metric label="Total payout" value={amount(selectedCommission.commission_amount)} tone="negative" />
            </> : <Metric label="Commission amount" value={amount(selectedCommission.commission_amount)} tone="negative" />}
          </div>
          {textValue(selectedCommission, "incentive_note") ? <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px]"><p className="text-[var(--color-text-secondary)]">Incentive note from the General Manager</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{textValue(selectedCommission, "incentive_note")}</p></div> : null}
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Payout date" value={commissionForm.date} onChange={(value) => setCommissionForm((current) => ({ ...current, date: value }))} type="date" required /><Field label="Reference" value={commissionForm.reference} onChange={(value) => setCommissionForm((current) => ({ ...current, reference: value }))} placeholder="Optional voucher/reference" /></div>
          <TextArea label="Note" value={commissionForm.note} onChange={(value) => setCommissionForm((current) => ({ ...current, note: value }))} required={!commissionForm.receiptFile} placeholder="Commission payout note" />
          <LaterReceiptField label="Receipt image" ariaLabel="Choose commission payout receipt image" file={commissionForm.receiptFile} onChange={(file) => setCommissionForm((current) => ({ ...current, receiptFile: file }))} onProblem={showError} />
          <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit for GM approval</button></div>
        </form>
      </Modal> : null}

      {dialog === "record" ? <Modal title="Record Transaction" close={() => setDialog(null)} dismissible>
        <ChoiceList choices={[
          { label: "Cash In", detail: "Record a payment received for a project", onClick: () => setDialog("cash_in") },
          { label: "Cash Out", detail: "Pay from the Project Fund or Daily Fund", onClick: openCashOut },
          { label: "Purchase Request", waiting: purchasesToCashOut, detail: purchasesToCashOut ? `${purchasesToCashOut} ${purchasesToCashOut === 1 ? "request" : "requests"} from Production to cash out` : "No purchase requests are waiting", onClick: () => setDialog("purchase_requests") },
          { label: "Box Maker Payroll", waiting: boxMakerPaymentFormGroups.length, detail: boxMakerPaymentFormGroups.length ? `${boxMakerPaymentFormGroups.length} payment ${boxMakerPaymentFormGroups.length === 1 ? "form" : "forms"} ready for payment` : "No payment forms are waiting", onClick: openPayBoxMaker },
          { label: "Working Funds Repayment", waiting: repayableRequests?.length, detail: "Borrowed money from working funds", onClick: () => void openReturnSupport() },
          { label: "Daily Funds Return", detail: "Return unused daily funds to working funds", disabled: numberValue(dailySnapshot, "daily_fund_balance") <= 0, onClick: openDailyFundReturn },
        ]} />
      </Modal> : null}

      {dialog === "request" ? <Modal title="Request Fund" close={() => setDialog(null)} dismissible>
        <ChoiceList choices={[
          { label: "Daily Fund Request", detail: "For everyday expenses and Box Makers", onClick: () => setDialog("daily_request") },
          { label: "Project Fund Request", detail: "A project is short of money", onClick: () => openForm("request-working-funds") },
        ]} />
      </Modal> : null}

      {dialog === "move" ? <Modal title="What do you want to do?" close={() => setDialog(null)} dismissible>
        <ChoiceList choices={[
          { label: "Add to Capital", detail: "New money to keep in reserve", onClick: () => openFundDialog("capital") },
          { label: "Add to Working", detail: "New money to use now", onClick: () => openFundDialog("add_working") },
          { label: "Capital to Working", detail: "Use money from the reserve", onClick: () => openFundDialog("transfer") },
          { label: "Working to Capital", detail: "Put money back in reserve", onClick: () => openFundDialog("return_capital") },
        ]} />
      </Modal> : null}

      {dialog === "purchase_requests" ? <Modal title="Cash out a purchase request" detail="Open a request to check its items, then cash it out or request a revision." close={() => setDialog(null)} dismissible>
        {!purchaseList.data ? purchaseList.error ? <LoadFailed retry={purchaseList.reload} /> : <LoadingState variant="section" label="Loading purchase requests..." /> : waitingPurchases.length ? (
          <ChoiceList choices={waitingPurchases.map((request) => ({
            label: `${request.request_no} · ${amount(request.total_amount)}`,
            detail: [request.project_name, request.supplier_name, dateLabel(request.created_at)].join(" · "),
            onClick: () => { setDialog(null); openPurchase(request.id); },
          }))} />
        ) : <EmptyState>No purchase requests are waiting for Finance.</EmptyState>}
      </Modal> : null}

      {dialog === "return_support" ? <Modal title="Working Funds Repayment" detail="Only finished projects with client money can repay working funds." close={() => setDialog(null)} dismissible>
        {repayableRequests === null ? <LoadingState variant="section" label="Loading projects..." /> : repayableRequests.length ? (
          <ChoiceList choices={repayableRequests.map((request) => ({
            label: textValue(request, "project_name", "Project"),
            detail: `${amount(request.outstanding_amount)} to repay · ${textValue(request, "purpose")}`,
            onClick: () => startRepayment(request),
          }))} />
        ) : <EmptyState>No finished project has working funds to repay.</EmptyState>}
      </Modal> : null}

      {fundMove ? <Modal title={fundMove.title} close={() => setDialog(null)}>
        <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={submitFundMove}>
          <BalancePreview currentLabel={fundMove.balanceLabel} current={fundMove.balance} afterLabel={fundMove.afterLabel} after={fundMove.balance + fundMove.direction * (Number(fundForm.amount) || 0)} />
          <Field label="Amount" value={fundForm.amount} onChange={(value) => setFundForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <Field label="Reference (optional)" value={fundForm.reference} onChange={(value) => setFundForm((current) => ({ ...current, reference: value }))} placeholder="Bank or voucher reference" maxLength={160} />
          <div className="sm:col-span-2"><TextArea label="Note" value={fundForm.note} onChange={(value) => setFundForm((current) => ({ ...current, note: value }))} placeholder="Why is this money being moved?" required maxLength={2000} /></div>
          <div className="flex justify-end gap-2 sm:col-span-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}>{fundMove.icon}{fundMove.action}</button></div>
        </form>
      </Modal> : null}

      {dialog === "daily_request" ? <Modal title="Daily Fund Request" detail="Request a non-project expense budget. GM approval transfers the approved amount from Working Funds into Daily Fund." close={() => setDialog(null)}>
        <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={submitDailyFundRequest}>
          <Field label="Requested amount" value={dailyFundForm.amount} onChange={(value) => setDailyFundForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <Field label="Fund date" value={dailyFundForm.date} onChange={(value) => setDailyFundForm((current) => ({ ...current, date: value }))} type="date" required />
          <div className="sm:col-span-2"><Field label="Purpose" value={dailyFundForm.purpose} onChange={(value) => setDailyFundForm((current) => ({ ...current, purpose: value }))} placeholder="Daily office and operating expenses" required /></div>
          <div className="sm:col-span-2"><TextArea label="Note" value={dailyFundForm.note} onChange={(value) => setDailyFundForm((current) => ({ ...current, note: value }))} placeholder="Optional breakdown or context for the GM" /></div>
          <div className="flex justify-end gap-2 sm:col-span-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit Daily Fund Request</button></div>
        </form>
      </Modal> : null}

      {dailyFundReturnRequest ? <Modal title="Daily Funds Return" detail="Return unused daily funds to working funds after GM approval." close={() => setDailyFundReturnRequest(null)}>
        <form className="space-y-4" onSubmit={submitDailyFundReturn}>
          <div className="grid gap-3 sm:grid-cols-2"><Metric label="Available Daily Fund" value={amount(dailySnapshot?.daily_fund_balance)} tone="warning" /><Field label="Return amount" value={dailyFundReturnAmount} onChange={setDailyFundReturnAmount} type="number" min="0.01" max={String(numberValue(dailySnapshot, "daily_fund_balance"))} step="0.01" required /></div>
          <LaterReceiptField label="Upload Receipt (optional)" ariaLabel="Choose Daily Funds Return receipt image" file={returnReceiptFile} hint="You can add this later." onChange={setReturnReceiptFile} onProblem={showError} />
          <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit return</button></div>
        </form>
      </Modal> : null}

      {selectedRequest ? (
        <Modal title="Project Fund Request" close={() => setSelectedRequest(null)} dismissible>
          <div className="space-y-4">
            <FinanceFacts items={[
              ["Status", <FinanceStatus key="status" status={selectedRequest.status} />],
              ["Project", compactDescription(selectedRequest.project_name, selectedRequest.client_name, selectedRequest.company_name)],
              ["Requested", amount(selectedRequest.requested_amount)],
              ["Approved", numberValue(selectedRequest, "approved_amount") > 0 ? amount(selectedRequest.approved_amount) : ""],
              ["Purpose", textValue(selectedRequest, "purpose")],
              ["Still to repay", numberValue(selectedRequest, "outstanding_amount") > 0 ? amount(selectedRequest.outstanding_amount) : ""],
              ["Requested by", compactDescription(personName(selectedRequest, "requested_by"), dateLabel(selectedRequest.requested_at))],
              ["Reviewed by", textValue(selectedRequest, "approved_at") ? compactDescription(personName(selectedRequest, "approved_by"), dateLabel(selectedRequest.approved_at)) : ""],
            ]} />
            <RequestBreakdown lines={requestLines} error={requestLinesError} />
            <NoteBlock label="Request note" value={selectedRequest.note} />
            <NoteBlock label="GM note" value={selectedRequest.decision_note} />
            <div className="flex justify-end empty:hidden">{cancelButton("working_request", selectedRequest)}</div>
          </div>
        </Modal>
      ) : null}

      {reviewRequest ? (
        <Modal title="Review Project Fund Request" close={() => setReviewRequest(null)}>
          <div className="space-y-4">
            <FinanceFacts items={[
              ["Project", compactDescription(reviewRequest.project_name, reviewRequest.client_name, reviewRequest.company_name)],
              ["Purpose", textValue(reviewRequest, "purpose")],
              ["Requested by", compactDescription(personName(reviewRequest, "requested_by"), dateLabel(reviewRequest.requested_at))],
              ["Requested amount", amount(reviewRequest.requested_amount)],
            ]} />
            <NoteBlock label="Request note" value={reviewRequest.note} />
            <RequestBreakdown lines={requestLines} error={requestLinesError} />
            <Field label="Approved amount" value={approvalAmount} onChange={setApprovalAmount} type="number" min="0.01" step="0.01" required />
            <BalancePreview currentLabel="Working Funds now" current={numberValue(currentFundBalances, "working_funds")} afterLabel="After approval" after={numberValue(currentFundBalances, "working_funds") - (Number(approvalAmount) || 0)} />
            <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} placeholder="Required when rejecting, so Finance knows why" />
            <div className="flex flex-wrap justify-end gap-2"><button type="button" className="button-secondary" onClick={() => void reviewRequestDecision("rejected")} disabled={saving || !decisionNote.trim()}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button><button type="button" className="button-success inline-flex items-center gap-1" onClick={() => void reviewRequestDecision("approved")} disabled={saving || !(Number(approvalAmount) > 0)}><Check size={14} /> Approve &amp; release</button></div>
          </div>
        </Modal>
      ) : null}

      {reviewDailyFundRequest ? (
        <Modal title="Review Daily Fund Request" close={() => setReviewDailyFundRequest(null)}>
          <div className="space-y-4">
            <FinanceFacts items={[
              ["Purpose", textValue(reviewDailyFundRequest, "purpose")],
              ["Fund date", dateLabel(reviewDailyFundRequest.fund_date)],
              ["Requested by", compactDescription(personName(reviewDailyFundRequest, "requested_by"), dateLabel(reviewDailyFundRequest.requested_at))],
              ["Requested amount", amount(reviewDailyFundRequest.requested_amount)],
              ["Daily Fund now", amount(dailySnapshot?.daily_fund_balance)],
            ]} />
            <NoteBlock label="Request note" value={reviewDailyFundRequest.note} />
            <Field label="Approved amount" value={approvalAmount} onChange={setApprovalAmount} type="number" min="0.01" step="0.01" required />
            <BalancePreview currentLabel="Working Funds now" current={numberValue(currentFundBalances, "working_funds")} afterLabel="After approval" after={numberValue(currentFundBalances, "working_funds") - (Number(approvalAmount) || 0)} />
            <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} placeholder="Required when rejecting, so Finance knows why" />
            <div className="flex flex-wrap justify-end gap-2"><button type="button" className="button-secondary" onClick={() => void reviewDailyFundDecision("rejected")} disabled={saving || !decisionNote.trim()}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button><button type="button" className="button-success inline-flex items-center gap-1" onClick={() => void reviewDailyFundDecision("approved")} disabled={saving || !(Number(approvalAmount) > 0)}><Check size={14} /> Approve &amp; allocate</button></div>
          </div>
        </Modal>
      ) : null}

      {reviewTransaction ? <Modal title={"Review " + transactionLabel(reviewTransaction)} close={() => setReviewTransaction(null)}>
        <div className="space-y-4">
          <TransactionHeadline row={reviewTransaction} view={transactionView} reviewing />
          <FinanceFacts items={transactionFacts(reviewTransaction)} />
          <NoteBlock label="Note" value={reviewTransaction.note} />
          <BalancePreview {...transactionImpact(reviewTransaction)} />
          {textValue(reviewTransaction, "receipt_storage_path") ? <button type="button" className="button-secondary inline-flex items-center gap-1.5 text-[11px]" onClick={() => void openReceipt(textValue(reviewTransaction, "receipt_storage_path"))}><ReceiptText size={13} /> View receipt</button> : missingReceipt(reviewTransaction) ? <p className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--color-warning-text)]">No receipt yet. You can still approve this, and Accounting can add the receipt later.</p> : <p className="text-[12px] text-[var(--color-text-secondary)]">No receipt is attached to this entry.</p>}
          <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} placeholder={canRequestTransactionRevision(reviewTransaction) ? "Required when rejecting or requesting a revision" : "Required when rejecting, so Finance knows why"} />
          <p className="text-[11px] leading-5 text-[var(--color-text-secondary)]">Rejecting is final.{canRequestTransactionRevision(reviewTransaction) ? " Request a revision if Accounting only needs to fix something." : " Accounting must send a new entry."}</p>
          <div className="flex flex-wrap justify-end gap-2"><button type="button" className="button-secondary" onClick={() => void reviewTransactionDecision("rejected")} disabled={saving || !decisionNote.trim()}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button>{canRequestTransactionRevision(reviewTransaction) ? <button type="button" className="button-secondary" onClick={() => void reviewTransactionDecision("revision_requested")} disabled={saving || !decisionNote.trim()}><Send size={14} className="button-icon" aria-hidden="true" />Request revision</button> : null}<button type="button" className="button-success inline-flex items-center gap-1" onClick={() => void reviewTransactionDecision("approved")} disabled={saving}><Check size={14} /> Approve &amp; post</button></div>
        </div>
      </Modal> : null}

      {selectedDailyHistoryRequest ? <Modal title="Daily Fund Request" close={() => setSelectedDailyHistoryRequest(null)} dismissible>
        <div className="space-y-4">
          <FinanceFacts items={[
            ["Status", <FinanceStatus key="status" status={selectedDailyHistoryRequest.status} />],
            ["Fund date", dateLabel(selectedDailyHistoryRequest.fund_date)],
            ["Requested", amount(selectedDailyHistoryRequest.requested_amount)],
            ["Approved", numberValue(selectedDailyHistoryRequest, "approved_amount") > 0 ? amount(selectedDailyHistoryRequest.approved_amount) : ""],
            ["Purpose", textValue(selectedDailyHistoryRequest, "purpose")],
            ["Money moves", "Working Funds to Daily Fund"],
            ["Requested by", compactDescription(personName(selectedDailyHistoryRequest, "requested_by"), dateLabel(selectedDailyHistoryRequest.requested_at))],
            ["Reviewed by", textValue(selectedDailyHistoryRequest, "approved_at") ? compactDescription(personName(selectedDailyHistoryRequest, "approved_by"), dateLabel(selectedDailyHistoryRequest.approved_at)) : ""],
          ]} />
          <NoteBlock label="Request note" value={selectedDailyHistoryRequest.note} />
          <NoteBlock label="GM note" value={selectedDailyHistoryRequest.decision_note} />
          <div className="flex justify-end empty:hidden">{cancelButton("daily_request", selectedDailyHistoryRequest)}</div>
        </div>
      </Modal> : null}

      {repaymentRequest ? <Modal title="Working Funds Repayment" detail="The project repays the money it borrowed from working funds, after GM approval." close={() => setRepaymentRequest(null)}>
        <form className="space-y-4" onSubmit={submitRepayment}><div className="grid gap-3 sm:grid-cols-2"><Metric label="Project" value={textValue(repaymentRequest, "project_name")} /><Field label="Repayment amount" value={repaymentAmount} onChange={setRepaymentAmount} type="number" min="0.01" step="0.01" required /></div><LaterReceiptField label="Upload Receipt (optional)" ariaLabel="Choose Working Funds Repayment receipt image" file={returnReceiptFile} hint="You can add this later." onChange={setReturnReceiptFile} onProblem={showError} /><div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit repayment</button></div></form>
      </Modal> : null}

      {selectedTransaction ? <Modal title={transactionLabel(selectedTransaction)} close={() => setSelectedTransaction(null)} dismissible>
        <div className="space-y-4">
          <TransactionHeadline row={selectedTransaction} view={transactionView} />
          <FinanceFacts items={[
            ...transactionFacts(selectedTransaction),
            ["Money moves", selectedMovement.sourceAccount + " to " + selectedMovement.destinationAccount],
            ["Reviewed by", textValue(selectedTransaction, "status") === "pending" ? "" : compactDescription(personName(selectedTransaction, "reviewed_by", "approved_by"), dateLabel(selectedTransaction.reviewed_at ?? selectedTransaction.approved_at))],
          ]} />
          <NoteBlock label="Note" value={selectedTransaction.note} />
          <NoteBlock label="GM note" value={selectedTransaction.decision_note} />
          <div className="flex flex-wrap justify-end gap-2">
            {textValue(selectedTransaction, "source_purchase_request_id") ? <button type="button" className="button-secondary text-[11px]" onClick={() => openPurchase(textValue(selectedTransaction, "source_purchase_request_id"))}><Eye size={14} className="button-icon" aria-hidden="true" />View purchase request</button> : null}
            {textValue(selectedTransaction, "working_fund_request_id") ? <button type="button" className="button-secondary text-[11px]" onClick={() => void openLinkedRequest("working", textValue(selectedTransaction, "working_fund_request_id"))}><Eye size={14} className="button-icon" aria-hidden="true" />View Project Fund Request</button> : null}
            {textValue(selectedTransaction, "daily_fund_request_id") ? <button type="button" className="button-secondary text-[11px]" onClick={() => void openLinkedRequest("daily", textValue(selectedTransaction, "daily_fund_request_id"))}><Eye size={14} className="button-icon" aria-hidden="true" />View Daily Fund Request</button> : null}
            {textValue(selectedTransaction, "receipt_storage_path") ? <button type="button" className="button-secondary inline-flex items-center gap-1.5 text-[11px]" onClick={() => void openReceipt(textValue(selectedTransaction, "receipt_storage_path"))}><ReceiptText size={13} /> View receipt</button> : null}
            {canOperate && (canAddReceipt(selectedTransaction) || (textValue(selectedTransaction, "status") === "pending" && textValue(selectedTransaction, "receipt_storage_path"))) ? <button type="button" className="button-secondary text-[11px]" onClick={() => openReceiptForm(selectedTransaction)}><ReceiptText size={14} className="button-icon" aria-hidden="true" />{canAddReceipt(selectedTransaction) ? "Add receipt" : "Replace receipt"}</button> : null}
            {cancelButton("transaction", selectedTransaction)}
            {gm && textValue(selectedTransaction, "status") === "approved" && textValue(selectedTransaction, "transaction_kind") !== "adjustment" && !textValue(selectedTransaction, "source_production_cash_advance_id") ? <button type="button" className="button-danger text-[11px]" onClick={() => { setVoidTransaction(selectedTransaction); setVoidReason(""); setSelectedTransaction(null); }}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Reverse posted transaction</button> : null}
          </div>
        </div>
      </Modal> : null}

      {receiptTarget ? <Modal title={textValue(receiptTarget, "receipt_storage_path") ? "Replace receipt" : "Add receipt"} detail={textValue(receiptTarget, "status") === "pending" ? "You can still replace the receipt until the GM approves this entry." : "This entry is already approved, so the receipt cannot be changed after you add it."} close={() => setReceiptTarget(null)}>
        <form className="space-y-4" onSubmit={submitReceipt}>
          <FinanceFacts items={[["Entry", transactionLabel(receiptTarget)], ["Amount", amount(receiptTarget.amount)], ["Project or fund", transactionSourceLabel(receiptTarget)], ["Date", dateLabel(receiptTarget.transaction_date)]]} />
          <NoteBlock label="Note" value={receiptTarget.note} />
          {textValue(receiptTarget, "source_production_cash_advance_id") ? <p className="text-[12px] text-[var(--color-text-secondary)]">This receipt is used for every Box Maker payment in the same cashout.</p> : null}
          <div><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image<RequiredMark /></span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={receiptFile ? [receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError(receiptProblem); return; } setReceiptFile(file); }} /></div>
          <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-primary" disabled={saving || !receiptFile}><Save size={14} className="button-icon" aria-hidden="true" />Save receipt</button></div>
        </form>
      </Modal> : null}

      {voidTransaction ? <Modal title={voidTitle} close={() => { setVoidTransaction(null); setVoidReason(""); }}>
        <form className="space-y-4" onSubmit={submitVoid}>
          <FinanceFacts items={[["Entry", transactionLabel(voidTransaction)], ["Amount", amount(voidTransaction.amount)], ["Project or fund", transactionSourceLabel(voidTransaction)], ["Date", dateLabel(voidTransaction.transaction_date)]]} />
          <p className="text-[12px] leading-5 text-[var(--color-text-secondary)]">The entry stays in the history as Reversed, and an opposite entry returns the money.</p>
          <TextArea label={voidReasonLabel} value={voidReason} onChange={setVoidReason} placeholder={voidReasonPlaceholder} required />
          <div className="flex justify-end gap-2"><ModalCancel /><button type="submit" className="button-danger" disabled={saving || !voidReason.trim()}><Ban size={14} className="button-icon" aria-hidden="true" />{voidActionLabel}</button></div>
        </form>
      </Modal> : null}

    </div>
  );
}

function RequestBreakdown({ lines, error }: { lines: Row[] | null; error: string | null }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)]">
      <div className="border-b border-[var(--color-border)] px-3 py-2 text-[11px] font-semibold text-[var(--color-text-primary)]">Expense breakdown</div>
      {error ? <p className="px-3 py-3 text-[12px] text-[var(--color-danger-text)]">The breakdown could not be loaded. {friendlyMessage(error)}</p>
        : !lines ? <p className="px-3 py-3 text-[12px] text-[var(--color-text-secondary)]">Loading breakdown...</p>
          : lines.length ? <div className="divide-y divide-[var(--color-border)]">{lines.map((line) => <div key={textValue(line, "id")} className="flex items-center justify-between gap-3 px-3 py-2 text-[12px]"><span className="min-w-0 break-words">{textValue(line, "description")} <span className="text-[11px] text-[var(--color-text-secondary)]"> · {textValue(line, "category")}</span></span><strong className="tabular-nums">{amount(line.amount)}</strong></div>)}</div>
            : <p className="px-3 py-3 text-[12px] text-[var(--color-text-secondary)]">No breakdown was added.</p>}
    </div>
  );
}

function CostingTable({ groups, total }: { groups: CostingGroup[]; total: number }) {
  return (
    <div className="overflow-x-auto">
      <p className="border-b border-[var(--color-border)] px-4 py-3 text-[11px] text-[var(--color-text-secondary)]">Pricing Officer direct costs only. Markups, VAT, commission, and profit are not included.</p>
      <table className="w-full text-[12px]" aria-label="Costing breakdown">
        <thead><tr><th scope="col" className="text-left!">Description</th><th scope="col" className="text-right!">Qty</th><th scope="col" className="text-right!">Unit cost</th><th scope="col" className="text-right!">Total</th></tr></thead>
        {groups.map((group) => (
          <tbody key={group.key}>
            <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-subtle)]">
              <th scope="rowgroup" colSpan={3} className="text-left! font-semibold text-[var(--color-text-primary)]">{group.productDescription}<span className="ml-2 font-normal text-[var(--color-text-secondary)]">Quotation quantity: {group.productQuantity}</span></th>
              <td className="whitespace-nowrap text-right! font-semibold tabular-nums">{amount(group.totalDirectCost)}</td>
            </tr>
            {group.lines.map((line) => (
              <tr key={textValue(line, "line_id")} className="border-b border-[var(--color-border)]">
                <td className="text-left!"><LongText text={textValue(line, "description")} /></td>
                <td className="text-right! tabular-nums">{textValue(line, "quantity")}</td>
                <td className="whitespace-nowrap text-right! tabular-nums">{amount(line.unit_cost)}</td>
                <td className="whitespace-nowrap text-right! tabular-nums">{amount(line.line_total)}</td>
              </tr>
            ))}
          </tbody>
        ))}
        <tfoot><tr><th scope="row" colSpan={3} className="text-left! font-semibold text-[var(--color-text-primary)]">Total direct cost</th><td className="whitespace-nowrap text-right! text-[14px] font-bold tabular-nums">{amount(total)}</td></tr></tfoot>
      </table>
    </div>
  );
}

const historyTypeOptions = [
  { value: "project_cash_in", label: "Cash In" },
  { value: "project_cash_out", label: "Cash Out (Project Fund)" },
  { value: "project_cash_out_return", label: "Purchase money returned" },
  { value: "operating_cash_out", label: "Cash Out (Daily Fund)" },
  { value: "commission_payout", label: "Commission payout" },
  { value: "capital_contribution", label: "Money added to Capital" },
  { value: "capital_to_working", label: "Capital to Working" },
  { value: "working_to_capital", label: "Working to Capital" },
  { value: "working_fund_support", label: "Project Fund Request (released)" },
  { value: "working_fund_repayment", label: "Working Funds Repayment" },
  { value: "daily_fund_allocation", label: "Daily Fund Request (released)" },
  { value: "daily_fund_return", label: "Daily Funds Return" },
  { value: "adjustment", label: "Reversal" },
  { value: "working_fund_request", label: "Project Fund Request" },
  { value: "daily_fund_request", label: "Daily Fund Request" },
];

const totalsNote = "Totals count approved entries only. A reversed entry and its reversal cancel out.";

/** Reversals and fund moves only have a system category, which their name already says. */
const entryCategory = (row: Row) => textValue(row, "transaction_kind") !== "adjustment" && belongsToView(row, "cash") ? shownCategory(row) : "";

/** Amounts that do not count in the totals are shown lighter. */
const entryAmount = (row: Row, value: number) =>
  value ? <span className={movesLedger(row) ? undefined : "text-[var(--color-text-secondary)]"}>{amount(value)}</span> : null;

/** Green with a plus is money in, red with a minus is money out. A move between funds has neither, and an entry that is not posted is gray. */
function MovementAmount({ row, in: moneyIn, out: moneyOut, transfer, reviewing = false }: { row: Row; in: number; out: number; transfer: number; reviewing?: boolean }) {
  if (transfer) return <>{reviewing ? amount(Math.abs(transfer)) : entryAmount(row, Math.abs(transfer))}</>;
  const change = moneyIn - moneyOut;
  const tone = !reviewing && !movesLedger(row) ? "text-[var(--color-text-secondary)]" : "font-semibold " + (change > 0 ? "text-[var(--color-success-text)]" : "text-[var(--color-danger-text)]");
  return <span className={tone}>{change > 0 ? "+" : "−"}{amount(Math.abs(change))}</span>;
}

function EntryStatus({ row }: { row: Row }) {
  return (
    <>
      <FinanceStatus status={entryStatus(row)} />
      {missingReceipt(row) ? <span className="mt-1 block text-[11px] text-[var(--color-warning-text)]">No receipt yet</span> : null}
    </>
  );
}

/** The top of an entry's details: a large amount, with the status on the right. A review keeps the colors, as every entry in it is pending. */
function TransactionHeadline({ row, view, reviewing = false }: { row: Row; view: LedgerView; reviewing?: boolean }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <p className="min-w-0 break-words font-semibold leading-tight tracking-tight tabular-nums text-[var(--color-text-primary)]" style={{ fontSize: "clamp(18px, 2vw, 24px)" }}>
        <MovementAmount row={row} {...entryMovement(row, view)} reviewing={reviewing} />
      </p>
      {reviewing ? null : <div className="sm:text-right"><EntryStatus row={row} /></div>}
    </div>
  );
}

function ChoiceList({ choices }: { choices: Array<{ label: string; detail: string; waiting?: number; disabled?: boolean; onClick: () => void }> }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {choices.map((choice) => (
        <button key={choice.label} type="button" disabled={choice.disabled} onClick={choice.onClick} className="rounded-lg border border-[var(--color-border)] px-3 py-2.5 text-left transition-colors hover:border-[var(--color-accent-border)] hover:bg-[var(--color-accent-subtle)] disabled:cursor-not-allowed disabled:opacity-60">
          <span className="flex items-start justify-between gap-2">
            <span className="min-w-0 text-[13px] font-semibold text-[var(--color-text-primary)]">{choice.label}</span>
            {choice.waiting ? (
              <span className="min-w-5 shrink-0 rounded-full bg-[var(--color-accent-subtle)] px-1.5 py-0.5 text-center text-[10px] font-semibold text-[var(--color-accent-text)]">
                {choice.waiting > 99 ? "99+" : choice.waiting}<span className="sr-only"> waiting</span>
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-[11px] leading-4 text-[var(--color-text-secondary)]">{choice.detail}</span>
        </button>
      ))}
    </div>
  );
}

function TransactionsHistoryTable({
  rows,
  filters,
  projects,
  actors,
  canApprove,
  onFilterChange,
  onOpen,
  onReview,
  onRevise,
  onAddReceipt,
}: {
  rows: FinanceHistoryRow[];
  filters: HistoryFilters;
  projects: Row[];
  actors: string[];
  canApprove: boolean;
  onFilterChange: (changes: Partial<HistoryFilters>) => void;
  onOpen: (item: FinanceHistoryRow) => void;
  onReview: (item: FinanceHistoryRow) => void;
  onRevise?: (transaction: Row) => void;
  onAddReceipt?: (transaction: Row) => void;
}) {
  const totals = ledgerTotals(rows.filter((row) => row.kind === "transaction").map((row) => row.sourceRow), "company");
  const movement = (row: FinanceHistoryRow) => row.kind === "transaction"
    ? entryMovement(row.sourceRow, "company")
    : { in: 0, out: 0, transfer: row.amount };
  const historyProjectOptions: SearchableOption[] = [
    { value: "all", label: "All", searchText: "all projects funds" },
    { value: "non_project", label: "Non-project / fund activity", searchText: "non project fund activity" },
    ...projects.map((project) => {
      const projectName = textValue(project, "project_name");
      const companyName = textValue(project, "company_name");
      const clientName = textValue(project, "client_name");
      const quotationNumber = textValue(project, "quotation_number") || textValue(project, "quotation_no");
      return {
        value: textValue(project, "project_fund_id"),
        label: formatProjectOptionLabel({ quotationNumber, projectName, companyName, clientName }),
        searchText: [projectName, companyName, clientName, quotationNumber, textValue(project, "project_type")].filter(Boolean).join(" "),
      };
    }),
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-3 border-b border-[var(--color-border)] p-4 sm:p-5 xl:grid-cols-6">
        <label className="col-span-2 block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Search</span>
          <input className="input mt-1 w-full" value={filters.search} onChange={(event) => onFilterChange({ search: event.target.value })} placeholder="Project, category, reference, or person" />
        </label>
        <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Type</span>
          <select className="input mt-1 w-full" value={filters.type} onChange={(event) => onFilterChange({ type: event.target.value })}>
            <option value="all">All types</option>
            {historyTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Status</span>
          <select className="input mt-1 w-full" value={filters.status} onChange={(event) => onFilterChange({ status: event.target.value })}>
            <option value="all">All statuses</option>
            {["pending", "approved", "revision_requested", "corrected", "rejected", "cancelled", "voided"].map((status) => <option key={status} value={status}>{financeStatusLabel(status)}</option>)}
            <option value="missing_receipt">No receipt yet</option>
          </select>
        </label>
        <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Project / fund</span>
          <SearchableSelect options={historyProjectOptions} value={filters.project} onChange={(value) => onFilterChange({ project: value })} placeholder="All projects and funds" searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Project or fund filter" clearable={false} className="mt-1" />
        </label>
        <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Person</span>
          <select className="input mt-1 w-full" value={filters.actor} onChange={(event) => onFilterChange({ actor: event.target.value })}>
            <option value="all">Everyone</option>
            {actors.map((actor) => <option key={actor} value={actor}>{actor}</option>)}
          </select>
        </label>
      </div>
      {rows.length ? (
        <>
          <FinanceTotals
            items={[
              { label: "Money in", value: amount(totals.in), className: "text-[var(--color-success-text)]" },
              { label: "Money out", value: amount(totals.out), className: "text-[var(--color-danger-text)]" },
              { label: "Difference", value: amount(totals.net), className: totals.net < 0 ? "text-[var(--color-danger-text)]" : undefined },
            ]}
            note={totalsNote + " An amount without + or − only moved between funds."}
          />
          <FinanceTable
            label="Finance money movement history"
            rows={rows}
            rowKey={(row) => row.key}
            minWidth={960}
            columns={[
              { label: "Date", cell: (row) => <>{dateLabel(row.activityDate)}{timeLabel(row.activityTime) ? <span className="block text-[11px] text-[var(--color-text-secondary)]">{timeLabel(row.activityTime)}</span> : null}</> },
              { label: "Description", card: "title", cell: (row) => <EntryDescription title={row.activity} lines={[row.kind === "transaction" ? entryCategory(row.sourceRow) : textValue(row.sourceRow, "purpose"), compactDescription(row.projectName, row.clientName, row.companyName)]} /> },
              { label: "From and to", cell: (row) => <>{row.sourceAccount} <span aria-label="to">→</span> {row.destinationAccount}</> },
              { label: "Status", card: "status", cell: (row) => <EntryStatus row={row.sourceRow} /> },
              { label: "Amount", align: "right", cell: (row) => <MovementAmount row={row.sourceRow} {...movement(row)} /> },
            ]}
            actions={(row) => (
              <>
                <RowButton label="Open" onClick={() => onOpen(row)} />
                {canApprove && row.status === "pending" ? <RowButton primary label="Review" onClick={() => onReview(row)} /> : null}
                {onRevise && row.kind === "transaction" && row.status === "revision_requested" && canRequestTransactionRevision(row.sourceRow) ? <RowButton primary label="Correct & resubmit" onClick={() => onRevise(row.sourceRow)} /> : null}
                {onAddReceipt && missingReceipt(row.sourceRow) ? <RowButton label="Add receipt" onClick={() => onAddReceipt(row.sourceRow)} /> : null}
              </>
            )}
          />
        </>
      ) : <EmptyState>No finance transactions match the selected month and filters.</EmptyState>}
    </>
  );
}

/** Entries of one fund with In, Out, and totals that match its ledger. */
function ActivityTable({
  transactions,
  view,
  fund,
  canApprove,
  onOpen,
  onReview,
  onRevise,
  onAddReceipt,
}: {
  transactions: Row[];
  view: LedgerView;
  /** Set on the Funds page: the fund's balance at the start, at the end, and after each entry. */
  fund?: { balances: ReturnType<typeof fundRunningBalances>; startLabel: string; endLabel: string };
  canApprove: boolean;
  onOpen: (transaction: Row, view: LedgerView) => void;
  onReview: (transaction: Row, view: LedgerView) => void;
  onRevise?: (transaction: Row) => void;
  onAddReceipt?: (transaction: Row) => void;
}) {
  if (!transactions.length && !fund) return <EmptyState>{view === "project" ? "No entries for this project yet." : "No entries for this period."}</EmptyState>;
  const totals = ledgerTotals(transactions, view);
  return (
    <>
      <FinanceTotals
        items={fund ? [
          { label: fund.startLabel, value: amount(fund.balances.start) },
          { label: "Money in", value: amount(totals.in), className: "text-[var(--color-success-text)]" },
          { label: "Money out", value: amount(totals.out), className: "text-[var(--color-danger-text)]" },
          { label: fund.endLabel, value: amount(fund.balances.end), className: fund.balances.end < 0 ? "text-[var(--color-danger-text)]" : undefined },
        ] : [
          { label: "Total In", value: amount(totals.in), className: "text-[var(--color-success-text)]" },
          { label: "Total Out", value: amount(totals.out), className: "text-[var(--color-danger-text)]" },
          { label: view === "project" ? "Project balance" : "Difference", value: amount(totals.net), className: totals.net < 0 ? "text-[var(--color-danger-text)]" : undefined },
        ]}
        note={totalsNote}
      />
      {transactions.length ? <FinanceTable
        label="Finance activity"
        rows={transactions}
        rowKey={(transaction) => textValue(transaction, "id")}
        minWidth={820}
        columns={[
          { label: "Date", cell: (transaction) => dateLabel(transaction.transaction_date) },
          {
            label: "Description",
            card: "title",
            cell: (transaction) => (
              <EntryDescription
                title={view === "project" && !fund ? entryCategory(transaction) || transactionLabel(transaction) : transactionLabel(transaction)}
                lines={view === "project" && !fund
                  ? [transactionLabel(transaction), textValue(transaction, "note")]
                  : [entryCategory(transaction), textValue(transaction, "project_fund_id") ? compactDescription(transaction.project_name, transaction.client_name, transaction.company_name) : "", textValue(transaction, "note")]}
              />
            ),
          },
          { label: "Status", card: "status", cell: (transaction) => <EntryStatus row={transaction} /> },
          { label: "Amount", align: "right", cell: (transaction) => <MovementAmount row={transaction} {...entryMovement(transaction, view)} /> },
          ...(fund ? [{ label: "Balance", align: "right" as const, cell: (transaction: Row) => {
            const balance = fund.balances.after.get(textValue(transaction, "id"));
            return balance === undefined ? null : <strong>{amount(balance)}</strong>;
          } }] : []),
        ]}
        actions={(transaction) => (
          <>
            <RowButton label="Open" onClick={() => onOpen(transaction, view)} />
            {canApprove && textValue(transaction, "status") === "pending" ? <RowButton primary label="Review" onClick={() => onReview(transaction, view)} /> : null}
            {onRevise && textValue(transaction, "status") === "revision_requested" && canRequestTransactionRevision(transaction) ? <RowButton primary label="Correct & resubmit" onClick={() => onRevise(transaction)} /> : null}
            {onAddReceipt && missingReceipt(transaction) ? <RowButton label="Add receipt" onClick={() => onAddReceipt(transaction)} /> : null}
          </>
        )}
      /> : <EmptyState>No entries for this period.</EmptyState>}
    </>
  );
}

function ApprovalTable({
  items,
  canReview,
  onOpen,
  onTransactionReview,
  onWorkingReview,
  onDailyReview,
}: {
  items: FinanceApprovalItem[];
  /** For people who follow an item but do not approve it. */
  onOpen?: (item: FinanceApprovalItem) => void;
  canReview: boolean;
  onTransactionReview: (transaction: Row) => void;
  onWorkingReview: (request: Row) => void;
  onDailyReview: (request: Row) => void;
}) {
  if (!items.length) return <EmptyState>Nothing is waiting for approval.</EmptyState>;
  return (
    <FinanceTable
      label="Finance approvals"
      rows={items}
      rowKey={(item) => `${item.kind}-${item.id}`}
      minWidth={820}
      columns={[
        { label: "Date", cell: (item) => dateLabel(item.date) },
        { label: "Type", cell: (item) => item.type },
        { label: "Description", card: "title", cell: (item) => <><EntryDescription title={item.activity} lines={[item.project]} />{item.transaction && missingReceipt(item.transaction) ? <span className="mt-0.5 block text-[11px] text-[var(--color-warning-text)]">No receipt yet</span> : null}</> },
        { label: "Submitted by", cell: (item) => item.requestedBy },
        { label: "Amount", align: "right", cell: (item) => <strong>{amount(item.amount)}</strong> },
      ]}
      actions={canReview ? (item) => (
        <RowButton
          primary
          label="Review"
          onClick={() => {
            if (item.transaction) onTransactionReview(item.transaction);
            else if (item.request) onWorkingReview(item.request);
            else if (item.dailyRequest) onDailyReview(item.dailyRequest);
          }}
        />
      ) : onOpen ? (item) => <RowButton label="Open" onClick={() => onOpen(item)} /> : undefined}
    />
  );
}
