import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signAuthEntry,
  signTransaction,
} from '@stellar/freighter-api';
import {
  Account,
  Address,
  BASE_FEE,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  KNOWN_AUTH_DIGEST_SCHEMES,
  computeEntryAuthDigest,
  createDelegatedSigner,
  signerToScVal,
} from 'smart-account-kit';
import {
  DEFAULT_TESTNET_CONTRACTS,
  TESTNET_PASSPHRASE,
  TESTNET_RPC_URL,
  truncateStellarAddress,
} from './constants';
import type { FreighterConnectionInfo } from './wallet-storage';

export type { FreighterConnectionInfo };

export async function inspectFreighterState(): Promise<FreighterConnectionInfo> {
  try {
    const conn = await isConnected();
    if (!conn.isConnected) {
      return {
        installed: false,
        connected: false,
        address: null,
        network: null,
        networkPassphrase: null,
        isTestnet: false,
        error: null,
      };
    }

    const [addrRes, netRes] = await Promise.all([getAddress(), getNetworkDetails()]);
    const address = addrRes.address?.trim() || null;
    const passphrase = netRes.networkPassphrase || null;

    return {
      installed: true,
      connected: Boolean(address),
      address,
      network: netRes.network || null,
      networkPassphrase: passphrase,
      isTestnet: passphrase === TESTNET_PASSPHRASE,
      error: addrRes.error?.message ?? netRes.error?.message ?? null,
    };
  } catch (err) {
    return {
      installed: false,
      connected: false,
      address: null,
      network: null,
      networkPassphrase: null,
      isTestnet: false,
      error: err instanceof Error ? err.message : 'Unable to inspect Freighter extension.',
    };
  }
}

export async function connectFreighterWallet(): Promise<FreighterConnectionInfo> {
  const conn = await isConnected();
  if (!conn.isConnected) {
    throw new Error(
      'Freighter browser extension was not detected. Install Freighter or use Passkey Sandbox instead.',
    );
  }

  const accessRes = await requestAccess();
  if (accessRes.error) {
    throw new Error(accessRes.error.message || 'Freighter connection request was rejected.');
  }
  const address = accessRes.address?.trim();
  if (!address) {
    throw new Error('Freighter returned an empty Stellar public key.');
  }

  const netRes = await getNetworkDetails();
  if (netRes.error) {
    throw new Error(netRes.error.message || 'Unable to inspect Freighter network details.');
  }

  const isTestnet = netRes.networkPassphrase === TESTNET_PASSPHRASE;
  if (!isTestnet) {
    throw new Error(
      `Freighter is currently set to "${netRes.network || 'Unknown network'}". Please switch Freighter to Stellar Testnet before authorizing transactions.`,
    );
  }

  return {
    installed: true,
    connected: true,
    address,
    network: netRes.network || 'TESTNET',
    networkPassphrase: netRes.networkPassphrase,
    isTestnet: true,
    error: null,
  };
}

export async function signWithFreighterExtension(
  unsignedXdr: string,
  expectedAddress: string,
): Promise<{ signedTxXdr: string; signerAddress: string }> {
  const netRes = await getNetworkDetails();
  if (netRes.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new Error(
      'Refusing to sign: Freighter must be switched to Stellar Testnet (never Pubnet/Mainnet).',
    );
  }

  const result = await signTransaction(unsignedXdr, {
    networkPassphrase: TESTNET_PASSPHRASE,
    address: expectedAddress,
  });

  if (result.error) {
    throw new Error(result.error.message || 'Freighter transaction signature was declined.');
  }
  if (!result.signedTxXdr) {
    throw new Error('Freighter did not return a signed transaction XDR.');
  }

  return {
    signedTxXdr: result.signedTxXdr,
    signerAddress: result.signerAddress || expectedAddress,
  };
}

function decodeFreighterSignatureBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) {
    return raw;
  }
  if (typeof raw === 'string') {
    const bin = atob(raw);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  if (raw && typeof raw === 'object' && 'data' in raw && Array.isArray((raw as any).data)) {
    return new Uint8Array((raw as { data: number[] }).data);
  }
  throw new Error('Unexpected signature format returned by Freighter signAuthEntry.');
}

