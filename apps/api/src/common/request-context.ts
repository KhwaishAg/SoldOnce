import { AsyncLocalStorage } from 'node:async_hooks';

/** What every log line of one request (or one saga run) carries: NFR-9. */
export interface RequestContext {
  correlationId: string;
  orderId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** Called once the order exists, so later log lines of the same request name it. */
export function setOrderId(orderId: string): void {
  const ctx = storage.getStore();
  if (ctx) ctx.orderId = orderId;
}
