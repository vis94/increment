import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { TICKET_SIGNER } from './ticket-signer';
import { createTicketSigner } from './create-ticket-signer';
import { FulfillmentService } from './fulfillment.service';
import { FulfillmentController } from './fulfillment.controller';
import { MeTicketsController } from './me-tickets.controller';
import { MeTicketsService } from './me-tickets.service';

// Fulfillment context (ADR-009). Provides the TICKET_SIGNER seam — GCP Cloud KMS in prod, the
// in-process LocalDevSigner in dev/tests — selected by createTicketSigner(). The KMS SDK never
// escapes this module (HR-8, import-linted). Exposes the door-scan / JWKS / revocation HTTP
// surface and FulfillmentService (whose revokeTicket() Phase 5 refunds will call).
@Module({
  imports: [CatalogModule], // event/ticket-type labels for buyer self-service tickets (HR-2 seam)
  controllers: [FulfillmentController, MeTicketsController],
  providers: [{ provide: TICKET_SIGNER, useFactory: createTicketSigner }, FulfillmentService, MeTicketsService],
  exports: [TICKET_SIGNER, FulfillmentService],
})
export class FulfillmentModule {}
