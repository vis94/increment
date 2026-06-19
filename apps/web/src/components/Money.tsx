import { formatCents } from '@/lib/money';
import { cn } from '@/lib/utils';

// Display-only money (INV-5): renders server-computed integer cents via the shared formatter.
// The UI never computes totals/fees — it only formats what the API returns.
export function Money({
  cents,
  currency = 'USD',
  className,
}: {
  cents: number;
  currency?: string;
  className?: string;
}) {
  return (
    <span className={cn('tabular-nums', className)}>{formatCents(cents, currency)}</span>
  );
}
