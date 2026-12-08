import { planHolds, StockCandidate } from '../../src/reservation/planner';

const at = (sku: string, nodeId: string, sellable: number, km: number): StockCandidate => ({
  sku,
  nodeId,
  sellable,
  lat: 0,
  lng: km / 111.19493,
});
const here = { lat: 0, lng: 0 };

describe('planHolds (simple feasible picker)', () => {
  it('takes the whole line from the nearest node that can cover it', () => {
    const plan = planHolds([{ sku: 'A', quantity: 2 }], here, [
      at('A', 'FAR', 5, 40),
      at('A', 'NEAR', 5, 5),
    ]);
    expect(plan).toEqual([{ sku: 'A', nodeId: 'NEAR', qty: 2 }]);
  });

  it('skips a nearer node that cannot cover the line and uses one that can', () => {
    const plan = planHolds([{ sku: 'A', quantity: 3 }], here, [
      at('A', 'NEAR', 1, 5),
      at('A', 'FAR', 5, 40),
    ]);
    expect(plan).toEqual([{ sku: 'A', nodeId: 'FAR', qty: 3 }]);
  });

  it('splits a line across the nearest nodes when no single node can cover it', () => {
    const plan = planHolds([{ sku: 'A', quantity: 5 }], here, [
      at('A', 'N1', 2, 5),
      at('A', 'N2', 2, 10),
      at('A', 'N3', 2, 20),
    ]);
    expect(plan).toEqual([
      { sku: 'A', nodeId: 'N1', qty: 2 },
      { sku: 'A', nodeId: 'N2', qty: 2 },
      { sku: 'A', nodeId: 'N3', qty: 1 },
    ]);
  });

  it('returns null when the total sellable stock is not enough', () => {
    expect(
      planHolds([{ sku: 'A', quantity: 5 }], here, [at('A', 'N1', 2, 5), at('A', 'N2', 2, 10)]),
    ).toBeNull();
  });

  it('returns null if any one line cannot be covered, so a cart is all or nothing', () => {
    const plan = planHolds(
      [
        { sku: 'A', quantity: 1 },
        { sku: 'B', quantity: 1 },
      ],
      here,
      [at('A', 'N1', 1, 5)],
    );
    expect(plan).toBeNull();
  });

  it('ignores nodes with nothing sellable', () => {
    expect(planHolds([{ sku: 'A', quantity: 1 }], here, [at('A', 'N1', 0, 5)])).toBeNull();
  });

  it('returns holds sorted by (sku, nodeId), the lock order', () => {
    const plan = planHolds(
      [
        { sku: 'B', quantity: 1 },
        { sku: 'A', quantity: 1 },
      ],
      here,
      [at('B', 'N2', 1, 5), at('A', 'N9', 1, 5), at('A', 'N1', 1, 5)],
    )!;
    expect(plan.map((h) => `${h.sku}:${h.nodeId}`)).toEqual(['A:N1', 'B:N2']);
  });

  it('breaks distance ties by node id so the result is deterministic', () => {
    const plan = planHolds([{ sku: 'A', quantity: 1 }], here, [
      at('A', 'N2', 1, 5),
      at('A', 'N1', 1, 5),
    ]);
    expect(plan).toEqual([{ sku: 'A', nodeId: 'N1', qty: 1 }]);
  });
});
