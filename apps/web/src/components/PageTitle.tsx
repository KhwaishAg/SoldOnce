/** Page title: Geist Mono, uppercase, 0.06em tracking, with a short pill-shaped dash before it. */
export function PageTitle({ children, sub }: { children: string; sub?: string }) {
  return (
    <header className="mb-6">
      <h1 className="flex items-center gap-3 font-mono text-xl font-medium uppercase tracking-[0.06em]">
        <span aria-hidden className="inline-block h-1.5 w-6 rounded-full bg-action" />
        {children}
      </h1>
      {sub && <p className="mt-2 max-w-prose text-sm text-muted">{sub}</p>}
    </header>
  );
}
