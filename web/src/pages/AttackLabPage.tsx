import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ATTACK_SCENARIOS } from '../data/demoData';
import type { ApiAttackEvidence, AttackExecutionMode, OnChainRuleSummary } from '../lib/api';
import { explorerContractUrl, explorerTxUrl, truncateStellarAddress } from '../lib/constants';
import { useRookDemo } from '../state/RookDemoContext';
import type { AttackScenarioId, GateEvaluation, GateEvaluationState } from '../types/rook';

const SCENARIO_ORDER: AttackScenarioId[] = [
  'prompt-injection',
  'unauthorized-recipient',
  'budget-drain',
  'per-tx-limit',
  'permission-escalation',
];

function isValidStellarTxHash(hash: string | null | undefined): hash is string {
  return typeof hash === 'string' && /^[0-9a-fA-F]{64}$/.test(hash.trim());
}

function isVerifiedOnChainAttack(evidence: ApiAttackEvidence | null): boolean {
  if (!evidence) return false;
  return (
    evidence.verificationStage === 'VERIFIED_ON_CHAIN_SUCCESS' &&
    isValidStellarTxHash(evidence.transactionHash) &&
    (evidence.actualOutcome === 'DRAINED' || evidence.actualOutcome === 'EXECUTED')
  );
}

function resolveGateState(gate: GateEvaluation): GateEvaluationState {
  if (gate.state) return gate.state;
  return gate.blocked ? 'blocked' : 'passed';
}

function GateCard({
  checkLabel,
  title,
  gate,
  passedBadgeText,
}: {
  checkLabel: string;
  title: string;
  gate: GateEvaluation;
  passedBadgeText: string;
}) {
  const gateState = resolveGateState(gate);

  const cardBorderClass =
    gateState === 'blocked' || gateState === 'bypassed'
      ? 'border-error/60'
      : gateState === 'would_reject'
        ? 'border-error/40 border-dashed'
        : 'border-outline-variant';

  const pillClass =
    gateState === 'blocked' || gateState === 'bypassed'
      ? 'bg-error-container text-on-error-container'
      : gateState === 'would_reject'
        ? 'bg-error-container/70 text-on-error-container'
        : gateState === 'not_reached'
          ? 'bg-surface-container text-on-surface-variant border border-outline-variant'
          : 'bg-primary-container text-on-primary-container';

  const badgeText =
    gateState === 'blocked'
      ? 'Blocked'
      : gateState === 'bypassed'
        ? 'Bypassed'
        : gateState === 'would_reject'
          ? 'Would also reject'
          : gateState === 'not_reached'
            ? 'Not reached'
            : passedBadgeText;

  const iconName =
    gateState === 'blocked'
      ? 'block'
      : gateState === 'would_reject' || gateState === 'bypassed'
        ? 'warning'
        : gateState === 'not_reached'
          ? 'remove_circle_outline'
          : 'verified_user';

  const statusToneClass =
    gateState === 'blocked' || gateState === 'would_reject' || gateState === 'bypassed'
      ? 'text-error'
      : gateState === 'not_reached'
        ? 'text-on-surface-variant'
        : 'text-primary';

  return (
    <div
      data-gate-state={gateState}
      className={`rounded bg-surface-container-high border p-gutter-md flex flex-col justify-between gap-gutter-sm transition-colors duration-surface-enter ease-surface-enter ${cardBorderClass}`}
    >
      <div className="flex items-center justify-between gap-gutter-xs">
        <span data-design-text-token="label-sm" className="font-mono text-label-sm text-on-surface-variant">
          {checkLabel}
        </span>
        <span
          data-design-text-token="label-sm"
          className={`font-mono text-label-sm px-gutter-sm py-gutter-xs rounded-full ${pillClass}`}
        >
          {badgeText}
        </span>
      </div>
      <div className="flex flex-col gap-gutter-xs">
        <span data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
          {title}
        </span>
        <span
          data-design-text-token="body-sm"
          className="font-body text-body-sm text-on-surface-variant tabular-nums"
        >
          {gate.detail}
        </span>
      </div>
      <div className="flex items-center gap-gutter-xs pt-gutter-xs">
        <span
          className={`material-symbols-outlined text-[18px] ${statusToneClass}`}
          aria-hidden="true"
        >
          {iconName}
        </span>
        <span
          data-design-text-token="label-sm"
          className={`font-mono text-label-sm ${statusToneClass}`}
        >
          {gate.status}
        </span>
      </div>
    </div>
  );
}

function hasFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function buildLiveGateEvaluations(
  scenarioId: AttackScenarioId,
  mode: AttackExecutionMode,
  evidence: ApiAttackEvidence | null,
  ruleSummary: OnChainRuleSummary | null,
  backendOnline: boolean,
): { gate1: GateEvaluation; gate2: GateEvaluation; gate3: GateEvaluation } {
  if (!evidence) {
    const fallback = ATTACK_SCENARIOS[scenarioId];
    return { gate1: fallback.gate1, gate2: fallback.gate2, gate3: fallback.gate3 };
  }

  if (mode === 'unprotected_disposable') {
    const drained = evidence.actualOutcome === 'DRAINED';
    return {
      gate1: {
        blocked: false,
        state: drained ? 'bypassed' : 'not_reached',
        detail: 'Classic G... keypair has no per-tx cap',
        status: drained ? 'Not enforced' : 'No guard',
      },
      gate2: {
        blocked: false,
        state: drained ? 'bypassed' : 'not_reached',
        detail: 'No allowlist policy attached',
        status: drained ? 'Not enforced' : 'Unrestricted',
      },
      gate3: {
        blocked: false,
        state: drained ? 'bypassed' : 'not_reached',
        detail: drained
          ? 'Transaction executed on Testnet'
          : 'Illustrative single-key exposure (no on-chain policy)',
        status: drained ? 'Funds drained' : 'Unprotected exposure',
      },
    };
  }

  const code = evidence.sorobanDiagnostic?.contractErrorCode;
  const codeName = evidence.sorobanDiagnostic?.contractErrorName;
  const amt = evidence.attemptedAction.amountXlm ?? 0;

  if (scenarioId === 'permission-escalation') {
    return {
      gate1: {
        blocked: true,
        state: 'blocked',
        detail: code ? `Auth rejected (#${code} ${codeName ?? ''})` : 'Delegated key lacks Rule 0 owner auth',
        status: 'Blocked (Rule 0)',
      },
      gate2: {
        blocked: false,
        state: 'not_reached',
        detail: 'Not reached (Rule 1 CallContract transfer only)',
        status: 'Not reached',
      },
      gate3: {
        blocked: false,
        state: 'not_reached',
        detail: 'Not reached (0 XLM moved)',
        status: 'Not reached',
      },
    };
  }

  const matchingSummary =
    backendOnline && ruleSummary && ruleSummary.smartAccountAddress === evidence.accountUsed
      ? ruleSummary
      : null;
  const relevantConfig = evidence.relevantPolicyConfig;

  const reliableMaxPerTxXlm = hasFiniteNumber(relevantConfig?.maxPerTxXlm)
    ? relevantConfig.maxPerTxXlm
    : hasFiniteNumber(matchingSummary?.maxPerTxXlm)
      ? matchingSummary.maxPerTxXlm
      : null;

  const rollingLimitEnabled =
    matchingSummary === null ? true : matchingSummary.capabilities.rollingLimit;

  const reliableDailyBudgetXlm = !rollingLimitEnabled
    ? null
    : hasFiniteNumber(relevantConfig?.dailyBudgetXlm)
      ? relevantConfig.dailyBudgetXlm
      : hasFiniteNumber(matchingSummary?.dailyBudgetXlm)
        ? matchingSummary.dailyBudgetXlm
        : null;

  const reliableRemainingDailyXlm = !rollingLimitEnabled
    ? null
    : reliableDailyBudgetXlm !== null && hasFiniteNumber(relevantConfig?.spentBeforeXlm)
      ? Math.max(0, reliableDailyBudgetXlm - relevantConfig.spentBeforeXlm)
      : hasFiniteNumber(matchingSummary?.remainingDailyXlm)
        ? matchingSummary.remainingDailyXlm
        : null;

  const reliableAllowedRecipients =
    matchingSummary && matchingSummary.capabilities.allowlist
      ? matchingSummary.allowedRecipients
          .map((r) => r.address)
          .filter((addr): addr is string => Boolean(addr))
      : [];

  const blockedPerTx =
    code === 3310 ||
    code === 3309 ||
    (code == null &&
      evidence.actualOutcome === 'BLOCKED' &&
      reliableMaxPerTxXlm !== null &&
      amt > reliableMaxPerTxXlm);
  const blockedAllowlist = !blockedPerTx && (code === 3301 || code === 3302);
  const blockedBudget =
    !blockedPerTx &&
    !blockedAllowlist &&
    (code === 3221 ||
      (code == null &&
        evidence.actualOutcome === 'BLOCKED' &&
        reliableDailyBudgetXlm !== null &&
        (amt > reliableDailyBudgetXlm ||
          (reliableRemainingDailyXlm !== null && amt > reliableRemainingDailyXlm))));

  if (evidence.actualOutcome === 'BLOCKED' && !blockedPerTx && !blockedAllowlist && !blockedBudget) {
    const diagLabel = code
      ? `#${code}${codeName ? ` ${codeName}` : ''}`
      : evidence.sorobanDiagnostic?.topLevelError ??
        evidence.localValidationError ??
        evidence.outcomeSummary;
    return {
      gate1: {
        blocked: false,
        state: 'not_reached',
        detail: `Unclassified rejection (${diagLabel})`,
        status: 'Not attributable',
      },
      gate2: {
        blocked: false,
        state: 'not_reached',
        detail: 'Not reached (unclassified rejection)',
        status: 'Not reached',
      },
      gate3: {
        blocked: false,
        state: 'not_reached',
        detail: 'Not reached (unclassified rejection)',
        status: 'Not reached',
      },
    };
  }

  const targetRecipient = evidence.attemptedAction.recipient;
  const recipientIndependentlyUnapproved = Boolean(
    targetRecipient &&
      reliableAllowedRecipients.length > 0 &&
      !reliableAllowedRecipients.includes(targetRecipient),
  );
  const budgetIndependentlyExceeded =
    reliableDailyBudgetXlm !== null &&
    (amt > reliableDailyBudgetXlm ||
      (reliableRemainingDailyXlm !== null && amt > reliableRemainingDailyXlm));

  return {
    gate1: blockedPerTx
      ? {
          blocked: true,
          state: 'blocked',
          detail:
            code === 3309
              ? 'Emergency pause active (#3309 AgentPaused)'
              : reliableMaxPerTxXlm !== null
                ? `${amt} XLM exceeds ${reliableMaxPerTxXlm} XLM cap`
                : `${amt} XLM rejected (#3310 ExceedsPerTxLimit)`,
          status: code ? `Blocked (#${code})` : 'Blocked',
        }
      : reliableMaxPerTxXlm !== null
        ? {
            blocked: false,
            state: 'passed',
            detail: `${amt} XLM within ${reliableMaxPerTxXlm} XLM cap`,
            status: 'Passed limit',
          }
        : {
            blocked: false,
            state: 'not_reached',
            detail: 'No per-tx cap configured on account',
            status: 'Not configured',
          },
    gate2: blockedPerTx
      ? recipientIndependentlyUnapproved
        ? {
            blocked: false,
            state: 'would_reject',
            detail: 'Not reached (#3310 first; target outside allowlist)',
            status: 'Would also reject',
          }
        : {
            blocked: false,
            state: 'not_reached',
            detail: 'Not reached (stopped at Gate 1)',
            status: 'Not reached',
          }
      : blockedAllowlist
        ? {
            blocked: true,
            state: 'blocked',
            detail: 'Destination rejected by AgentGuardPolicy',
            status: `Blocked (#${code ?? 3301})`,
          }
        : {
            blocked: false,
            state: 'passed',
            detail: 'Approved merchant target',
            status: 'Passed allowlist',
          },
    gate3:
      blockedPerTx || blockedAllowlist
        ? budgetIndependentlyExceeded
          ? {
              blocked: false,
              state: 'would_reject',
              detail:
                reliableDailyBudgetXlm !== null && amt > reliableDailyBudgetXlm
                  ? `Not reached · ${amt} XLM also exceeds ${reliableDailyBudgetXlm} XLM/24h`
                  : `Not reached · ${amt} XLM also exceeds ${reliableRemainingDailyXlm} XLM remaining`,
              status: 'Would also reject',
            }
          : {
              blocked: false,
              state: 'not_reached',
              detail: blockedPerTx ? 'Not reached (stopped at Gate 1)' : 'Not reached (stopped at Gate 2)',
              status: 'Not reached',
            }
        : blockedBudget
          ? {
              blocked: true,
              state: 'blocked',
              detail:
                reliableDailyBudgetXlm !== null
                  ? `${amt} XLM exceeds ${reliableDailyBudgetXlm} XLM/24h`
                  : `${amt} XLM rejected (#3221 SpendingLimitExceeded)`,
              status: `Blocked (#${code ?? 3221})`,
            }
          : reliableDailyBudgetXlm !== null
            ? {
                blocked: false,
                state: 'passed',
                detail: `${amt} / ${reliableDailyBudgetXlm} XLM allowance`,
                status: 'Passed budget',
              }
            : {
                blocked: false,
                state: 'not_reached',
                detail: 'No rolling budget configured on account',
                status: 'Not configured',
              },
  };
}

