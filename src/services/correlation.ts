import type { SentryProvider } from "../providers/sentry.js";
import type { GitHubProvider } from "../providers/github.js";
import type { VercelProvider } from "../providers/vercel.js";
import type { BetterStackProvider } from "../providers/betterstack.js";
import type { CloudflareProvider } from "../providers/cloudflare.js";
import { normalizeFilePath, arePathsEquivalent } from "../core/normalization/path.js";
import { parseGitDiff, ParsedFileDiff } from "../core/diff/parser.js";
import {
  evaluateIncidentEvidence,
  IncidentEvaluation,
} from "../core/evidence/model.js";
import {
  DeploymentDiff,
  UnifiedDeployment,
  UnifiedError,
  UnifiedErrorDetails,
} from "../types/domain.js";

export interface EnhancedIncidentReport {
  timestamp: string;
  context: {
    serviceOrProject: string;
    environment: "production" | "staging" | "preview";
    timeframe: string;
  };
  targetDeployment?: UnifiedDeployment;
  previousDeployment?: UnifiedDeployment;
  codeChangesSummary?: {
    totalCommits: number;
    filesModifiedCount: number;
    baseSha: string;
    headSha: string;
  };
  evaluation: IncidentEvaluation;
  topErrors: UnifiedError[];
}

export class CorrelationService {
  constructor(
    private sentry: Pick<SentryProvider, "isConfigured" | "getRecentErrors" | "getErrorDetails">,
    private github: Pick<GitHubProvider, "isConfigured" | "getDeployments" | "compareDeployments">,
    private vercel: Pick<VercelProvider, "isConfigured" | "getDeployments">,
    private betterstack?: Pick<BetterStackProvider, "isConfigured" | "getMonitors">,
    private cloudflare?: Pick<CloudflareProvider, "isConfigured" | "getHttpAnalytics">
  ) {}

