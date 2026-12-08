import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import type { AppConfig } from "./config.js";
import { OrganizationRepository } from "./organizations.js";
import { InMemoryWalletAuthStore, WalletAuthService } from "./wallet-auth.js";

const org = "d974eaba-2dfa-4cbb-80b1-3f82d9e3be51";
const otherOrg = "6b2f8adb-c7ce-4860-b509-7dadf2e9c6f1";
const memberId = "8eb63db6-2153-490e-9ebc-58ca924e6cd5";
const config = {
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
} as AppConfig;

test("signed wallet challenge creates an unpredictable session and revokes on logout", async () => {
  const wallet = Keypair.random();
  const repository = new OrganizationRepository();
  repository.addOrganization({ id: org, name: "One" });
  repository.addOrganization({ id: otherOrg, name: "Two" });
  repository.addMember({
    id: memberId,
    organizationId: org,
    stellarAddress: wallet.publicKey(),
    displayName: "Test",
  });
  const authentication = new WalletAuthService(
    config,
    repository,
    new InMemoryWalletAuthStore(),
  );

  await assert.rejects(authentication.challenge(otherOrg, memberId), {
    code: "INVALID_WALLET_IDENTITY",
  });
  const challenge = await authentication.challenge(org, memberId);
  assert.match(challenge.message, /Network: Test SDF Network/);
  const signature = Buffer.from(
    wallet.sign(Buffer.from(challenge.message)),
  ).toString("base64");
  assert.equal(
    await authentication.principal("attacker-supplied-token"),
    undefined,
  );
  const session = await authentication.login(challenge.challengeId, signature);
  assert.ok(session.accessToken.length >= 40);
  assert.notEqual(session.accessToken, challenge.challengeId);
  assert.deepEqual(await authentication.principal(session.accessToken), {
    organizationId: org,
    memberId,
  });
  await assert.rejects(authentication.login(challenge.challengeId, signature), {
    code: "CHALLENGE_EXPIRED_OR_USED",
  });
  await authentication.logout(session.accessToken);
  assert.equal(await authentication.principal(session.accessToken), undefined);
});

test("wrong signatures are rejected and cannot be replayed or fixed to a chosen session", async () => {
  const wallet = Keypair.random();
  const attacker = Keypair.random();
  const repository = new OrganizationRepository();
  repository.addOrganization({ id: org, name: "One" });
  repository.addMember({
    id: memberId,
    organizationId: org,
    stellarAddress: wallet.publicKey(),
    displayName: "Test",
  });
  const authentication = new WalletAuthService(
    config,
    repository,
    new InMemoryWalletAuthStore(),
  );
  const challenge = await authentication.challenge(org, memberId);
  await assert.rejects(
    authentication.login(
      challenge.challengeId,
      Buffer.from(attacker.sign(Buffer.from(challenge.message))).toString(
        "base64",
      ),
    ),
    { code: "INVALID_WALLET_SIGNATURE" },
  );
  await assert.rejects(authentication.login(challenge.challengeId, "bad"), {
    code: "CHALLENGE_EXPIRED_OR_USED",
  });
});
