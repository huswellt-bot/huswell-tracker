"use client";

import { CalendarDays, Eraser, MessageSquareText, Pencil, Plus, RotateCcw, Save, Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FinanceStatus, FinanceTable, FinanceTotals } from "@/components/finance-table";
import { Button } from "@/components/ui/button";
import { ClientCompanyNames } from "@/components/ui/client-company-names";
import { HeaderActionsPortal } from "@/components/ui/header-actions";
import { LeadContactStatus } from "@/components/ui/lead-contact-status";
import { LoadingState } from "@/components/ui/loading-state";
import { RequiredMark } from "@/components/ui/required-mark";
import { LongText } from "@/components/ui/long-text";
import { ActionIcon } from "@/components/ui/table-actions";
import { useDiscardGuard } from "@/components/ui/use-discard-guard";
import { commissionParts } from "@/lib/finance-ledger";
import { friendlyMessage } from "@/lib/friendly-message";
import { loadAllRows } from "@/lib/load-all-rows";
import {
  attributionStatus,
  attributionTotals,
  monthOf,
  NOT_YET_RELEASED,
  projectStage,
  releasedLabel,
  type CommissionAttribution,
} from "@/lib/sales-agent";
import { createClient } from "@/lib/supabase/client";
import { useCommissionAttributions } from "@/lib/use-attributions";

type Project = { id: string; quotation_no: string; project_name: string | null; created_at: string; stage: string };
type Lead = {
  id: string;
  lead_no: string;
  contact_name: string | null;
  client_name: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  contact_method: string | null;
  date_contacted: string | null;
  evaluation_number: number | null;
  lead_remark: string | null;
  date_recorded: string;
  created_at: string;
  projects: Project[];
};
type Notice = (message: string) => void;
type PageProps = { organizationId: string; notice: Notice };

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
const day = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" })
        .format(new Date(value.length === 10 ? `${value}T00:00:00+08:00` : value))
    : "—";
const DONE_DEAL = 7;

/** The rows, read again when the user comes back to the tab. */
function useAgentLeads(organizationId: string) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const reload = useCallback(async () => {
    const current = ++request.current;
    const result = await loadAllRows((from, to) =>
      createClient().rpc("list_agent_leads", { p_organization_id: organizationId })
        .order("created_at", { ascending: false }).order("id").range(from, to),
    ).catch((reason: unknown) => ({ data: null, error: { message: reason instanceof Error ? reason.message : "Request failed" } }));
    if (current !== request.current) return;
    setError(result.error ? friendlyMessage(result.error.message) : null);
    if (result.data) setLeads(result.data as unknown as Lead[]);
  }, [organizationId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void reload(), 0);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      request.current += 1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [reload]);
  return { leads, error, reload };
}

function PagePanel({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]">
      <header className="p-3 sm:p-4">
        <h2 className="text-[14px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
        <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{detail}</p>
      </header>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => (
  <p className="border-t border-[var(--color-border)] px-4 py-8 text-center text-[12px] text-[var(--color-text-secondary)]">{children}</p>
);

function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="border-t border-[var(--color-border)] px-4 py-8 text-center">
      <p role="alert" className="text-[13px] text-[var(--color-danger-text)]">{message}</p>
      <Button type="button" variant="outline" className="mt-3" onClick={retry}><RotateCcw aria-hidden="true" />Try again</Button>
    </div>
  );
}

function SearchField({ value, onChange, placeholder }: {
  value: string; onChange: (value: string) => void; placeholder: string;
}) {
  return (
    <span className="relative block min-w-0 flex-1 sm:min-w-56">
      <Search className="search-icon pointer-events-none absolute left-3 text-[var(--color-text-tertiary)]" size={15} aria-hidden="true" />
      <input type="search" aria-label="Search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} className="input search-input mt-0 w-full" />
    </span>
  );
}

