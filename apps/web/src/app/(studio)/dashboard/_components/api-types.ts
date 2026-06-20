// Wire shapes for the Studio dashboard (mirror the apps/api organizer endpoints). Local to the
// Studio surface for now; promoting to packages/contracts is the planned follow-up.

export interface SalesReport {
  ordersCount: number;
  grossSalesCents: number;
  discountsCents: number;
  taxCollectedCents: number;
  platformFeesCents: number;
  totalChargedCents: number;
  refundedCents: number;
  netCollectedCents: number;
}

export interface OrderRow {
  id: string;
  eventId: string;
  status: string;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
  buyerEmail: string | null;
  createdAt: string | null;
}

export interface OrderDetailItem {
  id: string;
  qty: number;
  unitPriceCents: number;
  taxCents: number;
}

export interface OrderDetail {
  id: string;
  eventId: string;
  buyerEmail: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  refundedCents: number;
  refundable: boolean;
  createdAt: string | null;
  items: OrderDetailItem[];
}

export interface ConnectStatus {
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  needsOnboarding: boolean;
}

export interface Payout {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  arrivalDate: string | null;
}

export interface EventSummary {
  eventId: string;
  capacity: number;
  sold: number;
  held: number;
  available: number;
}

export interface TicketTypeInventory {
  total: number;
  sold: number;
  held: number;
  available: number;
}

export interface SalesTimePoint {
  date: string; // YYYY-MM-DD (UTC)
  grossCents: number;
  orders: number;
  tickets: number;
}

export interface TicketTypeSales {
  ticketTypeId: string;
  soldQty: number;
  grossCents: number;
}

export interface OrgMember {
  userId: string;
  email: string;
  name: string | null;
  roleKey: string;
  joinedAt: string | null;
}
