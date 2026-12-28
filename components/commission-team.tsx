"use client";

import { commissionShares, percentText, type CommissionPlan } from "@/lib/commission-team";
import { commissionRoleLabel } from "@/lib/finance-ledger";

type Officer = { value: string; label: string };

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });

/** The officers who share the team percentage with the main pricing officer. */
export function CommissionTeamPicker({ officers, value, onChange, disabled = false, emptyLabel, className = "" }: {
  /** Everyone who can join, without the Sales Origin and the main officer. */
  officers: Officer[];
  value: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  emptyLabel: string;
  className?: string;
}) {
  const shown = disabled ? officers.filter((officer) => value.includes(officer.value)) : officers;
  return (
    <fieldset disabled={disabled} className={"min-w-0 border-0 p-0 " + className}>
      <legend className="text-[12px] font-medium text-[#202938]">Other pricing team members{disabled ? "" : " (optional)"}</legend>
      {shown.length ? (
        <div className="mt-1 grid gap-x-4 rounded-lg border border-[#d9e0e9] bg-white px-3 py-1 sm:grid-cols-2">
          {shown.map((officer) => (
            <label key={officer.value} className="flex min-h-9 cursor-pointer items-center gap-2 text-[12px] text-[#202938]">
              {!disabled && (
                <input
                  type="checkbox"
                  checked={value.includes(officer.value)}
                  onChange={(event) => onChange(event.target.checked
                    ? [...value, officer.value]
                    : value.filter((id) => id !== officer.value))}
                  className="size-4 shrink-0 accent-[#1769e8]"
                />
              )}
              <span className="min-w-0 break-words">{officer.label}</span>
            </label>
          ))}
        </div>
      ) : <p className="mt-1 text-[12px] text-[#687386]">{disabled ? "None. The main pricing officer works alone." : emptyLabel}</p>}
      {!disabled && <span className="mt-1 block text-[10px] text-[#8b92a1]">Team members can view the quotation and costing. Only the main pricing officer enters the prices.</span>}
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
