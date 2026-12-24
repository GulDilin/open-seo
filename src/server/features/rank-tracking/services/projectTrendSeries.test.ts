import { describe, expect, it } from "vitest";
import {
  buildProjectTrendSeries,
  sumProjectTrendPerDay,
  trendDays,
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

describe("trendDays", () => {
  it("covers the cutoff's own day through today, oldest first", () => {
    expect(trendDays(3, new Date("2026-12-24T12:00:00Z"))).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
    ]);
  });
});

describe("buildProjectTrendSeries", () => {
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];

  it("carries a tracker's last run through the days it didn't run", () => {
    const series = buildProjectTrendSeries(
      [
        runDay({
          configId: "c1",
          day: "2026-12-01",
          top1: 2,
          keywordsTotal: 5,
        }),
      ],
      days,
    );
    // One row per day from the tracker's first run to the window's end.
    expect(series).toHaveLength(4);
    expect(series.map((row) => row.day)).toEqual(days);
    for (const row of series) {
      expect(row.total).toBe(2);
      expect(row.notChecked).toBe(3);
    }
  });

  it("starts a tracker at its first run day and sums engines separately", () => {
    const series = buildProjectTrendSeries(
      [
        runDay({ configId: "g", day: "2026-12-01", top1: 1 }),
        runDay({
          configId: "y",
          searchEngine: "yandex",
          day: "2026-12-03",
          top1: 2,
        }),
      ],
      days,
    );
    // The yandex tracker's first run is 2026-12-03 — nothing before it.
    expect(series.filter((row) => row.searchEngine === "yandex")).toHaveLength(
      2,
    );
    expect(series.find((row) => row.day === "2026-12-02")?.top1).toBe(1);
    expect(
      series.find(
        (row) => row.day === "2026-12-03" && row.searchEngine === "yandex",
      )?.top1,
    ).toBe(2);
  });

  it("keeps the newest run of a tracker once a newer one exists", () => {
    const series = buildProjectTrendSeries(
      [
        runDay({ configId: "c1", day: "2026-12-01", top1: 3 }),
        runDay({ configId: "c1", day: "2026-12-03", top1: 1, top2to5: 1 }),
      ],
      days,
    );
    expect(series.find((row) => row.day === "2026-12-02")?.top1).toBe(3);
    expect(series.find((row) => row.day === "2026-12-03")?.top1).toBe(1);
    expect(series.find((row) => row.day === "2026-12-04")?.top1).toBe(1);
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
    const series = buildProjectTrendSeries([rawRow], ["2026-12-01"]);
    expect(series[0]).toMatchObject({ total: 4, top1: 1, notChecked: 1 });
  });
});

describe("sumProjectTrendPerDay", () => {
  it("sums the engines' carried states into per-day totals", () => {
    const series = buildProjectTrendSeries(
      [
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
      ],
      ["2026-12-01"],
    );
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
