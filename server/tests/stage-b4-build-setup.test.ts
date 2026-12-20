import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REPO_ROOT, SERVER_ROOT } from "../src/config.js";

const tempDirs: string[] = [];
const tempJunctions: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  // Always unlink directory junctions before recursive cleanup so target node_modules is never traversed.
  while (tempJunctions.length > 0) {
    const j = tempJunctions.pop();
    if (j && existsSync(j)) {
      try {
        unlinkSync(j);
      } catch {
        rmSync(j, { recursive: false, force: true });
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ROOK Stage B4.1.1 — Compiled Build Paths, Module Resolution & Deployment Alignment", () => {
  it("compiles server and cross-directory spike-ts modules to expected paths and resolves them safely in an isolated Node process", () => {
    const tmpStage = createTempDir("rook-b4-stage-");
    const tmpDist = path.join(tmpStage, "dist");
    const tmpDataDir = createTempDir("rook-b4-vol-");

    writeFileSync(
      path.join(tmpStage, "package.json"),
      JSON.stringify({ name: "rook-server-stage-test", type: "module" }),
      "utf8"
    );

    const serverNodeModules = path.join(SERVER_ROOT, "node_modules");
    const stagedNodeModules = path.join(tmpStage, "node_modules");
    symlinkSync(serverNodeModules, stagedNodeModules, "junction");
    tempJunctions.push(stagedNodeModules);

    const tscCli = path.join(SERVER_ROOT, "node_modules", "typescript", "bin", "tsc");
    execFileSync(
      process.execPath,
      [tscCli, "-p", path.join(SERVER_ROOT, "tsconfig.json"), "--outDir", tmpDist],
      { cwd: SERVER_ROOT, stdio: "pipe" }
    );

    const expectedArtifacts = [
      "server/src/index.js",
      "server/src/scripts/setup-demo.js",
      "server/src/app.js",
      "server/src/config.js",
      "server/src/stellar/agent-custody.js",
      "server/src/stellar/policy-inspector.js",
      "spike-ts/src/config.js",
      "spike-ts/src/allowlist-policy-client.js",
      "spike-ts/src/guard-policy-client.js",
      "spike-ts/src/node-webauthn.js",
    ];
    for (const relPath of expectedArtifacts) {
      expect(existsSync(path.join(tmpDist, relPath))).toBe(true);
    }

    // Verify statically that compiled setup-demo.js targets compiled relative modules (never executes setup-demo.js).
    const setupDemoJs = readFileSync(
      path.join(tmpDist, "server/src/scripts/setup-demo.js"),
      "utf8"
    );
    expect(setupDemoJs).toContain("../stellar/agent-custody.js");
    expect(setupDemoJs).toContain("../stellar/policy-inspector.js");

    // Verify pure compiled ESM module resolution in a separate Node process with NO tsx and NO spike-ts/node_modules.
    const probeScript = `
      const configUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "server/src/config.js")).href)};
      const appUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "server/src/app.js")).href)};
      const custodyUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "server/src/stellar/agent-custody.js")).href)};
      const allowlistUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "spike-ts/src/allowlist-policy-client.js")).href)};
      const guardUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "spike-ts/src/guard-policy-client.js")).href)};
      const webauthnUrl = ${JSON.stringify(pathToFileURL(path.join(tmpDist, "spike-ts/src/node-webauthn.js")).href)};

      const { ROOK_SERVER_CONFIG, isFriendbotEnabled } = await import(configUrl);
      const { createRookApp } = await import(appUrl);
      const { getCustodyHealthStatus } = await import(custodyUrl);
      const { decodeRookPolicyError } = await import(allowlistUrl);
      const { encodeGuardInstallParams } = await import(guardUrl);
      const { createNodeWebAuthnProvider } = await import(webauthnUrl);

      const app = createRookApp();
      const custody = getCustodyHealthStatus();
      const decoded = decodeRookPolicyError(3310);

      console.log(JSON.stringify({
        hasApp: typeof app === "function",
        dataDir: ROOK_SERVER_CONFIG.dataDir,
        friendbotEnabled: isFriendbotEnabled(),
        custody,
        decodedName: decoded?.name ?? null,
        hasGuardEncoder: typeof encodeGuardInstallParams === "function",
        hasWebAuthnFactory: typeof createNodeWebAuthnProvider === "function",
      }));
    `;

    const cleanEnv = { ...process.env };
    cleanEnv.NODE_ENV = "production";
    cleanEnv.ROOK_DATA_DIR = tmpDataDir;
    cleanEnv.ROOK_CORS_ORIGINS = "https://rook-app.vercel.app";
    cleanEnv.ROOK_TRUST_PROXY = "1";
    delete cleanEnv.ROOK_ENABLE_FRIENDBOT;
    delete cleanEnv.ROOK_ENABLE_UNPROTECTED_COMPARISON;

    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", probeScript], {
      cwd: tmpStage,
      env: cleanEnv,
      encoding: "utf8",
    });
    const parsed = JSON.parse(stdout.trim());

    expect(parsed.hasApp).toBe(true);
    expect(parsed.dataDir).toBe(path.resolve(tmpDataDir));
    expect(parsed.friendbotEnabled).toBe(false);
    expect(parsed.custody).toEqual({
      custodyHealthy: false,
      custodyStatus: "uninitialized",
      protectedDemoAccount: null,
    });
    expect(parsed.decodedName).toBe("ExceedsPerTxLimit");
    expect(parsed.hasGuardEncoder).toBe(true);
    expect(parsed.hasWebAuthnFactory).toBe(true);
    expect(existsSync(path.join(tmpDataDir, "demo-runtime.json"))).toBe(false);
  });

  it("keeps package scripts, Node.js engine pins, .nvmrc, .env.example, and DEPLOYMENT.md aligned", () => {
    const serverPkg = JSON.parse(
      readFileSync(path.join(SERVER_ROOT, "package.json"), "utf8")
    ) as {
      engines?: { node?: string };
      scripts?: Record<string, string>;
    };
    const webPkg = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "web", "package.json"), "utf8")
    ) as {
      engines?: { node?: string };
    };
    const nvmrc = readFileSync(path.join(REPO_ROOT, ".nvmrc"), "utf8").trim();
    const deploymentDoc = readFileSync(path.join(REPO_ROOT, "DEPLOYMENT.md"), "utf8");
    const envExample = readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");

    expect(serverPkg.scripts?.start).toBe("node dist/server/src/index.js");
    expect(serverPkg.scripts?.["setup:demo"]).toBe("node dist/server/src/scripts/setup-demo.js");
    expect(serverPkg.scripts?.["setup:demo:dev"]).toBe("tsx src/scripts/setup-demo.ts");
    expect(serverPkg.engines?.node).toBe(">=22.12.0");
    expect(webPkg.engines?.node).toBe(">=22.12.0");
    expect(nvmrc).toBe("22.12.0");

    expect(deploymentDoc).toMatch(/Railway Free/i);
    expect(deploymentDoc).toMatch(/replicas = 1/i);
    expect(deploymentDoc).toContain("/var/data/rook");
    expect(deploymentDoc).toContain("ROOK_DATA_DIR");
    expect(deploymentDoc).toContain("npm --prefix server ci && npm --prefix server run build");
    expect(deploymentDoc).toContain(">=22.12.0");
    expect(deploymentDoc).toContain("node dist/server/src/scripts/setup-demo.js");

    expect(deploymentDoc).toContain("ROOK_UNPROTECTED_RATE_LIMIT_MAX");
    expect(deploymentDoc).toContain("ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX");
    expect(envExample).toContain("ROOK_UNPROTECTED_RATE_LIMIT_MAX");
    expect(envExample).toContain("ROOK_UNPROTECTED_RATE_LIMIT_WINDOW_MS");
    expect(envExample).toContain("ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX");

    expect(deploymentDoc).toContain("$5 monthly");
    expect(deploymentDoc).toContain("0.5 GB");
    expect(deploymentDoc).toMatch(/non-commercial/i);
    expect(deploymentDoc).toContain("RAILWAY_RUN_UID=0");
    expect(deploymentDoc).toMatch(/pending live forwarded-header verification/i);
    expect(deploymentDoc).toMatch(/cold-start/i);
    expect(deploymentDoc).toContain("/api/health");
    expect(deploymentDoc).toContain("/api/overview");
    expect(deploymentDoc).toContain("/attack-lab");
    expect(deploymentDoc).toContain("/api/unknown");
    expect(deploymentDoc).toContain("VITE_API_BASE_URL");

    expect(existsSync(path.join(REPO_ROOT, "railway.toml"))).toBe(false);
    expect(existsSync(path.join(REPO_ROOT, "render.yaml"))).toBe(false);
  });
});
