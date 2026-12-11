// Supabase Edge Function (Deno). Receives one email from the Apps Script in the
// gatesteusorcuthermomix Gmail account, parses it and stores the result.
//
// Request:  POST, header `x-ingest-secret: <INGEST_SECRET>`, JSON body = IncomingEmail
// Response: { ok: true, kind } — the Apps Script moves the thread to "scanned" unless kind is "ignored".
// Re-parse everything already stored (after a parser fix): same header, JSON body {"reprocessAll": true}.
// Consultant logins from Google contacts: same header, JSON body {"syncTeam": [{ name, emails }]}.
//
// Secrets (supabase secrets set ...): INGEST_SECRET, EXCLUDED_RECIPIENTS (comma-separated addresses that are
// never a consultant: the shared inbox and the managers). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are built in.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { parseVorwerkEmail, nameKey, type IncomingEmail, type OrderEmail } from '../_shared/parse-vorwerk-email.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const excluded = new Set(
  (Deno.env.get('EXCLUDED_RECIPIENTS') ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);

function addresses(header: string | undefined): string[] {
  return [...(header ?? '').matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0].toLowerCase());
}

function check<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

/** Same person whatever the word order or diacritics: "Ioniță Florentina" == "FLORENTINA IONITA". */
const looseKey = (name: string) => nameKey(name).split(' ').sort().join(' ');

/** Makes sure the consultant exists; guesses their email when exactly one recipient is left. Returns the key. */
async function ensureConsultant(name: string | null, email: IncomingEmail): Promise<string | null> {
  if (!name) return null;
  const all = check(await db.from('consultants').select('name_key, display_name')) as {
    name_key: string;
    display_name: string;
  }[];
  const existing = all.find((c) => looseKey(c.display_name) === looseKey(name));
  if (existing) return existing.name_key;

  const key = nameKey(name);
  const candidates = [...new Set(addresses(`${email.to},${email.cc ?? ''}`))].filter((a) => !excluded.has(a));
  check(await db.from('consultants').upsert({ name_key: key, display_name: name, email: candidates.length === 1 ? candidates[0] : null }, { onConflict: 'name_key', ignoreDuplicates: true }));
  return key;
}

const STATUS_RANK = { ordered: 0, shipped: 1, delivered: 2 } as const;

async function saveOrder(parsed: OrderEmail, email: IncomingEmail, consultantKey: string | null) {
  const current = check(await db.from('orders').select('*').eq('order_number', parsed.orderNumber).maybeSingle()) as Record<string, unknown> | null;

  const eventKind = parsed.kind === 'sale' ? 'ordered' : parsed.kind;
  const currentStatus = (current?.status as keyof typeof STATUS_RANK | undefined) ?? 'ordered';
  const status = STATUS_RANK[eventKind] > STATUS_RANK[currentStatus] ? eventKind : currentStatus;
  const keep = <T>(field: string, value: T | null) => value ?? (current?.[field] as T | undefined) ?? null;

  check(
    await db.from('orders').upsert({
      order_number: parsed.orderNumber,
      consultant_key: keep('consultant_key', consultantKey),
      customer_name: keep('customer_name', parsed.customer.name),
      customer_email: keep('customer_email', parsed.customer.email),
      customer_phone: keep('customer_phone', parsed.customer.phone),
      delivery_address: keep('delivery_address', parsed.deliveryAddress),
      total: keep('total', parsed.total),
      currency: keep('currency', parsed.currency),
      ordered_at: parsed.kind === 'sale' ? email.date : keep('ordered_at', null),
      shipped_at: parsed.kind === 'shipped' ? email.date : keep('shipped_at', null),
      delivered_at: parsed.kind === 'delivered' ? email.date : keep('delivered_at', null),
      status,
      updated_at: new Date().toISOString(),
    }),
  );

  // Sale emails carry prices, so they win; otherwise only fill items when there are none yet.
  const hasItems = (check(await db.from('order_items').select('position').eq('order_number', parsed.orderNumber).limit(1)) ?? []).length > 0;
  if (parsed.items.length && (parsed.kind === 'sale' || !hasItems)) {
    check(await db.from('order_items').delete().eq('order_number', parsed.orderNumber));
    check(await db.from('order_items').insert(parsed.items.map((item, position) => ({ order_number: parsed.orderNumber, position, ...item }))));
  }

  check(await db.from('order_events').upsert({ order_number: parsed.orderNumber, kind: eventKind, occurred_at: email.date, gmail_message_id: email.messageId }, { onConflict: 'gmail_message_id', ignoreDuplicates: true }));
}

type Result = { ok: boolean; kind: string; reason?: string; error?: string };

