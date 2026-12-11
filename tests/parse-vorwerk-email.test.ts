// Run with `npm test`. Fixtures copy the layout of real Vorwerk emails, with made-up people.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVorwerkEmail, parseAmount, nameKey, type IncomingEmail } from '../supabase/functions/_shared/parse-vorwerk-email.ts';

const SHOP = 'Vorwerk Romania <vorwerk-romania@mail.usemechanic.com>';
const CARE = 'Daniel (Vorwerk Romania) <romania@customercare.vorwerk.com>';

function email(subject: string, plainBody: string, from = SHOP): IncomingEmail {
  return { messageId: 'm1', from, to: 'x@example.com', subject, date: '2026-12-06T12:35:00Z', plainBody };
}

const SALE_BODY = `Bună ziua MARIA EXEMPLU,

Clientul tău tocmai a plasat o comandă. Mai jos găsești detaliile comenzii.

Client

Nume: Ana Test
Email: ana@example.com
Telefon: 0700000000

Comandă
Comandă: VWKRO190256
Data: 06 Dec 2026 14:35
Total: 936.06 RON
Produse cumpărate

Produs Cant. Preț
Cutter+ pentru Thermomix® TM7
SKU: 12144 1 936.06 RON

Cu stimă,

Vorwerk România

© 2026 Vorwerk România. Toate drepturile rezervate.`;

test('sale email', () => {
  const r = parseVorwerkEmail(email('Clientul tău a plasat comanda VWKRO190256 – Vorwerk România', SALE_BODY));
  assert.equal(r.kind, 'sale');
  if (r.kind !== 'sale') return;
  assert.equal(r.orderNumber, 'VWKRO190256');
  assert.equal(r.consultantName, 'MARIA EXEMPLU');
  assert.deepEqual(r.customer, { name: 'Ana Test', email: 'ana@example.com', phone: '0700000000' });
  assert.equal(r.total, 936.06);
  assert.equal(r.currency, 'RON');
  assert.equal(r.orderDateText, '06 Dec 2026 14:35');
  assert.deepEqual(r.items, [{ name: 'Cutter+ pentru Thermomix® TM7', sku: '12144', quantity: 1, price: 936.06 }]);
});

test('sale email flattened onto few lines (Gmail text conversion)', () => {
  const body = SALE_BODY.replace(/\n+/g, ' ').replace('Bună ziua', '\nBună ziua').replace(' Client ', '\nClient\n');
  const r = parseVorwerkEmail(email('Clientul tău a plasat comanda VWKRO190256 – Vorwerk România', body));
  assert.equal(r.kind, 'sale');
  if (r.kind !== 'sale') return;
  assert.equal(r.customer.email, 'ana@example.com');
  assert.equal(r.total, 936.06);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.sku, '12144');
});

test('English sale email', () => {
  const body = `Hello Ion Exemplu,

Your client has just made a purchase. Below are the order details.

Customer

Name: Otilia Test
Email: otilia@example.com
Phone: +40700000001

Order
Order: VWKRO189481
Date: 29 Nov 2026 10:00
Total: 1,234.50 RON
Products purchased

Product Qty Price
Thermomix® TM7
SKU: 63146 1 1,234.50 RON

Best regards,`;
  const r = parseVorwerkEmail(email('Your client placed order VWKRO189481 – Vorwerk Romania', body));
  assert.equal(r.kind, 'sale');
  if (r.kind !== 'sale') return;
  assert.equal(r.consultantName, 'Ion Exemplu');
  assert.equal(r.customer.phone, '+40700000001');
  assert.equal(r.total, 1234.5);
  assert.equal(r.items[0]?.name, 'Thermomix® TM7');
});

test('shipped email with several products and address', () => {
  const body = `Bună ziua ALINA EXEMPLU,

Comanda VWKRO184808 a fost pregătită și preluată de curier, urmând să fie livrată în curând.

Comandă

Comandă: VWKRO184808

Client

Nume: Andreea Test
Email: andreea@example.com
Telefon: +40700000002

Adresa de livrare

Andreea Test
Strada Exemplu
Nr 26
060104 București
București
Romania

Produse din acest colet

Produs Cant.
Thermomix® TM7
SKU: 63146 1
Thermomix® TM7 TV — Timbru verde
SKU: TV 1
Bol de mixare pentru Thermomix® TM7
SKU: 63121 1
Extra garanție 1 an
SKU: SMKGWARRANTY1Y 1

Mulțumim,

Vorwerk România`;
  const r = parseVorwerkEmail(email('Comanda VWKRO184808 a fost expediată – Vorwerk România', body));
  assert.equal(r.kind, 'shipped');
  if (r.kind !== 'shipped') return;
  assert.equal(r.orderNumber, 'VWKRO184808');
  assert.equal(r.consultantName, 'ALINA EXEMPLU');
  assert.equal(r.customer.name, 'Andreea Test');
  assert.equal(r.deliveryAddress, 'Andreea Test, Strada Exemplu, Nr 26, 060104 București, București, Romania');
  assert.equal(r.total, null);
  assert.deepEqual(
    r.items.map((i) => [i.name, i.sku, i.quantity, i.price]),
    [
      ['Thermomix® TM7', '63146', 1, null],
      ['Thermomix® TM7 TV — Timbru verde', 'TV', 1, null],
      ['Bol de mixare pentru Thermomix® TM7', '63121', 1, null],
      ['Extra garanție 1 an', 'SMKGWARRANTY1Y', 1, null],
    ],
  );
});

