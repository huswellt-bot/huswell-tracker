"use client";

import { pdf, Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { ArrowLeft, Download, FileText, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ClientCompanyNames, ProjectIdentity } from "@/components/ui/client-company-names";
import { LoadingState } from "@/components/ui/loading-state";
import { TablePagination, TABLE_PAGE_SIZE } from "@/components/ui/table-pagination";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";

type SummaryProject = {
  production_job_id: string;
  quotation_no: string;
  project_name: string;
  client_name: string | null;
  project_type: string | null;
  status_label: string;
  production_archived_at: string | null;
  payment_count: number;
  latest_paid_at: string | null;
  total_paid: number;
};

type SummaryTier = { tier_number: number; percentage: number };
type SummaryPayment = {
  id: string;
  payment_date: string | null;
  amount: number;
  reference_number: string | null;
  note: string | null;
};
type SummaryMaker = {
  assignment_id: string;
  box_maker_name: string;
  tiers: SummaryTier[];
  labor_cost: number;
  total_paid: number;
  available_ca: number;
  over_ca: number;
  payments: SummaryPayment[];
};
type LaborPaymentSummary = {
  production_job_id: string;
  quotation_no: string;
  project_name: string;
  client_name: string | null;
  project_type: string | null;
  status_label: string;
  production_archived_at: string | null;
  report_date: string;
  box_makers: SummaryMaker[];
  total_ca: number;
  total_po: number;
  available_ca: number;
  over_ca: number;
};

const PAGE_SIZE = TABLE_PAGE_SIZE;

const money = (value: unknown) =>
  new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

const dateLabel = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-PH", { dateStyle: "medium" }).format(parsed);
};

const compactDate = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  return raw.slice(0, 10);
};

const safeFileName = (value: string) =>
  value.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "labor-payment-summary";