const matches = (query: string, values: unknown[]) =>
  values.some((value) => String(value ?? "").toLowerCase().includes(query.trim().toLowerCase()));

/** Which field a duplicate warning belongs to. */
const duplicateField = (hint: string | undefined) => {
  const match = hint?.match(/^duplicate_lead:(\w+)$/)?.[1];
  return match && (match === "email" || match === "phone" ? match : "contact_name");
};

const emptyForm = {
  contact_name: "", client_name: "", address: "", email: "", phone: "",
  date_contacted: "", contact_method: "", evaluation_number: "", lead_remark: "",
};
type FormKey = keyof typeof emptyForm;
const formOf = (lead: Lead | null) =>
  lead
    ? Object.fromEntries(Object.keys(emptyForm).map((key) => [key, String(lead[key as FormKey] ?? "")])) as typeof emptyForm
    : emptyForm;

function LeadDialog({ lead, organizationId, statuses, contactMethods, close, saved, notice }: {
  lead: Lead | null; organizationId: string; statuses: readonly string[]; contactMethods: readonly string[];
  close: () => void; saved: () => void; notice: Notice;
}) {
  const id = useId();
  const [values, setValues] = useState(() => formOf(lead));
  const [fieldError, setFieldError] = useState<{ key: string; message: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const { formRef, rememberStart, requestClose, forgetEntries, discardDialog } = useDiscardGuard<HTMLFormElement>(close);
  const title = lead ? "Edit lead" : "Add lead";
  const isDoneDeal = lead?.evaluation_number === DONE_DEAL;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    formRef.current?.querySelector<HTMLElement>("input")?.focus();
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.({ preventScroll: true });
    };
  }, [formRef]);

  // Runs after the fields are enabled again, so the field can take the focus.
  useEffect(() => {
    if (fieldError) formRef.current?.querySelector<HTMLElement>(`[name="${fieldError.key}"]`)?.focus();
  }, [fieldError, formRef]);

  const keepFocusInside = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape" && !saving) return requestClose();
    if (event.key !== "Tab") return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button, input, select, textarea")].filter((item) => !item.matches(":disabled"));
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setFieldError(null);
    const { error } = await createClient().rpc("save_agent_lead", {
      p_organization_id: organizationId, p_lead_id: lead?.id ?? null, p_values: values,
    });
    setSaving(false);
    if (error) {
      const key = duplicateField(error.hint);
      if (!key) return notice(error.message);
      setFieldError({ key, message: error.message });
      return;
    }
    forgetEntries();
    saved();
    notice(lead ? "Lead saved." : "Lead added.");
  };

  const field = (key: FormKey) => ({
    name: key,
    value: values[key],
    disabled: saving,
    onChange: (event: { target: { value: string } }) => {
      setFieldError(null);
      setValues((current) => ({ ...current, [key]: event.target.value }));
    },
    "aria-invalid": fieldError?.key === key || undefined,
    "aria-describedby": fieldError?.key === key ? `${id}-error` : undefined,
    className: "input mt-1",
  });
  const wrap = (key: FormKey, label: string, control: ReactNode, options: { required?: boolean; wide?: boolean } = {}) => (
    <label className={`block text-[12px] font-medium text-[var(--color-text-primary)] ${options.wide ? "sm:col-span-2" : ""}`}>
      {label}{options.required && <RequiredMark />}
      {control}
      {fieldError?.key === key && <span id={`${id}-error`} role="alert" className="mt-1 block text-[11px] font-normal text-[var(--color-danger-text)]">{fieldError.message}</span>}
    </label>
  );

  return (
    <>
      <div className="fixed inset-0 z-50 grid place-items-center bg-[var(--color-overlay)] p-4" role="presentation">
        <form
          ref={formRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={`${id}-title`}
          onPointerDownCapture={rememberStart}
          onKeyDownCapture={rememberStart}
          onClickCapture={rememberStart}
          onKeyDown={keepFocusInside}
          onSubmit={save}
          className="touch-fields max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
        >
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 id={`${id}-title`} className="text-[16px] font-semibold text-[var(--color-text-primary)]">{title}</h2>
            <button type="button" onClick={requestClose} disabled={saving} aria-label="Close" className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-50"><X size={18} aria-hidden="true" /></button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {wrap("contact_name", "Contact Person's Full Name", <input {...field("contact_name")} maxLength={200} required />, { required: true })}
            {wrap("client_name", "Company Name", <input {...field("client_name")} maxLength={200} />)}
            {wrap("address", "Company Address", <textarea {...field("address")} className="input mt-1 min-h-20 resize-y" maxLength={1000} required />, { required: true, wide: true })}
            {wrap("phone", "Contact Number", <input {...field("phone")} type="tel" maxLength={200} required />, { required: true })}
            {wrap("email", "Email", <input {...field("email")} type="email" maxLength={200} />)}
            {wrap("date_contacted", "Date Contacted", <input {...field("date_contacted")} type="date" />)}
            {wrap("contact_method", "Outbound Method", (
              <select {...field("contact_method")}>
                <option value="">Select</option>
                {contactMethods.map((method) => <option key={method} value={method}>{method}</option>)}
              </select>
            ))}
            {wrap("evaluation_number", "Lead Status", isDoneDeal
              ? <input className="input mt-1" value="Done Deal" disabled readOnly />
              : (
                <select {...field("evaluation_number")}>
                  <option value="">Select</option>
                  {statuses.map((status) => {
                    const [value, label] = status.split("|");
                    return <option key={value} value={value}>{label}</option>;
                  })}
                </select>
              ), { wide: true })}
            {wrap("lead_remark", "Remarks", <textarea {...field("lead_remark")} className="input mt-1 min-h-20 resize-y" maxLength={1000} />, { wide: true })}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={requestClose} disabled={saving}><X aria-hidden="true" />Cancel</Button>
            <Button type="submit" disabled={saving}><Save aria-hidden="true" />{saving ? "Saving..." : "Save lead"}</Button>
          </div>
        </form>
      </div>
      {discardDialog}
    </>
  );
}

