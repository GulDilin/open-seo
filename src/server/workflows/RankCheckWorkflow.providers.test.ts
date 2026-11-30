// Rank check workflow provider-selection tests: the provider gate's routing
// and refusal paths. Split out of RankCheckWorkflow.test.ts to keep both
// files under the max-lines cap; mocks mirror the main file's setup.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowStep } from "cloudflare:workers";
import { RankCheckWorkflow } from "./RankCheckWorkflow";

const mocks = vi.hoisted(() => ({
  getConfigById: vi.fn(),
  getRunById: vi.fn(),
  getKeywordsForConfig: vi.fn(),
  updateRun: vi.fn(),
  updateConfig: vi.fn(),
  getSnapshotsForRun: vi.fn(),
  updateSnapshotUrls: vi.fn(),
  resolveGotoUrls: vi.fn(),
  autumnCheck: vi.fn(),
  createDataforseoClient: vi.fn(),
  runQueuedCheck: vi.fn(),
  failRunIfActive: vi.fn(),
  captureServerEvent: vi.fn(),
  isHostedServerAuthMode: vi.fn(),
  sendCreditsExhaustedEvent: vi.fn(),
  getOptionalEnvValue: vi.fn(),
  runProviderCheck: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({
  WorkflowEntrypoint: vi.fn(),
}));
vi.mock("cloudflare:workflows", () => ({
  NonRetryableError: class extends Error {},
}));
vi.mock("@/db", () => ({ withPgClient: (fn: () => unknown) => fn() }));
vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({ RankTrackingRepository: mocks }),
);
vi.mock("@/server/features/rank-tracking/services/rankCheckRunGuards", () => ({
  failRunIfActive: mocks.failRunIfActive,
}));
vi.mock("@/server/workflows/rankCheckPaths", () => ({
  runQueuedCheck: mocks.runQueuedCheck,
  runProviderCheck: mocks.runProviderCheck,
  runLiveCheck: vi.fn(),
}));
vi.mock("@/server/workflows/rankCheckRetries", () => ({
  READ_WINDOW_MS: 0,
  retryRankChecks: vi.fn(),
}));
vi.mock("@/server/workflows/pgStep", () => ({
  // Like the engine, run() gets a rebuilt Error, never the thrown object.
  pgStep: async (
    _step: unknown,
    _name: string,
    _config: unknown,
    fn: () => unknown,
  ) => {
    try {
      return await fn();
    } catch (error) {
      throw new Error(
        error instanceof Error ? `${error.name}: ${error.message}` : "",
        { cause: error },
      );
    }
  },
}));
vi.mock("@/server/lib/dataforseo", () => ({
  createDataforseoClient: mocks.createDataforseoClient,
  MAX_GOTO_URLS_PER_REQUEST: 2,
  resolveGotoUrls: mocks.resolveGotoUrls,
}));
vi.mock("@/server/lib/posthog", () => ({
  captureServerEvent: mocks.captureServerEvent,
}));
vi.mock("@/server/billing/autumn", () => ({
  autumn: { check: mocks.autumnCheck },
}));
vi.mock("@/server/lib/runtime-env", () => ({
  isHostedServerAuthMode: mocks.isHostedServerAuthMode,
  getOptionalEnvValue: mocks.getOptionalEnvValue,
}));
vi.mock("@/server/email/onboarding-drip", () => ({
  sendCreditsExhaustedEvent: mocks.sendCreditsExhaustedEvent,
}));

const billingCustomer = {
  userId: "user_1",
  userEmail: "user@example.com",
  organizationId: "org_1",
  projectId: "project_1",
};

const activeRun = {
  id: "run_1",
  status: "running",
};

const payload = {
  runId: "run_1",
  configId: "config_1",
  billingCustomer,
  projectId: "project_1",
  domain: "example.com",
  locationCode: 2840,
  languageCode: "en",
  searchEngine: "google" as "google" | "yandex" | "baidu" | "bing",
  devices: "desktop" as "desktop" | "mobile" | "both",
  serpDepth: 10,
  trigger: "manual" as const,
};

function keywords(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `kw_${index}`,
    keyword: `keyword ${index}`,
  }));
}

function runWorkflow(
  overrides: Partial<typeof payload> & {
    maxCostCredits?: number;
    locationName?: string;
  },
) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the mocked base class does not inspect Worker constructor context
  const workflow = new RankCheckWorkflow({} as ExecutionContext, {} as Env);
  return workflow.run(
    {
      instanceId: "run_1",
      timestamp: new Date(),
      payload: { ...payload, ...overrides },
    },
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- workflow steps are executed directly by the pgStep mock
    {} as WorkflowStep,
  );
}

beforeEach(() => {
  mocks.runQueuedCheck.mockResolvedValue({ stragglers: [], timedOut: false });
});


