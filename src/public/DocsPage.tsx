import { useMemo } from "react";
import {
  BOND_PCT,
  FEE_FLOOR_PCT,
  FEE_SPREAD,
  quoteCall,
  VENUE_TIERS,
  venueVol,
} from "../engine/call";
import { SkuMarket } from "./market";
import { pct, rate, usd } from "./shared";

// The worked example uses the pricer's defaults so the two pages agree.
const EX = { gpus: 256, leadWeeks: 6, windowDays: 28, kMult: 1.05 };

interface MoveStats {
  key: string;
  windows: number;
  up5: number; // share of 28d windows ending >5% higher
  up10: number;
  dn5: number;
  maxUp: number;
  maxDn: number;
}

function moveStats28(m: SkuMarket): MoveStats {
  const p = m.history.map((x) => x.price);
  const rets: number[] = [];
  for (let i = 0; i + 28 < p.length; i++) rets.push(p[i + 28] / p[i] - 1);
  const share = (f: (r: number) => boolean) => rets.filter(f).length / rets.length;
  return {
    key: m.sku.key,
    windows: rets.length,
    up5: share((r) => r > 0.05),
    up10: share((r) => r > 0.1),
    dn5: share((r) => r < -0.05),
    maxUp: Math.max(...rets),
    maxDn: Math.min(...rets),
  };
}

