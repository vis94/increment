'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
/* eslint-disable @next/next/no-img-element */
import { ArrowRight, Ticket as TicketIcon } from 'lucide-react';
import { useApi } from '@/lib/useApi';
import { formatEventTime, type MyTicket } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { AccountHeader } from '../AccountTabs';

// Status → label + badge variant. ISSUED/VALID tickets show the QR; REVOKED/used are de-emphasized.
function statusBadge(status: string) {
  const s = status.toUpperCase();
  if (s === 'REVOKED') return { label: 'Revoked', variant: 'danger' as const, live: false };
  if (s === 'SCANNED' || s === 'USED' || s === 'CHECKED_IN')
    return { label: 'Checked in', variant: 'default' as const, live: false };
  return { label: 'Valid', variant: 'success' as const, live: true };
}

export function TicketsList() {
  const api = useApi();
  const [tickets, setTickets] = useState<MyTicket[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<MyTicket[]>('GET', '/me/tickets')
      .then(setTickets)
      .catch((e) => setError((e as Error).message));
  }, [api]);

  return (
    <>
      <AccountHeader />

      {error && (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {!tickets ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading your tickets…</p>
      ) : tickets.length === 0 ? (
        <EmptyTickets />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2">
          {tickets.map((t) => (
            <TicketStub key={t.id} ticket={t} />
          ))}
        </div>
      )}
    </>
  );
}

function TicketStub({ ticket: t }: { ticket: MyTicket }) {
  const st = statusBadge(t.status);
  return (
    <div className="flex overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      {/* Info side */}
      <div className="flex min-w-0 flex-1 flex-col p-5">
        <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
          {formatEventTime(t.eventStartsAt, null)}
        </span>
        <h3 className="mt-1.5 line-clamp-2 text-lg font-bold leading-tight tracking-[-0.01em]">
          {t.eventTitle ?? 'Event'}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">{t.ticketTypeName ?? 'Ticket'}</p>
        <div className="mt-auto pt-4">
          <Badge variant={st.variant}>{st.label}</Badge>
        </div>
      </div>

      {/* Perforation — the torn-ticket notch */}
      <div className="relative w-0 border-l border-dashed border-border">
        <span className="absolute -left-[7px] -top-[7px] h-3.5 w-3.5 rounded-full bg-background" />
        <span className="absolute -left-[7px] -bottom-[7px] h-3.5 w-3.5 rounded-full bg-background" />
      </div>

      {/* QR side */}
      <div className="flex w-[150px] flex-none flex-col items-center justify-center gap-2 bg-secondary/60 p-4">
        {st.live && t.qrDataUrl ? (
          <>
            <img
              src={t.qrDataUrl}
              alt="Ticket QR code"
              width={104}
              height={104}
              className="rounded-lg bg-white p-1.5"
            />
            <span className="text-center font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
              Scan at door
            </span>
          </>
        ) : (
          <span className="px-2 text-center text-xs text-muted-foreground">
            {t.status.toUpperCase() === 'REVOKED' ? 'Ticket revoked' : 'No QR'}
          </span>
        )}
      </div>
    </div>
  );
}

function EmptyTickets() {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-secondary">
        <TicketIcon className="size-6 text-muted-foreground" />
      </span>
      <p className="mt-4 font-semibold">No tickets yet</p>
      <p className="mt-1 text-sm text-muted-foreground">When you buy tickets, they’ll show up here.</p>
      <Link
        href="/"
        className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-foreground px-5 py-2.5 text-sm font-semibold text-background transition-opacity hover:opacity-90"
      >
        Browse events <ArrowRight className="size-4" />
      </Link>
    </div>
  );
}
