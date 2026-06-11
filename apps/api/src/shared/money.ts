// Money is ALWAYS integer minor units (cents) — INV-5. Never floats, never trusted from
// the client. Amounts are computed server-side using these helpers.

export type Cents = number & { readonly __brand: 'Cents' };

export function cents(n: number): Cents {
  if (!Number.isInteger(n)) {
    throw new Error(`Money must be integer minor units (cents); got ${n}`);
  }
  return n as Cents;
}

export function sumCents(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0);
}

export function lineTotal(qty: number, unitPriceCents: number): number {
  return qty * unitPriceCents;
}

export function formatCents(amount: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount / 100);
}
