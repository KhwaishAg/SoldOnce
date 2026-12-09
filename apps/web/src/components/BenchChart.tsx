import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BenchSet } from '../lib/api';

const METHODS = [
  { key: 'perLineGreedy', label: 'Nearest per line' },
  { key: 'setCoverGreedy', label: 'Set-cover greedy' },
  { key: 'ours', label: 'Ours (search)' },
  { key: 'exhaustive', label: 'Exhaustive' },
] as const;

/** Average shipments per order for each method, from the harness benchmark (real API runs). */
export function BenchChart({ set }: { set: BenchSet }) {
  const data = METHODS.map((m) => ({
    name: m.label,
    value: set.avgShipments[m.key],
    ours: m.key === 'ours',
  }));
  return (
    <div className="h-48 w-full">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 16, right: 8, left: -16, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="name"
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            cursor={{ fill: 'var(--surface-2)' }}
            contentStyle={{
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              fontSize: 12,
            }}
            formatter={(v) => [`${v} shipments per order`, '']}
          />
          <Bar
            dataKey="value"
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
            shape={(p: unknown) => <ColouredBar {...(p as BarShape)} />}
          >
            <LabelList
              dataKey="value"
              position="top"
              style={{ fontSize: 11, fill: 'var(--text)' }}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface BarShape {
  x: number;
  y: number;
  width: number;
  height: number;
  payload: { ours: boolean };
}

function ColouredBar({ x, y, width, height, payload }: BarShape) {
  return (
    <rect
      x={x}
      y={y}
      width={width}
      height={height}
      rx={4}
      fill={payload.ours ? 'var(--accent-text)' : 'var(--data-sellable)'}
    />
  );
}
