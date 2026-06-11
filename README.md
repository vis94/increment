# Increment — Event Ticketing Platform

A self-serve, multi-tenant event ticketing platform (Eventbrite-style, growing toward
high-demand onsale capabilities).

## Source of truth

**[`docs/architecture.md`](docs/architecture.md)** is the canonical architecture
reference. Read it before implementing anything. Treat its **Invariants & Hard Rules**
(§10) as non-negotiable constraints — if a task seems to require breaking one, stop and
flag it.

## Stack (see architecture §2)

- **Backend:** TypeScript + NestJS (modular monolith)
- **Frontend:** Next.js (React)
- **Database:** PostgreSQL via Drizzle (SQL-first ORM)
- **Async / queue:** pg-boss (Postgres-backed, transactional enqueue)
- **Auth:** Clerk (authentication only; RBAC + tenancy stay in our DB)
- **Payments:** Stripe Connect (Express)
- **Ticket validation:** Ed25519 signed-token QR, offline-capable scanner
- **Hosting:** Vercel (web) + Fly.io/Render (API + workers) + managed Postgres/Redis, single region

## Status

Architecture complete (ADR-001 … ADR-010); see the architecture doc's §11 for items
deliberately deferred to implementation. No application code yet — design was recorded
first so implementation has a complete source of truth. Ready to scaffold.
