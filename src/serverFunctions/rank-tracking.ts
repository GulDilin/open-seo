/* eslint-disable max-lines -- every rank-tracking server function in one module: config CRUD, keyword ops, and the trend/summary/matrix reads share the project-context middleware and error mapping */
import { createServerFn } from "@tanstack/react-start";
import { waitUntil } from "cloudflare:workers";
import { z } from "zod";
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import { RankTrackingService } from "@/server/features/rank-tracking/services/RankTrackingService";
import { RankTrackingKeywordService } from "@/server/features/rank-tracking/services/RankTrackingKeywordService";
import { PanelKeywordSuggestions } from "@/server/features/rank-tracking/services/panelKeywordSuggestions";
import {
  buildProjectTrendSeries,
  buildProjectTrendSeriesByEngine,
  sumProjectTrendPerDay,
} from "@/server/features/rank-tracking/services/projectTrendSeries";
import { getLatestResults } from "@/server/features/rank-tracking/services/rankTrackingResults";
import { AppError, asAppError } from "@/server/lib/errors";
import { FeatureFlag, isFeatureFlagOn } from "@/server/lib/featureFlags";
import { captureServerEvent } from "@/server/lib/posthog";
import { syncAutoImportedKeywords } from "@/server/features/rank-tracking/services/autoKeywordImport";
import { markOnboardingMilestone } from "@/server/email/onboarding-drip";
import {
  requireAuthenticatedContext,
  requireProjectContext,
} from "@/serverFunctions/middleware";
import {
  getConfigsSchema,
  getPanelKeywordSuggestionsSchema,
  createConfigSchema,
  updateConfigSchema,
  triggerCheckSchema,
  getLatestResultsSchema,
  getLatestRunSchema,
  estimateCostSchema,
  addKeywordsSchema,
  removeKeywordsSchema,
  setKeywordsPinnedSchema,
  refreshMetricsSchema,
  getKeywordHistorySchema,
  getConfigTrendSchema,
  getProjectTrendSchema,
  getProjectSummarySchema,
  getPositionMatrixSchema,
  getDomainTrackerSummarySchema,
} from "@/types/schemas/rank-tracking";
import {
  toSummaryPoint,
  type RankProjectTrendPoint,
  type RankProjectSummary,
} from "@/shared/rank-tracking";

export interface RankKeywordHistoryPoint {
  device: "desktop" | "mobile";
  checkedAt: string;
  position: number | null;
}

interface RankConfigTrendPoint {
  runId: string;
  checkedAt: string;
  top3: number;
  top4to10: number;
  top11to20: number;
  notRanking: number;
  notChecked: number;
}

export interface RankPositionMatrixCell {
  runId: string;
  checkedAt: string;
  trackingKeywordId: string;
  position: number | null;
  /** False when the keyword was tracked but this run got no result for it. */
  checked: boolean;
}

async function requireConfig(configId: string, projectId: string) {
  const config = await RankTrackingRepository.getConfigById({
    configId,
    projectId,
  });
  if (!config) {
    throw new AppError("INTERNAL_ERROR", "Rank tracking config not found");
  }
  return config;
}

export const getRankTrackingConfigs = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getConfigsSchema)
  .handler(async ({ context }) => {
    return RankTrackingRepository.getConfigsForProject(context.projectId);
  });

/** Keyword suggestions from the project's connected site panels (Google Search
 *  Console + Yandex Webmaster). Empty sources — not an error — when no panel
 *  is connected, so the UI can show its connect hint. */
export const getPanelKeywordSuggestions = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getPanelKeywordSuggestionsSchema)
  .handler(async ({ data, context }) =>
    PanelKeywordSuggestions.get({
      projectId: context.projectId,
      domain: data.domain,
      engines: data.searchEngine ? [data.searchEngine] : undefined,
    }),
  );

export const getRankTrackingConfigSummaries = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getConfigsSchema)
  .handler(async ({ context }) => {
    return RankTrackingRepository.getConfigSummaries(context.projectId);
  });

export const getScheduledRankChecksPaused = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .handler(() => isFeatureFlagOn(FeatureFlag.PauseScheduledRankChecks));

