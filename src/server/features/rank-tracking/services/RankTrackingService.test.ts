/* eslint-disable max-lines -- one file per service under test; the config, schedule, auto-check, and domain-summary suites share the hoisted repository mocks */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CONFIGS_PER_PROJECT } from "@/shared/rank-tracking";
import { asAppError } from "@/server/lib/errors";
import { RankTrackingService } from "./RankTrackingService";

const mocks = vi.hoisted(() => ({
  getConfigByProjectDomainMarket: vi.fn(),
  getConfigById: vi.fn(),
  getConfigsForProject: vi.fn(),
  createConfig: vi.fn(),
  updateConfig: vi.fn(),
  getKeywordCountsForConfigs: vi.fn(),
  getKeywordsForConfig: vi.fn(),
  tryCreateRun: vi.fn(),
  startWorkflow: vi.fn(),
  isHosted: vi.fn(),
  customerHasPaidPlan: vi.fn(),
  getOptionalEnvValue: vi.fn(),
  getDomainTrackerEngines: vi.fn(),
  getDomainEngineTrends: vi.fn(),
  getDomainEngineSummaries: vi.fn(),
  getDomainEngineTopPages: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({
  env: { RANK_CHECK_WORKFLOW: { create: mocks.startWorkflow } },
}));
vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: mocks.getOptionalEnvValue,
  getRequiredEnvValue: () => Promise.resolve("basic-key"),
  isHostedServerAuthMode: mocks.isHosted,
}));
vi.mock("@/server/billing/subscription", () => ({
  customerHasPaidPlan: mocks.customerHasPaidPlan,
}));
vi.mock("@/server/lib/dataforseo", () => ({ createDataforseoClient: vi.fn() }));
vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({ RankTrackingRepository: mocks }),
);

const archivedConfig = {
  id: "config_archived",
  projectId: "project_1",
  domain: "acme.com",
  locationCode: 2840,
  languageCode: "es",
  searchEngine: "google" as const,
  devices: "both" as const,
  serpDepth: 20,
  scheduleInterval: "weekly" as const,
  isActive: false,
  lastSkipReason: "insufficient_credits",
};

const baseInput = {
  projectId: "project_1",
  projectMarket: { locationCode: 2704, languageCode: "vi" },
  domain: "acme.com",
  locationCode: 2840,
  languageCode: "es",
  devices: "desktop" as const,
  serpDepth: 40,
  scheduleInterval: "daily" as const,
};

/** The DataForSEO sandbox reply the location validator parses. */
function stubSandbox(statusCode: number, statusMessage = "Ok.") {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tasks: [{ status_code: statusCode, status_message: statusMessage }],
        }),
        { status: 200 },
      ),
    ),
  );
}

