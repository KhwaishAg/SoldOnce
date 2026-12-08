import { Contour } from '../components/Contour';
import { EmptyState } from '../components/States';

/** Overview keeps the textured header band; the figures below it arrive in step 3. */
export function Overview() {
  return (
    <>
      <section className="relative -mx-4 -mt-6 mb-8 overflow-hidden bg-sidebar px-4 py-10 md:-mx-10 md:-mt-8 md:px-10">
        <Contour height={220} lines={10} seed={11} />
        <div className="relative">
          <h1 className="flex items-center gap-3 font-mono text-2xl font-medium uppercase tracking-[0.06em] text-sidebar-text">
            <span aria-hidden className="inline-block h-1.5 w-6 rounded-full bg-action" />
            Overview
          </h1>
          <p className="mt-2 max-w-prose text-sm text-sidebar-text/80">
            Stock, orders, unknown payments and replica health, read live from the API.
          </p>
        </div>
      </section>
      <EmptyState title="Not built yet">
        The stock bar, order states, open unknown payments, replica status and the last invariant
        report come in step 3 of the dashboard build order.
      </EmptyState>
    </>
  );
}
