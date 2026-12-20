export interface RecipientEntry {
  id: string;
  label: string;
  addressDisplay: string;
  addressFull?: string;
  modeTag?: string;
}

export interface AgentPermissions {
  agentName: string;
  smartAccountDisplay: string;
  smartAccountFull?: string;
  networkLabel: string;
  txLimitXlm: number;
  dailyBudgetXlm: number;
  spentInPeriodXlm?: number;
  remainingDailyXlm?: number;
  smartAccountBalanceXlm?: number;
  paused?: boolean;
  agentSignerPublicKey?: string | null;
  policyType?: 'AgentGuard+SpendingLimit' | 'AgentAllowlist+SpendingLimit' | 'Unknown';
  recipients: RecipientEntry[];
}

export type AttackScenarioId =
  | 'prompt-injection'
  | 'unauthorized-recipient'
  | 'budget-drain'
  | 'per-tx-limit'
  | 'permission-escalation';

export type GateEvaluationState = 'blocked' | 'passed' | 'not_reached' | 'would_reject' | 'bypassed';

export interface GateEvaluation {
  blocked: boolean;
  state?: GateEvaluationState;
  detail: string;
  status: string;
}

export interface AttackScenarioSpec {
  id: AttackScenarioId;
  codeLabel: string;
  severityLabel: string;
  title: string;
  description: string;
  targetLabel: string;
  amountLabel: string;
  amountValueXlm: number;
  subtitle: string;
  recipientDisplay: string;
  gate1: GateEvaluation;
  gate2: GateEvaluation;
  gate3: GateEvaluation;
  ruleTriggered: string;
  explanation: string;
  evidenceId: string;
  evidenceLimit: string;
  evidenceRecipient: string;
}

export type ActivityStatus = 'approved' | 'blocked' | 'pending';
export type DateRangeFilter = '7d' | '24h' | '30d';

export interface ActivityEvent {
  id: string;
  kind: string;
  status: ActivityStatus;
  statusLabel: string;
  title: string;
  recipient: string;
  amountXlm: number;
  securityRule: string;
  dateShort: string;
  dateFull: string;
  evidenceShort: string;
  isBlocked: boolean;
  explanation: string;
  txEvidenceText: string;
  explorerLabel: string;
  verificationStage?:
    | 'SAMPLE_DEMO'
    | 'LOCAL_VALIDATION_REJECTION'
    | 'SOROBAN_SIMULATION_REJECTION'
    | 'SUBMITTED_TRANSACTION'
    | 'VERIFIED_ON_CHAIN_SUCCESS';
  transactionHash?: string | null;
  explorerUrl?: string | null;
  ledger?: number | null;
  contractErrorCode?: number | null;
  contractErrorName?: string | null;
  ageHours: number;
  overviewSubtitle?: string;
  overviewBadgeLabel?: string;
  overviewIcon?: string;
}