describe("RankTrackingService.createConfig", () => {
  beforeEach(() => {
    stubSandbox(20000);
  });

  it("reactivates an archived config instead of throwing, applying the new settings", async () => {
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(archivedConfig);
    mocks.getConfigsForProject.mockResolvedValue([]);
    mocks.updateConfig.mockResolvedValue(undefined);
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      devices: "desktop",
      serpDepth: 40,
      scheduleInterval: "daily",
      isActive: true,
      lastSkipReason: null,
    });

    await expect(
      RankTrackingService.createConfig(baseInput),
    ).resolves.toMatchObject({
      id: "config_archived",
      isActive: true,
      languageCode: "es",
      devices: "desktop",
    });

    expect(mocks.updateConfig).toHaveBeenCalledTimes(1);
    expect(mocks.updateConfig).toHaveBeenCalledWith(
      "config_archived",
      "project_1",
      expect.objectContaining({
        isActive: true,
        devices: "desktop",
        serpDepth: 40,
        scheduleInterval: "daily",
        lastSkipReason: null,
      }),
    );
    // Reactivation must not insert a duplicate row.
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("persists the auto-keyword-import opt-in on insert and reactivation", async () => {
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(null);
    mocks.getConfigsForProject.mockResolvedValue([]);
    mocks.createConfig.mockResolvedValue(undefined);

    await RankTrackingService.createConfig({
      ...baseInput,
      autoKeywordImport: true,
    });
    expect(mocks.createConfig).toHaveBeenCalledWith(
      expect.objectContaining({ autoKeywordImport: true }),
    );

    // Reactivation applies the freshly chosen toggle, not the archived value.
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(archivedConfig);
    mocks.updateConfig.mockResolvedValue(undefined);
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      isActive: true,
    });
    await RankTrackingService.createConfig({
      ...baseInput,
      autoKeywordImport: true,
    });
    expect(mocks.updateConfig).toHaveBeenCalledWith(
      "config_archived",
      "project_1",
      expect.objectContaining({ autoKeywordImport: true }),
    );
  });

  it("throws when an active config already tracks the same domain + location + language", async () => {
    mocks.getConfigByProjectDomainMarket.mockResolvedValue({
      ...archivedConfig,
      isActive: true,
    });

    await expect(
      RankTrackingService.createConfig(baseInput),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.updateConfig).not.toHaveBeenCalled();
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("keys the duplicate check on language and locationName so those configs coexist", async () => {
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(null);
    mocks.getConfigsForProject.mockResolvedValue([]);
    mocks.createConfig.mockResolvedValue(undefined);

    // Local config: the lookup must be scoped to this exact city, so an
    // existing national row for the same domain doesn't collide.
    await RankTrackingService.createConfig({
      ...baseInput,
      locationName: "Enid,Oklahoma,United States",
    });
    expect(mocks.getConfigByProjectDomainMarket).toHaveBeenCalledWith({
      projectId: "project_1",
      domain: "acme.com",
      locationCode: 2840,
      languageCode: "es",
      locationName: "Enid,Oklahoma,United States",
      searchEngine: "google",
    });

    // National config: the lookup is scoped to NULL locationName.
    await RankTrackingService.createConfig(baseInput);
    expect(mocks.getConfigByProjectDomainMarket).toHaveBeenLastCalledWith({
      projectId: "project_1",
      domain: "acme.com",
      locationCode: 2840,
      languageCode: "es",
      locationName: null,
      searchEngine: "google",
    });
  });

  it("rejects reactivating an archived config when the project is at the active-config cap", async () => {
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(archivedConfig);
    mocks.getConfigsForProject.mockResolvedValue(
      Array.from({ length: MAX_CONFIGS_PER_PROJECT }, (_, i) => ({
        ...archivedConfig,
        id: `config_${i}`,
        isActive: true,
      })),
    );

    await expect(
      RankTrackingService.createConfig(baseInput),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.updateConfig).not.toHaveBeenCalled();
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  // Omitted fields fall back to the project market; a location alone snaps
  // the language to that location, not to the project's.
  it.each([
    ["the project's market", {}, { locationCode: 2704, languageCode: "vi" }],
    [
      "the location's language",
      { locationCode: 2276 },
      { locationCode: 2276, languageCode: "de" },
    ],
  ])(
    "resolves an omitted language to %s",
    async (_case, overrides, expected) => {
      mocks.getConfigByProjectDomainMarket.mockResolvedValue(null);
      mocks.getConfigsForProject.mockResolvedValue([]);
      mocks.createConfig.mockResolvedValue(undefined);

      await RankTrackingService.createConfig({
        projectId: "project_1",
        projectMarket: { locationCode: 2704, languageCode: "vi" },
        domain: "acme.com",
        serpDepth: 40,
        ...overrides,
      });

      expect(mocks.createConfig).toHaveBeenCalledWith(
        expect.objectContaining(expected),
      );
    },
  );

  it("rejects a locationName the sandbox refuses, pointing at search_serp_locations", async () => {
    stubSandbox(40501, "Invalid Field: 'location_name'.");
    mocks.getConfigByProjectDomainMarket.mockResolvedValue(null);
    mocks.getConfigsForProject.mockResolvedValue([]);

    const error = await RankTrackingService.createConfig({
      ...baseInput,
      locationName: "Catonsville, MD",
    }).catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(String(error)).toContain("search_serp_locations");
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });

  it("rejects city targeting for non-google engines", async () => {
    await expect(
      RankTrackingService.createConfig({
        ...baseInput,
        locationCode: 643,
        languageCode: "ru",
        searchEngine: "yandex",
        locationName: "Moscow",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.createConfig).not.toHaveBeenCalled();
  });
});

describe("RankTrackingService.getConfigs", () => {
  it("lists the project's own site first, however its website was entered", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      { id: "competitor", domain: "rival.com" },
      { id: "own", domain: "acme.com" },
    ]);

    const configs = await RankTrackingService.getConfigs(
      "project_1",
      "https://www.Acme.com/services",
    );

    expect(configs.map((config) => config.id)).toEqual(["own", "competitor"]);
  });

  it("keeps creation order when the project website has no domain in it", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      { id: "first", domain: "rival.com" },
      { id: "second", domain: "acme.com" },
    ]);

    const configs = await RankTrackingService.getConfigs(
      "project_1",
      "https://",
    );

    expect(configs.map((config) => config.id)).toEqual(["first", "second"]);
  });
});

