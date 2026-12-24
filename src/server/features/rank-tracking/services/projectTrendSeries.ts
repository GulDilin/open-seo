import { sortBy } from "remeda";
import { toCount, toSummaryPoint } from "@/shared/rank-tracking";
import type {
  RankEngineDaySummary,
  RankProjectTrendPoint,
} from "@/shared/rank-tracking";
import type { SearchEngine } from "@/shared/search-engines";

/** One tracker's latest full run of a day, as the repository returns it — the
 *  raw per-tracker material the trend series carries forward from. The SQL
 *  aggregates arrive as strings on SQLite, so every consumer normalizes
 *  through toCount. */
export interface ProjectTrendRunDay {
  configId: string;
  searchEngine: SearchEngine;
  day: string;
  total: unknown;
  pages: unknown;
  top1: unknown;
  top2to5: unknown;
  top6to10: unknown;
  top11to50: unknown;
  keywordsTotal: unknown;
}

type DayBuckets = {
  total: number;
  pages: number;
  top1: number;
  top2to5: number;
  top6to10: number;
  top11to50: number;
  keywordsTotal: number;
};

function zeroBuckets(): DayBuckets {
  return {
    total: 0,
    pages: 0,
    top1: 0,
    top2to5: 0,
    top6to10: 0,
    top11to50: 0,
    keywordsTotal: 0,
  };
}

function groupRunsByConfig(
  rows: ProjectTrendRunDay[],
): Map<string, ProjectTrendRunDay[]> {
  const runsByConfig = new Map<string, ProjectTrendRunDay[]>();
  for (const row of rows) {
    const runs = runsByConfig.get(row.configId);
    if (runs) runs.push(row);
    else runsByConfig.set(row.configId, [row]);
  }
  for (const runs of runsByConfig.values()) {
    runs.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  }
  return runsByConfig;
}

/** The days a trend series is sampled on: the sorted unique check days of the
 *  in-scope trackers. The chart follows the data's own frequency instead of
 *  padding every calendar day with a carried-forward copy of the last check. */
function trendGrid(rows: ProjectTrendRunDay[]): string[] {
  const days = new Set<string>();
  for (const row of rows) days.add(row.day);
  return sortBy([...days], (day) => day);
}

/** Carry each tracker's latest full run on or before a grid day forward to
 *  that day, and sum per engine. Days before a tracker's first run contribute
 *  nothing for it; a tracker that stops running keeps its last state. */
function fillForwardByEngine(
  runsByConfig: Map<string, ProjectTrendRunDay[]>,
  days: string[],
): RankEngineDaySummary[] {
  // Per-config cursor into its sorted runs — days ascend, so each cursor only
  // moves forward across the whole window.
  const cursors = new Map<string, number>();
  const series: RankEngineDaySummary[] = [];
  for (const day of days) {
    const engines = new Map<SearchEngine, DayBuckets>();
    for (const [configId, runs] of runsByConfig) {
      let index = cursors.get(configId) ?? -1;
      while (index + 1 < runs.length && runs[index + 1].day <= day) index++;
      cursors.set(configId, index);
      if (index < 0) continue; // the tracker's first run is after this day
      const run = runs[index];
      const acc = engines.get(run.searchEngine) ?? zeroBuckets();
      acc.total += toCount(run.total);
      acc.pages += toCount(run.pages);
      acc.top1 += toCount(run.top1);
      acc.top2to5 += toCount(run.top2to5);
      acc.top6to10 += toCount(run.top6to10);
      acc.top11to50 += toCount(run.top11to50);
      acc.keywordsTotal += toCount(run.keywordsTotal);
      engines.set(run.searchEngine, acc);
    }
    for (const [searchEngine, acc] of engines) {
      series.push({
        day,
        searchEngine,
        ...toSummaryPoint(acc),
        keywordsTotal: acc.keywordsTotal,
      });
    }
  }
  return series;
}

/**
 * The cross-engine visibility series: every in-scope tracker carried forward
 * onto the shared grid of all check days. The carry-forward keeps a slower
 * tracker from vanishing between its checks — at any check moment, every
 * tracker contributes its latest known state — so the day-over-day totals
 * compare the same trackers instead of whichever trackers happened to run,
 * while the sampling still follows the data's own frequency.
 */
export function buildProjectTrendSeries(
  rows: ProjectTrendRunDay[],
): RankEngineDaySummary[] {
  return fillForwardByEngine(groupRunsByConfig(rows), trendGrid(rows));
}

/**
 * Per-engine series, each on that engine's own check-day grid: a weekly
 * engine charts weekly points, a daily one daily — the chart's density
 * follows the data's frequency. Within an engine its trackers still carry
 * forward onto the engine's shared grid, so a US-weekly + DE-monthly pair
 * must not swing the engine's totals.
 */
export function buildProjectTrendSeriesByEngine(
  rows: ProjectTrendRunDay[],
): RankEngineDaySummary[] {
  const rowsByEngine = new Map<SearchEngine, ProjectTrendRunDay[]>();
  for (const row of rows) {
    const engineRows = rowsByEngine.get(row.searchEngine);
    if (engineRows) engineRows.push(row);
    else rowsByEngine.set(row.searchEngine, [row]);
  }
  const series: RankEngineDaySummary[] = [];
  // Engines ordered by their first data day, so the card lists them in the
  // order they started tracking.
  for (const engineRows of sortBy(
    [...rowsByEngine.values()],
    (perEngine) => perEngine[0].day,
  )) {
    series.push(
      ...fillForwardByEngine(
        groupRunsByConfig(engineRows),
        trendGrid(engineRows),
      ),
    );
  }
  return series;
}

/**
 * Cross-engine daily totals for the visibility chart: the filled per-engine
 * rows summed per day and normalized through toSummaryPoint. `pages` sums the
 * engines' distinct-URL counts — a URL ranking in two engines counts twice,
 * since per-tracker carry-forward can't reproduce the old cross-engine
 * DISTINCT; nothing renders the trend's pages.
 */
export function sumProjectTrendPerDay(
  series: RankEngineDaySummary[],
): RankProjectTrendPoint[] {
  const byDay = new Map<string, DayBuckets>();
  for (const row of series) {
    const acc = byDay.get(row.day) ?? zeroBuckets();
    acc.total += toCount(row.total);
    acc.pages += toCount(row.pages);
    acc.top1 += toCount(row.top1);
    acc.top2to5 += toCount(row.top2to5);
    acc.top6to10 += toCount(row.top6to10);
    acc.top11to50 += toCount(row.top11to50);
    acc.keywordsTotal += toCount(row.keywordsTotal);
    byDay.set(row.day, acc);
  }
  return sortBy([...byDay.entries()], ([day]) => day).map(([day, acc]) => ({
    day,
    ...toSummaryPoint(acc),
  }));
}
