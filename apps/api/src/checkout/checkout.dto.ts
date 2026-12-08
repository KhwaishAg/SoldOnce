import { ApiError } from '../common/api-error';
import {
  CreateReservationInput,
  isUuid,
  parseCreateReservation,
} from '../reservation/reservation.dto';

export type CheckoutInput =
  { kind: 'reservation'; reservationId: string } | { kind: 'cart'; cart: CreateReservationInput };

/** Checkout takes either a reservationId, or cart lines that it reserves first. Not both. */
export function parseCheckout(body: unknown): CheckoutInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw ApiError.invalid('body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  const hasReservation = b.reservationId !== undefined;
  const hasCart = b.items !== undefined;
  if (hasReservation === hasCart)
    throw ApiError.invalid('send either reservationId or cart items, not both');
  if (hasReservation) {
    if (typeof b.reservationId !== 'string' || !isUuid(b.reservationId)) {
      throw ApiError.invalid('reservationId must be a UUID');
    }
    return { kind: 'reservation', reservationId: b.reservationId };
  }
  return { kind: 'cart', cart: parseCreateReservation(body) };
}
