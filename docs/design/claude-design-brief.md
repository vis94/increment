# Increment — Claude Design brief (paste this in)

Paste this at the **start of a Claude Design session** so the page you design comes back already
speaking our design system. Then export it and hand it to Claude Code — implementation is then
near-mechanical.

---

**You are designing a page for Increment, an event-ticketing marketplace. Match this design
system exactly. Do not invent new colors, fonts, or radii.**

### Voice & feel
Light, editorial, premium — Eventbrite-grade readability with a confident modern-commerce edge.
White space is generous. Big display headlines. One accent color used sparingly.

### Color tokens (OKLCH — use these literally)
- Page background: `oklch(1 0 0)` (white)
- Ink / primary text & primary buttons: `oklch(0.18 0.01 250)` (near-black)
- Secondary text: `oklch(0.5 0.01 250)`
- Subtle surface (cards bg, footer, featured panel): `oklch(0.97 0.004 250)`
- Hairline borders: `oklch(0.9 0.004 250)`
- **Accent — lime green**: `oklch(0.84 0.19 130)`, text on it `oklch(0.2 0.04 130)`. Use ONLY for:
  search button, the "Featured"/status chip, availability tags, the logo mark. Never for body text.
- Muted headline tail (e.g. the 2nd word of a hero): `oklch(0.72 0.02 250)`

### Type
- Display / body: **Hanken Grotesk** (weights 400–900; headlines 800, tight tracking ≈ `-0.03em`).
- Mono accents: **JetBrains Mono** — use for eyebrows, dates, prices, and small uppercase labels
  (letter-spacing ≈ `0.1em`, uppercase). This mono-label treatment is a signature of the system.

### Shape & layout
- Radii: cards `14px`; buttons, chips, pills, search bar ends → fully rounded (`9999px`); small
  badges `7px`. Featured panel `20px`.
- Page: max content width **1280px**, side gutters **50px** (desktop), grid gaps **28px**.
- Buttons: primary = ink fill, white text, pill. Secondary = white with hairline border, pill.
  Accent (search) = lime fill, dark-green text.

### Components to reuse (name them this way)
Button (primary / secondary / ghost / danger / link) · Card · Badge (default / accent / success /
warning / danger) · Input · Label · event card (square poster on top → mono date → bold title →
organizer line → divider → "from $X" + "Tickets →") · featured banner (split: image left, content
right) · segmented search bar (What / Where / When + lime Search) · category chips (active = ink
fill) · nav (logo mark + links + Sign In + "Sell Tickets" pill) · footer.

### Data realities (design only with fields that exist)
Each event has: **title, organizer name, start date/time, "from" price, cover image (imageUrl)**.
There is **no** category, venue/city, or "selling fast" tag in the data yet — if you use them, mark
them clearly as optional/placeholder so they can be omitted. Money is always server-formatted
(show `$45.00`, `Free`, or "from $X"); never invent totals.

### Output
- One **page per export** (a full journey, not loose components).
- Prefer **React + Tailwind** output (it drops straight into our `apps/web` + shadcn/ui), or clean
  static HTML. Keep it responsive (mobile-first for buyer pages) and accessible (labels, focus,
  contrast — WCAG 2.1 AA).
- Buyer pages are server-rendered for SEO; avoid client-only patterns for above-the-fold content.

---

> Keeping the system in sync the other direction: our in-repo components/tokens are pushed to a
> **claude.ai/design** design-system project via Claude Code's `/design-sync` (DesignSync). Design
> new pages on top of that project and they inherit these components automatically.
