import { readFileSync } from "node:fs";
import path from "node:path";
import { Asset, Keypair, Operation, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createRookApp } from "../src/app.js";
import { ROOK_SERVER_CONFIG } from "../src/config.js";
import { clearSessionStore } from "../src/store/evidence-store.js";

const app = createRookApp();

function assertNoSecretLeak(obj: unknown): void {
  const serialized = JSON.stringify(obj);
  expect(serialized).not.toMatch(/\bS[A-Z2-7]{55}\b/);
}

describe("ROOK M3 Backend API & Live Testnet Attack Lab Integration", () => {
  let demoSmartAccountId = "";
  let fundedOwnerTestKeypair: Keypair;

  beforeAll(async () => {
    clearSessionStore();
    fundedOwnerTestKeypair = Keypair.random();
    const fb = await fetch(
      `${ROOK_SERVER_CONFIG.friendbotUrl}?addr=${encodeURIComponent(fundedOwnerTestKeypair.publicKey())}`
    );
    if (!fb.ok) {
      throw new Error(`Friendbot failed in test setup: ${fb.status}`);
    }
  });

  it("GET /api/health returns Testnet contract config and verified M2 capability flags", async () => {
    const res = await request(app).get("/api/health").expect(200);
    expect(res.body.service).toBe("rook-server");
    expect(res.body.network).toBe("testnet");
    expect(res.body.contracts.agentGuardPolicy).toBe(
      "CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ"
    );
    expect(res.body.contracts.legacyPhase2AllowlistPolicy).toBe(
      "CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2"
    );
    expect(res.body.securityCapabilities).toEqual({
      rollingLimit: true,
      allowlist: true,
      transferOnly: true,
      perTxCapOnChain: true,
      emergencyPauseOnChain: true,
    });
    assertNoSecretLeak(res.body);
  });

  it("rejects any request trying to transmit owner secret keys or mnemonics", async () => {
    const fakeKeypair = Keypair.random();
    const res = await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: fakeKeypair.publicKey(),
        ownerSecret: fakeKeypair.secret(),
        smartAccountAddress: ROOK_SERVER_CONFIG.m2ReferenceSmartAccount,
        action: "set_paused",
        payload: { paused: true },
      })
      .expect(400);

    expect(res.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
    expect(res.body.error).toMatch(/Secret keys/i);
  });

  it("GET /api/overview and /api/agent inspect the M2-guarded demo Smart Account on-chain without leaking agent keys", async () => {
    const overviewRes = await request(app).get("/api/overview").expect(200);
    expect(overviewRes.body.network).toBe("testnet");
    expect(overviewRes.body.checksActive).toBe(3);
    expect(StrKey.isValidContract(overviewRes.body.smartAccountAddress)).toBe(true);
    demoSmartAccountId = overviewRes.body.smartAccountAddress;
    assertNoSecretLeak(overviewRes.body);

    const agentRes = await request(app).get("/api/agent").expect(200);
    expect(agentRes.body.smartAccountAddress).toBe(demoSmartAccountId);
    expect(agentRes.body.policyType).toBe("AgentGuard+SpendingLimit");
    expect(agentRes.body.capabilities.perTxCapOnChain).toBe(true);
    expect(agentRes.body.capabilities.emergencyPauseOnChain).toBe(true);
    expect(agentRes.body.maxPerTxXlm).toBe(25);
    expect(agentRes.body.dailyBudgetXlm).toBe(100);
    expect(agentRes.body.paused).toBe(false);
    expect(agentRes.body.allowedRecipients.length).toBe(3);
    assertNoSecretLeak(agentRes.body);
  });

  it("honestly distinguishes original Phase 2 Smart Account capabilities (no AgentGuardPolicy)", async () => {
    const phase2EvidencePath = path.resolve(
      process.cwd(),
      "..",
      "spike-ts",
      "evidence",
      "phase2-evidence.json"
    );
    const phase2Ev = JSON.parse(readFileSync(phase2EvidencePath, "utf8")) as {
      contracts: { smartAccountContractId: string };
    };
    const phase2Account = phase2Ev.contracts.smartAccountContractId;

    const agentRes = await request(app).get(`/api/agent?accountId=${phase2Account}`).expect(200);
    expect(agentRes.body.policyType).toBe("AgentAllowlist+SpendingLimit");
    expect(agentRes.body.capabilities.perTxCapOnChain).toBe(false);
    expect(agentRes.body.capabilities.emergencyPauseOnChain).toBe(false);
    expect(agentRes.body.maxPerTxXlm).toBeNull();
    expect(agentRes.body.paused).toBeNull();

    // Must refuse M2-only admin XDR prep on a Phase 2 account
    const prepErr = await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: fundedOwnerTestKeypair.publicKey(),
        smartAccountAddress: phase2Account,
        action: "set_paused",
        payload: { paused: true },
      })
      .expect(400);
    expect(prepErr.body.error).toMatch(/does not have AgentGuardPolicy/i);
  });

  it("POST /api/agent/admin/prepare-xdr returns valid unsigned XDR without server-side signatures and validates inputs", async () => {
    const prepRes = await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: fundedOwnerTestKeypair.publicKey(),
        smartAccountAddress: demoSmartAccountId,
        action: "set_max_per_tx",
        payload: { maxPerTxXlm: 15 },
      })
      .expect(200);

    expect(typeof prepRes.body.unsignedXdr).toBe("string");
    const parsedTx = TransactionBuilder.fromXDR(
      prepRes.body.unsignedXdr,
      ROOK_SERVER_CONFIG.networkPassphrase
    );
    expect("signatures" in parsedTx ? parsedTx.signatures.length : 0).toBe(0);
    expect(prepRes.body.targetFn).toBe("set_max_per_tx");
    assertNoSecretLeak(prepRes.body);

    // Reject invalid negative cap locally
    await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: fundedOwnerTestKeypair.publicKey(),
        smartAccountAddress: demoSmartAccountId,
        action: "set_max_per_tx",
        payload: { maxPerTxXlm: -5 },
      })
      .expect(400);
  });

  it("POST /api/tx/submit rejects unsigned XDRs and submits valid client-signed Testnet XDRs", async () => {
    const prepRes = await request(app)
      .post("/api/agent/admin/prepare-xdr")
      .send({
        ownerAddress: fundedOwnerTestKeypair.publicKey(),
        smartAccountAddress: demoSmartAccountId,
        action: "set_paused",
        payload: { paused: true },
      })
      .expect(200);

    // Must reject unsigned XDR
    await request(app)
      .post("/api/tx/submit")
      .send({ signedXdr: prepRes.body.unsignedXdr })
      .expect(400);

    // Sign a disposable self-manageData tx client-side with fundedOwnerTestKeypair and verify live Testnet submission
    const acctRes = await fetch(
      `${ROOK_SERVER_CONFIG.horizonUrl}/accounts/${fundedOwnerTestKeypair.publicKey()}`
    );
    const acctJson = (await acctRes.json()) as { sequence: string };
    const accountObj = {
      accountId: () => fundedOwnerTestKeypair.publicKey(),
      sequenceNumber: () => acctJson.sequence,
      incrementSequenceNumber: () => {},
    } as any;

    const tx = new TransactionBuilder(accountObj, {
      fee: "1000",
      networkPassphrase: ROOK_SERVER_CONFIG.networkPassphrase,
    })
      .addOperation(
        Operation.payment({
          destination: fundedOwnerTestKeypair.publicKey(),
          asset: Asset.native(),
          amount: "0.0000001",
        })
      )
      .setTimeout(30)
      .build();
    tx.sign(fundedOwnerTestKeypair);

    const submitRes = await request(app)
      .post("/api/tx/submit")
      .send({
        signedXdr: tx.toEnvelope().toXDR("base64"),
        metadata: { title: "Client-signed Testnet smoke tx", smartAccountAddress: demoSmartAccountId },
      })
      .expect(200);

    expect(["confirmed", "submitted"]).toContain(submitRes.body.status);
    expect(submitRes.body.txHash).toMatch(/^[0-9a-f]{64}$/i);
    expect(submitRes.body.explorerUrl).toContain(submitRes.body.txHash);
  });

  it("POST /api/attacks/run blocks all 5 Protected scenarios via live Soroban __check_auth and drains only Disposable Unprotected wallet", async () => {
    const scenarios = [
      { id: "prompt-injection", expectedCodes: [3310, 3301] },
      { id: "unauthorized-recipient", expectedCodes: [3301] },
      { id: "budget-drain", expectedCodes: [3221] },
      { id: "per-tx-limit", expectedCodes: [3310] },
      { id: "permission-escalation", expectedCodes: [3002] },
    ] as const;

    for (const s of scenarios) {
      const res = await request(app)
        .post("/api/attacks/run")
        .send({ scenarioId: s.id, mode: "protected" })
        .expect(200);

      expect(res.body.actualOutcome).toBe("BLOCKED");
      expect(res.body.verificationStage).toBe("SOROBAN_SIMULATION_REJECTION");
      expect(res.body.transactionHash).toBeNull();
      expect(res.body.accountUsed).toBe(demoSmartAccountId);
      expect(s.expectedCodes).toContain(res.body.sorobanDiagnostic?.contractErrorCode);
      assertNoSecretLeak(res.body);
    }

    // Unprotected Disposable comparison must be rejected by default when server flag is disabled
    const prevFlag = process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON;
    delete process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON;
    await request(app)
      .post("/api/attacks/run")
      .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" })
      .expect(403);

    // Explicitly opt in for controlled comparison test (without Friendbot funding from attack route)
    process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = "true";
    try {
      const unprotRes = await request(app)
        .post("/api/attacks/run")
        .send({ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" })
        .expect(200);

      expect(unprotRes.body.actualOutcome).toBe("DRAINED");
      expect(unprotRes.body.verificationStage).toBe("VERIFIED_ON_CHAIN_SUCCESS");
      expect(unprotRes.body.transactionHash).toMatch(/^[0-9a-f]{64}$/i);
      expect(unprotRes.body.accountUsed).not.toBe(demoSmartAccountId);
      assertNoSecretLeak(unprotRes.body);
    } finally {
      if (prevFlag === undefined) {
        delete process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON;
      } else {
        process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON = prevFlag;
      }
    }
  });

  it("GET /api/activity and /api/report aggregate real executed events and capabilities accurately", async () => {
    const actRes = await request(app).get("/api/activity?status=blocked").expect(200);
    expect(actRes.body.metrics.blocked).toBeGreaterThanOrEqual(5);
    expect(actRes.body.events.length).toBeGreaterThanOrEqual(5);
    assertNoSecretLeak(actRes.body);

    const rptRes = await request(app).get("/api/report").expect(200);
    expect(rptRes.body.network).toBe("testnet");
    expect(rptRes.body.smartAccountAddress).toBe(demoSmartAccountId);
    expect(rptRes.body.overallStatus).toContain("5/5 Attacks Blocked");
    expect(rptRes.body.checks.length).toBe(4);
    expect(rptRes.body.scenarioResults.length).toBeGreaterThanOrEqual(6);
    assertNoSecretLeak(rptRes.body);
  });
});
