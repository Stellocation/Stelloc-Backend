# Observability and on-call configuration

## Metrics

Scrape `/metrics` with an authenticated service token, only from a trusted
monitoring network. Publish the following Prometheus-backed panels:

- HTTP request rates grouped by route and status class:
  `sum(rate(stelloc_http_responses_total[5m])) by (route,status_class)`
- Error ratio (5xx relative to all response classes):
  `sum(rate(stelloc_http_responses_total{status_class="5xx"}[5m])) /
clamp_min(sum(rate(stelloc_http_responses_total[5m])), 0.0001)`
- Request latency:
  `rate(stelloc_http_duration_seconds_sum[5m]) /
clamp_min(rate(stelloc_http_duration_seconds_count[5m]), 0.0001)`
- `stelloc_indexer_lag_seconds`, observed transaction-state counters,
  `stelloc_dependency_failures_total` and
  `stelloc_abuse_events_total`.
- Webhook delivery failures:
  `increase(stelloc_alert_delivery_total{outcome="failed"}[5m])`.

The indexer lag gauge is populated when a sync includes a ledger event.
If no event has been observed, show **unknown**, not zero lag.

## Trace export

Set `STELLOC_OTLP_TRACES_URL` to the collector's
`/v1/traces` endpoint. Production requires HTTPS. Optionally pass
`STELLOC_OTLP_AUTHORIZATION` as a managed-secret Authorization header.
The exporter uses OTLP/HTTP JSON and never includes request bodies, API
tokens, database identifiers, RPC URLs or wallet envelopes.

The `traceparent` response header and `X-Request-Id` allow matching
incoming requests to exported spans and redacted transaction-hash logs.
Only templated route names are exported. Deploy a collector and verify
complete wallet, RPC and database correlation separately; an HTTP root
span alone is not an end-to-end distributed trace.

## Alerts and runbooks

| Signal             | Suggested threshold               | Owner            | Runbook                             |
| ------------------ | --------------------------------- | ---------------- | ----------------------------------- |
| HTTP 5xx           | >2% for 5 min                     | Platform on-call | [Operations](operations-runbook.md) |
| Indexer lag        | Above agreed Testnet target       | Indexer on-call  | [Operations](operations-runbook.md) |
| Transaction failed | Sustained increase                | Treasury on-call | [Operations](operations-runbook.md) |
| Abuse              | Burst of rate-limit/origin denies | Security on-call | [Operations](operations-runbook.md) |
| Alert delivery     | Any failure                       | Platform on-call | [Operations](operations-runbook.md) |

The thresholds and named owners must be configured and tested in the
actual monitoring platform. The repo cannot assert that alert rules
have been deployed.
