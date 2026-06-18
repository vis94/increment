import { formatCents } from '../../shared/money';

// Minimal, dependency-free HTML for the order-confirmation / ticket-delivery email. QR images
// are sent as PNG ATTACHMENTS (reliable across mail clients, unlike data-URI/SVG inline) and
// listed here by attendee/ticket. Kept deliberately plain — a richer branded template is a
// later polish; correctness (right tickets, right buyer) is what matters now.

export interface ConfirmationTicket {
  id: string;
  ticketTypeName: string;
  attachmentFilename: string; // the QR PNG attached to the email
}

export interface ConfirmationEmailModel {
  eventTitle: string;
  orderId: string;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  feeCents: number;
  amountCents: number;
  tickets: ConfirmationTicket[];
}

export function confirmationSubject(m: ConfirmationEmailModel): string {
  return `Your tickets for ${m.eventTitle}`;
}

export function confirmationHtml(m: ConfirmationEmailModel): string {
  const fmt = (c: number) => formatCents(c, m.currency);
  const rows = m.tickets
    .map(
      (t, i) =>
        `<li style="margin:8px 0"><strong>Ticket ${i + 1}</strong> — ${escapeHtml(t.ticketTypeName)}<br/>` +
        `<span style="color:#666">QR code attached as <code>${escapeHtml(t.attachmentFilename)}</code></span></li>`,
    )
    .join('');
  const moneyRow = (label: string, c: number) =>
    `<tr><td style="padding:2px 12px 2px 0;color:#666">${label}</td><td style="text-align:right">${fmt(c)}</td></tr>`;
  return `<!doctype html><html><body style="font-family:system-ui,Arial,sans-serif;color:#111">
  <h2 style="margin:0 0 4px">You're going to ${escapeHtml(m.eventTitle)} 🎟️</h2>
  <p style="color:#666;margin:0 0 16px">Order <code>${m.orderId}</code> is confirmed. Your tickets are attached as QR codes — show them at the door.</p>
  <ul style="list-style:none;padding:0">${rows}</ul>
  <table style="border-collapse:collapse;margin-top:16px">
    ${moneyRow('Subtotal', m.subtotalCents)}
    ${m.discountCents > 0 ? moneyRow('Discount', -m.discountCents) : ''}
    ${m.taxCents > 0 ? moneyRow('Tax', m.taxCents) : ''}
    ${moneyRow('Service fee', m.feeCents)}
    <tr><td style="padding-top:6px;font-weight:600">Total paid</td><td style="text-align:right;padding-top:6px;font-weight:600">${fmt(m.amountCents)}</td></tr>
  </table>
  </body></html>`;
}

export function confirmationText(m: ConfirmationEmailModel): string {
  const lines = m.tickets.map((t, i) => `  Ticket ${i + 1}: ${t.ticketTypeName} (QR attached: ${t.attachmentFilename})`);
  return [
    `You're going to ${m.eventTitle}!`,
    `Order ${m.orderId} is confirmed.`,
    '',
    'Tickets:',
    ...lines,
    '',
    `Total paid: ${formatCents(m.amountCents, m.currency)}`,
  ].join('\n');
}

// ─── Organization invitation (Phase 6 team management / admin onboarding) ─────────────────────
export interface InvitationEmailModel {
  organizationName: string;
  roleName: string; // human role label, e.g. 'Organization Staff'
  claimUrl: string; // single-use, time-boxed claim link
}

export function invitationSubject(m: InvitationEmailModel): string {
  return `You've been invited to ${m.organizationName} on Increment`;
}

export function invitationHtml(m: InvitationEmailModel): string {
  return `<div style="font-family:system-ui,sans-serif;max-width:520px">
  <h2 style="margin:0 0 8px">Join ${escapeHtml(m.organizationName)} 🎟️</h2>
  <p style="color:#444">You've been invited to join <strong>${escapeHtml(m.organizationName)}</strong>
  as <strong>${escapeHtml(m.roleName)}</strong> on Increment.</p>
  <p style="margin:20px 0">
    <a href="${escapeHtml(m.claimUrl)}" style="background:#111;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Accept invitation</a>
  </p>
  <p style="color:#888;font-size:13px">Sign in with this email address to accept. This link is single-use and expires soon.
  If you weren't expecting this, you can ignore it.</p>
</div>`;
}

export function invitationText(m: InvitationEmailModel): string {
  return [
    `You've been invited to join ${m.organizationName} as ${m.roleName} on Increment.`,
    '',
    `Accept your invitation (sign in with this email): ${m.claimUrl}`,
    '',
    'This link is single-use and expires soon. If you weren’t expecting this, ignore this email.',
  ].join('\n');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
