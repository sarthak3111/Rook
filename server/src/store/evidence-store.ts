import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOK_SERVER_CONFIG, StorageUnavailableError } from "../config.js";
import type { ActivityRecord, StructuredAttackEvidence } from "../types/api.js";

const EVIDENCE_FILE = path.join(ROOK_SERVER_CONFIG.dataDir, "attack-evidence.json");
const ACTIVITY_FILE = path.join(ROOK_SERVER_CONFIG.dataDir, "activity-events.json");
const EVIDENCE_LABEL = "attack-evidence.json";
const ACTIVITY_LABEL = "activity-events.json";

type StoreArrayState<T> =
  | { kind: "missing"; items: T[] }
  | { kind: "ok"; items: T[] }
  | { kind: "corrupted"; items: T[] };

function warnCorruptedStore(storeLabel: string): void {
  console.warn(
    `[ROOK store] Corrupted store detected in ${storeLabel}; preserving original file without overwriting.`
  );
}

function readStoreArrayState<T>(filePath: string, storeLabel: string): StoreArrayState<T> {
  if (!existsSync(filePath)) return { kind: "missing", items: [] };

  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch {
    throw new StorageUnavailableError(
      `Runtime evidence storage (${storeLabel}) is unavailable or unreadable.`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    warnCorruptedStore(storeLabel);
    return { kind: "corrupted", items: [] };
  }

  if (!Array.isArray(parsed)) {
    warnCorruptedStore(storeLabel);
    return { kind: "corrupted", items: [] };
  }

  return { kind: "ok", items: parsed as T[] };
}

function assertStoreWritable<T>(state: StoreArrayState<T>, storeLabel: string): void {
  if (state.kind === "corrupted") {
    throw new StorageUnavailableError(
      `Store ${storeLabel} is corrupted; refusing to overwrite existing evidence file.`
    );
  }
}

function saveJsonArray<T>(filePath: string, storeLabel: string, items: T[]): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(ROOK_SERVER_CONFIG.dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmpPath, JSON.stringify(items.slice(0, 200), null, 2), {
      encoding: "utf8",
      mode: 0o600,
    });
    renameSync(tmpPath, filePath);
  } catch {
    try {
      if (existsSync(tmpPath)) {
        rmSync(tmpPath, { force: true });
      }
    } catch {
      // Ignore temp cleanup failure
    }
    throw new StorageUnavailableError(
      `Runtime evidence storage (${storeLabel}) is unavailable or not writable.`
    );
  }
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatFullDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function listAttackEvidence(): StructuredAttackEvidence[] {
  return readStoreArrayState<StructuredAttackEvidence>(EVIDENCE_FILE, EVIDENCE_LABEL).items;
}

export function recordAttackEvidence(ev: StructuredAttackEvidence): void {
  const evidenceState = readStoreArrayState<StructuredAttackEvidence>(EVIDENCE_FILE, EVIDENCE_LABEL);
  const activityState = readStoreArrayState<ActivityRecord>(ACTIVITY_FILE, ACTIVITY_LABEL);
  assertStoreWritable(evidenceState, EVIDENCE_LABEL);
  assertStoreWritable(activityState, ACTIVITY_LABEL);

  const isBlocked = ev.actualOutcome === "BLOCKED";
  const activity: ActivityRecord = {
    id: ev.evidenceId,
    kind:
      ev.verificationStage === "SOROBAN_SIMULATION_REJECTION"
        ? "SOROBAN SIMULATION REJECTION"
        : ev.verificationStage === "LOCAL_VALIDATION_REJECTION"
          ? "LOCAL VALIDATION REJECTION"
          : ev.verificationStage === "VERIFIED_ON_CHAIN_SUCCESS"
            ? "UNPROTECTED TESTNET DRAIN"
            : "ATTACK RUN",
    status: isBlocked ? "blocked" : "approved",
    statusLabel: isBlocked ? "Blocked" : ev.actualOutcome,
    verificationStage: ev.verificationStage,
    title: `${ev.scenarioTitle} (${ev.mode === "protected" ? "Protected" : "Unprotected"})`,
    recipient: ev.attemptedAction.recipient ?? ev.accountUsed,
    amountXlm: ev.attemptedAction.amountXlm ?? 0,
    securityRule: ev.expectedSecurityRule,
    dateIso: ev.timestamp,
    dateShort: formatShortDate(ev.timestamp),
    dateFull: formatFullDate(ev.timestamp),
    evidenceShort:
      ev.transactionHash !== null
        ? `Tx ${ev.transactionHash.slice(0, 8)}...`
        : ev.sorobanDiagnostic?.contractErrorCode
          ? `Contract #${ev.sorobanDiagnostic.contractErrorCode}`
          : "Auth / Sim rejected",
    isBlocked,
    explanation: ev.explanation,
    contractErrorCode: ev.sorobanDiagnostic?.contractErrorCode ?? null,
    contractErrorName: ev.sorobanDiagnostic?.contractErrorName ?? null,
    transactionHash: ev.transactionHash,
    explorerUrl: ev.explorerUrl,
    ledger: ev.ledger,
    accountUsed: ev.accountUsed,
  };

  saveJsonArray(EVIDENCE_FILE, EVIDENCE_LABEL, [ev, ...evidenceState.items]);
  saveJsonArray(ACTIVITY_FILE, ACTIVITY_LABEL, [activity, ...activityState.items]);
}

export function listActivityEvents(): ActivityRecord[] {
  return readStoreArrayState<ActivityRecord>(ACTIVITY_FILE, ACTIVITY_LABEL).items;
}

export function recordActivityEvent(evt: ActivityRecord): void {
  const state = readStoreArrayState<ActivityRecord>(ACTIVITY_FILE, ACTIVITY_LABEL);
  assertStoreWritable(state, ACTIVITY_LABEL);
  saveJsonArray(ACTIVITY_FILE, ACTIVITY_LABEL, [evt, ...state.items]);
}

export function clearSessionStore(): void {
  const evidenceState = readStoreArrayState<StructuredAttackEvidence>(EVIDENCE_FILE, EVIDENCE_LABEL);
  const activityState = readStoreArrayState<ActivityRecord>(ACTIVITY_FILE, ACTIVITY_LABEL);
  assertStoreWritable(evidenceState, EVIDENCE_LABEL);
  assertStoreWritable(activityState, ACTIVITY_LABEL);

  saveJsonArray(EVIDENCE_FILE, EVIDENCE_LABEL, []);
  saveJsonArray(ACTIVITY_FILE, ACTIVITY_LABEL, []);
}
