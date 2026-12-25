import { Router } from "express";
import {
  ROOK_SERVER_CONFIG,
  isFriendbotEnabled,
  isUnprotectedComparisonEnabled,
  probeDataDirHealth,
} from "../config.js";
import { getCustodyHealthStatus } from "../stellar/agent-custody.js";
import type { HealthResponse } from "../types/api.js";

export const healthRouter = Router();

healthRouter.get("/health", (_req, res) => {
  const storageCheck = probeDataDirHealth(ROOK_SERVER_CONFIG.dataDir, {
    probeWriteFile: ROOK_SERVER_CONFIG.dataDirExplicit,
  });

  const custodyCheck = storageCheck.healthy
    ? getCustodyHealthStatus()
    : {
        custodyHealthy: false,
        custodyStatus: "unavailable" as const,
        protectedDemoAccount: null,
      };

  const custodyCorrupted = custodyCheck.custodyStatus === "corrupted";
  const isDegraded = !storageCheck.healthy || custodyCorrupted;

  const payload: HealthResponse & {
    storageHealthy: boolean;
    storageStatus: "ok" | "missing" | "not_directory" | "unwritable";
    custodyHealthy: boolean;
    custodyStatus: "ready" | "uninitialized" | "corrupted" | "unavailable";
    unprotectedComparisonEnabled: boolean;
    friendbotAutoEnabled: boolean;
    serviceDegraded: boolean;
  } = {
    service: ROOK_SERVER_CONFIG.serviceName,
    version: ROOK_SERVER_CONFIG.version,
    network: ROOK_SERVER_CONFIG.network,
    rpcUrl: ROOK_SERVER_CONFIG.rpcUrl,
    horizonUrl: ROOK_SERVER_CONFIG.horizonUrl,
    protectedDemoAccount: custodyCheck.protectedDemoAccount,
    referenceM2EvidenceAccount: ROOK_SERVER_CONFIG.m2ReferenceSmartAccount,
    phase2ReferenceAccount: "CDCJ4R3FWWYTYJE6SQ2JUHPZSDMD3PFSMAZJTYDLONH3YKOMPWO3Y4AQ",
    contracts: {
      accountWasmHash: ROOK_SERVER_CONFIG.contracts.accountWasmHash,
      webauthnVerifier: ROOK_SERVER_CONFIG.contracts.webauthnVerifier,
      ed25519Verifier: ROOK_SERVER_CONFIG.contracts.ed25519Verifier,
      spendingLimitPolicy: ROOK_SERVER_CONFIG.contracts.spendingLimitPolicy,
      agentGuardPolicy: ROOK_SERVER_CONFIG.contracts.agentGuardPolicy,
      agentGuardWasmHash: ROOK_SERVER_CONFIG.contracts.agentGuardWasmHash,
      legacyPhase2AllowlistPolicy: ROOK_SERVER_CONFIG.contracts.legacyPhase2AllowlistPolicy,
      nativeXlmSac: ROOK_SERVER_CONFIG.contracts.nativeXlmSac,
    },
    securityCapabilities: {
      rollingLimit: true,
      allowlist: true,
      transferOnly: true,
      perTxCapOnChain: true,
      emergencyPauseOnChain: true,
    },
    storageHealthy: storageCheck.healthy,
    storageStatus: storageCheck.reason,
    custodyHealthy: custodyCheck.custodyHealthy,
    custodyStatus: custodyCheck.custodyStatus,
    unprotectedComparisonEnabled: isUnprotectedComparisonEnabled(),
    friendbotAutoEnabled: isFriendbotEnabled(),
    serviceDegraded: isDegraded,
    timestamp: new Date().toISOString(),
  };

  res.status(isDegraded ? 503 : 200).json(payload);
});
