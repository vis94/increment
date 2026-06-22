// Safe parse of NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE shared by the client/server/edge Sentry
// configs. A malformed value (NaN/out of range) must not silently disable tracing — fall back to
// the 0.1 default. Mirrors the API's parseSampleRate (apps/api/src/instrument.ts).
export function sentryTracesSampleRate(): number {
  const n = Number(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? '0.1');
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 0.1;
}
