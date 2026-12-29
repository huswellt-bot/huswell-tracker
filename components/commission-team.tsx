"use client";

import { commissionShares, percentText, type CommissionPlan } from "@/lib/commission-team";
import { commissionRoleLabel } from "@/lib/finance-ledger";

type Officer = { value: string; label: string };

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });

/** The officers who share the team percentage. Each of them can do the costing. */
export function CommissionTeamPicker({ officers, value, onChange, lockedIds = [], disabled = false, emptyLabel, className = "" }: {
  /** Everyone who can join, without the Sales Origin. */
  officers: Officer[];
  value: string[];
  onChange: (value: string[]) => void;
  /** Always on the team, such as the officer who received a transferred lead. */
  lockedIds?: string[];
  disabled?: boolean;
  emptyLabel: string;
  className?: string;
}) {
  const shown = disabled ? officers.filter((officer) => value.includes(officer.value)) : officers;
  return (
    <fieldset disabled={disabled} className={"min-w-0 border-0 p-0 " + className}>
      <legend className="text-[12px] font-medium text-[#202938]">Pricing team{!disabled && <><span aria-hidden="true" className="text-[#b42318]"> *</span><span className="sr-only"> (required)</span></>}</legend>
      {shown.length ? (
        <div className="mt-1 grid gap-x-4 rounded-lg border border-[#d9e0e9] bg-white px-3 py-1 sm:grid-cols-2">
          {shown.map((officer) => {
            const locked = lockedIds.includes(officer.value);
            return (
              <label key={officer.value} className={"flex min-h-9 items-center gap-2 text-[12px] text-[#202938] " + (locked || disabled ? "" : "cursor-pointer")}>
                {!disabled && (
                  <input
                    type="checkbox"
                    checked={locked || value.includes(officer.value)}
                    disabled={locked}
                    onChange={(event) => onChange(event.target.checked
                      ? [...value, officer.value]
                      : value.filter((id) => id !== officer.value))}
                    className="size-4 shrink-0 accent-[#1769e8]"
                  />
                )}
                <span className="min-w-0 break-words">{officer.label}{locked && !disabled && <span className="text-[#687386]"> (received the lead)</span>}</span>
              </label>
            );
          })}
        </div>
      ) : <p className="mt-1 text-[12px] text-[#687386]">{disabled ? "No one chosen yet." : emptyLabel}</p>}
      {!disabled && <span className="mt-1 block text-[10px] text-[#8b92a1]">Everyone ticked can do the costing. The first to edit it reserves it, and the others can view it.</span>}
    </fieldset>
  );
}

/** What the General Manager keeps after costs and commission. */
export function CommissionBreakdown({ plan, sellingPrice, directCost, commission, selfHandled, originId, mainId, memberIds, nameOf }: {
  plan: CommissionPlan;
  sellingPrice: number;
  directCost: number;
  /** The Commission markup of every product, added up. */
  commission: number;
  selfHandled: boolean;
  originId: string;
  mainId: string;
  memberIds: string[];
  nameOf: (userId: string) => string;
}) {
  const shares = commissionShares({ plan, directCost, commission, selfHandled, originId, mainId, memberIds });
  const grossProfit = sellingPrice - directCost;
  const line = (label: string, amount: number, className = "") => (
    <div className={"flex items-baseline justify-between gap-4 " + className}>
      <dt className="min-w-0">{label}</dt>
      <dd className="shrink-0 tabular-nums">{peso.format(amount)}</dd>
    </div>
  );
  return (
    <section aria-labelledby="commission-breakdown-title" className="rounded-xl border border-[#e1e6ee] bg-[#fafbfc] p-4">
      <h3 id="commission-breakdown-title" className="text-[14px] font-semibold">Profit and commission</h3>
      <p className="mt-1 text-[12px] text-[#687386]">Only the General Manager sees this. It follows the costing and markups below.</p>
      <dl className="mt-3 max-w-xl space-y-2 text-[13px] text-[#202938]">
        {line("Selling price before VAT", sellingPrice)}
        {line("Direct cost", directCost)}
        {line("Gross profit", grossProfit, "border-t border-[#edf0f5] pt-2 font-semibold")}
        {shares.map((share) => (
          <div key={share.role + share.userId} className="flex items-baseline justify-between gap-4 text-[#4b5565]">
            <dt className="min-w-0 break-words">{share.userId ? nameOf(share.userId) : "Not chosen yet"}<span className="block text-[11px] text-[#687386]">{commissionRoleLabel(share.role)}, {percentText(share.rate)}</span></dt>
            <dd className="shrink-0 tabular-nums">{peso.format(share.amount)}</dd>
          </div>
        ))}
        {line("Total commission", commission, "border-t border-[#edf0f5] pt-2 font-semibold")}
        {line("Remaining gross profit", grossProfit - commission, "font-semibold " + (grossProfit - commission < 0 ? "text-[#b42318]" : "text-[#176b40]"))}
      </dl>
    </section>
  );
}