test('delivered email (format not seen yet)', () => {
  const r = parseVorwerkEmail(email('Comanda VWKRO184808 a fost livrată – Vorwerk România', 'Bună ziua ALINA EXEMPLU,\n'));
  assert.equal(r.kind, 'delivered');
});

test('consultant already assigned', () => {
  const r = parseVorwerkEmail(email('Un invitat are deja un consultant asociat pentru Thermomix', 'Bună ziua ALINA EXEMPLU,\nInvitatul de mai jos are deja un consultant alocat pentru Thermomix.'));
  assert.deepEqual(r, {
    kind: 'assigned',
    consultantName: 'ALINA EXEMPLU',
    summary: 'Un invitat are deja un consultant asociat pentru Thermomix',
  });
});

test('customer care ticket with order number', () => {
  const r = parseVorwerkEmail(email('Vorwerk Romania - Re: [External] Probabil urgent comanda VWKRO186685 (8814811)', 'Ticket-ID: 8814811\nBuna ziua, ...', CARE));
  assert.equal(r.kind, 'ticket');
  if (r.kind !== 'ticket') return;
  assert.equal(r.ticketNumber, '8814811');
  assert.deepEqual(r.orderNumbers, ['VWKRO186685']);
});

test('customer care survey is a ticket too', () => {
  const r = parseVorwerkEmail(email('Vorwerk Romania - Solicitarea # 8823846: Opinia dumneavoastră este importantă pentru noi!', 'Stimate client', CARE));
  assert.equal(r.kind, 'ticket');
  if (r.kind === 'ticket') assert.equal(r.ticketNumber, '8823846');
});

test('alternative customer care address', () => {
  const r = parseVorwerkEmail(email('Re: cerere', 'text', 'Vorwerk <customercare.romania@vorwerk.com>'));
  assert.equal(r.kind, 'ticket');
});

test('test and staging emails are ignored', () => {
  assert.equal(parseVorwerkEmail(email('VRO Staging Upcoming Consultation Appointment', 'x', 'VRO Staging <vorwerk-romania@mail.usemechanic.com>')).kind, 'ignored');
  assert.equal(parseVorwerkEmail(email('Today Testing 31 July Acum poți plasa comanda Thermomix la Vorwerk România', 'x')).kind, 'ignored');
});

test('other senders are ignored', () => {
  assert.equal(parseVorwerkEmail(email('Clientul tău a plasat comanda VWKRO1', SALE_BODY, 'someone@example.com')).kind, 'ignored');
});

test('parseAmount', () => {
  assert.equal(parseAmount('936.06'), 936.06);
  assert.equal(parseAmount('1,234.56'), 1234.56);
  assert.equal(parseAmount('1.234,56'), 1234.56);
  assert.equal(parseAmount('12,5'), 12.5);
});

test('nameKey', () => {
  assert.equal(nameKey('  FLORENTINA   Ioniță '), 'florentina ionita');
});

test('sale email whose products have no SKU codes', () => {
  const body = `Vorwerk România

Bună ziua MARIA EXEMPLU,

Clientul tău tocmai a plasat o comandă. Mai jos găsești detaliile comenzii.

Client

Nume: Ana Test
Email: ana@example.com
Telefon: 0700000000

Comandă
Comandă: VWKRO190053
Data: 04 Dec 2026 17:37
Total: 2587.79 RON
Produse cumpărate

Produs Cant. Preț
Thermomix® TM7 1 8702.47 RON
Thermomix® TM7 TV — Timbru verde 1 10.89 RON
Bol de mixare pentru Thermomix® TM7 1 1711.65 RON
Extra garanție 1 an 1 267.45 RON

Cu stimă,

Vorwerk România`;
  const r = parseVorwerkEmail(email('Clientul tău a plasat comanda VWKRO190053 – Vorwerk România', body));
  assert.equal(r.kind, 'sale');
  if (r.kind !== 'sale') return;
  assert.equal(r.total, 2587.79);
  assert.deepEqual(
    r.items.map((i) => [i.name, i.sku, i.quantity, i.price]),
    [
      ['Thermomix® TM7', '', 1, 8702.47],
      ['Thermomix® TM7 TV — Timbru verde', '', 1, 10.89],
      ['Bol de mixare pentru Thermomix® TM7', '', 1, 1711.65],
      ['Extra garanție 1 an', '', 1, 267.45],
    ],
  );
});

test('customer care reply starting with RE: keeps the ticket number from the subject', () => {
  const r = parseVorwerkEmail(email('RE: [External] TM7- CLIENT EXEMPLU (8876078)', 'Buna ziua,\nVa multumim.\n(123456)', CARE));
  assert.equal(r.kind, 'ticket');
  if (r.kind === 'ticket') assert.equal(r.ticketNumber, '8876078');
});
