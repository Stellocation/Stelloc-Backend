import assert from "node:assert/strict";
import test from "node:test";

import { AccessControl, AccessControlError } from "./access-control.js";
import type { AppConfig } from "./config.js";

const identity = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  memberId: "22222222-2222-4222-8222-222222222222",
};
const config: AppConfig = {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: 3000,
  LOG_LEVEL: "fatal",
  STELLOC_NETWORK_MODE: "testnet",
  STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLOC_VAULT_CONTRACT_ID:
    "CDCBXLMB3SEFBLAOVKCFTLXV53A2MAUDD2WQ2SHLLN5WMAY4ARRPBPRF",
  STELLOC_EVENT_START_LEDGER: 1,
};

test("supports overlapping access token versions then revokes the old one", async () => {
  const old = { token: "dummy-old-token", ...identity };
  const next = { token: "dummy-new-token", ...identity };
  const overlapping = new AccessControl({
    ...config,
    STELLOC_ACCESS_TOKENS: JSON.stringify([old, next]),
  });
  assert.deepEqual(
    await overlapping.authenticate(
      "Bearer dummy-old-token",
      identity.organizationId,
    ),
    identity,
  );
  assert.deepEqual(
    await overlapping.authenticate(
      "Bearer dummy-new-token",
      identity.organizationId,
    ),
    identity,
  );
  const rotated = new AccessControl({
    ...config,
    STELLOC_ACCESS_TOKENS: JSON.stringify([next]),
  });
  assert.deepEqual(
    await rotated.authenticate(
      "Bearer dummy-new-token",
      identity.organizationId,
    ),
    identity,
  );
  await assert.rejects(
    () =>
      rotated.authenticate("Bearer dummy-old-token", identity.organizationId),
    (error: unknown) =>
      error instanceof AccessControlError &&
      error.code === "INVALID_ACCESS_TOKEN",
  );
  assert.throws(
    () =>
      new AccessControl({
        ...config,
        STELLOC_ACCESS_TOKENS: JSON.stringify([next, next]),
      }),
  );
});
