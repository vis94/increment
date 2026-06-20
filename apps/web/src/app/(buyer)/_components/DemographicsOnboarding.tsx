'use client';

import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/nextjs';
import { Check, X } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { GENDER_OPTIONS, type Gender, type UserProfile } from '@/lib/types';
import { DateOfBirthPicker } from '@/components/DateOfBirthPicker';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';

// Post-signup demographics capture (attendees). Shown once a signed-in attendee has no demographics
// yet — right after they create an account — so we capture age/gender + marketing consent EARLY
// (can't-backfill; powers event analytics + targeted marketing). Skippable but prominent: dismissing
// suppresses it for a week; the same fields also live on the profile page. Only rendered inside
// ClerkProvider (the buyer layout gates it), so the Clerk hook is always safe here.
//
// DOB/gender/consent are written to OUR users table via PATCH /me/profile (Clerk holds auth only).

const SKIP_KEY = 'inc_demo_prompt_skipped_at';
const SKIP_WINDOW_MS = 7 * 24 * 3600 * 1000;

function recentlySkipped(): boolean {
  try {
    const v = localStorage.getItem(SKIP_KEY);
    if (!v) return false;
    const t = Number.parseInt(v, 10);
    return Number.isFinite(t) && Date.now() - t < SKIP_WINDOW_MS;
  } catch {
    return false;
  }
}

const SELECT =
  'w-full appearance-none rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-ring';

export function DemographicsOnboarding() {
  const { isLoaded, isSignedIn } = useUser();
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState<Gender | ''>('');
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || recentlySkipped()) return;
    let cancelled = false;
    api<UserProfile>('GET', '/me/profile')
      .then((p) => {
        if (!cancelled && p.dateOfBirth == null && p.gender == null) {
          setMarketingConsent(p.marketingConsent);
          setOpen(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, api]);

  // Dialog niceties: lock body scroll, move focus into the panel, close on Escape.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') skip();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function skip() {
    try {
      localStorage.setItem(SKIP_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    setOpen(false);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api<UserProfile>('PATCH', '/me/profile', {
        dateOfBirth: dateOfBirth || null,
        gender: gender || null,
        marketingConsent,
      });
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  const nothingEntered = !dateOfBirth && !gender;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 p-4 backdrop-blur-sm animate-in fade-in-0 duration-200"
      onMouseDown={skip}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="demo-title"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] rounded-2xl border border-border bg-card p-6 shadow-xl outline-none animate-in fade-in-0 zoom-in-95 duration-200"
      >
        <div className="flex items-start justify-between">
          <Badge variant="accent" className="uppercase">
            Welcome
          </Badge>
          <button
            onClick={skip}
            aria-label="Close"
            className="-mr-1 -mt-1 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <h2 id="demo-title" className="mt-3 text-xl font-extrabold tracking-[-0.02em]">
          Tell us a bit about you
        </h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          This helps us recommend events you’ll actually want — and lets organizers understand who’s
          coming. You can change or remove it anytime in your profile.
        </p>

        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}

        <div className="mt-5 space-y-4">
          <div className="grid gap-1.5">
            <Label>Date of birth</Label>
            <DateOfBirthPicker value={dateOfBirth} onChange={setDateOfBirth} />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="onb-gender">Gender</Label>
            <div className="relative">
              <select
                id="onb-gender"
                value={gender}
                onChange={(e) => setGender(e.target.value as Gender | '')}
                className={SELECT}
              >
                <option value="">— select —</option>
                {GENDER_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
              <svg
                className="pointer-events-none absolute right-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden
              >
                <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 transition-colors hover:bg-secondary/50">
            <span className="relative mt-0.5 flex size-[18px] shrink-0 items-center justify-center">
              <input
                type="checkbox"
                checked={marketingConsent}
                onChange={(e) => setMarketingConsent(e.target.checked)}
                className="peer size-[18px] cursor-pointer appearance-none rounded-[5px] border border-input bg-background transition-colors checked:border-foreground checked:bg-foreground"
              />
              <Check className="pointer-events-none absolute size-3 text-background opacity-0 peer-checked:opacity-100" />
            </span>
            <span className="text-sm leading-snug">
              Email me about new events and offers I’ll love.
            </span>
          </label>
        </div>

        <div className="mt-6 flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={skip}>
            Skip for now
          </Button>
          <Button onClick={save} disabled={busy || nothingEntered}>
            {busy ? 'Saving…' : 'Save & continue'}
          </Button>
        </div>
      </div>
    </div>
  );
}