export function DocsPage({ markets }: { markets: Record<string, SkuMarket> }) {
  const h100 = markets["H100 SXM"];
  const tier = VENUE_TIERS[0];
  const q = useMemo(
    () => quoteCall(EX.gpus, EX.leadWeeks * 7, EX.windowDays, EX.kMult, h100.vols.ewma, tier, h100.anchor),
    [h100.anchor, h100.vols.ewma]
  );
  const sigmaVenue = venueVol(tier, h100.vols.ewma);
  const tYears = (EX.leadWeeks * 7 + EX.windowDays / 2) / 252;
  const sDollar = q.windowForward * sigmaVenue * Math.sqrt(tYears);
  const stats = Object.values(markets).map(moveStats28);

  return (
    <main className="docs">
      <h1>How the price is made</h1>
      <p className="docs-lede">
        Every number on the pricer comes from a five-step model: a live index anchor per GPU, volatility estimated from
        that GPU's realized series, a basis adjustment for the provider you'd actually rent from, a Bachelier option
        value, and a disclosed spread. Nothing is a marketing number. This page walks through each step with the
        current live inputs.
      </p>

      <section>
        <h2>1. The instrument</h2>
        <p>
          A capacity call is a physically-settled booking option. The buyer pays a non-refundable fee at trade for the
          right — not the obligation — to N GPUs at a locked hourly rate (the strike) for a defined future window. The
          writer is a named provider that hard-holds the capacity, posts a delivery bond ({Math.round(BOND_PCT * 100)}%
          of the window notional), and keeps the fee in every outcome. Exercise notice is due seven days before the
          window opens. If the buyer walks — launch slipped, rates fell, plans changed — the fee is the entire cost.
        </p>
        <p>
          One design choice does a lot of work: <strong>the strike is set on the writer's own rate card, not on the
          index.</strong> Physical delivery at a named venue means settlement basis is zero by construction — there is
          no argument at settlement about what "the market rate" was. The index is used for <em>pricing</em>, where
          basis belongs.
        </p>
        <p>
          Who buys this: teams with dated, uncertain demand on rented GPUs. A launch that needs capacity to exist on
          day one but might slip a quarter. A fine-tuning batch waiting on data or a customer signature. A seasonal
          traffic step. The common shape is <em>the date is real but not certain, and the alternative is either
          on-demand roulette or a 12-month commitment for a 4-week need</em>.
        </p>
      </section>

      <section>
        <h2>2. The anchors: live, transaction-based indices per SKU</h2>
        <p>
          Pricing anchors to the Ornn OCPI daily indices — public, transaction-based rental benchmarks published per
          GPU, the same family of indices referenced by listed GPU prediction markets. Each SKU on the pricer carries
          its own live anchor and its own realized daily-settle series (trailing ~3 months); volatility is estimated
          per SKU from that series, so a B200 quote is priced off B200 turbulence, not an H100 proxy. The forward curve
          off each anchor is conservative: a −3% drift across the quoted horizon, consistent with the persistent
          contango in rental rates as new supply lands.
        </p>
        <table className="docs-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>Anchor now</th>
              <th>Source</th>
              <th>Live vol (EWMA)</th>
              <th>Squeeze / calm (30d)</th>
              <th>3-mo range</th>
            </tr>
          </thead>
          <tbody>
            {Object.values(markets).map((m) => {
              const prices = m.history.map((p) => p.price);
              const lo = Math.min(...prices);
              const hi = Math.max(...prices);
              return (
                <tr key={m.sku.key}>
                  <td>{m.sku.key}</td>
                  <td>{rate(m.anchor)}/hr</td>
                  <td>{m.live ? "live" : "last settle"}</td>
                  <td>{pct(m.vols.ewma, 0)}</td>
                  <td>
                    {pct(m.vols.squeeze, 0)} / {pct(m.vols.calm, 0)}
                  </td>
                  <td>
                    {rate(lo)}–{rate(hi)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p>
          SKUs not yet on the index (B300, GB200 rack-scale) are quoted manually against dealer marks — put them in the
          RFQ notes and we price them off the desk rather than the page.
        </p>
      </section>

      <section>
        <h2>3. What rates actually did, 28 days at a time</h2>
        <p>
          The instrument insures a 28-day-ahead booking, so the honest question is: how often did rates actually move
          against a buyer over 28 days? Computed directly from each SKU's realized series (overlapping windows, small
          sample — three months of daily settles — so read these as texture, not statistics):
        </p>
        <table className="docs-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>28d windows</th>
              <th>ended &gt;5% higher</th>
              <th>ended &gt;10% higher</th>
              <th>ended &gt;5% lower</th>
              <th>worst squeeze</th>
              <th>best drop</th>
            </tr>
          </thead>
          <tbody>
            {stats.map((s) => (
              <tr key={s.key}>
                <td>{s.key}</td>
                <td>{s.windows}</td>
                <td>{pct(s.up5, 0)}</td>
                <td>{pct(s.up10, 0)}</td>
                <td>{pct(s.dn5, 0)}</td>
                <td>+{pct(s.maxUp, 0)}</td>
                <td>{pct(s.maxDn, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Both tails matter. The up-tail is why the call is worth a fee: a booking made 28 days ahead ran into a
          double-digit squeeze in a meaningful share of windows. The down-tail is why the call beats a committed
          reservation: when rates fell more than the fee, the right answer was to walk away and buy spot — which the
          option lets you do and a reservation doesn't.
        </p>
      </section>

      <section>
        <h2>4. Volatility is estimated, not assumed</h2>
        <p>
          Daily returns of each SKU's realized series, annualized over 252 trading days. The live regime uses an
          exponentially-weighted moving average (λ = 0.94, the RiskMetrics standard), so recent turbulence weighs more
          than old calm:
        </p>
        <div className="formula">
          σ²<sub>t</sub> = λ·σ²<sub>t−1</sub> + (1 − λ)·r²<sub>t</sub>
        </div>
        <p>
          Why EWMA rather than a flat sample stdev: GPU rental rates regime-switch — weeks of drift punctuated by
          supply squeezes — and a booking priced today should reflect today's regime, not April's. The squeeze and calm
          bounds on the pricer's vol slider are the worst and best rolling 30 days of the same series, so the slider's
          range is itself measured, not invented. Vol is the single biggest input to the fee, which is why it is
          measured per SKU rather than assumed globally.
        </p>
      </section>

      <section>
        <h2>5. Your provider is not the index: basis</h2>
        <p>
          Nobody rents at the index — they rent at some venue's card, and cards track the index imperfectly. The model
          decomposes a venue's realized rate into a systematic part and an idiosyncratic part:
        </p>
        <div className="formula">
          venue = anchor × (1 + β · index return) + idiosyncratic
          <br />
          σ²<sub>venue</sub> = β²·σ²<sub>index</sub> + σ²<sub>idio</sub>
        </div>
        <p>
          A venue that reprices with the market (β ≈ 0.9, low idio) is nearly the index; a deep discounter with a flat
          card tracks it loosely (β ≈ 0.7, higher idio noise from promos and repricings). Looser tracking means more
          uncertainty about the card you'll actually face, which prices straight into the fee. The pricer's three card
          styles are parameterizations of that spectrum:
        </p>
        <table className="docs-table">
          <thead>
            <tr>
              <th>Card style</th>
              <th>Card vs. index</th>
              <th>β</th>
              <th>Idio vol</th>
              <th>Composed vol (H100 live regime)</th>
            </tr>
          </thead>
          <tbody>
            {VENUE_TIERS.map((t) => (
              <tr key={t.key}>
                <td>{t.label}</td>
                <td>{Math.round(t.anchorMult * 100)}%</td>
                <td>{t.beta.toFixed(2)}</td>
                <td>{pct(t.idioVol, 0)}</td>
                <td>{pct(venueVol(t, h100.vols.ewma), 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Because delivery is physical at a named venue, basis never appears at settlement — it only widens or narrows
          the fee. This is the same decomposition our rate-collar work uses, applied to an option instead of a swap.
        </p>
      </section>

      <section>
        <h2>6. The option value: Bachelier</h2>
        <p>
          With a window forward F, strike K, and dollar standard deviation s = F·σ·√T (T = lead + half the window, in
          years), the fair value of the call per GPU-hour is the normal-model (Bachelier) price:
        </p>
        <div className="formula">
          fair = (F − K)·Φ(d) + s·φ(d), &nbsp; d = (F − K) / s
        </div>
        <p>
          Bachelier over Black–Scholes because rental rates are quoted and negotiated in dollars per GPU-hour, moves at
          these horizons are additive rather than multiplicative, and the market's own reference points (rate cards,
          discounts in cents) are arithmetic. At these strikes and tenors the two models are close; the normal model is
          the honest, simpler choice. T uses lead plus half the window because the option protects delivery across the
          whole window, not just its first day.
        </p>
      </section>

      <section>
        <h2>7. From fair value to your fee</h2>
        <div className="formula">
          fee = max( fair × (1 + {FEE_SPREAD.toFixed(2)}), &nbsp;{pct(FEE_FLOOR_PCT, 2)} × F )
        </div>
        <p>
          The writer's spread over model fair value is {Math.round(FEE_SPREAD * 100)}% — pilot pricing, disclosed on
          the confirm, not hidden in the price. The floor ({pct(FEE_FLOOR_PCT, 2)} of the window forward) keeps small,
          far-from-strike quotes from rounding to zero: a writer still hard-holds real capacity for you, and that has a
          minimum price. Higher vol, longer lead, tighter strike, or a loosely-tracking card all move the quote — the
          fee is a priced percentage, not a flat number. Push the strike out or pick a calm-vol SKU and watch it
          compress.
        </p>
        <p>
          The fee is <strong>earned premium, not a deposit</strong>: the writer keeps it whether you exercise, expire,
          or walk. That is what pays them for holding the capacity off the market while you keep your option open — and
          it is also what makes the product honest. A "refundable" fee would be a free option, and free options attract
          exactly the flow that makes writers quit.
        </p>
      </section>

      <section>
        <h2>8. Worked example, at the current live inputs</h2>
        <table className="docs-table example">
          <tbody>
            <tr>
              <td>Deal</td>
              <td>
                {EX.gpus} × H100 SXM, {EX.windowDays}-day window starting in {EX.leadWeeks} weeks, at-index card
              </td>
            </tr>
            <tr>
              <td>Index anchor ({h100.live ? "live" : "last settle"})</td>
              <td>{rate(h100.anchor)}/hr</td>
            </tr>
            <tr>
              <td>Window forward F</td>
              <td>{rate(q.windowForward)}/hr (card, −3% drift, averaged over the window)</td>
            </tr>
            <tr>
              <td>Strike K (+5%, snapped to $0.05)</td>
              <td>{rate(q.strike)}/hr</td>
            </tr>
            <tr>
              <td>Composed vol σ</td>
              <td>
                {pct(sigmaVenue, 0)} (β {tier.beta.toFixed(2)} on {pct(h100.vols.ewma, 0)} index vol +{" "}
                {pct(tier.idioVol, 0)} idio)
              </td>
            </tr>
            <tr>
              <td>Dollar std-dev s = F·σ·√T</td>
              <td>
                {rate(sDollar)} (T = {tYears.toFixed(2)} yr)
              </td>
            </tr>
            <tr>
              <td>Bachelier fair value</td>
              <td>
                {rate(q.fairPerHr)}/hr ({pct(q.fairPct)})
              </td>
            </tr>
            <tr>
              <td>Fee after spread &amp; floor</td>
              <td>
                <strong>
                  {rate(q.feePerHr)}/hr → {usd(q.feeTotal)} total ({pct(q.feePct)})
                </strong>
              </td>
            </tr>
            <tr>
              <td>Window notional / worst-case all-in</td>
              <td>
                {usd(q.notional)} / {usd(q.feeTotal + q.notional)}
              </td>
            </tr>
            <tr>
              <td>Walk-away cost</td>
              <td>{usd(q.feeTotal)} — versus a 12-month commitment that pays regardless</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2>9. Life of the contract</h2>
        <table className="docs-table">
          <thead>
            <tr>
              <th>When</th>
              <th>What happens</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Trade date</td>
              <td>
                Three-page confirm signed with the named provider. Buyer's fee and the writer's{" "}
                {Math.round(BOND_PCT * 100)}% delivery bond fund escrow. The strike is fixed on the writer's own rate
                card.
              </td>
            </tr>
            <tr>
              <td>Trade → T-7</td>
              <td>
                The writer hard-holds the capacity. The buyer owes nothing further and can plan against a known
                worst-case number.
              </td>
            </tr>
            <tr>
              <td>T-7 (notice)</td>
              <td>
                Buyer gives exercise notice — or doesn't. No notice, no obligation: the option lapses, the fee releases
                to the writer, the bond releases back, done.
              </td>
            </tr>
            <tr>
              <td>The window</td>
              <td>
                If exercised: capacity delivered at the strike, billed as used. Failure to deliver forfeits the bond to
                the buyer <em>and</em> carries replacement-cost damages on the confirm — non-delivery costs the writer
                what replacement costs the buyer, not a slap on the wrist.
              </td>
            </tr>
            <tr>
              <td>Close</td>
              <td>Escrow releases per the outcome. Every leg is auditable against the signed confirm.</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section>
        <h2>10. Straight answers</h2>
        <p>
          <strong>Why not just sign a reservation?</strong> If your dates are certain and your horizon is a year, a
          reservation is cheaper per hour — sign one. The call is for the other case: a real date that might move, a
          4-week need that doesn't justify a 12-month commitment, capacity that must exist on day one. You're paying a
          few percent for the right to be wrong.
        </p>
        <p>
          <strong>Why would a provider write this?</strong> Fee income on capacity that would otherwise sit idle or
          sell at spot, plus a pre-qualified buyer standing at the end of it. Providers already sell term discounts,
          prepaid credits, and take-or-pay contracts — this is the same machinery at smaller ticket sizes, priced by a
          model instead of a negotiation.
        </p>
        <p>
          <strong>What if the provider doesn't deliver?</strong> The bond pays you, and the confirm's
          replacement-cost damages cover the difference between your strike and what replacement actually cost. The
          strike being on the writer's own card also removes the usual dispute surface — there's no argument about
          which index print applies.
        </p>
        <p>
          <strong>Is the quote on this page firm?</strong> No — it's the model's indicative price at live inputs. A
          firm quote comes back within 48 hours, struck on a named provider's actual rate card. Same model, real
          counterparty.
        </p>
        <p>
          <strong>Can I sell the position if my plans change?</strong> Not yet — today the walk-away right is the
          flexibility. Transferable positions (sell your September window to someone who wants it) are the designed
          next step once there are enough contracts outstanding to matter.
        </p>
      </section>

      <section className="docs-cta">
        <a className="btn primary" href="#/">
          Price one &amp; request a firm quote →
        </a>
      </section>
    </main>
  );
}
