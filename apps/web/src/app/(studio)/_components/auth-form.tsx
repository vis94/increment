'use client';

import { SignIn, SignUp } from '@clerk/nextjs';
import { dark } from '@clerk/themes';

// Clerk's prebuilt SignIn/SignUp, themed to the dark Studio surface (lime primary). We use Clerk's
// component (not a hand-built form) so the auth flow keeps MFA, email verification, password reset,
// lockout, and bot protection — important for a platform handling money + PII. Our own heading +
// footer links wrap it (Clerk's header/footer are hidden); social buttons appear once the matching
// connections are enabled in the Clerk dashboard.
const appearance = {
  baseTheme: dark,
  variables: {
    colorPrimary: '#a3e635', // lime ≈ oklch(0.84 0.19 130)
    colorBackground: 'transparent',
    colorText: '#f5f6f7',
    colorTextSecondary: '#9aa0a6',
    colorInputBackground: 'rgba(255,255,255,0.03)',
    borderRadius: '12px',
    fontFamily: 'var(--font-hanken)',
  },
  elements: {
    rootBox: 'w-full',
    cardBox: 'w-full shadow-none',
    card: 'bg-transparent shadow-none border-0 p-0',
    header: 'hidden',
    footer: 'hidden',
    formButtonPrimary:
      'bg-[#a3e635] text-[#13280a] font-bold text-[15px] normal-case shadow-none hover:bg-[#b6f24a]',
    socialButtonsBlockButton: 'border-white/15 bg-white/[0.03] text-white hover:bg-white/[0.06]',
    formFieldInput: 'bg-white/[0.03] border-white/15',
    dividerLine: 'bg-white/10',
    dividerText: 'text-white/40',
  },
} as const;

export function OrganizerSignIn() {
  return (
    <SignIn
      path="/organizer/sign-in"
      signUpUrl="/organizer/sign-up"
      fallbackRedirectUrl="/dashboard"
      appearance={appearance}
    />
  );
}

export function OrganizerSignUp() {
  return (
    <SignUp
      path="/organizer/sign-up"
      signInUrl="/organizer/sign-in"
      fallbackRedirectUrl="/dashboard"
      appearance={appearance}
    />
  );
}