async function findDelegatedDefaultOwnerRule(
  server: rpc.Server,
  smartAccountAddress: string,
  ownerAddress: string,
): Promise<number | null> {
  const dummy = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');
  const countTx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_PASSPHRASE,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(smartAccountAddress).toScAddress(),
            functionName: 'get_context_rules_count',
            args: [],
          }),
        ),
        auth: [],
      }),
    )
    .setTimeout(30)
    .build();

  const countSim = await server.simulateTransaction(countTx);
  const countRet = (countSim as { result?: { retval?: xdr.ScVal } }).result?.retval;
  const count = countRet ? Number(scValToNative(countRet)) : 0;

  for (let id = 0; id < count; id += 1) {
    try {
      const ruleTx = new TransactionBuilder(dummy, {
        fee: BASE_FEE,
        networkPassphrase: TESTNET_PASSPHRASE,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: xdr.HostFunction.hostFunctionTypeInvokeContract(
              new xdr.InvokeContractArgs({
                contractAddress: Address.fromString(smartAccountAddress).toScAddress(),
                functionName: 'get_context_rule',
                args: [xdr.ScVal.scvU32(id)],
              }),
            ),
            auth: [],
          }),
        )
        .setTimeout(30)
        .build();
      const ruleSim = await server.simulateTransaction(ruleTx);
      const retval = (ruleSim as { result?: { retval?: xdr.ScVal } }).result?.retval;
      if (!retval) continue;
      const rule = scValToNative(retval) as {
        id: number;
        context_type: unknown;
        signers?: unknown[];
        policies?: string[];
      };
      const ct = rule.context_type as { tag?: string } | unknown[];
      const isDefault =
        (Array.isArray(ct) && ct[0] === 'Default') ||
        (typeof ct === 'object' && ct !== null && 'tag' in ct && ct.tag === 'Default');
      if (!isDefault) continue;

      const hasDelegatedOwner = (rule.signers ?? []).some((s) => {
        if (Array.isArray(s) && s[0] === 'Delegated' && String(s[1]) === ownerAddress) {
          return true;
        }
        if (s && typeof s === 'object' && 'tag' in s && (s as any).tag === 'Delegated') {
          const vals = (s as any).values;
          return Array.isArray(vals) && String(vals[0]) === ownerAddress;
        }
        return false;
      });
      if (hasDelegatedOwner && (rule.policies?.length ?? 0) === 0) {
        return Number(rule.id);
      }
    } catch {
      // Skip removed rules
    }
  }
  return null;
}

function randomSigned64Nonce(): xdr.Int64 {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  bytes[0] &= 0x7f;
  let val = 0n;
  for (const b of bytes) {
    val = (val << 8n) | BigInt(b);
  }
  return xdr.Int64.fromString(val.toString());
}

/**
 * Signs a backend-prepared Smart Account `execute()` unsigned XDR client-side via Freighter:
 * 1) Verifies Freighter address is a Delegated Default-rule owner of `smartAccountAddress`
 * 2) Authorizes the Smart Account __check_auth Delegated sub-invocation via Freighter `signAuthEntry`
 * 3) Re-simulates and prepares Soroban resource footprint
 * 4) Requests Freighter `signTransaction` popup approval for the full Testnet transaction
 */
