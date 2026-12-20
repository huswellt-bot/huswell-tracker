"use client";

import { Menu } from "@base-ui/react/menu";
import { MoreHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { isValidElement } from "react";
import type { ReactNode } from "react";

export type RowAction = {
  label: string;
  /** A Lucide icon, or the icon element already used on the button. */
  icon: LucideIcon | ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
};

function MenuIcon({ icon }: { icon: RowAction["icon"] }) {
  if (isValidElement(icon) || typeof icon === "string") return icon;
  const Icon = icon as LucideIcon;
  return <Icon size={15} />;
}

/** The "⋯" button holding the less-used actions of a table row. */
export function RowActionsMenu({
  heading,
  label,
  actions,
}: {
  heading: string;
  label: string;
  actions: RowAction[];
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger className="table-action table-action--more" aria-label={label} title="More">
        <MoreHorizontal size={15} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-[95]">
          <Menu.Popup className="min-w-44 max-w-64 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] p-1 text-left shadow-lg outline-none">
            <Menu.Group>
              <Menu.GroupLabel className="px-2 py-1 text-[11px] text-[var(--color-text-secondary)]">
                {heading}
              </Menu.GroupLabel>
              {actions.map(({ label, icon, onSelect, danger, disabled, disabledReason }, index) => (
                <Menu.Item
                  key={`${label}-${index}`}
                  disabled={disabled}
                  onClick={onSelect}
                  className={`flex cursor-pointer items-start gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-[13px] text-[var(--color-text-secondary)] outline-none data-[disabled]:cursor-not-allowed ${danger ? "data-[highlighted]:bg-[var(--color-danger-subtle)] data-[highlighted]:text-[var(--color-danger-text)]" : "data-[highlighted]:bg-[var(--color-surface-subtle)] data-[highlighted]:text-[var(--color-text-primary)]"}`}
                >
                  <span className={`mt-0.5 shrink-0 ${disabled ? "opacity-50" : ""}`} aria-hidden="true">
                    <MenuIcon icon={icon} />
                  </span>
                  <span>
                    <span className={disabled ? "opacity-50" : ""}>{label}</span>
                    {disabled && disabledReason && (
                      <span className="block text-[11px]">{disabledReason}</span>
                    )}
                  </span>
                </Menu.Item>
              ))}
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
