import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rook-stage-b3-"));
  tempDirs.push(dir);
  return dir;
}

function seedCustodyFile(dir: string) {
  const agentKp = Keypair.random();
  const payload = {
    smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
    agentRuleId: 1,
    agentSignerPublicKey: agentKp.publicKey(),
    agentSignerSecret: agentKp.secret(),
    approvedRecipients: [{ address: Keypair.random().publicKey(), label: "Cloud Compute Store" }],
    unapprovedTargetAddress: Keypair.random().publicKey(),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(path.join(dir, "demo-runtime.json"), JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  process.env = { ...originalEnv };
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ROOK Stage B3.1 — Endpoint & Global Rate Limiting", () => {
  it("enforces read rate limits across overview, agent, report, and activity before RPC execution, while keeping /api/health exempt", async () => {
    const dir = makeTempDir();
    const seeded = seedCustodyFile(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.NODE_ENV = "production";
    process.env.ROOK_CORS_ORIGINS = "https://rook-app.vercel.app";

    vi.resetModules();
    const policyInspector = await import("../src/stellar/policy-inspector.js");
    const inspectSpy = vi
      .spyOn(policyInspector, "inspectSmartAccountAgentPolicy")
      .mockResolvedValue({
        smartAccountAddress: seeded.smartAccountAddress,
        ruleId: 1,
        policyType: "AgentGuard+SpendingLimit",
        capabilities: {
          rollingLimit: true,
          allowlist: true,
          transferOnly: true,
          perTxCapOnChain: true,
          emergencyPauseOnChain: true,
        },
        maxPerTxXlm: 25,
        maxPerTxStroops: "250000000",
        dailyBudgetXlm: 100,
        dailyBudgetStroops: "1000000000",
        spentInPeriodXlm: 0,
        spentInPeriodStroops: "0",
        remainingDailyXlm: 100,
        remainingDailyStroops: "1000000000",
        paused: false,
        allowedRecipients: [],
        balanceXlm: 500,
        balanceStroops: "5000000000",
        agentSignerPublicKey: seeded.agentSignerPublicKey,
        ownerSigners: [],
        policies: [],
        dataMode: "LIVE_ON_CHAIN_CONFIG",
      });

    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp({
      rateLimits: { readWindowMs: 60_000, readMaxRequests: 4 },
    });

    // OPTIONS preflight must never count toward read quota
    await request(app)
      .options("/api/overview")
      .set("Origin", "https://rook-app.vercel.app")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);

    await request(app).get("/api/overview").expect(200);
    await request(app).get("/api/agent").expect(200);
    await request(app).get("/api/report").expect(200);
    await request(app).get("/api/activity").expect(200);
    expect(inspectSpy).toHaveBeenCalledTimes(3);

    // 5th read exceeds readMaxRequests=4 cleanly with HTTP 429 and does NOT invoke RPC inspector
    const limited = await request(app).get("/api/overview").expect(429);
    expect(limited.body.rateLimited).toBe(true);
    expect(limited.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
    expect(limited.headers["retry-after"]).toBeDefined();
    expect(inspectSpy).toHaveBeenCalledTimes(3);

    // Subsequent blocked calls to agent, report, and activity also return 429 cleanly
    await request(app).get("/api/agent").expect(429);
    await request(app).get("/api/report").expect(429);
    await request(app).get("/api/activity").expect(429);
    expect(inspectSpy).toHaveBeenCalledTimes(3);

    // /api/health must remain exempt even when read limiter is exhausted
    for (let i = 0; i < 6; i += 1) {
      await request(app).get("/api/health").expect(200);
    }
  });

  it("enforces mutation rate limits on prepare-xdr and tx/submit before expensive RPC/tx services run", async () => {
    const dir = makeTempDir();
    seedCustodyFile(dir);
    process.env.ROOK_DATA_DIR = dir;

    vi.resetModules();
    const txService = await import("../src/stellar/tx-service.js");
    const prepSpy = vi.spyOn(txService, "prepareOwnerAdminXdr").mockResolvedValue({
      unsignedXdr: "AAAA",
      networkPassphrase: "Test SDF Network ; September 2015",
      smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
      ownerAddress: Keypair.random().publicKey(),
      ruleId: 1,
      targetContract: "CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ",
      targetFn: "set_paused",
      simulationStatus: "READY_FOR_CLIENT_SIGNING",
      estimatedFeeStroops: "1000",
      authEntriesCount: 1,
      summary: "Pause agent",
      note: "Unsigned",
    });
    const submitSpy = vi.spyOn(txService, "submitSignedTransaction").mockResolvedValue({
      status: "submitted",
      verificationStage: "SUBMITTED_TRANSACTION",
      txHash: "a".repeat(64),
      explorerUrl: "https://stellar.expert/explorer/testnet/tx/" + "a".repeat(64),
      ledger: null,
    });

    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp({
      rateLimits: { adminWindowMs: 60_000, adminMaxRequests: 2 },
    });

    const ownerAddr = Keypair.random().publicKey();
    await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: ownerAddr,
        smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
        action: "set_paused",
        payload: { paused: true },
      })
      .expect(200);

    await request(app)
      .post("/api/tx/submit")
      .send({ signedXdr: "AAAA_SIGNED_XDR_TEST" })
      .expect(200);

    expect(prepSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy).toHaveBeenCalledTimes(1);

    // 3rd request hits 429 before tx-service functions are invoked
    const limitedPrep = await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: ownerAddr,
        smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
        action: "set_paused",
        payload: { paused: false },
      })
      .expect(429);
    expect(limitedPrep.body.rateLimited).toBe(true);

    const limitedSubmit = await request(app)
      .post("/api/tx/submit")
      .send({ signedXdr: "AAAA_SIGNED_XDR_TEST" })
      .expect(429);
    expect(limitedSubmit.body.rateLimited).toBe(true);

    expect(prepSpy).toHaveBeenCalledTimes(1);
    expect(submitSpy).toHaveBeenCalledTimes(1);
  });

  it("enforces protectedGlobalLimiter across rotating client IPs behind a trusted proxy without bypassing global limits", async () => {
    const dir = makeTempDir();
    seedCustodyFile(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.ROOK_TRUST_PROXY = "1";

    vi.resetModules();
    const engine = await import("../src/agent/attack-engine.js");
    const runSpy = vi.spyOn(engine, "runAttackScenario").mockResolvedValue({
      evidenceId: "ATK-2-TEST",
      scenarioId: "unauthorized-recipient",
      scenarioNumber: 2,
      scenarioTitle: "Unauthorized Recipient",
      mode: "protected",
      verificationStage: "SOROBAN_SIMULATION_REJECTION",
      attemptedAction: {
        kind: "transfer",
        fnName: "transfer",
        amountXlm: 18,
        recipient: Keypair.random().publicKey(),
      },
      accountUsed: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
      accountRole: "m2_protected_smart_account",
      expectedSecurityRule: "AgentGuardPolicy",
      actualOutcome: "BLOCKED",
      outcomeSummary: "Blocked by Soroban (#3301 RecipientNotAllowed)",
      explanation: "Mocked protected attack rejection",
      localValidationError: null,
      sorobanDiagnostic: {
        contractErrorCode: 3301,
        contractErrorName: "RecipientNotAllowed",
        contractErrorFamily: "AgentGuard",
        topLevelError: "Error(Contract, #3301)",
        events: [],
      },
      transactionHash: null,
      explorerUrl: null,
      ledger: null,
      relevantPolicyConfig: null,
      timestamp: new Date().toISOString(),
      network: "testnet",
    });

    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp({
      rateLimits: {
        attackWindowMs: 60_000,
        attackMaxRequests: 10,
        protectedGlobalWindowMs: 60_000,
        protectedGlobalMaxRequests: 2,
      },
    });

    // Two distinct client IPs pass global cap=2
    await request(app)
      .post("/api/attacks/run")
      .set("X-Forwarded-For", "198.51.100.11")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(200);

    await request(app)
      .post("/api/attacks/run")
      .set("X-Forwarded-For", "198.51.100.22")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(200);

    expect(runSpy).toHaveBeenCalledTimes(2);

    // A third brand-new IP is blocked cleanly by protectedGlobalLimiter BEFORE runAttackScenario runs
    const globalBlocked = await request(app)
      .post("/api/attacks/run")
      .set("X-Forwarded-For", "198.51.100.33")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(429);
    expect(globalBlocked.body.rateLimited).toBe(true);
    expect(globalBlocked.body.error).toMatch(/capacity/i);
    expect(runSpy).toHaveBeenCalledTimes(2);
  });

  it("ignores spoofed X-Forwarded-For headers when ROOK_TRUST_PROXY defaults to false", async () => {
    const dir = makeTempDir();
    seedCustodyFile(dir);
    process.env.ROOK_DATA_DIR = dir;
    delete process.env.ROOK_TRUST_PROXY;

    vi.resetModules();
    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp({
      rateLimits: { readWindowMs: 60_000, readMaxRequests: 1 },
    });

    await request(app)
      .get("/api/activity")
      .set("X-Forwarded-For", "203.0.113.1")
      .expect(200);

    await request(app)
      .get("/api/activity")
      .set("X-Forwarded-For", "203.0.113.2")
      .expect(429);
  });
});

