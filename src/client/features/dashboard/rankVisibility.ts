import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";
import type { RankEngineDaySummary } from "@/shared/rank-tracking";
import {
  SEARCH_ENGINE_LABELS,
  type SearchEngine,
} from "@/shared/search-engines";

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

/** The rank visibility card's trend chart: one line per search engine, each
 *  tracking how many of that engine's tracked keywords sat in the top 10 that
 *  day (cumulative — the disjoint buckets summed; a cumulative top 3 can't be
 *  rebuilt from them). Engines appear in the order their data starts, colors
 *  follow the chart token order, and an engine's line simply starts at its
 *  first check day. */
export function rankVisibilityEngineChart(points: RankEngineDaySummary[]): {
  series: Array<{ key: SearchEngine; label: string; color: string }>;
  data: Array<Record<string, string | number>>;
} {
  const series: Array<{ key: SearchEngine; label: string; color: string }> = [];
  const data: Array<Record<string, string | number>> = [];
  for (const point of points) {
    let row = data[data.length - 1];
    if (!row || row.date !== point.day) {
      row = { date: point.day };
      data.push(row);
    }
    if (!series.some((line) => line.key === point.searchEngine)) {
      series.push({
        key: point.searchEngine,
        label: SEARCH_ENGINE_LABELS[point.searchEngine],
        color: `var(--chart-${series.length + 1})`,
      });
    }
    row[point.searchEngine] = point.top1 + point.top2to5 + point.top6to10;
  }
  return { series, data };
}
