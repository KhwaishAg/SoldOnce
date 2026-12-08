import { canonicalJson, requestHash } from '../../src/idempotency/canonical';

describe('canonical request hash', () => {
  it('ignores object key order at every level', () => {
    const a = { customerId: 'C', items: [{ sku: 'A', quantity: 1 }], location: { lat: 1, lng: 2 } };
    const b = { location: { lng: 2, lat: 1 }, items: [{ quantity: 1, sku: 'A' }], customerId: 'C' };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(requestHash(a)).toBe(requestHash(b));
  });

  it('keeps array order, because a different cart order is a different request', () => {
    expect(requestHash({ items: [1, 2] })).not.toBe(requestHash({ items: [2, 1] }));
  });

  it('tells different values apart, including 1 and "1"', () => {
    expect(requestHash({ q: 1 })).not.toBe(requestHash({ q: '1' }));
    expect(requestHash({ q: 1 })).not.toBe(requestHash({ q: 2 }));
  });

  it('ignores undefined fields and handles null and primitives', () => {
    expect(requestHash({ a: 1, b: undefined })).toBe(requestHash({ a: 1 }));
    expect(requestHash(null)).toBe(requestHash(null));
    expect(requestHash('x')).not.toBe(requestHash('y'));
  });

  it('returns a 64 character hex digest', () => {
    expect(requestHash({})).toMatch(/^[0-9a-f]{64}$/);
  });
});
