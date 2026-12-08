# Staged credential rotation and ownership

Use managed secret stores with revision history and access-controlled
approval. No production values, keys, or reveal links belong in source,
CI logs, issues, screenshots or recovery evidence.

| Credential        | Accountable owner      | Staged cutover                                                                                                    | Safe rollback                                 |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Tenant API tokens | Security               | Publish old + new token entries, deploy and probe both, revoke old after clients migrate                          | Restore previous token set before revoking    |
| PostgreSQL        | Data/platform          | Create new role with grants, rotate application URL with rolling instances, retire previous role                  | Reactivate old role and URL if retained       |
| Alert webhook     | Platform on-call       | Configure new endpoint, send redacted test alert, then retire old endpoint                                        | Restore old webhook revision                  |
| Backup encryption | Data/security          | Start new backup generation with new KMS/passphrase version and retain old decrypt authority for retention window | Restore previous key version for old archives |
| Stellar RPC       | Platform               | Provision second endpoint/API credential, run Testnet probe, switch runtime reference, revoke old one             | Repoint to prior healthy endpoint             |
| Release gate/CI   | Security/release owner | Replace managed environment secret, verify protected approval workflow, revoke previous version                   | Restore previous secret-manager version       |

For tenant API tokens, the authenticated service reads a JSON array of
`{token, organizationId, memberId}` records. Overlapping old/new token
records permit rotation without outage. Duplicate token values are rejected.

Rehearse every cutover in Testnet first. Record the service identifier,
secret-manager **version IDs only**, independent approver, start/end UTC,
proof of old/new acceptance, rollback verification and revocation proof.
Do not use production secret values in automated tests.

This repository can test the staged token model, but cannot rotate
credentials in an external hosting provider, database or KMS without
authorized provider access. A passing CI job is not provider rotation.
