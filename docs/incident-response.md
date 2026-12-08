# Incident response, escalation and customer notices

Contact names and private numbers belong in the access-controlled incident roster. Before a release, provide five _named individuals_ covering platform on-call, security, incident commander, treasury, and communications. Validate backup coverage and an actual phone/pager drill; don't commit real personal contacts.

| Scenario                               | Severity | Immediate containment                                                                                                                  | Recovery gate                                                                           |
| -------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| RPC or indexer unavailable             | SEV-2    | Pause affected transactions, disable retries of ambiguous signed envelopes, preserve hashes and indexer cursor                         | Alternate RPC verified on correct network, indexer caught up, treasury state reconciled |
| PostgreSQL outage                      | SEV-2    | Stop transaction preparation, preserve logs, open incident bridge, do not bypass tenant checks                                         | Readiness healthy, restore rehearsed, audit checksums intact                            |
| Suspected breach or leaked credentials | SEV-1    | Revoke wallet sessions/tokens, quarantine compromised services, rotate credentials, preserve immutable evidence, notify security/legal | Forensic signoff, tested recovery, legal notification assessment                        |
| Suspicious payment                     | SEV-1    | Freeze new payment preparation and approval, preserve transaction hash and signer evidence; NEVER resubmit uncertain XDR               | Independent treasury/security verification and chain evidence                           |
| Bad deployment/migration               | SEV-2    | Stop promotion, roll back application to approved artifact, do not destroy migrated data                                               | Restore validation and compatible migrations; new approved release                      |

## Response sequence

1. The first responder pages the incident commander and records start time, affected environment, release SHA and incident identifier.
2. Commander assigns security, platform, treasury and communications owners and uses a private incident channel.
3. Contain first, then collect evidence: redacted logs, immutable audit trail, RPC/ledger IDs, deployment digest, backup identifier and relevant alerts.
4. Communicate a verified scope, user impact and next update time; do not include private transactions, credentials or speculative claims.
5. Recover only with an approved go/no-go decision, Testnet replay where relevant, monitoring and read-only balance reconciliation.
6. After closure, complete a blameless incident review, record accountable follow-up owners and notify affected users according to applicable legal guidance.

## Customer communication templates

**Acknowledgement:** "We are investigating a disruption affecting Stelloc [feature] that began at [UTC time]. We have paused affected operations while we verify transaction and account safety. Next update: [UTC time]."

**Update:** "The incident remains under investigation. [Verified impact]. Transactions should not be resubmitted until we confirm ledger status. Our next update is scheduled for [UTC time]."

**Resolved:** "Service was restored at [UTC time]. We verified [specific evidence]. If your activity is missing, contact support with the reference shown in your wallet. A detailed incident summary will follow."

## Recorded tabletop

Run `npm run incident:tabletop` with the authorized roster in `STELLOC_INCIDENT_OWNERS_JSON`. Store the generated redacted JSON artifact in the private evidence tracker. A human incident commander must review and sign the scenario observations; automated tests alone are not evidence that an actual on-call team responded.
