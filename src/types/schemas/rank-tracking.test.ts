import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

import {
  getPanelKeywordSuggestionsSchema,
  getProjectSummarySchema,
  getProjectTrendSchema,
} from "@/types/schemas/rank-tracking";

const projectId = "30535b8f-7b5b-4d82-8d97-2dc11184d3aa";

// The engine fields on cross-engine reads are the plain optional enum, NOT
// searchEngineField: the form default ("omitted means google") must not leak
// into them, or an "All engines" view silently filters to google while the
// per-engine views stay correct.
describe("project rank-tracking read schemas", () => {
  it("leaves an omitted engine undefined so All engines means all engines", () => {
    expect(
      getProjectTrendSchema.parse({
        projectId,
        device: "desktop",
        sinceDays: 90,
      }).searchEngine,
    ).toBeUndefined();
    expect(
      getProjectSummarySchema.parse({ projectId, device: "desktop" })
        .searchEngine,
    ).toBeUndefined();
    expect(
      getPanelKeywordSuggestionsSchema.parse({ projectId }).searchEngine,
    ).toBeUndefined();
  });

  it("keeps an explicit engine as the filter", () => {
    expect(
      getProjectTrendSchema.parse({
        projectId,
        device: "desktop",
        sinceDays: 90,
        searchEngine: "yandex",
      }).searchEngine,
    ).toBe("yandex");
  });
});
