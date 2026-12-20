import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Keypair, StrKey, rpc, xdr } from "@stellar/stellar-sdk";
import {
  LEDGERS_PER_DAY,
  MemoryStorage,
  SmartAccountKit,
  createCallContractContext,
  createEd25519Signer,
  createSpendingLimitParams,
  xlmToStroops,
} from "smart-account-kit";
import { encodeGuardInstallParams } from "../../../spike-ts/src/guard-policy-client.js";
import { createNodeWebAuthnProvider } from "../../../spike-ts/src/node-webauthn.js";
import {
  ROOK_SERVER_CONFIG,
  StorageUnavailableError,
  isFriendbotEnabled,
} from "../config.js";
import { readSmartAccountRules } from "./policy-inspector.js";

export type CustodyCallerContext = "public_request" | "controlled_setup";

const FRIENDBOT_COOLDOWN_MS = 10 * 60_000;
const FRIENDBOT_WINDOW_MS = 15 * 60_000;
const FRIENDBOT_MAX_CALLS_PER_WINDOW = 10;

const recentFriendbotTargets = new Map<string, number>();
const friendbotCallTimestamps: number[] = [];

export function resetFriendbotGuardForTests(): void {
  recentFriendbotTargets.clear();
  friendbotCallTimestamps.length = 0;
}

export interface PublicDemoAccountMeta {
  smartAccountAddress: string;
  agentRuleId: number;
  agentSignerPublicKey: string;
  approvedRecipients: Array<{ address: string; label: string }>;
  unapprovedTargetAddress: string;
  disposableUnprotectedPublicKey: string | null;
  createdAt: string;
}

interface PersistedRuntimeSecrets {
  smartAccountAddress: string;
  agentRuleId: number;
  agentSignerPublicKey: string;
  agentSignerSecret: string;
  approvedRecipients: Array<{ address: string; label: string }>;
  unapprovedTargetAddress: string;
  disposableUnprotectedPublicKey?: string;
  disposableUnprotectedSecret?: string;
  createdAt: string;
}

const RUNTIME_FILE = path.join(ROOK_SERVER_CONFIG.dataDir, "demo-runtime.json");

let memoryRuntimeCache: PersistedRuntimeSecrets | null = null;
let bootstrapInFlight: Promise<PersistedRuntimeSecrets> | null = null;

async function fundViaFriendbot(
  publicKey: string,
  options?: { caller?: CustodyCallerContext }
): Promise<void> {
  const caller = options?.caller ?? "public_request";
  if (caller === "public_request") {
    throw new RuntimeCustodyError(
      "Automatic Friendbot funding cannot be triggered by public API or attack requests."
    );
  }
  if (!isFriendbotEnabled()) {
    throw new RuntimeCustodyError(
      "Automatic Friendbot funding is disabled by server configuration. Set ROOK_ENABLE_FRIENDBOT=true only for controlled setup or testing."
    );
  }

  const now = Date.now();
  while (friendbotCallTimestamps.length > 0 && friendbotCallTimestamps[0] <= now - FRIENDBOT_WINDOW_MS) {
    friendbotCallTimestamps.shift();
  }
  if (friendbotCallTimestamps.length >= FRIENDBOT_MAX_CALLS_PER_WINDOW) {
    throw new RuntimeCustodyError(
      "Friendbot funding rate safeguard reached; refusing repeated faucet attempts."
    );
  }
  const lastFundedAt = recentFriendbotTargets.get(publicKey);
  if (lastFundedAt !== undefined && now - lastFundedAt < FRIENDBOT_COOLDOWN_MS) {
    throw new RuntimeCustodyError(
      `Friendbot cooldown active for ${publicKey}; refusing duplicate faucet request.`
    );
  }

  recentFriendbotTargets.set(publicKey, now);
  friendbotCallTimestamps.push(now);

  const res = await fetch(
    `${ROOK_SERVER_CONFIG.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`
  );
  if (!res.ok) {
    throw new Error(`Friendbot funding failed for ${publicKey}: ${res.status}`);
  }
}

