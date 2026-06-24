import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { getRateLimitStore } from './rate-limit.store';

// ─── Rate limiting / bot defense (Phase 3, Redis-backed 9.6) ─────────────────
// Per-IP limiter for the hot, public, abusable checkout endpoints (POST /holds, /orders, …).
// The store is a seam (rate-limit.store.ts): in-memory (per-instance) for dev/tests, Redis-backed
// (GLOBAL across replicas) when REDIS_URL is set — so the configured limit is the REAL limit once
// the API runs more than one instance, not N× it (ADR-003).

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  // Distinguishes routes in the shared store, so /holds and /orders don't share a bucket.
  bucket: string;
}

// The originating client IP. `req.ip` is de-spoofed by Express `trust proxy` (set in
// configureHardening, 9.0a), so it reflects the real client behind Render/Cloudflare — and a
// client can't evade per-IP limits by forging X-Forwarded-For.
export function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

// Use as an INSTANCE guard so each protected route sets its own limit/bucket, e.g.
//   @UseGuards(new RateLimitGuard({ bucket: 'holds', limit: 20, windowMs: 60_000 }))
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly opts: RateLimitOptions) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = `${this.opts.bucket}:${clientIp(req)}`;
    const allowed = await getRateLimitStore().hit(key, this.opts.limit, this.opts.windowMs);
    if (!allowed) {
      throw new HttpException(
        'Too many requests — please slow down and try again in a moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
