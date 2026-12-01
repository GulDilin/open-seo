// Metric | Value | Change totals tables shared by the fork's Bing and Yandex
// webmaster sections. Split out of SearchPerformanceParts.tsx to keep both
// files under the max-lines cap.
import { Line, LineChart } from "recharts";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/client/components/ui/table";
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
import {
  formatCount,
  formatCtr,
  formatPosition,
} from "@/client/features/search-performance/SearchPerformanceColumns";
import type { Report } from "@/client/features/search-performance/SearchPerformanceColumns";

type Delta = { text: string; improved: boolean } | null;

export function TotalsTable({
  metrics,
  deltaTitle,
}: {
  metrics: { label: string; value: string; delta: Delta }[];
  deltaTitle: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-full">Metric</TableHead>
            <TableHead className="min-w-32 text-right">Value</TableHead>
            <TableHead className="min-w-32 text-right" title={deltaTitle}>
              Change
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {metrics.map(({ label, value, delta }) => (
            <TableRow key={label}>
              <TableCell>{label}</TableCell>
              <TableCell className="text-right tabular-nums">{value}</TableCell>
              <TableCell
                className={`text-right tabular-nums ${delta ? (delta.improved ? "text-success" : "text-destructive") : "text-muted-foreground"}`}
                title={deltaTitle}
              >
                {delta?.text ?? "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function GscTotalsTable({ report }: { report: Report }) {
  const { totals, prevTotals, range } = report;
  return (
    <TotalsTable
      deltaTitle={`Compared with ${range.prevStartDate} to ${range.prevEndDate}`}
      metrics={[
        {
          label: "Clicks",
          value: formatCount(totals.clicks),
          delta: percentDelta(totals.clicks, prevTotals.clicks),
        },
        {
          label: "Impressions",
          value: formatCount(totals.impressions),
          delta: percentDelta(totals.impressions, prevTotals.impressions),
        },
        {
          label: "Click-through rate",
          value: formatCtr(totals.ctr),
          delta: percentDelta(totals.ctr, prevTotals.ctr),
        },
        {
          label: "Average position",
          value: formatPosition(totals.position),
          delta: positionDelta(totals.position, prevTotals.position),
        },
      ]}
    />
  );
}

export function percentDelta(
  current: number | null,
  previous: number | null,
): Delta {
  if (current === null || previous === null || previous <= 0) return null;
  const change = (current - previous) / previous;
  const pct = (change * 100).toFixed(1);
  return { text: `${change >= 0 ? "+" : ""}${pct}%`, improved: change >= 0 };
}

export function positionDelta(
  current: number | null,
  previous: number | null,
): Delta {
  if (current === null || previous === null || previous <= 0 || current <= 0) {
    return null;
  }
  const change = previous - current;
  return {
    text: `${change >= 0 ? "+" : ""}${change.toFixed(1)}`,
    improved: change >= 0,
  };
}

const trendChartConfig = {
  clicks: { label: "Clicks", color: "var(--chart-1)" },
  impressions: { label: "Impressions", color: "var(--chart-2)" },
} satisfies ChartConfig;

function formatTrendDay(date: string): string {
  // Construct in local time: Date.parse("2026-08-01") is UTC midnight, which
  // toLocaleDateString would render as the previous day west of Greenwich.
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** The impressions/clicks line chart for the Yandex and Bing pages — the GSC
 *  chart's style with only the two metrics those engines report a series for.
 *  Points are daily (Yandex) or weekly buckets (Bing). Each line runs on its
 *  own hidden scale so a small series stays readable beside a large one. */
export function WebmasterTrendChart({
  trend,
}: {
  trend: Array<{ date: string; impressions: number; clicks: number }>;
}) {
  return (
    <ChartContainer
      config={trendChartConfig}
      className="aspect-auto h-56 w-full"
    >
      <LineChart data={trend} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
        <ChartGrid />
        <ChartXAxis dataKey="date" tickFormatter={formatTrendDay} />
        <ChartYAxis yAxisId="clicks" hide domain={[0, "auto"]} />
        <ChartYAxis yAxisId="impressions" hide domain={[0, "auto"]} />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(label: unknown) =>
                typeof label === "string" ? formatTrendDay(label) : ""
              }
              valueFormatter={(value) => formatCount(Number(value))}
            />
          }
        />
        {(["clicks", "impressions"] as const).map((key) => (
          <Line
            key={key}
            yAxisId={key}
            dataKey={key}
            type="linear"
            stroke={`var(--color-${key})`}
            strokeWidth={2}
            // A lone point needs a dot to be seen at all.
            dot={trend.length === 1}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartContainer>
  );
}