describe("RankTrackingService.updateConfig schedule", () => {
  beforeEach(() => {
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      isActive: true,
      nextCheckAt: "2026-03-15T21:00:00.000Z",
    });
    // No Serper by default: the google-RU gate must reject.
    mocks.getOptionalEnvValue.mockResolvedValue(undefined);
  });

  it("keeps the run time when a save resends an unchanged interval", async () => {
    await RankTrackingService.updateConfig("config_archived", "project_1", {
      devices: "mobile",
      scheduleInterval: "weekly",
    });

    expect(mocks.updateConfig.mock.calls[0][2]).toEqual({ devices: "mobile" });
  });

  it("moves the run time to a chosen time", async () => {
    vi.useFakeTimers();
    // A Tuesday.
    vi.setSystemTime(new Date("2026-03-10T12:00:00.000Z"));

    await RankTrackingService.updateConfig("config_archived", "project_1", {
      scheduleTime: { weekday: 1, hour: 9, minute: 30 },
    });
    vi.useRealTimers();

    expect(mocks.updateConfig).toHaveBeenCalledWith(
      "config_archived",
      "project_1",
      { scheduleInterval: "weekly", nextCheckAt: "2026-03-16T09:30:00.000Z" },
    );
  });

  it.each([
    [
      "a weekly time without a weekday",
      { scheduleTime: { hour: 9, minute: 30 } },
    ],
    [
      "a chosen time on a manual schedule",
      {
        scheduleInterval: "manual" as const,
        scheduleTime: { hour: 9, minute: 30 },
      },
    ],
  ])("rejects %s", async (_case, input) => {
    await expect(
      RankTrackingService.updateConfig("config_archived", "project_1", input),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });
});

describe("RankTrackingService.updateConfig engine availability", () => {
  beforeEach(() => {
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      isActive: true,
      nextCheckAt: "2026-03-15T21:00:00.000Z",
    });
    // No Serper by default: the google-RU gate must reject.
    mocks.getOptionalEnvValue.mockResolvedValue(undefined);
  });

  it("rejects moving a google tracker to Russia without Serper, naming the key", async () => {
    // google-RU is available but served by Serper only; without the key the
    // move must fail with the credential named, not a DataForSEO rejection.
    const rejection = await RankTrackingService.updateConfig(
      "config_archived",
      "project_1",
      { locationCode: 643 },
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejection).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(asAppError(rejection)?.message).toContain("SERPER_API_KEY");
    expect(mocks.updateConfig).not.toHaveBeenCalled();
  });

  it("accepts moving a google tracker to Russia once Serper is configured", async () => {
    mocks.getOptionalEnvValue.mockImplementation(async (name: string) =>
      name === "SERPER_API_KEY" ? "serper-key" : undefined,
    );
    await RankTrackingService.updateConfig("config_archived", "project_1", {
      locationCode: 643,
    });
    expect(mocks.updateConfig).toHaveBeenCalled();
  });

  it("accepts a country change the engine serves", async () => {
    await RankTrackingService.updateConfig("config_archived", "project_1", {
      locationCode: 2276,
    });
    expect(mocks.updateConfig).toHaveBeenCalled();
  });
});

const minutesFromNow = (minutes: number) =>
  new Date(Date.now() + minutes * 60_000).toISOString();

