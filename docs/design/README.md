# Increment — design system & UI redesign

Source of truth for the Phase 8 UI refresh. Pages are designed as standalone full-fidelity
mockups (Claude Design exports → `*.dc.html` here), reviewed, then implemented in `apps/web` on
the shared token system and ticked off below.

## Direction

**Light, editorial, premium** — a clean Eventbrite-grade readability with a confident,
modern-commerce edge. White base, near-black ink, **one lime-green accent**, generous space,
big display type. A distinctive editorial touch: **JetBrains Mono** for eyebrows, dates, prices,
and labels against **Hanken Grotesk** display/body.

> **Two surfaces, two themes, same lime brand** (updated 2026-06-19):
> - **Attendee / buyer → LIGHT** (this doc's tokens). Reference: [`discover.dc.html`](discover.dc.html).
> - **Organizer "Studio" → DARK** — a distinct feel for the other audience (modeled off Tixr's
>   attendee-site vs. Studio split). Tokens in `globals.css` under `.theme-studio`; plan + mockups
>   in [`studio/README.md`](studio/README.md). Reference: [`organizer-sign-in.dc.html`](organizer-sign-in.dc.html).
>
> (This re-introduces a buyer/organizer theme split — earlier the two were going to share one light
> theme; the organizer dark theme was the user's call for clearer audience separation.)

## Stack

- **Tailwind CSS v4** (CSS-first `@theme`, OKLCH) + **shadcn/ui** (Radix primitives — accessible,
  owned-in-repo, themeable). No `tailwind.config.ts`; tokens live in `apps/web/src/app/globals.css`.
- Fonts via `next/font/google`: **Hanken Grotesk** (`--font-hanken` → `--font-sans`) and
  **JetBrains Mono** (`--font-jetbrains` → `--font-mono`).

## Tokens — buyer theme (`.theme-buyer`, light)

shadcn semantic tokens, OKLCH. Defined in `globals.css`:

| Token | Value | Use |
|---|---|---|
| `--background` / `--card` | `oklch(1 0 0)` (white) | page / cards |
| `--foreground` | `oklch(0.18 0.01 250)` | near-black ink; primary buttons |
| `--primary` | `oklch(0.18 0.01 250)` | ink pill buttons (Get Tickets), white text |
| `--secondary` / `--muted` | `oklch(0.97 0.004 250)` | subtle grey surfaces (featured, footer) |
| `--muted-foreground` | `oklch(0.5 0.01 250)` | secondary / mono-label text |
| `--accent` | `oklch(0.84 0.19 130)` | **lime-green** — search, tags, featured badge, logo mark |
| `--accent-foreground` | `oklch(0.2 0.04 130)` | dark-green text on the lime chip |
| `--border` / `--input` | `oklch(0.9 0.004 250)` | hairline borders |
| `--ring` | ink | high-contrast focus ring (a11y) |
| `--headline-muted` | `oklch(0.72 0.02 250)` | the muted 2nd line in the hero headline |

- **Radius:** cards `14px` (`--radius` 0.875rem), pills `rounded-full`, search `rounded-2xl`.
- **Spacing:** airy; 50px page gutters (`sm:px-[50px]`), 1280px max content width, 28px grid gaps.

## Components

shadcn-based, token-driven (re-skin via the tokens above):
`Button` (primary/secondary/ghost/outline/danger/link + pill) · `Card` · `Badge` (+ accent/status) ·
`Input` · `Label` · `Skeleton` · `Separator` · `Sonner` toast. App-level: `Money` (INV-5
display), `EmptyState`, `Spinner`. Buyer chrome (`BuyerNav`/`BuyerFooter`) currently lives in the
Discover page; extract to shared when the 2nd buyer page needs it. Internal living styleguide at
**`/design`**.

## Surfaces (route groups — §7.1 separation)

- **`app/(buyer)/`** — new light theme, no legacy chrome; each page brings its own nav/footer.
  Hosts Discover (`/`) + the styleguide.
- **`app/(legacy)/`** — the original plain-CSS shell (SiteNav + `.container`); dashboard, admin,
  account, scan, invite, checkout, event detail — kept working, migrated surface-by-surface.
- Legacy `globals.css` classes are preserved and scoped (`.container` / `.nav`) so they never leak
  into the buyer surface.

## Workflow

1. Design the page (Claude Design export) → save here as `docs/design/<page>.dc.html`.
2. Implement in `apps/web` on the token system + shadcn components, wired to the live API.
3. Verify (`typecheck` + `build` + dev-server screenshot) — buyer pages SSR for SEO.
4. Commit one page per commit on branch `design-refresh`.

## Page checklist

**Buyer (light):**
| Page | Mockup | Shipped |
|---|---|---|
| Discover (`/`) | `discover.dc.html` | ✅ wired to `/events` |
| Event detail (`/e/[org]/[event]`) | — | ✅ image hero + ticket panel |
| Attendee sign-in + account (`/account`) | — | ✅ sign-in wired; account on buyer surface (legacy bodies — redesign pending) |
| Home / landing | ☐ | ☐ |
| Checkout + confirmation | ☐ | ☐ (still legacy; reuses the proven flow) |
| My tickets / QR | ☐ | ☐ |

**Organizer Studio (dark) — see [`studio/README.md`](studio/README.md):**
| Page | Mockup | Shipped |
|---|---|---|
| Sign in / sign up | `organizer-sign-in.dc.html` | ✅ `/organizer/sign-in`+`sign-up` + flow fix |
| Dashboard shell (sidebar + org switcher) | (in studio mockups) | ☐ |
| Events — Live/Draft/Past tabs | `studio/studio-events.html` | ☐ ← next priority |
| Overview / home (KPIs) | `studio/studio-overview.html` | ☐ |
| Orders & support | `studio/studio-orders.html` | ☐ |
| Reporting · Payouts · Team · Settings · Event editor | ☐ | ☐ |
| Scanner PWA | ☐ | ☐ |

## Known backend gaps (buyer surface)

The image-forward design needs data the API doesn't expose yet. Immediate next step:
- **Event `imageUrl`** (expand-migration on `events` → discovery API → organizer editor) — the
  Discover grid/featured currently use hatched poster placeholders.
- **Category** + **geo/location** (powers the category chips + "Where" search — currently visual
  scaffold only).
- **Availability tags** ("Selling fast"/"Few left") — list endpoint has no per-event availability.
