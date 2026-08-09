// Live Ornn OCPI H100 index, pulled through the Vite dev proxy (/ornn -> api.ornnai.com).
// Public, keyless, transaction-based — the same index ICE/Kalshi reference.
// Parsing is tolerant of envelope + field-name variance so a live demo doesn't
// break if Ornn tweaks its response shape.
export interface OrnnIndex {
  settled: number | null; // most recent settled daily fixing, $/GPU-hr
  live: number | null; // live hourly value, $/GPU-hr
  asOf: string | null; // ISO timestamp of the settled reading
  error?: string;
}

const GPU = "H100 SXM";
const TIMEOUT_MS = 12000;

const PRICE_KEYS = ["index_value", "indexValue", "value", "price", "ocpi", "index", "close", "settled", "last", "amount"];
const DATE_KEYS = ["date", "day", "asOf", "as_of", "last_updated", "lastUpdated", "updated_at", "updatedAt", "timestamp", "time"];

const toNum = (v: any): number | undefined => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && isFinite(n) ? n : undefined;
};

function unwrap(j: any): any {
  if (j == null) return j;
  if (j.success === false) return null;
  if (j.data !== undefined) return j.data;
  if (j.result !== undefined) return j.result;
  return j;
}

function priceFrom(o: any): number | null {
  for (const k of PRICE_KEYS) {
    const n = toNum(o?.[k]);
    if (n !== undefined && n > 0) return n;
  }
  if (o && typeof o === "object") {
    for (const v of Object.values(o)) {
      const x = toNum(v);
      if (x !== undefined && x > 0.05 && x < 1000) return x;
    }
  }
  return null;
}

function dateFrom(o: any): string | null {
  for (const k of DATE_KEYS) {
    const v = o?.[k];
    if (typeof v === "string" && v.length) return v;
  }
  return null;
}

async function getJson(path: string): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(path, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOrnnH100(): Promise<OrnnIndex> {
  try {
    const [sRaw, lRaw] = await Promise.all([
      getJson(`/ornn/api/daily-index?gpu=${encodeURIComponent(GPU)}`).catch(() => null),
      getJson(`/ornn/api/gpu/${encodeURIComponent(GPU)}`).catch(() => null),
    ]);
    const s = unwrap(sRaw);
    const l = unwrap(lRaw);
    const settled = s ? priceFrom(s) : null;
    const live = l ? priceFrom(l) : null;
    if (settled == null && live == null) {
      return { settled: null, live: null, asOf: null, error: "no usable Ornn reading (check /ornn proxy)" };
    }
    return { settled, live, asOf: (s && dateFrom(s)) ?? (l && dateFrom(l)) ?? null };
  } catch (e: any) {
    return { settled: null, live: null, asOf: null, error: e?.message ?? String(e) };
  }
}
