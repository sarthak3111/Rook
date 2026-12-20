import { useEffect, useMemo, useState } from 'react';
import { EditPermissionsModal } from '../components/agent/EditPermissionsModal';
import type { OnChainRuleSummary } from '../lib/api';
import {
  M2_REFERENCE_ACCOUNT,
  PHASE2_CANONICAL_ACCOUNT,
  explorerContractUrl,
  explorerTxUrl,
  truncateStellarAddress,
} from '../lib/constants';
import {
  useRookDemo,
  type AccountPreset,
  type AdminOperationFeedback,
} from '../state/RookDemoContext';
import { useWallet } from '../state/WalletContext';
import type { RecipientEntry } from '../types/rook';

const TX_PRESETS = [10, 25, 50] as const;
const BUDGET_PRESETS = [50, 100, 250] as const;
const VALID_TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidStellarTxHash(hash?: string | null): hash is string {
  return typeof hash === 'string' && VALID_TX_HASH_REGEX.test(hash.trim());
}

export function MyAgentPage() {
  const {
    permissions,
    backendOnline,
    loading,
    syncError,
    accountPreset,
    activeAccountId,
    health,
    ruleSummary,
    capabilities,
    isPaused,
    selectAccountPreset,
    refreshAll,
    updatePermissions,
    executeOwnerAdminAction,
  } = useRookDemo();

  const { passkeySession, freighter, openWalletModal } = useWallet();

  // Derive strict account-matched, non-synthetic on-chain provenance.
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
  const summaryAccountMatches = Boolean(
    summaryAddress && addressMatchesActive && (!expectedAccountId || addressMatchesExpected),
  );

  const summaryCapabilities = summaryAccountMatches ? ruleSummary?.capabilities ?? null : null;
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
    (typeof explicitSummaryChecks === 'number' ? explicitSummaryChecks > 0 : true);
  const hasKnownPolicyType =
    typeof ruleSummary?.policyType === 'string' && ruleSummary.policyType !== 'Unknown';

  const hasVerifiedOnChainPolicy = Boolean(
    backendOnline && !loading && ruleSummary && summaryAccountMatches && hasKnownPolicyType && hasActiveChecks,
  );

  const syncedTxLimitXlm =
    hasVerifiedOnChainPolicy && isFiniteNumber(ruleSummary?.maxPerTxXlm)
      ? ruleSummary.maxPerTxXlm
      : null;
  const syncedDailyBudgetXlm =
    hasVerifiedOnChainPolicy && isFiniteNumber(ruleSummary?.dailyBudgetXlm)
      ? ruleSummary.dailyBudgetXlm
      : null;
  const syncedSpentXlm =
    hasVerifiedOnChainPolicy && isFiniteNumber(ruleSummary?.spentInPeriodXlm)
      ? ruleSummary.spentInPeriodXlm
      : null;
  const syncedPaused =
    hasVerifiedOnChainPolicy && typeof ruleSummary?.paused === 'boolean'
      ? ruleSummary.paused
      : null;
  const syncedRecipients =
    hasVerifiedOnChainPolicy && Array.isArray(ruleSummary?.allowedRecipients)
      ? ruleSummary.allowedRecipients
      : null;
  const syncedBalanceXlm =
    backendOnline &&
    !loading &&
    summaryAccountMatches &&
    isFiniteNumber(ruleSummary?.balances?.smartAccountXlm)
      ? ruleSummary.balances.smartAccountXlm
      : null;
  const syncedAccountAddress = summaryAccountMatches ? summaryAddress : null;

  const perTxCapEditable = hasVerifiedOnChainPolicy
    ? Boolean(summaryCapabilities?.perTxCapOnChain)
    : !backendOnline;
  const emergencyPauseAvailable = hasVerifiedOnChainPolicy
    ? Boolean(summaryCapabilities?.emergencyPauseOnChain)
    : !backendOnline;

  const [txInput, setTxInput] = useState(String(permissions.txLimitXlm));
  const [budgetInput, setBudgetInput] = useState(String(permissions.dailyBudgetXlm));
  const [modalOpen, setModalOpen] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [lastAdminTx, setLastAdminTx] = useState<AdminOperationFeedback | null>(null);
  const [submittingAdmin, setSubmittingAdmin] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  // Clear stale transaction notices and previous account draft inputs when inspected account switches.
  useEffect(() => {
    setSaveFeedback(null);
    setAdminError(null);
    setLastAdminTx(null);
    setJustSaved(false);
    setTxInput('');
    setBudgetInput('');
  }, [accountPreset, expectedAccountId]);

  // Sync draft inputs from authoritative synced values when on-chain policy loads,
  // or clear prior account values when switching to an unverified/null-limit account.
  useEffect(() => {
    if (hasVerifiedOnChainPolicy) {
      setTxInput(syncedTxLimitXlm !== null ? String(syncedTxLimitXlm) : '');
      setBudgetInput(syncedDailyBudgetXlm !== null ? String(syncedDailyBudgetXlm) : '');
    } else if (!backendOnline && !loading) {
      setTxInput(String(permissions.txLimitXlm));
      setBudgetInput(String(permissions.dailyBudgetXlm));
    } else if (backendOnline && !loading) {
      setTxInput('');
      setBudgetInput('');
    }
  }, [
    hasVerifiedOnChainPolicy,
    syncedTxLimitXlm,
    syncedDailyBudgetXlm,
    backendOnline,
    loading,
    permissions.txLimitXlm,
    permissions.dailyBudgetXlm,
  ]);

  const txTrimmed = txInput.trim();
  const budgetTrimmed = budgetInput.trim();
  const parsedTxNum = txTrimmed === '' ? Number.NaN : Number(txTrimmed);
  const parsedBudgetNum = budgetTrimmed === '' ? Number.NaN : Number(budgetTrimmed);
  const validTxForPreview =
    Number.isFinite(parsedTxNum) && parsedTxNum >= 1 ? Math.trunc(parsedTxNum) : null;
  const validBudgetForPreview =
    Number.isFinite(parsedBudgetNum) && parsedBudgetNum >= 1
      ? Math.trunc(parsedBudgetNum)
      : null;

  const pct =
    validTxForPreview !== null && validBudgetForPreview !== null && validBudgetForPreview > 0
      ? Math.min(100, Math.round((validTxForPreview / validBudgetForPreview) * 100))
      : null;

  const wrongFreighterNetwork = Boolean(freighter.connected && !freighter.isTestnet);
  const passkeyMatchesActiveAccount = Boolean(
    passkeySession &&
      (accountPreset === 'passkey' ||
        (syncedAccountAddress && passkeySession.contractId === syncedAccountAddress)),
  );
  const hasClientSigner = Boolean(
    passkeySession || (freighter.connected && freighter.isTestnet),
  );

  const ownerAuthStatusLabel = passkeyMatchesActiveAccount
    ? 'Passkey WebAuthn Connected'
    : freighter.connected && freighter.isTestnet
      ? `Freighter Testnet (${truncateStellarAddress(freighter.address ?? '', 4, 4)})`
      : wrongFreighterNetwork
        ? 'Freighter Wrong Network (Switch to Testnet)'
        : passkeySession
          ? 'Passkey Connected (Select Passkey Preset to Sign)'
          : 'Not Connected (Draft Only)';

  const displayedRecipients: RecipientEntry[] = useMemo(
    () =>
      syncedRecipients !== null
        ? syncedRecipients.map((entry, idx) => ({
            id: `synced-${idx}-${entry.address.slice(-4)}`,
            label: entry.label || `Verified Vendor ${idx + 1}`,
            addressDisplay: truncateStellarAddress(entry.address, 5, 4),
            addressFull: entry.address,
            modeTag: entry.source === 'on_chain_guard' ? 'AgentGuard' : 'Allowlist',
          }))
        : !backendOnline
          ? permissions.recipients
          : [],
    [syncedRecipients, backendOnline, permissions.recipients],
  );

  const hasDraftDelta = Boolean(
    hasVerifiedOnChainPolicy &&
      ((syncedTxLimitXlm !== null && validTxForPreview !== syncedTxLimitXlm) ||
        (syncedDailyBudgetXlm !== null && validBudgetForPreview !== syncedDailyBudgetXlm)),
  );

  const validateLimitInputs = (
    txValNum: number,
    budgetValNum: number,
    requirePerTxCap: boolean,
  ): string | null => {
    if (requirePerTxCap) {
      if (!Number.isInteger(txValNum) || txValNum < 1 || txValNum > 500) {
        return 'Per-transaction limit must be a whole number between 1 and 500 XLM.';
      }
    }
    if (!Number.isInteger(budgetValNum) || budgetValNum < 5 || budgetValNum > 5000) {
      return 'Daily budget must be a whole number between 5 and 5000 XLM.';
    }
    if (requirePerTxCap && txValNum > budgetValNum) {
      return 'Per-transaction limit cannot exceed the rolling 24-hour budget.';
    }
    return null;
  };

  const runAdminMutations = (next: {
    txLimitXlm: number;
    dailyBudgetXlm: number;
    recipients?: RecipientEntry[];
  }): boolean | Promise<boolean> => {
    setAdminError(null);
    setSaveFeedback(null);
    setLastAdminTx(null);
    setJustSaved(false);

    // Offline or read-only draft mode updates local preview state synchronously.
    if (!backendOnline || !hasClientSigner) {
      updatePermissions(next);
      setSaveFeedback(
        backendOnline
          ? 'Saved to local draft only — connect Passkey Sandbox or Freighter Testnet to sign changes on-chain.'
          : 'Demo permissions updated locally (not live on-chain).',
      );
      setJustSaved(true);
      return true;
    }

    if (!hasVerifiedOnChainPolicy || !syncedAccountAddress) {
      setAdminError(
        'Cannot submit on-chain updates while policy state for this Smart Account is unavailable or unverified.',
      );
      return false;
    }

    const ops: Array<{
      action: 'set_max_per_tx' | 'set_spending_limit' | 'add_recipient' | 'remove_recipient';
      payload: { maxPerTxXlm?: number; dailyBudgetXlm?: number; recipient?: string };
    }> = [];

    if (
      summaryCapabilities?.perTxCapOnChain &&
      syncedTxLimitXlm !== null &&
      next.txLimitXlm !== syncedTxLimitXlm
    ) {
      ops.push({ action: 'set_max_per_tx', payload: { maxPerTxXlm: next.txLimitXlm } });
    }
    if (
      summaryCapabilities?.rollingLimit &&
      syncedDailyBudgetXlm !== null &&
      next.dailyBudgetXlm !== syncedDailyBudgetXlm
    ) {
      ops.push({ action: 'set_spending_limit', payload: { dailyBudgetXlm: next.dailyBudgetXlm } });
    }
    if (next.recipients && syncedRecipients !== null) {
      const prevAddrs = new Set(syncedRecipients.map((r) => r.address));
      const nextAddrs = new Set(
        next.recipients.map((r) => r.addressFull).filter((a): a is string => Boolean(a)),
      );
      for (const addr of nextAddrs) {
        if (!prevAddrs.has(addr)) {
          ops.push({ action: 'add_recipient', payload: { recipient: addr } });
        }
      }
      for (const addr of prevAddrs) {
        if (!nextAddrs.has(addr)) {
          ops.push({ action: 'remove_recipient', payload: { recipient: addr } });
        }
      }
    }

    if (ops.length === 0) {
      setSaveFeedback('No on-chain parameter delta detected against the synced policy.');
      return true;
    }

    return (async () => {
      setSubmittingAdmin(true);
      const completedOps: AdminOperationFeedback[] = [];
      let currentAction: string = ops[0].action;
      try {
        let latestFeedback: AdminOperationFeedback | null = null;
        for (const op of ops) {
          currentAction = op.action;
          const feedback = await executeOwnerAdminAction(op);
          latestFeedback = feedback;
          if (feedback.status === 'rejected') {
            setLastAdminTx(feedback);
            setAdminError(
              completedOps.length > 0
                ? `Partial update: ${completedOps.length} of ${ops.length} step(s) confirmed, but "${op.action}" was rejected (${feedback.errorMessage || 'rejected on-chain'}). Only confirmed steps took effect.`
                : feedback.errorMessage ||
                    'On-chain policy update was rejected during authorization or simulation.',
            );
            return false;
          }
          completedOps.push(feedback);
        }

        if (!latestFeedback) {
          setAdminError('No confirmation received from owner signing flow.');
          return false;
        }

        setLastAdminTx(latestFeedback);
        const allConfirmed = completedOps.every((item) => item.status === 'confirmed');
        if (allConfirmed && latestFeedback.status === 'confirmed') {
          setSaveFeedback(`On-chain update confirmed (${latestFeedback.signerUsed}).`);
          setJustSaved(true);
          return true;
        }

        setSaveFeedback(
          `Transaction submitted via ${latestFeedback.signerUsed} — awaiting final Testnet confirmation.`,
        );
        return true;
      } catch (err) {
        const errMsg =
          err instanceof Error ? err.message : 'Unable to execute client-signed admin update.';
        setAdminError(
          completedOps.length > 0
            ? `Partial update: ${completedOps.length} of ${ops.length} step(s) succeeded before "${currentAction}" failed (${errMsg}).`
            : errMsg,
        );
        return false;
      } finally {
        setSubmittingAdmin(false);
      }
    })();
  };

  const handleSaveInline = () => {
    const err = validateLimitInputs(parsedTxNum, parsedBudgetNum, perTxCapEditable);
    if (err) {
      setAdminError(err);
      setSaveFeedback(null);
      setJustSaved(false);
      return;
    }
    const nextTx = perTxCapEditable ? Math.trunc(parsedTxNum) : permissions.txLimitXlm;
    const nextBudget = Math.trunc(parsedBudgetNum);
    void runAdminMutations({ txLimitXlm: nextTx, dailyBudgetXlm: nextBudget });
  };

  const handleToggleEmergencyPause = async () => {
    setAdminError(null);
    setSaveFeedback(null);
    setLastAdminTx(null);
    setJustSaved(false);

    if (backendOnline && !hasVerifiedOnChainPolicy) {
      setAdminError('Pause state unavailable until Smart Account policy sync finishes.');
      return;
    }
    if (!emergencyPauseAvailable || !capabilities.emergencyPauseOnChain) {
      setAdminError(
        'Emergency pause is only available on Smart Accounts enforcing M2 AgentGuardPolicy.',
      );
      return;
    }
    if (!backendOnline || !hasClientSigner) {
      openWalletModal();
      return;
    }

    const currentPause = syncedPaused ?? isPaused;
    setSubmittingAdmin(true);
    try {
      const res = await executeOwnerAdminAction({
        action: 'set_paused',
        payload: { paused: !currentPause },
      });
      setLastAdminTx(res);
      if (res.status === 'confirmed') {
        setSaveFeedback(
          `Agent ${!currentPause ? 'paused' : 'resumed'} on Stellar Testnet (${res.signerUsed}).`,
        );
      } else if (res.status === 'submitted') {
        setSaveFeedback('Pause transaction submitted — awaiting final Testnet confirmation.');
      } else {
        setAdminError(res.errorMessage || 'Emergency pause toggle was rejected.');
      }
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : 'Emergency pause toggle failed.');
    } finally {
      setSubmittingAdmin(false);
    }
  };

  const presets: Array<{ key: AccountPreset; label: string; disabled?: boolean }> = [
    { key: 'demo', label: 'M2 Demo Smart Account' },
    { key: 'passkey', label: 'My Passkey Sandbox', disabled: !passkeySession },
    { key: 'm2_ref', label: 'M2 Reference Account' },
    { key: 'phase2', label: 'Phase 2 Historical (CDCJ...)' },
  ];

  const topPostureBadge = loading
    ? 'Syncing Testnet...'
    : hasVerifiedOnChainPolicy
      ? ruleSummary?.policyType === 'AgentAllowlist+SpendingLimit'
        ? 'Legacy Phase 2 Policy · Synced'
        : 'Synced · AgentGuard + SpendingLimit'
      : backendOnline
        ? 'Policy Unavailable · Unverified'
        : 'Demo Configuration · Local Draft';

  const identityStatusLabel = loading
    ? 'Syncing...'
    : hasVerifiedOnChainPolicy
      ? syncedPaused
        ? 'Paused'
        : 'Protected'
      : backendOnline
        ? 'Unavailable'
        : 'Demo Policy · Not Synced';

  const hasRejectedUpdate = Boolean(
    adminError || lastAdminTx?.status === 'rejected',
  );

  const lifecycleStage = submittingAdmin
    ? 'pending_auth'
    : hasRejectedUpdate
      ? 'rejected'
      : lastAdminTx?.status === 'submitted'
        ? 'submitted'
        : lastAdminTx?.status === 'confirmed' || (hasVerifiedOnChainPolicy && !hasDraftDelta)
          ? 'verified'
          : 'editing';

  const validAdminTxHash = isValidStellarTxHash(lastAdminTx?.txHash)
    ? lastAdminTx.txHash.trim()
    : null;

  return (
    <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-page-margin py-gutter-lg lg:py-gutter-xl flex flex-col gap-gutter-lg min-w-0">
      {/* Page Heading */}
      <section
        aria-labelledby="my-agent-heading"
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-md pb-gutter-xs"
      >
        <div className="flex flex-col gap-gutter-sm max-w-2xl min-w-0">
          <h1
            id="my-agent-heading"
            data-component-id="typography-display"
            data-component-type="typography"
            data-component-variant="display"
            data-design-text-token="display-lg"
            className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
          >
            Your agent. Your permissions.
          </h1>
          <p
            data-component-id="typography-body"
            data-component-type="typography"
            data-component-variant="body"
            data-design-text-token="body-md"
            className="font-body text-body-md text-on-surface-variant text-pretty"
          >
            Inspect verified on-chain Smart Account policies and stage spending limits, recipients, or emergency pause changes for client-side owner signing.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm shrink-0">
          <span
            data-component-id="badge-status"
            data-component-type="badge"
            data-component-variant="status"
            role="status"
            className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                loading
                  ? 'bg-amber-400 animate-pulse'
                  : hasVerifiedOnChainPolicy
                    ? 'bg-primary'
                    : 'bg-outline'
              }`}
              aria-hidden="true"
            />
            <span data-design-text-token="label-sm" className="text-label-sm">
              {topPostureBadge}
            </span>
          </span>
        </div>
      </section>

      {/* Sync Unavailable Alert */}
      {syncError && (
        <section
          role="alert"
          className="rounded-md bg-error-container/40 border border-error/40 px-gutter-md py-gutter-sm flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm"
        >
          <div className="flex flex-col gap-0.5 min-w-0">
            <span className="font-mono text-label-sm text-on-error-container">
              ON-CHAIN POLICY SYNC UNAVAILABLE
            </span>
            <p className="font-body text-body-sm text-on-surface break-words">
              {syncError} Displaying local demo configuration only — not live Stellar Testnet state.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="shrink-0 px-gutter-md py-gutter-xs rounded-sm bg-surface-container-high border border-outline font-label text-label-md text-on-surface hover:border-primary transition-colors duration-state-change"
          >
            Retry Sync
          </button>
        </section>
      )}

      {/* Account Switcher Strip */}
      {backendOnline && (
        <section
          aria-label="Smart Account Source"
          className="flex flex-wrap items-center justify-between gap-gutter-sm rounded-md bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm"
        >
          <div className="flex flex-wrap items-center gap-gutter-xs min-w-0">
            <span className="font-mono text-label-sm text-on-surface-variant mr-2">
              INSPECTED SMART ACCOUNT:
            </span>
            {presets.map((p) => (
              <button
                key={p.key}
                type="button"
                disabled={p.disabled || loading}
                onClick={() => {
                  selectAccountPreset(
                    p.key,
                    p.key === 'passkey' ? passkeySession?.contractId : undefined,
                  );
                }}
                className={`px-gutter-sm py-gutter-xs rounded font-mono text-label-sm border transition-colors ${
                  accountPreset === p.key
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface disabled:opacity-40'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {!passkeySession && (
            <button
              type="button"
              onClick={openWalletModal}
              className="font-mono text-label-sm text-primary hover:underline"
            >
              + Create Ownable Passkey Account
            </button>
          )}
        </section>
      )}

      {/* Smart Account & Agent Identity Strip */}
      <section aria-label="Agent Identity">
        <article
          data-component-id="card-elevated"
          data-component-type="card"
          data-component-variant="elevated"
          className="rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col lg:flex-row lg:items-center justify-between gap-gutter-lg"
        >
          <div className="flex items-center gap-gutter-md min-w-0">
            <div className="w-12 h-12 rounded-full bg-primary-container border border-primary/40 flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-primary text-[24px]" aria-hidden="true">
                smart_toy
              </span>
            </div>
            <div className="flex flex-col gap-gutter-xs min-w-0">
              <div className="flex flex-wrap items-center gap-gutter-sm">
                <h2
                  data-design-text-token="headline-md"
                  className="font-headline text-headline-md text-on-surface"
                >
                  {permissions.agentName}
                </h2>
                <span
                  id="agent-status-pill"
                  data-component-id={
                    syncedPaused ? 'badge-error' : hasVerifiedOnChainPolicy ? 'badge-success' : 'badge-status'
                  }
                  data-component-type="badge"
                  data-component-variant={
                    syncedPaused ? 'error' : hasVerifiedOnChainPolicy ? 'success' : 'status'
                  }
                  role="status"
                  className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono ${
                    syncedPaused
                      ? 'bg-error-container text-on-error-container'
                      : hasVerifiedOnChainPolicy
                        ? 'bg-primary-container text-on-primary-container'
                        : 'bg-surface-container-high border border-outline-variant text-on-surface-variant'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      syncedPaused
                        ? 'bg-error'
                        : hasVerifiedOnChainPolicy
                          ? 'bg-primary'
                          : 'bg-outline'
                    }`}
                    aria-hidden="true"
                  />
                  <span id="agent-status-text" data-design-text-token="label-sm" className="text-label-sm">
                    {identityStatusLabel}
                  </span>
                </span>
              </div>
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                {hasVerifiedOnChainPolicy
                  ? `Autonomous payment agent governed by on-chain ContextRule (${ruleSummary?.policyType}).`
                  : backendOnline
                    ? 'Smart Account policy metadata could not be verified for the active selection.'
                    : 'Local demo preview for AgentGuard & SpendingLimitPolicy — backend offline.'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md lg:border-l lg:border-outline-variant lg:pl-gutter-lg shrink-0">
            <div className="flex flex-col gap-gutter-xs min-w-0">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                AGENT SMART ACCOUNT
              </span>
              <div className="flex flex-wrap items-center gap-gutter-sm">
                {syncedAccountAddress ? (
                  <a
                    id="my-agent-account-link"
                    href={explorerContractUrl(syncedAccountAddress)}
                    target="_blank"
                    rel="noreferrer"
                    data-design-text-token="mono-md"
                    className="font-mono text-mono-md text-primary hover:underline tabular-nums"
                  >
                    {truncateStellarAddress(syncedAccountAddress, 5, 4)} ↗
                  </a>
                ) : (
                  <span
                    data-design-text-token="mono-md"
                    className="font-mono text-mono-md text-on-surface tabular-nums"
                  >
                    {loading
                      ? 'Syncing...'
                      : backendOnline
                        ? 'Unavailable'
                        : permissions.smartAccountDisplay}
                  </span>
                )}
                <span
                  data-component-id="badge-status"
                  data-component-type="badge"
                  data-component-variant="status"
                  className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono"
                >
                  <span data-design-text-token="label-sm" className="text-label-sm">
                    {syncedBalanceXlm !== null
                      ? `${syncedBalanceXlm.toFixed(2)} XLM`
                      : loading
                        ? 'Syncing balance...'
                        : backendOnline
                          ? 'Balance unavailable'
                          : 'Demo until connected'}
                  </span>
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-gutter-xs min-w-0">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                OWNER AUTHORIZATION
              </span>
              <span className="inline-flex items-center gap-gutter-xs font-mono text-label-sm text-on-surface break-words">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    hasClientSigner ? 'bg-primary' : wrongFreighterNetwork ? 'bg-error' : 'bg-outline'
                  }`}
                  aria-hidden="true"
                />
                <span>{ownerAuthStatusLabel}</span>
              </span>
            </div>
          </div>
        </article>
      </section>

      {/* Legacy Phase 2 Honest Capability Notice */}
      {hasVerifiedOnChainPolicy && ruleSummary?.policyType === 'AgentAllowlist+SpendingLimit' && (
        <div className="rounded-md bg-error-container/40 border border-error/40 px-gutter-md py-gutter-sm flex flex-wrap items-center justify-between gap-gutter-sm">
          <p className="font-body text-body-sm text-on-surface">
            <strong className="font-label text-error">Legacy Phase 2 Policy Notice:</strong> This
            historical Smart Account (
            <span className="font-mono">{truncateStellarAddress(syncedAccountAddress ?? '', 5, 4)}</span>)
            runs <span className="font-mono">AgentAllowlistPolicy + SpendingLimitPolicy</span> without
            M2 <span className="font-mono">max_per_tx</span> or <span className="font-mono">Emergency Pause</span>.
          </p>
        </div>
      )}

      {/* Unavailable / Unconfigured Policy Notice when backend is online without verified checks */}
      {backendOnline && !loading && !hasVerifiedOnChainPolicy && (
        <div
          role="status"
          className="rounded-md bg-amber-950/30 border border-amber-400/40 px-gutter-md py-gutter-sm flex flex-wrap items-center justify-between gap-gutter-sm"
        >
          <p className="font-body text-body-sm text-on-surface">
            <strong className="font-label text-amber-300">On-Chain Policy Unverified:</strong> Active rules for this Smart Account are unavailable or unconfigured (<span className="font-mono">{ruleSummary?.policyType ?? 'Unknown'}</span>). No synthetic spending caps are presented as active on-chain rules.
          </p>
        </div>
      )}

      {/* Main 12-Column Workspace: A. Editable Configuration (Left 7) + B. Policy State & Summary (Right 5) */}
      <section
        aria-label="Spending Rules and Summary"
        className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-stretch"
      >
        {/* Left (7 cols): A. Editable Configuration */}
        <article
          data-component-id="card-elevated"
          data-component-type="card"
          data-component-variant="elevated"
          className="lg:col-span-7 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col gap-gutter-lg min-w-0"
        >
          <header className="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-md border-b border-outline-variant">
            <div className="flex flex-col gap-gutter-xs min-w-0">
              <span data-design-text-token="label-sm" className="font-mono text-label-sm text-primary">
                A. EDITABLE CONFIGURATION
              </span>
              <h2
                data-design-text-token="headline-md"
                className="font-headline text-headline-md text-on-surface"
              >
                {hasVerifiedOnChainPolicy && hasClientSigner
                  ? 'Spending Rules'
                  : 'Spending Rules (Local Draft)'}
              </h2>
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                {hasVerifiedOnChainPolicy && hasClientSigner
                  ? 'Configure spending boundaries and sign updates client-side with your owner wallet.'
                  : 'Adjust proposed boundaries locally. On-chain policy does not change until signed by an owner wallet.'}
              </p>
            </div>
            <span
              id="mode-badge"
              data-component-id="badge-status"
              data-component-type="badge"
              data-component-variant="status"
              role="status"
              className="inline-flex items-center px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono shrink-0"
            >
              <span id="mode-badge-text" data-design-text-token="label-sm" className="text-label-sm">
                {loading
                  ? 'Syncing Testnet...'
                  : hasVerifiedOnChainPolicy
                    ? `Rule ${ruleSummary?.ruleId ?? 1} · On-Chain`
                    : backendOnline
                      ? 'Unavailable'
                      : 'Demo Rules'}
              </span>
            </span>
          </header>

          {/* Rule 1: Transaction Limit */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-md">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <label
                  htmlFor="input-tx-limit"
                  data-design-text-token="title-md"
                  className="font-title text-title-md text-on-surface"
                >
                  Transaction Limit
                </label>
                <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                  Maximum amount per individual payment (AgentGuard <span className="font-mono">max_per_tx</span>).
                </p>
              </div>
              <div className="flex items-center gap-gutter-sm shrink-0">
                <div className="relative flex items-center">
                  <input
                    id="input-tx-limit"
                    type="number"
                    min={1}
                    max={500}
                    disabled={!perTxCapEditable || submittingAdmin}
                    value={txInput}
                    onChange={(e) => {
                      setTxInput(e.target.value);
                      setAdminError(null);
                      setJustSaved(false);
                    }}
                    className="w-28 rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-sm pr-12 font-mono text-mono-md text-on-surface tabular-nums focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-40"
                  />
                  <span
                    data-design-text-token="label-sm"
                    className="absolute right-3 font-mono text-label-sm text-on-surface-variant pointer-events-none"
                  >
                    XLM
                  </span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                {perTxCapEditable
                  ? 'Quick presets'
                  : backendOnline && hasVerifiedOnChainPolicy
                    ? 'Not enforced on Phase 2 rule'
                    : 'Unavailable without verified AgentGuard rule'}
              </span>
              <div className="flex flex-wrap items-center gap-gutter-xs">
                {TX_PRESETS.map((preset) => {
                  const selected = validTxForPreview === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={!perTxCapEditable || submittingAdmin}
                      onClick={() => {
                        setTxInput(String(preset));
                        setAdminError(null);
                        setJustSaved(false);
                      }}
                      className={
                        selected
                          ? 'tx-preset px-gutter-sm py-gutter-xs rounded bg-primary-container border border-primary/40 text-on-primary-container font-mono text-label-sm tabular-nums'
                          : 'tx-preset px-gutter-sm py-gutter-xs rounded bg-surface-container-high border border-outline-variant text-on-surface-variant hover:text-on-surface font-mono text-label-sm tabular-nums disabled:opacity-40'
                      }
                    >
                      {preset} XLM
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Rule 2: Daily Budget */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-md">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <label
                  htmlFor="input-daily-budget"
                  data-design-text-token="title-md"
                  className="font-title text-title-md text-on-surface"
                >
                  Daily Budget
                </label>
                <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                  Rolling 24-hour allowance via OpenZeppelin SpendingLimitPolicy.
                </p>
              </div>
              <div className="flex items-center gap-gutter-sm shrink-0">
                <div className="relative flex items-center">
                  <input
                    id="input-daily-budget"
                    type="number"
                    min={5}
                    max={5000}
                    disabled={submittingAdmin}
                    value={budgetInput}
                    onChange={(e) => {
                      setBudgetInput(e.target.value);
                      setAdminError(null);
                      setJustSaved(false);
                    }}
                    className="w-28 rounded bg-surface-container-high border border-outline-variant px-gutter-md py-gutter-sm pr-12 font-mono text-mono-md text-on-surface tabular-nums focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-40"
                  />
                  <span
                    data-design-text-token="label-sm"
                    className="absolute right-3 font-mono text-label-sm text-on-surface-variant pointer-events-none"
                  >
                    XLM
                  </span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm pt-gutter-xs border-t border-outline-variant/60">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                {syncedSpentXlm !== null
                  ? `Spent in period: ${syncedSpentXlm} XLM`
                  : backendOnline
                    ? 'On-chain period spend unavailable'
                    : 'Quick presets (local draft)'}
              </span>
              <div className="flex flex-wrap items-center gap-gutter-xs">
                {BUDGET_PRESETS.map((preset) => {
                  const selected = validBudgetForPreview === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={submittingAdmin}
                      onClick={() => {
                        setBudgetInput(String(preset));
                        setAdminError(null);
                        setJustSaved(false);
                      }}
                      className={
                        selected
                          ? 'budget-preset px-gutter-sm py-gutter-xs rounded bg-primary-container border border-primary/40 text-on-primary-container font-mono text-label-sm tabular-nums'
                          : 'budget-preset px-gutter-sm py-gutter-xs rounded bg-surface-container-high border border-outline-variant text-on-surface-variant hover:text-on-surface font-mono text-label-sm tabular-nums disabled:opacity-40'
                      }
                    >
                      {preset} XLM
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Rule 3: Approved Recipients */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-md">
            <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <h3 data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                  Approved Recipients
                </h3>
                <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                  {syncedRecipients !== null
                    ? 'On-chain recipient addresses authorized for delegated transfers.'
                    : backendOnline
                      ? 'Authoritative allowlist is unavailable for this account.'
                      : 'Only allow payments to approved recipient addresses (illustrative demo data).'}
                </p>
              </div>
              <span
                data-component-id="badge-numeric"
                data-component-type="badge"
                data-component-variant="numeric"
                role="status"
                className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-surface-container-highest text-on-surface font-mono tabular-nums"
              >
                <span id="recipients-count-pill" data-design-text-token="label-sm" className="text-label-sm">
                  {syncedRecipients !== null
                    ? `${syncedRecipients.length} Verified Addresses`
                    : loading
                      ? 'Syncing...'
                      : backendOnline
                        ? 'Unavailable'
                        : `${permissions.recipients.length} Demo Addresses`}
                </span>
              </span>
            </div>

            {displayedRecipients.length > 0 ? (
              <ul id="recipients-list" className="divide-y divide-outline-variant">
                {displayedRecipients.map((rec) => (
                  <li key={rec.id} className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                    <div className="flex items-center gap-gutter-sm min-w-0">
                      <span
                        className="material-symbols-outlined text-primary text-[18px] shrink-0"
                        aria-hidden="true"
                      >
                        verified
                      </span>
                      <div className="flex flex-col min-w-0">
                        <span
                          data-design-text-token="body-md"
                          className="font-body text-body-md text-on-surface break-words"
                        >
                          {rec.label}
                        </span>
                        <span
                          data-design-text-token="label-sm"
                          className="font-mono text-label-sm text-on-surface-variant break-all"
                          title={rec.addressFull}
                        >
                          {rec.addressDisplay} · {rec.modeTag ?? 'Demo'}
                        </span>
                      </div>
                    </div>
                    <span
                      data-design-text-token="label-sm"
                      className={`font-mono text-label-sm shrink-0 ${
                        syncedRecipients !== null ? 'text-primary' : 'text-on-surface-variant'
                      }`}
                    >
                      {syncedRecipients !== null ? 'Verified' : 'Demo Data'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-gutter-sm font-body text-body-sm text-on-surface-variant border-t border-outline-variant">
                {loading
                  ? 'Querying allowlist entries from Soroban...'
                  : hasVerifiedOnChainPolicy
                    ? 'Zero verified recipient addresses configured on-chain.'
                    : 'Allowlist unavailable because on-chain policy state could not be verified.'}
              </p>
            )}
          </div>

          {/* Emergency Pause Circuit Breaker */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-md">
            <div className="flex flex-col gap-gutter-xs min-w-0">
              <h3 data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                Emergency Pause
              </h3>
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                {hasVerifiedOnChainPolicy && !emergencyPauseAvailable
                  ? 'Unavailable on legacy Phase 2 contracts (requires AgentGuardPolicy).'
                  : 'Freeze all delegated agent transfers on-chain via owner-only AgentGuardPolicy.'}
              </p>
            </div>
            <button
              id="emergency-pause-btn"
              type="button"
              disabled={!emergencyPauseAvailable || submittingAdmin || loading}
              onClick={() => void handleToggleEmergencyPause()}
              className={`px-gutter-md py-gutter-sm rounded font-label text-label-md border shrink-0 transition-colors disabled:opacity-40 ${
                syncedPaused
                  ? 'bg-primary text-on-primary border-primary'
                  : 'bg-error-container text-on-error-container border-error/40 hover:opacity-90'
              }`}
            >
              {syncedPaused ? 'Resume Agent Payments' : 'Freeze Agent (Pause)'}
            </button>
          </div>
        </article>

        {/* Right (5 cols): B. Policy State & Draft Comparison */}
        <article
          data-component-id="card-action"
          data-component-type="card"
          data-component-variant="action"
          className="lg:col-span-5 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-lg min-w-0"
        >
          <div className="flex flex-col gap-gutter-lg">
            <header className="flex items-start justify-between gap-gutter-sm pb-gutter-md border-b border-outline-variant">
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
                  B. POLICY STATE &amp; DRAFT COMPARISON
                </span>
                <h2
                  data-design-text-token="headline-md"
                  className="font-headline text-headline-md text-on-surface"
                >
                  Permission Summary
                </h2>
                <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                  Distinguishes confirmed on-chain policy from unsubmitted local edits.
                </p>
              </div>
              <span
                data-component-id="badge-status"
                data-component-type="badge"
                data-component-variant="status"
                className={`inline-flex items-center px-gutter-sm py-gutter-xs rounded-full border font-mono shrink-0 ${
                  hasVerifiedOnChainPolicy
                    ? 'bg-primary-container border-primary/40 text-on-primary-container'
                    : 'bg-surface-container-high border-outline-variant text-on-surface-variant'
                }`}
              >
                <span data-design-text-token="label-sm" className="text-label-sm">
                  {loading
                    ? 'Syncing...'
                    : hasVerifiedOnChainPolicy
                      ? 'Synced (On-Chain)'
                      : backendOnline
                        ? 'Unavailable'
                        : 'Not Synced (Demo)'}
                </span>
              </span>
            </header>

            {/* Policy Update Lifecycle (4 distinct states) */}
            <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
                POLICY UPDATE LIFECYCLE
              </span>
              <ul className="flex flex-col gap-gutter-xs">
                {[
                  { id: 'editing', label: 'Local Editing' },
                  { id: 'pending_auth', label: 'Pending Owner Authorization' },
                  { id: 'submitted', label: 'Submitted Update' },
                  { id: 'verified', label: 'Verified On-Chain' },
                  ...(lifecycleStage === 'rejected'
                    ? [{ id: 'rejected', label: 'Update Rejected / Failed' }]
                    : []),
                ].map((step) => {
                  const active = lifecycleStage === step.id;
                  const isErrorStep = step.id === 'rejected' && active;
                  return (
                    <li
                      key={step.id}
                      className={`flex items-center justify-between gap-gutter-sm px-gutter-sm py-gutter-xs rounded border ${
                        isErrorStep
                          ? 'bg-error-container/50 border-error/50'
                          : active
                            ? 'bg-primary-container/40 border-primary/40'
                            : 'bg-surface-container border-outline-variant'
                      }`}
                    >
                      <span
                        className={`font-mono text-label-sm ${
                          isErrorStep
                            ? 'text-error'
                            : active
                              ? 'text-on-surface'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        {step.label}
                      </span>
                      <span
                        className={`font-mono text-label-sm ${
                          isErrorStep
                            ? 'text-error'
                            : active
                              ? 'text-primary'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        {active ? 'Current' : 'Inactive'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* 1. Authoritative Active On-Chain Policy State */}
            <div
              aria-label="Actual Active On-Chain Policy"
              className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm"
            >
              <div className="flex items-center justify-between gap-gutter-sm">
                <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
                  ACTUAL ACTIVE ON-CHAIN POLICY
                </span>
                <span
                  className={`font-mono text-label-sm ${
                    hasVerifiedOnChainPolicy ? 'text-primary' : 'text-on-surface-variant'
                  }`}
                >
                  {loading ? 'Syncing' : hasVerifiedOnChainPolicy ? 'Verified' : 'Unavailable'}
                </span>
              </div>
              <ul className="divide-y divide-outline-variant">
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-md">
                  <span className="font-body text-body-sm text-on-surface-variant">
                    On-chain tx limit
                  </span>
                  <span
                    id="onchain-tx-limit"
                    className={`font-mono text-label-sm tabular-nums ${
                      syncedTxLimitXlm !== null ? 'text-primary' : 'text-on-surface-variant'
                    }`}
                  >
                    {loading
                      ? 'Syncing...'
                      : syncedTxLimitXlm !== null
                        ? `${syncedTxLimitXlm} XLM`
                        : hasVerifiedOnChainPolicy && !summaryCapabilities?.perTxCapOnChain
                          ? 'Not enforced (Phase 2)'
                          : 'Unavailable (Not synced)'}
                  </span>
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-md">
                  <span className="font-body text-body-sm text-on-surface-variant">
                    On-chain 24h budget
                  </span>
                  <span
                    id="onchain-daily-budget"
                    className={`font-mono text-label-sm tabular-nums ${
                      syncedDailyBudgetXlm !== null ? 'text-on-surface' : 'text-on-surface-variant'
                    }`}
                  >
                    {loading
                      ? 'Syncing...'
                      : syncedDailyBudgetXlm !== null
                        ? `${syncedDailyBudgetXlm} XLM`
                        : 'Unavailable (Not synced)'}
                  </span>
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-md">
                  <span className="font-body text-body-sm text-on-surface-variant">
                    On-chain pause state
                  </span>
                  <span
                    id="onchain-pause-state"
                    className={`font-mono text-label-sm ${
                      syncedPaused === true
                        ? 'text-error'
                        : syncedPaused === false
                          ? 'text-primary'
                          : 'text-on-surface-variant'
                    }`}
                  >
                    {loading
                      ? 'Syncing...'
                      : hasVerifiedOnChainPolicy && !emergencyPauseAvailable
                        ? 'Unavailable (Phase 2)'
                        : syncedPaused === true
                          ? 'Paused (Enforced)'
                          : syncedPaused === false
                            ? 'Active (Unpaused)'
                            : 'Unavailable (Not queried)'}
                  </span>
                </li>
              </ul>
            </div>

            {/* 2. Proposed / Active Draft Summary Metrics */}
            <div className="flex flex-col gap-gutter-sm">
              <div className="flex items-center justify-between gap-gutter-sm">
                <span data-design-text-token="label-sm" className="font-mono text-label-sm text-primary">
                  {hasVerifiedOnChainPolicy && !hasDraftDelta
                    ? 'ACTIVE CONFIGURATION SUMMARY'
                    : 'PROPOSED DRAFT SUMMARY'}
                </span>
                <span className="font-mono text-label-sm text-on-surface-variant">
                  {hasVerifiedOnChainPolicy
                    ? hasDraftDelta
                      ? 'Unsubmitted Delta'
                      : 'Matches On-Chain'
                    : 'Local Preview'}
                </span>
              </div>
              <ul
                data-component-id="list-single"
                data-component-type="list"
                data-component-variant="single-line"
                className="divide-y divide-outline-variant"
              >
                <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    Maximum per transaction
                  </span>
                  <span
                    id="summary-tx-limit"
                    data-design-text-token="mono-md"
                    className="font-mono text-mono-md text-primary tabular-nums"
                  >
                    {hasVerifiedOnChainPolicy && !summaryCapabilities?.perTxCapOnChain
                      ? 'Not set (Phase 2)'
                      : validTxForPreview !== null
                        ? `${validTxForPreview} XLM`
                        : txTrimmed === ''
                          ? 'Unavailable'
                          : 'Invalid'}
                  </span>
                </li>
                <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    Maximum daily spend
                  </span>
                  <span
                    id="summary-daily-budget"
                    data-design-text-token="mono-md"
                    className="font-mono text-mono-md text-on-surface tabular-nums"
                  >
                    {validBudgetForPreview !== null
                      ? `${validBudgetForPreview} XLM`
                      : budgetTrimmed === ''
                        ? 'Unavailable'
                        : 'Invalid'}
                  </span>
                </li>
                <li className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <span
                    data-design-text-token="body-md"
                    className="font-body text-body-md text-on-surface-variant"
                  >
                    Approved recipients
                  </span>
                  <span
                    id="summary-recipients"
                    data-design-text-token="mono-md"
                    className="font-mono text-mono-md text-on-surface tabular-nums"
                  >
                    {syncedRecipients !== null
                      ? syncedRecipients.length
                      : backendOnline
                        ? 'Unavailable'
                        : permissions.recipients.length}
                  </span>
                </li>
              </ul>
            </div>

            {/* Ratio Bar Visualization */}
            <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <div className="flex items-center justify-between gap-gutter-sm">
                <span
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-on-surface-variant"
                >
                  SINGLE PAYMENT VS. DAILY CAP
                </span>
                <span
                  id="summary-ratio-label"
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-primary tabular-nums"
                >
                  {pct !== null ? `${pct}% max` : 'Unavailable'}
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-surface-container-highest overflow-hidden">
                <div
                  id="summary-ratio-bar"
                  className="h-full rounded-full bg-primary transition-all duration-surface-enter"
                  style={{ width: `${pct ?? 0}%` }}
                />
              </div>
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                {pct !== null
                  ? `At most ${pct}% of your daily allowance can be spent in a single transaction.`
                  : 'Enter valid per-transaction and daily limits to compute ratio.'}
              </p>
            </div>

            {/* Client Signing Notice */}
            <div className="rounded bg-surface-container-low border border-primary/30 p-gutter-md flex items-start gap-gutter-sm">
              <span
                className="material-symbols-outlined text-primary text-[20px] shrink-0 mt-0.5"
                aria-hidden="true"
              >
                verified_user
              </span>
              <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface text-pretty">
                {hasClientSigner
                  ? `Client-side signer ready (${passkeyMatchesActiveAccount ? 'Passkey Sandbox WebAuthn' : 'Freighter Testnet'}). Admin XDRs are signed strictly in your browser.`
                  : 'Connect Passkey Sandbox or Freighter to sign rule mutations client-side on Stellar Testnet.'}
              </p>
            </div>
          </div>

          {/* Actions Footer */}
          <footer className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
              <button
                id="edit-permissions-btn"
                data-component-id="button-secondary"
                data-component-type="button"
                data-component-variant="secondary"
                type="button"
                disabled={submittingAdmin}
                onClick={() => {
                  if (!submittingAdmin) {
                    setAdminError(null);
                    setSaveFeedback(null);
                  }
                  setModalOpen(true);
                }}
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm min-h-[48px] rounded bg-surface-container-high border border-outline-variant text-on-surface font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-surface-container-highest focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  tune
                </span>
                <span data-design-text-token="label-lg">Edit Permissions</span>
              </button>

              <button
                id="save-changes-btn"
                data-component-id="button-primary"
                data-component-type="button"
                data-component-variant="primary"
                type="button"
                disabled={submittingAdmin}
                onClick={handleSaveInline}
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm min-h-[48px] rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-on-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:opacity-90 disabled:opacity-60"
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">
                  check
                </span>
                <span id="save-btn-label" data-design-text-token="label-lg">
                  {submittingAdmin
                    ? 'Signing...'
                    : justSaved
                      ? hasClientSigner && backendOnline
                        ? 'Saved On-Chain'
                        : 'Draft Saved'
                      : hasClientSigner && backendOnline
                        ? 'Save Changes'
                        : 'Save Local Draft'}
                </span>
              </button>
            </div>
            {saveFeedback && (
              <p
                id="save-feedback"
                role="status"
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-primary text-center break-words"
              >
                {saveFeedback}
              </p>
            )}
            {adminError && (
              <p
                role="alert"
                className="font-mono text-label-sm text-error text-center break-words"
              >
                {adminError}
              </p>
            )}
            {validAdminTxHash && (
              <a
                href={lastAdminTx?.explorerUrl ?? explorerTxUrl(validAdminTxHash)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-label-sm text-primary underline text-center"
              >
                Verify Tx on Stellar Expert ({truncateStellarAddress(validAdminTxHash, 6, 6)}) ↗
              </a>
            )}
          </footer>
        </article>
      </section>

      {/* Expandable Technical Policy Inspection (from Stitch Design) */}
      <section aria-label="Technical Policy Inspection">
        <details className="rounded-md bg-surface-container border border-outline-variant overflow-hidden">
          <summary className="flex items-center justify-between gap-gutter-md px-gutter-lg py-gutter-md cursor-pointer select-none hover:bg-surface-container-high transition-colors duration-state-change focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary list-none">
            <div className="flex flex-wrap items-center gap-gutter-md min-w-0">
              <span className="material-symbols-outlined text-[20px] text-primary" aria-hidden="true">
                policy
              </span>
              <span data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                Technical Policy Inspection
              </span>
              <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
                AgentGuard · SpendingLimitPolicy · Owner Authorization
              </span>
            </div>
            <div className="flex items-center gap-gutter-sm shrink-0">
              <span className="px-gutter-sm py-gutter-xs rounded bg-surface-container-low border border-outline-variant font-mono text-label-sm text-on-surface">
                Inspect
              </span>
              <span className="material-symbols-outlined text-on-surface text-[20px]" aria-hidden="true">
                expand_more
              </span>
            </div>
          </summary>
          <div className="px-gutter-lg pb-gutter-lg pt-gutter-md border-t border-outline-variant bg-surface-container-low grid grid-cols-1 md:grid-cols-3 gap-gutter-md">
            <div className="rounded bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <h3 className="font-mono text-label-sm text-on-surface-variant uppercase">
                AgentGuard Contract
              </h3>
              <dl className="flex flex-col gap-gutter-xs font-mono text-label-sm">
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Policy Type</dt>
                  <dd className="text-on-surface">
                    {hasVerifiedOnChainPolicy ? ruleSummary?.policyType : 'Unavailable'}
                  </dd>
                </div>
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Contract ID</dt>
                  <dd className="text-primary">
                    {health?.contracts?.agentGuardPolicy
                      ? truncateStellarAddress(health.contracts.agentGuardPolicy, 5, 4)
                      : 'Not loaded'}
                  </dd>
                </div>
              </dl>
            </div>
            <div className="rounded bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <h3 className="font-mono text-label-sm text-on-surface-variant uppercase">
                SpendingLimitPolicy
              </h3>
              <dl className="flex flex-col gap-gutter-xs font-mono text-label-sm">
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Window</dt>
                  <dd className="text-on-surface">
                    {hasVerifiedOnChainPolicy && ruleSummary?.periodLedgers
                      ? `${ruleSummary.periodLedgers} ledgers`
                      : 'Unavailable'}
                  </dd>
                </div>
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Contract ID</dt>
                  <dd className="text-on-surface">
                    {health?.contracts?.spendingLimitPolicy
                      ? truncateStellarAddress(health.contracts.spendingLimitPolicy, 5, 4)
                      : 'Not loaded'}
                  </dd>
                </div>
              </dl>
            </div>
            <div className="rounded bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <h3 className="font-mono text-label-sm text-on-surface-variant uppercase">
                Owner Signing Status
              </h3>
              <dl className="flex flex-col gap-gutter-xs font-mono text-label-sm">
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Signer</dt>
                  <dd className="text-on-surface-variant text-right">{ownerAuthStatusLabel}</dd>
                </div>
                <div className="flex justify-between gap-gutter-sm">
                  <dt className="text-on-surface-variant">Latest Tx</dt>
                  <dd className="text-on-surface-variant">
                    {validAdminTxHash
                      ? truncateStellarAddress(validAdminTxHash, 5, 4)
                      : lastAdminTx?.status ?? 'None'}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </details>
      </section>

      <EditPermissionsModal
        open={modalOpen}
        agentName={permissions.agentName}
        initialTxLimit={
          validTxForPreview ?? syncedTxLimitXlm ?? permissions.txLimitXlm
        }
        initialDailyBudget={
          validBudgetForPreview ?? syncedDailyBudgetXlm ?? permissions.dailyBudgetXlm
        }
        initialRecipients={
          displayedRecipients.length > 0 ? displayedRecipients : permissions.recipients
        }
        perTxCapEditable={perTxCapEditable}
        externalError={adminError}
        liveModeLabel={
          backendOnline && hasClientSigner && hasVerifiedOnChainPolicy
            ? 'Testnet Owner Signing'
            : undefined
        }
        onClose={() => setModalOpen(false)}
        onSave={(next) => {
          const res = runAdminMutations(next);
          if (res instanceof Promise) {
            return res.then((ok) => {
              if (ok) {
                setTxInput(String(next.txLimitXlm));
                setBudgetInput(String(next.dailyBudgetXlm));
              }
              return ok;
            });
          }
          if (res) {
            setTxInput(String(next.txLimitXlm));
            setBudgetInput(String(next.dailyBudgetXlm));
          }
          return res;
        }}
      />
    </div>
  );
}
