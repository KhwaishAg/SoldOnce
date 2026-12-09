import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { DURATION, EASE } from '../lib/motion';

function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
}

function useFocusOnOpen(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  return ref;
}

/** A panel that slides in from the right (200 ms, slide and fade). Escape or the backdrop closes it. */
export function Drawer({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEscape(open, onClose);
  const ref = useFocusOnOpen(open);
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-40">
          <motion.div
            className="absolute inset-0 bg-black/40"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DURATION.overlay, ease: EASE }}
          />
          <motion.div
            ref={ref}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col bg-surface shadow-xl outline-none"
            initial={{ x: 24, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 24, opacity: 0 }}
            transition={{ duration: DURATION.overlay, ease: EASE }}
          >
            <header className="flex items-center justify-between border-b border-border px-5 py-4">
              <h2 className="font-mono text-sm uppercase tracking-[0.06em]">{title}</h2>
              <button
                aria-label="Close"
                onClick={onClose}
                className="pressable rounded-[var(--radius-control)] p-1 hover:bg-surface-2"
              >
                <X className="size-4" />
              </button>
            </header>
            <div className="flex-1 overflow-y-auto p-5">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

/** A centred dialog (200 ms, fade and 4 px rise). */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEscape(open, onClose);
  const ref = useFocusOnOpen(open);
  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div
            className="absolute inset-0 bg-black/40"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DURATION.overlay, ease: EASE }}
          />
          <motion.div
            ref={ref}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            className="relative w-full max-w-sm rounded-[var(--radius-panel)] border border-border bg-surface p-5 shadow-xl outline-none"
            initial={{ y: 4, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 4, opacity: 0 }}
            transition={{ duration: DURATION.overlay, ease: EASE }}
          >
            <h2 className="mb-4 font-mono text-sm uppercase tracking-[0.06em]">{title}</h2>
            {children}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

/** The main action: a pill, coral with dark text (never white on coral). */
export function ActionButton(props: {
  onClick?: () => void;
  type?: 'button' | 'submit';
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type={props.type ?? 'button'}
      onClick={props.onClick}
      disabled={props.disabled}
      className="pressable rounded-full bg-action px-4 py-2 text-sm font-medium text-on-action hover:brightness-95 disabled:opacity-50"
    >
      {props.children}
    </button>
  );
}

export function QuietButton(props: {
  onClick?: () => void;
  disabled?: boolean;
  children: ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      onClick={props.onClick}
      disabled={props.disabled}
      className="pressable inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface px-2.5 py-1 text-xs hover:bg-surface-2 disabled:opacity-40"
    >
      {props.children}
    </button>
  );
}
