import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GscTokenError } from "@/server/lib/gscErrors";
import { YandexWebmasterApiError } from "@/server/lib/yandexWebmasterErrors";
import {
  EVENTS,
  IMPRESSION_ROWS,
  IN_SEARCH,
  INSPECTIONS,
  read,
  rowIndex,
} from "./indexStatusTestSupport";

// The repository under the service runs against real SQLite (my migration);
// only the GSC/Yandex clients, the connection repositories, and the audit
// repository are module-mocked.
/** Audit pages the fake latest audit contains: a bare string is a plain
 *  indexable 200 page, objects override the indexability fields the
 *  collectors read. */
type AuditPageSeed =
  | string
  | {
      url: string;
      isIndexable?: boolean;
      fetchClass?: "ok" | "blocked" | "rate_limited" | "error";
      canonicalUrl?: string | null;
    };

const state = vi.hoisted(() => {
  const gscMocks = {
    querySearchAnalytics: vi.fn<() => Promise<unknown[]>>(),
    inspectUrl: vi.fn<(siteUrl: string, url: string) => Promise<unknown>>(),
  };
  const yandexMocks = {
    getInSearchSamples:
      vi.fn<
        (
          hostId: string,
          input: { limit: number; offset: number },
        ) => Promise<unknown>
      >(),
    getSearchEventSamples:
      vi.fn<
        (
          hostId: string,
          input: { limit: number; offset: number },
        ) => Promise<unknown>
      >(),
  };
  return {
    database: null as DatabaseSync | null,
    gscConnection: null as { siteUrl: string } | null,
    yandexConnection: null as {
      projectId: string;
      hostId: string;
      hostUrl: string;
      connectedByUserId: string;
      yandexAccountId: string | null;
    } | null,
    auditPages: null as AuditPageSeed[] | null,
    gscMocks,
    yandexMocks,
  };
});

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/db", () => ({
  db: drizzle(async (query, params, method) => {
    if (!state.database) throw new Error("Database not initialized");
    const statement = state.database.prepare(query);
    const values = params.map((value: unknown): SQLInputValue => {
      if (
        value === null ||
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "bigint"
      )
        return value;
      throw new Error("Unexpected SQL parameter");
    });
    if (method === "run") {
      statement.run(...values);
      return { rows: [] };
    }
    return { rows: statement.all(...values).map((row) => Object.values(row)) };
  }),
}));
// The repository bulk-writes through executeInBatches; route its statements
// through the same mocked `@/db` proxy so they hit the real test SQLite.
vi.mock("@/db/runBatch", async () => {
  const { db } = await import("@/db");
  return {
    runBatch: async (
      build: (tx: unknown) => readonly Promise<unknown>[],
    ): Promise<void> => {
      for (const statement of build(db)) await statement;
    },
    executeInBatches: async <T>(
      items: T[],
      buildStatement: (tx: unknown, item: T) => Promise<unknown>,
    ): Promise<void> => {
      for (const item of items) await buildStatement(db, item);
    },
  };
});
vi.mock("@/server/lib/gscClient", () => ({
  createGscClient: () => state.gscMocks,
}));
vi.mock("@/server/lib/yandexWebmasterClient", () => ({
  createYandexWebmasterClient: () => state.yandexMocks,
}));
vi.mock("@/server/features/gsc/repositories/GscConnectionRepository", () => ({
  GscConnectionRepository: {
    getByProjectId: () => Promise.resolve(state.gscConnection),
  },
}));
vi.mock(
  "@/server/features/yandex/repositories/YandexConnectionRepository",
  () => ({
    YandexConnectionRepository: {
      getByProjectId: () => Promise.resolve(state.yandexConnection),
    },
  }),
);
vi.mock("@/server/features/audit/repositories/AuditRepository", () => ({
  AuditRepository: {
    getLatestAuditForProject: () =>
      Promise.resolve(state.auditPages === null ? null : { id: "a1" }),
    getPagesForAudit: () =>
      Promise.resolve(
        (state.auditPages ?? []).map((page) => {
          const record = typeof page === "string" ? { url: page } : page;
          return {
            isIndexable: true,
            fetchClass: "ok",
            canonicalUrl: null,
            ...record,
          };
        }),
      ),
    hasPagesForAudit: () =>
      Promise.resolve((state.auditPages ?? []).length > 0),
  },
}));

