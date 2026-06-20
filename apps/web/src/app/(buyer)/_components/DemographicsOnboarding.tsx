'use client';

import { useEffect, useState } from 'react';
import { useUser } from '@clerk/nextjs';
import { useApi } from '@/lib/useApi';
import { GENDER_OPTIONS, type Gender, type UserProfile } from '@/lib/types';

// Post-signup demographics capture (attendees). Shown once a signed-in attendee has no demographics
// yet — right after they create an account — so we capture age/gender + marketing consent EARLY
// (can't-backfill; powers event analytics + targeted marketing). Skippable but prominent: "Skip for
// now" suppresses it for a week; the same fields also live on the profile page. Only rendered inside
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

export function DemographicsOnboarding() {
  const { isLoaded, isSignedIn } = useUser();
  const api = useApi();
  const [open, setOpen] = useState(false);
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState<Gender | ''>('');
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || recentlySkipped()) return;
    let cancelled = false;
    api<UserProfile>('GET', '/me/profile')
      .then((p) => {
        // Show only if they haven't given either demographic yet.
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-[440px] rounded-2xl border border-border bg-card p-6 shadow-xl">
        <h2 className="text-xl font-extrabold tracking-[-0.02em]">Tell us a bit about you</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          This helps us recommend events you’ll actually want — and lets organizers understand who’s
          coming. You can change or remove it anytime in your profile.
        </p>

        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}

        <div className="mt-5 space-y-4">
          <div className="grid gap-1.5">
            <label htmlFor="onb-dob" className="text-[13px] font-medium">
              Date of birth
            </label>
            <input
              id="onb-dob"
              type="date"
              value={dateOfBirth}
              onChange={(e) => setDateOfBirth(e.target.value)}
              className="w-full rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus:border-ring"
            />
          </div>

          <div className="grid gap-1.5">
            <label htmlFor="onb-gender" className="text-[13px] font-medium">
              Gender
            </label>
            <select
              id="onb-gender"
              value={gender}
              onChange={(e) => setGender(e.target.value as Gender | '')}
              className="w-full rounded-xl border border-input bg-background px-3.5 py-2.5 text-sm outline-none focus:border-ring"
            >
              <option value="">— select —</option>
              {GENDER_OPTIONS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)}
              className="mt-0.5"
            />
            <span>Email me about new events and offers I’ll love.</span>
          </label>
        </div>

        <div className="mt-6 flex items-center justify-between gap-3">
          <button
            onClick={skip}
            className="text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            Skip for now
          </button>
          <button
            onClick={save}
            disabled={busy || nothingEntered}
            className="rounded-full bg-foreground px-5 py-2.5 text-sm font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
