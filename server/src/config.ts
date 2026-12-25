import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  ACCOUNT_WASM_HASH_V080,
  AGENT_ALLOWLIST_POLICY_TESTNET,
  AGENT_ALLOWLIST_WASM_HASH,
  AGENT_GUARD_POLICY_TESTNET,
  AGENT_GUARD_WASM_HASH,
  ED25519_VERIFIER_TESTNET,
  NATIVE_XLM_SAC_TESTNET,
  SPENDING_LIMIT_POLICY_V080_TESTNET,
  TESTNET_FRIENDBOT_URL,
  TESTNET_HORIZON_URL,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
  WEBAUTHN_VERIFIER_TESTNET,
} from "../../spike-ts/src/config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function findServerRoot(startDir: string): string {
  let current = startDir;
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(current, "package.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir, "..");
}
export const SERVER_ROOT = findServerRoot(__dirname);
export const REPO_ROOT = path.resolve(SERVER_ROOT, "..");

dotenv.config({ path: path.join(REPO_ROOT, ".env") });

export const ALLOWED_TESTNET_RPC_HOSTS: ReadonlySet<string> = new Set([
  "soroban-testnet.stellar.org",
]);
export const ALLOWED_TESTNET_HORIZON_HOSTS: ReadonlySet<string> = new Set([
  "horizon-testnet.stellar.org",
]);
export const ALLOWED_TESTNET_FRIENDBOT_HOSTS: ReadonlySet<string> = new Set([
  "friendbot.stellar.org",
]);

const FORBIDDEN_MAINNET_HOSTS: ReadonlySet<string> = new Set([
  "horizon.stellar.org",
  "rpc.stellar.org",
  "mainnet.stellar.org",
  "soroban-mainnet.stellar.org",
  "pubnet.stellar.org",
]);

/**
 * Strictly validates a Stellar Testnet endpoint URL without network calls or secret echoing:
 * - Rejects empty/whitespace-only or unparseable URLs.
 * - Requires HTTPS protocol.
 * - Rejects embedded username/password credentials.
 * - Rejects non-default ports.
 * - Rejects query strings and fragments.
 * - Rejects unexpected paths (allows root "/" with or without trailing slash).
 * - Rejects known Mainnet/Pubnet hosts and requires exact allowlist membership.
 */
export function validateStellarTestnetUrl(
  envName: string,
  raw: string,
  allowedHosts: ReadonlySet<string>
): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Invalid ${envName} configuration: URL must not be empty.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${envName} configuration: must be a valid HTTPS URL.`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`Invalid ${envName} configuration: only https:// endpoints are permitted.`);
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(
      `Invalid ${envName} configuration: embedded credentials are forbidden in endpoint URLs.`
    );
  }

  if (parsed.port !== "") {
    throw new Error(
      `Invalid ${envName} configuration: non-default ports are not permitted.`
    );
  }

  if (parsed.search !== "" || parsed.hash !== "") {
    throw new Error(
      `Invalid ${envName} configuration: query strings and URL fragments are not permitted.`
    );
  }

  if (parsed.pathname !== "/") {
    throw new Error(
      `Invalid ${envName} configuration: unexpected path; only the root Testnet endpoint is permitted.`
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    /mainnet|pubnet/i.test(hostname) ||
    FORBIDDEN_MAINNET_HOSTS.has(hostname) ||
    !allowedHosts.has(hostname)
  ) {
    throw new Error(
      `Invalid ${envName} configuration: host is not an approved Stellar Testnet endpoint.`
    );
  }

  return parsed.origin;
}

