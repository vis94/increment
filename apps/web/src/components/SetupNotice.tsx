// Shown on the organizer dashboard when Clerk isn't configured locally. The buyer flow works
// without auth (guest checkout, §4.2), but organizer authoring needs a signed-in user.
export function SetupNotice() {
  return (
    <div className="card">
      <h1>Organizer dashboard</h1>
      <p>Sign-in isn't configured for this environment yet.</p>
      <p className="muted">
        Set <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code> and <code>CLERK_SECRET_KEY</code> in{' '}
        <code>apps/web/.env.local</code> (and <code>CLERK_SECRET_KEY</code> on the API) to enable
        organizer accounts. The buyer experience works without it.
      </p>
    </div>
  );
}
