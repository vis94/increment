// Aggregated schema barrel consumed by drizzle-kit (drizzle.config.ts) and the app.
// One file per bounded context (§4) — module boundaries (HR-2) are visible here.
export * from './enums';
export * from './identity';
export * from './catalog';
export * from './ordering';
export * from './settlement';
export * from './fulfillment';
export * from './notifications';
export * from './audit';
export * from './outbox';
export * from './marketing';
export * from './platform';
