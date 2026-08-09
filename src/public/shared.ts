// Shared bits for the public site (pricer + methodology).

import { CallQuote, FEE_FLOOR_PCT, FEE_SPREAD, VenueTier } from "../engine/call";

// ------------------------------ contact wiring ------------------------------
// Request-firm-quote submissions append a row to a Google Sheet via a Google
// Apps Script web app. Deploy tools/rfq-sheet.gs (instructions in that file),
// then paste the web-app URL here. While empty, the button falls back to a
// prefilled email so the page still works.
export const SHEET_ENDPOINT: string =
  "https://script.google.com/macros/s/AKfycbx5QKAX7EPtU6jdzZWpW1WlfiV_T5QWPnR4TwU7HCxHWpxDu65PA8Dpolna0KVjUCQYrQ/exec";
export const CONTACT_EMAIL = "shayon297@gmail.com";

export const usd = (v: number) =>
  v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const rate = (v: number) => `$${v.toFixed(2)}`;
export const pct = (v: number, dp = 1) => `${(v * 100).toFixed(dp)}%`;

export interface RfqInputs {
  skuKey: string;
  gpus: number;
  startDate: string; // YYYY-MM-DD
  leadDays: number;
  windowDays: number;
  kMult: number;
  tier: VenueTier;
  volLabel: string;
  vol: number;
}

// Structured record for the sheet — one row per firm-quote request.
export interface RfqRecord extends Record<string, string> {
  timestamp: string;
  name: string;
  contact: string;
  company: string;
  sku: string;
  gpus: string;
  startDate: string;
  windowDays: string;
  strikePct: string;
  strike: string;
  feeTotal: string;
  feePct: string;
  worstCase: string;
  notional: string;
  vol: string;
  tier: string;
  anchor: string;
  rfq: string;
}

// Plain-text RFQ — the human-readable summary carried into the email fallback
// and stored alongside the structured fields.
export function rfqText(q: CallQuote, inp: RfqInputs, anchor: number, anchorLabel: string): string {
  return [
    `CAPACITY CALL — RFQ (self-priced at plainviewinstruments.com)`,
    ``,
    `Need: ${inp.gpus} × ${inp.skuKey} for ${inp.windowDays} days, window opens ${inp.startDate} (~${Math.round(inp.leadDays / 7)} weeks out)`,
    `Strike: ${rate(q.strike)}/GPU-hr (${Math.round((inp.kMult - 1) * 100)}% over the window forward, on the writer's card)`,
    `Indicative booking fee: ${usd(q.feeTotal)} (${pct(q.feePct)} of window notional) — non-refundable`,
    `Worst-case all-in: ${usd(q.feeTotal + q.notional)} (fee + strike × ${q.windowHours.toLocaleString()} GPU-hours)`,
    `Window notional: ${usd(q.notional)} · writer delivery bond: ${usd(q.bond)}`,
    ``,
    `Model inputs: ${anchorLabel} at $${anchor.toFixed(2)}/hr · vol ${pct(inp.vol, 0)} (${inp.volLabel}) · ${inp.tier.label} · Bachelier fair ${rate(q.fairPerHr)}/hr × ${(1 + FEE_SPREAD).toFixed(2)} spread, floor ${pct(FEE_FLOOR_PCT, 2)}`,
  ].join("\n");
}

// POST the record to the Apps Script web app. Apps Script doesn't return CORS
// headers, so we send form-encoded no-cors and treat a completed request as
// success (the response is opaque by design).
export async function submitToSheet(record: RfqRecord): Promise<void> {
  const body = new URLSearchParams(record);
  await fetch(SHEET_ENDPOINT, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body,
  });
}

export function mailtoHref(subject: string, body: string): string {
  return `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
