import { Menu, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { NavLink, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { Contour } from '../components/Contour';
import { ThemeSwitch } from '../components/ThemeSwitch';
import { DURATION, EASE } from '../lib/motion';
import { NAV } from './nav';

function Brand() {
  return (
    <div className="font-mono text-sm font-semibold uppercase tracking-[0.18em] text-sidebar-text">
      Sold<span className="text-action">Once</span>
      <span className="ml-2 font-normal normal-case tracking-normal text-sidebar-text/70">
        operations
      </span>
    </div>
  );
}

function Nav({ onPick }: { onPick?: () => void }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {NAV.map(({ path, label, Icon }) => (
        <NavLink
          key={path}
          to={path}
          end={path === '/'}
          onClick={onPick}
          className={({ isActive }) =>
            `pressable flex items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-sm ${
              isActive
                ? 'bg-sidebar-text text-sidebar font-medium'
                : 'text-sidebar-text/85 hover:bg-white/10 hover:text-sidebar-text'
            }`
          }
        >
          <Icon aria-hidden className="size-4" />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * The frame around every screen: a dark textured sidebar with navigation and the theme switch,
 * and the page area. On narrow screens the sidebar becomes a top bar with a menu.
 */
export function Shell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <aside className="relative hidden w-60 shrink-0 flex-col gap-8 overflow-hidden bg-sidebar p-5 md:flex">
        <Contour height={900} />
        <div className="relative flex h-full flex-col gap-8">
          <Brand />
          <Nav />
          <div className="mt-auto">
            <ThemeSwitch />
          </div>
        </div>
      </aside>

      <header className="relative flex items-center justify-between overflow-hidden bg-sidebar px-4 py-3 md:hidden">
        <Contour height={120} lines={6} />
        <div className="relative">
          <Brand />
        </div>
        <button
          className="pressable relative rounded-[var(--radius-control)] p-2 text-sidebar-text"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X className="size-5" /> : <Menu className="size-5" />}
        </button>
      </header>
      <AnimatePresence>
        {open && (
          <motion.div
            className="relative flex flex-col gap-4 overflow-hidden bg-sidebar px-4 pb-4 md:hidden"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: DURATION.overlay, ease: EASE }}
          >
            <Nav onPick={() => setOpen(false)} />
            <ThemeSwitch />
          </motion.div>
        )}
      </AnimatePresence>

      <main className="min-w-0 flex-1 px-4 py-6 md:px-10 md:py-8">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={location.pathname}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DURATION.page, ease: EASE }}
          >
            {children}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}
