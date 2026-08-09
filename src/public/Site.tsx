import { useEffect, useState } from "react";
import { rate } from "./shared";
import { bundledMarkets, fetchMarkets, SkuMarket } from "./market";
import { PricerPage } from "./PricerPage";
import { DocsPage } from "./DocsPage";

type Route = "pricer" | "docs";

function routeFromHash(): Route {
  return window.location.hash.replace(/^#\/?/, "").startsWith("methodology") ? "docs" : "pricer";
}

export function Site() {
  const [route, setRoute] = useState<Route>(routeFromHash());
  // Bundled snapshot first so the page renders instantly; live prints replace
  // it as soon as the fetch lands. Never a fabricated number either way.
  const [markets, setMarkets] = useState<Record<string, SkuMarket>>(bundledMarkets);

  useEffect(() => {
    const onHash = () => {
      setRoute(routeFromHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    let on = true;
    fetchMarkets().then((m) => on && setMarkets(m));
    return () => {
      on = false;
    };
  }, []);

  const liveCount = Object.values(markets).filter((m) => m.live).length;
  const h100 = markets["H100 SXM"];

  return (
    <div className="site">
      <header className="site-head">
        <a className="site-brand" href="#/">
          <span className="site-mark">◪</span> plainview
        </a>
        <nav className="site-nav">
          <a href="#/" className={route === "pricer" ? "on" : ""}>
            Pricer
          </a>
          <a href="#/methodology" className={route === "docs" ? "on" : ""}>
            Methodology
          </a>
        </nav>
        <div className={`site-index ${liveCount > 0 ? "live" : "stale"}`} title={h100.anchorLabel}>
          <span className="dot" />
          {liveCount > 0 ? `${liveCount} SKUs live · H100 ${rate(h100.anchor)}/hr` : `H100 ${rate(h100.anchor)}/hr (last settle)`}
        </div>
      </header>

      {route === "pricer" ? <PricerPage markets={markets} /> : <DocsPage markets={markets} />}

      <footer className="site-foot">
        <p>
          Quotes are indicative, produced by the model in <a href="#/methodology">Methodology</a> from live index data.
          Not an offer of a financial instrument. Firm quotes are struck bilaterally with a named provider, on that
          provider's own rate card.
        </p>
      </footer>
    </div>
  );
}
