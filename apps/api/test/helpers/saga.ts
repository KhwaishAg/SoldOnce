import { Client } from 'pg';

/** Polls the database until the saga reaches one of `states`, or throws after `timeoutMs`. */
export async function waitForSaga(
  client: Client,
  orderId: string,
  states: string[],
  timeoutMs = 20000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = 'none';
  while (Date.now() < deadline) {
    const { rows } = await client.query(`SELECT state FROM sagas WHERE order_id = $1`, [orderId]);
    last = rows[0]?.state ?? 'none';
    if (states.includes(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`saga ${orderId} stayed in ${last}, expected ${states.join(' or ')}`);
}

export async function sagaSteps(client: Client, orderId: string): Promise<string[]> {
  const { rows } = await client.query(
    `SELECT from_state, to_state FROM saga_steps WHERE order_id = $1 AND from_state IS DISTINCT FROM to_state ORDER BY id`,
    [orderId],
  );
  return rows.map((r) => `${r.from_state}>${r.to_state}`);
}

/** The only order in the database (tests that make one order use this after a crash). */
export async function onlyOrderId(client: Client, timeoutMs = 10000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await client.query(`SELECT id FROM orders`);
    if (rows.length === 1) return rows[0].id;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('expected exactly one order');
}
