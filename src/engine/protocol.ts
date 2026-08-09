// Plainview protocol engine.
//
// This is the same arithmetic the on-chain program settles on, written in TS
// so the demo can show it day-by-day without depending on an RPC connection.
// Money units are USDC dollars; rates are $/GPU-hour. One "GPU-month" of
// notional means one GPU for the tenor; daily settlement quantity is
// GPUs x 24 hours.

export const HOURS_PER_DAY = 24;

// ------------------------------ math utils ------------------------------

export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

// Abramowitz & Stegun 7.1.26 approximation of the standard normal CDF.
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = normPdf(x);
  const p =
    d *
    t *
    (0.319381530 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

// Bachelier (normal-model) value of max(K - S, 0) given S ~ Normal(F, s).
export function bachelierPut(K: number, F: number, s: number): number {
  if (s <= 1e-9) return Math.max(K - F, 0);
  const d = (K - F) / s;
  return (K - F) * normCdf(d) + s * normPdf(d);
}

// Bachelier value of max(S - K, 0).
export function bachelierCall(K: number, F: number, s: number): number {
  if (s <= 1e-9) return Math.max(F - K, 0);
  const d = (F - K) / s;
  return (F - K) * normCdf(d) + s * normPdf(d);
}

// Deterministic seeded RNG (mulberry32) so the demo is reproducible.
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rng: () => number): number {
  // Box-Muller
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ------------------------------ index model ------------------------------

export type ScenarioKey = "quiet" | "crash" | "spike" | "volatile";

export interface Scenario {
  key: ScenarioKey;
  label: string;
  blurb: string;
}

export const SCENARIOS: Scenario[] = [
  { key: "quiet", label: "Quiet month", blurb: "Rates drift inside the band. Almost nothing settles." },
  { key: "crash", label: "Oversupply crash", blurb: "New capacity floods in; the index falls through the floor. The cloud gets paid." },
  { key: "spike", label: "Supply squeeze", blurb: "A 2026-style shortage drives the index above the cap. The buyer gets paid." },
  { key: "volatile", label: "Whipsaw", blurb: "Both a crash and a squeeze in one tenor. Both sides collect on different days." },
];

export let BASE_INDEX = 2.45; // $/GPU-hour, H100 SXM — re-anchored to the live Ornn OCPI print at runtime
export function setBaseIndex(v: number) {
  if (v > 0 && isFinite(v)) BASE_INDEX = v;
}

// Generate a daily index path for a scenario. Deterministic given the seed.
export function generateIndexPath(scenario: ScenarioKey, days: number, seed = 42): number[] {
  const rng = makeRng(seed);
  const dailyVol = BASE_INDEX * 0.6 / Math.sqrt(252); // ~60% annualized, in $ terms
  const path: number[] = [];
  let s = BASE_INDEX;

  for (let t = 0; t < days; t++) {
    const frac = t / Math.max(days - 1, 1);
    let drift = 0;
    let vol = dailyVol;

    switch (scenario) {
      case "quiet":
        drift = (BASE_INDEX - s) * 0.15; // mean-revert to base
        vol = dailyVol * 0.4;
        break;
      case "crash":
        drift = -(BASE_INDEX * 0.25) / days; // slide ~ -25% over tenor, bottoming ~$1.85
        vol = dailyVol * 0.5;
        break;
      case "spike":
        // flat, then a sharp ramp in the back half (the squeeze), peaking ~$3.30
        drift = frac < 0.4 ? (BASE_INDEX - s) * 0.1 : (BASE_INDEX * 0.55) / days;
        vol = dailyVol * (frac < 0.4 ? 0.35 : 0.7);
        break;
      case "volatile":
        drift = frac < 0.5 ? -(BASE_INDEX * 0.22) / days : (BASE_INDEX * 0.5) / days;
        vol = dailyVol * 0.7;
        break;
    }

    s = Math.max(1.3, s + drift + vol * gaussian(rng));
    path.push(Math.round(s * 100) / 100);
  }
  return path;
}

// The forward curve used for pricing: mild decline, matching the "GPU rates
// grind down over time" reality. Length = days.
export function forwardCurve(days: number): number[] {
  const out: number[] = [];
  for (let t = 0; t < days; t++) {
    const frac = t / Math.max(days - 1, 1);
    out.push(BASE_INDEX * (1 - 0.03 * frac)); // -3% across the tenor
  }
  return out;
}

// ------------------------------ pricing grid ------------------------------

export interface StrikePair {
  floor: number;
  cap: number;
  floorLegPv: number; // $ present value of the floor protection
  capLegPv: number; // $ value of surrendered upside (should ≈ floorLegPv)
}

// Value of the floor leg (a strip of capped put spreads) over the tenor, in $.
function floorLegValue(floor: number, band: number, forwards: number[], dayQty: number): number {
  const dailyVol = BASE_INDEX * 0.6 / Math.sqrt(252);
  let pv = 0;
  for (let t = 0; t < forwards.length; t++) {
    const s = dailyVol * Math.sqrt(t + 1);
    const spread = bachelierPut(floor, forwards[t], s) - bachelierPut(floor - band, forwards[t], s);
    pv += spread * dayQty;
  }
  return pv;
}

// Value of the cap leg (a strip of capped call spreads) over the tenor, in $.
function capLegValue(cap: number, band: number, forwards: number[], dayQty: number): number {
  const dailyVol = BASE_INDEX * 0.6 / Math.sqrt(252);
  let pv = 0;
  for (let t = 0; t < forwards.length; t++) {
    const s = dailyVol * Math.sqrt(t + 1);
    const spread = bachelierCall(cap, forwards[t], s) - bachelierCall(cap + band, forwards[t], s);
    pv += spread * dayQty;
  }
  return pv;
}

// Given a floor, solve for the cap that makes the collar zero-premium
// (PV of surrendered upside == PV of downside protection).
export function solveCap(floor: number, band: number, forwards: number[], dayQty: number): number {
  const target = floorLegValue(floor, band, forwards, dayQty);
  let lo = forwards[0];
  let hi = forwards[0] + 3;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const v = capLegValue(mid, band, forwards, dayQty);
    // capLegValue decreases as cap rises
    if (v > target) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 20) / 20; // round to nearest $0.05
}

