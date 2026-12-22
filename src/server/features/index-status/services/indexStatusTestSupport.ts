import { IndexStatusService } from "./IndexStatusService";

// Shared seed data and read helpers for the IndexStatusService tests; the
// module mocks and the SQLite harness live in the test file itself.

/** Two pages with Search Console impressions over the 90-day window. */
export const IMPRESSION_ROWS = [
  "/indexed-by-impressions",
  "/inspected-pass",
].map((path) => ({
  keys: [`https://site.example${path}`],
  clicks: 1,
  impressions: 10,
  ctr: 0.1,
  position: 5,
}));

export const INSPECTIONS: Record<
  string,
  { verdict?: string; coverageState?: string }
> = {
  "https://site.example/inspected-pass": {
    verdict: "PASS",
    coverageState: "Submitted and indexed",
  },
  "https://site.example/inspected-blocked": {
    verdict: "NEGATIVE",
    coverageState: "Excluded by 'noindex' tag",
  },
};

export const IN_SEARCH = [
  {
    url: "https://site.example/indexed-by-impressions/",
    lastAccess: "2026-11-01",
    title: "In search",
  },
  {
    url: "https://site.example/in-search-and-removed",
    lastAccess: "2026-11-01",
    title: null,
  },
];
const REMOVED_EVENT = (url: string) => ({
  url,
  event: "REMOVED_FROM_SEARCH" as const,
  excludedUrlStatus: "DUPLICATE",
  badHttpStatus: null,
  targetUrl: null,
  eventDate: "2026-11-10",
  lastAccess: "2026-11-10",
  title: null,
});
export const EVENTS = [
  REMOVED_EVENT("https://site.example/removed-duplicate"),
  REMOVED_EVENT("https://site.example/in-search-and-removed"),
];

export async function read(input: {
  problemsOnly?: boolean;
  pageSize?: number;
  force?: boolean;
}) {
  return IndexStatusService.getIndexStatus({
    projectId: "p1",
    problemsOnly: input.problemsOnly ?? false,
    page: 1,
    pageSize: input.pageSize ?? 100,
    force: input.force,
  });
}

export function rowIndex(result: Awaited<ReturnType<typeof read>>) {
  return new Map(result.rows.map((row) => [row.url, row]));
}
