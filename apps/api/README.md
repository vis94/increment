# @increment/api — database layer

The data layer for the ticketing platform: Drizzle schema, migrations, the DB client,
and the core inventory/order logic from the checkout saga (§7 of the architecture doc).

See [`../../docs/architecture.md`](../../docs/architecture.md) for the design and the
invariants this code enforces.

## Layout

```
src/
  db/
    schema/        Drizzle schema, one file per bounded context (§4)
    migrations/    generated SQL migrations (committed)
    client.ts      production Postgres client (node-postgres pool)
    test-db.ts     in-process PGlite database for tests
  modules/
    ordering/
      inventory.ts        hold / order / finalize / sweeper (§7)
      inventory.test.ts   verification tests
```

## Commands

> Requires Node. If installed via Homebrew, ensure `/opt/homebrew/bin` is on your `PATH`.

```bash
npm install
npm run typecheck      # tsc --noEmit
npm test               # runs the saga tests against an in-process Postgres (no DB to set up)
npm run db:generate    # regenerate migrations after editing the schema
npm run db:migrate     # apply migrations to DATABASE_URL (see .env.example)
npm run db:studio      # browse a connected database
```

## How `npm test` works

Tests run against **PGlite** — a real Postgres compiled to WASM, running in-process. The
actual committed migrations are applied, so enums, foreign keys, and the no-oversell
`CHECK` constraint are exercised exactly as in production. No database server required.

What the tests prove:
- a hold decrements availability (AVAILABLE → HELD);
- overselling is rejected (INV-1), both via the conditional update and the DB `CHECK`;
- finalization moves held → sold and is idempotent under duplicate webhooks (F6);
- the sweeper releases expired holds back to available, at most once (§7.5).

A true-parallel concurrency test (many simultaneous connections contending on one hot
row) belongs in CI against a server Postgres; PGlite is single-connection and verifies
the logic and DB-level guarantees.
