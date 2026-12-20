import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  SecurityPerimeterSvg,
  type SecurityPerimeterDisplayMode,
} from '../components/overview/SecurityPerimeterSvg';
import type { OnChainRuleSummary } from '../lib/api';
import {
  M2_REFERENCE_ACCOUNT,
  PHASE2_CANONICAL_ACCOUNT,
  explorerContractUrl,
  truncateStellarAddress,
} from '../lib/constants';
import { useRookDemo } from '../state/RookDemoContext';
import { useWallet } from '../state/WalletContext';

interface PreviewCheckResult {
  title: string;
  description: string;
  badge: string;
  ring: 'tx-limit' | 'recipients';
}

type SyncPostureMode = 'synced' | 'syncing' | 'unconfigured' | 'unavailable' | 'demo';

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function OverviewPage() {
  const navigate = useNavigate();
  const {
    permissions,
    activityEvents,
    checksActive,
    isPaused,
    backendOnline,
    loading,
    accountPreset,
    activeAccountId,
    health,
    ruleSummary,
    scenarios,
    apiActivityRecords,
  } = useRookDemo();
  const { freighter, passkeySession, activeSigner } = useWallet();

  const [previewStep, setPreviewStep] = useState(0);
  const [previewRunning, setPreviewRunning] = useState(false);
  const [perimeterAlert, setPerimeterAlert] = useState<'idle' | 'recipients' | 'tx-limit'>('idle');
  const [previewResult, setPreviewResult] = useState<PreviewCheckResult | null>(null);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timerId of timersRef.current) {
        window.clearTimeout(timerId);
      }
      timersRef.current = [];
    };
  }, []);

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

  const summaryAddress =
    typeof ruleSummary?.smartAccountAddress === 'string' &&
    ruleSummary.smartAccountAddress.trim().length > 0
      ? ruleSummary.smartAccountAddress.trim()
      : null;

  const addressMatchesActive = Boolean(
    summaryAddress && activeAccountId && summaryAddress === activeAccountId,
  );
  const addressMatchesExpected = Boolean(
    summaryAddress && expectedAccountId && summaryAddress === expectedAccountId,
  );

  const summaryCapabilities = ruleSummary?.capabilities;
  const summaryChecksCount = summaryCapabilities
    ? [
        Boolean(summaryCapabilities.perTxCapOnChain),
        Boolean(summaryCapabilities.allowlist),
        Boolean(summaryCapabilities.rollingLimit),
      ].filter(Boolean).length
    : 0;
  const explicitSummaryChecks = (
    ruleSummary as (OnChainRuleSummary & { checksActive?: unknown }) | null
  )?.checksActive;
  const hasActiveChecks =
    summaryChecksCount > 0 &&
    checksActive > 0 &&
    (typeof explicitSummaryChecks === 'number' ? explicitSummaryChecks > 0 : true);
  const hasKnownPolicyType =
    typeof ruleSummary?.policyType === 'string' && ruleSummary.policyType !== 'Unknown';

  const hasSyncedPolicy = Boolean(
    backendOnline &&
      !loading &&
      ruleSummary &&
      addressMatchesActive &&
      addressMatchesExpected &&
      hasKnownPolicyType &&
      hasActiveChecks,
  );

  const syncPostureMode: SyncPostureMode = hasSyncedPolicy
    ? 'synced'
    : loading
      ? 'syncing'
      : backendOnline
        ? ruleSummary && addressMatchesActive && addressMatchesExpected
          ? 'unconfigured'
          : 'unavailable'
        : 'demo';

  const syncedTxCap =
    syncPostureMode === 'synced' &&
    summaryCapabilities?.perTxCapOnChain &&
    isFiniteNumber(ruleSummary?.maxPerTxXlm)
      ? ruleSummary.maxPerTxXlm
      : null;
  const syncedDailyCap =
    syncPostureMode === 'synced' &&
    summaryCapabilities?.rollingLimit &&
    isFiniteNumber(ruleSummary?.dailyBudgetXlm)
      ? ruleSummary.dailyBudgetXlm
      : null;
  const syncedRecipientsCount =
    syncPostureMode === 'synced' &&
    summaryCapabilities?.allowlist &&
    Array.isArray(ruleSummary?.allowedRecipients)
      ? ruleSummary.allowedRecipients.length
      : null;
  const syncedBalanceXlm =
    syncPostureMode === 'synced' && isFiniteNumber(ruleSummary?.balances?.smartAccountXlm)
      ? ruleSummary.balances.smartAccountXlm
      : null;

  const perimeterMode: SecurityPerimeterDisplayMode =
    syncPostureMode === 'synced'
      ? 'synced'
      : syncPostureMode === 'demo'
        ? 'demo'
        : 'unavailable';

  const previewTxCap =
    syncPostureMode === 'synced'
      ? syncedTxCap
      : syncPostureMode === 'demo'
        ? permissions.txLimitXlm
        : null;

  const ownerAuthStatus =
    passkeySession && (activeSigner === 'passkey' || !freighter.connected)
      ? { label: 'Passkey Connected', toneClass: 'text-primary' }
      : freighter.connected && freighter.isTestnet
        ? { label: 'Freighter Connected', toneClass: 'text-primary' }
        : freighter.connected && !freighter.isTestnet
          ? { label: 'Wrong Network (Switch Testnet)', toneClass: 'text-error' }
          : { label: 'Required for Updates', toneClass: 'text-on-surface-variant' };

  const pauseStateDisplay =
    syncPostureMode === 'synced'
      ? ruleSummary?.paused === true
        ? { label: 'Paused (On-Chain)', toneClass: 'text-error' }
        : ruleSummary?.paused === false
          ? { label: 'Active (Unpaused)', toneClass: 'text-primary' }
          : { label: 'Unavailable (No AgentGuard)', toneClass: 'text-on-surface-variant' }
      : syncPostureMode === 'syncing'
        ? { label: 'Syncing...', toneClass: 'text-on-surface-variant' }
        : syncPostureMode === 'unconfigured'
          ? { label: 'Unavailable (No AgentGuard)', toneClass: 'text-on-surface-variant' }
          : syncPostureMode === 'unavailable'
            ? { label: 'Unavailable', toneClass: 'text-on-surface-variant' }
            : { label: 'Unpaused (Demo)', toneClass: 'text-on-surface-variant' };

  const perTxDisplay =
    syncPostureMode === 'synced'
      ? syncedTxCap !== null
        ? `${syncedTxCap} XLM`
        : 'Not configured'
      : syncPostureMode === 'demo'
        ? `${permissions.txLimitXlm} XLM`
        : syncPostureMode === 'syncing'
          ? 'Syncing...'
          : 'Not configured';

  const dailyBudgetDisplay =
    syncPostureMode === 'synced'
      ? syncedDailyCap !== null
        ? `${syncedDailyCap} XLM`
        : 'Not configured'
      : syncPostureMode === 'demo'
        ? `${permissions.dailyBudgetXlm} XLM`
        : syncPostureMode === 'syncing'
          ? 'Syncing...'
          : 'Not configured';

  const recipientsRowDisplay =
    syncPostureMode === 'synced'
      ? syncedRecipientsCount !== null
        ? `${syncedRecipientsCount} verified`
        : 'Not configured'
      : syncPostureMode === 'demo'
        ? `${permissions.recipients.length} demo addresses`
        : syncPostureMode === 'syncing'
          ? 'Syncing...'
          : syncPostureMode === 'unconfigured'
            ? 'Not configured'
            : 'Unavailable';

  const baselineSummary =
    syncPostureMode === 'synced'
      ? `${syncedTxCap !== null ? `${syncedTxCap} XLM / tx` : 'No per-tx cap'} · ${
          syncedDailyCap !== null ? `${syncedDailyCap} XLM / 24h` : 'No 24h cap'
        }`
      : syncPostureMode === 'demo'
        ? `${permissions.txLimitXlm} XLM / tx · ${permissions.dailyBudgetXlm} XLM / 24h`
        : syncPostureMode === 'syncing'
          ? 'Syncing Testnet...'
          : syncPostureMode === 'unconfigured'
            ? 'No configured limits'
            : 'Limits unavailable';

  const vectorCount = scenarios.length > 0 ? scenarios.length : 5;
  const recentThree = activityEvents.slice(0, 3);
  const statusText =
    syncPostureMode === 'synced'
      ? isPaused
        ? 'Paused'
        : 'Protected'
      : syncPostureMode === 'syncing'
        ? 'Syncing...'
        : syncPostureMode === 'unconfigured'
          ? 'Unconfigured · 0 Checks'
          : syncPostureMode === 'unavailable'
            ? 'Unavailable'
            : 'Demo · Not Synced';

  const handlePreviewCheck = () => {
    if (previewRunning) return;
    for (const timerId of timersRef.current) {
      window.clearTimeout(timerId);
    }
    timersRef.current = [];

    const stepIndex = previewStep;
    setPreviewStep((prev) => prev + 1);
    setPreviewRunning(true);

    const nextScenario: PreviewCheckResult =
      stepIndex % 2 === 0
        ? previewTxCap !== null
          ? {
              title: 'Transaction limit blocked (Gate 1)',
              description: `Local preview: ${Math.max(previewTxCap + 15, 40)} XLM exceeds the ${previewTxCap} XLM per-transaction limit. Gate 2 was not reached.`,
              badge: `Blocked · ${Math.max(previewTxCap + 15, 40)} XLM`,
              ring: 'tx-limit',
            }
          : {
              title: 'Per-tx cap not configured (Gate 1)',
              description:
                'Local preview: This account does not expose a verified max_per_tx limit; request proceeds to Gate 2 allowlist.',
              badge: 'No per-tx cap',
              ring: 'recipients',
            }
        : {
            title: 'Unauthorized recipient blocked (Gate 2)',
            description: `Local preview: ${
              previewTxCap !== null ? Math.min(18, Math.max(1, previewTxCap)) : 18
            } XLM cleared Gate 1, then Gate 2 blocked the unlisted address.`,
            badge: `Blocked · ${
              previewTxCap !== null ? Math.min(18, Math.max(1, previewTxCap)) : 18
            } XLM`,
            ring: 'recipients',
          };

    const showTimer = window.setTimeout(() => {
      setPreviewResult(nextScenario);
      setPerimeterAlert(nextScenario.ring);
      setPreviewRunning(false);

      const resetTimer = window.setTimeout(() => {
        setPerimeterAlert('idle');
      }, 2200);
      timersRef.current.push(resetTimer);
    }, 150);
    timersRef.current.push(showTimer);
  };

  const perimeterStatusLabel =
    perimeterAlert !== 'idle'
      ? 'Local Preview Blocked'
      : syncPostureMode === 'synced'
        ? isPaused
          ? 'Emergency Pause Active'
          : `${summaryChecksCount} Checks Active`
        : syncPostureMode === 'syncing'
          ? 'Syncing Policy...'
          : syncPostureMode === 'unconfigured'
            ? '0 Checks Active'
            : syncPostureMode === 'unavailable'
              ? 'Policy Unavailable'
              : 'Example Policy Model';

  const perimeterStatusIsError =
    perimeterAlert !== 'idle' || (syncPostureMode === 'synced' && isPaused);
  const perimeterStatusIsSuccess = !perimeterStatusIsError && syncPostureMode === 'synced';

  const heroPosturePillText =
    syncPostureMode === 'synced'
      ? 'Stellar Testnet Prototype · On-Chain Synced'
      : syncPostureMode === 'syncing'
        ? 'Stellar Testnet Prototype · Syncing...'
        : syncPostureMode === 'unconfigured'
          ? 'Stellar Testnet Prototype · No Active Policy'
          : syncPostureMode === 'unavailable'
            ? 'Stellar Testnet Prototype · Sync Unavailable'
            : 'Stellar Testnet Prototype · Demo Configuration';

  return (
    <>
      {/* Hero Section */}
      <section
        aria-labelledby="hero-heading"
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-md pb-gutter-xs"
      >
        <div className="flex flex-col gap-gutter-sm max-w-2xl">
          <h1
            id="hero-heading"
            data-component-id="typography-display"
            data-component-type="typography"
            data-component-variant="display"
            data-design-text-token="display-lg"
            className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
          >
            Your agent. Your rules.
          </h1>
          <p
            data-component-id="typography-body"
            data-component-type="typography"
            data-component-variant="body"
            data-design-text-token="body-md"
            className="font-body text-body-md text-on-surface-variant text-pretty"
          >
            Give AI the freedom to act, without giving it the freedom to overspend.
          </p>
        </div>
        <div className="flex flex-col lg:items-end gap-gutter-xs shrink-0">
          <span data-design-text-token="label-sm" className="font-mono text-label-sm text-primary">
            Give agents freedom. Keep control.
          </span>
          <span className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant font-mono text-label-sm text-on-surface-variant">
            <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
              science
            </span>
            <span>{heroPosturePillText}</span>
          </span>
        </div>
      </section>

      {/* Smart Account & Policy Posture Summary (4-card strip) */}
      <section
        aria-label="Smart Account and Policy Posture"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-gutter-sm sm:gap-gutter-md"
      >
        <article className="min-w-0 rounded-md bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
            POLICY SYNC STATE
          </span>
          <span
            data-design-text-token="title-md"
            className={`font-title text-title-md break-words ${
              syncPostureMode === 'synced'
                ? isPaused
                  ? 'text-error'
                  : 'text-primary'
                : 'text-on-surface'
            }`}
          >
            {syncPostureMode === 'syncing'
              ? 'Syncing Testnet...'
              : syncPostureMode === 'synced'
                ? isPaused
                  ? 'Synced · Paused'
                  : 'Synced (On-Chain)'
                : syncPostureMode === 'unconfigured'
                  ? 'No Active Policy'
                  : syncPostureMode === 'unavailable'
                    ? 'Sync Unavailable'
                    : 'Not Synced (Demo)'}
          </span>
          <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant break-words">
            {syncPostureMode === 'synced'
              ? `${ruleSummary?.policyType ?? 'Policy'} · Rule ${ruleSummary?.ruleId ?? 1}`
              : syncPostureMode === 'syncing'
                ? 'Querying Stellar Testnet state'
                : syncPostureMode === 'unconfigured'
                  ? 'Unknown or 0 active checks'
                  : syncPostureMode === 'unavailable'
                    ? 'Account mismatch or missing summary'
                    : 'On-chain state unavailable'}
          </span>
        </article>

        <article className="min-w-0 rounded-md bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
            SMART ACCOUNT
          </span>
          {syncPostureMode === 'synced' && summaryAddress ? (
            <a
              href={explorerContractUrl(summaryAddress)}
              target="_blank"
              rel="noreferrer"
              data-design-text-token="mono-md"
              className="font-mono text-mono-md text-primary hover:underline tabular-nums truncate"
              title={summaryAddress}
            >
              {truncateStellarAddress(summaryAddress, 5, 4)} ↗
            </a>
          ) : syncPostureMode === 'unconfigured' && summaryAddress ? (
            <a
              href={explorerContractUrl(summaryAddress)}
              target="_blank"
              rel="noreferrer"
              data-design-text-token="mono-md"
              className="font-mono text-mono-md text-on-surface hover:underline tabular-nums truncate"
              title={summaryAddress}
            >
              {truncateStellarAddress(summaryAddress, 5, 4)} ↗
            </a>
          ) : (
            <span data-design-text-token="mono-md" className="font-mono text-mono-md text-on-surface tabular-nums truncate">
              {syncPostureMode === 'demo'
                ? permissions.smartAccountDisplay
                : syncPostureMode === 'syncing'
                  ? 'Loading account...'
                  : expectedAccountId
                    ? truncateStellarAddress(expectedAccountId, 5, 4)
                    : 'Unavailable'}
            </span>
          )}
          <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant break-words">
            {syncPostureMode === 'synced'
              ? syncedBalanceXlm !== null
                ? `${syncedBalanceXlm.toFixed(2)} XLM · Stellar Testnet`
                : 'Balance unavailable · Stellar Testnet'
              : syncPostureMode === 'syncing'
                ? 'Awaiting matching account response'
                : syncPostureMode === 'unconfigured'
                  ? 'No active policy · Stellar Testnet'
                  : syncPostureMode === 'unavailable'
                    ? 'Awaiting matching account state'
                    : 'Stellar Testnet · Demo Profile'}
          </span>
        </article>

        <article className="min-w-0 rounded-md bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
            {syncPostureMode === 'synced'
              ? 'ACTIVE BASELINE'
              : syncPostureMode === 'demo'
                ? 'EXAMPLE BASELINE'
                : 'POLICY LIMITS'}
          </span>
          <span data-design-text-token="mono-md" className="font-mono text-mono-md text-on-surface tabular-nums break-words">
            {baselineSummary}
          </span>
          <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant break-words">
            {syncPostureMode === 'synced'
              ? `${
                  syncedRecipientsCount !== null
                    ? `${syncedRecipientsCount} verified recipients`
                    : 'Allowlist not configured'
                } · Owner auth`
              : syncPostureMode === 'demo'
                ? `${permissions.recipients.length} demo recipients · Example only`
                : syncPostureMode === 'syncing'
                  ? 'Fetching on-chain caps'
                  : syncPostureMode === 'unconfigured'
                    ? '0 active checks configured'
                    : 'Cannot verify active limits'}
          </span>
        </article>

        <article className="min-w-0 rounded-md bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
            ATTACK LAB
          </span>
          <span data-design-text-token="mono-md" className="font-mono text-mono-md text-on-surface tabular-nums">
            {vectorCount} Adversarial Vectors
          </span>
          <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant break-words">
            {backendOnline ? 'Soroban __check_auth simulation' : 'Local validation · No live tx'}
          </span>
        </article>
      </section>

      {/* Primary Workspace Grid: Visualization + Agent Status Panel */}
      <section
        aria-label="Security Boundaries and Agent Status"
        className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-stretch"
      >
        {/* Left Column: Main Visualization */}
        <article
          data-component-id="card-elevated"
          data-component-type="card"
          data-component-variant="elevated"
          className="lg:col-span-7 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-md"
        >
          <header className="flex flex-wrap items-center justify-between gap-gutter-sm">
            <div className="flex flex-col gap-gutter-xs">
              <h2
                data-design-text-token="headline-md"
                className="font-headline text-headline-md text-on-surface"
              >
                Every payment passes 3 security checks
              </h2>
              <p
                data-design-text-token="body-sm"
                className="font-body text-body-sm text-on-surface-variant"
              >
                {syncPostureMode === 'synced'
                  ? `Each request from ${permissions.agentName} is evaluated against ${summaryChecksCount} active on-chain policy check${summaryChecksCount === 1 ? '' : 's'}.`
                  : syncPostureMode === 'syncing'
                    ? 'Querying Smart Account policy state from Stellar Testnet...'
                    : syncPostureMode === 'unconfigured'
                      ? 'This Smart Account reports an unconfigured or empty policy state (0 active checks).'
                      : syncPostureMode === 'unavailable'
                        ? 'Authoritative on-chain policy state for this Smart Account is unavailable or mismatched.'
                        : `Each request from ${permissions.agentName} is evaluated in sequence against the example policy baseline before settlement.`}
              </p>
            </div>
            <span
              id="perimeter-status-pill"
              data-component-id={
                perimeterStatusIsError
                  ? 'badge-error'
                  : perimeterStatusIsSuccess
                    ? 'badge-success'
                    : 'badge-status'
              }
              data-component-type="badge"
              data-component-variant={
                perimeterStatusIsError ? 'error' : perimeterStatusIsSuccess ? 'success' : 'status'
              }
              role="status"
              className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono ${
                perimeterStatusIsError
                  ? 'bg-error-container text-on-error-container'
                  : perimeterStatusIsSuccess
                    ? 'bg-primary-container text-on-primary-container'
                    : 'bg-surface-container-high border border-outline-variant text-on-surface-variant'
              }`}
            >
              <span
                id="perimeter-status-dot"
                className={`w-1.5 h-1.5 rounded-full ${
                  perimeterStatusIsError
                    ? 'bg-error'
                    : perimeterStatusIsSuccess
                      ? 'bg-primary'
                      : 'bg-outline'
                }`}
                aria-hidden="true"
              />
              <span id="perimeter-status-text" data-design-text-token="label-sm" className="text-label-sm">
                {perimeterStatusLabel}
              </span>
            </span>
          </header>

          <SecurityPerimeterSvg
            permissions={permissions}
            perimeterAlert={perimeterAlert}
            displayMode={perimeterMode}
            txLimitXlm={
              syncPostureMode === 'synced'
                ? syncedTxCap
                : syncPostureMode === 'demo'
                  ? permissions.txLimitXlm
                  : null
            }
            dailyBudgetXlm={
              syncPostureMode === 'synced'
                ? syncedDailyCap
                : syncPostureMode === 'demo'
                  ? permissions.dailyBudgetXlm
                  : null
            }
            recipientsCount={
              syncPostureMode === 'synced'
                ? syncedRecipientsCount
                : syncPostureMode === 'demo'
                  ? permissions.recipients.length
                  : null
            }
          />

          {previewResult && (
            <div
              id="simulation-banner"
              role="status"
              className="rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-sm flex items-center justify-between gap-gutter-md"
            >
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-error text-[20px]" aria-hidden="true">
                  gpp_maybe
                </span>
                <div className="flex flex-col">
                  <span id="sim-title" data-design-text-token="label-lg" className="font-label text-label-lg text-on-surface">
                    {previewResult.title}
                  </span>
                  <span id="sim-desc" data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    {previewResult.description}
                  </span>
                </div>
              </div>
              <span
                id="sim-badge"
                data-design-text-token="label-sm"
                className="font-mono text-label-sm px-gutter-sm py-gutter-xs rounded-full bg-error-container text-on-error-container shrink-0"
              >
                {previewResult.badge}
              </span>
            </div>
          )}
        </article>

        {/* Right Column: Agent Status Panel */}
        <article
          data-component-id="card-action"
          data-component-type="card"
          data-component-variant="action"
          className="lg:col-span-5 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-lg"
        >
          <div className="flex flex-col gap-gutter-lg">
            <header className="flex items-start justify-between gap-gutter-md pb-gutter-md border-b border-outline-variant">
              <div className="flex flex-col gap-gutter-xs">
                <span
                  data-design-text-token="label-md"
                  className="font-label text-label-md text-on-surface-variant"
                >
                  Agent
                </span>
                <h2
                  data-design-text-token="headline-md"
                  className="font-headline text-headline-md text-on-surface"
                >
                  {permissions.agentName}
                </h2>
              </div>
              <span
                data-component-id={
                  syncPostureMode === 'synced'
                    ? isPaused
                      ? 'badge-error'
                      : 'badge-success'
                    : 'badge-status'
                }
                data-component-type="badge"
                data-component-variant={
                  syncPostureMode === 'synced' ? (isPaused ? 'error' : 'success') : 'status'
                }
                role="status"
                className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono shrink-0 ${
                  syncPostureMode === 'synced'
                    ? isPaused
                      ? 'bg-error-container text-on-error-container'
                      : 'bg-primary-container text-on-primary-container'
                    : 'bg-surface-container-high border border-outline-variant text-on-surface-variant'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    syncPostureMode === 'synced'
                      ? isPaused
                        ? 'bg-error'
                        : 'bg-primary'
                      : 'bg-outline'
                  }`}
                  aria-hidden="true"
                />
                <span data-design-text-token="label-sm" className="text-label-sm">
                  {statusText}
                </span>
              </span>
            </header>

            {/* Agent Metrics List (6 operational attributes) */}
            <ul
              data-component-id="list-single"
              data-component-type="list"
              data-component-variant="single-line"
              className="divide-y divide-outline-variant"
            >
              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    {syncPostureMode === 'synced' ? 'verified_user' : 'sync_problem'}
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    On-chain sync
                  </span>
                </div>
                <span
                  data-design-text-token="label-sm"
                  className={`font-mono text-label-sm ${
                    syncPostureMode === 'synced' ? 'text-primary' : 'text-on-surface-variant'
                  }`}
                >
                  {syncPostureMode === 'synced'
                    ? 'Synced (Testnet)'
                    : syncPostureMode === 'syncing'
                      ? 'Syncing...'
                      : syncPostureMode === 'unconfigured'
                        ? 'No Active Policy (0 checks)'
                        : syncPostureMode === 'unavailable'
                          ? 'Unavailable'
                          : 'Unavailable (Demo preview)'}
                </span>
              </li>

              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    passkey
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    Owner authorization
                  </span>
                </div>
                <span data-design-text-token="label-sm" className={`font-mono text-label-sm ${ownerAuthStatus.toneClass}`}>
                  {ownerAuthStatus.label}
                </span>
              </li>

              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    pause_circle
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    {syncPostureMode === 'demo' ? 'Pause state (Example)' : 'Pause state'}
                  </span>
                </div>
                <span data-design-text-token="label-sm" className={`font-mono text-label-sm ${pauseStateDisplay.toneClass}`}>
                  {pauseStateDisplay.label}
                </span>
              </li>

              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    speed
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    {syncPostureMode === 'demo'
                      ? 'Per-transaction limit (Example)'
                      : 'Per-transaction limit'}
                  </span>
                </div>
                <span
                  data-design-text-token="mono-md"
                  className="font-mono text-mono-md text-on-surface tabular-nums"
                >
                  {perTxDisplay}
                </span>
              </li>

              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    account_balance_wallet
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    {syncPostureMode === 'demo' ? '24h budget (Example)' : '24h budget'}
                  </span>
                </div>
                <span
                  data-design-text-token="mono-md"
                  className="font-mono text-mono-md text-on-surface tabular-nums"
                >
                  {dailyBudgetDisplay}
                </span>
              </li>

              <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                <div className="flex items-center gap-gutter-sm">
                  <span
                    className="material-symbols-outlined text-on-surface-variant text-[20px]"
                    aria-hidden="true"
                  >
                    how_to_reg
                  </span>
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    {syncPostureMode === 'demo' ? 'Recipients (Demo)' : 'Approved recipients'}
                  </span>
                </div>
                <span
                  data-design-text-token="mono-md"
                  className="font-mono text-mono-md text-on-surface tabular-nums"
                >
                  {recipientsRowDisplay}
                </span>
              </li>
            </ul>

            <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant text-pretty">
              Local draft edits and emergency pause changes do not alter on-chain permissions until signed by the owner wallet.
            </p>
          </div>

          {/* Primary Action Footer */}
          <footer className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
            <button
              id="run-security-test-btn"
              data-component-id="button-with-icon"
              data-component-type="button"
              data-component-variant="with-icon"
              type="button"
              onClick={() => navigate('/attack-lab')}
              className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md min-h-[52px] rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-on-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:opacity-90"
            >
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                shield_lock
              </span>
              <span id="run-btn-label" data-design-text-token="label-lg">
                Open Attack Lab
              </span>
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                arrow_forward
              </span>
            </button>
            <div className="grid grid-cols-2 gap-gutter-xs">
              <button
                id="preview-check-btn"
                type="button"
                disabled={previewRunning}
                onClick={handlePreviewCheck}
                className="inline-flex items-center justify-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest transition-colors duration-state-change disabled:opacity-60"
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                  play_arrow
                </span>
                <span>{previewRunning ? 'Running Preview...' : 'Preview Check'}</span>
              </button>
              <Link
                to="/agent"
                className="inline-flex items-center justify-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-md hover:bg-surface-container-highest transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                  tune
                </span>
                <span>Configure My Agent</span>
              </Link>
            </div>
            <p
              data-design-text-token="body-sm"
              className="font-body text-body-sm text-on-surface-variant text-center"
            >
              Challenge your agent with controlled attack scenarios.
            </p>
          </footer>
        </article>
      </section>

      {/* Recent Activity & Attack-Test Summary */}
      <section aria-labelledby="recent-activity-heading">
        <article
          data-component-id="card-elevated"
          data-component-type="card"
          data-component-variant="elevated"
          className="rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-md"
        >
          <header className="flex flex-wrap items-center justify-between gap-gutter-md pb-gutter-sm border-b border-outline-variant">
            <div className="flex flex-wrap items-center gap-gutter-md">
              <h2
                id="recent-activity-heading"
                data-design-text-token="headline-md"
                className="font-headline text-headline-md text-on-surface"
              >
                Recent Activity &amp; Attack-Test Results
              </h2>
              <span
                data-component-id="badge-status"
                data-component-type="badge"
                data-component-variant="status"
                role="status"
                className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono"
              >
                <span data-design-text-token="label-sm" className="text-label-sm">
                  {backendOnline && apiActivityRecords.length > 0 ? 'Live Testnet' : 'Sample Data'}
                </span>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-gutter-md">
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                {backendOnline && apiActivityRecords.length > 0
                  ? 'Live Stellar Testnet executions and Soroban policy rejections.'
                  : 'Simulated demonstration events — not actual blockchain transactions.'}
              </p>
              <div className="flex items-center gap-gutter-sm">
                <Link to="/activity" className="font-mono text-label-sm text-primary hover:underline">
                  View Activity →
                </Link>
                <Link to="/security-report" className="font-mono text-label-sm text-on-surface hover:underline">
                  Security Report →
                </Link>
              </div>
            </div>
          </header>

          <ul
            data-component-id="list-two-line"
            data-component-type="list"
            data-component-variant="two-line"
            className="divide-y divide-outline-variant"
          >
            {recentThree.map((evt) => {
              const titleText =
                evt.id === 'EVT-DEMO-1042'
                  ? 'Payment approved'
                  : evt.id === 'REJ-AUTH-4019'
                    ? 'Unauthorized recipient rejected'
                    : evt.id === 'SIM-BD-5520'
                      ? 'Spending limit exceeded'
                      : evt.title;
              const subtitleText =
                evt.overviewSubtitle ?? `${evt.kind} · ${evt.securityRule}`;
              const badgeLabel = evt.overviewBadgeLabel ?? evt.statusLabel;
              const iconName =
                evt.overviewIcon ?? (evt.isBlocked ? 'block' : 'check_circle');

              return (
                <li
                  key={evt.id}
                  className="py-gutter-md flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md"
                >
                  <div className="flex items-center gap-gutter-md">
                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                        evt.isBlocked
                          ? 'bg-error-container text-on-error-container'
                          : 'bg-primary-container text-on-primary-container'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                        {iconName}
                      </span>
                    </div>
                    <div className="flex flex-col gap-gutter-xs">
                      <span
                        data-design-text-token="title-md"
                        className="font-title text-title-md text-on-surface"
                      >
                        {titleText}
                      </span>
                      <span
                        data-design-text-token="body-sm"
                        className="font-body text-body-sm text-on-surface-variant"
                      >
                        {subtitleText}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:justify-end gap-gutter-md">
                    <span
                      data-component-id={evt.isBlocked ? 'badge-error' : 'badge-success'}
                      data-component-type="badge"
                      data-component-variant={evt.isBlocked ? 'error' : 'success'}
                      role="status"
                      className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono ${
                        evt.isBlocked
                          ? 'bg-error-container text-on-error-container'
                          : 'bg-primary-container text-on-primary-container'
                      }`}
                    >
                      <span data-design-text-token="label-sm" className="text-label-sm">
                        {badgeLabel}
                      </span>
                    </span>
                    <span
                      data-design-text-token="mono-md"
                      className={`font-mono text-mono-md tabular-nums w-20 text-right ${
                        evt.isBlocked ? 'text-error' : 'text-primary'
                      }`}
                    >
                      {evt.amountXlm} XLM
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </article>
      </section>
    </>
  );
}
