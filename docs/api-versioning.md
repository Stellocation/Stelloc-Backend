# Stelloc API v1

The canonical machine-readable contract is [openapi/v1.json](../openapi/v1.json).
All public, authentication and authenticated endpoints are documented with
request schemas, response shapes, error envelope, role requirements and security
headers. `npm run openapi:check` verifies coverage against registered Fastify
routes, operation IDs, schema references and authorization declarations.

## Generate a typed frontend client

For example, from a frontend working directory:

```bash
npx --yes openapi-typescript@7.10.1 ../Stelloc-Backend/openapi/v1.json --output src/generated/stelloc-api.d.ts
```

An OpenAPI generator can also produce a fetch/Axios client from the same file.
The generated types are a contract, not a substitute for validating server input.

## Versioning contract

The URL major version is `/v1`. Additive backwards-compatible changes bump the
contract's minor version; incompatible changes require a new `/v2` route
namespace and new `openapi/v2.json` contract. Never silently change v1 shapes.

The documented API is Testnet-first. Mainnet remains blocked until its separate
legal, security, custody, treasury, and operational release gates are met.

Login uses `POST /v1/auth/challenge`, wallet-sign the exact returned message,
and `POST /v1/auth/sessions`. Subsequent calls require both
`Authorization: Bearer <accessToken>` and `X-Stelloc-Organization-Id`.
Sessions expire after 15 minutes; `POST /v1/auth/logout` revokes them.
Challenge and session-creation endpoints are the only intentionally
unauthenticated mutation endpoints (necessary to bootstrap authentication).
Public health/policy endpoints are read-only. Signatures and bearer tokens
must never be included in diagnostic logs.
