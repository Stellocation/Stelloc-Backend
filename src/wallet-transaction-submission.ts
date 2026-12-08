import { Keypair, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import type { Pool } from "pg";

import type { AppConfig } from "./config.js";

export type ConfirmationState = "pending" | "success" | "failed";

export interface SubmittedWalletTransaction {
  organizationId?: string;
  idempotencyKey: string;
  transactionHash: string;
  submissionStatus: string;
  confirmationState: ConfirmationState;
}

export interface WalletTransactionSubmissionStore {
  get(
    idempotencyKey: string,
    organizationId?: string,
  ): Promise<SubmittedWalletTransaction | undefined>;
  getByHash(
    transactionHash: string,
    organizationId?: string,
  ): Promise<SubmittedWalletTransaction | undefined>;
  save(record: SubmittedWalletTransaction): Promise<void>;
  updateConfirmation(
    transactionHash: string,
    confirmationState: ConfirmationState,
    organizationId?: string,
  ): Promise<void>;
}

export class InMemoryWalletTransactionSubmissionStore implements WalletTransactionSubmissionStore {
  private readonly records = new Map<string, SubmittedWalletTransaction>();

  public async get(idempotencyKey: string, organizationId?: string) {
    const record = this.records.get(idempotencyKey);
    return record &&
      (!organizationId || record.organizationId === organizationId)
      ? record
      : undefined;
  }

  public async getByHash(transactionHash: string, organizationId?: string) {
    return [...this.records.values()].find(
      (record) =>
        record.transactionHash === transactionHash &&
        (!organizationId || record.organizationId === organizationId),
    );
  }

  public async save(record: SubmittedWalletTransaction) {
    this.records.set(record.idempotencyKey, record);
  }

  public async updateConfirmation(
    transactionHash: string,
    confirmationState: ConfirmationState,
    organizationId?: string,
  ) {
    const record = await this.getByHash(transactionHash, organizationId);
    if (record) record.confirmationState = confirmationState;
  }
}

export class PostgresWalletTransactionSubmissionStore implements WalletTransactionSubmissionStore {
  public constructor(private readonly pool: Pool) {}

  public async get(idempotencyKey: string, organizationId?: string) {
    const result = await this.pool.query<SubmittedWalletTransaction>(
      `SELECT organization_id AS "organizationId", idempotency_key AS "idempotencyKey",
        transaction_hash AS "transactionHash", submission_status AS "submissionStatus",
        confirmation_state AS "confirmationState"
       FROM wallet_transaction_submissions
       WHERE idempotency_key = $1${organizationId ? " AND organization_id = $2" : ""}`,
      organizationId ? [idempotencyKey, organizationId] : [idempotencyKey],
    );
    return result.rows[0];
  }

  public async getByHash(transactionHash: string, organizationId?: string) {
    const result = await this.pool.query<SubmittedWalletTransaction>(
      `SELECT organization_id AS "organizationId", idempotency_key AS "idempotencyKey",
        transaction_hash AS "transactionHash", submission_status AS "submissionStatus",
        confirmation_state AS "confirmationState"
       FROM wallet_transaction_submissions
       WHERE transaction_hash = $1${organizationId ? " AND organization_id = $2" : ""}`,
      organizationId ? [transactionHash, organizationId] : [transactionHash],
    );
    return result.rows[0];
  }

  public async save(record: SubmittedWalletTransaction) {
    await this.pool.query(
      `INSERT INTO wallet_transaction_submissions
        (idempotency_key, transaction_hash, submission_status, confirmation_state, organization_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [
        record.idempotencyKey,
        record.transactionHash,
        record.submissionStatus,
        record.confirmationState,
        record.organizationId ?? null,
      ],
    );
  }

  public async updateConfirmation(
    transactionHash: string,
    confirmationState: ConfirmationState,
    organizationId?: string,
  ) {
    await this.pool.query(
      `UPDATE wallet_transaction_submissions SET confirmation_state = $2
       WHERE transaction_hash = $1${organizationId ? " AND organization_id = $3" : ""}`,
      organizationId
        ? [transactionHash, confirmationState, organizationId]
        : [transactionHash, confirmationState],
    );
  }
}

interface SorobanSubmissionClient {
  sendTransaction(
    transaction: Parameters<rpc.Server["sendTransaction"]>[0],
  ): ReturnType<rpc.Server["sendTransaction"]>;
  getTransaction(hash: string): ReturnType<rpc.Server["getTransaction"]>;
}

export class WalletTransactionSubmissionError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 422,
  ) {
    super(message);
    this.name = "WalletTransactionSubmissionError";
  }
}

export class WalletTransactionSubmissionService {
  public constructor(
    private readonly config: AppConfig,
    private readonly store: WalletTransactionSubmissionStore,
    private readonly soroban: SorobanSubmissionClient = new rpc.Server(
      config.STELLAR_RPC_URL,
    ),
  ) {}

  public async submit(
    signedTransactionXdr: string,
    idempotencyKey: string,
    organizationId?: string,
    signerAddress?: string,
  ): Promise<SubmittedWalletTransaction> {
    let transaction: ReturnType<typeof TransactionBuilder.fromXDR>;
    try {
      transaction = TransactionBuilder.fromXDR(
        signedTransactionXdr,
        this.config.STELLAR_NETWORK_PASSPHRASE,
      );
    } catch {
      throw new WalletTransactionSubmissionError(
        "INVALID_SIGNED_TRANSACTION",
        "signedTransactionXdr must be a valid Stellar transaction envelope",
        400,
      );
    }

    if (signerAddress) {
      let signedByCaller = false;
      try {
        const signer = Keypair.fromPublicKey(signerAddress);
        signedByCaller = transaction.signatures.some((signature) =>
          signer.verify(
            Buffer.from(transaction.hash()),
            Buffer.from(signature.signature.toXDR()),
          ),
        );
      } catch {
        signedByCaller = false;
      }
      if (!signedByCaller)
        throw new WalletTransactionSubmissionError(
          "CALLER_SIGNATURE_REQUIRED",
          "The authenticated wallet must sign the submitted transaction",
          403,
        );
    }

    if (transaction.signatures.length === 0) {
      throw new WalletTransactionSubmissionError(
        "UNSIGNED_TRANSACTION",
        "The transaction must be signed in the connected wallet before submission",
        400,
      );
    }

    const transactionHash = Buffer.from(transaction.hash()).toString("hex");
    const existing = await this.store.get(idempotencyKey, organizationId);
    if (existing) {
      if (existing.transactionHash !== transactionHash) {
        throw new WalletTransactionSubmissionError(
          "IDEMPOTENCY_KEY_REUSED",
          "The idempotency key has already been used for another transaction",
          409,
        );
      }
      return existing;
    }

    let submitted: Awaited<
      ReturnType<SorobanSubmissionClient["sendTransaction"]>
    >;
    try {
      submitted = await this.soroban.sendTransaction(transaction);
    } catch {
      throw new WalletTransactionSubmissionError(
        "STELLAR_RPC_UNAVAILABLE",
        "Stellar RPC could not accept the signed transaction",
        502,
      );
    }

    const confirmationState = await this.confirmationState(transactionHash);
    const record: SubmittedWalletTransaction = {
      ...(organizationId ? { organizationId } : {}),
      idempotencyKey,
      // Derive the returned hash from the exact envelope the wallet signed.
      // RPC returns the same hash, but retaining this local derivation also
      // makes retries independent of a transient RPC response.
      transactionHash,
      submissionStatus: submitted.status,
      confirmationState,
    };
    await this.store.save(record);
    return record;
  }

  public async status(
    transactionHash: string,
    organizationId?: string,
  ): Promise<SubmittedWalletTransaction> {
    const record = await this.store.getByHash(transactionHash, organizationId);
    if (!record) {
      throw new WalletTransactionSubmissionError(
        "TRANSACTION_NOT_FOUND",
        "This transaction is not a Stelloc wallet submission",
        404,
      );
    }
    const confirmationState = await this.confirmationState(transactionHash);
    if (confirmationState !== record.confirmationState) {
      await this.store.updateConfirmation(
        transactionHash,
        confirmationState,
        organizationId,
      );
      record.confirmationState = confirmationState;
    }
    return record;
  }

  private async confirmationState(hash: string): Promise<ConfirmationState> {
    try {
      const status = await this.soroban.getTransaction(hash);
      if (status.status === "SUCCESS") return "success";
      if (status.status === "FAILED") return "failed";
    } catch {
      // The accepted submission is still useful to the caller. A later audit
      // index run will independently record final contract evidence.
    }
    return "pending";
  }
}
