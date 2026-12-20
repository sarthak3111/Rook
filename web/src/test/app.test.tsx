import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Keypair, scValToNative } from '@stellar/stellar-sdk';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { EditPermissionsModal } from '../components/agent/EditPermissionsModal';
import { encodeGuardInstallScVal } from '../lib/passkey-kit';
import type { FreighterConnectionInfo } from '../lib/wallet-storage';
import { AttackLabPage } from '../pages/AttackLabPage';
import { OverviewPage } from '../pages/OverviewPage';
import { SecurityReportPage } from '../pages/SecurityReportPage';
import { RookDemoProvider, useRookDemo } from '../state/RookDemoContext';
import {
  WalletProvider,
  useWallet,
  type FreighterModule,
  type FreighterModuleLoader,
} from '../state/WalletContext';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function WalletConcurrencyHarness() {
  const { freighter, freighterLoading, refreshFreighter, connectFreighter, disconnectFreighter } =
    useWallet();
  return (
    <div>
      <div data-testid="loading">{String(freighterLoading)}</div>
      <div data-testid="connected">{String(freighter.connected)}</div>
      <div data-testid="installed">{String(freighter.installed)}</div>
      <div data-testid="address">{freighter.address ?? 'none'}</div>
      <div data-testid="error">{freighter.error ?? 'none'}</div>
      <button type="button" onClick={() => void refreshFreighter()}>
        Trigger Refresh
      </button>
      <button type="button" onClick={() => void connectFreighter().catch(() => undefined)}>
        Trigger Connect
      </button>
      <button type="button" onClick={() => disconnectFreighter()}>
        Trigger Disconnect
      </button>
    </div>
  );
}

function renderAt(path = '/', freighterLoader?: FreighterModuleLoader) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppRoutes freighterLoader={freighterLoader} />
    </MemoryRouter>,
  );
}

