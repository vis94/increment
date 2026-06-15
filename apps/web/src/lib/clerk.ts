// Single source of truth for "is Clerk fully configured" — evaluated on the SERVER so it can
// see the runtime CLERK_SECRET_KEY (the publishable key alone is not enough: clerkMiddleware
// and ClerkProvider's SSR auth() both need the secret, and a half-config crashes them).
//
// Server components (layout + the dashboard page gates) call this and only ever mount Clerk
// UI / client auth when it returns true — so a missing or partial Clerk config degrades to the
// public guest experience instead of erroring (§4.2). The buyer flow never depends on Clerk.
export function isClerkConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);
}
