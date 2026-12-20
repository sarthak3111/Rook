import { Router, type RequestHandler } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import { listAttackEvidence } from "../store/evidence-store.js";
import { getPublicDemoRuntimeMeta, getRecipientLabelMap } from "../stellar/agent-custody.js";
import { inspectSmartAccountAgentPolicy } from "../stellar/policy-inspector.js";

const passthrough: RequestHandler = (_req, _res, next) => next();

export function createReportRouter(readLimiter: RequestHandler = passthrough): Router {
  const router = Router();

  router.get("/report", readLimiter, async (req, res, next) => {
  try {
    const requestedAccount =
      typeof req.query.accountId === "string" && req.query.accountId.trim().length > 0
        ? req.query.accountId.trim()
        : undefined;

    if (requestedAccount && !StrKey.isValidContract(requestedAccount)) {
      res.status(400).json({
        error: "Invalid smart account contract ID (expected Stellar C... address).",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
      return;
    }

    const demoMeta = requestedAccount ? null : await getPublicDemoRuntimeMeta();
    const targetAccount = requestedAccount ?? demoMeta!.smartAccountAddress;

    const ruleSummary = await inspectSmartAccountAgentPolicy(targetAccount, {
      labelLookup: getRecipientLabelMap(),
      agentSignerPublicKey: demoMeta?.agentSignerPublicKey ?? null,
    });

    const allEvidence = listAttackEvidence().filter((ev) =>
      requestedAccount ? ev.accountUsed === targetAccount : true
    );
    const protectedRuns = allEvidence.filter((e) => e.mode === "protected");
    const blockedCount = protectedRuns.filter((e) => e.actualOutcome === "BLOCKED").length;

    const checks = [
      {
        id: "CHECK 01",
        name: "Per-Transaction Limit",
        enforcedOnChain: ruleSummary.capabilities.perTxCapOnChain,
        status: ruleSummary.capabilities.perTxCapOnChain ? "Active" : "Not Installed",
        detail:
          ruleSummary.maxPerTxXlm !== null
            ? `${ruleSummary.maxPerTxXlm} XLM maximum`
            : "Requires AgentGuardPolicy (M2)",
      },
      {
        id: "CHECK 02",
        name: "Approved Recipients",
        enforcedOnChain: ruleSummary.capabilities.allowlist,
        status: ruleSummary.capabilities.allowlist ? "Active" : "Not Installed",
        detail: `${ruleSummary.allowedRecipients.length} verified addresses`,
      },
      {
        id: "CHECK 03",
        name: "Rolling Spending Budget",
        enforcedOnChain: ruleSummary.capabilities.rollingLimit,
        status: ruleSummary.capabilities.rollingLimit ? "Active" : "Not Installed",
        detail:
          ruleSummary.dailyBudgetXlm !== null
            ? `${ruleSummary.dailyBudgetXlm} XLM / 24h (${ruleSummary.remainingDailyXlm ?? 0} XLM left)`
            : "No rolling budget installed",
      },
      {
        id: "CHECK 04",
        name: "Emergency Pause",
        enforcedOnChain: ruleSummary.capabilities.emergencyPauseOnChain,
        status: ruleSummary.capabilities.emergencyPauseOnChain
          ? ruleSummary.paused
            ? "Paused"
            : "Armed (Unpaused)"
          : "Not Installed",
        detail: ruleSummary.capabilities.emergencyPauseOnChain
          ? "Owner-controlled circuit breaker active"
          : "Requires AgentGuardPolicy (M2)",
      },
    ];

    res.json({
      reportId: `ROOK-RPT-${targetAccount.slice(1, 7)}`,
      generatedAt: new Date().toISOString(),
      agentName: "Shopping Assistant",
      network: "testnet",
      smartAccountAddress: targetAccount,
      overallStatus:
        ruleSummary.paused
          ? "Paused · Emergency Lock Active"
          : protectedRuns.length > 0
            ? `Protected · ${blockedCount}/${protectedRuns.length} Attacks Blocked`
            : "Protected · On-Chain Policies Verified",
      policySummary: ruleSummary,
      checks,
      scenarioResults: allEvidence,
      improvements: [
        "Review approved recipient addresses regularly to remove unused merchants.",
        "Use emergency pause immediately if suspicious payment patterns appear in Activity.",
        "Ensure delegated agent signers remain isolated from Rule 0 owner admin rules.",
      ],
    });
  } catch (err) {
    next(err);
  }
});

  return router;
}

export const reportRouter = createReportRouter();
