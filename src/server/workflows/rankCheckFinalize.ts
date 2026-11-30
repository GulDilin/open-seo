// Rank check run finalization: flip the run to completed/failed from the DB
// state, name partial runs' unchecked keywords, and record the failure path.
// Split out of RankCheckWorkflow.ts to keep both files under the max-lines cap.
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import { failRunIfActive } from "@/server/features/rank-tracking/services/rankCheckRunGuards";
import { captureServerEvent } from "@/server/lib/posthog";
import { isErrorCode } from "@/shared/error-codes";
import type { RankTrackingConfig } from "@/types/schemas/rank-tracking";
import type { BillingCustomerContext } from "@/server/billing/subscription";

type RankCheckTrigger = "manual" | "scheduled";

type RankCheckParams = {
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
  trigger: RankCheckTrigger;
  keywordIds?: string[];
  maxCostCredits?: number;
};

async function finalizeRankCheckRun(input: {
  runId: string;
  configId: string;
  projectId: string;
  billingCustomer: BillingCustomerContext;
  trigger: RankCheckParams["trigger"];
  devices: RankCheckParams["devices"];
  keywords: Array<{ id: string; keyword: string }>;
  batchError: string | null;
}) {
  // If stale-cleanup already marked our run failed, don't overwrite that
  // decision with a completed status — a replacement run may already be
  // underway.
  const run = await RankTrackingRepository.getRunById(input.runId);
  const nowIso = new Date().toISOString();
  const markConfigChecked = () =>
    RankTrackingRepository.updateConfig(input.configId, input.projectId, {
      lastCheckedAt: nowIso,
      lastSkipReason: null,
    });
  // Only this workflow completes its run, so "completed" here means an earlier
  // attempt of this step got that far and then failed: finish its config write.
  if (run?.status === "completed") {
    await markConfigChecked();
    return;
  }
  if (!run || run.status === "failed") {
    console.warn(
      `[rank-check] ${input.runId} no longer active (status=${run?.status ?? "missing"}), skipping finalization`,
    );
    return;
  }

  // Snapshots were written incrementally by each batch step. Count from the
  // DB: a keyword is checked when any device has a snapshot, but the run is
  // partial when any device is missing one, so a lost device still shows.
  const snapshots = await RankTrackingRepository.getSnapshotsForRun(
    input.runId,
  );
  const keywordsChecked = new Set(snapshots.map((s) => s.trackingKeywordId))
    .size;
  const devices: Array<"desktop" | "mobile"> =
    input.devices === "both" ? ["desktop", "mobile"] : [input.devices];
  const checkedByDevice = devices.map((device) => ({
    device,
    count: new Set(
      snapshots
        .filter((s) => s.device === device)
        .map((s) => s.trackingKeywordId),
    ).size,
  }));

  const keywordsTotal = run.keywordsTotal || keywordsChecked;
  const isPartial = checkedByDevice.some((d) => d.count < keywordsTotal);

  const status =
    keywordsChecked === 0 && keywordsTotal > 0 ? "failed" : "completed";
  const checkedSummary =
    checkedByDevice.length > 1
      ? checkedByDevice
          .map(({ device, count }) => `${count} of ${keywordsTotal} ${device}`)
          .join(" and ")
      : `${keywordsChecked} of ${keywordsTotal}`;
  const errorMessage =
    status === "failed"
      ? (input.batchError ?? "No keywords could be checked.")
      : isPartial
        ? [
            `Checked ${checkedSummary} keyword(s).`,
            describeUnchecked(input.keywords, devices, snapshots),
          ]
            .filter(Boolean)
            .join(" ")
        : null;

  // Flipping status away from 'pending'/'running' is what releases the
  // partial-index slot for the next run. Stale-cleanup can still fail the run
  // between the read above and this write; its decision stands.
  const finalized = await RankTrackingRepository.updateRun(input.runId, {
    status,
    keywordsChecked,
    completedAt: nowIso,
    errorMessage,
  });
  if (!finalized) return;

  // Clear any previous skip reason on success. A failed run must not advance
  // lastCheckedAt — nothing was actually checked.
  // Note: nextCheckAt is NOT set here — the cron handler advances it eagerly
  // before starting the workflow to prevent retry storms.
  if (status === "completed") await markConfigChecked();

  // One-line summary per run, visible in Workers Logs.
  // Error text can echo vendor/user content — keep it one line and bounded.
  const errorSummary = errorMessage
    ? ` error="${errorMessage.replace(/\s+/g, " ").slice(0, 200)}"`
    : "";
  console.log(
    `[rank-check] ${input.runId} ${status} org=${input.billingCustomer.organizationId} project=${input.projectId} trigger=${input.trigger} keywords=${keywordsChecked}/${keywordsTotal}${errorSummary}`,
  );

  await captureServerEvent({
    distinctId: input.billingCustomer.userId,
    event: "rank_tracking:check_complete",
    organizationId: input.billingCustomer.organizationId,
    properties: {
      project_id: input.projectId,
      status,
      trigger: input.trigger,
      keywords_checked: keywordsChecked,
    },
  });
}

/** Names a partial run's unchecked keywords, so users see which ones failed. */
function describeUnchecked(
  keywords: Array<{ id: string; keyword: string }>,
  devices: Array<"desktop" | "mobile">,
  snapshots: Array<{ trackingKeywordId: string; device: string }>,
) {
  const checked = new Set(
    snapshots.map((s) => `${s.trackingKeywordId}:${s.device}`),
  );
  const unchecked = keywords.flatMap((kw) => {
    const missing = devices.filter((d) => !checked.has(`${kw.id}:${d}`));
    if (missing.length === 0) return [];
    // Name the device only when the other one got a result.
    return missing.length < devices.length
      ? [`"${kw.keyword}" (${missing[0]})`]
      : [`"${kw.keyword}"`];
  });
  if (unchecked.length === 0) return "";
  const shown = unchecked.slice(0, UNCHECKED_KEYWORDS_SHOWN).join(", ");
  const more = unchecked.length - UNCHECKED_KEYWORDS_SHOWN;
  return `Not checked: ${shown}${more > 0 ? ` and ${more} more` : ""}.`;
}

/** Keeps a partial run's message readable on a large tracker. */
const UNCHECKED_KEYWORDS_SHOWN = 10;

async function markRankCheckRunFailed(input: {
  runId: string;
  configId: string;
  projectId: string;
  billingCustomer: BillingCustomerContext;
  error: unknown;
}) {
  // run() catches the error the engine rebuilt from the failed step, never
  // the thrown object, with the message prefixed by the error's name. A
  // refusal's bare code under that prefix is what the run keeps, so the
  // credits card shows and the config can say why the check was skipped.
  const message =
    input.error instanceof Error ? input.error.message : "Unknown error";
  const bare = message.replace(/^\w+: /, "");
  const refusal = isErrorCode(bare) ? bare : null;
  await failRunIfActive(input.runId, refusal ?? message);

  if (refusal === "INSUFFICIENT_CREDITS") {
    await RankTrackingRepository.updateConfig(input.configId, input.projectId, {
      lastSkipReason: "insufficient_credits",
    });
  }

  await captureServerEvent({
    distinctId: input.billingCustomer.userId,
    event: "rank_tracking:check_complete",
    organizationId: input.billingCustomer.organizationId,
    properties: {
      project_id: input.projectId,
      status: "failed",
      // A code, not the message: provider errors can quote keywords or domains.
      error_code: refusal ?? "INTERNAL_ERROR",
    },
  });
}


export const rankCheckFinalize = {
  finalizeRankCheckRun,
  markRankCheckRunFailed,
};
