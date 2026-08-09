import { FormEvent, ReactNode, useEffect, useMemo, useState } from "react";
import {
  FEE_FLOOR_PCT,
  FEE_SPREAD,
  quoteCall,
  venueAnchor,
  VENUE_TIERS,
  venueVol,
} from "../engine/call";
import { normCdf, normPdf } from "../engine/protocol";
import { SkuMarket } from "./market";
import { mailtoHref, pct, rate, RfqRecord, rfqText, SHEET_ENDPOINT, submitToSheet, usd } from "./shared";

// GPU counts people actually ask for — the slider walks this ladder.
const GPU_LADDER = [8, 16, 32, 64, 96, 128, 192, 256, 384, 512, 768, 1024, 1536, 2048];

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function PricerPage({ markets }: { markets: Record<string, SkuMarket> }) {
  const [skuKey, setSkuKey] = useState("H100 SXM");
  const [gpuIdx, setGpuIdx] = useState(GPU_LADDER.indexOf(256));
  const [leadWeeks, setLeadWeeks] = useState(6);
  const [windowDays, setWindowDays] = useState(28);
  const [strikePct, setStrikePct] = useState(5);
  const [tierKey, setTierKey] = useState("index");

  const mkt = markets[skuKey];
  const tier = VENUE_TIERS.find((t) => t.key === tierKey)!;
  const gpus = GPU_LADDER[gpuIdx];
  const leadDays = leadWeeks * 7;
  const kMult = 1 + strikePct / 100;

  const volLive = Math.round(mkt.vols.ewma * 100);
  const [volPct, setVolPct] = useState(volLive);
  useEffect(() => setVolPct(Math.round(mkt.vols.ewma * 100)), [skuKey, mkt.vols.ewma]);
  const vol = volPct / 100;

  const quote = useMemo(
    () => quoteCall(gpus, leadDays, windowDays, kMult, vol, tier, mkt.anchor),
    [gpus, leadDays, windowDays, kMult, vol, tier, mkt.anchor]
  );

  const card = venueAnchor(tier, mkt.anchor);
  const worstCase = quote.feeTotal + quote.notional;
  const onDemandToday = card * quote.windowHours;
  const reservation12mo = card * 0.7 * gpus * 8760;

  const startDateObj = new Date();
  startDateObj.setDate(startDateObj.getDate() + leadDays);
  const startDate = startDateObj.toISOString().slice(0, 10);

  // contact form
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [company, setCompany] = useState("");
  const [sendState, setSendState] = useState<"idle" | "sending" | "sent" | "error">("idle");

  const volLabel = volPct === volLive ? `${volPct}% live EWMA` : `${volPct}% user-set (live ${volLive}%)`;
  const rfq = rfqText(quote, { skuKey, gpus, startDate, leadDays, windowDays, kMult, tier, volLabel, vol }, mkt.anchor, mkt.anchorLabel);
  const subject = `RFQ: ${gpus} × ${mkt.sku.short}, ${windowDays} days from ${startDate}`;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const record: RfqRecord = {
      timestamp: new Date().toISOString(),
      name,
      contact,
      company,
      sku: mkt.sku.key,
      gpus: String(gpus),
      startDate,
      windowDays: String(windowDays),
      strikePct: `+${strikePct}%`,
      strike: rate(quote.strike),
      feeTotal: usd(quote.feeTotal),
      feePct: pct(quote.feePct),
      worstCase: usd(worstCase),
      notional: usd(quote.notional),
      vol: volLabel,
      tier: tier.label,
      anchor: `${rate(mkt.anchor)} (${mkt.anchorLabel})`,
      rfq,
    };
    if (!SHEET_ENDPOINT) {
      window.location.href = mailtoHref(subject, rfq + `\n\nName: ${name}\nContact: ${contact}\nCompany: ${company}\n`);
      return;
    }
    setSendState("sending");
    try {
      await submitToSheet(record);
      setSendState("sent");
    } catch {
      setSendState("error");
    }
  }

  return (
    <main className="pricer">
      {/* ------------------------------ hero ------------------------------ */}
      <section className="hero slim">
        <h1>Lock in compute capacity at a fixed rate.</h1>
        <p className="hero-sub">
          Plainview structures capacity calls for compute — lock in availability and price for a future date, for a
          small fee.
        </p>
      </section>

      {/* ------------------------------ live market strip ------------------------------ */}
      <section className="mkt-strip">
        {Object.values(markets).map((m) => (
          <button key={m.sku.key} className={`mkt-tile ${skuKey === m.sku.key ? "on" : ""}`} onClick={() => setSkuKey(m.sku.key)}>
            <div className="mkt-top">
              <span className="mkt-name">{m.sku.short}</span>
              <span className={`mkt-tag ${m.sku.tag}`}>{m.sku.tag}</span>
            </div>
            <div className="mkt-price">
              {rate(m.anchor)}
              <span className="mkt-unit">/hr</span>
            </div>
            <MiniSpark history={m.history.map((p) => p.price)} />
            <div className="mkt-live">{m.live ? "live index" : "last settle"}</div>
          </button>
        ))}
      </section>

      {/* ------------------------------ I need: + quote ------------------------------ */}
      <section className="quote-grid rfq-grid">
        <div className="controls">
          <div className="need-head">I need:</div>

          <div className="ctl">
            <label>
              <strong>{gpus.toLocaleString()}</strong> × {mkt.sku.short}
            </label>
            <input type="range" min={0} max={GPU_LADDER.length - 1} step={1} value={gpuIdx} onChange={(e) => setGpuIdx(Number(e.target.value))} />
          </div>

          <div className="ctl">
            <label>
              starting <strong>{fmtDate(startDateObj)}</strong> <em className="lbl-soft">· {leadWeeks} wks out</em>
            </label>
            <input type="range" min={1} max={30} step={1} value={leadWeeks} onChange={(e) => setLeadWeeks(Number(e.target.value))} />
          </div>

          <div className="ctl">
            <label>
              for <strong>{windowDays} days</strong>
            </label>
            <input type="range" min={7} max={56} step={7} value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} />
          </div>

          <div className="ctl">
            <label>
              at a rate no higher than <strong>+{strikePct}%</strong> <em className="lbl-soft">over the forward</em>
            </label>
            <input type="range" min={0} max={15} step={1} value={strikePct} onChange={(e) => setStrikePct(Number(e.target.value))} />
            <div className="range-ends">
              <span>tight cap · bigger fee</span>
              <span>loose cap · smaller fee</span>
            </div>
          </div>

          <div className="deal-line foot">
            {gpus.toLocaleString()} × {mkt.sku.key} · {fmtDate(startDateObj)} · {windowDays} days · locked at {rate(quote.strike)}/hr
          </div>
        </div>

        <form className="quote-card" onSubmit={submit}>
          <div className="q-fee">
            <div className="q-fee-label">Booking fee</div>
            <div className="q-fee-value">{usd(quote.feeTotal)}</div>
            <div className="q-fee-sub">{pct(quote.feePct)} of the window bill · the most this can cost you</div>
          </div>

          <div className="q-rows">
            <div className="q-row">
              <span>Rate locked</span>
              <strong>{rate(quote.strike)}/GPU-hr</strong>
            </div>
            <div className="q-row">
              <span>Worst-case all-in</span>
              <strong>{usd(worstCase)}</strong>
            </div>
            <div className="q-row">
              <span>Walk away for</span>
              <strong>{usd(quote.feeTotal)}</strong>
            </div>
          </div>

          <PayoffChart strike={quote.strike} feePerHr={quote.feePerHr} card={card} />

          {sendState === "sent" ? (
            <div className="sent-box">
              <strong>Request received.</strong> A firm quote from a named provider lands with you within 48 hours.
            </div>
          ) : (
            <>
              <div className="contact-fields">
                <input className="cf" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" required />
                <input className="cf" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Email or @handle" required />
                <input className="cf" value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company" />
              </div>
              <div className="q-cta">
                <button className="btn primary" type="submit" disabled={sendState === "sending"}>
                  {sendState === "sending" ? "Sending…" : "Request firm quote →"}
                </button>
              </div>
              <p className="q-cta-note">
                30 seconds. Firm quote from a named provider within 48 hours. No commitment until you sign.
              </p>
              {sendState === "error" && (
                <p className="rfq-err">
                  Couldn't reach the server — <a href={mailtoHref(subject, rfq)}>send it as an email instead</a>.
                </p>
              )}
            </>
          )}
        </form>
      </section>

      {/* ------------------------------ comparison ------------------------------ */}
      <section className="compare">
        <h2>The same {windowDays} days, three ways</h2>
        <CompareBars
          rows={[
            { label: `Capacity call — worst case, walk away for ${usd(quote.feeTotal)}`, value: worstCase, hl: true },
            { label: `On-demand at today's rate — if rates hold and capacity exists`, value: onDemandToday },
            { label: `12-month reservation — committed regardless`, value: reservation12mo },
          ]}
        />
      </section>

      {/* ------------------------------ the math ------------------------------ */}
      <MathReceipt
        mkt={mkt}
        tier={tier}
        tierKey={tierKey}
        setTierKey={setTierKey}
        vol={vol}
        volPct={volPct}
        volLive={volLive}
        setVolPct={setVolPct}
        quote={quote}
        leadDays={leadDays}
        windowDays={windowDays}
        gpus={gpus}
      />
    </main>
  );
}

