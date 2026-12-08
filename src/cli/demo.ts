import { parseGitDiff } from "../core/diff/parser.js";
import { normalizeFilePath, arePathsEquivalent } from "../core/normalization/path.js";
import { evaluateIncidentEvidence } from "../core/evidence/model.js";
import { checkoutIncident } from "./checkout-incident.fixture.js";

export function runDemoSimulation(): void {
  const { service, conversionDrop, deployment, diff, issue, telemetry } = checkoutIncident;
  const minutesBetweenDeployAndError =
    (Date.parse(issue.firstSeen) - Date.parse(deployment.time)) / 60_000;

  console.log("==================================================================");
  console.log(" 🛰️  Production Monitoring MCP — Synthetic Incident Demo");
  console.log("==================================================================\n");

  console.log("🔴 INCIDENT DETECTED");
  console.log("──────────────────────────────────────────────────────────────────");
  console.log(`• Service:        ${service} (synthetic fixture)`);
  console.log(`• Symptoms:       Checkout conversion rate dropped ${conversionDrop}`);
  console.log(`• Edge Telemetry: 5xx errors spiked from ${telemetry.baseline} to ${telemetry.peak}`);
  console.log(`• Runtime Errors: ${issue.errorCount} events affecting ${issue.affectedUsers} users\n`);

  const parsedDiff = parseGitDiff([diff]).get(diff.filename.toLowerCase());
  if (!parsedDiff) throw new Error("Demo patch is missing");
  const normalizedFile = normalizeFilePath(issue.frame);
  const fileMatches = arePathsEquivalent(normalizedFile, diff.filename);
  const lineModified = parsedDiff.isLineModified(issue.line);

  console.log("EVIDENCE INPUTS");
  console.log(`  [1/4] Deployment: ${deployment.id} at ${deployment.time} by ${deployment.author} (PR ${deployment.pr})`);
  console.log(`  [2/4] Git diff:   ${deployment.previousSha}...${deployment.sha} changed '${diff.filename}' (${parsedDiff.addedLinesSet.size} lines added)`);
  console.log(`  [3/4] Error:      ${issue.title}`);
  console.log(`                    ${issue.frame}:${issue.line} → ${normalizedFile}:${issue.line}`);
  console.log(`  [4/4] Diff hunk:  Line ${issue.line} added or modified? ${lineModified ? "YES" : "NO"}\n`);

  const evaluation = evaluateIncidentEvidence({
    code: {
      fileMatch: fileMatches,
      lineModified,
      lineInContext: parsedDiff.isLineInContext(issue.line),
      matchedFile: diff.filename,
      matchedLine: issue.line,
    },
    runtime: {
      errorCount: issue.errorCount,
      affectedUsers: issue.affectedUsers,
      isUnresolved: issue.isUnresolved,
      hasStackTrace: Boolean(issue.frame),
    },
    temporal: {
      minutesBetweenDeployAndError,
      isPostDeploy: minutesBetweenDeployAndError >= 0,
      edgeSpikeCorrelated: telemetry.edgeSpikeCorrelated,
    },
    candidateMeta: {
      functionName: issue.functionName,
      commitSha: deployment.sha,
      commitAuthor: deployment.author,
      commitMessage: deployment.commitMessage,
      errorTitle: issue.title,
      errorId: issue.id,
    },
  });

  console.log("==================================================================");
  console.log(` 📋 TRIAGE VERDICT: ${evaluation.verdict} (${evaluation.confidence.percentage}%)`);
  console.log("==================================================================");
  console.log("SUSPECTED ROOT CAUSE:");
  console.log(`  File:       ${evaluation.candidate?.file}:${evaluation.candidate?.line}`);
  console.log(`  Function:   ${evaluation.candidate?.functionName}`);
  console.log(`  Commit:     ${evaluation.candidate?.commitSha} ("${evaluation.candidate?.commitMessage}")`);
  console.log(`  Author:     ${evaluation.candidate?.commitAuthor} (PR ${deployment.pr})\n`);

  console.log("EVIDENCE CHAIN:");
  for (const b of evaluation.confidence.basis) {
    console.log(`  ✓ ${b}`);
  }

  if (evaluation.confidence.caveats.length > 0) {
    console.log("\nCAVEATS:");
    for (const c of evaluation.confidence.caveats) {
      console.log(`  ⚠ ${c}`);
    }
  }

  console.log("\nRECOMMENDED ACTION:");
  console.log(`  ${evaluation.recommendation}\n`);
  console.log("==================================================================");
  console.log(" Demo complete. All incident data came from the local synthetic fixture.");
  console.log("==================================================================");
}
