import { createClerkClient, verifyToken } from '@clerk/backend';
import type { ExternalIdentity, IdentityProvider } from './identity-provider';

// HR-7: this is the ONLY file permitted to import the Clerk SDK. Everything else depends
// on the IdentityProvider interface. Enforced by the import-lint rule in
// .dependency-cruiser.cjs.
export class ClerkIdentityProvider implements IdentityProvider {
  private readonly client: ReturnType<typeof createClerkClient>;

  constructor(private readonly secretKey: string = process.env.CLERK_SECRET_KEY ?? '') {
    this.client = createClerkClient({ secretKey });
  }

  async verifySession(token: string): Promise<ExternalIdentity> {
    const claims = await verifyToken(token, { secretKey: this.secretKey });
    const externalAuthId = claims.sub;
    if (!externalAuthId) throw new Error('Clerk token missing subject');

    const user = await this.client.users.getUser(externalAuthId);
    const primary =
      user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId) ??
      user.emailAddresses[0];
    const email = primary?.emailAddress;
    if (!email) throw new Error('Clerk identity has no email');

    const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || undefined;
    // twoFactorEnabled comes free off the user we already fetched — no extra call (9.6 MFA gate).
    return { externalAuthId, email, name, mfaEnabled: user.twoFactorEnabled ?? false };
  }
}
