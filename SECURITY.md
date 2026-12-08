# Security policy

## Supported version

Security fixes target the latest release and current `main`. The v0.1.x line is Testnet-only; Mainnet is not supported or authorised.

## Report a vulnerability

Do not open a public issue for a suspected vulnerability. Use GitHub's private vulnerability reporting for `Stellocation/Stelloc-Backend`, or contact the maintainers privately through the Stellocation organisation. Include affected revision, impact, reproduction steps that do not expose real credentials, and a safe remediation suggestion if available.

Do not include seed phrases, private keys, bearer tokens, database URLs, signed production XDR, personal data, or active webhook credentials. If a credential may be exposed, revoke or rotate it before sending the report.

## Security boundaries

- The backend is non-custodial and must never hold treasury signing keys.
- The Soroban contract, not PostgreSQL, is authoritative for allocation balances and spending restrictions.
- Browser users authenticate with signed, single-use wallet challenges and short-lived sessions.
- Mainnet configuration fails closed without external, current, matching approvals.
- A successful CI run is not an independent security audit.

We will acknowledge a complete report, assess severity, coordinate a fix, and credit the reporter when requested and safe.
