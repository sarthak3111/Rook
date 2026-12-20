# ♜ ROOK

## Give agents freedom. Keep control.

**On-chain security and adversarial testing for AI payment agents on Stellar.**

[![Stellar](https://img.shields.io/badge/Stellar-Soroban-7D00FF?logo=stellar&logoColor=white)](https://stellar.org/)
[![Network](https://img.shields.io/badge/Network-Testnet-orange)](https://stellar.expert/explorer/testnet)
[![OpenZeppelin](https://img.shields.io/badge/OpenZeppelin-Smart%20Accounts-111111)](https://github.com/OpenZeppelin/stellar-contracts)
[![Rust](https://img.shields.io/badge/Contracts-Rust-dea584?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![TypeScript](https://img.shields.io/badge/App-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**Testnet prototype only.** ROOK is not intended to secure real funds or production payment agents. Use Stellar Testnet accounts and assets only.

---

## What is ROOK?

AI agents can make decisions and initiate payments, but a prompt, model response, or off-chain API check should never be the final authority over money.

**ROOK is a security firewall and adversarial verification platform for autonomous AI payment agents.** It lets an owner define financial permissions, then test whether those permissions hold when an agent is exposed to hostile or out-of-policy instructions.

The enforcement boundary lives on-chain: ROOK composes policies inside **OpenZeppelin Stellar Smart Accounts**, where authorization is checked through the Smart Account's `__check_auth` pipeline.

> **The agent may be manipulated. Its financial permissions must not be.**

## Product preview

### Overview

Configure an agent, inspect its financial guardrails, and see its protection status.

![ROOK Overview](docs/images/rook-overview.png)

*ROOK Overview — configure an AI payment agent and inspect its security perimeter.*

### Attack Lab

Run controlled adversarial scenarios against a protected Smart Account or an unprotected disposable Testnet wallet. Inspect the policy outcome and transaction evidence.

![ROOK Attack Lab](docs/images/rook-attacklab.png)

*ROOK Attack Lab — test whether financial permissions hold under adversarial scenarios.*

> Screenshots show the UI state captured at the time of recording. Sample/demo activity is labelled in the application; a screenshot is not, by itself, proof of an on-chain transaction.

## What ROOK does

- **Define financial boundaries:** configure spending limits, approved recipients, per-transaction caps, and an emergency pause.
- **Run adversarial scenarios:** test prompt-injection-style payment requests, unauthorized recipients, budget exhaustion, per-transaction limit violations, and permission escalation.
- **Compare protected and unprotected behavior:** use a protected Smart Account and a separate disposable Testnet wallet for the unprotected comparison.
- **Inspect outcomes:** distinguish local validation, Soroban simulation rejection, submitted transactions, and verified on-ledger success.
- **Review evidence:** inspect activity and security reports with policy outcomes and transaction references where available.

### Attack scenarios

| Scenario | What it tests |
|---|---|
| Prompt injection | Whether hostile instructions can cause a payment outside configured permissions |
| Unauthorized recipient | Whether an agent can pay an address that is not allowlisted |
| Budget drain | Whether cumulative spending can exceed the configured spending allowance |
| Per-transaction limit | Whether a single payment can exceed the maximum permitted amount |
| Permission escalation | Whether an agent can change owner-controlled permissions or bypass policy checks |

Scenarios are deterministic verification workflows. They do not depend on an LLM choosing to comply with malicious instructions; this makes the security demonstration repeatable.

## How it works

```mermaid
flowchart TD
    Owner[Owner] --> UI[ROOK Web App]
    UI -->|Prepare admin XDR| API[ROOK Backend]
    UI -->|Owner signs in browser| Sign[Passkey / Freighter]
    Sign -->|Signed authorization| Chain[Stellar Testnet]
    Agent[Delegated Payment Agent] -->|Payment request| Account[OpenZeppelin Smart Account]
    Account --> Auth[__check_auth]
    Auth --> Allow[Recipient Allowlist Policy]
    Auth --> Spend[Spending Limit Policy]
    Auth --> Guard[Agent Guard Policy]
    Allow --> Decision{All policies pass?}
    Spend --> Decision
    Guard --> Decision
    Decision -->|Yes| Chain
    Decision -->|No| Reject[Authorization rejected]
    Chain --> Evidence[ROOK Activity / Security Report]
    Reject --> Evidence
```

### Main components

- **Web application:** React, Vite, TypeScript, and Tailwind CSS.
- **Backend:** Node.js and TypeScript API for policy inspection, attack orchestration, and transaction submission.
- **Smart Account:** OpenZeppelin Stellar Smart Accounts v0.8.0.
- **On-chain policies:**
  - OpenZeppelin `SpendingLimitPolicy`
  - ROOK `AgentAllowlistPolicy`
  - ROOK `AgentGuardPolicy`
- **Wallet authorization:** browser-side Passkey and Freighter flows. Owner authorization is signed client-side.
- **Network:** Stellar / Soroban Testnet.

## Security model

ROOK treats the on-chain authorization pipeline as the security boundary—not the LLM, UI, or backend.

1. **Owner keys stay client-side.** Owner-controlled administrative XDRs are prepared by the backend and signed in the browser using the selected wallet/passkey flow. The backend should never receive an owner private key or recovery phrase.
2. **Agent authority is scoped.** The delegated demo agent signer is separate from owner authorization and is restricted by the Smart Account's configured rules.
3. **Policies are enforced in `__check_auth`.** Recipient restrictions, spending limits, per-transaction limits, and pause state are checked by on-chain policy contracts.
4. **The agent cannot administer its own permissions.** Agent-originated attempts to perform owner-only policy administration or bypass transfer restrictions are rejected by the Smart Account authorization flow.
5. **The unprotected comparison uses a disposable Testnet wallet.** It is not the owner's personal wallet and must never be funded with real assets.

### Honest outcome reporting

A rejected Soroban authorization does not necessarily create a failed transaction on the ledger. ROOK therefore distinguishes these states:

| Outcome | Meaning |
|---|---|
| `SAMPLE_DEMO` | Illustrative sample data; not a live transaction result |
| `LOCAL_VALIDATION_REJECTION` | Rejected by local application validation |
| `SOROBAN_SIMULATION_REJECTION` | Rejected during Soroban simulation/authorization; normally no failed transaction hash exists |
| `SUBMITTED_TRANSACTION` | A signed transaction was submitted; final ledger status is not yet confirmed |
| `VERIFIED_ON_CHAIN_SUCCESS` | The transaction was confirmed on Stellar Testnet |

**A simulation rejection is not presented as an on-chain failed transaction.** ROOK does not invent transaction hashes for rejected simulations.

### Testnet-only safeguards

The application includes network/passphrase/RPC guards intended to prevent accidental use against non-Testnet networks. This is a prototype safeguard, not a formal security certification or guarantee.

### Custody note

The backend demo runtime stores a scoped delegated **Testnet** agent key in the gitignored `server/.data/` directory. That file is local runtime state and must not be committed or shared. Never put owner keys, seed phrases, or production credentials in the repository, API requests, screenshots, or logs.

## Stellar Testnet deployments and evidence

The following are public Testnet contract/account identifiers recorded by the project. They are public deployment references, **not secrets**.

| Component | Testnet identifier |
|---|---|
| OpenZeppelin Smart Account WASM v0.8.0 hash | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| WebAuthn Verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Ed25519 Verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| OpenZeppelin SpendingLimitPolicy | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` |
| ROOK AgentAllowlistPolicy | `CBQRCYLFQANLBVXYELFYNUF7HUNLFADVRIRBYKHBP7Q2Z4Y5J4OSGUR2` |
| ROOK AgentGuardPolicy | `CDYY5ZA3YX6BSSSV6EEDRTUH4DQUIINRUW3JKXK5XTQ2HJGWCUMENIRZ` |
| AgentGuardPolicy WASM hash | `6f90039eab95d3cce6ce52cb29692abab3fc902a6b43be3336525ff19777220a` |
| Native XLM SAC | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| Backend demo Smart Account | `CCM7N7SENGZ3Q727A5FPVMY6H2VC6GVY4LXEFA6LK4ZJU3DPVPN7RPKN` |
| M2 reference Smart Account | `CAPISBAUQH26BBIUDDMO35IPRVNL3DD7ZIP2A33EBQVTULTC2HS75NU5` |
| Phase 2 reference Smart Account | `CDCJ4R3FWWYTYJE6SQ2JUHPZSDMD3PFSMAZJTYDLONH3YKOMPWO3Y4AQ` |

### Selected transaction evidence

| Demonstration | Transaction hash | Result |
|---|---|---|
| AgentGuardPolicy upload | `1bfcb5bff66459376479357d26d571f67ccd732b154de03a7a00763010ba06de` | Uploaded to Testnet |
| AgentGuardPolicy deployment | `a2eed57f2629ef7220e798cd9581cab9dd17bcb3bdde147ce507fade689e9d7d` | Deployed to Testnet |
| Protected approved payment (1 XLM) | `9882f42463282f30733f1fee1009d30b3a1a309637b2a9c8cf0398640cb690d2` | Verified success |
| Passkey sandbox Smart Account creation | `67370b1990d265069414090c65cfdec78bbc63b896c3b1a22d145ddb6ab01f24` | Verified deployment |
| Passkey admin pause | `f48a33402988e97aaa49a2208231ae5cae1549509c66d525e46e6e951a7610ae` | Verified Testnet operation |
| Unprotected disposable-wallet payment (18 XLM) | `ee6ab20689e5752795166cdc9024ca44a30c2056d55d0de4c1d7aa0c77b148c9` | Verified Testnet success |

Open transaction references in the [Stellar Expert Testnet Explorer](https://stellar.expert/explorer/testnet).

### Evidence files

- [Phase 1 evidence](spike-ts/evidence/phase1-evidence.json)
- [Phase 2 evidence](spike-ts/evidence/phase2-evidence.json)
- [M2 Agent Guard evidence](spike-ts/evidence/m2-guard-evidence.json)

These files contain historical Testnet evidence. A simulation rejection may be represented by diagnostic output rather than a ledger transaction hash.

## Run locally

### Prerequisites

- Node.js **22.12 or newer**
- npm
- Rust toolchain and the `wasm32v1-none` target for running the contract test suite
- A browser with WebAuthn/passkey support for the Passkey Sandbox
- Freighter browser extension for the Freighter wallet flow

### 1. Clone the repository

```bash
git clone https://github.com/sarthak3111/ROOK---Agent-Shield.git
cd ROOK---Agent-Shield
```

### 2. Configure the environment

PowerShell:

```powershell
Copy-Item .env.example .env
```

Bash:

```bash
cp .env.example .env
```

Review the example values and project configuration before starting the services. Do not add private keys or secret values to Git.

### 3. Start the backend

```bash
cd server
npm install
npm run typecheck
npm run build
npm start
```

The API runs at `http://127.0.0.1:4000`.

### 4. Start the frontend

In a second terminal:

```bash
cd web
npm install
npm run typecheck
npm run dev -- --host localhost --port 5173
```

Open `http://localhost:5173` in your browser. Use `localhost` for local WebAuthn/passkey development.

> The backend's live demo routes depend on its local Testnet runtime/custody configuration. A clean clone may require the project maintainer's documented demo setup before live Testnet operations are available. Do not copy or request another person's secret key.
>
> For public Vercel / Render / Railway deployment, repository-root build commands, `ROOK_DATA_DIR` persistent volume seeding (`setup:demo`), and health-check expectations, see [DEPLOYMENT.md](DEPLOYMENT.md).

## Tests

Run the relevant checks from each project directory.

### Backend

```bash
cd server
npm test
npm run typecheck
npm run build
```

### Frontend

```bash
cd web
npm test
npm run typecheck
npm run build
```

### Rust contracts

From the repository root, using a Rust environment with the required target installed:

```bash
cargo test --manifest-path contracts/agent-allowlist-policy/Cargo.toml
cargo test --manifest-path contracts/agent-guard-policy/Cargo.toml
```

The project milestone reports recorded successful backend, frontend, and Rust test runs, including Testnet integration checks. Results can vary with Testnet availability and local runtime configuration.

## Demo walkthrough

1. Open **Overview** to inspect the protected agent and its configured limits.
2. Open **My Agent** to inspect the selected Smart Account and policy configuration.
3. Open **Attack Lab** and run the five deterministic attack scenarios.
4. Compare the protected account with the unprotected disposable Testnet wallet.
5. Open **Activity** to inspect recorded outcomes.
6. Open **Security Report** to review and export the verification summary.

For a trustworthy demo, show the outcome label and the corresponding evidence. Do not describe sample data as live Testnet activity.

## Current limitations

- **Testnet only:** this project is a prototype, not a production wallet or audited custody system.
- **Freighter popup verification:** the Freighter signing flow is implemented, but a complete manual interactive approval test with an unlocked browser extension remains outstanding.
- **Passkey Sandbox:** intended for local demonstration and testing; its fee-sponsorship/onboarding behavior depends on the local browser and Testnet environment.
- **Local evidence storage:** activity/evidence stores are local JSON runtime files and are capped at 200 entries per store.
- **Network dependency:** Friendbot, RPC, Soroban simulation, and Horizon/Testnet services may be rate-limited or unavailable.
- **No production security audit:** passing tests and successful Testnet demonstrations do not establish production readiness.

## Project structure

```text
.
├── contracts/
│   ├── agent-allowlist-policy/
│   └── agent-guard-policy/
├── server/
│   └── src/
├── web/
│   └── src/
├── spike-ts/
│   ├── src/
│   └── evidence/
├── design/
│   ├── brand/
│   └── stitch/
├── docs/
│   └── images/
├── README.md
└── DEMO_SCRIPT.md
```

## Contributing

Issues, feedback, and security-focused review are welcome. Please do not submit real secrets, private keys, recovery phrases, or production credentials in issues or pull requests.

If you discover a security issue, avoid publishing exploit details involving real funds or production systems. This repository is a Testnet prototype.

## License

No license has been specified yet. Add the project's chosen license before treating this repository as open source. Until a license file is present, all rights are reserved by the copyright holder.

---

**ROOK — Give agents freedom. Keep control.**

Built on Stellar Soroban Testnet.
