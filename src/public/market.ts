// Multi-SKU market data: live Ornn OCPI anchors + per-SKU realized vol.
//
// The free Ornn tier publishes five SKUs, each with a live value and ~3 months
// of daily settles. Everything on the pricer is derived per SKU: the anchor is
// the live print, and vol regimes are estimated from that SKU's own realized
// series (EWMA λ=0.94 live; worst/best rolling 30d for squeeze/calm). When the
// API is unreachable the bundled snapshot is used and labeled as such.

import { estimateVols, VolEstimates } from "../engine/call";
import { OCPI_MULTI, OcpiPoint } from "../engine/ocpi-multi";

export interface Sku {
  key: string; // Ornn GPU name, used in API paths
  short: string; // chip label
  tag: "frontier" | "workhorse" | "value";
  blurb: string;
}

// Ordered by what buyers actually book: the H100/H200 workhorses carry most
// rental volume, B200 is the frontier ask, A100 and 5090 are the value tail.
export const SKUS: Sku[] = [
  { key: "H100 SXM", short: "H100", tag: "workhorse", blurb: "The default rental. Most quoted, most liquid, most squeezed." },
  { key: "H200", short: "H200", tag: "workhorse", blurb: "The memory-bound favorite — big-context inference and fine-tuning." },
  { key: "B200", short: "B200", tag: "frontier", blurb: "Frontier Blackwell. Scarce, volatile, the hardest capacity to book ahead." },
  { key: "A100 SXM4", short: "A100", tag: "value", blurb: "Trailing edge, still everywhere — batch jobs, embeddings, dev clusters." },
  { key: "RTX 5090", short: "RTX 5090", tag: "value", blurb: "Consumer-card fleets — cheap inference and small fine-tunes." },
];

export interface SkuMarket {
  sku: Sku;
  anchor: number; // $/GPU-hr used for pricing
  anchorLabel: string;
  live: boolean;
  history: OcpiPoint[];
  vols: VolEstimates;
}

function fromBundled(sku: Sku): SkuMarket {
  const history = OCPI_MULTI[sku.key];
  const last = history[history.length - 1];
  return {
    sku,
    anchor: last.price,
    anchorLabel: `Ornn OCPI ${sku.key}, bundled settle ${last.date}`,
    live: false,
    history,
    vols: estimateVols(history.map((p) => p.price)),
  };
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && isFinite(n) && n > 0 ? n : null;
};

async function getJson(path: string, timeoutMs = 10000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(path, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSku(sku: Sku): Promise<SkuMarket> {
  const enc = encodeURIComponent(sku.key);
  const [liveRaw, histRaw] = await Promise.all([
    getJson(`/ornn/api/gpu/${enc}`).catch(() => null),
    getJson(`/ornn/api/gpu/${enc}/index-history?start=2026-01-01`).catch(() => null),
  ]);

  const liveVal = num(liveRaw?.data?.index_value);
  const histPts: OcpiPoint[] | null = Array.isArray(histRaw?.data)
    ? histRaw.data
        .map((p: any) => ({ date: String(p.timestamp ?? p.date ?? "").slice(0, 10), price: num(p.index_value ?? p.price) }))
        .filter((p: any): p is OcpiPoint => p.price != null)
    : null;

  const fallback = fromBundled(sku);
  const history = histPts && histPts.length > 30 ? histPts : fallback.history;
  const anchor = liveVal ?? history[history.length - 1].price;
  return {
    sku,
    anchor,
    anchorLabel: liveVal ? `Ornn OCPI ${sku.key}, live` : fallback.anchorLabel,
    live: liveVal != null,
    history,
    vols: estimateVols(history.map((p) => p.price)),
  };
}

export function bundledMarkets(): Record<string, SkuMarket> {
  return Object.fromEntries(SKUS.map((s) => [s.key, fromBundled(s)]));
}

export async function fetchMarkets(): Promise<Record<string, SkuMarket>> {
  const results = await Promise.all(SKUS.map((s) => fetchSku(s).catch(() => fromBundled(s))));
  return Object.fromEntries(results.map((m) => [m.sku.key, m]));
}
