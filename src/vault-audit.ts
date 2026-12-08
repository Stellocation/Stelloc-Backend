import { rpc, scValToNative } from "@stellar/stellar-sdk";
import type { Pool } from "pg";

import type { AppConfig } from "./config.js";

const supportedEventTypes = new Set([
  "AllocationCreated",
  "FundsDeposited",
  "PaymentRequested",
  "PaymentApproved",
  "PaymentExecuted",
]);

export interface VaultAuditRecord {
  eventId: string;
  vaultContractId: string;
  transactionHash: string;
  ledger: number;
  ledgerClosedAt: string;
  eventType: string;
  allocationId?: string;
  paymentId?: string;
  payload: unknown;
}

export interface VaultAuditStore {
  getCursor(contractId: string): Promise<string | undefined>;
  savePage(
    contractId: string,
    cursor: string,
    records: VaultAuditRecord[],
  ): Promise<void>;
  listAllocation(
    contractId: string,
    allocationId: string,
    organizationId?: string,
  ): Promise<VaultAuditRecord[]>;
  listPayment(
    contractId: string,
    paymentId: string,
    organizationId?: string,
  ): Promise<VaultAuditRecord[]>;
}

export class InMemoryVaultAuditStore implements VaultAuditStore {
  private readonly cursors = new Map<string, string>();
  private readonly records = new Map<string, VaultAuditRecord>();

  public async getCursor(contractId: string): Promise<string | undefined> {
    return this.cursors.get(contractId);
  }

  public async savePage(
    contractId: string,
    cursor: string,
    records: VaultAuditRecord[],
  ): Promise<void> {
    for (const record of records) this.records.set(record.eventId, record);
    this.cursors.set(contractId, cursor);
  }

  public async listAllocation(contractId: string, allocationId: string) {
    return this.list(contractId, "allocationId", allocationId);
  }

  public async listPayment(contractId: string, paymentId: string) {
    return this.list(contractId, "paymentId", paymentId);
  }

  private list(
    contractId: string,
    idField: "allocationId" | "paymentId",
    id: string,
  ): VaultAuditRecord[] {
    return [...this.records.values()]
      .filter(
        (record) =>
          record.vaultContractId === contractId && record[idField] === id,
      )
      .sort(
        (left, right) =>
          left.ledger - right.ledger ||
          left.eventId.localeCompare(right.eventId),
      );
  }
}

export class PostgresVaultAuditStore implements VaultAuditStore {
  public constructor(private readonly pool: Pool) {}

  public async getCursor(contractId: string): Promise<string | undefined> {
    const result = await this.pool.query<{ rpc_cursor: string }>(
      "SELECT rpc_cursor FROM vault_event_cursors WHERE vault_contract_id = $1",
      [contractId],
    );
    return result.rows[0]?.rpc_cursor;
  }

  public async savePage(
    contractId: string,
    cursor: string,
    records: VaultAuditRecord[],
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const record of records) {
        await client.query(
          `INSERT INTO vault_audit_events (
            event_id, vault_contract_id, transaction_hash, ledger_sequence,
            event_type, allocation_id, payment_id, payload, ledger_closed_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
          ON CONFLICT (event_id) DO NOTHING`,
          [
            record.eventId,
            record.vaultContractId,
            record.transactionHash,
            record.ledger,
            record.eventType,
            record.allocationId ?? null,
            record.paymentId ?? null,
            JSON.stringify(record.payload),
            record.ledgerClosedAt,
          ],
        );
      }
      await client.query(
        `INSERT INTO vault_event_cursors (vault_contract_id, rpc_cursor)
         VALUES ($1, $2)
         ON CONFLICT (vault_contract_id)
         DO UPDATE SET rpc_cursor = EXCLUDED.rpc_cursor, updated_at = NOW()`,
        [contractId, cursor],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  public async listAllocation(
    contractId: string,
    allocationId: string,
    organizationId?: string,
  ) {
    return this.list(contractId, "allocation_id", allocationId, organizationId);
  }

  public async listPayment(
    contractId: string,
    paymentId: string,
    organizationId?: string,
  ) {
    return this.list(contractId, "payment_id", paymentId, organizationId);
  }

  private async list(
    contractId: string,
    idColumn: "allocation_id" | "payment_id",
    id: string,
    organizationId?: string,
  ): Promise<VaultAuditRecord[]> {
    const result = await this.pool.query<VaultAuditRecord>(
      `SELECT event_id AS "eventId", vault_contract_id AS "vaultContractId",
        transaction_hash AS "transactionHash", ledger_sequence::text AS ledger,
        ledger_closed_at AS "ledgerClosedAt", event_type AS "eventType",
        allocation_id::text AS "allocationId", payment_id::text AS "paymentId", payload
       FROM vault_audit_events
       WHERE vault_contract_id = $1 AND ${idColumn} = $2
         ${organizationId ? "AND EXISTS (SELECT 1 FROM organization_vaults WHERE organization_id = $3 AND vault_contract_id = $1)" : ""}
       ORDER BY ledger_sequence, event_id`,
      organizationId ? [contractId, id, organizationId] : [contractId, id],
    );
    return result.rows.map((record) => ({
      ...record,
      ledger: Number(record.ledger),
    }));
  }
}

interface IndexedRpcEvent {
  id: string;
  contractId?: string;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
  topics: unknown[];
  value: unknown;
}

export interface VaultEventSource {
  getEvents(request: { cursor?: string; startLedger?: number }): Promise<{
    cursor: string;
    events: IndexedRpcEvent[];
  }>;
}

class StellarVaultEventSource implements VaultEventSource {
  private readonly server: rpc.Server;

