/** The database returns at most this many rows for one request. */
const PAGE_SIZE = 1000;

type RowPage = { data: unknown; error: { message: string } | null };

/**
 * Loads a whole list, page by page. The query must have a fixed order.
 * If any page fails, only the error is returned, so a partial list is never shown as complete.
 */
export const loadAllRows = async (page: (from: number, to: number) => PromiseLike<RowPage>) => {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const loaded = (data ?? []) as Record<string, unknown>[];
    for (const row of loaded) {
      // A row added while loading pushes others onto the next page.
      if (row.id !== undefined && seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    if (loaded.length < PAGE_SIZE) return { data: rows, error: null };
  }
};
