/** Whether a lead has been contacted, and when. `date` is ready to show. */
export function LeadContactStatus({ date }: { date: string | null }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${date ? "bg-[var(--color-success-subtle)] text-[var(--color-success-text)]" : "bg-[var(--color-danger-subtle)] text-[var(--color-danger-text)]"}`}
      title={date ? `Contacted on ${date}` : "Not contacted"}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${date ? "bg-[var(--color-success-text)]" : "bg-[var(--color-danger-text)]"}`}
      />
      {date ? `Contacted · ${date}` : "Not contacted"}
    </span>
  );
}
