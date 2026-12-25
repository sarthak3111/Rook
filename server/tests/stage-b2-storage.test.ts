import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SERVER_ROOT,
  StorageUnavailableError,
  probeDataDirHealth,
  resolveDataDir,
  validateAndPrepareDataDir,
} from "../src/config.js";

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rook-stage-b2-"));
  tempDirs.push(dir);
  return dir;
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

describe("ROOK Stage B2 — Storage Hardening & Vercel SPA Routing", () => {
  describe("A. ROOK_DATA_DIR resolution & startup validation", () => {
    it("preserves default local <SERVER_ROOT>/.data when ROOK_DATA_DIR is not configured", () => {
      const resolved = resolveDataDir(undefined, false, SERVER_ROOT);
      expect(resolved.isExplicit).toBe(false);
      expect(resolved.dataDir).toBe(path.join(SERVER_ROOT, ".data"));
    });

    it("trims valid explicit ROOK_DATA_DIR and rejects empty, whitespace-only, and null-byte values", () => {
      const base = makeTempDir();
      const target = path.join(base, "trimmed-vol");
      const trimmed = resolveDataDir(`  ${target}  `, true, SERVER_ROOT);
      expect(trimmed.isExplicit).toBe(true);
      expect(trimmed.dataDir).toBe(path.resolve(target));

      expect(() => resolveDataDir("", true, SERVER_ROOT)).toThrow(/empty or whitespace-only/i);
      expect(() => resolveDataDir("   \t\n ", true, SERVER_ROOT)).toThrow(
        /empty or whitespace-only/i
      );
      expect(() => resolveDataDir("/tmp/bad\0path", true, SERVER_ROOT)).toThrow(/null bytes/i);
    });

    it("rejects empty whitespace-only ROOK_DATA_DIR cleanly at module boot", async () => {
      process.env.ROOK_DATA_DIR = "   ";
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(
        /Invalid ROOK_DATA_DIR configuration/i
      );
    });

    it("creates missing explicit ROOK_DATA_DIR recursively without seeding wallets or demo-runtime.json", async () => {
      const base = makeTempDir();
      const nestedDir = path.join(base, "mounted", "volume", "rook");
      process.env.ROOK_DATA_DIR = nestedDir;
      process.env.NODE_ENV = "production";

      const fetchSpy = vi.spyOn(globalThis, "fetch");
      vi.resetModules();
      const { ROOK_SERVER_CONFIG } = await import("../src/config.js");

      expect(ROOK_SERVER_CONFIG.dataDir).toBe(nestedDir);
      expect(ROOK_SERVER_CONFIG.dataDirExplicit).toBe(true);
      expect(existsSync(nestedDir)).toBe(true);
      expect(statSync(nestedDir).isDirectory()).toBe(true);
      expect(readdirSync(nestedDir)).toEqual([]);
      expect(existsSync(path.join(nestedDir, "demo-runtime.json"))).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects regular-file paths and unwritable ancestor paths at startup", async () => {
      const base = makeTempDir();
      const regularFile = path.join(base, "not-a-dir.txt");
      writeFileSync(regularFile, "plain file", "utf8");

      expect(() => validateAndPrepareDataDir(regularFile, { probeWriteFile: true })).toThrow(
        /not a directory/i
      );

      // Nested path inside a regular file fails mkdirSync cleanly
      const impossibleNested = path.join(regularFile, "subdir");
      expect(() => validateAndPrepareDataDir(impossibleNested, { probeWriteFile: true })).toThrow(
        /Invalid ROOK_DATA_DIR configuration/i
      );

      process.env.ROOK_DATA_DIR = regularFile;
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(/not a directory/i);
    });

    it("detects unwritable storage via EACCES / EROFS probe failure without leaking host paths", async () => {
      const base = makeTempDir();
      const dir = path.join(base, "readonly-vol");
      validateAndPrepareDataDir(dir, { probeWriteFile: true });

      vi.doMock("node:fs", async () => {
        const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
        return {
          ...actual,
          writeFileSync: () => {
            throw Object.assign(new Error("EROFS: read-only file system"), {
              code: "EROFS",
            });
          },
        };
      });
      vi.resetModules();
      const { probeDataDirHealth: mockedProbe } = await import("../src/config.js");

      const health = mockedProbe(dir, { probeWriteFile: true });
      expect(health.healthy).toBe(false);
      expect(health.reason).toBe("unwritable");

      vi.doUnmock("node:fs");
    });
  });

  describe("B. Empty production volume & health separation", () => {
    it("distinguishes storageHealthy=true from custodyHealthy=false on empty production volume without auto-seeding", async () => {
      const base = makeTempDir();
      const emptyVolume = path.join(base, "empty-prod-volume");
      process.env.ROOK_DATA_DIR = emptyVolume;
      process.env.NODE_ENV = "production";
      delete process.env.ROOK_ENABLE_FRIENDBOT;

      const fetchSpy = vi.spyOn(globalThis, "fetch");
      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      const healthRes = await request(app).get("/api/health").expect(200);
      expect(healthRes.body.storageHealthy).toBe(true);
      expect(healthRes.body.storageStatus).toBe("ok");
      expect(healthRes.body.custodyHealthy).toBe(false);
      expect(healthRes.body.custodyStatus).toBe("uninitialized");
      expect(healthRes.body.protectedDemoAccount).toBeNull();
      expect(healthRes.body.serviceDegraded).toBe(false);

      // Must never expose local filesystem paths or secret patterns
      const serialized = JSON.stringify(healthRes.body);
      expect(serialized).not.toContain(emptyVolume);
      expect(serialized).not.toContain(base);
      expect(serialized).not.toMatch(/\bS[A-Z2-7]{55}\b/);

      // Directory remains empty — no automatic demo-runtime.json or Friendbot wallet creation
      expect(existsSync(path.join(emptyVolume, "demo-runtime.json"))).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("reports custodyHealthy=false (corrupted) on malformed custody file and HTTP 503 if storage becomes unavailable post-startup", async () => {
      const base = makeTempDir();
      const volDir = path.join(base, "vol-health");
      process.env.ROOK_DATA_DIR = volDir;
      process.env.NODE_ENV = "production";

      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      // 1. Corrupted demo-runtime.json -> storageHealthy: true, custodyHealthy: false, HTTP 503 + serviceDegraded: true
      writeFileSync(path.join(volDir, "demo-runtime.json"), "{ invalid-json", "utf8");
      const corruptRes = await request(app).get("/api/health").expect(503);
      expect(corruptRes.body.storageHealthy).toBe(true);
      expect(corruptRes.body.custodyHealthy).toBe(false);
      expect(corruptRes.body.custodyStatus).toBe("corrupted");
      expect(corruptRes.body.serviceDegraded).toBe(true);
      expect(JSON.stringify(corruptRes.body)).not.toContain(volDir);
      expect(JSON.stringify(corruptRes.body)).not.toContain("invalid-json");

      // 2. Valid demo-runtime.json -> custodyHealthy: true
      const agentKp = Keypair.random();
      writeFileSync(
        path.join(volDir, "demo-runtime.json"),
        JSON.stringify({
          smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
          agentRuleId: 1,
          agentSignerPublicKey: agentKp.publicKey(),
          agentSignerSecret: agentKp.secret(),
          approvedRecipients: [{ address: Keypair.random().publicKey(), label: "Merchant" }],
          unapprovedTargetAddress: Keypair.random().publicKey(),
          createdAt: new Date().toISOString(),
        }),
        "utf8"
      );
      const healthyRes = await request(app).get("/api/health").expect(200);
      expect(healthyRes.body.storageHealthy).toBe(true);
      expect(healthyRes.body.custodyHealthy).toBe(true);
      expect(healthyRes.body.custodyStatus).toBe("ready");
      expect(JSON.stringify(healthyRes.body)).not.toContain(agentKp.secret());

      // 3. Storage deleted/unmounted after startup -> HTTP 503 with honest unhealthy status
      rmSync(volDir, { recursive: true, force: true });
      const unavailableRes = await request(app).get("/api/health").expect(503);
      expect(unavailableRes.body.storageHealthy).toBe(false);
      expect(unavailableRes.body.storageStatus).toBe("missing");
      expect(unavailableRes.body.custodyHealthy).toBe(false);
      expect(unavailableRes.body.custodyStatus).toBe("unavailable");
      expect(unavailableRes.body.serviceDegraded).toBe(true);
      expect(JSON.stringify(unavailableRes.body)).not.toContain(volDir);

      // 4. Write operation (evidence persistence) fails safely with StorageUnavailableError if replaced with a file
      writeFileSync(volDir, "blocking-file", "utf8");
      const { StorageUnavailableError: DynamicStorageUnavailableError } = await import(
        "../src/config.js"
      );
      const { recordActivityEvent } = await import("../src/store/evidence-store.js");
      expect(() =>
        recordActivityEvent({
          id: "EVT-TEST",
          kind: "TEST",
          status: "blocked",
          statusLabel: "Blocked",
          verificationStage: "LOCAL_VALIDATION_REJECTION",
          title: "Storage outage check",
          recipient: agentKp.publicKey(),
          amountXlm: 0,
          securityRule: "Guard",
          dateIso: new Date().toISOString(),
          dateShort: "Dec 17",
          dateFull: "Dec 17, 2026",
          evidenceShort: "None",
          isBlocked: true,
          explanation: "Storage check",
          contractErrorCode: null,
          contractErrorName: null,
          transactionHash: null,
          explorerUrl: null,
          ledger: null,
          accountUsed: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
        })
      ).toThrow(DynamicStorageUnavailableError);
    });
  });

  describe("C. Atomic runtime persistence", () => {
    it("writes demo-runtime.json atomically and leaves original data intact if atomic rename fails", async () => {
      const base = makeTempDir();
      const volDir = path.join(base, "atomic-vol");
      process.env.ROOK_DATA_DIR = volDir;

      vi.resetModules();
      const fsMod = await import("node:fs");
      const { writePersistedRuntimeAtomic, loadPersistedRuntimeForAudit } = await import(
        "../src/stellar/agent-custody.js"
      );

      const runtimePath = path.join(volDir, "demo-runtime.json");
      const agent1 = Keypair.random();
      const state1 = {
        smartAccountAddress: "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
        agentRuleId: 1,
        agentSignerPublicKey: agent1.publicKey(),
        agentSignerSecret: agent1.secret(),
        approvedRecipients: [{ address: Keypair.random().publicKey(), label: "Cloud" }],
        unapprovedTargetAddress: Keypair.random().publicKey(),
        createdAt: new Date().toISOString(),
      };

      writePersistedRuntimeAtomic(runtimePath, volDir, state1);
      const loaded1 = loadPersistedRuntimeForAudit(runtimePath);
      expect(loaded1?.agentSignerPublicKey).toBe(agent1.publicKey());
      expect(readdirSync(volDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);

      // Simulate failure during renameSync via mocked node:fs before module load
      const originalBefore = readFileSync(runtimePath, "utf8");
      const agent2 = Keypair.random();
      vi.doMock("node:fs", async () => {
        const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
        return {
          ...actual,
          renameSync: () => {
            throw new Error("Simulated disk full during atomic rename");
          },
        };
      });
      vi.resetModules();
      const { writePersistedRuntimeAtomic: mockedAtomicWrite } = await import(
        "../src/stellar/agent-custody.js"
      );

      expect(() =>
        mockedAtomicWrite(runtimePath, volDir, {
          ...state1,
          agentSignerPublicKey: agent2.publicKey(),
          agentSignerSecret: agent2.secret(),
        })
      ).toThrow(/Runtime custody storage is unavailable/i);

      vi.doUnmock("node:fs");
      expect(readFileSync(runtimePath, "utf8")).toBe(originalBefore);
      expect(readdirSync(volDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    });
  });

  describe("D. Vercel SPA fallback rewrite rules (web/vercel.json)", () => {
    it("rewrites all SPA UI routes to /index.html while excluding /api/*, /assets/*, and /favicon.svg", () => {
      const vercelPath = path.resolve(SERVER_ROOT, "..", "web", "vercel.json");
      expect(existsSync(vercelPath)).toBe(true);

      const parsed = JSON.parse(readFileSync(vercelPath, "utf8")) as {
        rewrites?: Array<{ source: string; destination: string }>;
      };
      expect(Array.isArray(parsed.rewrites)).toBe(true);
      expect(parsed.rewrites).toHaveLength(1);

      const rule = parsed.rewrites![0];
      expect(rule.destination).toBe("/index.html");
      const re = new RegExp(`^${rule.source}$`);

      // Existing React Router UI paths + unknown UI routes must rewrite to /index.html
      for (const spaPath of [
        "/",
        "/agent",
        "/attack-lab",
        "/activity",
        "/security-report",
        "/unknown-route",
      ]) {
        expect(re.test(spaPath)).toBe(true);
      }

      // API paths and static assets must NOT be hijacked into /index.html
      for (const excludedPath of [
        "/api",
        "/api/",
        "/api/health",
        "/api/attacks/run",
        "/assets/index-D-byZalg.js",
        "/assets/index-bz-7Q1t4.css",
        "/favicon.svg",
      ]) {
        expect(re.test(excludedPath)).toBe(false);
      }
    });
  });
});
