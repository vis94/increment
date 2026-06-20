'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { RotateCcw } from 'lucide-react';

// Segment error boundary for the whole organizer dashboard. Any uncaught client exception in a
// dashboard route renders this (instead of the app-wide "Application error" white screen), with a
// Try-again reset and a safe link home. Keeps a transient render/navigation glitch recoverable.
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surfaces in the browser console (and any wired error tracker) for diagnosis.
    console.error('Studio dashboard error:', error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <h2 className="text-lg font-bold">Something went wrong loading this view.</h2>
      <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
        This is usually a transient glitch. Try again — your data is safe.
      </p>
      <div className="mt-5 flex items-center gap-2.5">
        <button
          onClick={reset}
          className="inline-flex items-center gap-2 rounded-[10px] bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground hover:opacity-90"
        >
          <RotateCcw className="h-4 w-4" /> Try again
        </button>
        <Link
          href="/dashboard"
          className="rounded-[10px] border border-border bg-card px-4 py-2.5 text-sm font-semibold hover:border-text-dim"
        >
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