export const createRankTrackingConfig = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(createConfigSchema)
  .handler(async ({ data, context }) => {
    const result = await RankTrackingService.createConfig({
      projectId: context.projectId,
      projectMarket: context.project,
      domain: data.domain,
      locationCode: data.locationCode,
      languageCode: data.languageCode,
      locationName: data.locationName,
      searchEngine: data.searchEngine,
      devices: data.devices,
      serpDepth: data.serpDepth,
      scheduleInterval: data.scheduleInterval,
      scheduleTime: data.scheduleTime,
      autoKeywordImport: data.autoKeywordImport,
    });

    // A tracker created with auto-import populates from the panels right
    // away, so the auto-check below already covers real keywords.
    if (data.autoKeywordImport) {
      try {
        await syncAutoImportedKeywords([
          { ...result, organizationId: context.organizationId },
        ]);
      } catch (err) {
        logAutoActionFailure("auto-import", err);
      }
    }

    // Re-adding an archived domain keeps its keywords, and the keyword step
    // then adds nothing new — so this is the only place its check can start.
    await runAutoCheck({
      configId: result.id,
      projectId: context.projectId,
      billingCustomer: context,
    });

    await markOnboardingMilestone(context, "rankTrackingSetUp");
    waitUntil(
      captureServerEvent({
        distinctId: context.userId,
        event: "rank_tracking:config_create",
        organizationId: context.organizationId,
        properties: {
          project_id: context.projectId,
          devices: data.devices ?? "both",
          schedule: data.scheduleInterval ?? "weekly",
        },
      }),
    );

    return result;
  });

export const updateRankTrackingConfig = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(updateConfigSchema)
  .handler(async ({ data, context }) => {
    await RankTrackingService.updateConfig(data.configId, context.projectId, {
      domain: data.domain,
      locationCode: data.locationCode,
      languageCode: data.languageCode,
      locationName: data.locationName,
      devices: data.devices,
      serpDepth: data.serpDepth,
      scheduleInterval: data.scheduleInterval,
      scheduleTime: data.scheduleTime,
      autoKeywordImport: data.autoKeywordImport,
      isActive: data.isActive,
    });
    return { success: true };
  });

export const triggerRankCheck = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(triggerCheckSchema)
  .handler(async ({ data, context }) => {
    const result = await RankTrackingService.triggerCheck({
      configId: data.configId,
      projectId: context.projectId,
      billingCustomer: context,
      keywordIds: data.keywordIds,
    });

    if (result.ok) {
      waitUntil(
        captureServerEvent({
          distinctId: context.userId,
          event: "rank_tracking:check_trigger",
          organizationId: context.organizationId,
          properties: {
            project_id: context.projectId,
            config_id: data.configId,
            run_id: result.runId,
          },
        }),
      );
    }

    return result;
  });

export const getLatestRankResults = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getLatestResultsSchema)
  .handler(async ({ data, context }) => {
    return getLatestResults(
      data.configId,
      context.projectId,
      data.comparePeriod,
    );
  });

export const getLatestRankRun = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getLatestRunSchema)
  .handler(async ({ data, context }) => {
    return RankTrackingService.getLatestRun(data.configId, context.projectId);
  });

export const estimateRankCheckCost = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(estimateCostSchema)
  .handler(async ({ data, context }) => {
    return RankTrackingService.estimateCost(
      data.configId,
      context.projectId,
      context.organizationId,
    );
  });

function logAutoActionFailure(action: string, err: unknown) {
  const appErr = asAppError(err);
  if (appErr?.code === "PAYMENT_REQUIRED") {
    console.info(`[rank-tracking] ${action} skipped: paid plan required`);
  } else if (appErr?.code === "INSUFFICIENT_CREDITS") {
    console.info(`[rank-tracking] ${action} skipped: insufficient credits`);
  } else {
    console.error(`[rank-tracking] ${action} failed:`, err);
  }
}

async function runAutoCheck(
  input: Parameters<typeof RankTrackingService.triggerAutoCheck>[0],
) {
  try {
    const result = await RankTrackingService.triggerAutoCheck(input);
    if (!result.ok && result.reason !== "no_keywords") {
      console.info("[rank-tracking] auto-check skipped: %s", result.reason);
    }
    return result;
  } catch (err) {
    logAutoActionFailure("auto-check", err);
    return null;
  }
}

