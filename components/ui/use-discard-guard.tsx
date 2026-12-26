"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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

type FormStart = { node: HTMLElement; value: string } | null;
const isChanged = (node: HTMLElement | null, start: FormStart) =>
  Boolean(node && start?.node === node && start.value !== readForm(node));

type OpenForm = { hasUnsavedEntries: () => boolean; askToDiscard: (then: () => void) => void };
const openForms = new Set<OpenForm>();

/** The open form with unsaved entries, if any. Used before leaving the page. */
export const findUnsavedForm = () => [...openForms].find((form) => form.hasUnsavedEntries());

/**
 * Asks before closing a form that has unsaved entries.
 * The starting values are read at the first click or key press, so values that
 * load after the form opens do not count as edits.
 * A form that is a page of its own passes `ownPage`: when the user is already
 * going to another page, that move closes the form.
 */
export function useDiscardGuard<T extends HTMLElement>(close: () => void, ownPage = false) {
  const formRef = useRef<T>(null);
  const start = useRef<{ node: T; value: string } | null>(null);
  const afterDiscard = useRef<(() => void) | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    const form: OpenForm = {
      hasUnsavedEntries: () => isChanged(formRef.current, start.current),
      askToDiscard: (then) => {
        afterDiscard.current = then;
        setAsking(true);
      },
    };
    openForms.add(form);
    return () => {
      openForms.delete(form);
    };
  }, []);

  const rememberStart = () => {
    const node = formRef.current;
    if (node && start.current?.node !== node) start.current = { node, value: readForm(node) };
  };
  /** The entries were saved or dropped, so leaving no longer asks. */
  const forgetEntries = useCallback(() => {
    start.current = null;
  }, []);
  const requestClose = () => {
    if (isChanged(formRef.current, start.current)) setAsking(true);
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
      onCancel={() => {
        afterDiscard.current = null;
        setAsking(false);
      }}
      onConfirm={() => {
        setAsking(false);
        forgetEntries();
        const leave = afterDiscard.current;
        afterDiscard.current = null;
        if (!leave || !ownPage) close();
        leave?.();
      }}
    />
  );

  return { formRef, rememberStart, requestClose, forgetEntries, discardDialog };
}
