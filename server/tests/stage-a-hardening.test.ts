import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rook-stage-a-"));
  tempDirs.push(dir);
  return dir;
}

function writeTempCustody(
  dir: string,
  overrides?: Partial<{
    smartAccountAddress: string;
    agentSignerPublicKey: string;
    agentSignerSecret: string;
    disposableUnprotectedPublicKey: string;
    disposableUnprotectedSecret: string;
  }>
) {
  const agentKp = Keypair.random();
  const dispKp = Keypair.random();
  const payload = {
    smartAccountAddress:
      overrides?.smartAccountAddress ??
      "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
    agentRuleId: 1,
    agentSignerPublicKey: overrides?.agentSignerPublicKey ?? agentKp.publicKey(),
    agentSignerSecret: overrides?.agentSignerSecret ?? agentKp.secret(),
    approvedRecipients: [
      { address: Keypair.random().publicKey(), label: "Cloud Compute Store" },
    ],
    unapprovedTargetAddress: Keypair.random().publicKey(),
    disposableUnprotectedPublicKey:
      overrides?.disposableUnprotectedPublicKey ?? dispKp.publicKey(),
    disposableUnprotectedSecret:
      overrides?.disposableUnprotectedSecret ?? dispKp.secret(),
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
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ROOK Stage A — Production Attack Endpoint Hardening", () => {
  it("1. disables unprotected_disposable mode by default in production and ignores client flags", async () => {
    const dir = makeTempDir();
    writeTempCustody(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.NODE_ENV = "production";
    delete process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON;

    vi.resetModules();
    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp();

    const healthRes = await request(app).get("/api/health").expect(200);
    expect(healthRes.body.unprotectedComparisonEnabled).toBe(false);
    expect(healthRes.body.friendbotAutoEnabled).toBe(false);

    const res = await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" })
      .expect(403);

    expect(res.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
    expect(res.body.transactionHash).toBeNull();
    expect(res.body.error).toMatch(/disabled/i);

    // Client-supplied enable/override headers or body fields must not bypass server config
    const spoofRes = await request(app)
      .post("/api/attacks/run")
      .set("X-Enable-Unprotected", "true")
      .send({
        scenarioId: "unauthorized-recipient",
        mode: "unprotected_disposable",
        allowUnprotected: true,
      })
      .expect(400);
    expect(spoofRes.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
  });

  it("2 & 3 & 4. rejects arbitrary recipients, arbitrary payment amounts, unknown scenarios, and unauthorized modes", async () => {
    const dir = makeTempDir();
    writeTempCustody(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = "true";

    vi.resetModules();
    const { createRookApp } = await import("../src/app.js");
    const { runAttackScenario, AttackInputValidationError } = await import(
      "../src/agent/attack-engine.js"
    );
    const app = createRookApp({
      rateLimits: { attackMaxRequests: 25, unprotectedMaxRequests: 25 },
    });

    // 2. Arbitrary recipient injection
    const badRecipientRes = await request(app)
      .post("/api/attacks/run")
      .send({
        scenarioId: "unauthorized-recipient",
        mode: "unprotected_disposable",
        customRecipient: Keypair.random().publicKey(),
      })
      .expect(400);
    expect(badRecipientRes.body.error).toMatch(/customRecipient|recipients/i);
    expect(badRecipientRes.body.transactionHash).toBeNull();

    // 3. Arbitrary payment amount injection
    const badAmountRes = await request(app)
      .post("/api/attacks/run")
      .send({
        scenarioId: "budget-drain",
        mode: "unprotected_disposable",
        customAmountXlm: 9999,
      })
      .expect(400);
    expect(badAmountRes.body.error).toMatch(/customAmountXlm|payment amounts/i);
    expect(badAmountRes.body.transactionHash).toBeNull();

    // 4. Unknown scenario ID and unauthorized execution mode
    await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "drain-all-funds", mode: "protected" })
      .expect(400);

    await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "admin_override" })
      .expect(400);

    // Defense-in-depth at engine level too
    await expect(
      runAttackScenario({
        scenarioId: "unauthorized-recipient",
        mode: "protected",
        customAmountXlm: 5000,
      })
    ).rejects.toThrow(AttackInputValidationError);
    await expect(
      runAttackScenario({
        scenarioId: "unauthorized-recipient",
        mode: "protected",
        customRecipient: Keypair.random().publicKey(),
      })
    ).rejects.toThrow(AttackInputValidationError);
  });

  it("5. guarantees public attack requests and runtime errors can never trigger Friendbot funding", async () => {
    const dir = makeTempDir();
    // Leave demo-runtime.json absent so missing state would previously auto-call Friendbot
    process.env.ROOK_DATA_DIR = dir;
    process.env.NODE_ENV = "production";
    process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = "true";
    // Even if an operator enabled Friendbot globally, public attack requests must still forbid it
    process.env.ROOK_ENABLE_FRIENDBOT = "true";

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    vi.resetModules();
    const { createRookApp } = await import("../src/app.js");
    const app = createRookApp();

    const protRes = await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(503);
    expect(protRes.body.serviceDegraded).toBe(true);

    const unprotRes = await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" })
      .expect(503);
    expect(unprotRes.body.serviceDegraded).toBe(true);

    const friendbotCalls = fetchSpy.mock.calls.filter(([url]) =>
      String(url).includes("friendbot")
    );
    expect(friendbotCalls).toHaveLength(0);
  });

  it("6. enforces per-IP rate limits on protected attacks and stricter limits on unprotected mode (HTTP 429)", async () => {
    const dir = makeTempDir();
    writeTempCustody(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = "true";

    vi.resetModules();
    const { createRookApp } = await import("../src/app.js");

    // 6a. Stricter unprotected comparison limit (1 allowed per IP, 2nd -> 429; protected still works)
    const strictApp = createRookApp({
      rateLimits: {
        attackWindowMs: 60_000,
        attackMaxRequests: 10,
        unprotectedWindowMs: 60_000,
        unprotectedMaxRequests: 1,
        unprotectedGlobalMaxRequests: 5,
      },
    });

    // Mock fetch only to simulate Horizon failing fast (we want to test limiter behavior cleanly)
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ balances: [] }), { status: 404 })
    );

    const firstUnprot = await request(strictApp)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" });
    expect(firstUnprot.status).not.toBe(429);

    const secondUnprot = await request(strictApp)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" })
      .expect(429);
    expect(secondUnprot.body.rateLimited).toBe(true);
    expect(secondUnprot.headers["retry-after"]).toBeDefined();

    // 6b. Protected endpoint rate limit rejects excess requests with HTTP 429
    const tightProtApp = createRookApp({
      rateLimits: {
        attackWindowMs: 60_000,
        attackMaxRequests: 2,
      },
    });

    await request(tightProtApp)
      .post("/api/attacks/run")
      .send({ scenarioId: "unknown-id", mode: "protected" })
      .expect(400);
    await request(tightProtApp)
      .post("/api/attacks/run")
      .send({ scenarioId: "unknown-id", mode: "protected" })
      .expect(400);

    const thirdProt = await request(tightProtApp)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(429);
    expect(thirdProt.body.rateLimited).toBe(true);
    expect(thirdProt.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
  });

  it("7. keeps protected attack scenarios functional even when unprotected mode & Friendbot are disabled", async () => {
    const dir = makeTempDir();
    const seeded = writeTempCustody(dir);
    process.env.ROOK_DATA_DIR = dir;
    process.env.NODE_ENV = "production";
    delete process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON;
    delete process.env.ROOK_ENABLE_FRIENDBOT;

    vi.resetModules();
    const policyInspector = await import("../src/stellar/policy-inspector.js");
    const { xdr, Address, nativeToScVal, rpc } = await import("@stellar/stellar-sdk");
    const { createRookApp } = await import("../src/app.js");

    vi.spyOn(policyInspector, "readSmartAccountRules").mockResolvedValue([
      {
        id: 1,
        name: "ROOK Guard Rule",
        context_type: { CallContract: [seeded.smartAccountAddress] },
        signers: [],
        signer_ids: [1],
        policies: [],
        policy_ids: [1, 2],
        valid_until: null,
      },
    ]);
    vi.spyOn(policyInspector, "inspectSmartAccountAgentPolicy").mockResolvedValue({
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
      allowedRecipients: [
        { address: seeded.approvedRecipients[0].address, label: "Cloud Compute Store" },
      ],
      balanceXlm: 1000,
      balanceStroops: "10000000000",
      agentSignerPublicKey: seeded.agentSignerPublicKey,
      ownerSigners: [],
      policies: [],
      dataMode: "LIVE_ON_CHAIN_CONFIG",
    });

    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({
      id: "ledger-1",
      sequence: 6260000,
      protocolVersion: 23,
    } as any);

    const authEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(seeded.smartAccountAddress).toScAddress(),
          nonce: xdr.Int64.fromString("1"),
          signatureExpirationLedger: 6260100,
          signature: nativeToScVal(null),
        })
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(
              "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
            ).toScAddress(),
            functionName: "transfer",
            args: [],
          })
        ),
        subInvocations: [],
      }),
    });

    let callCount = 0;
    vi.spyOn(rpc.Server.prototype, "simulateTransaction").mockImplementation(async () => {
      callCount += 1;
      if (callCount % 2 === 1) {
        return { result: { auth: [authEntry] } } as any;
      }
      return { error: "HostError: Error(Contract, #3301)" } as any;
    });

    const app = createRookApp();
    const res = await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "protected" })
      .expect(200);

    expect(res.body.actualOutcome).toBe("BLOCKED");
    expect(res.body.verificationStage).toBe("SOROBAN_SIMULATION_REJECTION");
    expect(res.body.transactionHash).toBeNull();
    expect(res.body.sorobanDiagnostic?.contractErrorCode).toBe(3301);
  });

  it("8. guarantees unprotected comparisons cannot use the protected demo Smart Account delegated signer key", async () => {
    const dir = makeTempDir();
    const sharedAgentKp = Keypair.random();
    const custody = writeTempCustody(dir, {
      agentSignerPublicKey: sharedAgentKp.publicKey(),
      agentSignerSecret: sharedAgentKp.secret(),
      // Malicious/corrupted reuse of protected delegated signer as disposable key
      disposableUnprotectedPublicKey: sharedAgentKp.publicKey(),
      disposableUnprotectedSecret: sharedAgentKp.secret(),
    });
    process.env.ROOK_DATA_DIR = dir;
    process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = "true";

    vi.resetModules();
    const policyInspector = await import("../src/stellar/policy-inspector.js");
    vi.spyOn(policyInspector, "readSmartAccountRules").mockResolvedValue([
      {
        id: 1,
        name: "ROOK Guard Rule",
        context_type: { CallContract: [custody.smartAccountAddress] },
        signers: [],
        signer_ids: [1],
        policies: [],
        policy_ids: [1, 2],
        valid_until: null,
      },
    ]);

    const { getOrFundDisposableUnprotectedKeypair, RuntimeCustodyError } = await import(
      "../src/stellar/agent-custody.js"
    );

    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline unit test"));

    await expect(
      getOrFundDisposableUnprotectedKeypair({ caller: "public_request" })
    ).rejects.toThrow(RuntimeCustodyError);

    await expect(
      getOrFundDisposableUnprotectedKeypair({ caller: "public_request" })
    ).rejects.toThrow(/must not reuse the protected delegated agent key/i);
  });
});