describe("rank check workflow provider selection", () => {
  beforeEach(() => {
    mocks.getConfigById.mockResolvedValue({ isActive: true });
    mocks.getRunById.mockResolvedValue(activeRun);
    mocks.getSnapshotsForRun.mockResolvedValue([]);
    // Their prepare refuses to resurrect a stale run, so the run write must
    // report success here.
    mocks.updateRun.mockResolvedValue(true);
    mocks.getKeywordsForConfig.mockResolvedValue(keywords(3));
    mocks.isHostedServerAuthMode.mockResolvedValue(false);
    mocks.getOptionalEnvValue.mockImplementation(async (name: string) =>
      name === "SERPER_API_KEY" ? "serper-key" : undefined,
    );
    mocks.runProviderCheck.mockResolvedValue(undefined);
  });

  it("routes google checks to serper when its key is set", async () => {
    await runWorkflow({});

    expect(mocks.runProviderCheck).toHaveBeenCalledTimes(1);
    expect(mocks.runQueuedCheck).not.toHaveBeenCalled();
    // The metered DataForSEO client must not even be constructed.
    expect(mocks.createDataforseoClient).not.toHaveBeenCalled();
  });

  it("keeps city-level google trackers on the DataForSEO path even with serper", async () => {
    mocks.getOptionalEnvValue.mockImplementation(async (name: string) =>
      name === "DATAFORSEO_API_KEY"
        ? "dfs-key"
        : name === "SERPER_API_KEY"
          ? "serper-key"
          : undefined,
    );

    await runWorkflow({ locationName: "Austin,Texas,United States" });

    expect(mocks.runProviderCheck).not.toHaveBeenCalled();
    expect(mocks.runQueuedCheck).toHaveBeenCalledTimes(1);
  });

  it("fails a city-level google tracker when only serper is configured", async () => {
    await runWorkflow({ locationName: "Austin,Texas,United States" });

    expect(mocks.failRunIfActive).toHaveBeenCalledTimes(1);
    expect(mocks.failRunIfActive.mock.calls[0][1]).toContain(
      "DATAFORSEO_API_KEY",
    );
    expect(mocks.runProviderCheck).not.toHaveBeenCalled();
    expect(mocks.runQueuedCheck).not.toHaveBeenCalled();
  });

  it("fails the run instead of using an unconfigured DataForSEO when no provider key is set", async () => {
    mocks.getOptionalEnvValue.mockResolvedValue(undefined);

    await runWorkflow({});

    expect(mocks.failRunIfActive).toHaveBeenCalledTimes(1);
    expect(mocks.failRunIfActive.mock.calls[0][1]).toContain("SERPER_API_KEY");
    expect(mocks.failRunIfActive.mock.calls[0][1]).toContain(
      "DATAFORSEO_API_KEY",
    );
    expect(mocks.updateConfig).toHaveBeenCalledWith("config_1", "project_1", {
      lastSkipReason: "provider_not_configured",
    });
    // The metered DataForSEO client must never be constructed without its key.
    expect(mocks.createDataforseoClient).not.toHaveBeenCalled();
    expect(mocks.runQueuedCheck).not.toHaveBeenCalled();
  });

  it("logs the provider actually serving a yandex run, not the incumbent", async () => {
    mocks.getOptionalEnvValue.mockImplementation(async (name: string) =>
      name === "YANDEX_SEARCH_API_KEY"
        ? "yandex-key"
        : name === "YANDEX_FOLDER_ID"
          ? "folder"
          : undefined,
    );
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    // Read before mockRestore — restoring clears the spy's call log.
    let providerLine: string | undefined;
    try {
      await runWorkflow({ searchEngine: "yandex" });
      providerLine = logSpy.mock.calls
        .map((call) => String(call[0]))
        .find((line) => line.includes("loaded"));
    } finally {
      logSpy.mockRestore();
    }

    expect(providerLine).toContain("provider=yandex");
    expect(providerLine).not.toContain("dataforseo");
  });

  it("fails a non-google engine with no provider before any check", async () => {
    await runWorkflow({ searchEngine: "yandex" });

    expect(mocks.failRunIfActive).toHaveBeenCalledTimes(1);
    expect(mocks.updateConfig).toHaveBeenCalledWith("config_1", "project_1", {
      lastSkipReason: "provider_not_configured",
    });
    expect(mocks.runProviderCheck).not.toHaveBeenCalled();
    expect(mocks.runQueuedCheck).not.toHaveBeenCalled();
  });

  it("routes baidu checks to the brightdata adapter", async () => {
    mocks.getOptionalEnvValue.mockImplementation(async (name: string) =>
      name === "BRIGHTDATA_API_TOKEN" ? "token" : undefined,
    );

    await runWorkflow({ searchEngine: "baidu" });

    expect(mocks.runProviderCheck).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ id: "brightdata" }),
      "baidu",
    );
    expect(mocks.runQueuedCheck).not.toHaveBeenCalled();
  });
});

