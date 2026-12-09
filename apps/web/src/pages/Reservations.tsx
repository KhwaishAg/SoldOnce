import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Hourglass,
  Lock,
  Undo2,
} from 'lucide-react';
import { useState } from 'react';
import { CountdownRing, useServerNow } from '../components/CountdownRing';
import { ActionButton, Dialog, QuietButton } from '../components/Overlay';
import { PageTitle } from '../components/PageTitle';
import { EmptyState, ErrorState, SkeletonRows } from '../components/States';
import { TONE_TEXT } from '../components/StatusBadge';
import { ApiFailure, getJson, postJson, ReservationList, ReservationRow } from '../lib/api';
import { ago, shortId } from '../lib/format';

const STATES = {
  HELD: { label: 'Held', tone: 'info', Icon: Clock },
  LOCKED: { label: 'In checkout', tone: 'info', Icon: Lock },
  CONSUMED: { label: 'Sold', tone: 'success', Icon: CheckCircle2 },
  EXPIRED: { label: 'Expired', tone: 'warning', Icon: Hourglass },
  RELEASED: { label: 'Released', tone: 'neutral', Icon: Undo2 },
} as const;
type State = keyof typeof STATES;

function Badge({ state }: { state: string }) {
  const m = STATES[state as State] ?? STATES.RELEASED;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${TONE_TEXT[m.tone]}`}>
      <m.Icon aria-hidden className="size-3.5" />
      {m.label}
    </span>
  );
}

/** Step 5: holds with live countdowns; a HELD reservation can be released once. */
export function Reservations() {
  const [status, setStatus] = useState<State | null>('HELD');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors[cursors.length - 1];
  const [releasing, setReleasing] = useState<ReservationRow | null>(null);

  const q = useQuery({
    queryKey: ['reservations', status, cursor],
    queryFn: async () => {
      const p = new URLSearchParams({ limit: '50' });
      if (status) p.set('status', status);
      if (cursor) p.set('cursor', cursor);
      const sent = Date.now();
      const data = await getJson<ReservationList>(`/api/v1/reservations?${p}`);
      // How far the browser clock is from the database clock, so countdowns follow the database.
      return { ...data, offsetMs: Date.parse(data.now) - (sent + Date.now()) / 2 };
    },
    refetchInterval: 2000,
    placeholderData: keepPreviousData,
  });
  const now = useServerNow(q.data?.offsetMs ?? 0);
  const total = q.data ? Object.values(q.data.counts).reduce((a, b) => a + b, 0) : 0;
  const pick = (s: State | null) => {
    setStatus(s);
    setCursors([]);
  };

  return (
    <>
      <PageTitle sub="Holds on stock. A hold expires 5 minutes after it is made and its stock comes back by itself.">
        Reservations
      </PageTitle>

      <div role="group" aria-label="Filter by state" className="mb-4 flex flex-wrap gap-2">
        {[null, ...(Object.keys(STATES) as State[])].map((s) => (
          <button
            key={s ?? 'all'}
            aria-pressed={status === s}
            onClick={() => pick(s)}
            className={`pressable flex items-center gap-2 rounded-[var(--radius-control)] border px-3 py-1.5 text-xs ${
              status === s
                ? 'border-text bg-text text-bg'
                : 'border-border bg-surface hover:bg-surface-2'
            }`}
          >
            {s ? STATES[s].label : 'All'}
            <span className={`num ${status === s ? 'text-bg' : 'text-muted'}`}>
              {s ? (q.data?.counts[s] ?? 0) : total}
            </span>
          </button>
        ))}
      </div>

      {q.isPending ? (
        <SkeletonRows rows={8} columns={6} />
      ) : q.isError ? (
        <ErrorState title="Reservations could not be loaded" detail={q.error.message} />
      ) : q.data.items.length === 0 ? (
        <EmptyState
          title={status === 'HELD' ? 'Nothing is held right now' : 'No reservations here'}
        >
          Holds appear while shoppers have items in a cart, for example during{' '}
          <span className="num">npm run demo</span>.
        </EmptyState>
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius-panel)] border border-border bg-surface">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  <th className="px-4 py-2 font-medium">Reservation</th>
                  <th className="px-4 py-2 font-medium">Customer</th>
                  <th className="px-4 py-2 font-medium">State</th>
                  <th className="px-4 py-2 text-right font-medium">Units</th>
                  <th className="px-4 py-2 font-medium">Time left</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((r) => (
                  <tr
                    key={r.reservationId}
                    className="border-b border-border last:border-b-0 hover:bg-surface-2"
                  >
                    <td className="num px-4 py-2">{shortId(r.reservationId)}</td>
                    <td className="num px-4 py-2 text-muted">{r.customerId}</td>
                    <td className="px-4 py-2">
                      <Badge state={r.status} />
                    </td>
                    <td className="num px-4 py-2 text-right">{r.units}</td>
                    <td className="px-4 py-2">
                      {r.status === 'HELD' ? (
                        <CountdownRing createdAt={r.createdAt} expiresAt={r.expiresAt} now={now} />
                      ) : (
                        <span className="text-xs text-muted">made {ago(r.createdAt, now)}</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {r.status === 'HELD' && (
                        <QuietButton
                          onClick={() => setReleasing(r)}
                          label={`Release ${shortId(r.reservationId)}`}
                        >
                          <Undo2 aria-hidden className="size-3.5" /> Release
                        </QuietButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <QuietButton
              disabled={cursors.length === 0}
              onClick={() => setCursors((c) => c.slice(0, -1))}
            >
              <ChevronLeft aria-hidden className="size-4" /> Newer
            </QuietButton>
            <QuietButton
              disabled={!q.data.nextCursor}
              onClick={() => setCursors((c) => [...c, q.data!.nextCursor!])}
            >
              Older <ChevronRight aria-hidden className="size-4" />
            </QuietButton>
          </div>
        </>
      )}

      <Dialog
        open={releasing !== null}
        title="Release this hold?"
        onClose={() => setReleasing(null)}
      >
        {releasing && <ReleaseConfirm row={releasing} onDone={() => setReleasing(null)} />}
      </Dialog>
    </>
  );
}

function ReleaseConfirm({ row, onDone }: { row: ReservationRow; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = useQueryClient();
  const release = async () => {
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/v1/reservations/${row.reservationId}/release`);
      await client.invalidateQueries({ queryKey: ['reservations'] });
      onDone();
    } catch (err) {
      setError(err instanceof ApiFailure ? `${err.code}: ${err.message}` : 'The release failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4 text-sm">
      <p>
        Reservation <span className="num font-medium">{shortId(row.reservationId)}</span> holds{' '}
        <span className="num">{row.units}</span> unit{row.units === 1 ? '' : 's'}. Releasing it
        returns them to stock at once.
      </p>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <QuietButton onClick={onDone}>Keep it</QuietButton>
        <ActionButton onClick={release} disabled={busy}>
          {busy ? 'Releasing…' : 'Release'}
        </ActionButton>
      </div>
    </div>
  );
}
