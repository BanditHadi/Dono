// Donation data source: Sibmo + Reymit

export interface Donation {
  key: string;
  name: string;
  amount: number;
  time: number;
  message?: string;
  currency?: string;
}

export interface TopDonator {
  name: string;
  amount: number;
  key: string;
  currency?: string;
}

export interface Settings {
  maxNormal: number;
  scale: number;
  labelScale: number;
  fontPx: number;
  revealDelay: number;
  speed: number;
  bottom: number;
  margin: number;
  poll: number;
  frozen: boolean;
  grass: boolean;
  grassHeight: number;
  grassY: number;
  grassColor: string;
  forceKingToken?: number;
  platform?: 'sibmo' | 'reymit';
}

export type Source = 'local' | 'direct' | 'demo';

const params = new URLSearchParams(location.search);

function toNumber(v: unknown): number {
  if (v === null || v === undefined) return 0;
  const s = String(v)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[^\d.]/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

export function normalize(raw: unknown): Donation[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: Donation[] = [];
  for (const r of arr as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const name = String(r.name ?? '').trim() || 'ناشناس';
    const amount = toNumber(r.amount_toman ?? r.amount);
    let time = toNumber(r.unixtime);
    if (!time && r.year) {
      const dt = Date.UTC(Number(r.year), Number(r.month) - 1, Number(r.day));
      time = Math.floor(dt / 1000);
    }
    const key = String(r.id ?? `${time}|${name}|${amount}`);
    out.push({ key, name, amount, time, message: r.description ? String(r.description) : undefined });
  }
  out.sort((a, b) => b.time - a.time);
  return out;
}

export function normalizeReymit(raw: unknown): Donation[] {
  const container = raw as Record<string, unknown> | null;
  const data = container && typeof container === 'object' ? (container.data as Record<string, unknown> | null) : null;
  const arr = data && Array.isArray(data.donates) ? (data.donates as Record<string, unknown>[]) : [];
  const out: Donation[] = [];
  for (const r of arr) {
    if (!r || typeof r !== 'object') continue;
    const censoredName = String(r.censored_name ?? '').trim();
    const rawName = String(r.name ?? '').trim();
    const name = (censoredName || rawName) || 'ناشناس';
    const amount = toNumber(r.toman_amount ?? r.amount);
    const time = Math.floor(toNumber(r.time));
    const idRaw = r.id ?? r.authority;
    const key = idRaw ? String(idRaw) : `${time}|${name}|${amount}`;
    const description = String(r.description ?? '').trim();
    const censoredDesc = String(r.censored_description ?? '').trim();
    out.push({
      key,
      name,
      amount,
      time,
      message: censoredDesc || description || undefined,
      currency: r.currency_name ? String(r.currency_name) : (r.currency ? String(r.currency) : undefined),
    });
  }
  out.sort((a, b) => b.time - a.time);
  return out;
}

export function normalizeTop(raw: unknown): TopDonator | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = String(r.name ?? '').trim();
  if (!name) return null;
  const amount = toNumber(
    r.total_amount_toman ?? r.total_toman ?? r.amount_toman ?? r.amount ?? r.total,
  );
  const currency = r.currency_name ? String(r.currency_name) : (r.currency ? String(r.currency) : undefined);
  return { name, amount, key: `${name}|${amount}`, currency };
}

/**
 * Normalize Reymit's top-donates endpoint.
 * Shape: { ok: true, data: { donates: { alltime: [ { name, amount, currency_name, ... } ] } } }
 * Only the FIRST entry of `alltime` is used (per spec).
 */
export function normalizeReymitTop(raw: unknown): TopDonator | null {
  const container = raw as Record<string, unknown> | null;
  const data = container && typeof container === 'object' ? (container.data as Record<string, unknown> | null) : null;
  if (!data || typeof data !== 'object') return null;
  const donates = (data as Record<string, unknown>).donates;
  if (!donates || typeof donates !== 'object') return null;
  const alltime = (donates as Record<string, unknown>).alltime;
  if (!Array.isArray(alltime) || alltime.length === 0) return null;
  const top = alltime[0] as Record<string, unknown>;
  if (!top || typeof top !== 'object') return null;
  const censoredName = String(top.censored_name ?? '').trim();
  const rawName = String(top.name ?? '').trim();
  const name = (censoredName || rawName) || 'ناشناس';
  const amount = toNumber(top.amount ?? top.toman_amount);
  if (amount <= 0) return null;
  const currency = top.currency_name ? String(top.currency_name) : (top.currency ? String(top.currency) : undefined);
  return { name, amount, key: `reymit-top|${name}|${amount}`, currency };
}

export function computeTopFromDonations(list: Donation[]): TopDonator | null {
  if (!list.length) return null;
  const totals = new Map<string, number>();
  for (const d of list) totals.set(d.name, (totals.get(d.name) ?? 0) + d.amount);
  let bestName = '';
  let bestAmt = -1;
  for (const [n, a] of totals) {
    if (a > bestAmt) {
      bestAmt = a;
      bestName = n;
    }
  }
  return bestName ? { name: bestName, amount: bestAmt, key: `${bestName}|${bestAmt}` } : null;
}

async function getJson(url: string, timeout = 6000, headers?: Record<string, string>) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal, headers });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(id);
  }
}

const directUrl = (endpoint: string) =>
  `https://sibmo.ir/api/?endpoint=${endpoint}&api_key=${encodeURIComponent(params.get('key') ?? '')}`;