function RemarkDialog({ lead, close }: { lead: Lead; close: () => void }) {
  const titleId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => opener?.focus?.({ preventScroll: true });
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[var(--color-overlay)] p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
          // Close is the only control, so the focus stays on it.
          if (event.key === "Tab") event.preventDefault();
        }}
        className="w-full max-w-lg min-w-0 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
      >
        <div className="border-b border-[var(--color-border)] pb-3">
          <h2 id={titleId} className="text-[16px] font-semibold text-[var(--color-text-primary)]">Lead remark</h2>
          <p className="mt-1 text-[12px] text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">{[lead.contact_name, lead.client_name].filter(Boolean).join(" · ")}</p>
        </div>
        <p className="mt-4 max-h-[50vh] overflow-y-auto whitespace-pre-wrap text-[13px] leading-5 text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{lead.lead_remark}</p>
        <div className="mt-5 flex justify-end">
          <Button ref={closeButton} type="button" variant="outline" onClick={close}><X aria-hidden="true" />Close</Button>
        </div>
      </section>
    </div>
  );
}

export function SalesAgentLeads({ organizationId, notice, statuses, contactMethods }: PageProps & {
  statuses: readonly string[]; contactMethods: readonly string[];
}) {
  const { leads, error, reload } = useAgentLeads(organizationId);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [month, setMonth] = useState("");
  const [editing, setEditing] = useState<Lead | "new" | null>(null);
  const [remarkLead, setRemarkLead] = useState<Lead | null>(null);
  const statusLabel = (value: number | null) =>
    value === DONE_DEAL ? "Done Deal" : statuses.find((item) => item.split("|")[0] === String(value))?.split("|")[1] ?? "—";
  const shown = (leads ?? []).filter((lead) =>
    (status === "all" || String(lead.evaluation_number) === status)
    && (!month || monthOf(lead.date_recorded) === month)
    && matches(query, [lead.lead_no, lead.contact_name, lead.client_name, lead.address, lead.email, lead.phone, lead.lead_remark]),
  );
  return (
    <>
      <HeaderActionsPortal>
        <Button type="button" onClick={() => setEditing("new")} disabled={!leads}><Plus aria-hidden="true" />Add lead</Button>
      </HeaderActionsPortal>
      <section className="-m-2 min-h-[calc(100vh-76px)] bg-[var(--color-surface)] sm:-m-3 sm:min-h-[calc(100vh-84px)] lg:-m-4">
        <h2 className="px-4 py-3 text-[15px] font-semibold text-[var(--color-text-primary)] sm:px-5">My Leads</h2>
        <p className="border-t border-[var(--color-border)] px-4 py-3 text-[12px] text-[var(--color-text-secondary)] sm:px-5">The leads you added.</p>
        {error && !leads ? <LoadError message={error} retry={() => void reload()} />
          : !leads ? <LoadingState variant="section" label="Loading leads..." />
          : !leads.length ? <Empty>You have no leads yet. Choose Add lead to start.</Empty>
          : (
            <>
              <div className="border-t border-[var(--color-border)] px-4 py-2.5 sm:px-5">
                <span className="inline-flex items-center gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-subtle)] px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-primary)]">
                  Total Leads
                  <b className="text-[15px]">{shown.length}</b>
                </span>
              </div>
              <div className="filter-bar touch-fields flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] px-4 py-2 sm:px-5">
                <SearchField value={query} onChange={setQuery} placeholder="Name, company, email or number" />
                <select aria-label="Filter lead status" value={status} onChange={(event) => setStatus(event.target.value)} className="lead-filter-select input mt-0 w-auto!">
                  <option value="all">All lead statuses</option>
                  {[...statuses, `${DONE_DEAL}|Done Deal`].map((item) => {
                    const [value, label] = item.split("|");
                    return <option key={value} value={value}>{label}</option>;
                  })}
                </select>
                <label className="flex items-center gap-2 text-[12px] text-[var(--color-text-secondary)]">
                  Month
                  <input type="month" value={month} onClick={(event) => event.currentTarget.showPicker?.()} onChange={(event) => setMonth(event.target.value)} className="input mt-0 w-auto!" />
                </label>
                {month && <Button type="button" variant="outline" onClick={() => setMonth("")}><CalendarDays aria-hidden="true" />All months</Button>}
              </div>
              {shown.length ? (
                <div className="modern-table-shell mb-4 overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)]">
                  <FinanceTable
                    label="My leads"
                    rows={shown}
                    rowKey={(lead) => lead.id}
                    minWidth={960}
                    columns={[
                      { label: "Date Recorded", cell: (lead) => day(lead.date_recorded) },
                      { label: "Client Name", card: "title", cell: (lead) => <span className="[overflow-wrap:anywhere]">{lead.contact_name ?? "—"}</span> },
                      { label: "Company Name", cell: (lead) => lead.client_name },
                      { label: "Email", cell: (lead) => lead.email },
                      { label: "Phone Number", cell: (lead) => lead.phone },
                      { label: "Date Contacted", cell: (lead) => <span className="whitespace-nowrap"><LeadContactStatus date={lead.date_contacted ? day(lead.date_contacted) : null} /></span> },
                      { label: "Outbound Method", cell: (lead) => lead.contact_method },
                      { label: "Lead Status", cell: (lead) => statusLabel(lead.evaluation_number) },
                      { label: "Remarks", cell: (lead) => lead.lead_remark?.trim()
                        ? <ActionIcon label="View remark" confirm={false} onClick={() => setRemarkLead(lead)}><MessageSquareText size={15} aria-hidden="true" /></ActionIcon>
                        : null },
                    ]}
                    actions={(lead) => <ActionIcon label="Edit lead" confirm={false} onClick={() => setEditing(lead)}><Pencil size={15} aria-hidden="true" /></ActionIcon>}
                  />
                </div>
              ) : <Empty>No leads match your filters.</Empty>}
            </>
          )}
      </section>
      {remarkLead && <RemarkDialog lead={remarkLead} close={() => setRemarkLead(null)} />}
      {editing && (
        <LeadDialog
          key={editing === "new" ? "new" : editing.id}
          lead={editing === "new" ? null : editing}
          organizationId={organizationId}
          statuses={statuses}
          contactMethods={contactMethods}
          close={() => setEditing(null)}
          saved={() => {
            setEditing(null);
            void reload();
          }}
          notice={notice}
        />
      )}
    </>
  );
}

