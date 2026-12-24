import { afterEach, describe, expect, it, vi } from "vitest";

// The carry-forward builds the calendar day list from the clock — restored
// after each test so unrelated suites keep the real time.
afterEach(() => vi.useRealTimers());
import type { z } from "zod";
import { getRankVisibilitySnapshot } from "./rank-tracking";

// Only the repository seam the visibility snapshot reads; the module's other
// collaborators are never reached.
const mocks = vi.hoisted(() => ({
  // The handler reads only `devices`, so the fixture rows carry just that.
  getConfigsForProject:
    vi.fn<
      (
        projectId: string,
      ) => Promise<{ devices: "both" | "desktop" | "mobile" }[]>
    >(),
  getProjectVisibilitySnapshot: vi.fn<
    (input: {
      projectId: string;
      device: "desktop" | "mobile";
      asOf?: string;
    }) => Promise<{
      tracked: number;
      top3: number;
      top10: number;
      top50: number;
    }>
  >(),
  getProjectTrend: vi.fn<
    (input: {
      projectId: string;
      device: "desktop" | "mobile";
      sinceDays: number;
    }) => Promise<
      Array<{
        configId: string;
        searchEngine: "google" | "yandex" | "baidu" | "bing";
        day: string;
        total: unknown;
        pages: unknown;
        top1: unknown;
        top2to5: unknown;
        top6to10: unknown;
        top11to50: unknown;
        keywordsTotal: unknown;
      }>
    >
  >(),
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/serverFunctions/middleware", () => ({
  requireProjectContext: [],
  requireAuthenticatedContext: [],
}));
vi.mock("@/server/lib/posthog", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/server/email/onboarding-drip", () => ({
  markOnboardingMilestone: vi.fn(),
}));
vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({
    RankTrackingRepository: {
      getConfigsForProject: mocks.getConfigsForProject,
      getProjectVisibilitySnapshot: mocks.getProjectVisibilitySnapshot,
      getProjectTrend: mocks.getProjectTrend,
    },
  }),
);
// Bare handler alongside the validator chain: rank-tracking.ts also defines a
// validator-less server function (getScheduledRankChecksPaused).
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware: () => ({
      validator: (schema: z.ZodType) => ({
        handler:
          (
            handler: (input: {
              data: unknown;
              context: { projectId: string };
            }) => unknown,
          ) =>
          ({ data }: { data: unknown }) =>
            handler({
              data: schema.parse(data),
              context: { projectId: "authorized-project" },
            }),
      }),
      handler:
        (
          handler: (input: {
            data: unknown;
            context: { projectId: string };
          }) => unknown,
        ) =>
        ({ data }: { data: unknown }) =>
          handler({
            data,
            context: { projectId: "authorized-project" },
          }),
    }),
  }),
}));

const projectId = "30535b8f-7b5b-4d82-8d97-2dc11184d3aa";

/** The devices both visibility queries ran with — current, then previous. */
const queriedDevices = () =>
  mocks.getProjectVisibilitySnapshot.mock.calls.map(([input]) => input.device);

/** One carried-forward trend row of the mocked google tracker. */
function trendRow(day: string) {
  return {
    day,
    searchEngine: "google",
    total: 4,
    pages: 2,
    top1: 1,
    top2to5: 1,
    top6to10: 2,
    top11to50: 0,
    notInTop50: 0,
    notChecked: 1,
    keywordsTotal: 5,
  };
}

describe("getRankVisibilitySnapshot", () => {
  it("follows a mobile-only tracker, so its positions reach the dashboard card", async () => {
    // The carry-forward builds the calendar day list from the clock — pin it.
    vi.useFakeTimers({ now: new Date("2026-12-24T12:00:00.000Z") });
    mocks.getConfigsForProject.mockResolvedValue([{ devices: "mobile" }]);
    mocks.getProjectVisibilitySnapshot
      .mockResolvedValueOnce({ tracked: 2, top3: 1, top10: 2, top50: 2 })
      .mockResolvedValueOnce({ tracked: 1, top3: 0, top10: 1, top50: 1 });
    // A string aggregate exercises the normalization on the way to the card;
    // the run sits mid-window so the carry-forward fills the days after it.
    mocks.getProjectTrend.mockResolvedValueOnce([
      {
        configId: "cfg_m",
        searchEngine: "google",
        day: "2026-12-20",
        total: 4,
        pages: 2,
        top1: "1",
        top2to5: 1,
        top6to10: 2,
        top11to50: 0,
        keywordsTotal: 5,
      },
    ]);

    const result = await getRankVisibilitySnapshot({ data: { projectId } });

    expect(mocks.getConfigsForProject).toHaveBeenCalledWith(
      "authorized-project",
    );
    expect(queriedDevices()).toEqual(["mobile", "mobile"]);
    expect(mocks.getProjectTrend).toHaveBeenCalledWith({
      projectId: "authorized-project",
      device: "mobile",
      sinceDays: 30,
    });
    // trendDays(30) spans 2026-11-24..2026-12-24; the tracker's only run is
    // 2026-12-20, so the series carries it through the last five days.
    expect(result).toEqual({
      sinceDays: 7,
      trendDays: 30,
      current: { tracked: 2, top3: 1, top10: 2, top50: 2 },
      previous: { tracked: 1, top3: 0, top10: 1, top50: 1 },
      trend: [
        trendRow("2026-12-20"),
        trendRow("2026-12-21"),
        trendRow("2026-12-22"),
        trendRow("2026-12-23"),
        trendRow("2026-12-24"),
      ],
    });
  });

  it("stays on desktop while any active tracker checks it", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      { devices: "mobile" },
      { devices: "both" },
    ]);
    const snapshot = { tracked: 4, top3: 2, top10: 3, top50: 4 };
    mocks.getProjectVisibilitySnapshot
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(snapshot);
    mocks.getProjectTrend.mockResolvedValueOnce([]);

    await getRankVisibilitySnapshot({ data: { projectId } });

    expect(queriedDevices()).toEqual(["desktop", "desktop"]);
    expect(mocks.getProjectTrend).toHaveBeenCalledWith(
      expect.objectContaining({ device: "desktop" }),
    );
  });
});