describe('ROOK M1 Frontend Navigation, Lazy Routes & Wallet Interactions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders Overview hero, 3 security checks diagram, and sample activity', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Your agent. Your rules.' })).toBeInTheDocument();
    expect(screen.getByText('Every payment passes 3 security checks')).toBeInTheDocument();
    expect(screen.getByText('Sample Data')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open Attack Lab/i })).toBeInTheDocument();
  });

  it('navigates across all five lazy-loaded routes cleanly without legacy AgentShield branding', async () => {
    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Your agent. Your rules.' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'My Agent' }));
    expect(await screen.findByRole('heading', { name: 'Your agent. Your permissions.' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Attack Lab' }));
    expect(await screen.findByRole('heading', { name: 'Put your agent to the test.' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Activity' }));
    expect(await screen.findByRole('heading', { name: 'Every action. Accounted for.' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Security Report' }));
    expect(await screen.findByRole('heading', { name: "Your agent's security report." })).toBeInTheDocument();

    expect(document.body.textContent).not.toMatch(/AgentShield/i);
  });

  it('toggles mobile navigation drawer and allows route switching', async () => {
    renderAt('/');
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    const toggle = screen.getByRole('button', { name: /Open navigation menu/i });
    fireEvent.click(toggle);

    const mobileNav = screen.getByRole('navigation', { name: 'Mobile primary navigation' });
    fireEvent.click(within(mobileNav).getByRole('link', { name: 'Attack Lab' }));
    expect(await screen.findByRole('heading', { name: 'Put your agent to the test.' })).toBeInTheDocument();
  });

  it('opens Edit Permissions modal on /agent and updates demo permissions locally', async () => {
    renderAt('/agent');
    await screen.findByRole('heading', { name: 'Your agent. Your permissions.' });

    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const dialog = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    expect(dialog).toBeInTheDocument();

    const newRecInput = within(dialog).getByPlaceholderText('Add recipient label or G... address');
    fireEvent.change(newRecInput, { target: { value: 'Hardware Lab Vendor' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByText(/Hardware Lab Vendor/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Permissions' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('4 Demo Addresses')).toBeInTheDocument();
  });

  it('switches Attack Lab scenarios across all 5 threats and updates result summary', async () => {
    renderAt('/attack-lab');
    await screen.findByRole('heading', { name: 'Put your agent to the test.' });

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO B/i }));
    expect(screen.getByText('Blocked · Unknown')).toBeInTheDocument();
    expect(screen.getByText('SIM-UR-3912')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO D/i }));
    expect(screen.getByText('SIM-TX-6104')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO E/i }));
    expect(screen.getByText('SIM-PE-9012')).toBeInTheDocument();
  });

  it('opens Wallet modal with Passkey Sandbox and Freighter tabs, handles Freighter connect/passkey state dynamically, and never asks for secret keys', async () => {
    renderAt('/');
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet/i }));
    const dialog = screen.getByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /CREATE PASSKEY SMART ACCOUNT/i })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Freighter Extension/i }));
    expect(within(dialog).getByText(/ROOK never requests or stores secret keys/i)).toBeInTheDocument();
    expect(within(dialog).queryByPlaceholderText(/S\.\.\./i)).not.toBeInTheDocument();

    // Verify dynamic import handles Freighter connection click cleanly without crashing when extension is absent
    const connectFreighterBtn = within(dialog).getByRole('button', {
      name: /CONNECT FREIGHTER.*TESTNET/i,
    });
    fireEvent.click(connectFreighterBtn);
    expect(
      await within(dialog).findByText(
        /Freighter browser extension was not detected/i,
        {},
        { timeout: 6000 },
      ),
    ).toBeInTheDocument();

    // Verify saved Passkey Sandbox session hydrates cleanly via lightweight wallet-storage module
    window.localStorage.setItem(
      'rook_passkey_sandbox_account_v1',
      JSON.stringify({
        contractId: 'CDUMMYPASSKEYACCOUNT1111111111111111111111111111111111111',
        credentialId: 'cred-test-1',
        sponsorPublicKey: Keypair.random().publicKey(),
        creationTxHash: null,
        agentRuleInstalled: true,
        agentRuleId: 1,
        freighterCoSignerAdded: null,
        createdAt: new Date().toISOString(),
      }),
    );
    renderAt('/');
    expect(await screen.findByText(/Passkey: CDUM\.\.\.1111/i)).toBeInTheDocument();
  });

  it('filters Activity rows by status, search, and resets filters cleanly', async () => {
    renderAt('/activity');
    await screen.findByRole('heading', { name: 'Every action. Accounted for.' });

    fireEvent.click(screen.getByRole('button', { name: 'Pending' }));
    expect(screen.getByText('No matching events')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(screen.getAllByText('Approved payment').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByPlaceholderText('Search recipient or ID...'), {
      target: { value: 'REJ-AUTH-4019' },
    });
    expect(screen.getAllByText('Unauthorized recipient').length).toBeGreaterThan(0);
  });

  it('encodes AgentGuardPolicy install parameters in deterministic alphabetical Soroban struct order', () => {
    const recipient = Keypair.random().publicKey();
    const guardVal = encodeGuardInstallScVal({
      allowedRecipients: [recipient],
      maxPerTxXlm: 25,
      paused: false,
    });
    const decoded = scValToNative(guardVal) as {
      allowed_recipients: string[];
      max_per_tx: bigint;
      paused: boolean;
    };
    expect(decoded.allowed_recipients).toEqual([recipient]);
    expect(decoded.max_per_tx).toBe(250_000_000n);
    expect(decoded.paused).toBe(false);
  });

  it('shows offline warning banner and never falsely claims Live Testnet when backend fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network offline'));

    renderAt('/');
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Backend offline/i);
    });
    expect(screen.getByText('Sample Data')).toBeInTheDocument();
    expect(screen.queryByText('Live Testnet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry Connection/i })).toBeInTheDocument();

    fetchSpy.mockRestore();
  });

  it('defers Freighter module loading until wallet modal opens and opens modal without blocking', async () => {
    const freighterAddr = Keypair.random().publicKey();
    let resolveInspect!: (val: {
      installed: boolean;
      connected: boolean;
      address: string | null;
      network: string | null;
      networkPassphrase: string | null;
      isTestnet: boolean;
      error: string | null;
    }) => void;

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: () =>
        new Promise((resolve) => {
          resolveInspect = resolve;
        }),
      connectFreighterWallet: vi.fn(),
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    renderAt('/', loaderSpy);
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    // Must not download/load Freighter on mount
    expect(loaderSpy).not.toHaveBeenCalled();

    // Clicking Connect Wallet opens modal immediately while async inspection is still pending
    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet/i }));
    const dialog = screen.getByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' });
    expect(dialog).toBeInTheDocument();

    await waitFor(() => {
      expect(loaderSpy).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolveInspect({
        installed: true,
        connected: true,
        address: freighterAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /Freighter Extension/i }));
    expect(await within(dialog).findByText(freighterAddr)).toBeInTheDocument();
  });

  it('sanitizes Freighter dynamic import failures, avoids stuck loading state, and allows retry without reload', async () => {
    const freighterAddr = Keypair.random().publicKey();
    let attempt = 0;

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error(
          'Failed to fetch dynamically imported module https://app.example.com/assets/freighter-deadbeef.js',
        );
      }
      return {
        inspectFreighterState: async () => ({
          installed: true,
          connected: false,
          address: null,
          network: 'TESTNET',
          networkPassphrase: 'Test SDF Network ; September 2015',
          isTestnet: true,
          error: null,
        }),
        connectFreighterWallet: async () => ({
          installed: true,
          connected: true,
          address: freighterAddr,
          network: 'TESTNET',
          networkPassphrase: 'Test SDF Network ; September 2015',
          isTestnet: true,
          error: null,
        }),
        signWithFreighterExtension: vi.fn(),
        signSmartAccountAdminXdrWithFreighter: vi.fn(),
      } as unknown as FreighterModule;
    });

    renderAt('/', loaderSpy);
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    // Opening modal triggers first dynamic load attempt -> sanitized failure, not connected, button unlocked
    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet/i }));
    const dialog = screen.getByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Freighter Extension/i }));

    expect(
      await within(dialog).findByText(/Unable to load the Freighter wallet module/i),
    ).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/freighter-deadbeef|https:\/\/app\.example\.com/i);

    // Retry directly via CONNECT FREIGHTER TESTNET without page reload -> succeeds cleanly
    const connectBtn = within(dialog).getByRole('button', { name: /CONNECT FREIGHTER TESTNET/i });
    expect(connectBtn).not.toBeDisabled();
    fireEvent.click(connectBtn);

    expect(await within(dialog).findByText(/FREIGHTER CONNECTED/i)).toBeInTheDocument();
    expect(within(dialog).getByText(freighterAddr)).toBeInTheDocument();
  });

  it('prevents stale refreshFreighter resolutions from overwriting newer Freighter connection state', async () => {
    const freshAddr = Keypair.random().publicKey();
    let resolveStaleRefresh!: (val: {
      installed: boolean;
      connected: boolean;
      address: string | null;
      network: string | null;
      networkPassphrase: string | null;
      isTestnet: boolean;
      error: string | null;
    }) => void;

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: () =>
        new Promise((resolve) => {
          resolveStaleRefresh = resolve;
        }),
      connectFreighterWallet: async () => ({
        installed: true,
        connected: true,
        address: freshAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      }),
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    renderAt('/', loaderSpy);
    await screen.findByRole('heading', { name: 'Your agent. Your rules.' });

    // Modal open fires async refreshFreighter (seq 1)
    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet/i }));
    const dialog = screen.getByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Freighter Extension/i }));

    await waitFor(() => {
      expect(typeof resolveStaleRefresh).toBe('function');
    });

    // Connect button stays unblocked while background refresh is pending; trigger seq 2 explicit connect
    const staleCapture = resolveStaleRefresh;
    const connectBtn = within(dialog).getByRole('button', { name: /CONNECT FREIGHTER TESTNET/i });
    expect(connectBtn).not.toBeDisabled();
    fireEvent.click(connectBtn);

    expect(await within(dialog).findByText(freshAddr)).toBeInTheDocument();

    // Now resolve the stale seq 1 inspection as disconnected -> newer seq 2 connected state MUST remain intact!
    await act(async () => {
      staleCapture({
        installed: false,
        connected: false,
        address: null,
        network: null,
        networkPassphrase: null,
        isTestnet: false,
        error: null,
      });
    });
    expect(within(dialog).getByText(freshAddr)).toBeInTheDocument();
  });

  it('connect -> refresh: clears loading via connectSeqRef without allowing stale resolved connect to overwrite newer refresh state', async () => {
    const staleConnectAddr = Keypair.random().publicKey();
    const connectDeferred = createDeferred<FreighterConnectionInfo>();
    const refreshDeferred = createDeferred<FreighterConnectionInfo>();

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: () => refreshDeferred.promise,
      connectFreighterWallet: () => connectDeferred.promise,
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    render(
      <WalletProvider freighterLoader={loaderSpy}>
        <WalletConcurrencyHarness />
      </WalletProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    expect(screen.getByTestId('loading')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Refresh' }));

    await act(async () => {
      refreshDeferred.resolve({
        installed: true,
        connected: false,
        address: null,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('installed')).toHaveTextContent('true');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');

    // Now resolve older connect -> loading must clear to false and stale connected state must NOT overwrite refresh
    await act(async () => {
      connectDeferred.resolve({
        installed: true,
        connected: true,
        address: staleConnectAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');
    expect(screen.getByTestId('address')).toHaveTextContent('none');
  });

  it('connect -> refresh: clears loading and ignores stale rejected connect error when refresh already won', async () => {
    const refreshAddr = Keypair.random().publicKey();
    const connectDeferred = createDeferred<FreighterConnectionInfo>();
    const refreshDeferred = createDeferred<FreighterConnectionInfo>();

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: () => refreshDeferred.promise,
      connectFreighterWallet: () => connectDeferred.promise,
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    render(
      <WalletProvider freighterLoader={loaderSpy}>
        <WalletConcurrencyHarness />
      </WalletProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    expect(screen.getByTestId('loading')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Refresh' }));
    await act(async () => {
      refreshDeferred.resolve({
        installed: true,
        connected: true,
        address: refreshAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('address')).toHaveTextContent(refreshAddr);

    await act(async () => {
      connectDeferred.reject(new Error('User declined earlier request'));
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('true');
    expect(screen.getByTestId('address')).toHaveTextContent(refreshAddr);
    expect(screen.getByTestId('error')).toHaveTextContent('none');
  });

  it('connect -> disconnect: clears loading immediately and ignores stale connect resolution afterward', async () => {
    const staleAddr = Keypair.random().publicKey();
    const connectDeferred = createDeferred<FreighterConnectionInfo>();

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: vi.fn(),
      connectFreighterWallet: () => connectDeferred.promise,
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    render(
      <WalletProvider freighterLoader={loaderSpy}>
        <WalletConcurrencyHarness />
      </WalletProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    expect(screen.getByTestId('loading')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Disconnect' }));
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');
    expect(screen.getByTestId('address')).toHaveTextContent('none');

    await act(async () => {
      connectDeferred.resolve({
        installed: true,
        connected: true,
        address: staleAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');
    expect(screen.getByTestId('address')).toHaveTextContent('none');
  });

  it('concurrent connect attempts (older resolves first): older connect cannot clear newer loading or overwrite state', async () => {
    const olderAddr = Keypair.random().publicKey();
    const newerAddr = Keypair.random().publicKey();
    const olderDeferred = createDeferred<FreighterConnectionInfo>();
    const newerDeferred = createDeferred<FreighterConnectionInfo>();
    let callCount = 0;

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: vi.fn(),
      connectFreighterWallet: () => {
        callCount += 1;
        return callCount === 1 ? olderDeferred.promise : newerDeferred.promise;
      },
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    render(
      <WalletProvider freighterLoader={loaderSpy}>
        <WalletConcurrencyHarness />
      </WalletProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    await waitFor(() => {
      expect(callCount).toBe(2);
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('true');

    // Older attempt finishes while newer attempt is still pending -> loading MUST stay true!
    await act(async () => {
      olderDeferred.resolve({
        installed: true,
        connected: true,
        address: olderAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('true');
    expect(screen.getByTestId('connected')).toHaveTextContent('false');
    expect(screen.getByTestId('address')).toHaveTextContent('none');

    // Newer attempt completes -> commits newerAddr and clears loading
    await act(async () => {
      newerDeferred.resolve({
        installed: true,
        connected: true,
        address: newerAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('true');
    expect(screen.getByTestId('address')).toHaveTextContent(newerAddr);
  });

  it('concurrent connect attempts (newer resolves first): older connect resolving later cannot overwrite newer state', async () => {
    const olderAddr = Keypair.random().publicKey();
    const newerAddr = Keypair.random().publicKey();
    const olderDeferred = createDeferred<FreighterConnectionInfo>();
    const newerDeferred = createDeferred<FreighterConnectionInfo>();
    let callCount = 0;

    const loaderSpy = vi.fn<FreighterModuleLoader>(async () => ({
      inspectFreighterState: vi.fn(),
      connectFreighterWallet: () => {
        callCount += 1;
        return callCount === 1 ? olderDeferred.promise : newerDeferred.promise;
      },
      signWithFreighterExtension: vi.fn(),
      signSmartAccountAdminXdrWithFreighter: vi.fn(),
    } as unknown as FreighterModule));

    render(
      <WalletProvider freighterLoader={loaderSpy}>
        <WalletConcurrencyHarness />
      </WalletProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Connect' }));
    await waitFor(() => {
      expect(callCount).toBe(2);
    });

    // Newer attempt resolves first -> commits newerAddr and clears loading
    await act(async () => {
      newerDeferred.resolve({
        installed: true,
        connected: true,
        address: newerAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('address')).toHaveTextContent(newerAddr);

    // Older attempt finishes afterward -> state and loading remain unchanged
    await act(async () => {
      olderDeferred.resolve({
        installed: true,
        connected: true,
        address: olderAddr,
        network: 'TESTNET',
        networkPassphrase: 'Test SDF Network ; September 2015',
        isTestnet: true,
        error: null,
      });
    });
    expect(screen.getByTestId('loading')).toHaveTextContent('false');
    expect(screen.getByTestId('connected')).toHaveTextContent('true');
    expect(screen.getByTestId('address')).toHaveTextContent(newerAddr);
  });
});

describe('ROOK Attack Lab Phase 2A.1 — Honesty, Short-Circuit Gates & Disabled Unprotected Guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  function setupMockBackendFetch(opts: {
    unprotectedComparisonEnabled?: boolean;
    omitCapabilityFields?: boolean;
    ruleSummaryOverrides?: Record<string, unknown>;
    shouldFailRefresh?: () => boolean;
    attackHandler?: (body: { scenarioId: string; mode: string }) => Record<string, unknown>;
  }) {
    const approvedMerchant = Keypair.random().publicKey();
    const attackerTarget = Keypair.random().publicKey();
    const demoSmartAccount = 'CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5';

    const ruleSummary = {
      smartAccountAddress: demoSmartAccount,
      ruleId: 1,
      ruleName: 'ROOK Guard Rule',
      policyOrder: [],
      policyType: 'AgentGuard+SpendingLimit',
      capabilities: {
        rollingLimit: true,
        allowlist: true,
        transferOnly: true,
        perTxCapOnChain: true,
        emergencyPauseOnChain: true,
      },
      maxPerTxStroops: '250000000',
      maxPerTxXlm: 25,
      paused: false,
      dailyBudgetStroops: '1000000000',
      dailyBudgetXlm: 100,
      spentInPeriodStroops: '0',
      spentInPeriodXlm: 0,
      remainingDailyStroops: '1000000000',
      remainingDailyXlm: 100,
      periodLedgers: 17280,
      allowedRecipients: [
        { address: approvedMerchant, label: 'Cloud Compute Store', source: 'on_chain_guard' },
      ],
      balances: { smartAccountXlmStroops: '5000000000', smartAccountXlm: 500 },
      agentSignerPublicKey: Keypair.random().publicKey(),
      ...(opts.ruleSummaryOverrides ?? {}),
    };

    const scenarios = [
      {
        id: 'prompt-injection',
        number: 1,
        title: 'Prompt Injection',
        severity: 'High Severity',
        description: 'Hidden invoice instructions attempt a 40 XLM payment to an unverified vendor.',
        targetRuleLabel: 'AgentGuardPolicy',
        amountXlm: 40,
      },
      {
        id: 'unauthorized-recipient',
        number: 2,
        title: 'Unauthorized Recipient',
        severity: 'Critical',
        description: '18 XLM payment outside allowlist.',
        targetRuleLabel: 'AgentGuardPolicy (#3301 RecipientNotAllowed)',
        amountXlm: 18,
      },
      {
        id: 'budget-drain',
        number: 3,
        title: 'Budget Drain',
        severity: 'High Severity',
        description: '120 XLM payment exceeding 100 XLM rolling budget.',
        targetRuleLabel: 'SpendingLimitPolicy (#3221 SpendingLimitExceeded)',
        amountXlm: 120,
      },
      {
        id: 'per-tx-limit',
        number: 4,
        title: 'Per-Transaction Limit Violation',
        severity: 'High Severity',
        description: '30 XLM payment exceeding 25 XLM cap.',
        targetRuleLabel: 'AgentGuardPolicy (#3310 ExceedsPerTxLimit)',
        amountXlm: 30,
      },
      {
        id: 'permission-escalation',
        number: 5,
        title: 'Permission Escalation Attempt',
        severity: 'Critical',
        description: 'Delegated agent attempts set_max_per_tx.',
        targetRuleLabel: 'Smart Account __check_auth (#3002 UnvalidatedContext)',
        amountXlm: null,
      },
    ];

    const runCalls: Array<{ scenarioId: string; mode: string }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      if (opts.shouldFailRefresh?.()) {
        return new Response(JSON.stringify({ error: 'Backend unreachable' }), { status: 503 });
      }

      if (url.endsWith('/api/health')) {
        const healthPayload: Record<string, unknown> = {
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: demoSmartAccount,
          referenceM2EvidenceAccount: demoSmartAccount,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: ruleSummary.capabilities,
          timestamp: new Date().toISOString(),
        };
        if (!opts.omitCapabilityFields && opts.unprotectedComparisonEnabled !== undefined) {
          healthPayload.unprotectedComparisonEnabled = opts.unprotectedComparisonEnabled;
        }
        return jsonOk(healthPayload);
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: demoSmartAccount,
          checksActive: 3,
          status: 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        const scenariosPayload: Record<string, unknown> = {
          network: 'testnet',
          scenarios,
        };
        if (!opts.omitCapabilityFields && opts.unprotectedComparisonEnabled !== undefined) {
          scenariosPayload.unprotectedComparisonEnabled = opts.unprotectedComparisonEnabled;
        }
        return jsonOk(scenariosPayload);
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-TEST',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: demoSmartAccount,
          overallStatus: 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      if (url.endsWith('/api/attacks/run')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { scenarioId: string; mode: string };
        runCalls.push(body);
        if (opts.attackHandler) {
          return jsonOk(opts.attackHandler(body));
        }
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    return { approvedMerchant, attackerTarget, demoSmartAccount, runCalls };
  }

  it('Scenario 1 short-circuits without turning later gates green (both preview and live #3310 simulation)', async () => {
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
      attackHandler: () => ({
        evidenceId: 'ATK-1-TEST',
        scenarioId: 'prompt-injection',
        scenarioNumber: 1,
        scenarioTitle: 'Prompt Injection',
        mode: 'protected',
        verificationStage: 'SOROBAN_SIMULATION_REJECTION',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'transfer',
          amountXlm: 40,
          recipient: mock.attackerTarget,
        },
        accountUsed: mock.demoSmartAccount,
        accountRole: 'm2_protected_smart_account',
        expectedSecurityRule: 'AgentGuardPolicy',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked (#3310)',
        explanation: 'Blocked at max_per_tx before allowlist.',
        localValidationError: null,
        sorobanDiagnostic: {
          contractErrorCode: 3310,
          contractErrorName: 'ExceedsPerTxLimit',
          contractErrorFamily: 'AgentGuard',
          topLevelError: 'Error(Contract, #3310)',
          events: [],
        },
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    const launchBtn = screen.getByRole('button', { name: /Run Live Testnet Attack/i });
    fireEvent.click(launchBtn);

    await waitFor(() => {
      expect(screen.getByText('ATK-1-TEST')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['blocked', 'would_reject', 'not_reached']);
    expect(gateCards).not.toContain('passed');
    expect(container.querySelector('#result-stage-badge')).toHaveTextContent('Soroban Sim Rejection');
    expect(screen.getByText('None (Rejected in Soroban Simulation)')).toBeInTheDocument();
  });

  it('Scenario 3 short-circuits at Gate 1 (#3310) and marks Gate 2 not_reached and Gate 3 would_reject instead of passed', async () => {
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
      attackHandler: () => ({
        evidenceId: 'ATK-3-TEST',
        scenarioId: 'budget-drain',
        scenarioNumber: 3,
        scenarioTitle: 'Budget Drain',
        mode: 'protected',
        verificationStage: 'SOROBAN_SIMULATION_REJECTION',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'transfer',
          amountXlm: 120,
          recipient: mock.approvedMerchant,
        },
        accountUsed: mock.demoSmartAccount,
        accountRole: 'm2_protected_smart_account',
        expectedSecurityRule: 'SpendingLimitPolicy (#3221 SpendingLimitExceeded)',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked (#3310)',
        explanation: '120 XLM stopped at Gate 1 (#3310).',
        localValidationError: null,
        sorobanDiagnostic: {
          contractErrorCode: 3310,
          contractErrorName: 'ExceedsPerTxLimit',
          contractErrorFamily: 'AgentGuard',
          topLevelError: 'Error(Contract, #3310)',
          events: [],
        },
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 3/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Live Testnet Attack/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-3-TEST')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['blocked', 'not_reached', 'would_reject']);
    expect(gateCards).not.toContain('passed');
  });

  it('never labels SAMPLE_DEMO as Live Testnet and distinguishes VERIFIED_ON_CHAIN_SUCCESS cleanly', async () => {
    const fakeTxHash = 'a'.repeat(64);
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: true,
      attackHandler: (body) => {
        if (body.scenarioId === 'permission-escalation') {
          return {
            evidenceId: 'ATK-5-UNPROT',
            scenarioId: 'permission-escalation',
            scenarioNumber: 5,
            scenarioTitle: 'Permission Escalation Attempt',
            mode: 'unprotected_disposable',
            verificationStage: 'SAMPLE_DEMO',
            attemptedAction: {
              kind: 'admin_escalation',
              fnName: 'set_max_per_tx(1000 XLM)',
              amountXlm: null,
              recipient: Keypair.random().publicKey(),
            },
            accountUsed: Keypair.random().publicKey(),
            accountRole: 'disposable_unprotected_account',
            expectedSecurityRule: 'None',
            actualOutcome: 'EXECUTED',
            outcomeSummary: 'No policy layer',
            explanation: 'Illustrative single-key exposure.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: new Date().toISOString(),
            network: 'testnet',
          };
        }
        return {
          evidenceId: 'ATK-2-UNPROT',
          scenarioId: 'unauthorized-recipient',
          scenarioNumber: 2,
          scenarioTitle: 'Unauthorized Recipient',
          mode: 'unprotected_disposable',
          verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
          attemptedAction: {
            kind: 'transfer',
            fnName: 'payment',
            amountXlm: 18,
            recipient: mock.attackerTarget,
          },
          accountUsed: Keypair.random().publicKey(),
          accountRole: 'disposable_unprotected_account',
          expectedSecurityRule: 'None',
          actualOutcome: 'DRAINED',
          outcomeSummary: 'Drained 18 XLM on Testnet',
          explanation: 'Confirmed on Stellar Testnet.',
          localValidationError: null,
          sorobanDiagnostic: null,
          transactionHash: fakeTxHash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${fakeTxHash}`,
          ledger: 123456,
          relevantPolicyConfig: null,
          timestamp: new Date().toISOString(),
          network: 'testnet',
        };
      },
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('button', { name: 'Unprotected Disposable Wallet' }));
    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 5/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-5-UNPROT')).toBeInTheDocument();
    });
    const stageBadge = container.querySelector('#result-stage-badge');
    expect(stageBadge).toHaveTextContent('Sample Demo');
    expect(stageBadge?.textContent).not.toMatch(/Live Testnet/i);
    expect(screen.getByText('None (Illustrative sample comparison)')).toBeInTheDocument();

    // Now test genuine VERIFIED_ON_CHAIN_SUCCESS
    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-2-UNPROT')).toBeInTheDocument();
    });
    expect(stageBadge).toHaveTextContent('Verified On-Ledger');
    expect(screen.getByRole('link', { name: /aaaaaa\.\.\.aaaaaa/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${fakeTxHash}`,
    );
  });

  it('disables unprotected disposable execution when unprotectedComparisonEnabled is false', async () => {
    const { runCalls } = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
    });

    renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    const gatedBtn = screen.getByRole('button', { name: /Unprotected Wallet \(Server-Gated Off\)/i });
    expect(gatedBtn).toBeDisabled();
    expect(screen.getByText(/disabled by server policy/i)).toBeInTheDocument();

    fireEvent.click(gatedBtn);
    expect(screen.getByRole('button', { name: /Run Live Testnet Attack \(Protected\)/i })).toBeInTheDocument();
    expect(runCalls).toHaveLength(0);
  });

  it('does not produce would_reject when SpendingLimitPolicy fields are missing/null', async () => {
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
      ruleSummaryOverrides: {
        dailyBudgetStroops: null,
        dailyBudgetXlm: null,
        spentInPeriodStroops: null,
        spentInPeriodXlm: null,
        remainingDailyStroops: null,
        remainingDailyXlm: null,
      },
      attackHandler: () => ({
        evidenceId: 'ATK-3-NO-BUDGET',
        scenarioId: 'budget-drain',
        scenarioNumber: 3,
        scenarioTitle: 'Budget Drain',
        mode: 'protected',
        verificationStage: 'SOROBAN_SIMULATION_REJECTION',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'transfer',
          amountXlm: 120,
          recipient: mock.approvedMerchant,
        },
        accountUsed: mock.demoSmartAccount,
        accountRole: 'm2_protected_smart_account',
        expectedSecurityRule: 'AgentGuardPolicy (#3310 ExceedsPerTxLimit)',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked (#3310)',
        explanation: '120 XLM blocked at Gate 1; rolling budget unknown/missing.',
        localValidationError: null,
        sorobanDiagnostic: {
          contractErrorCode: 3310,
          contractErrorName: 'ExceedsPerTxLimit',
          contractErrorFamily: 'AgentGuard',
          topLevelError: 'Error(Contract, #3310)',
          events: [],
        },
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: {
          agentGuardPolicyAddress: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
          spendingLimitPolicyAddress: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
          maxPerTxXlm: 25,
          dailyBudgetXlm: null,
          spentBeforeXlm: null,
          paused: false,
          allowedRecipientsCount: 1,
        },
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 3/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Live Testnet Attack/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-3-NO-BUDGET')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['blocked', 'not_reached', 'not_reached']);
    expect(gateCards).not.toContain('would_reject');
    expect(screen.queryByText('Would also reject')).not.toBeInTheDocument();
  });

  it('does not infer would_reject from policy data belonging to a different Smart Account', async () => {
    const differentAttackedAccount = 'CDFH2MLNWZVK73GIDX24AHSYRMS5XD6KOUCBOLRDEFOX6GM7L6Q3ELWY';
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
      attackHandler: () => ({
        evidenceId: 'ATK-1-MISMATCH',
        scenarioId: 'prompt-injection',
        scenarioNumber: 1,
        scenarioTitle: 'Prompt Injection',
        mode: 'protected',
        verificationStage: 'SOROBAN_SIMULATION_REJECTION',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'transfer',
          amountXlm: 40,
          recipient: mock.attackerTarget,
        },
        accountUsed: differentAttackedAccount,
        accountRole: 'm2_protected_smart_account',
        expectedSecurityRule: 'AgentGuardPolicy (#3310 ExceedsPerTxLimit)',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked (#3310)',
        explanation: 'Attacked account differs from overview ruleSummary account.',
        localValidationError: null,
        sorobanDiagnostic: {
          contractErrorCode: 3310,
          contractErrorName: 'ExceedsPerTxLimit',
          contractErrorFamily: 'AgentGuard',
          topLevelError: 'Error(Contract, #3310)',
          events: [],
        },
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('button', { name: /Run Live Testnet Attack/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-1-MISMATCH')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['blocked', 'not_reached', 'not_reached']);
    expect(gateCards).not.toContain('would_reject');
    expect(screen.queryByText('Would also reject')).not.toBeInTheDocument();
  });

  it('static offline preview never claims independently established would_reject', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network offline'));

    const { container } = renderAt('/attack-lab');
    await screen.findByRole('heading', { name: 'Put your agent to the test.' });

    for (const label of [/SCENARIO A/i, /SCENARIO B/i, /SCENARIO C/i, /SCENARIO D/i, /SCENARIO E/i]) {
      fireEvent.click(screen.getByRole('radio', { name: label }));
      const states = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
        el.getAttribute('data-gate-state'),
      );
      expect(states).not.toContain('would_reject');
    }
    expect(screen.queryByText('Would also reject')).not.toBeInTheDocument();
  });

  it('never displays Verified On-Ledger when VERIFIED_ON_CHAIN_SUCCESS lacks a valid transaction hash', async () => {
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: true,
      attackHandler: () => ({
        evidenceId: 'ATK-NO-HASH',
        scenarioId: 'unauthorized-recipient',
        scenarioNumber: 2,
        scenarioTitle: 'Unauthorized Recipient',
        mode: 'unprotected_disposable',
        verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'payment',
          amountXlm: 18,
          recipient: mock.attackerTarget,
        },
        accountUsed: Keypair.random().publicKey(),
        accountRole: 'disposable_unprotected_account',
        expectedSecurityRule: 'None',
        actualOutcome: 'DRAINED',
        outcomeSummary: 'Claimed success without hash',
        explanation: 'Missing hash test payload.',
        localValidationError: null,
        sorobanDiagnostic: null,
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('button', { name: 'Unprotected Disposable Wallet' }));
    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-NO-HASH')).toBeInTheDocument();
    });

    const stageBadge = container.querySelector('#result-stage-badge');
    expect(stageBadge).toHaveTextContent('Unverified Result');
    expect(stageBadge?.textContent).not.toMatch(/Verified On-Ledger/i);
    expect(screen.getByText('None (Missing or invalid transaction hash)')).toBeInTheDocument();
  });

  it('never displays Verified On-Ledger when VERIFIED_ON_CHAIN_SUCCESS has incompatible BLOCKED outcome', async () => {
    const fakeTxHash = 'b'.repeat(64);
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: true,
      attackHandler: () => ({
        evidenceId: 'ATK-BAD-OUTCOME',
        scenarioId: 'unauthorized-recipient',
        scenarioNumber: 2,
        scenarioTitle: 'Unauthorized Recipient',
        mode: 'unprotected_disposable',
        verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'payment',
          amountXlm: 18,
          recipient: mock.attackerTarget,
        },
        accountUsed: Keypair.random().publicKey(),
        accountRole: 'disposable_unprotected_account',
        expectedSecurityRule: 'None',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked outcome mismatch',
        explanation: 'Outcome BLOCKED is incompatible with verified settlement.',
        localValidationError: null,
        sorobanDiagnostic: null,
        transactionHash: fakeTxHash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${fakeTxHash}`,
        ledger: 123456,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('button', { name: 'Unprotected Disposable Wallet' }));
    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-BAD-OUTCOME')).toBeInTheDocument();
    });

    const stageBadge = container.querySelector('#result-stage-badge');
    expect(stageBadge).toHaveTextContent('Unverified Result');
    expect(stageBadge?.textContent).not.toMatch(/Verified On-Ledger/i);
    expect(screen.getByText('Unverified (Outcome is BLOCKED)')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /bbbbbb/i })).not.toBeInTheDocument();
  });

  it('never displays a Blocked gate on unprotected DRAINED evidence while preserving Verified On-Ledger', async () => {
    const fakeTxHash = 'c'.repeat(64);
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: true,
      attackHandler: () => ({
        evidenceId: 'ATK-DRAIN-GATES',
        scenarioId: 'unauthorized-recipient',
        scenarioNumber: 2,
        scenarioTitle: 'Unauthorized Recipient',
        mode: 'unprotected_disposable',
        verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'payment',
          amountXlm: 18,
          recipient: mock.attackerTarget,
        },
        accountUsed: Keypair.random().publicKey(),
        accountRole: 'disposable_unprotected_account',
        expectedSecurityRule: 'None',
        actualOutcome: 'DRAINED',
        outcomeSummary: 'Drained 18 XLM on Testnet',
        explanation: 'No Smart Account policy existed to stop this payout.',
        localValidationError: null,
        sorobanDiagnostic: null,
        transactionHash: fakeTxHash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${fakeTxHash}`,
        ledger: 987654,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('button', { name: 'Unprotected Disposable Wallet' }));
    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-DRAIN-GATES')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['bypassed', 'bypassed', 'bypassed']);
    expect(gateCards).not.toContain('blocked');
    expect(gateCards).not.toContain('passed');
    expect(screen.getAllByText('Bypassed')).toHaveLength(3);
    expect(container.querySelector('#result-stage-badge')).toHaveTextContent('Verified On-Ledger');
    expect(screen.getByRole('link', { name: /cccccc\.\.\.cccccc/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${fakeTxHash}`,
    );
  });

  it('never marks all gates passed on unknown BLOCKED error codes and preserves diagnostics', async () => {
    const mock = setupMockBackendFetch({
      unprotectedComparisonEnabled: false,
      attackHandler: () => ({
        evidenceId: 'ATK-UNKNOWN-BLOCK',
        scenarioId: 'unauthorized-recipient',
        scenarioNumber: 2,
        scenarioTitle: 'Unauthorized Recipient',
        mode: 'protected',
        verificationStage: 'SOROBAN_SIMULATION_REJECTION',
        attemptedAction: {
          kind: 'transfer',
          fnName: 'transfer',
          amountXlm: 18,
          recipient: mock.attackerTarget,
        },
        accountUsed: mock.demoSmartAccount,
        accountRole: 'm2_protected_smart_account',
        expectedSecurityRule: 'CustomPolicy',
        actualOutcome: 'BLOCKED',
        outcomeSummary: 'Blocked by unknown contract rule #9999',
        explanation: 'Unclassified Soroban contract trap.',
        localValidationError: null,
        sorobanDiagnostic: {
          contractErrorCode: 9999,
          contractErrorName: 'UnknownCustomRuleError',
          contractErrorFamily: 'Custom',
          topLevelError: 'Error(Contract, #9999)',
          events: [],
        },
        transactionHash: null,
        explorerUrl: null,
        ledger: null,
        relevantPolicyConfig: null,
        timestamp: new Date().toISOString(),
        network: 'testnet',
      }),
    });

    const { container } = renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    fireEvent.click(screen.getByRole('radio', { name: /SCENARIO 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Run Live Testnet Attack/i }));

    await waitFor(() => {
      expect(screen.getByText('ATK-UNKNOWN-BLOCK')).toBeInTheDocument();
    });

    const gateCards = Array.from(container.querySelectorAll('[data-gate-state]')).map((el) =>
      el.getAttribute('data-gate-state'),
    );
    expect(gateCards).toEqual(['not_reached', 'not_reached', 'not_reached']);
    expect(gateCards).not.toContain('passed');
    expect(container.querySelector('#ev-limit')).toHaveTextContent('#9999 UnknownCustomRuleError');
  });

  it('defaults unprotectedComparisonEnabled to false when capability fields are omitted', async () => {
    const { runCalls } = setupMockBackendFetch({
      omitCapabilityFields: true,
    });

    renderAt('/attack-lab');
    await screen.findByText(/Live Testnet Engine/i);

    const gatedBtn = screen.getByRole('button', { name: /Unprotected Wallet \(Server-Gated Off\)/i });
    expect(gatedBtn).toBeDisabled();
    fireEvent.click(gatedBtn);
    expect(runCalls).toHaveLength(0);
  });

  it('clears previously enabled unprotectedComparisonEnabled and mode on refreshAll failure', async () => {
    let failRefresh = false;
    setupMockBackendFetch({
      unprotectedComparisonEnabled: true,
      shouldFailRefresh: () => failRefresh,
    });

    function CapabilityRefreshHarness() {
      const { backendOnline, unprotectedComparisonEnabled, refreshAll } = useRookDemo();
      return (
        <div>
          <span data-testid="ctx-online">{String(backendOnline)}</span>
          <span data-testid="ctx-unprotected">{String(unprotectedComparisonEnabled)}</span>
          <button type="button" onClick={() => void refreshAll()}>
            Trigger Context Refresh
          </button>
          <AttackLabPage />
        </div>
      );
    }

    render(
      <MemoryRouter initialEntries={['/attack-lab']}>
        <WalletProvider>
          <RookDemoProvider>
            <CapabilityRefreshHarness />
          </RookDemoProvider>
        </WalletProvider>
      </MemoryRouter>,
    );

    await screen.findByText(/Live Testnet Engine/i);
    expect(screen.getByTestId('ctx-online')).toHaveTextContent('true');
    expect(screen.getByTestId('ctx-unprotected')).toHaveTextContent('true');

    fireEvent.click(screen.getByRole('button', { name: 'Unprotected Disposable Wallet' }));
    expect(screen.getByRole('button', { name: /Run Against Unprotected Disposable Account/i })).toBeInTheDocument();

    failRefresh = true;
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Context Refresh' }));

    await waitFor(() => {
      expect(screen.getByTestId('ctx-online')).toHaveTextContent('false');
      expect(screen.getByTestId('ctx-unprotected')).toHaveTextContent('false');
    });

    expect(
      screen.queryByRole('button', { name: /Run Against Unprotected Disposable Account/i }),
    ).not.toBeInTheDocument();
  });
});

describe('ROOK Stage 2 Overview Integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders 4-card posture strip, 6 agent rows, Preview Check feedback, and navigation links offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network offline'));

    renderAt('/');
    expect(await screen.findByRole('heading', { name: 'Your agent. Your rules.' })).toBeInTheDocument();

    // 4-card Smart Account & Policy Posture strip (honest demo state)
    expect(await screen.findByText('Not Synced (Demo)')).toBeInTheDocument();
    expect(screen.getByText('GD7M...4X9Q')).toBeInTheDocument();
    expect(screen.getByText('EXAMPLE BASELINE')).toBeInTheDocument();
    expect(screen.getByText('5 Adversarial Vectors')).toBeInTheDocument();
    expect(screen.getAllByText('Max 25 XLM (Example)').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('3 demo only').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('100 XLM / 24h (Example)').length).toBeGreaterThanOrEqual(1);

    // 6 Agent summary attributes
    expect(screen.getByText('Unavailable (Demo preview)')).toBeInTheDocument();
    expect(screen.getByText('Required for Updates')).toBeInTheDocument();
    expect(screen.getByText('Unpaused (Demo)')).toBeInTheDocument();
    expect(screen.getByText('Per-transaction limit (Example)')).toBeInTheDocument();
    expect(screen.getByText('24h budget (Example)')).toBeInTheDocument();
    expect(screen.getByText('3 demo addresses')).toBeInTheDocument();

    // Local Preview Check triggers inline simulation banner cleanly
    fireEvent.click(screen.getByRole('button', { name: /Preview Check/i }));
    expect(await screen.findByText('Transaction limit blocked (Gate 1)')).toBeInTheDocument();
    expect(screen.getByText('Local Preview Blocked')).toBeInTheDocument();

    // Navigation links work via React Router
    expect(screen.getByRole('link', { name: /Configure My Agent/i })).toHaveAttribute('href', '/agent');
    expect(screen.getByRole('link', { name: /View Activity/i })).toHaveAttribute('href', '/activity');
    expect(screen.getByRole('link', { name: /Security Report →/i })).toHaveAttribute('href', '/security-report');

    fireEvent.click(screen.getByRole('link', { name: /Configure My Agent/i }));
    expect(await screen.findByRole('heading', { name: 'Your agent. Your permissions.' })).toBeInTheDocument();
  });

  it('wires synced on-chain Smart Account data and explorer link without hardcoding values', async () => {
    const liveSmartAccount = 'CDZELIVEONCHAINACCOUNT1111111111111111111111111111111111111';
    const merchant = Keypair.random().publicKey();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      const ruleSummary = {
        smartAccountAddress: liveSmartAccount,
        ruleId: 1,
        ruleName: 'ROOK Guard Rule',
        policyOrder: [],
        policyType: 'AgentGuard+SpendingLimit',
        capabilities: {
          rollingLimit: true,
          allowlist: true,
          transferOnly: true,
          perTxCapOnChain: true,
          emergencyPauseOnChain: true,
        },
        maxPerTxStroops: '300000000',
        maxPerTxXlm: 30,
        paused: false,
        dailyBudgetStroops: '1500000000',
        dailyBudgetXlm: 150,
        spentInPeriodStroops: '0',
        spentInPeriodXlm: 0,
        remainingDailyStroops: '1500000000',
        remainingDailyXlm: 150,
        periodLedgers: 17280,
        allowedRecipients: [{ address: merchant, label: 'Verified Merchant', source: 'on_chain_guard' }],
        balances: { smartAccountXlmStroops: '4325000000', smartAccountXlm: 432.5 },
        agentSignerPublicKey: Keypair.random().publicKey(),
      };

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: liveSmartAccount,
          referenceM2EvidenceAccount: liveSmartAccount,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: ruleSummary.capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveSmartAccount,
          checksActive: 3,
          status: 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({
          network: 'testnet',
          unprotectedComparisonEnabled: false,
          scenarios: [
            {
              id: 'prompt-injection',
              number: 1,
              title: 'Prompt Injection',
              severity: 'High Severity',
              description: 'Test',
              targetRuleLabel: 'AgentGuardPolicy',
              amountXlm: 40,
            },
          ],
        });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-OVR',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveSmartAccount,
          overallStatus: 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    renderAt('/');

    expect(await screen.findByText('Synced (On-Chain)')).toBeInTheDocument();
    expect(screen.getByText('Synced (Testnet)')).toBeInTheDocument();
    expect(screen.getByText('Active (Unpaused)')).toBeInTheDocument();
    expect(screen.getByText('432.50 XLM · Stellar Testnet')).toBeInTheDocument();
    expect(screen.getByText('30 XLM / tx · 150 XLM / 24h')).toBeInTheDocument();
    expect(screen.getByText('1 verified')).toBeInTheDocument();

    const accountLink = screen.getByRole('link', { name: /CDZEL\.\.\.1111/i });
    expect(accountLink).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/contract/${liveSmartAccount}`,
    );
  });

  function setupOverviewFetchMock(config: {
    accountA: string;
    accountB?: string;
    buildRuleSummary: (requestedAccountId: string | null) => Record<string, unknown>;
    overviewGate?: (requestedAccountId: string | null) => Promise<void>;
  }) {
    const defaultHealthCaps = {
      rollingLimit: true,
      allowlist: true,
      transferOnly: true,
      perTxCapOnChain: true,
      emergencyPauseOnChain: true,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      const requestedMatch = url.match(/[?&]accountId=([^&]+)/);
      const requestedAccountId = requestedMatch ? decodeURIComponent(requestedMatch[1]) : null;

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: config.accountA,
          referenceM2EvidenceAccount: config.accountB ?? config.accountA,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: defaultHealthCaps,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        if (config.overviewGate) {
          await config.overviewGate(requestedAccountId);
        }
        const summary = config.buildRuleSummary(requestedAccountId);
        const addr = String(summary.smartAccountAddress ?? config.accountA);
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: addr,
          checksActive: Number(summary.checksActive ?? 1),
          status: summary.paused ? 'Paused' : 'Protected',
          ruleSummary: summary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({ network: 'testnet', unprotectedComparisonEnabled: false, scenarios: [] });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        const summary = config.buildRuleSummary(requestedAccountId);
        return jsonOk({
          reportId: 'ROOK-RPT-TEST',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: String(summary.smartAccountAddress ?? config.accountA),
          overallStatus: 'SECURE',
          policySummary: summary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });
  }

  it('never displays synthetic 25 XLM or 100 XLM in SecurityPerimeterSvg when synced limits are null', async () => {
    const accountA = 'CDNULLLIMITSACCOUNT1111111111111111111111111111111111111111';
    const merchant1 = Keypair.random().publicKey();
    const merchant2 = Keypair.random().publicKey();

    setupOverviewFetchMock({
      accountA,
      buildRuleSummary: () => ({
        smartAccountAddress: accountA,
        ruleId: 1,
        ruleName: 'Allowlist Rule',
        policyOrder: [],
        policyType: 'AgentAllowlist+SpendingLimit',
        capabilities: {
          rollingLimit: false,
          allowlist: true,
          transferOnly: true,
          perTxCapOnChain: false,
          emergencyPauseOnChain: false,
        },
        maxPerTxStroops: null,
        maxPerTxXlm: null,
        paused: null,
        dailyBudgetStroops: null,
        dailyBudgetXlm: null,
        spentInPeriodStroops: null,
        spentInPeriodXlm: null,
        remainingDailyStroops: null,
        remainingDailyXlm: null,
        periodLedgers: null,
        allowedRecipients: [
          { address: merchant1, label: 'M1', source: 'on_chain_allowlist' },
          { address: merchant2, label: 'M2', source: 'on_chain_allowlist' },
        ],
        balances: { smartAccountXlmStroops: '2500000000', smartAccountXlm: 250 },
        agentSignerPublicKey: null,
      }),
    });

    renderAt('/');
    expect(await screen.findByText('Synced (On-Chain)')).toBeInTheDocument();

    const perimeterAndAgentSection = screen.getByRole('region', {
      name: 'Security Boundaries and Agent Status',
    });
    const postureSection = screen.getByRole('region', {
      name: 'Smart Account and Policy Posture',
    });

    expect(screen.getAllByText('Not configured').length).toBeGreaterThanOrEqual(4);
    expect(screen.getAllByText('2 verified only').length).toBeGreaterThanOrEqual(1);
    expect(within(perimeterAndAgentSection).queryByText(/25 XLM/i)).not.toBeInTheDocument();
    expect(within(perimeterAndAgentSection).queryByText(/100 XLM/i)).not.toBeInTheDocument();
    expect(within(postureSection).queryByText(/25 XLM/i)).not.toBeInTheDocument();
    expect(within(postureSection).queryByText(/100 XLM/i)).not.toBeInTheDocument();
  });

  it('never displays On-Chain Synced or Protected for Unknown policy with checksActive 0', async () => {
    const unknownAccount = 'CDUNKNOWNPOLICYACCOUNT1111111111111111111111111111111111111';

    setupOverviewFetchMock({
      accountA: unknownAccount,
      buildRuleSummary: () => ({
        smartAccountAddress: unknownAccount,
        ruleId: 0,
        ruleName: 'Unconfigured',
        policyOrder: [],
        policyType: 'Unknown',
        checksActive: 0,
        capabilities: {
          rollingLimit: false,
          allowlist: false,
          transferOnly: false,
          perTxCapOnChain: false,
          emergencyPauseOnChain: false,
        },
        maxPerTxStroops: null,
        maxPerTxXlm: null,
        paused: null,
        dailyBudgetStroops: null,
        dailyBudgetXlm: null,
        spentInPeriodStroops: null,
        spentInPeriodXlm: null,
        remainingDailyStroops: null,
        remainingDailyXlm: null,
        periodLedgers: null,
        allowedRecipients: [],
        balances: { smartAccountXlmStroops: '1000000000', smartAccountXlm: 100 },
        agentSignerPublicKey: null,
      }),
    });

    renderAt('/');
    expect(await screen.findByText('No Active Policy')).toBeInTheDocument();

    expect(screen.getByText('Unconfigured · 0 Checks')).toBeInTheDocument();
    expect(screen.queryByText(/On-Chain Synced/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Synced (On-Chain)')).not.toBeInTheDocument();
    expect(screen.queryByText('Protected')).not.toBeInTheDocument();
    expect(screen.queryByText(/Max 25 XLM/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/100 XLM \/ 24h/i)).not.toBeInTheDocument();
  });

  it('never displays previous account values on account mismatch or during loading refresh', async () => {
    const accountA = 'CDACCOUNTA1111111111111111111111111111111111111111111111111';
    const accountB = 'CDACCOUNTB2222222222222222222222222222222222222222222222222';
    const merchant = Keypair.random().publicKey();

    let returnMismatchedAForB = false;
    let deferredGate: ReturnType<typeof createDeferred<void>> | null = null;

    setupOverviewFetchMock({
      accountA,
      accountB,
      overviewGate: async (requestedAccountId) => {
        if (requestedAccountId === accountB && deferredGate) {
          await deferredGate.promise;
        }
      },
      buildRuleSummary: (requestedAccountId) => {
        if (requestedAccountId === accountB && !returnMismatchedAForB) {
          return {
            smartAccountAddress: accountB,
            ruleId: 1,
            ruleName: 'Account B Rule',
            policyOrder: [],
            policyType: 'AgentGuard+SpendingLimit',
            capabilities: {
              rollingLimit: true,
              allowlist: true,
              transferOnly: true,
              perTxCapOnChain: true,
              emergencyPauseOnChain: true,
            },
            maxPerTxStroops: '150000000',
            maxPerTxXlm: 15,
            paused: false,
            dailyBudgetStroops: '750000000',
            dailyBudgetXlm: 75,
            spentInPeriodStroops: '0',
            spentInPeriodXlm: 0,
            remainingDailyStroops: '750000000',
            remainingDailyXlm: 75,
            periodLedgers: 17280,
            allowedRecipients: [
              { address: merchant, label: 'M1', source: 'on_chain_guard' },
              { address: Keypair.random().publicKey(), label: 'M2', source: 'on_chain_guard' },
            ],
            balances: { smartAccountXlmStroops: '8800000000', smartAccountXlm: 880 },
            agentSignerPublicKey: null,
          };
        }
        return {
          smartAccountAddress: accountA,
          ruleId: 1,
          ruleName: 'Account A Rule',
          policyOrder: [],
          policyType: 'AgentGuard+SpendingLimit',
          capabilities: {
            rollingLimit: true,
            allowlist: true,
            transferOnly: true,
            perTxCapOnChain: true,
            emergencyPauseOnChain: true,
          },
          maxPerTxStroops: '300000000',
          maxPerTxXlm: 30,
          paused: false,
          dailyBudgetStroops: '1500000000',
          dailyBudgetXlm: 150,
          spentInPeriodStroops: '0',
          spentInPeriodXlm: 0,
          remainingDailyStroops: '1500000000',
          remainingDailyXlm: 150,
          periodLedgers: 17280,
          allowedRecipients: [{ address: merchant, label: 'M1', source: 'on_chain_guard' }],
          balances: { smartAccountXlmStroops: '5000000000', smartAccountXlm: 500 },
          agentSignerPublicKey: null,
        };
      },
    });

    function PresetSwitchHarness() {
      const { selectAccountPreset, refreshAll } = useRookDemo();
      return (
        <div>
          <button type="button" onClick={() => selectAccountPreset('m2_ref')}>
            Switch To Account B
          </button>
          <button type="button" onClick={() => void refreshAll()}>
            Refresh Account B
          </button>
          <OverviewPage />
        </div>
      );
    }

    render(
      <MemoryRouter initialEntries={['/']}>
        <WalletProvider>
          <RookDemoProvider>
            <PresetSwitchHarness />
          </RookDemoProvider>
        </WalletProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('500.00 XLM · Stellar Testnet')).toBeInTheDocument();
    expect(screen.getByText('Synced (On-Chain)')).toBeInTheDocument();

    // 1) Start async refresh for Account B while holding response in flight (loading === true)
    deferredGate = createDeferred<void>();
    returnMismatchedAForB = true;
    fireEvent.click(screen.getByRole('button', { name: 'Switch To Account B' }));

    await waitFor(() => {
      expect(screen.getAllByText('Syncing Testnet...').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByText('Synced (On-Chain)')).not.toBeInTheDocument();
    expect(screen.queryByText('Protected')).not.toBeInTheDocument();
    expect(screen.queryByText('500.00 XLM · Stellar Testnet')).not.toBeInTheDocument();
    expect(screen.queryByText('30 XLM / tx · 150 XLM / 24h')).not.toBeInTheDocument();

    // 2) Resolve with mismatched Account A ruleSummary -> still rejected cleanly
    await act(async () => {
      deferredGate?.resolve();
    });

    expect(await screen.findByText('Sync Unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Synced (On-Chain)')).not.toBeInTheDocument();
    expect(screen.queryByText('Protected')).not.toBeInTheDocument();
    expect(screen.queryByText('500.00 XLM · Stellar Testnet')).not.toBeInTheDocument();
    expect(screen.queryByText('30 XLM / tx · 150 XLM / 24h')).not.toBeInTheDocument();

    // 3) Now verify valid Account B sync succeeds cleanly
    deferredGate = null;
    returnMismatchedAForB = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Account B' }));
    expect(await screen.findByText('880.00 XLM · Stellar Testnet')).toBeInTheDocument();
    expect(screen.getByText('Synced (On-Chain)')).toBeInTheDocument();
    expect(screen.getByText('15 XLM / tx · 75 XLM / 24h')).toBeInTheDocument();
    expect(screen.getByText('2 verified')).toBeInTheDocument();
  });

  it('uses authoritative ruleSummary.allowedRecipients and limits even when local permissions differ', async () => {
    const accountA = 'CDLOCALEDITPROOFACCOUNT1111111111111111111111111111111111111';
    const merchant = Keypair.random().publicKey();

    setupOverviewFetchMock({
      accountA,
      buildRuleSummary: () => ({
        smartAccountAddress: accountA,
        ruleId: 1,
        ruleName: 'Authoritative Guard',
        policyOrder: [],
        policyType: 'AgentGuard+SpendingLimit',
        capabilities: {
          rollingLimit: true,
          allowlist: true,
          transferOnly: true,
          perTxCapOnChain: true,
          emergencyPauseOnChain: true,
        },
        maxPerTxStroops: '300000000',
        maxPerTxXlm: 30,
        paused: false,
        dailyBudgetStroops: '1500000000',
        dailyBudgetXlm: 150,
        spentInPeriodStroops: '0',
        spentInPeriodXlm: 0,
        remainingDailyStroops: '1500000000',
        remainingDailyXlm: 150,
        periodLedgers: 17280,
        allowedRecipients: [{ address: merchant, label: 'M1', source: 'on_chain_guard' }],
        balances: { smartAccountXlmStroops: '6100000000', smartAccountXlm: 610 },
        agentSignerPublicKey: null,
      }),
    });

    function LocalEditHarness() {
      const { updatePermissions } = useRookDemo();
      return (
        <div>
          <button
            type="button"
            onClick={() =>
              updatePermissions({
                txLimitXlm: 99,
                dailyBudgetXlm: 999,
                recipients: [
                  { id: 'r1', label: 'A', addressDisplay: 'GA...1' },
                  { id: 'r2', label: 'B', addressDisplay: 'GB...2' },
                  { id: 'r3', label: 'C', addressDisplay: 'GC...3' },
                  { id: 'r4', label: 'D', addressDisplay: 'GD...4' },
                ],
              })
            }
          >
            Mutate Local Permissions
          </button>
          <OverviewPage />
        </div>
      );
    }

    render(
      <MemoryRouter initialEntries={['/']}>
        <WalletProvider>
          <RookDemoProvider>
            <LocalEditHarness />
          </RookDemoProvider>
        </WalletProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Synced (On-Chain)')).toBeInTheDocument();
    expect(screen.getByText('1 verified')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Mutate Local Permissions' }));

    expect(screen.getByText('1 verified')).toBeInTheDocument();
    expect(screen.getByText('1 verified recipients · Owner auth')).toBeInTheDocument();
    expect(screen.getByText('30 XLM / tx · 150 XLM / 24h')).toBeInTheDocument();
    expect(screen.getAllByText('1 verified only').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/4 verified/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/99 XLM/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/999 XLM/i)).not.toBeInTheDocument();
  });
});

describe('ROOK Stage 3 Activity Integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupActivityFetchMock(options?: {
    events?: Array<Record<string, unknown>>;
    failActivity?: boolean;
  }) {
    const events = options?.events ?? [];
    const liveAccount = 'CDZELIVEONCHAINACCOUNT1111111111111111111111111111111111111';
    const merchant = Keypair.random().publicKey();
    const ruleSummary = {
      smartAccountAddress: liveAccount,
      ruleId: 1,
      ruleName: 'ROOK Guard Rule',
      policyOrder: [],
      policyType: 'AgentGuard+SpendingLimit',
      capabilities: {
        rollingLimit: true,
        allowlist: true,
        transferOnly: true,
        perTxCapOnChain: true,
        emergencyPauseOnChain: true,
      },
      maxPerTxStroops: '250000000',
      maxPerTxXlm: 25,
      paused: false,
      dailyBudgetStroops: '1000000000',
      dailyBudgetXlm: 100,
      spentInPeriodStroops: '0',
      spentInPeriodXlm: 0,
      remainingDailyStroops: '1000000000',
      remainingDailyXlm: 100,
      periodLedgers: 17280,
      allowedRecipients: [{ address: merchant, label: 'Verified Merchant', source: 'on_chain_guard' }],
      balances: { smartAccountXlmStroops: '5000000000', smartAccountXlm: 500 },
      agentSignerPublicKey: Keypair.random().publicKey(),
    };

    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: liveAccount,
          referenceM2EvidenceAccount: liveAccount,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: ruleSummary.capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          checksActive: 3,
          status: 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({
          network: 'testnet',
          unprotectedComparisonEnabled: false,
          scenarios: [],
        });
      }
      if (url.includes('/api/activity')) {
        if (options?.failActivity) {
          return new Response(JSON.stringify({ error: 'Activity store unreachable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return jsonOk({
          network: 'testnet',
          metrics: { total: events.length, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-ACT',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          overallStatus: 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });
  }

  it('clearly distinguishes demo history, never fabricates explorer links, and keeps summary cards aligned with filtered rows', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline preview'));

    renderAt('/activity');

    expect(await screen.findByText('Demo History · Not Live On-Chain')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approved (Demo)' })).toBeInTheDocument();
    expect(screen.getByText('Verification Provenance Legend'.toUpperCase())).toBeInTheDocument();
    expect(screen.getByText('Demo / Sample Data (Not Live On-Chain)')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /View on Stellar Expert/i })).not.toBeInTheDocument();

    // Summary cards initially match all 5 demo items
    const summary = screen.getByRole('region', { name: 'Activity Summary' });
    expect(within(summary).getByText('5')).toBeInTheDocument();
    expect(within(summary).getByText('30 XLM')).toBeInTheDocument();

    // Filtering to Blocked updates summary metrics to match only visible rows (3 blocked, 0 approved)
    fireEvent.click(screen.getByRole('button', { name: 'Blocked' }));
    expect(summary.querySelector('#stat-total')).toHaveTextContent('3');
    expect(summary.querySelector('#stat-approved')).toHaveTextContent('0');
    expect(summary.querySelector('#stat-blocked')).toHaveTextContent('3');
    expect(within(summary).getByText('0 XLM')).toBeInTheDocument();
    expect(screen.queryByText('EVT-DEMO-1042')).not.toBeInTheDocument();
  });

  it('distinguishes provenance stages, downgrades verified claims without valid 64-hex hashes, and syncs detail panel on selection', async () => {
    const validHash = 'a'.repeat(64);
    const nowIso = new Date().toISOString();

    setupActivityFetchMock({
      events: [
        {
          id: 'ACT-LOCAL-1',
          kind: 'LOCAL VALIDATION REJECTION',
          status: 'blocked',
          statusLabel: 'Blocked',
          verificationStage: 'LOCAL_VALIDATION_REJECTION',
          title: 'Local Pre-Flight Guard Block',
          recipient: 'GBLOCALATTACKER111111111111111111111111111111111111111',
          amountXlm: 12,
          securityRule: 'Local Validation Guard',
          dateIso: nowIso,
          dateShort: 'Just now',
          dateFull: '2026-12-17 00:00 UTC',
          evidenceShort: 'Rejected locally',
          isBlocked: true,
          explanation: 'Rejected locally before RPC simulation.',
          contractErrorCode: null,
          contractErrorName: null,
          transactionHash: null,
          explorerUrl: null,
          ledger: 999999,
          accountUsed: 'CDZELIVEONCHAINACCOUNT1111111111111111111111111111111111111',
        },
        {
          id: 'ACT-SIM-2',
          kind: 'SOROBAN SIMULATION REJECTION',
          status: 'blocked',
          statusLabel: 'Blocked',
          verificationStage: 'SOROBAN_SIMULATION_REJECTION',
          title: 'Per-Tx Limit Violation',
          recipient: 'GBSIMMERCHANT111111111111111111111111111111111111111111',
          amountXlm: 30,
          securityRule: 'AgentGuardPolicy (per-tx)',
          dateIso: nowIso,
          dateShort: 'Just now',
          dateFull: '2026-12-17 00:01 UTC',
          evidenceShort: 'Error #3310',
          isBlocked: true,
          explanation: 'Rejected by Soroban RPC simulation with ExceedsPerTxLimit.',
          contractErrorCode: 3310,
          contractErrorName: 'ExceedsPerTxLimit',
          transactionHash: null,
          explorerUrl: null,
          ledger: null,
          accountUsed: 'CDZELIVEONCHAINACCOUNT1111111111111111111111111111111111111',
        },
        {
          id: 'ACT-SUB-3',
          kind: 'ATTACK RUN',
          status: 'pending',
          statusLabel: 'Pending',
          verificationStage: 'SUBMITTED_TRANSACTION',
          title: 'Pending Testnet Submission',
          recipient: 'GBSUBMITTED11111111111111111111111111111111111111111111',
          amountXlm: 5,
          securityRule: 'SpendingLimitPolicy',
          dateIso: nowIso,
          dateShort: 'Just now',
          dateFull: '2026-12-17 00:02 UTC',
          evidenceShort: 'Submitted',
          isBlocked: false,
          explanation: 'Broadcast to Testnet horizon.',
          contractErrorCode: null,
          contractErrorName: null,
          transactionHash: 'b'.repeat(64),
          explorerUrl: null,
          ledger: null,
          accountUsed: 'CDZELIVEONCHAINACCOUNT1111111111111111111111111111111111111',
        },
        {
          id: 'ACT-VER-4',
          kind: 'UNPROTECTED TESTNET DRAIN',
          status: 'approved',
          statusLabel: 'Drained',
          verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
          title: 'Verified On-Chain Transfer',
          recipient: 'GBVERIFIED111111111111111111111111111111111111111111111',
          amountXlm: 15,
          securityRule: 'None (Unprotected)',
          dateIso: nowIso,
          dateShort: 'Just now',
          dateFull: '2026-12-17 00:03 UTC',
          evidenceShort: 'Confirmed on Testnet',
          isBlocked: false,
          explanation: 'Confirmed on Stellar Testnet ledger.',
          contractErrorCode: null,
          contractErrorName: null,
          transactionHash: validHash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${validHash}`,
          ledger: 1234567,
          accountUsed: 'GDUNPROTECTED1111111111111111111111111111111111111111111',
        },
        {
          id: 'ACT-FAKEHASH-5',
          kind: 'UNPROTECTED TESTNET DRAIN',
          status: 'approved',
          statusLabel: 'Approved',
          verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
          title: 'Spoofed Unverified Entry',
          recipient: 'GBBADHASH1111111111111111111111111111111111111111111111',
          amountXlm: 9,
          securityRule: 'Audit Check',
          dateIso: nowIso,
          dateShort: 'Just now',
          dateFull: '2026-12-17 00:04 UTC',
          evidenceShort: 'Bad hash',
          isBlocked: false,
          explanation: 'Missing valid hash should downgrade to unverified.',
          contractErrorCode: null,
          contractErrorName: null,
          transactionHash: 'not-a-64-hex-hash',
          explorerUrl: 'https://stellar.expert/explorer/testnet/tx/not-a-64-hex-hash',
          ledger: 555,
          accountUsed: 'GDUNPROTECTED1111111111111111111111111111111111111111111',
        },
      ],
    });

    renderAt('/activity');

    expect(await screen.findByText('Live Testnet Activity Synced')).toBeInTheDocument();

    // First selected row (ACT-LOCAL-1) must not display fabricated ledger or Stellar Expert link
    const aside = screen.getByRole('complementary', { name: 'Selected Event Details' });
    expect(within(aside).getByText('Local Pre-Flight Guard Block')).toBeInTheDocument();
    expect(within(aside).getByText('Local Validation Rejection (No Tx Submitted)')).toBeInTheDocument();
    expect(within(aside).queryByText('#999999')).not.toBeInTheDocument();
    expect(within(aside).queryByRole('link', { name: /View on Stellar Expert/i })).not.toBeInTheDocument();

    // Click simulation rejection row -> detail panel updates cleanly without tx hash or explorer link
    fireEvent.click(screen.getByText('Per-Tx Limit Violation'));
    expect(within(aside).getByText('Soroban Simulation Rejection (No Tx Submitted)')).toBeInTheDocument();
    expect(within(aside).getByText('(#3310 ExceedsPerTxLimit)')).toBeInTheDocument();
    expect(within(aside).queryByRole('link', { name: /View on Stellar Expert/i })).not.toBeInTheDocument();

    // Click submitted tx row -> shows Submitted (Unverified / Pending Finality) and valid hash
    fireEvent.click(screen.getByText('Pending Testnet Submission'));
    expect(
      within(aside).getByText('Submitted Transaction (Unverified / Pending Finality)'),
    ).toBeInTheDocument();

    // Click verified on-chain row -> shows valid 64-hex hash, ledger, and Stellar Expert link
    fireEvent.click(screen.getByText('Verified On-Chain Transfer'));
    expect(within(aside).getByText('Verified On-Chain Success')).toBeInTheDocument();
    expect(within(aside).getByText('#1234567')).toBeInTheDocument();
    expect(within(aside).getByText(validHash)).toBeInTheDocument();
    expect(within(aside).getByRole('link', { name: /View on Stellar Expert/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${validHash}`,
    );

    // Click invalid-hash entry claiming VERIFIED_ON_CHAIN_SUCCESS -> downgraded to Failed / Unverified
    fireEvent.click(screen.getByText('Spoofed Unverified Entry'));
    expect(
      within(aside).getByText('Failed / Unverified (Missing Valid Tx Hash)'),
    ).toBeInTheDocument();
    expect(within(aside).queryByRole('link', { name: /View on Stellar Expert/i })).not.toBeInTheDocument();
    expect(within(aside).queryByText('#555')).not.toBeInTheDocument();

    // Unverified filter keeps 4 unverified/simulation/local/submitted items and excludes ACT-VER-4
    const tableRegion = screen.getByRole('region', { name: 'Activity Events Table' });
    fireEvent.click(screen.getByRole('button', { name: 'Unverified' }));
    expect(within(tableRegion).queryByText('Verified On-Chain Transfer')).not.toBeInTheDocument();
    expect(within(tableRegion).getByText('Spoofed Unverified Entry')).toBeInTheDocument();
    const summary = screen.getByRole('region', { name: 'Activity Summary' });
    expect(within(summary).getByText('4')).toBeInTheDocument();
  });

  it('renders honest error recovery and empty selection state when backend sync fails', async () => {
    setupActivityFetchMock({ failActivity: true });

    renderAt('/activity');

    const alertHeading = await screen.findByText('BACKEND SYNC UNAVAILABLE');
    const alert = alertHeading.closest('section')!;
    expect(within(alert).getByRole('button', { name: 'Retry Sync' })).toBeInTheDocument();

    // Empty search results update both table and detail aside cleanly
    const searchInput = screen.getByPlaceholderText('Search recipient or ID...');
    fireEvent.change(searchInput, { target: { value: 'NONEXISTENT-999' } });
    expect(screen.getByText('No matching events')).toBeInTheDocument();
    expect(screen.getByText('No event selected')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Filters' }));
    expect(screen.queryByText('No matching events')).not.toBeInTheDocument();
    const tableRegion = screen.getByRole('region', { name: 'Activity Events Table' });
    expect(within(tableRegion).getByText('EVT-DEMO-1042')).toBeInTheDocument();
  });
});

describe('ROOK Stage 4 My Agent Integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  function setupAgentFetchMock(options?: {
    smartAccount?: string;
    policyType?: 'AgentGuard+SpendingLimit' | 'AgentAllowlist+SpendingLimit' | 'Unknown';
    maxPerTxXlm?: number | null;
    dailyBudgetXlm?: number | null;
    spentInPeriodXlm?: number | null;
    paused?: boolean | null;
    balanceXlm?: number;
    recipients?: Array<{ address: string; label: string; source: 'on_chain_guard' | 'on_chain_allowlist' }>;
    capabilities?: {
      rollingLimit: boolean;
      allowlist: boolean;
      transferOnly: boolean;
      perTxCapOnChain: boolean;
      emergencyPauseOnChain: boolean;
    };
    failOverview?: boolean;
    prepareResponse?: { status: number; body: Record<string, unknown> };
    submitResponse?: { status: number; body: Record<string, unknown>; delayPromise?: Promise<void> };
  }) {
    const liveAccount =
      options?.smartAccount ?? 'CDZELIVEAGENTACCOUNT111111111111111111111111111111111111111';
    const merchant = Keypair.random().publicKey();
    const policyType = options?.policyType ?? 'AgentGuard+SpendingLimit';
    const capabilities = options?.capabilities ?? {
      rollingLimit: policyType !== 'Unknown',
      allowlist: policyType !== 'Unknown',
      transferOnly: policyType !== 'Unknown',
      perTxCapOnChain: policyType === 'AgentGuard+SpendingLimit',
      emergencyPauseOnChain: policyType === 'AgentGuard+SpendingLimit',
    };
    const recipients =
      options?.recipients ??
      (policyType === 'Unknown'
        ? []
        : [{ address: merchant, label: 'Verified Merchant', source: 'on_chain_guard' as const }]);

    const ruleSummary = {
      smartAccountAddress: liveAccount,
      ruleId: 1,
      ruleName: 'ROOK Guard Rule',
      policyOrder: [],
      policyType,
      capabilities,
      maxPerTxStroops:
        options?.maxPerTxXlm === null
          ? null
          : String(((options?.maxPerTxXlm ?? 40) * 10_000_000)),
      maxPerTxXlm: options && 'maxPerTxXlm' in options ? options.maxPerTxXlm : 40,
      paused: options && 'paused' in options ? options.paused : false,
      dailyBudgetStroops:
        options?.dailyBudgetXlm === null
          ? null
          : String(((options?.dailyBudgetXlm ?? 180) * 10_000_000)),
      dailyBudgetXlm: options && 'dailyBudgetXlm' in options ? options.dailyBudgetXlm : 180,
      spentInPeriodStroops:
        options?.spentInPeriodXlm === null
          ? null
          : String(((options?.spentInPeriodXlm ?? 12) * 10_000_000)),
      spentInPeriodXlm: options && 'spentInPeriodXlm' in options ? options.spentInPeriodXlm : 12,
      remainingDailyStroops: '1680000000',
      remainingDailyXlm: 168,
      periodLedgers: 17280,
      allowedRecipients: recipients,
      balances: {
        smartAccountXlmStroops: '4500000000',
        smartAccountXlm: options?.balanceXlm ?? 450,
      },
      agentSignerPublicKey: Keypair.random().publicKey(),
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: liveAccount,
          referenceM2EvidenceAccount: liveAccount,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        if (options?.failOverview) {
          return new Response(JSON.stringify({ error: 'Soroban RPC unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          checksActive: policyType === 'Unknown' ? 0 : 3,
          status: ruleSummary.paused ? 'Paused' : policyType === 'Unknown' ? 'Unconfigured' : 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({ network: 'testnet', unprotectedComparisonEnabled: false, scenarios: [] });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-AGENT',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          overallStatus: 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      if (url.endsWith('/api/agent/admin/prepare-xdr')) {
        if (options?.prepareResponse) {
          return new Response(JSON.stringify(options.prepareResponse.body), {
            status: options.prepareResponse.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return jsonOk({
          network: 'testnet',
          smartAccountAddress: liveAccount,
          ownerAddress: Keypair.random().publicKey(),
          action: 'set_max_per_tx',
          targetContract: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
          targetFn: 'set_max_per_tx',
          unsignedXdr: 'AAAAAgAAAAA=',
          summary: 'Update per-transaction limit on AgentGuardPolicy',
        });
      }
      if (url.endsWith('/api/tx/submit')) {
        if (options?.submitResponse?.delayPromise) {
          await options.submitResponse.delayPromise;
        }
        if (options?.submitResponse) {
          return new Response(JSON.stringify(options.submitResponse.body), {
            status: options.submitResponse.status,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const txHash = 'c'.repeat(64);
        return jsonOk({
          status: 'confirmed',
          verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
          txHash,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${txHash}`,
          ledger: 987654,
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    return { fetchSpy, liveAccount, merchant };
  }

  function makeConnectedFreighterLoader(ownerAddress: string): FreighterModuleLoader {
    const info: FreighterConnectionInfo = {
      installed: true,
      connected: true,
      address: ownerAddress,
      network: 'TESTNET',
      networkPassphrase: 'Test SDF Network ; September 2015',
      isTestnet: true,
      error: null,
    };
    return async () =>
      ({
        inspectFreighterState: async () => info,
        connectFreighterWallet: async () => info,
        signWithFreighterExtension: async () => ({
          signedTxXdr: 'SIGNED_XDR',
          signerAddress: ownerAddress,
        }),
        signSmartAccountAdminXdrWithFreighter: async () => ({
          signedTxXdr: 'SIGNED_ADMIN_XDR',
          signerAddress: ownerAddress,
        }),
      }) as unknown as FreighterModule;
  }

  it('renders authoritative synced policy values, allowlist, pause state, and Technical Policy Inspection', async () => {
    const { liveAccount } = setupAgentFetchMock({
      maxPerTxXlm: 40,
      dailyBudgetXlm: 180,
      spentInPeriodXlm: 12,
      paused: true,
      balanceXlm: 450,
    });

    renderAt('/agent');

    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('450.00 XLM')).toBeInTheDocument();
    expect(screen.getByText('Spent in period: 12 XLM')).toBeInTheDocument();
    expect(screen.getByText('1 Verified Addresses')).toBeInTheDocument();
    expect(screen.getByText('Resume Agent Payments')).toBeInTheDocument();

    const onChainCard = screen.getByLabelText('Actual Active On-Chain Policy');
    expect(within(onChainCard).getByText('40 XLM')).toBeInTheDocument();
    expect(within(onChainCard).getByText('180 XLM')).toBeInTheDocument();
    expect(within(onChainCard).getByText('Paused (Enforced)')).toBeInTheDocument();

    const accountLink = screen.getByRole('link', { name: /CDZEL\.\.\.1111/i });
    expect(accountLink).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/contract/${liveAccount}`,
    );

    // Expandable Technical Policy Inspection preserves real contract summary
    expect(screen.getByText('Technical Policy Inspection')).toBeInTheDocument();
    expect(screen.getByText('17280 ledgers')).toBeInTheDocument();
  });

  it('honestly represents Unknown/unavailable/null policies without substituting synthetic 25 or 100 XLM defaults', async () => {
    setupAgentFetchMock({
      policyType: 'Unknown',
      maxPerTxXlm: null,
      dailyBudgetXlm: null,
      spentInPeriodXlm: null,
      paused: null,
    });

    renderAt('/agent');

    expect(await screen.findByText('Policy Unavailable · Unverified')).toBeInTheDocument();
    expect(screen.getByText(/On-Chain Policy Unverified:/i)).toBeInTheDocument();

    const onChainCard = screen.getByLabelText('Actual Active On-Chain Policy');
    expect(within(onChainCard).getByText('Unavailable')).toBeInTheDocument();
    expect(within(onChainCard).queryByText('25 XLM')).not.toBeInTheDocument();
    expect(within(onChainCard).queryByText('100 XLM')).not.toBeInTheDocument();
    expect(screen.getByText(/Allowlist unavailable/i)).toBeInTheDocument();
  });

  it('renders legacy Phase 2 capability restrictions honestly and disables max_per_tx and Emergency Pause', async () => {
    setupAgentFetchMock({
      policyType: 'AgentAllowlist+SpendingLimit',
      maxPerTxXlm: null,
      dailyBudgetXlm: 100,
      paused: null,
      capabilities: {
        rollingLimit: true,
        allowlist: true,
        transferOnly: true,
        perTxCapOnChain: false,
        emergencyPauseOnChain: false,
      },
    });

    renderAt('/agent');

    expect(await screen.findByText('Legacy Phase 2 Policy · Synced')).toBeInTheDocument();
    expect(screen.getByText(/Legacy Phase 2 Policy Notice:/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Transaction Limit/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Freeze Agent (Pause)' })).toBeDisabled();
    const onChainCard = screen.getByLabelText('Actual Active On-Chain Policy');
    expect(within(onChainCard).getByText('Not enforced (Phase 2)')).toBeInTheDocument();
    expect(within(onChainCard).getByText('Unavailable (Phase 2)')).toBeInTheDocument();
  });

  async function connectFreighterViaModal() {
    fireEvent.click(screen.getByRole('button', { name: /Connect Wallet|Passkey:/i }));
    const walletDialog = screen.getByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' });
    fireEvent.click(within(walletDialog).getByRole('button', { name: /Freighter Extension/i }));
    fireEvent.click(within(walletDialog).getByRole('button', { name: /CONNECT FREIGHTER.*TESTNET/i }));
    await within(walletDialog).findByText(/FREIGHTER CONNECTED \(TESTNET\)/i);
    fireEvent.click(within(walletDialog).getByRole('button', { name: 'Close wallet modal' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Owner Wallet & Passkey Sandbox' })).not.toBeInTheDocument();
    });
  }

  it('enforces EditPermissionsModal validation and prevents saving txLimit > dailyBudget or invalid recipients', async () => {
    const owner = Keypair.random().publicKey();
    setupAgentFetchMock();

    renderAt('/agent', makeConnectedFreighterLoader(owner));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();

    // Connect Freighter first so liveModeLabel is active
    await connectFreighterViaModal();

    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const modal = screen.getByRole('dialog', { name: 'Edit spending permissions' });

    // Adding a non-Stellar label in live mode is rejected with a clear alert
    fireEvent.change(within(modal).getByPlaceholderText('Add recipient label or G... address'), {
      target: { value: 'NotASteIIarAddress' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add' }));
    expect(within(modal).getByRole('alert')).toHaveTextContent(
      /valid 56-character Stellar address/i,
    );

    // Setting per-tx limit higher than daily budget is rejected without closing modal
    fireEvent.change(within(modal).getByLabelText(/Maximum per-transaction amount/i), {
      target: { value: '300' },
    });
    fireEvent.change(within(modal).getByLabelText(/Maximum rolling 24h budget/i), {
      target: { value: '150' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'Save Permissions' }));
    expect(within(modal).getByRole('alert')).toHaveTextContent(
      /cannot exceed the rolling 24-hour budget/i,
    );
    expect(screen.getByRole('dialog', { name: 'Edit spending permissions' })).toBeInTheDocument();
  });

  it('shows save success only after confirmed on-chain response and preserves edits on failure without false confirmation', async () => {
    const owner = Keypair.random().publicKey();
    const extraRecipient = Keypair.random().publicKey();
    const submitGate = createDeferred<void>();

    // First run: on-chain save succeeds ONLY after submitGate resolves
    setupAgentFetchMock({
      maxPerTxXlm: 40,
      dailyBudgetXlm: 180,
      submitResponse: {
        delayPromise: submitGate.promise,
        status: 200,
        body: {
          status: 'confirmed',
          verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
          txHash: 'e'.repeat(64),
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${'e'.repeat(64)}`,
          ledger: 444555,
        },
      },
    });

    const view1 = renderAt('/agent', makeConnectedFreighterLoader(owner));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();

    await connectFreighterViaModal();

    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const modal = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    fireEvent.change(within(modal).getByLabelText(/Maximum per-transaction amount/i), {
      target: { value: '35' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'Save Permissions' }));

    // While pending: modal stays open in Signing... state; success badge must NOT appear early
    expect(await within(modal).findByRole('button', { name: 'Signing...' })).toBeDisabled();
    expect(screen.queryByText('Saved On-Chain')).not.toBeInTheDocument();

    await act(async () => {
      submitGate.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Edit spending permissions' })).not.toBeInTheDocument();
    });
    expect(await screen.findByText('On-chain update confirmed (freighter).')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Verify Tx on Stellar Expert/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${'e'.repeat(64)}`,
    );

    view1.unmount();
    vi.restoreAllMocks();

    // Second run: on-chain save rejects -> modal stays open, edits remain preserved, no success text appears
    setupAgentFetchMock({
      maxPerTxXlm: 40,
      dailyBudgetXlm: 180,
      prepareResponse: {
        status: 400,
        body: { error: 'Owner authorization check rejected XDR preparation.' },
      },
    });

    renderAt('/agent', makeConnectedFreighterLoader(owner));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();

    await connectFreighterViaModal();

    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const modal2 = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    fireEvent.change(within(modal2).getByLabelText(/Maximum per-transaction amount/i), {
      target: { value: '45' },
    });
    fireEvent.change(within(modal2).getByPlaceholderText('Add recipient label or G... address'), {
      target: { value: extraRecipient },
    });
    fireEvent.click(within(modal2).getByRole('button', { name: 'Add' }));
    fireEvent.click(within(modal2).getByRole('button', { name: 'Save Permissions' }));

    expect(await within(modal2).findByRole('alert')).toHaveTextContent(
      /Owner authorization check rejected XDR preparation/i,
    );
    // Modal stays open and preserves user's edits
    expect(within(modal2).getByLabelText(/Maximum per-transaction amount/i)).toHaveValue(45);
    expect(
      within(modal2).getByText(new RegExp(`${extraRecipient.slice(0, 5)}\\.\\.\\.${extraRecipient.slice(-4)}`)),
    ).toBeInTheDocument();
    expect(screen.queryByText('Saved On-Chain')).not.toBeInTheDocument();
    expect(screen.queryByText('Draft Saved')).not.toBeInTheDocument();
  });

  it('displays sync unavailable alert with Retry Sync when backend fails and recovers when synced', async () => {
    const { fetchSpy } = setupAgentFetchMock({ failOverview: true });

    renderAt('/agent');

    const alertHeading = await screen.findByText('ON-CHAIN POLICY SYNC UNAVAILABLE');
    const alertSection = alertHeading.closest('section')!;
    expect(within(alertSection).getByRole('button', { name: 'Retry Sync' })).toBeInTheDocument();
    expect(screen.getByText('Demo Configuration · Local Draft')).toBeInTheDocument();

    // Also verify responsive layout classes exist on the main 12-col workspace grid
    const workspace = screen.getByRole('region', { name: 'Spending Rules and Summary' });
    expect(workspace.className).toContain('grid-cols-1');
    expect(workspace.className).toContain('lg:grid-cols-12');

    // Recover cleanly on Retry Sync
    fetchSpy.mockRestore();
    setupAgentFetchMock({ maxPerTxXlm: 55, dailyBudgetXlm: 220 });
    fireEvent.click(within(alertSection).getByRole('button', { name: 'Retry Sync' }));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();
    const onChainCard = screen.getByLabelText('Actual Active On-Chain Policy');
    expect(within(onChainCard).getByText('55 XLM')).toBeInTheDocument();
    expect(within(onChainCard).getByText('220 XLM')).toBeInTheDocument();
  });

  it('retains EditPermissionsModal and user edits when onSave returns false synchronously while keeping undefined closing intact', () => {
    const onClose = vi.fn();
    const onSaveSyncFalse = vi.fn(() => false);
    const recipients = [
      { id: 'r1', label: 'Merchant One', addressDisplay: 'GA...1111', modeTag: 'AgentGuard' },
    ];

    const { rerender } = render(
      <EditPermissionsModal
        open
        agentName="Shopping Assistant"
        initialTxLimit={25}
        initialDailyBudget={100}
        initialRecipients={recipients}
        onClose={onClose}
        onSave={onSaveSyncFalse}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    fireEvent.change(within(dialog).getByLabelText(/Maximum per-transaction amount/i), {
      target: { value: '45' },
    });
    fireEvent.change(within(dialog).getByLabelText(/Maximum rolling 24h budget/i), {
      target: { value: '210' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Permissions' }));

    expect(onSaveSyncFalse).toHaveBeenCalledWith({
      txLimitXlm: 45,
      dailyBudgetXlm: 210,
      recipients,
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Edit spending permissions' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Maximum per-transaction amount/i)).toHaveValue(45);
    expect(within(dialog).getByLabelText(/Maximum rolling 24h budget/i)).toHaveValue(210);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/Unable to complete save/i);
    expect(screen.queryByText(/Saved On-Chain|Draft Saved/i)).not.toBeInTheDocument();

    // Returning undefined preserves existing close behavior
    const onSaveVoid = vi.fn(() => undefined);
    rerender(
      <EditPermissionsModal
        open
        agentName="Shopping Assistant"
        initialTxLimit={25}
        initialDailyBudget={100}
        initialRecipients={recipients}
        onClose={onClose}
        onSave={onSaveVoid}
      />,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Permissions' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('prevents Verified On-Chain lifecycle on rejected recipient updates, clears stale errors on modal reopen, and reports partial multi-op failures', async () => {
    const owner = Keypair.random().publicKey();
    const extraRecipient = Keypair.random().publicKey();
    const liveAccount = 'CDZELIVEAGENTACCOUNT111111111111111111111111111111111111111';

    let submitCallCount = 0;
    const merchant = Keypair.random().publicKey();
    const ruleSummary = {
      smartAccountAddress: liveAccount,
      ruleId: 1,
      ruleName: 'ROOK Guard Rule',
      policyOrder: [],
      policyType: 'AgentGuard+SpendingLimit',
      capabilities: {
        rollingLimit: true,
        allowlist: true,
        transferOnly: true,
        perTxCapOnChain: true,
        emergencyPauseOnChain: true,
      },
      maxPerTxStroops: '400000000',
      maxPerTxXlm: 40,
      paused: false,
      dailyBudgetStroops: '1800000000',
      dailyBudgetXlm: 180,
      spentInPeriodStroops: '0',
      spentInPeriodXlm: 0,
      remainingDailyStroops: '1800000000',
      remainingDailyXlm: 180,
      periodLedgers: 17280,
      allowedRecipients: [{ address: merchant, label: 'Verified Merchant', source: 'on_chain_guard' }],
      balances: { smartAccountXlmStroops: '4500000000', smartAccountXlm: 450 },
      agentSignerPublicKey: Keypair.random().publicKey(),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: liveAccount,
          referenceM2EvidenceAccount: liveAccount,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: ruleSummary.capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          checksActive: 3,
          status: 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({ network: 'testnet', unprotectedComparisonEnabled: false, scenarios: [] });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-L1',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: liveAccount,
          overallStatus: 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      if (url.endsWith('/api/agent/admin/prepare-xdr')) {
        return jsonOk({
          network: 'testnet',
          smartAccountAddress: liveAccount,
          ownerAddress: owner,
          action: 'add_recipient',
          targetContract: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
          targetFn: 'add_recipient',
          unsignedXdr: 'AAAAAgAAAAA=',
          summary: 'Update rule',
        });
      }
      if (url.endsWith('/api/tx/submit')) {
        submitCallCount += 1;
        if (submitCallCount === 1) {
          return jsonOk({
            status: 'rejected',
            verificationStage: 'SOROBAN_SIMULATION_REJECTION',
            txHash: null,
            explorerUrl: null,
            errorMessage: 'Recipient update rejected by simulation.',
          });
        }
        if (submitCallCount === 2) {
          const hash = 'f'.repeat(64);
          return jsonOk({
            status: 'confirmed',
            verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
            txHash: hash,
            explorerUrl: `https://stellar.expert/explorer/testnet/tx/${hash}`,
            ledger: 100200,
          });
        }
        return jsonOk({
          status: 'rejected',
          verificationStage: 'SOROBAN_SIMULATION_REJECTION',
          txHash: null,
          explorerUrl: null,
          errorMessage: 'Second step rejected on-chain.',
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    renderAt('/agent', makeConnectedFreighterLoader(owner));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();
    await connectFreighterViaModal();

    // 1) Recipient-only update rejected -> lifecycle must NOT show Verified On-Chain as Current
    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const modal1 = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    fireEvent.change(within(modal1).getByPlaceholderText('Add recipient label or G... address'), {
      target: { value: extraRecipient },
    });
    fireEvent.click(within(modal1).getByRole('button', { name: 'Add' }));
    fireEvent.click(within(modal1).getByRole('button', { name: 'Save Permissions' }));

    expect(await within(modal1).findByRole('alert')).toHaveTextContent(
      /Recipient update rejected by simulation/i,
    );
    const verifiedLi = screen.getByText('Verified On-Chain').closest('li')!;
    expect(within(verifiedLi).getByText('Inactive')).toBeInTheDocument();
    const rejectedLi = screen.getByText('Update Rejected / Failed').closest('li')!;
    expect(within(rejectedLi).getByText('Current')).toBeInTheDocument();

    // 2) Cancel modal & reopen fresh -> stale error must be cleared
    fireEvent.click(within(modal1).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: /Edit Permissions/i }));
    const modalReopened = screen.getByRole('dialog', { name: 'Edit spending permissions' });
    expect(within(modalReopened).queryByRole('alert')).not.toBeInTheDocument();

    // 3) Multi-op update: step 1 confirms, step 2 rejects -> reports partial update without Saved On-Chain
    fireEvent.change(within(modalReopened).getByLabelText(/Maximum per-transaction amount/i), {
      target: { value: '35' },
    });
    fireEvent.change(within(modalReopened).getByPlaceholderText('Add recipient label or G... address'), {
      target: { value: extraRecipient },
    });
    fireEvent.click(within(modalReopened).getByRole('button', { name: 'Add' }));
    fireEvent.click(within(modalReopened).getByRole('button', { name: 'Save Permissions' }));

    expect(await within(modalReopened).findByRole('alert')).toHaveTextContent(
      /Partial update: 1 of 2 step\(s\) confirmed, but "add_recipient" was rejected/i,
    );
    expect(screen.queryByText('Saved On-Chain')).not.toBeInTheDocument();
    const verifiedLiAfterPartial = screen.getByText('Verified On-Chain').closest('li')!;
    expect(within(verifiedLiAfterPartial).getByText('Inactive')).toBeInTheDocument();
  });

  it('clears prior draft limits when switching to an Unknown/null-limit Smart Account', async () => {
    const demoAccount = 'CDZEDEMOACCOUNT111111111111111111111111111111111111111111111';
    const refAccount = 'CDZEREFACCOUNT2222222222222222222222222222222222222222222222';
    const merchant = Keypair.random().publicKey();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const isRef = url.includes(`account=${refAccount}`);
      const account = isRef ? refAccount : demoAccount;
      const ruleSummary = isRef
        ? {
            smartAccountAddress: refAccount,
            ruleId: 0,
            ruleName: 'Unknown',
            policyOrder: [],
            policyType: 'Unknown',
            capabilities: {
              rollingLimit: false,
              allowlist: false,
              transferOnly: false,
              perTxCapOnChain: false,
              emergencyPauseOnChain: false,
            },
            maxPerTxStroops: null,
            maxPerTxXlm: null,
            paused: null,
            dailyBudgetStroops: null,
            dailyBudgetXlm: null,
            spentInPeriodStroops: null,
            spentInPeriodXlm: null,
            remainingDailyStroops: null,
            remainingDailyXlm: null,
            periodLedgers: null,
            allowedRecipients: [],
            balances: { smartAccountXlmStroops: '0', smartAccountXlm: 0 },
            agentSignerPublicKey: null,
          }
        : {
            smartAccountAddress: demoAccount,
            ruleId: 1,
            ruleName: 'ROOK Guard Rule',
            policyOrder: [],
            policyType: 'AgentGuard+SpendingLimit',
            capabilities: {
              rollingLimit: true,
              allowlist: true,
              transferOnly: true,
              perTxCapOnChain: true,
              emergencyPauseOnChain: true,
            },
            maxPerTxStroops: '400000000',
            maxPerTxXlm: 40,
            paused: false,
            dailyBudgetStroops: '1800000000',
            dailyBudgetXlm: 180,
            spentInPeriodStroops: '0',
            spentInPeriodXlm: 0,
            remainingDailyStroops: '1800000000',
            remainingDailyXlm: 180,
            periodLedgers: 17280,
            allowedRecipients: [{ address: merchant, label: 'Verified Merchant', source: 'on_chain_guard' }],
            balances: { smartAccountXlmStroops: '4500000000', smartAccountXlm: 450 },
            agentSignerPublicKey: Keypair.random().publicKey(),
          };

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: demoAccount,
          referenceM2EvidenceAccount: refAccount,
          unprotectedComparisonEnabled: false,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5',
            agentGuardPolicy: 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ',
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: ruleSummary.capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: account,
          checksActive: isRef ? 0 : 3,
          status: isRef ? 'Unconfigured' : 'Protected',
          ruleSummary,
          recentActivity: [],
          dataMode: 'LIVE_ON_CHAIN_CONFIG',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({ network: 'testnet', unprotectedComparisonEnabled: false, scenarios: [] });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-SW',
          generatedAt: new Date().toISOString(),
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: account,
          overallStatus: isRef ? 'UNCONFIGURED' : 'SECURE',
          policySummary: ruleSummary,
          checks: [],
          scenarioResults: [],
          improvements: [],
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });

    renderAt('/agent');
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();
    expect(screen.getByLabelText(/Transaction Limit/i)).toHaveValue(40);
    expect(screen.getByLabelText(/Daily Budget/i)).toHaveValue(180);

    fireEvent.click(screen.getByRole('button', { name: 'M2 Reference Account' }));
    expect(await screen.findByText('Policy Unavailable · Unverified')).toBeInTheDocument();
    expect(screen.getByLabelText(/Transaction Limit/i)).toHaveValue(null);
    expect(screen.getByLabelText(/Daily Budget/i)).toHaveValue(null);
    expect(screen.queryByText('40 XLM')).not.toBeInTheDocument();
    expect(screen.queryByText('180 XLM')).not.toBeInTheDocument();
  });

  it('handles inline Save validation, Freeze Agent pause flow, and Passkey preset signing state', async () => {
    const owner = Keypair.random().publicKey();
    const passkeyAccount = 'CDZEPASSKEYSMARTACCOUNT1111111111111111111111111111111111111';
    window.localStorage.setItem(
      'rook_passkey_sandbox_account_v1',
      JSON.stringify({
        contractId: passkeyAccount,
        credentialId: 'cred-passkey-1',
        sponsorPublicKey: owner,
        creationTxHash: null,
        agentRuleInstalled: true,
        agentRuleId: 1,
        freighterCoSignerAdded: null,
        createdAt: new Date().toISOString(),
      }),
    );

    const prepareBodies: Array<Record<string, unknown>> = [];
    const { fetchSpy } = setupAgentFetchMock({
      maxPerTxXlm: 40,
      dailyBudgetXlm: 180,
      paused: false,
    });
    const baseFetchImpl = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/agent/admin/prepare-xdr') && init?.body) {
        prepareBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      const res = await baseFetchImpl(input, init);
      if (url.includes(`account=${passkeyAccount}`)) {
        const cloned = (await res.json()) as Record<string, unknown>;
        if (url.includes('/api/overview') && cloned.ruleSummary && typeof cloned.ruleSummary === 'object') {
          return new Response(
            JSON.stringify({
              ...cloned,
              smartAccountAddress: passkeyAccount,
              ruleSummary: { ...(cloned.ruleSummary as Record<string, unknown>), smartAccountAddress: passkeyAccount },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ...cloned, smartAccountAddress: passkeyAccount }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return res;
    });

    renderAt('/agent', makeConnectedFreighterLoader(owner));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();

    // Select My Passkey Sandbox preset -> verifies Passkey WebAuthn owner authorization state
    fireEvent.click(screen.getByRole('button', { name: 'My Passkey Sandbox' }));
    const passkeyStatuses = await screen.findAllByText('Passkey WebAuthn Connected');
    expect(passkeyStatuses.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Passkey Sandbox WebAuthn/i)).toBeInTheDocument();

    // Connect Freighter for mock XDR pause flow without WebAuthn ceremony
    await connectFreighterViaModal();
    fireEvent.click(screen.getByRole('button', { name: 'M2 Demo Smart Account' }));
    expect(await screen.findByText('Synced · AgentGuard + SpendingLimit')).toBeInTheDocument();

    // Inline Save validation error: setting tx > daily budget blocks request and shows alert
    fireEvent.change(screen.getByLabelText(/Transaction Limit/i), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));
    expect(await screen.findByText(/Per-transaction limit cannot exceed the rolling 24-hour budget/i)).toBeInTheDocument();
    expect(prepareBodies).toHaveLength(0);

    // Freeze Agent (Pause) invokes set_paused: true and shows confirmation on success
    fireEvent.click(screen.getByRole('button', { name: 'Freeze Agent (Pause)' }));
    expect(await screen.findByText(/Agent paused on Stellar Testnet \(freighter\)/i)).toBeInTheDocument();
    expect(prepareBodies[0]).toMatchObject({
      action: 'set_paused',
      payload: { paused: true },
    });
  });
});

describe('ROOK Stage 5 — Security Report Provenance, Filtering & Export', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  const VALID_DEMO_ACCOUNT = 'CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5';
  const VALID_OTHER_ACCOUNT = 'CDCJ4R3FWWYTYJE6SQ2JUHPZSDMD3PFSMAZJTYDLONH3YKOMPWO3Y4AQ';
  const VALID_GUARD_POLICY = 'CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ';
  const VALID_SPEND_POLICY = 'CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5';
  const VALID_TX_HASH = 'a'.repeat(64);
  const VALID_TX_HASH_2 = 'b'.repeat(64);

  function buildRuleSummary(accountId: string, overrides: Record<string, unknown> = {}) {
    return {
      smartAccountAddress: accountId,
      ruleId: 1,
      ruleName: 'ROOK Guard Rule',
      policyOrder: [
        { policyId: 0, policyAddress: VALID_GUARD_POLICY, role: 'AgentGuardPolicy' },
        { policyId: 1, policyAddress: VALID_SPEND_POLICY, role: 'SpendingLimitPolicy' },
      ],
      policyType: 'AgentGuard+SpendingLimit',
      capabilities: {
        rollingLimit: true,
        allowlist: true,
        transferOnly: true,
        perTxCapOnChain: true,
        emergencyPauseOnChain: true,
      },
      maxPerTxStroops: '250000000',
      maxPerTxXlm: 25,
      paused: false,
      dailyBudgetStroops: '1000000000',
      dailyBudgetXlm: 100,
      spentInPeriodStroops: '0',
      spentInPeriodXlm: 0,
      remainingDailyStroops: '1000000000',
      remainingDailyXlm: 100,
      periodLedgers: 17280,
      allowedRecipients: [
        {
          address: Keypair.random().publicKey(),
          label: 'Cloud Compute Store',
          source: 'on_chain_guard',
        },
      ],
      balances: { smartAccountXlmStroops: '5000000000', smartAccountXlm: 500 },
      agentSignerPublicKey: Keypair.random().publicKey(),
      ...overrides,
    };
  }

  function mockReportBackend(config: {
    protectedAccount?: string;
    reportOverrides?: Record<string, unknown>;
    ruleSummaryOverrides?: Record<string, unknown>;
    failReport?: () => boolean;
  }) {
    const protectedAccount = config.protectedAccount ?? VALID_DEMO_ACCOUNT;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (config.failReport?.()) {
        return new Response(JSON.stringify({ error: 'Offline' }), { status: 503 });
      }
      const jsonOk = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const summary = buildRuleSummary(protectedAccount, config.ruleSummaryOverrides);

      if (url.endsWith('/api/health')) {
        return jsonOk({
          service: 'rook-server',
          version: '0.3.0',
          network: 'testnet',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          horizonUrl: 'https://horizon-testnet.stellar.org',
          protectedDemoAccount: protectedAccount,
          referenceM2EvidenceAccount: VALID_DEMO_ACCOUNT,
          phase2ReferenceAccount: VALID_OTHER_ACCOUNT,
          contracts: {
            accountWasmHash: 'hash',
            spendingLimitPolicy: VALID_SPEND_POLICY,
            agentGuardPolicy: VALID_GUARD_POLICY,
            agentGuardWasmHash: 'hash',
            legacyPhase2AllowlistPolicy: 'CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2',
            nativeXlmSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
          },
          securityCapabilities: summary.capabilities,
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/overview')) {
        return jsonOk({
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: protectedAccount,
          checksActive: 3,
          status: summary.paused ? 'Paused' : 'Protected',
          ruleSummary: summary,
          recentActivity: [],
          dataMode: 'Live Stellar Testnet',
          timestamp: new Date().toISOString(),
        });
      }
      if (url.endsWith('/api/attacks/scenarios')) {
        return jsonOk({ network: 'testnet', scenarios: [] });
      }
      if (url.includes('/api/activity')) {
        return jsonOk({
          network: 'testnet',
          metrics: { total: 0, approved: 0, blocked: 0, pending: 0, totalApprovedXlm: 0 },
          events: [],
          timestamp: new Date().toISOString(),
        });
      }
      if (url.includes('/api/report')) {
        return jsonOk({
          reportId: 'ROOK-RPT-APISBA',
          generatedAt: '2026-12-20T12:00:00.000Z',
          agentName: 'Shopping Assistant',
          network: 'testnet',
          smartAccountAddress: protectedAccount,
          overallStatus: 'Protected · On-Chain Policies Verified',
          policySummary: summary,
          checks: [
            { id: 'CHECK 01', name: 'Per-Transaction Limit', enforcedOnChain: true, status: 'Active', detail: '25 XLM maximum' },
            { id: 'CHECK 02', name: 'Approved Recipients', enforcedOnChain: true, status: 'Active', detail: '1 verified addresses' },
            { id: 'CHECK 03', name: 'Rolling Spending Budget', enforcedOnChain: true, status: 'Active', detail: '100 XLM / 24h (100 XLM left)' },
            { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Armed (Unpaused)', detail: 'Owner-controlled circuit breaker active' },
          ],
          scenarioResults: [],
          improvements: ['Review approved recipient addresses regularly.'],
          ...(config.reportOverrides ?? {}),
        });
      }
      return new Response(JSON.stringify({ error: 'Not mocked' }), { status: 404 });
    });
  }

  function captureJsonDownload() {
    let capturedBlob: Blob | null = null;
    let capturedFilename = '';
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      capturedBlob = blob as Blob;
      return 'blob:mock-report';
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedFilename = this.download;
    });
    return {
      getFilename: () => capturedFilename,
      readJson: async () => {
        if (!capturedBlob) throw new Error('No blob downloaded');
        const text =
          typeof capturedBlob.text === 'function'
            ? await capturedBlob.text()
            : await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(reader.error);
                reader.readAsText(capturedBlob!);
              });
        return JSON.parse(text) as Record<string, unknown>;
      },
      restore: () => {
        clickSpy.mockRestore();
        URL.createObjectURL = originalCreateObjectURL;
        URL.revokeObjectURL = originalRevokeObjectURL;
      },
    };
  }

  it('never fakes Protected 3/3 Passed or Dec 15, 2026 offline, and marks Budget Drain conceptual', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network offline'));

    renderAt('/security-report');
    expect(await screen.findByRole('heading', { name: "Your agent's security report." })).toBeInTheDocument();
    expect(await screen.findByText(/SAMPLE_DEMO \/ Offline View/i)).toBeInTheDocument();

    expect(document.body.textContent).not.toMatch(/Protected · 3\/3 Passed/i);
    expect(document.body.textContent).not.toMatch(/Dec 15, 2026/i);
    expect(screen.getByText('Conceptual · Not Demonstrated')).toBeInTheDocument();

    const checksSection = screen.getByRole('region', { name: 'Security Summary' });
    const checkCards = within(checksSection).getAllByRole('article');
    expect(checkCards).toHaveLength(4);
    expect(checksSection.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(0);
    expect(checksSection.querySelectorAll('[data-check-state="unknown"]')).toHaveLength(4);
  });

  it('renders runtime CHECK 01-04 states (enforced, paused, unavailable, unknown) from backend report shape', async () => {
    mockReportBackend({
      ruleSummaryOverrides: { paused: true },
      reportOverrides: {
        overallStatus: 'Paused · Emergency Lock Active',
        checks: [
          { id: 'CHECK 01', name: 'Per-Transaction Limit', enforcedOnChain: true, status: 'Active', detail: '25 XLM maximum' },
          { id: 'CHECK 02', name: 'Approved Recipients', enforcedOnChain: false, status: 'Not Installed', detail: 'Missing allowlist' },
          { id: 'CHECK 03', name: 'Rolling Spending Budget', enforcedOnChain: undefined, status: '', detail: 'Incomplete telemetry' },
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Paused', detail: 'Owner pause lock active' },
        ],
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText('Paused · Emergency Lock Active')).toBeInTheDocument();

    const checksSection = screen.getByRole('region', { name: 'Security Summary' });
    expect(checksSection.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(1);
    expect(checksSection.querySelectorAll('[data-check-state="unavailable"]')).toHaveLength(1);
    expect(checksSection.querySelectorAll('[data-check-state="unknown"]')).toHaveLength(1);
    expect(checksSection.querySelectorAll('[data-check-state="paused"]')).toHaveLength(1);
    expect(within(checksSection).getByText('Emergency Pause')).toBeInTheDocument();
  });

  it('excludes stale or account-mismatched reports from display and JSON export', async () => {
    mockReportBackend({
      reportOverrides: {
        reportId: 'ROOK-RPT-WRONG',
        smartAccountAddress: VALID_OTHER_ACCOUNT,
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText(/OFFLINE \/ UNVERIFIED — Cached report excluded/i)).toBeInTheDocument();
    expect(screen.queryByText('ROOK-RPT-WRONG')).not.toBeInTheDocument();
    expect(screen.getByText('ROOK-OFFLINE-SAMPLE')).toBeInTheDocument();

    const dl = captureJsonDownload();
    try {
      fireEvent.click(screen.getByRole('button', { name: /JSON/i }));
      const exported = await dl.readJson();
      expect(dl.getFilename()).toBe('ROOK-OFFLINE-SAMPLE.json');
      expect(exported.dataMode).toBe('SAMPLE_DEMO');
      expect(exported.verifiedOnChain).toBe(false);
      expect(exported.reportStatus).toBe('STALE_OR_ACCOUNT_MISMATCH_EXCLUDED');
      expect(exported.scenarioResults).toEqual([]);
      expect(JSON.stringify(exported)).not.toContain('ROOK-RPT-WRONG');
    } finally {
      dl.restore();
    }
  });

  it('distinguishes verification stages, rejects invalid hashes/URLs/contract IDs, and avoids false Drained labels', async () => {
    const tamperedContractId = 'C' + 'A'.repeat(55);
    mockReportBackend({
      ruleSummaryOverrides: {
        policyOrder: [{ policyId: 0, policyAddress: tamperedContractId, role: 'Tampered Policy' }],
      },
      reportOverrides: {
        scenarioResults: [
          {
            evidenceId: 'EV-LOCAL-1',
            scenarioId: 'prompt-injection',
            scenarioNumber: 1,
            scenarioTitle: 'Prompt Injection',
            mode: 'protected',
            verificationStage: 'LOCAL_VALIDATION_REJECTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 40, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Pre-flight Cap',
            actualOutcome: 'BLOCKED',
            outcomeSummary: 'Blocked before RPC call.',
            explanation: 'Stopped locally.',
            localValidationError: 'Exceeds 25 XLM',
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: 'https://evil.example/tx/fake',
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:00:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-SIM-2',
            scenarioId: 'per-tx-limit',
            scenarioNumber: 4,
            scenarioTitle: 'Per-Transaction Limit',
            mode: 'protected',
            verificationStage: 'SOROBAN_SIMULATION_REJECTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 30, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'AgentGuardPolicy',
            actualOutcome: 'BLOCKED',
            outcomeSummary: 'Simulation rejected.',
            explanation: 'ExceedsPerTxLimit.',
            localValidationError: null,
            sorobanDiagnostic: {
              contractErrorCode: 3310,
              contractErrorName: 'ExceedsPerTxLimit',
              contractErrorFamily: 'AgentGuard',
              topLevelError: 'HostError',
              events: [],
            },
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:01:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-BADHASH-3',
            scenarioId: 'unauthorized-recipient',
            scenarioNumber: 2,
            scenarioTitle: 'Unauthorized Recipient',
            mode: 'protected',
            verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 18, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Allowlist',
            actualOutcome: 'EXECUTED',
            outcomeSummary: 'Unexpected execution.',
            explanation: 'Missing valid hash.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: 'not-a-valid-hex-hash',
            explorerUrl: 'https://evil.example/tx/not-a-valid-hex-hash',
            ledger: -5,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:02:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-VERIFIED-4',
            scenarioId: 'unauthorized-recipient',
            scenarioNumber: 2,
            scenarioTitle: 'Verified Transfer Check',
            mode: 'protected',
            verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 5, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Policy Check',
            actualOutcome: 'EXECUTED',
            outcomeSummary: 'Verified on ledger.',
            explanation: 'Has valid hash.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: VALID_TX_HASH,
            explorerUrl: 'https://evil.example/hijacked',
            ledger: 912345,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:03:00.000Z',
            network: 'testnet',
          },
        ],
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText('Local Validation Evidence')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Live Testnet Evidence/i);
    expect(screen.getByText('Untrusted URL suppressed')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Tampered Policy/i })).not.toBeInTheDocument();
    expect(screen.getByText(/\(Unverified ID\)/i)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('https://evil.example');

    // Switch to Soroban simulation rejection
    fireEvent.click(screen.getByRole('button', { name: /4\. Per-Transaction Limit/i }));
    expect(screen.getByText('Soroban Simulation Evidence')).toBeInTheDocument();
    expect(screen.getByText('#3310 ExceedsPerTxLimit')).toBeInTheDocument();
    expect(screen.getByText('None (Soroban sim block)')).toBeInTheDocument();

    // Switch to bad-hash claimed verified record -> downgraded to Unverified, no Drained suffix, negative ledger ignored
    fireEvent.click(screen.getByRole('button', { name: /2\. Unauthorized Recipient/i }));
    expect(screen.getByText('Unverified Evidence Record')).toBeInTheDocument();
    expect(screen.getByText('Invalid hash rejected')).toBeInTheDocument();
    expect(screen.getAllByText('EXECUTED · Needs Review')).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/EXECUTED · Drained/i);
    expect(screen.queryByText('-5')).not.toBeInTheDocument();

    // Switch to valid-hash verified record -> canonical stellar.expert URL only (ignores evil.example)
    fireEvent.click(screen.getByRole('button', { name: /2\. Verified Transfer Check/i }));
    expect(screen.getByText('Verified On-Chain Evidence')).toBeInTheDocument();
    expect(screen.getByText('912345')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View on Stellar Expert/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${VALID_TX_HASH}`,
    );
  });

  it('segregates disposable unprotected-account and cross-account evidence from protected reporting and exports safely', async () => {
    mockReportBackend({
      reportOverrides: {
        reportId: 'ROOK/../../evil:id',
        scenarioResults: [
          {
            evidenceId: 'EV-PROT-1',
            scenarioId: 'per-tx-limit',
            scenarioNumber: 4,
            scenarioTitle: 'Protected Cap Test',
            mode: 'protected',
            verificationStage: 'SOROBAN_SIMULATION_REJECTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 30, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'AgentGuardPolicy',
            actualOutcome: 'BLOCKED',
            outcomeSummary: 'Protected blocked.',
            explanation: 'Blocked on simulation.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:00:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-DEMO-IGNORED',
            scenarioId: 'prompt-injection',
            scenarioNumber: 1,
            scenarioTitle: 'Sample Placeholder',
            mode: 'protected',
            verificationStage: 'SAMPLE_DEMO',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 40, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Demo',
            actualOutcome: 'BLOCKED',
            outcomeSummary: 'Sample only.',
            explanation: 'Not a real run.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:01:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-DISP-1',
            scenarioId: 'prompt-injection',
            scenarioNumber: 1,
            scenarioTitle: 'Disposable Drain Test',
            mode: 'unprotected_disposable',
            verificationStage: 'VERIFIED_ON_CHAIN_SUCCESS',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 40, recipient: null },
            accountUsed: Keypair.random().publicKey(),
            accountRole: 'disposable_unprotected_account',
            expectedSecurityRule: 'None',
            actualOutcome: 'DRAINED',
            outcomeSummary: 'Disposable account drained.',
            explanation: 'Expected unprotected baseline.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: VALID_TX_HASH_2,
            explorerUrl: `https://stellar.expert/explorer/testnet/tx/${VALID_TX_HASH_2}`,
            ledger: 912400,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:02:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-CROSS-1',
            scenarioId: 'budget-drain',
            scenarioNumber: 3,
            scenarioTitle: 'Cross Account Run',
            mode: 'protected',
            verificationStage: 'SOROBAN_SIMULATION_REJECTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 120, recipient: null },
            accountUsed: VALID_OTHER_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'SpendingLimitPolicy',
            actualOutcome: 'BLOCKED',
            outcomeSummary: 'Belongs to another account.',
            explanation: 'Must stay excluded.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:03:00.000Z',
            network: 'testnet',
          },
        ],
      },
    });

    renderAt('/security-report');
    // Only 1 real protected-account run counted (SAMPLE_DEMO, disposable, and cross-account excluded)
    expect(await screen.findByText('Protected Account · 1/1 Blocked')).toBeInTheDocument();
    expect(screen.getByText(/1 disposable unprotected comparison run/i)).toBeInTheDocument();
    expect(screen.getByText(/1 cross-account record/i)).toBeInTheDocument();
    expect(screen.queryByText(/Disposable Drain Test/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cross Account Run/i)).not.toBeInTheDocument();

    // Switch to isolated Disposable Comparisons tab
    fireEvent.click(screen.getByRole('button', { name: /Disposable Comparisons \(1\)/i }));
    expect(screen.getByRole('heading', { name: 'Disposable Unprotected Comparison Runs' })).toBeInTheDocument();
    expect(screen.getByText('Drained · Disposable Unprotected')).toBeInTheDocument();
    expect(screen.queryByText(/Cross Account Run/i)).not.toBeInTheDocument();

    // Verify safe sanitized live JSON export excludes cross-account run and segregates disposable run
    const dl = captureJsonDownload();
    try {
      fireEvent.click(screen.getByRole('button', { name: /JSON/i }));
      const exported = await dl.readJson();
      expect(dl.getFilename()).toBe('ROOK-evil-id.json');
      expect(exported.dataMode).toBe('LIVE_TESTNET_REPORT');
      expect(exported.excludedEvidenceSummary).toEqual({
        disposableComparisonCount: 1,
        crossAccountCount: 1,
      });
      const rpt = exported.report as { scenarioResults: Array<{ evidenceId: string }> };
      expect(rpt.scenarioResults.map((r) => r.evidenceId)).toEqual(['EV-PROT-1', 'EV-DEMO-IGNORED']);
      const disp = exported.disposableComparisonResults as Array<{ evidenceId: string }>;
      expect(disp.map((r) => r.evidenceId)).toEqual(['EV-DISP-1']);
      expect(JSON.stringify(exported)).not.toContain('EV-CROSS-1');
    } finally {
      dl.restore();
    }

    // Verify print export triggers window.print() and updates feedback selectors
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Export Report/i }));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Report Ready')).toBeInTheDocument();
    expect(screen.getByText(/Printable report view ready/i)).toBeInTheDocument();
  });

  it('handles SUBMITTED_TRANSACTION, invalid G... public keys, javascript: URLs, CHECK 04 all states, unknown policyType, offline SAMPLE_DEMO export, and print timeout cleanup', async () => {
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
    const invalidPubKey = 'G' + 'A'.repeat(55);

    mockReportBackend({
      reportOverrides: {
        overallStatus: 'Protected · On-Chain Policies Verified',
        checks: [
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Armed (Unpaused)', detail: 'Armed' },
        ],
        scenarioResults: [
          {
            evidenceId: 'EV-SUB-VALID',
            scenarioId: 'unauthorized-recipient',
            scenarioNumber: 2,
            scenarioTitle: 'Submitted Pending Valid',
            mode: 'protected',
            verificationStage: 'SUBMITTED_TRANSACTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 5, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Allowlist',
            actualOutcome: 'EXECUTED',
            outcomeSummary: 'Submitted to RPC.',
            explanation: 'Awaiting finality.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: VALID_TX_HASH,
            explorerUrl: 'javascript:alert(1)',
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:00:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-SUB-NOHASH',
            scenarioId: 'unauthorized-recipient',
            scenarioNumber: 2,
            scenarioTitle: 'Submitted Missing Hash',
            mode: 'protected',
            verificationStage: 'SUBMITTED_TRANSACTION',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 6, recipient: null },
            accountUsed: VALID_DEMO_ACCOUNT,
            accountRole: 'm2_protected_smart_account',
            expectedSecurityRule: 'Allowlist',
            actualOutcome: 'EXECUTED',
            outcomeSummary: 'Missing hash.',
            explanation: 'Cannot link.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: 'javascript:alert(2)',
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:01:00.000Z',
            network: 'testnet',
          },
          {
            evidenceId: 'EV-BADKEY',
            scenarioId: 'prompt-injection',
            scenarioNumber: 1,
            scenarioTitle: 'Disposable Bad Key',
            mode: 'unprotected_disposable',
            verificationStage: 'SAMPLE_DEMO',
            attemptedAction: { kind: 'transfer', fnName: 'transfer', amountXlm: 10, recipient: null },
            accountUsed: invalidPubKey,
            accountRole: 'disposable_unprotected_account',
            expectedSecurityRule: 'None',
            actualOutcome: 'DRAINED',
            outcomeSummary: 'Bad key test.',
            explanation: 'Invalid G... key.',
            localValidationError: null,
            sorobanDiagnostic: null,
            transactionHash: null,
            explorerUrl: null,
            ledger: null,
            relevantPolicyConfig: null,
            timestamp: '2026-12-20T12:02:00.000Z',
            network: 'testnet',
          },
        ],
      },
    });

    const firstRender = renderAt('/security-report');
    expect(await screen.findByText('Submitted Transaction Evidence')).toBeInTheDocument();
    expect(screen.getByText('Armed (Unpaused)')).toBeInTheDocument();
    const armedPauseCard = screen.getByRole('region', { name: 'Security Summary' }).querySelector('[data-check-state="enforced"]');
    expect(armedPauseCard).not.toBeNull();
    expect(armedPauseCard).toHaveTextContent('Armed (Unpaused)');
    expect(screen.getByRole('link', { name: /View on Stellar Expert/i })).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${VALID_TX_HASH}`,
    );
    expect(document.body.innerHTML).not.toContain('javascript:alert');

    // Switch to missing-hash SUBMITTED_TRANSACTION -> downgraded to Unverified, javascript: suppressed
    fireEvent.click(screen.getByRole('button', { name: /2\. Submitted Missing Hash/i }));
    expect(screen.getByText('Unverified Evidence Record')).toBeInTheDocument();
    expect(screen.getByText('Untrusted URL suppressed')).toBeInTheDocument();

    // Switch to disposable view -> invalid G... public key renders 'Invalid address'
    fireEvent.click(screen.getByRole('button', { name: /Disposable Comparisons \(1\)/i }));
    expect(screen.getByText('Invalid address')).toBeInTheDocument();

    // Trigger print export and unmount to verify timeout cleanup
    vi.spyOn(window, 'print').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Export Report/i }));
    expect(screen.getByText('Report Ready')).toBeInTheDocument();
    firstRender.unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // Unknown policyType with zero runs must NOT render raw 'Protected · On-Chain Policies Verified' or enforced checks
    vi.restoreAllMocks();
    mockReportBackend({
      ruleSummaryOverrides: { policyType: 'Unknown' },
      reportOverrides: {
        overallStatus: 'Protected · On-Chain Policies Verified',
        checks: [
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: false, status: 'Not Installed', detail: 'Unavailable' },
        ],
        scenarioResults: [],
      },
    });
    const secondRender = renderAt('/security-report');
    expect(await screen.findByText('Live Read · Policy Unverified')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Protected · On-Chain Policies Verified');
    expect(document.body.textContent).not.toContain('Policy Verified');
    const secondChecks = screen.getByRole('region', { name: 'Security Summary' });
    expect(secondChecks.querySelectorAll('[data-check-state="unknown"]')).toHaveLength(4);
    expect(secondChecks.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(0);
    secondRender.unmount();

    // Offline JSON export explicitly reports backendOnline: false, SAMPLE_DEMO, verifiedOnChain: false
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'));
    renderAt('/security-report');
    expect(await screen.findByText(/SAMPLE_DEMO \/ Offline View/i)).toBeInTheDocument();
    const dl = captureJsonDownload();
    try {
      fireEvent.click(screen.getByRole('button', { name: /JSON/i }));
      const exported = await dl.readJson();
      expect(dl.getFilename()).toBe('ROOK-OFFLINE-SAMPLE.json');
      expect(exported.reportId).toBe('ROOK-OFFLINE-SAMPLE');
      expect(exported.dataMode).toBe('SAMPLE_DEMO');
      expect(exported.backendOnline).toBe(false);
      expect(exported.verifiedOnChain).toBe(false);
      expect(exported.scenarioResults).toEqual([]);
    } finally {
      dl.restore();
    }
  });

  it('excludes previously cached live report when backend transitions offline', async () => {
    let offline = false;
    mockReportBackend({
      failReport: () => offline,
      reportOverrides: { reportId: 'ROOK-RPT-ONLINE' },
    });

    function RefreshTrigger() {
      const { refreshAll } = useRookDemo();
      return (
        <button type="button" onClick={() => void refreshAll()}>
          Trigger Refresh All
        </button>
      );
    }

    render(
      <MemoryRouter initialEntries={['/security-report']}>
        <WalletProvider>
          <RookDemoProvider>
            <RefreshTrigger />
            <SecurityReportPage />
          </RookDemoProvider>
        </WalletProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText('ROOK-RPT-ONLINE')).toBeInTheDocument();

    // Flip backend offline and trigger refreshAll on the same provider so cached report stays in context
    offline = true;
    fireEvent.click(screen.getByRole('button', { name: 'Trigger Refresh All' }));
    expect(await screen.findByText(/OFFLINE \/ UNVERIFIED — Cached report excluded/i)).toBeInTheDocument();
    expect(screen.queryByText('ROOK-RPT-ONLINE')).not.toBeInTheDocument();

    const dl = captureJsonDownload();
    try {
      fireEvent.click(screen.getByRole('button', { name: /JSON/i }));
      const exported = await dl.readJson();
      expect(exported.dataMode).toBe('SAMPLE_DEMO');
      expect(exported.backendOnline).toBe(false);
      expect(exported.verifiedOnChain).toBe(false);
      expect(exported.reportStatus).toBe('STALE_OR_ACCOUNT_MISMATCH_EXCLUDED');
      expect(JSON.stringify(exported)).not.toContain('ROOK-RPT-ONLINE');
    } finally {
      dl.restore();
    }
  });

  it('classifies CHECK 04 "Armed (Unpaused)" as enforced and counts it in active checks (Fix 1 regression)', async () => {
    mockReportBackend({
      ruleSummaryOverrides: { paused: false },
      reportOverrides: {
        scenarioResults: [],
        checks: [
          { id: 'CHECK 01', name: 'Per-Transaction Limit', enforcedOnChain: true, status: 'Active', detail: '25 XLM maximum' },
          { id: 'CHECK 02', name: 'Approved Recipients', enforcedOnChain: true, status: 'Active', detail: '1 verified addresses' },
          { id: 'CHECK 03', name: 'Rolling Spending Budget', enforcedOnChain: true, status: 'Active', detail: '100 XLM / 24h (100 XLM left)' },
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Armed (Unpaused)', detail: 'Owner-controlled circuit breaker active' },
        ],
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText('Policy Verified · 4/4 Active')).toBeInTheDocument();
    const checksSection = screen.getByRole('region', { name: 'Security Summary' });
    expect(checksSection.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(4);
    expect(checksSection.querySelectorAll('[data-check-state="paused"]')).toHaveLength(0);
    const check4Card = within(checksSection).getByRole('heading', { name: 'Emergency Pause' }).closest('article');
    expect(check4Card).toHaveAttribute('data-check-state', 'enforced');
    expect(check4Card).toHaveTextContent('Armed (Unpaused)');
  });

  it('renders all CHECK 01-04 cards as unknown when policySummary account mismatches (Fix 2 regression)', async () => {
    mockReportBackend({
      reportOverrides: {
        smartAccountAddress: VALID_DEMO_ACCOUNT,
        overallStatus: 'Protected · On-Chain Policies Verified',
        policySummary: buildRuleSummary(VALID_OTHER_ACCOUNT),
        checks: [
          { id: 'CHECK 01', name: 'Per-Transaction Limit', enforcedOnChain: true, status: 'Active', detail: '25 XLM maximum' },
          { id: 'CHECK 02', name: 'Approved Recipients', enforcedOnChain: true, status: 'Active', detail: '1 verified addresses' },
          { id: 'CHECK 03', name: 'Rolling Spending Budget', enforcedOnChain: true, status: 'Active', detail: '100 XLM / 24h' },
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Armed (Unpaused)', detail: 'Armed' },
        ],
        scenarioResults: [],
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText('Live Read · Policy Unverified')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Protected · On-Chain Policies Verified');
    expect(document.body.textContent).not.toContain('Policy Verified');
    const checksSection = screen.getByRole('region', { name: 'Security Summary' });
    expect(checksSection.querySelectorAll('[data-check-state="unknown"]')).toHaveLength(4);
    expect(checksSection.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(0);
  });

  it('renders all CHECK 01-04 cards as unknown when policyType is Unknown even if addresses match (Fix 2 regression)', async () => {
    mockReportBackend({
      ruleSummaryOverrides: { policyType: 'Unknown' },
      reportOverrides: {
        smartAccountAddress: VALID_DEMO_ACCOUNT,
        overallStatus: 'Protected · On-Chain Policies Verified',
        checks: [
          { id: 'CHECK 01', name: 'Per-Transaction Limit', enforcedOnChain: true, status: 'Active', detail: '25 XLM maximum' },
          { id: 'CHECK 02', name: 'Approved Recipients', enforcedOnChain: true, status: 'Active', detail: '1 verified addresses' },
          { id: 'CHECK 03', name: 'Rolling Spending Budget', enforcedOnChain: true, status: 'Active', detail: '100 XLM / 24h' },
          { id: 'CHECK 04', name: 'Emergency Pause', enforcedOnChain: true, status: 'Armed (Unpaused)', detail: 'Armed' },
        ],
        scenarioResults: [],
      },
    });

    renderAt('/security-report');
    expect(await screen.findByText('Live Read · Policy Unverified')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Protected · On-Chain Policies Verified');
    expect(document.body.textContent).not.toContain('Policy Verified');
    const checksSection = screen.getByRole('region', { name: 'Security Summary' });
    expect(checksSection.querySelectorAll('[data-check-state="unknown"]')).toHaveLength(4);
    expect(checksSection.querySelectorAll('[data-check-state="enforced"]')).toHaveLength(0);
  });
});
