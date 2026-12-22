// The per-mode row fetchers behind the research pipeline's provider dispatch:
// wildcard, auto blend, Google Ads, Wordstat, and explicit manual modes. Split
// out of research.ts to keep that file under the max-lines cap.
import type { BillingCustomerContext } from "@/server/billing/subscription";
import type { CreditFeature } from "@/shared/billing-credit-features";
import type { KeywordResearchRow } from "@/types/keywords";
import type { ResolvedResearchKeywordsInput } from "@/types/schemas/keywords";
import { escapeLikeTerm, joinClauses } from "@/server/lib/dataforseo/filters";
import { wildcardAnchor } from "@/shared/keyword-wildcard";
import { interleaveRows, type EnrichedKeyword } from "./helpers";
import {
  fetchGoogleAdsResearchRows,
  fetchResearchRowsBySource,
  fetchWordstatResearchRows,
} from "./research-data";
import {
  MIN_NON_SEED_FOR_AUTO,
  countNonSeedKeywords,
  type KeywordMode,
  type KeywordSource,
  type ResearchSource,
} from "./selection";

export type ResearchResult = {
  rows: KeywordResearchRow[];
  source: ResearchSource;
  usedFallback: boolean;
};

async function fetchRowsFromSource(
  source: KeywordSource,
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
  billingCustomer: BillingCustomerContext,
  opts: {
    creditFeature?: CreditFeature;
    resultLimit?: number;
    filters?: unknown[];
  } = {},
): Promise<EnrichedKeyword[]> {
  return fetchResearchRowsBySource(
    {
      source,
      seedKeyword,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      resultLimit: opts.resultLimit ?? input.resultLimit,
      includeClickstreamData: input.clickstream,
      ignoreSynonyms: !input.groupKeywords,
      creditFeature: opts.creditFeature,
      ...(opts.filters ? { filters: opts.filters } : {}),
    },
    billingCustomer,
  );
}

/**
 * Auto blends phrase-match suggestions with category-level ideas, half the
 * limit each. Neither works as a sole default: suggestions miss sibling head
 * terms ("respite care" for "caregiving") and ideas drift toward generic
 * category terms. The old related-first behavior is worse than both — its
 * depth-3 "people also search for" graph is tiny for broad seeds and full of
 * SERP-adjacency noise — so related is only a fallback for obscure seeds
 * where the blend comes back thin.
 */
export async function fetchWildcardRows(
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
  billingCustomer: BillingCustomerContext,
  creditFeature?: CreditFeature,
): Promise<ResearchResult> {
  const pattern = seedKeyword
    .replace(/\s+/g, " ")
    .replace(/\*+/g, "*")
    .split("*")
    .map(escapeLikeTerm)
    .join("%");
  const filters = joinClauses(
    [pattern, `${pattern} %`, `% ${pattern}`, `% ${pattern} %`].map((value) => [
      "keyword",
      "like",
      value,
    ]),
    "or",
  );
  const rows = await fetchRowsFromSource(
    "suggestions",
    input,
    wildcardAnchor(seedKeyword),
    billingCustomer,
    { creditFeature, filters },
  );
  return { rows, source: "suggestions", usedFallback: false };
}

export async function fetchAutoRows(
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
  billingCustomer: BillingCustomerContext,
  creditFeature?: CreditFeature,
): Promise<ResearchResult> {
  const blendOpts = {
    creditFeature,
    resultLimit: Math.ceil(input.resultLimit / 2),
  };
  // Settled, not Promise.all: each call meters its own DataForSEO spend, and
  // workerd cancels in-flight I/O once a response is sent, so throwing while
  // the sibling call is mid-flight can drop its billing write.
  const [suggestions, ideas] = await Promise.allSettled([
    fetchRowsFromSource(
      "suggestions",
      input,
      seedKeyword,
      billingCustomer,
      blendOpts,
    ),
    fetchRowsFromSource(
      "ideas",
      input,
      seedKeyword,
      billingCustomer,
      blendOpts,
    ),
  ]);
  if (suggestions.status === "rejected") {
    if (ideas.status === "rejected") {
      console.warn("keywords.research.ideas-leg failed:", ideas.reason);
    }
    throw suggestions.reason;
  }
  if (ideas.status === "rejected") throw ideas.reason;
  const blended = interleaveRows(
    suggestions.value,
    ideas.value,
    input.resultLimit,
  );

  if (countNonSeedKeywords(blended, seedKeyword) >= MIN_NON_SEED_FOR_AUTO) {
    return { rows: blended, source: "blended", usedFallback: false };
  }

  const related = await fetchRowsFromSource(
    "related",
    input,
    seedKeyword,
    billingCustomer,
    {
      creditFeature,
    },
  );

  return {
    rows: interleaveRows(blended, related, input.resultLimit),
    source: "blended",
    usedFallback: true,
  };
}

export async function fetchGoogleAdsRows(
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
  billingCustomer: BillingCustomerContext,
  creditFeature?: CreditFeature,
): Promise<ResearchResult> {
  const rows = await fetchGoogleAdsResearchRows(
    {
      seedKeyword,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      resultLimit: input.resultLimit,
      creditFeature,
    },
    billingCustomer,
  );

  return { rows, source: "google_ads", usedFallback: false };
}

/**
 * Russia rows: Wordstat top requests containing the seed. locationName on a
 * wordstat request carries the Yandex region id (region picker convention) —
 * regional demand is served directly by Wordstat, not by a local overlay.
 */
export async function fetchWordstatRows(
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
): Promise<ResearchResult> {
  const rows = await fetchWordstatResearchRows({
    seedKeyword,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    resultLimit: input.resultLimit,
    region: input.locationName,
  });
  return { rows, source: "wordstat", usedFallback: false };
}

export async function fetchManualRows(
  mode: Exclude<KeywordMode, "auto">,
  input: ResolvedResearchKeywordsInput,
  seedKeyword: string,
  billingCustomer: BillingCustomerContext,
  creditFeature?: CreditFeature,
): Promise<ResearchResult> {
  const rows = await fetchRowsFromSource(
    mode,
    input,
    seedKeyword,
    billingCustomer,
    {
      creditFeature,
    },
  );
  return { rows, source: mode, usedFallback: false };
}
