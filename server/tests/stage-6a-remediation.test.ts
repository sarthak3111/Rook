import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWED_TESTNET_FRIENDBOT_HOSTS,
  ALLOWED_TESTNET_HORIZON_HOSTS,
  ALLOWED_TESTNET_RPC_HOSTS,
  SERVER_ROOT,
  StorageUnavailableError,
  validateStellarTestnetUrl,
} from "../src/config.js";
import { attachGracefulShutdown } from "../src/index.js";
import { RuntimeCustodyError } from "../src/stellar/agent-custody.js";
import type { ActivityRecord, StructuredAttackEvidence } from "../src/types/api.js";

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rook-stage-6a-"));
  tempDirs.push(dir);
  return dir;
}

function sampleActivity(id: string): ActivityRecord {
  return {
    id,
    kind: "TEST",
    status: "blocked",
    statusLabel: "Blocked",
    verificationStage: "LOCAL_VALIDATION_REJECTION",
    title: "Stage 6A Test",
    recipient: Keypair.random().publicKey(),
    amountXlm: 0,
    securityRule: "AgentGuardPolicy",
    dateIso: "2026-12-26T00:00:00.000Z",
    dateShort: "Dec 26",
    dateFull: "Dec 26, 2026",
    evidenceShort: "None",
    isBlocked: true,
    explanation: "Isolated test event",
    contractErrorCode: null,
    contractErrorName: null,
    transactionHash: null,
    explorerUrl: null,
    ledger: null,
    accountUsed: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
  };
}

function sampleEvidence(evidenceId: string): StructuredAttackEvidence {
  return {
    evidenceId,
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
    outcomeSummary: "Blocked",
    explanation: "Isolated test evidence",
    localValidationError: null,
    sorobanDiagnostic: null,
    transactionHash: null,
    explorerUrl: null,
    ledger: null,
    relevantPolicyConfig: null,
    timestamp: "2026-12-26T00:00:00.000Z",
    network: "testnet",
  };
}

