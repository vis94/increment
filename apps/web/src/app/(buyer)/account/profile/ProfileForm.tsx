'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/lib/useApi';
import { GENDER_OPTIONS, type Gender, type UserProfile } from '@/lib/types';
import { AccountTabs } from '../AccountTabs';

// Attendee profile + marketing preference center (Phase 6, §4.2). The marketing toggle is the
// account-level preference (consent at profile); per-organizer consent is captured separately.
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
      <h1>My account</h1>
      <AccountTabs />
      <h2>Profile</h2>
      {error && <p className="error">{error}</p>}
      {saved && <p className="success">Saved.</p>}
      {!profile ? (
        <p className="muted">Loading…</p>
      ) : (
        <div className="card" style={{ maxWidth: 480 }}>
          <label htmlFor="email">Email</label>
          <input id="email" value={profile.email} disabled />

          <label htmlFor="name">Name</label>
          <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />

          <label htmlFor="dob">Date of birth</label>
          <input id="dob" type="date" value={dateOfBirth} onChange={(e) => setDateOfBirth(e.target.value)} />

          <label htmlFor="gender">Gender</label>
          <select id="gender" value={gender} onChange={(e) => setGender(e.target.value as Gender | '')}>
            <option value="">— select —</option>
            {GENDER_OPTIONS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
            <input
              type="checkbox"
              checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)}
            />
            Email me about new events and offers
          </label>

          <div style={{ marginTop: '1rem' }}>
            <button className="btn" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
