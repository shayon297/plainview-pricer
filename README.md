# Plainview — public pricer + demo dashboard

Two pages, one build:

- **`/` (public pricer)** — the page that gets circulated. Spec GPUs and a future window, get a capacity-call quote priced live off the Ornn OCPI H100 index (Bachelier fair value at realized vol, venue-basis adjusted, disclosed 25% spread), and express interest via a prefilled email carrying the exact quote. `#/methodology` documents every step of the model with live numbers. Source in `src/public/`.
- **`/app.html` (internal dashboard)** — the original day-by-day demo: collar settlement and the capacity-call lifecycle simulator. Built for live walkthroughs with a neocloud.

The contact email for the interest CTA lives in `src/public/shared.ts` (`CONTACT_EMAIL`).

## Run it

```bash
cd frontend
npm install
npm run dev        # opens http://localhost:5173 (pricer) — dashboard at /app.html
```

For a meeting where you don't want a dev server running, build static files and preview:

```bash
npm run build      # -> dist/
npm run preview    # serves the built app on http://localhost:4173
```

`dist/` is fully static — you can also drop it on Vercel/Netlify or open it behind any static host. On Vercel, `vercel.json` carries the `/ornn/*` rewrite so the public page pulls the live index in production (Ornn's API sends no CORS header). If the index is unreachable, the pricer falls back to the last bundled OCPI settle and labels it as such — it never shows a made-up number.

## What it shows

- **The deal** — fleet size, tenor, scenario, and the published zero-premium strike grid. The floor/cap pairs are solved live so each side's value is equal (no premium), off a declining forward curve at ~60% vol.
- **Live settlement** — the index path against the floor/cap band, with a settlement marker on every day money moves. The black line is the cloud's *effective* rate after the collar — it stays inside the band, which is the whole point.
- **Ledger** — every day's index, breach, capped sweep, direction, and both deposit balances.
- **Economics** — unhedged vs. hedged average rate, days paid on each side, and the net revenue effect.

## What's real vs. illustrative

- The **settlement arithmetic** (`min(breach, band) × GPUs × 24`, daily) is the exact math the on-chain program settles on. See `src/engine/protocol.ts`.
- The **pricing grid** is a real zero-premium solve (Bachelier put/call spreads over the tenor), not hardcoded numbers.
- The **index path** is an illustrative SDH100RT-shaped series (deterministic per scenario) pending the Silicon Data data license — there is no public GPU-rate feed to pull yet.
- The Solana program (`../programs/plainview`) is a compiling, tested Anchor program implementing the USDC escrow, the oracle, and collar settlement. The **daily variation-margin crank** the demo animates is the specified V1 extension (see `../COLLAR.md §11`).

Figures are for demonstration only and are not an offer of any financial instrument.
