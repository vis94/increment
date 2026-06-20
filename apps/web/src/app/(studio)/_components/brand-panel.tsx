// Left "spotlight" brand panel for the organizer auth screens (docs/design/organizer-sign-in).
// Dark, with the lime accent + ambient glows. Hidden on small screens (form-only on mobile).
export function StudioBrandPanel() {
  return (
    <div className="relative hidden flex-[1.05] flex-col justify-between overflow-hidden border-r border-border bg-[oklch(0.15_0.008_260)] px-14 py-[52px] lg:flex">
      {/* ambient glows */}
      <div
        className="pointer-events-none absolute -left-[120px] -top-[180px] h-[560px] w-[560px] rounded-full"
        style={{ background: 'radial-gradient(circle, oklch(0.84 0.19 130 / 0.16), transparent 68%)' }}
      />
      <div
        className="pointer-events-none absolute -bottom-[220px] -right-[160px] h-[600px] w-[600px] rounded-full"
        style={{ background: 'radial-gradient(circle, oklch(0.84 0.19 130 / 0.07), transparent 70%)' }}
      />

      {/* logo + Organizers badge */}
      <div className="relative flex items-center gap-[11px]">
        <span className="flex items-end gap-[3px]" aria-hidden>
          <span className="h-[10px] w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" />
          <span className="h-[16px] w-[5px] rounded-[1px] bg-[oklch(0.7_0.01_260)]" />
          <span className="h-[24px] w-[5px] rounded-[1px] bg-accent" />
        </span>
        <span className="text-[22px] font-extrabold tracking-[-0.02em] text-foreground">Increment</span>
        <span className="ml-2 rounded-md border border-accent/40 px-[9px] py-1 font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-accent">
          Organizers
        </span>
      </div>

      {/* center pitch */}
      <div className="relative max-w-[520px]">
        <div className="mb-[26px] font-mono text-[13px] font-medium uppercase tracking-[0.14em] text-accent">
          Organizer Console
        </div>
        <h1 className="mb-6 text-[56px] font-extrabold leading-[1.02] tracking-[-0.035em] text-foreground">
          Run the show
          <br />
          from one <span className="text-accent">place.</span>
        </h1>
        <p className="mb-10 text-lg leading-relaxed text-muted-foreground">
          Publish events, track sales in real time, manage entry, and get paid out — all from your
          Increment dashboard.
        </p>

        <div className="flex gap-10">
          <Stat value="12,400+" label="Events hosted" />
          <div className="w-px bg-border" />
          <Stat value="$48M" label="Paid to organizers" />
          <div className="w-px bg-border" />
          <Stat value="2 min" label="To publish" />
        </div>
      </div>

      {/* testimonial */}
      <div className="relative flex max-w-[520px] items-center gap-3.5">
        <div
          className="h-[38px] w-[38px] flex-none rounded-full"
          style={{
            background:
              'repeating-linear-gradient(135deg, oklch(0.3 0.012 260), oklch(0.3 0.012 260) 6px, oklch(0.24 0.01 260) 6px, oklch(0.24 0.01 260) 12px)',
          }}
        />
        <p className="m-0 text-sm leading-relaxed text-[oklch(0.6_0.01_260)]">
          “We sold out our first three shows on Increment. The dashboard makes door management
          painless.”
          <br />
          <span className="font-mono text-xs text-muted-foreground">— Mara L., The Lantern Room</span>
        </p>
      </div>
    </div>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <div className="text-[30px] font-extrabold tracking-[-0.02em] text-foreground">{value}</div>
      <div className="mt-[5px] font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
        {label}
      </div>
    </div>
  );
}
