# Versioned PostgreSQL migrations

Run `npm run migrate` before deploying. Run `npm run test:db` with a disposable
`TEST_DATABASE_URL` to exercise both new installations and upgrades.
Migration 005 adds the `viewer` enum (not safely reversible in PostgreSQL).
Migrations 006/007 have **manual, data-destructive** rollback scripts in
`db/rollback`; review backups and incident impact before execution.

Old wallet submissions have no tenant association. The tenant-scoped API must
not expose such records until independently reconciled with their organization.
