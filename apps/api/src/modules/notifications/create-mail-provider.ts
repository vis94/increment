import { ConsoleMailProvider } from './console-mail.provider';
import type { MailProvider } from './mail-provider';

// Env-selection for the mail provider — Resend when configured, else the console logger
// (dev/tests). Shared by the Nest module factory AND the standalone worker (worker.ts). Resend
// is imported lazily so the worker/tests don't pull in the SDK unless it's actually selected.
export function createMailProvider(): MailProvider {
  if (process.env.RESEND_API_KEY) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ResendMailProvider } = require('./resend-mail.provider') as typeof import('./resend-mail.provider');
    return new ResendMailProvider();
  }
  return new ConsoleMailProvider();
}
