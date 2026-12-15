import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";

type VisibilityBuckets = { top3: number; top10: number; top50: number };

/** Keyword-count delta, or null while no previous window exists yet. */
function countChange(current: number, previous: number | null): number | null {
  return previous === null ? null : current - previous;
}

/** The rank visibility card's metric rows: one per depth bucket, the formatted
 *  count with the change against the previous window. The change is a keyword
 *  count ("+10"), not a percent — the buckets are counts themselves. */
export function rankVisibilityMetrics(
  current: VisibilityBuckets,
  previous: VisibilityBuckets | null,
) {
  return (
    [
      ["Top 3", current.top3, previous?.top3 ?? null],
      ["Top 10", current.top10, previous?.top10 ?? null],
      ["Top 50", current.top50, previous?.top50 ?? null],
    ] as const
  ).map(([label, value, prev]) => ({
    label,
    value: formatCount(value),
    change: countChange(value, prev),
    changeFormat: "count" as const,
  }));
}
