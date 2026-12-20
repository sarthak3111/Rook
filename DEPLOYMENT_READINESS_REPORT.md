# ROOK — Pre-Deployment Readiness Audit Report

**Audit Date:** 2026-12-15  
**Target Scope:** `D:\CODING_COMPLETE\AgentShield` (`web/`, `server/`, `spike-ts/`, `contracts/`)  
**Target Hosting:** Vercel (Frontend) + Render or Railway (Backend) + Stellar Testnet (Existing Smart Accounts & Policies)  
**Audit Rules:** Read-only code & configuration inspection. Zero source modifications, zero deployments, zero secret exposure, and historical evidence preserved byte-for-byte.

---

## Overall Verdict: **NOT SAFE TO DEPLOY YET**

While ROOK's core Stellar Testnet architecture (on-chain `AgentGuardPolicy` + `SpendingLimitPolicy` composition, strict Testnet passphrase enforcement, client-side Freighter signing, WebAuthn origin handling, and non-custodial owner-key rejection middleware) is sound, **6 `BLOCKING` operational and security issues** prevent safe public deployment without targeted remediation and configuration first:

1. **Public unauthenticated & unrate-limited attack/faucet endpoint (`POST /api/attacks/run`):** `unprotected_disposable` mode executes live Horizon XLM payments (up to `customAmountXlm: 10000` to any caller-supplied `customRecipient`) and auto-triggers Friendbot refills, while overwriting the `200`-entry JSON evidence store.
2. **Wildcard CORS (`app.use(cors())`):** Any external origin can invoke `/api/*` endpoints from third-party browser pages.
3. **Delegated-key custody depends exclusively on local `demo-runtime.json` (`server/.data/`):** Environment-secret injection is unsupported, ephemeral containers reset the demo Smart Account on every deploy via 6 Friendbot calls, and `isAccountLiveOnTestnet()` silently overwrites `demo-runtime.json` if RPC throws a transient error.
4. **Platform port mismatch (`ROOK_PORT` vs `PORT`):** `server/src/config.ts` ignores `process.env.PORT`, which Render (`10000`) and Railway dynamically inject for health checks and ingress routing.
5. **Monorepo build dependency (`../spike-ts/src/*`):** Deploying `server/` with root directory `server` fails `tsc -p tsconfig.json` because `server/tsconfig.json` and runtime imports reach outside `server/` into `../spike-ts/src/`.
6. **Missing Vercel SPA fallback (`vercel.json`):** Direct loads or browser refreshes on `/agent`, `/attack-lab`, `/activity`, or `/security-report` return HTTP `404` on Vercel without a rewrite to `/index.html`.

---

## 1. Executive Summary

| Audit Domain | Verdict Classification | Summary |
|---|---|---|
| Typechecks (`web` & `server`) | **READY** | Both `npm --prefix web run typecheck` (`tsc --noEmit`) and `npm --prefix server run typecheck` (`tsc -p tsconfig.json --noEmit`) exited `0`. |
| Production Builds (local sandbox check) | **NOT VERIFIED** (in current sandbox) | Pre-existing `web/dist/` artifacts exist cleanly (`index.html`, `index-bz-7Q1t4.css`, `index-D-byZalg.js`, `sac-spec-DbwpsrbI.js`, `favicon.svg`), but running `vite build` (`exit 1`) and `tsc -p tsconfig.json` (`exit 2`) inside this Windows sandbox hit `EPERM: operation not permitted` writing under `D:\CODING_COMPLETE\AgentShield`. |
| Frontend API & Wallet Config | **NEEDS CONFIGURATION** | `VITE_API_BASE_URL` works cleanly (`web/src/lib/api.ts`), WebAuthn uses dynamic HTTPS origin/hostname (`web/src/lib/passkey-kit.ts`), zero production `localhost` API calls exist, but `VITE_API_BASE_URL` must be configured on Vercel. |
| Frontend SPA Routing (`vercel.json`) | **BLOCKING** | React Router `<BrowserRouter>` routes require a root-level `vercel.json` rewrite; none exists in the repository. |
| Backend Port & Monorepo Build | **BLOCKING** | `ROOK_PORT` ignores platform `PORT` (`config.ts:60`), and `server/tsconfig.json` compiles `../spike-ts/src/*.ts` (`outDir: dist` -> `dist/server/src/index.js`). |
| Delegated-Key Custody & Persistence | **BLOCKING** | Single-instance plaintext JSON (`demo-runtime.json`, `attack-evidence.json`, `activity-events.json`) lacks env-secret hydration, file locking, and safe RPC-error handling (`agent-custody.ts:161-168, 280-294`). |
| Public API Exposure & CORS | **BLOCKING** | Wildcard `cors()` (`app.ts:14`) + unrate-limited `POST /api/attacks/run` (`unprotected_disposable` Horizon payments + Friendbot calls + arbitrary `customRecipient`). |
| Testnet Enforcement & Secret Hygiene | **READY** | Hard-fails on non-testnet config (`config.ts:39-50`), `rejectSensitiveKeysMiddleware` blocks owner secrets (`security-guard.ts:3-43`), `.gitignore` excludes `.env*`, `server/.data/`, `*.secret*`, and `.git` / `.env` are clean/absent. |
| Historical Evidence Preservation | **READY** | Checksums of `phase1-evidence.json`, `phase2-evidence.json`, and `m2-guard-evidence.json` are intact and untouched. |

---

## 2. Frontend Readiness (`web/`)

Inspected files: `web/vite.config.ts`, `web/package.json`, `web/tsconfig.json`, `web/index.html`, `web/src/App.tsx`, `web/src/lib/api.ts`, `web/src/lib/passkey-kit.ts`, `web/src/lib/freighter.ts`, `web/src/lib/constants.ts`, `web/dist/index.html`.

