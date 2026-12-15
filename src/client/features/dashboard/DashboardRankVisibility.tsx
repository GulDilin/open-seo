import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CardShell } from "@/client/components/CardShell";
import { Skeleton } from "@/client/components/ui/skeleton";
import { moreDetailsClass } from "@/client/features/dashboard/cardParts";
import { MetricRow } from "@/client/features/dashboard/DashboardMetrics";
import { rankVisibilityMetrics } from "@/client/features/dashboard/rankVisibility";
import { getRankVisibilitySnapshot } from "@/serverFunctions/rank-tracking";

/** The project's own "keywords in top" card on the dashboard Overview: how
 *  many tracked keywords rank in the top 3, 10 and 50 (desktop positions of
 *  the active trackers) and how each bucket moved since the previous window.
 *  First-party data, so the card always renders and degrades itself — no
 *  tracked keywords yet shows the setup pitch, a failed query the error text. */
export function DashboardRankVisibility({ projectId }: { projectId: string }) {
  const query = useQuery({
    queryKey: ["rankVisibility", projectId],
    queryFn: () => getRankVisibilitySnapshot({ data: { projectId } }),
    staleTime: 10 * 60_000,
  });
  const data = query.data;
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
        <div className="flex flex-wrap gap-x-6 gap-y-3" aria-busy>
          {[0, 1, 2].map((index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-6 w-14" />
            </div>
          ))}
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
          <p className="text-xs text-muted-foreground">
            How many tracked keywords rank in the top 3, 10 and 50 — change over
            the last {data.sinceDays} days.
          </p>
        </div>
      )}
    </CardShell>
  );
}
