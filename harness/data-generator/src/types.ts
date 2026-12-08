export interface ProductRow {
  sku: string;
  name: string;
  priceMinor: number;
}

export interface NodeRow {
  id: string;
  type: 'WAREHOUSE' | 'STORE';
  lat: number;
  lng: number;
}

export interface InventoryRow {
  sku: string;
  nodeId: string;
  initialQty: number;
  safetyStock: number;
}

export interface CustomerRow {
  id: string;
  lat: number;
  lng: number;
}

export interface Dataset {
  products: ProductRow[];
  nodes: NodeRow[];
  inventory: InventoryRow[];
  customers: CustomerRow[];
}

export interface Fixture extends Omit<Dataset, 'customers'> {
  name: string;
  description: string;
  customer: { lat: number; lng: number };
  expected: string;
}
