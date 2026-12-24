"use client";

import { TableActions, ActionIcon } from "@/components/ui/table-actions";
import { friendlyMessage } from "@/lib/friendly-message";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Landmark,
  Pencil,
  Printer,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Wallet,
  X,
  ClipboardCheck,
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
import { ClientCompanyNames } from "@/components/ui/client-company-names";
import { FileUploadControl } from "@/components/ui/file-upload-control";
import { LoadingState } from "@/components/ui/loading-state";
import { NotificationDialog } from "@/components/ui/notification-dialog";
import { SearchableSelect, type SearchableOption } from "@/components/ui/searchable-select";
import { TABLE_PAGE_SIZE, TablePagination } from "@/components/ui/table-pagination";
import { formatProjectOptionLabel } from "@/lib/project-option-label";
import { createClient } from "@/lib/supabase/client";

type Row = Record<string, unknown>;
type RevisedTab = "dashboard" | "funds" | "daily_fund" | "transactions" | "requests" | "approvals" | "projects" | "commissions" | "history";
type DialogKind = "capital" | "transfer" | "return_capital" | "daily_request" | "daily_return" | "cash_in" | "cash_out" | null;
type CategoryDirection = "income" | "expense";
type FinanceDataPeriod = "month" | "all";
type CategoryEditor = { direction: CategoryDirection; id: string | null; name: string };
type CashOutSource = "project" | "non_project" | "box_maker";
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
  period: "all" | "today" | "month";
  type: string;
  status: string;
  project: string;
  actor: string;
};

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

const amount = (value: unknown) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

const numberValue = (row: Row | null | undefined, key: string) => {
  const value = Number(row?.[key]);
  return Number.isFinite(value) ? value : 0;
};

const textValue = (row: Row | null | undefined, key: string, fallback = "") => {
  const value = row?.[key];
  return value === null || value === undefined ? fallback : String(value);
};

const dateLabel = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + "T00:00:00" : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" }).format(parsed);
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

const transactionLabel = (row: Row) => {
  const kind = textValue(row, "transaction_kind");
  if (kind === "project_cash_in") return "Project Cash In";
  if (kind === "project_cash_out") return "Project Cash Out";
  if (kind === "commission_payout") return "Commission payout";
  if (kind === "operating_cash_out" && (textValue(row, "source_production_cash_advance_id") || /box maker/i.test(textValue(row, "category")))) return "Box Maker Payment";
  if (kind === "operating_cash_out") return "Daily Fund Cash Out";
  if (kind === "daily_fund_allocation") return "Daily Fund allocation";
  if (kind === "daily_fund_return") return "Daily Fund return";
  if (kind === "working_fund_support") return "Working Fund support";
  if (kind === "working_fund_repayment") return "Working Fund repayment";
  if (kind === "capital_contribution") return "Capital Funds";
  if (kind === "capital_to_working") return "Capital → Working Funds";
  if (kind === "working_to_capital") return "Working Funds → Capital Funds";
  if (kind === "adjustment") return "Reversal adjustment";
  return titleCase(kind);
};

const canRequestTransactionRevision = (row: Row) =>
  row.has_active_revision_child !== true
  && !textValue(row, "source_production_cash_advance_id")
  && ["project_cash_in", "project_cash_out", "operating_cash_out", "commission_payout"].includes(textValue(row, "transaction_kind"));

