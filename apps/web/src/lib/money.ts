// Display-only formatting. All money STAYS integer cents end-to-end (INV-5); the UI never
// computes prices — it renders what the server returns.
export function formatCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}
