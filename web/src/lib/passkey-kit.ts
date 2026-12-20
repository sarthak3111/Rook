import { Address, Keypair, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  LEDGERS_PER_DAY,
  LocalStorageAdapter,
  SmartAccountKit,
  createCallContractContext,
  createDefaultContext,
  createDelegatedSigner,
  createSpendingLimitParams,
  xlmToStroops,
} from 'smart-account-kit';
import {
  DEFAULT_TESTNET_CONTRACTS,
  TESTNET_FRIENDBOT_URL,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
} from './constants';
import {
  SANDBOX_SPONSOR_STORAGE_KEY,
  loadSavedPasskeySession,
  savePasskeySession,
  type PasskeyKitContracts,
  type PasskeySandboxSession,
} from './wallet-storage';

export {
  loadSavedPasskeySession,
  savePasskeySession,
  type PasskeyKitContracts,
  type PasskeySandboxSession,
};

function getSponsorKeypair(): { keypair: Keypair; secret: string; publicKey: string } {
  const existing = window.sessionStorage.getItem(SANDBOX_SPONSOR_STORAGE_KEY);
  if (existing) {
    try {
      const kp = Keypair.fromSecret(existing);
      return { keypair: kp, secret: existing, publicKey: kp.publicKey() };
    } catch {
      // Regenerate below if invalid
    }
  }
  const fresh = Keypair.random();
  window.sessionStorage.setItem(SANDBOX_SPONSOR_STORAGE_KEY, fresh.secret());
  return { keypair: fresh, secret: fresh.secret(), publicKey: fresh.publicKey() };
}

async function ensureFriendbotFunded(publicKey: string): Promise<void> {
  const check = await fetch(`https://horizon-testnet.stellar.org/accounts/${publicKey}`);
  if (check.ok) return;

  const fb = await fetch(`${TESTNET_FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
  if (!fb.ok) {
    const body = await fb.text().catch(() => '');
    throw new Error(`Testnet Friendbot funding failed (${fb.status}): ${body.slice(0, 120)}`);
  }
}

export function encodeGuardInstallScVal(params: {
  allowedRecipients: string[];
  maxPerTxXlm: number;
  paused?: boolean;
}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('allowed_recipients'),
      val: xdr.ScVal.scvVec(params.allowedRecipients.map((addr) => new Address(addr).toScVal())),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('max_per_tx'),
      val: nativeToScVal(xlmToStroops(params.maxPerTxXlm), { type: 'i128' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('paused'),
      val: xdr.ScVal.scvBool(Boolean(params.paused ?? false)),
    }),
  ]);
}

function createKitInstance(
  contracts?: PasskeyKitContracts,
  sponsorSecret?: string,
): SmartAccountKit {
  const origin = window.location.origin;
  const hostname = window.location.hostname || 'localhost';

  return new SmartAccountKit({
    rpcUrl: TESTNET_RPC_URL,
    networkPassphrase: TESTNET_PASSPHRASE,
    accountWasmHash: contracts?.accountWasmHash || DEFAULT_TESTNET_CONTRACTS.accountWasmHash,
    webauthnVerifierAddress:
      contracts?.webauthnVerifier || DEFAULT_TESTNET_CONTRACTS.webauthnVerifier,
    ed25519VerifierAddress:
      contracts?.ed25519Verifier || DEFAULT_TESTNET_CONTRACTS.ed25519Verifier,
    deployerSecret: sponsorSecret,
    storage: new LocalStorageAdapter(),
    indexerUrl: false,
    rpId: hostname,
    rpName: 'ROOK Security',
    allowedOrigins: [origin],
    timeoutInSeconds: 120,
  });
}

export async function createPasskeySmartAccount(options: {
  label?: string;
  agentSignerPublicKey?: string | null;
  approvedRecipients?: string[];
  maxPerTxXlm?: number;
  dailyBudgetXlm?: number;
  contracts?: PasskeyKitContracts;
}): Promise<PasskeySandboxSession> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('WebAuthn Passkeys are not supported in this browser context.');
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(window.location.hostname)) {
    throw new Error(
      `Passkeys require a domain name (such as http://localhost:${window.location.port || '5173'} or HTTPS), not IP address ${window.location.hostname}.`,
    );
  }

  const sponsor = getSponsorKeypair();
  await ensureFriendbotFunded(sponsor.publicKey);

  const kit = createKitInstance(options.contracts, sponsor.secret);
  const nativeXlm = options.contracts?.nativeXlmSac || DEFAULT_TESTNET_CONTRACTS.nativeXlmSac;

  const created = await kit.createWallet('ROOK Security', options.label || 'ROOK Owner Passkey', {
    autoSubmit: true,
    autoFund: true,
    nativeTokenContract: nativeXlm,
    forceMethod: 'rpc',
  });

  if (!created.submitResult?.success) {
    throw new Error(
      created.submitResult?.error?.message ||
        'Passkey Smart Account deployment failed on Stellar Testnet.',
    );
  }

  let agentRuleInstalled = false;
  let agentRuleId: number | null = null;

  if (options.agentSignerPublicKey) {
    const connected = await kit.connectWallet({
      contractId: created.contractId,
      credentialId: created.credentialId,
    });
    if (connected) {
      const recipients =
        options.approvedRecipients && options.approvedRecipients.length > 0
          ? options.approvedRecipients
          : [sponsor.publicKey];

      const guardParams = encodeGuardInstallScVal({
        allowedRecipients: recipients,
        maxPerTxXlm: options.maxPerTxXlm ?? 25,
        paused: false,
      });
      const spendingParams = kit.convertPolicyParams(
        'spending_limit',
        createSpendingLimitParams(xlmToStroops(options.dailyBudgetXlm ?? 100), LEDGERS_PER_DAY),
      );

      const guardAddr =
        options.contracts?.agentGuardPolicy || DEFAULT_TESTNET_CONTRACTS.agentGuardPolicy;
      const spendingAddr =
        options.contracts?.spendingLimitPolicy || DEFAULT_TESTNET_CONTRACTS.spendingLimitPolicy;

      const policies = new Map<string, unknown>([
        [guardAddr, guardParams],
        [spendingAddr, spendingParams],
      ]);

      const addRuleTx = await kit.rules.add(
        createCallContractContext(nativeXlm),
        'ROOK Guard Rule',
        [createDelegatedSigner(options.agentSignerPublicKey)],
        policies,
      );
      const addRuleRes = await kit.signAndSubmitAdmin(addRuleTx, {
        credentialId: created.credentialId,
        forceMethod: 'rpc',
      });
      if (!addRuleRes.success) {
        throw new Error(
          addRuleRes.error?.message ||
            'Passkey Smart Account deployed, but attaching ROOK Guard Rule (Rule 1) failed.',
        );
      }
      const count = await kit.rules.count();
      agentRuleId = count > 0 ? count - 1 : 1;
      agentRuleInstalled = true;
    } else {
      throw new Error('Passkey Smart Account deployed, but reconnect for Rule 1 setup failed.');
    }
  }

  const session: PasskeySandboxSession = {
    contractId: created.contractId,
    credentialId: created.credentialId,
    sponsorPublicKey: sponsor.publicKey,
    creationTxHash: created.submitResult.hash ?? null,
    agentRuleInstalled,
    agentRuleId,
    freighterCoSignerAdded: null,
    createdAt: new Date().toISOString(),
  };

  savePasskeySession(session);
  return session;
}