// ------------------------------ the math, live ------------------------------

function MathReceipt({
  mkt,
  tier,
  tierKey,
  setTierKey,
  vol,
  volPct,
  volLive,
  setVolPct,
  quote,
  leadDays,
  windowDays,
  gpus,
}: {
  mkt: SkuMarket;
  tier: (typeof VENUE_TIERS)[number];
  tierKey: string;
  setTierKey: (k: string) => void;
  vol: number;
  volPct: number;
  volLive: number;
  setVolPct: (v: number) => void;
  quote: ReturnType<typeof quoteCall>;
  leadDays: number;
  windowDays: number;
  gpus: number;
}) {
  const F = quote.windowForward;
  const K = quote.strike;
  const sigma = venueVol(tier, vol);
  const T = (leadDays + windowDays / 2) / 252;
  const s = F * sigma * Math.sqrt(T);
  const d = (F - K) / s;
  const fair = quote.fairPerHr;
  const floored = FEE_FLOOR_PCT * F > fair * (1 + FEE_SPREAD);
  const volLo = Math.max(Math.round(mkt.vols.calm * 100) - 2, 5);
  const volHi = Math.round(mkt.vols.squeeze * 100) + 5;

  const row = (label: ReactNode, value: ReactNode, note?: string) => (
    <div className="mr-row">
      <div className="mr-label">{label}</div>
      <div className="mr-value">{value}</div>
      {note && <div className="mr-note">{note}</div>}
    </div>
  );

  return (
    <section className="math-wide">
      <div className="math-card">
        <h2>The math behind that fee</h2>
        <p className="rfq-blurb">
          Bachelier option pricing on the venue forward, volatility measured from the realized {mkt.sku.short} index
          series. Full derivation in <a href="#/methodology">Methodology</a>.
        </p>
        <div className="math-cols">
          <div className="mr">
            {row(
              <>
                Window forward <b>F</b>
              </>,
              <>{rate(F)}/hr</>,
              `${mkt.sku.key} anchor ${rate(mkt.anchor)} × ${tier.anchorMult.toFixed(2)} card, −3% drift over the horizon`
            )}
            {row(
              <>
                Strike <b>K</b>
              </>,
              <>{rate(K)}/hr</>,
              "your locked rate, snapped to $0.05"
            )}
            {row(
              <>
                Vol <b>σ</b> · horizon <b>T</b>
              </>,
              <>
                {pct(sigma, 0)} · {T.toFixed(2)} yr
              </>,
              `σ = √(β²σ²ᵢ + σ²ᵢᵈᵢₒ), T = lead + half the window`
            )}
            {row(
              <>
                Std-dev <b>s</b> = F·σ·√T
              </>,
              <>{rate(s)}</>,
              "how far the rate can plausibly wander before your window"
            )}
          </div>
          <div className="mr">
            {row(
              <>
                <b>d</b> = (F − K)/s
              </>,
              <>{d.toFixed(2)}</>,
              `Φ(d) = ${normCdf(d).toFixed(3)} — the odds the cap matters · φ(d) = ${normPdf(d).toFixed(3)}`
            )}
            {row(
              <>Fair = (F−K)·Φ(d) + s·φ(d)</>,
              <>
                {rate(fair)}/hr ({pct(quote.fairPct)})
              </>,
              "the no-edge price of the option leg"
            )}
            {row(
              <>
                Fee = max(fair × {(1 + FEE_SPREAD).toFixed(2)}, {pct(FEE_FLOOR_PCT, 2)}·F)
              </>,
              <strong>
                {rate(quote.feePerHr)}/hr ({pct(quote.feePct)})
              </strong>,
              floored ? `the ${pct(FEE_FLOOR_PCT, 2)} floor binds — the option leg is nearly free here` : "10% pilot spread, disclosed on the confirm"
            )}
            {row(
              <>
                Total = fee × {gpus.toLocaleString()} × {windowDays}d × 24h
              </>,
              <strong>{usd(quote.feeTotal)}</strong>,
              "paid once, at trade — kept by the writer in every outcome"
            )}
          </div>
        </div>

        <div className="math-assumptions">
          <div className="ctl">
            <label>
              Stress the vol <strong>{volPct}%</strong>{" "}
              <em className="lbl-soft">{volPct === volLive ? "(live)" : `(live is ${volLive}%)`}</em>
            </label>
            <input type="range" min={volLo} max={volHi} step={1} value={volPct} onChange={(e) => setVolPct(Number(e.target.value))} />
            <div className="range-ends">
              <span>calm {Math.round(mkt.vols.calm * 100)}%</span>
              <span>squeeze {Math.round(mkt.vols.squeeze * 100)}%</span>
            </div>
          </div>
          <div className="ctl">
            <label>Provider card style</label>
            <div className="chiprow">
              {VENUE_TIERS.map((t) => (
                <button key={t.key} type="button" className={`chip ${tierKey === t.key ? "on" : ""}`} onClick={() => setTierKey(t.key)}>
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Buyer's effective $/GPU-hr vs. where the market lands: min(market, strike) + fee.
function PayoffChart({ strike, feePerHr, card }: { strike: number; feePerHr: number; card: number }) {
  const W = 560;
  const H = 210;
  const padL = 46;
  const padR = 14;
  const padT = 16;
  const padB = 34;
  const x0 = card * 0.55;
  const x1 = card * 1.75;
  const yMax = x1;
  const yMin = x0 * 0.9;

  const X = (v: number) => padL + ((v - x0) / (x1 - x0)) * (W - padL - padR);
  const Y = (v: number) => H - padB - ((v - yMin) / (yMax - yMin)) * (H - padT - padB);

  const pts: string[] = [];
  const unh: string[] = [];
  const N = 80;
  for (let i = 0; i <= N; i++) {
    const m = x0 + ((x1 - x0) * i) / N;
    const eff = Math.min(m, strike) + feePerHr;
    pts.push(`${X(m).toFixed(1)},${Y(eff).toFixed(1)}`);
    unh.push(`${X(m).toFixed(1)},${Y(m).toFixed(1)}`);
  }
  const breakeven = strike + feePerHr;

  return (
    <div className="payoff">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Effective cost per GPU-hour versus where the market lands">
        <line x1={padL} y1={H - padB} x2={W - padR} y2={H - padB} className="ax" />
        <line x1={padL} y1={padT} x2={padL} y2={H - padB} className="ax" />
        <polyline points={unh.join(" ")} className="ln unhedged" />
        <polyline points={pts.join(" ")} className="ln hedged" />
        <line x1={X(strike)} y1={padT} x2={X(strike)} y2={H - padB} className="mark" />
        <text x={X(strike) + 4} y={padT + 10} className="lbl">
          strike {rate(strike)}
        </text>
        <line x1={X(breakeven)} y1={padT} x2={X(breakeven)} y2={H - padB} className="mark be" />
        <text x={X(breakeven) + 4} y={H - padB - 8} className="lbl be">
          breakeven {rate(breakeven)}
        </text>
        <text x={(padL + W - padR) / 2} y={H - 8} className="axlbl" textAnchor="middle">
          market rate in your window ($/GPU-hr)
        </text>
        <text
          x={12}
          y={(padT + H - padB) / 2}
          className="axlbl"
          transform={`rotate(-90 12 ${(padT + H - padB) / 2})`}
          textAnchor="middle"
        >
          what you pay
        </text>
        <g className="legend">
          <line x1={W - 190} y1={padT + 6} x2={W - 168} y2={padT + 6} className="ln hedged" />
          <text x={W - 162} y={padT + 10} className="lbl">
            with the call
          </text>
          <line x1={W - 190} y1={padT + 24} x2={W - 168} y2={padT + 24} className="ln unhedged" />
          <text x={W - 162} y={padT + 28} className="lbl">
            unhedged
          </text>
        </g>
      </svg>
    </div>
  );
}

function CompareBars({ rows }: { rows: { label: string; value: number; hl?: boolean }[] }) {
  const max = Math.max(...rows.map((r) => r.value));
  return (
    <div className="cmp">
      {rows.map((r) => (
        <div key={r.label} className={`cmp-row ${r.hl ? "hl" : ""}`}>
          <div className="cmp-label">{r.label}</div>
          <div className="cmp-track">
            <div className="cmp-fill" style={{ width: `${Math.max((r.value / max) * 100, 2)}%` }} />
            <span className="cmp-val">{usd(r.value)}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function MiniSpark({ history }: { history: number[] }) {
  const W = 96;
  const H = 26;
  const min = Math.min(...history) * 0.97;
  const max = Math.max(...history) * 1.03;
  const pts = history
    .map((p, i) => `${((i / (history.length - 1)) * W).toFixed(1)},${(H - ((p - min) / (max - min)) * H).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="mini-spark" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <polyline points={pts} />
    </svg>
  );
}
