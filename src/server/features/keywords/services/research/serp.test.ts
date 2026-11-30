import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/lib/errors";
import type { BillingCustomerContext } from "@/server/billing/subscription";

const mocks = vi.hoisted(() => ({
  assertLocalResearchLocation: vi.fn(async () => {}),
  buildCacheKey: vi.fn(async () => "serp:analysis:key"),
  readMergedSerps:
    vi.fn<
      (
        billing: unknown,
        requests: Array<{ query: Record<string, unknown> }>,
      ) => Promise<unknown>
    >(),
  getCached: vi.fn(),
  setCached: vi.fn(async () => {}),
  resolveSerpProvider: vi.fn(async () => "dataforseo"),
  serperSnapshotItems: vi.fn(),
  createDataforseoClient: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn() }));

vi.mock("@/server/lib/r2-cache", () => ({
  buildCacheKey: mocks.buildCacheKey,
  getCached: mocks.getCached,
  setCached: mocks.setCached,
}));

vi.mock("./local-volume", () => ({
  assertLocalResearchLocation: mocks.assertLocalResearchLocation,
}));

vi.mock("./serpReads", () => ({
  readMergedSerps: mocks.readMergedSerps,
}));

vi.mock("@/server/lib/dataforseo", () => ({
  createDataforseoClient: mocks.createDataforseoClient,
  SERP_ANALYSIS_DEPTH: 10,
}));
vi.mock("@/server/lib/seo-providers/routing", () => ({
  resolveSerpProvider: mocks.resolveSerpProvider,
}));
vi.mock("@/server/lib/seo-providers/serper/adapter", () => ({
  serperSnapshotItems: mocks.serperSnapshotItems,
}));

import { getSerpAnalysis } from "./serp";

describe("serper-backed snapshots", () => {
  beforeEach(() => {
    mocks.resolveSerpProvider.mockResolvedValue("serper");
  });

  it("serves the panel from serper with honest null metrics", async () => {
    mocks.serperSnapshotItems.mockResolvedValue([
      {
        rank: 1,
        title: "Best SEO Tools",
        url: "https://example.com/tools",
        domain: "example.com",
        description: "A curated list.",
      },
    ]);

    const result = await getSerpAnalysis(
      { ...input, depth: 20 },
      billingCustomer,
    );

    expect(mocks.resolveSerpProvider).toHaveBeenCalledWith("google", {
      cityLevel: false,
    });
    expect(mocks.serperSnapshotItems).toHaveBeenCalledWith({
      keyword: "seo tools",
      country: "us",
      language: "en",
      depth: 20,
    });
    expect(mocks.createDataforseoClient).not.toHaveBeenCalled();
    expect(result.items[0]).toMatchObject({
      rank: 1,
      domain: "example.com",
      description: "A curated list.",
      etv: null,
      backlinks: null,
    });
  });

  it("keeps city-level requests on the DataForSEO path", async () => {
    // The real resolver answers city-level google with the incumbent only
    // (CITY_GOOGLE_CHAIN, covered in routing.test.ts). The incumbent path
    // reads through the shared merged-serps collector.
    mocks.resolveSerpProvider.mockResolvedValue("dataforseo");
    mocks.readMergedSerps.mockResolvedValue([
      { status: "completed", items: [] },
    ]);

    await getSerpAnalysis(
      { ...input, depth: 20, locationName: "Austin,Texas,United States" },
      billingCustomer,
    );

    expect(mocks.resolveSerpProvider).toHaveBeenCalledWith("google", {
      cityLevel: true,
    });
    expect(mocks.serperSnapshotItems).not.toHaveBeenCalled();
    expect(mocks.readMergedSerps).toHaveBeenCalled();
  });

  it("surfaces the resolver's error instead of a metered fallback when no provider is configured", async () => {
    mocks.resolveSerpProvider.mockRejectedValue(
      new AppError(
        "UPSTREAM_UNAVAILABLE",
        'No SERP provider configured for engine "google". Set one of: SERPER_API_KEY, DATAFORSEO_API_KEY.',
      ),
    );

    await expect(
      getSerpAnalysis({ ...input, depth: 20 }, billingCustomer),
    ).rejects.toThrow("No SERP provider configured");

    expect(mocks.createDataforseoClient).not.toHaveBeenCalled();
    expect(mocks.serperSnapshotItems).not.toHaveBeenCalled();
  });
});

const billingCustomer: BillingCustomerContext = {
  organizationId: "org_1",
  userId: "user_1",
  userEmail: "alice@example.com",
};

