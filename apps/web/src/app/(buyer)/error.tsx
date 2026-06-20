'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { isChunkLoadError, maybeReloadForChunk } from '@/lib/chunk-recovery';

// Buyer-surface error boundary. Converts a transient client exception into a recoverable view
// (instead of the app-wide white screen) and auto-reloads on a stale-chunk error after a deploy.
export default function BuyerError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const chunk = isChunkLoadError(error);

  useEffect(() => {
    console.error('Buyer surface error:', error);
    maybeReloadForChunk(error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-[640px] flex-col items-center justify-center px-6 text-center">
      <h2 className="text-xl font-bold tracking-[-0.01em]">
        {chunk ? 'Updating to the latest version…' : 'Something went wrong'}
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {chunk
          ? 'A new version was just released. Reloading to pick it up.'
          : 'This is usually a transient glitch — try again.'}
      </p>
      {!chunk && (
        <div className="mt-5 flex items-center gap-2.5">
          <button
            onClick={reset}
            className="rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            Try again
          </button>
          <Link
            href="/"
            className="rounded-full border border-border px-5 py-2.5 text-sm font-semibold transition-colors hover:bg-secondary"
          >
            Back to events
          </Link>
        </div>
      )}
    </div>
  );
}
