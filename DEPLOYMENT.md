# ROOK — Deployment & Provisioning Guide (Stellar Testnet Prototype)

> **Important:** ROOK is a **Stellar Testnet prototype**. It uses lockless local JSON runtime files (`replicas = 1`), in-memory rate limiters, and Stellar Testnet contracts only. Do not deploy with real funds or multi-instance horizontal autoscaling.

---

## 1. Hosting Architecture & Free-Tier Limits

| Tier | Planned / Assumed Host | Root Directory | Purpose |
|---|---|---|---|
| Frontend | **Vercel Hobby** *(planned; non-commercial)* | `web` *(assumed; verify in Vercel dashboard)* | Serves React + Vite static SPA assets and rewrites via `web/vercel.json`. |
| Backend | **Railway Free** *(planned, not yet deployed)* | **`.` (repository root)** | Serves REST API, Soroban simulation / Attack Lab, and Tx prep/submission (`Node.js >= 22.12.0`). |
| Storage | Railway Persistent Volume | Mounted at **`/var/data/rook`** (`ROOK_DATA_DIR=/var/data/rook`) | Persists `demo-runtime.json`, `attack-evidence.json`, and `activity-events.json`. |

**Single-Instance Constraint (Exactly `1` Backend Replica):** Backend rate-limiter buckets live in process memory and JSON files (`demo-runtime.json`, `attack-evidence.json`, `activity-events.json`) have no cross-node locking. Always run **strictly `1` backend instance** (`replicas = 1`).

### Free-Tier Platform Constraints (Read Before Deploying)
- **Railway Free Limits:**
  - **$5 monthly usage credit** (non-rollover; services pause/shut down until the next cycle if monthly credit is exhausted).
  - **1 persistent volume up to `0.5 GB`** per project (`0.5 GB` capacity limit; `1 vCPU`, `0.5 GB` RAM max per service).
  - **Sleep & cold-start behavior:** Idle services sleep after roughly 5–10 minutes of inactivity (`$0` compute while sleeping), adding cold-start latency on wake and **resetting in-memory rate-limit counters**, while JSON files on `/var/data/rook` survive restarts.
  - **Volume data retention:** If free credits expire or a deployment remains inactive/paused across cycles, persistent volume data is subject to temporary platform retention limits (approximately 30 days before permanent deletion).
- **Vercel Hobby Non-Commercial Restriction:**
  - Vercel Hobby (`$0/month`, `100 GB` transfer/month, paused on exhaustion) is restricted strictly to **personal, non-commercial use**. Commercial use requires upgrading to a paid plan.

---

## 2. Backend Build & Start Configuration (Repository Root Only, Node.js `>=22.12.0`)

> [!IMPORTANT]
> **Do NOT set the backend hosting `Root Directory` to `server/`.**
> Setting `Root Directory = server/` will fail compilation. `server/tsconfig.json` includes and compiles four TypeScript files from `../spike-ts/src/` (`config.ts`, `allowlist-policy-client.ts`, `guard-policy-client.ts`, `node-webauthn.ts`) and emits a two-root output tree (`dist/server/src/index.js`, `dist/server/src/scripts/setup-demo.js`, `dist/spike-ts/src/*.js`) so compiled Node execution finds dependencies inside `server/node_modules/`.

Use **repository root `.`** with Node.js `>=22.12.0` (pinned via `.nvmrc` `22.12.0` and `engines.node` in `server/package.json`):
- **Install & Build Command:** `npm --prefix server ci && npm --prefix server run build`
- **Start Command:** `npm --prefix server start` (`node dist/server/src/index.js`)
- **Health Check Path:** `/api/health`

*(Provider-specific manifest files such as `railway.toml`, `render.yaml`, or Vercel overrides beyond `web/vercel.json` are intentionally omitted; configure service settings directly in Railway and Vercel.)*

---

## 3. Frontend Build & Vercel Assumptions

