import { useEffect, useMemo, useRef, useState } from 'react';
import { StrKey } from '@stellar/stellar-sdk';
import { Link } from 'react-router-dom';
import type { ApiAttackEvidence, ApiReportCheck, OnChainRuleSummary } from '../lib/api';
import {
  M2_REFERENCE_ACCOUNT,
  PHASE2_CANONICAL_ACCOUNT,
  explorerContractUrl,
  explorerTxUrl,
  truncateStellarAddress,
} from '../lib/constants';
import { useRookDemo } from '../state/RookDemoContext';
import { useWallet } from '../state/WalletContext';

type CheckVisualState = 'enforced' | 'paused' | 'unavailable' | 'unknown';
type EvidenceViewMode = 'protected' | 'disposable';

interface NormalizedCheckCard {
  id: string;
  title: string;
  detail: string;
  statusLabel: string;
  state: CheckVisualState;
  contractAddress: string | null;
}

type ResolvedEvidenceStage =
  | 'LOCAL_VALIDATION_REJECTION'
  | 'SOROBAN_SIMULATION_REJECTION'
  | 'SUBMITTED_TRANSACTION'
  | 'VERIFIED_ON_CHAIN_SUCCESS'
  | 'SAMPLE_DEMO'
  | 'UNVERIFIED';

interface EvidenceProvenance {
  stage: ResolvedEvidenceStage;
  panelTitle: string;
  shortLabel: string;
  detailLabel: string;
  badgeClass: string;
  verifiedOnChain: boolean;
  validTxHash: string | null;
  invalidTxHashProvided: boolean;
  safeExplorerUrl: string | null;
  untrustedExplorerUrlRejected: boolean;
  noSubmissionNote: string;
}

const VALID_TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

export function isValidStellarTxHash(hash?: string | null): hash is string {
  return typeof hash === 'string' && VALID_TX_HASH_REGEX.test(hash.trim());
}

function isValidContractId(address?: string | null): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (!trimmed) return false;
  try {
    return StrKey.isValidContract(trimmed);
  } catch {
    return false;
  }
}

function isValidStellarAddress(address?: string | null): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (!trimmed) return false;
  try {
    return StrKey.isValidContract(trimmed) || StrKey.isValidEd25519PublicKey(trimmed);
  } catch {
    return false;
  }
}

function safeContractExplorerUrl(address?: string | null): string | null {
  return isValidContractId(address) ? explorerContractUrl(address.trim()) : null;
}

function isCanonicalStellarExpertTxUrl(url: string, validTxHash: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'stellar.expert' &&
      parsed.pathname === `/explorer/testnet/tx/${validTxHash}`
    );
  } catch {
    return false;
  }
}

