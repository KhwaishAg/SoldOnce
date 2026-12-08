import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { completeByResource } from '../idempotency/idempotency.repository';
import type { IdempotentResult } from '../idempotency/idempotency.service';
import { InventoryService } from '../inventory/inventory.service';
import { PaymentClient } from '../payment/payment.client';
import { findLines } from '../reservation/reservation.repository';
import {
  allocateFromHolds,
  appendStep,
  loadOrder,
  loadSaga,
  OrderRow,
  paymentOf,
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

type Step = 'continue' | IdempotentResult;

/**
 * Drives one checkout saga forward. Each step is one short transaction that moves the saga with a
 * version and lease check, changes the order, payment and stock to match, and appends a saga step.
 * The provider is called between transactions, never inside one.
 */
@Injectable()
export class SagaRunner {
  private readonly config = loadConfig();
  private readonly logger = new Logger(SagaRunner.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly payment: PaymentClient,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * Runs the saga until it reaches a response point. Returns the stored response, or null if the
   * saga stopped without one (lease lost, or waiting for reconciliation).
   */
  async drive(orderId: string, correlationId = 'saga'): Promise<IdempotentResult | null> {
    try {
      for (;;) {
        const saga = await loadSaga(this.db.pool, orderId);
        const order = await loadOrder(this.db.pool, orderId);
        if (!saga || !order || saga.leaseOwner !== this.config.replicaId) return null;
        let step: Step;
        if (saga.state === 'PAYMENT_PENDING') step = await this.pay(saga, order, correlationId);
        else if (saga.state === 'PAID') step = await this.allocate(saga, order);
        else if (saga.state === 'ALLOCATED') step = await this.confirm(saga, order);
        else return null;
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

  /** Charges with no transaction open, then records the outcome. */
  private async pay(saga: SagaRow, order: OrderRow, correlationId: string): Promise<Step> {
    const payment = await paymentOf(this.db.pool, order.id);
    const outcome = await this.payment.charge(payment.reference, payment.amountMinor);

    if (outcome === 'CHARGED') {
      await this.step(saga, 'PAID', true, async (c) => {
        await setPaymentStatus(c, order.id, 'CHARGED');
        await setOrderStatus(c, order.id, 'PAID');
      });
      return 'continue';
    }

    if (outcome === 'DECLINED') {
      const result: IdempotentResult = {
        status: 402,
        body: {
          error: {
            code: 'PAYMENT_DECLINED',
            message: 'the payment was declined',
            correlationId,
            orderId: order.id,
          },
        },
        replayed: false,
      };
      await this.step(saga, 'PAYMENT_DECLINED', false, async (c) => {
        await setPaymentStatus(c, order.id, 'DECLINED');
        await setOrderStatus(c, order.id, 'PAYMENT_DECLINED');
        await setReservationStatus(c, order.reservationId, 'LOCKED', 'RELEASED');
        const lines = await findLines(c, order.reservationId);
        await this.inventory.releaseAll(
          c,
          lines.map((l) => ({ ...l, referenceId: order.reservationId })),
        );
        await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
      });
      return result;
    }

    // Unknown: keep the stock held, confirm nothing, and leave it for reconciliation.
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

  private async allocate(saga: SagaRow, order: OrderRow): Promise<Step> {
    await this.step(saga, 'ALLOCATED', true, async (c) => {
      await allocateFromHolds(c, order.id, order.reservationId);
      await setOrderStatus(c, order.id, 'ALLOCATED');
    });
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
      await sellLines(c, order.id, order.reservationId);
      await setReservationStatus(c, order.reservationId, 'LOCKED', 'CONSUMED');
      await setOrderStatus(c, order.id, 'CONFIRMED');
      await completeByResource(c, CHECKOUT_ROUTE, order.id, result.status, result.body);
    });
    return result;
  }

  /** One saga transition and its effects, in one transaction. */
  private async step(
    saga: SagaRow,
    to: SagaState,
    keepLease: boolean,
    effects: (c: PoolClient) => Promise<void>,
  ): Promise<void> {
    await this.db.transaction(async (c) => {
      const moved = await transition(c, {
        orderId: saga.orderId,
        version: saga.version,
        owner: this.config.replicaId,
        to,
        keepLease,
      });
      if (!moved) throw new LeaseLost();
      await effects(c);
      await appendStep(c, saga.orderId, saga.state, to, this.config.replicaId);
    });
  }
}
