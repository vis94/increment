// Email is the buyer anchor (§4.2) and the merge key for GUEST→REGISTERED (INV-7).
// Always store/compare the normalized form.
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
