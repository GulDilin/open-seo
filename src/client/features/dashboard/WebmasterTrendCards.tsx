import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CardShell } from "@/client/components/CardShell";
import type { ChartConfig } from "@/client/components/ui/chart";
import { percentChange } from "@/client/components/MetricsTable";
import { formatCount } from "@/client/features/search-performance/SearchPerformanceColumns";
import { moreDetailsClass } from "@/client/features/dashboard/cardParts";
import {
  MetricRow,
  TrendChart,
} from "@/client/features/dashboard/DashboardMetrics";
import { getBingSearchTrend } from "@/serverFunctions/bingWebmaster";
import { getYandexSearchTrend } from "@/serverFunctions/yandexWebmaster";

const trendChartConfig = {
  clicks: { label: "Clicks", color: "var(--chart-1)" },
  impressions: { label: "Impressions", color: "var(--chart-2)" },
} satisfies ChartConfig;

/** Headline totals with the previous-window change, then the impressions and
 *  clicks lines — the GSC card's body with only what Yandex and Bing report. */
function WebmasterTrendBody({
  totals,
  prevTotals,
  trend,
  note,
  isFetching,
}: {
  totals: { clicks: number; impressions: number };
  prevTotals: { clicks: number; impressions: number } | null;
  trend: Array<{ date: string; impressions: number; clicks: number }>;
  note: string;
  isFetching: boolean;
}) {
  return (
    <div
      className={`flex flex-1 flex-col gap-4 transition-opacity ${isFetching ? "opacity-50" : ""}`}
    >
      <MetricRow
        metrics={[
          {
            label: "Clicks",
            value: formatCount(totals.clicks),
            change: percentChange(totals.clicks, prevTotals?.clicks ?? null),
            dotClass: "bg-chart-1",
          },
          {
            label: "Impressions",
            value: formatCount(totals.impressions),
            change: percentChange(
              totals.impressions,
              prevTotals?.impressions ?? null,
            ),
            dotClass: "bg-chart-2",
          },
        ]}
      />
      {trend.length > 0 ? (
        <TrendChart config={trendChartConfig} data={trend} />
      ) : (
        <p className="text-sm text-muted-foreground">
          No search data for this period yet.
        </p>
      )}
      <p className="text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

/** The Yandex impressions/clicks card on the dashboard Overview. Rendered only
 *  when a Yandex site is connected (the page's flag); a dead grant discovered
 *  by the trend call hides the card too — the Yandex page is where a reconnect
 *  happens. */
export function YandexTrendCard({ projectId }: { projectId: string }) {
  const query = useQuery({
    queryKey: ["yandexSearchTrend", projectId],
    queryFn: () => getYandexSearchTrend({ data: { projectId } }),
    staleTime: 10 * 60_000,
  });
  const data = query.data;
  if (!data?.connected) return null;
  return (
    <CardShell
      title="Yandex Webmaster"
      action={
        <Link
          to="/p/$projectId/yandex"
          params={{ projectId }}
          className={moreDetailsClass}
        >
          View Yandex queries
        </Link>
      }
    >
      {query.isError ? (
        <p className="text-sm text-muted-foreground">
          Couldn&rsquo;t load Yandex Webmaster data. Try again shortly.
        </p>
      ) : (
        <WebmasterTrendBody
          totals={data.totals}
          prevTotals={data.prevTotals}
          trend={data.trend}
          note={`Daily impressions and clicks Yandex reported for ${data.reportedDateFrom} to ${data.reportedDateTo} — Yandex finalizes data ~4 days late.`}
          isFetching={query.isFetching}
        />
      )}
    </CardShell>
  );
}

/** The Bing impressions/clicks card on the dashboard Overview — same
 *  connection rules as the Yandex card, on Bing's weekly buckets. */
export function BingTrendCard({ projectId }: { projectId: string }) {
  const query = useQuery({
    queryKey: ["bingSearchTrend", projectId],
    queryFn: () => getBingSearchTrend({ data: { projectId } }),
    staleTime: 10 * 60_000,
  });
  const data = query.data;
  if (!data?.connected) return null;
  return (
    <CardShell
      title="Bing Webmaster"
      action={
        <Link
          to="/p/$projectId/bing"
          params={{ projectId }}
          className={moreDetailsClass}
        >
          View Bing queries
        </Link>
      }
    >
      {query.isError ? (
        <p className="text-sm text-muted-foreground">
          Couldn&rsquo;t load Bing Webmaster data. Try again shortly.
        </p>
      ) : (
        <WebmasterTrendBody
          totals={data.totals}
          prevTotals={data.prevTotals}
          trend={data.trend}
          note="Weekly buckets — Bing updates query data weekly, so each point is one week."
          isFetching={query.isFetching}
        />
      )}
    </CardShell>
  );
}
