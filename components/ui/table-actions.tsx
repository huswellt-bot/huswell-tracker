"use client";

import { LoaderCircle } from "lucide-react";
import { Children, Fragment, isValidElement, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { FixedIconTooltip } from "@/components/fixed-icon-tooltip";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { actionRank, actionTone } from "@/lib/action-tone";
import type { ActionTone } from "@/lib/action-tone";

type ActionIconProps = {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  tone?: ActionTone;
  confirm?: boolean;
  confirmationDescription?: string;
  className?: string;
};

const toneClasses: Record<ActionTone, string> = {
  primary: "table-action",
  blue: "table-action table-action--info",
  green: "table-action table-action--success",
  amber: "table-action table-action--warning",
  red: "table-action table-action--danger",
};

/** Reads as a sentence: "Edit record" asks about "this record". */
export const confirmationFor = (label: string, description?: string) => {
  if (description) return description;
  const phrase = `${label.charAt(0).toLowerCase()}${label.slice(1)}`.replace(/ & /g, " and ");
  const sentence = /^\S+$/.test(phrase)
    ? `${phrase} this`
    : phrase.replace(/^(edit|delete|remove|approve|reject|cancel|archive|restore|submit|save|update|return|verify|unsubmit) (?!and |this |the |to |for |a |an |your |all |selected )/i, "$1 this ");
  return `Are you sure you want to ${sentence}?`;
};

export function ActionIcon({
  label,
  children,
  onClick,
  disabled = false,
  loading = false,
  tone = "primary",
  confirm = true,
  confirmationDescription,
  className = "",
}: ActionIconProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  return (
    <>
      <FixedIconTooltip label={label} full>
        <button
          type="button"
          onClick={() => (confirm ? setConfirmOpen(true) : onClick())}
          disabled={disabled || loading}
          aria-busy={loading || undefined}
          aria-label={label}
          className={`disabled:cursor-not-allowed disabled:opacity-50 ${toneClasses[actionTone(label) ?? tone]} ${className}`}
        >
          {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : children}
        </button>
      </FixedIconTooltip>
      {confirm && (
        <ConfirmationDialog
          open={confirmOpen}
          description={confirmationFor(label, confirmationDescription)}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => {
            setConfirmOpen(false);
            onClick();
          }}
        />
      )}
    </>
  );
}

const VISIBLE = 3;

/**
 * The buttons of one table row. Up to three show as icons and the rest sit
 * under "⋯"; phones have no hover, so there the menu names every action.
 * Anything that is not an ActionIcon (a note, a status) is shown as it is.
 */
export function TableActions({ children, heading = "Actions" }: { children: ReactNode; heading?: string }) {
  const [pending, setPending] = useState<ActionIconProps | null>(null);
  const actions: ReactElement<ActionIconProps>[] = [];
  const others: ReactNode[] = [];
  const collect = (node: ReactNode) => {
    Children.forEach(node, (child) => {
      if (isValidElement<{ children?: ReactNode }>(child) && (child.type === Fragment || child.type === "div")) {
        collect(child.props.children);
      } else if (isValidElement<ActionIconProps>(child) && child.type === ActionIcon) {
        actions.push({ ...child, key: child.key ?? `action-${actions.length}` });
      } else if (child !== null && typeof child !== "boolean" && child !== "") {
        others.push(isValidElement(child) ? { ...child, key: child.key ?? `other-${others.length}` } : child);
      }
    });
  };
  collect(children);
  actions.sort((a, b) => actionRank(a.props.label) - actionRank(b.props.label));

  const menu = (list: ReactElement<ActionIconProps>[], label: string) => (
    <RowActionsMenu
      heading={heading}
      label={label}
      actions={list.map(({ props }) => ({
        label: props.label,
        icon: props.children,
        danger: (actionTone(props.label) ?? props.tone) === "red",
        disabled: props.disabled || props.loading,
        onSelect: () => (props.confirm === false ? props.onClick() : setPending(props)),
      }))}
    />
  );
  const collapses = actions.length > 1;

  return (
    <div className="flex items-center justify-center gap-1">
      {others}
      <span className={collapses ? "hidden sm:contents" : "contents"}>
        {actions.slice(0, VISIBLE)}
        {actions.length > VISIBLE && menu(actions.slice(VISIBLE), "More actions")}
      </span>
      {collapses && <span className="sm:hidden">{menu(actions, "Actions")}</span>}
      {!actions.length && !others.length && "—"}
      <ConfirmationDialog
        open={Boolean(pending)}
        description={pending ? confirmationFor(pending.label, pending.confirmationDescription) : ""}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const action = pending;
          setPending(null);
          action?.onClick();
        }}
      />
    </div>
  );
}