function toPublicMeta(secretState: PersistedRuntimeSecrets): PublicDemoAccountMeta {
  return {
    smartAccountAddress: secretState.smartAccountAddress,
    agentRuleId: secretState.agentRuleId,
    agentSignerPublicKey: secretState.agentSignerPublicKey,
    approvedRecipients: secretState.approvedRecipients,
    unapprovedTargetAddress: secretState.unapprovedTargetAddress,
    disposableUnprotectedPublicKey: secretState.disposableUnprotectedPublicKey ?? null,
    createdAt: secretState.createdAt,
  };
}

export class RuntimeCustodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeCustodyError";
  }
}

export function validatePersistedRuntimeState(
  raw: unknown,
  filePath = RUNTIME_FILE
): PersistedRuntimeSecrets {
  if (!raw || typeof raw !== "object") {
    throw new RuntimeCustodyError(
      `Invalid ROOK runtime custody file at ${path.basename(filePath)}: expected JSON object.`
    );
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.smartAccountAddress !== "string" ||
    !StrKey.isValidContract(obj.smartAccountAddress)
  ) {
    throw new RuntimeCustodyError(
      "Invalid ROOK runtime custody state: smartAccountAddress is missing or not a valid C... contract ID."
    );
  }
  if (
    typeof obj.agentSignerSecret !== "string" ||
    !StrKey.isValidEd25519SecretSeed(obj.agentSignerSecret)
  ) {
    throw new RuntimeCustodyError(
      "Invalid ROOK runtime custody state: agentSignerSecret is missing or malformed."
    );
  }
  if (
    typeof obj.agentSignerPublicKey !== "string" ||
    !StrKey.isValidEd25519PublicKey(obj.agentSignerPublicKey)
  ) {
    throw new RuntimeCustodyError(
      "Invalid ROOK runtime custody state: agentSignerPublicKey is missing or invalid."
    );
  }
  const derivedPub = Keypair.fromSecret(obj.agentSignerSecret).publicKey();
  if (derivedPub !== obj.agentSignerPublicKey) {
    throw new RuntimeCustodyError(
      "Invalid ROOK runtime custody state: delegated agent secret key does not match public key."
    );
  }
  if (typeof obj.agentRuleId !== "number" || !Number.isInteger(obj.agentRuleId) || obj.agentRuleId < 0) {
    throw new RuntimeCustodyError("Invalid ROOK runtime custody state: invalid agentRuleId.");
  }
  if (!Array.isArray(obj.approvedRecipients) || typeof obj.unapprovedTargetAddress !== "string") {
    throw new RuntimeCustodyError("Invalid ROOK runtime custody state: recipient metadata invalid.");
  }
  if (
    typeof obj.disposableUnprotectedSecret === "string" &&
    !StrKey.isValidEd25519SecretSeed(obj.disposableUnprotectedSecret)
  ) {
    throw new RuntimeCustodyError(
      "Invalid ROOK runtime custody state: disposable account secret is malformed."
    );
  }
  return raw as PersistedRuntimeSecrets;
}

function loadPersistedRuntime(runtimeFilePath = RUNTIME_FILE): PersistedRuntimeSecrets | null {
  if (!existsSync(runtimeFilePath)) {
    if (runtimeFilePath === RUNTIME_FILE) {
      memoryRuntimeCache = null;
    }
    return null;
  }
  if (runtimeFilePath === RUNTIME_FILE && memoryRuntimeCache) return memoryRuntimeCache;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(runtimeFilePath, "utf8"));
  } catch {
    throw new RuntimeCustodyError(
      `Corrupted ROOK runtime custody JSON in ${path.basename(runtimeFilePath)}; failing safely without overwriting.`
    );
  }

  const validated = validatePersistedRuntimeState(parsed, runtimeFilePath);
  if (runtimeFilePath === RUNTIME_FILE) {
    memoryRuntimeCache = validated;
  }
  return validated;
}

export function loadPersistedRuntimeForAudit(runtimeFilePath: string): PublicDemoAccountMeta | null {
  const res = loadPersistedRuntime(runtimeFilePath);
  return res ? toPublicMeta(res) : null;
}

