import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseCorsOrigins,
  parsePortValue,
  parseTrustProxy,
} from "../src/config.js";

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rook-stage-b1-"));
  tempDirs.push(dir);
  return dir;
}

function seedCustodyFile(dir: string): void {
  const agentKp = Keypair.random();
  writeFileSync(
    path.join(dir, "demo-runtime.json"),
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

describe("ROOK Stage B1 — Configuration Validation & Network Security", () => {
  describe("A. CORS origin allowlist", () => {
    it("allows configured exact CORS origins and preserves legacy ROOK_ALLOWED_ORIGIN compatibility", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      process.env.NODE_ENV = "production";
      process.env.ROOK_CORS_ORIGINS =
        "https://rook-app.vercel.app, https://preview.rook.example";

      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      const allowed1 = await request(app)
        .get("/api/health")
        .set("Origin", "https://rook-app.vercel.app")
        .expect(200);
      expect(allowed1.headers["access-control-allow-origin"]).toBe(
        "https://rook-app.vercel.app"
      );
      expect(allowed1.headers["access-control-allow-credentials"]).toBeUndefined();

      const allowed2 = await request(app)
        .get("/api/health")
        .set("Origin", "https://preview.rook.example")
        .expect(200);
      expect(allowed2.headers["access-control-allow-origin"]).toBe(
        "https://preview.rook.example"
      );

      // Backward compatibility when ROOK_CORS_ORIGINS is omitted and ROOK_ALLOWED_ORIGIN is set
      expect(
        parseCorsOrigins({
          rawLegacyAllowedOrigin: "https://legacy-rook.vercel.app",
          isProduction: true,
        })
      ).toEqual(["https://legacy-rook.vercel.app"]);

      // Non-production default preserves local Vite workflow
      expect(parseCorsOrigins({ isProduction: false })).toEqual([
        "http://localhost:5173",
        "http://127.0.0.1:5173",
      ]);

      // Production default denies cross-origin requests when unconfigured
      expect(parseCorsOrigins({ isProduction: true })).toEqual([]);
    });

    it("rejects unapproved origins and substring/wildcard spoofs without granting CORS access", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      process.env.NODE_ENV = "production";
      process.env.ROOK_CORS_ORIGINS = "https://rook-app.vercel.app";

      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      for (const badOrigin of [
        "https://evil.example",
        "https://rook-app.vercel.app.evil.com",
        "http://rook-app.vercel.app",
        "null",
      ]) {
        const res = await request(app)
          .get("/api/health")
          .set("Origin", badOrigin)
          .expect(200);
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      }

      // Wildcard, paths, trailing slashes, and malformed entries fail validation cleanly
      expect(() =>
        parseCorsOrigins({ rawCorsOrigins: "*", isProduction: true })
      ).toThrow(/wildcard/i);
      expect(() =>
        parseCorsOrigins({ rawCorsOrigins: "https://*.vercel.app", isProduction: true })
      ).toThrow(/wildcard/i);
      expect(() =>
        parseCorsOrigins({ rawCorsOrigins: "https://rook-app.vercel.app/", isProduction: true })
      ).toThrow(/trailing slash/i);
      expect(() =>
        parseCorsOrigins({ rawCorsOrigins: "not-a-url", isProduction: true })
      ).toThrow(/valid http:\/\/ or https:\/\//i);
    });

    it("handles requests without an Origin header cleanly for health checks and server calls", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      process.env.NODE_ENV = "production";
      delete process.env.ROOK_CORS_ORIGINS;
      delete process.env.ROOK_ALLOWED_ORIGIN;

      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp();

      const res = await request(app).get("/api/health").expect(200);
      expect(res.body.service).toBe("rook-server");
      expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("handles CORS preflight OPTIONS properly for allowed and unapproved origins without consuming rate limits", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      process.env.NODE_ENV = "production";
      process.env.ROOK_CORS_ORIGINS = "https://rook-app.vercel.app";

      vi.resetModules();
      const { createRookApp } = await import("../src/app.js");
      const app = createRookApp({
        rateLimits: { attackWindowMs: 60_000, attackMaxRequests: 1 },
      });

      const okPreflight = await request(app)
        .options("/api/attacks/run")
        .set("Origin", "https://rook-app.vercel.app")
        .set("Access-Control-Request-Method", "POST")
        .expect(204);
      expect(okPreflight.headers["access-control-allow-origin"]).toBe(
        "https://rook-app.vercel.app"
      );

      const deniedPreflight = await request(app)
        .options("/api/attacks/run")
        .set("Origin", "https://evil.example")
        .set("Access-Control-Request-Method", "POST");
      expect([200, 204, 403]).toContain(deniedPreflight.status);
      expect(deniedPreflight.headers["access-control-allow-origin"]).toBeUndefined();

      // Preflights above must not have consumed the 1-request attack rate limit
      await request(app)
        .post("/api/attacks/run")
        .set("Origin", "https://rook-app.vercel.app")
        .send({ scenarioId: "invalid-scenario" })
        .expect(400);

      await request(app)
        .post("/api/attacks/run")
        .set("Origin", "https://rook-app.vercel.app")
        .send({ scenarioId: "invalid-scenario" })
        .expect(429);
    });
  });

  describe("B. Configurable PORT with strict validation", () => {
    it("resolves PORT > ROOK_PORT > 4000 precedence cleanly", async () => {
      expect(parsePortValue(undefined, undefined)).toBe(4000);
      expect(parsePortValue("", "")).toBe(4000);
      expect(parsePortValue(undefined, "4500")).toBe(4500);
      expect(parsePortValue("10000", "4500")).toBe(10000);

      delete process.env.PORT;
      delete process.env.ROOK_PORT;
      vi.resetModules();
      const defaultMod = await import("../src/config.js");
      expect(defaultMod.ROOK_SERVER_CONFIG.port).toBe(4000);

      process.env.ROOK_PORT = "4500";
      process.env.PORT = "9090";
      vi.resetModules();
      const overrideMod = await import("../src/config.js");
      expect(overrideMod.ROOK_SERVER_CONFIG.port).toBe(9090);
    });

    it("fails clearly on invalid PORT or ROOK_PORT values", async () => {
      for (const bad of ["0", "-1", "65536", "70000", "abc", "4000px", "12.5"]) {
        expect(() => parsePortValue(bad, "4000")).toThrow(/Invalid PORT value/i);
        expect(() => parsePortValue(undefined, bad)).toThrow(/Invalid ROOK_PORT value/i);
      }

      process.env.PORT = "not-a-port";
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(/Invalid PORT value/i);
    });
  });

  describe("C. Configurable ROOK_TRUST_PROXY", () => {
    it("defaults to false and rejects spoofed X-Forwarded-For bypass attempts", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      delete process.env.ROOK_TRUST_PROXY;

      expect(parseTrustProxy(undefined)).toBe(false);
      expect(parseTrustProxy("false")).toBe(false);
      expect(parseTrustProxy("0")).toBe(false);

      vi.resetModules();
      const { ROOK_SERVER_CONFIG } = await import("../src/config.js");
      const { createRookApp } = await import("../src/app.js");
      expect(ROOK_SERVER_CONFIG.trustProxy).toBe(false);

      const app = createRookApp({
        rateLimits: { attackWindowMs: 60_000, attackMaxRequests: 2 },
      });

      // Even with rotating spoofed X-Forwarded-For headers, socket IP stays shared and gets rate-limited
      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "198.51.100.1")
        .send({ scenarioId: "invalid" })
        .expect(400);

      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "198.51.100.2")
        .send({ scenarioId: "invalid" })
        .expect(400);

      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "198.51.100.3")
        .send({ scenarioId: "invalid" })
        .expect(429);
    });

    it("supports explicit ROOK_TRUST_PROXY=1 for single-proxy deployments without breaking rate limits", async () => {
      const dir = makeTempDir();
      seedCustodyFile(dir);
      process.env.ROOK_DATA_DIR = dir;
      process.env.ROOK_TRUST_PROXY = "1";

      expect(parseTrustProxy("loopback")).toBe("loopback");
      expect(parseTrustProxy("linklocal")).toBe("linklocal");
      expect(parseTrustProxy("uniquelocal")).toBe("uniquelocal");

      vi.resetModules();
      const { ROOK_SERVER_CONFIG } = await import("../src/config.js");
      const { createRookApp } = await import("../src/app.js");
      expect(ROOK_SERVER_CONFIG.trustProxy).toBe(1);

      const app = createRookApp({
        rateLimits: { attackWindowMs: 60_000, attackMaxRequests: 1 },
      });

      // Distinct clients behind 1 proxy hop have separate IP buckets
      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "203.0.113.10")
        .send({ scenarioId: "invalid" })
        .expect(400);

      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "203.0.113.20")
        .send({ scenarioId: "invalid" })
        .expect(400);

      // Same client IP repeating through the proxy hits 429
      await request(app)
        .post("/api/attacks/run")
        .set("X-Forwarded-For", "203.0.113.10")
        .send({ scenarioId: "invalid" })
        .expect(429);
    });

    it('rejects unsafe "true" and malformed ROOK_TRUST_PROXY values', async () => {
      for (const bad of ["true", "TRUE", "-1", "11", "yes", "1.5"]) {
        expect(() => parseTrustProxy(bad)).toThrow(/Invalid ROOK_TRUST_PROXY value/i);
      }

      process.env.ROOK_TRUST_PROXY = "true";
      vi.resetModules();
      await expect(import("../src/config.js")).rejects.toThrow(
        /unrestricted proxy trust is forbidden/i
      );
    });
  });
});
