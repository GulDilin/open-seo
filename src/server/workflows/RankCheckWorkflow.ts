import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { withPgClient } from "@/db";
import { yieldingStep } from "@/server/workflows/yieldingStep";
import {
  getUsageCreditsRemaining,
  type BillingCustomerContext,
} from "@/server/billing/subscription";
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import { failRunIfActive } from "@/server/features/rank-tracking/services/rankCheckRunGuards";
import {
  runProviderCheck,
  runQueuedCheck,
} from "@/server/workflows/rankCheckPaths";
import {
  READ_WINDOW_MS,
  retryRankChecks,
} from "@/server/workflows/rankCheckRetries";
import { resolveRunGotoUrls } from "@/server/workflows/rankCheckGotoUrls";
import { pgStep } from "@/server/workflows/pgStep";
import { resolveRunProvider } from "@/server/workflows/rankCheckProviderGate";
import { rankCheckFinalize } from "@/server/workflows/rankCheckFinalize";
import { serpProviderById } from "@/server/lib/seo-providers/routing";
import type { RankTrackingConfig } from "@/types/schemas/rank-tracking";
import { createDataforseoClient } from "@/server/lib/dataforseo";
import { sendCreditsExhaustedEvent } from "@/server/email/onboarding-drip";
import { describeError } from "@/server/lib/errors";
import {
  estimateRankCheckCredits,
  RANK_CHECK_DELAYED_ERROR,
  rankCheckCostApprovalError,
} from "@/shared/rank-tracking";
import { isHostedServerAuthMode } from "@/server/lib/runtime-env";

// These steps cost nothing and are safe to repeat: they touch our own rows,
// prepare's Autumn calls only read balances, and its credits email is sent
// once a day. So an engine failure on one attempt does not fail the run. The
// paid batch steps live in rankCheckPaths and run once.
const FREE_STEP_CONFIG = {
  retries: { limit: 2, delay: "10 seconds" as const },
  timeout: "2 minutes" as const,
};

interface RankCheckParams {
  runId: string;
  configId: string;
  billingCustomer: BillingCustomerContext;
  projectId: string;
  domain: string;
  locationCode: number;
  languageCode: string;
  searchEngine: RankTrackingConfig["searchEngine"];
  locationName?: string;
  devices: "both" | "desktop" | "mobile";
  serpDepth: number;
  trigger: "manual" | "scheduled";
  keywordIds?: string[];
  maxCostCredits?: number;
}

async function prepareRankCheckKeywords(input: {
  runId: string;
  configId: string;
  billingCustomer: BillingCustomerContext;
  devices: RankCheckParams["devices"];
  serpDepth: number;
  trigger: RankCheckParams["trigger"];
  keywordIds?: string[];
  maxCostCredits?: number;
}) {
  // If stale-cleanup marked our run failed before we got here, bail out
  // rather than resurrecting a superseded run.
  const started = await RankTrackingRepository.updateRun(input.runId, {
    status: "running",
  });
  if (!started) {
    throw new NonRetryableError(`Run ${input.runId} is no longer active`);
  }

  let trackingKeywords = await RankTrackingRepository.getKeywordsForConfig(
    input.configId,
  );

  if (input.keywordIds && input.keywordIds.length > 0) {
    const idSet = new Set(input.keywordIds);
    trackingKeywords = trackingKeywords.filter((kw) => idSet.has(kw.id));
  }

  // Refusals are not retried: a retry would only repeat them, and send the
  // credits email again.
  if (trackingKeywords.length === 0) {
    throw new NonRetryableError("No keywords to track");
  }

  const { costCredits } = estimateRankCheckCredits(
    trackingKeywords.map((kw) => kw.keyword),
    input.devices,
    input.serpDepth,
  );
  if (input.maxCostCredits != null && costCredits > input.maxCostCredits) {
    throw new NonRetryableError(
      rankCheckCostApprovalError(costCredits, input.maxCostCredits),
    );
  }

  // Verify the user has enough credits for the full check before starting.
  // The estimate is the worst case, so it covers every read.
  // A timed-out Autumn read throws here instead of reading as 0 credits, so
  // the step retries it rather than refusing a customer who has credits.
  if (await isHostedServerAuthMode()) {
    const credits = await getUsageCreditsRemaining(
      input.billingCustomer.organizationId,
    );
    const available = credits.monthlyRemaining + credits.topupRemaining;
    if (available < costCredits) {
      // A spent auto-reload budget is not running out: the credits are there,
      // only held back.
      if (!credits.topupBudgetReached) {
        await sendCreditsExhaustedEvent(input.billingCustomer);
      }
      // The code alone, so the run's saved error shows the credits card.
      throw new NonRetryableError("INSUFFICIENT_CREDITS");
    }
  }

  await RankTrackingRepository.updateRun(input.runId, {
    keywordsTotal: trackingKeywords.length,
  });

  return {
    keywords: trackingKeywords.map((kw) => ({
      id: kw.id,
      keyword: kw.keyword,
    })),
    readsEndAt: Date.now() + READ_WINDOW_MS,
  };
}

