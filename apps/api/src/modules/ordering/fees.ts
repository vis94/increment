// Platform fee policy (ADR-002). The fee is ADDED ON TOP of face value — the buyer pays
// face + fee, the organizer's net is the face value. The rate is data, not code (INV-6 spirit):
// it cascades event override → organization → platform default, each field independently, so
// any tier can be tuned per customer/event with no deploy. Always computed server-side (INV-5).

export interface FeePolicy {
  bps: number; // basis points of face value (500 = 5.00%)
  flatCents: number; // flat add-on per ticket
}

// Platform default applied when neither the event nor the org overrides a field.
export const PLATFORM_DEFAULT_FEE: FeePolicy = { bps: 700, flatCents: 0 }; // 7%

export interface FeeSource {
  feeBps: number | null;
  feeFlatCents: number | null;
}

export function resolveFeePolicy(sources: { event?: FeeSource | null; org?: FeeSource | null }): FeePolicy {
  const { event, org } = sources;
  return {
    bps: event?.feeBps ?? org?.feeBps ?? PLATFORM_DEFAULT_FEE.bps,
    flatCents: event?.feeFlatCents ?? org?.feeFlatCents ?? PLATFORM_DEFAULT_FEE.flatCents,
  };
}

/** Compute the platform fee in integer minor units (INV-5). `totalQty` = sum of all line qtys. */
export function computeFeeCents(faceCents: number, totalQty: number, policy: FeePolicy): number {
  return Math.round((faceCents * policy.bps) / 10000) + policy.flatCents * totalQty;
}