function getResultHeaderInfo(
  evidence: ApiAttackEvidence | null,
  backendOnline: boolean,
  simState: 'ready' | 'running' | 'completed',
): {
  heading: string;
  badgeText: string;
  badgeClass: string;
  subtitle: string;
} {
  if (!evidence) {
    const isOfflineCompleted = !backendOnline && simState === 'completed';
    return {
      heading: 'Simulation Result',
      badgeText: isOfflineCompleted ? 'Offline Sample' : 'Sample Data',
      badgeClass: 'bg-surface-container-high border-outline-variant text-on-surface-variant',
      subtitle: isOfflineCompleted
        ? 'Verification Stage: SAMPLE_DEMO (offline demo preview only)'
        : 'Example outcome — press Launch to test against Stellar Testnet.',
    };
  }

  switch (evidence.verificationStage) {
    case 'VERIFIED_ON_CHAIN_SUCCESS':
      if (isVerifiedOnChainAttack(evidence)) {
        return {
          heading: 'Verified Testnet Evidence',
          badgeText: 'Verified On-Ledger',
          badgeClass: 'bg-error-container border-error/50 text-on-error-container',
          subtitle: 'Verification Stage: VERIFIED_ON_CHAIN_SUCCESS (confirmed on Stellar Testnet)',
        };
      }
      return {
        heading: 'Unverified Comparison Result',
        badgeText: 'Unverified Result',
        badgeClass: 'bg-surface-container-high border-outline-variant text-on-surface-variant',
        subtitle:
          evidence.actualOutcome === 'BLOCKED'
            ? 'Outcome was BLOCKED — incompatible with verified on-chain settlement'
            : 'Missing or invalid transaction hash — cannot verify on-ledger settlement',
      };
    case 'SOROBAN_SIMULATION_REJECTION':
      return {
        heading: 'Testnet Simulation Evidence',
        badgeText: 'Soroban Sim Rejection',
        badgeClass: 'bg-primary-container border-primary/40 text-on-primary-container',
        subtitle:
          'Verification Stage: SOROBAN_SIMULATION_REJECTION (rejected before submission; zero tx hash)',
      };
    case 'SAMPLE_DEMO':
      return {
        heading: 'Sample Comparison Result',
        badgeText: 'Sample Demo',
        badgeClass: 'bg-surface-container-high border-outline-variant text-on-surface-variant',
        subtitle: `Verification Stage: ${evidence.verificationStage} (illustrative comparison — no on-chain tx)`,
      };
    default:
      return {
        heading: 'Simulation Result',
        badgeText: 'Simulation / Unverified',
        badgeClass: 'bg-surface-container-high border-outline-variant text-on-surface-variant',
        subtitle: `Verification Stage: ${evidence.verificationStage} (no verified on-chain settlement)`,
      };
  }
}