  public constructor(private readonly config: AppConfig) {
    this.server = new rpc.Server(config.STELLAR_RPC_URL);
  }

  public async getEvents(request: { cursor?: string; startLedger?: number }) {
    const response = request.cursor
      ? await this.server.getEvents({
          cursor: request.cursor,
          filters: [
            {
              type: "contract",
              contractIds: [this.config.STELLOC_VAULT_CONTRACT_ID],
            },
          ],
          limit: 100,
        })
      : await this.server.getEvents({
          startLedger:
            request.startLedger ?? this.config.STELLOC_EVENT_START_LEDGER,
          filters: [
            {
              type: "contract",
              contractIds: [this.config.STELLOC_VAULT_CONTRACT_ID],
            },
          ],
          limit: 100,
        });
    return {
      cursor: response.cursor,
      events: response.events.map((event) => ({
        id: event.id,
        contractId: event.contractId?.contractId(),
        ledger: event.ledger,
        ledgerClosedAt: event.ledgerClosedAt,
        txHash: event.txHash,
        topics: event.topic.map((topic) => scValToNative(topic)),
        value: scValToNative(event.value),
      })),
    };
  }
}

export class VaultAuditIndexer {
  private readonly source: VaultEventSource;

  public constructor(
    private readonly config: AppConfig,
    private readonly store: VaultAuditStore,
    source?: VaultEventSource,
  ) {
    this.source = source ?? new StellarVaultEventSource(config);
  }

  public async sync(): Promise<{ indexed: number; cursor: string }> {
    const cursor = await this.store.getCursor(
      this.config.STELLOC_VAULT_CONTRACT_ID,
    );
    const page = await this.source.getEvents(
      cursor
        ? { cursor }
        : { startLedger: this.config.STELLOC_EVENT_START_LEDGER },
    );
    const records = page.events
      .filter(
        (event) => event.contractId === this.config.STELLOC_VAULT_CONTRACT_ID,
      )
      .map((event) =>
        toAuditRecord(event, this.config.STELLOC_VAULT_CONTRACT_ID),
      )
      .filter((record): record is VaultAuditRecord => record !== undefined);

    await this.store.savePage(
      this.config.STELLOC_VAULT_CONTRACT_ID,
      page.cursor,
      records,
    );
    return { indexed: records.length, cursor: page.cursor };
  }
}

function toAuditRecord(
  event: IndexedRpcEvent,
  vaultContractId: string,
): VaultAuditRecord | undefined {
  const eventType = String(event.topics[0] ?? "");
  if (!supportedEventTypes.has(eventType)) return undefined;

  const paymentEvent = eventType.startsWith("Payment");
  const paymentId = paymentEvent ? stringId(event.topics[1]) : undefined;
  const allocationId =
    eventType === "PaymentRequested"
      ? stringId(event.topics[2])
      : eventType === "AllocationCreated" || eventType === "FundsDeposited"
        ? stringId(event.topics[1])
        : undefined;

  return {
    eventId: event.id,
    vaultContractId,
    transactionHash: event.txHash,
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    eventType,
    allocationId,
    paymentId,
    payload: jsonSafe(event.value),
  };
}

function stringId(value: unknown): string | undefined {
  return typeof value === "bigint" ||
    typeof value === "number" ||
    typeof value === "string"
    ? String(value)
    : undefined;
}

function jsonSafe(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, item: unknown) =>
      typeof item === "bigint" ? item.toString() : item,
    ),
  );
}