describe("RankTrackingService.getDomainTrackerSummary", () => {
  const input = {
    projectId: "project_1",
    projectDomain: "acme.com",
    device: "desktop" as const,
    sinceDays: 90,
  };

  beforeEach(() => {
    mocks.getDomainTrackerEngines.mockResolvedValue([
      { searchEngine: "yandex", devices: "mobile" },
      { searchEngine: "google", devices: "both" },
    ]);
    mocks.getDomainEngineTrends.mockResolvedValue([
      // SQLite aggregates come back as strings; the service normalizes.
      {
        searchEngine: "google",
        day: "2026-08-01",
        total: "2",
        pages: "1",
        top1: "1",
        top2to5: "0",
        top6to10: "1",
        top11to50: "0",
        keywordsTotal: "2",
      },
    ]);
    mocks.getDomainEngineSummaries.mockResolvedValue({
      buckets: [
        {
          searchEngine: "google",
          total: 2,
          pages: 1,
          top1: 1,
          top2to5: 0,
          top6to10: 1,
          top11to50: 0,
        },
      ],
      keywordsPerEngine: [
        { searchEngine: "google", count: 3 },
        { searchEngine: "yandex", count: 2 },
      ],
    });
    mocks.getDomainEngineTopPages.mockResolvedValue([
      {
        searchEngine: "google",
        url: "https://s/a",
        keywords: 2,
        bestPosition: 1,
      },
      {
        searchEngine: "google",
        url: "https://s/b",
        keywords: 1,
        bestPosition: 4,
      },
      {
        searchEngine: "google",
        url: "https://s/c",
        keywords: 1,
        bestPosition: 6,
      },
      {
        searchEngine: "google",
        url: "https://s/d",
        keywords: 1,
        bestPosition: 8,
      },
      {
        searchEngine: "google",
        url: "https://s/e",
        keywords: 1,
        bestPosition: 9,
      },
      {
        searchEngine: "google",
        url: "https://s/f",
        keywords: 1,
        bestPosition: 11,
      },
      {
        searchEngine: "yandex",
        url: "https://s/y",
        keywords: 1,
        bestPosition: 3,
      },
    ]);
  });

  it("returns no engines without a project domain or tracker on it", async () => {
    await expect(
      RankTrackingService.getDomainTrackerSummary({
        ...input,
        projectDomain: null,
      }),
    ).resolves.toEqual({ engines: [] });
    mocks.getDomainTrackerEngines.mockResolvedValue([]);
    await expect(
      RankTrackingService.getDomainTrackerSummary(input),
    ).resolves.toEqual({ engines: [] });
    expect(mocks.getDomainEngineTrends).not.toHaveBeenCalled();
  });

  it("builds canonical-order engine blocks and caps top pages at five", async () => {
    const summary = await RankTrackingService.getDomainTrackerSummary(input);

    expect(summary.engines.map((engine) => engine.searchEngine)).toEqual([
      "google",
      "yandex",
    ]);
    const [google, yandex] = summary.engines;
    // notChecked derives from the keyword totals: 3 tracked, 2 checked.
    expect(google.summary).toMatchObject({ total: 2, notChecked: 1 });
    expect(google.trend).toEqual([
      {
        day: "2026-08-01",
        total: 2,
        pages: 1,
        top1: 1,
        top2to5: 0,
        top6to10: 1,
        top11to50: 0,
        notInTop50: 0,
        notChecked: 0,
      },
    ]);
    expect(google.topPages).toHaveLength(5);
    // No snapshots on yandex yet: zeroed summary, never-checked keywords only.
    expect(yandex.summary).toMatchObject({ total: 0, notChecked: 2 });
    expect(yandex.topPages).toEqual([
      { url: "https://s/y", keywords: 1, bestPosition: 3 },
    ]);
  });
});

describe("RankTrackingService.triggerAutoCheck", () => {
  const input = {
    configId: "config_archived",
    projectId: "project_1",
    billingCustomer: {
      userId: "user_1",
      userEmail: "user@openseo.so",
      organizationId: "org_1",
      projectId: "project_1",
    },
  };

  beforeEach(() => {
    mocks.getKeywordCountsForConfigs.mockResolvedValue(
      new Map([["config_archived", 2]]),
    );
    mocks.getKeywordsForConfig.mockResolvedValue([
      { id: "kw_1" },
      { id: "kw_2" },
    ]);
    mocks.tryCreateRun.mockResolvedValue(true);
    mocks.isHosted.mockResolvedValue(false);
  });

  it("starts a check when the scheduled check is more than an hour away", async () => {
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      nextCheckAt: minutesFromNow(61),
    });

    await expect(
      RankTrackingService.triggerAutoCheck(input),
    ).resolves.toMatchObject({ ok: true });
    expect(mocks.startWorkflow).toHaveBeenCalledTimes(1);
  });

  it("leaves the keywords to a scheduled check due within the hour", async () => {
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      nextCheckAt: minutesFromNow(59),
    });

    await expect(RankTrackingService.triggerAutoCheck(input)).resolves.toEqual({
      ok: false,
      reason: "scheduled_soon",
    });
    expect(mocks.startWorkflow).not.toHaveBeenCalled();
  });

  it("refuses a free plan before promising a scheduled check", async () => {
    mocks.isHosted.mockResolvedValue(true);
    mocks.customerHasPaidPlan.mockResolvedValue(false);
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      nextCheckAt: minutesFromNow(59),
    });

    await expect(
      RankTrackingService.triggerAutoCheck(input),
    ).rejects.toMatchObject({ code: "PAYMENT_REQUIRED" });
  });

  it("starts nothing for a domain without keywords", async () => {
    mocks.getConfigById.mockResolvedValue({
      ...archivedConfig,
      nextCheckAt: null,
    });
    mocks.getKeywordCountsForConfigs.mockResolvedValue(new Map());

    await expect(RankTrackingService.triggerAutoCheck(input)).resolves.toEqual({
      ok: false,
      reason: "no_keywords",
    });
    expect(mocks.startWorkflow).not.toHaveBeenCalled();
  });
});
