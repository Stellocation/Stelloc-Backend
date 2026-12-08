#!/usr/bin/env bash
set -euo pipefail

: "${SOURCE_DATABASE_URL:?source database required}"
: "${RESTORE_DATABASE_URL:?restore database required}"
: "${BACKUP_FILE:?encrypted backup path required}"
: "${EVIDENCE_FILE:?evidence file path required}"

temporary_file="$(mktemp)"
trap 'rm -f "$temporary_file"' EXIT

migration_source="$(psql "$SOURCE_DATABASE_URL" --no-psqlrc -Atqc 'SELECT count(*) FROM schema_migrations')"
migration_restored="$(psql "$RESTORE_DATABASE_URL" --no-psqlrc -Atqc 'SELECT count(*) FROM schema_migrations')"
test "$migration_source" -gt 0
test "$migration_source" = "$migration_restored"

tables="$(psql "$SOURCE_DATABASE_URL" --no-psqlrc -Atqc "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")"
test -n "$tables"
while IFS= read -r table; do
  [[ "$table" =~ ^[a-zA-Z0-9_]+$ ]] || { echo "Invalid table identifier" >&2; exit 1; }
  source_rows="$(psql "$SOURCE_DATABASE_URL" --no-psqlrc -Atqc "SELECT count(*) FROM public.\"$table\"")"
  restored_rows="$(psql "$RESTORE_DATABASE_URL" --no-psqlrc -Atqc "SELECT count(*) FROM public.\"$table\"")"
  test "$source_rows" = "$restored_rows" || { echo "Restore row count mismatch for $table" >&2; exit 1; }
  printf '%s|%s|%s\n' "$table" "$source_rows" "$restored_rows" >> "$temporary_file"
done <<< "$tables"

fixture_rows="$(psql "$RESTORE_DATABASE_URL" --no-psqlrc -Atqc "SELECT count(*) FROM organizations WHERE name='CI Restore Fixture'")"
test "$fixture_rows" -eq 1
test -f "$BACKUP_FILE.manifest.json"
duration="$(( ${RESTORE_ENDED_EPOCH:-0} - ${RESTORE_STARTED_EPOCH:-0} ))"
test "$duration" -ge 0
python3 - "$temporary_file" "$EVIDENCE_FILE" "$migration_source" "$migration_restored" "$duration" "$BACKUP_FILE.manifest.json" <<'PY'
import json
import sys
from datetime import datetime, timezone

counts, output, source, restored, duration, manifest_path = sys.argv[1:]
with open(counts, encoding="utf-8") as file:
    tables = []
    for line in file:
        name, before, after = line.rstrip("\n").split("|")
        tables.append({"table": name, "sourceRows": int(before), "restoredRows": int(after)})
with open(manifest_path, encoding="utf-8") as file:
    manifest = json.load(file)
evidence = {
    "rehearsedAt": datetime.now(timezone.utc).isoformat(),
    "scope": "synthetic CI fixture in ephemeral PostgreSQL; not production disaster recovery",
    "backupSha256": manifest["sha256"],
    "encryption": manifest["encryption"],
    "sourceMigrations": int(source),
    "restoredMigrations": int(restored),
    "restoreDurationSeconds": int(duration),
    "fixtureDataLossRows": 0,
    "tables": tables,
    "result": "PASS",
}
with open(output, "w", encoding="utf-8") as file:
    json.dump(evidence, file, indent=2)
    file.write("\n")
print("Synthetic encrypted backup restore verified; redacted evidence saved.")
PY