### Findings

1. **Vite Production Build & Static Assets (`web/vite.config.ts`, `web/index.html`, `web/dist/index.html`) — `READY` (with bundle-size note)**
   - Root assets resolve via root-relative paths (`/favicon.svg`, `/assets/*.js`, `/assets/*.css`), and Google Fonts (`Alata`, `Instrument Sans`, `Red Hat Mono`, `Material Symbols Outlined`) load over HTTPS (`web/index.html:8-15`).
   - `web/vite.config.ts` defines `global: 'globalThis'` for Stellar/WebAuthn dependencies and scopes `server.proxy['/api'] -> 'http://127.0.0.1:4000'` strictly to the Vite dev server (`server` block, unused in static `vite build`).
   - Existing `web/dist/` bundle size for `index-D-byZalg.js` is `1,240,644` bytes (~1.24 MB minified due to Stellar SDK + `smart-account-kit` + SAC bindings), which functions in production but exceeds Vite's 500 kB chunk advisory.

2. **API Base URL & Production Environment Handling (`web/src/lib/api.ts:240-243`) — `NEEDS CONFIGURATION`**
   - Uses `const API_BASE = (import.meta.env?.VITE_API_BASE_URL ?? '').replace(/\/$/, '');`.
   - Every frontend call (`fetch(`${API_BASE}${path}`)`) targets `VITE_API_BASE_URL` when configured, or falls back to relative `/api/...` if omitted.
   - **Requirement:** `VITE_API_BASE_URL` **must** be set in Vercel (e.g., `https://rook-api.<host>`) unless Vercel `/api/*` proxy rewrites are configured; otherwise `/api/*` requests hit Vercel static hosting and fail.

3. **Hardcoded `localhost` Scan (`web/src/`) — `READY`**
   - Scan across `web/src/` found only safe fallbacks inside `web/src/lib/passkey-kit.ts:114, 147`:
     - `const hostname = window.location.hostname || 'localhost';`
     - An error string advising localhost or HTTPS rather than IP addresses for WebAuthn.
   - Zero API URLs hardcode `localhost` or `127.0.0.1` in production code paths (`web/src/lib/constants.ts:1-4` points directly to `https://soroban-testnet.stellar.org`, `https://horizon-testnet.stellar.org`, `https://friendbot.stellar.org`, and `https://stellar.expert/explorer/testnet/...`).

4. **Browser Freighter Signing (`web/src/lib/freighter.ts:1-100`) — `READY`**
   - Uses `@stellar/freighter-api` directly in the browser (`isConnected`, `requestAccess`, `getAddress`, `getNetworkDetails`, `signTransaction`, `signAuthEntry`), validating `networkPassphrase === TESTNET_PASSPHRASE`. Requires no `localhost` services.

5. **WebAuthn / Passkey Origin & HTTPS (`web/src/lib/passkey-kit.ts:113-149`) — `READY`**
   - Dynamically computes `rpId` from `window.location.hostname` and `allowedOrigins` from `[window.location.origin]`.
   - Explicitly rejects numeric IP addresses. On a Vercel HTTPS domain (`https://<app>.vercel.app` or custom HTTPS domain), browser Passkey Sandbox works natively without backend dependency.
   - *Note:* Ephemeral Passkey Sandbox keys and fee-sponsor keypairs live in browser `localStorage` and `sessionStorage`, isolated per HTTPS origin.

6. **SPA Client Routing & Page Refresh (`web/src/App.tsx:11-28`) — `BLOCKING`**
   - Uses `<BrowserRouter>` with client-side routes `/`, `/agent`, `/attack-lab`, `/activity`, `/security-report`, and catch-all `<Navigate to="/" replace />`.
   - Repository root and `web/` contain **no `vercel.json`** (verified via filesystem scan). Refreshing `/attack-lab` or `/security-report` on Vercel will serve HTTP `404` until a rewrite (`{ "source": "/(.*)", "destination": "/index.html" }`) is added.

---

## 3. Backend Readiness (`server/`)

Inspected files: `server/package.json`, `server/tsconfig.json`, `server/src/index.ts`, `server/src/app.ts`, `server/src/config.ts`, `server/src/routes/*.ts`, `server/src/agent/attack-engine.ts`, `server/src/stellar/tx-service.ts`.

### Findings

