import { Boxes, FlaskConical, LayoutDashboard, ReceiptText, Route, Timer } from 'lucide-react';

/** The six screens of docs/UI.md 5, in the order an operator uses them. */
export const NAV = [
  { path: '/', label: 'Overview', Icon: LayoutDashboard },
  { path: '/orders', label: 'Orders', Icon: ReceiptText },
  { path: '/allocation', label: 'Allocation', Icon: Route },
  { path: '/stock', label: 'Stock', Icon: Boxes },
  { path: '/reservations', label: 'Reservations', Icon: Timer },
  { path: '/chaos', label: 'Chaos lab', Icon: FlaskConical },
] as const;
