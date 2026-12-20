import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOK_SERVER_CONFIG, StorageUnavailableError } from "../config.js";
import type { ActivityRecord, StructuredAttackEvidence } from "../types/api.js";

const EVIDENCE_FILE = path.join(ROOK_SERVER_CONFIG.dataDir, "attack-evidence.json");
const ACTIVITY_FILE = path.join(ROOK_SERVER_CONFIG.dataDir, "activity-events.json");

function loadJsonArray<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function saveJsonArray<T>(filePath: string, items: T[]): void {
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
      "Runtime evidence storage is unavailable or not writable."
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
  return loadJsonArray<StructuredAttackEvidence>(EVIDENCE_FILE);
}

export function recordAttackEvidence(ev: StructuredAttackEvidence): void {
  const existing = loadJsonArray<StructuredAttackEvidence>(EVIDENCE_FILE);
  saveJsonArray(EVIDENCE_FILE, [ev, ...existing]);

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

  recordActivityEvent(activity);
}

export function listActivityEvents(): ActivityRecord[] {
  return loadJsonArray<ActivityRecord>(ACTIVITY_FILE);
}

export function recordActivityEvent(evt: ActivityRecord): void {
  const existing = loadJsonArray<ActivityRecord>(ACTIVITY_FILE);
  saveJsonArray(ACTIVITY_FILE, [evt, ...existing]);
}

export function clearSessionStore(): void {
  saveJsonArray(EVIDENCE_FILE, []);
  saveJsonArray(ACTIVITY_FILE, []);
}