afterEach(() => {
  vi.useRealTimers();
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

describe("ROOK Stage 6A — Deployment Blocker Remediation", () => {
  describe("Finding 1: Explicit 0.0.0.0 bind & graceful shutdown", () => {
    it("binds explicitly to 0.0.0.0 in server entrypoint source", () => {
      const indexSource = readFileSync(path.join(SERVER_ROOT, "src", "index.ts"), "utf8");
      expect(indexSource).toMatch(/app\.listen\(\s*ROOK_SERVER_CONFIG\.port\s*,\s*"0\.0\.0\.0"/);
      expect(indexSource).toContain("attachGracefulShutdown(server)");
    });

    it("closes cleanly on SIGTERM, clears timeout, removes listeners, and ignores duplicate signals", () => {
      vi.useFakeTimers();
      const proc = new EventEmitter();
      const onExit = vi.fn();
      const logger = { log: vi.fn(), error: vi.fn() };
      const closeIdleConnections = vi.fn();
      let closeCalls = 0;
      const server = {
        close(cb?: (err?: Error) => void) {
          closeCalls += 1;
          cb?.();
        },
        closeIdleConnections,
      };

      const controller = attachGracefulShutdown(server, {
        timeoutMs: 5000,
        processTarget: proc,
        onExit,
        logger,
      });

      proc.emit("SIGTERM");
      proc.emit("SIGINT");
      proc.emit("SIGTERM");
      vi.advanceTimersByTime(10_000);

      expect(closeCalls).toBe(1);
      expect(closeIdleConnections).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith(0);
      expect(proc.listenerCount("SIGTERM")).toBe(0);
      expect(proc.listenerCount("SIGINT")).toBe(0);
      controller.cleanup();
    });

    it("handles async close errors safely, clears timeout, removes listeners, and exits 1 without leaking raw error text", () => {
      vi.useFakeTimers();
      const proc = new EventEmitter();
      const onExit = vi.fn();
      const logger = { log: vi.fn(), error: vi.fn() };
      const server = {
        close(cb?: (err?: Error) => void) {
          cb?.(new Error("SENSITIVE_INTERNAL_DETAIL_DO_NOT_LOG"));
        },
      };

      attachGracefulShutdown(server, {
        timeoutMs: 5000,
        processTarget: proc,
        onExit,
        logger,
      });

      proc.emit("SIGINT");
      vi.advanceTimersByTime(10_000);

      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith(1);
      expect(proc.listenerCount("SIGTERM")).toBe(0);
      expect(proc.listenerCount("SIGINT")).toBe(0);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(
        "SENSITIVE_INTERNAL_DETAIL_DO_NOT_LOG"
      );
    });

    it("catches synchronous exceptions from server.close(), clears timeout, and exits 1 once", () => {
      vi.useFakeTimers();
      const proc = new EventEmitter();
      const onExit = vi.fn();
      const logger = { log: vi.fn(), error: vi.fn() };
      const server = {
        close() {
          throw new Error("SYNC_CLOSE_SECRET");
        },
      };

      attachGracefulShutdown(server, {
        timeoutMs: 5000,
        processTarget: proc,
        onExit,
        logger,
      });

      proc.emit("SIGTERM");
      vi.advanceTimersByTime(10_000);

      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith(1);
      expect(proc.listenerCount("SIGTERM")).toBe(0);
      expect(proc.listenerCount("SIGINT")).toBe(0);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain("SYNC_CLOSE_SECRET");
    });

    it("forces bounded timeout exit(1) when server.close() never resolves and invokes onExit at most once", () => {
      vi.useFakeTimers();
      const proc = new EventEmitter();
      const onExit = vi.fn();
      const logger = { log: vi.fn(), error: vi.fn() };
      let storedCb: ((err?: Error) => void) | undefined;
      const server = {
        close(cb?: (err?: Error) => void) {
          storedCb = cb;
        },
      };

      attachGracefulShutdown(server, {
        timeoutMs: 2500,
        processTarget: proc,
        onExit,
        logger,
      });

      proc.emit("SIGTERM");
      expect(onExit).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2500);
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith(1);
      expect(proc.listenerCount("SIGTERM")).toBe(0);
      expect(proc.listenerCount("SIGINT")).toBe(0);

      // Late close callback must not trigger a second exit
      storedCb?.();
      expect(onExit).toHaveBeenCalledTimes(1);
    });

    it("cleanup() detaches listeners cleanly before shutdown is triggered", () => {
      const proc = new EventEmitter();
      const controller = attachGracefulShutdown(
        { close: vi.fn() },
        { processTarget: proc, onExit: vi.fn(), logger: { log: vi.fn(), error: vi.fn() } }
      );
      expect(proc.listenerCount("SIGTERM")).toBe(1);
      expect(proc.listenerCount("SIGINT")).toBe(1);

      controller.cleanup();
      controller.cleanup();
      expect(proc.listenerCount("SIGTERM")).toBe(0);
      expect(proc.listenerCount("SIGINT")).toBe(0);
    });
  });

  describe("Finding 3: Strict Stellar Testnet URL validation", () => {
    it("accepts valid Testnet defaults and explicit root Testnet URLs (with or without trailing slash)", async () => {
      expect(
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://soroban-testnet.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toBe("https://soroban-testnet.stellar.org");
      expect(
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://soroban-testnet.stellar.org/",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toBe("https://soroban-testnet.stellar.org");
      expect(
        validateStellarTestnetUrl(
          "ROOK_HORIZON_URL",
          "https://horizon-testnet.stellar.org/",
          ALLOWED_TESTNET_HORIZON_HOSTS
        )
      ).toBe("https://horizon-testnet.stellar.org");
      expect(
        validateStellarTestnetUrl(
          "ROOK_FRIENDBOT_URL",
          "https://friendbot.stellar.org",
          ALLOWED_TESTNET_FRIENDBOT_HOSTS
        )
      ).toBe("https://friendbot.stellar.org");

      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;
      delete process.env.ROOK_RPC_URL;
      delete process.env.ROOK_HORIZON_URL;
      delete process.env.ROOK_FRIENDBOT_URL;
      vi.resetModules();
      const { ROOK_SERVER_CONFIG } = await import("../src/config.js");
      expect(ROOK_SERVER_CONFIG.rpcUrl).toBe("https://soroban-testnet.stellar.org");
      expect(ROOK_SERVER_CONFIG.horizonUrl).toBe("https://horizon-testnet.stellar.org");
      expect(ROOK_SERVER_CONFIG.friendbotUrl).toBe("https://friendbot.stellar.org");
    });

    it("rejects Mainnet Horizon, Mainnet/Pubnet hosts, non-HTTPS, credentials, non-default ports, unexpected paths, query/hash, and unknown hosts", () => {
      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_HORIZON_URL",
          "https://horizon.stellar.org",
          ALLOWED_TESTNET_HORIZON_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://rpc.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://mainnet.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://pubnet.example.com",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "http://soroban-testnet.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/https:\/\//i);

      let credErr = "";
      try {
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://myuser:supersecretpass@soroban-testnet.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        );
      } catch (err) {
        credErr = err instanceof Error ? err.message : String(err);
      }
      expect(credErr).toMatch(/embedded credentials are forbidden/i);
      expect(credErr).not.toContain("myuser");
      expect(credErr).not.toContain("supersecretpass");

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://soroban-testnet.stellar.org:8443",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/non-default ports/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_HORIZON_URL",
          "https://horizon-testnet.stellar.org/accounts",
          ALLOWED_TESTNET_HORIZON_HOSTS
        )
      ).toThrow(/unexpected path/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_FRIENDBOT_URL",
          "https://friendbot.stellar.org/?addr=G123",
          ALLOWED_TESTNET_FRIENDBOT_HOSTS
        )
      ).toThrow(/query strings/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_FRIENDBOT_URL",
          "https://friendbot.stellar.org/#frag",
          ALLOWED_TESTNET_FRIENDBOT_HOSTS
        )
      ).toThrow(/query strings/i);

      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://soroban-testnet.evil.example",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);

      // Cross-endpoint mismatch must also be rejected
      expect(() =>
        validateStellarTestnetUrl(
          "ROOK_RPC_URL",
          "https://horizon-testnet.stellar.org",
          ALLOWED_TESTNET_RPC_HOSTS
        )
      ).toThrow(/approved Stellar Testnet endpoint/i);
    });

    it("fails module startup cleanly on explicit empty or Mainnet Horizon env values", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;
      process.env.ROOK_HORIZON_URL = "https://horizon.stellar.org";
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(/ROOK_HORIZON_URL/i);

      process.env.ROOK_HORIZON_URL = "   ";
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(/must not be empty/i);
    });
  });

  describe("Finding 4: Preserve corrupted evidence & activity store files", () => {
    it("warns without leaking content/paths, preserves corrupted JSON byte-for-byte, and fails writes closed", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;

      const evidencePath = path.join(dir, "attack-evidence.json");
      const activityPath = path.join(dir, "activity-events.json");
      const corruptEvidenceRaw = "{broken-evidence-SECRET_MARKER";
      const corruptActivityRaw = '{"not":"an-array","token":"SECRET_ACTIVITY"}';
      writeFileSync(evidencePath, corruptEvidenceRaw, "utf8");
      writeFileSync(activityPath, corruptActivityRaw, "utf8");

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.resetModules();
      const store = await import("../src/store/evidence-store.js");
      const { StorageUnavailableError: DynamicStorageError } = await import("../src/config.js");

      // Reads return [] to preserve API contracts while emitting sanitized warnings
      expect(store.listAttackEvidence()).toEqual([]);
      expect(store.listActivityEvents()).toEqual([]);
      const warningText = JSON.stringify(warnSpy.mock.calls);
      expect(warningText).toContain("attack-evidence.json");
      expect(warningText).toContain("activity-events.json");
      expect(warningText).not.toContain("SECRET_MARKER");
      expect(warningText).not.toContain("SECRET_ACTIVITY");
      expect(warningText).not.toContain(dir);

      // Writes fail closed with StorageUnavailableError and keep original files untouched
      expect(() => store.recordActivityEvent(sampleActivity("EVT-1"))).toThrow(DynamicStorageError);
      expect(() => store.recordAttackEvidence(sampleEvidence("ATK-1"))).toThrow(
        DynamicStorageError
      );
      expect(() => store.clearSessionStore()).toThrow(DynamicStorageError);

      expect(readFileSync(evidencePath, "utf8")).toBe(corruptEvidenceRaw);
      expect(readFileSync(activityPath, "utf8")).toBe(corruptActivityRaw);
    });

    it("prevents partial updates when only activity-events.json is corrupted during recordAttackEvidence()", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;

      const evidencePath = path.join(dir, "attack-evidence.json");
      const activityPath = path.join(dir, "activity-events.json");
      const initialEvidence = JSON.stringify([sampleEvidence("ATK-EXISTING")], null, 2);
      const corruptActivityRaw = "{corrupt-activity";
      writeFileSync(evidencePath, initialEvidence, "utf8");
      writeFileSync(activityPath, corruptActivityRaw, "utf8");

      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.resetModules();
      const store = await import("../src/store/evidence-store.js");
      const { StorageUnavailableError: DynamicStorageError } = await import("../src/config.js");

      expect(() => store.recordAttackEvidence(sampleEvidence("ATK-NEW"))).toThrow(
        DynamicStorageError
      );
      expect(readFileSync(evidencePath, "utf8")).toBe(initialEvidence);
      expect(readFileSync(activityPath, "utf8")).toBe(corruptActivityRaw);
    });

    it("preserves atomic writes and 200-entry cap on healthy files", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;

      vi.resetModules();
      const store = await import("../src/store/evidence-store.js");

      for (let i = 0; i < 205; i += 1) {
        store.recordActivityEvent(sampleActivity(`EVT-${i}`));
      }
      const events = store.listActivityEvents();
      expect(events).toHaveLength(200);
      expect(events[0].id).toBe("EVT-204");
      expect(events[199].id).toBe("EVT-5");
    });
  });

  describe("Finding 5: Sanitized Express error handling", () => {
    it("returns HTTP 400 on malformed JSON payloads", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;
      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      const res = await request(app)
        .post("/api/attacks/run")
        .set("Content-Type", "application/json")
        .send("{bad json")
        .expect(400);

      expect(res.body).toEqual({
        error: "Invalid JSON request payload.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
      });
    });

    it("returns sanitized HTTP 500 for unexpected errors (even mentioning 'network' or 'rpc') and preserves safe 4xx/503 statuses", async () => {
      const dir = makeTempDir();
      process.env.ROOK_DATA_DIR = dir;
      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

      // Mount test-only routes before the global error handler by cloning middleware stack order via supertest on a minimal wrapper
      const app = createRookApp();
      const errorHandlerLayer = (app as unknown as { _router: { stack: Array<{ handle: express.ErrorRequestHandler }> } })._router.stack
        .filter((l) => l.handle.length === 4)
        .pop()!;

      const testApp = express();
      testApp.get("/boom", (_req, _res, next) => {
        next(new Error("EACCES /secret/path/demo-runtime.json network rpc token=SABC123"));
      });
      testApp.get("/storage-down", (_req, _res, next) => {
        next(new StorageUnavailableError("Internal path /var/data/rook denied"));
      });
      testApp.get("/custody-down", (_req, _res, next) => {
        next(new RuntimeCustodyError("Malformed /var/data/rook/demo-runtime.json"));
      });
      for (const status of [401, 403, 404, 409, 429, 503]) {
        testApp.get(`/status-${status}`, (_req, _res, next) => {
          next(Object.assign(new Error(`raw-secret-${status}`), { status }));
        });
      }
      testApp.use(errorHandlerLayer.handle);

      const boomRes = await request(testApp).get("/boom").expect(500);
      expect(boomRes.body).toEqual({
        error: "Internal server error.",
        verificationStage: "LOCAL_VALIDATION_REJECTION",
        serviceDegraded: false,
      });
      expect(JSON.stringify(boomRes.body)).not.toContain("demo-runtime.json");
      expect(JSON.stringify(boomRes.body)).not.toContain("SABC123");
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("SABC123");

      const storageRes = await request(testApp).get("/storage-down").expect(503);
      expect(storageRes.body.serviceDegraded).toBe(true);
      expect(JSON.stringify(storageRes.body)).not.toContain("/var/data/rook");

      const custodyRes = await request(testApp).get("/custody-down").expect(503);
      expect(custodyRes.body.serviceDegraded).toBe(true);
      expect(JSON.stringify(custodyRes.body)).not.toContain("/var/data/rook");

      for (const status of [401, 403, 404, 409, 429, 503]) {
        const res = await request(testApp).get(`/status-${status}`).expect(status);
        expect(res.body.verificationStage).toBe("LOCAL_VALIDATION_REJECTION");
        expect(JSON.stringify(res.body)).not.toContain(`raw-secret-${status}`);
      }
    });
  });
});