const pdfStyles = StyleSheet.create({
  page: { padding: 28, fontFamily: "Helvetica", fontSize: 8, color: "#202938" },
  title: { fontSize: 16, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  detail: { fontSize: 8, color: "#687386", marginBottom: 14 },
  header: { flexDirection: "row", flexWrap: "wrap", marginBottom: 12, gap: 10 },
  metric: { minWidth: 110, padding: 7, border: "1 solid #d9e0e9", backgroundColor: "#f8fafc" },
  metricLabel: { fontSize: 7, color: "#687386", marginBottom: 3 },
  metricValue: { fontSize: 10, fontFamily: "Helvetica-Bold" },
  table: { border: "1 solid #cbd5e1" },
  row: { flexDirection: "row", borderBottom: "1 solid #e2e8f0", minHeight: 26 },
  lastRow: { flexDirection: "row", minHeight: 26 },
  headerRow: { flexDirection: "row", backgroundColor: "#eef2f7", minHeight: 24 },
  cell: { padding: 5, borderRight: "1 solid #e2e8f0", justifyContent: "center" },
  maker: { width: "17%" },
  tiers: { width: "15%" },
  amount: { width: "12.5%", textAlign: "right" },
  entries: { width: "18%" },
  headerText: { fontFamily: "Helvetica-Bold", fontSize: 7 },
  cellText: { fontSize: 7, lineHeight: 1.35 },
  totalRow: { flexDirection: "row", backgroundColor: "#f8fafc", minHeight: 26 },
  totalLabel: { width: "32%", padding: 5, fontFamily: "Helvetica-Bold" },
  totalValue: { width: "12.5%", padding: 5, textAlign: "right", fontFamily: "Helvetica-Bold" },
  totalEntries: { width: "18%", padding: 5 },
  footer: { marginTop: 12, fontSize: 7, color: "#687386" },
});

function LaborPaymentSummaryPdf({ summary }: { summary: LaborPaymentSummary }) {
  return (
    <Document title={`Labor Payment Summary - ${summary.project_name}`}>
      <Page size="A4" orientation="landscape" style={pdfStyles.page}>
        <Text style={pdfStyles.title}>Labor Payment Summary</Text>
        <Text style={pdfStyles.detail}>
          {summary.quotation_no} - {summary.project_name} - {summary.client_name || "No client/company"} - Report date: {dateLabel(summary.report_date)}
        </Text>
        <View style={pdfStyles.header}>
          <View style={pdfStyles.metric}><Text style={pdfStyles.metricLabel}>TOTAL CA / PAID</Text><Text style={pdfStyles.metricValue}>{money(summary.total_ca)}</Text></View>
          <View style={pdfStyles.metric}><Text style={pdfStyles.metricLabel}>TOTAL PO / LABOR COST</Text><Text style={pdfStyles.metricValue}>{money(summary.total_po)}</Text></View>
          <View style={pdfStyles.metric}><Text style={pdfStyles.metricLabel}>AVAILABLE CA</Text><Text style={pdfStyles.metricValue}>{money(summary.available_ca)}</Text></View>
          <View style={pdfStyles.metric}><Text style={pdfStyles.metricLabel}>OVER CA</Text><Text style={pdfStyles.metricValue}>{money(summary.over_ca)}</Text></View>
        </View>
        <View style={pdfStyles.table}>
          <View style={pdfStyles.headerRow}>
            <View style={[pdfStyles.cell, pdfStyles.maker]}><Text style={pdfStyles.headerText}>BOX MAKER</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.tiers]}><Text style={pdfStyles.headerText}>TIERS</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.headerText}>TOTAL CA / PAID</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.headerText}>TOTAL PO</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.headerText}>AVAILABLE CA</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.headerText}>OVER CA</Text></View>
            <View style={[pdfStyles.cell, pdfStyles.entries, { borderRight: 0 }]}><Text style={pdfStyles.headerText}>PAYMENT ENTRIES</Text></View>
          </View>
          {summary.box_makers.map((maker, index) => (
            <View key={maker.assignment_id} style={index === summary.box_makers.length - 1 ? pdfStyles.lastRow : pdfStyles.row}>
              <View style={[pdfStyles.cell, pdfStyles.maker]}><Text style={pdfStyles.cellText}>{maker.box_maker_name}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.tiers]}><Text style={pdfStyles.cellText}>{maker.tiers.length ? maker.tiers.map((tier) => `T${tier.tier_number} ${Math.round(Number(tier.percentage) || 0)}%`).join(" / ") : "-"}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.cellText}>{money(maker.total_paid)}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.cellText}>{money(maker.labor_cost)}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.cellText}>{money(maker.available_ca)}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.amount]}><Text style={pdfStyles.cellText}>{money(maker.over_ca)}</Text></View>
              <View style={[pdfStyles.cell, pdfStyles.entries, { borderRight: 0 }]}>
                {maker.payments.map((payment) => <Text key={payment.id} style={pdfStyles.cellText}>{compactDate(payment.payment_date)} - {money(payment.amount)}</Text>)}
                {!maker.payments.length ? <Text style={pdfStyles.cellText}>No completed payment</Text> : null}
              </View>
            </View>
          ))}
          <View style={pdfStyles.totalRow}>
            <Text style={pdfStyles.totalLabel}>TOTAL</Text>
            <Text style={pdfStyles.totalValue}>{money(summary.total_ca)}</Text>
            <Text style={pdfStyles.totalValue}>{money(summary.total_po)}</Text>
            <Text style={pdfStyles.totalValue}>{money(summary.available_ca)}</Text>
            <Text style={pdfStyles.totalValue}>{money(summary.over_ca)}</Text>
            <Text style={pdfStyles.totalEntries}>{summary.box_makers.reduce((count, maker) => count + maker.payments.length, 0)} completed payment entries</Text>
          </View>
        </View>
        <Text style={pdfStyles.footer}>This report contains completed Finance cashout transactions only. Approval without cashout is not included.</Text>
      </Page>
    </Document>
  );
}