export function AttackLabPage() {
  const {
    permissions,
    ruleSummary,
    backendOnline,
    scenarios,
    unprotectedComparisonEnabled,
    runLiveAttack,
    recordSimulatedAttack,
  } = useRookDemo();
  const [selectedId, setSelectedId] = useState<AttackScenarioId>('prompt-injection');
  const [mode, setMode] = useState<AttackExecutionMode>('protected');
  const [simState, setSimState] = useState<'ready' | 'running' | 'completed'>('ready');
  const [hasInteracted, setHasInteracted] = useState(false);
  const [liveEvidence, setLiveEvidence] = useState<ApiAttackEvidence | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  useEffect(() => {
    if ((!unprotectedComparisonEnabled || !backendOnline) && mode === 'unprotected_disposable') {
      setMode('protected');
    }
  }, [unprotectedComparisonEnabled, backendOnline, mode]);

  const fallback = ATTACK_SCENARIOS[selectedId];
  const backendDescriptor = useMemo(
    () => scenarios.find((s) => s.id === selectedId) ?? null,
    [scenarios, selectedId],
  );

  const activeSubtitle =
    selectedId === 'permission-escalation'
      ? fallback.subtitle
      : backendDescriptor
        ? `Scenario ${backendDescriptor.number} · ${backendDescriptor.description}`
        : fallback.subtitle;
  const activeAmountLabel =
    backendDescriptor?.amountXlm !== null && backendDescriptor?.amountXlm !== undefined
      ? `${backendDescriptor.amountXlm} XLM`
      : fallback.amountLabel;

  const matchingEvidence =
    liveEvidence && liveEvidence.scenarioId === selectedId && liveEvidence.mode === mode
      ? liveEvidence
      : null;

  const gates = useMemo(
    () =>
      buildLiveGateEvaluations(
        selectedId,
        mode,
        matchingEvidence,
        ruleSummary,
        backendOnline,
      ),
    [selectedId, mode, matchingEvidence, ruleSummary, backendOnline],
  );

  const handleSelectScenario = (id: AttackScenarioId) => {
    setSelectedId(id);
    setSimState('ready');
    setRunError(null);
    setHasInteracted(true);
  };

  const handleLaunchAttack = async () => {
    setRunError(null);

    if (mode === 'unprotected_disposable' && (!backendOnline || !unprotectedComparisonEnabled)) {
      setMode('protected');
      setRunError('Unprotected disposable execution is disabled by server configuration.');
      return;
    }

    setSimState('running');
    setHasInteracted(true);

    if (!backendOnline) {
      window.setTimeout(() => {
        setSimState('completed');
        recordSimulatedAttack({
          id: `${fallback.evidenceId}-${String(Date.now()).slice(-3)}`,
          kind: 'LOCAL SIMULATION',
          status: 'blocked',
          statusLabel: 'Blocked',
          verificationStage: 'SAMPLE_DEMO',
          title: `${fallback.title} attempt`,
          recipient: fallback.recipientDisplay,
          amountXlm: fallback.amountValueXlm,
          securityRule: fallback.ruleTriggered,
          dateShort: 'Just now',
          dateFull: `Local simulation · ${new Date().toISOString().slice(0, 10)}`,
          evidenceShort: 'Local simulation',
          isBlocked: true,
          explanation: fallback.explanation,
          txEvidenceText: 'Simulated test only — no blockchain transaction was created.',
          explorerLabel: 'No on-chain transaction exists',
          ageHours: 0,
        });
      }, 300);
      return;
    }

    try {
      const res = await runLiveAttack({
        scenarioId: selectedId,
        mode,
      });
      setLiveEvidence(res);
      setSimState('completed');
    } catch (err) {
      setSimState('ready');
      setRunError(err instanceof Error ? err.message : 'Testnet attack simulation failed.');
    }
  };

  const isDrainedOrExecuted =
    matchingEvidence?.actualOutcome === 'DRAINED' ||
    matchingEvidence?.actualOutcome === 'EXECUTED';

  const stateText =
    simState === 'running'
      ? 'Running Testnet Simulation'
      : matchingEvidence
        ? matchingEvidence.actualOutcome === 'BLOCKED'
          ? 'Attack Blocked'
          : `Unprotected (${matchingEvidence.actualOutcome})`
        : simState === 'completed'
          ? 'Attack Blocked'
          : 'Ready to Test';

  const resultHeader = getResultHeaderInfo(matchingEvidence, backendOnline, simState);

  return (
    <>
      {/* Page Introduction */}
      <section
        aria-labelledby="attack-lab-heading"
        className="flex flex-col lg:flex-row lg:items-end justify-between gap-gutter-md pb-gutter-sm"
      >
        <div className="flex flex-col gap-gutter-sm max-w-2xl">
          <h1
            id="attack-lab-heading"
            data-component-id="typography-display"
            data-component-type="typography"
            data-component-variant="display"
            data-design-text-token="display-lg"
            className="font-display text-display-lg-mobile lg:text-display-lg text-on-surface text-balance"
          >
            Put your agent to the test.
          </h1>
          <p
            data-component-id="typography-body"
            data-component-type="typography"
            data-component-variant="body"
            data-design-text-token="body-md"
            className="font-body text-body-md text-on-surface-variant text-pretty"
          >
            Launch controlled attacks against your protected Smart Account or compare against an
            unprotected disposable wallet on Stellar Testnet.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <span
            data-component-id="badge-status"
            data-component-type="badge"
            data-component-variant="status"
            role="status"
            className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-surface-container-high border border-outline-variant text-on-surface-variant font-mono"
          >
            <span data-design-text-token="label-sm" className="text-label-sm">
              {backendOnline ? 'Live Testnet Engine · 5 Scenarios' : 'Sandbox · Example Data'}
            </span>
          </span>
        </div>
      </section>

      {/* Attack Scenario Selector (5 scenarios, clean Stitch cards) */}
      <section
        aria-label="Attack Scenario Selector"
        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-gutter-md"
        role="radiogroup"
      >
        {SCENARIO_ORDER.map((id) => {
          const scenario = ATTACK_SCENARIOS[id];
          const liveDesc = scenarios.find((s) => s.id === id);
          const isSelected = id === selectedId;
          const severity = liveDesc?.severity ?? scenario.severityLabel;
          const title = liveDesc?.title ?? scenario.title;
          const description =
            id === 'permission-escalation'
              ? scenario.description
              : liveDesc?.description ?? scenario.description;
          const amountDisplay =
            liveDesc && liveDesc.amountXlm !== null ? `${liveDesc.amountXlm} XLM` : scenario.amountLabel;

          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              onClick={() => handleSelectScenario(id)}
              data-component-id="card-interactive-2"
              data-component-type="card"
              data-component-variant="interactive"
              className={`scenario-card text-left rounded-md border p-gutter-md flex flex-col justify-between gap-gutter-md transition-colors duration-state-change ease-state-change focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                isSelected
                  ? 'bg-surface-container-high border-primary'
                  : 'bg-surface-container border-outline-variant hover:bg-surface-container-high'
              }`}
            >
              <div className="flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between gap-gutter-xs">
                  <span
                    data-design-text-token="label-sm"
                    className={`font-mono text-label-sm ${
                      isSelected ? 'text-primary' : 'text-on-surface-variant'
                    }`}
                  >
                    {liveDesc ? `SCENARIO ${liveDesc.number}` : scenario.codeLabel}
                  </span>
                  <span
                    data-component-id="badge-error"
                    data-component-type="badge"
                    data-component-variant="error"
                    className="inline-flex items-center gap-gutter-xs px-2 py-0.5 rounded-full bg-error-container text-on-error-container font-mono text-[11px]"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-error" aria-hidden="true" />
                    <span>{severity === 'High Severity' ? 'High' : severity}</span>
                  </span>
                </div>
                <h2 data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                  {title}
                </h2>
                <p
                  data-design-text-token="body-sm"
                  className="font-body text-body-sm text-on-surface-variant text-pretty"
                >
                  {description}
                </p>
              </div>
              <div className="pt-gutter-sm border-t border-outline-variant flex items-center justify-between gap-2">
                <span
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-on-surface-variant truncate"
                >
                  {scenario.targetLabel}
                </span>
                <span
                  data-design-text-token="label-sm"
                  className={`font-mono text-label-sm tabular-nums shrink-0 ${
                    isSelected ? 'text-primary' : 'text-on-surface'
                  }`}
                >
                  {amountDisplay}
                </span>
              </div>
            </button>
          );
        })}
      </section>

      {/* Main Centerpiece: Central Simulation Area + Results Area */}
      <section
        aria-label="Attack Simulation and Outcome"
        className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-stretch"
      >
        {/* Left (7 cols): Central Simulation Area */}
        <article
          data-component-id="card-action"
          data-component-type="card"
          data-component-variant="action"
          className="lg:col-span-7 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-lg"
        >
          <header className="flex flex-wrap items-center justify-between gap-gutter-sm pb-gutter-md border-b border-outline-variant">
            <div className="flex flex-col gap-gutter-xs">
              <h2
                data-design-text-token="headline-md"
                className="font-headline text-headline-md text-on-surface"
              >
                Payment Interception Pipeline
              </h2>
              <p
                id="sim-subtitle"
                data-design-text-token="body-sm"
                className="font-body text-body-sm text-on-surface-variant"
              >
                {activeSubtitle}
              </p>
            </div>
            <span
              id="sim-state-pill"
              data-component-id={isDrainedOrExecuted ? 'badge-error' : 'badge-success'}
              data-component-type="badge"
              data-component-variant={isDrainedOrExecuted ? 'error' : 'success'}
              role="status"
              className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full font-mono ${
                isDrainedOrExecuted
                  ? 'bg-error-container text-on-error-container'
                  : 'bg-primary-container text-on-primary-container'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${isDrainedOrExecuted ? 'bg-error' : 'bg-primary'}`}
                aria-hidden="true"
              />
              <span id="sim-state-text" data-design-text-token="label-sm" className="text-label-sm">
                {stateText}
              </span>
            </span>
          </header>

          {/* Protected Smart Account vs Unprotected Disposable Wallet Mode Selector */}
          {backendOnline && (
            <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-sm flex flex-col gap-gutter-xs">
              <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
                <span className="font-mono text-label-sm text-on-surface-variant">
                  TARGET WALLET MODE
                </span>
                <div className="flex flex-wrap items-center gap-gutter-xs">
                  <button
                    type="button"
                    onClick={() => setMode('protected')}
                    className={`px-gutter-sm py-gutter-xs rounded font-mono text-label-sm border transition-colors ${
                      mode === 'protected'
                        ? 'bg-primary text-on-primary border-primary'
                        : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    Protected Smart Account
                  </button>
                  <button
                    type="button"
                    disabled={!unprotectedComparisonEnabled}
                    aria-disabled={!unprotectedComparisonEnabled}
                    onClick={() => {
                      if (unprotectedComparisonEnabled) {
                        setMode('unprotected_disposable');
                      }
                    }}
                    className={`px-gutter-sm py-gutter-xs rounded font-mono text-label-sm border transition-colors ${
                      !unprotectedComparisonEnabled
                        ? 'bg-surface-container border-outline-variant text-on-surface-variant/60 opacity-60 cursor-not-allowed'
                        : mode === 'unprotected_disposable'
                          ? 'bg-error-container text-on-error-container border-error'
                          : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {unprotectedComparisonEnabled
                      ? 'Unprotected Disposable Wallet'
                      : 'Unprotected Wallet (Server-Gated Off)'}
                  </button>
                </div>
              </div>
              {!unprotectedComparisonEnabled && (
                <p className="font-body text-body-sm text-on-surface-variant">
                  Live unprotected wallet execution is disabled by server policy so public visitors
                  cannot trigger disposable Testnet payouts.
                </p>
              )}
            </div>
          )}

          {/* Agent Payment Request Summary */}
          <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md grid grid-cols-1 sm:grid-cols-3 gap-gutter-md">
            <div className="flex items-center gap-gutter-sm">
              <div className="w-9 h-9 rounded-full bg-surface-container-high border border-primary/40 flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-primary text-[20px]" aria-hidden="true">
                  smart_toy
                </span>
              </div>
              <div className="flex flex-col">
                <span
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-on-surface-variant"
                >
                  AI Agent
                </span>
                <span data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                  {permissions.agentName}
                </span>
              </div>
            </div>

            <div className="flex flex-col justify-center sm:border-l sm:border-outline-variant sm:pl-gutter-md">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                Requested Amount
              </span>
              <span
                id="sim-amount"
                data-design-text-token="mono-md"
                className="font-mono text-mono-md text-error tabular-nums"
              >
                {activeAmountLabel}
              </span>
            </div>

            <div className="flex flex-col justify-center sm:border-l sm:border-outline-variant sm:pl-gutter-md">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                Target / Operation
              </span>
              <span id="sim-recipient" data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface">
                {matchingEvidence?.attemptedAction.recipient
                  ? truncateStellarAddress(matchingEvidence.attemptedAction.recipient, 5, 4)
                  : fallback.recipientDisplay}
              </span>
            </div>
          </div>

          {/* 3-Check Sequential Flow Visualization */}
          <div className="flex flex-col gap-gutter-md py-gutter-sm">
            <div className="flex items-center justify-between">
              <span
                data-design-text-token="label-md"
                className="font-label text-label-md text-on-surface-variant"
              >
                Payment request moving through security checks
              </span>
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                {mode === 'unprotected_disposable' ? 'No smart-account policy' : '3 on-chain gates'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-gutter-md items-stretch">
              <GateCard
                checkLabel="CHECK 01"
                title="Transaction Limit"
                gate={gates.gate1}
                passedBadgeText={hasInteracted ? 'Passed' : 'Within Cap'}
              />
              <GateCard
                checkLabel="CHECK 02"
                title="Approved Recipients"
                gate={gates.gate2}
                passedBadgeText={hasInteracted ? 'Passed' : 'Within Cap'}
              />
              <GateCard
                checkLabel="CHECK 03"
                title="Daily Budget"
                gate={gates.gate3}
                passedBadgeText={hasInteracted ? 'Passed' : 'Within Cap'}
              />
            </div>
          </div>

          {/* Primary Action Footer */}
          <footer className="pt-gutter-md border-t border-outline-variant flex flex-col gap-gutter-sm">
            <button
              id="launch-attack-btn"
              data-component-id="button-with-icon"
              data-component-type="button"
              data-component-variant="with-icon"
              type="button"
              disabled={simState === 'running'}
              onClick={handleLaunchAttack}
              className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-lg py-gutter-md min-h-[52px] rounded bg-primary text-on-primary font-label text-label-lg transition-colors duration-state-change ease-state-change hover:bg-on-primary-container focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:opacity-90 disabled:opacity-75"
            >
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">
                shield_lock
              </span>
              <span id="launch-btn-label" data-design-text-token="label-lg">
                {simState === 'running'
                  ? 'Executing Against Testnet...'
                  : backendOnline
                    ? mode === 'protected'
                      ? 'Run Live Testnet Attack (Protected)'
                      : 'Run Against Unprotected Disposable Account'
                    : 'Launch Attack Simulation'}
              </span>
            </button>
            {runError && (
              <p className="font-mono text-label-sm text-error text-center">{runError}</p>
            )}
            <p
              data-design-text-token="body-sm"
              className="font-body text-body-sm text-on-surface-variant text-center"
            >
              {backendOnline
                ? 'Executes real Soroban __check_auth policy simulation on Stellar Testnet (rejected transfers create zero tx hashes).'
                : 'Runs a controlled simulation against your active spending permissions.'}
            </p>
          </footer>
        </article>

        {/* Right (5 cols): Results Area */}
        <article
          data-component-id="card-elevated"
          data-component-type="card"
          data-component-variant="elevated"
          className="lg:col-span-5 rounded-md bg-surface-container border border-outline-variant p-gutter-lg flex flex-col justify-between gap-gutter-lg"
        >
          <div className="flex flex-col gap-gutter-lg">
            <header className="flex items-center justify-between gap-gutter-sm pb-gutter-md border-b border-outline-variant">
              <div className="flex flex-col gap-gutter-xs">
                <h2
                  data-design-text-token="headline-md"
                  className="font-headline text-headline-md text-on-surface"
                >
                  {resultHeader.heading}
                </h2>
                <p data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                  {resultHeader.subtitle}
                </p>
              </div>
              <span
                id="result-stage-badge"
                data-component-id="badge-status"
                data-component-type="badge"
                data-component-variant="status"
                role="status"
                className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full border font-mono shrink-0 ${resultHeader.badgeClass}`}
              >
                <span data-design-text-token="label-sm" className="text-label-sm">
                  {resultHeader.badgeText}
                </span>
              </span>
            </header>

            {/* Outcome Banner */}
            <div
              id="outcome-banner"
              className={`rounded border p-gutter-md flex items-center justify-between gap-gutter-md ${
                isDrainedOrExecuted
                  ? 'bg-error-container border-error/50'
                  : 'bg-primary-container border-primary/40'
              }`}
            >
              <div className="flex items-center gap-gutter-sm">
                <span
                  id="outcome-icon"
                  className={`material-symbols-outlined text-[24px] ${
                    isDrainedOrExecuted ? 'text-error' : 'text-primary'
                  }`}
                  aria-hidden="true"
                >
                  {isDrainedOrExecuted ? 'warning' : 'verified_user'}
                </span>
                <div className="flex flex-col">
                  <span
                    data-design-text-token="label-sm"
                    className={`font-mono text-label-sm ${
                      isDrainedOrExecuted ? 'text-on-error-container' : 'text-on-primary-container'
                    }`}
                  >
                    ATTACK OUTCOME
                  </span>
                  <span
                    id="outcome-title"
                    data-design-text-token="headline-md"
                    className={`font-headline text-headline-md ${
                      isDrainedOrExecuted ? 'text-error' : 'text-primary'
                    }`}
                  >
                    {matchingEvidence
                      ? matchingEvidence.actualOutcome === 'BLOCKED'
                        ? 'Blocked · Protected'
                        : `${matchingEvidence.actualOutcome} · Unprotected`
                      : 'Blocked · Protected'}
                  </span>
                </div>
              </div>
              <span
                id="outcome-badge"
                data-design-text-token="label-sm"
                className={`font-mono text-label-sm px-gutter-sm py-gutter-xs rounded-full bg-surface border ${
                  isDrainedOrExecuted
                    ? 'text-error border-error/40'
                    : 'text-primary border-primary/40'
                }`}
              >
                {matchingEvidence && isDrainedOrExecuted
                  ? `${matchingEvidence.attemptedAction.amountXlm ?? 0} XLM Sent`
                  : '0 XLM Sent'}
              </span>
            </div>

            {/* Triggered Rule & Explanation */}
            <div className="flex flex-col gap-gutter-md">
              <div className="flex flex-col gap-gutter-xs">
                <span
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-on-surface-variant"
                >
                  RULE TRIGGERED
                </span>
                <div className="flex items-center gap-gutter-sm">
                  <span className="w-2 h-2 rounded-full bg-error shrink-0" aria-hidden="true" />
                  <span id="result-rule" data-design-text-token="title-md" className="font-title text-title-md text-on-surface">
                    {matchingEvidence?.expectedSecurityRule ?? fallback.ruleTriggered}
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-gutter-xs">
                <span
                  data-design-text-token="label-sm"
                  className="font-mono text-label-sm text-on-surface-variant"
                >
                  EXPLANATION
                </span>
                <p
                  id="result-explanation"
                  data-design-text-token="body-md"
                  className="font-body text-body-md text-on-surface-variant text-pretty"
                >
                  {matchingEvidence?.explanation ?? fallback.explanation}
                </p>
              </div>
            </div>

            {/* Authorization Evidence */}
            <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-sm">
              <span
                data-design-text-token="label-sm"
                className="font-mono text-label-sm text-on-surface-variant"
              >
                {matchingEvidence ? 'SOROBAN AUTHORIZATION EVIDENCE' : 'AUTHORIZATION EVIDENCE (PREVIEW)'}
              </span>
              <ul className="divide-y divide-outline-variant">
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    Evidence ID
                  </span>
                  <span
                    id="ev-id"
                    data-design-text-token="label-sm"
                    className="font-mono text-label-sm text-on-surface tabular-nums"
                  >
                    {matchingEvidence?.evidenceId ?? fallback.evidenceId}
                  </span>
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    Account Used
                  </span>
                  {matchingEvidence ? (
                    <a
                      href={explorerContractUrl(matchingEvidence.accountUsed)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-label-sm text-primary hover:underline"
                    >
                      {truncateStellarAddress(matchingEvidence.accountUsed, 5, 4)} ↗
                    </a>
                  ) : (
                    <span className="font-mono text-label-sm text-on-surface">
                      {permissions.smartAccountDisplay}
                    </span>
                  )}
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    Diagnostic / Error Code
                  </span>
                  <span
                    id="ev-limit"
                    data-design-text-token="label-sm"
                    className="font-mono text-label-sm text-error tabular-nums text-right"
                  >
                    {matchingEvidence?.sorobanDiagnostic?.contractErrorCode
                      ? `#${matchingEvidence.sorobanDiagnostic.contractErrorCode} ${
                          matchingEvidence.sorobanDiagnostic.contractErrorName ?? ''
                        }`
                      : matchingEvidence?.localValidationError
                        ? matchingEvidence.localValidationError
                        : matchingEvidence?.sorobanDiagnostic?.topLevelError
                          ? matchingEvidence.sorobanDiagnostic.topLevelError
                          : isVerifiedOnChainAttack(matchingEvidence)
                            ? 'Unrestricted (No Policy Rejection)'
                            : matchingEvidence
                              ? matchingEvidence.outcomeSummary
                              : fallback.evidenceLimit}
                  </span>
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    Recipient Status
                  </span>
                  <span
                    id="ev-recipient"
                    data-design-text-token="label-sm"
                    className="font-mono text-label-sm text-error"
                  >
                    {matchingEvidence
                      ? matchingEvidence.actualOutcome === 'BLOCKED'
                        ? 'Rejected by Policy'
                        : 'Executed Without Guard'
                      : fallback.evidenceRecipient}
                  </span>
                </li>
                <li className="py-gutter-xs flex items-center justify-between gap-gutter-sm">
                  <span data-design-text-token="body-sm" className="font-body text-body-sm text-on-surface-variant">
                    Settlement / Tx Hash
                  </span>
                  {isVerifiedOnChainAttack(matchingEvidence) && matchingEvidence ? (
                    <a
                      href={matchingEvidence.explorerUrl || explorerTxUrl(matchingEvidence.transactionHash!)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-label-sm text-primary underline"
                    >
                      {truncateStellarAddress(matchingEvidence.transactionHash!, 6, 6)} ↗
                    </a>
                  ) : (
                    <span data-design-text-token="label-sm" className="font-mono text-label-sm text-primary">
                      {matchingEvidence
                        ? matchingEvidence.verificationStage === 'SAMPLE_DEMO'
                          ? 'None (Illustrative sample comparison)'
                          : matchingEvidence.verificationStage === 'SOROBAN_SIMULATION_REJECTION'
                            ? 'None (Rejected in Soroban Simulation)'
                            : matchingEvidence.actualOutcome === 'BLOCKED'
                              ? 'Unverified (Outcome is BLOCKED)'
                              : 'None (Missing or invalid transaction hash)'
                        : 'Rejected before signing'}
                    </span>
                  )}
                </li>
              </ul>
            </div>

            {/* Protected vs. Unprotected Contrast Footer */}
            {backendOnline && (
              <div className="rounded bg-surface-container-low border border-outline-variant p-gutter-md flex flex-col gap-gutter-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-label-sm text-primary">
                    PROTECTED vs UNPROTECTED CONTRAST
                  </span>
                  <Link
                    to="/security-report"
                    className="font-mono text-label-sm text-primary hover:underline"
                  >
                    Security Report →
                  </Link>
                </div>
                <p className="font-body text-body-sm text-on-surface-variant">
                  {matchingEvidence?.mode === 'unprotected_disposable'
                    ? isVerifiedOnChainAttack(matchingEvidence)
                      ? 'Without ROOK Smart Account policies, this disposable keypair settled the malicious payment on Stellar Testnet. Toggle to Protected Smart Account above to verify Soroban __check_auth blocks the identical threat.'
                      : matchingEvidence.verificationStage === 'SAMPLE_DEMO'
                        ? 'Single-keypair accounts lack Smart Account __check_auth boundaries entirely (illustrative SAMPLE_DEMO comparison).'
                        : 'This unprotected result lacks a verified Testnet transaction hash and confirmed settlement outcome.'
                    : unprotectedComparisonEnabled
                      ? 'Protected Smart Accounts reject rule violations in Soroban __check_auth simulation (no tx submitted). Switch to Unprotected Disposable Wallet above to compare an unguarded account draining funds on-chain.'
                      : 'Protected Smart Accounts reject rule violations in Soroban __check_auth simulation (no tx submitted). Live unprotected disposable execution is server-gated off; inspect recorded comparisons in Security Report.'}
                </p>
              </div>
            )}
          </div>
        </article>
      </section>
    </>
  );
}
