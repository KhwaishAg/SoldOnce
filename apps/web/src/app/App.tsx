import { Route, Routes } from 'react-router';
import { Allocation } from '../pages/Allocation';
import { ChaosLab } from '../pages/ChaosLab';
import { OrderDetail } from '../pages/OrderDetail';
import { Orders } from '../pages/Orders';
import { Overview } from '../pages/Overview';
import { Placeholder } from '../pages/Placeholder';
import { Reservations } from '../pages/Reservations';
import { Stock } from '../pages/Stock';
import { Shell } from './Shell';

export function App() {
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/orders/:id" element={<OrderDetail />} />
        <Route path="/allocation" element={<Allocation />} />
        <Route path="/stock" element={<Stock />} />
        <Route path="/reservations" element={<Reservations />} />
        <Route path="/chaos" element={<ChaosLab />} />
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
