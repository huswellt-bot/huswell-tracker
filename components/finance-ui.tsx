"use client";

import { X } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { LongText } from "@/components/ui/long-text";
import { Button } from "@/components/ui/button";
import { RequiredMark } from "@/components/ui/required-mark";
import { useDiscardGuard } from "@/components/ui/use-discard-guard";

// Shared by the Finance pages and Purchase Requests, so they look and behave the same.

export const amount = (value: unknown) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

export const dateLabel = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw + "T00:00:00" : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" }).format(parsed);
};

export function Panel({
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

export function Metric({
  label,
  value,
  detail,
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
      {detail && <p className="mt-1 text-[11px] leading-4 text-[var(--color-text-secondary)]">{detail}</p>}
    </div>
  );
}

export function BalancePreview({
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
      {after < 0 && after < current ? <p role="alert" className="col-span-2 text-[12px] font-medium text-[var(--color-danger-text)]">{amount(-after)} more than the available balance. This cannot be approved or posted until the balance is enough.</p> : null}
    </div>
  );
}

export function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  required = false,
  min,
  max,
  step,
  maxLength,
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
  maxLength?: number;
}) {
  return (
    <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
      <span>{label}{required ? <RequiredMark /> : null}</span>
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
        maxLength={maxLength}
      />
    </label>
  );
}

export function TextArea({
  label,
  value,
  onChange,
  placeholder,
  required = false,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
  maxLength?: number;
}) {
  return (
    <label className="block text-[11px] font-medium text-[var(--color-text-primary)]">
      <span>{label}{required ? <RequiredMark /> : null}</span>
      <textarea
        className="input mt-1 min-h-20 w-full resize-y"
        required={required}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </label>
  );
}

export const ModalCloseContext = createContext<() => void>(() => {});

export function ModalCancel({ label = "Cancel" }: { label?: string }) {
  return <button type="button" className="button-secondary" onClick={useContext(ModalCloseContext)}><X size={14} className="button-icon" aria-hidden="true" /> {label}</button>;
}

export function Modal({
  title,
  detail,
  close,
  children,
  dismissible = false,
  wide = false,
}: {
  title: string;
  detail?: string;
  close: () => void;
  children: ReactNode;
  /** View-only windows close on an outside click; forms do not, so entries are not lost. */
  dismissible?: boolean;
  /** Room for a table inside the window. */
  wide?: boolean;
}) {
  const { formRef, rememberStart, requestClose, discardDialog } = useDiscardGuard<HTMLDivElement>(close);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#151922]/45 p-4" onMouseDown={(event) => {
      if (dismissible && event.target === event.currentTarget) requestClose();
    }}>
      <div ref={formRef} onPointerDownCapture={rememberStart} onKeyDownCapture={rememberStart} onClickCapture={rememberStart} role="dialog" aria-modal="true" aria-label={title} className={(wide ? "max-w-4xl" : "max-w-2xl") + " max-h-[calc(100dvh-2rem)] w-full overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5"}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-[17px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
            {detail ? <p className="mt-1 text-[12px] leading-5 text-[var(--color-text-secondary)]">{detail}</p> : null}
          </div>
          <button type="button" onClick={requestClose} className="text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]" aria-label="Close dialog"><X size={18} /></button>
        </div>
        <ModalCloseContext.Provider value={requestClose}><div className="mt-5">{children}</div></ModalCloseContext.Provider>
      </div>
      {discardDialog}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="px-5 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">{children}</div>;
}

export function EntryDescription({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div className="mx-auto max-w-[320px] in-[li]:mx-0">
      <p className="font-semibold text-[var(--color-text-primary)]"><LongText text={title} /></p>
      {[...new Set(lines)].filter((line) => line && line !== title).map((line) => <p key={line} className="mt-0.5 text-[11px] text-[var(--color-text-secondary)]"><LongText text={line} /></p>)}
    </div>
  );
}

export function RowButton({ label, onClick, disabled, primary = false }: { label: string; onClick: () => void; disabled?: boolean; primary?: boolean }) {
  return <Button type="button" size="xs" variant={primary ? "default" : "outline"} disabled={disabled} onClick={onClick}>{label}</Button>;
}

export function NoteBlock({ label, value }: { label: string; value: unknown }) {
  const note = String(value ?? "").trim();
  return note ? (
    <div className="text-[12px]">
      <p className="text-[11px] text-[var(--color-text-secondary)]">{label}</p>
      <p className="mt-0.5 whitespace-pre-wrap break-words leading-5 text-[var(--color-text-primary)]">{note}</p>
    </div>
  ) : null;
}
