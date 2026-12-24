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

/** The rank visibility card's per-engine trend charts: each engine's
 *  carried-forward days grouped under its label, engines in the order their
 *  data starts. The server builds each engine's series on that engine's own
 *  check-day grid, so a weekly engine charts weekly points and a daily one
 *  daily — the charts follow each engine's data frequency. */
export function rankVisibilityEngineTrends(
  points: RankEngineDaySummary[],
): Array<{
  searchEngine: SearchEngine;
  label: string;
  points: RankEngineDaySummary[];
}> {
  const engines: Array<{
    searchEngine: SearchEngine;
    label: string;
    points: RankEngineDaySummary[];
  }> = [];
  const byEngine = new Map<SearchEngine, RankEngineDaySummary[]>();
  for (const point of points) {
    let enginePoints = byEngine.get(point.searchEngine);
    if (!enginePoints) {
      enginePoints = [];
      byEngine.set(point.searchEngine, enginePoints);
      engines.push({
        searchEngine: point.searchEngine,
        label: SEARCH_ENGINE_LABELS[point.searchEngine],
        points: enginePoints,
      });
    }
    enginePoints.push(point);
  }
  return engines;
}