const configuredNetwork = (process.env.ROOK_STELLAR_NETWORK ?? "testnet").toLowerCase();
const configuredPassphrase = process.env.ROOK_NETWORK_PASSPHRASE || TESTNET_PASSPHRASE;
const configuredRpcUrl = validateStellarTestnetUrl(
  "ROOK_RPC_URL",
  process.env.ROOK_RPC_URL === undefined ? TESTNET_RPC_URL : process.env.ROOK_RPC_URL,
  ALLOWED_TESTNET_RPC_HOSTS
);
const configuredHorizonUrl = validateStellarTestnetUrl(
  "ROOK_HORIZON_URL",
  process.env.ROOK_HORIZON_URL === undefined ? TESTNET_HORIZON_URL : process.env.ROOK_HORIZON_URL,
  ALLOWED_TESTNET_HORIZON_HOSTS
);
const configuredFriendbotUrl = validateStellarTestnetUrl(
  "ROOK_FRIENDBOT_URL",
  process.env.ROOK_FRIENDBOT_URL === undefined
    ? TESTNET_FRIENDBOT_URL
    : process.env.ROOK_FRIENDBOT_URL,
  ALLOWED_TESTNET_FRIENDBOT_HOSTS
);
if (configuredNetwork !== "testnet" || configuredPassphrase !== TESTNET_PASSPHRASE) {
  throw new Error(
    `ROOK M3 server strictly requires Stellar Testnet; refusing mainnet/non-testnet configuration`
  );
}

/**
 * Strictly parses an optional positive safe-integer environment variable.
 * - Undefined returns the documented fallback.
 * - Any explicitly provided empty/whitespace, non-integer, decimal, zero,
 *   negative, trailing-character, or unsafe-integer value fails startup clearly.
 */
export function parsePositiveIntEnv(
  name: string,
  fallback: number,
  raw: string | undefined = process.env[name]
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${name} value "${raw}": must be a positive safe integer.`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name} value "${raw}": must be a positive safe integer.`);
  }
  return parsed;
}

const DEFAULT_DEV_CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const ALLOWED_TRUST_PROXY_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);

/**
 * Validates server listening port using precedence:
 * 1) PORT (platform-injected by Render / Railway)
 * 2) ROOK_PORT (project fallback)
 * 3) 4000 (default)
 */
