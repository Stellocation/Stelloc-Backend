# Release governance and reconciliation: issues 56–60

These changes intentionally fail closed. Green tests are not substitutes for externally configured GitHub environment reviewers, DNS, private production infrastructure, an on-call roster, or signed business/legal approval.

## #56: protected supply chain

The supply-chain workflow creates a CycloneDX SBOM and runs a production-dependency vulnerability audit. Build artifacts have the triggering commit SHA and SHA-256 attached, and GitHub artifact attestations are requested in the protected release workflow. Production release requires the GitHub `production-approval` environment, approved release record, and up-to-date measured evidence. Administrators **must** configure required environment reviewers (at least independent security and platform reviewers), branch rulesets, two-person PR review, no bypass/force push, signing/commit verification requirements, and deployment protection settings in GitHub Settings. A workflow mentioning an environment alone does not create that protection.

## #57: staged deployment

`deploy/compose.staging.yml` provisions isolated PostgreSQL storage, the application and a migration step. Staging always uses Stellar Testnet; no production keys are copied. Configure an independently managed staging domain, TLS and dedicated `staging` environment secrets. Dispatch the staging smoke workflow against the deployed URL and attach evidence before promotion. Staging credentials, database and domain must be separate from production; deployment to an externally hosted staging domain requires an operator/hosting provider.

## #58: incident ownership and exercises

`docs/incident-response.md` supplies concrete SEV-1/2/3 actions and customer communication templates. `scripts/tabletop-rehearsal.ts` writes sanitized synthetic tabletop proof and fails if any owner role is unnamed. The resulting artifact is a **simulated exercise**, not proof of a human-reviewed live response. Actual named individuals, on-call schedules, escalation channels, completed drill record and independent sign-off remain required outside this repository.

## #59: enforce measurable SLO gates

Prometheus rule definitions are in `monitoring/stelloc-alerts.yml` and the dashboard config is in `monitoring/grafana-dashboard.json`. Thresholds: >=99.9% availability, p95 API latency <=750ms, indexer lag <=60s, no critical alerts. The `release:readiness` command verifies recorded telemetry against the exact GitHub commit, linked smoke, drift, restore, drill and dashboard evidence. Mainnet additionally requires the existing external, unexpired Mainnet release approval. Publish and test the monitoring rules and connect them to a real dashboard and paging system.

## #60: evidence-only treasury reconciliation

The read-only reconciler verifies allocation balances, limits, allowlists and payment details against Soroban `get_allocation` and `get_payment` simulations. It derives the expected balance from indexed events and uses tenant-scoped PostgreSQL reads. Missing events, stale cursors or RPC failures mark runs **inconclusive**, not matched. Persisted findings are append-only; no SQL or chain repair occurs automatically. Run `npm run reconcile:vault` on a restricted operational runner with a public Stellar source account and PostgreSQL access. Set up a five-minute schedule on your trusted environment; separately configure and verify the run-book repair workflow.

**Release blockers to finish outside GitHub source control:** real staging hostname/TLS and dedicated secrets; GitHub required reviewers and branch rulesets; external SBOM/provenance policy signoff; real monitoring receiver and pager; named incident roster and signed tabletop; actual Testnet transaction hashes and reconciled balances; Mainnet legal/security/treasury approvals.
