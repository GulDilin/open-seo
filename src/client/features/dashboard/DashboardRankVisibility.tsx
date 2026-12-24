import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CardShell } from "@/client/components/CardShell";
import type { ChartConfig } from "@/client/components/ui/chart";
import { Skeleton } from "@/client/components/ui/skeleton";
import { moreDetailsClass } from "@/client/features/dashboard/cardParts";
import {
  MetricRow,
  TrendChart,
} from "@/client/features/dashboard/DashboardMetrics";
import {
  rankVisibilityEngineChart,
  rankVisibilityMetrics,
} from "@/client/features/dashboard/rankVisibility";
import { getRankVisibilitySnapshot } from "@/serverFunctions/rank-tracking";

/** The project's own "keywords in top" card on the dashboard Overview: how
 *  many tracked keywords rank in the top 3, 10 and 50 (the device follows
 *  the active trackers), how each bucket moved since the previous window,
 *  and a small trend chart with one top-10 line per search engine. First-party
 *  data, so the card always renders and degrades itself — no tracked keywords
 *  yet shows the setup pitch, a failed query the error text. */
export function DashboardRankVisibility({ projectId }: { projectId: string }) {
  const query = useQuery({
    queryKey: ["rankVisibility", projectId],
    queryFn: () => getRankVisibilitySnapshot({ data: { projectId } }),
    staleTime: 10 * 60_000,
  });
  const data = query.data;
  const chart = data
    ? rankVisibilityEngineChart(data.trend)
    : { series: [], data: [] as Array<Record<string, string | number>> };
  const trendChartConfig = Object.fromEntries(
    chart.series.map((line) => [
      line.key,
      { label: line.label, color: line.color },
    ]),
  ) as ChartConfig;
  return (
    <CardShell
      title="Rank tracking"
      action={
        <Link
          to="/p/$projectId/rank-tracking"
          params={{ projectId }}
          className={moreDetailsClass}
        >
          Open rank tracking
        </Link>
      }
    >
      {query.isError ? (
        <p className="text-sm text-muted-foreground">
          Couldn&rsquo;t load rank tracking data. Try again shortly.
        </p>
      ) : !data ? (
        <div className="flex flex-1 flex-col gap-4" aria-busy>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {[0, 1, 2].map((index) => (
              <div key={index} className="space-y-2">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="h-6 w-14" />
              </div>
            ))}
          </div>
          <Skeleton className="min-h-28 flex-1" />
        </div>
      ) : data.current.tracked === 0 ? (
        <p className="text-sm text-muted-foreground">
          No keywords are being tracked yet. Add keywords in{" "}
          <Link
            to="/p/$projectId/rank-tracking"
            params={{ projectId }}
            className="text-primary hover:underline"
          >
            rank tracking
          </Link>{" "}
          to see how many of them rank in the top 3, 10 and 50.
        </p>
      ) : (
        <div className="flex flex-1 flex-col gap-4">
          <MetricRow
            metrics={rankVisibilityMetrics(data.current, data.previous)}
          />
          {/* Weekly checks mean a month can hold a single point — a one-point
              line draws nothing, so the chart waits for two. */}
          {chart.data.length >= 2 ? (
            <>
              <TrendChart config={trendChartConfig} data={chart.data} />
              {chart.series.length > 1 ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {chart.series.map((line) => (
                    <span
                      key={line.key}
                      className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                    >
                      <span
                        aria-hidden
                        className="size-2 rounded-sm"
                        style={{ backgroundColor: line.color }}
                      />
                      {line.label}
                    </span>
                  ))}
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Keywords in the top 10 per engine over the last {data.trendDays}{" "}
                days.
              </p>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Not enough checks yet to draw a trend.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            How many tracked keywords rank in the top 3, 10 and 50 — change over
            the last {data.sinceDays} days.
          </p>
        </div>
      )}
    </CardShell>
  );
}