const transactionSourceLabel = (row: Row) => {
  const projectName = textValue(row, "project_name").trim();
  if (projectName) return projectName;
  const kind = textValue(row, "transaction_kind");
  if (["operating_cash_out", "daily_fund_allocation", "daily_fund_return"].includes(kind)) return "Daily Fund";
  if (["working_fund_support", "working_fund_repayment", "capital_to_working", "working_to_capital"].includes(kind)) return "Working Funds";
  if (kind === "capital_contribution") return "Capital Funds";
  return "Unassigned";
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

const historyTransactionMovement = (row: Row, projectName: string) => {
  const kind = textValue(row, "transaction_kind");
  const project = projectName || "Project";
  const expense = textValue(row, "category") || "Expense";
  if (kind === "capital_contribution") return { sourceAccount: "Owner investment", destinationAccount: "Capital Funds" };
  if (kind === "capital_to_working") return { sourceAccount: "Capital Funds", destinationAccount: "Working Funds" };
  if (kind === "working_to_capital") return { sourceAccount: "Working Funds", destinationAccount: "Capital Funds" };
  if (kind === "project_cash_in") return { sourceAccount: "Client collection", destinationAccount: project };
  if (kind === "project_cash_out") return { sourceAccount: project, destinationAccount: expense };
  if (kind === "commission_payout") return { sourceAccount: project, destinationAccount: "Commission payout" };
  if (kind === "operating_cash_out") return { sourceAccount: "Daily Fund", destinationAccount: /box maker/i.test(textValue(row, "category")) ? "Box Maker payments" : expense };
  if (kind === "daily_fund_allocation") return { sourceAccount: "Working Funds", destinationAccount: "Daily Fund" };
  if (kind === "daily_fund_return") return { sourceAccount: "Daily Fund", destinationAccount: "Working Funds" };
  if (kind === "working_fund_support") return { sourceAccount: "Working Funds", destinationAccount: project };
  if (kind === "working_fund_repayment") return { sourceAccount: project, destinationAccount: "Working Funds" };
  if (kind === "adjustment") return { sourceAccount: "Original transaction", destinationAccount: "Reversal adjustment" };
  return { sourceAccount: "Finance ledger", destinationAccount: "Finance ledger" };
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
    activity: transactionLabel(transaction),
    category: textValue(transaction, "category", "—"),
    amount: numberValue(transaction, "amount"),
    requestedBy: textValue(transaction, "submitted_by_name", textValue(transaction, "submitted_by", "Unknown")),
    status: textValue(transaction, "status"),
    transaction,
  })),
  ...requests.map((request) => ({
    id: textValue(request, "id"),
    kind: "working_request" as const,
    bucket: "working_funds" as const,
    date: request.requested_at,
    project: compactDescription(textValue(request, "project_name", "Project"), request.client_name, request.company_name),
    activity: textValue(request, "purpose", "Working Fund request"),
    category: `${textValue(request, "breakdown_line_count", "0")} lines`,
    amount: numberValue(request, "requested_amount"),
    requestedBy: textValue(request, "requested_by_name", textValue(request, "requested_by", "Unknown")),
    status: textValue(request, "status"),
    request,
  })),
  ...dailyFundRequests.map((request) => ({
    id: textValue(request, "id"),
    kind: "daily_request" as const,
    bucket: "daily_fund" as const,
    date: request.requested_at ?? request.fund_date,
    project: "Daily Fund",
    activity: textValue(request, "purpose", "Daily Fund request"),
    category: "Non-project expenses",
    amount: numberValue(request, "requested_amount"),
    requestedBy: textValue(request, "requested_by_name", textValue(request, "requested_by", "Unknown")),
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

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  detail?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-border)] px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-[13px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Metric({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: "neutral" | "positive" | "negative" | "warning";
}) {
  const toneClass =
    tone === "positive"
      ? "text-[var(--color-success-text)]"
      : tone === "negative"
        ? "text-[var(--color-danger-text)]"
        : tone === "warning"
          ? "text-[var(--color-warning-text)]"
          : "text-[var(--color-text-primary)]";
  return (
    <div className="min-w-0 pb-1">
      <p className="text-[10px] font-semibold uppercase tracking-[.07em] text-[var(--color-text-secondary)]">{label}</p>
      <p className={"mt-1 text-xl font-bold tracking-tight " + toneClass}>{value}</p>
    </div>
  );
}

function BalancePreview({
  currentLabel,
  current,
  afterLabel,
  after,
}: {
  currentLabel: string;
  current: number;
  afterLabel: string;
  after: number;
}) {
  return (
    <div className="grid grid-cols-2 gap-4 border-y border-[var(--color-border)] py-3 sm:col-span-2">
      <Metric label={currentLabel} value={amount(current)} tone={current < 0 ? "negative" : "neutral"} />
      <Metric label={afterLabel} value={amount(after)} tone={after < 0 ? "negative" : "positive"} />
    </div>
  );
}

function MetricCard({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4">{children}</div>;
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  required = false,
  min,
  max,
  step,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
  min?: string;
  max?: string;
  step?: string;
}) {
  return (
    <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
      <span>{label}</span>
      <input
        className="input mt-1 w-full"
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required={required}
        min={min}
        max={max}
        step={step}
      />
    </label>
  );
}

function TextArea({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
      <span>{label}</span>
      <textarea
        className="input mt-1 min-h-20 w-full resize-y"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </label>
  );
}

function Modal({
  title,
  close,
  children,
  wide = false,
  dataSize = false,
}: {
  title: string;
  detail?: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
  /** Wider size for modals that show a wide table. */
  dataSize?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#151922]/45 p-4" onMouseDown={(event) => {
      if (event.target === event.currentTarget) close();
    }}>
      <div role="dialog" aria-modal="true" className={"max-h-[calc(100dvh-2rem)] w-full overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5 " + (dataSize ? "modal-size-data" : wide ? "max-w-5xl" : "max-w-2xl")}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
          </div>
          <button type="button" onClick={close} className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]" aria-label="Close dialog"><X size={18} /></button>
        </div>
        <div className="mt-5">{children}</div>
      </div>
    </div>
  );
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
        aria-expanded={open}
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
      {open ? (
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

function EmptyState({ children }: { children: ReactNode }) {
  return <div className="px-5 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">{children}</div>;
}

export function FinanceRevisedWorkspace({
  organizationId,
  role,
  isGm,
  internalFinanceEnabled,
  initialTab,
  openAction,
  onOpenActionHandled,
}: {
  organizationId: string;
  role: string;
  isGm?: boolean;
  internalFinanceEnabled?: boolean;
  initialTab?: RevisedTab | "overview" | "cash_on_hand" | "accounts" | "budget" | "activity_history" | "supplier_costing" | "payables";
  openAction?: "income" | "expense" | null;
  onOpenActionHandled?: () => void;
}) {
  const client = useMemo(() => createClient(), []);
  const gm = isGm ?? ["super_admin", "owner", "admin"].includes(role);
  // GM reviews and posts submitted Finance activity; Accounting & Finance
  // records Cash In/Cash Out and submits fund requests.
  const canOperate = role === "accountant" || internalFinanceEnabled === true;
  const startingTab: RevisedTab =
    initialTab === "funds"
      ? "funds"
      : initialTab === "daily_fund"
        ? "daily_fund"
      : initialTab === "approvals"
      ? "approvals"
      : initialTab === "budget"
      ? "requests"
      : initialTab === "accounts" || initialTab === "supplier_costing" || initialTab === "payables"
        ? "projects"
        : initialTab === "activity_history"
          ? "history"
          : initialTab === "transactions"
            ? "transactions"
            : initialTab === "projects"
              ? "projects"
              : initialTab === "commissions"
                ? "commissions"
              : initialTab === "requests"
                ? "requests"
                : "dashboard";

  const [tab, setTab] = useState<RevisedTab>(startingTab);
  const [month, setMonth] = useState(localMonth());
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
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [approvalTab, setApprovalTab] = useState<ApprovalTab>("all");
  const [fundActivityTab, setFundActivityTab] = useState<"capital" | "working">("capital");
  const [selectedProject, setSelectedProject] = useState<Row | null>(null);
  const [costingLines, setCostingLines] = useState<Row[]>([]);
  const [costingError, setCostingError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  // Retained for legacy deep-link state; no active Finance table opens these
  // detail views after the table action columns were simplified.
  const [selectedTransaction, setSelectedTransaction] = useState<Row | null>(null);
  const [selectedDailyHistoryRequest, setSelectedDailyHistoryRequest] = useState<Row | null>(null);
  const [selectedRequest, setSelectedRequest] = useState<Row | null>(null);
  const [requestLines, setRequestLines] = useState<Row[]>([]);
  const [projectPage, setProjectPage] = useState(1);
  const [workingRequestPage, setWorkingRequestPage] = useState(1);
  const [dailyFundRequestPage, setDailyFundRequestPage] = useState(1);
  const [commissionPage, setCommissionPage] = useState(1);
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
    period: "all",
    type: "all",
    status: "all",
    project: "all",
    actor: "all",
  });
  const [paymentFormSearch, setPaymentFormSearch] = useState("");
  const [lastLoadedAt, setLastLoadedAt] = useState<string | null>(null);
  const loadRequestVersion = useRef(0);

  const resetActivityPages = () => {
    setProjectPage(1);
    setWorkingRequestPage(1);
    setDailyFundRequestPage(1);
    setCommissionPage(1);
  };

  const changeReportingMonth = (nextMonth: string) => {
    setMonth(nextMonth);
    resetActivityPages();
  };

  const changeFinanceDataPeriod = (nextPeriod: FinanceDataPeriod) => {
    setFinanceDataPeriod(nextPeriod);
    resetActivityPages();
  };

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
    boxMakerRequestIds: [] as string[],
  });
  const [boxMakerCashoutProjectId, setBoxMakerCashoutProjectId] = useState("");
  const [capitalForm, setCapitalForm] = useState({
    amount: "",
  });
  const [workingForm, setWorkingForm] = useState({
    amount: "",
  });
  const [returnCapitalForm, setReturnCapitalForm] = useState({
    amount: "",
  });
  const [requestForm, setRequestForm] = useState<{
    projectId: string;
    purpose: string;
    note: string;
    lines: RequestLine[];
  }>({
    projectId: "",
    purpose: "",
    note: "",
    lines: [{ description: "", category: "Project expense", amount: "" }],
  });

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

  const load = useCallback(async () => {
    const requestVersion = ++loadRequestVersion.current;
    setLoading(true);
    setError(null);
    try {
      const monthWindow = financeMonthWindow(month);
      const periodStart = monthWindow.start;
      const periodEnd = monthWindow.end;
      const dataWindow = financeDataPeriod === "month" ? monthWindow : null;
      const pageSize = 500;
      const loadTransactions = async () => {
        const rows: Row[] = [];
        for (let offset = 0; ; offset += pageSize) {
          let query = client
            .from("finance_revised_transaction_feed")
            .select("*")
            .eq("organization_id", organizationId)
          if (dataWindow) {
            query = query
              .gte("transaction_date", dataWindow.start)
              .lt("transaction_date", dataWindow.nextStart);
          }
          const result = await query
            .order("transaction_date", { ascending: false })
            .order("created_at", { ascending: false })
            .range(offset, offset + pageSize - 1);
          if (result.error) return { data: rows, error: result.error };
          const page = (result.data as Row[] | null) ?? [];
          rows.push(...page);
          if (page.length < pageSize) return { data: rows, error: null };
        }
      };
      const loadWorkingRequests = async () => {
        const rows: Row[] = [];
        for (let offset = 0; ; offset += pageSize) {
          let query = client
            .from("finance_revised_working_fund_request_feed")
            .select("*")
            .eq("organization_id", organizationId)
          if (dataWindow) {
            query = query
              .gte("requested_at", dataWindow.startAt)
              .lt("requested_at", dataWindow.nextStartAt);
          }
          const result = await query
            .order("requested_at", { ascending: false })
            .range(offset, offset + pageSize - 1);
          if (result.error) return { data: rows, error: result.error };
          const page = (result.data as Row[] | null) ?? [];
          rows.push(...page);
          if (page.length < pageSize) return { data: rows, error: null };
        }
      };
      const loadDailyFundRequests = async () => {
        const rows: Row[] = [];
        for (let offset = 0; ; offset += pageSize) {
          let query = client
            .from("finance_revised_daily_fund_request_feed")
            .select("*")
            .eq("organization_id", organizationId)
          if (dataWindow) {
            query = query
              .gte("fund_date", dataWindow.start)
              .lt("fund_date", dataWindow.nextStart);
          }
          const result = await query
            .order("fund_date", { ascending: false })
            .order("requested_at", { ascending: false })
            .range(offset, offset + pageSize - 1);
          if (result.error) return { data: rows, error: result.error };
          const page = (result.data as Row[] | null) ?? [];
          rows.push(...page);
          if (page.length < pageSize) return { data: rows, error: null };
        }
      };
      const [snapshotResult, currentFundBalancesResult, dailySnapshotResult, projectResult, transactionResult, requestResult, dailyRequestResult, commissionResult, categoryResult, boxMakerCashoutResult, paymentFormsResult] = await Promise.all([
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
        canOperate
          ? client.rpc("list_finance_production_box_maker_cashout_requests", { p_organization_id: organizationId })
          : Promise.resolve({ data: [], error: null }),
        canOperate
          ? client.rpc("list_production_payment_forms", { p_organization_id: organizationId })
          : Promise.resolve({ data: [], error: null }),
      ]);

    if (requestVersion !== loadRequestVersion.current) return;

    const errors = [snapshotResult.error, currentFundBalancesResult.error, dailySnapshotResult.error, projectResult.error, transactionResult.error, requestResult.error, dailyRequestResult.error, commissionResult.error, categoryResult.error, boxMakerCashoutResult.error, paymentFormsResult.error]
      .filter(Boolean)
      .map((item) => item?.message ?? "Finance data could not be loaded");
    if (errors.length) {
      setNotice(null);
      setError(errors.join(" "));
    }
    setSnapshot((snapshotResult.data as Row | null) ?? null);
    setCurrentFundBalances((currentFundBalancesResult.data as Row | null) ?? null);
    setDailySnapshot((dailySnapshotResult.data as Row | null) ?? null);
    const loadedProjects = (projectResult.data as Row[] | null) ?? [];
    const projectRows = new Map<string, Row>();
    loadedProjects.forEach((project, index) => {
      const key = textValue(project, "project_fund_id")
        || textValue(project, "quotation_id")
        || `project-row-${index}`;
      if (!projectRows.has(key)) projectRows.set(key, project);
    });
    const loadedProjectRows = [...projectRows.values()];
    setProjects(loadedProjectRows);
    const projectById = new Map(
      loadedProjectRows.map((project) => [textValue(project, "project_fund_id"), project]),
    );
    const withProjectContext = (row: Row) => {
      const project = projectById.get(textValue(row, "project_fund_id"));
      return {
        ...row,
        project_name: textValue(row, "project_name") || textValue(project, "project_name"),
        client_name: textValue(row, "client_name") || textValue(project, "client_name"),
        company_name: textValue(row, "company_name") || textValue(project, "company_name"),
        quotation_number: textValue(row, "quotation_number") || textValue(project, "quotation_number"),
      };
    };
    const loadedTransactions = ((transactionResult.data as Row[] | null) ?? []).map(withProjectContext);
    const activeRevisionParents = new Set(
      loadedTransactions
        .filter((transaction) => textValue(transaction, "revision_of_transaction_id") && !["rejected", "voided"].includes(textValue(transaction, "status")))
        .map((transaction) => textValue(transaction, "revision_of_transaction_id")),
    );
    setTransactions(loadedTransactions.map((transaction) => ({
      ...transaction,
      project_name: transactionSourceLabel(transaction),
      has_active_revision_child: activeRevisionParents.has(textValue(transaction, "id")),
    })));
    setRequests(((requestResult.data as Row[] | null) ?? []).map(withProjectContext));
    setDailyFundRequests((dailyRequestResult.data as Row[] | null) ?? []);
    setCommissionPayables(((commissionResult.data as Row[] | null) ?? []).map(withProjectContext));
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
      if (requestVersion === loadRequestVersion.current) {
        setLoading(false);
        setLastLoadedAt(new Date().toISOString());
      }
    }
  }, [canOperate, client, financeDataPeriod, loadRequestVersion, month, organizationId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(refreshWhenVisible, 60_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!openAction || !canOperate) return;
    const timer = window.setTimeout(() => {
      setTab("transactions");
      setDialog(openAction === "income" ? "cash_in" : "cash_out");
      onOpenActionHandled?.();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [canOperate, onOpenActionHandled, openAction]);

  const historyRows = useMemo<FinanceHistoryRow[]>(() => {
    const projectById = new Map(
      projects.map((project) => [textValue(project, "project_fund_id"), project]),
    );
    const transactionIds = new Set(transactions.map((transaction) => textValue(transaction, "id")));
    const dailyFundRequestIdsWithTransactions = new Set(
      transactions
        .map((transaction) => textValue(transaction, "daily_fund_request_id"))
        .filter(Boolean),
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
      const submittedBy = textValue(transaction, "submitted_by_name", textValue(transaction, "submitted_by", "Unknown"));
      const approvedBy = textValue(transaction, "approved_by_name", textValue(transaction, "approved_by", "Pending"));
      return {
        key: "transaction-" + textValue(transaction, "id"),
        kind: "transaction",
        type: textValue(transaction, "transaction_kind"),
        sourceRow: transaction,
        activityAt,
        activityDate,
        activityTime,
        activity: transactionLabel(transaction),
        category: textValue(transaction, "category"),
        amount: numberValue(transaction, "amount"),
        status: textValue(transaction, "status", "unknown"),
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
      .filter((request) => {
        const supportTransactionId = textValue(request, "support_transaction_id");
        return !supportTransactionId || !transactionIds.has(supportTransactionId);
      })
      .map((request): FinanceHistoryRow => {
        const details = projectDetails(request);
        const activityAt = historyTimestamp(request, "working_request");
        const activityDate = historyDateValue(request, "working_request");
        const activityTime = textValue(request, "requested_at") || textValue(request, "created_at");
        const submittedBy = textValue(request, "requested_by_name", textValue(request, "requested_by", "Unknown"));
        const approvedBy = textValue(request, "approved_by_name", textValue(request, "approved_by", "Pending"));
        return {
          key: "working-request-" + textValue(request, "id"),
          kind: "working_request",
          type: "working_fund_request",
          sourceRow: request,
          activityAt,
          activityDate,
          activityTime,
          activity: "Working Fund request",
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
            "Working Fund request",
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
      .filter((request) => !dailyFundRequestIdsWithTransactions.has(textValue(request, "id")))
      .map((request): FinanceHistoryRow => {
        const activityAt = historyTimestamp(request, "daily_request");
        const activityDate = historyDateValue(request, "daily_request");
        const activityTime = textValue(request, "requested_at") || textValue(request, "created_at");
        const submittedBy = textValue(request, "requested_by_name", textValue(request, "requested_by", "Unknown"));
        const approvedBy = textValue(request, "approved_by_name", textValue(request, "approved_by", "Pending"));
        return {
          key: "daily-request-" + textValue(request, "id"),
          kind: "daily_request",
          type: "daily_fund_request",
          sourceRow: request,
          activityAt,
          activityDate,
          activityTime,
          activity: "Daily Fund request",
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
            "Daily Fund request",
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
    const today = localDate();
    const currentMonth = month;
    return historyRows.filter((row) => {
      if (search && !row.searchText.includes(search)) return false;
      if (historyFilters.period === "today" && String(row.activityDate).slice(0, 10) !== today) return false;
      if (historyFilters.period === "month" && String(row.activityDate).slice(0, 7) !== currentMonth) return false;
      if (historyFilters.type !== "all" && row.type !== historyFilters.type) return false;
      if (historyFilters.status !== "all" && row.status !== historyFilters.status) return false;
      if (historyFilters.project === "non_project" && row.projectFundId) return false;
      if (historyFilters.project !== "all" && historyFilters.project !== "non_project" && row.projectFundId !== historyFilters.project) return false;
      if (historyFilters.actor !== "all" && row.submittedBy !== historyFilters.actor && row.approvedBy !== historyFilters.actor) return false;
      return true;
    });
  }, [historyFilters, historyRows, month]);

  const historyActorOptions = useMemo(() => [...new Set(historyRows.flatMap((row) => [row.submittedBy, row.approvedBy]).filter(Boolean))].sort(), [historyRows]);

  const finish = (message: string) => {
    setNotice(message);
    setError(null);
    void load();
  };

  const showError = (value: unknown) => {
    setError(value instanceof Error ? value.message : String(value));
    setNotice(null);
  };

  const isReceiptFile = (file: File) =>
    ["image/jpeg", "image/png", "image/webp"].includes(file.type)
    && file.size > 0
    && file.size <= 10 * 1024 * 1024;

  const receiptExtension = (file: File) => {
    const namedExtension = file.name.toLowerCase().split(".").pop() ?? "";
    if (file.type === "image/jpeg" && ["jpg", "jpeg"].includes(namedExtension)) return namedExtension;
    if (file.type === "image/png" && namedExtension === "png") return namedExtension;
    if (file.type === "image/webp" && namedExtension === "webp") return namedExtension;
    return file.type === "image/jpeg" ? "jpg" : file.type.split("/")[1];
  };

  const uploadRevisedReceipt = async (file: File) => {
    if (!isReceiptFile(file)) {
      throw new Error("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB.");
    }
    const extension = receiptExtension(file);
    const baseName = file.name.replace(/\.[^/.]+$/, "").replace(/[\\/]/g, "").trim() || "receipt";
    const storedFileName = `${baseName}.${extension}`;
    const path = `${organizationId}/revised-transactions/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await client.storage.from("finance-receipts").upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (uploadError) throw new Error(uploadError.message);
    return {
      path,
      fileName: storedFileName,
      contentType: file.type,
      fileSize: file.size,
    };
  };

  const callReceiptRpc = async (file: File, functionName: string, params: Record<string, unknown>) => {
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

  const openReceipt = async (path: string) => {
    if (!path) {
      showError("This record has no receipt file.");
      return;
    }
    const receiptWindow = window.open("about:blank", "_blank");
    if (!receiptWindow) {
      showError("Allow pop-ups for this site to view receipts.");
      return;
    }
    const { data, error: receiptError } = await client.storage.from("finance-receipts").createSignedUrl(path, 300);
    if (receiptError || !data?.signedUrl) {
      receiptWindow.close();
      showError(receiptError?.message ?? "The receipt could not be opened.");
      return;
    }
    receiptWindow.opener = null;
    receiptWindow.location.href = data.signedUrl;
  };

  const closeTransactionDialog = () => {
    setDialog(null);
    setRevisionSource(null);
    setCategoryDropdownDirection(null);
    setCategoryEditor(null);
    setDeleteCategoryTarget(null);
    setCashIn((current) => ({ ...current, receiptFile: null }));
    setCashOut((current) => ({ ...current, receiptFile: null, boxMakerRequestIds: [] }));
    setBoxMakerCashoutProjectId("");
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
      boxMakerRequestIds: [],
    });
    setBoxMakerCashoutProjectId("");
    setDialog("cash_out");
  };

  const handleCashIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!cashIn.projectId || !cashIn.categoryId || Number(cashIn.amount) <= 0 || !cashIn.receiptFile) {
      showError("Choose a receipt image before submitting Cash In.");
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
    const formId = textValue(paymentFormToReturn, "id");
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
      setCashOut((current) => ({
        ...current,
        boxMakerRequestIds: current.boxMakerRequestIds.filter(
          (requestId) => textValue(boxMakerCashoutRequests.find((request) => textValue(request, "id") === requestId), "payment_form_id") !== formId,
        ),
      }));
      finish(`Payment form ${textValue(paymentFormToReturn, "control_number", "request")} was returned to Production for revision.`);
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const handleCashOut = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (cashOut.source === "box_maker") {
      if (!validBoxMakerCashoutProjectId) {
        showError("Select a project with submitted payment forms before cashing out.");
        return;
      }
      if (!cashOut.boxMakerRequestIds.length) {
        showError("Select at least one approved Box Maker payment.");
        return;
      }
      if (!cashOut.reference.trim() && !cashOut.note.trim()) {
        showError("Enter a reference or note for this Box Maker cashout.");
        return;
      }
      if (!cashOut.receiptFile) {
        showError("Choose the receipt image for this Box Maker cashout batch.");
        return;
      }
      setSaving(true);
      try {
        await callReceiptRpc(cashOut.receiptFile, "cashout_production_box_maker_payments", {
          p_organization_id: organizationId,
          p_request_ids: cashOut.boxMakerRequestIds,
          p_reference_number: cashOut.reference.trim() || null,
          p_note: cashOut.note.trim() || null,
        });
        const formCount = selectedBoxMakerCashoutForms.length;
        closeTransactionDialog();
        setCashOut({ source: "project", projectId: "", categoryId: "", amount: "", date: localDate(), reference: "", note: "", receiptFile: null, boxMakerRequestIds: [] });
        setBoxMakerCashoutProjectId("");
        finish(`${formCount} payment form${formCount === 1 ? "" : "s"} cashed out. Daily Fund updated.`);
      } catch (caught) {
        showError(caught);
      } finally {
        setSaving(false);
      }
      return;
    }
    const commissionRevision = revisionSource && textValue(revisionSource, "transaction_kind") === "commission_payout";
    const isProjectCashOut = cashOut.source === "project";
    if ((!cashOut.categoryId && !commissionRevision) || Number(cashOut.amount) <= 0 || (isProjectCashOut && !cashOut.projectId) || !cashOut.receiptFile) {
      showError("Choose the Cash Out source, amount, category, and receipt image before submitting.");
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
      setCashOut({ source: "project", projectId: "", categoryId: "", amount: "", date: localDate(), reference: "", note: "", receiptFile: null, boxMakerRequestIds: [] });
      setBoxMakerCashoutProjectId("");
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
      finish("Daily Fund request was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewDailyFundDecision = async (decision: "approved" | "rejected") => {
    if (!reviewDailyFundRequest) return;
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
      finish(decision === "approved" ? "Daily Fund was approved and allocated." : "Daily Fund request was updated.");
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
      const { error: requestError } = await client.rpc("create_finance_revised_daily_fund_pool_return", {
        p_organization_id: organizationId,
        p_amount: Number(dailyFundReturnAmount),
        p_transaction_date: localDate(),
        p_note: "Daily Fund returned to Working Funds",
      });
      if (requestError) throw new Error(requestError.message);
      setDailyFundReturnRequest(null);
      setDailyFundReturnAmount("");
      finish("Unused Daily Fund return was submitted for GM approval.");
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
    if (!selectedCommission || !commissionForm.receiptFile) {
      showError("Choose a commission payout receipt image before submitting.");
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
    setSelectedRequest({ new: true });
  };

  const handleCapital = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (Number(capitalForm.amount) <= 0) return;
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("create_finance_revised_capital_contribution", {
        p_organization_id: organizationId,
        p_amount: Number(capitalForm.amount),
      });
      if (requestError) throw new Error(requestError.message);
      setDialog(null);
      setCapitalForm({ amount: "" });
      finish("Capital Funds were added to the ledger.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const handleWorkingTransfer = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (Number(workingForm.amount) <= 0) return;
    if (Number(workingForm.amount) > numberValue(currentFundBalances, "capital_funds")) {
      showError(new Error("Transfer amount cannot exceed the available Capital Funds balance."));
      return;
    }
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("create_finance_revised_capital_to_working", {
        p_organization_id: organizationId,
        p_amount: Number(workingForm.amount),
      });
      if (requestError) throw new Error(requestError.message);
      setDialog(null);
      setWorkingForm({ amount: "" });
      finish("Capital Funds were transferred to Working Funds.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const handleWorkingReturn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (Number(returnCapitalForm.amount) <= 0) return;
    if (Number(returnCapitalForm.amount) > numberValue(currentFundBalances, "working_funds")) {
      showError(new Error("Return amount cannot exceed the available Working Funds balance."));
      return;
    }
    setSaving(true);
    try {
      const { error: requestError } = await client.rpc("create_finance_revised_working_to_capital", {
        p_organization_id: organizationId,
        p_amount: Number(returnCapitalForm.amount),
      });
      if (requestError) throw new Error(requestError.message);
      setDialog(null);
      setReturnCapitalForm({ amount: "" });
      finish("Working Funds were returned to Capital Funds.");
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
      setRequestForm({
        projectId: "",
        purpose: "",
        note: "",
        lines: [{ description: "", category: "Project expense", amount: "" }],
      });
      setSelectedRequest(null);
      finish("Working Fund request was submitted to the GM.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewRequestDecision = async (decision: "approved" | "rejected") => {
    if (!reviewRequest) return;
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
      finish(decision === "approved" ? "Working Fund support was approved and transferred." : "Working Fund request decision was recorded.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const reviewTransactionDecision = async (decision: "approved" | "revision_requested") => {
    if (!reviewTransaction) return;
    if (decision === "revision_requested" && !decisionNote.trim()) {
      showError(new Error("A revision note is required so Finance knows what to correct."));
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
      finish(decision === "approved" ? "Finance transaction was approved and posted." : "Revision requested. The original transaction remains in the audit history.");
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

  const openRequest = async (request: Row) => {
    setSelectedRequest(request);
    setRequestLines([]);
    const { data, error: requestError } = await client
      .from("finance_working_fund_request_lines")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("request_id", textValue(request, "id"))
      .order("sort_order");
    if (requestError) showError(requestError);
    setRequestLines((data as Row[] | null) ?? []);
  };

  const openProject = async (project: Row) => {
    setSelectedProject(project);
    setCostingLines([]);
    setCostingError(null);
    setDetailLoading(true);
    const { data, error: costingError } = await client.rpc("list_finance_revised_costing_breakdown", {
      p_organization_id: organizationId,
      p_project_fund_id: textValue(project, "project_fund_id"),
    });
    if (costingError) {
      setCostingError(costingError.message);
      showError(costingError);
    } else {
      setCostingLines((data as Row[] | null) ?? []);
    }
    setDetailLoading(false);
  };

  const startRepayment = (request: Row) => {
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
      const { error: requestError } = await client.rpc("create_finance_revised_repayment", {
        p_request_id: textValue(repaymentRequest, "id"),
        p_amount: Number(repaymentAmount),
        p_transaction_date: localDate(),
        p_note: "Completed project Working Fund repayment",
      });
      if (requestError) throw new Error(requestError.message);
      setRepaymentRequest(null);
      setRepaymentAmount("");
      finish("Working Fund repayment was submitted for GM approval.");
    } catch (caught) {
      showError(caught);
    } finally {
      setSaving(false);
    }
  };

  const generateProjectPdf = async () => {
    if (!selectedProject) return;
    if (costingError) {
      showError(new Error("Load the costing breakdown successfully before generating the project PDF."));
      return;
    }
    setSaving(true);
    try {
      const blob = await pdf(
        <FinanceProjectPdf
          project={selectedProject}
          costingLines={costingLines}
          activities={transactions.filter((item) => textValue(item, "project_fund_id") === textValue(selectedProject, "project_fund_id"))}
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

  const renderDashboard = () => {
    const pendingApprovalItems = buildApprovalItems(
      transactions.filter((item) => textValue(item, "status") === "pending"),
      requests.filter((request) => textValue(request, "status") === "pending"),
      dailyFundRequests.filter((request) => textValue(request, "status") === "pending"),
    ).slice(0, 6);
    return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
          <span>Reporting month</span>
          <input className="input mt-1" type="month" value={month} onChange={(event) => changeReportingMonth(event.target.value)} />
        </label>
        <button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={14} className={loading ? "animate-spin" : undefined} /> Refresh ledger
        </button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard><Metric label="Cash on hand" value={amount(projects.reduce((total, project) => total + numberValue(project, "available_balance"), 0) + numberValue(dailySnapshot, "daily_fund_balance"))} detail="Project balances + Daily Fund; unallocated Working Funds excluded" tone="positive" /></MetricCard>
        <MetricCard><Metric label="Capital Funds balance" value={amount(currentFundBalances?.capital_funds)} detail="Current owner investment remaining after transfers" /></MetricCard>
        <MetricCard><Metric label="Beginning Working Funds" value={amount(snapshot?.beginning_working_funds)} detail={"Balance before " + month} /></MetricCard>
        <MetricCard><Metric label="Working Funds balance" value={amount(currentFundBalances?.working_funds)} detail="Current company operating pool" tone={numberValue(currentFundBalances, "working_funds") < 0 ? "negative" : "positive"} /></MetricCard>
        <MetricCard><Metric label="Pending GM approvals" value={String(numberValue(snapshot, "pending_approvals"))} detail="Cash In, Cash Out, Working Funds, and Daily Fund requests" tone={numberValue(snapshot, "pending_approvals") ? "warning" : "positive"} /></MetricCard>
        <MetricCard><Metric label="Period Cash In" value={amount(snapshot?.period_cash_in)} detail="Client collections recorded manually" tone="positive" /></MetricCard>
        <MetricCard><Metric label="Period Cash Out" value={amount(snapshot?.period_cash_out)} detail="Approved project and operating expenses" /></MetricCard>
        <MetricCard><Metric label="Daily Fund total" value={amount(dailySnapshot?.daily_fund_balance)} detail="Available for non-project Cash Out" tone={numberValue(dailySnapshot, "daily_fund_balance") < 0 ? "negative" : "positive"} /></MetricCard>
      </div>
      <Panel title="Approval queue" detail="GM approval is the posting event. Pending rows have not changed a balance yet.">
        <ApprovalTable
          items={pendingApprovalItems}
          canReview={gm}
          onTransactionReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }}
          onWorkingReview={(request) => { setReviewRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}
          onDailyReview={(request) => { setReviewDailyFundRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}
        />
      </Panel>
    </div>
  );
  };
  const renderFunds = () => {
    const capitalTransactions = transactions.filter((transaction) =>
      ["capital_contribution", "capital_to_working", "working_to_capital"].includes(textValue(transaction, "transaction_kind")),
    );
    const workingTransactions = transactions.filter((transaction) =>
      ["capital_to_working", "working_to_capital", "working_fund_support", "working_fund_repayment", "daily_fund_allocation", "daily_fund_return"].includes(textValue(transaction, "transaction_kind")),
    );
    const showingCapitalActivity = fundActivityTab === "capital";
    const activityTransactions = showingCapitalActivity ? capitalTransactions : workingTransactions;
    const activityTitle = showingCapitalActivity ? "Capital Funds activity" : "Working Funds activity";
    const activityDetail = showingCapitalActivity
      ? "Owner contributions and Working Funds returns increase Capital Funds. Capital → Working transfers reduce the Capital balance by the same amount."
      : "Shows Capital transfers, returns to Capital Funds, project support, Daily Fund allocations, completed-project repayments, and Daily Fund returns.";

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Reporting month</span>
            <input className="input mt-1" type="month" value={month} onChange={(event) => changeReportingMonth(event.target.value)} />
          </label>
          <button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} className={loading ? "animate-spin" : undefined} /> Refresh funds
          </button>
        </div>

        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
          <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Capital Funds balance" value={amount(currentFundBalances?.capital_funds)} detail="Current owner investment remaining after transfers" />
            <Metric label="Beginning Working Funds" value={amount(snapshot?.beginning_working_funds)} detail={"Balance before " + month} />
            <Metric label="Working Funds balance" value={amount(currentFundBalances?.working_funds)} detail="Current company operating pool" tone={numberValue(currentFundBalances, "working_funds") < 0 ? "negative" : "positive"} />
            <Metric label="Completed-project repayments" value={amount(snapshot?.period_working_fund_repayment)} detail="Working Funds returned this period" tone="positive" />
          </div>
        </div>

        <Panel title="GM fund controls" detail="Capital Funds are owner investment. GM can transfer available money between Capital Funds and Working Funds.">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            {gm ? <div className="flex flex-wrap gap-2"><button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => setDialog("capital")}><Landmark size={14} /> Add Capital Funds</button><button type="button" className="button-primary inline-flex items-center gap-2 text-[11px]" onClick={() => setDialog("transfer")}><Wallet size={14} /> Transfer to Working Funds</button><button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => setDialog("return_capital")}><Landmark size={14} /> Return to Capital Funds</button></div> : <span className="text-[11px] font-semibold text-[var(--color-text-secondary)]">GM controls required for fund changes</span>}
          </div>
        </Panel>

        <div role="tablist" aria-label="Fund activity types" className="flex overflow-x-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-1">
          {([{ key: "capital", label: "Capital Funds activity" }, { key: "working", label: "Working Funds activity" }] as const).map((item) => {
            const selected = fundActivityTab === item.key;
            return <button key={item.key} type="button" role="tab" aria-selected={selected} onClick={() => setFundActivityTab(item.key)} className={"min-h-9 shrink-0 rounded-md px-3 text-[11px] font-semibold transition-colors " + (selected ? "bg-[var(--color-accent)] text-[var(--color-on-accent)]" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-primary)]")}>{item.label}</button>;
          })}
        </div>

        <Panel title={activityTitle} detail={activityDetail}>
          <ActivityTable transactions={activityTransactions} canApprove={gm} onReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }} onRevise={canOperate ? beginTransactionRevision : undefined} />
        </Panel>
      </div>
    );
  };

  const renderDailyFund = () => {
    const dailyTransactions = transactions.filter((transaction) => [
      "daily_fund_allocation",
      "operating_cash_out",
      "daily_fund_return",
    ].includes(textValue(transaction, "transaction_kind")));

    return (
      <div className="space-y-5">
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Metric label="Daily Fund balance" value={amount(dailySnapshot?.daily_fund_balance)} detail="Available for all non-project Cash Out" tone={numberValue(dailySnapshot, "daily_fund_balance") < 0 ? "negative" : "positive"} />
            <Metric label="Working Funds balance" value={amount(dailySnapshot?.working_funds_balance)} detail="Source of approved Daily Fund allocations" />
            <Metric label="Pending requests" value={String(numberValue(dailySnapshot, "pending_requests"))} detail="Waiting for GM approval" tone={numberValue(dailySnapshot, "pending_requests") ? "warning" : "positive"} />
          </div>
        </div>

        <Panel title="Daily Fund requests" detail="Approved requests add to one shared Daily Fund pool. Non-project Cash Out uses the pool balance." action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div><button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => { setDailyFundReturnRequest({}); setDailyFundReturnAmount(String(numberValue(dailySnapshot, "daily_fund_balance"))); }} disabled={!canOperate || numberValue(dailySnapshot, "daily_fund_balance") <= 0}><Undo2 size={14} className="button-icon" aria-hidden="true" />Return Daily Fund</button><button type="button" className="button-primary inline-flex items-center gap-2 text-[11px]" onClick={() => setDialog("daily_request")} disabled={!canOperate}><Plus size={14} /> Request Daily Fund</button></div>}>
          {dailyFundRequests.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-[11px]"><thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Date</th><th className="px-4 py-3">Purpose</th><th className="px-4 py-3">Requested</th><th className="px-4 py-3">Approved</th><th className="px-4 py-3"></th></tr></thead><tbody>{visibleDailyFundRequests.map((request) => { const status = textValue(request, "status"); return <tr key={textValue(request, "id")} className="border-b border-[var(--color-border)] last:border-0"><td className="px-4 py-3 text-[var(--color-text-secondary)]">{dateLabel(request.fund_date)}</td><td className="max-w-[300px] px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{textValue(request, "purpose")}</p>{textValue(request, "note") ? <p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">{textValue(request, "note")}</p> : null}</td><td className="px-4 py-3">{amount(request.requested_amount)}</td><td className="px-4 py-3 font-semibold">{amount(request.approved_amount)}</td><td className="px-4 py-3"><TableActions><div className="flex justify-end">{gm && status === "pending" ? <ActionIcon label="Review" confirm={false} onClick={() => { setReviewDailyFundRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null}</div></TableActions></td></tr>; })}</tbody></table><TablePagination page={activeDailyFundRequestPage} pageCount={dailyFundRequestPageCount} total={dailyFundRequests.length} onPageChange={setDailyFundRequestPage} label="Daily Fund request pagination" /></div> : <EmptyState>No Daily Fund requests yet.</EmptyState>}
        </Panel>

        <Panel title="Daily Fund activity" detail="This activity shows allocations from Working Funds, non-project Cash Out, and returns to Working Funds.">
          <ActivityTable transactions={dailyTransactions} canApprove={gm} onReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }} onRevise={canOperate ? beginTransactionRevision : undefined} />
        </Panel>
      </div>
    );
  };

  const renderTransactions = () => (
    <div className="space-y-5">
      <Panel
        title="Cash In & Cash Out"
        detail="Only project Cash In, project Cash Out, Daily Fund Cash Out, and commission payout transactions are shown."
        action={financeDataPeriodControl}
      >
        <ActivityTable
          transactions={transactions.filter((transaction) => ["project_cash_in", "project_cash_out", "operating_cash_out", "commission_payout"].includes(textValue(transaction, "transaction_kind")))}
          canApprove={gm}
          onReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }}
          onRevise={canOperate ? beginTransactionRevision : undefined}
        />
      </Panel>
    </div>
  );

  const renderRequests = () => (
    <div className="space-y-5">
      <Panel
        title="Working Fund requests"
        detail="Request a selected project budget with an itemized breakdown. GM approval releases Working Funds to that project."
        action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div><button type="button" className="button-primary inline-flex items-center gap-2 text-[11px]" onClick={() => setSelectedRequest({ new: true })} disabled={!canOperate}><Plus size={14} /> Request Working Funds</button></div>}
      >
        {requests.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-[11px]">
              <thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Description</th><th className="px-4 py-3">Breakdown</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3"></th></tr></thead>
              <tbody>
                {visibleWorkingRequests.map((request) => {
                  const project = projects.find((item) => textValue(item, "project_fund_id") === textValue(request, "project_fund_id"));
                  const projectName = textValue(request, "project_name", textValue(project, "project_name", "Project"));
                  const completed = Boolean(project?.is_completed);
                  const clientAvailableBalance = Math.max(numberValue(project, "client_cash_in") - numberValue(project, "cash_out") - numberValue(project, "working_fund_repaid"), 0);
                  return <tr key={textValue(request, "id")} className="border-b border-[var(--color-border)] last:border-0">
                    <td className="max-w-[320px] px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{textValue(request, "purpose", "Working Fund request")}</p><p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">{projectName}</p><ClientCompanyNames className="mt-1 text-[10px] text-[var(--color-text-secondary)]" clientName={textValue(request, "client_name") || textValue(project, "client_name")} companyName={textValue(request, "company_name") || textValue(project, "company_name")} excludeNames={[projectName]} /></td>
                    <td className="px-4 py-3 text-[var(--color-text-secondary)]">{textValue(request, "breakdown_line_count", "0")} lines</td>
                    <td className="px-4 py-3 font-semibold text-[var(--color-text-primary)]">{amount(request.approved_amount ?? request.requested_amount)}</td>
                    <td className="px-4 py-3"><TableActions><div className="flex flex-wrap justify-end gap-2">{gm && textValue(request, "status") === "pending" ? <ActionIcon label="Review" confirm={false} onClick={() => { setReviewRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null}{canOperate && completed && ["approved", "partially_repaid"].includes(textValue(request, "status")) && numberValue(request, "outstanding_amount") > 0 && clientAvailableBalance > 0 ? <ActionIcon label="Repay" confirm={false} onClick={() => startRepayment(request)}><RotateCcw size={15} aria-hidden="true" /></ActionIcon> : null}</div></TableActions></td>
                  </tr>;
                })}
              </tbody>
            </table>
            <TablePagination page={activeWorkingRequestPage} pageCount={workingRequestPageCount} total={requests.length} onPageChange={setWorkingRequestPage} label="Working Fund request pagination" />
          </div>
        ) : <EmptyState>No Working Fund requests yet.</EmptyState>}
      </Panel>
      <Panel
        title="Daily Fund requests"
        detail="Request budget for non-project expenses. Approved requests transfer money from Working Funds into the Daily Fund."
        action={<button type="button" className="button-primary inline-flex items-center gap-2 text-[11px]" onClick={() => setDialog("daily_request")} disabled={!canOperate}><Plus size={14} /> Request Daily Fund</button>}
      >
        {dailyFundRequests.length ? <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-[11px]"><thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Fund date</th><th className="px-4 py-3">Purpose</th><th className="px-4 py-3">Requested</th><th className="px-4 py-3">Approved</th></tr></thead><tbody>{visibleDailyFundRequests.map((request) => <tr key={textValue(request, "id")} className="border-b border-[var(--color-border)] last:border-0"><td className="px-4 py-3 text-[var(--color-text-secondary)]">{dateLabel(request.fund_date)}</td><td className="max-w-[300px] px-4 py-3 font-semibold text-[var(--color-text-primary)]">{textValue(request, "purpose")}</td><td className="px-4 py-3">{amount(request.requested_amount)}</td><td className="px-4 py-3 font-semibold">{amount(request.approved_amount)}</td></tr>)}</tbody></table><TablePagination page={activeDailyFundRequestPage} pageCount={dailyFundRequestPageCount} total={dailyFundRequests.length} onPageChange={setDailyFundRequestPage} label="Daily Fund request pagination" /></div> : <EmptyState>No Daily Fund requests yet.</EmptyState>}
      </Panel>
    </div>
  );

  const renderCommissions = () => (
    <div className="space-y-5">
      <Panel
        title="Commission Payables"
        detail="A commission becomes payable only after approved project Cash In reaches the quotation total. GM approval posts the payout as Cash Out for that same project."
        action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div><button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? "animate-spin" : undefined} /> Refresh payables</button></div>}
      >
        {commissionPayables.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1280px] text-left text-[11px]">
              <thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Description</th><th className="px-4 py-3">Recipient</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Quotation</th><th className="px-4 py-3">Client Cash In</th><th className="px-4 py-3">Project balance</th><th className="px-4 py-3">Commission</th><th className="px-4 py-3"></th></tr></thead>
              <tbody>
                {visibleCommissionPayables.map((commission) => {
                  const ready = Boolean(commission.ready_for_payout);
                  const pending = textValue(commission, "payout_status") === "pending";
                  const insufficient = textValue(commission, "eligibility_note").toLowerCase().includes("project balance");
                  const projectName = textValue(commission, "project_name", "Project");
                  return (
                    <tr key={textValue(commission, "allocation_id")} className="border-b border-[var(--color-border)] last:border-0">
                      <td className="px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{projectName}</p><ClientCompanyNames className="mt-1 text-[10px] text-[var(--color-text-secondary)]" clientName={commission.client_name} companyName={commission.company_name} excludeNames={[projectName]} /></td>
                      <td className="px-4 py-3 text-[var(--color-text-primary)]">{textValue(commission, "recipient_name")}</td>
                      <td className="px-4 py-3 text-[var(--color-text-secondary)]">{titleCase(commission.allocation_role)}</td>
                      <td className="px-4 py-3 text-[var(--color-text-secondary)]"><p>{textValue(commission, "quotation_number", "—")}</p><p className="mt-1">{amount(commission.total_quotation)}</p></td>
                      <td className="px-4 py-3 font-semibold text-[var(--color-success-text)]">{amount(commission.client_cash_in)}</td>
                      <td className="px-4 py-3 font-semibold text-[var(--color-text-primary)]">{amount(commission.project_balance)}</td>
                      <td className="px-4 py-3 font-semibold text-[var(--color-danger-text)]">{amount(commission.commission_amount)}</td>
                      <td className="px-4 py-3"><TableActions><div className="flex flex-wrap justify-end gap-2">{ready && !pending ? <ActionIcon label="Request payout" confirm={false} disabled={saving} onClick={() => openCommissionPayout(commission)}><Send size={15} aria-hidden="true" /></ActionIcon> : null}{!ready && !pending && insufficient ? <ActionIcon label="Request Working Funds" confirm={false} disabled={saving} onClick={() => requestWorkingFundsForCommission(commission)}><Send size={15} aria-hidden="true" /></ActionIcon> : null}</div></TableActions></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <TablePagination page={activeCommissionPage} pageCount={commissionPageCount} total={commissionPayables.length} onPageChange={setCommissionPage} label="Commission payable pagination" />
          </div>
        ) : <EmptyState>No unpaid commission allocations are available.</EmptyState>}
      </Panel>
    </div>
  );

  const visibleProjects = useMemo(() => {
    const search = projectSearch.trim().toLowerCase();
    const periodProjectIds = new Set([
      ...transactions.map((transaction) => textValue(transaction, "project_fund_id")),
      ...requests.map((request) => textValue(request, "project_fund_id")),
    ].filter(Boolean));
    const periodProjects = financeDataPeriod === "month"
      ? projects.filter((project) =>
        ["open", "on_hold"].includes(textValue(project, "project_status"))
        || periodProjectIds.has(textValue(project, "project_fund_id")),
      )
      : projects;
    const filteredProjects = search
      ? periodProjects.filter((project) => [
        textValue(project, "project_name"),
        textValue(project, "client_name"),
        textValue(project, "company_name"),
        textValue(project, "quotation_number"),
      ].some((value) => value.toLowerCase().includes(search)))
      : periodProjects;
    const latestApprovedActivity = new Map<string, { transactionDate: number; createdAt: number }>();

    transactions.forEach((transaction) => {
      if (textValue(transaction, "status") !== "approved") return;
      const projectFundId = textValue(transaction, "project_fund_id");
      if (!projectFundId) return;
      const activity = {
        transactionDate: Date.parse(textValue(transaction, "transaction_date")) || 0,
        createdAt: Date.parse(textValue(transaction, "created_at")) || 0,
      };
      const current = latestApprovedActivity.get(projectFundId);
      if (!current || activity.transactionDate > current.transactionDate || (activity.transactionDate === current.transactionDate && activity.createdAt > current.createdAt)) {
        latestApprovedActivity.set(projectFundId, activity);
      }
    });

    return [...filteredProjects].sort((left, right) => {
      const leftActivity = latestApprovedActivity.get(textValue(left, "project_fund_id"));
      const rightActivity = latestApprovedActivity.get(textValue(right, "project_fund_id"));
      if (leftActivity && !rightActivity) return -1;
      if (!leftActivity && rightActivity) return 1;
      if (leftActivity && rightActivity) {
        if (leftActivity.transactionDate !== rightActivity.transactionDate) {
          return rightActivity.transactionDate - leftActivity.transactionDate;
        }
        if (leftActivity.createdAt !== rightActivity.createdAt) {
          return rightActivity.createdAt - leftActivity.createdAt;
        }
      }
      const statusOrder = textValue(left, "project_status").localeCompare(textValue(right, "project_status"));
      if (statusOrder) return statusOrder;
      return textValue(left, "project_name").localeCompare(textValue(right, "project_name"));
    });
  }, [financeDataPeriod, projectSearch, projects, requests, transactions]);

  const projectPageCount = Math.max(1, Math.ceil(visibleProjects.length / TABLE_PAGE_SIZE));
  const activeProjectPage = Math.min(projectPage, projectPageCount);
  const visibleProjectRows = visibleProjects.slice(
    (activeProjectPage - 1) * TABLE_PAGE_SIZE,
    activeProjectPage * TABLE_PAGE_SIZE,
  );
  const workingRequestPageCount = Math.max(1, Math.ceil(requests.length / TABLE_PAGE_SIZE));
  const activeWorkingRequestPage = Math.min(workingRequestPage, workingRequestPageCount);
  const visibleWorkingRequests = requests.slice(
    (activeWorkingRequestPage - 1) * TABLE_PAGE_SIZE,
    activeWorkingRequestPage * TABLE_PAGE_SIZE,
  );
  const dailyFundRequestPageCount = Math.max(1, Math.ceil(dailyFundRequests.length / TABLE_PAGE_SIZE));
  const activeDailyFundRequestPage = Math.min(dailyFundRequestPage, dailyFundRequestPageCount);
  const visibleDailyFundRequests = dailyFundRequests.slice(
    (activeDailyFundRequestPage - 1) * TABLE_PAGE_SIZE,
    activeDailyFundRequestPage * TABLE_PAGE_SIZE,
  );
  const commissionPageCount = Math.max(1, Math.ceil(commissionPayables.length / TABLE_PAGE_SIZE));
  const activeCommissionPage = Math.min(commissionPage, commissionPageCount);
  const visibleCommissionPayables = commissionPayables.slice(
    (activeCommissionPage - 1) * TABLE_PAGE_SIZE,
    activeCommissionPage * TABLE_PAGE_SIZE,
  );

  const financeDataPeriodControl = (
    <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
      <span>Loaded activity</span>
      <select
        className="input mt-1"
        value={financeDataPeriod}
        onChange={(event) => changeFinanceDataPeriod(event.target.value as FinanceDataPeriod)}
      >
        <option value="month">Reporting month ({month})</option>
        <option value="all">All time</option>
      </select>
    </label>
  );

  const renderProjects = () => (
    <Panel
      title="Project Finance Monitoring"
      detail={financeDataPeriod === "month" ? "All-time balances for active projects and projects with activity in the reporting month." : "All-time balances for every project fund."}
      action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div><label className="block w-full max-w-sm text-[11px] font-medium text-[var(--color-text-primary)]"><span>Search projects</span><input className="input mt-1 w-full" value={projectSearch} onChange={(event) => { setProjectSearch(event.target.value); setProjectPage(1); }} placeholder="Search project, client, company, or quotation" /></label></div>}
    >
      {visibleProjectRows.length ? (
        <div className="table-shell overflow-x-auto">
          <table className="app-table w-full min-w-[1240px] text-left text-[11px]">
            <thead>
              <tr>
                <th>Description</th>
                <th>Quotation</th>
                <th>Quotation Total</th>
                <th>Total Direct Cost</th>
                <th>Cash In</th>
                <th>Cash Out</th>
                <th>Project balance</th>
                <th>Working Fund Due</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleProjectRows.map((project) => (
                <tr key={textValue(project, "project_fund_id")} className="border-b border-[var(--color-border)] last:border-0">
                  <td>
                    <p className="font-semibold text-[var(--color-text-primary)]">{textValue(project, "project_name", "Project")}</p>
                    <ClientCompanyNames className="mt-1 text-[10px] text-[var(--color-text-secondary)]" clientName={project.client_name} companyName={project.company_name} excludeNames={[textValue(project, "project_name", "Project")]} />
                  </td>
                  <td className="font-semibold text-[var(--color-text-primary)]">{textValue(project, "quotation_number", "—")}</td>
                  <td className="font-semibold tabular-nums text-[var(--color-text-primary)]">{amount(project.total_quotation)}</td>
                  <td className="font-semibold tabular-nums text-[var(--color-text-primary)]">{amount(project.total_direct_cost)}</td>
                  <td className="font-semibold tabular-nums text-[var(--color-success-text)]">{amount(project.client_cash_in)}</td>
                  <td className="font-semibold tabular-nums text-[var(--color-text-primary)]">{amount(project.cash_out)}</td>
                  <td className={"font-semibold tabular-nums " + (numberValue(project, "available_balance") < 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-text-primary)]")}>{amount(project.available_balance)}</td>
                  <td className={"font-semibold tabular-nums " + (numberValue(project, "outstanding_working_fund") ? "text-[var(--color-warning-text)]" : "text-[var(--color-success-text)]")}>{amount(project.outstanding_working_fund)}</td>
                  <td className="whitespace-nowrap"><TableActions><ActionIcon label="Open breakdown" confirm={false} onClick={() => void openProject(project)}><ChevronRight size={15} aria-hidden="true" /></ActionIcon></TableActions></td>
                </tr>
              ))}
            </tbody>
          </table>
          <TablePagination page={activeProjectPage} pageCount={projectPageCount} total={visibleProjects.length} onPageChange={setProjectPage} label="Project Finance Monitoring pagination" />
        </div>
      ) : <EmptyState>{projectSearch.trim() ? "No projects match your search." : "No project funds are available for this organization."}</EmptyState>}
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
      <Panel title="Production payment forms" detail="Searchable history of the project forms submitted to Finance. Each form is one cashout batch.">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border)] px-5 py-3">
          <p className="text-[11px] text-[var(--color-text-secondary)]">Open, download, or print the private PDF form.</p>
          <label className="flex min-h-8 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[11px] font-medium text-[var(--color-text-secondary)]">
            <Search size={13} aria-hidden="true" />
            <span className="sr-only">Search production payment forms</span>
            <input
              value={paymentFormSearch}
              onChange={(event) => setPaymentFormSearch(event.target.value)}
              placeholder="Search control or project"
              className="w-44 border-0 bg-transparent p-0 text-[11px] text-[var(--color-text-primary)] outline-none"
            />
          </label>
        </div>
        {visibleForms.length ? (
          <div className="table-shell overflow-x-auto">
            <table className="app-table w-full min-w-[1000px] text-left text-[11px]">
              <thead>
                <tr>
                  <th className="px-5 py-2">Control #</th>
                  <th className="px-5 py-2">Project</th>
                  <th className="px-5 py-2">Box Makers</th>
                  <th className="px-5 py-2">Boxes</th>
                  <th className="px-5 py-2 text-right">Total</th>
                  <th className="px-5 py-2">Status</th>
                  <th className="px-5 py-2">Submitted</th>
                  <th className="px-5 py-2 text-right">PDF</th>
                </tr>
              </thead>
              <tbody>
                {visibleForms.map((form) => {
                  const formId = textValue(form, "id");
                  const hasPdf = Boolean(textValue(form, "pdf_storage_path"));
                  const status = textValue(form, "status", "unknown");
                  return (
                    <tr key={formId} className="border-t border-[var(--color-border)]">
                      <td className="whitespace-nowrap px-5 py-3 font-semibold">{textValue(form, "control_number", "-")}</td>
                      <td className="px-5 py-3">
                        <p className="font-semibold">{textValue(form, "quotation_no", "Project")}</p>
                        <p className="text-[10px] text-[var(--color-text-secondary)]">{textValue(form, "project_name")}</p>
                      </td>
                      <td className="px-5 py-3 text-center tabular-nums">{textValue(form, "box_maker_count", "0")}</td>
                      <td className="px-5 py-3 text-center tabular-nums">{textValue(form, "item_count", "0")}</td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums">{amount(form.total_requested)}</td>
                      <td className="px-5 py-3">
                        <span className="inline-flex rounded-full border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-2 py-0.5 text-[10px] font-medium">
                          {status === "awaiting_finance" ? "Awaiting Finance" : titleCase(status)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-5 py-3 text-[var(--color-text-secondary)]">{dateLabel(form.requested_at)}</td>
                      <td className="px-5 py-3"><TableActions>
                        <div className="flex min-w-max justify-end gap-1.5">
                          <ActionIcon label="Open" confirm={false} disabled={!hasPdf || paymentFormPdfBusyId === formId} onClick={() => void openProductionPaymentFormPdf(form)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                          <ActionIcon label="Download" confirm={false} disabled={!hasPdf || paymentFormPdfBusyId === formId} onClick={() => void openProductionPaymentFormPdf(form, { download: true })}><Download size={15} aria-hidden="true" /></ActionIcon>
                          <ActionIcon label="Print" confirm={false} disabled={!hasPdf || paymentFormPdfBusyId === formId} onClick={() => void openProductionPaymentFormPdf(form, { print: true })}><Printer size={15} aria-hidden="true" /></ActionIcon>
                        </div>
                      </TableActions></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState>{productionPaymentForms.length ? "No payment forms match your search." : "No Production payment forms have been submitted yet."}</EmptyState>
        )}
      </Panel>
    );
  };

  const renderHistory = () => (
    <div className="space-y-5">
      <Panel
        title="Transactions History"
        action={<div className="flex flex-wrap items-end justify-end gap-3"><div>{financeDataPeriodControl}</div>{lastLoadedAt ? <p className="pb-2 text-[10px] text-[var(--color-text-secondary)]">Updated {timeLabel(lastLoadedAt) || "just now"}</p> : null}</div>}
      >
        <TransactionsHistoryTable
          rows={filteredHistoryRows}
          filters={historyFilters}
          projects={projects}
          actors={historyActorOptions}
          canApprove={gm}
          onFilterChange={(changes) => setHistoryFilters((current) => ({ ...current, ...changes }))}
          onReview={(item) => {
            if (item.kind === "transaction") {
              setReviewTransaction(item.sourceRow);
              setDecisionNote("");
            } else if (item.kind === "working_request") {
              setReviewRequest(item.sourceRow);
              setApprovalAmount(textValue(item.sourceRow, "requested_amount"));
              setDecisionNote("");
            } else {
              setReviewDailyFundRequest(item.sourceRow);
              setApprovalAmount(textValue(item.sourceRow, "requested_amount"));
              setDecisionNote("");
            }
          }}
          onRevise={canOperate ? beginTransactionRevision : undefined}
        />
      </Panel>
      {canOperate ? renderProductionPaymentFormHistory() : null}
    </div>
  );

  const renderApprovals = () => {
    const pendingTransactions = transactions.filter((transaction) => textValue(transaction, "status") === "pending");
    const pendingRequests = requests.filter((request) => textValue(request, "status") === "pending");
    const pendingDailyFundRequests = dailyFundRequests.filter((request) => textValue(request, "status") === "pending");
    const pendingItems = buildApprovalItems(pendingTransactions, pendingRequests, pendingDailyFundRequests);
    const transactionCounts = {
      cash_in: pendingItems.filter((item) => item.bucket === "cash_in").length,
      cash_out: pendingItems.filter((item) => item.bucket === "cash_out").length,
      working_funds: pendingItems.filter((item) => item.bucket === "working_funds").length,
      daily_fund: pendingItems.filter((item) => item.bucket === "daily_fund").length,
    };
    const approvalCounts: Record<ApprovalTab, number> = {
      all: pendingItems.length,
      ...transactionCounts,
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
    const approvalTitle = approvalTab === "cash_in"
      ? "Pending Cash In"
      : approvalTab === "cash_out"
        ? "Pending Cash Out"
        : approvalTab === "working_funds"
          ? "Pending Working Fund activity"
          : approvalTab === "daily_fund"
            ? "Pending Daily Fund activity"
          : "Pending Finance approvals";

    return (
      <div className="space-y-5">
        <nav role="tablist" aria-label="Finance approval request types" className="app-tabs overflow-x-auto border-b border-[var(--color-border)]">
          {approvalTabs.map((item) => {
            const selected = approvalTab === item.key;
            return <button key={item.key} type="button" role="tab" aria-selected={selected} aria-current={selected ? "page" : undefined} onClick={() => setApprovalTab(item.key)} className="app-tab whitespace-nowrap">
              {item.label}
              {approvalCounts[item.key] > 0 ? <span className="app-tab-count ml-1.5">{approvalCounts[item.key] > 99 ? "99+" : approvalCounts[item.key]}</span> : null}
            </button>;
          })}
        </nav>
        <Panel title={approvalTitle} detail="All approval types use one queue. Pending rows do not change a balance until the GM approves them.">
          <ApprovalTable
            items={visibleItems}
            canReview={gm}
            onTransactionReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }}
            onWorkingReview={(request) => { setReviewRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}
            onDailyReview={(request) => { setReviewDailyFundRequest(request); setApprovalAmount(textValue(request, "requested_amount")); setDecisionNote(""); }}
          />
        </Panel>
      </div>
    );
  };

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
  const validBoxMakerCashoutProjectId = boxMakerCashoutProjectOptions.some((option) => option.value === boxMakerCashoutProjectId)
    ? boxMakerCashoutProjectId
    : "";
  const visibleBoxMakerPaymentFormGroups = validBoxMakerCashoutProjectId
    ? boxMakerPaymentFormGroups.filter((form) => form.productionJobId === validBoxMakerCashoutProjectId)
    : [];
  const selectedBoxMakerCashoutRequests = boxMakerCashoutRequests.filter((request) =>
    cashOut.boxMakerRequestIds.includes(textValue(request, "id"))
    && (!validBoxMakerCashoutProjectId || textValue(request, "production_job_id") === validBoxMakerCashoutProjectId),
  );
  const selectedBoxMakerCashoutForms = visibleBoxMakerPaymentFormGroups.filter((form) =>
    form.requestIds.some((requestId) => cashOut.boxMakerRequestIds.includes(requestId)),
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
    const selected = form.requestIds.every((requestId) => cashOut.boxMakerRequestIds.includes(requestId));
    if (!selected && selectedBoxMakerCashoutJobId && selectedBoxMakerCashoutJobId !== form.productionJobId) {
      showError("Select Box Maker payments from one project at a time.");
      return;
    }
    setCashOut((current) => ({
      ...current,
      boxMakerRequestIds: selected
        ? current.boxMakerRequestIds.filter((id) => !form.requestIds.includes(id))
        : [...new Set([...current.boxMakerRequestIds, ...form.requestIds])],
    }));
  };
  const selectedWorkingFundRequest = selectedTransaction
    ? requests.find((request) => textValue(request, "id") === textValue(selectedTransaction, "working_fund_request_id"))
    : null;
  const selectedDailyFundRequest = selectedTransaction
    ? dailyFundRequests.find((request) => textValue(request, "id") === textValue(selectedTransaction, "daily_fund_request_id"))
    : null;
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

  if (loading && !snapshot && !projects.length && !transactions.length && !requests.length) {
    return <LoadingState variant="section" label="Loading Accounting & Finance..." />;
  }

  return (
    <div className="finance-revised-workspace space-y-5">
      {notice ? <NotificationDialog message={notice} title="Finance update" tone="success" primaryLabel="Close" close={() => setNotice(null)} /> : null}
      {error ? <NotificationDialog message={error} title="Finance error" tone="error" primaryLabel="Close" close={() => setError(null)} /> : null}

      {tab === "dashboard" ? renderDashboard() : tab === "funds" ? renderFunds() : tab === "daily_fund" ? renderDailyFund() : tab === "transactions" ? renderTransactions() : tab === "requests" ? renderRequests() : tab === "approvals" ? renderApprovals() : tab === "projects" ? renderProjects() : tab === "commissions" ? renderCommissions() : renderHistory()}

      {dialog === "cash_in" ? <Modal title={revisionSource ? "Correct and resubmit Cash In" : "Record project Cash In"} close={closeTransactionDialog}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={handleCashIn}>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2"><span>Project</span><SearchableSelect options={cashInProjectOptions} value={cashIn.projectId} onChange={(value) => setCashIn((current) => ({ ...current, projectId: value }))} placeholder={cashInProjectOptions.length ? "Select project" : "No projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Cash In project" required clearable={false} disabled={!cashInProjectOptions.length} className="mt-1" /></label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2">
            <span>Cash In category</span>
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
          <div className="sm:col-span-2"><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image</span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose Cash In receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={cashIn.receiptFile ? [cashIn.receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB."); return; } setCashIn((current) => ({ ...current, receiptFile: file })); }} /></div>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px] sm:col-span-2"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className="button-secondary" onClick={closeTransactionDialog}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving}><ArrowDownToLine size={15} /> {revisionSource ? "Resubmit Cash In" : "Submit Cash In"}</button></div>
        </form>
      </Modal> : null}

      {dialog === "cash_out" && !commissionRevisionSource ? <Modal dataSize={cashOut.source === "box_maker"} title={cashOut.source === "box_maker" ? "Box Maker cashout" : revisionSource ? "Correct and resubmit Cash Out" : "Record Cash Out"} detail={cashOut.source === "box_maker" ? "Select complete submitted payment forms from one project. The transaction date is always today." : undefined} close={closeTransactionDialog}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={handleCashOut}>
          <div className="sm:col-span-2">
            <span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Cash Out source</span>
            <div className="mt-1 grid grid-cols-3 gap-2" role="group" aria-label="Cash Out source">
              {(["project", "non_project", "box_maker"] as CashOutSource[]).map((source) => (
                <button
                  key={source}
                  type="button"
                  className={(cashOut.source === source ? "button-primary" : "button-secondary") + " text-[11px]"}
                  onClick={() => setCashOut((current) => ({
                    ...current,
                    source,
                    projectId: source === "project" ? current.projectId : "",
                    categoryId: source === "box_maker" ? "" : current.categoryId,
                    amount: source === "box_maker" ? "" : current.amount,
                    boxMakerRequestIds: source === "box_maker" ? current.boxMakerRequestIds : [],
                  }))}
                  disabled={Boolean(revisionSource) || (source === "box_maker" && !canOperate)}
                  aria-pressed={cashOut.source === source}
                >
                  {source === "project" ? "Project" : source === "non_project" ? "Non-project" : `Box Maker${boxMakerPaymentFormGroups.length ? ` (${boxMakerPaymentFormGroups.length})` : ""}`}
                </button>
              ))}
            </div>
          </div>
          {cashOut.source === "box_maker" ? (
            <div className="space-y-3 sm:col-span-2">
              <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
                <span>Project</span>
                <SearchableSelect
                  options={boxMakerCashoutProjectOptions}
                  value={validBoxMakerCashoutProjectId}
                  onChange={(value) => {
                    setBoxMakerCashoutProjectId(value);
                    setCashOut((current) => ({ ...current, boxMakerRequestIds: [] }));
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
                <span className="mt-1 block text-[10px] font-normal text-[var(--color-text-secondary)]">
                  Only projects with submitted payment forms awaiting cashout are listed.
                </span>
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px]">
                <span className="text-[var(--color-text-secondary)]">Submitted payment forms awaiting cashout</span>
                <span className="font-semibold text-[var(--color-text-primary)]">
                  {selectedBoxMakerCashoutForms.length
                    ? `${selectedBoxMakerCashoutForms.length} form${selectedBoxMakerCashoutForms.length === 1 ? "" : "s"} · ${selectedBoxMakerCashoutBoxMakers} Box Maker${selectedBoxMakerCashoutBoxMakers === 1 ? "" : "s"} · ${selectedBoxMakerCashoutBoxCount} box${selectedBoxMakerCashoutBoxCount === 1 ? "" : "es"} · ${amount(selectedBoxMakerCashoutTotal)}`
                    : "No forms selected"}
                </span>
              </div>
              <p className="text-[11px] leading-5 text-[var(--color-text-secondary)]">Select complete payment forms from one project. Finance pays the entire submitted form; individual lines cannot be cashed out separately. Finance can cash out on any day.</p>
              <div>
                <span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Cashout receipt image</span>
                <FileUploadControl
                  accept="image/jpeg,image/png,image/webp"
                  ariaLabel="Choose Box Maker cashout receipt image"
                  className="mt-1"
                  emptyLabel="Choose JPG, PNG, or WEBP receipt"
                  files={cashOut.receiptFile ? [cashOut.receiptFile] : []}
                  onFilesSelected={(files) => {
                    const file = files[0] ?? null;
                    if (file && !isReceiptFile(file)) {
                      showError("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB.");
                      return;
                    }
                    setCashOut((current) => ({ ...current, receiptFile: file }));
                  }}
                />
                <p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">Required so Finance can keep the proof of this batch payment.</p>
              </div>
              {visibleBoxMakerPaymentFormGroups.length ? (
                <div className="table-shell max-h-[390px] overflow-auto">
                  <table className="app-table w-full min-w-[1180px] text-left text-[11px]">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2">Select</th>
                        <th className="px-3 py-2">Control #</th>
                        <th className="px-3 py-2">Project</th>
                        <th className="px-3 py-2">Box Makers</th>
                        <th className="px-3 py-2">Boxes</th>
                        <th className="px-3 py-2 text-right">Total</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">PDF</th>
                        <th className="px-3 py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleBoxMakerPaymentFormGroups.map((form) => {
                        const checked = form.requestIds.every((requestId) => cashOut.boxMakerRequestIds.includes(requestId));
                        const pdfRow = form.lines[0];
                        const makers = [...new Set(form.lines.map((line) => textValue(line, "box_maker_name")))].filter(Boolean).join(", ");
                        const boxes = [...new Set(form.lines.map((line) => textValue(line, "box_name")))].filter(Boolean).join(", ");
                        return (
                          <tr key={form.key} className="border-t border-[var(--color-border)] align-top">
                            <td className="px-3 py-3">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleBoxMakerCashoutForm(form)}
                                aria-label={`Select ${form.controlNumber || "Box Maker payment form"}`}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-3 font-semibold">{form.controlNumber || "-"}</td>
                            <td className="px-3 py-3"><p className="font-semibold">{form.quotationNo}</p><p className="text-[10px] text-[var(--color-text-secondary)]">{form.projectName}</p></td>
                            <td className="max-w-48 px-3 py-3">{makers || "-"}</td>
                            <td className="max-w-56 px-3 py-3">{boxes || "-"}<span className="block text-[10px] text-[var(--color-text-secondary)]">{form.itemCount} box line{form.itemCount === 1 ? "" : "s"}</span></td>
                            <td className="whitespace-nowrap px-3 py-3 text-right font-semibold tabular-nums">{amount(form.totalRequested)}</td>
                            <td className="whitespace-nowrap px-3 py-3 text-[var(--color-text-secondary)]">{form.paymentFormStatus === "awaiting_finance" ? "Awaiting Finance" : titleCase(form.paymentFormStatus)}</td>
                            <td className="px-3 py-3"><TableActions>
                              {form.pdfStoragePath ? (
                                <div className="flex min-w-max gap-1.5">
                                  <ActionIcon label="Open" confirm={false} disabled={paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(pdfRow)}><Eye size={15} aria-hidden="true" /></ActionIcon>
                                  <ActionIcon label="Download" confirm={false} disabled={paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(pdfRow, { download: true })}><Download size={15} aria-hidden="true" /></ActionIcon>
                                  <ActionIcon label="Print" confirm={false} disabled={paymentFormPdfBusyId === form.id} onClick={() => void openProductionPaymentFormPdf(pdfRow, { print: true })}><Printer size={15} aria-hidden="true" /></ActionIcon>
                                </div>
                              ) : <span className="text-[var(--color-text-tertiary)]">Not attached</span>}
                            </TableActions></td>
                            <td className="px-3 py-3"><TableActions>
                              {form.paymentFormId ? (
                                <ActionIcon label="Return for revision" confirm={false} disabled={saving} onClick={() => { setPaymentFormToReturn(pdfRow); setPaymentFormReturnNote(""); }}><RotateCcw size={15} aria-hidden="true" /></ActionIcon>
                              ) : <span className="text-[var(--color-text-tertiary)]">-</span>}
                            </TableActions></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState>
                  {validBoxMakerCashoutProjectId
                    ? "No submitted Box Maker payment forms are awaiting Finance cashout for this project."
                    : "Select a project to view its submitted payment forms."}
                </EmptyState>
              )}
              <p className="text-[11px] text-[var(--color-text-secondary)]">Cashout date: <span className="font-medium text-[var(--color-text-primary)]">{dateLabel(localDate())}</span>. Finance can cash out on any day.</p>
            </div>
          ) : (
            <>
              {cashOut.source === "project" ? <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2"><span>Project</span><SearchableSelect options={openProjectOptions} value={cashOut.projectId} onChange={(value) => setCashOut((current) => ({ ...current, projectId: value }))} placeholder={openProjectOptions.length ? "Select project" : "No open projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Cash Out project" required clearable={false} disabled={Boolean(revisionSource) || !openProjectOptions.length} className="mt-1" /></label> : null}
              <label className="block text-[11px] font-medium text-[var(--color-text-primary)] sm:col-span-2">
                <span>Cash Out category</span>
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
                  onDelete={(category) => {
                    setCategoryDropdownDirection(null);
                    setDeleteCategoryTarget(category);
                  }}
                />
              </label>
              <Field label="Amount" value={cashOut.amount} onChange={(value) => setCashOut((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
              <Field label="Cash Out date" value={cashOut.date} onChange={(value) => setCashOut((current) => ({ ...current, date: value }))} type="date" required />
              {cashOut.source === "project" && cashOut.projectId ? <BalancePreview currentLabel="Current project balance" current={cashOutCurrentBalance} afterLabel="Balance after Cash Out" after={cashOutAfterBalance} /> : null}
              {cashOut.source === "non_project" ? <BalancePreview currentLabel="Current Daily Fund balance" current={cashOutCurrentBalance} afterLabel="Balance after Cash Out" after={cashOutAfterBalance} /> : null}
              <div className="sm:col-span-2"><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image</span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose Cash Out receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={cashOut.receiptFile ? [cashOut.receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB."); return; } setCashOut((current) => ({ ...current, receiptFile: file })); }} /></div>
            </>
          )}
          <Field label="Reference" value={cashOut.reference} onChange={(value) => setCashOut((current) => ({ ...current, reference: value }))} placeholder={cashOut.source === "box_maker" ? "Cashout reference (optional if note is filled)" : "Voucher or receipt reference"} />
          <div className="sm:col-span-2"><TextArea label="Note" value={cashOut.note} onChange={(value) => setCashOut((current) => ({ ...current, note: value }))} placeholder={cashOut.source === "box_maker" ? "Required when no reference is provided" : "What is this Cash Out for?"} /></div>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px] sm:col-span-2"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className="button-secondary" onClick={closeTransactionDialog}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving || (cashOut.source === "box_maker" && (!cashOut.boxMakerRequestIds.length || !cashOut.receiptFile))}><ArrowUpFromLine size={15} /> {cashOut.source === "box_maker" ? "Cash out selected forms" : revisionSource ? "Resubmit Cash Out" : "Submit Cash Out"}</button></div>
        </form>
      </Modal> : null}

      {paymentFormToReturn ? <Modal title={`Return ${textValue(paymentFormToReturn, "control_number", "payment form")} for revision`} detail="Finance returns the complete form. Production must correct the request and submit a new form." close={() => { setPaymentFormToReturn(null); setPaymentFormReturnNote(""); }}>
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
            <button type="button" className="button-secondary" onClick={() => { setPaymentFormToReturn(null); setPaymentFormReturnNote(""); }}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button>
            <button type="submit" className="button-primary inline-flex items-center gap-2" disabled={saving || !paymentFormReturnNote.trim()}><RotateCcw size={15} /> Return form</button>
          </div>
        </form>
      </Modal> : null}

      {dialog === "cash_out" && commissionRevisionSource ? <Modal title="Correct and resubmit commission payout" detail="Update the payout date, reference, or note. The project and amount remain tied to the approved commission allocation." close={closeTransactionDialog}>
        <form className="space-y-4" onSubmit={handleCashOut}>
          <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 sm:grid-cols-3"><Metric label="Project" value={transactionSourceLabel(revisionSource ?? {})} /><Metric label="Expense type" value="Commission payout" /><Metric label="Commission amount" value={amount(cashOut.amount)} /></div>
          <Field label="Cash Out date" value={cashOut.date} onChange={(value) => setCashOut((current) => ({ ...current, date: value }))} type="date" required />
          <Field label="Reference" value={cashOut.reference} onChange={(value) => setCashOut((current) => ({ ...current, reference: value }))} placeholder="Voucher or receipt reference" />
          <TextArea label="Note" value={cashOut.note} onChange={(value) => setCashOut((current) => ({ ...current, note: value }))} placeholder="What should be corrected?" />
          <div><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Replacement receipt image</span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose replacement commission receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={cashOut.receiptFile ? [cashOut.receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB."); return; } setCashOut((current) => ({ ...current, receiptFile: file })); }} /></div>
          {revisionSource && textValue(revisionSource, "decision_note") ? <div className="rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] p-3 text-[11px]"><p className="font-semibold text-[var(--color-warning-text)]">GM revision note</p><p className="mt-1 whitespace-pre-wrap leading-5 text-[var(--color-text-primary)]">{textValue(revisionSource, "decision_note")}</p></div> : null}
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={closeTransactionDialog}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary inline-flex items-center gap-2" disabled={!canOperate || saving}><ArrowUpFromLine size={15} /> Resubmit commission payout</button></div>
        </form>
      </Modal> : null}

      {categoryEditor ? <Modal title={categoryEditor.id ? "Edit category" : "Add category"} close={() => {
        const direction = categoryEditor.direction;
        setCategoryEditor(null);
        setCategoryDropdownDirection(direction);
      }}>
        <form className="grid gap-4" onSubmit={(event) => {
          event.preventDefault();
          void saveCategory();
        }}>
          <p className="text-[11px] text-[var(--color-text-secondary)]">
            {categoryEditor.direction === "income" ? "Cash In category" : "Cash Out category"}
          </p>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            Category name
            <input
              autoFocus
              required
              maxLength={100}
              className="input mt-1 w-full"
              value={categoryEditor.name}
              onChange={(event) => setCategoryEditor((current) => current ? { ...current, name: event.target.value } : current)}
              placeholder={categoryEditor.direction === "income" ? "Downpayment, progress payment..." : "Materials, payroll, rent..."}
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                const direction = categoryEditor.direction;
                setCategoryEditor(null);
                setCategoryDropdownDirection(direction);
              }}
            ><X size={14} className="button-icon" aria-hidden="true" />
              Cancel
            </button>
            <button type="submit" className="button-primary" disabled={saving || !categoryEditor.name.trim()}><Save size={14} className="button-icon" aria-hidden="true" />
              {categoryEditor.id ? "Save name" : "Add category"}
            </button>
          </div>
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
            <Metric label="Role" value={titleCase(selectedCommission.allocation_role)} />
            <Metric label="Quotation total" value={amount(selectedCommission.total_quotation)} />
            <Metric label="Client Cash In" value={amount(selectedCommission.client_cash_in)} tone="positive" />
            <Metric label="Project balance" value={amount(selectedCommission.project_balance)} />
            <Metric label="Commission amount" value={amount(selectedCommission.commission_amount)} tone="negative" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Payout date" value={commissionForm.date} onChange={(value) => setCommissionForm((current) => ({ ...current, date: value }))} type="date" required /><Field label="Reference" value={commissionForm.reference} onChange={(value) => setCommissionForm((current) => ({ ...current, reference: value }))} placeholder="Optional voucher/reference" /></div>
          <TextArea label="Note" value={commissionForm.note} onChange={(value) => setCommissionForm((current) => ({ ...current, note: value }))} placeholder="Optional commission payout note" />
          <div><span className="block text-[11px] font-medium text-[var(--color-text-primary)]">Receipt image</span><FileUploadControl accept="image/jpeg,image/png,image/webp" ariaLabel="Choose commission payout receipt image" className="mt-1" emptyLabel="Choose JPG, PNG, or WEBP receipt" files={commissionForm.receiptFile ? [commissionForm.receiptFile] : []} onFilesSelected={(files) => { const file = files[0] ?? null; if (file && !isReceiptFile(file)) { showError("Upload a JPEG, PNG, or WebP receipt image no larger than 10 MB."); return; } setCommissionForm((current) => ({ ...current, receiptFile: file })); }} /></div>
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setSelectedCommission(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit for GM approval</button></div>
        </form>
      </Modal> : null}

      {dialog === "capital" ? <Modal title="Add Capital Funds" detail="Record owner investment. The GM action posts immediately to the Capital Funds ledger." close={() => setDialog(null)}>
        <form className="grid gap-4" onSubmit={handleCapital}>
          <Field label="Amount" value={capitalForm.amount} onChange={(value) => setCapitalForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setDialog(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Plus size={14} className="button-icon" aria-hidden="true" />Add Capital Funds</button></div>
        </form>
      </Modal> : null}

      {dialog === "transfer" ? <Modal title="Transfer Capital to Working Funds" detail="This transfer reduces Capital Funds and increases Working Funds by the same amount." close={() => setDialog(null)}>
        <form className="grid gap-4" onSubmit={handleWorkingTransfer}>
          <div className="rounded-lg border border-[var(--color-accent-border)] bg-[var(--color-accent-subtle)] px-4 py-5 text-center"><p className="text-[10px] font-semibold uppercase tracking-[.08em] text-[var(--color-accent-text)]">Available Capital Funds</p><p className="mt-2 text-[28px] font-bold tracking-tight text-[var(--color-accent-text)]">{amount(currentFundBalances?.capital_funds)}</p></div>
          <Field label="Transfer amount" value={workingForm.amount} onChange={(value) => setWorkingForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" max={String(numberValue(currentFundBalances, "capital_funds"))} step="0.01" required />
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setDialog(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><ArrowRightLeft size={14} className="button-icon" aria-hidden="true" />Transfer funds</button></div>
        </form>
      </Modal> : null}

      {dialog === "return_capital" ? <Modal title="Return Working Funds to Capital Funds" detail="Return a chosen amount from the available Working Funds balance to Capital Funds." close={() => setDialog(null)}>
        <form className="grid gap-4" onSubmit={handleWorkingReturn}>
          <div className="rounded-lg border border-[var(--color-accent-border)] bg-[var(--color-accent-subtle)] px-4 py-5 text-center"><p className="text-[10px] font-semibold uppercase tracking-[.08em] text-[var(--color-accent-text)]">Available Working Funds</p><p className="mt-2 text-[28px] font-bold tracking-tight text-[var(--color-accent-text)]">{amount(currentFundBalances?.working_funds)}</p></div>
          <Field label="Return amount" value={returnCapitalForm.amount} onChange={(value) => setReturnCapitalForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" max={String(numberValue(currentFundBalances, "working_funds"))} step="0.01" required />
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setDialog(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Undo2 size={14} className="button-icon" aria-hidden="true" />Return funds</button></div>
        </form>
      </Modal> : null}

      {dialog === "daily_request" ? <Modal title="Request Daily Fund" detail="Request a non-project expense budget. GM approval transfers the approved amount from Working Funds into Daily Fund." close={() => setDialog(null)}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submitDailyFundRequest}>
          <Field label="Requested amount" value={dailyFundForm.amount} onChange={(value) => setDailyFundForm((current) => ({ ...current, amount: value }))} type="number" min="0.01" step="0.01" required />
          <Field label="Fund date" value={dailyFundForm.date} onChange={(value) => setDailyFundForm((current) => ({ ...current, date: value }))} type="date" required />
          <div className="sm:col-span-2"><Field label="Purpose" value={dailyFundForm.purpose} onChange={(value) => setDailyFundForm((current) => ({ ...current, purpose: value }))} placeholder="Daily office and operating expenses" required /></div>
          <div className="sm:col-span-2"><TextArea label="Note" value={dailyFundForm.note} onChange={(value) => setDailyFundForm((current) => ({ ...current, note: value }))} placeholder="Optional breakdown or context for the GM" /></div>
          <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className="button-secondary" onClick={() => setDialog(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit Daily Fund request</button></div>
        </form>
      </Modal> : null}

      {dailyFundReturnRequest ? <Modal title="Return Daily Fund" detail="Return a chosen amount from the shared Daily Fund pool to Working Funds after GM approval." close={() => setDailyFundReturnRequest(null)}>
        <form className="space-y-4" onSubmit={submitDailyFundReturn}>
          <div className="grid gap-3 sm:grid-cols-2"><Metric label="Available Daily Fund" value={amount(dailySnapshot?.daily_fund_balance)} tone="warning" /><Field label="Return amount" value={dailyFundReturnAmount} onChange={setDailyFundReturnAmount} type="number" min="0.01" max={String(numberValue(dailySnapshot, "daily_fund_balance"))} step="0.01" required /></div>
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setDailyFundReturnRequest(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit return</button></div>
        </form>
      </Modal> : null}

      {selectedRequest?.new ? <Modal title="Request Working Funds" detail="Select one project and provide the exact breakdown the GM will review." close={() => setSelectedRequest(null)} wide>
        <form className="space-y-4" onSubmit={handleRequest}>
          <div className="grid gap-3 sm:grid-cols-2"><label className="block text-[11px] font-medium text-[var(--color-text-primary)]"><span>Project</span><SearchableSelect options={openProjectOptions} value={requestForm.projectId} onChange={(value) => setRequestForm((current) => ({ ...current, projectId: value }))} placeholder={openProjectOptions.length ? "Select project" : "No open projects available"} searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Working Funds project" required clearable={false} disabled={!openProjectOptions.length} className="mt-1" /></label><Field label="Purpose" value={requestForm.purpose} onChange={(value) => setRequestForm((current) => ({ ...current, purpose: value }))} placeholder="Materials needed to continue..." required /></div>
          <TextArea label="Request note" value={requestForm.note} onChange={(value) => setRequestForm((current) => ({ ...current, note: value }))} placeholder="Optional context for the GM" />
          <div className="rounded-lg border border-[var(--color-border)]">
            <div className="flex items-center justify-between border-b border-[var(--color-border)] px-3 py-2"><p className="text-[11px] font-semibold text-[var(--color-text-primary)]">Expense breakdown</p><button type="button" className="button-secondary inline-flex items-center gap-1 text-[10px]" onClick={() => setRequestForm((current) => ({ ...current, lines: [...current.lines, { description: "", category: "Project expense", amount: "" }] }))}><Plus size={13} /> Add line</button></div>
            <div className="space-y-2 p-3">
              {requestForm.lines.map((line, index) => <div key={index} className="grid gap-2 sm:grid-cols-[1fr_170px_140px_auto]"><input className="input" value={line.description} onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, description: event.target.value } : item) }))} placeholder="Expense description" required /><input className="input" value={line.category} onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, category: event.target.value } : item) }))} placeholder="Category" /><input className="input" type="number" min="0.01" step="0.01" value={line.amount} onChange={(event) => setRequestForm((current) => ({ ...current, lines: current.lines.map((item, itemIndex) => itemIndex === index ? { ...item, amount: event.target.value } : item) }))} placeholder="Amount" required /><button type="button" className="button-secondary px-2" aria-label="Remove line" onClick={() => setRequestForm((current) => ({ ...current, lines: current.lines.length === 1 ? current.lines : current.lines.filter((_, itemIndex) => itemIndex !== index) }))}><X size={14} /></button></div>)}
            </div>
            <div className="flex justify-end border-t border-[var(--color-border)] px-3 py-3 text-[12px] font-semibold text-[var(--color-text-primary)]">Total: {amount(requestForm.lines.reduce((total, line) => total + (Number(line.amount) || 0), 0))}</div>
          </div>
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setSelectedRequest(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit request</button></div>
        </form>
      </Modal> : null}

      {selectedRequest && !selectedRequest.new ? (
        <Modal title={textValue(selectedRequest, "purpose")} detail={textValue(selectedRequest, "project_name") + " · " + dateLabel(selectedRequest.requested_at)} close={() => setSelectedRequest(null)}>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Metric label="Requested" value={amount(selectedRequest.requested_amount)} />
              <Metric label="Approved" value={amount(selectedRequest.approved_amount)} />
              <Metric label="Status" value={titleCase(selectedRequest.status)} />
            </div>
            <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] sm:grid-cols-2">
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedRequest, "requested_by_name", textValue(selectedRequest, "requested_by", "Unknown"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(selectedRequest.requested_at)}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedRequest, "approved_by_name", textValue(selectedRequest, "approved_by", "Pending"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(selectedRequest.approved_at)}</p></div>
            </div>
            <div className="rounded-lg border border-[var(--color-border)]">
              <div className="border-b border-[var(--color-border)] px-3 py-2 text-[11px] font-semibold text-[var(--color-text-primary)]">Breakdown</div>
              {requestLines.length ? <div className="divide-y divide-[var(--color-border)]">{requestLines.map((line) => <div key={textValue(line, "id")} className="flex items-center justify-between gap-3 px-3 py-2 text-[11px]"><span>{textValue(line, "description")} <span className="text-[10px] text-[var(--color-text-secondary)]"> · {textValue(line, "category")}</span></span><strong>{amount(line.amount)}</strong></div>)}</div> : <EmptyState>No breakdown lines found.</EmptyState>}
            </div>
            {textValue(selectedRequest, "note") ? <p className="text-[11px] leading-5 text-[var(--color-text-secondary)]">{textValue(selectedRequest, "note")}</p> : null}
            {textValue(selectedRequest, "decision_note") ? <p className="text-[11px] leading-5 text-[var(--color-text-secondary)]">{textValue(selectedRequest, "decision_note")}</p> : null}
          </div>
        </Modal>
      ) : null}

      {reviewRequest ? (
        <Modal title="Review Working Fund request" detail={textValue(reviewRequest, "project_name") + " · " + textValue(reviewRequest, "purpose")} close={() => setReviewRequest(null)}>
          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] sm:grid-cols-2">
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(reviewRequest, "requested_by_name", textValue(reviewRequest, "requested_by", "Unknown"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(reviewRequest.requested_at)}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(reviewRequest, "approved_by_name", textValue(reviewRequest, "approved_by", "Pending"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(reviewRequest.approved_at)}</p></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Metric label="Requested amount" value={amount(reviewRequest.requested_amount)} />
              <Field label="Approved amount" value={approvalAmount} onChange={setApprovalAmount} type="number" min="0.01" step="0.01" required />
            </div>
            <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} placeholder="Optional note for Accounting & Finance" />
            <div className="flex flex-wrap justify-end gap-2"><button type="button" className="button-secondary" onClick={() => void reviewRequestDecision("rejected")} disabled={saving}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button><button type="button" className="button-primary inline-flex items-center gap-1" onClick={() => void reviewRequestDecision("approved")} disabled={saving}><Check size={14} /> Approve &amp; release</button></div>
          </div>
        </Modal>
      ) : null}

      {reviewDailyFundRequest ? (
        <Modal title="Review Daily Fund request" detail={textValue(reviewDailyFundRequest, "purpose") + " · " + dateLabel(reviewDailyFundRequest.fund_date)} close={() => setReviewDailyFundRequest(null)}>
          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] sm:grid-cols-2">
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(reviewDailyFundRequest, "requested_by_name", textValue(reviewDailyFundRequest, "requested_by", "Unknown"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(reviewDailyFundRequest.requested_at)}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(reviewDailyFundRequest, "approved_by_name", textValue(reviewDailyFundRequest, "approved_by", "Pending"))}</p></div>
              <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(reviewDailyFundRequest.approved_at)}</p></div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Metric label="Requested amount" value={amount(reviewDailyFundRequest.requested_amount)} />
              <Field label="Approved amount" value={approvalAmount} onChange={setApprovalAmount} type="number" min="0.01" step="0.01" required />
            </div>
            {textValue(reviewDailyFundRequest, "note") ? <p className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] leading-5 text-[var(--color-text-secondary)]">{textValue(reviewDailyFundRequest, "note")}</p> : null}
            <TextArea label="Decision note" value={decisionNote} onChange={setDecisionNote} placeholder="Optional note for Accounting & Finance" />
            <div className="flex flex-wrap justify-end gap-2"><button type="button" className="button-secondary" onClick={() => void reviewDailyFundDecision("rejected")} disabled={saving}><XCircle size={14} className="button-icon" aria-hidden="true" />Reject</button><button type="button" className="button-primary inline-flex items-center gap-1" onClick={() => void reviewDailyFundDecision("approved")} disabled={saving}><Check size={14} /> Approve &amp; allocate</button></div>
          </div>
        </Modal>
      ) : null}

      {reviewTransaction ? <Modal title="Review Finance transaction" detail={transactionLabel(reviewTransaction) + " · " + textValue(reviewTransaction, "project_name", "Working Funds")} close={() => setReviewTransaction(null)}>
        <div className="space-y-4"><div className="grid gap-3 sm:grid-cols-3"><Metric label="Amount" value={amount(reviewTransaction.amount)} /><Metric label="Date" value={dateLabel(reviewTransaction.transaction_date)} /><Metric label="Reference" value={textValue(reviewTransaction, "reference_number", "—")} /></div>{textValue(reviewTransaction, "commission_allocation_id") ? <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 sm:grid-cols-3"><Metric label="Commission recipient" value={textValue(reviewTransaction, "commission_recipient_name", "—")} /><Metric label="Commission role" value={titleCase(reviewTransaction.commission_allocation_role)} /><Metric label="Project" value={textValue(reviewTransaction, "project_name", "—")} /></div> : null}{textValue(reviewTransaction, "receipt_storage_path") ? <div className="flex justify-end"><button type="button" className="button-secondary inline-flex items-center gap-1.5 text-[10px]" onClick={() => void openReceipt(textValue(reviewTransaction, "receipt_storage_path"))}><ReceiptText size={13} /> View receipt</button></div> : null}<TextArea label={canRequestTransactionRevision(reviewTransaction) ? "Decision note" : "Approval note"} value={decisionNote} onChange={setDecisionNote} placeholder={canRequestTransactionRevision(reviewTransaction) ? "Required when requesting a revision" : "Optional approval note"} /><div className="flex flex-wrap justify-end gap-2">{canRequestTransactionRevision(reviewTransaction) ? <button type="button" className="button-secondary" onClick={() => void reviewTransactionDecision("revision_requested")} disabled={saving || !decisionNote.trim()}><Send size={14} className="button-icon" aria-hidden="true" />Request revision</button> : null}<button type="button" className="button-primary inline-flex items-center gap-1" onClick={() => void reviewTransactionDecision("approved")} disabled={saving}><Check size={14} /> Approve &amp; post</button></div></div>
      </Modal> : null}

      {selectedDailyHistoryRequest ? <Modal title="Daily Fund request" detail={textValue(selectedDailyHistoryRequest, "purpose", "Non-project expense budget")} close={() => setSelectedDailyHistoryRequest(null)}>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Fund date" value={dateLabel(selectedDailyHistoryRequest.fund_date)} />
            <Metric label="Requested" value={amount(selectedDailyHistoryRequest.requested_amount)} />
            <Metric label="Approved" value={amount(selectedDailyHistoryRequest.approved_amount)} />
            <Metric label="Status" value={titleCase(selectedDailyHistoryRequest.status)} />
          </div>
          <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] sm:grid-cols-2">
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">From</p><p className="mt-1 text-[var(--color-text-primary)]">Working Funds</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">To</p><p className="mt-1 text-[var(--color-text-primary)]">Daily Fund</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedDailyHistoryRequest, "requested_by_name", textValue(selectedDailyHistoryRequest, "requested_by", "Unknown"))}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedDailyHistoryRequest, "approved_by_name", textValue(selectedDailyHistoryRequest, "approved_by", "Pending"))}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Requested at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(selectedDailyHistoryRequest.requested_at)}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(selectedDailyHistoryRequest.approved_at)}</p></div>
          </div>
          {textValue(selectedDailyHistoryRequest, "note") ? <div><p className="text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Note</p><p className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-[var(--color-text-primary)]">{textValue(selectedDailyHistoryRequest, "note")}</p></div> : null}
          {textValue(selectedDailyHistoryRequest, "decision_note") ? <div><p className="text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Decision note</p><p className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-[var(--color-text-primary)]">{textValue(selectedDailyHistoryRequest, "decision_note")}</p></div> : null}
        </div>
      </Modal> : null}

      {repaymentRequest ? <Modal title="Return Working Funds" detail="Only completed projects can return approved support. The repayment is an internal project-to-Working-Funds transfer." close={() => setRepaymentRequest(null)}>
        <form className="space-y-4" onSubmit={submitRepayment}><div className="grid gap-3 sm:grid-cols-2"><Metric label="Project" value={textValue(repaymentRequest, "project_name")} /><Field label="Repayment amount" value={repaymentAmount} onChange={setRepaymentAmount} type="number" min="0.01" step="0.01" required /></div><div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => setRepaymentRequest(null)}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-primary" disabled={saving}><Send size={14} className="button-icon" aria-hidden="true" />Submit repayment</button></div></form>
      </Modal> : null}

      {selectedTransaction && !["capital_contribution", "capital_to_working", "working_to_capital"].includes(textValue(selectedTransaction, "transaction_kind")) ? <Modal title={transactionLabel(selectedTransaction)} detail={textValue(selectedTransaction, "project_name", "Daily Fund")} close={() => setSelectedTransaction(null)}>
        <div className="space-y-4">
          {gm && textValue(selectedTransaction, "status") === "approved" && !textValue(selectedTransaction, "source_production_cash_advance_id") ? <div className="flex justify-end"><button type="button" className="button-danger text-[11px]" onClick={() => { setVoidTransaction(selectedTransaction); setVoidReason(""); setSelectedTransaction(null); }}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Reverse posted transaction</button></div> : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Status" value={titleCase(selectedTransaction.status)} />
            <Metric label="Amount" value={amount(selectedTransaction.amount)} />
            <Metric label="Transaction date" value={dateLabel(selectedTransaction.transaction_date)} />
            <Metric label="Category" value={textValue(selectedTransaction, "category", "—")} />
            <Metric label="Reference" value={textValue(selectedTransaction, "reference_number", "—")} />
            <Metric label="Submitted at" value={dateLabel(selectedTransaction.submitted_at)} />
            <Metric label="Reverses" value={textValue(selectedTransaction, "reversal_of_transaction_id", "—")} />
          </div>
          <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 sm:grid-cols-2">
            <Metric label="From" value={historyTransactionMovement(selectedTransaction, textValue(selectedTransaction, "project_name", "Project")).sourceAccount} />
            <Metric label="To" value={historyTransactionMovement(selectedTransaction, textValue(selectedTransaction, "project_name", "Project")).destinationAccount} />
          </div>
          {textValue(selectedTransaction, "receipt_storage_path") ? <div className="flex justify-end"><button type="button" className="button-secondary inline-flex items-center gap-1.5 text-[10px]" onClick={() => void openReceipt(textValue(selectedTransaction, "receipt_storage_path"))}><ReceiptText size={13} /> View receipt</button></div> : null}
          {selectedWorkingFundRequest || selectedDailyFundRequest ? <div className="flex flex-wrap gap-2">
            {selectedWorkingFundRequest ? <button type="button" className="button-secondary text-[10px]" onClick={() => { setSelectedTransaction(null); void openRequest(selectedWorkingFundRequest); }}><Eye size={14} className="button-icon" aria-hidden="true" />View Working Fund breakdown</button> : null}
            {selectedDailyFundRequest ? <button type="button" className="button-secondary text-[10px]" onClick={() => { setSelectedTransaction(null); setSelectedDailyHistoryRequest(selectedDailyFundRequest); }}><Eye size={14} className="button-icon" aria-hidden="true" />View Daily Fund request</button> : null}
          </div> : null}
          <div className="grid gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-[11px] sm:grid-cols-2">
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Submitted by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedTransaction, "submitted_by_name", textValue(selectedTransaction, "submitted_by", "—"))}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed by</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedTransaction, "reviewed_by_name", textValue(selectedTransaction, "approved_by_name", textValue(selectedTransaction, "reviewed_by", textValue(selectedTransaction, "approved_by", "Pending"))))}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Reviewed at</p><p className="mt-1 text-[var(--color-text-primary)]">{dateLabel(selectedTransaction.reviewed_at ?? selectedTransaction.approved_at)}</p></div>
            <div><p className="text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Daily Fund request</p><p className="mt-1 break-all text-[var(--color-text-primary)]">{textValue(selectedTransaction, "daily_fund_request_id", "—")}</p></div>
          </div>
          {textValue(selectedTransaction, "note") ? <div><p className="text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Note</p><p className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-[var(--color-text-primary)]">{textValue(selectedTransaction, "note")}</p></div> : null}
          {textValue(selectedTransaction, "decision_note") ? <div><p className="text-[10px] font-semibold uppercase tracking-[.06em] text-[var(--color-text-secondary)]">Decision note</p><p className="mt-1 whitespace-pre-wrap text-[11px] leading-5 text-[var(--color-text-primary)]">{textValue(selectedTransaction, "decision_note")}</p></div> : null}
        </div>
      </Modal> : null}

      {voidTransaction ? <Modal title={voidTitle} close={() => { setVoidTransaction(null); setVoidReason(""); }}>
        <form className="space-y-4" onSubmit={submitVoid}>
          <TextArea label={voidReasonLabel} value={voidReason} onChange={setVoidReason} placeholder={voidReasonPlaceholder} />
          <div className="flex justify-end gap-2"><button type="button" className="button-secondary" onClick={() => { setVoidTransaction(null); setVoidReason(""); }}><X size={14} className="button-icon" aria-hidden="true" />Cancel</button><button type="submit" className="button-danger" disabled={saving || !voidReason.trim()}><Ban size={14} className="button-icon" aria-hidden="true" />{voidActionLabel}</button></div>
        </form>
      </Modal> : null}

      {selectedProject ? <Modal title={textValue(selectedProject, "project_name")} detail={textValue(selectedProject, "client_name", "No client") + " · " + textValue(selectedProject, "company_name", "No company")} close={() => setSelectedProject(null)} wide>
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[.08em] text-[var(--color-text-secondary)]">Project Finance Monitoring</p>
            </div>
            <button type="button" className="button-secondary inline-flex items-center gap-2 text-[11px]" onClick={() => void generateProjectPdf()} disabled={saving || detailLoading || Boolean(costingError)}><Download size={14} /> Generate PDF</button>
          </div>
          <dl className="grid gap-x-6 gap-y-3 border-y border-[var(--color-border)] py-4 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Quotation" value={amount(selectedProject.total_quotation)} />
            <Metric label="Client Cash In" value={amount(selectedProject.client_cash_in)} tone="positive" />
            <Metric label="Project balance" value={amount(selectedProject.available_balance)} tone={numberValue(selectedProject, "available_balance") < 0 ? "negative" : "positive"} />
            <Metric label="Project Cash Out" value={amount(selectedProject.cash_out)} />
            <Metric label="Working Fund support" value={amount(selectedProject.working_fund_support)} />
            <Metric label="Working Fund repaid" value={amount(selectedProject.working_fund_repaid)} tone="positive" />
            <Metric label="Working Fund Due" value={amount(selectedProject.outstanding_working_fund)} tone={numberValue(selectedProject, "outstanding_working_fund") ? "warning" : "positive"} />
          </dl>
          <Panel title="Costing breakdown" detail="Pricing Officer submitted direct-cost lines grouped under each quotation product. GM markups, selling price, VAT, commission, and profit are excluded.">
            {detailLoading ? <LoadingState variant="section" label="Loading submitted costing..." /> : costingError ? <div className="space-y-3 p-4 text-[11px]"><p className="text-[var(--color-danger)]">The costing breakdown could not be loaded, so PDF export is disabled.</p><p className="text-[var(--color-text-secondary)]">{friendlyMessage(costingError)}</p><button type="button" className="button-secondary" onClick={() => void openProject(selectedProject)} disabled={detailLoading}><RotateCcw size={14} className="button-icon" aria-hidden="true" />Retry costing</button></div> : costingLines.length ? <div className="flex flex-col gap-4 p-4">
              <div className="order-last flex items-center justify-between gap-3 border-t-2 border-b-0 border-[var(--color-border-strong)] pt-3"><span className="text-[11px] font-bold uppercase tracking-[.04em] text-[var(--color-text-primary)]">Total Direct Cost</span><span className="text-[15px] font-bold tabular-nums text-[var(--color-text-primary)]">{amount(selectedCostingTotal)}</span></div>
              {selectedCostingGroups.map((group) => <div key={group.key} className="border-b border-[var(--color-border)] pb-4 last:border-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2"><div><p className="text-[11px] font-semibold text-[var(--color-text-primary)]">{group.productDescription}</p><p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">Quotation quantity: {group.productQuantity}</p></div><span className="text-[11px] font-semibold tabular-nums text-[var(--color-text-primary)]">Product direct cost: {amount(group.totalDirectCost)}</span></div>
                <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[600px] text-left text-[11px]"><thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-2 py-2">Description</th><th className="px-2 py-2">Qty</th><th className="px-2 py-2">Unit cost</th><th className="px-2 py-2">Line total</th></tr></thead><tbody>{group.lines.map((line) => <tr key={textValue(line, "line_id")} className="border-b border-[var(--color-border)] last:border-0"><td className="px-2 py-2">{textValue(line, "description")}</td><td className="px-2 py-2">{textValue(line, "quantity")}</td><td className="px-2 py-2">{amount(line.unit_cost)}</td><td className="px-2 py-2 font-semibold">{amount(line.line_total)}</td></tr>)}</tbody></table></div>
              </div>)}
            </div> : <EmptyState>No submitted direct-cost lines are available for this quotation.</EmptyState>}
          </Panel>
          <div className="grid gap-5 xl:grid-cols-2">
            <Panel title="Project Cash In breakdown" detail="Approved and pending Cash In records for this project.">{transactions.filter((item) => textValue(item, "project_fund_id") === textValue(selectedProject, "project_fund_id") && textValue(item, "transaction_kind") === "project_cash_in").length ? <ActivityTable transactions={transactions.filter((item) => textValue(item, "project_fund_id") === textValue(selectedProject, "project_fund_id") && textValue(item, "transaction_kind") === "project_cash_in")} canApprove={gm} onReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }} onRevise={canOperate ? beginTransactionRevision : undefined} /> : <EmptyState>No project Cash In records yet.</EmptyState>}</Panel>
            <Panel title="Project Cash Out breakdown" detail="Approved and pending project expenses and commission payouts for this project.">{transactions.filter((item) => textValue(item, "project_fund_id") === textValue(selectedProject, "project_fund_id") && ["project_cash_out", "commission_payout"].includes(textValue(item, "transaction_kind"))).length ? <ActivityTable transactions={transactions.filter((item) => textValue(item, "project_fund_id") === textValue(selectedProject, "project_fund_id") && ["project_cash_out", "commission_payout"].includes(textValue(item, "transaction_kind")))} canApprove={gm} onReview={(transaction) => { setReviewTransaction(transaction); setDecisionNote(""); }} onRevise={canOperate ? beginTransactionRevision : undefined} /> : <EmptyState>No project Cash Out records yet.</EmptyState>}</Panel>
          </div>
        </div>
      </Modal> : null}
    </div>
  );
}

const historyTypeOptions = [
  { value: "project_cash_in", label: "Project Cash In" },
  { value: "project_cash_out", label: "Project Cash Out" },
  { value: "operating_cash_out", label: "Daily Fund Cash Out" },
  { value: "capital_contribution", label: "Capital Funds" },
  { value: "capital_to_working", label: "Capital to Working Funds" },
  { value: "working_to_capital", label: "Working Funds to Capital Funds" },
  { value: "working_fund_support", label: "Working Fund support" },
  { value: "working_fund_repayment", label: "Working Fund repayment" },
  { value: "daily_fund_allocation", label: "Daily Fund allocation" },
  { value: "daily_fund_return", label: "Daily Fund return" },
  { value: "commission_payout", label: "Commission payout" },
  { value: "adjustment", label: "Reversal adjustment" },
  { value: "working_fund_request", label: "Working Fund request" },
  { value: "daily_fund_request", label: "Daily Fund request" },
];

function TransactionsHistoryTable({
  rows,
  filters,
  projects,
  actors,
  canApprove,
  onFilterChange,
  onReview,
  onRevise,
}: {
  rows: FinanceHistoryRow[];
  filters: HistoryFilters;
  projects: Row[];
  actors: string[];
  canApprove: boolean;
  onFilterChange: (changes: Partial<HistoryFilters>) => void;
  onReview: (item: FinanceHistoryRow) => void;
  onRevise?: (transaction: Row) => void;
}) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(rows.length / TABLE_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const visibleRows = rows.slice(
    (activePage - 1) * TABLE_PAGE_SIZE,
    activePage * TABLE_PAGE_SIZE,
  );
  const historyProjectOptions: SearchableOption[] = [
    { value: "all", label: "All projects and funds", searchText: "all projects funds" },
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
      <div className="border-b border-[var(--color-border)] p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)] xl:col-span-2">
            <span>Search</span>
            <input className="input mt-1 w-full" value={filters.search} onChange={(event) => onFilterChange({ search: event.target.value })} placeholder="Search activity, project, fund, or actor" />
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Date</span>
            <select className="input mt-1 w-full" value={filters.period} onChange={(event) => onFilterChange({ period: event.target.value as HistoryFilters["period"] })}>
              <option value="all">All dates</option>
              <option value="today">Today</option>
              <option value="month">Reporting month</option>
            </select>
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Movement</span>
            <select className="input mt-1 w-full" value={filters.type} onChange={(event) => onFilterChange({ type: event.target.value })}>
              <option value="all">All movements</option>
              {historyTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Status</span>
            <select className="input mt-1 w-full" value={filters.status} onChange={(event) => onFilterChange({ status: event.target.value })}>
              <option value="all">All statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="revision_requested">Revision requested</option>
              <option value="voided">Voided</option>
              <option value="repaid">Repaid</option>
              <option value="partially_repaid">Partially repaid</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Project / fund</span>
            <SearchableSelect options={historyProjectOptions} value={filters.project} onChange={(value) => onFilterChange({ project: value })} placeholder="All projects and funds" searchPlaceholder="Search project, client, or quotation" noResultsLabel="No matching project found." ariaLabel="Project or fund filter" clearable={false} className="mt-1" />
          </label>
          <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
            <span>Actor</span>
            <select className="input mt-1 w-full" value={filters.actor} onChange={(event) => onFilterChange({ actor: event.target.value })}>
              <option value="all">Everyone</option>
              {actors.map((actor) => <option key={actor} value={actor}>{actor}</option>)}
            </select>
          </label>
        </div>
        <p className="mt-3 text-[10px] text-[var(--color-text-secondary)]">{rows.length} finance activit{rows.length === 1 ? "y" : "ies"} shown</p>
      </div>
      {rows.length ? <div className="table-shell overflow-x-auto">
        <table className="app-table w-full min-w-[1240px] text-left text-[11px]" aria-label="Finance money movement history">
          <thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Date &amp; time</th><th className="px-4 py-3">Description</th><th className="px-4 py-3">From</th><th className="px-4 py-3">To</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3"></th></tr></thead>
          <tbody>{visibleRows.map((row) => <tr key={row.key} className="border-b border-[var(--color-border)] last:border-0">
            <td className="whitespace-nowrap px-4 py-3 text-[var(--color-text-secondary)]"><p>{dateLabel(row.activityDate)}</p>{timeLabel(row.activityTime) ? <p className="mt-1 text-[10px]">{timeLabel(row.activityTime)}</p> : null}</td>
            <td className="max-w-[280px] px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{row.activity}</p>{row.projectName ? <p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">{row.projectName}</p> : null}<ClientCompanyNames className="mt-1 text-[10px] text-[var(--color-text-secondary)]" clientName={row.clientName} companyName={row.companyName} excludeNames={[row.projectName]} /></td>
            <td className="px-4 py-3 text-[var(--color-text-secondary)]">{row.sourceAccount}</td>
            <td className="px-4 py-3 text-[var(--color-text-secondary)]">{row.destinationAccount}</td>
            <td className="whitespace-nowrap px-4 py-3 font-semibold tabular-nums text-[var(--color-text-primary)]">{amount(row.amount)}</td>
            <td className="px-4 py-3 text-right"><TableActions><div className="flex justify-end gap-1">{canApprove && row.status === "pending" ? <ActionIcon label="Review" confirm={false} onClick={() => onReview(row)}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null}{onRevise && row.kind === "transaction" && row.status === "revision_requested" && canRequestTransactionRevision(row.sourceRow) ? <ActionIcon label="Correct & resubmit" confirm={false} onClick={() => onRevise(row.sourceRow)}><Pencil size={15} aria-hidden="true" /></ActionIcon> : null}</div></TableActions></td>
          </tr>)}</tbody>
        </table>
        <TablePagination page={activePage} pageCount={pageCount} total={rows.length} onPageChange={setPage} label="Finance history pagination" />
      </div> : <EmptyState>No finance transactions match the selected filters.</EmptyState>}
    </>
  );
}

function ActivityTable({
  transactions,
  canApprove,
  onReview,
  onRevise,
}: {
  transactions: Row[];
  canApprove: boolean;
  onReview: (transaction: Row) => void;
  onRevise?: (transaction: Row) => void;
}) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(transactions.length / TABLE_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const visibleTransactions = transactions.slice(
    (activePage - 1) * TABLE_PAGE_SIZE,
    activePage * TABLE_PAGE_SIZE,
  );
  if (!transactions.length) return <EmptyState>No revised Finance transactions yet.</EmptyState>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[980px] text-left text-[11px]">
        <thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Date</th><th className="px-4 py-3">Description</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3"></th></tr></thead>
        <tbody>{visibleTransactions.map((transaction) => <tr key={textValue(transaction, "id")} className="border-b border-[var(--color-border)] last:border-0"><td className="px-4 py-3 text-[var(--color-text-secondary)]">{dateLabel(transaction.transaction_date)}</td><td className="max-w-[320px] px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{transactionLabel(transaction)}</p>{textValue(transaction, "project_name") ? <p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">{textValue(transaction, "project_name")}</p> : null}<ClientCompanyNames className="mt-1 text-[10px] text-[var(--color-text-secondary)]" clientName={transaction.client_name} companyName={transaction.company_name} excludeNames={[textValue(transaction, "project_name")]} /></td><td className="px-4 py-3 font-semibold text-[var(--color-text-primary)]">{amount(transaction.amount)}</td><td className="px-4 py-3 text-right"><TableActions><div className="flex justify-end gap-1">{canApprove && textValue(transaction, "status") === "pending" ? <ActionIcon label="Review" confirm={false} onClick={() => onReview(transaction)}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null}{onRevise && textValue(transaction, "status") === "revision_requested" && canRequestTransactionRevision(transaction) ? <ActionIcon label="Correct & resubmit" confirm={false} onClick={() => onRevise(transaction)}><Pencil size={15} aria-hidden="true" /></ActionIcon> : null}</div></TableActions></td></tr>)}</tbody>
      </table>
      <TablePagination page={activePage} pageCount={pageCount} total={transactions.length} onPageChange={setPage} label="Finance activity pagination" />
    </div>
  );
}

function ApprovalTable({
  items,
  canReview,
  onTransactionReview,
  onWorkingReview,
  onDailyReview,
}: {
  items: FinanceApprovalItem[];
  canReview: boolean;
  onTransactionReview: (transaction: Row) => void;
  onWorkingReview: (request: Row) => void;
  onDailyReview: (request: Row) => void;
}) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(items.length / TABLE_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const visibleItems = items.slice(
    (activePage - 1) * TABLE_PAGE_SIZE,
    activePage * TABLE_PAGE_SIZE,
  );
  if (!items.length) return <EmptyState>No pending Finance approvals.</EmptyState>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1080px] text-left text-[11px]">
        <thead><tr className="border-b border-[var(--color-border)] text-[10px] uppercase tracking-[.06em] text-[var(--color-text-secondary)]"><th className="px-4 py-3">Type</th><th className="px-4 py-3">Date</th><th className="px-4 py-3">Description</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3"></th></tr></thead>
        <tbody>{visibleItems.map((item) => <tr key={`${item.kind}-${item.id}`} className="border-b border-[var(--color-border)] last:border-0">
          <td className="px-4 py-3 font-semibold text-[var(--color-text-primary)]">{item.kind === "transaction" ? "Transaction" : item.kind === "working_request" ? "Working Funds" : "Daily Fund"}</td>
          <td className="px-4 py-3 text-[var(--color-text-secondary)]">{dateLabel(item.date)}</td>
          <td className="max-w-[360px] px-4 py-3"><p className="font-semibold text-[var(--color-text-primary)]">{item.activity}</p>{item.project !== "—" ? <p className="mt-1 text-[10px] text-[var(--color-text-secondary)]">{item.project}</p> : null}</td>
          <td className="px-4 py-3 font-semibold text-[var(--color-text-primary)]">{amount(item.amount)}</td>
          <td className="px-4 py-3 text-right"><TableActions><div className="flex justify-end gap-1">
            {item.kind === "transaction" && item.transaction ? canReview ? <ActionIcon label="Review" confirm={false} onClick={() => onTransactionReview(item.transaction as Row)}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null : null}
            {item.kind === "working_request" && item.request ? canReview ? <ActionIcon label="Review" confirm={false} onClick={() => onWorkingReview(item.request as Row)}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : null : null}
            {item.kind === "daily_request" && item.dailyRequest ? canReview ? <ActionIcon label="Review" confirm={false} onClick={() => onDailyReview(item.dailyRequest!)}><ClipboardCheck size={15} aria-hidden="true" /></ActionIcon> : <span className="text-[10px] text-[var(--color-text-secondary)]">GM review required</span> : null}
          </div></TableActions></td>
        </tr>)}</tbody>
      </table>
      <TablePagination page={activePage} pageCount={pageCount} total={items.length} onPageChange={setPage} label="Finance approval pagination" />
    </div>
  );
}