// Build the published zero-premium grid: a menu of floor/cap pairs.
export function buildGrid(band: number, days: number, dayQty: number): StrikePair[] {
  const forwards = forwardCurve(days);
  const pairs: StrikePair[] = [];
  const floors = [2.25, 2.2, 2.15, 2.1, 2.05, 2.0, 1.95, 1.9];
  for (const floor of floors) {
    const cap = solveCap(floor, band, forwards, dayQty);
    pairs.push({
      floor,
      cap,
      floorLegPv: floorLegValue(floor, band, forwards, dayQty),
      capLegPv: capLegValue(cap, band, forwards, dayQty),
    });
  }
  return pairs;
}

// ------------------------------ settlement ------------------------------

export type Direction = "none" | "toProvider" | "toBuyer";

export interface DaySettlement {
  day: number; // 1-indexed
  index: number;
  breach: number; // signed: negative below floor, positive above cap, 0 inside
  payment: number; // $ swept this day (always >= 0)
  direction: Direction;
  cappedByBand: boolean;
  providerDeposit: number; // balance after the sweep
  buyerDeposit: number;
  providerCum: number; // cumulative collar P&L to provider
  buyerCum: number;
  providerEffectiveRate: number; // $/GPU-hr the provider nets after the collar
  providerTopUp: boolean; // deposit hit zero and needed a top-up
  buyerTopUp: boolean;
}

export interface CollarConfig {
  gpus: number;
  days: number;
  floor: number;
  cap: number;
  band: number;
  providerDeposit: number;
  buyerDeposit: number;
}

