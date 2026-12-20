import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ApiHealthResponse } from '../lib/api';
import {
  loadSavedPasskeySession,
  savePasskeySession,
  type FreighterConnectionInfo,
  type PasskeyKitContracts,
  type PasskeySandboxSession,
} from '../lib/wallet-storage';

export type ActiveSignerKind = 'passkey' | 'freighter' | null;

interface WalletContextValue {
  freighter: FreighterConnectionInfo;
  freighterLoading: boolean;
  passkeySession: PasskeySandboxSession | null;
  passkeyLoading: boolean;
  passkeyError: string | null;
  activeSigner: ActiveSignerKind;
  setActiveSigner: (kind: ActiveSignerKind) => void;
  isWalletModalOpen: boolean;
  openWalletModal: () => void;
  closeWalletModal: () => void;
  connectFreighter: () => Promise<FreighterConnectionInfo>;
  disconnectFreighter: () => void;
  refreshFreighter: () => Promise<void>;
  signXdrWithFreighter: (unsignedXdr: string) => Promise<{ signedTxXdr: string; signerAddress: string }>;
  signAdminXdrWithFreighter: (params: {
    unsignedXdr: string;
    smartAccountAddress: string;
    accountWasmHash?: string;
  }) => Promise<{ signedTxXdr: string; signerAddress: string }>;
  createPasskeyAccount: (opts: {
    label?: string;
    agentSignerPublicKey?: string | null;
    approvedRecipients?: string[];
    maxPerTxXlm?: number;
    dailyBudgetXlm?: number;
    contracts?: PasskeyKitContracts;
  }) => Promise<PasskeySandboxSession>;
  reconnectPasskey: (contracts?: PasskeyKitContracts) => Promise<PasskeySandboxSession | null>;
  disconnectPasskey: () => void;
  attachFreighterCoSigner: (contracts?: PasskeyKitContracts) => Promise<{ txHash: string | null }>;
  executePasskeyAdmin: (params: {
    targetContract: string;
    targetFn: string;
    targetArgs: unknown[];
    contracts?: PasskeyKitContracts;
  }) => Promise<{ success: boolean; txHash: string | null; errorMessage?: string }>;
}

const DEFAULT_FREIGHTER: FreighterConnectionInfo = {
  installed: false,
  connected: false,
  address: null,
  network: null,
  networkPassphrase: null,
  isTestnet: false,
  error: null,
};

export type FreighterModule = typeof import('../lib/freighter');
export type FreighterModuleLoader = () => Promise<FreighterModule>;

const defaultFreighterLoader: FreighterModuleLoader = () => import('../lib/freighter');

class FreighterModuleLoadError extends Error {
  constructor() {
    super('Unable to load the Freighter wallet module. Please reopen Wallet or retry connecting.');
    this.name = 'FreighterModuleLoadError';
  }
}

