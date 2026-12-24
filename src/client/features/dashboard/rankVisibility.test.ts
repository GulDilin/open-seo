import { describe, expect, it } from "vitest";
import {
  rankVisibilityEngineTrends,
  rankVisibilityMetrics,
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
      { label: "Top 10", value: "12", change: -3, changeFormat: "count" },
      { label: "Top 50", value: "40", change: 7, changeFormat: "count" },
    ]);
  });

  it("leaves the change null before any previous window exists", () => {
    expect(
      rankVisibilityMetrics({ top3: 5, top10: 12, top50: 40 }, null),
    ).toEqual([
      { label: "Top 3", value: "5", change: null, changeFormat: "count" },
      { label: "Top 10", value: "12", change: null, changeFormat: "count" },
      { label: "Top 50", value: "40", change: null, changeFormat: "count" },
    ]);
  });
});

function engineDay(day: string, engine: "google" | "yandex", top1: number) {
  return {
    day,
    searchEngine: engine,
    total: top1,
    pages: 0,
    top1,
    top2to5: 0,
    top6to10: 0,
    top11to50: 0,
    notInTop50: 0,
    notChecked: 0,
    keywordsTotal: 0,
  };
}

describe("rank visibility engine trends", () => {
  it("groups the carried-forward days per engine, in first-appearance order", () => {
    const trends = rankVisibilityEngineTrends([
      engineDay("2026-12-20", "google", 3),
      engineDay("2026-12-21", "google", 4),
      engineDay("2026-12-21", "yandex", 2),
    ]);
    expect(trends.map((engine) => engine.searchEngine)).toEqual([
      "google",
      "yandex",
    ]);
    expect(trends[0].label).toBe("Google");
    expect(trends[0].points.map((point) => point.day)).toEqual([
      "2026-12-20",
      "2026-12-21",
    ]);
    expect(trends[1].points.map((point) => point.day)).toEqual(["2026-12-21"]);
  });
});
