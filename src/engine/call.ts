// Capacity-call engine: pricing + day-by-day lifecycle simulation.
//
// Pricing follows the collar's factor framework, applied to a physically
// settled option:
//
//   1. The contract is struck on the WRITER'S OWN rate card, not the index —
//      physical delivery at a named venue means settlement basis is zero by
//      construction (same trick as the collar's Stable Rate leg). Basis lives
//      in pricing, not settlement.
//   2. Venue rate is modeled as the collar docs model it:
//        venue = anchor × (1 + β × index-return) + idiosyncratic
//      so venue vol² = β² σ_index² + σ_idio². A discounter with a loose card
//      tracks the index worse (low β, high idio) than an at-index venue.
//   3. Index vol is ESTIMATED from the realized OCPI series (EWMA λ=0.94 for
//      the live regime; best/worst 30-day windows for calm/squeeze bounds),
//      not assumed.
//
// Money units are USDC dollars; rates are $/GPU-hour.

import { bachelierCall, BASE_INDEX, HOURS_PER_DAY, makeRng } from "./protocol";
import { OCPI_H100_HISTORY } from "./ocpi-history";

// The booking fee is PRICED, not flat: venue-adjusted Bachelier fair value
// (composed vol from β and idio) times (1 + spread), floored so small quotes
// still cover ops. Kept by the writer in every outcome.
export const FEE_SPREAD = 0.1; // writer margin over model fair, disclosed on the confirm (pilot pricing)
export const FEE_FLOOR_PCT = 0.0075; // minimum fee as fraction of window-forward notional
export const BOND_PCT = 0.15; // delivery bond, fraction of window notional
export const AWS_CAPACITY_BLOCK = 3.93; // published $/GPU-hr, July 2026
const TRADING_DAYS = 252;

// ------------------------------ realized vol ------------------------------

export interface VolEstimates {
  ewma: number; // current regime: EWMA λ=0.94 on daily returns, annualized
  squeeze: number; // worst rolling 30d realized (the Apr–May squeeze)
  calm: number; // best rolling 30d realized
  fullSample: number;
}

function stdev(xs: number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / (xs.length - 1));
}

export function estimateVols(prices = OCPI_H100_HISTORY.map((p) => p.price)): VolEstimates {
  const rets: number[] = [];
  for (let i = 1; i < prices.length; i++) rets.push(prices[i] / prices[i - 1] - 1);
  const ann = Math.sqrt(TRADING_DAYS);

  const lambda = 0.94;
  let v = rets[0] * rets[0];
  for (let i = 1; i < rets.length; i++) v = lambda * v + (1 - lambda) * rets[i] * rets[i];
  const ewma = Math.sqrt(v) * ann;

  let worst = 0;
  let best = Infinity;
  for (let a = 0; a + 30 <= rets.length; a++) {
    const w = stdev(rets.slice(a, a + 30)) * ann;
    if (w > worst) worst = w;
    if (w < best) best = w;
  }
  return { ewma, squeeze: worst, calm: best, fullSample: stdev(rets) * ann };
}

export const VOLS = estimateVols();

export type VolRegimeKey = "live" | "squeeze" | "calm";
export const VOL_REGIMES: { key: VolRegimeKey; label: string; vol: number; blurb: string }[] = [
  { key: "live", label: `Live · ${(VOLS.ewma * 100).toFixed(0)}%`, vol: VOLS.ewma, blurb: "EWMA (λ=0.94) on the realized OCPI series — the current regime." },
  { key: "squeeze", label: `Squeeze · ${(VOLS.squeeze * 100).toFixed(0)}%`, vol: VOLS.squeeze, blurb: "Worst rolling 30 days of the series (the Apr–May squeeze)." },
  { key: "calm", label: `Calm · ${(VOLS.calm * 100).toFixed(0)}%`, vol: VOLS.calm, blurb: "Best rolling 30 days of the series." },
];

// ------------------------------ venue basis ------------------------------

