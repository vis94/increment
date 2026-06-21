# Phase 9 — Enterprise Hardening, Security & SOC 2 Readiness

> **Why this phase exists.** The first expected customer (**Flexworks**, ~$15–60M sales
> volume, potential investor) requires an **enterprise-grade** platform and **SOC 2**. From
> here, Increment is built to enterprise standards. This phase makes the platform
> **operable, defensible, and auditable**, and stands up the **SOC 2 program**.
>
> **Where it sits in the roadmap:**
> - **Phase 8 is the UI / "Studio" design refresh** (organizer dashboard, buyer theming) —
>   a *separate* track, in progress, and **untouched by this phase.**
> - This phase **absorbs and supersedes the old Phase 7 ("Hardening & launch gates")** —
>   those items live here as slices 9.1–9.3, so hardening has one home.
> - Net-new scope: enterprise security quick-wins (9.0), SSO (9.5), the formal SOC 2
>   program (9.4).
>
> Created 2026-06-18. Status: planned.

## Two parallel tracks

- **Track A — Technical hardening** (code / infra / ops): slices 9.0–9.3, 9.5. Produces the
  *evidence* SOC 2 examines.
- **Track B — SOC 2 program** (org / process / audit): slice 9.4. **Start immediately and
  run in parallel** — the audit observation window is the long pole.

Grounding: a code inventory (2026-06-18) confirmed the **foundations are sound** (PCI
out-of-scope via Stripe Elements, webhook signature+dedup, RBAC on every route, audit log
INV-9, DSAR, secrets in platform store, expand/contract migrations, health gates, graceful
shutdown). The gaps below are mostly *operability* and *edge/process*, not core rewrites.

---

## Slice 9.0 — Production-hardening quick-wins (URGENT — before deep Flexworks reliance)

Small, high-value; directly addresses "know + undo" and "fake traffic."

