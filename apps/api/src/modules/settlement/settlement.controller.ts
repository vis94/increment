import { BadRequestException, Body, Controller, Get, Param, Post } from '@nestjs/common';
import { RequirePermissions } from '../identity/require-permissions.decorator';
import { PERMISSIONS } from '../identity/permissions';
import { ConnectService } from './connect.service';
import { SettlementWebhookService } from './settlement-webhook.service';

interface OnboardingLinkDto {
  // The organizer's own (first-party) web origin builds these; Stripe redirects the organizer's
  // browser back to them after KYC. Falls back to WEB_APP_URL when omitted.
  returnUrl?: string;
  refreshUrl?: string;
  email?: string;
}

// Organizer-facing settlement surface (Phase 5): Connect onboarding + payouts list. Org-scoped:
// the :orgId path param is what the global PermissionsGuard checks the caller's permissions against
// (INV-3/INV-6).
@Controller('orgs/:orgId')
export class SettlementController {
  constructor(
    private readonly connect: ConnectService,
    private readonly webhooks: SettlementWebhookService,
  ) {}

  // Stripe payouts to the organizer's bank (mirrored from payout.* webhooks) — "when/how much".
  @Get('payouts')
  @RequirePermissions(PERMISSIONS.PAYOUT_VIEW)
  payouts(@Param('orgId') orgId: string) {
    return this.webhooks.listPayouts(orgId);
  }

  // Start/resume Stripe Express KYC; returns a hosted onboarding URL to redirect the organizer to.
  @Post('connect/onboarding-link')
  @RequirePermissions(PERMISSIONS.CONNECT_MANAGE)
  async onboardingLink(@Param('orgId') orgId: string, @Body() body: OnboardingLinkDto = {}) {
    const base = process.env.WEB_APP_URL ?? 'http://localhost:3000';
    const returnUrl = body.returnUrl ?? `${base}/dashboard/${orgId}?connect=return`;
    const refreshUrl = body.refreshUrl ?? `${base}/dashboard/${orgId}?connect=refresh`;
    if (!/^https?:\/\//.test(returnUrl) || !/^https?:\/\//.test(refreshUrl)) {
      throw new BadRequestException('returnUrl and refreshUrl must be absolute http(s) URLs');
    }
    return this.connect.startOnboarding(orgId, { returnUrl, refreshUrl }, body.email);
  }

  // Current Connect status for the dashboard panel (refreshes from Stripe when an account exists).
  @Get('connect/status')
  @RequirePermissions(PERMISSIONS.CONNECT_VIEW)
  status(@Param('orgId') orgId: string) {
    return this.connect.refreshStatus(orgId);
  }
}
