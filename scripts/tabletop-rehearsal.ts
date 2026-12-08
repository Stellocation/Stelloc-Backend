import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";

const owners = z
  .array(
    z
      .object({
        role: z.enum([
          "platform_on_call",
          "security_lead",
          "incident_commander",
          "treasury_owner",
          "communications_owner",
        ]),
        name: z.string().min(2),
        contactReference: z.string().url(),
      })
      .strict(),
  )
  .length(5);
async function run() {
  if (!process.env.STELLOC_INCIDENT_OWNERS_JSON)
    throw new Error(
      "Named incident roster missing; no tabletop evidence can be claimed",
    );
  const parsed = owners.parse(
    JSON.parse(process.env.STELLOC_INCIDENT_OWNERS_JSON),
  );
  if (new Set(parsed.map((item) => item.role)).size !== 5)
    throw new Error("Five distinct accountable role assignments are required");
  const proof = {
    schemaVersion: 1,
    id: randomUUID(),
    exerciseType: "synthetic_not_live",
    generatedAt: new Date().toISOString(),
    owners: parsed.map(({ role, name }) => ({ role, name })),
    scenarios: [
      {
        type: "rpc_outage",
        containment: "pause_signed_retries",
        expected: "alternate_rpc_verified",
      },
      {
        type: "data_breach",
        containment: "revoke_and_isolate",
        expected: "security_signoff",
      },
      {
        type: "suspicious_payment",
        containment: "freeze_payment_preparation",
        expected: "chain_hash_checked",
      },
      {
        type: "bad_migration",
        containment: "stop_promotion",
        expected: "backup_integrity_verified",
      },
    ],
    humanExerciseVerified: false,
    note: "Synthetic exercise only. Human review and actual contact drill pending.",
  };
  await writeFile(
    process.argv[2] ?? "incident-tabletop-evidence.json",
    JSON.stringify(proof, null, 2),
  );
  console.log(
    "Synthetic tabletop evidence generated; human signoff still required",
  );
}
run().catch(() => {
  console.error("Incident roster invalid or evidence write failed");
  process.exitCode = 1;
});
