import { beforeEach, expect, it, vi } from "vitest";
import { PanelKeywordSuggestions } from "./panelKeywordSuggestions";
import { GscService } from "@/server/features/gsc/services/GscService";
import { GSC_MAX_ROW_LIMIT } from "@/server/features/gsc/searchAnalytics";
import { YandexWebmasterService } from "@/server/features/yandex/services/YandexWebmasterService";
import {
  sumYandexQueryTotals,
  YANDEX_MAX_ROWS,
} from "@/server/features/yandex/yandexSearchQueries";
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";

vi.mock("@/server/features/gsc/services/GscService", () => ({
  GscService: { getConnection: vi.fn(), getPerformance: vi.fn() },
}));
vi.mock("@/server/features/yandex/services/YandexWebmasterService", () => ({
  YandexWebmasterService: {
    getConnection: vi.fn(),
    getSearchPerformance: vi.fn(),
  },
}));
vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({
    RankTrackingRepository: { getKeywordsForActiveConfigs: vi.fn() },
  }),
);

const gscConnection = {
  id: "gsc-conn",
  projectId: "p1",
  organizationId: "org",
  siteUrl: "sc-domain:example.com",
  connectedByUserId: "u1",
  gscAccountId: null,
  connectedAccountEmail: null,
  createdAt: "2026-10-01",
  updatedAt: "2026-10-01",
};

const yandexConnection = {
  id: "ya-conn",
  projectId: "p1",
  organizationId: "org",
  hostId: "https:example.com:443",
  hostUrl: "https://example.com/",
  connectedByUserId: "u1",
  yandexAccountId: null,
  createdAt: "2026-10-01",
  updatedAt: "2026-10-01",
};

const gscPerformance = (
  rows: Array<{ keys: string[]; impressions: number; clicks: number }>,
) => ({
  siteUrl: gscConnection.siteUrl,
  connectedBy: null,
  request: { startDate: "2026-09-28", endDate: "2026-10-25" },
  rows: rows.map((row) => ({ ...row, ctr: 0.1, position: 7 })),
});

const yandexPerformance = (
  rows: Array<{
    query: string;
    impressions: number | null;
    clicks: number | null;
    avgShowPosition?: number | null;
  }>,
) => {
  const mapped = rows.map((row, i) => ({
    queryId: `q${i}`,
    query: row.query,
    impressions: row.impressions,
    clicks: row.clicks,
    avgShowPosition: row.avgShowPosition ?? null,
    avgClickPosition: null,
  }));
  return {
    hostUrl: yandexConnection.hostUrl,
    orderBy: "impressions" as const,
    deviceType: "all" as const,
    reportedDateFrom: "2026-09-28",
    reportedDateTo: "2026-10-25",
    totalCount: rows.length,
    rows: mapped,
    totals: sumYandexQueryTotals(mapped),
    change: null,
    changeError: null,
    summary: null,
    summaryError: null,
    indexingStatus: null,
  };
};

beforeEach(() => {
  vi.mocked(GscService.getConnection).mockResolvedValue(null);
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(null);
  vi.mocked(GscService.getPerformance).mockResolvedValue(gscPerformance([]));
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([]),
  );
  vi.mocked(
    RankTrackingRepository.getKeywordsForActiveConfigs,
  ).mockResolvedValue([]);
});

it("merges both panels, drops already-tracked keywords, and sorts by impressions", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance([
      { keys: ["widget pro"], impressions: 800, clicks: 5 },
      { keys: ["already tracked"], impressions: 5000, clicks: 10 },
    ]),
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([
      { query: "виджеты", impressions: 3000, clicks: 40, avgShowPosition: 6.2 },
      { query: "ALREADY TRACKED", impressions: 900, clicks: 1 },
    ]),
  );
  vi.mocked(
    RankTrackingRepository.getKeywordsForActiveConfigs,
  ).mockResolvedValue([{ keyword: "Already Tracked" }]);

  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result.sources).toEqual(["gsc", "yandex_webmaster"]);
  expect(result.suggestions).toEqual([
    {
      query: "виджеты",
      source: "yandex_webmaster",
      impressions: 3000,
      clicks: 40,
      position: 6.2,
    },
    {
      query: "widget pro",
      source: "gsc",
      impressions: 800,
      clicks: 5,
      position: 7,
    },
  ]);
  // Both panels are queried on the ~30-day query window.
  expect(GscService.getPerformance).toHaveBeenCalledWith(
    expect.objectContaining({
      dimensions: ["query"],
      dateRange: "last_28_days",
    }),
  );
  expect(YandexWebmasterService.getSearchPerformance).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p1",
      dateRange: "last_28_days",
      orderBy: "impressions",
      // The pool shows no comparison cards or summary tiles, so it must not
      // pay for them.
      includeChange: false,
      includeSummary: false,
      // The full page the API serves, so the import cap survives subtraction.
      limit: YANDEX_MAX_ROWS,
    }),
  );
});

it("keeps the higher-impressions panel when both report a query", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance([{ keys: ["boost"], impressions: 100, clicks: 2 }]),
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([{ query: "boost", impressions: 900, clicks: 3 }]),
  );

  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result.suggestions).toEqual([
    {
      query: "boost",
      source: "yandex_webmaster",
      impressions: 900,
      clicks: 3,
      position: null,
    },
  ]);
});

it("drops operator lookups like site: but keeps ordinary phrases", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance([
      { keys: ["site:example.com"], impressions: 9000, clicks: 10 },
      { keys: ["host:example.com"], impressions: 8000, clicks: 8 },
      { keys: ["site строительство"], impressions: 700, clicks: 2 },
      { keys: ["widget pro"], impressions: 800, clicks: 5 },
    ]),
  );

  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result.suggestions.map((row) => row.query)).toEqual([
    "widget pro",
    "site строительство",
  ]);
});