export interface SettlementResult {
  days: DaySettlement[];
  dayQty: number; // GPU-hours settled per day
  maxDailyMove: number; // $ worst single-day sweep = band * dayQty
  totalToProvider: number;
  totalToBuyer: number;
  providerFloorHits: number;
  buyerCapHits: number;
  unhedgedRevenue: number; // provider fleet revenue at index, no collar
  hedgedRevenue: number; // provider revenue after collar settlements
}

export function suggestedDeposit(gpus: number, band: number): number {
  // Two days of the maximum band move — matches the ~$10–30k / 1,000 GPU figure.
  return Math.round(2 * band * gpus * HOURS_PER_DAY);
}

export function settle(path: number[], cfg: CollarConfig): SettlementResult {
  const dayQty = cfg.gpus * HOURS_PER_DAY;
  const maxDailyMove = cfg.band * dayQty;

  let providerDeposit = cfg.providerDeposit;
  let buyerDeposit = cfg.buyerDeposit;
  let providerCum = 0;
  let buyerCum = 0;
  let totalToProvider = 0;
  let totalToBuyer = 0;
  let providerFloorHits = 0;
  let buyerCapHits = 0;
  let unhedgedRevenue = 0;
  let hedgedRevenue = 0;

  const days: DaySettlement[] = [];

  path.forEach((index, i) => {
    let breach = 0;
    let payment = 0;
    let direction: Direction = "none";
    let cappedByBand = false;
    let providerTopUp = false;
    let buyerTopUp = false;

    const dayRevenue = index * dayQty; // provider fleet revenue at the index
    unhedgedRevenue += dayRevenue;

    if (index < cfg.floor) {
      const per = cfg.floor - index;
      const perCapped = Math.min(per, cfg.band);
      cappedByBand = per > cfg.band;
      payment = perCapped * dayQty;
      direction = "toProvider";
      breach = -(cfg.floor - index);
      // buyer pays provider; top up buyer if depleted
      if (buyerDeposit < payment) {
        buyerTopUp = true;
        buyerDeposit += maxDailyMove * 3; // simulate a cure top-up
      }
      buyerDeposit -= payment;
      providerDeposit += payment;
      providerCum += payment;
      buyerCum -= payment;
      totalToProvider += payment;
      providerFloorHits++;
    } else if (index > cfg.cap) {
      const per = index - cfg.cap;
      const perCapped = Math.min(per, cfg.band);
      cappedByBand = per > cfg.band;
      payment = perCapped * dayQty;
      direction = "toBuyer";
      breach = index - cfg.cap;
      if (providerDeposit < payment) {
        providerTopUp = true;
        providerDeposit += maxDailyMove * 3;
      }
      providerDeposit -= payment;
      buyerDeposit += payment;
      buyerCum += payment;
      providerCum -= payment;
      totalToBuyer += payment;
      buyerCapHits++;
    }

    // provider effective rate = fleet revenue +/- collar, per GPU-hour
    const providerDayNet = dayRevenue + (direction === "toProvider" ? payment : direction === "toBuyer" ? -payment : 0);
    hedgedRevenue += providerDayNet;
    const providerEffectiveRate = providerDayNet / dayQty;

    days.push({
      day: i + 1,
      index,
      breach,
      payment,
      direction,
      cappedByBand,
      providerDeposit,
      buyerDeposit,
      providerCum,
      buyerCum,
      providerEffectiveRate,
      providerTopUp,
      buyerTopUp,
    });
  });

  return {
    days,
    dayQty,
    maxDailyMove,
    totalToProvider,
    totalToBuyer,
    providerFloorHits,
    buyerCapHits,
    unhedgedRevenue,
    hedgedRevenue,
  };
}

// ------------------------------ formatting ------------------------------

export function usd(n: number, dp = 0): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function rate(n: number): string {
  return `$${n.toFixed(2)}`;
}