Vercel deployment assumes **Root Directory = `web`** and **Node.js `>=22.12.0`** (`engines.node` in `web/package.json`):
- **Build Command:** `npm run build` (`tsc --noEmit && vite build`)
- **Output Directory:** `dist`
- **SPA Routing (`web/vercel.json`):** Rewrites `/`, `/agent`, `/attack-lab`, `/activity`, `/security-report` (and UI fallback paths) to `/index.html`, while excluding `/api`, `/api/*`, `/assets/*`, and `/favicon.svg` so missing API or static requests never silently return HTML.
- **Browser API Target:** Set `VITE_API_BASE_URL` in Vercel to the public HTTPS origin of the Railway backend (no trailing slash). Because Vite bakes `VITE_*` variables at build time, changing `VITE_API_BASE_URL` requires triggering a new Vercel deployment. Never place secrets in `VITE_*` variables.
- **WebAuthn Origin:** Passkey Sandbox derives `rpId` and `allowedOrigins` dynamically from `window.location.hostname` / `window.location.origin` over HTTPS.

---

## 4. Exact Provisioning Sequence (Cross-Origin Order)

Follow this order so frontend build variables and backend CORS/WebAuthn origins match without guesswork:

1. **Create Railway Free Backend Service (Not Deployed Until Configured):**
   - Set **Root Directory** to `.` (repository root) and **Replicas** to `1`.
   - Set Install & Build Command (`npm --prefix server ci && npm --prefix server run build`), Start Command (`npm --prefix server start`), and Health Check Path (`/api/health`).
2. **Attach Persistent Volume:**
   - Attach **1 volume** mounted at `/var/data/rook`.
3. **Configure Initial Backend Variables:**
   - Set `NODE_ENV=production`, `ROOK_DATA_DIR=/var/data/rook`, `ROOK_STELLAR_NETWORK=testnet`, and `ROOK_TRUST_PROXY=false` *(keep `false` until live forwarded headers are inspected on Step 7)*. Leave `ROOK_ENABLE_FRIENDBOT` and `ROOK_ENABLE_UNPROTECTED_COMPARISON` unset (`false`).
   - *Conditional volume permission troubleshooting only:* Do **not** set `RAILWAY_RUN_UID=0` by default; add `RAILWAY_RUN_UID=0` only if container startup fails with `/var/data/rook` permission-denied errors (`EACCES`) caused by root-owned volume mounts under a non-root UID.
4. **Deploy Backend & Capture Public Railway URL:**
   - Trigger the Railway build/deploy and record the generated backend HTTPS URL (e.g., `https://<backend-service>.up.railway.app`). Confirm `/api/health` responds `200` with uninitialized custody.
5. **Configure & Deploy Vercel Frontend:**
   - Create Vercel project with **Root Directory = `web`**, set `VITE_API_BASE_URL` to the exact Railway HTTPS origin from Step 4 (no trailing slash), deploy, and record the exact Vercel HTTPS origin (`https://<frontend-app>.vercel.app`).
6. **Set Exact Vercel Origin in Railway CORS & WebAuthn Metadata:**
   - On Railway, set `ROOK_CORS_ORIGINS=https://<frontend-app>.vercel.app`, `ROOK_ALLOWED_ORIGIN=https://<frontend-app>.vercel.app`, and `ROOK_RP_ID=<frontend-app>.vercel.app`, then redeploy Railway.
7. **Validate Live Forwarded Headers Before Enabling `ROOK_TRUST_PROXY`:**
   - `ROOK_TRUST_PROXY` is **pending live forwarded-header verification** on the deployed Railway service. Do **not** assume 1 hop is proven or enable proxy trust (`1`, `2`, etc.) until you verify the live `X-Forwarded-For` header structure and client-IP extraction behavior on real requests to the deployed Railway URL.

---

## 5. Environment Variable Reference

### Frontend (Vercel)
| Variable | Value / Placeholder | Notes |
|---|---|---|
| `VITE_API_BASE_URL` | `https://<backend-service>.up.railway.app` | Public HTTPS origin of the ROOK backend (no trailing slash; baked at build time). |

