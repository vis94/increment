import ScanClient from './ScanClient';

// Offline-capable door scanner (ADR-009). Public route — it authenticates to the API with an
// event-scoped scan TOKEN (ADR-008), not a Clerk cookie, so it stays outside the protected
// middleware matcher. All logic is client-side; this server component is just the shell.
export const metadata = { title: 'Door scanner · Increment' };

export default function ScanPage() {
  return <ScanClient />;
}
