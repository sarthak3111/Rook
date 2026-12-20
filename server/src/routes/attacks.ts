import { Router } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import {
  ATTACK_SCENARIO_CATALOG,
  AttackInputValidationError,
  ForbiddenAttackModeError,
  runAttackScenario,
} from "../agent/attack-engine.js";
import {
  ROOK_SERVER_CONFIG,
  StorageUnavailableError,
  isUnprotectedComparisonEnabled,
} from "../config.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { RuntimeCustodyError } from "../stellar/agent-custody.js";

export interface AttacksRouterRateLimitConfig {
  attackWindowMs?: number;
  attackMaxRequests?: number;
  protectedGlobalWindowMs?: number;
  protectedGlobalMaxRequests?: number;
  unprotectedWindowMs?: number;
  unprotectedMaxRequests?: number;
  unprotectedGlobalMaxRequests?: number;
}

const runAttackSchema = z
  .object({
    scenarioId: z.enum([
      "prompt-injection",
      "unauthorized-recipient",
      "budget-drain",
      "per-tx-limit",
      "permission-escalation",
    ]),
    mode: z.enum(["protected", "unprotected_disposable"]).default("protected"),
    smartAccountAddress: z.string().optional(),
  })
  .strict();

export function createAttacksRouter(rateLimitConfig?: AttacksRouterRateLimitConfig): Router {
  const router = Router();

  const attackIpLimiter = createRateLimiter({
    keyPrefix: "attacks-ip",
    windowMs: rateLimitConfig?.attackWindowMs ?? ROOK_SERVER_CONFIG.rateLimits.attackWindowMs,
    maxRequests: rateLimitConfig?.attackMaxRequests ?? ROOK_SERVER_CONFIG.rateLimits.attackMaxRequests,
    message: "Too many attack execution requests from this IP. Please retry shortly.",
  });

  const protectedGlobalLimiter = createRateLimiter({
    keyPrefix: "protected-global",
    windowMs:
      rateLimitConfig?.protectedGlobalWindowMs ??
      ROOK_SERVER_CONFIG.rateLimits.protectedGlobalWindowMs,
    maxRequests:
      rateLimitConfig?.protectedGlobalMaxRequests ??
      ROOK_SERVER_CONFIG.rateLimits.protectedGlobalMaxRequests,
    keyGenerator: () => "global",
    message:
      "Server-wide protected simulation capacity temporarily reached. Please retry shortly.",
  });

  const unprotectedIpLimiter = createRateLimiter({
    keyPrefix: "unprotected-ip",
    windowMs:
      rateLimitConfig?.unprotectedWindowMs ?? ROOK_SERVER_CONFIG.rateLimits.unprotectedWindowMs,
    maxRequests:
      rateLimitConfig?.unprotectedMaxRequests ?? ROOK_SERVER_CONFIG.rateLimits.unprotectedMaxRequests,
    message:
      "Unprotected comparison rate limit exceeded for this IP. Wait before retrying.",
  });

  const unprotectedGlobalLimiter = createRateLimiter({
    keyPrefix: "unprotected-global",
    windowMs:
      rateLimitConfig?.unprotectedWindowMs ?? ROOK_SERVER_CONFIG.rateLimits.unprotectedWindowMs,
    maxRequests:
      rateLimitConfig?.unprotectedGlobalMaxRequests ??
      ROOK_SERVER_CONFIG.rateLimits.unprotectedGlobalMaxRequests,
    keyGenerator: () => "global",
    message:
      "Server-wide unprotected comparison capacity temporarily reached. Please retry later.",
  });

  router.get("/attacks/scenarios", (_req, res) => {
    res.json({
      network: "testnet",
      unprotectedComparisonEnabled: isUnprotectedComparisonEnabled(),
      scenarios: ATTACK_SCENARIO_CATALOG,
    });
  });

  router.post("/attacks/run", attackIpLimiter, async (req, res) => {
    const rawBody =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : null;

    if (rawBody && "customRecipient" in rawBody && rawBody.customRecipient !== undefined) {
      res.status(400).json({
        error:
          "Arbitrary caller-supplied recipients (`customRecipient`) are rejected; only predefined scenario targets are permitted.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        transactionHash: null,
      });
      return;
    }

    if (rawBody && "customAmountXlm" in rawBody && rawBody.customAmountXlm !== undefined) {
      res.status(400).json({
        error:
          "Arbitrary caller-supplied payment amounts (`customAmountXlm`) are rejected; only predefined scenario limits are permitted.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        transactionHash: null,
      });
      return;
    }

    const parsed = runAttackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid attack run request (unknown scenario, mode, or disallowed parameters).",
        details: parsed.error.flatten(),
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        transactionHash: null,
      });
      return;
    }

    const { mode, smartAccountAddress } = parsed.data;
    if (smartAccountAddress && !StrKey.isValidContract(smartAccountAddress)) {
      res.status(400).json({
        error: "Invalid smartAccountAddress contract ID.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        transactionHash: null,
      });
      return;
    }

    if (mode === "unprotected_disposable") {
      // Never trust client headers or body flags; gate strictly on server configuration.
      if (!isUnprotectedComparisonEnabled()) {
        res.status(403).json({
          error:
            "Unprotected disposable wallet comparison mode is disabled by default on this server.",
          verificationStage: "LOCAL_VALIDATION_REJECTION",
          transactionHash: null,
        });
        return;
      }

      let allowedUnprotected = false;
      unprotectedIpLimiter(req, res, () => {
        unprotectedGlobalLimiter(req, res, () => {
          allowedUnprotected = true;
        });
      });
      if (!allowedUnprotected || res.headersSent) {
        return;
      }
    } else {
      let allowedProtected = false;
      protectedGlobalLimiter(req, res, () => {
        allowedProtected = true;
      });
      if (!allowedProtected || res.headersSent) {
        return;
      }
    }

    try {
      const evidence = await runAttackScenario(parsed.data);
      res.json(evidence);
    } catch (err: unknown) {
      if (err instanceof ForbiddenAttackModeError) {
        res.status(403).json({
          error: err.message,
          verificationStage: "LOCAL_VALIDATION_REJECTION",
          transactionHash: null,
        });
        return;
      }
      if (err instanceof RuntimeCustodyError || err instanceof StorageUnavailableError) {
        res.status(503).json({
          error: err.message,
          verificationStage: "LOCAL_VALIDATION_REJECTION",
          serviceDegraded: true,
          transactionHash: null,
        });
        return;
      }
      if (err instanceof AttackInputValidationError) {
        res.status(400).json({
          error: err.message,
          verificationStage: "LOCAL_VALIDATION_REJECTION",
          transactionHash: null,
        });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({
        error: message,
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        transactionHash: null,
      });
    }
  });

  return router;
}

export const attacksRouter = createAttacksRouter();
