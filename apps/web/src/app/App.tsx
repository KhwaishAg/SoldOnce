import { Route, Routes } from 'react-router';
import { OrderDetail } from '../pages/OrderDetail';
import { Orders } from '../pages/Orders';
import { Overview } from '../pages/Overview';
import { Placeholder } from '../pages/Placeholder';
import { Shell } from './Shell';

export function App() {
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/orders/:id" element={<OrderDetail />} />
        <Route
          path="/allocation"
          element={
            <Placeholder
              title="Allocation"
              step={4}
              sub="Chosen nodes, rejected plans and the algorithm comparison."
            />
          }
        />
        <Route
          path="/stock"
          element={
            <Placeholder title="Stock" step={5} sub="Every SKU at every node, with its ledger." />
          }
        />
        <Route
          path="/reservations"
          element={
            <Placeholder title="Reservations" step={5} sub="Open holds with live countdowns." />
          }
        />
        <Route
          path="/chaos"
          element={
            <Placeholder
              title="Chaos lab"
              step={6}
              sub="Payment modes, harness commands and their results."
            />
          }
        />
        <Route
          path="*"
          element={
            <Placeholder title="Not found" step={1} sub="There is no screen at this address." />
          }
        />
      </Routes>
    </Shell>
  );
}
