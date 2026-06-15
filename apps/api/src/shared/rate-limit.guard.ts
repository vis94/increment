import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';

// ─── Rate limiting / bot defense (Phase 3) ───────────────────────────────────
// Per-IP sliding-window limiter for the hot, public, abusable checkout endpoints
// (POST /holds, POST /orders). In-memory and therefore PER-INSTANCE — adequate bot defense at
// our scale (steady long-tail, not festival onsales). It is a deliberate seam: when a hot-event
// onsale needs GLOBAL limits across replicas, a Redis-backed store drops in behind this same
// guard (ADR-003, same philosophy as the inventory/queue seams). Pure + unit-testable.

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

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

// The originating client IP from the proxy chain. Render/Vercel set X-Forwarded-For; its
// leftmost entry is the real client. We read the header directly rather than relying on
// Express `trust proxy` so the limiter is correct behind the managed-split topology (ADR-010).
export function clientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  const first = Array.isArray(xff) ? xff[0] : xff?.split(',')[0];
  return (first?.trim() || req.ip || req.socket?.remoteAddress || 'unknown') as string;
}

// Use as an INSTANCE guard so each protected route gets its own bucket/limit, e.g.
//   @UseGuards(new RateLimitGuard({ limit: 20, windowMs: 60_000 }))
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly limiter: SlidingWindowLimiter;

  constructor(opts: RateLimitOptions) {
    this.limiter = new SlidingWindowLimiter(opts.limit, opts.windowMs);
  }

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!this.limiter.check(clientIp(req))) {
      throw new HttpException(
        'Too many requests — please slow down and try again in a moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