export async function signSmartAccountAdminXdrWithFreighter(params: {
  unsignedXdr: string;
  smartAccountAddress: string;
  freighterAddress: string;
  accountWasmHash?: string;
}): Promise<{ signedTxXdr: string; signerAddress: string }> {
  const netRes = await getNetworkDetails();
  if (netRes.networkPassphrase !== TESTNET_PASSPHRASE) {
    throw new Error(
      'Refusing to sign: Freighter must be switched to Stellar Testnet (never Pubnet/Mainnet).',
    );
  }

  const rpcServer = new rpc.Server(TESTNET_RPC_URL);
  const ownerRuleId = await findDelegatedDefaultOwnerRule(
    rpcServer,
    params.smartAccountAddress,
    params.freighterAddress,
  );
  if (ownerRuleId === null) {
    throw new Error(
      `Freighter (${truncateStellarAddress(params.freighterAddress)}) is not registered on a standalone Default owner rule of ${truncateStellarAddress(params.smartAccountAddress)}. Create a Passkey Sandbox account and click "Authorize Freighter as Co-Signer" first.`,
    );
  }

  const parsedTx = TransactionBuilder.fromXDR(params.unsignedXdr, TESTNET_PASSPHRASE);
  const op = parsedTx.operations[0] as unknown as {
    func?: xdr.HostFunction;
  };
  const hostFunc = op?.func;
  if (!hostFunc) {
    throw new Error('Prepared unsigned XDR is missing invokeHostFunction.');
  }

  // Re-simulate raw host call without existing footprints to retrieve clean auth entries
  const sourceAcct = await rpcServer.getAccount(params.freighterAddress);
  const rawTx = new TransactionBuilder(sourceAcct, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_PASSPHRASE,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
    .setTimeout(180)
    .build();

  const sim = await rpcServer.simulateTransaction(rawTx);
  const authEntries = ((sim as { result?: { auth?: xdr.SorobanAuthorizationEntry[] } }).result?.auth ??
    []) as xdr.SorobanAuthorizationEntry[];
  const latestLedger = (await rpcServer.getLatestLedger()).sequence;
  const expiration = latestLedger + 120;

  const wasmHash = params.accountWasmHash || DEFAULT_TESTNET_CONTRACTS.accountWasmHash;
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[wasmHash] ?? 'preimage-v1';
  const delegatedContractSigner = createDelegatedSigner(params.freighterAddress);
  const delegatedKeyScVal = xdr.ScVal.fromXDR(signerToScVal(delegatedContractSigner).toXDR());
  const signedAuth: xdr.SorobanAuthorizationEntry[] = [];

  for (const entry of authEntries) {
    const creds: any = entry.credentials;
    const addrCreds =
      creds.type === 'sorobanCredentialsAddress'
        ? creds.address
        : creds.type === 'sorobanCredentialsAddressV2'
          ? creds.addressV2
          : undefined;
    if (!addrCreds) {
      signedAuth.push(entry);
      continue;
    }
    const authAddr = Address.fromScAddress(addrCreds.address).toString();
    if (authAddr !== params.smartAccountAddress) {
      signedAuth.push(entry);
      continue;
    }

    const { delegatedAuthArgs } = computeEntryAuthDigest(
      TESTNET_PASSPHRASE,
      entry,
      expiration,
      [ownerRuleId],
      scheme,
    );

    const authPayload = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('context_rule_ids'),
        val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(ownerRuleId)]),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signers'),
        val: xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: delegatedKeyScVal,
            val: xdr.ScVal.scvBytes(new Uint8Array(0)),
          }),
        ]),
      }),
    ]);

    const smartEntryClone = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const clonedAny: any = smartEntryClone.credentials;
    const clonedAddrCreds =
      clonedAny.type === 'sorobanCredentialsAddress'
        ? clonedAny.address
        : clonedAny.addressV2;
    clonedAddrCreds.signatureExpirationLedger = expiration;
    clonedAddrCreds.signature = authPayload;
    signedAuth.push(smartEntryClone);

    // Build nested Delegated(freighterAddress) __check_auth entry and sign via Freighter signAuthEntry
    const delegatedNonce = randomSigned64Nonce();
    const delegatedInvocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(params.smartAccountAddress).toScAddress(),
          functionName: '__check_auth',
          args: delegatedAuthArgs.map((a) => xdr.ScVal.fromXDR(a.toXDR())),
        }),
      ),
      subInvocations: [],
    });

    const delegatedPreimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(new TextEncoder().encode(TESTNET_PASSPHRASE)),
        nonce: delegatedNonce,
        signatureExpirationLedger: expiration,
        invocation: delegatedInvocation,
      }),
    );

    const authSigRes = await signAuthEntry(delegatedPreimage.toXDR('base64'), {
      networkPassphrase: TESTNET_PASSPHRASE,
      address: params.freighterAddress,
    });
    if (authSigRes.error || !authSigRes.signedAuthEntry) {
      throw new Error(
        authSigRes.error?.message || 'Freighter declined Soroban Delegated auth entry signature.',
      );
    }

    const sigBytes = decodeFreighterSignatureBytes(authSigRes.signedAuthEntry);
    const pubBytes = StrKey.decodeEd25519PublicKey(params.freighterAddress);
    const addrSigMap = xdr.ScVal.scvVec([
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('public_key'),
          val: xdr.ScVal.scvBytes(pubBytes),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('signature'),
          val: xdr.ScVal.scvBytes(sigBytes),
        }),
      ]),
    ]);

    signedAuth.push(
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
          new xdr.SorobanAddressCredentials({
            address: Address.fromString(params.freighterAddress).toScAddress(),
            nonce: delegatedNonce,
            signatureExpirationLedger: expiration,
            signature: addrSigMap,
          }),
        ),
        rootInvocation: delegatedInvocation,
      }),
    );
  }

  const txWithSignedAuth = new TransactionBuilder(sourceAcct, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET_PASSPHRASE,
  })
    .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: signedAuth }))
    .setTimeout(180)
    .build();

  const preparedTx = await rpcServer.prepareTransaction(txWithSignedAuth);
  return signWithFreighterExtension(preparedTx.toXDR(), params.freighterAddress);
}
