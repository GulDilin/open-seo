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
  // The SQL aggregates are typed numbers by drizzle but arrive as strings
  // from the SQLite driver — typed unknown and normalized via toCount, the
  // same contract as toSummaryPoint's input.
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

/** The calendar days (UTC YYYY-MM-DD) a `sinceDays` trend covers: the
 *  window's first day — one day behind the run query's cutoff instant, so a
 *  run inside the cutoff's own day is never dropped — through today. */
export function trendDays(sinceDays: number, now: Date = new Date()): string[] {
  const days: string[] = [];
  for (let offset = sinceDays; offset >= 0; offset--) {
    days.push(
      new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10),
    );
  }
  return days;
}

/**
 * Fill forward: each tracker's latest full run on or before a day stands for
 * that day, so a tracker that checks weekly keeps contributing its last known
 * state on the days it didn't run — day-over-day totals then compare the same
 * trackers' states instead of whichever trackers happened to run. Days before
 * a tracker's first run in the window contribute nothing for it (it wasn't
 * tracking yet), and a tracker carries its last state to the window's end
 * even if it stops running.
 *
 * Output: one row per day per engine that has any state that day, the
 * engine's trackers' buckets summed.
 */
export function buildProjectTrendSeries(
  rows: ProjectTrendRunDay[],
  days: string[],
): RankEngineDaySummary[] {
  const runsByConfig = new Map<string, ProjectTrendRunDay[]>();
  for (const row of rows) {
    const runs = runsByConfig.get(row.configId);
    if (runs) runs.push(row);
    else runsByConfig.set(row.configId, [row]);
  }
  for (const runs of runsByConfig.values()) {
    runs.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  }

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
