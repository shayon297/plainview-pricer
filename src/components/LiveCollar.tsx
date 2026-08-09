import { useState } from "react";
import { fetchDailyCollar, OnchainCollar } from "../onchain";

const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function LiveCollar({ programId }: { programId: string }) {
  const [rpc, setRpc] = useState("http://127.0.0.1:8899");
  const [addr, setAddr] = useState("");
  const [state, setState] = useState<OnchainCollar | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function read() {
    setErr(null);
    setLoading(true);
    try {
      setState(await fetchDailyCollar(rpc.trim(), addr.trim()));
    } catch (e: any) {
      setState(null);
      setErr(e.message ?? String(e));
    } finally {
      setLoading(false);
    }
  }

  const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

  return (
    <section className="panel live">
      <h2>Read a live collar from the chain</h2>
      <p className="hint">
        This reads the real <code>DailyCollar</code> account off any Solana cluster and decodes it in
        the browser — no wallet, read-only. Program <code>{short(programId)}</code>. Point it at a
        running cluster (deploy locally with <code>anchor deploy</code>, or devnet) and paste a collar
        address printed by <code>client/e2e.ts</code>.
      </p>
      <div className="live-inputs">
        <label>
          RPC URL
          <input value={rpc} onChange={(e) => setRpc(e.target.value)} spellCheck={false} />
        </label>
        <label>
          Collar address
          <input
            value={addr}
            onChange={(e) => setAddr(e.target.value)}
            placeholder="e.g. AAATYh1m…FdC7"
            spellCheck={false}
          />
        </label>
        <button className="btn" onClick={read} disabled={!addr || loading}>
          {loading ? "Reading…" : "Read on-chain"}
        </button>
      </div>

      {err && <div className="live-err">Couldn't read: {err}</div>}

      {state && (
        <div className="live-grid">
          <LiveStat label="Status" value={state.status} tone={state.status === "DEFAULTED" ? "orange" : "green"} />
          <LiveStat label="Day" value={`${Math.min(state.nextDay, state.endDay + 1)} / ${state.endDay + 1}`} />
          <LiveStat label="Band" value={`$${state.floor.toFixed(2)} – $${state.cap.toFixed(2)}`} />
          <LiveStat label="Daily GPU-hrs" value={state.dailyQty.toLocaleString()} />
          <LiveStat label="Cloud deposit left" value={usd(state.providerDeposit)} />
          <LiveStat label="Buyer deposit left" value={usd(state.buyerDeposit)} />
          <LiveStat label="Swept to cloud" value={usd(state.providerReceived)} tone="green" />
          <LiveStat label="Swept to buyer" value={usd(state.buyerReceived)} tone="orange" />
          <LiveStat label="Cloud" value={short(state.provider)} />
          <LiveStat label="Buyer" value={short(state.buyer)} />
        </div>
      )}
    </section>
  );
}

function LiveStat({ label, value, tone }: { label: string; value: string; tone?: "green" | "orange" }) {
  return (
    <div className="live-stat">
      <span className="ls-label">{label}</span>
      <strong className={tone}>{value}</strong>
    </div>
  );
}
