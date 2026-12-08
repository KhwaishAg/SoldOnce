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

/** Links an IN_PROGRESS key to the resource it created (the order), so a worker can find it. */
export async function setResource(q: Queryable, k: RecordKey, resourceId: string): Promise<void> {
  await q.query(
    `UPDATE idempotency_records SET resource_id = $4, updated_at = now()
     WHERE client_id = $1 AND route = $2 AND key = $3`,
    [k.clientId, k.route, k.key, resourceId],
  );
}

/**
 * Stores the final response of a long request at its response point, found by the resource it
 * created. Only an IN_PROGRESS record changes, so the first response point to commit wins.
 */
export async function completeByResource(
  q: Queryable,
  route: string,
  resourceId: string,
  code: number,
  body: unknown,
): Promise<void> {
  await q.query(
    `UPDATE idempotency_records
     SET status = 'COMPLETED', response_code = $3, response_body = $4::jsonb, updated_at = now()
     WHERE route = $1 AND resource_id = $2 AND status = 'IN_PROGRESS'`,
    [route, resourceId, code, JSON.stringify(body)],
  );
}

/** The stored response of a long request, found by the resource it created. */
export async function findByResource(
  q: Queryable,
  route: string,
  resourceId: string,
): Promise<{ status: string; responseCode: number | null; responseBody: unknown } | null> {
  const { rows } = await q.query(
    `SELECT status, response_code, response_body FROM idempotency_records
     WHERE route = $1 AND resource_id = $2`,
    [route, resourceId],
  );
  if (rows.length === 0) return null;
  return {
    status: rows[0].status,
    responseCode: rows[0].response_code,
    responseBody: rows[0].response_body,
  };
}
