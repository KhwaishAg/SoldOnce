/**
 * A small Prometheus-format metrics registry, written by hand so no dependency is added.
 * Counters and histograms live in this replica's memory; values that must be true across
 * replicas (reserved units, open unknown payments) are read from PostgreSQL when scraped.
 */

type Labels = Record<string, string>;

const key = (labels: Labels) =>
  Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
    .join(',');

interface Histogram {
  help: string;
  buckets: number[];
  counts: number[];
  sum: number;
  count: number;
}

export class Metrics {
  private readonly counters = new Map<string, { help: string; values: Map<string, number> }>();
  private readonly histograms = new Map<string, Histogram>();
  private inFlight = 0;
  private inFlightPeak = 0;

  constructor() {
    this.defineCounter('soldonce_reservations_total', 'Reservation attempts by result');
    this.defineCounter('soldonce_expired_holds_total', 'Holds released by the expiry sweeper');
    this.defineCounter(
      'soldonce_payment_outcomes_total',
      'Charge outcomes as the checkout saw them',
    );
    this.defineCounter(
      'soldonce_reconciliation_results_total',
      'What reconciliation found at the provider',
    );
    this.defineCounter('soldonce_saga_recoveries_total', 'Sagas taken over from another replica');
    this.defineCounter(
      'soldonce_idempotency_replays_total',
      'Requests answered from a stored response',
    );
    this.defineCounter(
      'soldonce_stock_update_conflicts_total',
      'Conditional stock updates that lost, per SKU',
    );
    this.defineHistogram(
      'soldonce_checkout_duration_seconds',
      'Checkout request duration',
      [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10],
    );
    this.defineHistogram(
      'soldonce_allocation_duration_ms',
      'Allocation search duration',
      [1, 2, 5, 10, 20, 50, 100],
    );
    this.defineHistogram(
      'soldonce_allocation_shipments',
      'Shipments per allocated order',
      [1, 2, 3, 4, 5],
    );
  }

  inc(name: string, labels: Labels = {}, by = 1): void {
    const c = this.counters.get(name);
    if (!c) throw new Error(`unknown counter ${name}`);
    const k = key(labels);
    c.values.set(k, (c.values.get(k) ?? 0) + by);
  }

  observe(name: string, value: number): void {
    const h = this.histograms.get(name);
    if (!h) throw new Error(`unknown histogram ${name}`);
    h.buckets.forEach((b, i) => {
      if (value <= b) h.counts[i] += 1;
    });
    h.sum += value;
    h.count += 1;
  }

  requestStarted(): void {
    this.inFlight += 1;
    this.inFlightPeak = Math.max(this.inFlightPeak, this.inFlight);
  }

  requestEnded(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  /** Prometheus text format. `gauges` are values read at scrape time. */
  render(
    gauges: Array<{ name: string; help: string; value: number; labels?: Labels }> = [],
  ): string {
    const out: string[] = [];
    for (const [name, c] of this.counters) {
      out.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`);
      if (c.values.size === 0) out.push(`${name} 0`);
      for (const [k, v] of c.values) out.push(k ? `${name}{${k}} ${v}` : `${name} ${v}`);
    }
    for (const [name, h] of this.histograms) {
      out.push(`# HELP ${name} ${h.help}`, `# TYPE ${name} histogram`);
      h.buckets.forEach((b, i) => out.push(`${name}_bucket{le="${b}"} ${h.counts[i]}`));
      out.push(
        `${name}_bucket{le="+Inf"} ${h.count}`,
        `${name}_sum ${h.sum}`,
        `${name}_count ${h.count}`,
      );
    }
    const allGauges = [
      {
        name: 'soldonce_http_requests_in_flight',
        help: 'Requests being served now',
        value: this.inFlight,
      },
      {
        name: 'soldonce_http_requests_in_flight_peak',
        help: 'Most requests served at once',
        value: this.inFlightPeak,
      },
      ...gauges,
    ];
    const seen = new Set<string>();
    for (const g of allGauges) {
      if (!seen.has(g.name)) out.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`);
      seen.add(g.name);
      out.push(g.labels ? `${g.name}{${key(g.labels)}} ${g.value}` : `${g.name} ${g.value}`);
    }
    return `${out.join('\n')}\n`;
  }

  private defineCounter(name: string, help: string) {
    this.counters.set(name, { help, values: new Map() });
  }

  private defineHistogram(name: string, help: string, buckets: number[]) {
    this.histograms.set(name, { help, buckets, counts: buckets.map(() => 0), sum: 0, count: 0 });
  }
}

/** One registry per process (per replica). */
export const metrics = new Metrics();
