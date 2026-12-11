/**
 * Turns one email from Vorwerk Romania into structured data.
 *
 * Pure module with no imports, so it runs unchanged in the Supabase Edge Function (Deno)
 * and in the Node test runner (`npm test`).
 *
 * Email kinds:
 * - sale:     "Clientul tău a plasat comanda VWKRO… – Vorwerk România" (or English "Your client placed order …")
 * - shipped:  "Comanda VWKRO… a fost expediată – Vorwerk România"
 * - delivered: not seen yet; matched on "livrată" / "delivered" so it works once Vorwerk starts sending it
 * - assigned: "Un invitat are deja un consultant asociat …"
 * - ticket:   anything from the customer care desk (ticket number in the subject)
 * - ignored:  staging/test emails, account notices and everything else
 */

export type EmailKind = 'sale' | 'shipped' | 'delivered' | 'assigned' | 'ticket' | 'ignored';

export interface IncomingEmail {
  messageId: string;
  threadId?: string;
  from: string;
  to: string;
  cc?: string;
  subject: string;
  date: string; // ISO 8601
  plainBody: string;
}

export interface Customer {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface LineItem {
  name: string;
  sku: string;
  quantity: number;
  price: number | null; // RON, only in sale emails
}

export interface OrderEmail {
  kind: 'sale' | 'shipped' | 'delivered';
  orderNumber: string;
  consultantName: string | null;
  customer: Customer;
  total: number | null;
  currency: string | null;
  orderDateText: string | null;
  deliveryAddress: string | null;
  items: LineItem[];
}

export interface AssignedEmail {
  kind: 'assigned';
  consultantName: string | null;
  summary: string;
}

export interface TicketEmail {
  kind: 'ticket';
  ticketNumber: string | null;
  orderNumbers: string[];
  summary: string;
}

export interface IgnoredEmail {
  kind: 'ignored';
  reason: string;
}

export type ParsedEmail = OrderEmail | AssignedEmail | TicketEmail | IgnoredEmail;

const VORWERK_SHOP_SENDER = /vorwerk-romania@mail\.usemechanic\.com/i;
const CUSTOMER_CARE_SENDER = /@customercare\.vorwerk\.com|customercare\.romania@vorwerk\.com/i;
const ORDER_NUMBER = /\bVWKRO\d+\b/g;

/** Collapses whitespace so that line breaks from Gmail's HTML-to-text conversion don't matter. */
function flatten(text: string): string {
  return text
    .replace(/\xa0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** "936.06", "1,234.56", "1.234,56" -> number */
export function parseAmount(raw: string): number | null {
  const value = raw.trim();
  let normalized: string;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value)) normalized = value.replace(/,/g, '');
  else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(value)) normalized = value.replace(/\./g, '').replace(',', '.');
  else normalized = value.replace(',', '.');
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

function field(text: string, labels: string[]): string | null {
  for (const label of labels) {
    // eslint-disable-next-line security/detect-non-literal-regexp -- labels are constants from this file
    const match = new RegExp(`(?:^|\\n|\\s)${label}:\\s*([^\\n]+)`, 'i').exec(text);
    if (match?.[1]) {
      const value = oneLine(match[1]);
      // Gmail's text conversion can put the next label on the same line, e.g. "Email: a@b.ro Telefon: 07..."
      const cut = value.split(/\s(?:Nume|Name|Email|Telefon|Phone|Comandă|Order|Data|Date|Total):/i)[0];
      return cut?.trim() || null;
    }
  }
  return null;
}

/** Name after "Bună ziua" / "Hello", up to the comma. */
export function greetingName(text: string): string | null {
  const match = /(?:Bună ziua|Buna ziua|Hello)\s+([^,\s][^,\n]*),/i.exec(text);
  return match?.[1] ? oneLine(match[1]) : null;
}

/** Text between the first heading in `starts` and the first marker in `ends`. */
function section(text: string, starts: RegExp, ends: RegExp): string | null {
  const start = starts.exec(text);
  if (!start) return null;
  const rest = text.slice(start.index + start[0].length);
  const end = ends.exec(rest);
  return end ? rest.slice(0, end.index) : rest;
}

const ITEMS_START = /Produse cumpărate|Produse din acest colet|Products purchased|Products in this (?:parcel|package)|Products/i;
const ITEMS_END = /\n(?:Cu stimă|Mulțumim|Multumim|Best regards|Kind regards|Thank you|Thanks)|©/i;
const ITEMS_HEADER = /^\s*(?:Produs\s+Cant\.?(?:\s+Preț)?|Product\s+Qty\.?(?:\s+Price)?)\s*/i;
const ITEM = /SKU:\s*(\S+)\s+(\d+)(?:\s+([\d.,]+)\s*RON)?/g;

export function parseItems(text: string): LineItem[] {
  const block = section(text, ITEMS_START, ITEMS_END);
  if (!block) return [];
  const items: LineItem[] = [];
  let cursor = 0;
  for (const match of block.matchAll(ITEM)) {
    const name = oneLine(block.slice(cursor, match.index).replace(ITEMS_HEADER, ''));
    cursor = (match.index ?? 0) + match[0].length;
    items.push({
      name,
      sku: match[1] ?? '',
      quantity: Number(match[2]),
      price: match[3] ? parseAmount(match[3]) : null,
    });
  }
  if (items.length) return items;

  // Some emails list products without SKU codes: "Thermomix® TM7 1 8702.47 RON ...".
  for (const chunk of oneLine(block).replace(ITEMS_HEADER, '').split(' RON')) {
    const words = chunk.trim().split(' ');
    const price = words.pop() ?? '';
    const quantity = words.pop() ?? '';
    if (!words.length || !/^\d{1,3}$/.test(quantity) || !/^[\d.,]+$/.test(price)) continue;
    items.push({ name: words.join(' '), sku: '', quantity: Number(quantity), price: parseAmount(price) });
  }
  return items;
}

function deliveryAddress(text: string): string | null {
  const block = section(text, /Adresa de livrare|Delivery address|Shipping address/i, ITEMS_START);
  if (!block) return null;
  const lines = block
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines.join(', ') : null;
}

function customer(text: string): Customer {
  const block = section(text, /\n(?:Client|Customer)\s*\n/i, /\n(?:Comandă|Order|Adresa de livrare|Delivery address)(?=\s|:)/i) ?? text;
  return {
    name: field(block, ['Nume', 'Name']),
    email: field(block, ['Email', 'E-mail']),
    phone: field(block, ['Telefon', 'Phone']),
  };
}

function orderKind(subject: string): OrderEmail['kind'] | null {
  if (/a plasat comanda|placed (?:an )?order/i.test(subject)) return 'sale';
  if (/a fost expediat|has been shipped|was shipped/i.test(subject)) return 'shipped';
  if (/a fost livrat|has been delivered|was delivered/i.test(subject)) return 'delivered';
  return null;
}

function isTestEmail(email: IncomingEmail): boolean {
  return /staging|\btest(?:ing)?\b/i.test(`${email.from} ${email.subject}`);
}

export function parseVorwerkEmail(email: IncomingEmail): ParsedEmail {
  const text = flatten(email.plainBody);
  const subject = oneLine(email.subject);

  if (isTestEmail(email)) return { kind: 'ignored', reason: 'test email' };

  if (CUSTOMER_CARE_SENDER.test(email.from) || /^Vorwerk Romania - (?:Solicitarea|Re:)/i.test(subject)) {
    const ticket = /Solicitarea\s*#\s*(\d+)/i.exec(subject) ?? /\((\d{5,})\)\s*$/.exec(subject) ?? /Ticket-ID:\s*(\d+)/i.exec(text);
    return {
      kind: 'ticket',
      ticketNumber: ticket?.[1] ?? null,
      orderNumbers: [...new Set(`${subject}\n${text}`.match(ORDER_NUMBER) ?? [])],
      summary: subject,
    };
  }

  if (!VORWERK_SHOP_SENDER.test(email.from)) return { kind: 'ignored', reason: 'unknown sender' };

  if (/are deja un consultant asociat|already has a consultant/i.test(`${subject}\n${text}`)) {
    return { kind: 'assigned', consultantName: greetingName(text), summary: subject };
  }

  const kind = orderKind(subject);
  if (!kind) return { kind: 'ignored', reason: 'not an order email' };

  const orderNumber = subject.match(ORDER_NUMBER)?.[0] ?? text.match(ORDER_NUMBER)?.[0];
  if (!orderNumber) return { kind: 'ignored', reason: 'order email without order number' };

  const totalMatch = /Total:\s*([\d.,]+)\s*([A-Z]{3})/i.exec(text);
  return {
    kind,
    orderNumber,
    consultantName: greetingName(text),
    customer: customer(text),
    total: totalMatch?.[1] ? parseAmount(totalMatch[1]) : null,
    currency: totalMatch?.[2]?.toUpperCase() ?? null,
    orderDateText: field(text, ['Data', 'Date']),
    deliveryAddress: deliveryAddress(text),
    items: parseItems(text),
  };
}

/** Lowercase, no diacritics, single spaces: "FLORENTINA  Ioniță" -> "florentina ionita" */
export function nameKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
