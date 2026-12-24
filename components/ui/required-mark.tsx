/** The control itself carries `required`, so screen readers do not need the star. */
export function RequiredMark() {
  return <span aria-hidden="true" className="text-[var(--color-danger-text)]"> *</span>;
}
