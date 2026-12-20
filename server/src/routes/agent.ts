import { Router, type RequestHandler } from "express";
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import { getPublicDemoRuntimeMeta, getRecipientLabelMap } from "../stellar/agent-custody.js";
import { inspectSmartAccountAgentPolicy } from "../stellar/policy-inspector.js";
import { prepareOwnerAdminXdr, submitSignedTransaction } from "../stellar/tx-service.js";

const passthrough: RequestHandler = (_req, _res, next) => next();

const prepareXdrSchema = z.object({
  ownerAddress: z.string().min(1),
  smartAccountAddress: z.string().min(1),
  action: z.enum([
    "add_recipient",
    "remove_recipient",
    "set_max_per_tx",
    "set_paused",
    "set_spending_limit",
  ]),
  payload: z.object({
    recipient: z.string().optional(),
    maxPerTxXlm: z.number().optional(),
    paused: z.boolean().optional(),
    dailyBudgetXlm: z.number().optional(),
  }),
});

const submitTxSchema = z.object({
  signedXdr: z.string().min(10),
  metadata: z
    .object({
      title: z.string().optional(),
      smartAccountAddress: z.string().optional(),
      ruleLabel: z.string().optional(),
    })
    .optional(),
});

export function createAgentRouter(options?: {
  readLimiter?: RequestHandler;
  adminLimiter?: RequestHandler;
}): Router {
  const router = Router();
  const readLimiter = options?.readLimiter ?? passthrough;
  const adminLimiter = options?.adminLimiter ?? passthrough;

  router.get("/agent", readLimiter, async (req, res, next) => {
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

      res.json({
        agentName: "Shopping Assistant",
        network: "testnet",
        ...ruleSummary,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/agent/admin/prepare-xdr", adminLimiter, async (req, res) => {
    const parsed = prepareXdrSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid prepare-xdr request payload.",
        details: parsed.error.flatten(),
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
      return;
    }

    try {
      const prepared = await prepareOwnerAdminXdr(parsed.data);
      res.json(prepared);
    } catch (err: any) {
      res.status(400).json({
        error: err?.message ?? String(err),
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
    }
  });

  router.post("/tx/submit", adminLimiter, async (req, res) => {
    const parsed = submitTxSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid transaction submission payload.",
        details: parsed.error.flatten(),
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
      return;
    }

    try {
      const result = await submitSignedTransaction(parsed.data);
      res.json(result);
    } catch (err: any) {
      const isStorageOutage =
        err?.name === "StorageUnavailableError" || err?.name === "RuntimeCustodyError";
      res.status(isStorageOutage ? 503 : 400).json({
        error: err?.message ?? String(err),
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        ...(isStorageOutage ? { serviceDegraded: true } : {}),
        txHash: null,
      });
    }
  });

  return router;
}

export const agentRouter = createAgentRouter();
