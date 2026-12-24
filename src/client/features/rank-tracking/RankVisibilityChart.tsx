import { useMemo, useState } from "react";
import { Area, AreaChart } from "recharts";
import { cn } from "cn";
import {
  ChartGrid,
  ChartXAxis,
  ChartYAxis,
} from "@/client/components/ChartAxes";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/client/components/ui/chart";
import type {
  RankProjectSummary,
  RankProjectTrendPoint,
} from "@/shared/rank-tracking";
import {
  formatDateLabel,
  TIME_AXIS,
  TrendEmptyState,
} from "./RankTrackingTrendChart";

// The trend points also carry notInTop50 and notChecked, but only the ranked
// buckets are plotted: the unranked remainder drowned out the visible trend.
// Shared so other views (the dashboard card's per-engine mini charts) draw
// the same bands in the same colors.
export const RANK_VISIBILITY_BUCKETS = [
  { key: "top1", label: "Top 1", color: "#15803d" },
  { key: "top2to5", label: "2–5", color: "#16a34a" },
  { key: "top6to10", label: "6–10", color: "#2563eb" },
  { key: "top11to50", label: "11–50", color: "#f59e0b" },
] as const;

const chartConfig: ChartConfig = Object.fromEntries(
  RANK_VISIBILITY_BUCKETS.map((b) => [
    b.key,
    { label: b.label, color: b.color },
  ]),
);

/** Stacked keyword-visibility chart: one row per day of the given trend, with
 *  the honest empty states until two checks exist. Shared by the tracker
 *  dashboard and the domain overview's per-engine blocks. */
export function RankVisibilityChart({
  points,
}: {
  points: RankProjectTrendPoint[];
}) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const toggleBucket = (key: string) =>
    setHidden((prev) => {
      // Keep one series on, or the chart would be empty (same guard as
      // SearchPerformanceChart).
      if (!prev.has(key) && prev.size === RANK_VISIBILITY_BUCKETS.length - 1)
        return prev;
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const chartData = useMemo(
    () =>
      points.map((point) => ({
        checkedAt: Date.parse(`${point.day}T00:00:00Z`),
        ...point,
      })),
    [points],
  );

  if (chartData.length <= 1)
    return <TrendEmptyState checks={chartData.length} />;

  return (
    <>
      <ChartContainer config={chartConfig} className="h-[220px]">
        <AreaChart
          data={chartData}
          margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
        >
          <ChartGrid />
          <ChartXAxis {...TIME_AXIS} />
          <ChartYAxis allowDecimals={false} width={28} />
          <ChartTooltip
            content={<ChartTooltipContent labelFormatter={formatDateLabel} />}
          />
          {RANK_VISIBILITY_BUCKETS.map((b) => (
            <Area
              key={b.key}
              type="monotone"
              dataKey={b.key}
              stackId="positions"
              stroke={`var(--color-${b.key})`}
              fill={`var(--color-${b.key})`}
              fillOpacity={0.7}
              hide={hidden.has(b.key)}
              isAnimationActive={false}
            />
          ))}
        </AreaChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center justify-center gap-4 pt-3">
        {RANK_VISIBILITY_BUCKETS.map((b) => {
          const isHidden = hidden.has(b.key);
          return (
            <button
              key={b.key}
              type="button"
              onClick={() => toggleBucket(b.key)}
              aria-pressed={!isHidden}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 text-muted-foreground hover:text-foreground",
                isHidden && "opacity-40",
              )}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: b.color }}
              />
              <span className={cn(isHidden && "line-through")}>{b.label}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

/** Cumulative keys.so-style counters derived from the disjoint buckets of the
 *  current state. */
export function RankVisibilityTiles({ point }: { point: RankProjectSummary }) {
  const tiles = [
    { label: "Top 1", value: point.top1 },
    { label: "Top 5", value: point.top1 + point.top2to5 },
    { label: "Top 10", value: point.top1 + point.top2to5 + point.top6to10 },
    {
      label: "Top 50",
      value: point.top1 + point.top2to5 + point.top6to10 + point.top11to50,
    },
    { label: "Keywords", value: point.total + point.notChecked },
    { label: "Pages in search", value: point.pages },
  ];
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      {tiles.map((tile) => (
        <div
          key={tile.label}
          className="rounded-lg border border-border bg-card px-3 py-2"
        >
          <p className="text-xs text-muted-foreground">{tile.label}</p>
          <p className="text-lg font-semibold tabular-nums">
            {tile.value.toLocaleString()}
          </p>
        </div>
      ))}
    </div>
  );
}
