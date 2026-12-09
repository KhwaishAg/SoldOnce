import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, ChevronRight, SlidersHorizontal } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ActionButton, Dialog, Drawer, QuietButton } from '../components/Overlay';
import { PageTitle } from '../components/PageTitle';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { ApiFailure, getJson, InventoryRow, LedgerEntry, postJson } from '../lib/api';
import { clock } from '../lib/format';

const PAGE = 100;

/** Waits until typing stops, so a filter does not query on every key press. */
function useDebounced(value: string, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** One row's stock as a small bar: sold, held, sellable, safety, labelled in its title. */
function MiniBar({ r }: { r: InventoryRow }) {
  const whole = Math.max(1, r.initialQty);
  const safety = Math.min(r.free, r.safetyStock);
  const parts = [
    { v: r.sold, c: 'var(--data-sold)' },
    { v: r.reserved, c: 'var(--data-held)' },
    { v: r.sellable, c: 'var(--data-sellable)' },
    { v: safety, c: 'var(--data-safety)' },
  ];
  return (
    <div
      className="flex h-2 w-24 overflow-hidden rounded-full bg-surface-2"
      title={`sold ${r.sold}, held ${r.reserved}, sellable ${r.sellable}, safety ${safety}`}
    >
      {parts.map((p, i) => (
        <div
          key={i}
          className="h-full transition-[width] duration-300"
          style={{ width: `${(p.v / whole) * 100}%`, background: p.c }}
        />
      ))}
    </div>
  );
}

/** Step 5: stock for every SKU at every node, its ledger, and operator adjustments. */
export function Stock() {
  const [sku, setSku] = useState('');
  const [node, setNode] = useState('');
  const [offset, setOffset] = useState(0);
  const skuQ = useDebounced(sku.trim());
  const nodeQ = useDebounced(node.trim());
  const [ledgerOf, setLedgerOf] = useState<InventoryRow | null>(null);
  const [adjusting, setAdjusting] = useState<InventoryRow | null>(null);

  const q = useQuery({
    queryKey: ['inventory', skuQ, nodeQ, offset],
    queryFn: () => {
      const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (skuQ) p.set('sku', skuQ);
      if (nodeQ) p.set('nodeId', nodeQ);
      return getJson<{ items: InventoryRow[] }>(`/api/v1/inventory?${p}`);
    },
    refetchInterval: 2000,
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageTitle sub="Every SKU at every node. Filter by exact SKU or node; open a row's ledger to see every movement.">
        Stock
      </PageTitle>

      <div className="mb-4 flex flex-wrap gap-3">
        {[
          { label: 'SKU', value: sku, set: setSku, placeholder: 'e.g. SKU-001' },
          { label: 'Node', value: node, set: setNode, placeholder: 'e.g. W1' },
        ].map((f) => (
          <label key={f.label} className="flex items-center gap-2 text-sm">
            <span className="text-muted">{f.label}</span>
            <input
              value={f.value}
              onChange={(e) => {
                f.set(e.target.value);
                setOffset(0);
              }}
              placeholder={f.placeholder}
              className="num w-36 rounded-[var(--radius-control)] border border-border bg-surface px-2.5 py-1.5 text-sm outline-none focus-visible:border-action"
            />
          </label>
        ))}
      </div>

      {q.isPending ? (
        <SkeletonRows rows={10} columns={8} />
      ) : q.isError ? (
        <ErrorState title="Stock could not be loaded" detail={q.error.message} />
      ) : q.data.items.length === 0 ? (
        <EmptyState title="No stock matches">
          Filters match an exact SKU or node id, for example SKU-001 or W1.
        </EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius-panel)] border border-border bg-surface">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="px-3 py-2 font-medium">SKU</th>
                  <th className="px-3 py-2 font-medium">Node</th>
                  <th className="px-3 py-2 font-medium">Stock</th>
                  {['Initial', 'On hand', 'Held', 'Sold', 'Safety', 'Sellable'].map((h) => (
                    <th key={h} className="px-3 py-2 text-right font-medium">
                      {h}
                    </th>
                  ))}
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((r) => (
                  <tr
                    key={`${r.sku}-${r.nodeId}`}
                    className="border-b border-border last:border-b-0 hover:bg-surface-2"
                  >
                    <td className="num px-3 py-1.5">{r.sku}</td>
                    <td className="num px-3 py-1.5">{r.nodeId}</td>
                    <td className="px-3 py-1.5">
                      <MiniBar r={r} />
                    </td>
                    {[r.initialQty, r.onHand, r.reserved, r.sold, r.safetyStock, r.sellable].map(
                      (v, i) => (
                        <td key={i} className="num px-3 py-1.5 text-right">
                          {v}
                        </td>
                      ),
                    )}
                    <td className="whitespace-nowrap px-3 py-1.5 text-right">
                      <span className="inline-flex gap-1">
                        <QuietButton
                          onClick={() => setLedgerOf(r)}
                          label={`Ledger for ${r.sku} at ${r.nodeId}`}
                        >
                          <BookOpen aria-hidden className="size-3.5" /> Ledger
                        </QuietButton>
                        <QuietButton
                          onClick={() => setAdjusting(r)}
                          label={`Adjust ${r.sku} at ${r.nodeId}`}
                        >
                          <SlidersHorizontal aria-hidden className="size-3.5" /> Adjust
                        </QuietButton>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <QuietButton
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE))}
            >
              <ChevronLeft aria-hidden className="size-4" /> Previous
            </QuietButton>
            <QuietButton
              disabled={q.data.items.length < PAGE}
              onClick={() => setOffset((o) => o + PAGE)}
            >
              Next <ChevronRight aria-hidden className="size-4" />
            </QuietButton>
          </div>
        </>
      )}

      <Drawer
        open={ledgerOf !== null}
        title={ledgerOf ? `Ledger · ${ledgerOf.sku} at ${ledgerOf.nodeId}` : 'Ledger'}
        onClose={() => setLedgerOf(null)}
      >
        {ledgerOf && <Ledger row={ledgerOf} />}
      </Drawer>
      <Dialog open={adjusting !== null} title="Adjust stock" onClose={() => setAdjusting(null)}>
        {adjusting && <AdjustForm row={adjusting} onDone={() => setAdjusting(null)} />}
      </Dialog>
    </>
  );
}