const REYMIT_BASE = 'https://api.reymit.ir/user';

function reymitUrl(path: string, token: string) {
  return `${REYMIT_BASE}/${encodeURIComponent(token)}/donates/${path}`;
}

export async function detectSource(): Promise<Source> {
  if (params.get('demo') === '1') return 'demo';
  for (let i = 0; i < 2; i++) {
    try {
      const j = await getJson('/api/status', 4000);
      if (j && j.status === 'success') return 'local';
    } catch {
      /* not served by python */
    }
  }
  if (params.get('key') || params.get('reymit')) {
    try {
      const j = await getJson('/api/status', 4000);
      if (j && j.status === 'success') return 'direct';
    } catch {
      /* ignore */
    }
  }
  return 'demo';
}

export async function getStatus(): Promise<{ api_empty: boolean; platform?: string } | null> {
  try {
    const j = await getJson('/api/status', 4000);
    if (j && j.status === 'success') return { api_empty: !!j.api_empty, platform: j.platform };
  } catch {
    /* ignore */
  }
  return null;
}

export async function fetchSettings(): Promise<Settings | null> {
  try {
    const j = await getJson('/api/settings');
    if (j && typeof j === 'object') return j as Settings;
  } catch {
    /* ignore */
  }
  return null;
}

// ------------------------------------------------------------- demo data
const DEMO_NAMES = [
  'علی رضایی', 'Sara_Gamer', 'محمد', 'NightWolf', 'زهرا', 'Pixel King', 'امیرحسین', 'Mahdi.ttv',
  'نگار', 'ShadowFox', 'رضا قهرمان', 'xXProXx', 'فاطمه', 'Kian', 'پویا', 'Lunatic', 'مهسا', 'DarkRider',
  'حسین', 'Nova', 'آرش کمانگیر', 'Rostam', 'سپیده', 'GG_EZ',
];
const DEMO_AMOUNTS = [5000, 10000, 20000, 25000, 50000, 75000, 100000, 150000, 200000, 500000];
let demoList: Donation[] | null = null;
let demoCounter = 0;

function makeDemo(time: number): Donation {
  const name = DEMO_NAMES[(demoCounter * 7 + 3) % DEMO_NAMES.length];
  const amount = DEMO_AMOUNTS[Math.floor(Math.random() * DEMO_AMOUNTS.length)];
  demoCounter++;
  return { key: `demo-${time}-${demoCounter}`, name, amount, time };
}

let lastDemoAdd = Date.now();
function demoFetch(): Donation[] {
  const now = Math.floor(Date.now() / 1000);
  if (!demoList) {
    demoList = [];
    for (let i = 0; i < 10; i++) demoList.push(makeDemo(now - 600 + i * 30));
    demoList.sort((a, b) => b.time - a.time);
    lastDemoAdd = Date.now();
  } else if (Date.now() - lastDemoAdd > 38000) {
    demoList.unshift(makeDemo(now));
    demoList = demoList.slice(0, 20);
    lastDemoAdd = Date.now();
  }
  return demoList.slice();
}

export async function fetchDonations(src: Source): Promise<Donation[] | null> {
  try {
    if (src === 'demo') return demoFetch();
    if (src === 'local') {
      const j = await getJson('/api/donations');
      if (j?.status !== 'success') return null;
      return normalize(j.data);
    }
    const reymitTok = params.get('reymit');
    if (reymitTok) {
      try {
        const j = await getJson(reymitUrl('last-donates', reymitTok));
        return normalizeReymit(j);
      } catch {
        return null;
      }
    }
    const j = await getJson(directUrl('recent_donations'));
    if (j?.status !== 'success') return null;
    return normalize(j.data);
  } catch {
    return null;
  }
}

export async function fetchTopDonator(src: Source): Promise<TopDonator | null> {
  try {
    if (src === 'demo') {
      const list = demoFetch();
      return computeTopFromDonations(list);
    }
    if (src === 'local') {
      const j = await getJson('/api/top_donator');
      if (j?.status !== 'success' || !j.data) return null;
      const parsed = normalizeTop(j.data);
      if (parsed && parsed.amount > 0) return parsed;
      // Fallback: aggregate from donation feed.
      try {
        const dj = await getJson('/api/donations');
        if (dj?.status === 'success') {
          const list = normalize(dj.data);
          const agg = computeTopFromDonations(list);
          if (agg) return agg;
        }
      } catch {
        /* ignore */
      }
      return null;
    }
    const reymitTok = params.get('reymit');
    if (reymitTok) {
      // PRIMARY: dedicated top-donates endpoint -> alltime[0]  (KING ONLY)
      try {
        const j = await getJson(reymitUrl('top-donates', reymitTok));
        const top = normalizeReymitTop(j);
        if (top && top.amount > 0) return top;
      } catch {
        /* fall through */
      }
      // FALLBACK: aggregate last-donates.
      try {
        const j = await getJson(reymitUrl('last-donates', reymitTok));
        return computeTopFromDonations(normalizeReymit(j));
      } catch {
        return null;
      }
    }
    const j = await getJson(directUrl('top_donators'));
    if (j?.status !== 'success' || !j.data) return null;
    const parsed = normalizeTop(j.data);
    if (parsed && parsed.amount > 0) return parsed;
    return null;
  } catch {
    return null;
  }
}

export async function refreshServer(): Promise<boolean> {
  try {
    const j = await getJson('/api/refresh');
    return j?.status === 'success';
  } catch {
    return false;
  }
}