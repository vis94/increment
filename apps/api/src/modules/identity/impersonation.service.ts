import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { DB } from '../../db/db.module';
import { getUserById } from './org.service';

type AnyDb = PgDatabase<any, any, any>;

// Support impersonation (Phase 6, ADR-012). A support agent may act AS a buyer/organizer to
// reproduce and fix their issue — but only explicitly, time-boxed, permission-gated, and
// audit-logged. The grant is a stateless HMAC-signed token (no new table — ADR-012): the agent
// presents it as a Bearer, the AuthGuard resolves it to the TARGET's principal (NOT a super-user)
// and tags the acting agent as impersonatorUserId. Short TTL bounds the blast radius.
const PREFIX = 'imp_';
const DEFAULT_TTL_SECONDS = 15 * 60;

function secret(): string {
  // Prod sets IMPERSONATION_SECRET in the platform secret store; dev/tests fall back so the
  // Fake-auth path works without configuration (mirrors the other dev seams).
  return process.env.IMPERSONATION_SECRET ?? 'dev-impersonation-secret-do-not-use-in-prod';
}

function sign(payloadB64: string): string {
  return createHmac('sha256', secret()).update(payloadB64).digest('base64url');
}

export interface ImpersonationClaims {
  targetUserId: string;
  supportUserId: string;
  exp: number; // epoch seconds
}

export function isImpersonationToken(token: string): boolean {
  return token.startsWith(PREFIX);
}

// Verify signature + expiry. Pure (no DB) so the AuthGuard can call it directly. Returns null for
// any malformed / tampered / expired token (never throws).
export function verifyImpersonationToken(token: string): ImpersonationClaims | null {
  if (!token.startsWith(PREFIX)) return null;
  const [b64, sig] = token.slice(PREFIX.length).split('.');
  if (!b64 || !sig) return null;

  const expected = sign(b64);
  const got = Buffer.from(sig);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const p = payload as Record<string, unknown>;
  if (typeof p.sub !== 'string' || typeof p.act !== 'string' || typeof p.exp !== 'number') return null;
  if (p.exp * 1000 <= Date.now()) return null;
  return { targetUserId: p.sub, supportUserId: p.act, exp: p.exp };
}

@Injectable()
export class ImpersonationService {
  constructor(@Inject(DB) private readonly db: AnyDb) {}

  // Mint a grant for a target user. Validates the target exists; the caller (support controller)
  // has passed the support:impersonate gate and records the audit row.
  async mint(params: {
    targetUserId: string;
    supportUserId: string;
    ttlSeconds?: number;
  }): Promise<{ token: string; expiresAt: Date; targetUserId: string }> {
    const target = await getUserById(this.db, params.targetUserId);
    if (!target) throw new NotFoundException('user not found');
    const exp = Math.floor(Date.now() / 1000) + (params.ttlSeconds ?? DEFAULT_TTL_SECONDS);
    const b64 = Buffer.from(
      JSON.stringify({ sub: params.targetUserId, act: params.supportUserId, exp }),
    ).toString('base64url');
    const token = `${PREFIX}${b64}.${sign(b64)}`;
    return { token, expiresAt: new Date(exp * 1000), targetUserId: params.targetUserId };
  }
}
