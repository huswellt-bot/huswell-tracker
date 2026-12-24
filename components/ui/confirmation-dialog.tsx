"use client";

import {
  Check,
  Trash2,
  X,
} from "lucide-react";

export function ConfirmationDialog({
  open,
  title = "Please confirm",
  description = "Are you sure you want to continue?",
  zIndexClassName = "z-[70]",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title?: string;
  description?: string;
  zIndexClassName?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  const approving = /^approve\b/i.test(title) || /^approve\b/i.test(confirmLabel);
  const button = "inline-flex min-h-8 items-center rounded-[var(--radius-control)] px-3 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-accent)]";
  return (
    <div
      className={`fixed inset-0 ${zIndexClassName} grid place-items-center bg-[var(--color-overlay)] p-4`}
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirmation-title"
        className="w-full max-w-sm min-w-0 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-left shadow-none"
      >
        <h2
          id="confirmation-title"
          className="min-w-0 break-words text-[16px] font-semibold text-[var(--color-text-primary)]"
        >
          {title}
        </h2>
        <p className="mt-1.5 min-w-0 whitespace-normal break-words [overflow-wrap:anywhere] text-[13px] leading-[1.45] text-[var(--color-text-secondary)]">
          {description}
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className={`${button} border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] hover:bg-[var(--color-surface-subtle)]`}
          ><X size={14} className="button-icon" aria-hidden="true" />
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`${button} ${destructive ? "bg-[var(--color-danger)] text-white hover:bg-[color-mix(in_srgb,var(--color-danger)_85%,black)]" : approving ? "bg-[var(--color-success)] text-white hover:bg-[color-mix(in_srgb,var(--color-success)_85%,black)]" : "bg-[var(--color-accent)] text-[var(--color-on-accent)] hover:bg-[var(--color-accent-hover)]"}`}
          >
            {destructive ? <Trash2 size={14} className="button-icon" aria-hidden="true" /> : <Check size={14} className="button-icon" aria-hidden="true" />}
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