export function SalesAgentProjects({ organizationId }: { organizationId: string }) {
  const { leads, error, reload } = useAgentLeads(organizationId);
  const [query, setQuery] = useState("");
  const projects = useMemo(
    () => (leads ?? [])
      .flatMap((lead) => lead.projects.map((project) => ({ ...project, lead })))
      .sort((left, right) => right.created_at.localeCompare(left.created_at)),
    [leads],
  );
  const shown = projects.filter((project) =>
    matches(query, [project.quotation_no, project.project_name, project.lead.contact_name, project.lead.client_name, projectStage(project.stage).label]),
  );
  return (
    <PagePanel title="Project Status" detail="Where each project from your leads is now.">
      {error && !leads ? <LoadError message={error} retry={() => void reload()} />
        : !leads ? <LoadingState variant="section" label="Loading projects..." />
        : !projects.length ? <Empty>Your projects will appear here once a quotation is made for one of your leads.</Empty>
        : (
          <>
            <div className="touch-fields flex border-b border-[var(--color-border)] px-3 py-2 sm:px-4">
              <SearchField value={query} onChange={setQuery} placeholder="Quotation, project, client or status" />
            </div>
            {shown.length ? (
              <FinanceTable
                label="Project status"
                rows={shown}
                rowKey={(project) => project.id}
                columns={[
                  { label: "Quotation", card: "title", cell: (project) => <span className="whitespace-nowrap font-semibold">{project.quotation_no}</span> },
                  { label: "Project", cell: (project) => project.project_name },
                  { label: "Client / Company", cell: (project) => <ClientCompanyNames clientName={project.lead.contact_name} companyName={project.lead.client_name} /> },
                  { label: "Date", cell: (project) => day(project.created_at) },
                  { label: "Status", card: "status", cell: (project) => <FinanceStatus {...projectStage(project.stage)} /> },
                ]}
              />
            ) : <Empty>No projects match your search.</Empty>}
          </>
        )}
    </PagePanel>
  );
}

