import { createClient } from '@supabase/supabase-js';

// Public values by design: the anon key only grants what the row-level security policies allow.
const url = import.meta.env.PUBLIC_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined;

if (!url || !anonKey) {
  console.error('PUBLIC_SUPABASE_URL and PUBLIC_SUPABASE_ANON_KEY must be set for the /app pages.');
}

// The session lives in localStorage and refreshes itself, so people stay signed in on that device
// until they sign out (or until a session limit set in the Supabase dashboard).
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

/** Small DOM helper that only ever sets text, so email content can never inject HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<{ className: string; text: string; href: string }> = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.href && node instanceof HTMLAnchorElement) node.href = props.href;
  for (const child of children) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  return node;
}

const dateFormat = new Intl.DateTimeFormat('ro-RO', { dateStyle: 'medium', timeZone: 'Europe/Bucharest' });
const moneyFormat = new Intl.NumberFormat('ro-RO', { style: 'currency', currency: 'RON' });

export const formatDate = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : '–');
export const formatMoney = (n: number | null) => (n === null || n === undefined ? '–' : moneyFormat.format(Number(n)));

/** "DIANA VOICAN" -> "Diana Voican", "boris-mihai" -> "Boris-Mihai". */
export const personName = (name: string | null | undefined) => (name ? name.toLocaleLowerCase('ro-RO').replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toLocaleUpperCase('ro-RO')) : '–');

export const STATUS_LABEL: Record<string, string> = {
  ordered: 'Comandată',
  shipped: 'Expediată',
  delivered: 'Livrată',
};
