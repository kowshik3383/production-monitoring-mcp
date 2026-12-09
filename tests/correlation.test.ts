import { describe, expect, it, vi } from "vitest";
import type { GitHubProvider } from "../src/providers/github.js";
import { CorrelationService } from "../src/services/correlation.js";
import type { DeploymentDiff, UnifiedDeployment, UnifiedError } from "../src/types/domain.js";

const filename = "src/checkout.ts";
const issue: UnifiedError = {
  id: "fixture-issue", title: "Synthetic checkout error", level: "error",
  status: "unresolved", firstSeen: "2026-12-09T12:03:00Z", lastSeen: "2026-12-09T12:05:00Z",
  count: 80, userCount: 20,
};
const target: UnifiedDeployment = {
  id: "fixture-deploy", name: "checkout", state: "READY", environment: "production",
  createdAt: "2026-12-09T12:00:00Z", commitSha: "head", provider: "vercel",
};
const base: UnifiedDeployment = { ...target, id: "fixture-base", commitSha: "base" };
const comparison: DeploymentDiff = {
  baseSha: "base", headSha: "head", totalCommits: 1, commits: [],
  files: [{ filename, status: "modified", additions: 1, deletions: 1, changes: 2, patch: "@@ -1 +1 @@\n-old\n+new" }],
};
type CorrelationParams = Parameters<CorrelationService["correlateIncident"]>[0];
const params: CorrelationParams = { serviceOrProject: "checkout", owner: "fixture", repo: "fixture" };

function fixture() {
  const sentry = {
    isConfigured: () => true,
    getRecentErrors: vi.fn(async () => [issue]),
    getErrorDetails: vi.fn(async () => ({ ...issue, tags: {}, stacktrace: [{ filename, lineno: 1, inApp: true }] })),
  };
  const github = {
    isConfigured: () => true,
    getDeployments: vi.fn(async (): ReturnType<GitHubProvider["getDeployments"]> => []),
    compareDeployments: vi.fn(async () => comparison),
  };
  const vercel = { isConfigured: () => true, getDeployments: vi.fn(async () => [target, base]) };
  const cloudflare = {
    isConfigured: () => true,
    getHttpAnalytics: vi.fn(async () => ({
      timeframe: "Past 60 minutes", totalRequests: 100, datapoints: 1,
      statusCodes: { "2xx": 80, "4xx": 0, "5xx": 20 },
      errorRate5xx: "20%",
    })),
  };
  return { sentry, github, vercel, cloudflare,
    correlate: (options = params) => new CorrelationService(sentry, github, vercel, undefined, cloudflare).correlateIncident(options),
  };
}

describe("incident correlation with synthetic providers", () => {
  it("preserves partial runtime evidence when code and telemetry calls fail", async () => {
    const f = fixture();
    f.github.compareDeployments.mockRejectedValueOnce(new Error("timeout"));
    f.cloudflare.getHttpAnalytics.mockRejectedValueOnce(new Error("unavailable"));
    f.sentry.getRecentErrors.mockResolvedValueOnce([issue, { ...issue, id: "partial" }]);
    f.sentry.getErrorDetails.mockRejectedValueOnce(new Error("timeout"));

    const report = await f.correlate();
    expect(report.codeChangesSummary).toBeUndefined();
    expect(report.topErrors).toHaveLength(2);
    expect(report.evaluation.evidence.runtime.hasStackTrace).toBe(true);
    expect(report.evaluation.evidence.temporal.isPostDeploy).toBeNull();
    expect(report.evaluation.verdict).toBe("INSUFFICIENT_DATA");
    expect(report.evaluation.confidence.caveats).toEqual(expect.arrayContaining([
      "GitHub deployment diff was unavailable",
      "Cloudflare HTTP telemetry was unavailable",
      "Sentry details were unavailable for 1 inspected error(s)",
    ]));
    expect(report.evaluation.confidence.caveats).not.toContain("Error was already active before this deployment");
  });

  it("does not substitute a different deployment when a requested ID is missing", async () => {
    const f = fixture();
    f.vercel.getDeployments.mockRejectedValueOnce(new Error("timeout"));
    f.github.getDeployments.mockResolvedValueOnce([{ id: "different", environment: "production",
      creator: "fixture-user", createdAt: target.createdAt, updatedAt: target.createdAt,
      sha: "other", ref: "main", task: "deploy", description: null }]);
    const report = await f.correlate({ ...params, deploymentId: "missing" });
    expect(report.targetDeployment).toBeUndefined();
    expect(report.previousDeployment).toBeUndefined();
    expect(f.github.compareDeployments).not.toHaveBeenCalled();
    expect(report.evaluation.confidence.caveats).toContain("The requested deployment could not be verified");
  });

  it("keeps aggregate edge failures out of the confidence score", async () => {
    const report = await fixture().correlate();
    expect(report.evaluation.verdict).toBe("HIGH_CONFIDENCE_REGRESSION");
    expect(report.evaluation.confidence.percentage).toBe(88);
    expect(report.evaluation.evidence.temporal.edgeSpikeCorrelated).toBe(false);
    expect(report.evaluation.confidence.caveats).toContain(
      "Cloudflare reported elevated aggregate 5xx errors without deployment timing evidence",
    );
  });

  it("does not flag a regression when the first error predates deployment", async () => {
    const f = fixture();
    f.sentry.getRecentErrors.mockResolvedValueOnce([{ ...issue, firstSeen: "2026-12-09T11:58:00Z" }]);
    const report = await f.correlate();
    expect(report.evaluation.evidence.temporal).toMatchObject({
      isPostDeploy: false, minutesBetweenDeployAndError: -2,
    });
    expect(report.evaluation.verdict).toBe("POSSIBLE_CAUSE");
  });

  it("keeps an unavailable Sentry listing distinct from a clean result", async () => {
    const f = fixture();
    f.sentry.getRecentErrors.mockRejectedValueOnce(new Error("service unavailable"));
    const report = await f.correlate();
    expect(report.topErrors).toEqual([]);
    expect(report.evaluation.verdict).toBe("INSUFFICIENT_DATA");
    expect(report.evaluation.confidence.caveats).toContain("Sentry error listing was unavailable");
  });
});
