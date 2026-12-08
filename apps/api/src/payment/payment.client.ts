import { Injectable, Logger } from '@nestjs/common';
import { loadConfig } from '../common/config';

/** What a charge call told us. UNKNOWN covers timeouts, network errors and 5xx: the charge may or may not have happened. */
export type ChargeOutcome = 'CHARGED' | 'DECLINED' | 'UNKNOWN';

/** What a query by reference told us. UNREACHABLE means we could not ask. */
export type QueryOutcome =
  'CHARGED' | 'DECLINED' | 'VOIDED' | 'REFUNDED' | 'NOT_FOUND' | 'UNREACHABLE';

/**
 * HTTP client for the payment provider. Every call has a timeout shorter than the saga lease,
 * and is made with no database transaction open.
 */
@Injectable()
export class PaymentClient {
  private readonly config = loadConfig();
  private readonly logger = new Logger(PaymentClient.name);

  async charge(reference: string, amountMinor: number): Promise<ChargeOutcome> {
    const res = await this.call('POST', '/charges', { reference, amountMinor });
    if (res?.status !== 200) return 'UNKNOWN';
    if (res.body.status === 'CHARGED') return 'CHARGED';
    if (res.body.status === 'DECLINED' || res.body.status === 'VOIDED') return 'DECLINED';
    return 'UNKNOWN';
  }

  async query(reference: string): Promise<QueryOutcome> {
    const res = await this.call('GET', `/charges/${encodeURIComponent(reference)}`);
    if (!res) return 'UNREACHABLE';
    if (res.status === 404) return 'NOT_FOUND';
    if (res.status !== 200) return 'UNREACHABLE';
    return res.body.status as QueryOutcome;
  }

  /** Voids an uncharged reference so it can never be charged. Returns the reference's final status. */
  async void(reference: string): Promise<QueryOutcome> {
    const res = await this.call('POST', `/charges/${encodeURIComponent(reference)}/void`);
    if (res?.status !== 200) return 'UNREACHABLE';
    return res.body.status as QueryOutcome;
  }

  /** Refunds a charged reference. Idempotent at the provider. */
  async refund(reference: string): Promise<QueryOutcome> {
    const res = await this.call('POST', `/charges/${encodeURIComponent(reference)}/refund`);
    if (!res) return 'UNREACHABLE';
    if (res.status === 404) return 'NOT_FOUND';
    if (res.status !== 200) return 'UNREACHABLE';
    return res.body.status as QueryOutcome;
  }

  private async call(
    method: string,
    path: string,
    body?: object,
  ): Promise<{ status: number; body: Record<string, unknown> } | null> {
    try {
      const res = await fetch(`${this.config.paymentUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.config.paymentTimeoutMs),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : {} };
    } catch (err) {
      this.logger.warn(
        `payment ${method} ${path} failed: ${(err as Error).name}: ${(err as Error).message}`,
      );
      return null;
    }
  }
}