export function parsePortValue(portRaw?: string, rookPortRaw?: string): number {
  const trimmedPort = portRaw?.trim();
  const trimmedRookPort = rookPortRaw?.trim();
  const candidate = trimmedPort
    ? { name: "PORT", value: trimmedPort }
    : trimmedRookPort
      ? { name: "ROOK_PORT", value: trimmedRookPort }
      : null;

  if (!candidate) return 4000;

  if (!/^\d+$/.test(candidate.value)) {
    throw new Error(
      `Invalid ${candidate.name} value "${candidate.value}": must be an integer between 1 and 65535.`
    );
  }
  const port = Number.parseInt(candidate.value, 10);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid ${candidate.name} value "${candidate.value}": must be an integer between 1 and 65535.`
    );
  }
  return port;
}

function validateExactOrigin(originInput: string, sourceName: string): string {
  const trimmed = originInput.trim();
  if (!trimmed || trimmed === "*" || trimmed.includes("*")) {
    throw new Error(
      `Invalid ${sourceName} entry "${originInput}": wildcard or empty origins are not permitted.`
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid ${sourceName} entry "${originInput}": must be a valid http:// or https:// origin URL.`
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid ${sourceName} entry "${originInput}": only http: and https: protocols are allowed.`
    );
  }
  if (parsed.origin !== trimmed) {
    throw new Error(
      `Invalid ${sourceName} entry "${originInput}": supply exact origin without trailing slash, path, query, or hash (expected "${parsed.origin}").`
    );
  }
  return parsed.origin;
}

/**
 * Resolves explicit CORS origin allowlist using:
 * 1) ROOK_CORS_ORIGINS (comma-separated exact origins)
 * 2) ROOK_ALLOWED_ORIGIN (backward-compatible single-origin fallback if explicitly set)
 * 3) Default: [] (deny all cross-origin requests) in production, or localhost Vite origins in dev/test.
 */
export function parseCorsOrigins(options?: {
  rawCorsOrigins?: string;
  rawLegacyAllowedOrigin?: string;
  isProduction?: boolean;
}): string[] {
  const rawCors = options?.rawCorsOrigins?.trim();
  if (rawCors) {
    const entries = rawCors.split(",").map((s) => s.trim());
    if (entries.some((e) => e.length === 0)) {
      throw new Error("Invalid ROOK_CORS_ORIGINS: empty comma-separated origin entry found.");
    }
    return Array.from(new Set(entries.map((entry) => validateExactOrigin(entry, "ROOK_CORS_ORIGINS"))));
  }

  const rawLegacy = options?.rawLegacyAllowedOrigin?.trim();
  if (rawLegacy) {
    return [validateExactOrigin(rawLegacy, "ROOK_ALLOWED_ORIGIN")];
  }

  return options?.isProduction ? [] : [...DEFAULT_DEV_CORS_ORIGINS];
}

/**
 * Validates ROOK_TRUST_PROXY strictly.
 * Defaults to false (safest when proxy topology is unconfigured).
 * Never accepts unbounded "true"; allows "false", hop count "0".."10",
 * or Express presets "loopback" / "linklocal" / "uniquelocal".
 */
export function parseTrustProxy(raw?: string): boolean | number | string {
  const trimmed = raw?.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (lower === "true") {
    throw new Error(
      'Invalid ROOK_TRUST_PROXY value "true": unrestricted proxy trust is forbidden. Use "false", hop count "1".."10", or "loopback" / "linklocal" / "uniquelocal".'
    );
  }
  if (lower === "false" || lower === "0") {
    return false;
  }
  if (/^\d+$/.test(lower)) {
    const hops = Number.parseInt(lower, 10);
    if (hops < 1 || hops > 10) {
      throw new Error(
        `Invalid ROOK_TRUST_PROXY value "${trimmed}": hop count must be between 1 and 10.`
      );
    }
    return hops;
  }
  if (ALLOWED_TRUST_PROXY_PRESETS.has(lower)) {
    return lower;
  }

  throw new Error(
    `Invalid ROOK_TRUST_PROXY value "${trimmed}": expected "false", integer hops "1".."10", or "loopback" / "linklocal" / "uniquelocal".`
  );
}

export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

export interface DataDirResolution {
  dataDir: string;
  isExplicit: boolean;
}

/**
 * Resolves ROOK runtime storage directory:
 * - When ROOK_DATA_DIR is undefined: falls back to `<SERVER_ROOT>/.data` (zero-config local compatibility).
 * - When ROOK_DATA_DIR is explicitly set in env: trims whitespace and rejects empty/whitespace-only or invalid values.
 */
export function resolveDataDir(
  rawDataDir: string | undefined,
  hasExplicitEnv: boolean,
  serverRoot = SERVER_ROOT
): DataDirResolution {
  if (!hasExplicitEnv || rawDataDir === undefined) {
    return {
      dataDir: path.join(serverRoot, ".data"),
      isExplicit: false,
    };
  }

  if (rawDataDir.includes("\0")) {
    throw new Error("Invalid ROOK_DATA_DIR configuration: path contains null bytes.");
  }

  const trimmed = rawDataDir.trim();
  if (!trimmed) {
    throw new Error(
      "Invalid ROOK_DATA_DIR configuration: explicitly configured ROOK_DATA_DIR cannot be empty or whitespace-only."
    );
  }

  return {
    dataDir: path.resolve(trimmed),
    isExplicit: true,
  };
}

/**
 * Initializes and validates a configured storage directory:
 * - Creates missing directory recursively with restrictive 0700 permissions.
 * - Rejects regular files, inaccessible paths, and read-only/unwritable mounts.
 */
export function validateAndPrepareDataDir(
  dataDir: string,
  options?: { probeWriteFile?: boolean }
): void {
  if (existsSync(dataDir)) {
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(dataDir);
    } catch (err) {
      throw new Error(
        `Invalid ROOK_DATA_DIR configuration: storage path is inaccessible (${err instanceof Error ? err.message : "stat failed"}).`
      );
    }
    if (!stats.isDirectory()) {
      throw new Error(
        "Invalid ROOK_DATA_DIR configuration: target path exists and is not a directory."
      );
    }
  } else {
    try {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    } catch (err) {
      throw new Error(
        `Invalid ROOK_DATA_DIR configuration: unable to create storage directory (${err instanceof Error ? err.message : "mkdir failed"}).`
      );
    }
  }

  try {
    accessSync(dataDir, fsConstants.R_OK | fsConstants.W_OK);
  } catch (err) {
    throw new Error(
      `Invalid ROOK_DATA_DIR configuration: storage directory is not readable/writable (${err instanceof Error ? err.message : "access denied"}).`
    );
  }

  if (options?.probeWriteFile) {
    const probeFile = path.join(dataDir, `.rook-storage-probe.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(probeFile, "ok", { encoding: "utf8", mode: 0o600 });
      unlinkSync(probeFile);
    } catch (err) {
      throw new Error(
        `Invalid ROOK_DATA_DIR configuration: storage directory write probe failed (${err instanceof Error ? err.message : "write failed"}).`
      );
    }
  }
}

