import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";
import type { RankProjectTrendPoint } from "@/shared/rank-tracking";

type VisibilityBuckets = { top3: number; top10: number; top50: number };

/** Keyword-count delta, or null while no previous window exists yet. */
function countChange(current: number, previous: number | null): number | null {
  return previous === null ? null : current - previous;
}

/** The rank visibility card's metric rows: one per depth bucket, the formatted
 *  count with the change against the previous window. The change is a keyword
 *  count ("+10"), not a percent — the buckets are counts themselves. The dot
 *  ties a metric to its line in the card's trend chart; top 3 has no line,
 *  because the trend's disjoint buckets (2–5 as one band) can't rebuild a
 *  cumulative ≤ 3. */
export function rankVisibilityMetrics(
  current: VisibilityBuckets,
  previous: VisibilityBuckets | null,
) {
  return (
    [
      ["Top 3", current.top3, previous?.top3 ?? null, null],
      ["Top 10", current.top10, previous?.top10 ?? null, "bg-chart-1"],
      ["Top 50", current.top50, previous?.top50 ?? null, "bg-chart-2"],
    ] as const
  ).map(([label, value, prev, dot]) => ({
    label,
    value: formatCount(value),
    change: countChange(value, prev),
    changeFormat: "count" as const,
    ...(dot ? { dotClass: dot } : {}),
  }));
}

/** The rank visibility card's trend-chart series: cumulative top-10 and
 *  top-50 keyword counts per day, summed from the trend's disjoint buckets.
 *  Dates stay `YYYY-MM-DD` day strings — the chart's label formatter parses
 *  that shape. */
export function rankVisibilityTrendSeries(points: RankProjectTrendPoint[]) {
  return points.map((point) => {
    const top10 = point.top1 + point.top2to5 + point.top6to10;
    return {
      date: point.day,
      top10,
      top50: top10 + point.top11to50,
    };
  });
}