- **Error tracking (Sentry)** in API + worker + web; tagged by release; alert on new/spiking
  errors. *(Today: none — you'd learn of breakage from a customer.)*
- **Release discipline:** semantic-version **git tags**; **staging → prod promotion gate**
  (promote the *same* artifact, don't rebuild); **one-command rollback** + a written
  **`docs/runbooks/rollback.md`**; rehearse it once.
- **CI supply-chain scanning:** `npm audit` (fail on high/critical), **Dependabot**, **secret
  scanning** (gitleaks), **CodeQL** SAST. *(Today: only import-lint.)*
- **Edge protection (the real DDoS / fake-traffic defense):** Cloudflare (or platform WAF)
  in front of API + web — L3/4 + L7 DDoS, bot management, edge rate-limiting, IP reputation;
  lock the origin so it's only reachable via the edge. *(App-level rate-limiting is per-
  instance and only on `/holds`+`/orders` — not a DDoS control.)*
- **App hardening:** global `ValidationPipe` + DTO schemas (class-validator or zod) on every
  endpoint; **Helmet**; explicit **CORS allowlist**; request body-size limits; cookie-flag
  audit (httpOnly/secure/sameSite).

**Exit:** Sentry live + alerting; a deploy can be rolled back in <2 min (drilled); CI fails on
vulnerable deps/secrets; edge WAF fronting prod; all endpoints validate input.

## Slice 9.1 — Observability & incident response

- Structured JSON logs + **correlation/request IDs** propagated through HTTP → jobs.
- **Metrics + dashboards** (RED) and **tracing** (OpenTelemetry) on the checkout saga +
  webhooks.
- **Alerting + on-call** (PagerDuty/Opsgenie): error rate, 5xx, p99 latency, webhook
  failures, **reconciliation divergence**, queue backlog, payment-failure spikes.
- **Global exception filter** — consistent error envelope, no stack/PII leakage to clients.
- **Incident-response runbook** + severity levels + postmortem template *(SOC 2 evidence)*.
- Uptime / synthetic monitoring of `/readyz` + a canary purchase.

**Exit:** an induced failure pages on-call within minutes; every prod error is traceable by
correlation id; IR runbook exercised once.

## Slice 9.2 — Reliability & disaster recovery

- **Backups + PITR verified**, plus a **tested, dated restore drill** *(SOC 2 evidence)*.
- **Load / soak test** the hot inventory path (k6) — concurrent onsale; assert **zero
  oversell** + a latency SLO.
- Tune: DB **connection-pool sizing**, graceful-shutdown drain timeout, **timeouts +
  circuit breakers** on external calls (Stripe/Clerk/KMS/Resend).
- Backup **encryption** + retention policy.

**Exit:** restore drill passes from a real backup; load test meets SLO with no oversell.

## Slice 9.3 — Security hardening & external review

- **Threat model** of the money paths; **authz coverage audit** (every endpoint scoped —
  INV-3/INV-6); **secret + KMS key rotation** procedure (you have the `kid` rotation seam)
  and a rotation drill.
- **Third-party penetration test** + remediation; vulnerability-management process.
- **Data protection:** confirm encryption-at-rest on managed Postgres; evaluate field-level
  encryption for sensitive PII; **data-retention + deletion automation**; PII-access logging.
- Least-privilege IAM / service accounts; dependency pinning; network egress controls.

**Exit:** pen-test findings remediated; documented rotation + retention; authz audit clean.

## Slice 9.4 — SOC 2 program (START NOW — Track B)

- **Pick a compliance platform** (Vanta / Drata / Secureframe) — automates control
  monitoring + evidence collection and integrates with GitHub/Render/GCP/Stripe.
- **Scope the report:** **SOC 2 Type II**, Trust Services Criteria — **Security** (required)
  + **Availability** + **Confidentiality** (money + PII); strongly consider **Processing
  Integrity** (apt for a payments/transactions engine).
- **Stand up org controls** (the non-code half): access management + **quarterly access
  reviews**; **change-management** policy (ties to 9.0 release process); **incident response**
  (9.1); **vendor management** (collect SOC 2 reports from Stripe, Clerk, Render, GCP, Resend);
  risk assessment; security policies (InfoSec, acceptable-use, BCP/DR); employee
  onboarding/offboarding + **security-awareness training**; background checks.
- **Map technical controls → TSC:** audit log (INV-9), RBAC least-privilege (INV-6),
  encryption in transit/at rest, MFA for organizers/admins (ADR-008), backups/DR (9.2),
  monitoring (9.1), change mgmt (9.0).
- **Engage a CPA auditor.** Sequence: **Type I** (point-in-time, ~weeks–2 months with a tool)
  → **Type II** observation window (commonly 3–6 months) → report.
- **Sales enablement now:** a **security questionnaire response pack** + a public **trust
  page**, so Flexworks procurement can be answered *before* the report lands ("Type II in
  progress" + Type I + questionnaire is usually acceptable to start).

**Exit:** SOC 2 **Type I achieved** (or audit window open) and a security questionnaire
answerable for Flexworks; Type II window running.

## Slice 9.5 — Enterprise account features (likely pulled forward by Flexworks)

Enterprise procurement commonly requires, beyond SOC 2:
- **SSO / SAML** for the customer's staff — Clerk enterprise connections (deferred in ADR-008;
  **likely now in-scope**). Confirm with Flexworks.
- **Signed DPA** (data-processing agreement) + **uptime SLA**.
- **Customer-facing audit-log export** + fine-grained roles for their team (rides INV-6).

**Exit:** Flexworks staff log in via their IdP (if required); DPA/SLA signed.

---

## Sequencing & urgency

1. **Immediately, in parallel:** kick off **9.0** (quick-wins) and **9.4** (SOC 2 program —
   it's the long pole; the calendar starts when controls go live).
2. Then **9.1 → 9.2 → 9.3** (they generate SOC 2 evidence as they land).
3. **9.5** as Flexworks's contract terms dictate (confirm SSO requirement early).
4. This phase can **overlap Phase 6 (admin) and Phase 8 (UI/Studio)** — 9.0 + the SOC 2
   kickoff shouldn't wait for those to finish.

## Estimated calendar (rough)
- 9.0 quick-wins: ~1–2 weeks.
- SOC 2 Type I (with a tool): ~2–3 months from kickoff. Type II report: ~3–6 months after
  controls operate. **→ engaging the tool/auditor now is the highest-leverage action.**

## What this does NOT change
Core architecture is unaffected — the invariants/seams already make the platform auditable
and safe. This phase adds the **operability, edge, process, and attestation** layers an
enterprise customer requires.