const input = {
  projectId: "proj_1",
  keyword: "seo tools",
  locationCode: 2840,
  languageCode: "en",
};

function cachedSnapshot(depth: number) {
  return {
    requestedKeyword: "seo tools",
    depth,
    items: [
      {
        rank: 1,
        title: "Cached",
        url: "https://cached.example",
        domain: "cached.example",
        description: "",
        etv: null,
        estimatedPaidTrafficCost: null,
        referringDomains: null,
        backlinks: null,
        isNew: false,
        rankChange: null,
      },
    ],
  };
}

function mockMergedSerp() {
  mocks.readMergedSerps.mockResolvedValue([
    {
      status: "completed",
      items: [
        {
          type: "organic",
          rank_group: 4,
          seenIn: 3,
          title: "Agreed",
          url: "https://agreed.example",
          domain: "agreed.example",
        },
        {
          type: "organic",
          rank_group: 1,
          seenIn: 1,
          title: "One read",
          url: "https://one-read.example",
          domain: "one-read.example",
        },
        { type: "people_also_ask", rank_absolute: 3, seenIn: 2 },
      ],
    },
  ]);
}

describe("getSerpAnalysis cache depth", () => {
  beforeEach(() => {
    // A mockResolvedValue set in the serper describe survives into these
    // tests — reset the provider to the incumbent path they assert against.
    mocks.resolveSerpProvider.mockResolvedValue("dataforseo");
  });

  it("keeps a good snapshot when the deeper crawl comes back empty", async () => {
    mocks.getCached.mockResolvedValue(cachedSnapshot(10));
    mocks.readMergedSerps.mockResolvedValue([
      { status: "completed", items: [] },
    ]);

    const result = await getSerpAnalysis(
      { ...input, depth: 100 },
      billingCustomer,
    );

    expect(result.items).toEqual([]);
    // Caching the empty deep result would answer every shallower request with
    // nothing until the entry expires.
    expect(mocks.setCached).not.toHaveBeenCalled();
  });

  it("serves a depth-100 snapshot for a depth-10 request", async () => {
    mocks.getCached.mockResolvedValue(cachedSnapshot(100));

    const result = await getSerpAnalysis(
      { ...input, depth: 10 },
      billingCustomer,
    );

    expect(mocks.readMergedSerps).not.toHaveBeenCalled();
    expect(result.depth).toBe(100);
    expect(result.items[0]?.title).toBe("Cached");
  });

  it("refetches at depth 100 when only a page 1 snapshot is cached", async () => {
    mocks.getCached.mockResolvedValue(cachedSnapshot(10));
    mockMergedSerp();

    const result = await getSerpAnalysis(
      { ...input, depth: 100 },
      billingCustomer,
    );

    expect(mocks.readMergedSerps.mock.lastCall?.[1][0].query).toMatchObject({
      depth: 100,
    });
    // Numbered in merged order, organic rows only: the panel doesn't surface
    // the separate reads.
    expect(result.items.map(({ rank, title }) => [rank, title])).toEqual([
      [1, "Agreed"],
      [2, "One read"],
    ]);
    // The deeper snapshot replaces the shallow entry under the same key.
    expect(mocks.setCached).toHaveBeenCalledWith(
      "serp:analysis:key",
      expect.objectContaining({ depth: 100 }),
      expect.any(Number),
    );
  });

  it("fetches and caches the SERP for the selected area", async () => {
    mocks.getCached.mockResolvedValue(null);
    mockMergedSerp();
    const locationName = "Austin,Texas,United States";

    await getSerpAnalysis(
      { ...input, depth: 10, locationName },
      billingCustomer,
    );

    expect(mocks.assertLocalResearchLocation).toHaveBeenCalledWith(
      2840,
      locationName,
    );
    expect(mocks.readMergedSerps.mock.lastCall?.[1][0].query).toMatchObject({
      locationName,
    });
    // A national snapshot must never answer a local request.
    expect(mocks.buildCacheKey).toHaveBeenCalledWith(
      "serp:analysis",
      expect.objectContaining({ locationName }),
    );
  });

  it("says to retry, and caches nothing, while the reads are still running", async () => {
    mocks.getCached.mockResolvedValue(null);
    mocks.readMergedSerps.mockResolvedValue([{ status: "processing" }]);

    await expect(
      getSerpAnalysis({ ...input, depth: 10 }, billingCustomer),
    ).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });

    expect(mocks.setCached).not.toHaveBeenCalled();
  });
});