1. **Port & Bind Address Handling (`server/src/index.ts:6`, `server/src/config.ts:60`) — `BLOCKING`**
   - `app.listen(ROOK_SERVER_CONFIG.port, ...)` binds all interfaces (`::` / `0.0.0.0` default in Node HTTP) on `Number.parseInt(process.env.ROOK_PORT ?? "4000", 10) || 4000`.
   - **Critical Gap:** Standard PaaS providers (Render and Railway) automatically inject `process.env.PORT` (Render commonly sets `PORT=10000`, Railway sets a dynamic `PORT`), **not** `ROOK_PORT`. Unless `server/src/config.ts` reads `process.env.PORT ?? process.env.ROOK_PORT`, Railway deployments will fail health checks if `PORT != 4000`, and Render deployments require explicitly setting `ROOK_PORT=10000` (if matching Render's expected port) or binding `PORT`.

2. **Monorepo Build Output & `../spike-ts` Coupling (`server/tsconfig.json:1-23`, `server/package.json:8-9`) — `BLOCKING`**
   - `server/tsconfig.json` includes `src/**/*.ts` **and** four files under `../spike-ts/src/`: `config.ts`, `allowlist-policy-client.ts`, `guard-policy-client.ts`, `node-webauthn.ts`.
   - Runtime imports in `server/src/config.ts:19`, `server/src/stellar/agent-custody.ts:13-14`, and `server/src/agent/attack-engine.ts:26` depend directly on `../../spike-ts/src/*.js` / `../../../spike-ts/src/*.js`.
   - Because `outDir` is `dist` while compiling two sibling roots (`server/src` and `../spike-ts/src`), `tsc` writes the entrypoint to **`dist/server/src/index.js`** (`server/package.json:8`), **not** `dist/index.js`.
   - **Deployment Impact:** Render/Railway **must** clone and run from the **repository root** (e.g., `npm --prefix server ci && npm --prefix server run build`, start `npm --prefix server start`), **not** with `Root Directory = server`, otherwise `../spike-ts` will be missing and TypeScript build will fail. Additionally, notice `spike-ts/src/` files have dependencies resolved via `server/node_modules`—which works only as long as `spike-ts/src` does not import packages absent from `server/package.json`.

3. **Health Endpoint (`server/src/routes/health.ts:8-46`) — `READY`**
   - `GET /api/health` is synchronous and read-only (`getCachedPublicDemoMeta()` reads cached/disk `demo-runtime.json` without triggering Friendbot provisioning or Soroban RPC roundtrips).
   - Returns HTTP `200` with `service: "rook-server"`, `network: "testnet"`, `custodyHealthy: true|false`, contract IDs, and `securityCapabilities`. *Note:* Even if `demo-runtime.json` does not exist yet on boot, `/api/health` returns `200` with `protectedDemoAccount: null` and `custodyHealthy: true`. It returns `custodyHealthy: false` (still HTTP `200`) if `demo-runtime.json` is malformed.

4. **Testnet Enforcement & Hardcoded URLs (`server/src/config.ts:39-50`, `server/src/index.ts:8`) — `READY` (with minor log cosmetic note)**
   - Strict startup guard rejects any config where `ROOK_STELLAR_NETWORK !== "testnet"`, `ROOK_NETWORK_PASSPHRASE !== TESTNET_PASSPHRASE`, or `ROOK_RPC_URL` matches `/mainnet|pubnet/i`.
   - Only `server/src/index.ts:8` logs `listening on http://localhost:${ROOK_SERVER_CONFIG.port}` (cosmetic startup message only; no functional `localhost` calls exist).

5. **CORS & Request Security Middleware (`server/src/app.ts:14-16`, `server/src/middleware/security-guard.ts`) — `BLOCKING` (CORS) / `READY` (Payload Guard)**
   - `app.use(express.json({ limit: "256kb" }))` caps JSON payloads safely.
   - `rejectSensitiveKeysMiddleware` recursively inspects `req.body` and returns HTTP `400` if any field matches `/^(owner)?(secret|secretKey|privateKey|mnemonic|seed|seedPhrase|recoveryPhrase)$/i`.
   - **Blocking CORS Gap:** `app.use(cors());` allows **every origin (`*`)** with no `ROOK_CORS_ORIGIN` configuration support.

6. **Error Handling (`server/src/app.ts:25-35`) — `READY` (with caution)**
   - Catches downstream errors, classifies `RuntimeCustodyError` or RPC/network outage messages (`/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network|rpc/i`) as HTTP `503` with `serviceDegraded: true`. Does not leak stack traces or internal `demo-runtime.json` secrets in standard error responses.

7. **Public Endpoint Exposure & Missing Rate Limiting (`server/src/routes/attacks.ts`, `agent.ts`, `tx-service.ts`) — `BLOCKING`**
   - Zero rate-limiting middleware (`express-rate-limit` is not installed).
   - `POST /api/attacks/run` validates schema via Zod (`attacks.ts:8-20`), allowing `customAmountXlm` (`>0` up to `10000`) and any valid `customRecipient` (`G...` or `C...`). See Section 6 for public abuse analysis.

---

## 4. Delegated Agent Key Custody Assessment

Inspected files: `server/src/stellar/agent-custody.ts`, `server/src/config.ts`, `.gitignore`, `server/.data/` (directory listing metadata only — `demo-runtime.json` was **never read or printed**).

### Findings

1. **Key Loading Mechanism (`agent-custody.ts:28-43, 130-159`) — `BLOCKING` for PaaS Portability**
   - Custody state (`smartAccountAddress`, `agentRuleId`, `agentSignerPublicKey`, `agentSignerSecret`, `approvedRecipients`, `unapprovedTargetAddress`, `disposableUnprotectedPublicKey`, `disposableUnprotectedSecret`) is stored exclusively in `${ROOK_SERVER_CONFIG.dataDir}/demo-runtime.json`.
   - **No Environment Secret Hydration Exists:** The codebase has **zero** support for injecting `agentSignerSecret` or `disposableUnprotectedSecret` via hosting platform encrypted secrets (`process.env.*`). All keys must reside in JSON on the filesystem (`ROOK_DATA_DIR`, defaulting to `server/.data/`).

2. **Ephemeral Filesystem & Cold-Start Behavior (`agent-custody.ts:170-295`) — `BLOCKING` without Persistent Storage**
   - On the first request to `/api/overview`, `/api/agent`, `/api/report`, or `POST /api/attacks/run` when `demo-runtime.json` is absent:
     - `provisionProtectedM2DemoAccount()` generates 6 random keypairs (deployer, agent, 3 merchants, attacker), executes **6 Friendbot HTTP calls** (`5` in `Promise.all` + `kit.createWallet({ autoFund: true })`), deploys a brand-new Smart Account contract, and attaches `AgentGuardPolicy` (`25 XLM/tx`, 3 merchants, `paused=false`) + `SpendingLimitPolicy` (`100 XLM / 24h`).
   - **Ephemeral container failure mode:** On Render Free or Railway without an attached persistent volume, every container restart or deploy wipes `demo-runtime.json`, causing slow (~20–40s) multi-Friendbot re-provisioning, changing the live `protectedDemoAccount` address away from the currently configured account, and risking Friendbot `429`/`400` failures that leave the service returning `503`.

3. **Silent Overwrite Risk on Transient RPC Errors (`agent-custody.ts:161-168, 280-287`) — `BLOCKING`**
   - `ensureInternalRuntimeState()` reads `demo-runtime.json`, then checks `await isAccountLiveOnTestnet(server, existing.smartAccountAddress)`.
   - However, `isAccountLiveOnTestnet()` catches **all** exceptions (`catch { return false; }`). If Stellar Testnet RPC (`soroban-testnet.stellar.org`) has a transient timeout or `502`/`429`, `ensureInternalRuntimeState()` treats a healthy persisted Smart Account as dead and falls through to `provisionProtectedM2DemoAccount()`, **overwriting `demo-runtime.json`** with a fresh account and losing continuity.

4. **Filesystem Permissions & Secret Validation (`agent-custody.ts:66-159`) — `READY` (for single-node POSIX hosts)**
   - Corrupt JSON or invalid `StrKey` / mismatched keypair triggers `RuntimeCustodyError` and **fails closed** without overwriting the corrupted file.
   - `savePersistedRuntime()` creates `dataDir` with `mode: 0o700` and writes `demo-runtime.json` with `mode: 0o600`. *(Note: POSIX permissions apply cleanly on Linux containers in Render/Railway, though Docker user/UID volume permissions must remain writable by the Node process.)*
   - Public API helpers (`toPublicMeta`, `getPublicDemoRuntimeMeta`) strip `agentSignerSecret` and `disposableUnprotectedSecret` and never return secrets in responses.

5. **Multiple Instances & Custody Consistency — `BLOCKING` if scaled (`replicas > 1`)**
   - `memoryRuntimeCache` (`agent-custody.ts:42`) caches `demo-runtime.json` in process memory, and provisioning has only an in-process mutex (`bootstrapInFlight`). Multiple instances would race to mint separate Smart Accounts/disposable wallets or diverge even if sharing network storage.

6. **On-Chain Confinement of Delegated Signer — `READY` (Protected Account) / `BLOCKING` (Disposable Account)**
   - **Protected Smart Account:** Even if an attacker abuses `POST /api/attacks/run` in `protected` mode, `attack-engine.ts` only signs authorization entries via `simulateHostFunctionWithAgentKey` (`simulateTransaction` only — it throws on unexpected success and **never** calls `sendTransaction`). On-chain, the delegated `Ed25519Signer` is scoped solely to its `CallContract(NATIVE_XLM_SAC)` `ContextRule`, cannot pass `AgentGuardPolicy` (`25 XLM/tx`, allowlist, pause) or `SpendingLimitPolicy` (`100 XLM / 24h`), and cannot call Rule `0` owner admin functions (`set_max_per_tx`, `set_paused`, allowlist edits).
   - **Disposable Unprotected Wallet (`disposableUnprotectedSecret`):** Shares `demo-runtime.json` custody and **IS** actively signed and submitted on-chain via Horizon (`executeDisposableUnprotectedTransfer`) on public `POST /api/attacks/run` requests.

### Recommended Custody Deployment Pattern (Compatible with Current Codebase)
Because `agent-custody.ts` cannot yet read secrets from environment variables:
- Deploy as a **strictly single-instance (`1` replica)** service with a mounted **Persistent Disk / Volume** set via `ROOK_DATA_DIR` (e.g., `/var/data/rook`), **never** committing `server/.data/` to Git.
- Pre-seed `/var/data/rook/demo-runtime.json` (`chmod 600`) via an out-of-band shell/one-off `npm --prefix server run setup:demo` run (or secure upload over SSH/platform shell), rather than allowing public traffic to trigger cold-start provisioning.
- Recommended near-term code hardening (before public launch): support optional `ROOK_RUNTIME_STATE_B64` (or individual `ROOK_AGENT_SIGNER_SECRET` / `ROOK_DEMO_SMART_ACCOUNT` env vars) as read-only in-memory overrides and stop overwriting `demo-runtime.json` on transient RPC `fetch` failures.

---

## 5. Persistence and Reliability Assessment

Inspected files: `server/src/store/evidence-store.ts`, `server/src/stellar/agent-custody.ts`, `server/src/stellar/tx-service.ts`, `server/.data/` listing.

### Files Written at Runtime (`ROOK_SERVER_CONFIG.dataDir`)

| File | Writer | Purpose | Max Retention / Format |
|---|---|---|---|
| `demo-runtime.json` | `agent-custody.ts` | Protected demo Smart Account ID, rule ID, merchant labels, **delegated agent secret**, **disposable wallet secret** | Single JSON object (`mode 0o600`) |
| `attack-evidence.json` | `evidence-store.ts` | Structured Attack Lab results (scenarios 1–5, protected + unprotected) | JSON array, capped at newest `200` items |
| `activity-events.json` | `evidence-store.ts` | Unified Activity feed (attacks + `POST /api/tx/submit` owner tx logs + duplicate tx check) | JSON array, capped at newest `200` items |

### Assessment

1. **Process Restarts & Redeploys — `BLOCKING` on Ephemeral Disks / `NEEDS CONFIGURATION` with Persistent Volume**
   - `evidence-store.ts` persists to local JSON files using temp-file + atomic `renameSync` (`saveJsonArray`). Data survives in-place Node restarts **only if** `ROOK_DATA_DIR` sits on persistent storage.
   - Without a persistent disk/volume mounted outside the container image, **every redeploy wipes `attack-evidence.json`, `activity-events.json`, and `demo-runtime.json`**, breaking duplicate-tx history (`tx-service.ts:294`) and wiping live Security Report / Activity evidence.

2. **Concurrency & Multi-Instance Safety — `BLOCKING` for Horizontal Scaling / Race Condition on Single Instance**
   - `evidence-store.ts` performs unsynchronized `readFileSync` -> prepend -> `renameSync` (`recordAttackEvidence`, `recordActivityEvent`). Concurrent HTTP requests in the same Node process (because `runAttackScenario` and `submitSignedTransaction` `await` RPC/Horizon before calling `record*` synchronously—or if modified later—though synchronous write blocks happen in one turn, two rapid requests write `.tmp` using the **same PID**: `` `${filePath}.${process.pid}.tmp` ``, which relies strictly on synchronous `writeFileSync`+`renameSync` completing in one event-loop tick!).
   - Across `>1` backend instance, shared JSON files have **no file locking (`flock`)** and instances would overwrite each other's arrays (`last-writer-wins`), losing evidence entries and duplicating transactions. **Single-instance deployment (`replicas = 1`) is mandatory.**

3. **200-Record Eviction Under Unauthenticated Traffic — `BLOCKING`**
   - Because `saveJsonArray` truncates to `items.slice(0, 200)` with no authentication or rate limit on `POST /api/attacks/run`, 200 spam requests from a script will completely flush prior legitimate judge/demo evidence out of `activity-events.json` and `attack-evidence.json`.

---

## 6. Security & Repository Audit

| Check | Status | Evidence & Finding |
|---|---|---|
| `.gitignore` Coverage | **READY** | `.gitignore:1-14` ignores `node_modules/`, `dist/`, `target/`, `.env`, `.env.*`, `*.log`, `*.local`, `spike-ts/evidence/*.secret*`, `server/.data/`, `*.secret*`. Runtime `server/.data/` files (`demo-runtime.json`, `activity-events.json`, `attack-evidence.json`) will stay untracked if Git is initialized properly. |
| Git Repository / Tracked Secrets | **NEEDS CONFIGURATION** | `.git` does **not** exist yet (`Test-Path .git` -> `False`), and `.env` does **not** exist (`Test-Path .env` -> `False`). Ensure `.gitignore` is committed *before* or alongside `git add .` when initializing Git so `server/.data/` is never accidentally staged. |
| `.env.example` Completeness | **NEEDS CONFIGURATION** | Root `.env.example` exists, **but omits** implemented backend env vars `ROOK_GUARD_POLICY_ADDRESS`, `ROOK_GUARD_WASM_HASH`, `ROOK_DATA_DIR`, `ROOK_M2_REFERENCE_ACCOUNT`, and frontend var `VITE_API_BASE_URL` (also omits `ROOK_RP_ID`/`ROOK_ALLOWED_ORIGIN` guidance for deployed domains). |
| CORS Configuration | **BLOCKING** | `server/src/app.ts:14` uses `app.use(cors());` (wildcard `*`). Any malicious website can call backend endpoints from a visitor's browser. |
| Rate Limiting & Public API Abuse | **BLOCKING** | No rate limiting on any route. Public `POST /api/attacks/run` in `unprotected_disposable` mode can be abused to transfer up to `10000` Testnet XLM per call to arbitrary `customRecipient` addresses, trigger repeated Friendbot refills (`agent-custody.ts:380`), flood Horizon/Soroban RPC, and overwrite stored evidence. |
| Owner Secret Protection | **READY** | `rejectSensitiveKeysMiddleware` (`security-guard.ts:3-43`) rejects `secret`, `secretKey`, `privateKey`, `mnemonic`, `seed`, `seedPhrase`, `recoveryPhrase` (and `owner*` variants) on all `/api` JSON bodies (`400`). Admin flows return unsigned XDR (`prepareOwnerAdminXdr`) for client-side signing. |
| Debug Logging & Secret Leakage | **READY** | Scan of `console.log`/`error`/`warn` across `server/src/` found only startup banner (`index.ts:8`) and CLI setup script (`setup-demo.ts`). No secrets or request bodies are logged. |
| Production Testnet Guardrails | **READY** | `config.ts:42-50` throws at boot if `ROOK_STELLAR_NETWORK !== "testnet"`, wrong passphrase, or mainnet/pubnet RPC URL is configured. |

---

## 7. Render vs. Railway Comparison (Grounded in ROOK Code Requirements)

| Deployment Requirement (From Source Code) | Render | Railway | Winner / Fit |
|---|---|---|---|
| **Monorepo Root Build (`server/` imports `../spike-ts/src/*`)** | Native support: leave **Root Directory** blank (repo root), set Build `npm --prefix server ci && npm --prefix server run build`, Start `npm --prefix server start`. | Native support: leave **Root Directory** empty, configure custom Build/Start commands in service settings or `railway.toml`. | **Tie** |
| **Port Binding (`ROOK_PORT` vs platform `PORT`)** | Render injects `PORT=10000` by default (can bind detected port, or set `ROOK_PORT=10000` so Node binds the exact port Render probes). **Still risky if Render overrides `PORT`.** | Railway dynamically assigns `PORT` for private/public ingress and routes traffic strictly to `$PORT`; if `PORT` cannot be predicted beforehand, `ROOK_PORT` alone breaks unless updated in code (`process.env.PORT \|\| process.env.ROOK_PORT`). | **Render** slightly easier without code edit if `ROOK_PORT=10000` is honored, **but adding `PORT` support fixes both cleanly.** |
| **Persistent Disk (`ROOK_DATA_DIR` for `demo-runtime.json` & evidence JSONs)** | **Paid plan required** ($7/mo Starter Web Service + Persistent Disk add-on; Render Free tier has ephemeral disk + sleeps after 15m inactivity, wiping `demo-runtime.json`). | **Usage-based / Hobby ($5/mo credit)** supports persistent **Volumes** attached cleanly to a single replica (`replicas: 1`) at e.g. `/var/data/rook` without mandatory cold-sleep wiping. | **Railway** (cheaper persistent volume without 15m cold sleep) |
| **Single-Instance Guarantee (for lockless JSON stores)** | Default 1 instance unless autoscaling enabled (Persistent Disk services are pinned to 1 instance). | Must keep `replicas = 1` when a Volume is attached (enforced by Volume mount semantics). | **Tie** |

**Recommendation:** **Railway (Single Service + Volume)** is slightly better suited for a hackathon live demo because it avoids Render Free's 15-minute idle sleep and ephemeral disk wipes on every restart, **provided** the `PORT` vs `ROOK_PORT` binding bug is fixed first (`process.env.PORT ?? process.env.ROOK_PORT`). On **Render**, a **Starter** instance with a **Persistent Disk** works with `ROOK_PORT=10000` if code edits are avoided, though cold/ephemeral Free tier is unsuitable.

---

## 8. Exact Environment Variable Checklist

Derived strictly from `server/src/config.ts` and `web/src/lib/api.ts` (zero invented variables).

### Frontend (Vercel Project Settings)

| Variable | Required? | Production Value / Guidance | Source Reference |
|---|---|---|---|
| `VITE_API_BASE_URL` | **REQUIRED** | Public HTTPS origin of hosted ROOK backend, e.g. `https://rook-api.up.railway.app` (no trailing slash needed; code strips trailing `/`). Note: it is baked into the client bundle at Vite build time. | `web/src/lib/api.ts:240-243` |

### Backend (Render / Railway Environment Variables)

| Variable | Required? | Default in Code | Production Value / Guidance | Source Reference |
|---|---|---|---|---|
| `ROOK_PORT` | **REQUIRED** | `4000` | Must match platform ingress port (e.g., `10000` on Render; on Railway, **code patch** to read `PORT` first is strongly advised). | `server/src/config.ts:60` |
| `ROOK_DATA_DIR` | **REQUIRED** (for persistent disk) | `<SERVER_ROOT>/.data` | Absolute mount path of Persistent Disk / Volume, e.g. `/var/data/rook` so `demo-runtime.json`, `attack-evidence.json`, `activity-events.json` survive deploys. | `server/src/config.ts:63-65` |
| `ROOK_STELLAR_NETWORK` | Recommended | `testnet` | Must remain `testnet` (server throws if changed). | `server/src/config.ts:39-49` |
| `ROOK_NETWORK_PASSPHRASE` | Recommended | `Test SDF Network ; September 2015` | Must remain exact Testnet passphrase. | `server/src/config.ts:40-49` |
| `ROOK_RPC_URL` | Optional | `https://soroban-testnet.stellar.org` | Testnet Soroban RPC endpoint (must not contain `mainnet`/`pubnet`). | `server/src/config.ts:41, 45` |
| `ROOK_HORIZON_URL` | Optional | `https://horizon-testnet.stellar.org` | Stellar Testnet Horizon endpoint. | `server/src/config.ts:58` |
| `ROOK_FRIENDBOT_URL` | Optional | `https://friendbot.stellar.org` | Stellar Testnet Friendbot endpoint. | `server/src/config.ts:59` |
| `ROOK_RP_ID` | Recommended | `rook.local` | Production frontend domain hostname if backend WebAuthn registration (`provisionProtectedM2DemoAccount`) is ever triggered, e.g. `rook-app.vercel.app`. | `server/src/config.ts:61` |
| `ROOK_ALLOWED_ORIGIN` | Recommended | `https://rook.local` | Full production frontend HTTPS origin, e.g. `https://rook-app.vercel.app`. | `server/src/config.ts:62` |
| `ROOK_APP_NAME` | Unused in `server/config.ts` | — | Defined only in `.env.example` / `spike-ts/src/config.ts`. Not read by `server/src/config.ts`. | `.env.example` |
| `ROOK_ACCOUNT_WASM_HASH` | Optional | `c514d35e...` | Leave default v0.8.0 Testnet Smart Account WASM hash. | `server/src/config.ts:67` |
| `ROOK_WEBAUTHN_VERIFIER_ADDRESS` | Optional | `CC7EKIHQ...OM3F` | Leave default Testnet verifier contract. | `server/src/config.ts:68` |
| `ROOK_ED25519_VERIFIER_ADDRESS` | Optional | `CAAVTMCB...HKN4` | Leave default Testnet verifier contract. | `server/src/config.ts:69` |
| `ROOK_SPENDING_LIMIT_POLICY_ADDRESS` | Optional | `CC3CEYQA...YPA5` | Leave default Testnet OZ SpendingLimitPolicy contract. | `server/src/config.ts:70-71` |
| `ROOK_GUARD_POLICY_ADDRESS` | Optional | `CDYY5ZA3...NIRZ` | Leave default M2 AgentGuardPolicy contract (**currently undocumented in `.env.example`**). | `server/src/config.ts:72` |
| `ROOK_GUARD_WASM_HASH` | Optional | `6f90039e...220a` | Leave default M2 AgentGuardPolicy WASM hash (**currently undocumented in `.env.example`**). | `server/src/config.ts:73` |
| `ROOK_ALLOWLIST_POLICY_ADDRESS` | Optional | `CBQRCYLF...GUR2` | Leave default Phase 2 legacy allowlist policy contract. | `server/src/config.ts:74-75` |
| `ROOK_ALLOWLIST_WASM_HASH` | Optional | `4fa54a76...247f` | Leave default Phase 2 allowlist WASM hash. | `server/src/config.ts:76-77` |
| `ROOK_NATIVE_XLM_SAC_ADDRESS` | Optional | `CDLZFC3S...CYSC` | Leave default Testnet Native XLM SAC address. | `server/src/config.ts:78` |
| `ROOK_M2_REFERENCE_ACCOUNT` | Optional | `CAPISBAU...5NU5` | Canonical M2 reference Smart Account (**currently undocumented in `.env.example`**). | `server/src/config.ts:80-82` |

> **Gap Found in Code:** `ROOK_CORS_ORIGIN` and `PORT` do **not** exist in `server/src/config.ts` yet, so CORS cannot currently be locked down via environment configuration without a small pre-deployment patch.

---

## 9. Recommended Deployment Architecture

```text
+-----------------------------------+
|  User Browser (Desktop / Mobile)  |
|  - Freighter Extension (Client)   |
|  - WebAuthn Passkeys (HTTPS Origin)|
+-----------------+-----------------+
                  | HTTPS
                  v
+-----------------------------------+
|  Vercel (Static SPA + Edge CDN)   |
|  - Build: web/ (Vite)             |
|  - Needs: vercel.json SPA rewrite |
|  - Env: VITE_API_BASE_URL         |
+-----------------+-----------------+
                  | HTTPS JSON API (CORS restricted to Vercel origin)
                  v
+----------------------------------------------------+
|  Railway (Single Service) or Render Starter        |
|  - Repo Root Context (needs server/ + spike-ts/)   |
|  - Build: npm --prefix server ci && build          |
|  - Start: npm --prefix server start                |
|  - Health Check: GET /api/health                   |
|  - Volume/Disk: ROOK_DATA_DIR=/var/data/rook       |
|    * demo-runtime.json (0600, pre-seeded)          |
|    * attack-evidence.json, activity-events.json    |
+-----------------+----------------------------------+
                  | HTTPS RPC / Horizon
                  v
+----------------------------------------------------+
|  Stellar Testnet (Unchanged M2 Contracts)          |
|  - soroban-testnet.stellar.org                     |
|  - horizon-testnet.stellar.org                     |
|  - AgentGuardPolicy (CDYY5ZA3...NIRZ)              |
|  - SpendingLimitPolicy (CC3CEYQA...YPA5)           |
+----------------------------------------------------+
```

### Target Hosting Settings Summary
- **Vercel (`web/`):** Root Directory = `web`, Build Command = `npm run build`, Output Directory = `dist`, Node `20.x`/`22.x`, Env = `VITE_API_BASE_URL`, plus `web/vercel.json` rewrite.
- **Backend (Railway / Render):** Root Directory = `.` (repo root!), Build Command = `npm --prefix server ci && npm --prefix server run build`, Start Command = `npm --prefix server start`, Health Check Path = `/api/health`, Replicas = **`1`** strictly, Persistent Volume mounted to `/var/data/rook` (`ROOK_DATA_DIR=/var/data/rook`).

---

## 10. Blocking Issues (`BLOCKING` — Must Fix Before Public Launch)

1. **Unrestricted Wildcard CORS (`server/src/app.ts:14`):** Replace `app.use(cors())` with an explicit allowlist driven by `ROOK_CORS_ORIGIN` (allowing your Vercel origin + `http://localhost:5173` for dev).
2. **Unauthenticated & Unrate-Limited `POST /api/attacks/run` Public Abuse (`server/src/routes/attacks.ts:17-74`, `agent-custody.ts:355-389`):**
   - Add IP-based rate limiting (e.g., `express-rate-limit`) across `/api/attacks/run` and `/api/tx/submit`.
   - Restrict `unprotected_disposable` public runs in hosted mode (cap `customAmountXlm`, disable arbitrary external `customRecipient` transfers on the disposable faucet wallet, and restrict automated Friendbot refills) so anonymous bots cannot drain disposable funds or get the backend IP throttled by Horizon/Friendbot.
3. **Delegated-Key Custody Overwrite on Transient RPC Errors & Lack of Env Hydration (`server/src/stellar/agent-custody.ts:161-168, 280-294`):**
   - `isAccountLiveOnTestnet()` catches RPC failures and triggers fresh account creation + overwrites `demo-runtime.json`. Differentiate a genuine missing contract from transient RPC errors, and prefer loading custody keys from platform secret env vars (`ROOK_AGENT_SIGNER_SECRET`, etc.) or read-only volume hydration so container restarts never accidentally rotate demo accounts.
4. **Backend Port Environment Variable Mismatch (`server/src/config.ts:60`):** Parse `process.env.PORT ?? process.env.ROOK_PORT ?? "4000"` so Render and Railway health checks connect immediately without manual port hacks.
5. **Missing Vercel SPA Rewrite (`web/vercel.json`):** Add SPA rewrite `{ "source": "/(.*)", "destination": "/index.html" }` so direct visits/refreshes on `/agent`, `/attack-lab`, `/activity`, and `/security-report` do not `404`.
6. **Monorepo Root Directory Requirement (`server/tsconfig.json:15-21`):** Deploy the backend from the repository root (`npm --prefix server ...`), not with `server/` as an isolated build root, because `server/` compiles and imports files directly from `../spike-ts/src/`.

---

## 11. Non-Blocking Improvements (`NEEDS CONFIGURATION` / Hardening Backlog)

1. **Update `.env.example`:** Add `ROOK_GUARD_POLICY_ADDRESS`, `ROOK_GUARD_WASM_HASH`, `ROOK_M2_REFERENCE_ACCOUNT`, `ROOK_DATA_DIR`, `ROOK_CORS_ORIGIN` (once added), and `VITE_API_BASE_URL`.
2. **Evidence Store Bounds & Concurrency (`server/src/store/evidence-store.ts`):** Seed/preserve initial curated demo evidence separately from anonymous visitor attacks so public traffic cannot evict baseline judge evidence past the `200`-entry slice cap, and add an async write queue for multi-request safety.
3. **Vite Bundle Splitting (`web/vite.config.ts`):** Split `@stellar/stellar-sdk` and `smart-account-kit` via `manualChunks` to shrink the `1.24 MB` single JS chunk (`index-D-byZalg.js`) for faster mobile loads.
4. **Server Request & Error Sanitization (`server/src/app.ts:25-35`):** Ensure upstream SDK error objects cannot echo unintended raw headers or excessive payloads in HTTP `500`/`503` JSON responses, and add an explicit `process.on("SIGTERM")` graceful shutdown hook.
5. **Remove Cosmetic `localhost` Startup Log (`server/src/index.ts:8`):** Print `[ROOK server] listening on port ...` rather than `http://localhost:...` when running in cloud containers.

---

## 12. Step-by-Step Deployment Plan

### Step 1 — Pre-Deploy Hardening Patch (Smallest Safe Scope)
1. Support `process.env.PORT ?? process.env.ROOK_PORT` in `server/src/config.ts`.
2. Replace `app.use(cors())` in `server/src/app.ts` with explicit `ROOK_CORS_ORIGIN` allowlisting.
3. Add `express-rate-limit` to `/api`, tighten `unprotected_disposable` recipient/amount bounds on `POST /api/attacks/run`, and fix `isAccountLiveOnTestnet()` so transient RPC errors return `503` instead of overwriting `demo-runtime.json`.
4. Add `web/vercel.json` with SPA fallback rewrites (`/(.*) -> /index.html`).
5. Update `.env.example` with all frontend and backend variables.

### Step 2 — Git Hygiene Check (Before Initializing / Pushing)
1. Verify `.gitignore` covers `server/.data/`, `.env`, `.env.*`, `*.secret*`, `spike-ts/evidence/*.secret*`, `node_modules/`, `dist/`, `target/`.
2. Initialize Git (`git init`), stage cleanly, and verify with `git status` that `server/.data/demo-runtime.json` and any secret files are **not** staged.
3. Confirm SHA-256 hashes of `spike-ts/evidence/phase{1,2}-evidence.json` and `m2-guard-evidence.json` remain unchanged (`16FF0D95...`, `61421E13...`, `659949FF...`).

### Step 3 — Deploy Backend (Railway or Render Starter)
1. Connect GitHub repository with **Root Directory = `.`** (repo root).
2. Set Build Command: `npm --prefix server ci && npm --prefix server run build`.
3. Set Start Command: `npm --prefix server start`.
4. Attach a **Persistent Volume / Disk** (1 replica only), e.g. mounted at `/var/data/rook`.
5. Configure environment variables (`ROOK_DATA_DIR=/var/data/rook`, `ROOK_STELLAR_NETWORK=testnet`, `ROOK_NETWORK_PASSPHRASE=Test SDF Network ; September 2015`, `ROOK_PORT` if required before `PORT` patch, `ROOK_CORS_ORIGIN`, `ROOK_RP_ID`, `ROOK_ALLOWED_ORIGIN`).
6. Provision or copy the isolated Testnet runtime into `/var/data/rook/demo-runtime.json` (`chmod 600`) **without committing it to Git**, or run `ROOK_DATA_DIR=/var/data/rook npm --prefix server run setup:demo` once from the mounted service shell.
7. Verify `GET https://<backend-domain>/api/health` returns HTTP `200`, `"network": "testnet"`, `"custodyHealthy": true`, and non-null `"protectedDemoAccount"`.

### Step 4 — Deploy Frontend (Vercel)
1. Import repository on Vercel with **Root Directory = `web`**, Framework = `Vite`.
2. Set `VITE_API_BASE_URL=https://<backend-domain>`.
3. Deploy and note the final HTTPS Vercel origin (`https://<app>.vercel.app`), then ensure `ROOK_CORS_ORIGIN`, `ROOK_RP_ID`, and `ROOK_ALLOWED_ORIGIN` on the backend match that exact domain (trigger backend restart).

### Step 5 — Post-Deploy Smoke Verification
1. Open Vercel URL in a normal desktop + mobile browser; verify `/`, `/agent`, `/attack-lab`, `/activity`, and `/security-report` render and **survive a hard browser refresh (F5)** without `404`.
2. Confirm browser Network tab shows `/api/overview`, `/api/agent`, and `/api/report` returning `200` with zero CORS errors and **Testnet** contract IDs.
3. Run 1 protected Attack Lab scenario (`unauthorized-recipient`), confirm Soroban simulation rejection (`#3301` or active guard diagnostic, `transactionHash: null`), restart backend instance, and verify `/api/activity` + `/api/report` still show the recorded evidence (`ROOK_DATA_DIR` persistence verified).
4. Test client-side Freighter Testnet connection + Passkey Sandbox creation on the live HTTPS origin.
