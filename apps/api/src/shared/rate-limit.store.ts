import { Logger } from '@nestjs/common';

// Per-IP sliding-window limiter (in-memory). Pure + unit-testable; the in-memory store below uses
// one per (limit,window) config. (Moved here from rate-limit.guard.ts in 9.6 to break the import
// cycle when the guard delegates to this store.)
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private sweepCounter = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Allowed? Records the hit and returns true; returns false when the key is over the limit. */
  check(key: string, now: number = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent); // persist the pruned list; no new hit recorded
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    this.maybeSweep(now);
    return true;
  }

  // Bound memory: occasionally drop keys whose hits have all aged out of the window.
  private maybeSweep(now: number): void {
    if (++this.sweepCounter < 1000) return;
    this.sweepCounter = 0;
    const cutoff = now - this.windowMs;
    for (const [k, arr] of this.hits) {
      if (arr.every((t) => t <= cutoff)) this.hits.delete(k);
    }
  }
}

// Rate-limit storage seam (ADR-003). In-memory (per-instance) for dev/tests and small scale;
// Redis-backed (GLOBAL across replicas) when REDIS_URL is set. Selected like the other seams.
export interface RateLimitStore {
  /** Record a hit for `key` and return whether it's within `limit` per `windowMs`. */
  hit(key: string, limit: number, windowMs: number): Promise<boolean>;
}

// In-memory: one SlidingWindowLimiter per (limit,window) config, keyed internally by `key`
// (bucket:ip). Per-instance only — fine at our scale; NOT shared across replicas.
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly limiters = new Map<string, SlidingWindowLimiter>();

  async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
    // Limiters are pooled by (limit,window); the `key` carries the bucket (e.g. holds:ip vs
    // consent:ip), so routes sharing a config still get independent counters within one limiter.
    const cfg = `${limit}:${windowMs}`;
    let limiter = this.limiters.get(cfg);
    if (!limiter) {
      limiter = new SlidingWindowLimiter(limit, windowMs);
      this.limiters.set(cfg, limiter);
    }
    return limiter.check(key);
  }
}

// Atomic fixed-window counter: INCR the key, set the TTL on first hit, allow while count <= limit.
// One round-trip, no races (the EXPIRE rides the same Lua as the INCR).
const INCR_WITH_TTL = `local c = redis.call('INCR', KEYS[1]) if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c`;

type EvalClient = { eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown> };

// Redis-backed global limiter. FAILS OPEN: a Redis outage must never block checkout — rate limiting
// is a protection, not a hard dependency — so any backend error allows the request (and is logged).
export class RedisRateLimitStore implements RateLimitStore {
  private readonly log = new Logger('RateLimit');
  constructor(private readonly redis: EvalClient) {}

  async hit(key: string, limit: number, windowMs: number): Promise<boolean> {
    try {
      const count = (await this.redis.eval(INCR_WITH_TTL, 1, `rl:${key}`, windowMs)) as number;
      return count <= limit;
    } catch (err) {
      this.log.warn(`rate-limit store unavailable — allowing request (fail-open): ${(err as Error).message}`);
      return true;
    }
  }
}

let store: RateLimitStore | undefined;

// Process-wide singleton (shared by every per-route RateLimitGuard). Redis when REDIS_URL is set,
// else in-memory. ioredis is required lazily so dev/tests never load it.
export function getRateLimitStore(): RateLimitStore {
  if (!store) {
    const url = process.env.REDIS_URL;
    if (url) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Redis = require('ioredis') as typeof import('ioredis').default;
      const client = new Redis(url, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false, // fail fast when Redis is down → fail-open, never hang the hot path
        lazyConnect: true, // defers connecting to the first command, so the 'error' handler below is in place first
        connectTimeout: 1000,
        commandTimeout: 1000, // bound a slow-but-up Redis (e.g. GC pause) so eval can't hang checkout → fail-open
      });
      client.on('error', (e: Error) => new Logger('RateLimit').warn(`redis error: ${e.message}`));
      store = new RedisRateLimitStore(client);
    } else {
      store = new InMemoryRateLimitStore();
    }
  }
  return store;
}

// Test seam — reset the singleton between tests.
export function __resetRateLimitStoreForTests(): void {
  store = undefined;
}