function connectBoth() {
  state.gscConnection = { siteUrl: "sc-domain:site.example" };
  state.yandexConnection = {
    projectId: "p1",
    hostId: "https:site.example:443",
    hostUrl: "https://site.example/",
    connectedByUserId: "u1",
    yandexAccountId: "ya-1",
  };
}

beforeEach(() => {
  state.database?.close();
  state.database = new DatabaseSync(":memory:");
  state.database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (id text PRIMARY KEY);
    INSERT INTO projects VALUES ('p1');
  `);
  state.database.exec(
    readFileSync("drizzle/sqlite/0066_mighty_marvel_boy.sql", "utf8"),
  );
  state.gscConnection = null;
  state.yandexConnection = null;
  state.auditPages = null;
  state.gscMocks.querySearchAnalytics.mockResolvedValue(IMPRESSION_ROWS);
  state.gscMocks.inspectUrl.mockImplementation(async (_siteUrl, url) => ({
    indexStatusResult: INSPECTIONS[url] ?? null,
  }));
  state.yandexMocks.getInSearchSamples.mockResolvedValue({
    count: IN_SEARCH.length,
    samples: IN_SEARCH,
  });
  state.yandexMocks.getSearchEventSamples.mockResolvedValue({
    count: EVENTS.length,
    samples: EVENTS,
  });
});

describe("IndexStatusService.getIndexStatus", () => {
  it("serves reads from storage and collects only on force", async () => {
    connectBoth();

    // First load: nothing collected yet, so the payload is stale — but the
    // read itself never touches the engines (the client refreshes in the
    // background).
    const first = await read({});
    expect(first.google.connected).toBe(true);
    expect(first.yandex.connected).toBe(true);
    expect(first.stale).toBe(true);
    expect(first.totals.pages).toBe(0);
    expect(state.gscMocks.querySearchAnalytics).not.toHaveBeenCalled();
    expect(state.yandexMocks.getInSearchSamples).not.toHaveBeenCalled();

    const forced = await read({ force: true });
    expect(forced.stale).toBe(false);
    expect(forced.google.lastCollectedAt).not.toBeNull();
    expect(forced.yandex.lastCollectedAt).not.toBeNull();
    expect(forced.totals.pages).toBeGreaterThan(0);
    expect(state.gscMocks.querySearchAnalytics).toHaveBeenCalledTimes(1);
    expect(state.yandexMocks.getInSearchSamples).toHaveBeenCalledTimes(1);

    state.gscMocks.querySearchAnalytics.mockClear();
    state.gscMocks.inspectUrl.mockClear();
    state.yandexMocks.getInSearchSamples.mockClear();
    state.yandexMocks.getSearchEventSamples.mockClear();
    const again = await read({});
    expect(again.stale).toBe(false);
    expect(again.totals.pages).toBeGreaterThan(0);
    expect(state.gscMocks.querySearchAnalytics).not.toHaveBeenCalled();
    expect(state.gscMocks.inspectUrl).not.toHaveBeenCalled();
    expect(state.yandexMocks.getInSearchSamples).not.toHaveBeenCalled();
    expect(state.yandexMocks.getSearchEventSamples).not.toHaveBeenCalled();
  });

  it("does not report stale when nothing is connected and no audit exists", async () => {
    const result = await read({});
    expect(result.stale).toBe(false);
  });

  it("reports stale for an audit with pages until a collect settles it", async () => {
    state.auditPages = ["https://site.example/audit-only"];

    const first = await read({});
    expect(first.stale).toBe(true);

    await read({ force: true });
    expect((await read({})).stale).toBe(false);
  });

  it("ignores an audit without pages when deciding staleness", async () => {
    // An audit row exists but has not produced pages yet (still running).
    state.auditPages = [];

    const result = await read({});
    expect(result.stale).toBe(false);
  });

  it("maps inspections, impressions, and Yandex samples into verdicts", async () => {
    connectBoth();
    // A second inspected page that reaches Google via impressions too.
    state.gscMocks.querySearchAnalytics.mockResolvedValue([
      IMPRESSION_ROWS[0],
      {
        keys: ["https://site.example/inspected-blocked"],
        clicks: 0,
        impressions: 3,
        ctr: 0,
        position: 8,
      },
    ]);

    const rows = rowIndex(await read({ force: true }));
    expect(
      rows.get("https://site.example/indexed-by-impressions")?.google,
    ).toMatchObject({ status: "likely_indexed", evidence: "gsc_impressions" });
    expect(
      rows.get("https://site.example/inspected-blocked")?.google,
    ).toMatchObject({
      status: "not_indexed",
      reason: "Excluded by 'noindex' tag",
      evidence: "url_inspection",
    });
    expect(
      rows.get("https://site.example/removed-duplicate")?.yandex,
    ).toMatchObject({
      status: "not_indexed",
      reason: "Duplicates a page already in search",
    });
    // Trailing slash normalized: the Yandex sample and the GSC impressions row
    // are the same page, and in-search beats the removal event.
    expect(
      rows.get("https://site.example/in-search-and-removed")?.yandex,
    ).toMatchObject({ status: "indexed", evidence: "yandex_in_search" });
  });

  it("keeps a stored inspection over a newer impressions heuristic", async () => {
    connectBoth();
    await read({ force: true });
    // Age the collectors out so the next read re-collects.
    state.database!.exec(
      "UPDATE index_status_runs SET collected_at = '2000-01-01T00:00:00.000Z'",
    );
    state.gscMocks.inspectUrl.mockClear();

    const rows = rowIndex(await read({ force: true }));
    // Still inspected (fresh TTL) and not re-inspected, nor downgraded to the
    // impressions heuristic even though the page still has impressions.
    expect(
      rows.get("https://site.example/inspected-pass")?.google,
    ).toMatchObject({
      status: "indexed",
      evidence: "url_inspection",
    });
    const inspectedUrls = state.gscMocks.inspectUrl.mock.calls.map(
      ([, url]) => url,
    );
    expect(inspectedUrls).not.toContain("https://site.example/inspected-pass");
  });

  it("caps inspections per collect", async () => {
    connectBoth();
    state.gscMocks.querySearchAnalytics.mockResolvedValue(
      Array.from({ length: 80 }, (_, i) => ({
        keys: [`https://site.example/many-${i}`],
        clicks: 0,
        impressions: 1,
        ctr: 0,
        position: 1,
      })),
    );
    state.gscMocks.inspectUrl.mockResolvedValue({
      indexStatusResult: { verdict: "PASS", coverageState: "Indexed" },
    });

    const result = await read({ force: true });
    expect(result.totals.inspected).toBe(50);
    expect(state.gscMocks.inspectUrl).toHaveBeenCalledTimes(50);
  });

  it("reports a dead grant as unavailable and a server error as collectError", async () => {
    connectBoth();
    await read({ force: true });
    state.database!.exec(
      "UPDATE index_status_runs SET collected_at = '2000-01-01T00:00:00.000Z'",
    );
    state.gscMocks.querySearchAnalytics.mockRejectedValue(
      new GscTokenError("Could not mint a Search Console access token"),
    );
    state.yandexMocks.getInSearchSamples.mockRejectedValue(
      new YandexWebmasterApiError(500, "Yandex Webmaster API error (500)."),
    );

    const result = await read({ force: true });
    expect(result.google.unavailableReason).toBe(
      "Could not mint a Search Console access token",
    );
    expect(result.google.collectError).toBeNull();
    expect(result.yandex.unavailableReason).toBeNull();
    expect(result.yandex.collectError).toBe(
      "Yandex Webmaster API error (500).",
    );
    // Stored verdicts survive both failures — one dead engine never blanks
    // the other's column.
    expect(result.totals.pages).toBeGreaterThan(0);
    expect(result.totals.inspected).toBeGreaterThan(0);
    expect(
      rowIndex(result).get("https://site.example/inspected-pass")?.google,
    ).not.toBeNull();
  });

  it("filters to pages missing from at least one index", async () => {
    connectBoth();
    const all = await read({ force: true });
    expect(all.totalMatching).toBe(all.totals.pages);
    expect(all.totals.problems).toBeGreaterThan(0);

    const problems = await read({ problemsOnly: true });
    expect(problems.totalMatching).toBe(all.totals.problems);
    for (const row of problems.rows) {
      expect(
        row.google?.status === "not_indexed" ||
          row.yandex?.status === "not_indexed",
      ).toBe(true);
    }
  });

  it("presumes google absence for universe pages without impressions and surfaces them in problems", async () => {
    connectBoth();
    state.auditPages = [
      "https://site.example/audit-only",
      "javascript:alert(1)",
    ];

    const rows = rowIndex(await read({ force: true }));
    const auditRow = rows.get("https://site.example/audit-only");
    expect(auditRow).toBeDefined();
    expect(auditRow?.sources).toContain("audit_crawl");
    // Zero Google impressions over the window is the impressions heuristic's
    // complement: a named presumption of absence, not "no data", so the
    // problems-only filter can surface the page.
    expect(auditRow?.google).toMatchObject({
      status: "not_indexed",
      evidence: "gsc_no_impressions",
      reason: "No Google impressions in 90 days — presumably not indexed",
    });
    expect(auditRow?.yandex).toBeNull();
    // Non-http(s) schemes never enter the universe.
    expect(rows.get("javascript:alert(1)")).toBeUndefined();

    const problems = rowIndex(await read({ problemsOnly: true }));
    expect(problems.get("https://site.example/audit-only")).toBeDefined();
  });

  it("leaves audit pages the site does not offer to search engines out of the universe", async () => {
    connectBoth();
    state.auditPages = [
      "https://site.example/indexable",
      { url: "https://site.example/noindexed", isIndexable: false },
      { url: "https://site.example/failed", fetchClass: "error" },
      {
        url: "https://site.example/canonicalized",
        canonicalUrl: "https://site.example/indexable",
      },
    ];

    const rows = rowIndex(await read({ force: true }));
    expect(rows.get("https://site.example/indexable")).toBeDefined();
    // noindex, failed fetches, and cross-canonical pages are expected to be
    // out of the index: they never enter the universe, so they can neither
    // flood the problems list nor spend the inspection quota.
    expect(rows.get("https://site.example/noindexed")).toBeUndefined();
    expect(rows.get("https://site.example/failed")).toBeUndefined();
    expect(rows.get("https://site.example/canonicalized")).toBeUndefined();
  });

  it("prunes audit-sourced pages the latest audit no longer surfaces", async () => {
    connectBoth();
    // /indexed-by-impressions is known to the audit and to Search Console;
    // /audit-only only to the audit.
    state.auditPages = [
      "https://site.example/indexed-by-impressions",
      "https://site.example/audit-only",
    ];
    await read({ force: true });

    // The next collect reflects a fresh audit where /audit-only is gone.
    state.auditPages = ["https://site.example/other-page"];
    state.database!.exec(
      "UPDATE index_status_runs SET collected_at = '2000-01-01T00:00:00.000Z'",
    );
    const rows = rowIndex(await read({ force: true }));
    // The dropped audit-only page is gone instead of staying a permanent
    // "presumably not indexed" problem…
    expect(rows.get("https://site.example/audit-only")).toBeUndefined();
    // …and a page another source still vouches for survives the prune.
    expect(
      rows.get("https://site.example/indexed-by-impressions"),
    ).toBeDefined();
  });
});
