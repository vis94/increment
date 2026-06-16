import { Module } from '@nestjs/common';
import { TICKET_SIGNER } from './ticket-signer';
import { createTicketSigner } from './create-ticket-signer';
import { FulfillmentService } from './fulfillment.service';
import { FulfillmentController } from './fulfillment.controller';

// Fulfillment context (ADR-009). Provides the TICKET_SIGNER seam — GCP Cloud KMS in prod, the
// in-process LocalDevSigner in dev/tests — selected by createTicketSigner(). The KMS SDK never
// escapes this module (HR-8, import-linted). Exposes the door-scan / JWKS / revocation HTTP
// surface and FulfillmentService (whose revokeTicket() Phase 5 refunds will call).
@Module({
  controllers: [FulfillmentController],
  providers: [{ provide: TICKET_SIGNER, useFactory: createTicketSigner }, FulfillmentService],
  exports: [TICKET_SIGNER, FulfillmentService],
})
export class FulfillmentModule {}
