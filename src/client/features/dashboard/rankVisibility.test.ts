import { describe, expect, it } from "vitest";
import { rankVisibilityMetrics } from "./rankVisibility";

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