### Backend (Railway Free — Planned Single Service)
| Variable | Required? | Recommended Production Value | Notes |
|---|---|---|---|
| `NODE_ENV` | **Yes** | `production` | Disables default dev CORS fallback (`localhost:5173`). |
| `PORT` | Platform-injected | *(Set by Railway)* | Precedence: `PORT` -> `ROOK_PORT` -> `4000` (validated `1..65535`). |
| `ROOK_DATA_DIR` | **Yes** | `/var/data/rook` | Mounted Persistent Volume directory (default locally: `server/.data`). Rejects empty/whitespace/regular-file paths. |
| `ROOK_CORS_ORIGINS` | **Yes** | `https://<frontend-app>.vercel.app` | Comma-separated exact HTTPS origins; no wildcards/paths. |
| `ROOK_RP_ID` | Recommended | `<frontend-app>.vercel.app` | Deployed frontend hostname for `setup:demo` WebAuthn metadata. |
| `ROOK_ALLOWED_ORIGIN` | Recommended | `https://<frontend-app>.vercel.app` | Deployed HTTPS origin for `setup:demo` WebAuthn metadata (and legacy CORS fallback if `ROOK_CORS_ORIGINS` is unset). |
| `ROOK_TRUST_PROXY` | Conditional | `false` *(until validated live)* | Defaults to `false`. **Pending live forwarded-header verification** — do not assume 1 hop is proven or enable until verified against live Railway traffic. Rejects `"true"`. |
| `ROOK_STELLAR_NETWORK` | Recommended | `testnet` | Server refuses startup on non-testnet config. |
| `ROOK_NETWORK_PASSPHRASE` | Recommended | `Test SDF Network ; September 2015` | Must match Stellar Testnet. |
| `ROOK_ENABLE_UNPROTECTED_COMPARISON` | Leave unset | `false` *(default)* | Keep disabled in public production unless running controlled comparisons. |
| `ROOK_ENABLE_FRIENDBOT` | Leave unset | `false` *(default)* | Blocked on all HTTP/attack routes; pass **ephemerally** only during future gated `setup:demo`. |
| `RAILWAY_RUN_UID` | Troubleshooting only | *(Unset by default)* | Set to `0` **only** if Railway volume `/var/data/rook` rejects non-root writes (`EACCES`). |
| `ROOK_READ_RATE_LIMIT_MAX` / `_WINDOW_MS` | Optional | `60` per `60000` ms | Per-IP cap for `/api/overview`, `/api/agent`, `/api/report`, `/api/activity`. |
| `ROOK_ADMIN_RATE_LIMIT_MAX` / `_WINDOW_MS` | Optional | `15` per `60000` ms | Per-IP cap for `/api/agent/admin/prepare-xdr` and `/api/tx/submit`. |
| `ROOK_ATTACK_RATE_LIMIT_MAX` / `_WINDOW_MS` | Optional | `15` per `60000` ms | Per-IP cap for `POST /api/attacks/run`. |
| `ROOK_PROTECTED_GLOBAL_LIMIT_MAX` / `_WINDOW_MS` | Optional | `60` per `60000` ms | Process-wide global simulation cap for `POST /api/attacks/run` (`mode: "protected"`). |
| `ROOK_UNPROTECTED_RATE_LIMIT_MAX` / `_WINDOW_MS` | Optional | `3` per `300000` ms | Per-IP cap for `POST /api/attacks/run` (`mode: "unprotected_disposable"`). |
| `ROOK_UNPROTECTED_GLOBAL_LIMIT_MAX` | Optional | `10` *(shares `300000` ms window)* | Process-wide global cap for `POST /api/attacks/run` (`mode: "unprotected_disposable"`). |

---

## 6. Read-Only Pre-Provisioning Smoke Checks

Run these read-only checks after deploying Railway + Vercel **before** provisioning `demo-runtime.json`:

