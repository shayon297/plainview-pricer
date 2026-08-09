import { useEffect, useMemo, useRef, useState } from "react";
import { IndexChart } from "./components/IndexChart";
import { LiveCollar } from "./components/LiveCollar";
import {
  buildGrid,
  CollarConfig,
  generateIndexPath,
  rate,
  ScenarioKey,
  SCENARIOS,
  setBaseIndex,
  settle,
  StrikePair,
  suggestedDeposit,
  usd,
} from "./engine/protocol";
import { fetchOrnnH100, OrnnIndex } from "./ornn";
import { CapacityCallView } from "./views/CapacityCallView";

const PROGRAM_ID = "F8JxgxBwR3QBBw6th3Q6QaB25iHX5oDYis5VqyDLVgkK";

type Tab = "call" | "collar";

export default function App() {
  const [tab, setTab] = useState<Tab>("call");
  const [neocloud, setNeocloud] = useState("RunPod");
  const [gpus, setGpus] = useState(1000);
  const [days] = useState(30);
  const [band] = useState(0.6);
  const [scenario, setScenario] = useState<ScenarioKey>("crash");
  const [floorIdx, setFloorIdx] = useState(3); // default to $2.10 pair
  const [currentDay, setCurrentDay] = useState(0); // 0 = not started
  const [playing, setPlaying] = useState(false);
  const timer = useRef<number | null>(null);

  // live Ornn OCPI H100 index — re-anchors the whole simulation to today's real print
  const [ornn, setOrnn] = useState<OrnnIndex | null>(null);
  const anchorPrice = ornn?.settled ?? 2.45;
  setBaseIndex(anchorPrice); // cheap; runs each render so memos below rebuild off the live anchor

  useEffect(() => {
    let live = true;
    fetchOrnnH100().then((o) => live && setOrnn(o));
    return () => {
      live = false;
    };
  }, []);

  const dayQty = gpus * 24;
  const grid: StrikePair[] = useMemo(() => buildGrid(band, days, dayQty), [band, days, dayQty, anchorPrice]);
  const pair = grid[Math.min(floorIdx, grid.length - 1)];

  const deposit = useMemo(() => suggestedDeposit(gpus, band), [gpus, band]);

  const path = useMemo(() => generateIndexPath(scenario, days, 42), [scenario, days, anchorPrice]);

  const cfg: CollarConfig = {
    gpus,
    days,
    floor: pair.floor,
    cap: pair.cap,
    band,
    providerDeposit: deposit,
    buyerDeposit: deposit,
  };

  const result = useMemo(() => settle(path, cfg), [path, cfg.floor, cfg.cap, gpus, band, days]);

  // reset the run whenever the setup changes
  useEffect(() => {
    stop();
    setCurrentDay(0);
  }, [scenario, gpus, floorIdx]);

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
    setCurrentDay((d) => (d >= days ? 0 : d));
    timer.current = window.setInterval(() => {
      setCurrentDay((d) => {
        if (d >= days) {
          stop();
          return d;
        }
        return d + 1;
      });
    }, 550);
  }

  useEffect(() => () => stop(), []);

  const view = currentDay > 0 ? currentDay : days;
  const today = currentDay > 0 ? result.days[currentDay - 1] : result.days[days - 1];
  const started = currentDay > 0;

  const scenarioMeta = SCENARIOS.find((s) => s.key === scenario)!;

  const hedgedRate = result.hedgedRevenue / (dayQty * days);
  const unhedgedRate = result.unhedgedRevenue / (dayQty * days);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="mark">◪</span> Plainview
        </div>
        <nav className="tabs">
          <button className={`tab ${tab === "call" ? "on" : ""}`} onClick={() => setTab("call")}>
            Capacity Call
          </button>
          <button className={`tab ${tab === "collar" ? "on" : ""}`} onClick={() => setTab("collar")}>
            Rate Collar
          </button>
        </nav>
        <div className="topbar-title">
          {tab === "call" ? "Capacity Call — book-ahead option, priced live" : "H100 Rate Collar — live settlement"}
          {ornn?.settled ? (
            <span className="pill live" title={`Ornn OCPI, settled ${ornn.asOf ?? ""}`}>
              OCPI H100 {rate(ornn.settled)}
              {ornn.live ? ` · live ${rate(ornn.live)}` : ""}
            </span>
          ) : (
            <span className="pill">{ornn?.error ? "index offline" : "loading OCPI…"}</span>
          )}
        </div>
        <a className="repo-link" href="https://github.com/shayon297/compute-credit-exchange" target="_blank" rel="noreferrer">
          program {PROGRAM_ID.slice(0, 4)}…{PROGRAM_ID.slice(-4)}
        </a>
      </header>

      {tab === "call" && <CapacityCallView anchorPrice={anchorPrice} />}

      {tab === "call" && (
        <footer className="footer">
          <div>
            <strong>How this maps to the chain.</strong> The capacity call is USDC fee + delivery-bond escrow in
            program-owned vaults, an on-chain exercise notice, and settlement against posted index prints — the account
            and instruction layout is specced in <code>sales/CALL-INTEGRATION.md</code>, and the deployed Anchor program
            (<code>{PROGRAM_ID}</code>) already runs the shared rails it reuses: the USDC vaults, the day-indexed price
            oracle, and the keeper crank.
          </div>
          <div className="foot-note">
            The <strong>anchor price is live</strong> — spot is pulled from the Ornn OCPI H100 index, and index vol is
            estimated from the realized 91-day series (EWMA for the live regime, worst/best rolling 30d for the
            squeeze/calm bounds), not assumed. The contract strikes on the venue's own rate card — physical delivery,
            so settlement basis is zero. The booking fee is <strong>priced, not flat</strong>: Bachelier fair value at
            the venue-composed vol (β²σ² + idio²) × 1.10 writer spread, floored at 0.75% of notional, so vol, lead,
            strike, and how tightly the card tracks the index all move the quote. The path around the anchor is
            simulated. AWS Capacity Block comparison uses the published $3.93/GPU-hr p5 rate. Figures are for
            demonstration only and are not an offer of any financial instrument.
          </div>
        </footer>
      )}

      {tab === "collar" && (
        <>
      <div className="layout">
        {/* ------------------------------ left: setup ------------------------------ */}
        <aside className="panel setup">
          <h2>The deal</h2>

          <label className="field">
            <span>Neocloud</span>
            <input value={neocloud} onChange={(e) => setNeocloud(e.target.value)} />
          </label>

          <label className="field">
            <span>Fleet under collar</span>
            <div className="stepper">
              <button onClick={() => setGpus((g) => Math.max(100, g - 100))}>−</button>
              <div className="stepper-val">{gpus.toLocaleString()} <em>H100s</em></div>
              <button onClick={() => setGpus((g) => g + 100)}>+</button>
            </div>
          </label>

          <label className="field">
            <span>Tenor</span>
            <div className="static-val">{days} days · daily settlement</div>
          </label>

          <div className="field">
            <span>Scenario</span>
            <div className="scenario-grid">
              {SCENARIOS.map((s) => (
                <button
                  key={s.key}
                  className={`scenario ${scenario === s.key ? "on" : ""}`}
                  onClick={() => setScenario(s.key)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <p className="hint">{scenarioMeta.blurb}</p>
          </div>

          <div className="field">
            <span>Strike pair — zero-premium grid</span>
            <div className="grid-menu">
              {grid.map((p, i) => (
                <button
                  key={i}
                  className={`grid-row ${i === floorIdx ? "on" : ""}`}
                  onClick={() => setFloorIdx(i)}
                >
                  <span className="gr-floor">{rate(p.floor)}</span>
                  <span className="gr-sep">/</span>
                  <span className="gr-cap">{rate(p.cap)}</span>
                </button>
              ))}
            </div>
            <p className="hint">
              Floor and cap chosen so each side's value is equal — no premium. Solved off the forward
              curve at ~60% vol.
            </p>
          </div>

          <div className="deposit-box">
            <div className="deposit-row">
              <span>Each side posts</span>
              <strong>{usd(deposit)}</strong>
            </div>
            <p className="hint">
              ≈ 2 days of the max band move ({usd(result.maxDailyMove)}/day). Small because rates move
              slowly and nothing accrues past the band.
            </p>
          </div>
        </aside>

        {/* ------------------------------ center ------------------------------ */}
        <main className="panel stage">
          <div className="stage-head">
            <div>
              <h2>
                {neocloud} · {gpus.toLocaleString()} H100s · {rate(pair.floor)}–{rate(pair.cap)} band
              </h2>
              <p className="sub">
                Index = Ornn OCPI (H100 SXM), pulled live — today's settled print{" "}
                {ornn?.settled ? <strong>{rate(ornn.settled)}</strong> : "…"} anchors the month; the
                intra-month path here is simulated. Each day a print lands, the program sweeps the
                capped difference in USDC.
              </p>
            </div>
            <div className="transport">
              <button className={`play ${playing ? "on" : ""}`} onClick={play}>
                {playing ? "❚❚ Pause" : started && currentDay >= days ? "↻ Replay" : "▶ Play month"}
              </button>
              <button
                className="step"
                onClick={() => {
                  stop();
                  setCurrentDay((d) => Math.min(days, d + 1));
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
              <div className="daycount">
                {started ? `Day ${currentDay} / ${days}` : `Day 0 / ${days}`}
              </div>
            </div>
          </div>

          <IndexChart path={path} floor={pair.floor} cap={pair.cap} band={band} currentDay={currentDay} settlements={result.days} />

          {/* today's action */}
          <div className={`today ${started ? today.direction : ""}`}>
            {!started && (
              <>
                <span className="badge grey">Full month preview</span>
                <span>
                  Press <strong>Play month</strong> to watch the index print each day and the program
                  sweep USDC between {neocloud} and the buyer.
                </span>
              </>
            )}
            {started && today.direction === "none" && (
              <>
                <span className="badge grey">Inside the band</span>
                <span>
                  Index printed <strong>{rate(today.index)}</strong>. Nothing settles — the cloud keeps
                  its market revenue.
                </span>
              </>
            )}
            {started && today.direction === "toProvider" && (
              <>
                <span className="badge green">Cloud gets paid</span>
                <span>
                  Index <strong>{rate(today.index)}</strong> is below the floor. Buyer's deposit →{" "}
                  <strong>{neocloud}</strong>: <strong>{usd(today.payment)}</strong>
                  {today.cappedByBand && <em> (capped at the band)</em>}.
                </span>
              </>
            )}
            {started && today.direction === "toBuyer" && (
              <>
                <span className="badge orange">Buyer gets paid</span>
                <span>
                  Index <strong>{rate(today.index)}</strong> is above the cap. {neocloud}'s deposit →{" "}
                  <strong>buyer</strong>: <strong>{usd(today.payment)}</strong>
                  {today.cappedByBand && <em> (capped at the band)</em>}.
                </span>
              </>
            )}
          </div>

          {/* live stat cards */}
          <div className="cards">
            <div className="card">
              <div className="card-label">Index today</div>
              <div className="card-value">{rate(today.index)}</div>
              <div className="card-foot">anchor {rate(anchorPrice)}</div>
            </div>
            <div className="card">
              <div className="card-label">{neocloud} deposit</div>
              <div className="card-value">{usd(today.providerDeposit)}</div>
              <div className={`card-foot ${today.providerCum >= 0 ? "pos" : "neg"}`}>
                {today.providerCum >= 0 ? "+" : "−"}
                {usd(Math.abs(today.providerCum))} cum
              </div>
            </div>
            <div className="card">
              <div className="card-label">Buyer deposit</div>
              <div className="card-value">{usd(today.buyerDeposit)}</div>
              <div className={`card-foot ${today.buyerCum >= 0 ? "pos" : "neg"}`}>
                {today.buyerCum >= 0 ? "+" : "−"}
                {usd(Math.abs(today.buyerCum))} cum
              </div>
            </div>
            <div className="card">
              <div className="card-label">Swept to date</div>
              <div className="card-value">{usd(result.days.slice(0, view).reduce((a, d) => a + d.payment, 0))}</div>
              <div className="card-foot">
                {result.days.slice(0, view).filter((d) => d.direction !== "none").length} settlement days
              </div>
            </div>
          </div>
        </main>
      </div>

      {/* ------------------------------ bottom: ledger + economics ------------------------------ */}
      <div className="layout lower">
        <section className="panel ledger-panel">
          <h2>Settlement ledger</h2>
          <div className="ledger-scroll">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Index</th>
                  <th>vs. band</th>
                  <th>Sweep</th>
                  <th>Direction</th>
                  <th>{neocloud}</th>
                  <th>Buyer</th>
                </tr>
              </thead>
              <tbody>
                {result.days.slice(0, view).map((d) => (
                  <tr key={d.day} className={d.day === currentDay ? "active" : ""}>
                    <td>{d.day}</td>
                    <td>{rate(d.index)}</td>
                    <td className={d.breach < 0 ? "neg" : d.breach > 0 ? "orange" : "muted"}>
                      {d.breach === 0 ? "—" : `${d.breach > 0 ? "+" : ""}${d.breach.toFixed(2)}`}
                    </td>
                    <td>{d.payment > 0 ? usd(d.payment) : "—"}</td>
                    <td>
                      {d.direction === "toProvider" && <span className="tag green">→ cloud</span>}
                      {d.direction === "toBuyer" && <span className="tag orange">→ buyer</span>}
                      {d.direction === "none" && <span className="tag grey">—</span>}
                    </td>
                    <td>{usd(d.providerDeposit)}</td>
                    <td>{usd(d.buyerDeposit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel econ">
          <h2>What the collar did for {neocloud}</h2>
          <div className="econ-rows">
            <EconBar label="Unhedged average rate" value={unhedgedRate} floor={pair.floor} cap={pair.cap} />
            <EconBar label="Hedged effective rate" value={hedgedRate} floor={pair.floor} cap={pair.cap} highlight />
          </div>
          <div className="econ-summary">
            <div className="es-row">
              <span>Days index fell through the floor</span>
              <strong className="green">{result.providerFloorHits}</strong>
            </div>
            <div className="es-row">
              <span>Collected from the collar</span>
              <strong className="green">{usd(result.totalToProvider)}</strong>
            </div>
            <div className="es-row">
              <span>Days index ran above the cap</span>
              <strong className="orange">{result.buyerCapHits}</strong>
            </div>
            <div className="es-row">
              <span>Surrendered upside</span>
              <strong className="orange">{usd(result.totalToBuyer)}</strong>
            </div>
            <div className="es-row total">
              <span>Net revenue effect</span>
              <strong className={result.hedgedRevenue - result.unhedgedRevenue >= 0 ? "green" : "orange"}>
                {result.hedgedRevenue - result.unhedgedRevenue >= 0 ? "+" : "−"}
                {usd(Math.abs(result.hedgedRevenue - result.unhedgedRevenue))}
              </strong>
            </div>
          </div>
          <p className="hint">
            The hedge pulls the cloud's realized rate into the band: the floor is defended on crash
            days, some upside is given back on spike days. That's the trade — a known revenue floor in
            exchange for a known ceiling.
          </p>
        </section>
      </div>

      <LiveCollar programId={PROGRAM_ID} />

      <footer className="footer">
        <div>
          <strong>How this maps to the chain.</strong> The Anchor program (<code>{PROGRAM_ID}</code>)
          implements the two program-owned USDC deposit vaults, a day-indexed publisher oracle, and the
          daily settlement crank. It <strong>compiles, passes a full integration suite, and deploys</strong>
          {" "}— the exact <code>min(breach, band) × GPUs × 24</code> arithmetic shown above is what the
          on-chain <code>settle_day</code> instruction runs. The panel above reads real collar state off a
          live cluster. It is <strong>not yet on a public mainnet or audited</strong>, and settlement is
          driven by a permissionless keeper against posted index prints.
        </div>
        <div className="foot-note">
          The <strong>anchor price is live</strong> — pulled from the Ornn OCPI H100 index (public,
          keyless) through a dev proxy. The intra-month <em>path</em> around it is simulated at an
          assumed ~60% vol; settlement runs against posted daily prints. Silicon Data's SDH100RT is a
          one-line drop-in as the fixing once licensed. Figures are for demonstration only and are not
          an offer of any financial instrument.
        </div>
      </footer>
        </>
      )}
    </div>
  );
}

function EconBar({
  label,
  value,
  floor,
  cap,
  highlight,
}: {
  label: string;
  value: number;
  floor: number;
  cap: number;
  highlight?: boolean;
}) {
  const lo = floor - 0.6;
  const hi = cap + 0.6;
  const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  return (
    <div className={`econ-bar ${highlight ? "hl" : ""}`}>
      <div className="eb-head">
        <span>{label}</span>
        <strong>{rate(value)}/GPU-hr</strong>
      </div>
      <div className="eb-track">
        <div className="eb-band" style={{ left: pct(floor), right: `calc(100% - ${pct(cap)})` }} />
        <div className="eb-fill" style={{ width: pct(value) }} />
        <div className="eb-marker" style={{ left: pct(value) }} />
      </div>
    </div>
  );
}
