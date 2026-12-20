import { useMemo, useState } from 'react';
import { explorerTxUrl, truncateStellarAddress } from '../lib/constants';
import { useRookDemo } from '../state/RookDemoContext';
import type { ActivityEvent, ActivityStatus, DateRangeFilter } from '../types/rook';

type StatusFilterKey = 'all' | ActivityStatus | 'unverified';

type ResolvedProvenanceStage =
  | 'LOCAL_VALIDATION_REJECTION'
  | 'SOROBAN_SIMULATION_REJECTION'
  | 'SUBMITTED_TRANSACTION'
  | 'VERIFIED_ON_CHAIN_SUCCESS'
  | 'UNVERIFIED'
  | 'SAMPLE_DEMO';

interface EventProvenance {
  stage: ResolvedProvenanceStage;
  shortLabel: string;
  detailLabel: string;
  verifiedOnChain: boolean;
  validTxHash: string | null;
  noSubmissionReason: string | null;
  badgeClass: string;
}

const VALID_TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

export function isValidStellarTxHash(hash?: string | null): hash is string {
  return typeof hash === 'string' && VALID_TX_HASH_REGEX.test(hash.trim());
}

export function getEventProvenance(evt: ActivityEvent): EventProvenance {
  const trimmedHash = isValidStellarTxHash(evt.transactionHash)
    ? evt.transactionHash.trim()
    : null;

  switch (evt.verificationStage) {
    case 'VERIFIED_ON_CHAIN_SUCCESS':
      if (trimmedHash) {
        return {
          stage: 'VERIFIED_ON_CHAIN_SUCCESS',
          shortLabel: 'Verified On-Chain',
          detailLabel: 'Verified On-Chain Success',
          verifiedOnChain: true,
          validTxHash: trimmedHash,
          noSubmissionReason: null,
          badgeClass:
            'bg-primary-container text-on-primary-container border-primary/30',
        };
      }
      return {
        stage: 'UNVERIFIED',
        shortLabel: 'Failed / Unverified',
        detailLabel: 'Failed / Unverified (Missing Valid Tx Hash)',
        verifiedOnChain: false,
        validTxHash: null,
        noSubmissionReason:
          'Missing or invalid 64-character hexadecimal transaction hash; cannot confirm on-chain execution.',
        badgeClass:
          'bg-error-container text-on-error-container border-error/30',
      };

    case 'SUBMITTED_TRANSACTION':
      if (trimmedHash) {
        return {
          stage: 'SUBMITTED_TRANSACTION',
          shortLabel: 'Submitted Tx',
          detailLabel: 'Submitted Transaction (Unverified / Pending Finality)',
          verifiedOnChain: false,
          validTxHash: trimmedHash,
          noSubmissionReason: null,
          badgeClass:
            'bg-surface-container-highest text-on-surface border-outline',
        };
      }
      return {
        stage: 'UNVERIFIED',
        shortLabel: 'Failed / Unverified',
        detailLabel: 'Failed / Unverified (Missing Valid Tx Hash)',
        verifiedOnChain: false,
        validTxHash: null,
        noSubmissionReason:
          'Submission recorded without a valid 64-character hexadecimal transaction hash.',
        badgeClass:
          'bg-error-container text-on-error-container border-error/30',
      };

    case 'SOROBAN_SIMULATION_REJECTION':
      return {
        stage: 'SOROBAN_SIMULATION_REJECTION',
        shortLabel: 'Simulation Rejection',
        detailLabel: 'Soroban Simulation Rejection (No Tx Submitted)',
        verifiedOnChain: false,
        validTxHash: null,
        noSubmissionReason:
          'Rejected during Soroban RPC simulation; no on-chain transaction was submitted.',
        badgeClass:
          'bg-amber-950/50 text-amber-300 border-amber-400/30',
      };

    case 'LOCAL_VALIDATION_REJECTION':
      return {
        stage: 'LOCAL_VALIDATION_REJECTION',
        shortLabel: 'Local Validation',
        detailLabel: 'Local Validation Rejection (No Tx Submitted)',
        verifiedOnChain: false,
        validTxHash: null,
        noSubmissionReason:
          'Rejected by local/server pre-flight validation; no on-chain transaction was submitted.',
        badgeClass:
          'bg-surface-container-high text-on-surface-variant border-outline-variant',
      };

    case 'SAMPLE_DEMO':
    default:
      return {
        stage: 'SAMPLE_DEMO',
        shortLabel: 'Demo / Sample',
        detailLabel: 'Demo / Sample Data (Not Live On-Chain)',
        verifiedOnChain: false,
        validTxHash: null,
        noSubmissionReason:
          'Illustrative sample demo event; no Stellar Testnet transaction was submitted.',
        badgeClass:
          'bg-surface-container-high text-on-surface-variant border-outline-variant',
      };
  }
}

