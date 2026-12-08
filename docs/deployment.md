# Testnet deployment and frontend integration

This runbook defines the supported public Testnet deployment. It does not authorise Mainnet.

## Runtime units

Deploy the following from the same reviewed commit:

1. API: apply migrations, then run `npm start`.
2. Worker: run `npm run worker` against the same PostgreSQL database.
3. PostgreSQL: persistent storage, encrypted backups, least-privilege credentials, and TLS where traffic leaves a private network.

The repository's `deploy/compose.staging.yml` is for isolated rehearsal. A public environment needs managed HTTPS, persistent storage, secret injection, monitoring, and a separate worker service.

## Required public Testnet configuration

| Variable                     | Requirement                                                       |
| ---------------------------- | ----------------------------------------------------------------- |
| `NODE_ENV`                   | `production`                                                      |
| `HOST`                       | `0.0.0.0` in a container platform                                 |
| `STELLOC_NETWORK_MODE`       | `testnet`                                                         |
| `STELLAR_NETWORK_PASSPHRASE` | `Test SDF Network ; September 2015`                               |
| `STELLAR_RPC_URL`            | HTTPS Stellar Testnet RPC                                         |
| `STELLOC_VAULT_CONTRACT_ID`  | Reviewed deployed Testnet vault                                   |
| `DATABASE_URL`               | Persistent PostgreSQL connection supplied as a secret             |
| `STELLOC_ALLOWED_ORIGINS`    | Exact comma-separated HTTPS frontend origins; no wildcard or path |
| `STELLOC_AUDIT_SIGNING_KEY`  | Random secret of at least 32 characters                           |
| `STELLOC_METRICS_TOKEN`      | Separate random secret of at least 32 characters                  |
| `STELLOC_ALERT_WEBHOOK_URL`  | HTTPS receiver verified with a non-sensitive test alert           |

Optional fallback RPC URLs must be HTTPS and on the same network. Keep notification, tracing, and managed-access credentials in the platform secret store. Do not prefix public variables with `NEXT_PUBLIC_` or expose them to the frontend.

## Railway checklist

1. Connect `Stellocation/Stelloc-Backend` and deploy the repository root.
2. Attach persistent PostgreSQL and reference its private `DATABASE_URL`.
3. Set every required variable above. `NODE_ENV=development` is not an acceptable public deployment.
4. Set the API start command to `npm run migrate && npm start`.
5. Add a second service from the same repository with start command `npm run worker`; it needs the same database and Stellar network values but no public domain.
6. Generate a stable Railway HTTPS domain for the API.
7. Confirm that deployments follow `main` only after required checks pass.

## Frontend integration

Set the frontend build variable:

```text
NEXT_PUBLIC_BACKEND_URL=https://stelloc-backend-production.up.railway.app
```

The backend must include the exact frontend origin in `STELLOC_ALLOWED_ORIGINS`. Browser authentication uses `/v1/auth/challenge` and `/v1/auth/sessions`; never embed a managed bearer token in the frontend. See [api-versioning.md](api-versioning.md) for the request sequence.

## Verification

After deployment, run:

```sh
npm run deployment:verify -- \
  https://stelloc-backend-production.up.railway.app \
  https://stelloc-frontend.vercel.app \
  public-deployment-evidence.json
```

The command verifies HTTPS, production-mode health, database readiness, security headers, exact CORS, hostile-origin rejection, protected-route authentication, Testnet pinning, and the Mainnet `NO_GO` gate. It writes no credential or private transaction payload.

Dispatch the `Public Testnet deployment` GitHub workflow and retain its sanitized artifact with the release. A green local test against a mock server is not public deployment evidence.

## Rollback

If readiness or the deployment verifier fails, stop promotion and retain the prior known-good deployment. Do not roll back database migrations destructively. Restore the prior application revision only when it is compatible with the applied schema, then investigate using request IDs and redacted logs. If a signed transaction outcome is uncertain, recover it by hash before any retry.
