import { cn } from '@/lib/utils';

// Loading state per docs/frontend.md §4 — skeletons, never layout-shifting spinners on content.
function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      className={cn('animate-pulse rounded-md bg-secondary', className)}
      {...props}
    />
  );
}

export { Skeleton };
