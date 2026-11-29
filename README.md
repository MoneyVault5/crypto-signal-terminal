# Crypto Signal Terminal

Standalone mobile-first BTC trading analytics web app. Built for AI Team task TASK-0059.

**Live app:** https://moneyvault5.github.io/crypto-signal-terminal/
**Paper trading only.** No real orders, no accounts, no secrets, no login.

## What it does

- **Main screen (single view, TASK-0060)** — opens on one strike-aware screen, no tab hunting: a prominent **UP / DOWN / WAIT / EXIT candidate status** (heuristic, not a prediction), an editable **price-to-beat (strike) input** — user-entered only, never auto-filled, persisted in localStorage — the **live Coinbase price with signed distance to the strike**, an automatic **countdown to the next 5-minute wall-clock boundary** (labelled with its assumption, plus the honest proxy note: Coinbase spot is a proxy — Kalshi settles on BRTI, Polymarket on Chainlink; settlement alignment unverified), **two clean charts side by side (1m and 5m)** with candles, the white dotted last-price line, the blue dotted strike line, and market-derived S/R levels drawn as **solid lines — yellow for support, red for resistance** — labelled **S1–S3 / R1–R3 with exact prices** on dark chips (de-overlapped so they stay readable), with **line thickness by strength** (major 3px, significant 2px, minor 1px). Level roles are assigned from the **last closed candle's close**, so a level flips side only on a confirmed breakout — a broken resistance becomes support (yellow, S-label) and a broken support becomes resistance (red, R-label); a live wick poke changes nothing. Levels recompute automatically as candles close. And the **nearest support/resistance with conditional targets** ("Above strike → target: resistance $X · Below strike → target: support $Y"). Levels are market-derived and are never shifted because of the strike. Editing the strike instantly updates both chart strike lines, the distance, and the status — no reload. The status logic: **UP** when the 5m closed-candle engine returns LONG and live price is above the strike; **DOWN** when SHORT and price below the strike; **EXIT** when an open paper position's price crosses back through the strike or hits its invalidation/stop; **WAIT** otherwise (including no strike entered). Everything else lives behind a clearly secondary **Advanced** toggle.
- **Contract mode + entry popups (manual trading only — the app never trades)** — a **5-minute / 15-minute contract selector** (default 15m, persisted) drives the main countdown: 15m contracts expire on wall-clock :00/:15/:30/:45, 5m on :00/:05, labelled as wall-clock assumptions with the settlement-source caveat. A compact **15m context strip** shows the 15m trend (EMA 9/21 on closed candles) and the nearest major 15m support/resistance. An entry engine evaluates on closed candles only — 15m = direction, 5m = confirmation (`computeSignal`), 1m = entry timing — and fires stacked, dismissible **popups**: **ENTER UP NOW / ENTER DOWN NOW** (all three timeframes aligned, price on the winning side of the strike, feed fresh, at least 120s (15m) / 90s (5m) left in the window), **WAIT FOR CONFIRMATION** (partial alignment), **POTENTIAL REVERSAL** (preliminary-labelled warning), **TAKE PROFIT** (price touches TP1/TP2/TP3), **EXIT NOW** (confirmed: a closed 1m candle beyond invalidation or back across the strike), plus warnings for momentum weakening, approaching major opposing levels, and expiry within 60s. Entries are deduped per contract window and an active entry blocks the opposite direction until it resolves. ENTER popups show the entry price, price to beat, a **qualitative** confluence label (never a probability), time left, reasons, TP1/TP2/TP3, and the invalidation level. **TP targets** blend opposing S/R levels with ATR distances (0.75/1.5/2.5 × ATR × a momentum factor), pulled in as the window runs down — they are BTC price levels drawn on both charts while a signal is active, **not payout or profit estimates** (live contract prices are unavailable in-app, so no payout figures are shown anywhere). Every event is recorded in a **signal log** (localStorage, ~300 entries) including the expiration outcome — final BTC price vs strike, a price fact, not contract P&L — with a counts-only accuracy summary in Advanced → Journal. Optional sound (WebAudio beeps, distinct ENTER/EXIT patterns) is behind the existing Audible alerts toggle, default off.
- **Advanced view** — the original six tabs (Chart, Signals, Contracts, Liquidations, Backtest, Journal) with full detail, unchanged in behavior.
- **Live chart (Advanced)** — Coinbase BTC-USD spot, 1m / 5m / 15m green/red candlesticks on canvas, with EMA 9/21, S/R levels, volume, and signal markers. Historical bootstrap from Coinbase REST candles (max 300 per call), live aggregation from the WebSocket `matches` channel, reconnect with backfill, latency + stale-feed badges, countdowns to the 5m/15m candle close.
- **Rule-based signals (non-repainting)** — computed only on **closed candles**. A fresh break of structure (BOS/CHoCH) on the last closed candle is mandatory, plus trend (EMA 9/21) and at least 1–2 confluences from: RSI(14) + RSI divergence at pivots, session VWAP, ATR(14) stops/targets, volume vs 20-candle average, order-book imbalance (top 20 levels), aggressor volume delta (last 100 matches). Modes: Aggressive / Confirmation (recommended) / Reversal. Every signal carries entry, invalidation, 1R/2R targets, and a **heuristic strength score (0–100) — not a probability, not a win rate**. A no-trade state is shown when nothing qualifies.
- **Support/resistance ladders** — clustered swing pivots from 15m candles, classified minor / significant / major, with break-and-hold and rejection/bounce targets. Projected range/close is an ATR band labelled **MODEL ESTIMATE — NOT A PREDICTION**.
- **15m BTC Up/Down contracts** — Polymarket international via the public Gamma API (exact slug lookup `btc-updown-15m-<epoch>`, live prices, fee-aware break-even). Polymarket US via the public gateway with strict BTC-15m filtering (its 15m slug pattern is undocumented; if the market can't be found it says so). Kalshi KXBTC15M is **not fetchable from a browser** (no CORS headers — verified), so the panel explains that and offers manual strike/expiry inputs labelled **PROXY**. Settlement: Polymarket intl — Chainlink BTC-USD TWAP vs range-start price; Kalshi — CF Benchmarks BRTI.
- **Liquidations** — observed events only, streamed live from Binance USD-M (`btcusdt@forceOrder`) and Bybit (`allLiquidation.BTCUSDT`), with each venue's side semantics labelled. Estimated zones are ATR bands labelled **ESTIMATED — NOT OBSERVED DATA**. Binance publishes only a subset of liquidations and may geo-restrict US connections; if a feed can't connect, the panel says so.
- **Paper trading + signal journal** — log paper trades (live P&L vs Coinbase spot), journal auto-records signals; outcomes are marked by hand, never auto-graded. Persisted in localStorage on the device. JSON export.
- **Backtest** — chronological out-of-sample evaluation (last 70% of loaded candles), no lookahead (signals on closed candles, entry at next open = 1-candle latency), 0.10% fee + 0.05% slippage per side, $100 risk/trade. Reports trades, win rate, net P&L, total R, max drawdown, sample size. Binary-contract outcomes are an **illustrative model** (assumed 50¢ entry, $1 payout) — not real contract prices.
- **Audible alerts** — optional, off by default, deduplicated per signal.

## Honesty rules enforced in the app

- No fabricated live data. Every number is labelled with venue + timestamp. Unavailable feeds show explicit warnings, never plausible-looking fake values.
- No profitability or guaranteed returns claimed anywhere.
- Signal strength is a heuristic, never a calibrated probability.

## Data sources (all free, public, no keys)

| Feed | Access from a browser page |
|---|---|
| Coinbase Exchange WS + REST candles | Yes — CORS `*`, no auth for market data |
| Polymarket Gamma + CLOB (intl) | Yes — CORS `*`, no auth |
| Polymarket US gateway REST | Yes — CORS `*`, no auth (WS is auth-gated; polling used) |
| Kalshi public API | **No** — no CORS headers; needs a server-side relay |
| Binance USD-M liquidations WS | Yes (WS, no CORS); US geo-restriction caveat |
| Bybit liquidations WS | Yes (WS, no CORS) |
| Polymarket Chainlink reference WS (`ws-live-data.polymarket.com`) | Yes — DISPLAY ONLY (see feed separation below) |

## Feed separation (Coinbase vs Chainlink)

- **Coinbase spot is the technical-analysis feed.** Signals, candidate status, distance to the price to beat, targets, TP hits and expiration outcomes are computed from Coinbase prices only.
- **The Polymarket Chainlink reference is display-only.** It never feeds the engine. It appears under its own label with its source age, plus a separate "Chainlink distance to price to beat" line that is shown only while the reference is fresh (received age and source-timestamp age both ≤ 10s, socket open) — when stale, no Chainlink distance is shown.
- **Feed discrepancy warning:** if Coinbase and a fresh Chainlink reference sit on opposite sides of the price to beat, an amber warning appears near the status block and a `DISCREPANCY` event is logged (once per contract window). Entries are never suppressed over a discrepancy — warning only.
- **Expiration outcomes are projections, not results.** Each expiration record is stamped basis "Coinbase spot (proxy)" and settlement "UNVERIFIED — official settlement data unavailable", and the log/summary present them as projected (Coinbase, unverified) outcomes — never as Polymarket/Kalshi wins or losses. The app has no official settlement feed.

## Tests

`node test.js` — 56 unit tests: the original 13 for indicator math, pivot/S&R logic, signal engine (long/short/no-trade), and backtest mechanics (including a clean-uptrend control that must produce wins, and a flat-data control that must produce zero trades), 10 for the TASK-0060 strike-aware `candidateStatus` helper (UP/DOWN/WAIT/EXIT incl. exit-priority and wrong-side-of-strike cases), 7 for the `selectLevels` helper (nearest-first S1–S3/R1–R3 ranking capped at 3 per side, roles assigned from the last closed close, confirmed-breakout role flips both ways, strength→thickness mapping, duplicate-price merging), and 21 for the contract/popup engine (`contractWindow` 5m/15m boundary math, entry cutoffs, `trendDirection`, `computeTargets` up/down with level blending, momentum and time scaling, the `decideEntry` state machine — aligned → ENTER, partial → WAIT, stale feed / low time → SUPPRESSED, chop → NONE, 15m opposition blocked — `canFireEnter` dedupe/contradiction, TP touch resolution, closed-candle invalidation, expiration outcomes, and the log summary), and 5 for feed separation (`chainlinkFresh` gating, `chainlinkDistance` fresh-only, `feedDiscrepancy` agree/disagree/at-strike, stale-reference gating, and projected/UNVERIFIED expiry labelling). Pure functions are exposed as `window.CST` for testing.

## Deploy

Static site (index.html + styles.css + app.js). Served via GitHub Pages from the `main` branch. No build step, no backend, no secrets.

## Limitations

- Kalshi live prices need a server-side relay (Supabase Edge Function or similar) before they can appear; manual PROXY inputs are the interim path.
- Polymarket US 15m market discovery depends on the public search API, which is fuzzy; the app filters strictly and reports "not found" rather than showing a wrong market.
- Backtest history is limited to the ~300 candles the Coinbase REST API returns per timeframe (~3 days at 15m). Fee assumption (0.10%/side) is optimistic vs standard Coinbase retail taker fees (up to 0.60%).
- Liquidation feeds show observed events only; there is no public full liquidation map, so zones are estimates.
- Mobile layout is verified by responsive CSS + narrow-viewport code inspection, not a live device render in this build.
