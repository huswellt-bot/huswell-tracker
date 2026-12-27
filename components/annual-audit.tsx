"use client";

import { ArrowLeft, Check, ClipboardCheck, RefreshCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import { amount, EmptyState, Modal, ModalCancel } from "@/components/finance-ui";
import { auditDateLabel, yearOptions, type AnnualAudit, type AnnualAuditOverview } from "@/lib/annual-audit";
import { friendlyMessage } from "@/lib/friendly-message";
import { createClient } from "@/lib/supabase/client";

export function YearFilter({ audits, viewed, onChange }: {
  audits: AnnualAudit[];
  viewed: AnnualAudit | null;
  onChange: (audit: AnnualAudit | null) => void;
}) {
  if (!audits.length) return null;
  return (
    <label className="flex items-center gap-1.5 pl-2 text-[12px] font-medium text-[var(--color-text-secondary)]">
      <span className="max-sm:sr-only">Year</span>
      <select
        className="input min-h-8 py-1"
        value={viewed?.id ?? ""}
        onChange={(event) => onChange(audits.find((audit) => audit.id === event.target.value) ?? null)}
      >
        {yearOptions(audits).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

export function ClosedYearNotice({ audit }: { audit: AnnualAudit }) {
  return (
    <p role="status" className="mb-3 rounded-lg border border-[var(--color-warning-border)] bg-[var(--color-warning-subtle)] px-4 py-2.5 text-[12px] text-[var(--color-warning-text)]">
      <strong>{audit.audit_year} · View Only.</strong>{" "}
      {audit.is_first ? "Figures not verified. " : ""}
      Closed by {audit.confirmed_by_name} on {auditDateLabel(audit.confirmed_at)}.
    </p>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-[var(--color-text-secondary)]">{label}</dt>
      <dd className="font-semibold tabular-nums text-[var(--color-text-primary)]">{value}</dd>
    </div>
  );
}

/** Only the General Manager sees this. The database refuses everyone else. */
export function AnnualAuditButton({ organizationId, onCompleted }: {
  organizationId: string;
  onCompleted: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [overview, setOverview] = useState<AnnualAuditOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [year, setYear] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setError(null);
    setOverview(null);
    const { data, error: loadError } = await createClient().rpc("get_annual_audit_overview", { p_organization_id: organizationId });
    if (loadError) setError(friendlyMessage(loadError.message));
    else setOverview(data as AnnualAuditOverview);
  };
  const start = () => {
    setConfirming(false);
    setYear("");
    setOpen(true);
    void load();
  };
  const close = () => {
    if (!saving) setOpen(false);
  };
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!overview || saving || year.trim() !== String(overview.next_year)) return;
    setSaving(true);
    setError(null);
    const { error: runError } = await createClient().rpc("run_annual_audit", {
      p_organization_id: organizationId,
      p_confirm_year: overview.next_year,
    });
    setSaving(false);
    if (runError) {
      setError(friendlyMessage(runError.message));
      return;
    }
    setOpen(false);
    onCompleted(`The ${overview.audit_year} Annual Audit was completed. ${overview.next_year} is now open.`);
  };

  const total = overview ? Object.values(overview.balances).reduce((sum, value) => sum + Number(value), 0) : 0;
  const mustSettle = Boolean(overview && !overview.is_first && overview.pending.length);
  const errorText = error ? <p role="alert" className="text-[12px] text-[var(--color-danger-text)]">{error}</p> : null;

  return (
    <>
      <button type="button" className="button-secondary inline-flex min-h-8 items-center gap-2 whitespace-nowrap" onClick={start}>
        <ClipboardCheck size={14} className="max-sm:hidden" aria-hidden="true" /> Annual Audit
      </button>
      {open ? (
        <Modal
          title={overview ? `${confirming ? "Confirm " : ""}Annual Audit for ${overview.audit_year}` : "Annual Audit"}
          detail={confirming ? undefined : "Check the year before you close it. Nothing changes until you confirm."}
          close={close}
        >
          {!overview ? (
            error
              ? <div className="space-y-3">{errorText}<button type="button" className="button-secondary inline-flex items-center gap-2" onClick={() => void load()}><RefreshCw size={14} aria-hidden="true" /> Try again</button></div>
              : <EmptyState>Loading the year...</EmptyState>
          ) : confirming ? (
            <form onSubmit={(event) => void confirm(event)} className="space-y-4 text-[13px] leading-5 text-[var(--color-text-primary)]">
              <p>
                This will finalize all Finance and Production records for {overview.audit_year} and begin {overview.next_year} with zero balances.
                The {overview.audit_year} records will remain available for viewing only. This action cannot be undone.
              </p>
              <label className="block text-[12px] font-medium">
                Enter {overview.next_year} to confirm
                <input className="input mt-1 w-full max-w-[160px]" inputMode="numeric" autoComplete="off" autoFocus maxLength={4} value={year} onChange={(event) => setYear(event.target.value)} />
              </label>
              {errorText}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="button-secondary inline-flex items-center gap-2" disabled={saving} onClick={() => { setConfirming(false); setYear(""); setError(null); }}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
                <button type="submit" className="button-primary inline-flex items-center gap-2" disabled={saving || year.trim() !== String(overview.next_year)}>
                  <Check size={14} aria-hidden="true" /> {saving ? "Closing the year..." : "Confirm Annual Audit"}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4 text-[12px]">
              <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
                <section>
                  <h3 className="text-[12px] font-semibold text-[var(--color-text-primary)]">Balances on record</h3>
                  <dl className="mt-1 divide-y divide-[var(--color-border)]">
                    <Fact label="Capital" value={amount(overview.balances.capital)} />
                    <Fact label="Working" value={amount(overview.balances.working)} />
                    <Fact label="Daily" value={amount(overview.balances.daily)} />
                    <Fact label="Projects" value={amount(overview.balances.projects)} />
                    <Fact label="Total" value={amount(total)} />
                  </dl>
                </section>
                <section>
                  <h3 className="text-[12px] font-semibold text-[var(--color-text-primary)]">Projects</h3>
                  <dl className="mt-1 divide-y divide-[var(--color-border)]">
                    <Fact label="Unfinished in Production" value={String(overview.unfinished_projects)} />
                    <Fact label="Never added to Production" value={String(overview.unused_jobs)} />
                    <Fact label="Unpaid commission shares" value={String(overview.unpaid_commissions)} />
                    {overview.is_first ? null : <Fact label={`Continue in ${overview.next_year}`} value={String(overview.carried_projects)} />}
                  </dl>
                </section>
              </div>
              {overview.pending.length ? (
                <section>
                  <h3 className="text-[12px] font-semibold text-[var(--color-text-primary)]">{mustSettle ? "Settle these first" : "Pending items"}</h3>
                  <dl className="mt-1 divide-y divide-[var(--color-border)]">
                    {overview.pending.map((item) => <Fact key={item.label} label={item.label} value={String(item.count)} />)}
                  </dl>
                </section>
              ) : null}
              <p className="leading-5 text-[var(--color-text-secondary)]">
                {overview.is_first
                  ? `Everything above moves to ${overview.audit_year}. Pending items will not be approved or paid, and unfinished projects will be marked completed. Leads and quotations do not change.`
                  : `Unfinished projects and projects with unpaid money continue in ${overview.next_year}. Everything else moves to ${overview.audit_year}. Leads and quotations do not change.`}
              </p>
              {overview.available ? null : <p role="status" className="text-[var(--color-warning-text)]">The {overview.audit_year} Annual Audit opens on {auditDateLabel(overview.opens_on + "T00:00:00+08:00")}.</p>}
              {errorText}
              <div className="flex flex-wrap justify-end gap-2">
                <ModalCancel />
                <button type="button" className="button-primary inline-flex items-center gap-2" disabled={!overview.available || mustSettle} onClick={() => setConfirming(true)}><ClipboardCheck size={14} aria-hidden="true" /> Continue</button>
              </div>
            </div>
          )}
        </Modal>
      ) : null}
    </>
  );
}
