# Development process & version control

> **This is the canonical, uniform process for every contributor and every Claude Code
> session.** Increment is production software handling real money and PII. `main` is always
> releasable. Doing this consistently — across sessions that may run in parallel on different
> pieces — is how we keep history clean, avoid collisions, and ship safely. Read this once;
> the one-paragraph essentials also live in `CLAUDE.md` (loaded into every session).

Created 2026-06-21.

---

## 1. Principles

- **`main` is sacred.** It is always releasable and is **never committed to directly**. All work
  lands via a branch + pull request.
- **Small, short-lived branches.** One logical change per branch. Hours-to-days, not weeks.
  Long-lived branches drift and cause painful merges.
- **Every change is verified before it's committed.** Typecheck, tests, and import-lint are
  green, always. No "I'll fix it later" on `main`.
- **State is written down, not held in a session's head.** Because different sessions work on
  different pieces, the roadmap (`CLAUDE.md`), the architecture change log
  (`docs/architecture.md` §12), and memory are the shared source of truth. Update them when you
  land work so the next session inherits an accurate picture.
- **Autonomous delivery (durable authorization, 2026-06-21).** Claude owns the full cycle —
  branch, commit, push, PR, and squash-merge to `main` — **without waiting for user review or
  approval.** The user trusts Claude to manage the code so long as this process is followed.
  Because no human reviews, the automated gates *are* the safety net (see §7) and are
  non-negotiable. This is revisited once real production money is flowing — see §11.

## 2. Branching model

Short-lived feature branches off `main`, merged back by PR (trunk-based). No long-running
`develop`/`release` branches.

### Branch naming

```
<type>/<scope>-<short-slug>
```

- **type** (matches the commit types): `feat`, `fix`, `refactor`, `perf`, `test`, `docs`,
  `chore`, `ci`, `build`.
- **scope**: the phase/slice or module, e.g. `phase-9.0`, `phase-9.6`, `settlement`, `ordering`.
- **slug**: 2–4 words, kebab-case.

Examples:
```
feat/phase-9.0-app-hardening
feat/phase-9.6-reconciliation
fix/settlement-refund-rounding
docs/dev-process
```

> Historical note: earlier phases used `phase-N-*` branch names (e.g. `phase-5-money-ops`).
> Going forward use the `<type>/<scope>-<slug>` form above. Phase work is still organized into
> **per-slice branches** (as Phase 6 was: `phase-6-admin-foundation`, `-admin-web`, …), not one
> giant phase branch.

### Branch lifecycle

1. Branch off **up-to-date `main`**.
2. Commit work in logical steps.
3. Keep current with `main` if the branch lives more than a day: `git fetch origin` then
   `git rebase origin/main` (preferred — linear history) or merge `main` in if a rebase would be
   messy.
4. Open a PR; CI green; squash-merge to `main`; **delete the branch**.

## 3. Session protocol (the rule that keeps parallel sessions uniform)

### At the start of every coding session

```bash
export PATH="/opt/homebrew/bin:$PATH"     # Node-on-Homebrew (see CLAUDE.md)
git fetch --all --prune
git switch main && git pull                # start from latest main
git branch -a                             # see what's already in flight
```

Then **check what's claimed** before picking up work, so two sessions don't build the same
thing or touch the same files:
- the "Roadmap & status" in `CLAUDE.md`,
- memory `open-work-tracker` (master list of outstanding work),
- open PRs (`gh pr list`) and remote branches (`git branch -r`).

Create your task branch off fresh `main` and announce intent by pushing the branch early
(`git push -u origin <branch>`) so it's visible to other sessions — **only after the user
approves the first push**, or as a WIP once work exists.

### During the session

- One branch per task. **Never have two sessions editing the same branch at once.**
- Commit in coherent steps with good messages (§4).
- Run the verification gates (§5) before each commit.

### At the end of the session (land-the-work checklist)

1. Verification gates all green (§5).
2. Commit (when asked) with the Co-Authored-By trailer.
3. Push the branch to `origin` (when asked) so other sessions / cloud see it.
4. **Update shared state** so the next session is accurate:
   - append a dated entry to `docs/architecture.md` §12 (change log),
   - update the "Roadmap & status" in `CLAUDE.md`,
   - update memory (`open-work-tracker` + the relevant phase file).
5. Open the PR / merge (when asked); delete the branch after merge.

## 4. Commit conventions — Conventional Commits

```
<type>(<scope>): <imperative summary>   ← ≤72 chars, lower-case, no trailing period

<body — why, not what; reference invariants when relevant, e.g. "preserves INV-1">

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
```

- **type**: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `ci`, `build`.
- **scope**: module or phase/slice, e.g. `settlement`, `ordering`, `web`, `phase-9.6`.
- Imperative mood ("add", not "added"/"adds").
- The body explains the reasoning and any risk; link the invariant/ADR/HR it touches.