export const addTrackingKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(addKeywordsSchema)
  .handler(async ({ data, context }) => {
    const result = await RankTrackingService.addKeywords(
      {
        configId: data.configId,
        projectId: context.projectId,
        organizationId: context.organizationId,
      },
      data.keywords,
      { kind: "direct_user_action" },
      data.matchCase,
    );

    const autoCheck =
      result.addedIds.length > 0
        ? await runAutoCheck({
            configId: data.configId,
            projectId: context.projectId,
            billingCustomer: context,
            keywordIds: result.addedIds,
          })
        : null;

    // Fetch keyword metrics (awaited so they're in the DB before client re-fetches)
    if (result.added > 0) {
      try {
        await RankTrackingService.refreshKeywordMetrics(
          data.configId,
          context.projectId,
          context,
        );
      } catch (err) {
        logAutoActionFailure("auto-metrics-refresh", err);
      }
    }

    return {
      ...result,
      checkTriggered: autoCheck?.ok ?? false,
      checkScheduledSoon:
        autoCheck?.ok === false && autoCheck.reason === "scheduled_soon",
    };
  });

export const removeTrackingKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(removeKeywordsSchema)
  .handler(async ({ data, context }) => {
    return RankTrackingService.removeKeywords(
      data.configId,
      context.projectId,
      data.keywordIds,
    );
  });

export const setTrackingKeywordsPinned = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(setKeywordsPinnedSchema)
  .handler(async ({ data, context }) => {
    return RankTrackingKeywordService.setKeywordsPinned(
      data.configId,
      context.projectId,
      data.keywordIds,
      data.pinned,
    );
  });

export const refreshTrackingKeywordMetrics = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(refreshMetricsSchema)
  .handler(async ({ data, context }) => {
    const result = await RankTrackingService.refreshKeywordMetrics(
      data.configId,
      context.projectId,
      context,
    );

    waitUntil(
      captureServerEvent({
        distinctId: context.userId,
        event: "rank_tracking:metrics_refresh",
        organizationId: context.organizationId,
        properties: {
          project_id: context.projectId,
          config_id: data.configId,
          updated: result.updated,
        },
      }),
    );

    return result;
  });

export const getRankKeywordHistory = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getKeywordHistorySchema)
  .handler(async ({ data, context }): Promise<RankKeywordHistoryPoint[]> => {
    await requireConfig(data.configId, context.projectId);
    return RankTrackingRepository.getKeywordHistory(
      data.configId,
      data.trackingKeywordId,
      data.sinceDays,
    );
  });

export const getRankConfigTrend = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getConfigTrendSchema)
  .handler(async ({ data, context }): Promise<RankConfigTrendPoint[]> => {
    await requireConfig(data.configId, context.projectId);
    const rows = await RankTrackingRepository.getConfigTrend(
      data.configId,
      data.device,
      data.sinceDays,
    );
    // SQLite sum()/count() can return strings; coerce and derive "not ranking"
    // (position > 20 or null) as the remainder of the checked keywords, and
    // "not checked" (the check failed, so no row) as the remainder of the
    // run's keywords, so the buckets cover every tracked keyword.
    return rows.map((row) => {
      const top3 = Number(row.top3) || 0;
      const top4to10 = Number(row.top4to10) || 0;
      const top11to20 = Number(row.top11to20) || 0;
      const total = Number(row.total) || 0;
      return {
        runId: row.runId,
        checkedAt: row.checkedAt,
        top3,
        top4to10,
        top11to20,
        notRanking: Math.max(0, total - top3 - top4to10 - top11to20),
        notChecked: Math.max(0, row.keywordsTotal - total),
      };
    });
  });

export const getRankPositionMatrix = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getPositionMatrixSchema)
  .handler(async ({ data, context }): Promise<RankPositionMatrixCell[]> => {
    await requireConfig(data.configId, context.projectId);
    return RankTrackingRepository.getPositionMatrix(
      data.configId,
      data.device,
      data.runLimit,
    );
  });

// The trend/summary point shapes live in shared (the domain overview's
// tracker summary renders them too).

/** The project-level visibility chart: one row per check day — the union of
 *  the in-scope trackers' run days — with every tracker carried forward from
 *  its latest full run on or before that day and summed across engines
 *  (engine/market filters). Sampling follows the data's own frequency, and
 *  the carry-forward keeps a slower tracker from vanishing between its
 *  checks, so the totals move with the rankings, not with the schedule. */
