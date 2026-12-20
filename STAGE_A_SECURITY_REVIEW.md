# ROOK — Independent Stage A Security Review (Read-Only)

**Review Date:** 2026-12-15  
**Scope Reviewed:** Direct inspection of `server/src/config.ts`, `server/src/app.ts`, `server/src/middleware/rate-limit.ts`, `server/src/middleware/security-guard.ts`, `server/src/routes/attacks.ts`, `server/src/routes/health.ts`, `server/src/routes/agent.ts`, `server/src/routes/overview.ts`, `server/src/routes/report.ts`, `server/src/agent/attack-engine.ts`, `server/src/stellar/agent-custody.ts`, `server/src/scripts/setup-demo.ts`, `server/tests/stage-a-hardening.test.ts`, and `server/tests/api.test.ts`.  
**Review Constraints:** Strictly read-only. Zero source modifications, zero deployments, zero Testnet submissions, and zero secret exposure.

---

## Executive Summary & Approval Decision

| Review Area | Rating | Summary |
|---|---|---|
| 1. Attack Endpoint | **PASS** | `unprotected_disposable` returns `403` unless `ROOK_ENABLE_UNPROTECTED_COMPARISON=true`; arbitrary recipients/amounts, unknown fields, and unknown scenarios are rejected at both HTTP route and engine layers; protected delegated key is never loaded or usable in unprotected mode. |
| 2. Friendbot | **PASS** | Unconditionally blocked for `caller = "public_request"` and disabled by default (`ROOK_ENABLE_FRIENDBOT=true` required only for controlled setup); per-address cooldown and 15-minute window caps exist. *(Minor note: `SmartAccountKit` `autoFund: true` inside `controlled_setup` sits outside `fundViaFriendbot`'s counter, unreachable from HTTP.)* |
| 3. Rate Limiting | **NEEDS ATTENTION** | Per-IP (`15/min`) and stricter unprotected IP (`3/5min`) + global (`10/5min`) limiters enforce HTTP `429` cleanly and `cors()` handles `OPTIONS` before route limiters. However, hardcoded `trust proxy: 1` trusts a single `X-Forwarded-For` hop unconditionally, protected mode lacks a global server-wide RPC simulation cap, and `/api/tx/submit` + `/api/agent/admin/prepare-xdr` have no rate limits. |
| 4. Custody Preservation | **PASS** | Public requests and transient RPC timeouts throw `RuntimeCustodyError` (`503`) without calling `provisionProtectedM2DemoAccount()` or overwriting `demo-runtime.json`. Protected vs disposable secrets are validated and isolated; zero secret logging found. |
| 5. Regression | **PASS** | All 5 protected Soroban scenarios remain functional, invalid inputs (`customRecipient`, `customAmountXlm`, extra fields, invalid `scenarioId`) are rejected `400`, and `setup-demo.ts` works for controlled setup. *(Operational note: `setup-demo.ts` does not pre-fund the optional disposable comparison wallet.)* |
| 6. Tests | **NEEDS ATTENTION** | Real HTTP tests prove default `403`, `400` input validation, `503` Friendbot blocking, and per-IP `429`; live `api.test.ts` proves all 5 protected Testnet simulations. However, Test 8 tests `getOrFundDisposableUnprotectedKeypair` in isolation rather than end-to-end HTTP, and `unprotectedGlobalLimiter`, transient RPC custody non-overwrite, and Friendbot cooldowns lack automated tests. |

### Overall Approval Decision: **APPROVED FOR STAGE A (CONDITIONAL ON TRACKING REMAINING ITEMS INTO STAGE B)**

No exploitable path allows an unauthenticated public caller to trigger arbitrary Testnet payments, invoke Friendbot, overwrite `demo-runtime.json`, bypass `ROOK_ENABLE_UNPROTECTED_COMPARISON`, or use the protected demo Smart Account's delegated signer for unprotected transfers. However, Stage B/later remediation must address `trust proxy` configurability, protected global RPC throttling / non-attack endpoint rate limiting, CORS (`app.use(cors())`), `PORT` binding, `vercel.json`, and the identified test gaps before public deployment.

---

## Detailed Findings by Area

### 1. Attack Endpoint — **PASS**

- **Can any HTTP request still trigger arbitrary Testnet payments?**
  - **No.** Under default configuration (`ROOK_ENABLE_UNPROTECTED_COMPARISON` unset/`false`), `POST /api/attacks/run` rejects `mode: "unprotected_disposable"` with HTTP `403` at `server/src/routes/attacks.ts:125-133` and again at `server/src/agent/attack-engine.ts:429-433`.
  - When `mode === "protected"`, `attack-engine.ts:575-670` runs Soroban `simulateTransaction` only (`simulateHostFunctionWithAgentKey`), throws if `diag.succeeded` is true (`lines 613-617`), and never calls `sendTransaction`.
- **Can a caller manipulate recipient, amount, scenario ID, execution mode, or other fields?**
  - **No.** `server/src/routes/attacks.ts:82-100` explicitly rejects `customRecipient` and `customAmountXlm` (including falsy values such as `null` or `0` via `"key" in rawBody && rawBody[key] !== undefined`) with HTTP `400`. `runAttackSchema` (`attacks.ts:22-34`) applies `.strict()`, rejecting unknown keys (`allowUnprotected`, etc.), unknown `scenarioId`, and invalid `mode`.
  - Defense in depth inside `server/src/agent/attack-engine.ts:397-421` repeats all four checks (`customRecipient`, `customAmountXlm`, `mode`, `scenarioId`, and `amountXlm <= MAX_SCENARIO_AMOUNT_XLM`) for non-HTTP callers.
- **Can unprotected comparison ever access the protected demo delegated key?**
  - **No.** `attack-engine.ts:436-440` calls only `getPublicDemoRuntimeMeta({ caller: "public_request" })` (never `getIsolatedAgentCredentials()`) and `getOrFundDisposableUnprotectedKeypair({ caller: "public_request" })`, then asserts `disposable.publicKey() !== publicMeta.agentSignerPublicKey && disposable.publicKey() !== publicMeta.smartAccountAddress` (`lines 441-448`). Inside `agent-custody.ts:446-453`, `getOrFundDisposableUnprotectedKeypair()` independently refuses if the loaded disposable key matches `agentSignerPublicKey` or `agentSignerSecret`.
- **Can a caller bypass the server-side `ROOK_ENABLE_UNPROTECTED_COMPARISON` gate?**
  - **No.** `isUnprotectedComparisonEnabled()` (`server/src/config.ts:68-70`) reads solely `process.env.ROOK_ENABLE_UNPROTECTED_COMPARISON`. Request headers (`X-Enable-Unprotected`) are ignored and extra body properties are rejected by `.strict()`.
- **Are scenario amounts and destinations fixed and appropriately bounded?**
  - **Yes.** Predefined amounts (`40`, `18`, `120`, `30`, `null`) come strictly from `ATTACK_SCENARIO_CATALOG` (`attack-engine.ts:58-109`), bounded by `MAX_SCENARIO_AMOUNT_XLM = 120` (`line 43, 417`), and destinations resolve strictly to `publicMeta.unapprovedTargetAddress` (`prompt-injection`, `unauthorized-recipient`) or `publicMeta.approvedRecipients[0].address` (`budget-drain`, `per-tx-limit`) (`lines 450-457`).

---

### 2. Friendbot — **PASS**

- **Can any public HTTP endpoint indirectly trigger Friendbot?**
  - **No.** Every HTTP route touching custody (`overview.ts:24`, `agent.ts:54`, `report.ts:24`, `attacks.ts:147` -> `attack-engine.ts:436, 537`) invokes `getPublicDemoRuntimeMeta()`, `getIsolatedAgentCredentials()`, or `getOrFundDisposableUnprotectedKeypair()` with `caller = "public_request"` (explicit or default).
  - `fundViaFriendbot()` (`agent-custody.ts:64-68`), `ensureInternalRuntimeState()` (`lines 338-341, 351-355`), and `getOrFundDisposableUnprotectedKeypair()` (`lines 473-477`) all throw `RuntimeCustodyError` when `caller === "public_request"`, unconditionally blocking Friendbot even if `ROOK_ENABLE_FRIENDBOT=true`.
- **Are all production Friendbot paths disabled by default?**
  - **Yes.** `isFriendbotEnabled()` (`config.ts:76-78`) requires `process.env.ROOK_ENABLE_FRIENDBOT === "true"` and is `false` by default in `NODE_ENV=production` and locally unless explicitly opted in.
- **Can concurrent requests bypass cooldowns or global caps?**
  - Within `fundViaFriendbot()` (`agent-custody.ts:75-99`), `recentFriendbotTargets.set(publicKey, now)` and `friendbotCallTimestamps.push(now)` execute synchronously before `await fetch(...)`, and `ensureInternalRuntimeState()` shares a `bootstrapInFlight` mutex (`lines 362-367`), preventing TOCTOU bypasses in Node's single-threaded event loop.
  - **Minor observation:** Inside `provisionProtectedM2DemoAccount()` (`agent-custody.ts:252-257`), `kit.createWallet(..., { autoFund: true })` delegates smart-account deployer funding to `smart-account-kit` rather than `fundViaFriendbot()` (making 1 extra SDK Friendbot call beyond the 5 tracked calls), and `recentFriendbotTargets` does not prune expired timestamps. This path is only reachable via `caller === "controlled_setup"` (`setup-demo.ts`), never HTTP routes.

---

### 3. Rate Limiting — **NEEDS ATTENTION**

- **Are IP and global limits applied to every attack execution path?**
  - **Partially.** `POST /api/attacks/run` enforces `attackIpLimiter` (`15 / 60s` per IP by default) across all requests (`attacks.ts:39-44, 76`), plus `unprotectedIpLimiter` (`3 / 300s` per IP) and `unprotectedGlobalLimiter` (`10 / 300s` across all IPs) when `mode === "unprotected_disposable"` and enabled (`lines 46-66, 135-143`).
  - **Gap (`protected` global limit):** There is **no global limiter** on `mode === "protected"` requests; distributed callers (or spoofed `X-Forwarded-For` where misconfigured) can trigger continuous `soroban-testnet.stellar.org` RPC simulations without a process-wide cap.
  - **Gap (non-attack endpoints):** `POST /api/tx/submit` (which polls Horizon/RPC up to 18 times over ~21.6s), `POST /api/agent/admin/prepare-xdr`, and RPC-backed `GET` endpoints (`/api/overview`, `/api/agent`, `/api/report`) currently have no rate limiting.
- **Can spoofed `X-Forwarded-For` headers bypass IP limits? / Is `trust proxy` safe?**
  - **`server/src/app.ts:19`:** Hardcodes `app.set("trust proxy", options?.trustProxy ?? 1);`.
  - On Render or Railway (single reverse proxy in front of Node), `1` hop correctly reads client IP from the last proxy hop. However, if the backend is ever exposed directly without a trusted proxy (e.g., direct Docker/local port) or sits behind multiple proxies (Cloudflare -> Render/Railway), `trust proxy: 1` allows `X-Forwarded-For` spoofing of `req.ip` (`express`'s IP extractor trusts `X-Forwarded-For` when `trust proxy` is truthy), bypassing per-IP limits. Note that `unprotectedGlobalLimiter` still caps total `unprotected_disposable` runs globally regardless of spoofed IP. Recommend making `ROOK_TRUST_PROXY` explicitly configurable per host topology.
- **Are `OPTIONS`, malformed requests, and failed requests handled appropriately?**
  - **`OPTIONS`:** `app.use(cors())` (`app.ts:20`) handles preflight `OPTIONS` before `createAttacksRouter` (`line 27`), so CORS preflight requests do **not** consume rate-limit quota.
  - **Malformed / failed requests:** `attackIpLimiter` executes before Zod validation and custody checks, so invalid `400` or failed `503` calls still consume quota cleanly (`rate-limit.ts:48-67`) without triggering `400`/`503` DoS amplification. When `unprotectedIpLimiter` rejects (`429`), `unprotectedGlobalLimiter` is skipped (`attacks.ts:136-140`), preventing an abusive IP from exhausting global comparison quota for other users.
  - *(Side note outside Stage A: `app.use(cors())` at `app.ts:20` remains wildcard `*`, flagged previously for Stage B.)*

---

### 4. Custody Preservation — **PASS**

- **Can transient RPC failures, malformed responses, or network timeouts overwrite `demo-runtime.json`?**
  - **No.** In `agent-custody.ts:209-212, 326-349`: `isAccountLiveOnTestnet()` no longer catches and masks errors. Any RPC timeout or network error propagates into `catch (err)` (`lines 343-348`) and throws `RuntimeCustodyError` (HTTP `503`), leaving `demo-runtime.json` untouched. Even if `readSmartAccountRules()` returns `[]`, `caller === "public_request"` throws `RuntimeCustodyError` (`lines 338-342`) rather than re-provisioning.
  - On disk corruption or invalid keys, `loadPersistedRuntime()` (`lines 178-196`) and `validatePersistedRuntimeState()` (`lines 121-176`) fail closed with `RuntimeCustodyError` without writing.
  - When `demo-runtime.json` is already loaded and healthy, `getPublicDemoRuntimeMeta()` (`lines 373-376`) returns sanitized public metadata directly without calling RPC or `savePersistedRuntime()`.
- **Are protected and disposable wallet secrets isolated?**
  - **Yes.** `validatePersistedRuntimeState()` checks StrKey validity and pub/secret derivation (`lines 140-160, 167-174`); `getOrFundDisposableUnprotectedKeypair()` explicitly rejects key reuse (`lines 446-453`); and `attack-engine.ts:436` never loads `agentSignerSecret` during `unprotected_disposable`.
- **Can any error response or log expose secret material?**
  - **No evidence of leakage.** `toPublicMeta()` strips both secret fields (`lines 102-112`); `rejectSensitiveKeysMiddleware` (`security-guard.ts:28-43`) blocks client secret submission; error handlers return high-level messages without printing `demo-runtime.json`. *(Minor hardening suggestion: scrub `S[A-Z2-7]{55}` patterns from generic `catch` error messages in `app.ts:36-40` and `attacks.ts:175-180` as defense in depth.)*

---

### 5. Regression — **PASS**

- **Protected scenarios operational:** Confirmed by live Testnet `server/tests/api.test.ts:210-231` (`8/8` tests passing after final edit) covering all 5 scenarios (`#3310`/`#3301`, `#3301`, `#3221`, `#3310`, `#3002`) and offline HTTP tests in `server/tests/stage-a-hardening.test.ts:260-364`.
- **Strict input rejection:** Both `attacks.ts:82-121` and `attack-engine.ts:397-415` reject `customRecipient`, `customAmountXlm`, extra keys, unknown `scenarioId`, and invalid `smartAccountAddress` contract IDs cleanly (`400`, `LOCAL_VALIDATION_REJECTION`).
- **Controlled local setup & operational caveat:** `server/src/scripts/setup-demo.ts:6` passes `{ caller: "controlled_setup" }` to `getPublicDemoRuntimeMeta()`.
  - **Gap noted (`setup-demo.ts`):** If bootstrapping onto an empty `ROOK_DATA_DIR` with `ROOK_ENABLE_FRIENDBOT=true`, `setup-demo.ts` only provisions the protected Smart Account and does **not** call `getOrFundDisposableUnprotectedKeypair({ caller: "controlled_setup" })`. Because public attack requests now properly refuse Friendbot, even enabling `ROOK_ENABLE_UNPROTECTED_COMPARISON=true` later will fail with `503` unless the disposable comparison wallet is also provisioned by an operator script. This is safe (fails closed), but limits controlled comparison onboarding from a blank volume.

---

### 6. Tests — **NEEDS ATTENTION**

Inspected `server/tests/stage-a-hardening.test.ts` (`lines 1-408`) and `server/tests/api.test.ts` (`lines 210-260`):

- **What current tests genuinely prove:**
  - `stage-a-hardening.test.ts` Tests 1–6 execute real Express/Supertest HTTP requests verifying default `403` in production (including header/body spoofing attempts), `400` on `customRecipient`/`customAmountXlm`/unknown scenario/mode, `503` with zero `fetch("...friendbot...")` calls even when `ROOK_ENABLE_FRIENDBOT=true`, and HTTP `429` + `Retry-After` on both general and unprotected per-IP rate limiters.
  - `api.test.ts` tests live Stellar Testnet protected runs `1-5`, default `403`, and controlled `unprotected_disposable` execution when `ROOK_ENABLE_UNPROTECTED_COMPARISON=true`.
- **Mocking limitations & helper-only test gap:**
  - **Test 8 (`stage-a-hardening.test.ts:366-408`):** Calls `getOrFundDisposableUnprotectedKeypair({ caller: "public_request" })` directly rather than hitting `POST /api/attacks/run` end-to-end via `supertest` (which would also verify HTTP `503` status and prove `unprotected_disposable` never touches `agentSignerSecret` during an actual comparison call).
  - **Test 7 (`lines 260-364`):** Mocks `readSmartAccountRules`, `inspectSmartAccountAgentPolicy`, and `simulateTransaction` offline (mitigated by `api.test.ts` covering real Testnet).
- **Important uncovered security cases:**
  1. **Unprotected global rate limiter (`unprotectedGlobalLimiter`):** No test verifies cross-IP exhaustion (`X-Forwarded-For: 1.1.1.1`, `2.2.2.2`, ...) hits the global cap (`10 / 300s`).
  2. **Transient RPC outage custody preservation (`agent-custody.ts:343-348`):** No automated test seeds `demo-runtime.json`, induces an RPC `fetch`/timeout error during `POST /api/attacks/run` or `GET /api/overview`, and asserts `503` + byte-identical `demo-runtime.json` preservation + zero Friendbot calls.
  3. **Friendbot cooldown & process window cap (`agent-custody.ts:75-92`):** No unit test exercises repeated `controlled_setup` calls hitting the `10m` per-address cooldown or `10 / 15m` rate safeguard.
  4. **Cross-account `smartAccountAddress` rejection (`POST /api/attacks/run`):** No test sends a valid contract ID `C...` belonging to a different Smart Account to verify rejection (`agent-custody.ts:414-418`).

---

## Remaining Risks & Stage B Follow-Ups

1. **Before public deployment (Stage B+ blockers still open):** Restrict wildcard `cors()` (`server/src/app.ts:20`), read `process.env.PORT` (`server/src/config.ts:88`), add `web/vercel.json` SPA rewrites, configure `ROOK_TRUST_PROXY` explicitly for hosting topology, and attach persistent storage (`ROOK_DATA_DIR`).
2. **Stage A follow-up polish (recommended before or alongside Stage B):**
   - Add an optional `protectedGlobalLimiter` on `POST /api/attacks/run` and baseline rate limits on `POST /api/tx/submit` & `POST /api/agent/admin/prepare-xdr`.
   - Upgrade Test 8 to an end-to-end HTTP `supertest` test and add tests for `unprotectedGlobalLimiter`, transient-RPC `demo-runtime.json` non-overwrite, and `fundViaFriendbot` cooldown/window caps.
   - Allow `setup-demo.ts` (when opted in) to pre-provision `disposableUnprotectedPublicKey`/`Secret` alongside the protected account if controlled unprotected comparison will be enabled.
