import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import * as Sentry from '@sentry/node';
import { DomainError } from './errors';

// Phase 9.0 — global exception filter. One consistent error envelope, and — critically — no
// stack traces or internals ever leak to the client. Unknown errors become a generic 500 and
// are logged server-side in full (correlation IDs come in 9.1).
//
// Mapping:
//   - HttpException (incl. Nest's Bad/NotFound/Unauthorized…) → pass its status + body through
//     unchanged (these are already client-safe and define our existing API contract).
//   - DomainError (shared/errors.ts) → mapped by its `code` to the right status.
//   - anything else → 500 "Internal server error" (message hidden; full error logged).
const DOMAIN_STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION: 400,
  FORBIDDEN: 403,
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    // Already-HTTP exceptions are client-safe — preserve status and body verbatim.
    if (exception instanceof HttpException) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }

    // Known business errors map to a precise status; the message is author-controlled (no PII).
    if (exception instanceof DomainError) {
      const status = DOMAIN_STATUS[exception.code] ?? 400;
      res.status(status).json({ statusCode: status, error: exception.code, message: exception.message });
      return;
    }

    // Everything else is unexpected: report to Sentry (no-op without SENTRY_DSN), log the real
    // error (stack included) for ops, and return a generic envelope so no internals reach the
    // client. Only these unknown errors go to Sentry — expected 4xx (validation/not-found/conflict)
    // are deliberately NOT sent, to keep the signal clean. Pass the stack string explicitly: Nest's
    // Logger.error treats its 2nd arg as the trace, so an Error object wouldn't print.
    Sentry.captureException(exception);
    this.log.error(
      `Unhandled error on ${req.method} ${req.url}`,
      exception instanceof Error ? exception.stack : String(exception),
    );
    res.status(500).json({ statusCode: 500, error: 'Internal Server Error', message: 'Internal server error' });
  }
}
