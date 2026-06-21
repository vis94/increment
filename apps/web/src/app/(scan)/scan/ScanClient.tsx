'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  Camera,
  CameraOff,
  Check,
  ChevronDown,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import {
  getConfig,
  setConfig,
  allPending,
  getKeys,
  getRevocations,
  type ScannerConfig,
} from '@/lib/scanner/db';
import { flushPending, handleScan, syncDown, type ScanOutcome } from '@/lib/scanner/scanner';
import { cn } from '@/lib/utils';

interface Entry extends ScanOutcome {
  at: number;
}

// Result → big glanceable banner styling (door staff read this at arm's length, in low light).
const RESULT: Record<string, { wrap: string; text: string; label: string; Icon: typeof Check }> = {
  ADMITTED: { wrap: 'bg-success text-success-foreground', text: 'text-success', label: 'Admitted', Icon: Check },
  DUPLICATE: { wrap: 'bg-warning text-warning-foreground', text: 'text-warning', label: 'Already scanned', Icon: AlertTriangle },
  REVOKED: { wrap: 'bg-destructive text-destructive-foreground', text: 'text-destructive', label: 'Revoked', Icon: Ban },
  INVALID: { wrap: 'bg-destructive text-destructive-foreground', text: 'text-destructive', label: 'Invalid', Icon: X },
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
  const [showManual, setShowManual] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  useEffect(() => {
    (async () => {
      const fromUrl = configFromUrl();
      if (fromUrl) await setConfig(fromUrl);
      const c = fromUrl ?? (await getConfig()) ?? null;
      setCfg(c ?? null);
      if (c) await refresh(c);
      setStatus((s) => ({ ...s, online: navigator.onLine }));
    })();
    // Scope the SW to /scan so it never controls (or caches) the rest of the app.
    if ('serviceWorker' in navigator)
      navigator.serviceWorker.register('/sw.js', { scope: '/scan' }).catch(() => {});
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
      if (code === lastRef.current.code && now - lastRef.current.at < 3000) return;
      lastRef.current = { code, at: now };
      const res = await handleScan(code, cfg, device);
      const entry: Entry = { ...res, at: now };
      setOutcome(entry);
      setRecent((r) => [entry, ...r].slice(0, 12));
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

  if (!cfg) {
    return (
      <SetupForm
        onSaved={(c) => {
          void setConfig(c).then(() => {
            setCfg(c);
            void refresh(c);
          });
        }}
      />
    );
  }

  const r = outcome ? RESULT[outcome.result] : null;

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col px-4 pb-6 pt-4">
      {/* Status bar */}
      <header className="mb-3 flex items-center justify-between">
        <span className="text-[15px] font-bold tracking-[-0.01em]">Door scanner</span>
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          {status.online ? (
            <Wifi className="size-3.5 text-success" />
          ) : (
            <WifiOff className="size-3.5 text-warning" />
          )}
          {status.online ? 'online' : 'offline'} · keys {status.keys} · rev {status.revoked} · queued{' '}
          {status.pending}
        </span>
      </header>

      {/* Big glanceable result banner */}
      {r && outcome && (
        <div role="status" className={cn('mb-4 rounded-2xl px-5 py-6', r.wrap)}>
          <div className="flex items-center gap-3">
            <r.Icon className="size-9" strokeWidth={2.5} />
            <div className="text-4xl font-extrabold uppercase tracking-[-0.02em]">{r.label}</div>
          </div>
          {outcome.detail && <div className="mt-1.5 text-sm font-medium opacity-90">{outcome.detail}</div>}
          {outcome.ticketId && (
            <div className="mt-1 font-mono text-[12px] opacity-80">{outcome.ticketId}</div>
          )}
          {!outcome.online && <div className="mt-1 text-[12px] opacity-80">✓ verified offline</div>}
        </div>
      )}

      {/* Camera viewport with an aiming frame */}
      <div className="relative aspect-[3/4] w-full overflow-hidden rounded-2xl border border-border bg-black">
        <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
        {!scanning && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground">
            <CameraOff className="size-8" />
            <span className="text-sm">Camera off</span>
          </div>
        )}
        {/* corner brackets */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="relative size-48">
            {(['left-0 top-0 border-l-2 border-t-2', 'right-0 top-0 border-r-2 border-t-2', 'left-0 bottom-0 border-l-2 border-b-2', 'right-0 bottom-0 border-r-2 border-b-2'] as const).map(
              (pos, i) => (
                <span key={i} className={cn('absolute size-7 rounded-[3px] border-primary', pos)} />
              ),
            )}
          </div>
        </div>
      </div>

      {/* Big primary control */}
      <button
        onClick={scanning ? stopCamera : startCamera}
        className={cn(
          'mt-3 flex h-14 items-center justify-center gap-2 rounded-2xl text-base font-bold transition-opacity',
          scanning
            ? 'border border-border bg-card text-foreground'
            : 'bg-primary text-primary-foreground hover:opacity-90',
        )}
      >
        {scanning ? <CameraOff className="size-5" /> : <Camera className="size-5" />}
        {scanning ? 'Stop camera' : 'Start camera'}
      </button>

      <div className="mt-3 flex items-center gap-2">
        <label className="flex flex-1 items-center gap-2 rounded-xl border border-input bg-card px-3 py-2.5">
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-text-dim">Gate</span>
          <input
            aria-label="gate label"
            value={device}
            onChange={(e) => setDevice(e.target.value)}
            className="w-full bg-transparent text-sm outline-none"
          />
        </label>
        <button
          onClick={() => setShowManual((v) => !v)}
          className="flex items-center gap-1 rounded-xl border border-border bg-card px-3 py-2.5 text-sm font-medium text-muted-foreground"
        >
          Manual <ChevronDown className={cn('size-4 transition-transform', showManual && 'rotate-180')} />
        </button>
      </div>

      {showManual && (
        <div className="mt-2 flex gap-2">
          <input
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="paste QR token"
            className="flex-1 rounded-xl border border-input bg-card px-3 py-2.5 font-mono text-sm outline-none focus:border-primary"
          />
          <button
            onClick={() => {
              if (manual.trim()) {
                void onCode(manual.trim());
                setManual('');
              }
            }}
            className="rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground"
          >
            Check
          </button>
        </div>
      )}

      {/* Recent scans */}
      {recent.length > 0 && (
        <>
          <h2 className="mt-6 font-mono text-[10px] uppercase tracking-[0.1em] text-text-dim">Recent</h2>
          <ul className="mt-1.5">
            {recent.map((e, i) => (
              <li
                key={i}
                className="flex items-center justify-between border-t border-border py-2.5 text-sm first:border-t-0"
              >
                <span className={cn('font-semibold', RESULT[e.result]?.text)}>
                  {RESULT[e.result]?.label ?? e.result}
                </span>
                <span className="font-mono text-[12px] text-muted-foreground">
                  {e.ticketId?.slice(0, 8) ?? '—'}
                </span>
                <span className="font-mono text-[12px] text-text-dim">
                  {new Date(e.at).toLocaleTimeString()}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function SetupForm({ onSaved }: { onSaved: (c: ScannerConfig) => void }) {
  const [orgId, setOrgId] = useState('');
  const [eventId, setEventId] = useState('');
  const [token, setToken] = useState('');
  const field =
    'w-full rounded-xl border border-input bg-card px-3.5 py-2.5 text-sm outline-none transition-colors focus:border-primary';
  return (
    <div className="mx-auto max-w-sm px-5 py-16">
      <div className="mb-2 flex items-center gap-2.5">
        <span className="flex items-end gap-[3px]" aria-hidden>
          <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 8 }} />
          <span className="w-1 rounded-[1px] bg-[oklch(0.7_0.01_260)]" style={{ height: 13 }} />
          <span className="w-1 rounded-[1px] bg-primary" style={{ height: 18 }} />
        </span>
        <span className="text-base font-extrabold tracking-[-0.02em]">Increment</span>
      </div>
      <h1 className="text-2xl font-extrabold tracking-[-0.02em]">Set up scanner</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Open the scan link from the organizer, or enter the organization id, event id, and scan token.
      </p>
      <div className="mt-5 space-y-3">
        <div className="grid gap-1.5">
          <label htmlFor="org" className="text-[13px] font-medium">Organization id</label>
          <input id="org" className={field} value={orgId} onChange={(e) => setOrgId(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="ev" className="text-[13px] font-medium">Event id</label>
          <input id="ev" className={field} value={eventId} onChange={(e) => setEventId(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="tok" className="text-[13px] font-medium">Scan token</label>
          <input id="tok" className={cn(field, 'font-mono')} value={token} onChange={(e) => setToken(e.target.value)} placeholder="scan_…" />
        </div>
      </div>
      <button
        className="mt-5 flex h-12 w-full items-center justify-center rounded-2xl bg-primary text-base font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        disabled={!orgId || !eventId || !token}
        onClick={() => onSaved({ orgId: orgId.trim(), eventId: eventId.trim(), token: token.trim() })}
      >
        Save &amp; start
      </button>
    </div>
  );
}