it("caps suggestions at 50", async () => {
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance(
      Array.from({ length: 60 }, (_, i) => ({
        query: `q${i}`,
        impressions: 60 - i,
        clicks: 1,
      })),
    ),
  );

  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result.suggestions).toHaveLength(50);
  expect(result.suggestions[0]).toMatchObject({ query: "q0", impressions: 60 });
  expect(result.suggestions[49]).toMatchObject({
    query: "q49",
    impressions: 11,
  });
});

it("raises the cap for the auto-import limit", async () => {
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance(
      Array.from({ length: 120 }, (_, i) => ({
        query: `q${i}`,
        impressions: 120 - i,
        clicks: 1,
      })),
    ),
  );

  const result = await PanelKeywordSuggestions.get({
    projectId: "p1",
    limit: 100,
  });

  expect(result.suggestions).toHaveLength(100);
  expect(result.suggestions[99]).toMatchObject({ query: "q99" });
});

it("fetches the full GSC page so the import cap is not cut by the fetcher default", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance(
      Array.from({ length: 400 }, (_, i) => ({
        keys: [`q${i}`],
        impressions: 400 - i,
        clicks: 1,
      })),
    ),
  );

  const result = await PanelKeywordSuggestions.get({
    projectId: "p1",
    limit: 300,
  });

  expect(GscService.getPerformance).toHaveBeenCalledWith(
    expect.objectContaining({ rowLimit: GSC_MAX_ROW_LIMIT }),
  );
  expect(result.suggestions).toHaveLength(300);
});

it("keeps filling the import cap as earlier queries become tracked", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance(
      Array.from({ length: 1000 }, (_, i) => ({
        keys: [`q${i}`],
        impressions: 1000 - i,
        clicks: 1,
      })),
    ),
  );
  vi.mocked(
    RankTrackingRepository.getKeywordsForActiveConfigs,
  ).mockResolvedValue(
    Array.from({ length: 300 }, (_, i) => ({ keyword: `q${i}` })),
  );

  const result = await PanelKeywordSuggestions.get({
    projectId: "p1",
    domain: "example.com",
    limit: 300,
    subtract: "domain",
  });

  // The next sync after 300 queries landed still yields 300 fresh ones.
  expect(result.suggestions).toHaveLength(300);
  expect(result.suggestions[0]).toMatchObject({ query: "q300" });
  expect(result.suggestions[299]).toMatchObject({ query: "q599" });
});

it("returns empty suggestions and sources without error when no panel is connected", async () => {
  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result).toEqual({ suggestions: [], sources: [] });
  expect(GscService.getPerformance).not.toHaveBeenCalled();
  expect(YandexWebmasterService.getSearchPerformance).not.toHaveBeenCalled();
});

it("scopes tracked-keyword subtraction to the given engines", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance([{ keys: ["widget pro"], impressions: 800, clicks: 5 }]),
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([
      { query: "виджеты", impressions: 3000, clicks: 40, avgShowPosition: 6.2 },
    ]),
  );
  vi.mocked(
    RankTrackingRepository.getKeywordsForActiveConfigs,
  ).mockResolvedValue([]);

  // A yandex tracker must not have its suggestions subtracted by what a
  // google tracker tracks — the engines filter is the repository's scoping.
  await PanelKeywordSuggestions.get({ projectId: "p1", engines: ["yandex"] });

  expect(
    RankTrackingRepository.getKeywordsForActiveConfigs,
  ).toHaveBeenCalledWith("p1", undefined, ["yandex"]);
});

it("skips panels whose site doesn't cover the tracked domain", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue({
    ...gscConnection,
    siteUrl: "sc-domain:other.com",
  });
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue({
    ...yandexConnection,
    hostUrl: "https://www.example.com/",
  });
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([{ query: "widgets", impressions: 50, clicks: 2 }]),
  );

  const result = await PanelKeywordSuggestions.get({
    projectId: "p1",
    domain: "example.com",
  });

  expect(result.sources).toEqual(["yandex_webmaster"]);
  expect(GscService.getPerformance).not.toHaveBeenCalled();
  expect(result.suggestions[0]).toMatchObject({
    query: "widgets",
    source: "yandex_webmaster",
  });
});

it("lets a panel on a subdomain cover the apex tracked domain", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue({
    ...gscConnection,
    siteUrl: "https://shop.example.com/",
  });
  vi.mocked(GscService.getPerformance).mockResolvedValue(
    gscPerformance([{ keys: ["blue widgets"], impressions: 40, clicks: 1 }]),
  );

  const result = await PanelKeywordSuggestions.get({
    projectId: "p1",
    domain: "example.com",
  });

  expect(result.sources).toEqual(["gsc"]);
  expect(result.suggestions[0]).toMatchObject({ query: "blue widgets" });
});

it("keeps the other panel's suggestions when one panel fetch fails", async () => {
  vi.mocked(GscService.getConnection).mockResolvedValue(gscConnection);
  vi.mocked(YandexWebmasterService.getConnection).mockResolvedValue(
    yandexConnection,
  );
  vi.mocked(GscService.getPerformance).mockRejectedValue(
    new Error("search console down"),
  );
  vi.mocked(YandexWebmasterService.getSearchPerformance).mockResolvedValue(
    yandexPerformance([{ query: "виджеты", impressions: 120, clicks: 4 }]),
  );

  const result = await PanelKeywordSuggestions.get({ projectId: "p1" });

  expect(result.sources).toEqual(["gsc", "yandex_webmaster"]);
  expect(result.suggestions).toEqual([
    {
      query: "виджеты",
      source: "yandex_webmaster",
      impressions: 120,
      clicks: 4,
      position: null,
    },
  ]);
});
