import { ConsoleMailProvider } from './console-mail.provider';
import { FallbackMailProvider } from './fallback-mail.provider';
import type { MailProvider } from './mail-provider';

// Env-selection for the mail provider — Resend when configured, else the console logger
// (dev/tests). Shared by the Nest module factory AND the standalone worker (worker.ts). Resend
// is imported lazily so the worker/tests don't pull in the SDK unless it's actually selected.
//
// Ticket-delivery resilience (9.6): when a secondary provider is configured, the primary is wrapped
// in a FallbackMailProvider so a primary-ESP outage doesn't strand a buyer's tickets. With no
// secondary configured (the default today), the primary is returned unwrapped.
export function createMailProvider(): MailProvider {
  const primary = createPrimaryMailProvider();
  const secondary = createSecondaryMailProvider();
  return secondary ? new FallbackMailProvider(primary, secondary) : primary;
}

function createPrimaryMailProvider(): MailProvider {
  if (process.env.RESEND_API_KEY) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ResendMailProvider } = require('./resend-mail.provider') as typeof import('./resend-mail.provider');
    return new ResendMailProvider();
  }
  return new ConsoleMailProvider();
}

// Secondary (fallback) transport. TODO(9.6 follow-up): implement a concrete second transport behind
// the MailProvider seam — e.g. an SmtpMailProvider (nodemailer, import-linted into this module like
// Resend) selected by a `MAIL_FALLBACK_*` / `SMTP_*` env block — and construct it here. The
// FallbackMailProvider wrapper + factory wiring are already in place, so adding the provider here is
// the only change needed to activate cross-provider failover. Returns null until then (no fallback).
function createSecondaryMailProvider(): MailProvider | null {
  return null;
}