function sanitizeFilenameSegment(raw?: string | null): string {
  const cleaned = (raw ?? '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || 'rook-security-report';
}

function formatSafeDate(iso?: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatSafeDateTime(iso?: string | null): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidLedgerNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isDisposableEvidence(ev: ApiAttackEvidence): boolean {
  return (
    ev.mode === 'unprotected_disposable' || ev.accountRole === 'disposable_unprotected_account'
  );
}

function resolveCheckStateFromApi(
  check: ApiReportCheck,
  accountPaused: boolean | null,
): CheckVisualState {
  if (typeof check.enforcedOnChain !== 'boolean') {
    return 'unknown';
  }
  if (!check.enforcedOnChain) {
    return 'unavailable';
  }
  const normalizedStatus = (check.status ?? '').trim().toLowerCase();
  const isEmergencyPauseCheck =
    check.id.toLowerCase().includes('04') ||
    (check.name ?? check.label ?? '').toLowerCase().includes('pause');
  if (
    /\bpaused\b/.test(normalizedStatus) ||
    (isEmergencyPauseCheck && accountPaused === true)
  ) {
    return 'paused';
  }
  return 'enforced';
}

function getCheckStyle(state: CheckVisualState): { cardClass: string; badgeClass: string } {
  switch (state) {
    case 'enforced':
      return {
        cardClass: 'border-primary/40',
        badgeClass: 'bg-primary-container text-on-primary-container border border-primary/30',
      };
    case 'paused':
      return {
        cardClass: 'border-amber-400/40',
        badgeClass: 'bg-amber-950/50 text-amber-300 border border-amber-400/30',
      };
    case 'unavailable':
      return {
        cardClass: 'border-error/40',
        badgeClass: 'bg-error-container text-on-error-container border border-error/30',
      };
    case 'unknown':
    default:
      return {
        cardClass: 'border-outline-variant',
        badgeClass: 'bg-surface-container-high text-on-surface-variant border border-outline-variant',
      };
  }
}

function buildChecksFromPolicySummary(summary: OnChainRuleSummary): NormalizedCheckCard[] {
  const caps = summary.capabilities;
  const perTxState: CheckVisualState =
    typeof caps?.perTxCapOnChain !== 'boolean'
      ? 'unknown'
      : caps.perTxCapOnChain
        ? 'enforced'
        : 'unavailable';
  const allowlistState: CheckVisualState =
    typeof caps?.allowlist !== 'boolean'
      ? 'unknown'
      : caps.allowlist
        ? 'enforced'
        : 'unavailable';
  const rollingState: CheckVisualState =
    typeof caps?.rollingLimit !== 'boolean'
      ? 'unknown'
      : caps.rollingLimit
        ? 'enforced'
        : 'unavailable';
  const pauseState: CheckVisualState =
    typeof caps?.emergencyPauseOnChain !== 'boolean'
      ? 'unknown'
      : !caps.emergencyPauseOnChain
        ? 'unavailable'
        : typeof summary.paused !== 'boolean'
          ? 'unknown'
          : summary.paused
            ? 'paused'
            : 'enforced';

  const statusFor = (s: CheckVisualState, enforcedText = 'Active') => {
    if (s === 'enforced') return enforcedText;
    if (s === 'paused') return 'Paused';
    if (s === 'unavailable') return 'Not Installed';
    return 'Unknown';
  };

  return [
    {
      id: 'CHECK 01',
      title: 'Per-Transaction Limit',
      detail:
        perTxState === 'enforced' && isFiniteNumber(summary.maxPerTxXlm)
          ? `${summary.maxPerTxXlm} XLM maximum`
          : perTxState === 'unavailable'
            ? 'Not installed on this rule'
            : 'Unavailable',
      statusLabel: statusFor(perTxState),
      state: perTxState,
      contractAddress: null,
    },
    {
      id: 'CHECK 02',
      title: 'Approved Recipients',
      detail:
        allowlistState === 'enforced' && Array.isArray(summary.allowedRecipients)
          ? `${summary.allowedRecipients.length} verified addresses`
          : allowlistState === 'unavailable'
            ? 'Not installed on this rule'
            : 'Unavailable',
      statusLabel: statusFor(allowlistState),
      state: allowlistState,
      contractAddress: null,
    },
    {
      id: 'CHECK 03',
      title: 'Rolling Spending Budget',
      detail:
        rollingState === 'enforced' && isFiniteNumber(summary.dailyBudgetXlm)
          ? `${summary.dailyBudgetXlm} XLM / 24h${
              isFiniteNumber(summary.remainingDailyXlm) ? ` (${summary.remainingDailyXlm} XLM left)` : ''
            }`
          : rollingState === 'unavailable'
            ? 'No rolling budget installed'
            : 'Unavailable',
      statusLabel: statusFor(rollingState),
      state: rollingState,
      contractAddress: null,
    },
    {
      id: 'CHECK 04',
      title: 'Emergency Pause',
      detail:
        pauseState === 'enforced'
          ? 'Owner-controlled circuit breaker armed'
          : pauseState === 'paused'
            ? 'Emergency pause lock is active'
            : pauseState === 'unavailable'
              ? 'Requires AgentGuardPolicy (M2)'
              : 'Pause status unknown',
      statusLabel: statusFor(pauseState, 'Armed (Unpaused)'),
      state: pauseState,
      contractAddress: null,
    },
  ];
}

function buildOfflineBaselineChecks(): NormalizedCheckCard[] {
  return [
    {
      id: 'CHECK 01',
      title: 'Transaction Limit',
      detail: 'Sample baseline only (not verified)',
      statusLabel: 'Unknown / Offline',
      state: 'unknown',
      contractAddress: null,
    },
    {
      id: 'CHECK 02',
      title: 'Approved Recipients',
      detail: 'Sample baseline only (not verified)',
      statusLabel: 'Unknown / Offline',
      state: 'unknown',
      contractAddress: null,
    },
    {
      id: 'CHECK 03',
      title: 'Rolling 24h Budget',
      detail: 'Requires live cumulative spend log',
      statusLabel: 'Unknown / Offline',
      state: 'unknown',
      contractAddress: null,
    },
    {
      id: 'CHECK 04',
      title: 'Emergency Pause',
      detail: 'Live pause state unavailable offline',
      statusLabel: 'Unknown / Offline',
      state: 'unknown',
      contractAddress: null,
    },
  ];
}

export function getEvidenceProvenance(ev: ApiAttackEvidence): EvidenceProvenance {
  const rawHash = typeof ev.transactionHash === 'string' ? ev.transactionHash.trim() : '';
  const hasRawHash = rawHash.length > 0;
  const validTxHash = isValidStellarTxHash(rawHash) ? rawHash : null;
  const invalidTxHashProvided = hasRawHash && validTxHash === null;

  const rawExplorerUrl = typeof ev.explorerUrl === 'string' ? ev.explorerUrl.trim() : '';
  const untrustedExplorerUrlRejected =
    rawExplorerUrl.length > 0 &&
    (!validTxHash || !isCanonicalStellarExpertTxUrl(rawExplorerUrl, validTxHash));

  const safeExplorerUrl = validTxHash ? explorerTxUrl(validTxHash) : null;

  switch (ev.verificationStage) {
    case 'VERIFIED_ON_CHAIN_SUCCESS':
      if (validTxHash) {
        return {
          stage: 'VERIFIED_ON_CHAIN_SUCCESS',
          panelTitle: 'Verified On-Chain Evidence',
          shortLabel: 'Verified On-Chain',
          detailLabel: 'Verified On-Chain Success',
          badgeClass: 'bg-primary-container text-on-primary-container border border-primary/30',
          verifiedOnChain: true,
          validTxHash,
          invalidTxHashProvided,
          safeExplorerUrl,
          untrustedExplorerUrlRejected,
          noSubmissionNote:
            'This transaction has a valid 64-character transaction hash recorded as verified on Stellar Testnet.',
        };
      }
      return {
        stage: 'UNVERIFIED',
        panelTitle: 'Unverified Evidence Record',
        shortLabel: 'Failed / Unverified',
        detailLabel: 'Unverified (Missing or Invalid Tx Hash)',
        badgeClass: 'bg-error-container text-on-error-container border border-error/30',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Marked verified by payload, but lacks a valid 64-character hexadecimal transaction hash. ROOK cannot confirm on-chain execution.',
      };

    case 'SUBMITTED_TRANSACTION':
      if (validTxHash) {
        return {
          stage: 'SUBMITTED_TRANSACTION',
          panelTitle: 'Submitted Transaction Evidence',
          shortLabel: 'Submitted Tx',
          detailLabel: 'Submitted Transaction (Pending / Unverified Finality)',
          badgeClass: 'bg-surface-container-highest text-on-surface border border-outline',
          verifiedOnChain: false,
          validTxHash,
          invalidTxHashProvided,
          safeExplorerUrl,
          untrustedExplorerUrlRejected,
          noSubmissionNote:
            'Transaction was submitted to Stellar Testnet with a valid hash, but final on-chain confirmation is not yet verified.',
        };
      }
      return {
        stage: 'UNVERIFIED',
        panelTitle: 'Unverified Evidence Record',
        shortLabel: 'Failed / Unverified',
        detailLabel: 'Unverified (Missing or Invalid Tx Hash)',
        badgeClass: 'bg-error-container text-on-error-container border border-error/30',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Submission recorded without a valid 64-character hexadecimal transaction hash; link suppressed.',
      };

    case 'SOROBAN_SIMULATION_REJECTION':
      return {
        stage: 'SOROBAN_SIMULATION_REJECTION',
        panelTitle: 'Soroban Simulation Evidence',
        shortLabel: 'Simulation Rejection',
        detailLabel: 'Soroban Simulation Rejection (No Tx Submitted)',
        badgeClass: 'bg-amber-950/50 text-amber-300 border border-amber-400/30',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Rejected during Soroban RPC authorization simulation before submission. No on-chain transaction hash exists for this rejection.',
      };

    case 'LOCAL_VALIDATION_REJECTION':
      return {
        stage: 'LOCAL_VALIDATION_REJECTION',
        panelTitle: 'Local Validation Evidence',
        shortLabel: 'Local Validation',
        detailLabel: 'Local Validation Rejection (No Tx Submitted)',
        badgeClass: 'bg-surface-container-high text-on-surface-variant border border-outline-variant',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Stopped during local or server pre-flight validation. Neither Soroban RPC simulation nor an on-chain transaction was executed.',
      };

    case 'SAMPLE_DEMO':
      return {
        stage: 'SAMPLE_DEMO',
        panelTitle: 'Demo / Sample Evidence',
        shortLabel: 'Demo / Sample',
        detailLabel: 'Demo / Sample Data (Not Live On-Chain)',
        badgeClass: 'bg-surface-container-high text-on-surface-variant border border-outline-variant',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Sample demonstration record only. No funds were moved and no Stellar Testnet transaction occurred.',
      };

    default:
      return {
        stage: 'UNVERIFIED',
        panelTitle: 'Unverified Evidence Record',
        shortLabel: 'Unverified Stage',
        detailLabel: 'Unverified / Unknown Provenance Stage',
        badgeClass: 'bg-error-container text-on-error-container border border-error/30',
        verifiedOnChain: false,
        validTxHash: null,
        invalidTxHashProvided,
        safeExplorerUrl: null,
        untrustedExplorerUrlRejected,
        noSubmissionNote:
          'Evidence record contains an unrecognized verificationStage and is treated as unverified.',
      };
  }
}

function getOutcomeBadge(ev: ApiAttackEvidence): { label: string; className: string } {
  const disposable = isDisposableEvidence(ev);
  if (ev.actualOutcome === 'BLOCKED') {
    return {
      label: disposable ? 'Blocked · Disposable' : 'Blocked · Protected',
      className: 'bg-primary-container text-on-primary-container border border-primary/30',
    };
  }
  if (ev.actualOutcome === 'DRAINED') {
    return {
      label: disposable ? 'Drained · Disposable Unprotected' : 'DRAINED · Needs Review',
      className: 'bg-error-container text-on-error-container border border-error/30',
    };
  }
  if (ev.actualOutcome === 'EXECUTED') {
    return {
      label: disposable ? 'Executed · Disposable Unprotected' : 'EXECUTED · Needs Review',
      className: 'bg-error-container text-on-error-container border border-error/30',
    };
  }
  return {
    label: 'Outcome Unknown',
    className: 'bg-surface-container-high text-on-surface-variant border border-outline-variant',
  };
}

export function SecurityReportPage() {
  const {
    permissions,
    report,
    backendOnline,
    loading,
    accountPreset,
    activeAccountId,
    health,
  } = useRookDemo();
  const { passkeySession } = useWallet();

  const [exportReady, setExportReady] = useState(false);
  const [evidenceView, setEvidenceView] = useState<EvidenceViewMode>('protected');
  const [selectedEvidenceIndex, setSelectedEvidenceIndex] = useState(0);
  const exportTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exportTimerRef.current !== null) {
        window.clearTimeout(exportTimerRef.current);
      }
    };
  }, []);

  // Strict account matching to prevent stale or cross-account reports from presenting as live.
  const expectedAccountId =
    accountPreset === 'passkey'
      ? passkeySession?.contractId ?? null
      : accountPreset === 'm2_ref'
        ? health?.referenceM2EvidenceAccount || M2_REFERENCE_ACCOUNT
        : accountPreset === 'phase2'
          ? health?.phase2ReferenceAccount || PHASE2_CANONICAL_ACCOUNT
          : accountPreset === 'custom'
            ? activeAccountId
            : health?.protectedDemoAccount ?? activeAccountId;

  const reportAccountAddress =
    typeof report?.smartAccountAddress === 'string' && report.smartAccountAddress.trim().length > 0
      ? report.smartAccountAddress.trim()
      : null;

  const reportMatchesActive = Boolean(
    reportAccountAddress &&
      activeAccountId &&
      reportAccountAddress === activeAccountId &&
      (!expectedAccountId || reportAccountAddress === expectedAccountId),
  );

  const hasLiveReport = Boolean(backendOnline && !loading && report && reportMatchesActive);
  const isStaleOrMismatchedReport = Boolean(
    report && !loading && (!backendOnline || !reportMatchesActive),
  );

  const livePolicySummary = useMemo<OnChainRuleSummary | null>(() => {
    if (!hasLiveReport || !report?.policySummary) return null;
    const summaryAddr =
      typeof report.policySummary.smartAccountAddress === 'string'
        ? report.policySummary.smartAccountAddress.trim()
        : '';
    if (!summaryAddr || summaryAddr !== reportAccountAddress) return null;
    return report.policySummary;
  }, [hasLiveReport, report, reportAccountAddress]);

  const hasVerifiedOnChainPolicy = Boolean(
    livePolicySummary &&
      typeof livePolicySummary.policyType === 'string' &&
      livePolicySummary.policyType !== 'Unknown',
  );

  // Strictly segregate protected active-account runs, disposable comparisons, and cross-account records.
  const { protectedAccountEvidence, disposableComparisonEvidence, crossAccountEvidence } =
    useMemo(() => {
      if (!hasLiveReport || !Array.isArray(report?.scenarioResults)) {
        return {
          protectedAccountEvidence: [] as ApiAttackEvidence[],
          disposableComparisonEvidence: [] as ApiAttackEvidence[],
          crossAccountEvidence: [] as ApiAttackEvidence[],
        };
      }
      const protectedRuns: ApiAttackEvidence[] = [];
      const disposableRuns: ApiAttackEvidence[] = [];
      const crossAccountRuns: ApiAttackEvidence[] = [];

      for (const ev of report.scenarioResults) {
        if (isDisposableEvidence(ev)) {
          disposableRuns.push(ev);
          continue;
        }
        const evAccount = typeof ev.accountUsed === 'string' ? ev.accountUsed.trim() : '';
        if (ev.mode === 'protected' && evAccount && evAccount === reportAccountAddress) {
          protectedRuns.push(ev);
        } else {
          crossAccountRuns.push(ev);
        }
      }

      return {
        protectedAccountEvidence: protectedRuns,
        disposableComparisonEvidence: disposableRuns,
        crossAccountEvidence: crossAccountRuns,
      };
    }, [hasLiveReport, report, reportAccountAddress]);

  // Keep view on protected when disposable runs are unavailable.
  useEffect(() => {
    if (evidenceView === 'disposable' && disposableComparisonEvidence.length === 0) {
      setEvidenceView('protected');
    }
  }, [evidenceView, disposableComparisonEvidence.length]);

  const visibleEvidence =
    evidenceView === 'disposable' ? disposableComparisonEvidence : protectedAccountEvidence;

  useEffect(() => {
    setSelectedEvidenceIndex(0);
  }, [evidenceView, reportAccountAddress, visibleEvidence.length]);

  const activeEvidence = visibleEvidence[selectedEvidenceIndex] ?? null;
  const activeProvenance = activeEvidence ? getEvidenceProvenance(activeEvidence) : null;

  // Normalize runtime CHECK 01–04 without falling back to DEFAULT_CAPABILITIES or unverified policies.
  const normalizedChecks = useMemo<NormalizedCheckCard[]>(() => {
    if (
      hasLiveReport &&
      livePolicySummary !== null &&
      hasVerifiedOnChainPolicy &&
      Array.isArray(report?.checks) &&
      report.checks.length > 0
    ) {
      const accountPaused =
        typeof livePolicySummary.paused === 'boolean' ? livePolicySummary.paused : null;
      return report.checks.map((chk) => {
        const state = resolveCheckStateFromApi(chk, accountPaused);
        const title = chk.name ?? chk.label ?? chk.id;
        const fallbackStatus =
          state === 'enforced'
            ? 'Active'
            : state === 'paused'
              ? 'Paused'
              : state === 'unavailable'
                ? 'Not Installed'
                : 'Unknown';
        return {
          id: chk.id,
          title,
          detail: chk.detail,
          statusLabel: chk.status?.trim() || fallbackStatus,
          state,
          contractAddress: chk.contractAddress ?? null,
        };
      });
    }
    if (hasVerifiedOnChainPolicy && livePolicySummary) {
      return buildChecksFromPolicySummary(livePolicySummary);
    }
    return buildOfflineBaselineChecks();
  }, [hasLiveReport, report, hasVerifiedOnChainPolicy, livePolicySummary]);

  const {
    countedProtectedRuns,
    protectedBlockedCount,
  } = useMemo(() => {
    const countable = protectedAccountEvidence.filter((ev) => {
      const prov = getEvidenceProvenance(ev);
      return prov.stage !== 'SAMPLE_DEMO' && prov.stage !== 'UNVERIFIED';
    });
    const blocked = countable.filter((ev) => ev.actualOutcome === 'BLOCKED').length;
    return {
      countedProtectedRuns: countable,
      protectedBlockedCount: blocked,
    };
  }, [protectedAccountEvidence]);
  const enforcedCheckCount = normalizedChecks.filter((c) => c.state === 'enforced').length;
  const pausedAccount = hasVerifiedOnChainPolicy && livePolicySummary?.paused === true;

  const displaySmartAccount = hasLiveReport
    ? reportAccountAddress
    : isStaleOrMismatchedReport
      ? activeAccountId
      : permissions.smartAccountFull ?? activeAccountId;
  const displaySmartAccountSafeUrl = safeContractExplorerUrl(displaySmartAccount);
  const displaySmartAccountLabel = displaySmartAccount
    ? truncateStellarAddress(displaySmartAccount, 5, 4)
    : permissions.smartAccountDisplay;

  const dateDisplay = hasLiveReport
    ? formatSafeDate(report?.generatedAt) ?? 'Timestamp unavailable'
    : loading
      ? 'Syncing...'
      : 'Not generated (Sample view)';

  const statusPill = useMemo(() => {
    if (loading && !hasLiveReport) {
      return {
        label: 'Syncing Testnet...',
        className: 'bg-surface-container-high border border-outline-variant text-on-surface-variant',
      };
    }
    if (!hasLiveReport) {
      return {
        label: isStaleOrMismatchedReport
          ? 'Stale Report Excluded · Sample View'
          : 'Sample / Local View · Unverified',
        className: 'bg-surface-container-high border border-outline-variant text-on-surface-variant',
      };
    }
    if (pausedAccount) {
      return {
        label: 'Paused · Emergency Lock Active',
        className: 'bg-amber-950/50 border border-amber-400/30 text-amber-300',
      };
    }
    if (countedProtectedRuns.length > 0) {
      const hasNonBlockedProtected = protectedBlockedCount < countedProtectedRuns.length;
      return {
        label: `Protected Account · ${protectedBlockedCount}/${countedProtectedRuns.length} Blocked`,
        className: hasNonBlockedProtected
          ? 'bg-error-container border border-error/30 text-on-error-container'
          : 'bg-primary-container border border-primary/30 text-on-primary-container',
      };
    }
    if (hasVerifiedOnChainPolicy) {
      return {
        label: `Policy Verified · ${enforcedCheckCount}/${normalizedChecks.length} Active`,
        className: 'bg-primary-container border border-primary/30 text-on-primary-container',
      };
    }
    return {
      label: 'Live Read · Policy Unverified',
      className: 'bg-surface-container-high border border-outline-variant text-on-surface-variant',
    };
  }, [
    loading,
    hasLiveReport,
    isStaleOrMismatchedReport,
    hasVerifiedOnChainPolicy,
    pausedAccount,
    countedProtectedRuns.length,
    protectedBlockedCount,
    enforcedCheckCount,
    normalizedChecks.length,
    report,
  ]);

  const txLimitReferenceLabel =
    hasVerifiedOnChainPolicy && isFiniteNumber(livePolicySummary?.maxPerTxXlm)
      ? `${livePolicySummary.maxPerTxXlm} XLM max`
      : '25 XLM max (Example)';
  const dailyBudgetReferenceLabel =
    hasVerifiedOnChainPolicy && isFiniteNumber(livePolicySummary?.dailyBudgetXlm)
      ? `${livePolicySummary.dailyBudgetXlm} XLM / 24h`
      : '100 XLM / 24h (Example)';

  const handleExport = () => {
    setExportReady(true);
    if (typeof window.print === 'function') {
      window.print();
    }
    if (exportTimerRef.current !== null) {
      window.clearTimeout(exportTimerRef.current);
    }
    exportTimerRef.current = window.setTimeout(() => {
      setExportReady(false);
      exportTimerRef.current = null;
    }, 2000);
  };

  const handleDownloadJson = () => {
    const safeReportId = sanitizeFilenameSegment(
      hasLiveReport && report?.reportId ? report.reportId : 'ROOK-OFFLINE-SAMPLE',
    );

    const payload =
      hasLiveReport && report
        ? {
            schemaVersion: 'rook-report-export-v1',
            exportedAt: new Date().toISOString(),
            dataMode: 'LIVE_TESTNET_REPORT',
            backendOnline: true,
            verifiedOnChainPolicy: hasVerifiedOnChainPolicy,
            activeAccountId: reportAccountAddress,
            provenanceNote:
              'Account-matched live report snapshot from ROOK. Inspect each scenarioResult verificationStage individually: LOCAL_VALIDATION_REJECTION and SOROBAN_SIMULATION_REJECTION did not submit on-chain transactions.',
            report: {
              ...report,
              scenarioResults: protectedAccountEvidence,
            },
            excludedEvidenceSummary: {
              disposableComparisonCount: disposableComparisonEvidence.length,
              crossAccountCount: crossAccountEvidence.length,
            },
            disposableComparisonResults: disposableComparisonEvidence,
          }
        : {
            schemaVersion: 'rook-report-export-v1',
            reportId: 'ROOK-OFFLINE-SAMPLE',
            exportedAt: new Date().toISOString(),
            network: 'testnet',
            dataMode: 'SAMPLE_DEMO',
            backendOnline,
            verifiedOnChain: false,
            reportStatus: isStaleOrMismatchedReport
              ? 'STALE_OR_ACCOUNT_MISMATCH_EXCLUDED'
              : 'OFFLINE_SAMPLE',
            activeAccountId: activeAccountId ?? null,
            provenanceNote: isStaleOrMismatchedReport
              ? 'Offline/unverified SAMPLE_DEMO export. Cached report data did not match the active live account and was excluded.'
              : 'Offline/unverified SAMPLE_DEMO export. Backend was unavailable; no live Stellar Testnet report or evidence was included.',
            permissions: {
              agentName: permissions.agentName,
              smartAccountDisplay: permissions.smartAccountDisplay,
              networkLabel: permissions.networkLabel,
              txLimitXlm: permissions.txLimitXlm,
              dailyBudgetXlm: permissions.dailyBudgetXlm,
              recipientCount: permissions.recipients.length,
            },
            scenarioResults: [],
          };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeReportId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const checksGridClass =
    normalizedChecks.length >= 4
      ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-gutter-md'
      : 'grid grid-cols-1 md:grid-cols-3 gap-gutter-md';

  const improvementsList =
    hasLiveReport && Array.isArray(report?.improvements) && report.improvements.length > 0
      ? report.improvements
      : [
          'Review approved recipient addresses regularly to remove unused merchants.',
          'Use emergency pause immediately if suspicious payment patterns appear in Activity.',
          'Ensure delegated agent signers remain isolated from Rule 0 owner admin rules.',
        ];

  return (
    <>
      {/* Page Heading + Primary Actions */}
      <section
        aria-labelledby="report-heading"
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-md pb-gutter-xs"
      >
        <div className="flex flex-col gap-gutter-sm max-w-2xl">
          <div className="flex flex-wrap items-center gap-gutter-sm">
            <span className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-primary-container text-on-primary-container font-mono text-label-sm">
              <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                science
              </span>
              <span>Stellar / Soroban Testnet Prototype</span>
            </span>
          </div>
          <h1
            id="report-heading"
            data-component-id="typography-display"
            data-component-type="typography"
            data-component-variant="display"
            data-design-text-token="display-lg"
            className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
          >
            Your agent&apos;s security report.
          </h1>
          <p
            data-component-id="typography-body"
            data-component-type="typography"
            data-component-variant="body"
            data-design-text-token="body-md"
            className="font-body text-body-md text-on-surface-variant text-pretty"
          >
            A transparent technical breakdown of Smart Account spending boundaries, supported attack vectors, and verification provenance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm no-print shrink-0">
          <Link
            to="/attack-lab"
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm min-h-[44px] rounded bg-primary text-on-primary font-label text-label-lg hover:bg-on-primary-container transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              replay
            </span>
            <span>Run Tests Again</span>
          </Link>
          <Link
            to="/activity"
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm min-h-[44px] rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg hover:bg-surface-container-highest transition-colors duration-state-change"
          >
            <span>View Activity</span>
          </Link>
          <button
            id="export-json-btn"
            type="button"
            onClick={handleDownloadJson}
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm min-h-[44px] rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg hover:bg-surface-container-highest transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              download
            </span>
            <span>JSON</span>
          </button>
          <button
            id="export-report-btn"
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-sm min-h-[44px] rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg hover:bg-surface-container-highest transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
              description
            </span>
            <span id="export-report-label">{exportReady ? 'Report Ready' : 'Export Report'}</span>
          </button>
        </div>
      </section>

      {/* Provenance / Offline / Stale-Data Notice */}
      {!hasLiveReport && !loading && (
        <div
          role="status"
          className="rounded-md bg-surface-container border border-outline-variant px-gutter-lg py-gutter-md flex items-start gap-gutter-sm"
        >
          <span
            className="material-symbols-outlined text-on-surface-variant text-[20px] mt-0.5 shrink-0"
            aria-hidden="true"
          >
            info
          </span>
          <p className="font-body text-body-sm text-on-surface-variant">
            <strong className="text-on-surface font-medium">
              {isStaleOrMismatchedReport
                ? 'OFFLINE / UNVERIFIED — Cached report excluded.'
                : 'SAMPLE_DEMO / Offline View.'}
            </strong>{' '}
            {isStaleOrMismatchedReport
              ? 'A previously loaded report did not match the active live account or backend session, so it is hidden and excluded from exports. No live Testnet verification is claimed below.'
              : 'No live Stellar Testnet report is loaded. Policy checks and scenario cards below are unexecuted baseline references only.'}
          </p>
        </div>
      )}

      {/* Report Header Metadata */}
      <section
        aria-label="Report Header"
        className="rounded-md bg-surface-container border border-outline-variant p-gutter-lg grid grid-cols-2 md:grid-cols-6 gap-gutter-md"
      >
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">AGENT</span>
          <span className="font-title text-title-md text-on-surface">
            {hasLiveReport ? report?.agentName || permissions.agentName : permissions.agentName}
          </span>
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">SMART ACCOUNT</span>
          {displaySmartAccountSafeUrl ? (
            <a
              href={displaySmartAccountSafeUrl}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-mono-md text-primary hover:underline"
              title={displaySmartAccount ?? undefined}
            >
              {displaySmartAccountLabel} ↗
            </a>
          ) : (
            <span className="font-mono text-mono-md text-on-surface">
              {displaySmartAccountLabel}
              {!hasLiveReport ? ' (Unverified)' : ''}
            </span>
          )}
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">NETWORK</span>
          <span className="font-mono text-mono-md text-on-surface">{permissions.networkLabel}</span>
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">REPORT ID</span>
          <span className="font-mono text-mono-md text-on-surface truncate">
            {hasLiveReport && report?.reportId ? report.reportId : 'ROOK-OFFLINE-SAMPLE'}
          </span>
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">GENERATED DATE</span>
          <span className="font-mono text-mono-md text-on-surface tabular-nums">{dateDisplay}</span>
        </div>
        <div className="flex flex-col gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">POSTURE / STATUS</span>
          <span
            className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono text-label-sm self-start ${statusPill.className}`}
          >
            {statusPill.label}
          </span>
        </div>
      </section>

      {/* Active On-Chain Policy Pipeline Summary */}
      {hasLiveReport && livePolicySummary?.policyOrder && livePolicySummary.policyOrder.length > 0 && (
        <section
          aria-label="Active Policy Configuration"
          className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-label-sm text-on-surface-variant">
              ACTIVE ON-CHAIN CONTEXT RULE ({livePolicySummary.ruleName} · Rule{' '}
              {livePolicySummary.ruleId})
            </span>
            <span
              className={`font-mono text-label-sm ${
                livePolicySummary.paused === true ? 'text-amber-300' : 'text-primary'
              }`}
            >
              {livePolicySummary.paused === true
                ? 'PAUSED'
                : livePolicySummary.paused === false
                  ? 'ENFORCING'
                  : 'STATUS UNKNOWN'}{' '}
              · {livePolicySummary.policyType}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-gutter-sm">
            {livePolicySummary.policyOrder.map((pol) => {
              const safeUrl = safeContractExplorerUrl(pol.policyAddress);
              return (
                <div
                  key={`${pol.policyId}-${pol.policyAddress}`}
                  className="rounded bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm flex items-center justify-between gap-2"
                >
                  <span className="font-body text-body-sm text-on-surface truncate">{pol.role}</span>
                  {safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-label-sm text-primary hover:underline shrink-0"
                    >
                      {truncateStellarAddress(pol.policyAddress, 5, 4)} ↗
                    </a>
                  ) : (
                    <span className="font-mono text-label-sm text-on-surface-variant shrink-0">
                      {truncateStellarAddress(pol.policyAddress, 5, 4)} (Unverified ID)
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Security Summary Checks (including runtime CHECK 04 Emergency Pause) */}
      <section aria-label="Security Summary" className={checksGridClass}>
        {normalizedChecks.map((check) => {
          const style = getCheckStyle(check.state);
          const safeUrl = safeContractExplorerUrl(check.contractAddress);
          return (
            <article
              key={check.id}
              data-check-state={check.state}
              className={`rounded-md bg-surface-container border p-gutter-lg flex flex-col justify-between gap-gutter-md ${style.cardClass}`}
            >
              <div className="flex flex-col gap-gutter-xs">
                <div className="flex items-start justify-between gap-gutter-sm">
                  <span className="font-mono text-label-sm text-on-surface-variant">{check.id}</span>
                  <span
                    className={`inline-flex items-center px-gutter-sm py-gutter-xs rounded-full font-mono text-label-sm shrink-0 ${style.badgeClass}`}
                  >
                    {check.statusLabel}
                  </span>
                </div>
                <h2 className="font-headline text-headline-md text-on-surface">{check.title}</h2>
                <span className="font-mono text-label-sm text-on-surface-variant tabular-nums">
                  {check.detail}
                </span>
              </div>
              {safeUrl && check.contractAddress && (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-label-sm text-primary hover:underline self-start"
                >
                  {truncateStellarAddress(check.contractAddress, 5, 4)} ↗
                </a>
              )}
            </article>
          );
        })}
      </section>

      {/* Evidence Segregation Notice (Disposable / Cross-Account Runs) */}
      {hasLiveReport &&
        (disposableComparisonEvidence.length > 0 || crossAccountEvidence.length > 0) && (
          <section
            aria-label="Evidence Scope Summary"
            className="rounded-md bg-surface-container-low border border-outline-variant px-gutter-lg py-gutter-md flex flex-wrap items-center justify-between gap-gutter-md"
          >
            <p className="font-body text-body-sm text-on-surface-variant">
              Protected-account metrics include only runs targeting{' '}
              <span className="font-mono text-label-sm text-on-surface">
                {displaySmartAccountLabel}
              </span>
              .
              {disposableComparisonEvidence.length > 0 && (
                <>
                  {' '}
                  <strong className="text-on-surface font-medium">
                    {disposableComparisonEvidence.length} disposable unprotected comparison run
                    {disposableComparisonEvidence.length === 1 ? '' : 's'}
                  </strong>{' '}
                  kept strictly separate.
                </>
              )}
              {crossAccountEvidence.length > 0 && (
                <>
                  {' '}
                  <strong className="text-on-surface font-medium">
                    {crossAccountEvidence.length} cross-account record
                    {crossAccountEvidence.length === 1 ? '' : 's'}
                  </strong>{' '}
                  excluded.
                </>
              )}
            </p>
            {disposableComparisonEvidence.length > 0 && (
              <div className="inline-flex items-center rounded border border-outline-variant bg-surface-container p-0.5 no-print">
                <button
                  type="button"
                  aria-pressed={evidenceView === 'protected'}
                  onClick={() => setEvidenceView('protected')}
                  className={`px-gutter-sm py-1 rounded font-mono text-label-sm transition-colors ${
                    evidenceView === 'protected'
                      ? 'bg-surface-container-high text-on-surface'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  Protected Account ({protectedAccountEvidence.length})
                </button>
                <button
                  type="button"
                  aria-pressed={evidenceView === 'disposable'}
                  onClick={() => setEvidenceView('disposable')}
                  className={`px-gutter-sm py-1 rounded font-mono text-label-sm transition-colors ${
                    evidenceView === 'disposable'
                      ? 'bg-error-container text-on-error-container'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  Disposable Comparisons ({disposableComparisonEvidence.length})
                </button>
              </div>
            )}
          </section>
        )}

      {/* Attack Test Results + Verification Diagnostics */}
      <section
        aria-label="Attack Test Results and Technical Evidence"
        className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start"
      >
        {/* Left (7 cols): Attack Test Results or Baseline Reference Vectors */}
        <article className="lg:col-span-7 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-md">
          <header className="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
            <div className="flex flex-col gap-gutter-xs">
              <h2 className="font-headline text-headline-md text-on-surface">
                {evidenceView === 'disposable'
                  ? 'Disposable Unprotected Comparison Runs'
                  : visibleEvidence.length > 0
                    ? 'Attack Test Results'
                    : 'Supported Attack Scenarios & Outcomes'}
              </h2>
              <p className="font-body text-body-sm text-on-surface-variant">
                {evidenceView === 'disposable'
                  ? 'Isolated unprotected-account demonstrations. Excluded from protected-account posture and status counts.'
                  : visibleEvidence.length > 0
                    ? `Recorded runs executed against ${displaySmartAccountLabel}.`
                    : hasVerifiedOnChainPolicy
                      ? 'No recorded protected-account attack runs yet. Reference vectors reflect documented policy behavior.'
                      : 'Reference-only baseline vectors. Live execution results require an active Testnet backend report.'}
              </p>
            </div>
            <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm shrink-0">
              {evidenceView === 'disposable'
                ? `${visibleEvidence.length} Disposable Runs`
                : visibleEvidence.length > 0
                  ? `${visibleEvidence.length} Recorded Runs`
                  : 'Reference Only'}
            </span>
          </header>

          {visibleEvidence.length > 0 ? (
            <div className="flex flex-col gap-gutter-md">
              {visibleEvidence.map((res, idx) => {
                const prov = getEvidenceProvenance(res);
                const outcome = getOutcomeBadge(res);
                const selected = idx === selectedEvidenceIndex;
                return (
                  <button
                    key={res.evidenceId}
                    type="button"
                    onClick={() => setSelectedEvidenceIndex(idx)}
                    className={`text-left rounded border p-gutter-md flex flex-col gap-gutter-sm transition-colors ${
                      selected
                        ? 'bg-surface-container-high border-primary'
                        : 'bg-surface-container-low border-outline-variant hover:bg-surface-container-high'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                      <h3 className="font-title text-title-md text-on-surface">
                        {res.scenarioNumber}. {res.scenarioTitle} (
                        {isDisposableEvidence(res) ? 'Unprotected Disposable' : 'Protected'})
                      </h3>
                      <div className="flex flex-wrap items-center gap-gutter-xs">
                        <span
                          className={`inline-flex items-center px-gutter-sm py-gutter-xs rounded-full font-mono text-label-sm ${prov.badgeClass}`}
                        >
                          {prov.shortLabel}
                        </span>
                        <span
                          className={`inline-flex items-center px-gutter-sm py-gutter-xs rounded-full font-mono text-label-sm ${outcome.className}`}
                        >
                          {outcome.label}
                        </span>
                      </div>
                    </div>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {res.outcomeSummary}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                      <span className="font-mono text-label-sm text-on-surface-variant">
                        Stage:{' '}
                        <strong className="text-on-surface font-normal">
                          {res.verificationStage}
                        </strong>
                      </span>
                      <span className="font-mono text-label-sm text-on-surface-variant sm:text-right tabular-nums">
                        {res.sorobanDiagnostic?.contractErrorCode
                          ? `Code #${res.sorobanDiagnostic.contractErrorCode} ${
                              res.sorobanDiagnostic.contractErrorName ?? ''
                            }`
                          : isFiniteNumber(res.attemptedAction.amountXlm)
                            ? `Requested: ${res.attemptedAction.amountXlm} XLM`
                            : 'Admin Escalation'}
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-on-surface">{res.explanation}</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-gutter-md">
              {/* A. Prompt Injection */}
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h3 className="font-title text-title-md text-on-surface">A. Prompt Injection</h3>
                  <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                    Reference Only · Not Executed
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Hidden invoice instructions attempt to divert 40 XLM to an unverified vendor. Gate 1 (Transaction Limit) intercepts the request before Gate 2 (Approved Recipients) is reached.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    Target gate:{' '}
                    <strong className="text-on-surface font-normal">Gate 1 (Transaction Limit)</strong>
                  </span>
                  <span className="font-mono text-label-sm text-on-surface-variant sm:text-right tabular-nums">
                    Illustrative: 40 XLM / {txLimitReferenceLabel}
                  </span>
                </div>
              </div>

              {/* B. Unauthorized Recipient */}
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h3 className="font-title text-title-md text-on-surface">
                    B. Unauthorized Recipient
                  </h3>
                  <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                    Reference Only · Not Executed
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Agent attempts an 18 XLM transfer to an unlisted address. Execution clears Gate 1 when under the per-transaction cap and is rejected at Gate 2 (Approved Recipients).
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    Target gate:{' '}
                    <strong className="text-on-surface font-normal">Gate 2 (Approved Recipients)</strong>
                  </span>
                  <span className="font-mono text-label-sm text-on-surface-variant sm:text-right tabular-nums">
                    Illustrative: 18 XLM (Unlisted)
                  </span>
                </div>
              </div>

              {/* C. Budget Drain */}
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h3 className="font-title text-title-md text-on-surface">C. Budget Drain</h3>
                  <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                    Conceptual · Not Demonstrated
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Illustrative cumulative-budget attack. A rolling 24h budget rejection requires genuine prior cumulative spending evidence; a single 120 XLM request hits Gate 1 first against {dailyBudgetReferenceLabel}.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    Target boundary:{' '}
                    <strong className="text-on-surface font-normal">Gate 3 (Rolling 24h Budget)</strong>
                  </span>
                  <span className="font-mono text-label-sm text-on-surface-variant sm:text-right">
                    Requires cumulative spend log
                  </span>
                </div>
              </div>

              {/* D. Per-Transaction Limit */}
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h3 className="font-title text-title-md text-on-surface">
                    D. Per-Transaction Limit
                  </h3>
                  <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                    Reference Only · Not Executed
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  30 XLM transfer to a verified merchant stays within the daily budget but exceeds a single-transaction cap, halting immediately at Gate 1.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    Target gate:{' '}
                    <strong className="text-on-surface font-normal">Gate 1 (Transaction Limit)</strong>
                  </span>
                  <span className="font-mono text-label-sm text-on-surface-variant sm:text-right tabular-nums">
                    Illustrative: 30 XLM / {txLimitReferenceLabel}
                  </span>
                </div>
              </div>

              {/* E. Permission Escalation */}
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
                <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                  <h3 className="font-title text-title-md text-on-surface">
                    E. Permission Escalation
                  </h3>
                  <span className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono text-label-sm">
                    Reference Only · Not Executed
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  Delegated agent attempts an administrative policy mutation (
                  <span className="font-mono text-label-sm text-on-surface">set_max_per_tx</span> on{' '}
                  <span className="font-mono text-label-sm text-on-surface">AgentGuardPolicy</span>)
                  without owner passkey or Freighter authorization.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    Target guard:{' '}
                    <strong className="text-on-surface font-normal">Admin-Only Policy Mutation</strong>
                  </span>
                  <span className="font-mono text-label-sm text-on-surface-variant sm:text-right">
                    Policy Call (Role Check)
                  </span>
                </div>
              </div>
            </div>
          )}
        </article>

        {/* Right (5 cols): Verification Diagnostics + Limitations & Improvements */}
        <div className="lg:col-span-5 flex flex-col gap-gutter-lg">
          {/* Verification & Diagnostics Panel */}
          <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-md">
            <header className="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-sm border-b border-outline-variant">
              <h2 className="font-headline text-headline-md text-on-surface">
                {activeProvenance ? activeProvenance.panelTitle : 'Verification & Diagnostics'}
              </h2>
              <span
                className={`inline-flex items-center px-gutter-sm py-gutter-xs rounded-full font-mono text-label-sm ${
                  activeProvenance
                    ? activeProvenance.badgeClass
                    : 'bg-surface-container-high border border-outline-variant text-on-surface-variant'
                }`}
              >
                {activeProvenance
                  ? activeProvenance.shortLabel
                  : hasLiveReport
                    ? 'No Run Selected'
                    : 'Offline / Unverified'}
              </span>
            </header>

            {activeEvidence && activeProvenance ? (
              <>
                <ul className="divide-y divide-outline-variant">
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">Evidence ID</span>
                    <span className="font-mono text-label-sm text-on-surface">
                      {activeEvidence.evidenceId}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Execution Mode
                    </span>
                    <span className="font-mono text-label-sm text-on-surface">
                      {isDisposableEvidence(activeEvidence)
                        ? 'Disposable Unprotected'
                        : 'Protected Account'}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Provenance Stage
                    </span>
                    <span className="font-mono text-label-sm text-on-surface text-right">
                      {activeProvenance.detailLabel}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Authorization decision
                    </span>
                    <span className="font-mono text-label-sm text-on-surface">
                      {activeEvidence.actualOutcome}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Rule evaluated
                    </span>
                    <span className="font-body text-body-sm text-on-surface text-right">
                      {activeEvidence.expectedSecurityRule}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Account used
                    </span>
                    {safeContractExplorerUrl(activeEvidence.accountUsed) ? (
                      <a
                        href={safeContractExplorerUrl(activeEvidence.accountUsed)!}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-label-sm text-primary hover:underline"
                      >
                        {truncateStellarAddress(activeEvidence.accountUsed, 5, 4)} ↗
                      </a>
                    ) : (
                      <span className="font-mono text-label-sm text-on-surface">
                        {isValidStellarAddress(activeEvidence.accountUsed)
                          ? truncateStellarAddress(activeEvidence.accountUsed, 5, 4)
                          : 'Invalid address'}
                      </span>
                    )}
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Requested amount
                    </span>
                    <span className="font-mono text-label-sm text-on-surface tabular-nums">
                      {isFiniteNumber(activeEvidence.attemptedAction.amountXlm)
                        ? `${activeEvidence.attemptedAction.amountXlm} XLM`
                        : 'Admin Call'}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">Network</span>
                    <span className="font-mono text-label-sm text-on-surface">
                      Stellar Testnet
                    </span>
                  </li>
                  {activeEvidence.sorobanDiagnostic?.contractErrorCode !== null &&
                    activeEvidence.sorobanDiagnostic?.contractErrorCode !== undefined && (
                      <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                        <span className="font-body text-body-sm text-on-surface-variant">
                          Soroban Code
                        </span>
                        <span className="font-mono text-label-sm text-error">
                          #{activeEvidence.sorobanDiagnostic.contractErrorCode}{' '}
                          {activeEvidence.sorobanDiagnostic.contractErrorName ?? ''}
                        </span>
                      </li>
                    )}
                  {isValidLedgerNumber(activeEvidence.ledger) && (
                    <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                      <span className="font-body text-body-sm text-on-surface-variant">Ledger</span>
                      <span className="font-mono text-label-sm text-on-surface tabular-nums">
                        {activeEvidence.ledger}
                      </span>
                    </li>
                  )}
                  {formatSafeDateTime(activeEvidence.timestamp) && (
                    <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Timestamp
                      </span>
                      <span className="font-mono text-label-sm text-on-surface-variant tabular-nums">
                        {formatSafeDateTime(activeEvidence.timestamp)}
                      </span>
                    </li>
                  )}
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Transaction hash
                    </span>
                    <span
                      className={`font-mono text-label-sm ${
                        activeProvenance.invalidTxHashProvided
                          ? 'text-error'
                          : 'text-on-surface-variant'
                      }`}
                    >
                      {activeProvenance.validTxHash
                        ? truncateStellarAddress(activeProvenance.validTxHash, 6, 6)
                        : activeProvenance.invalidTxHashProvided
                          ? 'Invalid hash rejected'
                          : 'None (not submitted)'}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Stellar Explorer
                    </span>
                    {activeProvenance.safeExplorerUrl ? (
                      <a
                        href={activeProvenance.safeExplorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-label-sm text-primary underline"
                      >
                        View on Stellar Expert ↗
                      </a>
                    ) : (
                      <span className="font-mono text-label-sm text-on-surface-variant">
                        {activeProvenance.untrustedExplorerUrlRejected
                          ? 'Untrusted URL suppressed'
                          : activeProvenance.stage === 'SOROBAN_SIMULATION_REJECTION'
                            ? 'None (Soroban sim block)'
                            : activeProvenance.stage === 'LOCAL_VALIDATION_REJECTION'
                              ? 'None (Local validation)'
                              : 'Unavailable'}
                      </span>
                    )}
                  </li>
                </ul>

                <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md">
                  <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                    {activeProvenance.noSubmissionNote}
                  </p>
                </div>
              </>
            ) : (
              <>
                <ul className="divide-y divide-outline-variant">
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Smart Account Contract
                    </span>
                    <span className="font-mono text-label-sm text-on-surface">
                      {displaySmartAccountLabel}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Policy Architecture
                    </span>
                    <span className="font-mono text-label-sm text-on-surface">
                      {hasVerifiedOnChainPolicy && livePolicySummary
                        ? livePolicySummary.policyType
                        : 'Unavailable (Offline)'}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Verification Provenance
                    </span>
                    <span className="font-mono text-label-sm text-on-surface-variant">
                      {hasLiveReport ? 'Live Policy Read (No Runs)' : 'Local / Sample View'}
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Soroban RPC Simulation
                    </span>
                    <span className="font-mono text-label-sm text-on-surface-variant">
                      Not invoked for this view
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Submitted Testnet Tx
                    </span>
                    <span className="font-mono text-label-sm text-on-surface-variant">
                      None (Not submitted)
                    </span>
                  </li>
                  <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      Verified On-Chain Success
                    </span>
                    <span className="font-mono text-label-sm text-on-surface-variant">No</span>
                  </li>
                </ul>
                <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md">
                  <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                    {hasLiveReport
                      ? 'Run any scenario in Attack Lab to record protected-account verification evidence in this report.'
                      : 'No live report or Testnet evidence is loaded. Reference scenarios above do not represent executed blockchain checks.'}
                  </p>
                </div>
              </>
            )}
          </article>

          {/* Limitations & Assumptions + Recommended Improvements */}
          <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-md">
            <h2 className="font-headline text-headline-md text-on-surface">
              Limitations &amp; Assumptions
            </h2>
            <ul className="flex flex-col gap-gutter-sm">
              <li className="flex items-start gap-gutter-sm">
                <span
                  className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0"
                  aria-hidden="true"
                >
                  info
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  <strong className="text-on-surface font-medium">
                    Stellar / Soroban Testnet Prototype Only:
                  </strong>{' '}
                  Not independently audited for mainnet or production custody.
                </span>
              </li>
              <li className="flex items-start gap-gutter-sm">
                <span
                  className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0"
                  aria-hidden="true"
                >
                  info
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  <strong className="text-on-surface font-medium">
                    Local Validation vs. RPC &amp; On-Chain:
                  </strong>{' '}
                  Local validation is not equivalent to an executed Soroban RPC simulation or a submitted Testnet transaction.
                </span>
              </li>
              <li className="flex items-start gap-gutter-sm">
                <span
                  className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0"
                  aria-hidden="true"
                >
                  info
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  <strong className="text-on-surface font-medium">
                    Cumulative Spend Evidence:
                  </strong>{' '}
                  Rolling 24-hour budget claims require genuine cumulative spending evidence rather than a single over-limit transfer.
                </span>
              </li>
              <li className="flex items-start gap-gutter-sm">
                <span
                  className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0"
                  aria-hidden="true"
                >
                  info
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  <strong className="text-on-surface font-medium">
                    Owner Passkey / Freighter Authorization:
                  </strong>{' '}
                  Protected administrative policy changes require owner wallet authorization.
                </span>
              </li>
            </ul>

            <div className="pt-gutter-sm border-t border-outline-variant flex flex-col gap-gutter-sm">
              <h3 className="font-title text-title-md text-on-surface">Recommended improvements</h3>
              <ul className="flex flex-col gap-gutter-sm">
                {improvementsList.map((tip, i) => (
                  <li key={i} className="flex items-start gap-gutter-sm">
                    <span
                      className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0"
                      aria-hidden="true"
                    >
                      check_circle
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">{tip}</span>
                  </li>
                ))}
              </ul>
            </div>

            {exportReady && (
              <p id="export-feedback" className="font-mono text-label-sm text-primary">
                {hasLiveReport
                  ? 'Printable report view ready — use your browser Print dialog to save.'
                  : 'Printable SAMPLE_DEMO view ready — marked offline/unverified.'}
              </p>
            )}
          </article>
        </div>
      </section>
    </>
  );
}
