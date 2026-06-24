import { PERMISSIONS } from './permissions';

// MFA enforcement (9.6). Privileged/sensitive actions require the acting user to have 2FA enabled
// (reported by the identity provider → Principal.mfaEnabled). SAFE BY DEFAULT: every permission
// requires MFA EXCEPT this small allowlist of low-risk reads + door scan — so a NEW permission is
// MFA-gated unless explicitly exempted here.
const MFA_EXEMPT = new Set<string>([
  PERMISSIONS.EVENT_VIEW,
  PERMISSIONS.ORDER_VIEW,
  PERMISSIONS.REFUND_VIEW,
  PERMISSIONS.CONNECT_VIEW,
  PERMISSIONS.PAYOUT_VIEW,
  PERMISSIONS.TICKET_SCAN,
]);

export function permissionRequiresMfa(permission: string): boolean {
  return !MFA_EXEMPT.has(permission);
}

// Env-gated so it's rolled out only AFTER privileged accounts (admins + organizers) have set up MFA
// in Clerk — flipping it on before that would lock them out of sensitive actions. Off unless
// MFA_ENFORCEMENT=on. When on, a privileged user without 2FA gets 403 'mfa_required' on sensitive
// routes (the frontend prompts them to enrol) but can still sign in + use read-only surfaces.
export function isMfaEnforced(): boolean {
  return process.env.MFA_ENFORCEMENT === 'on';
}
