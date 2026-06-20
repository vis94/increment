import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

// The organizer dashboard and the registered-attendee account require a session; buyer pages,
// /organizer/sign-in|up, /invite (own modal), and the /api proxy stay public (guest checkout §4.2 —
// the API enforces its own auth/RBAC on every protected endpoint).
// The organizer dashboard sends unauthenticated users to the dedicated dark organizer sign-in
// (its own surface), NOT Clerk's generic hosted page; /account/admin use the default flow.
const isDashboard = createRouteMatcher(['/dashboard(.*)']);
const isProtected = createRouteMatcher(['/account(.*)', '/admin(.*)']);

// clerkMiddleware REQUIRES the secret key. Engage it only when Clerk is fully configured;
// otherwise pass everything through so the buyer flow + /api proxy work even when Clerk is
// absent or only half-configured (e.g. a publishable key set without the secret). Read at
// runtime under `next start`, so a deploy that sets the secret needs no rebuild.
const clerkConfigured = Boolean(
  process.env.CLERK_SECRET_KEY && process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
);

export default clerkConfigured
  ? clerkMiddleware(async (auth, req) => {
      if (isDashboard(req)) {
        await auth.protect({
          unauthenticatedUrl: new URL('/organizer/sign-in', req.url).toString(),
        });
      } else if (isProtected(req)) {
        await auth.protect();
      }
    })
  : () => NextResponse.next();

export const config = {
  // Run on everything except static assets/_next internals (and on API routes, per Clerk docs).
  matcher: [
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    '/(api|trpc)(.*)',
  ],
};
