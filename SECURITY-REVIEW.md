# Microsoft migration security review

**Дата:** 2026-12-02
**Scope:** `migration/microsoft-platform` working tree, Microsoft adapters,
Microsoft-only policy, AI spend reservations, Azure infrastructure and
GitHub OIDC deployment.

## Findings

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | `src/services/aiSpendService.js` | 362 | Expired concurrent reservations can be removed without durable settlement, allowing admitted provider usage to disappear from the monthly spend record. | 9/10 |
| 2 | 🟡 MEDIUM | `src/config/microsoftOnlyPolicy.js` | 45 | Microsoft-only enforcement does not cover every external-client boundary. Legacy Vertex embeddings and some Google capability paths can still send data outside Microsoft. | 9/10 |

### 1. Durable spend settlement

The monthly reservation document uses optimistic-concurrency retries. When
settlement retries are exhausted, callers currently log the error and return a
successful provider result. `currentReservations()` then ignores an expired
reservation and can discard its cost without a final charge.

Required follow-up:

- Model admitted provider calls as idempotent durable ledger items.
- Never discard an expired reservation without conservatively charging it.
- Await or durably retry reconciliation.
- Fail admission when unresolved reservations cannot be reconciled.
- Add contention tests with many concurrent settlements and simulated
  expiration.

### 2. Microsoft-only integration boundary

The policy blocks the main AI reservation paths, Google/Facebook sign-in and
several health/inventory surfaces. `knowledgeFilesService` can still call the
legacy Vertex embedding client without a policy or spend check. Some Google
Cloud capabilities can still remain executable when legacy credentials are
present.

Required follow-up:

- Enforce Microsoft-only mode centrally in the capability executor.
- Add the same guard to every external HTTP client before authentication or
  network I/O.
- Add spend reservation and settlement to embeddings or disable them under
  Microsoft-only mode.
- Add negative tests with all legacy credentials deliberately configured.

## Staging blockers

These controls are implemented or scaffolded but are not verified against real
Azure services:

- **Entra External ID:** run a real PKCE callback, JWKS/JWT
  issuer-audience-expiry check and refresh-token rotation test.
- **Cosmos DB:** verify Managed Identity/RBAC, 100-operation transactional
  rollback, CAS contention and owner-isolated data access.
- **Foundry:** verify the actual deployment, binding from model deployment to
  the Microsoft-owned catalog ID, measured cost and billing reconciliation.
- **Blob and Graph:** wire and test two-owner Blob isolation plus real
  delegated Graph consent/token/scope refresh.
- **Readiness:** `/health/ready` must validate Entra, Blob, Foundry and Graph
  dependencies and workflow assertions must require exact Microsoft-only
  values.
- **GitHub OIDC:** split untrusted build/test from the deploy identity job and
  verify environment reviewers, federation subject restrictions and
  staging-only permissions.

## Current release decision

The reviewed code must remain a Draft PR. It is not approved for production
cutover, DNS changes, legacy shutdown, or billable Azure deployment.
