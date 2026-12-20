import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  INITIAL_ACTIVITY_EVENTS,
  INITIAL_AGENT_PERMISSIONS,
} from '../data/demoData';
import {
  rookApi,
  type AdminActionType,
  type ApiActivityRecord,
  type ApiAttackEvidence,
  type ApiAttackScenarioId,
  type ApiHealthResponse,
  type ApiReportResponse,
  type ApiScenarioDescriptor,
  type AttackExecutionMode,
  type OnChainRuleSummary,
  type PolicyCapabilities,
  type VerificationStage,
} from '../lib/api';
import {
  M2_REFERENCE_ACCOUNT,
  PHASE2_CANONICAL_ACCOUNT,
  explorerTxUrl,
  truncateStellarAddress,
} from '../lib/constants';
import type { ActivityEvent, AgentPermissions, RecipientEntry } from '../types/rook';
import { healthToPasskeyContracts, useWallet } from './WalletContext';

export type AccountPreset = 'demo' | 'passkey' | 'm2_ref' | 'phase2' | 'custom';

export interface AdminOperationFeedback {
  status: 'confirmed' | 'submitted' | 'rejected';
  verificationStage: VerificationStage;
  txHash: string | null;
  explorerUrl: string | null;
  summary: string;
  signerUsed: 'passkey' | 'freighter';
  errorMessage?: string;
}

interface RookDemoContextValue {
  permissions: AgentPermissions;
  activityEvents: ActivityEvent[];
  apiActivityRecords: ApiActivityRecord[];
  activityMetrics: {
    total: number;
    approved: number;
    blocked: number;
    pending: number;
    totalApprovedXlm: number;
  };
  health: ApiHealthResponse | null;
  backendOnline: boolean;
  loading: boolean;
  syncError: string | null;
  accountPreset: AccountPreset;
  activeAccountId: string | null;
  ruleSummary: OnChainRuleSummary | null;
  capabilities: PolicyCapabilities;
  checksActive: number;
  isPaused: boolean;
  scenarios: ApiScenarioDescriptor[];
  unprotectedComparisonEnabled: boolean;
  report: ApiReportResponse | null;
  dataModeLabel: string;
  selectAccountPreset: (preset: AccountPreset, customAccountId?: string) => void;
  refreshAll: () => Promise<void>;
  updatePermissions: (next: {
    txLimitXlm: number;
    dailyBudgetXlm: number;
    recipients?: RecipientEntry[];
  }) => void;
  recordSimulatedAttack: (event: ActivityEvent) => void;
  runLiveAttack: (opts: {
    scenarioId: ApiAttackScenarioId;
    mode: AttackExecutionMode;
    customAmountXlm?: number;
    customRecipient?: string;
  }) => Promise<ApiAttackEvidence>;
  executeOwnerAdminAction: (opts: {
    action: AdminActionType;
    payload: {
      recipient?: string;
      maxPerTxXlm?: number;
      paused?: boolean;
      dailyBudgetXlm?: number;
    };
  }) => Promise<AdminOperationFeedback>;
}

const DEFAULT_CAPABILITIES: PolicyCapabilities = {
  rollingLimit: true,
  allowlist: true,
  transferOnly: true,
  perTxCapOnChain: true,
  emergencyPauseOnChain: true,
};