export class RankCheckWorkflow extends WorkflowEntrypoint<
  Env,
  RankCheckParams
> {
  async run(event: WorkflowEvent<RankCheckParams>, step: WorkflowStep) {
    // Scope a per-request Postgres client for this workflow invocation (no-op in
    // D1 mode). The socket is reclaimed when the invocation ends, so there is
    // nothing to tear down here.
    return withPgClient(() => this.runScoped(event, yieldingStep(step)));
  }

  private async runScoped(
    event: WorkflowEvent<RankCheckParams>,
    step: WorkflowStep,
  ) {
    const {
      runId,
      configId,
      billingCustomer,
      projectId,
      domain,
      locationCode,
      languageCode,
      // In-flight workflows started before the field existed carry no engine.
      searchEngine = "google" as RankTrackingConfig["searchEngine"],
      locationName,
      devices,
      serpDepth,
      trigger,
      keywordIds,
      maxCostCredits,
    } = event.payload;

    const providerId = await resolveRunProvider({
      runId,
      configId,
      projectId,
      searchEngine,
      locationCode,
      locationName,
    });
    if (providerId === null) return;

    try {
      // Guard: skip if config was archived after the workflow was triggered
      const configCheck = await pgStep(
        step,
        "check-active",
        FREE_STEP_CONFIG,
        async () => {
          const cfg = await RankTrackingRepository.getConfigById({
            configId,
            projectId,
          });
          return { isActive: cfg?.isActive ?? false };
        },
      );
      if (!configCheck.isActive) {
        await failRunIfActive(runId, "Config has been archived");
        return;
      }

      console.log(
        `[rank-check] ${runId} starting (trigger=${trigger}, devices=${devices})`,
      );

      const prepareResult = await pgStep(
        step,
        "prepare",
        FREE_STEP_CONFIG,
        async () =>
          prepareRankCheckKeywords({
            runId,
            configId,
            billingCustomer,
            devices,
            serpDepth,
            trigger,
            keywordIds,
            maxCostCredits,
          }),
      );

      const keywords = prepareResult.keywords;

      console.log(
        `[rank-check] ${runId} loaded ${keywords.length} keywords (provider=${providerId})`,
      );

      let batchError: string | null = null;

      try {
        const provider = serpProviderById(providerId);
        if (provider) {
          // Adapter path (serper google, yandex, brightdata baidu/bing): the
          // provider module reads its own credentials; locationName carries
          // the provider's region id for yandex. No metered DataForSEO
          // client is created.
          await runProviderCheck(
            step,
            {
              keywords,
              devices,
              serpDepth,
              domain,
              locationCode,
              languageCode,
              locationName,
              runId,
            },
            provider,
            searchEngine,
          );
        } else {
          const client = createDataforseoClient(billingCustomer);
          const checkContext = {
            client,
            keywords,
            devices,
            serpDepth,
            domain,
            locationCode,
            languageCode,
            locationName,
            runId,
          };
          // Shown only if no keyword gets a result: a run that got some reports
          // the rest as not checked.
          const firstRead = await runQueuedCheck(
            step,
            checkContext,
            prepareResult.readsEndAt,
          );
          if (firstRead.timedOut) batchError = RANK_CHECK_DELAYED_ERROR;
          await retryRankChecks(
            step,
            checkContext,
            configId,
            prepareResult.readsEndAt,
            firstRead.stragglers,
          );
        }
      } catch (error) {
        // Batch failure — snapshots for completed batches are already
        // persisted incrementally. Continue to finalization.
        batchError = error instanceof Error ? error.message : String(error);
        console.warn(`[rank-check] ${runId} partial failure: ${batchError}`);
      }

      try {
        await pgStep(step, "resolve-goto-urls", FREE_STEP_CONFIG, () =>
          resolveRunGotoUrls(runId),
        );
      } catch (error) {
        // The positions are saved and the goto links still work, so this
        // doesn't fail the run.
        console.warn(
          `[rank-check] ${runId} goto URLs not resolved: ${describeError(error)}`,
        );
      }

      await pgStep(step, "finalize", FREE_STEP_CONFIG, async () =>
        rankCheckFinalize.finalizeRankCheckRun({
          runId,
          configId,
          projectId,
          billingCustomer,
          trigger,
          devices,
          keywords,
          batchError,
        }),
      );
    } catch (error) {
      // Cloudflare resets the Workflow's Durable Object on a deploy or its own
      // restarts. The engine replays the run from its last finished step and
      // it completes normally, so this is a warning, not a failure.
      if (
        error instanceof Error &&
        error.message.includes("Durable Object reset because its code")
      ) {
        console.warn(`Rank check ${runId} interrupted: ${error.message}`);
      } else {
        console.error(
          `Rank check ${runId} failed: ${describeError(error)}`,
          error,
        );
      }
      // A retry after the body finished (an engine storage failure) sends the
      // failed event again; harmless.
      await pgStep(step, "mark-failed", FREE_STEP_CONFIG, async () =>
        rankCheckFinalize.markRankCheckRunFailed({
          runId,
          configId,
          projectId,
          billingCustomer,
          error,
        }),
      );
      throw error;
    }
  }
}
