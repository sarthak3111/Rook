export const SANDBOX_SPONSOR_STORAGE_KEY = 'rook_passkey_sandbox_sponsor_v1';
export const SANDBOX_ACCOUNT_STORAGE_KEY = 'rook_passkey_sandbox_account_v1';

export interface PasskeySandboxSession {
  contractId: string;
  credentialId: string;
  sponsorPublicKey: string;
  creationTxHash: string | null;
  agentRuleInstalled: boolean;
  agentRuleId: number | null;
  freighterCoSignerAdded: string | null;
  createdAt: string;
}

export interface PasskeyKitContracts {
  accountWasmHash?: string;
  webauthnVerifier?: string;
  ed25519Verifier?: string;
  spendingLimitPolicy?: string;
  agentGuardPolicy?: string;
  nativeXlmSac?: string;
}

export interface FreighterConnectionInfo {
  installed: boolean;
  connected: boolean;
  address: string | null;
  network: string | null;
  networkPassphrase: string | null;
  isTestnet: boolean;
  error: string | null;
}

export function loadSavedPasskeySession(): PasskeySandboxSession | null {
  try {
    const raw = window.localStorage.getItem(SANDBOX_ACCOUNT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PasskeySandboxSession;
    if (!parsed?.contractId || !parsed?.credentialId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePasskeySession(session: PasskeySandboxSession | null): void {
  if (!session) {
    window.localStorage.removeItem(SANDBOX_ACCOUNT_STORAGE_KEY);
    return;
  }
  window.localStorage.setItem(SANDBOX_ACCOUNT_STORAGE_KEY, JSON.stringify(session));
}
