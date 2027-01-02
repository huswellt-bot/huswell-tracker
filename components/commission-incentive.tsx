"use client";

import { Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { FinanceStatus } from "@/components/finance-table";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { NumberInput } from "@/components/ui/number-input";
import { RequiredMark } from "@/components/ui/required-mark";
import { useDiscardGuard } from "@/components/ui/use-discard-guard";
import { canSetIncentive, commissionParts, commissionRoleLabel } from "@/lib/finance-ledger";
import { friendlyMessage } from "@/lib/friendly-message";
import { createClient } from "@/lib/supabase/client";

type Row = Record<string, unknown>;

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const NOTE_LIMIT = 500;

function Line({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "border-t border-[var(--color-border)] pt-1.5 font-semibold" : ""}`}>
      <dt className={strong ? "" : "text-[var(--color-text-secondary)]"}>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

/** One officer's commission on one project, with the incentive and note from the GM. */
export function CommissionShare({ share, name, status, editable, onSaved }: {
  share: Row;
  name: string;
  status: { status: string; label: string };
  editable: boolean;
  onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { commission, incentive, total } = commissionParts(share);
  const note = String(share.incentive_note ?? "");
  const origin = String(share.sales_origin_name ?? "");
  const canEdit = editable && canSetIncentive(share);

  const save = async (amount: number, text: string, expectedAmount: number) => {
    setSaving(true);
    setError("");
    try {
      const { error: failed } = await createClient().rpc("set_commission_incentive", {
        p_allocation_id: share.id,
        p_amount: amount,
        p_note: text,
        p_expected_amount: expectedAmount,
      });
      if (failed) throw failed;
      await onSaved();
      return true;
    } catch (caught) {
      setError(friendlyMessage((caught as { message?: string })?.message || "The incentive could not be saved. Please try again."));
      // It may have been changed or paid by someone else, so the window shows the latest.
      await onSaved().catch(() => {});
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="py-3 text-[12px] text-[var(--color-text-primary)]">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{name}</p>
          <p className="text-[11px] text-[var(--color-text-secondary)]">{commissionRoleLabel(share.allocation_role)}{origin ? ` · Sales Origin: ${origin}` : ""}</p>
        </div>
        <FinanceStatus {...status} />
      </div>
      <dl className="space-y-1.5">
        <Line label="Commission" value={peso.format(commission)} />
        {incentive > 0 && !editing && <>
          <Line label="Performance incentive" value={peso.format(incentive)} />
          <Line label="Total" value={peso.format(total)} strong />
        </>}
      </dl>
      {note && !editing && (
        <div className="mt-2 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-2">
          <p className="text-[11px] text-[var(--color-text-secondary)]">Note from the General Manager</p>
          <p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[11px] font-medium text-[var(--color-danger-text)]">{error}</p>}
      {canEdit && !editing && (
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          {incentive > 0 && <Button type="button" variant="outline" disabled={saving} onClick={() => setRemoving(true)}><Trash2 aria-hidden="true" />Remove</Button>}
          <Button type="button" variant="outline" disabled={saving} onClick={() => { setError(""); setEditing(true); }}>
            {incentive > 0 ? <><Pencil aria-hidden="true" />Edit incentive</> : <><Plus aria-hidden="true" />Add incentive</>}
          </Button>
        </div>
      )}
      {editable && !canEdit && ["pending_approval", "needs_correction"].includes(String(share.payout_state)) && (
        <p className="mt-2 text-[11px] text-[var(--color-text-secondary)]">The incentive is locked while a payout is in progress.</p>
      )}
      {editing && (
        <IncentiveForm
          name={name}
          commission={commission}
          incentive={incentive}
          note={note}
          total={total}
          saving={saving}
          onSave={save}
          onClose={() => { setError(""); setEditing(false); }}
        />
      )}
      <ConfirmationDialog
        open={removing}
        title="Remove this incentive?"
        description={`${name} will receive only the commission of ${peso.format(commission)} for this project.`}
        confirmLabel="Remove"
        destructive
        onCancel={() => setRemoving(false)}
        onConfirm={() => { setRemoving(false); void save(0, "", total); }}
      />
    </li>
  );
}

function IncentiveForm({ name, commission, incentive, note, total, saving, onSave, onClose }: {
  name: string;
  commission: number;
  incentive: number;
  note: string;
  total: number;
  saving: boolean;
  onSave: (amount: number, note: string, expectedAmount: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState(incentive > 0 ? String(incentive) : "");
  const [text, setText] = useState(note);
  // The amount this form was opened with. Saving is refused if someone changed it since.
  const [expectedAmount] = useState(total);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState("");
  const { formRef, rememberStart, requestClose, forgetEntries, discardDialog } = useDiscardGuard<HTMLFormElement>(onClose);
  const value = Math.round((Number(amount) || 0) * 100) / 100;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!(value > 0)) return setProblem("Enter an incentive amount of 0.01 or more.");
    if (!text.trim()) return setProblem("Add a note for the performance incentive.");
    setProblem("");
    setConfirming(true);
  };

  return (
    <>
      <form ref={formRef} onSubmit={submit} onFocusCapture={rememberStart} noValidate className="mt-2 space-y-3">
        <label className="block text-[11px] font-medium">
          Performance incentive<RequiredMark />
          <NumberInput autoFocus required min="0.01" step="0.01" zeroWhenEmpty={false} deferCommitMs={0} value={amount} onChange={setAmount} disabled={saving} placeholder="0.00" className="input mt-1 w-full" />
        </label>
        <label className="block text-[11px] font-medium">
          Note to {name}<RequiredMark />
          <textarea required rows={3} maxLength={NOTE_LIMIT} value={text} onChange={(event) => setText(event.target.value)} disabled={saving} placeholder="Why is this incentive given?" className="input mt-1 h-auto w-full py-2" />
        </label>
        <dl className="text-[12px]"><Line label="New total" value={peso.format(commission + value)} strong /></dl>
        {problem && <p role="alert" className="text-[11px] font-medium text-[var(--color-danger-text)]">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={requestClose}><X aria-hidden="true" />Cancel</Button>
          <Button type="submit" disabled={saving}><Save aria-hidden="true" />{saving ? "Saving..." : "Save incentive"}</Button>
        </div>
      </form>
      <ConfirmationDialog
        open={confirming}
        title="Save this incentive?"
        description={`${name} will receive ${peso.format(commission + value)}: ${peso.format(commission)} commission and ${peso.format(value)} performance incentive. They can read your note.`}
        confirmLabel="Save incentive"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void onSave(value, text.trim(), expectedAmount).then((saved) => {
            if (!saved) return;
            forgetEntries();
            onClose();
          });
        }}
      />
      {discardDialog}
    </>
  );
}
