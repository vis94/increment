'use client';

import { cn } from '@/lib/utils';

// Shared Studio (dark organizer surface) primitives. Tokens resolve against `.theme-studio`
// (set on the (studio) root layout) — lime `--primary`, dark `--card`/`--background`. Kept here so
// every dashboard section shares one visual language (matches docs/design/studio/*.html mockups).

export function Panel({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div className={cn('rounded-2xl border border-border bg-card p-5', className)}>{children}</div>
  );
}

export function PanelHeader({
  title,
  action,
  className,
}: {
  title: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-4 flex items-center justify-between', className)}>
      <h3 className="text-base font-bold">{title}</h3>
      {action}
    </div>
  );
}

// JetBrains-mono uppercase eyebrow label (KPI labels, table headers, section kickers).
export function Eyebrow({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-text-dim',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function StatCard({
  label,
  value,
  hint,
  hintTone = 'muted',
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  hintTone?: 'muted' | 'accent';
}) {
  return (
    <div className="rounded-2xl border border-border bg-card p-[18px]">
      <Eyebrow>{label}</Eyebrow>
      <div className="mt-2 text-[30px] font-extrabold leading-none tracking-[-0.02em]">{value}</div>
      {hint != null && (
        <div
          className={cn(
            'mt-1.5 text-xs',
            hintTone === 'accent' ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          {hint}
        </div>
      )}
    </div>
  );
}

type Tone = 'live' | 'draft' | 'past' | 'cancel' | 'neutral';

const PILL_TONES: Record<Tone, string> = {
  live: 'bg-primary/15 text-primary',
  draft: 'bg-secondary text-muted-foreground',
  past: 'bg-secondary text-text-dim',
  cancel: 'bg-destructive/15 text-destructive',
  neutral: 'bg-secondary text-muted-foreground',
};

export function Pill({
  tone = 'neutral',
  dot = false,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-[11px] py-1 text-[11px] font-semibold',
        PILL_TONES[tone],
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  );
}

// A capacity progress bar (sold / capacity) used in the Events table and inventory ledger.
export function CapacityBar({ pct }: { pct: number }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="mt-1.5 h-1 w-24 overflow-hidden rounded-full bg-secondary">
      <span className="block h-full rounded-full bg-primary" style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function Banner({
  tone = 'accent',
  title,
  body,
  action,
}: {
  tone?: 'accent' | 'warning';
  title: React.ReactNode;
  body?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'mb-[22px] flex items-center gap-3 rounded-xl border p-[14px_18px]',
        tone === 'accent'
          ? 'border-primary/30 bg-primary/10'
          : 'border-warning/30 bg-warning/10',
      )}
    >
      <div className="flex-1">
        <b className="font-semibold">{title}</b>
        {body && <p className="text-[13px] text-muted-foreground">{body}</p>}
      </div>
      {action}
    </div>
  );
}

// Primary (lime) and ghost action buttons matching the mockups.
export function StudioButton({
  variant = 'accent',
  className,
  type = 'button',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'accent' | 'ghost' | 'danger' }) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-[10px] px-4 py-2.5 text-sm font-bold transition-opacity disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'accent' && 'bg-primary text-primary-foreground hover:opacity-90',
        variant === 'ghost' && 'border border-border bg-card font-semibold text-foreground hover:border-text-dim',
        variant === 'danger' && 'border border-destructive/40 bg-destructive/10 font-semibold text-destructive hover:bg-destructive/20',
        className,
      )}
      {...props}
    />
  );
}

export function IconButton({
  className,
  title,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      title={title}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:border-text-dim hover:text-foreground',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function PageError({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <div className="mb-4 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
      {children}
    </div>
  );
}

export function PageNotice({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <div className="mb-4 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-sm text-primary">
      {children}
    </div>
  );
}

// ── Form primitives (dark) ───────────────────────────────────────────────────
const FIELD_CLS =
  'w-full rounded-[10px] border border-input bg-background px-3.5 py-2.5 text-sm outline-none transition-colors focus:border-primary disabled:opacity-60';

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-3">
      <label htmlFor={htmlFor} className="mb-1 block text-[13px] font-medium">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-[12px] text-text-dim">{hint}</p>}
    </div>
  );
}

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(FIELD_CLS, className)} {...props} />;
}

export function Textarea({ className, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(FIELD_CLS, className)} {...props} />;
}

export function Select({ className, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(FIELD_CLS, 'appearance-none', className)} {...props} />;
}

// Centered loading + empty states for panels.
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{label}</p>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}