function getSafeExplorerUrl(evt: ActivityEvent, validTxHash: string): string {
  if (evt.explorerUrl && /^https:\/\/stellar\.expert\//i.test(evt.explorerUrl)) {
    return evt.explorerUrl;
  }
  return explorerTxUrl(validTxHash);
}

const PROVENANCE_LEGEND = [
  {
    label: 'Local Validation',
    description: 'Pre-flight input/policy check rejected request before simulation. No tx submitted.',
    pillClass: 'bg-surface-container-high text-on-surface-variant border-outline-variant',
  },
  {
    label: 'Simulation Rejection',
    description: 'Soroban RPC simulation enforced contract policy rejection. No tx submitted.',
    pillClass: 'bg-amber-950/50 text-amber-300 border-amber-400/30',
  },
  {
    label: 'Submitted Transaction',
    description: 'Transaction signed and submitted to Testnet; finality not yet verified.',
    pillClass: 'bg-surface-container-highest text-on-surface border-outline',
  },
  {
    label: 'Verified On-Chain Success',
    description: 'Confirmed on Stellar Testnet with a valid 64-character hexadecimal tx hash.',
    pillClass: 'bg-primary-container text-on-primary-container border-primary/30',
  },
  {
    label: 'Failed / Unverified',
    description: 'Missing or invalid hash, demo-only entry, or unverified execution outcome.',
    pillClass: 'bg-error-container text-on-error-container border-error/30',
  },
] as const;

