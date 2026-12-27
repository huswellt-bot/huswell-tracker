"use client";

import { ChevronLeft } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** How a workspace page opens and closes the records inside it. */
export type RecordNavigation = {
  recordPath: string | null;
  openRecord: (path: string) => void;
  closeRecord: (path: string) => void;
};

/** A page inside the workspace that shows one record: a Back button, then its content. */
export function RecordPage({ backLabel, onBack, children }: { backLabel: string; onBack: () => void; children: ReactNode }) {
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The button that opened this page is hidden or gone, so keep the keyboard here.
    if (!document.activeElement?.getClientRects().length || document.activeElement === document.body) {
      pageRef.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    <div ref={pageRef} tabIndex={-1} className="outline-none">
      <div className="mb-3 flex min-w-0">
        <Button type="button" variant="secondary" onClick={onBack}>
          <ChevronLeft size={15} aria-hidden="true" />
          <span className="max-w-[60vw] truncate sm:max-w-md">Back to {backLabel}</span>
        </Button>
      </div>
      <div className="overflow-clip has-[[aria-haspopup=listbox][aria-expanded=true]]:overflow-visible rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]">
        {children}
      </div>
    </div>
  );
}
