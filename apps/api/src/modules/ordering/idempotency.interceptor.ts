import { createHash } from 'node:crypto';
import {
  BadRequestException,
  CallHandler,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { from, of, Observable } from 'rxjs';
import { switchMap, map } from 'rxjs/operators';
import { eq } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { idempotencyKeys } from '../../db/schema/ordering';

// Client idempotency (§7.2 #1, F7). The buyer sends an `Idempotency-Key`; the first request
// runs and its response is stored; a replay (double-click / network retry) returns the SAME
// response without re-running the handler — so one hold-group/order per key. Reusing a key
// with a DIFFERENT body is rejected (409), and a still-in-flight key is rejected (409) rather
// than racing a duplicate. Applied only to the mutating checkout routes.
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly STORED_STATUS = 200;

  constructor(@Inject(DB) private readonly db: Db) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();

    const key = req.header('idempotency-key');
    if (!key) throw new BadRequestException('Idempotency-Key header is required');

    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? {})}`)
      .digest('hex');

    return from(this.begin(key, requestHash)).pipe(
      switchMap((begun) => {
        if (begun.replay) {
          res.status(begun.responseStatus ?? this.STORED_STATUS);
          return of(begun.responseBody);
        }
        return next.handle().pipe(
          switchMap((body) =>
            from(this.complete(key, this.STORED_STATUS, body)).pipe(map(() => body)),
          ),
        );
      }),
    );
  }

  // Claim the key. Inserting wins the race; a conflict means another request already holds it.
  private async begin(
    key: string,
    requestHash: string,
  ): Promise<
    | { replay: false }
    | { replay: true; responseStatus: number | null; responseBody: unknown }
  > {
    const inserted = await this.db
      .insert(idempotencyKeys)
      .values({ key, requestHash })
      .onConflictDoNothing({ target: idempotencyKeys.key })
      .returning({ id: idempotencyKeys.id });

    if (inserted.length > 0) return { replay: false }; // we own it — run the handler

    const [existing] = await this.db
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.key, key));

    if (!existing) return { replay: false }; // vanishingly rare race; let it proceed
    if (existing.requestHash !== requestHash)
      throw new ConflictException('Idempotency-Key reused with a different request');
    if (existing.responseStatus == null)
      throw new ConflictException('a request with this Idempotency-Key is still in progress');

    return { replay: true, responseStatus: existing.responseStatus, responseBody: existing.responseBody };
  }

  private async complete(key: string, status: number, body: unknown): Promise<void> {
    await this.db
      .update(idempotencyKeys)
      .set({ responseStatus: status, responseBody: body as object })
      .where(eq(idempotencyKeys.key, key));
  }
}
