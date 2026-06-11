import type { ExternalIdentity, IdentityProvider } from './identity-provider';

// Test/dev provider so the identity + RBAC logic is fully verifiable without a live Clerk.
// A "token" is just a key into a registered fixture map.
export class FakeIdentityProvider implements IdentityProvider {
  private readonly fixtures = new Map<string, ExternalIdentity>();

  register(token: string, identity: ExternalIdentity): this {
    this.fixtures.set(token, identity);
    return this;
  }

  async verifySession(token: string): Promise<ExternalIdentity> {
    const identity = this.fixtures.get(token);
    if (!identity) throw new Error('invalid session token');
    return identity;
  }
}
