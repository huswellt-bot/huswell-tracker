"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { RowActionsMenu, type RowAction } from "@/components/ui/row-actions-menu";

export const HEADER_ACTIONS_ID = "workspace-header-actions";

const subscribe = () => () => {};

/** Places a page's buttons in the top bar, where they share the row with everything else. */
export function HeaderActionsPortal({ children }: { children: ReactNode }) {
  const slot = useSyncExternalStore(
    subscribe,
    () => document.getElementById(HEADER_ACTIONS_ID),
    () => null,
  );
  return slot ? createPortal(children, slot) : null;
}

/** The main button always shows. The others move into a menu on small screens. */
export function HeaderActions({ more, renderAction, children }: {
  more: RowAction[];
  renderAction: (action: RowAction) => ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      {more.length > 0 && <div className="hidden items-center gap-2 lg:flex">{more.map(renderAction)}</div>}
      {children}
      {more.length > 0 && (
        <div className="lg:hidden">
          <RowActionsMenu heading="More actions" label="More page actions" actions={more} />
        </div>
      )}
    </>
  );
}
