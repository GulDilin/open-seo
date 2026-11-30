// The rank check provider gate: resolves one provider id per run before any
// paid call and fails the run with a named reason when the operator
// configured nothing, or google runs on a market the incumbent cannot serve.
// Split out of RankCheckWorkflow.ts to keep both files under the max-lines cap.
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import { failRunIfActive } from "@/server/features/rank-tracking/services/rankCheckRunGuards";
import { resolveSerpProvider } from "@/server/lib/seo-providers/routing";
import type { ProviderId } from "@/shared/search-engines";
import { getKeywordDataProvider } from "@/shared/keyword-locations";
import type { RankTrackingConfig } from "@/types/schemas/rank-tracking";

/**
 * Resolves the run's SERP provider and fails the run when none applies.
 * Returns the provider id, or null after the run was failed and the skip
 * reason recorded (the caller must stop).
 */
export async function resolveRunProvider(input: {
  runId: string;
  configId: string;
  projectId: string;
  searchEngine: RankTrackingConfig["searchEngine"];
  locationCode: number;
  locationName?: string;
}): Promise<ProviderId | null> {
  const {
    runId,
    configId,
    projectId,
    searchEngine,
    locationCode,
    locationName,
  } = input;

  // Provider gate before any paid call. One provider id per run, resolved
  // once and logged as resolved:
  // - non-google engines run on their own provider phases' adapters;
  // - country-level google follows the google chain (serper first, then the
  //   incumbent);
  // - city-level google needs sub-country geo only the incumbent serves
  //   (decisions §5), so serper is never consulted.
  // A run with NO configured provider fails here with the resolver's error
  // (which names the missing credentials) instead of falling through to the
  // DataForSEO client paths, which without DATAFORSEO_API_KEY would only
  // die mid-run on an opaque missing-env error — using a provider the
  // operator deliberately left unconfigured.
  let providerId: ProviderId | null = null;
  let providerError: string | null = null;
  try {
    providerId = await resolveSerpProvider(searchEngine, {
      cityLevel: searchEngine === "google" && !!locationName,
    });
  } catch (error) {
    providerError = error instanceof Error ? error.message : "Unknown error";
  }
  if (!providerId) {
    await failRunIfActive(
      runId,
      providerError ?? "No SERP provider configured for this tracker.",
    );
    await RankTrackingRepository.updateConfig(configId, projectId, {
      lastSkipReason: "provider_not_configured",
    });
    return null;
  }
  // Same gate as creation, for trackers made before credentials changed:
  // google on a market DataForSEO does not cover (Russia, China) must not
  // silently fall back to the incumbent — fail the run with the credential
  // named and mark the skip reason.
  if (
    searchEngine === "google" &&
    providerId !== "serper" &&
    ["wordstat", "none"].includes(getKeywordDataProvider(locationCode))
  ) {
    await failRunIfActive(
      runId,
      "Google tracking for this market requires SERPER_API_KEY (DataForSEO does not serve it).",
    );
    await RankTrackingRepository.updateConfig(configId, projectId, {
      lastSkipReason: "provider_not_configured",
    });
    return null;
  }
  return providerId;
}
