"use client";

import { Fragment, useState, type ReactNode } from "react";
import { TABLE_PAGE_SIZE, TablePagination } from "@/components/ui/table-pagination";
import { LongText } from "@/components/ui/long-text";
import { financeStatusLabel, financeStatusTone } from "@/lib/finance-ledger";

export type FinanceColumn<T> = {
  label: string;
  /** Return null when the row has nothing to show here. */
  cell: (row: T) => ReactNode;
  align?: "right";
  /** On a phone card, "title" leads the card and "status" sits beside it. */
  card?: "title" | "status";
};

const toneClass = {
  success: "border-[var(--color-success-border)] bg-[var(--color-success-subtle)] text-[var(--color-success-text)]",
  warning: "border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] text-[var(--color-warning-text)]",
  danger: "border-[var(--color-danger-border)] bg-[var(--color-danger-subtle)] text-[var(--color-danger-text)]",
  neutral: "border-[var(--color-border)] bg-[var(--color-surface-subtle)] text-[var(--color-text-secondary)]",
};

// Dates, amounts and short words stay on one line; longer text wraps.
const cellContent = (value: ReactNode) => typeof value !== "string" ? value
  : value.length <= 20 ? <span className="whitespace-nowrap">{value}</span>
  : <LongText text={value} />;

export function FinanceStatus({ status, label }: { status: unknown; label?: string }) {
  const shown = label ?? financeStatusLabel(status);
  return (
    <span className={(shown.length > 32 ? "whitespace-normal [overflow-wrap:anywhere]" : "whitespace-nowrap") + " inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium " + toneClass[financeStatusTone(status)]}>
      {shown}
    </span>
  );
}

/** Label and value pairs for the detail and review windows. */
export function FinanceFacts({ items }: { items: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-[12px] sm:grid-cols-2">
      {items.map(([label, value], index) => (
        <div key={label + index} className="min-w-0">
          <dt className="text-[11px] text-[var(--color-text-secondary)]">{label}</dt>
          <dd className="mt-0.5 break-words font-medium text-[var(--color-text-primary)]">{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function FinanceTotals({ items, note }: { items: Array<{ label: string; value: string; className?: string }>; note?: string }) {
  return (
    <div className="border-b border-[var(--color-border)] px-4 py-3 sm:px-5">
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        {items.map((item) => (
          <div key={item.label}>
            <dt className="text-[11px] text-[var(--color-text-secondary)]">{item.label}</dt>
            <dd className={"mt-0.5 text-[15px] font-semibold tabular-nums " + (item.className ?? "text-[var(--color-text-primary)]")}>{item.value}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="mt-1.5 text-[11px] text-[var(--color-text-secondary)]">{note}</p> : null}
    </div>
  );
}

// The table shows only where it fits; a narrower space gets cards, so the
// amounts and buttons are never hidden past the right edge.
const fitClass = {
  760: { table: "@min-[760px]:block", cards: "@min-[760px]:hidden" },
  820: { table: "@min-[820px]:block", cards: "@min-[820px]:hidden" },
  900: { table: "@min-[900px]:block", cards: "@min-[900px]:hidden" },
  960: { table: "@min-[960px]:block", cards: "@min-[960px]:hidden" },
};

/** One table look for Finance: a table where it fits, otherwise one card per row. */
export function FinanceTable<T>({
  label,
  columns,
  rows,
  rowKey,
  actions,
  minWidth = 760,
  pageSize = TABLE_PAGE_SIZE,
}: {
  label: string;
  columns: FinanceColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  actions?: (row: T) => ReactNode;
  minWidth?: keyof typeof fitClass;
  pageSize?: number;
}) {
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const activePage = Math.min(page, pageCount);
  const visibleRows = rows.slice((activePage - 1) * pageSize, activePage * pageSize);
  const title = columns.find((column) => column.card === "title");
  const status = columns.find((column) => column.card === "status");
  const details = columns.filter((column) => !column.card);

  return (
    <div className="@container">
      <div className={"hidden overflow-x-auto " + fitClass[minWidth].table}>
        <table className="app-table w-full text-[12px]" style={{ minWidth }} aria-label={label}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.label} scope="col" className={"px-3 py-2 " + (column.align === "right" ? "text-right!" : "text-center")}>{column.label}</th>
              ))}
              {actions ? <th scope="col" className="px-3 py-2 text-center">Action</th> : null}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => (
              <tr key={rowKey(row)} className="border-b border-[var(--color-border)] last:border-0">
                {columns.map((column) => (
                  <td key={column.label} className={"px-3 py-2.5 " + (column.align === "right" ? "whitespace-nowrap text-right! tabular-nums" : "")}>
                    {cellContent(column.cell(row) ?? "—")}
                  </td>
                ))}
                {actions ? <td className="px-3 py-2.5"><div className="flex flex-wrap justify-center gap-1.5">{actions(row)}</div></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className={"divide-y divide-[var(--color-border)] " + fitClass[minWidth].cards} aria-label={label}>
        {visibleRows.map((row) => (
          <li key={rowKey(row)} className="space-y-2.5 px-4 py-3 text-[12px]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">{title?.cell(row)}</div>
              {status ? <div className="shrink-0">{status.cell(row)}</div> : null}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 @min-[600px]:grid-cols-[auto_1fr_auto_1fr] @min-[600px]:gap-x-8">
              {details.map((column) => {
                const value = column.cell(row);
                return value === null || value === undefined ? null : (
                  <Fragment key={column.label}>
                    <dt className="text-[var(--color-text-secondary)]">{column.label}</dt>
                    <dd className="min-w-0 break-words text-right tabular-nums">{cellContent(value)}</dd>
                  </Fragment>
                );
              })}
            </dl>
            {actions ? <div className="flex flex-wrap justify-end gap-2">{actions(row)}</div> : null}
          </li>
        ))}
      </ul>
      <TablePagination page={activePage} pageCount={pageCount} total={rows.length} pageSize={pageSize} onPageChange={setPage} label={label + " pagination"} />
    </div>
  );
}