// realized = β × index + idio (the collar's decomposition, COLLAR.md §9),
// parameterized per venue tier. anchorMult positions the venue's card vs.
// the index print; β is systematic sensitivity; idioVol is card-specific
// noise (repricing events, promos, mix shifts), annualized.
export interface VenueTier {
  key: string;
  label: string;
  anchorMult: number; // venue on-demand card ÷ index
  beta: number;
  idioVol: number;
  blurb: string;
}

export const VENUE_TIERS: VenueTier[] = [
  {
    key: "index",
    label: "At-index venue",
    anchorMult: 1.0,
    beta: 0.9,
    idioVol: 0.1,
    blurb: "Card ≈ the OCPI print, reprices with the market (GMI, Massed tier).",
  },
  {
    key: "premium",
    label: "Premium card",
    anchorMult: 1.2,
    beta: 0.85,
    idioVol: 0.15,
    blurb: "Card holds ~20% over index, stickier repricing (Hyperstack, Verda tier).",
  },
  {
    key: "discounter",
    label: "Deep discounter",
    anchorMult: 0.75,
    beta: 0.7,
    idioVol: 0.2,
    blurb: "Flat low card, loosest index tracking (Voltage Park $1.99 tier).",
  },
];

export function venueAnchor(tier: VenueTier, anchor: number = BASE_INDEX): number {
  return anchor * tier.anchorMult;
}

// Composed venue vol: √(β²σ² + σ_idio²).
export function venueVol(tier: VenueTier, indexVol: number): number {
  return Math.sqrt(tier.beta * tier.beta * indexVol * indexVol + tier.idioVol * tier.idioVol);
}

// Declining venue forward curve (−3% across the horizon, matching the
// index-forward assumption), off the venue's own card.
export function callForwardCurve(totalDays: number, tier: VenueTier, anchor: number = BASE_INDEX): number[] {
  const card = venueAnchor(tier, anchor);
  const out: number[] = [];
  for (let t = 0; t < totalDays; t++) {
    const frac = t / Math.max(totalDays - 1, 1);
    out.push(card * (1 - 0.03 * frac));
  }
  return out;
}

// ------------------------------ quoting ------------------------------

export interface CallQuote {
  windowForward: number; // mean venue forward over the delivery window
  strike: number; // $/GPU-hr on the venue's card, snapped to $0.05
  kMult: number;
  feePerHr: number; // booking fee, $ per GPU-hour: fair × (1 + spread), floored
  feePct: number; // feePerHr / windowForward
  feeTotal: number; // $ for the full contract, non-refundable, non-creditable
  fairPerHr: number; // Bachelier fair value of the option leg at venue vol
  fairPct: number; // fairPerHr / windowForward
  venueVol: number; // composed σ actually used
  windowHours: number; // N × windowDays × 24
  bond: number; // writer's delivery bond
  notional: number; // strike × windowHours
}

export function quoteCall(
  gpus: number,
  leadDays: number,
  windowDays: number,
  kMult: number,
  indexVol: number,
  tier: VenueTier,
  anchor: number = BASE_INDEX
): CallQuote {
  const curve = callForwardCurve(leadDays + windowDays, tier, anchor);
  const win = curve.slice(leadDays, leadDays + windowDays);
  const windowForward = win.reduce((s, x) => s + x, 0) / win.length;
  const strike = Math.round((windowForward * kMult) / 0.05) * 0.05;
  const tYears = (leadDays + windowDays / 2) / TRADING_DAYS;
  const sigma = venueVol(tier, indexVol);
  const s = windowForward * sigma * Math.sqrt(tYears);
  // Fee = model fair × (1 + spread), floored. Higher vol, longer lead, tighter
  // strike, or looser index tracking all price straight into the quote, and the
  // fee is still kept in every outcome.
  const fairPerHr = bachelierCall(strike, windowForward, s);
  const feePerHr = Math.max(fairPerHr * (1 + FEE_SPREAD), FEE_FLOOR_PCT * windowForward);
  const windowHours = gpus * windowDays * HOURS_PER_DAY;
  const notional = strike * windowHours;
  return {
    windowForward,
    strike,
    kMult,
    feePerHr,
    feePct: feePerHr / windowForward,
    feeTotal: Math.round(feePerHr * windowHours),
    fairPerHr,
    fairPct: fairPerHr / windowForward,
    venueVol: sigma,
    windowHours,
    bond: Math.round(notional * BOND_PCT),
    notional,
  };
}

