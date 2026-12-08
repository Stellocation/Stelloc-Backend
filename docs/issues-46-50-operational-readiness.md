# Issues #46–#50: operational readiness and deployment gates

This change set improves application-owned controls. It does **not** certify a
production environment or authorize Mainnet. The outstanding checks require
operators with access to the actual hosting, WAF, secret manager and database.

## #46 Observability

- Every API response returns a generated request ID and W3C trace context.
- Request spans can be exported via OTLP/HTTP JSON when
  `STELLOC_OTLP_TRACES_URL` is configured.
- Metrics include request classes, route latency, observed transaction states,
  abuse rejections, database/RPC failures and latest indexed event lag.
- Webhook alerts are redacted and deduplicated. Raw exception text is not sent.
- Operators must import the dashboards and alert rules in
  [observability.md](observability.md), assign a named on-call owner, and prove
  collector/alert delivery. Instrumenting individual RPC/DB child spans and
  verifying a complete real payment trace remain operational follow-up tasks.

## #47 Backup and restore

- The CI workflow creates an encrypted logical backup of synthetic PostgreSQL
  data and restores it into an isolated, empty database.
- It compares per-table row counts and migrations and records restore duration,
  manifest hash and zero lost fixture rows in a redacted JSON artifact.
- An ephemeral encryption key is generated inside the runner; no customer data
  or encrypted archive is uploaded.
- Inspect the successful **Operations rehearsal** run and attach its evidence
  to the release ticket. The workflow itself is not proof until it executes.
- The data lead must additionally run a provider-managed restore against a
  non-production environment and assign the real production schedule/owner.

## #48 Origin and transport controls

- CORS accepts only explicitly listed browser origins. Production configuration
  rejects wildcard, insecure, path-bearing and duplicate origins.
- Unknown origins receive HTTP 403; DELETE is included for admin preflight.
- Production API calls are HTTPS-only, including requests behind a carefully
  configured trusted proxy. Never expose the backend directly when a proxy is
  trusted.
- Security headers and minimal production health responses are tested.
- Operators must deploy the TLS ingress/WAF, verify public DNS/TLS and audit
  the actual production response headers.

## #49 Secret rotation

- [Secrets rotation playbook](secrets-rotation-playbook.md) describes staged
  activation, switchover, rollback, versioned evidence and owner assignments.
- Tenant API tokens can overlap during cutover and duplicate values fail closed.
- Optional OTLP auth stays in managed deployment secrets, never in code.
- Production validators still require database, auth, origin, metrics and
  alert settings. Production rotation is not executed by CI: actual credential
  changes must occur in the service providers' secret managers.
- The security owner must attest to a successful non-production rehearsal.

## #50 Perimeter and abuse controls

- Existing per-IP API rate limiting is now bounded against unlimited growth.
- Blocked origins and repeated API requests increment security counters and
  generate deduplicated redacted alerts when a webhook is configured.
- Health no longer includes deployment mode in production. Metrics require an
  authorization token in production.
- [Reverse proxy deployment template](../deploy/nginx/stelloc.conf.example)
  shows an application-independent edge configuration, but installing a template
  does not activate a WAF or DDoS protection.
- The platform owner must apply production WAF/bot/DDoS rules, ensure trusted
  forwarding, and verify alerts from a safe synthetic abuse rehearsal.

## Required release evidence

Record owner, environment, UTC time, links to successful CI and restore
artifacts, signed dashboard/runbook acknowledgments, proxy configuration
revision, secret-manager rotation references and a fail/rollback result.
Keep these references in the access-controlled release ticket, not the repo.
Until all five acceptance lists are verified in the deployed environment,
do not mark all five GitHub issues as closed.
