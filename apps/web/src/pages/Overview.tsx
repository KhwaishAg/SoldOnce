import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Server, ServerOff, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Contour } from '../components/Contour';
import { ErrorState, SkeletonRows } from '../components/States';
import { StockBar } from '../components/StockBar';
import { STATE_ORDER, StatusBadge } from '../components/StatusBadge';
import { getJson, Reports, Summary } from '../lib/api';
import { clock } from '../lib/format';
import { useCountUp } from '../lib/useCountUp';

function Panel({
  title,
  children,
  className = '',
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-[var(--radius-panel)] border border-border bg-surface p-5 ${className}`}
    >
      <h2 className="mb-4 text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

function Count({ value, className = '' }: { value: number; className?: string }) {
  return <span className={`num ${className}`}>{useCountUp(value)}</span>;
}

function Header({ generatedAt, servedBy }: { generatedAt?: string; servedBy?: string }) {
  return (
    <section className="relative -mx-4 -mt-6 mb-8 overflow-hidden bg-sidebar px-4 py-10 md:-mx-10 md:-mt-8 md:px-10">
      <Contour height={220} lines={10} seed={11} />
      <div className="relative">
        <h1 className="flex items-center gap-3 font-mono text-2xl font-medium uppercase tracking-[0.06em] text-sidebar-text">
          <span aria-hidden className="inline-block h-1.5 w-6 rounded-full bg-action" />
          Overview
        </h1>
        <p className="mt-2 max-w-prose text-sm text-sidebar-text/80">
          Stock, orders, unknown payments and replica health, read live from the API every second.
          {generatedAt && (
            <span className="num ml-1">
              Updated {clock(generatedAt)} by {servedBy}.
            </span>
          )}
        </p>
      </div>
    </section>
  );
}

export function Overview() {
  const summary = useQuery({
    queryKey: ['summary'],
    queryFn: () => getJson<Summary>('/api/v1/summary'),
    refetchInterval: 1000,
  });
  const reports = useQuery({
    queryKey: ['reports'],
    queryFn: () => getJson<Reports>('/api/v1/reports'),
    refetchInterval: 10000,
  });

  if (summary.isPending) {
    return (
      <>
        <Header />
        <SkeletonRows rows={4} columns={4} />
      </>
    );
  }
  if (summary.isError) {
    return (
      <>
        <Header />
        <ErrorState title="The summary could not be loaded" detail={summary.error.message} />
      </>
    );
  }

  const s = summary.data;
  const totalOrders = Object.values(s.orders).reduce((a, b) => a + b, 0);
  return (
    <>
      <Header generatedAt={s.generatedAt} servedBy={s.servedBy} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel
          title={`Stock: ${s.stock.skus} SKUs at ${s.stock.nodes} nodes`}
          className="lg:col-span-3"
        >
          <StockBar totals={s.stock} />
        </Panel>

        <Panel title="Orders by state">
          {totalOrders === 0 ? (
            <p className="text-sm text-muted">No orders yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {STATE_ORDER.filter((st) => s.orders[st]).map((st) => (
                <li key={st} className="flex items-center justify-between">
                  <Link to="/orders" className="hover:underline">
                    <StatusBadge state={st} />
                  </Link>
                  <Count value={s.orders[st]} className="text-sm" />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Unknown payments">
          <p className="flex items-baseline gap-2">
            <Count value={s.unknownPayments.open} className="text-3xl font-medium" />
            <span className="text-sm text-muted">waiting for reconciliation</span>
          </p>
          <p
            className={`mt-3 flex items-baseline gap-2 ${s.unknownPayments.needsReview > 0 ? 'text-warning' : ''}`}
          >
            <Count value={s.unknownPayments.needsReview} className="text-xl font-medium" />
            <span className="text-sm">
              {s.unknownPayments.needsReview > 0 ? 'need review: stock stays held' : 'need review'}
            </span>
          </p>
          <p className="mt-3 text-sm text-muted">
            Open holds: <Count value={s.reservations.HELD ?? 0} /> held,{' '}
            <Count value={s.reservations.LOCKED ?? 0} /> in checkout
          </p>
        </Panel>

        <Panel title="Replicas">
          {s.replicas.length === 0 ? (
            <p className="text-sm text-muted">No replica has reported a heartbeat yet.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {s.replicas.map((r) => (
                <li key={r.replica} className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2">
                    {r.alive ? (
                      <Server aria-hidden className="size-4 text-success" />
                    ) : (
                      <ServerOff aria-hidden className="size-4 text-danger" />
                    )}
                    <span className="num font-medium">{r.replica}</span>
                    <span className={`text-sm ${r.alive ? 'text-success' : 'text-danger'}`}>
                      {r.alive ? 'Alive' : 'Not responding'}
                    </span>
                    {r.alive && (
                      <span
                        aria-hidden
                        className="inline-block size-1.5 animate-pulse rounded-full bg-action"
                      />
                    )}
                  </span>
                  <span className="num text-xs text-muted">
                    seen {r.ageSeconds.toFixed(0)} s ago
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Last invariant check" className="lg:col-span-3">
          <InvariantReport reports={reports.data} failed={reports.isError} />
        </Panel>
      </div>
    </>
  );
}

function InvariantReport({ reports, failed }: { reports?: Reports; failed: boolean }) {
  if (failed) return <p className="text-sm text-muted">The reports could not be loaded.</p>;
  if (!reports) return <SkeletonRows rows={1} columns={9} />;
  if (!reports.invariants) {
    return (
      <p className="text-sm text-muted">
        No report yet. Run <span className="num">npm run demo</span> or the invariant checker in{' '}
        <span className="num">harness/</span>.
      </p>
    );
  }
  const r = reports.invariants.content;
  return (
    <>
      <p className="mb-3 text-sm">
        {r.ok ? (
          <span className="font-medium text-success">All invariants held</span>
        ) : (
          <span className="font-medium text-danger">Some invariants failed</span>
        )}{' '}
        <span className="text-muted">
          in the harness check at{' '}
          <span className="num">{new Date(r.checkedAt).toLocaleString()}</span>. This is that run's
          result, not a live check.
        </span>
      </p>
      <ul className="flex flex-wrap gap-2">
        {r.invariants.map((i) => (
          <li
            key={i.id}
            title={i.name}
            className={`flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1 text-xs ${
              i.ok ? 'border-border text-success' : 'border-danger text-danger'
            }`}
          >
            {i.ok ? (
              <CheckCircle2 aria-hidden className="size-3.5" />
            ) : (
              <XCircle aria-hidden className="size-3.5" />
            )}
            <span className="num font-medium">{i.id}</span>
            <span>{i.ok ? 'pass' : `${i.violations} violations`}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
