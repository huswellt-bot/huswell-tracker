"use client";

import { TableActions, ActionIcon } from "@/components/ui/table-actions";
import { friendlyMessage } from "@/lib/friendly-message";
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

type MatrixTone = "ca" | "po" | "available" | "over";
type MatrixRow = {
  label: string;
  overall: number;
  getValue: (maker: SummaryMaker) => number;
  tone: MatrixTone;
};

const createMatrixRows = (summary: LaborPaymentSummary): MatrixRow[] => [
  { label: "TOTAL CA", overall: summary.total_ca, getValue: (maker) => maker.total_paid, tone: "ca" },
  { label: "TOTAL PO", overall: summary.total_po, getValue: (maker) => maker.labor_cost, tone: "po" },
  { label: "AVAILABLE CA", overall: summary.available_ca, getValue: (maker) => maker.available_ca, tone: "available" },
  { label: "OVER CA", overall: summary.over_ca, getValue: (maker) => maker.over_ca, tone: "over" },
];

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

const matrixDate = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "-";
  const parsed = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00` : raw);
  return Number.isNaN(parsed.getTime())
    ? raw.slice(0, 10)
    : new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", year: "2-digit" }).format(parsed);
};

const tierRangeLabel = (makers: SummaryMaker[]) => {
  const tierNumbers = Array.from(new Set(
    makers.flatMap((maker) => maker.tiers.map((tier) => Number(tier.tier_number)).filter((tier) => Number.isFinite(tier))),
  )).sort((left, right) => left - right);
  if (!tierNumbers.length) return "";
  if (tierNumbers.length === 1) return `T${tierNumbers[0]}`;
  const contiguous = tierNumbers.every((tier, index) => index === 0 || tier === tierNumbers[index - 1] + 1);
  return contiguous ? `T${tierNumbers[0]}-T${tierNumbers[tierNumbers.length - 1]}` : tierNumbers.map((tier) => `T${tier}`).join(", ");
};

const safeFileName = (value: string) =>
  value.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "labor-payment-summary";

const pdfStyles = StyleSheet.create({
  page: { padding: 28, fontFamily: "Helvetica", fontSize: 8, color: "#202938" },
  title: { fontSize: 16, fontFamily: "Helvetica-Bold", marginBottom: 4, textAlign: "center" },
  detail: { fontSize: 8, color: "#687386", marginBottom: 12, textAlign: "center" },
  table: { border: "1 solid #8b939f" },
  row: { flexDirection: "row", borderTop: "1 solid #8b939f", minHeight: 28 },
  headerRow: { flexDirection: "row", backgroundColor: "#eef2f7", minHeight: 34 },
  cell: { padding: 5, borderRight: "1 solid #8b939f", justifyContent: "center" },
  labelCell: { width: "18%" },
  headerText: { fontFamily: "Helvetica-Bold", fontSize: 7, textAlign: "center" },
  makerName: { fontFamily: "Helvetica-Bold", fontSize: 7, textAlign: "center" },
  tierText: { marginTop: 2, fontSize: 6, color: "#687386", textAlign: "center" },
  rowLabel: { fontFamily: "Helvetica-Bold", fontSize: 7 },
  rowOverall: { marginTop: 2, fontSize: 6, color: "#687386" },
  cellText: { fontSize: 7, lineHeight: 1.35 },
  valueText: { fontSize: 7, fontFamily: "Helvetica-Bold", textAlign: "right" },
  paymentLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 2 },
  paymentDate: { fontSize: 6.5, color: "#687386" },
  paymentAmount: { fontSize: 6.5, fontFamily: "Helvetica-Bold", textAlign: "right" },
  footer: { marginTop: 12, fontSize: 7, color: "#687386" },
});

function LaborPaymentSummaryPdf({ summary }: { summary: LaborPaymentSummary }) {
  const matrixTierLabel = tierRangeLabel(summary.box_makers);
  const matrixRows = createMatrixRows(summary);
  const makerWidth = `${summary.box_makers.length ? 82 / summary.box_makers.length : 82}%`;
  const lastMakerIndex = summary.box_makers.length - 1;
  const title = `${summary.project_name}${matrixTierLabel ? ` (${matrixTierLabel})` : ""}`;
  const toneStyle = (tone: MatrixTone, value: number) => {
    if (tone === "ca") return { color: "#b42318" };
    if (tone === "available") {
      return value < 0
        ? { backgroundColor: "#fde7e7", color: "#b42318" }
        : { backgroundColor: "#fff2a8", color: "#6b5600" };
    }
    if (tone === "over") {
      return value > 0 ? { backgroundColor: "#fde7e7", color: "#b42318" } : { color: "#b42318" };
    }
    return {};
  };

  return (
    <Document title={`Labor Payment Summary - ${summary.project_name}`}>
      <Page size="A4" orientation="landscape" style={pdfStyles.page}>
        <Text style={pdfStyles.title}>{title}</Text>
        <Text style={pdfStyles.detail}>
          {summary.quotation_no} - {summary.project_name} - {summary.client_name || "No client/company"} - Report date: {dateLabel(summary.report_date)}
        </Text>
        <View style={pdfStyles.table}>
          <View style={pdfStyles.headerRow}>
            <View style={[pdfStyles.cell, pdfStyles.labelCell]}><Text style={pdfStyles.headerText}>PAYMENT SUMMARY</Text></View>
            {summary.box_makers.map((maker, index) => (
              <View key={maker.assignment_id} style={[pdfStyles.cell, { width: makerWidth, borderRight: index === lastMakerIndex ? 0 : "1 solid #8b939f" }]}>
                <Text style={pdfStyles.makerName}>{maker.box_maker_name}</Text>
                <Text style={pdfStyles.tierText}>{maker.tiers.length ? maker.tiers.map((tier) => `T${tier.tier_number}`).join(", ") : "No tier"}</Text>
              </View>
            ))}
          </View>
          <View style={[pdfStyles.row, { minHeight: 64 }]}>
            <View style={[pdfStyles.cell, pdfStyles.labelCell]}><Text style={pdfStyles.rowLabel}>PAYMENTS</Text></View>
            {summary.box_makers.map((maker, index) => (
              <View key={maker.assignment_id} style={[pdfStyles.cell, { width: makerWidth, borderRight: index === lastMakerIndex ? 0 : "1 solid #8b939f" }]}>
                {maker.payments.length ? maker.payments.map((payment) => (
                  <View key={payment.id} style={pdfStyles.paymentLine}>
                    <Text style={pdfStyles.paymentDate}>{matrixDate(payment.payment_date)}</Text>
                    <Text style={pdfStyles.paymentAmount}>{money(payment.amount)}</Text>
                  </View>
                )) : <Text style={pdfStyles.cellText}>-</Text>}
              </View>
            ))}
          </View>
          {matrixRows.map((row) => (
            <View key={row.label} style={[pdfStyles.row, row.tone === "available" ? { backgroundColor: "#fff2a8" } : {}]}>
              <View style={[pdfStyles.cell, pdfStyles.labelCell, toneStyle(row.tone, row.overall)]}>
                <Text style={pdfStyles.rowLabel}>{row.label}</Text>
                <Text style={[pdfStyles.rowOverall, toneStyle(row.tone, row.overall)]}>{money(row.overall)}</Text>
              </View>
              {summary.box_makers.map((maker, index) => {
                const value = row.getValue(maker);
                return (
                  <View key={`${row.label}-${maker.assignment_id}`} style={[pdfStyles.cell, { width: makerWidth, borderRight: index === lastMakerIndex ? 0 : "1 solid #8b939f" }, toneStyle(row.tone, value)]}>
                    <Text style={[pdfStyles.valueText, toneStyle(row.tone, value)]}>{money(value)}</Text>
                  </View>
                );
              })}
            </View>
          ))}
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
    const matrixTierLabel = tierRangeLabel(summary.box_makers);
    const matrixRows = createMatrixRows(summary);
    const matrixToneClassName = (tone: MatrixTone, value: number) => {
      if (tone === "ca") return "text-[var(--color-danger-text)]";
      if (tone === "available") {
        return value < 0
          ? "bg-[var(--color-danger-subtle)] text-[var(--color-danger-text)]"
          : "bg-[var(--color-warning-subtle)] text-[var(--color-warning-text)]";
      }
      if (tone === "over") {
        return value > 0
          ? "bg-[var(--color-danger-subtle)] text-[var(--color-danger-text)]"
          : "text-[var(--color-danger-text)]";
      }
      return "text-[var(--color-text-primary)]";
    };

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
              <h2 className="mt-1 text-[18px] font-semibold text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{summary.project_name}</h2>
              <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">{summary.quotation_no} - <ClientCompanyNames clientName={summary.client_name} emptyLabel="-" /></p>
            </div>
            <div className="text-right text-[11px] text-[var(--color-text-secondary)]"><p>Status: <span className="font-medium text-[var(--color-text-primary)]">{summary.status_label}</span></p><p>Report date: {dateLabel(summary.report_date)}</p></div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[['TOTAL CA / PAID', money(summary.total_ca)], ['TOTAL PO / LABOR COST', money(summary.total_po)], ['AVAILABLE CA', money(summary.available_ca)], ['OVER CA', money(summary.over_ca)]].map(([label, value]) => <div key={label} className="rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-3"><p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--color-text-tertiary)]">{label}</p><p className="mt-1 text-[16px] font-semibold tabular-nums text-[var(--color-text-primary)]">{value}</p></div>)}
          </div>
          <div className="mt-5 table-shell overflow-hidden">
            <div className="border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-center">
              <h3 className="text-[16px] font-semibold text-[var(--color-text-primary)] [overflow-wrap:anywhere]">{summary.project_name}{matrixTierLabel ? ` (${matrixTierLabel})` : ""}</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="app-table w-full min-w-[1100px] border-collapse text-left text-[12px]">
                <thead className="bg-[var(--color-surface-muted)] text-[var(--color-text-primary)]">
                  <tr>
                    <th scope="col" className="sticky left-0 z-20 w-[165px] min-w-[165px] border border-[var(--color-border-strong)] bg-[var(--color-surface-muted)] !whitespace-normal px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.06em]">Payment summary</th>
                    {summary.box_makers.map((maker) => (
                      <th key={maker.assignment_id} scope="col" className="min-w-[160px] border border-[var(--color-border-strong)] bg-[var(--color-surface-muted)] !whitespace-normal px-3 py-2.5 text-center">
                        <span className="block font-semibold [overflow-wrap:anywhere]">{maker.box_maker_name}</span>
                        <span className="mt-1 block text-[10px] font-normal text-[var(--color-text-secondary)]">{maker.tiers.length ? maker.tiers.map((tier) => `T${tier.tier_number}`).join(", ") : "No tier"}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="align-top">
                    <th scope="row" className="sticky left-0 z-10 border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2.5 font-semibold text-[var(--color-text-primary)]">Payments</th>
                    {summary.box_makers.map((maker) => (
                      <td key={maker.assignment_id} className="border border-[var(--color-border-strong)] px-3 py-2.5 align-top !whitespace-normal">
                        {maker.payments.length ? <div className="space-y-1.5">{maker.payments.map((payment) => <div key={payment.id} className="flex items-center justify-between gap-2 whitespace-nowrap"><span className="text-[var(--color-text-secondary)]">{matrixDate(payment.payment_date)}</span><span className="font-semibold tabular-nums">{money(payment.amount)}</span></div>)}</div> : <span className="text-[var(--color-text-tertiary)]">-</span>}
                      </td>
                    ))}
                  </tr>
                  {matrixRows.map((row) => (
                    <tr key={row.label} className="font-semibold">
                      <th scope="row" className={`sticky left-0 z-10 border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2.5 ${matrixToneClassName(row.tone, row.overall)}`}>
                        <span className="block">{row.label}</span>
                        <span className="mt-0.5 block text-[11px] font-normal">{money(row.overall)}</span>
                      </th>
                      {summary.box_makers.map((maker) => {
                        const value = row.getValue(maker);
                        return <td key={`${row.label}-${maker.assignment_id}`} className={`border border-[var(--color-border-strong)] px-3 py-2.5 text-right tabular-nums ${matrixToneClassName(row.tone, value)}`}>{money(value)}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-3 text-[11px] text-[var(--color-text-secondary)]">This report shows completed Finance cashout transactions only. GM-approved payments awaiting Finance cashout are not included.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-5">
        <h2 className="mb-3 text-[15px] font-semibold text-[var(--color-text-primary)]">Labor Payment Summary</h2>
        <label className="relative block max-w-xl"><span className="sr-only">Search paid projects</span><Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-text-tertiary)]" /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} className="search-input input w-full !mt-0 !pl-9" placeholder="Search quotation, project, client, or project type" /></label>
      </section>
      {loading ? <LoadingState variant="section" label="Loading completed labor payments..." /> : error ? <section className="rounded-[var(--radius-card)] border border-[var(--color-danger-border)] bg-[var(--color-danger-subtle)] p-4 text-[12px] text-[var(--color-danger-text)]">{friendlyMessage(error)}</section> : <section className="table-shell overflow-hidden"><div className="overflow-x-auto"><table className="app-table w-full min-w-[940px] text-left text-[12px]"><thead className="border-y border-[#1F4E79] bg-[#1F4E79] text-[12px] font-semibold text-white"><tr><th className="px-3 py-2.5">Project</th><th className="px-3 py-2.5">Client / Company</th><th className="px-3 py-2.5">Project Type</th><th className="px-3 py-2.5 text-right">Payments</th><th className="px-3 py-2.5 text-right">Total CA</th><th className="px-3 py-2.5">Latest paid</th><th className="px-3 py-2.5">Status</th><th className="px-3 py-2.5 text-right">Action</th></tr></thead><tbody className="divide-y divide-[#edf0f5]">{visibleProjects.map((project) => <tr key={project.production_job_id}><td className="px-3 py-2.5"><ProjectIdentity projectName={project.project_name} clientName={project.quotation_no} projectClassName="font-semibold" partyClassName="text-[10px] text-[var(--color-text-secondary)]" emptyProjectLabel="-" /></td><td className="px-3 py-2.5"><ClientCompanyNames clientName={project.client_name} emptyLabel="-" /></td><td className="px-3 py-2.5 text-[var(--color-text-secondary)]">{project.project_type || "-"}</td><td className="px-3 py-2.5 text-right tabular-nums">{project.payment_count}</td><td className="px-3 py-2.5 text-right font-semibold tabular-nums">{money(project.total_paid)}</td><td className="px-3 py-2.5 whitespace-nowrap text-[var(--color-text-secondary)]">{dateLabel(project.latest_paid_at)}</td><td className="px-3 py-2.5"><span className="inline-flex items-center rounded-[var(--radius-control)] border border-[var(--color-border)] px-2 py-1 text-[10px]">{project.production_archived_at ? "Archived" : project.status_label}</span></td><td className="px-3 py-2.5 text-right"><TableActions><ActionIcon label="View summary" confirm={false} disabled={detailLoading} onClick={() => void openSummary(project)}><FileText size={15} aria-hidden="true" /></ActionIcon></TableActions></td></tr>)}{!visibleProjects.length ? <tr><td colSpan={8} className="!whitespace-normal px-3 py-10 text-center text-[12px] text-[var(--color-text-secondary)]">{projects.length ? "No paid projects match your search." : "No completed Box Maker payment transactions yet."}</td></tr> : null}</tbody></table></div><TablePagination page={safePage} pageCount={pageCount} total={filteredProjects.length} onPageChange={setPage} label="Labor Payment Summary projects" /></section>}
    </div>
  );
}
