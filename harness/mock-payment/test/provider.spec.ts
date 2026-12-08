import { Provider } from '../src/provider';

describe('mock payment provider rules', () => {
  it('charges a reference once: a repeated charge returns the first outcome', () => {
    const p = new Provider();
    p.mode = 'success';
    expect(p.charge('r1', 500)).toEqual({ kind: 'answer', status: 'CHARGED' });
    p.mode = 'decline';
    expect(p.charge('r1', 500)).toEqual({ kind: 'answer', status: 'CHARGED' });
    expect(p.query('r1')).toMatchObject({ status: 'CHARGED', chargeCalls: 2, amountMinor: 500 });
    expect(p.all().filter((c) => c.status === 'CHARGED')).toHaveLength(1);
  });

  it('keeps a decline as a decline', () => {
    const p = new Provider();
    p.mode = 'decline';
    p.charge('r1', 1);
    p.mode = 'success';
    expect(p.charge('r1', 1)).toEqual({ kind: 'answer', status: 'DECLINED' });
  });

  it('never charges a voided reference, not even a late charge', () => {
    const p = new Provider();
    expect(p.void('r1')).toBe('VOIDED');
    p.mode = 'success';
    expect(p.charge('r1', 5)).toEqual({ kind: 'answer', status: 'VOIDED' });
    p.landLateCharge('r1', 5);
    expect(p.query('r1')?.status).toBe('VOIDED');
  });

  it('cannot void a charged reference; it must be refunded, once', () => {
    const p = new Provider();
    p.mode = 'success';
    p.charge('r1', 5);
    expect(p.void('r1')).toBe('CHARGED');
    expect(p.refund('r1')).toBe('REFUNDED');
    expect(p.refund('r1')).toBe('REFUNDED');
    expect(p.refund('unknown')).toBeNull();
  });

  it('timeout_after_charge charges but does not answer; timeout_before_charge does neither', () => {
    const p = new Provider();
    p.mode = 'timeout_after_charge';
    expect(p.charge('a', 1)).toEqual({ kind: 'hang', chargeAfterMs: null });
    expect(p.query('a')?.status).toBe('CHARGED');
    p.mode = 'timeout_before_charge';
    expect(p.charge('b', 1)).toEqual({ kind: 'hang', chargeAfterMs: null });
    expect(p.query('b')).toBeNull();
  });

  it('late_charge charges only after the answer was given up on', () => {
    const p = new Provider();
    p.mode = 'late_charge';
    expect(p.charge('a', 1)).toEqual({ kind: 'hang', chargeAfterMs: p.lateChargeMs });
    expect(p.query('a')).toBeNull();
    p.landLateCharge('a', 1);
    expect(p.query('a')?.status).toBe('CHARGED');
  });

  it('unavailable charges nothing', () => {
    const p = new Provider();
    p.mode = 'unavailable';
    expect(p.charge('a', 1)).toEqual({ kind: 'unavailable' });
    expect(p.query('a')).toBeNull();
  });

  it('random mode is roughly 80 / 15 / 5 and the same for the same seed', () => {
    const outcomes = (seed: number) => {
      const p = new Provider(seed);
      return Array.from({ length: 4000 }, (_, i) => {
        const d = p.charge(`r${i}`, 1);
        return d.kind === 'answer' ? d.status : 'TIMEOUT';
      });
    };
    const a = outcomes(7);
    expect(outcomes(7)).toEqual(a);
    const share = (s: string) => a.filter((x) => x === s).length / a.length;
    expect(share('CHARGED')).toBeGreaterThan(0.77);
    expect(share('CHARGED')).toBeLessThan(0.83);
    expect(share('DECLINED')).toBeGreaterThan(0.13);
    expect(share('DECLINED')).toBeLessThan(0.17);
    expect(share('TIMEOUT')).toBeGreaterThan(0.035);
    expect(share('TIMEOUT')).toBeLessThan(0.065);
  });
});
