import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, CreditCard, Package, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';
import { PageTitle } from '../components/PageTitle';
import { STATES } from '../components/StatusBadge';
import { ActivityItem, getJson, Reports } from '../lib/api';
import { clock, shortId } from '../lib/format';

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

const MODES = [
  { mode: 'random', note: '80% success, 15% decline, 5% timeout' },
  { mode: 'success', note: 'every charge succeeds' },
  { mode: 'decline', note: 'every charge is declined' },
  { mode: 'timeout_after_charge', note: 'charges, then the answer is lost' },
  { mode: 'timeout_before_charge', note: 'no charge, and no answer' },
  { mode: 'late_charge', note: 'no answer; the charge lands later' },
  { mode: 'unavailable', note: 'answers 503 to everything' },
];

/** The mock provider's mode, set through its own test-mode control (it only exists in test mode). */
function ProviderMode() {
  const client = useQueryClient();
  const health = useQuery({
    queryKey: ['provider'],
    queryFn: () => getJson<{ status: string; mode: string }>('/provider/health'),
    refetchInterval: 3000,
  });
  const [error, setError] = useState<string | null>(null);
  const set = async (mode: string) => {
    setError(null);
    const res = await fetch('/provider/admin/mode', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }).catch(() => null);
    if (!res?.ok) setError('The provider did not accept the mode. Is it running, in test mode?');
    await client.invalidateQueries({ queryKey: ['provider'] });
  };
  if (health.isError)
    return (
      <p className="text-sm text-muted">The mock payment provider is not reachable on port 4000.</p>
    );
  return (
    <>
      <div
        role="radiogroup"
        aria-label="Payment provider mode"
        className="grid gap-2 sm:grid-cols-2"
      >
        {MODES.map((m) => {
          const on = health.data?.mode === m.mode;
          return (
            <button
              key={m.mode}
              role="radio"
              aria-checked={on}
              onClick={() => void set(m.mode)}
              className={`pressable flex flex-col items-start rounded-[var(--radius-control)] border px-3 py-2 text-left ${
                on ? 'border-text bg-text text-bg' : 'border-border hover:bg-surface-2'
              }`}
            >
              <span className="num text-xs font-medium">{m.mode}</span>
              <span className={`text-xs ${on ? 'text-bg' : 'text-muted'}`}>{m.note}</span>
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      <p className="mt-3 text-xs text-muted">
        The demo sets its own mode; set it back to random after trying one.
      </p>
    </>
  );
}

const COMMANDS = [
  {
    title: 'Run the whole proof',
    cmd: 'npm run demo',
    note: 'Load, a replica kill, replay and the invariant check, about 9 minutes.',
  },
  {
    title: 'Kill a replica, like kill -9',
    cmd: 'docker compose kill -s SIGKILL api1',
    note: 'Watch Overview: R1 stops responding and R2 takes over its sagas.',
  },
  {
    title: 'Bring it back',
    cmd: 'docker compose start api1',
    note: 'It rejoins; nothing is lost because no state lives in memory.',
  },
  {
    title: 'Check every invariant now',
    cmd: 'npm --prefix harness run invariants -- --wait 60',
    note: 'Reads the database and the provider directly; exits 1 on any failure.',
  },
  {
    title: 'Measure the hot-SKU queue',
    cmd: 'npm --prefix harness run bench:hot',
    note: 'One SKU, 2,000 shoppers, queue off against on.',
  },
  {
    title: 'Concurrency tests, 20 times',
    cmd: 'npm --prefix apps/api run test:repeat',
    note: 'Races, idempotency, checkout and reservations.',
  },
];

function CommandRow({ title, cmd, note }: (typeof COMMANDS)[number]) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the command is still visible to select */
    }
  };
  return (
    <li className="flex items-start justify-between gap-3 border-b border-border py-3 last:border-b-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <code className="num mt-1 block break-all text-xs text-accent">{cmd}</code>
        <p className="mt-1 text-xs text-muted">{note}</p>
      </div>
      <button
        onClick={() => void copy()}
        aria-label={`Copy: ${cmd}`}
        className="pressable shrink-0 rounded-[var(--radius-control)] border border-border p-1.5 hover:bg-surface-2"
      >
        {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
      </button>
    </li>
  );
}

function Activity() {
  const q = useQuery({
    queryKey: ['activity'],
    queryFn: () => getJson<{ items: ActivityItem[] }>('/api/v1/activity?limit=25'),
    refetchInterval: 1500,
  });
  if (q.isPending) return <p className="text-sm text-muted">Loading…</p>;
  if (q.isError) return <p className="text-sm text-muted">Activity could not be loaded.</p>;
  if (q.data.items.length === 0)
    return <p className="text-sm text-muted">Nothing has happened yet.</p>;
  return (
    <ol className="flex max-h-96 flex-col divide-y divide-border overflow-y-auto text-sm">
      {q.data.items.map((a, i) =>
        a.kind === 'saga' ? (
          <li key={`s${i}-${a.at}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="flex min-w-0 items-center gap-2">
              {a.from === a.to ? (
                <RotateCcw aria-hidden className="size-3.5 shrink-0 text-accent" />
              ) : (
                <CreditCard aria-hidden className="size-3.5 shrink-0 text-muted" />
              )}
              <Link to={`/orders/${a.orderId}`} className="num text-accent hover:underline">
                {shortId(a.orderId)}
              </Link>
              <span className="truncate">
                {a.from === a.to ? `recovered by ${a.replica}` : `${STATES[a.to]?.label ?? a.to}`}
              </span>
            </span>
            <span className="num shrink-0 text-xs text-muted">
              {a.replica} · {clock(a.at)}
            </span>
          </li>
        ) : (
          <li key={`k${i}-${a.at}`} className="flex items-center justify-between gap-3 py-1.5">
            <span className="flex min-w-0 items-center gap-2">
              <Package aria-hidden className="size-3.5 shrink-0 text-muted" />
              <span className="num">{a.type}</span>
              <span className="num truncate text-muted">
                {a.sku} at {a.nodeId},{' '}
                {a.type === 'RELEASE'
                  ? `held -${a.qty}`
                  : a.type === 'SALE'
                    ? `sold +${a.qty}`
                    : a.type === 'HOLD' || a.type === 'MOVE'
                      ? `held ${a.qty > 0 ? '+' : ''}${a.qty}`
                      : `on hand ${a.qty > 0 ? '+' : ''}${a.qty}`}
              </span>
            </span>
            <span className="num shrink-0 text-xs text-muted">{clock(a.at)}</span>
          </li>
        ),
      )}
    </ol>
  );
}

function LastRun({ reports }: { reports?: Reports }) {
  const demo = reports?.demo?.content;
  if (!demo) {
    return (
      <p className="text-sm text-muted">
        No run yet. <span className="num">npm run demo</span> writes the report this panel shows.
      </p>
    );
  }
  const o = demo.load.outcomes;
  const outcomes = [
    { name: '201 confirmed', value: o.confirmed201 },
    { name: '202 unknown', value: o.accepted202 },
    { name: '402 declined', value: o.declined402 },
    { name: '409 out of stock', value: o.outOfStock409 ?? o.conflict409 ?? 0 },
  ];
  const lat = [
    { name: 'Checkout', ...demo.load.checkoutLatencyMs },
    { name: 'Reservation', ...demo.load.reservationLatencyMs },
  ];
  return (
    <>
      <p className="mb-4 text-sm">
        <span className={demo.ok ? 'font-medium text-success' : 'font-medium text-danger'}>
          {demo.ok ? 'Passed' : 'Failed'}
        </span>{' '}
        <span className="text-muted">
          · run at {new Date(demo.ranAt).toLocaleString()} ·{' '}
          {demo.load.checkoutsSent.toLocaleString()} checkouts in {demo.load.durationS} s. This is
          that run's result, not a live figure.
        </span>
      </p>
      <div className="grid gap-6 xl:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-medium">Checkout answers</h3>
          <div className="h-48">
            <ResponsiveContainer>
              <BarChart data={outcomes} layout="vertical" margin={{ left: 24, right: 40 }}>
                <CartesianGrid horizontal={false} stroke="var(--border)" />
                <XAxis
                  type="number"
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={110}
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Bar
                  dataKey="value"
                  fill="var(--data-held)"
                  radius={[0, 4, 4, 0]}
                  isAnimationActive={false}
                >
                  <LabelList
                    dataKey="value"
                    position="right"
                    style={{ fontSize: 11, fill: 'var(--text)' }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Latency (ms)</h3>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-1 font-medium" />
                {['p50', 'p95', 'p99'].map((h) => (
                  <th key={h} className="py-1 text-right font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lat.map((l) => (
                <tr key={l.name} className="border-t border-border">
                  <td className="py-1.5">{l.name}</td>
                  {[l.p50, l.p95, l.p99].map((v: number, i: number) => (
                    <td key={i} className="num py-1.5 text-right">
                      {Math.round(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Replica killed</dt>
            <dd>
              <span className="num">{demo.chaos.killed}</span> at{' '}
              <span className="num">{demo.chaos.killedAfterS} s</span>;{' '}
              {demo.chaos.sagaRecoverySteps} sagas taken over
            </dd>
            <dt className="text-muted">Reserved stock 0</dt>
            <dd>
              <span className="num">{demo.settle.reservedZeroAfterLoadStopS} s</span> after the load
              stopped (limit {demo.settle.limitS} s)
            </dd>
            <dt className="text-muted">Replay</dt>
            <dd>
              <span className="num">
                {demo.replay.identical} / {demo.replay.sampled}
              </span>{' '}
              identical, orders {demo.replay.ordersBefore} → {demo.replay.ordersAfter}
            </dd>
            <dt className="text-muted">Invariants</dt>
            <dd>{demo.invariants.ok ? 'I1 to I9 all passed' : 'some failed'}</dd>
          </dl>
        </div>
      </div>
      {reports?.hotSku && (
        <p className="mt-4 border-t border-border pt-3 text-sm">
          <span className="font-medium">Hot-SKU queue:</span>{' '}
          <span className="text-muted">
            off {reports.hotSku.content.summary.off.requestsPerSecond} req/s with{' '}
            {reports.hotSku.content.summary.off.conflicts} lost races; on{' '}
            {reports.hotSku.content.summary.on.requestsPerSecond} req/s with{' '}
            {reports.hotSku.content.summary.on.conflicts}. Throughput change{' '}
            {reports.hotSku.content.throughputGainPct > 0 ? '+' : ''}
            {reports.hotSku.content.throughputGainPct}%, so the queue stays off.
          </span>
        </p>
      )}
    </>
  );
}

/**
 * Step 6. The browser never kills processes, runs the harness or sets crash points: the lab shows
 * the commands to run, and then the results they wrote. Only the mock provider's mode is set here.
 */
export function ChaosLab() {
  const reports = useQuery({
    queryKey: ['reports'],
    queryFn: () => getJson<Reports>('/api/v1/reports'),
    refetchInterval: 10000,
  });
  return (
    <>
      <PageTitle sub="Break things on purpose and watch the system hold. Run the commands in a terminal; the results appear here.">
        Chaos lab
      </PageTitle>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Payment provider mode">
          <ProviderMode />
        </Panel>
        <Panel title="Commands">
          <ul>
            {COMMANDS.map((c) => (
              <CommandRow key={c.cmd} {...c} />
            ))}
          </ul>
        </Panel>
        <Panel title="Last harness run" className="lg:col-span-2">
          <LastRun reports={reports.data} />
        </Panel>
        <Panel title="Live activity" className="lg:col-span-2">
          <Activity />
        </Panel>
      </div>
    </>
  );
}
