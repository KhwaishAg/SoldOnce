import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, MinusCircle } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BenchChart } from '../components/BenchChart';
import { PageTitle } from '../components/PageTitle';
import { PlanMap } from '../components/PlanMap';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { AllocationWithPlaces, getJson, OrderList, Reports } from '../lib/api';
import { shortId } from '../lib/format';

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

/** Step 4: which nodes ship an order, which plans lost and why, and how the search compares. */
export function Allocation() {
  const orders = useQuery({
    queryKey: ['orders', 'CONFIRMED', 'allocation-picker'],
    queryFn: () => getJson<OrderList>('/api/v1/orders?status=CONFIRMED&limit=25'),
    refetchInterval: 5000,
  });
  const [params] = useSearchParams();
  const [picked, setPicked] = useState<string | null>(params.get('order'));
  const orderId = picked ?? orders.data?.items[0]?.orderId ?? null;
  const plan = useQuery({
    queryKey: ['allocation', orderId],
    queryFn: () => getJson<AllocationWithPlaces>(`/api/v1/orders/${orderId}/allocation`),
    enabled: orderId !== null,
  });
  const reports = useQuery({
    queryKey: ['reports'],
    queryFn: () => getJson<Reports>('/api/v1/reports'),
  });

  return (
    <>
      <PageTitle sub="The nodes chosen for an order, the plans the search rejected and why, and how it compares with greedy plans.">
        Allocation
      </PageTitle>

      <div className="grid gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <Panel title="Recent orders">
          {orders.isPending ? (
            <SkeletonRows rows={6} columns={1} />
          ) : orders.isError ? (
            <p className="text-sm text-muted">Could not load orders.</p>
          ) : orders.data.items.length === 0 ? (
            <p className="text-sm text-muted">No confirmed orders yet.</p>
          ) : (
            <ul className="flex max-h-[28rem] flex-col gap-1 overflow-y-auto">
              {orders.data.items.map((o) => (
                <li key={o.orderId}>
                  <button
                    onClick={() => setPicked(o.orderId)}
                    aria-current={o.orderId === orderId}
                    className={`pressable num w-full rounded-[var(--radius-control)] px-2 py-1.5 text-left text-sm ${
                      o.orderId === orderId ? 'bg-text text-bg' : 'hover:bg-surface-2'
                    }`}
                  >
                    {shortId(o.orderId)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="flex min-w-0 flex-col gap-4">
          {orderId === null ? (
            <EmptyState title="No allocated orders yet">
              Orders appear here once a checkout has been paid and allocated.
            </EmptyState>
          ) : plan.isPending ? (
            <SkeletonRows rows={5} columns={3} />
          ) : plan.isError ? (
            <ErrorState title="This order has no allocation" detail={plan.error.message} />
          ) : (
            <>
              <Panel title={`Order ${shortId(orderId)}`}>
                <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
                  {plan.data.customer ? (
                    <PlanMap data={plan.data} />
                  ) : (
                    <p className="text-sm text-muted">No location recorded.</p>
                  )}
                  <div className="flex flex-col gap-4 text-sm">
                    <div>
                      <h3 className="mb-2 text-xs uppercase tracking-wide text-muted">Chosen</h3>
                      <ul className="flex flex-col gap-1.5">
                        {plan.data.selected.map((s) => (
                          <li key={s.node} className="flex gap-2">
                            <CheckCircle2
                              aria-hidden
                              className="mt-0.5 size-4 shrink-0 text-success"
                            />
                            <span>
                              <span className="num font-medium">{s.node}</span> {s.reason}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <h3 className="mb-2 text-xs uppercase tracking-wide text-muted">Rejected</h3>
                      {plan.data.rejected.length === 0 ? (
                        <p className="text-muted">No other plan came close.</p>
                      ) : (
                        <ul className="flex flex-col gap-1.5">
                          {plan.data.rejected.map((r, i) => (
                            <li key={i} className="flex gap-2">
                              <MinusCircle
                                aria-hidden
                                className="mt-0.5 size-4 shrink-0 text-muted"
                              />
                              <span>
                                {r.nodes.length > 0 && (
                                  <span className="num font-medium">{r.nodes.join(' + ')} </span>
                                )}
                                {r.reason}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-border pt-3 text-xs">
                      <dt className="text-muted">Algorithm</dt>
                      <dd className="num">{plan.data.algorithm}</dd>
                      <dt className="text-muted">Proved optimal</dt>
                      <dd>{plan.data.optimal ? 'Yes' : 'No (budget or candidate limit)'}</dd>
                      <dt className="text-muted">Total distance</dt>
                      <dd className="num">{plan.data.totalDistanceKm.toFixed(1)} km</dd>
                      <dt className="text-muted">Search</dt>
                      <dd className="num">
                        {plan.data.nodesExplored} steps, {plan.data.durationMs.toFixed(2)} ms
                      </dd>
                    </dl>
                    <Link to={`/orders/${orderId}`} className="text-xs text-accent hover:underline">
                      Open the order and its saga
                    </Link>
                  </div>
                </div>
              </Panel>
            </>
          )}

          <Panel title="Algorithm comparison (harness benchmark)">
            {!reports.data?.allocation ? (
              <p className="text-sm text-muted">
                No benchmark yet. <span className="num">npm run demo</span> writes one.
              </p>
            ) : (
              <>
                <p className="mb-4 text-xs text-muted">
                  Average shipments per order, each order checked out through the real API. From the
                  run written {new Date(reports.data.allocation.writtenAt).toLocaleString()}; not a
                  live figure.
                </p>
                <div className="grid gap-6 xl:grid-cols-2">
                  {(['random', 'trap'] as const).map((k) => {
                    const set = reports.data!.allocation!.content[k];
                    return (
                      <div key={k}>
                        <h3 className="mb-1 text-sm font-medium">
                          {k === 'random'
                            ? `${set.cases} small random orders`
                            : `${set.cases} trap orders (greedy set cover goes wrong)`}
                        </h3>
                        <p className="mb-2 text-xs text-muted">
                          Ours used fewer shipments than set-cover greedy in{' '}
                          {set.oursFewerShipmentsThan.setCoverGreedy} orders and than
                          nearest-per-line in {set.oursFewerShipmentsThan.perLineGreedy}; matched
                          exhaustive search in {set.ours.matchedExhaustiveWhenOptimal}.
                        </p>
                        <BenchChart set={set} />
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}
