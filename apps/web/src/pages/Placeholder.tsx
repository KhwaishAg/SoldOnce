import { PageTitle } from '../components/PageTitle';
import { EmptyState } from '../components/States';

/** A screen that is not built yet. It says so plainly and shows no made-up numbers. */
export function Placeholder({ title, sub, step }: { title: string; sub: string; step: number }) {
  return (
    <>
      <PageTitle sub={sub}>{title}</PageTitle>
      <EmptyState title="Not built yet">
        This screen comes in step {step} of the dashboard build order (docs/UI.md 8). Until then it
        shows nothing rather than invented data.
      </EmptyState>
    </>
  );
}
