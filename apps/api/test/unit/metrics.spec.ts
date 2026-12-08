import { Metrics } from '../../src/observability/metrics';

describe('Metrics registry', () => {
  it('renders counters with labels, histograms and gauges in Prometheus format', () => {
    const m = new Metrics();
    m.inc('soldonce_reservations_total', { result: 'created' });
    m.inc('soldonce_reservations_total', { result: 'created' });
    m.inc('soldonce_stock_update_conflicts_total', { sku: 'SKU-"1"' });
    m.observe('soldonce_allocation_shipments', 2);
    const text = m.render([{ name: 'soldonce_reserved_units', help: 'held', value: 7 }]);
    expect(text).toContain('soldonce_reservations_total{result="created"} 2');
    expect(text).toContain('soldonce_stock_update_conflicts_total{sku="SKU-\\"1\\""} 1');
    expect(text).toContain('soldonce_allocation_shipments_bucket{le="1"} 0');
    expect(text).toContain('soldonce_allocation_shipments_bucket{le="2"} 1');
    expect(text).toContain('soldonce_allocation_shipments_count 1');
    expect(text).toContain('# TYPE soldonce_reserved_units gauge');
    expect(text).toContain('soldonce_reserved_units 7');
    expect(text).toContain('soldonce_expired_holds_total 0');
  });

  it('tracks the peak of requests in flight', () => {
    const m = new Metrics();
    m.requestStarted();
    m.requestStarted();
    m.requestEnded();
    m.requestStarted();
    m.requestEnded();
    m.requestEnded();
    m.requestEnded(); // never below zero
    const text = m.render();
    expect(text).toContain('soldonce_http_requests_in_flight 0');
    expect(text).toContain('soldonce_http_requests_in_flight_peak 2');
  });

  it('refuses an unknown metric name instead of inventing one', () => {
    expect(() => new Metrics().inc('made_up_total')).toThrow(/unknown counter/);
  });
});
