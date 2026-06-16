import { LocalDevSigner } from './local-dev-signer.provider';
import type { TicketSigner } from './ticket-signer';

// Env-selection for the ticket signer — GCP Cloud KMS when configured, else the in-process
// LocalDevSigner (dev/tests), mirroring SettlementModule's Stripe-vs-Fake choice. Shared by
// the Nest module factory AND the standalone worker (worker.ts), which has no Nest DI. The KMS
// provider is imported lazily so the worker/tests don't pull in @google-cloud/kms unless it's
// actually selected.
export function createTicketSigner(): TicketSigner {
  if (process.env.GCP_KMS_KEY_NAME) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { KmsTicketSigner } = require('./kms-ticket-signer.provider') as typeof import('./kms-ticket-signer.provider');
    return new KmsTicketSigner();
  }
  return new LocalDevSigner();
}