export function ActivityPage() {
  const {
    activityEvents,
    backendOnline,
    apiActivityRecords,
    loading,
    syncError,
    refreshAll,
  } = useRookDemo();

  const hasLiveEvents = backendOnline && apiActivityRecords.length > 0;

  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('all');
  const [dateRange, setDateRange] = useState<DateRangeFilter>('7d');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(activityEvents[0]?.id ?? '');

  const statusFilters: ReadonlyArray<{ key: StatusFilterKey; label: string }> = useMemo(
    () => [
      { key: 'all', label: 'All Events' },
      { key: 'approved', label: hasLiveEvents ? 'Approved' : 'Approved (Demo)' },
      { key: 'blocked', label: 'Blocked' },
      { key: 'pending', label: 'Pending' },
      { key: 'unverified', label: 'Unverified' },
    ],
    [hasLiveEvents],
  );

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const maxHours = dateRange === '24h' ? 24 : dateRange === '7d' ? 24 * 7 : 24 * 30;
    return activityEvents.filter((evt) => {
      const provenance = getEventProvenance(evt);
      const matchStatus =
        statusFilter === 'all'
          ? true
          : statusFilter === 'unverified'
            ? !provenance.verifiedOnChain
            : evt.status === statusFilter;
      const matchRange = Number.isFinite(evt.ageHours) ? evt.ageHours <= maxHours : true;
      const matchQuery =
        !q ||
        evt.recipient.toLowerCase().includes(q) ||
        evt.id.toLowerCase().includes(q) ||
        evt.title.toLowerCase().includes(q) ||
        evt.securityRule.toLowerCase().includes(q) ||
        evt.kind.toLowerCase().includes(q) ||
        (evt.transactionHash?.toLowerCase().includes(q) ?? false);
      return matchStatus && matchRange && matchQuery;
    });
  }, [activityEvents, statusFilter, dateRange, searchQuery]);

  // Summary metrics intentionally track the visible filtered dataset so cards and table always agree.
  const totalCount = filteredEvents.length;
  const approvedCount = filteredEvents.filter((e) => e.status === 'approved').length;
  const blockedCount = filteredEvents.filter((e) => e.status === 'blocked').length;
  const totalApprovedXlm = filteredEvents
    .filter((e) => e.status === 'approved')
    .reduce((sum, e) => sum + e.amountXlm, 0);

  const selectedEvent =
    filteredEvents.find((e) => e.id === selectedId) ?? filteredEvents[0] ?? null;
  const selectedProvenance = selectedEvent ? getEventProvenance(selectedEvent) : null;

  const headerStatusLabel = loading
    ? 'Syncing Testnet Activity...'
    : hasLiveEvents
      ? 'Live Testnet Activity Synced'
      : backendOnline
        ? 'Backend Connected · Demo History'
        : 'Demo History · Not Live On-Chain';

  function resetFilters() {
    setStatusFilter('all');
    setDateRange('30d');
    setSearchQuery('');
  }

  return (
    <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-page-margin py-gutter-lg lg:py-gutter-xl flex flex-col gap-gutter-lg">
      {/* Page Title Section */}
      <section
        aria-labelledby="activity-heading"
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-md pb-gutter-sm"
      >
        <div className="flex flex-col gap-gutter-sm max-w-2xl">
          <div className="flex items-center gap-gutter-sm">
            <span className="inline-flex items-center px-gutter-sm py-0.5 rounded-full bg-surface-container-high border border-outline-variant font-mono text-label-sm text-on-surface-variant">
              AUDIT TRAIL &amp; INTERCEPTIONS
            </span>
          </div>
          <h1
            id="activity-heading"
            data-design-text-token="display-lg"
            className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface"
          >
            Every action. Accounted for.
          </h1>
          <p data-design-text-token="body-md" className="text-body-md text-on-surface-variant">
            Track every payment request, authorization decision, Soroban simulation check, and security event generated by your AI agent.
          </p>
        </div>

        <div className="flex items-center gap-gutter-sm self-start lg:self-auto">
          <span
            data-component-id="badge-status"
            data-component-type="badge"
            data-component-variant="status"
            role="status"
            className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full border font-mono ${
              hasLiveEvents
                ? 'bg-primary-container border-primary/40 text-on-primary-container'
                : 'bg-surface-container-high border-outline-variant text-on-surface-variant'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${
                loading
                  ? 'bg-amber-400 animate-pulse'
                  : hasLiveEvents
                    ? 'bg-primary'
                    : 'bg-on-surface-variant'
              }`}
            />
            <span data-design-text-token="label-sm" className="text-label-sm">
              {headerStatusLabel}
            </span>
          </span>
        </div>
      </section>

      {/* Sync Status / Honest Data Provenance Notice */}
      {syncError ? (
        <section
          role="alert"
          className="rounded-md bg-error-container/40 border border-error/40 px-gutter-md py-gutter-sm flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm"
        >
          <div className="flex flex-col gap-0.5">
            <span className="font-mono text-label-sm text-on-error-container">
              BACKEND SYNC UNAVAILABLE
            </span>
            <p className="text-body-sm text-on-surface">
              {syncError} Displaying sample demo history only — not live Stellar Testnet ledger data.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="shrink-0 px-gutter-md py-gutter-xs rounded-sm bg-surface-container-high border border-outline text-label-md text-on-surface hover:border-primary transition-colors duration-state-change"
          >
            Retry Sync
          </button>
        </section>
      ) : !hasLiveEvents ? (
        <section
          aria-label="Data Provenance Notice"
          className="rounded-md bg-surface-container-low border border-outline-variant px-gutter-md py-gutter-sm flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm"
        >
          <p className="text-body-sm text-on-surface-variant">
            Showing illustrative <strong className="text-on-surface font-medium">Demo History</strong>. Run an Attack Lab scenario or live Testnet transfer to record verified or simulated backend evidence here.
          </p>
          {loading && (
            <span className="font-mono text-label-sm text-amber-300 shrink-0">
              Syncing with backend...
            </span>
          )}
        </section>
      ) : null}

      {/* Top Summary (4 compact metrics synced with visible table rows) */}
      <section aria-label="Activity Summary" className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md">
        <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span
            data-design-text-token="label-sm"
            className="font-mono text-label-sm text-on-surface-variant"
          >
            TOTAL PAYMENT ATTEMPTS {hasLiveEvents ? '(LIVE)' : '(DEMO)'}
          </span>
          <span
            id="stat-total"
            data-design-text-token="headline-lg"
            className="font-headline text-headline-lg text-on-surface tabular-nums"
          >
            {totalCount}
          </span>
        </article>

        <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span
            data-design-text-token="label-sm"
            className="font-mono text-label-sm text-on-surface-variant"
          >
            {hasLiveEvents ? 'APPROVED / DRAINED' : 'APPROVED PAYMENTS (DEMO)'}
          </span>
          <span
            id="stat-approved"
            data-design-text-token="headline-lg"
            className="font-headline text-headline-lg text-primary tabular-nums"
          >
            {approvedCount}
          </span>
        </article>

        <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span
            data-design-text-token="label-sm"
            className="font-mono text-label-sm text-on-surface-variant"
          >
            BLOCKED ATTEMPTS
          </span>
          <span
            id="stat-blocked"
            data-design-text-token="headline-lg"
            className="font-headline text-headline-lg text-error tabular-nums"
          >
            {blockedCount}
          </span>
        </article>

        <article className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
          <span
            data-design-text-token="label-sm"
            className="font-mono text-label-sm text-on-surface-variant"
          >
            TOTAL APPROVED VOLUME
          </span>
          <span
            id="stat-amount"
            data-design-text-token="headline-lg"
            className="font-headline text-headline-lg text-on-surface tabular-nums"
          >
            {totalApprovedXlm} XLM
          </span>
        </article>
      </section>

      {/* Verification Provenance Legend */}
      <section
        aria-label="Verification Provenance Legend"
        className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-gutter-xs">
          <span className="font-mono text-label-sm text-on-surface-variant">
            VERIFICATION PROVENANCE LEGEND
          </span>
          <span className="text-label-sm text-on-surface-variant">
            Possible Evidence States
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-gutter-sm">
          {PROVENANCE_LEGEND.map((item) => (
            <div
              key={item.label}
              className="rounded-sm bg-surface-container-low border border-outline-variant p-gutter-sm flex flex-col gap-gutter-xs"
            >
              <span
                className={`inline-flex self-start items-center px-gutter-sm py-0.5 rounded-full border font-mono text-label-sm ${item.pillClass}`}
              >
                {item.label}
              </span>
              <p className="text-label-sm text-on-surface-variant">
                {item.description}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Filter Bar */}
      <section
        aria-label="Activity Filters"
        className="rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col lg:flex-row lg:items-center justify-between gap-gutter-md"
      >
        <div className="flex flex-wrap items-center gap-gutter-xs" role="group" aria-label="Status Filters">
          {statusFilters.map((f) => {
            const active = statusFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(f.key)}
                className={`px-gutter-sm py-gutter-xs rounded-sm font-label text-label-md border transition-colors duration-state-change ${
                  active
                    ? 'bg-primary text-on-primary border-primary'
                    : 'bg-surface-container-high text-on-surface-variant border-outline-variant hover:text-on-surface'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-gutter-sm">
          <label className="sr-only" htmlFor="activity-date-range">
            Date range
          </label>
          <select
            id="activity-date-range"
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value as DateRangeFilter)}
            className="rounded-sm bg-surface-container-low border border-outline-variant text-body-sm text-on-surface px-gutter-sm py-gutter-xs focus:border-primary focus:ring-0"
          >
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>

          <label className="sr-only" htmlFor="activity-search">
            Search activity
          </label>
          <input
            id="activity-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search recipient or ID..."
            className="w-full sm:w-64 rounded-sm bg-surface-container-low border border-outline-variant text-body-sm text-on-surface placeholder:text-on-surface-variant/60 px-gutter-sm py-gutter-xs focus:border-primary focus:ring-0"
          />
        </div>
      </section>

      {/* Main Master-Detail Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
        {/* Left: Activity Table */}
        <section
          aria-label="Activity Events Table"
          className="lg:col-span-8 rounded-md bg-surface-container border border-outline-variant overflow-hidden"
        >
          {filteredEvents.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-outline-variant bg-surface-container-low">
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap">
                      STATUS
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant">
                      EVENT / PAYMENT
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap">
                      RECIPIENT
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap text-right">
                      AMOUNT
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap">
                      SECURITY RULE
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap">
                      VERIFICATION
                    </th>
                    <th className="px-gutter-md py-gutter-sm font-mono text-label-sm text-on-surface-variant whitespace-nowrap">
                      DATE
                    </th>
                  </tr>
                </thead>
                <tbody id="activity-tbody" className="divide-y divide-outline-variant">
                  {filteredEvents.map((evt) => {
                    const isSelected = selectedEvent?.id === evt.id;
                    const provenance = getEventProvenance(evt);
                    return (
                      <tr
                        key={evt.id}
                        tabIndex={0}
                        aria-selected={isSelected}
                        onClick={() => setSelectedId(evt.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedId(evt.id);
                          }
                        }}
                        className={`cursor-pointer transition-colors duration-state-change focus:outline-none focus:bg-surface-container-high ${
                          isSelected
                            ? 'bg-surface-container-high border-l-2 border-l-primary'
                            : 'hover:bg-surface-container-low'
                        }`}
                      >
                        <td className="px-gutter-md py-gutter-sm whitespace-nowrap align-top">
                          <span
                            className={`inline-flex items-center px-gutter-sm py-0.5 rounded-full font-mono text-label-sm border ${
                              evt.isBlocked
                                ? 'bg-error-container text-on-error-container border-error/30'
                                : 'bg-primary-container text-on-primary-container border-primary/30'
                            }`}
                          >
                            {evt.statusLabel}
                          </span>
                        </td>
                        <td className="px-gutter-md py-gutter-sm align-top">
                          <div className="flex flex-col gap-0.5">
                            <span className="text-body-sm font-medium text-on-surface">
                              {evt.title}
                            </span>
                            <span className="font-mono text-label-sm text-on-surface-variant">
                              {evt.id}
                            </span>
                          </div>
                        </td>
                        <td className="px-gutter-md py-gutter-sm whitespace-nowrap align-top">
                          <span className="font-mono text-label-md text-on-surface-variant">
                            {truncateStellarAddress(evt.recipient)}
                          </span>
                        </td>
                        <td className="px-gutter-md py-gutter-sm whitespace-nowrap text-right align-top">
                          <span className="font-mono text-label-md text-on-surface tabular-nums">
                            {evt.amountXlm} XLM
                          </span>
                        </td>
                        <td className="px-gutter-md py-gutter-sm align-top">
                          <span className="text-body-sm text-on-surface-variant">
                            {evt.securityRule}
                          </span>
                        </td>
                        <td className="px-gutter-md py-gutter-sm whitespace-nowrap align-top">
                          <span
                            className={`inline-flex items-center px-gutter-sm py-0.5 rounded-full border font-mono text-label-sm ${provenance.badgeClass}`}
                          >
                            {provenance.shortLabel}
                          </span>
                        </td>
                        <td className="px-gutter-md py-gutter-sm whitespace-nowrap align-top">
                          <span className="font-mono text-label-sm text-on-surface-variant">
                            {evt.dateShort}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div
              id="activity-empty"
              className="p-gutter-xl flex flex-col items-center justify-center text-center gap-gutter-sm"
            >
              <span className="font-headline text-headline-md text-on-surface">
                No matching events
              </span>
              <p className="text-body-sm text-on-surface-variant max-w-md">
                No recorded events match the active status, verification, date range, or search criteria.
              </p>
              <button
                id="reset-filters-btn"
                type="button"
                onClick={resetFilters}
                className="mt-gutter-xs px-gutter-md py-gutter-xs rounded-sm bg-primary text-on-primary font-label text-label-md hover:opacity-90 transition-opacity duration-state-change"
              >
                Reset Filters
              </button>
            </div>
          )}
        </section>

        {/* Right: Selected Event Details */}
        <aside
          aria-label="Selected Event Details"
          className="lg:col-span-4 rounded-md bg-surface-container border border-outline-variant p-gutter-md flex flex-col gap-gutter-md"
        >
          {selectedEvent && selectedProvenance ? (
            <>
              <div className="flex items-start justify-between gap-gutter-sm border-b border-outline-variant pb-gutter-sm">
                <div className="flex flex-col gap-gutter-xs min-w-0">
                  <div className="flex flex-wrap items-center gap-gutter-xs">
                    <span
                      className={`inline-flex items-center px-gutter-sm py-0.5 rounded-full font-mono text-label-sm border ${
                        selectedEvent.isBlocked
                          ? 'bg-error-container text-on-error-container border-error/30'
                          : 'bg-primary-container text-on-primary-container border-primary/30'
                      }`}
                    >
                      {selectedEvent.statusLabel}
                    </span>
                    <span className="font-mono text-label-sm text-on-surface-variant">
                      {selectedEvent.id}
                    </span>
                  </div>
                  <h2 className="font-headline text-headline-md text-on-surface break-words">
                    {selectedEvent.title}
                  </h2>
                  <span className="font-mono text-label-sm text-on-surface-variant">
                    {selectedEvent.kind} · {selectedEvent.dateFull}
                  </span>
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-gutter-sm text-body-sm">
                <div className="flex items-baseline justify-between gap-gutter-sm">
                  <dt className="font-mono text-label-sm text-on-surface-variant">Amount</dt>
                  <dd className="font-mono text-label-lg text-on-surface tabular-nums">
                    {selectedEvent.amountXlm} XLM
                  </dd>
                </div>

                <div className="flex flex-col gap-0.5">
                  <dt className="font-mono text-label-sm text-on-surface-variant">
                    Actual recipient
                  </dt>
                  <dd className="font-mono text-label-md text-on-surface break-all">
                    {selectedEvent.recipient}
                  </dd>
                </div>

                <div className="flex flex-col gap-0.5">
                  <dt className="font-mono text-label-sm text-on-surface-variant">
                    Security rule
                  </dt>
                  <dd className="text-body-sm text-on-surface">
                    {selectedEvent.securityRule}
                    {typeof selectedEvent.contractErrorCode === 'number' && (
                      <span className="ml-gutter-xs font-mono text-label-sm text-error">
                        (#{selectedEvent.contractErrorCode}
                        {selectedEvent.contractErrorName
                          ? ` ${selectedEvent.contractErrorName}`
                          : ''}
                        )
                      </span>
                    )}
                  </dd>
                </div>

                <div className="flex flex-col gap-gutter-xs">
                  <dt className="font-mono text-label-sm text-on-surface-variant">
                    Verification stage
                  </dt>
                  <dd>
                    <span
                      className={`inline-flex items-center px-gutter-sm py-0.5 rounded-full border font-mono text-label-sm ${selectedProvenance.badgeClass}`}
                    >
                      {selectedProvenance.detailLabel}
                    </span>
                  </dd>
                </div>

                {selectedProvenance.validTxHash &&
                  typeof selectedEvent.ledger === 'number' &&
                  Number.isFinite(selectedEvent.ledger) && (
                    <div className="flex items-baseline justify-between gap-gutter-sm">
                      <dt className="font-mono text-label-sm text-on-surface-variant">
                        Ledger
                      </dt>
                      <dd className="font-mono text-label-md text-on-surface tabular-nums">
                        #{selectedEvent.ledger}
                      </dd>
                    </div>
                  )}
              </dl>

              <div className="rounded-sm bg-surface-container-low border border-outline-variant p-gutter-sm flex flex-col gap-gutter-xs">
                <span className="font-mono text-label-sm text-on-surface-variant">
                  DECISION EXPLANATION
                </span>
                <p className="text-body-sm text-on-surface">
                  {selectedEvent.explanation}
                </p>
              </div>

              <details
                open
                className="rounded-sm bg-surface-container-low border border-outline-variant p-gutter-sm"
              >
                <summary className="cursor-pointer font-mono text-label-sm text-on-surface-variant select-none">
                  TRANSACTION EVIDENCE
                </summary>
                <div className="mt-gutter-sm flex flex-col gap-gutter-sm text-body-sm">
                  <p className="text-on-surface-variant">
                    {selectedEvent.txEvidenceText}
                  </p>

                  {selectedProvenance.validTxHash ? (
                    <div className="flex flex-col gap-gutter-xs pt-gutter-xs border-t border-outline-variant">
                      <span className="font-mono text-label-sm text-on-surface-variant">
                        Transaction Hash
                      </span>
                      <code className="font-mono text-label-sm text-on-surface break-all bg-surface-container p-gutter-xs rounded-sm border border-outline-variant">
                        {selectedProvenance.validTxHash}
                      </code>
                      <a
                        href={getSafeExplorerUrl(
                          selectedEvent,
                          selectedProvenance.validTxHash,
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-gutter-xs font-label text-label-md text-primary hover:underline self-start"
                      >
                        View on Stellar Expert
                      </a>
                    </div>
                  ) : (
                    <div className="pt-gutter-xs border-t border-outline-variant">
                      <span className="font-mono text-label-sm text-on-surface-variant">
                        {selectedProvenance.noSubmissionReason}
                      </span>
                    </div>
                  )}
                </div>
              </details>
            </>
          ) : (
            <div className="py-gutter-lg flex flex-col gap-gutter-xs text-center">
              <span className="font-headline text-headline-md text-on-surface">
                No event selected
              </span>
              <p className="text-body-sm text-on-surface-variant">
                Adjust or reset filters to inspect event details and verification evidence.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
