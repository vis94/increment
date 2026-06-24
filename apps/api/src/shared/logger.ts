import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { getRequestId } from './request-context';

// Phase 9.1 — structured logging. Nest 11's ConsoleLogger has a native `json` mode (one JSON object
// per line); we subclass it only to stamp the correlation/request id (shared/request-context) onto
// every record, so a log platform (Grafana/Better Stack/Axiom — 9.1) can group an entire request's
// lines by `requestId`. Outside a request scope (worker jobs, bootstrap) there's no id, so the field
// is simply omitted. Pretty (human) format is kept for local dev; JSON is used in prod/staging.
class CorrelatedJsonLogger extends ConsoleLogger {
  protected getJsonLogObject(
    message: unknown,
    options: { context: string; logLevel: LogLevel; writeStreamType?: 'stdout' | 'stderr'; errorStack?: unknown },
  ) {
    const base = super.getJsonLogObject(message, options);
    const requestId = getRequestId();
    return requestId ? { ...base, requestId } : base;
  }
}

// JSON in production (and whenever LOG_FORMAT=json is set explicitly, e.g. staging); pretty,
// human-readable output otherwise so local `npm run start:dev` stays readable.
function useJson(): boolean {
  return process.env.LOG_FORMAT === 'json' || process.env.NODE_ENV === 'production';
}

// The app/worker logger. main.ts wires it via app.useLogger (with bufferLogs so bootstrap logs flow
// through it too); worker.ts wires it via Logger.overrideLogger so its `new Logger()` instances use
// it as well. Both entrypoints get correlation-stamped JSON in prod.
export function createAppLogger(): ConsoleLogger {
  return new CorrelatedJsonLogger({ json: useJson() });
}