export const getRankProjectTrend = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getProjectTrendSchema)
  .handler(async ({ data, context }): Promise<RankProjectTrendPoint[]> => {
    // Cross-config days are keyed by the run's calendar date; configId is
    // already scoping ownership, but projectId re-asserts tenant bounds.
    const rows = await RankTrackingRepository.getProjectTrend({
      projectId: context.projectId,
      device: data.device,
      sinceDays: data.sinceDays,
      searchEngine: data.searchEngine,
      market:
        data.locationCode !== undefined
          ? {
              locationCode: data.locationCode,
              locationName: data.locationName ?? null,
            }
          : undefined,
    });
    // The series samples on the union of the in-scope trackers' check days —
    // the chart follows the data's own frequency, and each point aggregates
    // every tracker's latest known state.
    return sumProjectTrendPerDay(buildProjectTrendSeries(rows));
  });

/** Current-state numbers for the overview tiles: every keyword's latest
 *  known position across the project's active trackers — no history window,
 *  so the numbers show as soon as any check has run. */
export const getRankProjectSummary = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getProjectSummarySchema)
  .handler(async ({ data, context }): Promise<RankProjectSummary> => {
    const row = await RankTrackingRepository.getProjectSummary({
      projectId: context.projectId,
      device: data.device,
      searchEngine: data.searchEngine,
      market:
        data.locationCode !== undefined
          ? {
              locationCode: data.locationCode,
              locationName: data.locationName ?? null,
            }
          : undefined,
    });
    return toSummaryPoint(row);
  });

const getRankVisibilitySnapshotSchema = z.object({
  projectId: z.string().uuid(),
  sinceDays: z.number().int().positive().max(365).default(7),
  trendDays: z.number().int().positive().max(365).default(30),
});

/** The dashboard's "keywords in top" panel: the current cumulative buckets,
 *  the state `sinceDays` ago for the delta, and the per-engine trend for the
 *  card's small charts — each engine sampled on its own check days, its
 *  trackers carried forward within the engine so a slower tracker doesn't
 *  swing the engine's totals. The device follows the active trackers —
 *  desktop while any of them checks it, mobile only when every tracker is
 *  mobile-only — with a mobile-only tracker kept on its own device, so the
 *  card can't sit on an empty device view while its trackers hold positions.
 *  The engine/market switches belong to the rank-tracking page, not this
 *  panel. */
export const getRankVisibilitySnapshot = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getRankVisibilitySnapshotSchema)
  .handler(async ({ data, context }) => {
    const configs = await RankTrackingRepository.getConfigsForProject(
      context.projectId,
    );
    const device: "desktop" | "mobile" = configs.some(
      (config) => config.devices !== "mobile",
    )
      ? "desktop"
      : "mobile";

    const [current, previous, runs] = await Promise.all([
      RankTrackingRepository.getProjectVisibilitySnapshot({
        projectId: context.projectId,
        device,
      }),
      RankTrackingRepository.getProjectVisibilitySnapshot({
        projectId: context.projectId,
        device,
        // The state as of the cutoff: only snapshots strictly before it count.
        asOf: new Date(Date.now() - data.sinceDays * 86_400_000).toISOString(),
      }),
      // The raw per-tracker trend rows; each engine's series is built on its
      // own check days, so the card's charts follow each engine's frequency.
      RankTrackingRepository.getProjectTrend({
        projectId: context.projectId,
        device,
        sinceDays: data.trendDays,
      }),
    ]);
    return {
      sinceDays: data.sinceDays,
      trendDays: data.trendDays,
      current,
      // Nothing was checked at the cutoff yet — the UI renders a dash.
      previous: previous.tracked === 0 ? null : previous,
      trend: buildProjectTrendSeriesByEngine(runs),
    };
  });

/** The domain overview's per-engine tracker summary: visibility tiles, trend,
 *  and top ranking pages for every engine tracked on the project's own
 *  domain. Free first-party tracker data — independent of DataForSEO. */
export const getDomainTrackerSummary = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getDomainTrackerSummarySchema)
  .handler(async ({ data, context }) =>
    RankTrackingService.getDomainTrackerSummary({
      projectId: context.projectId,
      projectDomain: context.project?.domain ?? null,
      device: data.device,
      sinceDays: data.sinceDays,
    }),
  );
