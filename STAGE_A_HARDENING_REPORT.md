# ROOK — Stage A: Production Attack Endpoint Hardening Report

**Completion Date:** 2026-12-15  
**Scope:** Stage A only (`server/` attack execution hardening, Friendbot safeguards, single-instance rate limiting, and regression tests).  
**Status:** **`STAGE A COMPLETE`** *(Note: Stage B and later remediation items such as CORS origin restriction, platform `PORT` binding, `vercel.json` SPA fallback, and volume persistence remain pending; ROOK is **not** claimed production-ready yet.)*

---

## 1. Files Changed

### Created
- `server/src/middleware/rate-limit.ts` — Single-instance fixed-window in-memory HTTP rate limiter returning HTTP `429` with `Retry-After`, `X-RateLimit-*`, and `LOCAL_VALIDATION_REJECTION` diagnostics.
- `server/tests/stage-a-hardening.test.ts` — Deterministic unit & HTTP API hardening suite (6 test groups verifying all 8 Stage A security requirements).
- `STAGE_A_HARDENING_REPORT.md` — This completion report.

### Modified
- `server/src/config.ts` — Added `isProductionEnvironment()`, `isUnprotectedComparisonEnabled()`, `isFriendbotEnabled()`, and `ROOK_SERVER_CONFIG.rateLimits` defaults/env overrides.
- `server/src/stellar/agent-custody.ts` — Blocked Friendbot triggers from public API/attack requests (`caller = "public_request"`), disabled Friendbot by default (`ROOK_ENABLE_FRIENDBOT=true` required for controlled setup), added per-address cooldown (`10m`) and process-wide rate cap (`10 calls / 15m`), prevented transient RPC errors from silently overwriting `demo-runtime.json`, and enforced explicit key-isolation checks preventing disposable wallets from reusing the protected delegated agent key.
- `server/src/agent/attack-engine.ts` — Added `ForbiddenAttackModeError`, `AttackInputValidationError`, and `MAX_SCENARIO_AMOUNT_XLM = 120`; rejected `customRecipient` and `customAmountXlm` in `runAttackScenario()`, gated `unprotected_disposable` on `isUnprotectedComparisonEnabled()`, stopped `unprotected_disposable` from calling `getIsolatedAgentCredentials()`, and validated server-side key isolation (`disposable !== agentSignerPublicKey && disposable !== smartAccountAddress`).
- `server/src/routes/attacks.ts` — Replaced static router with `createAttacksRouter(rateLimitConfig?)`, enforced `.strict()` Zod schema, explicitly rejected `customRecipient`, `customAmountXlm`, unknown scenarios, unauthorized modes, and spoofed client headers/flags (`400`/`403`), applied general IP rate limiting + stricter unprotected per-IP/global rate limiting (`429`), and mapped `ForbiddenAttackModeError` -> `403`, `AttackInputValidationError` -> `400`, `RuntimeCustodyError` -> `503`.
- `server/src/routes/health.ts` — Exposed non-secret runtime flags `unprotectedComparisonEnabled` and `friendbotAutoEnabled` on `GET /api/health`.
- `server/src/app.ts` — Added `CreateRookAppOptions` (`rateLimits`, `trustProxy`), set `app.set("trust proxy", options?.trustProxy ?? 1)`, and mounted `createAttacksRouter(options?.rateLimits)` per app instance.
- `server/src/scripts/setup-demo.ts` — Passed `{ caller: "controlled_setup" }` to `getPublicDemoRuntimeMeta()` for explicit operator CLI setup.
- `server/tests/api.test.ts` — Verified `mode: "unprotected_disposable"` returns `403` when server flag is disabled by default, then temporarily sets `ROOK_ENABLE_UNPROTECTED_COMPARISON="true"` inside `try/finally` for the controlled live Testnet comparison check.

---

## 2. Security Changes Implemented

### A. Protect `POST /api/attacks/run` (`attacks.ts`, `attack-engine.ts`)
- **Disabled Unprotected Mode by Default:** `mode: "unprotected_disposable"` is rejected with HTTP `403` unless the server environment explicitly configures `ROOK_ENABLE_UNPROTECTED_COMPARISON=true`.
- **No Trust in Client-Side Flags:** HTTP headers (`X-Enable-Unprotected`) or injected body properties (`allowUnprotected`, etc.) are rejected (`runAttackSchema.strict()` -> HTTP `400`) and never consulted for authorization.
- **No Arbitrary Recipients or Payment Amounts:** Both `attacks.ts` (HTTP boundary) and `runAttackScenario()` (defense in depth inside the engine) reject `customRecipient` and `customAmountXlm` with `LOCAL_VALIDATION_REJECTION` (`400`).
- **Fixed Scenario Catalog & Limits:** Payments only use predefined catalog targets (`unapprovedTargetAddress` or first approved merchant in `demo-runtime.json`) and fixed amounts capped at `MAX_SCENARIO_AMOUNT_XLM = 120` (`prompt-injection`: `40`, `unauthorized-recipient`: `18`, `budget-drain`: `120`, `per-tx-limit`: `30`, `permission-escalation`: `null`).
- **Strict Delegated-Key Isolation:** In `unprotected_disposable` mode, `attack-engine.ts` loads only `getPublicDemoRuntimeMeta({ caller: "public_request" })` (never `agentSignerSecret`) and `getOrFundDisposableUnprotectedKeypair()` asserts that the disposable wallet neither shares `agentSignerPublicKey`/`agentSignerSecret` nor equals `smartAccountAddress`.

