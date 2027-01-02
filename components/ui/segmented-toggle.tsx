import { Percent, PhilippinePeso } from "lucide-react";
import type { ReactNode } from "react";

/** Percent or peso amount, for a markup or discount. */
export const markupBasisOptions = [
  { value: "percentage", label: <Percent size={13} />, ariaLabel: "Percent" },
  { value: "fixed_amount", label: <PhilippinePeso size={13} />, ariaLabel: "Amount" },
] as const;

export function SegmentedToggle({
  ariaLabel,
  value,
  options,
  onChange,
  size = "default",
  className = "",
  disabled = false,
}: {
  ariaLabel: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: ReactNode; ariaLabel?: string }>;
  onChange: (value: string) => void;
  size?: "compact" | "default";
  className?: string;
  disabled?: boolean;
}) {
  const sizing = size === "compact"
    ? "min-h-6 px-2.5 text-[10px] font-semibold"
    : "min-h-8 px-3 text-[12px] font-medium";

  return (
    <div
      aria-label={ariaLabel}
      role="group"
      className={`inline-flex min-w-0 items-center justify-center overflow-hidden whitespace-nowrap rounded-md border border-[var(--color-border)] bg-white ${className}`}
    >
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-label={option.ariaLabel}
            title={option.ariaLabel}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={`inline-flex min-w-0 flex-1 items-center justify-center ${sizing} transition-colors ${selected ? "bg-[var(--color-accent)] text-[var(--color-on-accent)]" : "bg-white text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)]"} focus-visible:relative focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
