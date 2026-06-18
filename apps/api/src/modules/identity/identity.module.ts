import { Module } from '@nestjs/common';
import { IdentityController } from './identity.controller';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { ImpersonationService } from './impersonation.service';
import { IDENTITY_PROVIDER, type IdentityProvider } from './identity-provider';
import { ClerkIdentityProvider } from './clerk-identity.provider';
import { FakeIdentityProvider } from './fake-identity.provider';
import { AuthGuard } from './auth.guard';

// Identity & Orgs context. Selects the real Clerk provider when configured, else a Fake
// (dev). Exports the provider + AuthGuard so the global guards (AppModule) can inject them.
@Module({
  controllers: [IdentityController, InvitationsController],
  providers: [
    {
      provide: IDENTITY_PROVIDER,
      useFactory: (): IdentityProvider =>
        process.env.CLERK_SECRET_KEY ? new ClerkIdentityProvider() : new FakeIdentityProvider(),
    },
    AuthGuard,
    InvitationsService,
    ImpersonationService,
  ],
  exports: [IDENTITY_PROVIDER, AuthGuard, InvitationsService, ImpersonationService],
})
export class IdentityModule {}