function mapApiRecordToActivityEvent(rec: ApiActivityRecord): ActivityEvent {
  return {
    id: rec.id,
    kind: rec.kind,
    status: rec.status,
    statusLabel: rec.statusLabel,
    verificationStage: rec.verificationStage,
    title: rec.title,
    recipient: rec.recipient,
    amountXlm: rec.amountXlm,
    securityRule: rec.securityRule,
    dateShort: rec.dateShort,
    dateFull: rec.dateFull,
    evidenceShort: rec.evidenceShort,
    isBlocked: rec.isBlocked,
    explanation: rec.explanation,
    txEvidenceText: rec.transactionHash
      ? `${rec.transactionHash.slice(0, 10)}...${rec.transactionHash.slice(-6)} (${rec.verificationStage})`
      : `NO ON-CHAIN TX HASH — ${rec.verificationStage}${
          rec.contractErrorCode ? ` (#${rec.contractErrorCode} ${rec.contractErrorName ?? ''})` : ''
        }`,
    explorerLabel: rec.explorerUrl ? 'View on Stellar Expert ↗' : 'No submitted tx (simulation block)',
    transactionHash: rec.transactionHash,
    explorerUrl: rec.explorerUrl,
    ledger: rec.ledger,
    contractErrorCode: rec.contractErrorCode,
    contractErrorName: rec.contractErrorName,
    ageHours: Math.max(0.1, (Date.now() - Date.parse(rec.dateIso || new Date().toISOString())) / 3600000),
    overviewSubtitle: rec.recipient,
    overviewBadgeLabel: rec.isBlocked ? 'Rejected' : rec.status === 'approved' ? 'Verified' : 'Pending',
  };
}

function mapRuleSummaryToPermissions(
  agentName: string,
  summary: OnChainRuleSummary,
): AgentPermissions {
  return {
    agentName,
    smartAccountDisplay: truncateStellarAddress(summary.smartAccountAddress, 5, 4),
    smartAccountFull: summary.smartAccountAddress,
    networkLabel: 'Stellar Testnet',
    txLimitXlm: summary.maxPerTxXlm ?? 25,
    dailyBudgetXlm: summary.dailyBudgetXlm ?? 100,
    spentInPeriodXlm: summary.spentInPeriodXlm ?? 0,
    remainingDailyXlm: summary.remainingDailyXlm ?? summary.dailyBudgetXlm ?? 100,
    smartAccountBalanceXlm: summary.balances.smartAccountXlm,
    paused: Boolean(summary.paused),
    agentSignerPublicKey: summary.agentSignerPublicKey,
    policyType: summary.policyType,
    recipients: summary.allowedRecipients.map((entry, idx) => ({
      id: `rec-${idx}-${entry.address.slice(-4)}`,
      label: entry.label || `Verified Vendor ${idx + 1}`,
      addressDisplay: truncateStellarAddress(entry.address, 5, 4),
      addressFull: entry.address,
      modeTag: entry.source === 'on_chain_guard' ? 'AgentGuard' : 'Allowlist',
    })),
  };
}

const RookDemoContext = createContext<RookDemoContextValue | null>(null);

export function RookDemoProvider({ children }: { children: ReactNode }) {
  const {
    freighter,
    passkeySession,
    activeSigner,
    signAdminXdrWithFreighter,
    executePasskeyAdmin,
  } = useWallet();

  const [permissions, setPermissions] = useState<AgentPermissions>(INITIAL_AGENT_PERMISSIONS);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>(INITIAL_ACTIVITY_EVENTS);
  const [apiActivityRecords, setApiActivityRecords] = useState<ApiActivityRecord[]>([]);
  const [activityMetrics, setActivityMetrics] = useState({
    total: INITIAL_ACTIVITY_EVENTS.length,
    approved: INITIAL_ACTIVITY_EVENTS.filter((e) => e.status === 'approved').length,
    blocked: INITIAL_ACTIVITY_EVENTS.filter((e) => e.status === 'blocked').length,
    pending: 0,
    totalApprovedXlm: 55,
  });

  const [health, setHealth] = useState<ApiHealthResponse | null>(null);
  const [backendOnline, setBackendOnline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [accountPreset, setAccountPreset] = useState<AccountPreset>('demo');
  const [customAccountId, setCustomAccountId] = useState<string | null>(null);
  const [ruleSummary, setRuleSummary] = useState<OnChainRuleSummary | null>(null);
  const [scenarios, setScenarios] = useState<ApiScenarioDescriptor[]>([]);
  const [unprotectedComparisonEnabled, setUnprotectedComparisonEnabled] = useState(false);
  const [report, setReport] = useState<ApiReportResponse | null>(null);
  const requestSeqRef = useRef(0);

  const resolvedAccountId = useMemo<string | undefined>(() => {
    if (accountPreset === 'passkey' && passkeySession?.contractId) {
      return passkeySession.contractId;
    }
    if (accountPreset === 'm2_ref') {
      return health?.referenceM2EvidenceAccount || M2_REFERENCE_ACCOUNT;
    }
    if (accountPreset === 'phase2') {
      return health?.phase2ReferenceAccount || PHASE2_CANONICAL_ACCOUNT;
    }
    if (accountPreset === 'custom' && customAccountId) {
      return customAccountId;
    }
    return undefined;
  }, [accountPreset, passkeySession, health, customAccountId]);

  const refreshAll = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setSyncError(null);
    try {
      const [healthRes, overviewRes, scenariosRes, activityRes, reportRes] = await Promise.all([
        rookApi.getHealth(),
        rookApi.getOverview(resolvedAccountId),
        rookApi.getAttackScenarios(),
        rookApi.getActivity(),
        rookApi.getReport(resolvedAccountId),
      ]);

      if (seq !== requestSeqRef.current) return;

      setHealth(healthRes);
      setBackendOnline(true);
      setRuleSummary(overviewRes.ruleSummary);
      setPermissions(mapRuleSummaryToPermissions(overviewRes.agentName, overviewRes.ruleSummary));
      setScenarios(scenariosRes.scenarios);
      setUnprotectedComparisonEnabled(
        Boolean(scenariosRes.unprotectedComparisonEnabled ?? healthRes.unprotectedComparisonEnabled),
      );
      setReport(reportRes);

      setApiActivityRecords(activityRes.events);
      setActivityMetrics(activityRes.metrics);
      if (activityRes.events.length > 0) {
        setActivityEvents(activityRes.events.map(mapApiRecordToActivityEvent));
      } else {
        setActivityEvents(INITIAL_ACTIVITY_EVENTS);
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setBackendOnline(false);
      setUnprotectedComparisonEnabled(false);
      setRuleSummary(null);
      setSyncError(
        err instanceof Error
          ? err.message
          : 'Backend unreachable; showing labelled local Sample Demo data.',
      );
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [resolvedAccountId]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const selectAccountPreset = useCallback((preset: AccountPreset, nextCustomAccount?: string) => {
    if (nextCustomAccount) {
      setCustomAccountId(nextCustomAccount);
    }
    setAccountPreset(preset);
  }, []);

  const updatePermissions = useCallback(
    (next: { txLimitXlm: number; dailyBudgetXlm: number; recipients?: RecipientEntry[] }) => {
      setPermissions((prev) => ({
        ...prev,
        txLimitXlm: next.txLimitXlm,
        dailyBudgetXlm: next.dailyBudgetXlm,
        recipients: next.recipients ?? prev.recipients,
      }));
    },
    [],
  );

  const recordSimulatedAttack = useCallback((event: ActivityEvent) => {
    setActivityEvents((prev) => [event, ...prev]);
  }, []);

  const runLiveAttack = useCallback(
    async (opts: {
      scenarioId: ApiAttackScenarioId;
      mode: AttackExecutionMode;
      customAmountXlm?: number;
      customRecipient?: string;
    }) => {
      const res = await rookApi.runAttack({
        scenarioId: opts.scenarioId,
        mode: opts.mode,
        customAmountXlm: opts.customAmountXlm,
        customRecipient: opts.customRecipient,
        smartAccountAddress:
          opts.mode === 'protected' && accountPreset === 'passkey' && passkeySession?.agentRuleInstalled
            ? passkeySession.contractId
            : undefined,
      });
      await refreshAll();
      return res;
    },
    [accountPreset, passkeySession, refreshAll],
  );

  const executeOwnerAdminAction = useCallback(
    async (opts: {
      action: AdminActionType;
      payload: {
        recipient?: string;
        maxPerTxXlm?: number;
        paused?: boolean;
        dailyBudgetXlm?: number;
      };
    }): Promise<AdminOperationFeedback> => {
      const targetAccount = ruleSummary?.smartAccountAddress || permissions.smartAccountFull;
      if (!targetAccount) {
        throw new Error('No Smart Account loaded from Stellar Testnet.');
      }

      const preferPasskey =
        (activeSigner === 'passkey' || !freighter.connected) &&
        passkeySession &&
        passkeySession.contractId === targetAccount;

      if (preferPasskey && passkeySession) {
        const prep = await rookApi.prepareAdminXdr({
          ownerAddress: passkeySession.sponsorPublicKey,
          smartAccountAddress: targetAccount,
          action: opts.action,
          payload: opts.payload,
        });
        const { extractExecuteArgsFromUnsignedXdr } = await import('../lib/passkey-kit');
        const targetArgs = extractExecuteArgsFromUnsignedXdr(prep.unsignedXdr);
        const execRes = await executePasskeyAdmin({
          targetContract: prep.targetContract,
          targetFn: prep.targetFn,
          targetArgs,
          contracts: healthToPasskeyContracts(health),
        });
        await refreshAll();
        return {
          status: execRes.success ? 'confirmed' : 'rejected',
          verificationStage: execRes.success
            ? 'VERIFIED_ON_CHAIN_SUCCESS'
            : 'SOROBAN_SIMULATION_REJECTION',
          txHash: execRes.txHash,
          explorerUrl: execRes.txHash ? explorerTxUrl(execRes.txHash) : null,
          summary: prep.summary,
          signerUsed: 'passkey',
          errorMessage: execRes.errorMessage,
        };
      }

      if (!freighter.connected || !freighter.address) {
        throw new Error(
          'Connect Freighter (Testnet) or switch to your Passkey Sandbox Smart Account to authorize on-chain admin changes.',
        );
      }

      const prep = await rookApi.prepareAdminXdr({
        ownerAddress: freighter.address,
        smartAccountAddress: targetAccount,
        action: opts.action,
        payload: opts.payload,
      });

      const signed = await signAdminXdrWithFreighter({
        unsignedXdr: prep.unsignedXdr,
        smartAccountAddress: targetAccount,
        accountWasmHash: health?.contracts.accountWasmHash,
      });
      const submitted = await rookApi.submitSignedTx({
        signedXdr: signed.signedTxXdr,
        metadata: {
          title: prep.summary,
          smartAccountAddress: targetAccount,
          ruleLabel: `Owner Admin (${prep.targetFn})`,
        },
      });
      await refreshAll();

      return {
        status: submitted.status,
        verificationStage: submitted.verificationStage,
        txHash: submitted.txHash,
        explorerUrl: submitted.explorerUrl,
        summary: prep.summary,
        signerUsed: 'freighter',
        errorMessage: submitted.errorMessage,
      };
    },
    [
      ruleSummary,
      permissions.smartAccountFull,
      activeSigner,
      freighter,
      passkeySession,
      executePasskeyAdmin,
      health,
      signAdminXdrWithFreighter,
      refreshAll,
    ],
  );

  const capabilities = ruleSummary?.capabilities ?? DEFAULT_CAPABILITIES;
  const checksActive = [
    capabilities.perTxCapOnChain,
    capabilities.allowlist,
    capabilities.rollingLimit,
  ].filter(Boolean).length;
  const isPaused = Boolean(ruleSummary?.paused);

  const dataModeLabel = backendOnline
    ? apiActivityRecords.length > 0
      ? 'Live Stellar Testnet'
      : 'Live Testnet Config (Sample Ledger Previews)'
    : 'Sample Demo (Backend Offline)';

  const value = useMemo<RookDemoContextValue>(
    () => ({
      permissions,
      activityEvents,
      apiActivityRecords,
      activityMetrics,
      health,
      backendOnline,
      loading,
      syncError,
      accountPreset,
      activeAccountId: ruleSummary?.smartAccountAddress ?? resolvedAccountId ?? null,
      ruleSummary,
      capabilities,
      checksActive,
      isPaused,
      scenarios,
      unprotectedComparisonEnabled,
      report,
      dataModeLabel,
      selectAccountPreset,
      refreshAll,
      updatePermissions,
      recordSimulatedAttack,
      runLiveAttack,
      executeOwnerAdminAction,
    }),
    [
      permissions,
      activityEvents,
      apiActivityRecords,
      activityMetrics,
      health,
      backendOnline,
      loading,
      syncError,
      accountPreset,
      ruleSummary,
      resolvedAccountId,
      capabilities,
      checksActive,
      isPaused,
      scenarios,
      unprotectedComparisonEnabled,
      report,
      dataModeLabel,
      selectAccountPreset,
      refreshAll,
      updatePermissions,
      recordSimulatedAttack,
      runLiveAttack,
      executeOwnerAdminAction,
    ],
  );

  return <RookDemoContext.Provider value={value}>{children}</RookDemoContext.Provider>;
}

export function useRookDemo(): RookDemoContextValue {
  const ctx = useContext(RookDemoContext);
  if (!ctx) {
    throw new Error('useRookDemo must be used within RookDemoProvider');
  }
  return ctx;
}
