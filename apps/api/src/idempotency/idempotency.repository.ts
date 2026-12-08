import { Queryable } from '../common/database.service';

export interface IdempotencyRecord {
  requestHash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  responseCode: number | null;
  responseBody: unknown;
  resourceId: string | null;
}

export interface RecordKey {
  clientId: string;
  route: string;
  key: string;
}

/**
 * Claims the key. If another transaction has the same key but has not committed, this waits on
 * the unique index until it commits or rolls back. Returns false if the key already exists.
 */
export async function claimKey(
  q: Queryable,
  k: RecordKey,
  hash: string,
  status: 'IN_PROGRESS' | 'COMPLETED' = 'IN_PROGRESS',
) {
  const res = await q.query(
    `INSERT INTO idempotency_records (client_id, route, key, request_hash, status)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (client_id, route, key) DO NOTHING`,
    [k.clientId, k.route, k.key, hash, status],
  );
  return res.rowCount === 1;
}

export async function findRecord(q: Queryable, k: RecordKey): Promise<IdempotencyRecord | null> {
  const { rows } = await q.query(
    `SELECT request_hash, status, response_code, response_body, resource_id
     FROM idempotency_records WHERE client_id = $1 AND route = $2 AND key = $3`,
    [k.clientId, k.route, k.key],
  );
  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    requestHash: r.request_hash,
    status: r.status,
    responseCode: r.response_code,
    responseBody: r.response_body,
    resourceId: r.resource_id,
  };
}

/** Stores the response under the key, in the same transaction as the effect it describes. */
export async function completeRecord(
  q: Queryable,
  k: RecordKey,
  code: number,
  body: unknown,
  resourceId: string | null,
): Promise<void> {
  await q.query(
    `UPDATE idempotency_records
     SET status = 'COMPLETED', response_code = $4, response_body = $5::jsonb, resource_id = $6, updated_at = now()
     WHERE client_id = $1 AND route = $2 AND key = $3`,
    [k.clientId, k.route, k.key, code, JSON.stringify(body), resourceId],
  );
}