export function probeDataDirHealth(
  dataDir: string,
  options?: { probeWriteFile?: boolean }
): { healthy: boolean; reason: "ok" | "missing" | "not_directory" | "unwritable" } {
  try {
    if (!existsSync(dataDir)) {
      return { healthy: false, reason: "missing" };
    }
    const stats = statSync(dataDir);
    if (!stats.isDirectory()) {
      return { healthy: false, reason: "not_directory" };
    }
    accessSync(dataDir, fsConstants.R_OK | fsConstants.W_OK);
    if (options?.probeWriteFile) {
      const probeFile = path.join(dataDir, `.rook-health-probe.${process.pid}.${Date.now()}.tmp`);
      writeFileSync(probeFile, "ok", { encoding: "utf8", mode: 0o600 });
      unlinkSync(probeFile);
    }
    return { healthy: true, reason: "ok" };
  } catch {
    return { healthy: false, reason: "unwritable" };
  }
}

export function isProductionEnvironment(): boolean {
  return (process.env.NODE_ENV ?? "").toLowerCase() === "production";
}

/**
 * Unprotected disposable comparison mode sends live Testnet transactions from a
 * backend-managed disposable wallet. Disabled by default in production and in all
 * environments unless explicitly enabled server-side via ROOK_ENABLE_UNPROTECTED_COMPARISON=true.
 */
export function isUnprotectedComparisonEnabled(): boolean {
  return (process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON ?? "").toLowerCase() === "true";
}

/**
 * Automatic Friendbot funding is disabled by default in production and blocked on
 * public attack requests. Local/controlled setup must opt in via ROOK_ENABLE_FRIENDBOT=true.
 */
export function isFriendbotEnabled(): boolean {
  return (process.env.ROOK_ENABLE_FRIENDBOT ?? "").toLowerCase() === "true";
}

const resolvedCorsOrigins = parseCorsOrigins({
  rawCorsOrigins: process.env.ROOK_CORS_ORIGINS,
  rawLegacyAllowedOrigin: process.env.ROOK_ALLOWED_ORIGIN,
  isProduction: isProductionEnvironment(),
});
const resolvedPort = parsePortValue(process.env.PORT, process.env.ROOK_PORT);
const resolvedTrustProxy = parseTrustProxy(process.env.ROOK_TRUST_PROXY);
const hasExplicitDataDir = Object.prototype.hasOwnProperty.call(process.env, "ROOK_DATA_DIR") &&
  process.env.ROOK_DATA_DIR !== undefined;
const resolvedDataDir = resolveDataDir(process.env.ROOK_DATA_DIR, hasExplicitDataDir, SERVER_ROOT);
if (resolvedDataDir.isExplicit) {
  validateAndPrepareDataDir(resolvedDataDir.dataDir, { probeWriteFile: true });
}

