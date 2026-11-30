// The research pipeline's metric persistence: upserts the returned rows into
// the keyword metrics table after a research call. Split out of research.ts
// to keep that file under the max-lines cap.
import { KeywordResearchRepository } from "@/server/features/keywords/repositories/KeywordResearchRepository";
import type { EnrichedKeyword } from "./helpers";
import type { ResolvedResearchKeywordsInput } from "@/types/schemas/keywords";

function persistRows(
  input: ResolvedResearchKeywordsInput,
  rows: EnrichedKeyword[],
): Promise<void> {
  return Promise.all(
    rows.map((row) =>
      KeywordResearchRepository.upsertKeywordMetric({
        projectId: input.projectId,
        keyword: row.keyword,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        searchVolume: row.searchVolume,
        cpc: row.cpc,
        competition: row.competition,
        keywordDifficulty: row.keywordDifficulty,
        intent: row.intent,
        monthlySearchesJson: JSON.stringify(row.trend),
      }),
    ),
  ).then(
    () => undefined,
    (error: unknown) => {
      console.error("keywords.research.persist-metrics failed:", error);
    },
  );
}

export { persistRows };
