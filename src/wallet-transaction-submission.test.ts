import assert from "node:assert/strict";
import test from "node:test";

import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import type { AppConfig } from "./config.js";
import {
  InMemoryWalletTransactionSubmissionStore,
  WalletTransactionSubmissionError,
  WalletTransactionSubmissionService,
} from "./wallet-transaction-submission.js";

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

function signedXdr() {
  const keypair = Keypair.random();
  const transaction = new TransactionBuilder(
    new Account(keypair.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: config.STELLAR_NETWORK_PASSPHRASE,
    },
  )
    .addOperation(Operation.manageData({ name: "stelloc-test", value: "1" }))
    .setTimeout(300)
    .build();
  transaction.sign(keypair);
  return transaction.toXDR();
}

test("relays a signed wallet XDR once and reports pending confirmation", async () => {
  let submitted = 0;
  const service = new WalletTransactionSubmissionService(
    config,
    new InMemoryWalletTransactionSubmissionStore(),
    {
      sendTransaction: async () => {
        submitted += 1;
        return {
          status: "PENDING",
          hash: "a".repeat(64),
          latestLedger: 10,
          latestLedgerCloseTime: 0,
        };
      },
      getTransaction: async () => ({
        status: "NOT_FOUND",
        txHash: "a".repeat(64),
        latestLedger: 10,
        latestLedgerCloseTime: 0,
        oldestLedger: 1,
        oldestLedgerCloseTime: 0,
      }),
    } as never,
  );
  const idempotencyKey = "24d18cc7-0c67-4e6c-a3d3-2ec06f326b9a";
  const transactionXdr = signedXdr();

  const first = await service.submit(transactionXdr, idempotencyKey);
  const second = await service.submit(transactionXdr, idempotencyKey);

  assert.equal(first.confirmationState, "pending");
  assert.equal(second.transactionHash, first.transactionHash);
  assert.equal(submitted, 1);
});

test("rejects an unsigned envelope before RPC submission", async () => {
  const keypair = Keypair.random();
  const unsigned = new TransactionBuilder(
    new Account(keypair.publicKey(), "1"),
    {
      fee: BASE_FEE,
      networkPassphrase: config.STELLAR_NETWORK_PASSPHRASE,
    },
  )
    .addOperation(Operation.manageData({ name: "stelloc-test", value: "1" }))
    .setTimeout(300)
    .build()
    .toXDR();
  const service = new WalletTransactionSubmissionService(
    config,
    new InMemoryWalletTransactionSubmissionStore(),
    {} as never,
  );

  await assert.rejects(
    service.submit(unsigned, "788b957c-6a72-4bb0-8a9f-e17c68823f87"),
    (error: unknown) => {
      assert.ok(error instanceof WalletTransactionSubmissionError);
      assert.equal(error.code, "UNSIGNED_TRANSACTION");
      return true;
    },
  );
});

test("refreshes a stored transaction to confirmed when RPC reports success", async () => {
  const store = new InMemoryWalletTransactionSubmissionStore();
  await store.save({
    idempotencyKey: "85ccd8c5-4d50-413f-9e6b-c768ee58fdf1",
    transactionHash: "b".repeat(64),
    submissionStatus: "PENDING",
    confirmationState: "pending",
  });
  const service = new WalletTransactionSubmissionService(config, store, {
    getTransaction: async () => ({ status: "SUCCESS" }),
  } as never);

  const result = await service.status("b".repeat(64));

  assert.equal(result.confirmationState, "success");
});

test("records ambiguous RPC failures without rebroadcasting the signed envelope", async () => {
  let sent = 0;
  const store = new InMemoryWalletTransactionSubmissionStore();
  const service = new WalletTransactionSubmissionService(config, store, {
    sendTransaction: async () => {
      sent++;
      throw new Error("RPC response lost");
    },
  } as never);
  const xdr = signedXdr();
  const idempotencyKey = "898501dc-6416-4929-8fc5-d51357f16d34";
  const first = await service.submit(xdr, idempotencyKey);
  const second = await service.submit(xdr, idempotencyKey);
  assert.equal(sent, 1);
  assert.equal(first.submissionStatus, "UNKNOWN_RPC_RESULT");
  assert.equal(first.confirmationState, "pending");
  assert.equal(second.transactionHash, first.transactionHash);
});