async function importFreighterSafe(loader: FreighterModuleLoader): Promise<FreighterModule> {
  try {
    return await loader();
  } catch {
    // Sanitize dynamic chunk/network failures so internal chunk URLs or paths never leak to UI.
    throw new FreighterModuleLoadError();
  }
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function healthToPasskeyContracts(health: ApiHealthResponse | null): PasskeyKitContracts | undefined {
  if (!health) return undefined;
  return {
    accountWasmHash: health.contracts.accountWasmHash,
    webauthnVerifier: health.contracts.webauthnVerifier,
    ed25519Verifier: health.contracts.ed25519Verifier,
    spendingLimitPolicy: health.contracts.spendingLimitPolicy,
    agentGuardPolicy: health.contracts.agentGuardPolicy,
    nativeXlmSac: health.contracts.nativeXlmSac,
  };
}

export function WalletProvider({
  children,
  freighterLoader = defaultFreighterLoader,
}: {
  children: ReactNode;
  freighterLoader?: FreighterModuleLoader;
}) {
  const [freighter, setFreighter] = useState<FreighterConnectionInfo>(DEFAULT_FREIGHTER);
  const [freighterLoading, setFreighterLoading] = useState(false);
  const [passkeySession, setPasskeySession] = useState<PasskeySandboxSession | null>(() => {
    if (typeof window === 'undefined') return null;
    return loadSavedPasskeySession();
  });
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [activeSigner, setActiveSigner] = useState<ActiveSignerKind>(() => {
    if (typeof window !== 'undefined' && loadSavedPasskeySession()) return 'passkey';
    return null;
  });
  const [isWalletModalOpen, setIsWalletModalOpen] = useState(false);
  const freighterSeqRef = useRef(0);
  const connectSeqRef = useRef(0);

  const refreshFreighter = useCallback(async () => {
    const stateSeq = ++freighterSeqRef.current;
    try {
      const { inspectFreighterState } = await importFreighterSafe(freighterLoader);
      const info = await inspectFreighterState();
      if (stateSeq !== freighterSeqRef.current) return;
      setFreighter(info);
      if (info.connected && info.isTestnet) {
        setActiveSigner((prev) => prev ?? 'freighter');
      }
    } catch (err) {
      if (stateSeq !== freighterSeqRef.current) return;
      const msg =
        err instanceof FreighterModuleLoadError
          ? err.message
          : 'Unable to inspect Freighter extension.';
      setFreighter({
        ...DEFAULT_FREIGHTER,
        error: msg,
      });
    }
  }, [freighterLoader]);

  const openWalletModal = useCallback(() => {
    setIsWalletModalOpen(true);
    void refreshFreighter();
  }, [refreshFreighter]);

  const connectFreighter = useCallback(async () => {
    const stateSeq = ++freighterSeqRef.current;
    const connectSeq = ++connectSeqRef.current;
    setFreighterLoading(true);
    try {
      const { connectFreighterWallet } = await importFreighterSafe(freighterLoader);
      const info = await connectFreighterWallet();
      if (stateSeq !== freighterSeqRef.current) return info;
      setFreighter(info);
      setActiveSigner('freighter');
      return info;
    } catch (err) {
      if (stateSeq === freighterSeqRef.current) {
        if (err instanceof FreighterModuleLoadError) {
          setFreighter({ ...DEFAULT_FREIGHTER, error: err.message });
        } else {
          const msg = err instanceof Error ? err.message : 'Unable to connect Freighter wallet.';
          setFreighter((prev) => ({ ...prev, error: msg }));
        }
      }
      throw err;
    } finally {
      if (connectSeq === connectSeqRef.current) {
        setFreighterLoading(false);
      }
    }
  }, [freighterLoader]);

  const disconnectFreighter = useCallback(() => {
    freighterSeqRef.current += 1;
    connectSeqRef.current += 1;
    setFreighterLoading(false);
    setFreighter(DEFAULT_FREIGHTER);
    setActiveSigner((prev) => (prev === 'freighter' ? (passkeySession ? 'passkey' : null) : prev));
  }, [passkeySession]);

  const signXdrWithFreighter = useCallback(
    async (unsignedXdr: string) => {
      if (!freighter.connected || !freighter.address) {
        throw new Error('Freighter wallet is not connected.');
      }
      const { signWithFreighterExtension } = await importFreighterSafe(freighterLoader);
      return signWithFreighterExtension(unsignedXdr, freighter.address);
    },
    [freighter, freighterLoader],
  );

  const signAdminXdrWithFreighter = useCallback(
    async (params: {
      unsignedXdr: string;
      smartAccountAddress: string;
      accountWasmHash?: string;
    }) => {
      if (!freighter.connected || !freighter.address) {
        throw new Error('Freighter wallet is not connected.');
      }
      const { signSmartAccountAdminXdrWithFreighter } = await importFreighterSafe(freighterLoader);
      return signSmartAccountAdminXdrWithFreighter({
        unsignedXdr: params.unsignedXdr,
        smartAccountAddress: params.smartAccountAddress,
        freighterAddress: freighter.address,
        accountWasmHash: params.accountWasmHash,
      });
    },
    [freighter, freighterLoader],
  );

  const createPasskeyAccount = useCallback(
    async (opts: {
      label?: string;
      agentSignerPublicKey?: string | null;
      approvedRecipients?: string[];
      maxPerTxXlm?: number;
      dailyBudgetXlm?: number;
      contracts?: PasskeyKitContracts;
    }) => {
      setPasskeyLoading(true);
      setPasskeyError(null);
      try {
        const { createPasskeySmartAccount } = await import('../lib/passkey-kit');
        const created = await createPasskeySmartAccount(opts);
        setPasskeySession(created);
        setActiveSigner('passkey');
        return created;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to create Passkey Smart Account.';
        setPasskeyError(msg);
        throw err;
      } finally {
        setPasskeyLoading(false);
      }
    },
    [],
  );

  const reconnectPasskey = useCallback(async (contracts?: PasskeyKitContracts) => {
    setPasskeyLoading(true);
    setPasskeyError(null);
    try {
      const { reconnectPasskeySmartAccount } = await import('../lib/passkey-kit');
      const restored = await reconnectPasskeySmartAccount(contracts);
      setPasskeySession(restored);
      if (restored) setActiveSigner('passkey');
      return restored;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reconnect Passkey session.';
      setPasskeyError(msg);
      return null;
    } finally {
      setPasskeyLoading(false);
    }
  }, []);

  const disconnectPasskey = useCallback(() => {
    savePasskeySession(null);
    setPasskeySession(null);
    setPasskeyError(null);
    setActiveSigner((prev) => (prev === 'passkey' ? (freighter.connected ? 'freighter' : null) : prev));
  }, [freighter.connected]);

  const attachFreighterCoSigner = useCallback(
    async (contracts?: PasskeyKitContracts) => {
      if (!passkeySession) {
        throw new Error('Create or connect a Passkey Smart Account first.');
      }
      if (!freighter.connected || !freighter.address || !freighter.isTestnet) {
        throw new Error('Connect Freighter on Stellar Testnet first.');
      }
      setPasskeyLoading(true);
      setPasskeyError(null);
      try {
        const { addFreighterOwnerToPasskeyAccount } = await import('../lib/passkey-kit');
        const res = await addFreighterOwnerToPasskeyAccount({
          session: passkeySession,
          freighterAddress: freighter.address,
          contracts,
        });
        setPasskeySession(loadSavedPasskeySession());
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to add Freighter co-signer.';
        setPasskeyError(msg);
        throw err;
      } finally {
        setPasskeyLoading(false);
      }
    },
    [passkeySession, freighter],
  );

  const executePasskeyAdmin = useCallback(
    async (params: {
      targetContract: string;
      targetFn: string;
      targetArgs: unknown[];
      contracts?: PasskeyKitContracts;
    }) => {
      if (!passkeySession) {
        throw new Error('No Passkey Sandbox session connected.');
      }
      setPasskeyLoading(true);
      setPasskeyError(null);
      try {
        const { executePasskeyAdminTx } = await import('../lib/passkey-kit');
        return await executePasskeyAdminTx({
          session: passkeySession,
          targetContract: params.targetContract,
          targetFn: params.targetFn,
          targetArgs: params.targetArgs,
          contracts: params.contracts,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Passkey admin execution failed.';
        setPasskeyError(msg);
        throw err;
      } finally {
        setPasskeyLoading(false);
      }
    },
    [passkeySession],
  );

  const closeWalletModal = useCallback(() => setIsWalletModalOpen(false), []);

  const value = useMemo<WalletContextValue>(
    () => ({
      freighter,
      freighterLoading,
      passkeySession,
      passkeyLoading,
      passkeyError,
      activeSigner,
      setActiveSigner,
      isWalletModalOpen,
      openWalletModal,
      closeWalletModal,
      connectFreighter,
      disconnectFreighter,
      refreshFreighter,
      signXdrWithFreighter,
      signAdminXdrWithFreighter,
      createPasskeyAccount,
      reconnectPasskey,
      disconnectPasskey,
      attachFreighterCoSigner,
      executePasskeyAdmin,
    }),
    [
      freighter,
      freighterLoading,
      passkeySession,
      passkeyLoading,
      passkeyError,
      activeSigner,
      isWalletModalOpen,
      openWalletModal,
      closeWalletModal,
      connectFreighter,
      disconnectFreighter,
      refreshFreighter,
      signXdrWithFreighter,
      signAdminXdrWithFreighter,
      createPasskeyAccount,
      reconnectPasskey,
      disconnectPasskey,
      attachFreighterCoSigner,
      executePasskeyAdmin,
    ],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used within WalletProvider');
  }
  return ctx;
}