const EFFECT: Record<string, string> = {
  SEED: 'on hand',
  ADJUST: 'on hand',
  HOLD: 'held',
  RELEASE: 'held',
  MOVE: 'held',
  SALE: 'sold (held and on hand down by the same)',
};

function Ledger({ row }: { row: InventoryRow }) {
  const q = useQuery({
    queryKey: ['ledger', row.sku, row.nodeId],
    queryFn: () =>
      getJson<{ items: LedgerEntry[] }>(
        `/api/v1/inventory/${encodeURIComponent(row.sku)}/${encodeURIComponent(row.nodeId)}/ledger`,
      ),
    refetchInterval: 2000,
  });
  if (q.isPending) return <SkeletonRows rows={6} columns={3} />;
  if (q.isError)
    return <ErrorState title="The ledger could not be loaded" detail={q.error.message} />;
  if (q.data.items.length === 0) return <p className="text-sm text-muted">No movements yet.</p>;
  return (
    <>
      <p className="mb-3 text-xs text-muted">
        Append-only. Replaying these rows gives the current on hand, held and sold (invariant I5).
      </p>
      <ol className="flex flex-col divide-y divide-border text-sm">
        {q.data.items.map((e) => {
          const signed = e.type === 'RELEASE' ? -e.qty : e.qty;
          return (
            <li key={e.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="num font-medium">{e.type}</span>{' '}
                <span className="text-xs text-muted">
                  {EFFECT[e.type]} · <span className="num">{e.referenceId.slice(0, 18)}</span>
                </span>
              </span>
              <span className="num shrink-0 text-right">
                <span className={signed < 0 ? 'text-danger' : 'text-success'}>
                  {signed > 0 ? `+${signed}` : signed}
                </span>
                <span className="ml-2 text-xs text-muted">{clock(e.at)}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/**
 * An operator adjustment through the public API, with an idempotency key. Initial and on-hand
 * stock move together; the API refuses to go below held plus safety stock.
 */
function AdjustForm({ row, onDone }: { row: InventoryRow; onDone: () => void }) {
  const [delta, setDelta] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = useQueryClient();
  const n = Number(delta);
  const valid = delta.trim() !== '' && Number.isInteger(n) && n !== 0;
  const floor = row.reserved + row.safetyStock;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await postJson('/api/v1/inventory/adjustments', {
        sku: row.sku,
        nodeId: row.nodeId,
        delta: n,
      });
      await client.invalidateQueries({ queryKey: ['inventory'] });
      await client.invalidateQueries({ queryKey: ['ledger', row.sku, row.nodeId] });
      onDone();
    } catch (err) {
      setError(
        err instanceof ApiFailure ? `${err.code}: ${err.message}` : 'The adjustment failed.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 text-sm">
      <p>
        <span className="num font-medium">{row.sku}</span> at{' '}
        <span className="num font-medium">{row.nodeId}</span>: on hand{' '}
        <span className="num">{row.onHand}</span>, held <span className="num">{row.reserved}</span>,
        safety <span className="num">{row.safetyStock}</span>.
      </p>
      <label className="flex flex-col gap-1">
        <span className="text-muted">Change (positive adds, negative removes)</span>
        <input
          autoFocus
          inputMode="numeric"
          value={delta}
          onChange={(e) => setDelta(e.target.value)}
          placeholder="e.g. 5 or -2"
          className="num rounded-[var(--radius-control)] border border-border bg-surface px-2.5 py-1.5 outline-none focus-visible:border-action"
        />
      </label>
      <p className="text-xs text-muted">
        On hand cannot go below held plus safety stock, so the most you can remove is{' '}
        <span className="num">{Math.max(0, row.onHand - floor)}</span>.
      </p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <QuietButton onClick={onDone}>Cancel</QuietButton>
        <ActionButton type="submit" disabled={!valid || busy}>
          {busy ? 'Saving…' : 'Apply'}
        </ActionButton>
      </div>
    </form>
  );
}