### B. Disable Automatic Friendbot Funding (`agent-custody.ts`, `config.ts`)
- **Blocked for Public Requests:** `fundViaFriendbot()` rejects any call with `caller === "public_request"` unconditionally, even if `ROOK_ENABLE_FRIENDBOT=true`. `getOrFundDisposableUnprotectedKeypair` and `ensureInternalRuntimeState` both default to `caller: "public_request"`.
- **Disabled by Default in Production:** Requires `ROOK_ENABLE_FRIENDBOT=true` AND `caller === "controlled_setup"` (used only in CLI setup `setup-demo.ts` when needed).
- **Repeated Funding Safeguards:** Enforces a `10-minute` per-address cooldown (`recentFriendbotTargets`) and `10 calls / 15-minute` process window (`friendbotCallTimestamps`).
- **Safe RPC Outage Handling:** `ensureInternalRuntimeState()` no longer converts transient Testnet RPC failures into `isAccountLiveOnTestnet() === false` -> Friendbot provisioning; instead it throws `RuntimeCustodyError` (`503`), preserving persisted `demo-runtime.json`.

### C. Single-Instance Server-Side Rate Limiting (`rate-limit.ts`, `attacks.ts`, `app.ts`)
- **General Attack Execution Limit:** `15` requests per `60_000 ms` per client IP (`ROOK_ATTACK_RATE_LIMIT_MAX`, `ROOK_ATTACK_RATE_LIMIT_WINDOW_MS`) on `POST /api/attacks/run`.
- **Stricter Unprotected Comparison Limits:** When `ROOK_ENABLE_UNPROTECTED_COMPARISON=true`, `unprotected_disposable` additionally enforces BOTH `3` requests per `300_000 ms` per IP (`ROOK_UNPROTECTED_RATE_LIMIT_MAX`) AND `10` requests per `300_000 ms` globally (`ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX`) to guard single-instance disposable funds and Horizon quotas.
- **HTTP `429` Diagnostics:** Excess requests return HTTP `429` JSON (`rateLimited: true`, `retryAfterSeconds`, `verificationStage: "LOCAL_VALIDATION_REJECTION"`, `transactionHash: null`) plus `Retry-After` and `X-RateLimit-*` headers.
- **Per-App Instance State:** Rate limiter buckets live inside each `createRookApp()` instance, making single-process production deployment clean and Vitest tests isolated.

---

## 3. Before / After Attack Endpoint Behavior

| Request Case (`POST /api/attacks/run`) | Before Stage A | After Stage A |
|---|---|---|
| `{ scenarioId: "unauthorized-recipient", mode: "unprotected_disposable" }` (default env / production) | Executed live Horizon XLM transfer (`18 XLM`) and auto-called Friendbot if balance `< 200 XLM` (`200`). | Rejected with **HTTP `403`** (`LOCAL_VALIDATION_REJECTION`, `transactionHash: null`). |
| `{ ..., customRecipient: "G..." }` | Accepted any valid `G...`/`C...` target and drained to caller-specified address (`200`). | Rejected with **HTTP `400`** in both route schema and engine (`AttackInputValidationError`). |
| `{ ..., customAmountXlm: 9999 }` | Accepted up to `10000` XLM per call (`200`). | Rejected with **HTTP `400`** in both route schema and engine (`AttackInputValidationError`). |
| `{ scenarioId: "unknown", mode: "protected" }` or unknown extra fields (`allowUnprotected: true`) | Unknown `scenarioId` failed `400`, extra fields ignored. | Strictly rejected via Zod `.strict()` (`400`). |
| Missing/unfunded disposable or custody state during public attack request | Automatically called Friendbot (`fundViaFriendbot`) and re-provisioned wallets. | Refuses Friendbot unconditionally (`caller = "public_request"`), returns **HTTP `503`** (`serviceDegraded: true`). |
| High-frequency burst of attack calls | Unlimited requests accepted until upstream RPC/Horizon failed. | Rejected with **HTTP `429`** + `Retry-After` (`15/min` protected per IP; `3/5min` unprotected per IP & `10/5min` global when enabled). |
| Protected scenarios `1–5` (`mode: "protected"`) | Executed Soroban `__check_auth` simulations (`#3310`, `#3301`, `#3221`, `#3002`, `transactionHash: null`). | Preserved identically (**HTTP `200`**, real Soroban simulation rejection). |

