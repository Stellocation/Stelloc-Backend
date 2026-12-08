import { Keypair, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import type { Pool } from "pg";

import type { AppConfig } from "./config.js";
import { ResilientRpc } from "./resilient-rpc.js";
import type {
  TransactionLifecycleService,
  TransactionStage,
} from "./transaction-lifecycle.js";

export type ConfirmationState = "pending" | "success" | "failed";

export interface SubmittedWalletTransaction {
  organizationId?: string;
  idempotencyKey: string;
  transactionHash: string;
  submissionStatus: string;
  confirmationState: ConfirmationState;
  lifecycleStage?: TransactionStage;
  receiptUrl?: string;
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
  reserve(record: SubmittedWalletTransaction): Promise<boolean>;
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
    this.records.set(record.idempotencyKey, { ...record });
  }
  public async reserve(record: SubmittedWalletTransaction): Promise<boolean> {
    if (
      this.records.has(record.idempotencyKey) ||
      [...this.records.values()].some(
        (item) => item.transactionHash === record.transactionHash,
      )
    )
      return false;
    this.records.set(record.idempotencyKey, { ...record });
    return true;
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
       ON CONFLICT (idempotency_key)
       DO UPDATE SET submission_status = EXCLUDED.submission_status,
                     confirmation_state = EXCLUDED.confirmation_state
       WHERE wallet_transaction_submissions.transaction_hash = EXCLUDED.transaction_hash
         AND wallet_transaction_submissions.organization_id IS NOT DISTINCT FROM EXCLUDED.organization_id`,
      [
        record.idempotencyKey,
        record.transactionHash,
        record.submissionStatus,
        record.confirmationState,
        record.organizationId ?? null,
      ],
    );
  }
  public async reserve(record: SubmittedWalletTransaction): Promise<boolean> {
    const result = await this.pool.query(
      `INSERT INTO wallet_transaction_submissions
         (idempotency_key, transaction_hash, submission_status, confirmation_state, organization_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING RETURNING idempotency_key`,
      [
        record.idempotencyKey,
        record.transactionHash,
        record.submissionStatus,
        record.confirmationState,
        record.organizationId ?? null,
      ],
    );
    return (result.rowCount ?? 0) === 1;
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
    private readonly soroban: SorobanSubmissionClient = new ResilientRpc(
      config.STELLAR_RPC_URL,
      (config.STELLAR_RPC_FALLBACK_URLS ?? "")
        .split(",")
        .map((url) => url.trim())
        .filter(Boolean),
      {
        timeoutMs: config.STELLAR_RPC_TIMEOUT_MS,
        expectedNetworkPassphrase: config.STELLAR_NETWORK_PASSPHRASE,
      },
    ),
    private readonly lifecycle?: TransactionLifecycleService,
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
    const previous = await this.lifecycle?.get(transactionHash);
    if (
      previous?.organizationId &&
      organizationId &&
      previous.organizationId !== organizationId
    )
      throw new WalletTransactionSubmissionError(
        "TENANT_SCOPE_FORBIDDEN",
        "The transaction is not part of this organization",
        403,
      );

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

    // Persist a unique reservation BEFORE any network write. Even if the RPC
    // request times out ambiguously, a retry never broadcasts it again.
    const bounds =
      "timeBounds" in transaction
        ? (transaction.timeBounds as { maxTime?: string } | undefined)
        : undefined;
    const maxTime = Number(bounds?.maxTime);
    const expiresAt =
      Number.isFinite(maxTime) && maxTime > 0
        ? new Date(maxTime * 1000).toISOString()
        : undefined;
    await this.lifecycle?.recordSigned(
      transactionHash,
      expiresAt,
      organizationId,
    );
    const reserved: SubmittedWalletTransaction = {
      organizationId,
      idempotencyKey,
      transactionHash,
      submissionStatus: "UNKNOWN_RPC_RESULT",
      confirmationState: "pending",
      lifecycleStage: "signed",
    };
    const created = await this.store.reserve(reserved);
    if (!created) {
      const sameKey = await this.store.get(idempotencyKey, organizationId);
      if (
        sameKey?.transactionHash &&
        sameKey.transactionHash !== transactionHash
      )
        throw new WalletTransactionSubmissionError(
          "IDEMPOTENCY_KEY_REUSED",
          "The idempotency key belongs to another transaction",
          409,
        );
      const alreadyRecorded =
        sameKey ??
        (await this.store.getByHash(transactionHash, organizationId));
      if (alreadyRecorded) return alreadyRecorded;
      throw new WalletTransactionSubmissionError(
        "TRANSACTION_RESERVATION_FAILED",
        "Submission is reserved by another request; check its status",
        409,
      );
    }

    let submitted: Awaited<
      ReturnType<SorobanSubmissionClient["sendTransaction"]>
    >;
    try {
      submitted = await this.soroban.sendTransaction(transaction);
      if (submitted.status === "ERROR") {
        await this.lifecycle?.advance(transactionHash, "failed");
        const rejected: SubmittedWalletTransaction = {
          ...reserved,
          submissionStatus: "ERROR",
          confirmationState: "failed",
          lifecycleStage: "failed",
        };
        await this.store.save(rejected);
        return rejected;
      }
    } catch {
      // Submission outcome is unknown: do not automatically replay the envelope.
      await this.lifecycle?.advance(transactionHash, "submitted");
      return { ...reserved, lifecycleStage: "submitted" };
    }

    await this.lifecycle?.advance(transactionHash, "submitted");
    const confirmationState = await this.confirmationState(transactionHash);
    const stage =
      confirmationState === "success"
        ? "confirmed"
        : confirmationState === "failed"
          ? "failed"
          : "pending";
    await this.lifecycle?.advance(transactionHash, stage);
    const record: SubmittedWalletTransaction = {
      organizationId,
      idempotencyKey,
      transactionHash,
      submissionStatus: submitted.status,
      confirmationState,
      lifecycleStage: stage,
      receiptUrl:
        confirmationState !== "pending"
          ? this.lifecycle?.receiptUrl(transactionHash)
          : undefined,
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
    const observedConfirmation = await this.confirmationState(transactionHash);
    const confirmationState =
      record.confirmationState !== "pending"
        ? record.confirmationState
        : observedConfirmation;
    if (confirmationState !== record.confirmationState) {
      await this.store.updateConfirmation(
        transactionHash,
        confirmationState,
        organizationId,
      );
      record.confirmationState = confirmationState;
    }
    let stage: TransactionStage =
      confirmationState === "success"
        ? "confirmed"
        : confirmationState === "failed"
          ? "failed"
          : "pending";
    const previous = await this.lifecycle?.get(transactionHash);
    if (
      stage === "pending" &&
      previous?.expiresAt &&
      Date.parse(previous.expiresAt) < Date.now()
    )
      stage = "expired";
    await this.lifecycle?.advance(transactionHash, stage);
    return {
      ...record,
      lifecycleStage: stage,
      receiptUrl:
        stage === "confirmed" || stage === "failed"
          ? this.lifecycle?.receiptUrl(transactionHash)
          : undefined,
    };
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
