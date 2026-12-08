import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { PageTitle } from '../components/PageTitle';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { STATE_ORDER, STATES, StatusBadge } from '../components/StatusBadge';
import { getJson, OrderList } from '../lib/api';
import { ago, money, shortId } from '../lib/format';

/** Rows that are new or changed since the last poll tint briefly, then fade (800 ms). */
function useChangedRows(data: OrderList | undefined) {
  const previous = useRef<Map<string, string> | null>(null);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!data) return;
    const now = new Map(data.items.map((i) => [i.orderId, i.status]));
    if (previous.current) {
      const prev = previous.current;
      setChanged(
        new Set(data.items.filter((i) => prev.get(i.orderId) !== i.status).map((i) => i.orderId)),
      );
    }
    previous.current = now;
  }, [data]);
  return changed;
}

export function Orders() {
  const [status, setStatus] = useState<string | null>(null);
  const [cursors, setCursors] = useState<string[]>([]); // a stack, so "newer" can go back
  const cursor = cursors[cursors.length - 1];

  const q = useQuery({
    queryKey: ['orders', status, cursor],
    queryFn: () => {
      const p = new URLSearchParams({ limit: '50' });
      if (status) p.set('status', status);
      if (cursor) p.set('cursor', cursor);
      return getJson<OrderList>(`/api/v1/orders?${p}`);
    },
    refetchInterval: 2000,
    placeholderData: keepPreviousData,
  });
  const changed = useChangedRows(q.data);
  const total = q.data ? Object.values(q.data.counts).reduce((a, b) => a + b, 0) : 0;

  const pick = (s: string | null) => {
    setStatus(s);
    setCursors([]);
  };

  return (
    <>
      <PageTitle sub="Every order, newest first. Updates every 2 seconds; open one to see its saga.">
        Orders
      </PageTitle>

      <div role="group" aria-label="Filter by state" className="mb-4 flex flex-wrap gap-2">
        <FilterChip active={status === null} onClick={() => pick(null)} label="All" count={total} />
        {STATE_ORDER.map((s) => (
          <FilterChip
            key={s}
            active={status === s}
            onClick={() => pick(s)}
            label={STATES[s].label}
            count={q.data?.counts[s] ?? 0}
          />
        ))}
      </div>

      {q.isPending ? (
        <SkeletonRows rows={8} columns={6} />
      ) : q.isError ? (
        <ErrorState title="Orders could not be loaded" detail={q.error.message} />
      ) : q.data.items.length === 0 ? (
        <EmptyState
          title={status ? `No orders are ${STATES[status].label.toLowerCase()}` : 'No orders yet'}
        >
          Orders appear here as soon as a checkout starts, for example during{' '}
          <span className="num">npm run demo</span>.
        </EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius-panel)] border border-border bg-surface">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="px-4 py-2 font-medium">Order</th>
                  <th className="px-4 py-2 font-medium">State</th>
                  <th className="px-4 py-2 text-right font-medium">Total</th>
                  <th className="px-4 py-2 font-medium">Created</th>
                  <th className="px-4 py-2 font-medium">Lease</th>
                  <th className="px-4 py-2 text-right font-medium">Attempts</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((o) => (
                  <tr
                    key={o.orderId}
                    className={`border-b border-border last:border-b-0 hover:bg-surface-2 ${changed.has(o.orderId) ? 'row-flash' : ''}`}
                  >
                    <td className="px-4 py-2">
                      <Link
                        className="num text-accent underline-offset-2 hover:underline"
                        to={`/orders/${o.orderId}`}
                      >
                        {shortId(o.orderId)}
                      </Link>
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge state={o.status} />
                    </td>
                    <td className="num px-4 py-2 text-right">{money(o.totalMinor)}</td>
                    <td className="px-4 py-2 text-muted" title={new Date(o.createdAt).toString()}>
                      {ago(o.createdAt)}
                    </td>
                    <td className="num px-4 py-2 text-muted">{o.saga.leaseOwner ?? '-'}</td>
                    <td className="num px-4 py-2 text-right text-muted">
                      {o.saga.attempts ?? '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <PageButton
              disabled={cursors.length === 0}
              onClick={() => setCursors((c) => c.slice(0, -1))}
            >
              <ChevronLeft aria-hidden className="size-4" /> Newer
            </PageButton>
            <PageButton
              disabled={!q.data.nextCursor}
              onClick={() => setCursors((c) => [...c, q.data!.nextCursor!])}
            >
              Older <ChevronRight aria-hidden className="size-4" />
            </PageButton>
          </div>
        </>
      )}
    </>
  );
}

function FilterChip({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      aria-pressed={active}
      onClick={onClick}
      className={`pressable flex items-center gap-2 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs ${
        active
          ? 'border-text bg-text text-bg'
          : 'border-border bg-surface text-text hover:bg-surface-2'
      }`}
    >
      {label}
      <span className={`num ${active ? 'text-bg' : 'text-muted'}`}>{count}</span>
    </button>
  );
}

function PageButton(props: { disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      disabled={props.disabled}
      onClick={props.onClick}
      className="pressable flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface px-3 py-1.5 text-xs disabled:opacity-40"
    >
      {props.children}
    </button>
  );
}