async function processEmail(email: IncomingEmail): Promise<Result> {
  const parsed = parseVorwerkEmail(email);
  // Ignored emails (tests, other senders) are not stored at all.
  if (parsed.kind === 'ignored') return { ok: true, kind: 'ignored', reason: parsed.reason };

  try {
    check(
      await db.from('raw_emails').upsert({
        gmail_message_id: email.messageId,
        gmail_thread_id: email.threadId ?? null,
        from_address: email.from,
        to_addresses: email.to,
        cc_addresses: email.cc ?? null,
        subject: email.subject,
        received_at: email.date,
        plain_body: email.plainBody,
        kind: parsed.kind,
        parsed,
        error: null,
        processed_at: new Date().toISOString(),
      }),
    );

    if (parsed.kind === 'ticket') {
      check(
        await db.from('tickets').upsert(
          {
            ticket_number: parsed.ticketNumber,
            subject: parsed.summary,
            order_numbers: parsed.orderNumbers,
            received_at: email.date,
            gmail_message_id: email.messageId,
          },
          { onConflict: 'gmail_message_id' },
        ),
      );
    } else if (parsed.kind === 'assigned') {
      const consultantKey = await ensureConsultant(parsed.consultantName, email);
      check(
        await db.from('notices').upsert(
          {
            kind: 'assigned',
            consultant_key: consultantKey,
            subject: parsed.summary,
            body: email.plainBody,
            received_at: email.date,
            gmail_message_id: email.messageId,
          },
          { onConflict: 'gmail_message_id' },
        ),
      );
    } else {
      const consultantKey = await ensureConsultant(parsed.consultantName, email);
      await saveOrder(parsed, email, consultantKey);
    }
    return { ok: true, kind: parsed.kind };
  } catch (e) {
    const message = (e as Error).message;
    await db.from('raw_emails').update({ error: message }).eq('gmail_message_id', email.messageId);
    return { ok: false, kind: parsed.kind, error: message };
  }
}

/** Re-parses every stored email, oldest first. Used after a parser fix: POST {"reprocessAll": true}. */
async function reprocessAll(): Promise<{ processed: number; failed: number; errors: string[] }> {
  let processed = 0;
  let failed = 0;
  const errors: string[] = [];
  const pageSize = 200;
  for (let from = 0; ; from += pageSize) {
    const rows = check(
      await db
        .from('raw_emails')
        .select('gmail_message_id, gmail_thread_id, from_address, to_addresses, cc_addresses, subject, received_at, plain_body')
        .order('received_at', { ascending: true })
        .range(from, from + pageSize - 1),
    ) as Record<string, string | null>[];
    for (const row of rows) {
      const result = await processEmail({
        messageId: row.gmail_message_id ?? '',
        threadId: row.gmail_thread_id ?? undefined,
        from: row.from_address ?? '',
        to: row.to_addresses ?? '',
        cc: row.cc_addresses ?? undefined,
        subject: row.subject ?? '',
        date: row.received_at ?? '',
        plainBody: row.plain_body ?? '',
      });
      if (result.ok) processed++;
      else {
        failed++;
        errors.push(`${row.subject}: ${result.error}`);
      }
    }
    if (rows.length < pageSize) break;
  }
  return { processed, failed, errors: errors.slice(0, 20) };
}

type TeamMember = { name: string; emails: string[] };

/**
 * Sets each consultant's login email from Alina's "Echipa" Google contacts and marks it confirmed,
 * so the consultant can see their own sales. Contacts are the source of truth and overwrite guesses.
 * Contacts that match no consultant yet are added, so their future sales map automatically.
 */
async function syncTeam(members: TeamMember[]) {
  const consultants = check(await db.from('consultants').select('name_key, display_name, email')) as {
    name_key: string;
    display_name: string;
    email: string | null;
  }[];
  const byLooseKey = new Map(consultants.map((c) => [looseKey(c.display_name), c]));
  const matched: string[] = [];
  const added: string[] = [];
  const skipped: string[] = [];

  for (const member of members) {
    const email = member.emails.map((e) => e.trim().toLowerCase()).find((e) => e.includes('@'));
    if (!member.name?.trim() || !email) {
      skipped.push(member.name || '(no name)');
      continue;
    }
    const existing = byLooseKey.get(looseKey(member.name)) ?? consultants.find((c) => c.email && member.emails.some((e) => e.trim().toLowerCase() === c.email));
    if (existing) {
      check(await db.from('consultants').update({ email, email_confirmed: true }).eq('name_key', existing.name_key));
      matched.push(existing.display_name);
    } else {
      check(await db.from('consultants').upsert({ name_key: nameKey(member.name), display_name: member.name, email, email_confirmed: true }));
      added.push(member.name);
    }
  }

  const unconfirmed = check(await db.from('consultants').select('display_name').eq('email_confirmed', false).order('display_name')) as { display_name: string }[];
  return { matched, added, skipped, stillWithoutAccess: unconfirmed.map((c) => c.display_name) };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const secret = Deno.env.get('INGEST_SECRET');
  if (!secret || req.headers.get('x-ingest-secret') !== secret) return new Response('Unauthorized', { status: 401 });

  let body: IncomingEmail & { reprocessAll?: boolean; syncTeam?: TeamMember[] };
  try {
    body = await req.json();
  } catch (e) {
    return Response.json({ ok: false, error: `bad request: ${(e as Error).message}` }, { status: 400 });
  }

  if (body.reprocessAll === true) return Response.json({ ok: true, ...(await reprocessAll()) });
  if (Array.isArray(body.syncTeam)) return Response.json({ ok: true, ...(await syncTeam(body.syncTeam)) });

  if (!body.messageId || !body.from || !body.subject || !body.date) {
    return Response.json({ ok: false, error: 'bad request: missing fields' }, { status: 400 });
  }
  const result = await processEmail(body);
  return Response.json(result, { status: result.ok ? 200 : 500 });
});
