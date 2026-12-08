import { Injectable, Logger } from '@nestjs/common';
import { metrics } from '../observability/metrics';
import { PoolClient } from 'pg';
import { allocate } from '../allocation/allocate';
import { AllocationStore } from '../allocation/allocation.store';
import { loadConfig } from '../common/config';
import { crashPoint } from '../common/crash-points';
import { DatabaseService } from '../common/database.service';
import { completeByResource } from '../idempotency/idempotency.repository';
import type { IdempotentResult } from '../idempotency/idempotency.service';
import { InventoryService } from '../inventory/inventory.service';
import { ChargeOutcome, PaymentClient, QueryOutcome } from '../payment/payment.client';
import { findLines } from '../reservation/reservation.repository';
import {
  allocateFromHolds,
  appendStep,
  loadOrder,
  loadSaga,
  OrderRow,
  paymentAgeSeconds,
  paymentOf,
  reschedule,
  SagaRow,
  SagaState,
  sellLines,
  setOrderStatus,
  setPaymentStatus,
  setReservationStatus,
  transition,
} from './saga.repository';

export const CHECKOUT_ROUTE = 'POST /api/v1/checkout';

/** Thrown inside a step's transaction when the version or lease check fails; nothing commits. */
class LeaseLost extends Error {}

/** Something after the charge can never succeed (the holds are gone): undo it instead. */
class PermanentFailure extends Error {}

/** continue: run the next step now. stop: the saga waits (for a retry, or another worker). */
type Step = 'continue' | 'stop' | IdempotentResult;

export interface DriveOptions {
  correlationId?: string;
  /**
   * True when a worker claimed the saga, after a crash or for reconciliation. A recovered
   * PAYMENT_PENDING saga asks the provider before anything else (FR-9).
   */
  recovered?: boolean;
}

/**
 * Drives one checkout saga forward. Each step is one short transaction that moves the saga with a
 * version and lease check, changes the order, payment and stock to match, and appends a saga step.
 * The provider is called between transactions, never inside one. Every step is safe to repeat,
 * so whoever resumes the saga after a crash simply runs the step for the state it finds.
 */
@Injectable()
export class SagaRunner {
  private readonly config = loadConfig();
  private readonly logger = new Logger(SagaRunner.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly payment: PaymentClient,
    private readonly inventory: InventoryService,
    private readonly allocation: AllocationStore,
  ) {}

  /**
   * Runs the saga until it reaches a response point or has to wait. Returns the response stored
   * at that point, or null if it stopped without one (lease lost, or waiting for a retry).
   */
  async drive(orderId: string, opts: DriveOptions = {}): Promise<IdempotentResult | null> {
    const correlationId = opts.correlationId ?? 'saga-worker';
    try {
      for (;;) {
        const saga = await loadSaga(this.db.pool, orderId);
        const order = await loadOrder(this.db.pool, orderId);
        if (!saga || !order || saga.leaseOwner !== this.config.replicaId) return null;
        const step = await this.next(saga, order, correlationId, opts.recovered ?? false);
        if (step === 'stop') return null;
        if (step !== 'continue') return step;
      }
    } catch (err) {
      if (err instanceof LeaseLost) {
        this.logger.warn(`saga ${orderId}: lease lost, another worker owns it now`);
        return null;
      }
      throw err;
    }
  }

  private async next(
    saga: SagaRow,
    order: OrderRow,
    correlationId: string,
    recovered: boolean,
  ): Promise<Step> {
    try {
      switch (saga.state) {
        case 'PAYMENT_PENDING':
          return recovered
            ? await this.recoverPending(saga, order, correlationId)
            : await this.pay(saga, order, correlationId);
        case 'PAYMENT_UNKNOWN':
        case 'NEEDS_REVIEW':
          return await this.reconcile(saga, order);
        case 'PAID':
          return await this.allocate(saga, order);
        case 'ALLOCATED':
          return await this.confirm(saga, order);
        case 'COMPENSATING':
          return await this.compensate(saga, order, correlationId);
        default:
          return 'stop';
      }
    } catch (err) {
      if (!(err instanceof PermanentFailure)) throw err;
      this.logger.error(`saga ${saga.orderId}: ${err.message}; compensating`);
      await this.step(saga, 'COMPENSATING', true, (c) =>
        setOrderStatus(c, order.id, 'COMPENSATING'),
      );
      return 'continue';
    }
  }

