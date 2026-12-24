"use client";

import { useRef, useState } from "react";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { formSnapshot, type FormEntry } from "@/lib/form-snapshot";

/** Reads what the user entered. Search boxes inside pickers are not entries. */
function readForm(node: HTMLElement) {
  const controls = node.querySelectorAll<HTMLElement>(
    'input:not([type="search"]):not([type="file"]), select, textarea, [data-form-value], [aria-pressed], [role="switch"]',
  );
  return formSnapshot([...controls].map((control): FormEntry => {
    if (control instanceof HTMLInputElement && ["checkbox", "radio"].includes(control.type)) {
      return { kind: "choice", value: String(control.checked) };
    }
    if (
      control instanceof HTMLInputElement ||
      control instanceof HTMLSelectElement ||
      control instanceof HTMLTextAreaElement
    ) return { kind: "text", value: control.value };
    return {
      kind: "choice",
      value: control.dataset.formValue ?? control.getAttribute("aria-pressed") ?? control.getAttribute("aria-checked") ?? "",
    };
  }));
}

/**
 * Asks before closing a form that has unsaved entries.
 * The starting values are read at the first click or key press, so values that
 * load after the form opens do not count as edits.
 */
export function useDiscardGuard<T extends HTMLElement>(close: () => void) {
  const formRef = useRef<T>(null);
  const start = useRef<{ node: T; value: string } | null>(null);
  const [asking, setAsking] = useState(false);

  const rememberStart = () => {
    const node = formRef.current;
    if (node && start.current?.node !== node) start.current = { node, value: readForm(node) };
  };
  const requestClose = () => {
    const node = formRef.current;
    if (node && start.current?.node === node && start.current.value !== readForm(node)) setAsking(true);
    else close();
  };
  const discardDialog = (
    <ConfirmationDialog
      open={asking}
      title="Discard changes?"
      description="What you entered in this form has not been saved."
      cancelLabel="Keep editing"
      confirmLabel="Discard"
      destructive
      onCancel={() => setAsking(false)}
      onConfirm={() => {
        setAsking(false);
        close();
      }}
    />
  );

  return { formRef, rememberStart, requestClose, discardDialog };
}