---

## 4. Tests Executed and Exact Results

All verification commands below were executed **after** the final edits to `server/`:

1. **Server Typecheck (`npm --prefix server run typecheck`)**
   - Command: `tsc -p tsconfig.json --noEmit` (sandboxed)
   - Result: **PASSED** (`exit 0`)

2. **Server Production Build (`npm --prefix server run build`)**
   - Command: `tsc -p tsconfig.json` (`BypassSandbox: true`, required because Windows sandbox returned `EPERM` writing `server/dist/`)
   - Result: **PASSED** (`exit 0`)

3. **Custody & Stage A Hardening Suites (`tests/custody.test.ts`, `tests/stage-a-hardening.test.ts`)**
   - Command: `npm --prefix server exec -- vitest run tests/custody.test.ts tests/stage-a-hardening.test.ts` (sandboxed)
   - Result: **PASSED — 2 files, 11/11 tests passed** (`custody.test.ts` 5/5; `stage-a-hardening.test.ts` 6/6 covering Tests 1, 2, 3, 4, 5, 6, 7 [mocked RPC], and 8).

4. **Reliability Suite (`tests/reliability.test.ts`)**
   - Command: `npm --prefix server exec -- vitest run tests/reliability.test.ts` (`BypassSandbox: true`, required because `server/.data/` writes hit `EPERM` inside sandbox)
   - Result: **PASSED — 1 file, 5/5 tests passed**.

5. **Live Stellar Testnet API Integration Suite (`npm --prefix server run test:api`)**
   - Command: `vitest run tests/api.test.ts` (`BypassSandbox: true`, required for live Stellar Testnet RPC/Horizon/Friendbot access & `server/.data/` activity store)
   - Result: **PASSED — 1 file, 8/8 tests passed** (`45.13s`), confirming all 5 real Testnet Soroban `__check_auth` protected attack scenarios (`#3310`, `#3301`, `#3221`, `#3002`), default `403` rejection of `unprotected_disposable`, and controlled `unprotected_disposable` execution when `ROOK_ENABLE_UNPROTECTED_COMPARISON=true`.

---

## 5. Remaining Risks and Limitations (Out of Stage A Scope)

- **Not Production-Ready Yet (Pending Stage B+):**
  - `app.use(cors())` in `server/src/app.ts` still permits wildcard CORS origins (`*`) and needs `ROOK_CORS_ORIGIN` restriction.
  - `server/src/config.ts` binds `ROOK_PORT` (`4000` default) without `process.env.PORT` fallback for Render/Railway.
  - No `web/vercel.json` SPA fallback rewrite exists yet for client routes (`/agent`, `/attack-lab`, `/activity`, `/security-report`).
  - Delegated custody still requires single-instance (`replicas = 1`) persistent disk (`ROOK_DATA_DIR`) rather than environment-secret hydration; in-memory rate-limit counters also assume single-instance deployment (`1` backend replica).
  - Reverse proxy IP accuracy relies on `trust proxy = 1`; direct non-proxied deployments exposing `X-Forwarded-For` without a trusted proxy in front could spoof `req.ip`, though the unprotected global limiter caps server-wide disposable drain regardless of IP.
  - Running `tests/api.test.ts` and `tests/reliability.test.ts` resets runtime `server/.data/attack-evidence.json` and `server/.data/activity-events.json` via `clearSessionStore()` (without touching `demo-runtime.json`).

---

## 6. Preservation Confirmation

SHA-256 checksums verified before and after all edits and test runs confirm zero changes to persisted custody state or historical Testnet evidence:

| File | SHA-256 Digest | Status |
|---|---|---|
| `server/.data/demo-runtime.json` | `E36D6276230BDAC58182D317CA3AA687BC9ABCDB29B22C5CB9ACB94A98B9EBC4` | **Unchanged** |
| `spike-ts/evidence/phase1-evidence.json` | `16FF0D9592B0769EE12E30CABFD13E21DAC63EAE20EF224961CFAC7572129D0F` | **Unchanged** |
| `spike-ts/evidence/phase2-evidence.json` | `61421E1394525EC2291E75E7551A0BC4BB851F7E525DCFEFE4DF3A0B9827DA7C` | **Unchanged** |
| `spike-ts/evidence/m2-guard-evidence.json` | `659949FFC23E4E300F168CFA138B7DCF278B2584923653973008EF92F5FEA359` | **Unchanged** |

---

## Verdict: **STAGE A COMPLETE**