Examples:
```
feat(settlement): add nightly Stripe reconciliation job

Pulls Stripe charges/refunds and reconciles against payments +
organizer_earnings, alerting on divergence and finalizing orders whose
webhook was lost. Backstops HR-5 (webhook-driven finalization).

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>
```

## 5. Verification gates (must be green before any commit)

Run from the repo root (prefix with the PATH export):

```bash
npm run typecheck       # tsc --noEmit across workspaces
npm test                # all tests
npm run lint:imports    # dependency-cruiser — enforces HR-1/HR-7 boundaries
npm run build           # nest build
```

- **Risky / runtime changes:** boot the app (`node dist/main.js` → curl `/healthz`) or run the
  relevant integration test.
- **CI mirrors these gates** (`.github/workflows/ci.yml`) plus the real-Postgres oversell test.
  A PR does not merge with red CI.

## 6. Schema & migration process

1. Edit `apps/api/src/db/schema/*.ts` (one file per bounded context).
2. `npm run db:generate` to produce the Drizzle migration.
3. **Commit the generated migration** with the schema change.
4. Migrations follow **expand/contract** — backward-compatible so a rollout/rollback never
   breaks the running app (production runs `node dist/db/migrate.js` in `preDeploy`).

## 7. Pull requests & merging

```bash
git push -u origin <branch>
gh pr create --base main --title "<type>(<scope>): <summary>" --body "<what / why / risk / test evidence>"
```

- PR body states: **what** changed, **why**, **risk/impact** (esp. money/inventory/PII), and
  **test evidence** (commands run + result).
- **CI must be green before merge** — never merge a red PR.
- For any change touching the **money / inventory / webhook / PII / auth paths**, run a
  `/code-review` self-review pass and address findings *before* merging. This is the standing
  substitute for human review while delivery is autonomous (§1).
- **Squash-merge** to keep `main` history linear and readable; delete the branch after merge.
- **Claude merges autonomously** (§1) — no human approval required. Never force-push or rewrite
  `main`'s history; never commit secrets.

## 7a. Autonomous-delivery guardrails (because no human reviews)

Claude self-merges, so these are the brakes:
- CI green is a hard gate; the verification suite (§5) passes locally first.
- `/code-review` pass on money/inventory/webhook/PII/auth diffs, findings resolved.
- Schema changes are expand/contract (§6) so a bad migration can roll back.
- Never: merge red CI, force-push `main`, rewrite published history, commit secrets, or run
  destructive/irreversible infra actions without surfacing them first.
- **Trigger to reinstate human PR approval:** when real production money is flowing (Stripe live
  mode). The user will say when (see §11).

## 8. Versioning & releases

- **Semantic Versioning** on `main`: `vMAJOR.MINOR.PATCH` git tags.
  - MAJOR = breaking API/contract change; MINOR = backward-compatible feature; PATCH = fix.
- Tag a release on `main`, then **promote the same built artifact** staging → prod (never
  rebuild between environments).
- One-command rollback + a rehearsed `docs/runbooks/rollback.md` (Phase 9.0).
- Keep the human-readable history in `docs/architecture.md` §12 (decisions/phases) and the
  roadmap in `CLAUDE.md`.

## 9. Keeping parallel sessions in sync

The failure mode to avoid: two sessions building overlapping work or fighting over the same
files. Defenses, in order:

1. **Always start from latest `main`** and read the roadmap + `open-work-tracker` before picking
   up work.
2. **Push branches early** so in-flight work is visible (`git branch -r`, `gh pr list`).
3. **One branch per task; one session per branch.** If you must touch a file another branch
   owns, coordinate by sequencing the branches (stack on top, or wait for the merge) rather than
   editing in parallel.
4. **Land state updates promptly** (roadmap, change log, memory) so the picture other sessions
   read is never stale.

## 10. Quick reference

```bash
# start
git fetch --all --prune && git switch main && git pull
git branch -a                                   # what's in flight?
git switch -c feat/phase-9.0-app-hardening      # branch off fresh main

# work → verify (all green) before committing
npm run typecheck && npm test && npm run lint:imports && npm run build

# commit (when asked) — Conventional Commits + trailer
git commit                                      # message per §4

# ship (when asked)
git push -u origin feat/phase-9.0-app-hardening
gh pr create --base main --title "…" --body "…"
# CI green → squash-merge → delete branch → update roadmap/changelog/memory
```

## 11. When this process changes

The current model is **autonomous delivery** (§1) — appropriate while the app is pre-production
(Stripe test mode, no real customer money at risk). The plan is to **reinstate human PR review and
approval once real production money is flowing** (Stripe live mode / a live paying customer). The
user will signal when to switch; at that point, update §1, §7, §7a, and `CLAUDE.md` to require
human approval before merge, and this section to record the change.
