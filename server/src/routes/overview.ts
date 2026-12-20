import { Router, type RequestHandler } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import { listActivityEvents } from "../store/evidence-store.js";
import { getPublicDemoRuntimeMeta, getRecipientLabelMap } from "../stellar/agent-custody.js";
import { inspectSmartAccountAgentPolicy } from "../stellar/policy-inspector.js";

const passthrough: RequestHandler = (_req, _res, next) => next();

export function createOverviewRouter(readLimiter: RequestHandler = passthrough): Router {
  const router = Router();

  router.get("/overview", readLimiter, async (req, res, next) => {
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

      const policyState = await inspectSmartAccountAgentPolicy(targetAccount, {
        labelLookup: getRecipientLabelMap(),
        agentSignerPublicKey: demoMeta?.agentSignerPublicKey ?? null,
      });

      const recentLive = listActivityEvents().slice(0, 5);
      const checksActive = [
        policyState.capabilities.perTxCapOnChain,
        policyState.capabilities.allowlist,
        policyState.capabilities.rollingLimit,
      ].filter(Boolean).length;

      res.json({
        agentName: "Shopping Assistant",
        network: "testnet",
        smartAccountAddress: targetAccount,
        checksActive,
        status: policyState.paused ? "Paused" : "Protected",
        ruleSummary: policyState,
        recentActivity: recentLive,
        dataMode: recentLive.length > 0 ? "LIVE_TESTNET_MIXED" : "LIVE_ON_CHAIN_CONFIG",
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export const overviewRouter = createOverviewRouter();
