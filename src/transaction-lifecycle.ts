import type { Pool } from "pg";

export type TransactionStage =
  | "prepared"
  | "signed"
  | "submitted"
  | "pending"
  | "confirmed"
  | "failed"
  | "expired";
export interface TransactionLifecycleRecord {
  transactionHash: string;
  organizationId?: string;
  stage: TransactionStage;
  action?: string;
  contractId?: string;
  receiptUrl?: string;
  ledger?: number;
  updatedAt: string;
  expiresAt?: string;
}
const terminal: TransactionStage[] = ["confirmed", "failed", "expired"];
const rank: Record<TransactionStage, number> = {
  prepared: 0,
  signed: 1,
  submitted: 2,
  pending: 3,
  confirmed: 4,
  failed: 4,
  expired: 4,
};

export interface TransactionLifecycleStore {
  insert(record: TransactionLifecycleRecord): Promise<void>;
  transition(
    hash: string,
    stage: TransactionStage,
    receiptUrl?: string,
    ledger?: number,
    expiresAt?: string,
  ): Promise<void>;
  get(hash: string): Promise<TransactionLifecycleRecord | undefined>;
}

export class InMemoryTransactionLifecycleStore implements TransactionLifecycleStore {
  private readonly records = new Map<string, TransactionLifecycleRecord>();
  public async insert(record: TransactionLifecycleRecord) {
    if (!this.records.has(record.transactionHash))
      this.records.set(record.transactionHash, { ...record });
  }
  public async transition(
    hash: string,
    stage: TransactionStage,
    receiptUrl?: string,
    ledger?: number,
    expiresAt?: string,
  ) {
    const existing = this.records.get(hash);
    if (!existing) throw new Error("Untracked transaction lifecycle");
    if (terminal.includes(existing.stage) && existing.stage !== stage) return;
    if (rank[stage] < rank[existing.stage]) return;
    this.records.set(hash, {
      ...existing,
      stage,
      receiptUrl: receiptUrl ?? existing.receiptUrl,
      ledger: ledger ?? existing.ledger,
      expiresAt: expiresAt ?? existing.expiresAt,
      updatedAt: new Date().toISOString(),
    });
  }
  public async get(hash: string) {
    return this.records.get(hash);
  }
}

export class PostgresTransactionLifecycleStore implements TransactionLifecycleStore {
  public constructor(private readonly pool: Pool) {}
  public async insert(record: TransactionLifecycleRecord) {
    await this.pool.query(
      `INSERT INTO transaction_lifecycle
         (transaction_hash, organization_id, stage, stage_rank, action, contract_id, receipt_url, updated_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (transaction_hash) DO NOTHING`,
      [
        record.transactionHash,
        record.organizationId ?? null,
        record.stage,
        rank[record.stage],
        record.action ?? null,
        record.contractId ?? null,
        record.receiptUrl ?? null,
        record.updatedAt,
        record.expiresAt ?? null,
      ],
    );
  }
  public async transition(
    hash: string,
    stage: TransactionStage,
    receiptUrl?: string,
    ledger?: number,
    expiresAt?: string,
  ) {
    await this.pool.query(
      `UPDATE transaction_lifecycle
       SET stage = $2, stage_rank = $3, receipt_url = COALESCE($4, receipt_url),
           confirmed_ledger = COALESCE($5, confirmed_ledger),
           expires_at = COALESCE($6, expires_at), updated_at = NOW()
       WHERE transaction_hash = $1 AND (stage_rank < $3 OR stage = $2) AND (stage NOT IN ('confirmed','failed','expired') OR stage = $2)`,
      [
        hash,
        stage,
        rank[stage],
        receiptUrl ?? null,
        ledger ?? null,
        expiresAt ?? null,
      ],
    );
  }
  public async get(hash: string) {
    const result = await this.pool.query<{
      transactionHash: string;
      organizationId: string | null;
      stage: TransactionStage;
      action: string | null;
      contractId: string | null;
      receiptUrl: string | null;
      ledger: number | null;
      updatedAt: Date;
      expiresAt: Date | null;
    }>(
      `SELECT transaction_hash AS "transactionHash", organization_id AS "organizationId", stage, action, contract_id AS "contractId",
         receipt_url AS "receiptUrl", confirmed_ledger AS ledger, updated_at AS "updatedAt",
         expires_at AS "expiresAt"
       FROM transaction_lifecycle WHERE transaction_hash = $1`,
      [hash],
    );
    const item = result.rows[0];
    if (!item) return undefined;
    return {
      transactionHash: item.transactionHash,
      organizationId: item.organizationId ?? undefined,
      stage: item.stage,
      action: item.action ?? undefined,
      contractId: item.contractId ?? undefined,
      receiptUrl: item.receiptUrl ?? undefined,
      ledger: item.ledger ?? undefined,
      updatedAt: item.updatedAt.toISOString(),
      expiresAt: item.expiresAt?.toISOString(),
    };
  }
}

export class TransactionLifecycleService {
  public constructor(
    private readonly store: TransactionLifecycleStore,
    private readonly network: "testnet" | "mainnet",
  ) {}
  public receiptUrl(hash: string): string {
    const network = this.network === "mainnet" ? "public" : "testnet";
    return (
      "https://stellar.expert/explorer/" +
      network +
      "/tx/" +
      encodeURIComponent(hash)
    );
  }
  public async recordPrepared(
    hash: string,
    action: string,
    contractId: string,
    organizationId?: string,
  ) {
    await this.store.insert({
      transactionHash: hash,
      organizationId,
      stage: "prepared",
      action,
      contractId,
      updatedAt: new Date().toISOString(),
    });
  }
  public async recordSigned(
    hash: string,
    expiresAt?: string,
    organizationId?: string,
  ) {
    const existing = await this.store.get(hash);
    if (
      existing?.organizationId &&
      organizationId &&
      existing.organizationId !== organizationId
    )
      throw new Error("Transaction belongs to a different organization");
    await this.store.insert({
      transactionHash: hash,
      organizationId,
      stage: "signed",
      expiresAt,
      updatedAt: new Date().toISOString(),
    });
    await this.store.transition(
      hash,
      "signed",
      undefined,
      undefined,
      expiresAt,
    );
  }
  public async advance(hash: string, stage: TransactionStage, ledger?: number) {
    await this.store.transition(
      hash,
      stage,
      terminal.includes(stage) ? this.receiptUrl(hash) : undefined,
      ledger,
    );
  }
  public async get(hash: string) {
    return this.store.get(hash);
  }
}