export const ROOK_SERVER_CONFIG = {
  serviceName: "rook-server" as const,
  version: "0.3.0",
  network: "testnet" as const,
  networkPassphrase: configuredPassphrase,
  rpcUrl: configuredRpcUrl,
  horizonUrl: configuredHorizonUrl,
  friendbotUrl: configuredFriendbotUrl,
  port: resolvedPort,
  corsOrigins: resolvedCorsOrigins,
  trustProxy: resolvedTrustProxy,
  rpId: process.env.ROOK_RP_ID || "rook.local",
  allowedOrigin: process.env.ROOK_ALLOWED_ORIGIN || "https://rook.local",
  dataDir: resolvedDataDir.dataDir,
  dataDirExplicit: resolvedDataDir.isExplicit,
  rateLimits: {
    attackWindowMs: parsePositiveIntEnv("ROOK_ATTACK_RATE_LIMIT_WINDOW_MS", 60_000),
    attackMaxRequests: parsePositiveIntEnv("ROOK_ATTACK_RATE_LIMIT_MAX", 15),
    protectedGlobalWindowMs: parsePositiveIntEnv("ROOK_PROTECTED_GLOBAL_WINDOW_MS", 60_000),
    protectedGlobalMaxRequests: parsePositiveIntEnv("ROOK_PROTECTED_GLOBAL_LIMIT_MAX", 60),
    unprotectedWindowMs: parsePositiveIntEnv("ROOK_UNPROTECTED_RATE_LIMIT_WINDOW_MS", 300_000),
    unprotectedMaxRequests: parsePositiveIntEnv("ROOK_UNPROTECTED_RATE_LIMIT_MAX", 3),
    unprotectedGlobalMaxRequests: parsePositiveIntEnv("ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX", 10),
    readWindowMs: parsePositiveIntEnv("ROOK_READ_RATE_LIMIT_WINDOW_MS", 60_000),
    readMaxRequests: parsePositiveIntEnv("ROOK_READ_RATE_LIMIT_MAX", 60),
    adminWindowMs: parsePositiveIntEnv("ROOK_ADMIN_RATE_LIMIT_WINDOW_MS", 60_000),
    adminMaxRequests: parsePositiveIntEnv("ROOK_ADMIN_RATE_LIMIT_MAX", 15),
  },
  contracts: {
    accountWasmHash: process.env.ROOK_ACCOUNT_WASM_HASH || ACCOUNT_WASM_HASH_V080,
    webauthnVerifier: process.env.ROOK_WEBAUTHN_VERIFIER_ADDRESS || WEBAUTHN_VERIFIER_TESTNET,
    ed25519Verifier: process.env.ROOK_ED25519_VERIFIER_ADDRESS || ED25519_VERIFIER_TESTNET,
    spendingLimitPolicy:
      process.env.ROOK_SPENDING_LIMIT_POLICY_ADDRESS || SPENDING_LIMIT_POLICY_V080_TESTNET,
    agentGuardPolicy: process.env.ROOK_GUARD_POLICY_ADDRESS || AGENT_GUARD_POLICY_TESTNET,
    agentGuardWasmHash: process.env.ROOK_GUARD_WASM_HASH || AGENT_GUARD_WASM_HASH,
    legacyPhase2AllowlistPolicy:
      process.env.ROOK_ALLOWLIST_POLICY_ADDRESS || AGENT_ALLOWLIST_POLICY_TESTNET,
    legacyPhase2AllowlistWasmHash:
      process.env.ROOK_ALLOWLIST_WASM_HASH || AGENT_ALLOWLIST_WASM_HASH,
    nativeXlmSac: process.env.ROOK_NATIVE_XLM_SAC_ADDRESS || NATIVE_XLM_SAC_TESTNET,
  },
  m2ReferenceSmartAccount:
    process.env.ROOK_M2_REFERENCE_ACCOUNT ||
    "CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5",
};

export function txExplorerUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}
