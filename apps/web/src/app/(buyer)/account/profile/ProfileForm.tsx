'use client';

import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { GENDER_OPTIONS, type Gender, type UserProfile } from '@/lib/types';
import { DateOfBirthPicker } from '@/components/DateOfBirthPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AccountHeader } from '../AccountTabs';

const SELECT =
  'w-full appearance-none rounded-xl border border-input bg-background pl-3.5 pr-9 py-2.5 text-sm text-foreground outline-none transition-colors focus:border-ring';

// Attendee profile + marketing preference center (Phase 6, §4.2). The marketing toggle is the
// account-level preference; per-organizer consent is captured separately (HR-9).
export function ProfileForm() {
  const api = useApi();
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [name, setName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [gender, setGender] = useState<Gender | ''>('');
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<UserProfile>('GET', '/me/profile')
      .then((p) => {
        setProfile(p);
        setName(p.name ?? '');
        setDateOfBirth(p.dateOfBirth ?? '');
        setGender(p.gender ?? '');
        setMarketingConsent(p.marketingConsent);
      })
      .catch((e) => setError((e as Error).message));
  }, [api]);

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const p = await api<UserProfile>('PATCH', '/me/profile', {
        name,
        dateOfBirth: dateOfBirth || null,
        gender: gender || null,
        marketingConsent,
      });
      setProfile(p);
      setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <AccountHeader />

      {error && (
        <p className="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {!profile ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : (
        <div className="max-w-[480px] rounded-2xl border border-border bg-card p-6 shadow-sm">
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="email">Email</Label>
              <Input id="email" value={profile.email} disabled />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
              />
            </div>

            <div className="grid gap-1.5">
              <Label>Date of birth</Label>
              <DateOfBirthPicker value={dateOfBirth} onChange={setDateOfBirth} />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="gender">Gender</Label>
              <div className="relative">
                <select
                  id="gender"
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
              <span className="text-sm leading-snug">Email me about new events and offers I’ll love.</span>
            </label>
          </div>

          <div className="mt-6 flex items-center gap-3">
            <Button onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
            {saved && <span className="text-sm font-medium text-success">Saved.</span>}
          </div>
        </div>
      )}
    </>
  );
}
