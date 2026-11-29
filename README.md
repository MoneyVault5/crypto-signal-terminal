# Crypto Signal Terminal

Standalone mobile-first BTC trading analytics web app. Built for AI Team task TASK-0059.

**Live app:** https://moneyvault5.github.io/crypto-signal-terminal/
**Paper trading only.** No real orders, no accounts, no secrets, no login.

## What it does

- **Live chart** — Coinbase BTC-USD spot, 1m / 5m / 15m green/red candlesticks on canvas, with EMA 9/21, S/R levels, volume, and signal markers. Historical bootstrap from Coinbase REST candles (max 300 per call), live aggregation from the WebSocket `matches` channel, reconnect with backfill, latency + stale-feed badges, countdowns to the 5m/15m candle close.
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

## Tests

`node test.js` — 13 unit tests for the indicator math, pivot/S&R logic, signal engine (long/short/no-trade), and backtest mechanics (including a clean-uptrend control that must produce wins, and a flat-data control that must produce zero trades). Pure functions are exposed as `window.CST` for testing.

## Deploy

Static site (index.html + styles.css + app.js). Served via GitHub Pages from the `main` branch. No build step, no backend, no secrets.

## Limitations

- Kalshi live prices need a server-side relay (Supabase Edge Function or similar) before they can appear; manual PROXY inputs are the interim path.
- Polymarket US 15m market discovery depends on the public search API, which is fuzzy; the app filters strictly and reports "not found" rather than showing a wrong market.
- Backtest history is limited to the ~300 candles the Coinbase REST API returns per timeframe (~3 days at 15m). Fee assumption (0.10%/side) is optimistic vs standard Coinbase retail taker fees (up to 0.60%).
- Liquidation feeds show observed events only; there is no public full liquidation map, so zones are estimates.
- Mobile layout is verified by responsive CSS + narrow-viewport code inspection, not a live device render in this build.
