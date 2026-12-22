import { describe, expect, it } from "vitest";
import {
  rankVisibilityMetrics,
  rankVisibilityTrendSeries,
} from "./rankVisibility";

describe("rank visibility metrics", () => {
  it("builds each depth bucket with its keyword-count delta", () => {
    expect(
      rankVisibilityMetrics(
        { top3: 5, top10: 12, top50: 40 },
        { top3: 3, top10: 15, top50: 33 },
      ),
    ).toEqual([
      { label: "Top 3", value: "5", change: 2, changeFormat: "count" },
      {
        label: "Top 10",
        value: "12",
        change: -3,
        changeFormat: "count",
        dotClass: "bg-chart-1",
      },
      {
        label: "Top 50",
        value: "40",
        change: 7,
        changeFormat: "count",
        dotClass: "bg-chart-2",
      },
    ]);
  });

  it("leaves the change null before any previous window exists", () => {
    expect(
      rankVisibilityMetrics({ top3: 5, top10: 12, top50: 40 }, null),
    ).toEqual([
      { label: "Top 3", value: "5", change: null, changeFormat: "count" },
      {
        label: "Top 10",
        value: "12",
        change: null,
        changeFormat: "count",
        dotClass: "bg-chart-1",
      },
      {
        label: "Top 50",
        value: "40",
        change: null,
        changeFormat: "count",
        dotClass: "bg-chart-2",
      },
    ]);
  });
});

describe("rank visibility trend series", () => {
  it("sums the disjoint buckets into cumulative top-10 and top-50 counts", () => {
    expect(
      rankVisibilityTrendSeries([
        {
          day: "2026-12-20",
          total: 10,
          pages: 4,
          top1: 1,
          top2to5: 2,
          top6to10: 3,
          top11to50: 4,
          notInTop50: 0,
          notChecked: 0,
        },
        {
          day: "2026-12-21",
          total: 10,
          pages: 5,
          top1: 2,
          top2to5: 3,
          top6to10: 1,
          top11to50: 2,
          notInTop50: 2,
          notChecked: 0,
        },
      ]),
    ).toEqual([
      { date: "2026-12-20", top10: 6, top50: 10 },
      { date: "2026-12-21", top10: 6, top50: 8 },
    ]);
  });
});
