// Finance and Production are kept by year. The General Manager closes a year
// with the Annual Audit, and a closed year can then only be viewed.

export type AnnualAudit = {
  id: string;
  audit_year: number;
  next_year: number;
  is_first: boolean;
  confirmed_by_name: string;
  confirmed_at: string;
};

export type AnnualAuditOverview = {
  audit_year: number;
  next_year: number;
  is_first: boolean;
  opens_on: string;
  available: boolean;
  balances: { capital: number; working: number; daily: number; projects: number };
  pending: { label: string; count: number }[];
  projects: number;
  unfinished_projects: number;
  unused_jobs: number;
  unpaid_commissions: number;
  carried_projects: number;
};

export const ANNUAL_AUDIT_HEADER = "x-annual-audit";

/** The pages that can show a closed year. */
export const YEAR_VIEWS = [
  "Finance Overview",
  "Finance Monitoring",
  "Finance Requests",
  "Finance Commissions",
  "Finance Transactions History",
  "Production",
  "Purchase Requests",
  "BM Payroll",
  "Labor Payment Summary",
  "Commissions",
];

let viewedAuditId: string | null = null;

/** Every database request after this one is about the chosen year. */
export const setViewedAnnualAudit = (auditId: string | null) => {
  viewedAuditId = auditId;
};

/** Names the closed year being viewed. A request that already names one keeps it. */
export const annualAuditFetch: typeof fetch = (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  if (!viewedAuditId || !address.includes("/rest/v1/")) return fetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has(ANNUAL_AUDIT_HEADER)) headers.set(ANNUAL_AUDIT_HEADER, viewedAuditId);
  return fetch(input, { ...init, headers });
};

/** Turns off every "can_" action of a record while a closed year is viewed. */
export const viewOnlyInClosedYear = <T>(record: T): T =>
  viewedAuditId && record && typeof record === "object" && !Array.isArray(record)
    ? (Object.fromEntries(Object.entries(record).map(([key, value]) => [key, key.startsWith("can_") ? false : value])) as T)
    : record;

const manilaDate = (value: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date(value));

/** The month a closed year ended, as YYYY-MM. */
export const closingMonth = (audit: AnnualAudit) => manilaDate(audit.confirmed_at).slice(0, 7);

export const auditDateLabel = (value: string) =>
  new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric" }).format(new Date(value));

/** Newest year first. The open year has no audit of its own yet. */
export const yearOptions = (audits: AnnualAudit[]) =>
  audits.length
    ? [
        { value: "", label: `${audits[0].next_year} (Current)` },
        ...audits.map((audit) => ({ value: audit.id, label: String(audit.audit_year) })),
      ]
    : [];