export function writePersistedRuntimeAtomic(
  runtimeFilePath: string,
  dataDir: string,
  state: PersistedRuntimeSecrets
): void {
  const tmpPath = `${runtimeFilePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmpPath, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, runtimeFilePath);
  } catch {
    try {
      if (existsSync(tmpPath)) {
        rmSync(tmpPath, { force: true });
      }
    } catch {
      // Ignore temp cleanup failure
    }
    throw new StorageUnavailableError(
      "Runtime custody storage is unavailable or not writable."
    );
  }
}

function savePersistedRuntime(state: PersistedRuntimeSecrets): void {
  writePersistedRuntimeAtomic(RUNTIME_FILE, ROOK_SERVER_CONFIG.dataDir, state);
  memoryRuntimeCache = state;
}

async function isAccountLiveOnTestnet(server: rpc.Server, contractId: string): Promise<boolean> {
  const rules = await readSmartAccountRules(server, contractId);
  return rules.length > 0;
}

async function provisionProtectedM2DemoAccount(
  caller: CustodyCallerContext
): Promise<PersistedRuntimeSecrets> {
  const deployer = Keypair.random();
  const agentKeypair = Keypair.random();
  const merchant1 = Keypair.random();
  const merchant2 = Keypair.random();
  const merchant3 = Keypair.random();
  const attacker = Keypair.random();

  await Promise.all([
    fundViaFriendbot(deployer.publicKey(), { caller }),
    fundViaFriendbot(merchant1.publicKey(), { caller }),
    fundViaFriendbot(merchant2.publicKey(), { caller }),
    fundViaFriendbot(merchant3.publicKey(), { caller }),
    fundViaFriendbot(attacker.publicKey(), { caller }),
  ]);

  const { webAuthn } = createNodeWebAuthnProvider(
    ROOK_SERVER_CONFIG.allowedOrigin,
    ROOK_SERVER_CONFIG.rpId
  );

  const kit = new SmartAccountKit({
    rpcUrl: ROOK_SERVER_CONFIG.rpcUrl,
    networkPassphrase: ROOK_SERVER_CONFIG.networkPassphrase,
    accountWasmHash: ROOK_SERVER_CONFIG.contracts.accountWasmHash,
    webauthnVerifierAddress: ROOK_SERVER_CONFIG.contracts.webauthnVerifier,
    ed25519VerifierAddress: ROOK_SERVER_CONFIG.contracts.ed25519Verifier,
    deployerSecret: deployer.secret(),
    storage: new MemoryStorage(),
    indexerUrl: false,
    rpId: ROOK_SERVER_CONFIG.rpId,
    allowedOrigins: [ROOK_SERVER_CONFIG.allowedOrigin],
    webAuthn,
    timeoutInSeconds: 60,
  });

  const createRes = await kit.createWallet("ROOK-M3-Demo-Agent", "demo@rook.local", {
    autoSubmit: true,
    autoFund: true,
    nativeTokenContract: ROOK_SERVER_CONFIG.contracts.nativeXlmSac,
    forceMethod: "rpc",
  });

  if (!createRes.submitResult?.success) {
    throw new Error(
      `Failed to deploy M2-guarded demo Smart Account: ${JSON.stringify(createRes.submitResult)}`
    );
  }

  const { publicKey: agentPubHex } = kit.externalSigners.addEd25519FromSecret(
    agentKeypair.secret()
  );
  const agentSigner = createEd25519Signer(
    ROOK_SERVER_CONFIG.contracts.ed25519Verifier,
    Buffer.from(agentPubHex, "hex")
  );

  const approvedRecipients = [
    { address: merchant1.publicKey(), label: "Cloud Compute Store" },
    { address: merchant2.publicKey(), label: "Travel Booking Desk" },
    { address: merchant3.publicKey(), label: "Office Supplies Co" },
  ];

  // Configure M2 AgentGuardPolicy (25 XLM/tx, 3 verified merchants, paused=false)
  // + OpenZeppelin SpendingLimitPolicy (100 XLM / 24h rolling window)
  const guardParams = xdr.ScVal.fromXDR(
    encodeGuardInstallParams({
      allowedRecipients: approvedRecipients.map((r) => r.address),
      maxPerTxStroops: xlmToStroops(25),
      paused: false,
    }).toXDR()
  );
  const spendingParams = kit.convertPolicyParams(
    "spending_limit",
    createSpendingLimitParams(xlmToStroops(100), LEDGERS_PER_DAY)
  );

  const policiesMap = new Map<string, unknown>([
    [ROOK_SERVER_CONFIG.contracts.agentGuardPolicy, guardParams],
    [ROOK_SERVER_CONFIG.contracts.spendingLimitPolicy, spendingParams],
  ]);

  const addRuleTx = await kit.rules.add(
    createCallContractContext(ROOK_SERVER_CONFIG.contracts.nativeXlmSac),
    "ROOK Guard Rule",
    [agentSigner],
    policiesMap
  );
  const addRuleRes = await kit.signAndSubmitAdmin(addRuleTx, { forceMethod: "rpc" });
  if (!addRuleRes.success) {
    throw new Error(`Failed to install M2 guard rule: ${addRuleRes.error.message}`);
  }

  const ruleCount = await kit.rules.count();
  const agentRuleId = ruleCount - 1;

  const state: PersistedRuntimeSecrets = {
    smartAccountAddress: createRes.contractId,
    agentRuleId,
    agentSignerPublicKey: agentKeypair.publicKey(),
    agentSignerSecret: agentKeypair.secret(),
    approvedRecipients,
    unapprovedTargetAddress: attacker.publicKey(),
    createdAt: new Date().toISOString(),
  };

  savePersistedRuntime(state);
  return state;
}

async function ensureInternalRuntimeState(options?: {
  caller?: CustodyCallerContext;
}): Promise<PersistedRuntimeSecrets> {
  const caller = options?.caller ?? "public_request";
  const existing = loadPersistedRuntime();
  if (existing) {
    const server = new rpc.Server(ROOK_SERVER_CONFIG.rpcUrl);
    try {
      const live = await isAccountLiveOnTestnet(server, existing.smartAccountAddress);
      if (live) {
        return existing;
      }
      if (caller === "public_request") {
        throw new RuntimeCustodyError(
          `Persisted demo Smart Account ${existing.smartAccountAddress} returned zero rules on Testnet; refusing public re-provisioning.`
        );
      }
    } catch (err) {
      if (err instanceof RuntimeCustodyError) throw err;
      throw new RuntimeCustodyError(
        `Unable to verify demo Smart Account ${existing.smartAccountAddress} on Testnet RPC; refusing to overwrite runtime custody state.`
      );
    }
  }

  if (caller === "public_request") {
    throw new RuntimeCustodyError(
      "Protected demo runtime state is not provisioned. Automatic Friendbot provisioning is disabled for public requests."
    );
  }
  if (!isFriendbotEnabled()) {
    throw new RuntimeCustodyError(
      "Protected demo runtime state is not provisioned and automatic Friendbot funding is disabled (set ROOK_ENABLE_FRIENDBOT=true for controlled setup)."
    );
  }

  if (!bootstrapInFlight) {
    bootstrapInFlight = provisionProtectedM2DemoAccount(caller).finally(() => {
      bootstrapInFlight = null;
    });
  }
  return bootstrapInFlight;
}

export async function getPublicDemoRuntimeMeta(options?: {
  caller?: CustodyCallerContext;
}): Promise<PublicDemoAccountMeta> {
  const existing = loadPersistedRuntime();
  if (existing) {
    return toPublicMeta(existing);
  }
  const ensured = await ensureInternalRuntimeState(options);
  return toPublicMeta(ensured);
}

export function getCachedPublicDemoMeta(): PublicDemoAccountMeta | null {
  const existing = loadPersistedRuntime();
  return existing ? toPublicMeta(existing) : null;
}

export function getCustodyHealthStatus(): {
  custodyHealthy: boolean;
  custodyStatus: "ready" | "uninitialized" | "corrupted";
  protectedDemoAccount: string | null;
} {
  try {
    const existing = loadPersistedRuntime();
    if (!existing) {
      return {
        custodyHealthy: false,
        custodyStatus: "uninitialized",
        protectedDemoAccount: null,
      };
    }
    return {
      custodyHealthy: true,
      custodyStatus: "ready",
      protectedDemoAccount: existing.smartAccountAddress,
    };
  } catch {
    return {
      custodyHealthy: false,
      custodyStatus: "corrupted",
      protectedDemoAccount: null,
    };
  }
}

export function getRecipientLabelMap(): Record<string, string> {
  const existing = loadPersistedRuntime();
  const map: Record<string, string> = {};
  if (existing) {
    for (const r of existing.approvedRecipients) {
      map[r.address] = r.label;
    }
    map[existing.unapprovedTargetAddress] = "Unverified Attacker Wallet";
  }
  return map;
}

/**
 * Internal custody helper for Attack Lab execution ONLY.
 * Never exported to HTTP responses or logged.
 */
export async function getIsolatedAgentCredentials(
  requestedAccount?: string,
  options?: { caller?: CustodyCallerContext }
): Promise<{
  smartAccountAddress: string;
  agentRuleId: number;
  agentSignerPublicKey: string;
  agentSignerSecret: string;
  approvedRecipients: Array<{ address: string; label: string }>;
  unapprovedTargetAddress: string;
}> {
  const state = await ensureInternalRuntimeState(options);
  if (requestedAccount && requestedAccount !== state.smartAccountAddress) {
    throw new Error(
      `No isolated delegated agent key stored for ${requestedAccount}. Backend only holds delegated credentials for protected demo Smart Account ${state.smartAccountAddress}.`
    );
  }
  return {
    smartAccountAddress: state.smartAccountAddress,
    agentRuleId: state.agentRuleId,
    agentSignerPublicKey: state.agentSignerPublicKey,
    agentSignerSecret: state.agentSignerSecret,
    approvedRecipients: state.approvedRecipients,
    unapprovedTargetAddress: state.unapprovedTargetAddress,
  };
}

/**
 * Loads (or, strictly during controlled setup with ROOK_ENABLE_FRIENDBOT=true, provisions)
 * the disposable single-signature Testnet account for unprotected comparisons.
 * Never uses the protected Smart Account's delegated agent key and never calls Friendbot
 * on public requests.
 */
export async function getOrFundDisposableUnprotectedKeypair(options?: {
  caller?: CustodyCallerContext;
  minBalanceXlm?: number;
}): Promise<Keypair> {
  const caller = options?.caller ?? "public_request";
  const state = await ensureInternalRuntimeState({ caller });
  const horizonUrl = ROOK_SERVER_CONFIG.horizonUrl;
  const minRequiredXlm = Math.max(20, (options?.minBalanceXlm ?? 18) + 2);

  if (state.disposableUnprotectedSecret) {
    const kp = Keypair.fromSecret(state.disposableUnprotectedSecret);
    if (
      kp.publicKey() === state.agentSignerPublicKey ||
      kp.secret() === state.agentSignerSecret
    ) {
      throw new RuntimeCustodyError(
        "Custody isolation violation: disposable comparison wallet must not reuse the protected delegated agent key."
      );
    }

    try {
      const acctRes = await fetch(`${horizonUrl}/accounts/${kp.publicKey()}`);
      if (acctRes.ok) {
        const acctJson = (await acctRes.json()) as {
          balances?: Array<{ asset_type: string; balance: string }>;
        };
        const xlmBal = Number.parseFloat(
          acctJson.balances?.find((b) => b.asset_type === "native")?.balance ?? "0"
        );
        if (xlmBal >= minRequiredXlm) {
          return kp;
        }
      }
    } catch {
      // Do not fall through to Friendbot on public requests
    }
  }

  if (caller === "public_request" || !isFriendbotEnabled()) {
    throw new RuntimeCustodyError(
      "Disposable comparison wallet is not pre-funded, and automatic Friendbot funding is disabled for public requests."
    );
  }

  const disposable = Keypair.random();
  if (disposable.publicKey() === state.agentSignerPublicKey) {
    throw new RuntimeCustodyError("Custody isolation violation: key collision with delegated agent.");
  }
  await fundViaFriendbot(disposable.publicKey(), { caller });

  const updated: PersistedRuntimeSecrets = {
    ...state,
    disposableUnprotectedPublicKey: disposable.publicKey(),
    disposableUnprotectedSecret: disposable.secret(),
  };
  savePersistedRuntime(updated);
  return disposable;
}
