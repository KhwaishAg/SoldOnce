import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { PageTitle } from '../components/PageTitle';
import { SagaTimeline } from '../components/SagaTimeline';
import { ErrorState, SkeletonRows } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import {
  AllocationExplanation,
  ApiFailure,
  getJson,
  OrderDetail as Order,
  SagaDetail,
} from '../lib/api';
import { clock, money, shortId, TERMINAL } from '../lib/format';

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[var(--radius-panel)] border border-border bg-surface p-4">
      <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-muted">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1 text-sm">
      <span className="text-muted">{label}</span>
      <span className="num text-right">{children}</span>
    </div>
  );
}

/** One order: its saga timeline, lease and attempts, payment and allocation. Polls until settled. */
export function OrderDetail() {
  const { id = '' } = useParams();
  const saga = useQuery({
    queryKey: ['saga', id],
    queryFn: () => getJson<SagaDetail>(`/api/v1/sagas/${id}`),
    refetchInterval: (q) => (q.state.data && TERMINAL.has(q.state.data.state ?? '') ? false : 1000),
  });
  const settled = TERMINAL.has(saga.data?.state ?? '');
  const order = useQuery({
    queryKey: ['order', id],
    queryFn: () => getJson<Order>(`/api/v1/orders/${id}`),
    refetchInterval: settled ? false : 1000,
  });
  const allocation = useQuery({
    queryKey: ['allocation', id],
    queryFn: () => getJson<AllocationExplanation>(`/api/v1/orders/${id}/allocation`),
    enabled: (order.data?.allocations.length ?? 0) > 0,
    retry: false,
  });

  const back = (
    <Link
      to="/orders"
      className="mb-4 inline-flex items-center gap-1 text-sm text-accent hover:underline"
    >
      <ArrowLeft aria-hidden className="size-4" /> All orders
    </Link>
  );

  if (order.isPending || saga.isPending) {
    return (
      <>
        {back}
        <SkeletonRows rows={5} columns={3} />
      </>
    );
  }
  if (order.isError || saga.isError) {
    const err = (order.error ?? saga.error) as ApiFailure;
    return (
      <>
        {back}
        <ErrorState
          title={err.status === 404 ? 'There is no such order' : 'The order could not be loaded'}
          detail={err.message}
        />
      </>
    );
  }

  const o = order.data;
  const s = saga.data;
  return (
    <>
      {back}
      <PageTitle
        sub={`Created ${clock(o.createdAt)} · reservation ${shortId(o.reservationId)}`}
      >{`Order ${shortId(o.orderId)}`}</PageTitle>
      <div className="mb-6">
        <StatusBadge state={o.status} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Panel title="Saga">
          <SagaTimeline steps={s.steps} />
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="Lease and attempts">
            <Row label="State">{s.state ?? '-'}</Row>
            <Row label="Lease owner">{s.leaseOwner ?? 'none (not running)'}</Row>
            <Row label="Lease until">{s.leaseUntil ? clock(s.leaseUntil) : '-'}</Row>
            <Row label="Version">{s.version}</Row>
            <Row label="Worker attempts">{s.attempts ?? 0}</Row>
          </Panel>

          <Panel title="Payment">
            <Row label="Reference">{o.payment.reference ?? '-'}</Row>
            <Row label="Status">{o.payment.status ?? '-'}</Row>
            <Row label="Total">{money(o.totalMinor)}</Row>
          </Panel>

          <Panel title="Allocation">
            {o.allocations.length === 0 ? (
              <p className="text-sm text-muted">
                Not allocated. Allocation happens after the payment succeeds.
              </p>
            ) : (
              <>
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted">
                    <tr>
                      <th className="py-1 font-medium">SKU</th>
                      <th className="py-1 font-medium">Node</th>
                      <th className="py-1 text-right font-medium">Qty</th>
                      <th className="py-1 text-right font-medium">Distance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {o.allocations.map((a) => (
                      <tr key={`${a.sku}-${a.nodeId}`} className="border-t border-border">
                        <td className="num py-1">{a.sku}</td>
                        <td className="num py-1">{a.nodeId}</td>
                        <td className="num py-1 text-right">{a.quantity}</td>
                        <td className="num py-1 text-right">{a.distanceKm.toFixed(1)} km</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {allocation.data && (
                  <p className="mt-3 text-xs text-muted">
                    {allocation.data.shipments} shipment{allocation.data.shipments === 1 ? '' : 's'}
                    , {allocation.data.totalDistanceKm.toFixed(1)} km, {allocation.data.algorithm}
                    {allocation.data.optimal ? ', proved optimal' : ', not proved optimal'}.{' '}
                    <Link
                      to={`/allocation?order=${o.orderId}`}
                      className="text-accent hover:underline"
                    >
                      See why on the Allocation screen
                    </Link>
                    .
                  </p>
                )}
              </>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