  /**
   * Correlate a deployment with subsequent Sentry errors, git commit diffs, and telemetry signals
   * using multi-dimensional evidence evaluation.
   */
  async correlateIncident(params: {
    serviceOrProject: string;
    owner?: string;
    repo?: string;
    deploymentId?: string;
    environment?: "production" | "staging" | "preview";
    timeframe?: string; // e.g. "24h", "2d"
  }): Promise<EnhancedIncidentReport> {
    const environment = params.environment || "production";
    const timeframe = params.timeframe || "24h";

    const caveats: string[] = [];
    let targetDeployment: UnifiedDeployment | undefined;
    let previousDeployment: UnifiedDeployment | undefined;

    // 1. Resolve deployments
    if (this.vercel.isConfigured()) {
      try {
        const deployments = await this.vercel.getDeployments({
          projectId: params.serviceOrProject,
          target: environment === "staging" ? "preview" : (environment as "production" | "preview"),
          limit: 5,
        });

        const index = params.deploymentId
          ? deployments.findIndex((deployment) => deployment.id === params.deploymentId)
          : 0;
        if (index >= 0) {
          targetDeployment = deployments[index];
          previousDeployment = deployments[index + 1];
        }
      } catch {
        caveats.push("Vercel deployments were unavailable");
      }
    }

    // Fallback to GitHub deployments
    if (!targetDeployment && this.github.isConfigured() && params.owner && params.repo) {
      try {
        const ghDeploys = await this.github.getDeployments({
          owner: params.owner,
          repo: params.repo,
          environment,
          limit: 5,
        });

        const index = params.deploymentId
          ? ghDeploys.findIndex((deployment) => deployment.id === params.deploymentId)
          : 0;
        if (index >= 0) {
          const toDeployment = (deployment: (typeof ghDeploys)[number]): UnifiedDeployment => ({
            id: deployment.id,
            name: params.serviceOrProject,
            state: "READY",
            environment: deployment.environment,
            creator: deployment.creator,
            createdAt: deployment.createdAt,
            commitSha: deployment.sha,
            provider: "github",
          });
          if (ghDeploys[index]) targetDeployment = toDeployment(ghDeploys[index]);
          if (ghDeploys[index + 1]) previousDeployment = toDeployment(ghDeploys[index + 1]);
        }
      } catch {
        caveats.push("GitHub deployment lookup was unavailable");
      }
    }
    if (!targetDeployment) {
      caveats.push(params.deploymentId
        ? "The requested deployment could not be verified"
        : "No target deployment could be verified");
    }

    // 2. Fetch and parse Git Diff
    let parsedDiffMap = new Map<string, ParsedFileDiff>();
    let comparison: DeploymentDiff | undefined;

    if (
      this.github.isConfigured() &&
      params.owner &&
      params.repo &&
      targetDeployment?.commitSha &&
      previousDeployment?.commitSha
    ) {
      try {
        comparison = await this.github.compareDeployments({
          owner: params.owner,
          repo: params.repo,
          base: previousDeployment.commitSha,
          head: targetDeployment.commitSha,
        });

        parsedDiffMap = parseGitDiff(comparison.files);
        if (comparison.files.some((file) => !file.patch && file.status !== "removed")) {
          caveats.push("Some GitHub diff files did not include patch text");
        }
      } catch {
        caveats.push("GitHub deployment diff was unavailable");
      }
    } else {
      caveats.push("Git diff comparison needs GitHub repository details and two deployment commit SHAs");
    }
    const headCommitMeta = comparison?.commits.find(({ sha }) => sha === targetDeployment?.commitSha);

    // 3. Inspect Edge and Infrastructure Signals
    if (this.cloudflare && this.cloudflare.isConfigured()) {
      try {
        const analytics = await this.cloudflare.getHttpAnalytics({ sinceMinutesAgo: 60 });
        const rate = parseFloat(analytics.errorRate5xx);
        if (rate > 1.0 || (analytics.statusCodes?.["5xx"] || 0) > 5) {
          caveats.push("Cloudflare reported elevated aggregate 5xx errors without deployment timing evidence");
        }
      } catch {
        caveats.push("Cloudflare HTTP telemetry was unavailable");
      }
    }

    let uptimeDownCount = 0;
    if (this.betterstack && this.betterstack.isConfigured()) {
      try {
        const monitors = await this.betterstack.getMonitors();
        uptimeDownCount = monitors.filter((m) => m.status === "down").length;
      } catch {
        caveats.push("Better Stack monitor status was unavailable");
      }
    }

    // 4. Query Sentry for candidate errors (filtered by environment)
    let suspectErrors: UnifiedError[] = [];
    let hasStackTrace = false;
    let unavailableDetails = 0;
    let bestEvaluation: IncidentEvaluation | null = null;

    if (this.sentry.isConfigured()) {
      try {
        suspectErrors = await this.sentry.getRecentErrors({
          project: params.serviceOrProject,
          statsPeriod: timeframe,
          environment,
          limit: 10,
        });

        const deployTime = Date.parse(targetDeployment?.readyAt || targetDeployment?.createdAt || "");

        // Inspect top errors to find the strongest candidate.
        for (const err of suspectErrors.slice(0, 5)) {
          try {
            const details: UnifiedErrorDetails = await this.sentry.getErrorDetails(err.id);
            hasStackTrace ||= details.stacktrace.length > 0;
            const gap = (Date.parse(err.firstSeen) - deployTime) / 60_000;
            const isPostDeploy = Number.isFinite(gap) ? gap >= 0 : null;
            const minutesDiff = isPostDeploy === null ? null : Math.round(gap);

            for (const frame of details.stacktrace) {
              const normFrameFile = normalizeFilePath(frame.filename);

              // Find matching file in diff
              for (const [diffFile, parsedDiff] of parsedDiffMap.entries()) {
                if (arePathsEquivalent(normFrameFile, diffFile)) {
                  const lineModified = frame.lineno ? parsedDiff.isLineModified(frame.lineno) : false;
                  const lineInContext = frame.lineno ? parsedDiff.isLineInContext(frame.lineno) : false;

                  const candidateEval = evaluateIncidentEvidence({
                    code: {
                      fileMatch: true,
                      lineModified,
                      lineInContext,
                      matchedFile: diffFile,
                      matchedLine: frame.lineno,
                    },
                    runtime: {
                      errorCount: err.count,
                      affectedUsers: err.userCount,
                      isUnresolved: err.status === "unresolved",
                      hasStackTrace: details.stacktrace.length > 0,
                    },
                    temporal: {
                      minutesBetweenDeployAndError: minutesDiff,
                      isPostDeploy,
                      edgeSpikeCorrelated: false,
                    },
                    candidateMeta: {
                      functionName: frame.function,
                      commitSha: targetDeployment?.commitSha,
                      commitAuthor: headCommitMeta?.author,
                      commitMessage: headCommitMeta?.message,
                      errorTitle: err.title,
                      errorId: err.id,
                    },
                  });

                  // Track the highest confidence candidate
                  if (!bestEvaluation || candidateEval.confidence.score > bestEvaluation.confidence.score) {
                    bestEvaluation = candidateEval;
                  }
                }
              }
            }
          } catch {
            unavailableDetails++;
          }
        }
      } catch {
        caveats.push("Sentry error listing was unavailable");
      }
    } else {
      caveats.push("Sentry is unconfigured");
    }

    // Default evaluation if no candidate matched
    if (!bestEvaluation) {
      bestEvaluation = evaluateIncidentEvidence({
        code: {
          fileMatch: false,
          lineModified: false,
          lineInContext: false,
          matchedFile: "none",
        },
        runtime: {
          errorCount: suspectErrors.reduce((sum, e) => sum + e.count, 0),
          affectedUsers: suspectErrors.reduce((sum, e) => sum + e.userCount, 0),
          isUnresolved: suspectErrors.some((error) => error.status === "unresolved"),
          hasStackTrace,
        },
        temporal: {
          minutesBetweenDeployAndError: null,
          isPostDeploy: null,
          edgeSpikeCorrelated: false,
        },
      });
    }

    if (unavailableDetails > 0) caveats.push(`Sentry details were unavailable for ${unavailableDetails} inspected error(s)`);
    if (uptimeDownCount > 0) caveats.push(`Better Stack detects ${uptimeDownCount} monitor(s) currently down`);
    bestEvaluation.confidence.caveats.push(...caveats);

    return {
      timestamp: new Date().toISOString(),
      context: {
        serviceOrProject: params.serviceOrProject,
        environment,
        timeframe,
      },
      targetDeployment,
      previousDeployment,
      codeChangesSummary: comparison
        ? {
            totalCommits: comparison.totalCommits,
            filesModifiedCount: comparison.files.length,
            baseSha: comparison.baseSha,
            headSha: comparison.headSha,
          }
        : undefined,
      evaluation: bestEvaluation,
      topErrors: suspectErrors.slice(0, 5),
    };
  }
}