1. **`GET /api/health` on empty volume (`200` with uninitialized custody):**
   ```bash
   curl -i "https://<backend-service>.up.railway.app/api/health"
   ```
   Verify `"storageHealthy": true`, `"storageStatus": "ok"`, `"custodyHealthy": false`, `"custodyStatus": "uninitialized"`, `"protectedDemoAccount": null`.
2. **Protected endpoint fail-closed behavior before provisioning (`503`, zero wallet generation):**
   ```bash
   curl -i "https://<backend-service>.up.railway.app/api/overview"
   ```
   Verify HTTP `503` without initializing `demo-runtime.json` or triggering Friendbot.
3. **CORS preflight check:**
   ```bash
   curl -i -X OPTIONS "https://<backend-service>.up.railway.app/api/overview" \
     -H "Origin: https://<frontend-app>.vercel.app" \
     -H "Access-Control-Request-Method: GET"
   ```
   Verify `204` with exact `Access-Control-Allow-Origin: https://<frontend-app>.vercel.app`, and confirm an unapproved `Origin: https://evil.example` receives **no** `Access-Control-Allow-Origin` header.
4. **Vercel SPA deep-link check:**
   ```bash
   curl -i "https://<frontend-app>.vercel.app/attack-lab"
   ```
   Verify `200` returning the SPA HTML shell (`<div id="root">`).
5. **Vercel `/api/unknown` exclusion check:**
   ```bash
   curl -i "https://<frontend-app>.vercel.app/api/unknown"
   ```
   Verify `/api/unknown` does **not** rewrite to `index.html` (`404` non-SPA response per `web/vercel.json`).

---

## 7. Explicitly Gated Future Provisioning Procedure (`setup:demo` — Do Not Auto-Run)

> [!CAUTION]
> **Explicit Gate Required:** Do **not** run wallet provisioning during automated CI, container build, or startup. Only execute this procedure manually once after verifying empty-volume `/api/health` (`200`) and confirming explicit operator approval.

1. Confirm `npm --prefix server run build` has emitted `server/dist/server/src/scripts/setup-demo.js`, volume `/var/data/rook` is attached (`replicas = 1`), and `ROOK_ENABLE_FRIENDBOT` is **not** set in persistent service variables.
2. Open a one-off interactive shell attached to `/var/data/rook` (e.g., `railway ssh`) and run **once**:
   ```bash
   ROOK_ENABLE_FRIENDBOT=true ROOK_DATA_DIR=/var/data/rook npm --prefix server run setup:demo
   ```
   `setup:demo` executes the compiled artifact `node dist/server/src/scripts/setup-demo.js` so `dist/spike-ts/src/` imports resolve against `server/node_modules/` cleanly without `tsx` or `spike-ts/node_modules` (`setup:demo:dev` is strictly for local source development). It prints only public Testnet metadata (`smartAccountAddress`, `ruleId`, `agentSignerPublicKey`), writes `demo-runtime.json` (`0600`) atomically, and **never** outputs `agentSignerSecret`.
3. Re-check **post-provisioning health (`GET /api/health`)**:
   - Expected HTTP `200`: `"storageHealthy": true`, `"custodyHealthy": true`, `"custodyStatus": "ready"`, non-null `"protectedDemoAccount"`.
4. **Degraded storage behavior:** If `/var/data/rook` later becomes unmounted, missing, corrupted, or unwritable, `/api/health` returns **HTTP `503`** (`"storageHealthy": false`, `"custodyHealthy": false`, `"serviceDegraded": true`) without exposing filesystem paths or secret keys, and protected write/attack routes fail closed with `503`.

---

## 8. Secret-Handling Rules

- Owner signing keys stay strictly browser-side (Freighter / Passkey Sandbox); `rejectSensitiveKeysMiddleware` rejects any JSON payload containing secret/recovery-phrase fields.
- Delegated agent credentials inside `demo-runtime.json` are scoped solely to the Testnet demo Smart Account's `CallContract` rule and are never returned by API endpoints or logged.
- Never commit `.env`, `server/.data/`, or `*.secret*` files (all excluded in `.gitignore`).
