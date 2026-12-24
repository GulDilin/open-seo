import { describe, expect, it } from "vitest";
import {
  buildProjectTrendSeries,
  buildProjectTrendSeriesByEngine,
  sumProjectTrendPerDay,
  type ProjectTrendRunDay,
} from "./projectTrendSeries";

function runDay(input: {
  configId: string;
  day: string;
  searchEngine?: "google" | "yandex";
  top1?: number;
  top2to5?: number;
  top6to10?: number;
  top11to50?: number;
  keywordsTotal?: number;
}): ProjectTrendRunDay {
  const top1 = input.top1 ?? 0;
  const top2to5 = input.top2to5 ?? 0;
  const top6to10 = input.top6to10 ?? 0;
  const top11to50 = input.top11to50 ?? 0;
  return {
    configId: input.configId,
    searchEngine: input.searchEngine ?? "google",
    day: input.day,
    total: top1 + top2to5 + top6to10 + top11to50,
    pages: 0,
    top1,
    top2to5,
    top6to10,
    top11to50,
    keywordsTotal: input.keywordsTotal ?? 0,
  };
}

describe("buildProjectTrendSeries", () => {
  it("samples on the check-day grid, not every calendar day", () => {
    const series = buildProjectTrendSeries([
      runDay({ configId: "c1", day: "2026-12-01", top1: 2, keywordsTotal: 5 }),
      runDay({ configId: "c1", day: "2026-12-08", top1: 3, keywordsTotal: 5 }),
    ]);
    // Two checks → two points; the week between them is not padded with
    // carried-forward copies.
    expect(series.map((row) => row.day)).toEqual(["2026-12-01", "2026-12-08"]);
    expect(series.map((row) => row.top1)).toEqual([2, 3]);
  });

  it("carries a tracker's last state onto the days other trackers ran", () => {
    const series = buildProjectTrendSeries([
      runDay({ configId: "g", day: "2026-12-01", top1: 2, keywordsTotal: 5 }),
      runDay({
        configId: "y",
        searchEngine: "yandex",
        day: "2026-12-03",
        top1: 4,
        keywordsTotal: 6,
      }),
    ]);
    // The grid is the union of both trackers' check days: on yandex's check
    // day, google's last known state counts too — no engine vanishes.
    expect(series).toHaveLength(3);
    expect(series.find((row) => row.day === "2026-12-01")).toMatchObject({
      searchEngine: "google",
      top1: 2,
      notChecked: 3,
    });
    expect(
      series.find(
        (row) => row.day === "2026-12-03" && row.searchEngine === "yandex",
      ),
    ).toMatchObject({ top1: 4, notChecked: 2 });
    expect(
      series.find(
        (row) => row.day === "2026-12-03" && row.searchEngine === "google",
      ),
    ).toMatchObject({ top1: 2, notChecked: 3 });
  });

  it("keeps the newest run of a tracker once a newer one exists", () => {
    const series = buildProjectTrendSeries([
      runDay({ configId: "c1", day: "2026-12-01", top1: 3 }),
      runDay({ configId: "c1", day: "2026-12-03", top1: 1, top2to5: 1 }),
      runDay({ configId: "c2", day: "2026-12-02", top1: 1 }),
    ]);
    // The grid is 12-01/02/03. Both trackers are google: on 12-02 c1 carries
    // its 12-01 state beside c2's fresh run, and on 12-03 c1's new run
    // replaces it while c2 carries.
    expect(
      series.find(
        (row) => row.day === "2026-12-02" && row.searchEngine === "google",
      )?.top1,
    ).toBe(4);
    expect(
      series.find(
        (row) => row.day === "2026-12-03" && row.searchEngine === "google",
      )?.top1,
    ).toBe(2);
  });

  it("normalizes string aggregates the SQLite driver returns", () => {
    // The SQLite driver reports the aggregates as strings even though the
    // repository types them as numbers — the fields are unknown for exactly
    // this reason, so the strings flow through untyped.
    const rawRow: ProjectTrendRunDay = {
      configId: "c1",
      searchEngine: "google",
      day: "2026-12-01",
      total: "4",
      pages: "1",
      top1: "1",
      top2to5: "1",
      top6to10: "2",
      top11to50: "0",
      keywordsTotal: "5",
    };
    const series = buildProjectTrendSeries([rawRow]);
    expect(series[0]).toMatchObject({ total: 4, top1: 1, notChecked: 1 });
  });
});

describe("buildProjectTrendSeriesByEngine", () => {
  it("samples each engine on its own check days", () => {
    const series = buildProjectTrendSeriesByEngine([
      runDay({ configId: "g", day: "2026-12-01", top1: 1 }),
      runDay({ configId: "g", day: "2026-12-08", top1: 2 }),
      runDay({
        configId: "y",
        searchEngine: "yandex",
        day: "2026-12-03",
        top1: 4,
      }),
    ]);
    const googleDays = series
      .filter((row) => row.searchEngine === "google")
      .map((row) => row.day);
    const yandexDays = series
      .filter((row) => row.searchEngine === "yandex")
      .map((row) => row.day);
    // Google's weekly points stay weekly; yandex's own day is its own.
    expect(googleDays).toEqual(["2026-12-01", "2026-12-08"]);
    expect(yandexDays).toEqual(["2026-12-03"]);
    // Engines ordered by their first data day.
    expect(series[0].searchEngine).toBe("google");
  });

  it("carries a slower tracker within its engine onto the engine's grid", () => {
    const series = buildProjectTrendSeriesByEngine([
      runDay({ configId: "g_us", day: "2026-12-01", top1: 2 }),
      runDay({ configId: "g_de", day: "2026-12-03", top1: 5 }),
    ]);
    // Both are google trackers: the DE run's day joins the grid, and the US
    // tracker's last state counts there too — no swing between the days.
    expect(series.map((row) => row.day)).toEqual(["2026-12-01", "2026-12-03"]);
    expect(series.find((row) => row.day === "2026-12-03")?.top1).toBe(7);
    expect(series.find((row) => row.day === "2026-12-01")?.top1).toBe(2);
  });
});

describe("sumProjectTrendPerDay", () => {
  it("sums the engines' carried states into per-day totals", () => {
    const series = buildProjectTrendSeries([
      runDay({
        configId: "g",
        day: "2026-12-01",
        top1: 1,
        top2to5: 1,
        keywordsTotal: 4,
      }),
      runDay({
        configId: "y",
        searchEngine: "yandex",
        day: "2026-12-01",
        top1: 2,
        keywordsTotal: 3,
      }),
    ]);
    expect(sumProjectTrendPerDay(series)).toEqual([
      {
        day: "2026-12-01",
        total: 4,
        pages: 0,
        top1: 3,
        top2to5: 1,
        top6to10: 0,
        top11to50: 0,
        notInTop50: 0,
        notChecked: 3,
      },
    ]);
  });
});
