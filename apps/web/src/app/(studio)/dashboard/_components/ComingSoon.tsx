import { Sparkles } from 'lucide-react';

// v2 placeholder for nav slots whose wiring exists but whose UI is deferred (Promos, Analytics).
// Honest about what's already captured vs. what's coming, so the roadmap is visible in-product.
export function ComingSoon({ title, blurb }: { title: string; blurb: string }) {
  return (
    <div className="mx-auto mt-10 max-w-[520px] rounded-2xl border border-border bg-card p-8 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/15">
        <Sparkles className="h-6 w-6 text-primary" />
      </div>
      <h2 className="mb-2 text-xl font-bold">{title}</h2>
      <p className="text-sm text-muted-foreground">{blurb}</p>
      <span className="mt-5 inline-block rounded-full border border-primary/40 px-3 py-1 font-mono text-[11px] uppercase tracking-[0.08em] text-primary">
        Coming in v2
      </span>
    </div>
  );
}
