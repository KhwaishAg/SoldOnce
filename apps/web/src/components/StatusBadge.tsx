import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Circle,
  Clock,
  CreditCard,
  HelpCircle,
  PackageCheck,
  Undo2,
  XCircle,
} from 'lucide-react';

type Tone = 'success' | 'danger' | 'warning' | 'info' | 'neutral';

/** Every state has a word and an icon, never colour alone (docs/UI.md 2). */
export const STATES: Record<string, { label: string; tone: Tone; Icon: typeof Circle }> = {
  STARTED: { label: 'Started', tone: 'neutral', Icon: Circle },
  PAYMENT_PENDING: { label: 'Paying', tone: 'info', Icon: Clock },
  PAYMENT_UNKNOWN: { label: 'Payment unknown', tone: 'warning', Icon: HelpCircle },
  NEEDS_REVIEW: { label: 'Needs review', tone: 'warning', Icon: AlertTriangle },
  PAID: { label: 'Paid', tone: 'info', Icon: CreditCard },
  ALLOCATED: { label: 'Allocated', tone: 'info', Icon: PackageCheck },
  CONFIRMED: { label: 'Confirmed', tone: 'success', Icon: CheckCircle2 },
  PAYMENT_DECLINED: { label: 'Declined', tone: 'danger', Icon: Ban },
  COMPENSATING: { label: 'Undoing', tone: 'warning', Icon: Undo2 },
  FAILED: { label: 'Failed', tone: 'danger', Icon: XCircle },
};

/** Display order for filters. */
export const STATE_ORDER = [
  'PAYMENT_PENDING',
  'PAYMENT_UNKNOWN',
  'NEEDS_REVIEW',
  'PAID',
  'ALLOCATED',
  'COMPENSATING',
  'CONFIRMED',
  'PAYMENT_DECLINED',
  'FAILED',
];

export const TONE_TEXT: Record<Tone, string> = {
  success: 'text-success',
  danger: 'text-danger',
  warning: 'text-warning',
  info: 'text-info',
  neutral: 'text-muted',
};

export const TONE_FILL: Record<Tone, string> = {
  success: 'var(--success)',
  danger: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--info)',
  neutral: 'var(--text-muted)',
};

export function StatusBadge({ state }: { state: string }) {
  const meta = STATES[state] ?? { label: state, tone: 'neutral' as Tone, Icon: Circle };
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium ${TONE_TEXT[meta.tone]}`}
    >
      <meta.Icon aria-hidden className="size-3.5" />
      {meta.label}
    </span>
  );
}
