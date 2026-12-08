import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { IncomingHttpHeaders } from 'node:http';
import { PoolClient } from 'pg';
import { ApiError } from '../common/api-error';
import { loadConfig } from '../common/config';
import { crashPoint } from '../common/crash-points';
import { DatabaseService } from '../common/database.service';
import { Deferred } from '../idempotency/deferred';
import { IdempotencyService, IdempotentResult } from '../idempotency/idempotency.service';
import { ReservationService } from '../reservation/reservation.service';
import { CheckoutInput, parseCheckout } from './checkout.dto';
import {
  appendStep,
  insertOrder,
  insertPayment,
  insertSaga,
  loadOrder,
  lockReservation,
  reservationState,
} from './saga.repository';
import { CHECKOUT_ROUTE, SagaRunner } from './saga.runner';

/**
 * FR-5. Step 1 is one transaction: the idempotency key (IN_PROGRESS), the holds when checkout
 * gets cart lines, HELD -> LOCKED, the order, the payment reference and the saga with its lease.
 * The rest of the saga runs after that commit.
 */
@Injectable()
export class CheckoutService {
  private readonly config = loadConfig();

  constructor(
    private readonly db: DatabaseService,
    private readonly idempotency: IdempotencyService,
    private readonly reservations: ReservationService,
    private readonly runner: SagaRunner,
  ) {}

  async checkout(
    headers: IncomingHttpHeaders,
    body: unknown,
    correlationId: string,
  ): Promise<IdempotentResult> {
    this.idempotency.identify(headers, CHECKOUT_ROUTE); // the key is checked before the body
    const input = parseCheckout(body);
    return this.idempotency.run(
      { headers, route: CHECKOUT_ROUTE, request: body, successStatus: 201, correlationId },
      (client) => this.start(client, input, correlationId),
    );
  }

  private async start(
    client: PoolClient,
    input: CheckoutInput,
    correlationId: string,
  ): Promise<Deferred> {
    const reservationId =
      input.kind === 'cart'
        ? (await this.reservations.createIn(client, input.cart)).reservationId
        : input.reservationId;

    if (!(await lockReservation(client, reservationId))) {
      const state = await reservationState(client, reservationId);
      if (!state)
        throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${reservationId}`);
      if (state.status === 'EXPIRED' || (state.status === 'HELD' && state.expired)) {
        throw ApiError.conflict('RESERVATION_EXPIRED', 'the reservation has expired');
      }
      throw ApiError.conflict(
        'RESERVATION_NOT_HELD',
        `the reservation is ${state.status}, not HELD`,
      );
    }

    const orderId = randomUUID();
    const total = await insertOrder(client, orderId, reservationId);
    await insertPayment(client, `pay_${orderId}`, orderId, total);
    await insertSaga(client, orderId, this.config.replicaId, this.config.sagaLeaseSeconds);
    await appendStep(client, orderId, 'STARTED', 'PAYMENT_PENDING', this.config.replicaId);

    return new Deferred(orderId, async () => {
      crashPoint('AFTER_SAGA_CREATED');
      const result = await this.runner.drive(orderId, { correlationId });
      if (result) return result;
      // The saga stopped without a response point: answer 202 and let the order endpoint tell the rest.
      const order = await loadOrder(this.db.pool, orderId);
      return {
        status: 202,
        body: { orderId, status: order?.status ?? 'PAYMENT_PENDING' },
        replayed: false,
      };
    });
  }
}
