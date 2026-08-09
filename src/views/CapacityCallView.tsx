import { useEffect, useMemo, useRef, useState } from "react";
import { CallChart } from "../components/CallChart";
import {
  AWS_CAPACITY_BLOCK,
  CALL_SCENARIOS,
  CallScenarioKey,
  generateCallPath,
  quoteCall,
  simulateCall,
  VENUE_TIERS,
  VOL_REGIMES,
  VolRegimeKey,
  venueAnchor,
} from "../engine/call";
import { rate, usd } from "../engine/protocol";

const LEADS = [30, 60, 90, 180];
const K_MULTS = [1.0, 1.1, 1.2, 1.3];
const WINDOW_DAYS = 28;

export function CapacityCallView({ anchorPrice }: { anchorPrice: number }) {
  const [writer, setWriter] = useState("GMI Cloud");
  const [gpus, setGpus] = useState(512);
  const [leadDays, setLeadDays] = useState(60);
  const [kIdx, setKIdx] = useState(1); // default K = 110% of window forward
  const [volKey, setVolKey] = useState<VolRegimeKey>("live");
  const [tierKey, setTierKey] = useState("index");
  const [scenario, setScenario] = useState<CallScenarioKey>("squeeze");
  const [currentDay, setCurrentDay] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<number | null>(null);

  const totalDays = leadDays + WINDOW_DAYS;
  const volRegime = VOL_REGIMES.find((v) => v.key === volKey)!;
  const tier = VENUE_TIERS.find((t) => t.key === tierKey)!;

  // full quote menu at the selected lead, one row per strike multiple
  const menu = useMemo(
    () => K_MULTS.map((m) => quoteCall(gpus, leadDays, WINDOW_DAYS, m, volRegime.vol, tier)),
    [gpus, leadDays, volRegime, tier, anchorPrice]
  );
  const quote = menu[Math.min(kIdx, menu.length - 1)];

  const path = useMemo(
    () => generateCallPath(scenario, totalDays, 42, volRegime.vol, tier),
    [scenario, totalDays, volRegime, tier, anchorPrice]
  );

  const scenarioMeta = CALL_SCENARIOS.find((s) => s.key === scenario)!;

  const result = useMemo(
    () => simulateCall(path, { gpus, leadDays, windowDays: WINDOW_DAYS, quote, projectOn: scenarioMeta.projectOn }),
    [path, gpus, leadDays, quote, scenarioMeta.projectOn]
  );

  useEffect(() => {
    stop();
    setCurrentDay(0);
  }, [scenario, gpus, leadDays, kIdx, volKey, tierKey]);

  function stop() {
    setPlaying(false);
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  }

  function play() {
    if (playing) {
      stop();
      return;
    }
    setPlaying(true);
    setCurrentDay((d) => (d >= totalDays ? 0 : d));
    timer.current = window.setInterval(() => {
      setCurrentDay((d) => {
        if (d >= totalDays) {
          stop();
          return d;
        }
        return d + 1;
      });
    }, 140);
  }

  useEffect(() => () => stop(), []);

  const view = currentDay > 0 ? currentDay : totalDays;
  const today = currentDay > 0 ? result.days[currentDay - 1] : result.days[totalDays - 1];
  const started = currentDay > 0;
  const pastNotice = started && currentDay >= result.noticeDay;
  const exercised = result.outcome === "exercised";

  const savingsToDate = result.days.slice(0, view).reduce((a, d) => a + d.savings, 0);
  const paidToDate = result.days.slice(0, view).reduce((a, d) => a + d.buyerPaid, 0);
  const cbAllIn = result.capacityBlockAllIn;

  return (
    <>
      <div className="layout">
        {/* ------------------------------ left: setup ------------------------------ */}
        <aside className="panel setup">
          <h2>The deal</h2>

          <label className="field">
            <span>Writer (neocloud)</span>
            <input value={writer} onChange={(e) => setWriter(e.target.value)} />
          </label>

          <div className="field">
            <span>Venue tier — basis vs. the index</span>
            <div className="scenario-grid">
              {VENUE_TIERS.map((t) => (
                <button key={t.key} className={`scenario ${tierKey === t.key ? "on" : ""}`} onClick={() => setTierKey(t.key)}>
                  {t.label}
                </button>
              ))}
            </div>
            <p className="hint">
              {tier.blurb} Card {rate(venueAnchor(tier))} vs. index {rate(anchorPrice)} · β {tier.beta} · idio{" "}
              {(tier.idioVol * 100).toFixed(0)}%. The contract strikes on this card — physical delivery, so settlement
              basis is zero; basis enters through the fair-value model only.
            </p>
          </div>

          <label className="field">
            <span>Reserved fleet</span>
            <div className="stepper">
              <button onClick={() => setGpus((g) => Math.max(64, g - 64))}>−</button>
              <div className="stepper-val">{gpus.toLocaleString()} <em>H100s</em></div>
              <button onClick={() => setGpus((g) => g + 64)}>+</button>
            </div>
          </label>

          <div className="field">
            <span>Lead time to window</span>
            <div className="scenario-grid four">
              {LEADS.map((l) => (
                <button key={l} className={`scenario ${leadDays === l ? "on" : ""}`} onClick={() => setLeadDays(l)}>
                  {l}d
                </button>
              ))}
            </div>
            <p className="hint">Delivery window is {WINDOW_DAYS} days, starting {leadDays} days after trade.</p>
          </div>

          <div className="field">
            <span>Strike menu — fee priced off the model</span>
            <div className="grid-menu one-col">
              {menu.map((q, i) => (
                <button key={i} className={`grid-row ${i === kIdx ? "on" : ""}`} onClick={() => setKIdx(i)}>
                  <span className="gr-floor">K {rate(q.strike)}</span>
                  <span className="gr-sep">·</span>
                  <span className="gr-cap">fee ${q.feePerHr.toFixed(3)}/hr</span>
                  <span className="gr-sep">·</span>
                  <span>{(q.feePct * 100).toFixed(1)}% of notional</span>
                </button>
              ))}
            </div>
            <p className="hint">
              Strikes at 100–130% of {writer}'s window forward ({rate(quote.windowForward)}), off its own card — not the
              index. The fee is Bachelier fair value at the venue-composed vol σ ={" "}
              {(quote.venueVol * 100).toFixed(0)}% (√(β²σ²ᵢ + σ²ᵢ𝒹ᵢₒ)) × 1.10 writer spread, floored at 0.75% of
              notional — model fair here is {(quote.fairPct * 100).toFixed(1)}%, and the spread is disclosed on every
              confirm. Change the vol regime, venue tier, lead, or strike and the fee reprices.
            </p>
          </div>

          <div className="field">
            <span>Index vol — estimated from the OCPI series</span>
            <div className="scenario-grid">
              {VOL_REGIMES.map((v) => (
                <button key={v.key} className={`scenario ${volKey === v.key ? "on" : ""}`} onClick={() => setVolKey(v.key)}>
                  {v.label}
                </button>
              ))}
            </div>
            <p className="hint">{volRegime.blurb}</p>
          </div>

          <div className="field">
            <span>Scenario</span>
            <div className="scenario-grid">
              {CALL_SCENARIOS.map((s) => (
                <button key={s.key} className={`scenario ${scenario === s.key ? "on" : ""}`} onClick={() => setScenario(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
            <p className="hint">{scenarioMeta.blurb}</p>
          </div>

          <div className="deposit-box">
            <div className="deposit-row">
              <span>Booking fee — paid today, kept either way</span>
              <strong>{usd(quote.feeTotal)}</strong>
            </div>
            <p className="hint">
              {(quote.feePct * 100).toFixed(1)}% of window notional (${quote.feePerHr.toFixed(3)}/GPU-hr ×{" "}
              {quote.windowHours.toLocaleString()} GPU-hours), priced at model fair × 1.10 for this vol regime and
              venue. Non-refundable and non-creditable — the writer keeps it whether or not the buyer exercises.{" "}
              {writer} posts a delivery bond of {usd(quote.bond)} (15% of notional).
            </p>
          </div>
        </aside>

        {/* ------------------------------ center ------------------------------ */}
        <main className="panel stage">
          <div className="stage-head">
            <div>
              <h2>
                {writer} · {gpus.toLocaleString()} H100s · {WINDOW_DAYS}-day window in {leadDays}d · strike {rate(quote.strike)}
              </h2>
              <p className="sub">
                Buyer holds the right — not the obligation — to book {gpus.toLocaleString()} GPUs at{" "}
                {rate(quote.strike)}/hr for the shaded window. The chart is {writer}'s on-demand card (β {tier.beta} to
                the OCPI index, anchored to today's live print {rate(anchorPrice)}); the path is simulated. Decision
                happens at the exercise-notice line.
              </p>
            </div>
            <div className="transport">
              <button className={`play ${playing ? "on" : ""}`} onClick={play}>
                {playing ? "❚❚ Pause" : started && currentDay >= totalDays ? "↻ Replay" : "▶ Play it out"}
              </button>
              <button
                className="step"
                onClick={() => {
                  stop();
                  setCurrentDay((d) => Math.min(totalDays, d + 1));
                }}
              >
                Step +1 day
              </button>
              <button
                className="step"
                onClick={() => {
                  stop();
                  setCurrentDay(0);
                }}
              >
                Reset
              </button>
              <div className="daycount">{started ? `Day ${currentDay} / ${totalDays}` : `Day 0 / ${totalDays}`}</div>
            </div>
          </div>

          <CallChart
            path={path}
            strike={quote.strike}
            leadDays={leadDays}
            noticeDay={result.noticeDay}
            currentDay={currentDay}
            days={result.days}
            exercised={exercised}
          />

          {/* today's action */}
          <div className={`today ${started && today.phase === "window" ? (exercised ? "toProvider" : "") : ""}`}>
            {!started && (
              <>
                <span className="badge grey">Full run preview</span>
                <span>
                  Press <strong>Play it out</strong> to watch the {leadDays}-day lead, the exercise decision, and the{" "}
                  {WINDOW_DAYS}-day delivery window.
                </span>
              </>
            )}
            {started && today.phase === "lead" && !today.isNoticeDay && (
              <>
                <span className="badge grey">Lead period</span>
                <span>
                  {writer}'s card printed <strong>{rate(today.index)}</strong>. The option is{" "}
                  {today.index > quote.strike ? (
                    <strong className="in-money">in the money by {rate(today.index - quote.strike)}/hr</strong>
                  ) : (
                    <>out of the money — strike {rate(quote.strike)} vs. card {rate(today.index)}</>
                  )}
                  . Nothing to do yet; fee and bond sit in escrow.
                </span>
              </>
            )}
            {started && today.isNoticeDay && (
              <>
                <span className={`badge ${exercised ? "green" : "orange"}`}>Exercise notice</span>
                <span>
                  {writer}'s card is <strong>{rate(result.decisionIndex)}</strong> vs. strike {rate(quote.strike)}.{" "}
                  {result.outcome === "exercised" && (
                    <>
                      Buyer <strong>exercises</strong> — locks {gpus.toLocaleString()} GPUs at {rate(quote.strike)} while the
                      card asks {rate(result.decisionIndex)}. The fee is sunk either way, so the strike alone drives
                      the decision.
                    </>
                  )}
                  {result.outcome === "expired-cheap" && (
                    <>
                      Buyer <strong>lets it lapse</strong> — the card is below the strike, so it just books on-demand. The{" "}
                      {usd(quote.feeTotal)} fee goes to {writer} as earned premium.
                    </>
                  )}
                  {result.outcome === "expired-slip" && (
                    <>
                      The launch slipped a quarter, so the buyer <strong>walks away</strong>. Total cost of exit:{" "}
                      {usd(quote.feeTotal)} — versus {usd(cbAllIn)} it would still owe on a committed reservation.
                    </>
                  )}
                </span>
              </>
            )}
            {started && today.phase === "window" && !today.isNoticeDay && exercised && (
              <>
                <span className="badge green">Delivery day</span>
                <span>
                  Buyer pays <strong>{rate(quote.strike)}</strong>/hr while the card asks{" "}
                  <strong>{rate(today.index)}</strong> — saving <strong>{usd(Math.max(today.savings, 0))}</strong> today
                  {today.savings < 0 ? " (card dipped below the strike today)" : ""}.
                </span>
              </>
            )}
            {started && today.phase === "window" && !today.isNoticeDay && result.outcome === "expired-cheap" && (
              <>
                <span className="badge grey">On-demand day</span>
                <span>
                  Option lapsed; buyer pays the card <strong>{rate(today.index)}</strong>/hr — below the {rate(quote.strike)}{" "}
                  strike, so lapsing was right.
                </span>
              </>
            )}
            {started && today.phase === "window" && !today.isNoticeDay && result.outcome === "expired-slip" && (
              <>
                <span className="badge grey">Window (unused)</span>
                <span>
                  No compute drawn — the launch slipped. {writer} re-lets the {gpus.toLocaleString()} GPUs on the spot
                  market and keeps the fee.
                </span>
              </>
            )}
          </div>

          {/* live stat cards */}
          <div className="cards">
            <div className="card">
              <div className="card-label">{writer} card today</div>
              <div className="card-value">{rate(today.index)}</div>
              <div className="card-foot">index {rate(anchorPrice)} · strike {rate(quote.strike)}</div>
            </div>
            <div className="card">
              <div className="card-label">Option status</div>
              <div className="card-value">
                {!pastNotice ? (today.index > quote.strike ? "ITM" : "OTM") : exercised ? "Exercised" : "Lapsed"}
              </div>
              <div className="card-foot">
                {!pastNotice
                  ? `${today.index > quote.strike ? "+" : "−"}${rate(Math.abs(today.index - quote.strike))}/hr vs strike`
                  : `decided day ${result.noticeDay}`}
              </div>
            </div>
            <div className="card">
              <div className="card-label">Fee + bond in escrow</div>
              <div className="card-value">{usd(today.escrowFee + today.bondHeld)}</div>
              <div className="card-foot">fee {usd(today.escrowFee)} · bond {usd(today.bondHeld)}</div>
            </div>
            <div className="card">
              <div className="card-label">{exercised ? "Saved vs. spot to date" : "Buyer paid to date"}</div>
              <div className="card-value">{exercised ? usd(Math.max(savingsToDate, 0)) : usd(quote.feeTotal + paidToDate)}</div>
              <div className="card-foot">
                {exercised ? `before the ${usd(quote.feeTotal)} fee, kept by ${writer}` : `incl. ${usd(quote.feeTotal)} fee`}
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* ------------------------------ bottom: ledger + economics ------------------------------ */}
      <div className="layout lower">
        <section className="panel ledger-panel">
          <h2>Contract ledger</h2>
          <div className="ledger-scroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Phase</th>
                  <th>Card</th>
                  <th>vs. strike</th>
                  <th>Buyer paid</th>
                  <th>Saved vs. spot</th>
                  <th>Escrow</th>
                </tr>
              </thead>
              <tbody>
                {result.days.slice(0, view).map((d) => (
                  <tr key={d.day} className={d.day === currentDay ? "active" : ""}>
                    <td>{d.day}</td>
                    <td>
                      {d.isNoticeDay ? (
                        <span className={`tag ${exercised ? "green" : "orange"}`}>notice</span>
                      ) : d.phase === "lead" ? (
                        <span className="tag grey">lead</span>
                      ) : (
                        <span className="tag green">window</span>
                      )}
                    </td>
                    <td>{rate(d.index)}</td>
                    <td className={d.index > quote.strike ? "neg" : "muted"}>
                      {`${d.index > quote.strike ? "+" : ""}${(d.index - quote.strike).toFixed(2)}`}
                    </td>
                    <td>{d.buyerPaid > 0 ? usd(d.buyerPaid) : "—"}</td>
                    <td className={d.savings > 0 ? "neg" : d.savings < 0 ? "orange" : "muted"}>
                      {d.savings !== 0 ? usd(d.savings) : "—"}
                    </td>
                    <td>{usd(d.escrowFee + d.bondHeld)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel econ">
          <h2>All-in cost of the window — buyer's three choices</h2>
          <div className="econ-rows">
            <CostBar
              label={`Capacity call (this run: ${result.outcome === "exercised" ? "exercised" : result.outcome === "expired-cheap" ? "lapsed, bought spot" : "walked away"})`}
              value={result.buyerAllIn}
              max={Math.max(result.buyerAllIn, result.onDemandAllIn, cbAllIn)}
              highlight
            />
            <CostBar
              label={result.outcome === "expired-slip" ? "Pure on-demand (nothing needed)" : `Pure on-demand at ${writer}'s card`}
              value={result.onDemandAllIn}
              max={Math.max(result.buyerAllIn, result.onDemandAllIn, cbAllIn)}
            />
            <CostBar
              label={`AWS Capacity Block booked at trade (${rate(AWS_CAPACITY_BLOCK)}/hr, committed)`}
              value={cbAllIn}
              max={Math.max(result.buyerAllIn, result.onDemandAllIn, cbAllIn)}
            />
          </div>
          <div className="econ-summary">
            <div className="es-row">
              <span>Fee paid at trade</span>
              <strong>{usd(quote.feeTotal)}</strong>
            </div>
            <div className="es-row">
              <span>Outcome at notice (day {result.noticeDay})</span>
              <strong className={exercised ? "green" : "orange"}>
                {result.outcome === "exercised" ? "exercised" : result.outcome === "expired-cheap" ? "lapsed — spot cheaper" : "walked away"}
              </strong>
            </div>
            <div className="es-row">
              <span>{writer}'s take (fee kept + delivery)</span>
              <strong>{usd(result.writerFee + result.writerDeliveryRevenue)}</strong>
            </div>
            {exercised && (
              <div className="es-row">
                <span>Spot upside {writer} gave up in the window</span>
                <strong className="orange">{usd(result.writerUpsideGivenUp)}</strong>
              </div>
            )}
            <div className="es-row total">
              <span>Buyer vs. committing to a Capacity Block</span>
              <strong className={cbAllIn - result.buyerAllIn >= 0 ? "green" : "orange"}>
                {cbAllIn - result.buyerAllIn >= 0 ? "saves " : "pays "}
                {usd(Math.abs(cbAllIn - result.buyerAllIn))}
              </strong>
            </div>
          </div>
          <p className="hint">
            The call turns "commit millions now or risk the squeeze" into a priced fee. The booking fee (
            {(quote.feePct * 100).toFixed(1)}% of notional here) is the writer's in every outcome — exercised, the
            buyer's all-in is strike + fee; lapsed or slipped, the fee is the entire cost of having held the capacity.
            Strike and settlement live on {writer}'s own rate card, so there is no index basis at settlement — basis
            and vol are priced into the fee, via β, the venue's idiosyncratic vol, and the estimated index vol.
          </p>
        </section>
      </div>
    </>
  );
}

function CostBar({ label, value, max, highlight }: { label: string; value: number; max: number; highlight?: boolean }) {
  const pct = max > 0 ? Math.max(1.5, (value / max) * 100) : 0;
  return (
    <div className={`econ-bar ${highlight ? "hl" : ""}`}>
      <div className="eb-head">
        <span>{label}</span>
        <strong>{usd(value)}</strong>
      </div>
      <div className="eb-track">
        <div className="eb-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
