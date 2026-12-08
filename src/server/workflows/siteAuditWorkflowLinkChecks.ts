/**
 * The site-audit workflow's standalone external-link probe step, run after
 * the crawl. The finalize-time internal link checks live beside the
 * finalize step in siteAuditWorkflowPhases.ts. Both read the audit's scratchpad Durable
 * Object, where link edges live — never the app DB.
 */
import type { WorkflowStep } from "cloudflare:workers";
import { runExternalLinkChecks } from "@/server/lib/audit/issues/external-links";
import { AuditRepository } from "@/server/features/audit/repositories/AuditRepository";
import { getAuditScratchpad } from "@/server/features/audit/AuditScratchpad";
import { pgStep } from "@/server/workflows/pgStep";
import { EXTERNAL_LINKS_STEP } from "@/server/workflows/auditStepConfigs";

/**
 * Probe the crawl's recorded external link targets (up to the checker's
 * caps) and persist broken-external-link issues. Its own step, apart from
 * the finalize link checks: a step retry re-issues only these free outbound
 * probes, and the issue rows are idempotent via deterministic ids.
 */
export async function runExternalLinksPhase(
  step: WorkflowStep,
  auditId: string,
) {
  await pgStep(step, "external-link-checks", EXTERNAL_LINKS_STEP, async () => {
    const edges = await getAuditScratchpad(auditId).getExternalLinks();
    const issues = await runExternalLinkChecks(edges);
    if (issues.length > 0) {
      await AuditRepository.insertIssues(auditId, issues);
    }
    return { issueCount: issues.length };
  });
}
