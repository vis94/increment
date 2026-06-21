// Shown on the organizer/account surfaces when Clerk isn't configured locally. The buyer flow works
// without auth (guest checkout, §4.2); organizer authoring needs a signed-in user. Renders inside a
// themed surface wrapper, so design-system tokens adapt to light (buyer) or dark (studio).
export function SetupNotice() {
  return (
    <div className="mx-auto max-w-[520px] px-6 py-16">
      <div className="rounded-2xl border border-border bg-card p-6">
        <h1 className="text-lg font-bold">Sign-in isn’t configured</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Set{' '}
          <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[12px]">
            NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
          </code>{' '}
          and{' '}
          <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[12px]">CLERK_SECRET_KEY</code>{' '}
          in{' '}
          <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[12px]">apps/web/.env.local</code>{' '}
          (and on the API) to enable organizer accounts. The buyer experience works without it.
        </p>
      </div>
    </div>
  );
}