// ------------------------------ scenarios ------------------------------

export type CallScenarioKey = "squeeze" | "glut" | "quiet" | "slip";

export interface CallScenario {
  key: CallScenarioKey;
  label: string;
  blurb: string;
  projectOn: boolean;
}

export const CALL_SCENARIOS: CallScenario[] = [
  {
    key: "squeeze",
    label: "Supply squeeze",
    blurb: "A 2026-style shortage rips the market up into the window. The holder exercises deep in the money and pays the strike while the venue's card asks much more.",
    projectOn: true,
  },
  {
    key: "glut",
    label: "New supply lands",
    blurb: "Capacity floods in and rates slide. The option expires — the holder just buys spot below the strike, and the fee was the cost of certainty.",
    projectOn: true,
  },
  {
    key: "quiet",
    label: "Quiet market",
    blurb: "Rates drift near the forward. The exercise decision is marginal — this is where most months live.",
    projectOn: true,
  },
  {
    key: "slip",
    label: "Project slips",
    blurb: "The launch moves a quarter. The holder walks away for just the fee — the whole reason not to sign a committed reservation.",
    projectOn: false,
  },
];

function gaussian(rng: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Daily VENUE price path across lead + window: an index path mapped through
// the venue's β, plus idiosyncratic card noise. This is the price the buyer
// actually faces (their alternative is this venue's on-demand card), so the
// exercise decision and the savings math run on it. Deterministic per seed.
export function generateCallPath(
  scenario: CallScenarioKey,
  totalDays: number,
  seed = 42,
  indexVol = VOLS.ewma,
  tier: VenueTier = VENUE_TIERS[0]
): number[] {
  const rng = makeRng(seed);
  const dailyVol = (BASE_INDEX * indexVol) / Math.sqrt(252);
  const anchor = venueAnchor(tier);
  const idioDaily = (anchor * tier.idioVol) / Math.sqrt(252);
  const path: number[] = [];
  let s = BASE_INDEX;
  let idio = 0;

  for (let t = 0; t < totalDays; t++) {
    const frac = t / Math.max(totalDays - 1, 1);
    let drift = 0;
    let vol = dailyVol;

    switch (scenario) {
      case "squeeze":
        // flat-ish early, then a sharp ramp toward the window (+~45% peak)
        drift = frac < 0.35 ? (BASE_INDEX - s) * 0.08 : (BASE_INDEX * 0.75) / totalDays;
        vol = dailyVol * (frac < 0.35 ? 0.4 : 0.75);
        break;
      case "glut":
        drift = -(BASE_INDEX * 0.3) / totalDays;
        vol = dailyVol * 0.5;
        break;
      case "quiet":
      case "slip":
        drift = (BASE_INDEX - s) * 0.1;
        vol = dailyVol * 0.45;
        break;
    }

    s = Math.max(1.2, s + drift + vol * gaussian(rng));
    // idio card noise: slow-mean-reverting, so promos/repricings persist days
    idio = idio * 0.92 + idioDaily * gaussian(rng);
    const venue = Math.max(0.8, anchor * (1 + tier.beta * (s / BASE_INDEX - 1)) + idio);
    path.push(Math.round(venue * 100) / 100);
  }
  return path;
}

// ------------------------------ lifecycle simulation ------------------------------

export type CallPhase = "lead" | "window";
export type CallOutcome = "exercised" | "expired-cheap" | "expired-slip";

export interface CallDay {
  day: number; // 1-indexed across lead + window
  phase: CallPhase;
  index: number; // venue on-demand rate this day (the buyer's alternative)
  isNoticeDay: boolean;
  // window-only economics (0 during lead)
  buyerPaid: number; // $ the buyer paid for compute this day
  unhedgedCost: number; // what the same hours would cost on-demand
  savings: number; // unhedged − paid (negative when venue rate < strike)
  // running state
  escrowFee: number; // fee held in escrow (released at close)
  bondHeld: number;
  buyerCum: number; // cumulative buyer outlay incl. fee
  writerCum: number; // cumulative writer receipts incl. fee at close
}

export interface CallConfig {
  gpus: number;
  leadDays: number;
  windowDays: number;
  quote: CallQuote;
  projectOn: boolean; // false = the launch slipped; holder walks away
}

export interface CallResult {
  days: CallDay[];
  noticeDay: number; // 1-indexed day the exercise decision happens
  outcome: CallOutcome;
  decisionIndex: number; // venue rate on the notice day
  // buyer, over the window (if the project ran)
  buyerAllIn: number; // flat fee + compute paid
  onDemandAllIn: number; // pure spot alternative
  capacityBlockAllIn: number; // AWS CB committed at trade date (paid even on slip)
  // writer
  writerFee: number;
  writerDeliveryRevenue: number; // strike × hours if exercised
  writerUpsideGivenUp: number; // Σ max(venue − strike, 0) × qty over the window if exercised
}

export function simulateCall(path: number[], cfg: CallConfig): CallResult {
  const { gpus, leadDays, quote, projectOn } = cfg;
  const dayQty = gpus * HOURS_PER_DAY;
  const noticeDay = Math.max(1, leadDays - 7 + 1); // ≥7 days before the window
  const decisionIndex = path[noticeDay - 1];

  // Exercise logic: a holder who still needs the capacity exercises when the
  // strike beats the venue rate it would otherwise pay; if the project
  // slipped, the option lapses and the fee is the walk-away cost.
  const outcome: CallOutcome = !projectOn
    ? "expired-slip"
    : decisionIndex > quote.strike
      ? "exercised"
      : "expired-cheap";

  const days: CallDay[] = [];
  let buyerCum = quote.feeTotal; // fee paid at trade, day 0
  let writerCum = 0;
  let onDemandAllIn = 0;
  let buyerCompute = 0;
  let writerUpsideGivenUp = 0;

  path.forEach((index, i) => {
    const day = i + 1;
    const phase: CallPhase = day <= leadDays ? "lead" : "window";
    let buyerPaid = 0;
    let unhedgedCost = 0;
    let savings = 0;

    if (phase === "window" && projectOn) {
      unhedgedCost = index * dayQty;
      onDemandAllIn += unhedgedCost;
      if (outcome === "exercised") {
        buyerPaid = quote.strike * dayQty;
        savings = unhedgedCost - buyerPaid;
        writerUpsideGivenUp += Math.max(index - quote.strike, 0) * dayQty;
      } else {
        buyerPaid = unhedgedCost; // expired-cheap: buy spot
        savings = 0;
      }
      buyerCompute += buyerPaid;
      buyerCum += buyerPaid;
      writerCum += outcome === "exercised" ? buyerPaid : 0;
    }

    const closed = day === path.length;
    // Fee escrow releases to the writer at close in every outcome — the fee
    // is earned premium, not a creditable deposit.
    const escrowFee = closed ? 0 : quote.feeTotal;
    if (closed) writerCum += quote.feeTotal;
    const bondHeld = closed ? 0 : quote.bond;

    days.push({
      day,
      phase,
      index,
      isNoticeDay: day === noticeDay,
      buyerPaid,
      unhedgedCost,
      savings,
      escrowFee,
      bondHeld,
      buyerCum,
      writerCum,
    });
  });

  // All-in buyer cost: the flat fee is paid in every outcome, on top of
  // whatever compute was bought (strike hours if exercised, spot if lapsed).
  const buyerAllIn = quote.feeTotal + buyerCompute;

  return {
    days,
    noticeDay,
    outcome,
    decisionIndex,
    buyerAllIn,
    onDemandAllIn,
    capacityBlockAllIn: Math.round(AWS_CAPACITY_BLOCK * quote.windowHours),
    writerFee: quote.feeTotal,
    writerDeliveryRevenue: outcome === "exercised" ? Math.round(quote.strike * quote.windowHours) : 0,
    writerUpsideGivenUp: Math.round(writerUpsideGivenUp),
  };
}