export function LaborPaymentSummary({
  organizationId,
  notice,
}: {
  organizationId: string;
  notice: (message: string) => void;
}) {
  const client = useMemo(() => createClient(), []);
  const [projects, setProjects] = useState<SummaryProject[]>([]);
  const [summary, setSummary] = useState<LaborPaymentSummary | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProjects = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    const { data, error: requestError } = await client.rpc("list_labor_payment_summary_projects", {
      p_organization_id: organizationId,
    });
    if (requestError) {
      setError(requestError.message);
      setProjects([]);
    } else {
      setError(null);
      setProjects((data ?? []) as SummaryProject[]);
    }
    setLoading(false);
  }, [client, organizationId]);

  const loadSummary = useCallback(async (productionJobId: string) => {
    setDetailLoading(true);
    const { data, error: requestError } = await client.rpc("get_labor_payment_summary", {
      p_organization_id: organizationId,
      p_production_job_id: productionJobId,
    });
    setDetailLoading(false);
    if (requestError) {
      notice(requestError.message);
      return;
    }
    setSummary((data ?? null) as LaborPaymentSummary | null);
  }, [client, notice, organizationId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadProjects();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProjects]);

  useEffect(() => {
    const refresh = () => {
      void (async () => {
        await loadProjects(false);
        if (selectedProjectId) await loadSummary(selectedProjectId);
      })();
    };
    const channel = client
      .channel(`labor-payment-summary:${organizationId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "production_cash_advance_requests",
          filter: `organization_id=eq.${organizationId}`,
        },
        refresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "finance_revised_transactions",
          filter: `organization_id=eq.${organizationId}`,
        },
        refresh,
      );
    channel.subscribe();
    return () => {
      void client.removeChannel(channel);
    };
  }, [client, loadProjects, loadSummary, organizationId, selectedProjectId]);

  const filteredProjects = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return projects;
    return projects.filter((project) => [
      project.quotation_no,
      project.project_name,
      project.client_name,
      project.project_type,
      project.status_label,
    ].some((value) => String(value ?? "").toLowerCase().includes(query)));
  }, [projects, search]);

  const pageCount = Math.max(1, Math.ceil(filteredProjects.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const visibleProjects = filteredProjects.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const openSummary = async (project: SummaryProject) => {
    setSelectedProjectId(project.production_job_id);
    await loadSummary(project.production_job_id);
  };

  const downloadSummary = async () => {
    if (!summary) return;
    setDownloading(true);
    try {
      const blob = await pdf(<LaborPaymentSummaryPdf summary={summary} />).toBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${safeFileName(summary.quotation_no || summary.project_name)}-labor-payment-summary.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      notice(caught instanceof Error ? caught.message : "The Labor Payment Summary PDF could not be generated.");
    } finally {
      setDownloading(false);
    }
  };

  if (summary) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" size="sm" onClick={() => { setSummary(null); setSelectedProjectId(null); }}><ArrowLeft size={14} /> Back to projects</Button>
          <Button size="sm" disabled={downloading} onClick={() => void downloadSummary()}><Download size={14} /> {downloading ? "Generating PDF..." : "Download PDF"}</Button>
        </div>
        <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-border)] pb-4">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent-text)]">Labor Payment Summary</p>
              <h2 className="mt-1 text-[18px] font-semibold text-[var(--color-text-primary)]">{summary.project_name}</h2>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{summary.quotation_no} - <ClientCompanyNames clientName={summary.client_name} emptyLabel="-" /></p>
            </div>
            <div className="text-right text-[11px] text-[var(--color-text-secondary)]"><p>Status: <span className="font-medium text-[var(--color-text-primary)]">{summary.status_label}</span></p><p>Report date: {dateLabel(summary.report_date)}</p></div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[['TOTAL CA / PAID', money(summary.total_ca)], ['TOTAL PO / LABOR COST', money(summary.total_po)], ['AVAILABLE CA', money(summary.available_ca)], ['OVER CA', money(summary.over_ca)]].map(([label, value]) => <div key={label} className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3"><p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">{label}</p><p className="mt-1 text-[16px] font-semibold tabular-nums text-[var(--color-text-primary)]">{value}</p></div>)}
          </div>
          <div className="mt-5 overflow-x-auto rounded-[var(--radius-control)] border border-[var(--color-border)]">
            <table className="w-full min-w-[1080px] text-[11px]"><thead className="bg-[var(--color-surface-muted)] text-left text-[10px] uppercase tracking-[0.06em] text-[var(--color-text-secondary)]"><tr><th className="px-3 py-3">Box Maker</th><th className="px-3 py-3">Tiers</th><th className="px-3 py-3 text-right">Total CA / Paid</th><th className="px-3 py-3 text-right">Total PO</th><th className="px-3 py-3 text-right">Available CA</th><th className="px-3 py-3 text-right">Over CA</th><th className="px-3 py-3">Payment entries</th></tr></thead><tbody>{summary.box_makers.map((maker) => <tr key={maker.assignment_id} className="border-t border-[var(--color-border)] align-top"><td className="px-3 py-3 font-semibold text-[var(--color-text-primary)]">{maker.box_maker_name}</td><td className="px-3 py-3 text-[var(--color-text-secondary)]">{maker.tiers.length ? maker.tiers.map((tier) => `T${tier.tier_number} ${Math.round(Number(tier.percentage) || 0)}%`).join(" / ") : "-"}</td><td className="px-3 py-3 text-right font-semibold tabular-nums">{money(maker.total_paid)}</td><td className="px-3 py-3 text-right tabular-nums">{money(maker.labor_cost)}</td><td className={`px-3 py-3 text-right font-semibold tabular-nums ${maker.available_ca < 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-success-text)]"}`}>{money(maker.available_ca)}</td><td className={`px-3 py-3 text-right font-semibold tabular-nums ${maker.over_ca > 0 ? "text-[var(--color-danger-text)]" : "text-[var(--color-text-secondary)]"}`}>{money(maker.over_ca)}</td><td className="px-3 py-3">{maker.payments.length ? <div className="space-y-1">{maker.payments.map((payment) => <div key={payment.id} className="flex flex-wrap items-center justify-between gap-2"><span className="text-[var(--color-text-secondary)]">{dateLabel(payment.payment_date)}</span><span className="font-semibold tabular-nums">{money(payment.amount)}</span></div>)}</div> : <span className="text-[var(--color-text-tertiary)]">No completed payment</span>}</td></tr>)}<tr className="border-t-2 border-[var(--color-border-strong)] bg-[var(--color-surface-subtle)] font-semibold"><td className="px-3 py-3" colSpan={2}>TOTAL</td><td className="px-3 py-3 text-right tabular-nums">{money(summary.total_ca)}</td><td className="px-3 py-3 text-right tabular-nums">{money(summary.total_po)}</td><td className="px-3 py-3 text-right tabular-nums">{money(summary.available_ca)}</td><td className="px-3 py-3 text-right tabular-nums">{money(summary.over_ca)}</td><td className="px-3 py-3 text-[var(--color-text-secondary)]">{summary.box_makers.reduce((count, maker) => count + maker.payments.length, 0)} completed payment entries</td></tr></tbody></table>
          </div>
          <p className="mt-3 text-[11px] text-[var(--color-text-secondary)]">This report shows completed Finance cashout transactions only. GM-approved payments awaiting Finance cashout are not included.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--color-accent-text)]">Production Monitoring</p><h2 className="mt-1 text-[18px] font-semibold text-[var(--color-text-primary)]">Labor Payment Summary</h2><p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">Completed Box Maker payments grouped by project, using the Finance cashout transaction as the payment date and ledger source.</p></div><FileText className="text-[var(--color-accent)]" size={22} aria-hidden="true" /></div>
        <label className="relative mt-4 block max-w-xl"><span className="sr-only">Search paid projects</span><Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]" /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} className="input w-full pl-9" placeholder="Search quotation, project, client, or project type" /></label>
      </section>
      {loading ? <LoadingState variant="section" label="Loading completed labor payments..." /> : error ? <section className="rounded-[var(--radius-card)] border border-[var(--color-danger-border)] bg-[var(--color-danger-subtle)] p-4 text-[12px] text-[var(--color-danger-text)]">{error}</section> : <section className="overflow-hidden rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)]"><div className="overflow-x-auto"><table className="w-full min-w-[940px] text-[11px]"><thead className="bg-[var(--color-surface-muted)] text-left text-[10px] uppercase tracking-[0.06em] text-[var(--color-text-secondary)]"><tr><th className="px-4 py-3">Project</th><th className="px-4 py-3">Client / Company</th><th className="px-4 py-3">Project Type</th><th className="px-4 py-3 text-right">Payments</th><th className="px-4 py-3 text-right">Total CA</th><th className="px-4 py-3">Latest paid</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th></tr></thead><tbody>{visibleProjects.map((project) => <tr key={project.production_job_id} className="border-t border-[var(--color-border)]"><td className="px-4 py-3"><ProjectIdentity projectName={project.project_name} clientName={project.quotation_no} projectClassName="font-semibold" partyClassName="text-[10px] text-[var(--color-text-secondary)]" emptyProjectLabel="-" /></td><td className="px-4 py-3"><ClientCompanyNames clientName={project.client_name} emptyLabel="-" /></td><td className="px-4 py-3 text-[var(--color-text-secondary)]">{project.project_type || "-"}</td><td className="px-4 py-3 text-right tabular-nums">{project.payment_count}</td><td className="px-4 py-3 text-right font-semibold tabular-nums">{money(project.total_paid)}</td><td className="px-4 py-3 whitespace-nowrap text-[var(--color-text-secondary)]">{dateLabel(project.latest_paid_at)}</td><td className="px-4 py-3"><span className="inline-flex items-center rounded-[var(--radius-control)] border border-[var(--color-border)] px-2 py-1 text-[10px]">{project.production_archived_at ? "Archived" : project.status_label}</span></td><td className="px-4 py-3 text-right"><Button variant="secondary" size="xs" disabled={detailLoading} onClick={() => void openSummary(project)}><FileText size={13} /> View summary</Button></td></tr>)}{!visibleProjects.length ? <tr><td colSpan={8} className="px-4 py-12 text-center text-[12px] text-[var(--color-text-secondary)]">{projects.length ? "No paid projects match your search." : "No completed Box Maker payment transactions yet."}</td></tr> : null}</tbody></table></div><TablePagination page={safePage} pageCount={pageCount} total={filteredProjects.length} onPageChange={setPage} label="Labor Payment Summary projects" /></section>}
    </div>
  );
}
