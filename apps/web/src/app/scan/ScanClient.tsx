'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { getConfig, setConfig, allPending, getKeys, getRevocations, type ScannerConfig } from '../../lib/scanner/db';
import { flushPending, handleScan, syncDown, type ScanOutcome } from '../../lib/scanner/scanner';

interface Entry extends ScanOutcome {
  at: number;
}

const COLORS: Record<string, string> = {
  ADMITTED: '#0a7d2c',
  DUPLICATE: '#b25e00',
  REVOKED: '#a11',
  INVALID: '#a11',
};

// Read config from the URL on first load: ?org=&event=&device= in the query, and the scan token
// in the FRAGMENT (#token=…) so it never hits a server log.
function configFromUrl(): ScannerConfig | null {
  if (typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const orgId = q.get('org');
  const eventId = q.get('event');
  const token = hash.get('token') ?? q.get('token');
  if (orgId && eventId && token) return { orgId, eventId, token };
  return null;
}

export default function ScanClient() {
  const [cfg, setCfg] = useState<ScannerConfig | null>(null);
  const [device, setDevice] = useState('gate-1');
  const [outcome, setOutcome] = useState<Entry | null>(null);
  const [recent, setRecent] = useState<Entry[]>([]);
  const [status, setStatus] = useState({ online: true, keys: 0, revoked: 0, pending: 0 });
  const [scanning, setScanning] = useState(false);
  const [manual, setManual] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  // Bootstrap config (URL → IndexedDB), register the service worker, wire online/offline.
  useEffect(() => {
    (async () => {
      const fromUrl = configFromUrl();
      if (fromUrl) await setConfig(fromUrl);
      const c = fromUrl ?? (await getConfig()) ?? null;
      setCfg(c ?? null);
      if (c) await refresh(c);
      setStatus((s) => ({ ...s, online: navigator.onLine }));
    })();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    const on = () => setStatus((s) => ({ ...s, online: true }));
    const off = () => setStatus((s) => ({ ...s, online: false }));
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When connectivity returns, reconcile queued scans and refresh keys/revocations.
  useEffect(() => {
    if (status.online && cfg) void refresh(cfg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.online]);

  async function refresh(c: ScannerConfig) {
    if (navigator.onLine) {
      await flushPending(c);
      await syncDown(c);
    }
    setStatus({
      online: navigator.onLine,
      keys: (await getKeys())?.length ?? 0,
      revoked: (await getRevocations())?.length ?? 0,
      pending: (await allPending()).length,
    });
  }

  const onCode = useCallback(
    async (code: string) => {
      if (!cfg) return;
      const now = Date.now();
      if (code === lastRef.current.code && now - lastRef.current.at < 3000) return; // debounce repeats
      lastRef.current = { code, at: now };
      const res = await handleScan(code, cfg, device);
      const entry: Entry = { ...res, at: now };
      setOutcome(entry);
      setRecent((r) => [entry, ...r].slice(0, 12));
      setStatus((s) => ({ ...s, pending: 0 })); // refreshed below
      if (cfg) void allPending().then((p) => setStatus((s) => ({ ...s, pending: p.length })));
      if (navigator.vibrate) navigator.vibrate(res.result === 'ADMITTED' ? 60 : [40, 40, 40]);
    },
    [cfg, device],
  );

  async function startCamera() {
    if (!videoRef.current) return;
    const reader = new BrowserMultiFormatReader();
    try {
      controlsRef.current = await reader.decodeFromVideoDevice(undefined, videoRef.current, (result) => {
        if (result) void onCode(result.getText());
      });
      setScanning(true);
    } catch {
      setScanning(false);
    }
  }
  function stopCamera() {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
  }
  useEffect(() => () => controlsRef.current?.stop(), []);

  if (!cfg) return <SetupForm onSaved={(c) => { void setConfig(c).then(() => { setCfg(c); void refresh(c); }); }} />;

  return (
    <div style={{ maxWidth: 560, margin: '0 auto', padding: 16, fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <strong>Door scanner</strong>
        <span style={{ fontSize: 13, color: status.online ? '#0a7d2c' : '#b25e00' }}>
          {status.online ? '● online' : '○ offline'} · keys {status.keys} · revoked {status.revoked} · queued {status.pending}
        </span>
      </header>

      {outcome && (
        <div
          role="status"
          style={{
            background: COLORS[outcome.result],
            color: '#fff',
            padding: '20px 16px',
            borderRadius: 12,
            marginBottom: 12,
          }}
        >
          <div style={{ fontSize: 28, fontWeight: 700 }}>{outcome.result}</div>
          {outcome.detail && <div style={{ opacity: 0.9 }}>{outcome.detail}</div>}
          {outcome.ticketId && <div style={{ fontFamily: 'monospace', fontSize: 12, opacity: 0.85 }}>{outcome.ticketId}</div>}
          {!outcome.online && <div style={{ fontSize: 12, opacity: 0.85 }}>verified offline</div>}
        </div>
      )}

      <video ref={videoRef} style={{ width: '100%', borderRadius: 12, background: '#000', aspectRatio: '4/3' }} muted playsInline />
      <div style={{ display: 'flex', gap: 8, margin: '8px 0' }}>
        {scanning ? (
          <button onClick={stopCamera} style={btn}>Stop camera</button>
        ) : (
          <button onClick={startCamera} style={btnPrimary}>Start camera</button>
        )}
        <input
          aria-label="gate label"
          value={device}
          onChange={(e) => setDevice(e.target.value)}
          style={{ ...input, width: 110 }}
        />
      </div>

      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', color: '#555' }}>Enter a code manually</summary>
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="paste QR token" style={{ ...input, flex: 1 }} />
          <button onClick={() => { if (manual.trim()) { void onCode(manual.trim()); setManual(''); } }} style={btn}>Check</button>
        </div>
      </details>

      <h3 style={{ fontSize: 14, color: '#555', marginTop: 20 }}>Recent</h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {recent.map((e, i) => (
          <li key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #eee', fontSize: 13 }}>
            <span style={{ color: COLORS[e.result], fontWeight: 600 }}>{e.result}</span>
            <span style={{ fontFamily: 'monospace', color: '#888' }}>{e.ticketId?.slice(0, 8) ?? '—'}</span>
            <span style={{ color: '#aaa' }}>{new Date(e.at).toLocaleTimeString()}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SetupForm({ onSaved }: { onSaved: (c: ScannerConfig) => void }) {
  const [orgId, setOrgId] = useState('');
  const [eventId, setEventId] = useState('');
  const [token, setToken] = useState('');
  return (
    <div style={{ maxWidth: 420, margin: '40px auto', padding: 16, fontFamily: 'system-ui, sans-serif' }}>
      <h2>Set up scanner</h2>
      <p style={{ color: '#666', fontSize: 14 }}>
        Paste the scan link from the organizer, or enter the organization id, event id, and scan token.
      </p>
      <label style={lbl}>Organization id<input style={input} value={orgId} onChange={(e) => setOrgId(e.target.value)} /></label>
      <label style={lbl}>Event id<input style={input} value={eventId} onChange={(e) => setEventId(e.target.value)} /></label>
      <label style={lbl}>Scan token<input style={input} value={token} onChange={(e) => setToken(e.target.value)} placeholder="scan_…" /></label>
      <button
        style={{ ...btnPrimary, marginTop: 12 }}
        disabled={!orgId || !eventId || !token}
        onClick={() => onSaved({ orgId: orgId.trim(), eventId: eventId.trim(), token: token.trim() })}
      >
        Save & start
      </button>
    </div>
  );
}

const input: React.CSSProperties = { padding: '8px 10px', border: '1px solid #ccc', borderRadius: 8, fontSize: 14 };
const lbl: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, margin: '10px 0', fontSize: 13, color: '#444' };
const btn: React.CSSProperties = { padding: '8px 14px', borderRadius: 8, border: '1px solid #ccc', background: '#fff', cursor: 'pointer' };
const btnPrimary: React.CSSProperties = { ...btn, background: '#111', color: '#fff', border: '1px solid #111' };
