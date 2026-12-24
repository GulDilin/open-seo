import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, XAxis, YAxis } from "recharts";
import { CardShell } from "@/client/components/CardShell";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/client/components/ui/chart";
import { Skeleton } from "@/client/components/ui/skeleton";
import { moreDetailsClass } from "@/client/features/dashboard/cardParts";
import { MetricRow } from "@/client/features/dashboard/DashboardMetrics";
import {
  rankVisibilityEngineTrends,
  rankVisibilityMetrics,
} from "@/client/features/dashboard/rankVisibility";
import { RANK_VISIBILITY_BUCKETS } from "@/client/features/rank-tracking/RankVisibilityChart";
import { formatDayLabel } from "@/client/lib/day-label";
import { getRankVisibilitySnapshot } from "@/serverFunctions/rank-tracking";

const bucketChartConfig: ChartConfig = Object.fromEntries(
  RANK_VISIBILITY_BUCKETS.map((bucket) => [
    bucket.key,
    { label: bucket.label, color: bucket.color },
  ]),
);

/** One engine's compact position distribution: the same stacked buckets the
 *  rank-tracking page charts, shrunk for the card — no axes, no toggles, the
 *  exact values live in the tooltip. */
function EngineVisibilityChart({
  points,
}: {
  points: Array<{
    day: string;
    top1: number;
    top2to5: number;
    top6to10: number;
    top11to50: number;
  }>;
}) {
  return (
    <ChartContainer config={bucketChartConfig} className="h-28 w-full">
      <AreaChart
        data={points.map((point) => ({
          date: point.day,
          top1: point.top1,
          top2to5: point.top2to5,
          top6to10: point.top6to10,
          top11to50: point.top11to50,
        }))}
        margin={{ top: 4, right: 2, bottom: 0, left: 2 }}
      >
        <XAxis dataKey="date" hide />
        <YAxis hide domain={[0, "auto"]} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(label: unknown) =>
                typeof label === "string" ? formatDayLabel(label) : ""
              }
            />
          }
        />
        {RANK_VISIBILITY_BUCKETS.map((bucket) => (
          <Area
            key={bucket.key}
            type="monotone"
            dataKey={bucket.key}
            stackId="positions"
            stroke={`var(--color-${bucket.key})`}
            fill={`var(--color-${bucket.key})`}
            fillOpacity={0.7}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    </ChartContainer>
  );
}

/** The project's own "keywords in top" card on the dashboard Overview: how
 *  many tracked keywords rank in the top 3, 10 and 50 (the device follows
 *  the active trackers), how each bucket moved since the previous window,
 *  and one compact position-distribution chart per search engine — the same
 *  stacked bands the rank-tracking page charts, each sampled at its own
 *  engine's check frequency. First-party data, so the card always renders and
 *  degrades itself — no tracked keywords yet shows the setup pitch, a failed
 *  query the error text. */
export function DashboardRankVisibility({ projectId }: { projectId: string }) {
  const query = useQuery({
    queryKey: ["rankVisibility", projectId],
    queryFn: () => getRankVisibilitySnapshot({ data: { projectId } }),
    staleTime: 10 * 60_000,
  });
  const data = query.data;
  const engineTrends = data ? rankVisibilityEngineTrends(data.trend) : [];
  // A one-point chart draws nothing, so an engine's chart waits for its
  // second check.
  const chartedEngines = engineTrends.filter(
    (engine) => engine.points.length >= 2,
  );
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
          {chartedEngines.length > 0 ? (
            <>
              {chartedEngines.map((engine) => (
                <div key={engine.searchEngine} className="space-y-1">
                  <p className="text-xs font-medium">{engine.label}</p>
                  <EngineVisibilityChart points={engine.points} />
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {RANK_VISIBILITY_BUCKETS.map((bucket) => (
                  <span
                    key={bucket.key}
                    className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                  >
                    <span
                      aria-hidden
                      className="size-2 rounded-sm"
                      style={{ backgroundColor: bucket.color }}
                    />
                    {bucket.label}
                  </span>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Tracked keywords per top band, per engine — last{" "}
                {data.trendDays} days.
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