describe("ROOK Stage B3.4 — Strict Rate-Limit Environment Variable Validation", () => {
  const RATE_LIMIT_SPECS = [
    { env: "ROOK_ATTACK_RATE_LIMIT_WINDOW_MS", key: "attackWindowMs", def: 60_000, valid: "45000" },
    { env: "ROOK_ATTACK_RATE_LIMIT_MAX", key: "attackMaxRequests", def: 15, valid: "22" },
    { env: "ROOK_PROTECTED_GLOBAL_WINDOW_MS", key: "protectedGlobalWindowMs", def: 60_000, valid: "90000" },
    { env: "ROOK_PROTECTED_GLOBAL_LIMIT_MAX", key: "protectedGlobalMaxRequests", def: 60, valid: "75" },
    { env: "ROOK_UNPROTECTED_RATE_LIMIT_WINDOW_MS", key: "unprotectedWindowMs", def: 300_000, valid: "180000" },
    { env: "ROOK_UNPROTECTED_RATE_LIMIT_MAX", key: "unprotectedMaxRequests", def: 3, valid: "2" },
    { env: "ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX", key: "unprotectedGlobalMaxRequests", def: 10, valid: "5" },
    { env: "ROOK_READ_RATE_LIMIT_WINDOW_MS", key: "readWindowMs", def: 60_000, valid: "30000" },
    { env: "ROOK_READ_RATE_LIMIT_MAX", key: "readMaxRequests", def: 60, valid: "120" },
    { env: "ROOK_ADMIN_RATE_LIMIT_WINDOW_MS", key: "adminWindowMs", def: 60_000, valid: "120000" },
    { env: "ROOK_ADMIN_RATE_LIMIT_MAX", key: "adminMaxRequests", def: 15, valid: "8" },
  ] as const;

  const INVALID_VALUES = ["", "   ", "0", "-5", "1.5", "abc", "15abc", "9007199254740993"];

  it("retains documented defaults for all 11 rate-limit variables when absent", async () => {
    for (const spec of RATE_LIMIT_SPECS) {
      delete process.env[spec.env];
    }
    vi.resetModules();
    const { ROOK_SERVER_CONFIG } = await import("../src/config.js");

    for (const spec of RATE_LIMIT_SPECS) {
      expect(ROOK_SERVER_CONFIG.rateLimits[spec.key]).toBe(spec.def);
    }
  });

  it("parses valid positive integer overrides individually for each of the 11 rate-limit variables", async () => {
    for (const spec of RATE_LIMIT_SPECS) {
      for (const s of RATE_LIMIT_SPECS) {
        delete process.env[s.env];
      }
      process.env[spec.env] = `  ${spec.valid}  `;
      vi.resetModules();
      const { ROOK_SERVER_CONFIG } = await import("../src/config.js");
      expect(ROOK_SERVER_CONFIG.rateLimits[spec.key]).toBe(Number(spec.valid));
    }
  });

  it("fails startup clearly when any of the 11 rate-limit variables has an invalid value", async () => {
    for (let i = 0; i < RATE_LIMIT_SPECS.length; i += 1) {
      const spec = RATE_LIMIT_SPECS[i];
      for (const s of RATE_LIMIT_SPECS) {
        delete process.env[s.env];
      }
      process.env[spec.env] = INVALID_VALUES[i % INVALID_VALUES.length];
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(
        new RegExp(`Invalid ${spec.env}.*positive safe integer`)
      );
    }
  });

  it("rejects empty, whitespace, zero, negative, decimal, non-numeric, trailing-char, and unsafe integers in parsePositiveIntEnv", async () => {
    vi.resetModules();
    const { parsePositiveIntEnv } = await import("../src/config.js");

    expect(parsePositiveIntEnv("ROOK_TEST_LIMIT", 42, undefined)).toBe(42);
    expect(parsePositiveIntEnv("ROOK_TEST_LIMIT", 42, " 100 ")).toBe(100);

    for (const bad of INVALID_VALUES) {
      expect(() => parsePositiveIntEnv("ROOK_TEST_LIMIT", 42, bad)).toThrow(
        /Invalid ROOK_TEST_LIMIT.*positive safe integer/
      );
    }
  });
});