export async function reconnectPasskeySmartAccount(
  contracts?: PasskeyKitContracts,
): Promise<PasskeySandboxSession | null> {
  const existing = loadSavedPasskeySession();
  if (!existing) return null;

  const sponsor = getSponsorKeypair();
  const kit = createKitInstance(contracts, sponsor.secret);
  const connected = await kit.connectWallet({
    contractId: existing.contractId,
    credentialId: existing.credentialId,
  });
  if (!connected) {
    savePasskeySession(null);
    return null;
  }
  return existing;
}

export async function executePasskeyAdminTx(params: {
  session: PasskeySandboxSession;
  targetContract: string;
  targetFn: string;
  targetArgs: unknown[];
  contracts?: PasskeyKitContracts;
}): Promise<{ txHash: string | null; success: boolean; errorMessage?: string }> {
  const sponsor = getSponsorKeypair();
  await ensureFriendbotFunded(sponsor.publicKey);

  const kit = createKitInstance(params.contracts, sponsor.secret);
  const connected = await kit.connectWallet({
    contractId: params.session.contractId,
    credentialId: params.session.credentialId,
  });
  if (!connected) {
    throw new Error('Saved Passkey credential is no longer connected on this Smart Account.');
  }

  const res = await kit.executeAndSubmit(
    params.targetContract,
    params.targetFn,
    params.targetArgs,
    {
      credentialId: params.session.credentialId,
      forceMethod: 'rpc',
    },
  );

  if (!res.success) {
    return {
      txHash: res.hash ?? null,
      success: false,
      errorMessage: res.error?.message || 'Passkey Smart Account transaction failed.',
    };
  }
  return {
    txHash: res.hash ?? null,
    success: true,
  };
}

export async function addFreighterOwnerToPasskeyAccount(params: {
  session: PasskeySandboxSession;
  freighterAddress: string;
  contracts?: PasskeyKitContracts;
}): Promise<{ txHash: string | null }> {
  const sponsor = getSponsorKeypair();
  await ensureFriendbotFunded(sponsor.publicKey);

  const kit = createKitInstance(params.contracts, sponsor.secret);
  const connected = await kit.connectWallet({
    contractId: params.session.contractId,
    credentialId: params.session.credentialId,
  });
  if (!connected) {
    throw new Error('Connect your Passkey Sandbox wallet first.');
  }

  const tx = await kit.rules.add(
    createDefaultContext(),
    'Freighter Owner Rule',
    [createDelegatedSigner(params.freighterAddress)],
    new Map(),
  );
  const res = await kit.signAndSubmitAdmin(tx, {
    credentialId: params.session.credentialId,
    forceMethod: 'rpc',
  });
  if (!res.success) {
    throw new Error(
      res.error?.message || 'Failed to add Freighter G... address as a Default owner rule.',
    );
  }

  const nextSession: PasskeySandboxSession = {
    ...params.session,
    freighterCoSignerAdded: params.freighterAddress,
  };
  savePasskeySession(nextSession);
  return { txHash: res.hash ?? null };
}

export function extractExecuteArgsFromUnsignedXdr(unsignedXdr: string): xdr.ScVal[] {
  const tx = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
  const op = tx.operations[0] as unknown as {
    func?: {
      switch?: () => unknown;
      value?: { args?: xdr.ScVal[] | (() => xdr.ScVal[]) };
    };
  };
  const fnVal = op?.func?.value;
  const fnArgs = typeof fnVal?.args === 'function' ? fnVal.args() : fnVal?.args;
  if (!fnArgs || fnArgs.length < 3) {
    throw new Error('Prepared XDR does not contain smart account execute() arguments.');
  }
  const vecScVal = fnArgs[2] as unknown as {
    vec?: xdr.ScVal[] | (() => xdr.ScVal[] | undefined);
  };
  const vec = typeof vecScVal?.vec === 'function' ? vecScVal.vec() : vecScVal?.vec;
  if (!vec) {
    throw new Error('Prepared XDR is missing target_args Vec<ScVal>.');
  }
  return vec;
}