/** The shares and their totals. Used by the agent, and by the Sales Origin who pays them. */
export function AttributedCommissions({ rows, showAgent = false, filters = false }: {
  rows: CommissionAttribution[]; showAgent?: boolean; filters?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [month, setMonth] = useState("");
  const shown = rows.filter((row) =>
    (!month || monthOf(row.recorded_at) === month)
    && matches(query, [row.quotation_no, row.project_name, row.client_name]),
  );
  const totals = attributionTotals(shown);
  const origins = [...new Set(rows.map((row) => row.origin_name))];
  const released = showAgent ? "Released to you" : origins.length === 1 ? releasedLabel(origins[0]) : "Released";
  return (
    <>
      <FinanceTotals
        items={[
          { label: NOT_YET_RELEASED, value: peso.format(totals.notYetReleased) },
          { label: released, value: peso.format(totals.released), className: "text-[var(--color-success-text)]" },
        ]}
      />
      {filters && (
        <div className="touch-fields flex flex-wrap items-end gap-2 border-b border-[var(--color-border)] px-3 py-2 sm:px-4">
          <div className="min-w-48 flex-1 text-[11px] font-medium">
            <span className="mb-1 block">Search</span>
            <SearchField value={query} onChange={setQuery} placeholder="Quotation, project or client" />
          </div>
          <div className="min-w-52 text-[11px] font-medium">
            <span className="block">Month</span>
            <div className="mt-1 flex items-center gap-2">
              <input
                aria-label="Commission month"
                type="month"
                value={month}
                onClick={(event) => event.currentTarget.showPicker?.()}
                onChange={(event) => setMonth(event.target.value)}
                disabled={!month}
                className="input mt-0 min-w-0 flex-1 disabled:bg-[#f6f8fb] disabled:text-[#8b92a1]"
              />
              <button
                type="button"
                aria-pressed={!month}
                onClick={() => setMonth(month ? "" : monthOf(new Date().toISOString()))}
                className={`button-secondary whitespace-nowrap text-[10px] ${!month ? "border-[#b7dfc5] bg-[#f1fbf4] text-[#176b40]" : ""}`}
              >
                Show all
              </button>
            </div>
          </div>
          {(query || month) && (
            <Button type="button" variant="outline" onClick={() => { setQuery(""); setMonth(""); }}><Eraser aria-hidden="true" />Clear filters</Button>
          )}
        </div>
      )}
      {shown.length ? <FinanceTable
        label="Commission"
        rows={shown}
        rowKey={(row) => row.allocation_id}
        columns={[
          { label: "Quotation", card: "title", cell: (row) => <><span className="whitespace-nowrap font-semibold">{row.quotation_no}</span><span className="block text-[11px] text-[var(--color-text-secondary)]">{day(row.recorded_at)}</span></> },
          { label: "Project", cell: (row) => <><span className="block [overflow-wrap:anywhere]">{row.project_name ?? "—"}</span><span className="block text-[11px] text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">{row.client_name}</span></> },
          ...(showAgent ? [{ label: "Sales Agent", cell: (row: CommissionAttribution) => row.agent_name }] : []),
          { label: "Share", cell: (row) => `${Number(row.share_rate)}%${row.self_handled ? " (self-handled)" : ""}` },
          { label: "Amount", align: "right", cell: (row) => <><span className="font-semibold text-[var(--color-success-text)]">{peso.format(Number(row.amount))}</span>{Number(row.incentive_amount) > 0 && <span className="block text-[11px] text-[var(--color-text-secondary)]">{peso.format(commissionParts(row).commission)} commission + {peso.format(Number(row.incentive_amount))} performance incentive</span>}</> },
          ...(shown.some((row) => row.incentive_note) ? [{ label: "Note from the General Manager", cell: (row: CommissionAttribution) => row.incentive_note ? <LongText text={row.incentive_note} /> : "—" }] : []),
          { label: "Status", card: "status", cell: (row) => <><FinanceStatus {...(showAgent && row.released ? { status: "paid", label: released } : attributionStatus(row))} />{row.released_at && <span className="mt-0.5 block text-[11px] text-[var(--color-text-secondary)]">{day(row.released_at)}</span>}</> },
        ]}
      /> : <Empty>No commissions match your filters.</Empty>}
    </>
  );
}

export function SalesAgentCommission({ organizationId }: { organizationId: string }) {
  const { rows, error, retry } = useCommissionAttributions(organizationId);
  return (
    <PagePanel title="My Commission" detail="Your share from approved quotations that are in Production.">
      {error ? <LoadError message="Your commission could not load. Please try again." retry={retry} />
        : !rows ? <LoadingState variant="section" label="Loading commission..." />
        : !rows.length ? <Empty>Your commission will appear here once a project from your leads is in Production.</Empty>
        : <AttributedCommissions rows={rows} filters />}
    </PagePanel>
  );
}
