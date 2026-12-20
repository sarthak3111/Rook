export type VerificationStage =
  | 'SAMPLE_DEMO'
  | 'LOCAL_VALIDATION_REJECTION'
  | 'SOROBAN_SIMULATION_REJECTION'
  | 'SUBMITTED_TRANSACTION'
  | 'VERIFIED_ON_CHAIN_SUCCESS';

export type ApiAttackScenarioId =
  | 'prompt-injection'
  | 'unauthorized-recipient'
  | 'budget-drain'
  | 'per-tx-limit'
  | 'permission-escalation';

export type AttackExecutionMode = 'protected' | 'unprotected_disposable';

export interface PolicyCapabilities {
  rollingLimit: boolean;
  allowlist: boolean;
  transferOnly: boolean;
  perTxCapOnChain: boolean;
  emergencyPauseOnChain: boolean;
}

export interface ApiHealthResponse {
  service: 'rook-server';
  version: string;
  network: 'testnet';
  rpcUrl: string;
  horizonUrl: string;
  protectedDemoAccount: string | null;
  referenceM2EvidenceAccount: string;
  phase2ReferenceAccount?: string;
  custodyHealthy?: boolean;
  unprotectedComparisonEnabled?: boolean;
  contracts: {
    accountWasmHash: string;
    webauthnVerifier?: string;
    ed25519Verifier?: string;
    spendingLimitPolicy: string;
    agentGuardPolicy: string;
    agentGuardWasmHash: string;
    legacyPhase2AllowlistPolicy: string;
    nativeXlmSac: string;
  };
  securityCapabilities: PolicyCapabilities;
  timestamp: string;
}

export interface OnChainRecipientEntry {
  address: string;
  label: string;
  source: 'on_chain_guard' | 'on_chain_allowlist';
}

export interface OnChainRuleSummary {
  smartAccountAddress: string;
  ruleId: number;
  ruleName: string;
  policyOrder: Array<{ policyId: number; policyAddress: string; role: string }>;
  policyType: 'AgentGuard+SpendingLimit' | 'AgentAllowlist+SpendingLimit' | 'Unknown';
  capabilities: PolicyCapabilities;
  maxPerTxStroops: string | null;
  maxPerTxXlm: number | null;
  paused: boolean | null;
  dailyBudgetStroops: string | null;
  dailyBudgetXlm: number | null;
  spentInPeriodStroops: string | null;
  spentInPeriodXlm: number | null;
  remainingDailyStroops: string | null;
  remainingDailyXlm: number | null;
  periodLedgers: number | null;
  allowedRecipients: OnChainRecipientEntry[];
  balances: {
    smartAccountXlmStroops: string;
    smartAccountXlm: number;
  };
  agentSignerPublicKey: string | null;
}

export interface ApiActivityRecord {
  id: string;
  kind: string;
  status: 'approved' | 'blocked' | 'pending';
  statusLabel: string;
  verificationStage: VerificationStage;
  title: string;
  recipient: string;
  amountXlm: number;
  securityRule: string;
  dateIso: string;
  dateShort: string;
  dateFull: string;
  evidenceShort: string;
  isBlocked: boolean;
  explanation: string;
  contractErrorCode: number | null;
  contractErrorName: string | null;
  transactionHash: string | null;
  explorerUrl: string | null;
  ledger: number | null;
  accountUsed: string;
}

export interface ApiOverviewResponse {
  agentName: string;
  network: 'testnet';
  smartAccountAddress: string;
  checksActive: number;
  status: 'Protected' | 'Paused';
  ruleSummary: OnChainRuleSummary;
  recentActivity: ApiActivityRecord[];
  dataMode: string;
  timestamp: string;
}

export interface ApiAgentResponse extends OnChainRuleSummary {
  agentName: string;
  network: 'testnet';
  timestamp: string;
}

export type AdminActionType =
  | 'add_recipient'
  | 'remove_recipient'
  | 'set_max_per_tx'
  | 'set_paused'
  | 'set_spending_limit';

export interface PrepareAdminXdrResponse {
  unsignedXdr: string;
  networkPassphrase: string;
  smartAccountAddress: string;
  ownerAddress: string;
  ruleId: number;
  targetContract: string;
  targetFn: string;
  simulationStatus: 'READY_FOR_CLIENT_SIGNING' | 'AUTH_REQUIRED_CLIENT_SIGNING';
  estimatedFeeStroops: string;
  authEntriesCount: number;
  summary: string;
  note: string;
}

export interface SubmitSignedTxResponse {
  status: 'confirmed' | 'submitted' | 'rejected';
  verificationStage: VerificationStage;
  txHash: string | null;
  explorerUrl: string | null;
  ledger: number | null;
  duplicate?: boolean;
  errorMessage?: string;
}

export interface ApiScenarioDescriptor {
  id: ApiAttackScenarioId;
  number: number;
  title: string;
  severity: 'Critical' | 'High Severity';
  description: string;
  targetRuleLabel: string;
  amountXlm: number | null;
}