  /** Charges with no transaction open, then records the outcome. */
  private async pay(saga: SagaRow, order: OrderRow, correlationId: string): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    const outcome = await this.payment.charge(payment.reference, payment.amountMinor);
    metrics.inc('soldonce_payment_outcomes_total', { outcome });
    crashPoint('AFTER_PAYMENT_CALL');
    return this.recordCharge(saga, order, outcome, correlationId);
  }

  /**
   * FR-9: a saga found in PAYMENT_PENDING after a crash asks the provider first. If the provider
   * never saw the reference, charging it now is safe: a reference is charged at most once.
   */
  private async recoverPending(
    saga: SagaRow,
    order: OrderRow,
    correlationId: string,
  ): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    const seen = await this.payment.query(payment.reference);
    if (seen === 'NOT_FOUND') return this.pay(saga, order, correlationId);
    const outcome: ChargeOutcome =
      seen === 'CHARGED' ? 'CHARGED' : seen === 'DECLINED' ? 'DECLINED' : 'UNKNOWN';
    return this.recordCharge(saga, order, outcome, correlationId);
  }

  private async recordCharge(
    saga: SagaRow,
    order: OrderRow,
    outcome: ChargeOutcome,
    correlationId: string,
  ): Promise<Step> {
    if (outcome === 'CHARGED') {
      await this.step(saga, 'PAID', true, async (c) => {
        await setPaymentStatus(c, order.id, 'CHARGED');
        await setOrderStatus(c, order.id, 'PAID');
      });
      crashPoint('AFTER_PAID');
      return 'continue';
    }

    if (outcome === 'DECLINED') {
      const result = this.failure(
        402,
        'PAYMENT_DECLINED',
        'the payment was declined',
        correlationId,
        order.id,
      );
      await this.step(saga, 'PAYMENT_DECLINED', false, async (c) => {
        await setPaymentStatus(c, order.id, 'DECLINED');
        await setOrderStatus(c, order.id, 'PAYMENT_DECLINED');
        await this.releaseHolds(c, order);
        await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
      });
      return result;
    }

    // Unknown: keep the stock held, confirm nothing, and hand it to reconciliation.
    const result: IdempotentResult = {
      status: 202,
      body: { orderId: order.id, status: 'PAYMENT_UNKNOWN' },
      replayed: false,
    };
    await this.step(saga, 'PAYMENT_UNKNOWN', false, async (c) => {
      await setPaymentStatus(c, order.id, 'UNKNOWN');
      await setOrderStatus(c, order.id, 'PAYMENT_UNKNOWN');
      await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
    });
    return result;
  }

  /**
   * FR-7. Never guesses: asks the provider what happened to the reference.
   * Charged: continue. Declined or voided: compensate. Not found: wait out the grace period, then
   * void (a void that finds a late charge continues instead). Unreachable: retry with backoff,
   * and after too many tries mark NEEDS_REVIEW, keeping the stock held and still retrying.
   */
  private async reconcile(saga: SagaRow, order: OrderRow): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    let seen: QueryOutcome = await this.payment.query(payment.reference);
    metrics.inc('soldonce_reconciliation_results_total', { result: seen });

    if (seen === 'NOT_FOUND') {
      const age = await paymentAgeSeconds(this.db.pool, order.id);
      if (age < this.config.reconcileGraceSeconds) {
        return this.retryLater(saga, Math.ceil((this.config.reconcileGraceSeconds - age) * 1000));
      }
      seen = await this.payment.void(payment.reference);
    }

    if (seen === 'CHARGED') {
      await this.step(saga, 'PAID', true, async (c) => {
        await setPaymentStatus(c, order.id, 'CHARGED');
        await setOrderStatus(c, order.id, 'PAID');
      });
      return 'continue';
    }
    if (seen === 'DECLINED' || seen === 'VOIDED' || seen === 'REFUNDED') {
      await this.step(saga, 'COMPENSATING', true, async (c) => {
        await setPaymentStatus(c, order.id, seen);
        await setOrderStatus(c, order.id, 'COMPENSATING');
      });
      return 'continue';
    }

    // Unreachable (or not found and the void could not be sent).
    if (saga.state === 'PAYMENT_UNKNOWN' && saga.attempts >= this.config.reconcileMaxAttempts) {
      this.logger.error(
        `ALERT saga ${order.id}: provider unreachable after ${saga.attempts} tries; NEEDS_REVIEW, stock stays held`,
      );
      await this.step(
        saga,
        'NEEDS_REVIEW',
        false,
        (c) => setOrderStatus(c, order.id, 'NEEDS_REVIEW'),
        this.backoff(saga),
      );
      return 'stop';
    }
    return this.retryLater(saga, this.backoff(saga));
  }

  private async allocate(saga: SagaRow, order: OrderRow): Promise<Step> {
    await this.step(saga, 'ALLOCATED', true, async (c) => {
      const { rows } = await c.query(`SELECT status FROM reservations WHERE id = $1`, [
        order.reservationId,
      ]);
      if (rows[0]?.status !== 'LOCKED')
        throw new PermanentFailure('the reservation is no longer locked');
      // FR-8: search for the best plan, then move the holds to it in this transaction. If that
      // fails, the reservation's holds are already a valid plan, so the order keeps them.
      const input = await this.allocation.snapshot(c, order.id, order.reservationId);
      const plan = allocate(input, {
        budgetMs: this.config.allocationBudgetMs,
        maxCandidates: this.config.allocationMaxCandidates,
      });
      if (plan && (await this.allocation.tryMoveHolds(order.reservationId, plan.lines, c))) {
        await this.allocation.save(c, order.id, plan);
        metrics.observe('soldonce_allocation_duration_ms', plan.durationMs);
        metrics.observe('soldonce_allocation_shipments', plan.shipments);
      } else {
        const why = plan ? 'moving the holds failed' : 'no plan found';
        this.logger.warn(`order ${order.id}: ${why}; keeping the reservation's holds`);
        await allocateFromHolds(
          c,
          order.id,
          order.reservationId,
          `${why}; kept the reservation's holds`,
        );
      }
      await setOrderStatus(c, order.id, 'ALLOCATED');
    });
    crashPoint('AFTER_HOLDS_MOVED');
    return 'continue';
  }

  private async confirm(saga: SagaRow, order: OrderRow): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    const result: IdempotentResult = {
      status: 201,
      body: {
        orderId: order.id,
        reservationId: order.reservationId,
        status: 'CONFIRMED',
        totalMinor: order.totalMinor,
        paymentReference: payment.reference,
      },
      replayed: false,
    };
    await this.step(saga, 'CONFIRMED', false, async (c) => {
      if (!(await setReservationStatus(c, order.reservationId, 'LOCKED', 'CONSUMED'))) {
        throw new PermanentFailure('the reservation is no longer locked');
      }
      await sellLines(c, order.id, order.reservationId);
      await setOrderStatus(c, order.id, 'CONFIRMED');
      await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
      crashPoint('BEFORE_CONFIRM_COMMIT'); // the transaction is open: a kill here rolls it all back
    });
    return result;
  }

  /**
   * Undoes what was done: refund a charge, or make sure an uncharged reference can never be
   * charged, then release the stock and fail the order. Each part is idempotent, so a crash in
   * the middle is resumed by simply running this again.
   */
  private async compensate(saga: SagaRow, order: OrderRow, correlationId: string): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    let finalStatus = payment.status;
    if (payment.status === 'CHARGED') {
      const r = await this.payment.refund(payment.reference);
      if (r === 'UNREACHABLE') return this.retryLater(saga, this.backoff(saga));
      finalStatus = 'REFUNDED';
    } else if (payment.status === 'PENDING' || payment.status === 'UNKNOWN') {
      const v = await this.payment.void(payment.reference);
      if (v === 'UNREACHABLE') return this.retryLater(saga, this.backoff(saga));
      if (v === 'CHARGED') {
        const r = await this.payment.refund(payment.reference);
        if (r === 'UNREACHABLE') return this.retryLater(saga, this.backoff(saga));
        finalStatus = 'REFUNDED';
      } else {
        finalStatus = v;
      }
    }
    crashPoint('DURING_COMPENSATION');

    const result = this.failure(
      409,
      'CHECKOUT_FAILED',
      'the checkout was undone',
      correlationId,
      order.id,
    );
    await this.step(saga, 'FAILED', false, async (c) => {
      await setPaymentStatus(c, order.id, finalStatus);
      await setOrderStatus(c, order.id, 'FAILED');
      await this.releaseHolds(c, order);
      await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
    });
    return result;
  }

  /** LOCKED -> RELEASED and the stock back, only if it is still locked (so only once). */
  private async releaseHolds(c: PoolClient, order: OrderRow): Promise<void> {
    if (!(await setReservationStatus(c, order.reservationId, 'LOCKED', 'RELEASED'))) return;
    const lines = await findLines(c, order.reservationId);
    await this.inventory.releaseAll(
      c,
      lines.map((l) => ({ ...l, referenceId: order.reservationId })),
    );
  }

  private async retryLater(saga: SagaRow, delayMs: number): Promise<Step> {
    const ok = await reschedule(this.db.pool, {
      orderId: saga.orderId,
      version: saga.version,
      owner: this.config.replicaId,
      delayMs,
    });
    if (!ok) throw new LeaseLost();
    return 'stop';
  }

  private backoff(saga: SagaRow): number {
    const exp = this.config.reconcileBaseDelayMs * 2 ** Math.max(0, saga.attempts - 1);
    return Math.min(exp, this.config.reconcileMaxDelayMs);
  }

  private failure(
    status: number,
    code: string,
    message: string,
    correlationId: string,
    orderId: string,
  ): IdempotentResult {
    return { status, body: { error: { code, message, correlationId, orderId } }, replayed: false };
  }

  /** One saga transition and its effects, in one transaction. */
  private async step(
    saga: SagaRow,
    to: SagaState,
    keepLease: boolean,
    effects: (c: PoolClient) => Promise<void>,
    delayMs = 0,
  ): Promise<void> {
    await this.db.transaction(async (c) => {
      const moved = await transition(c, {
        orderId: saga.orderId,
        version: saga.version,
        owner: this.config.replicaId,
        to,
        keepLease,
        delayMs,
      });
      if (!moved) throw new LeaseLost();
      await appendStep(c, saga.orderId, saga.state, to, this.config.replicaId);
      await effects(c);
    });
  }
}