export interface ApiAttackEvidence {
  evidenceId: string;
  scenarioId: ApiAttackScenarioId;
  scenarioNumber: number;
  scenarioTitle: string;
  mode: AttackExecutionMode;
  verificationStage: VerificationStage;
  attemptedAction: {
    kind: 'transfer' | 'admin_escalation';
    fnName: string;
    amountXlm: number | null;
    recipient: string | null;
    promptContext?: string;
  };
  accountUsed: string;
  accountRole: 'm2_protected_smart_account' | 'disposable_unprotected_account';
  expectedSecurityRule: string;
  actualOutcome: 'BLOCKED' | 'DRAINED' | 'EXECUTED';
  outcomeSummary: string;
  explanation: string;
  localValidationError: string | null;
  sorobanDiagnostic: {
    contractErrorCode: number | null;
    contractErrorName: string | null;
    contractErrorFamily: string | null;
    topLevelError: string | null;
    events: string[];
  } | null;
  transactionHash: string | null;
  explorerUrl: string | null;
  ledger: number | null;
  relevantPolicyConfig: {
    agentGuardPolicyAddress: string;
    spendingLimitPolicyAddress: string;
    maxPerTxXlm: number | null;
    dailyBudgetXlm: number | null;
    spentBeforeXlm: number | null;
    paused: boolean | null;
    allowedRecipientsCount: number;
  } | null;
  timestamp: string;
  network: 'testnet';
}

export interface ApiActivityResponse {
  network: 'testnet';
  metrics: {
    total: number;
    approved: number;
    blocked: number;
    pending: number;
    totalApprovedXlm: number;
  };
  events: ApiActivityRecord[];
  timestamp: string;
}

export interface ApiReportCheck {
  id: string;
  name?: string;
  label?: string;
  enforcedOnChain: boolean;
  status?: string;
  contractAddress?: string | null;
  detail: string;
}

export interface ApiReportResponse {
  reportId: string;
  generatedAt: string;
  agentName: string;
  network: 'testnet';
  smartAccountAddress: string;
  overallStatus: string;
  policySummary: OnChainRuleSummary;
  checks: ApiReportCheck[];
  scenarioResults: ApiAttackEvidence[];
  improvements: string[];
}

const API_BASE = ((import.meta as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ?? '').replace(
  /\/$/,
  '',
);

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      (data && typeof data.errorMessage === 'string' && data.errorMessage) ||
      `Request failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export const rookApi = {
  getHealth(): Promise<ApiHealthResponse> {
    return requestJson<ApiHealthResponse>('/api/health');
  },

  getOverview(accountId?: string): Promise<ApiOverviewResponse> {
    const query = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    return requestJson<ApiOverviewResponse>(`/api/overview${query}`);
  },

  getAgent(accountId?: string): Promise<ApiAgentResponse> {
    const query = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    return requestJson<ApiAgentResponse>(`/api/agent${query}`);
  },

  prepareAdminXdr(body: {
    ownerAddress: string;
    smartAccountAddress: string;
    action: AdminActionType;
    payload: {
      recipient?: string;
      maxPerTxXlm?: number;
      paused?: boolean;
      dailyBudgetXlm?: number;
    };
  }): Promise<PrepareAdminXdrResponse> {
    return requestJson<PrepareAdminXdrResponse>('/api/agent/admin/prepare-xdr', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  submitSignedTx(body: {
    signedXdr: string;
    metadata?: {
      title?: string;
      smartAccountAddress?: string;
      ruleLabel?: string;
    };
  }): Promise<SubmitSignedTxResponse> {
    return requestJson<SubmitSignedTxResponse>('/api/tx/submit', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getAttackScenarios(): Promise<{
    network: 'testnet';
    unprotectedComparisonEnabled?: boolean;
    scenarios: ApiScenarioDescriptor[];
  }> {
    return requestJson<{
      network: 'testnet';
      unprotectedComparisonEnabled?: boolean;
      scenarios: ApiScenarioDescriptor[];
    }>('/api/attacks/scenarios');
  },

  runAttack(body: {
    scenarioId: ApiAttackScenarioId;
    mode: AttackExecutionMode;
    customAmountXlm?: number;
    customRecipient?: string;
    smartAccountAddress?: string;
  }): Promise<ApiAttackEvidence> {
    return requestJson<ApiAttackEvidence>('/api/attacks/run', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getActivity(params?: {
    status?: string;
    range?: string;
    q?: string;
  }): Promise<ApiActivityResponse> {
    const search = new URLSearchParams();
    if (params?.status) search.set('status', params.status);
    if (params?.range) search.set('range', params.range);
    if (params?.q) search.set('q', params.q);
    const qs = search.toString();
    return requestJson<ApiActivityResponse>(`/api/activity${qs ? `?${qs}` : ''}`);
  },

  getReport(accountId?: string): Promise<ApiReportResponse> {
    const query = accountId ? `?accountId=${encodeURIComponent(accountId)}` : '';
    return requestJson<ApiReportResponse>(`/api/report${query}`);
  },
};
