/* Crypto Signal Terminal — TASK-0059, main-view simplification TASK-0060
   Standalone mobile-first BTC analytics. Paper trading only. No real orders.
   All live data is labeled with venue + timestamp. Heuristic scores are NOT probabilities.
   Signals are computed ONLY on closed candles (non-repainting). */
'use strict';
(function () {
  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const fmt = (n, d = 2) => n == null || !isFinite(n) ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmt0 = (n) => n == null || !isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US');
  const nowMs = () => Date.now();
  const tfSeconds = { '1m': 60, '5m': 300, '15m': 900 };
  const bucketStart = (ts, tf) => Math.floor(ts / (tfSeconds[tf] * 1000)) * tfSeconds[tf] * 1000;

  // ---------- pure indicator math (no DOM, unit-testable) ----------
  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    const k = 2 / (period + 1);
    let prev = null;
    for (let i = 0; i < values.length; i++) {
      if (i < period - 1) continue;
      if (prev === null) {
        let s = 0; for (let j = i - period + 1; j <= i; j++) s += values[j];
        prev = s / period;
      } else prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }
  // Wilder's RSI
  function rsi(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    let avgG = gain / period, avgL = loss / period;
    out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
      avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }
  function atr(candles, period = 14) {
    const out = new Array(candles.length).fill(null);
    if (candles.length <= period) return out;
    const trs = [null];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    }
    let sum = 0;
    for (let i = 1; i <= period; i++) sum += trs[i];
    let prev = sum / period;
    out[period] = prev;
    for (let i = period + 1; i < candles.length; i++) prev = (prev * (period - 1) + trs[i]) / period, out[i] = prev;
    return out;
  }
  // Swing pivots: 3-bar left/right
  function findPivots(candles, left = 3, right = 3) {
    const highs = [], lows = [];
    for (let i = left; i < candles.length - right; i++) {
      let isH = true, isL = true;
      for (let j = i - left; j <= i + right; j++) {
        if (j === i) continue;
        if (candles[j].high > candles[i].high) isH = false;
        if (candles[j].low < candles[i].low) isL = false;
      }
      if (isH) highs.push({ idx: i, price: candles[i].high, time: candles[i].time });
      if (isL) lows.push({ idx: i, price: candles[i].low, time: candles[i].time });
    }
    return { highs, lows };
  }
  // Cluster pivot prices into S/R levels (tolerance = 0.15% of price)
  function clusterLevels(candles) {
    const { highs, lows } = findPivots(candles);
    const price = candles.length ? candles[candles.length - 1].close : 0;
    const tol = price * 0.0015;
    function cluster(points, kind) {
      const levels = [];
      for (const p of points) {
        let lvl = levels.find(l => Math.abs(l.price - p.price) <= tol);
        if (!lvl) { lvl = { price: p.price, touches: 0, kind, lastTime: p.time }; levels.push(lvl); }
        lvl.touches++;
        lvl.price = (lvl.price * (lvl.touches - 1) + p.price) / lvl.touches;
        lvl.lastTime = Math.max(lvl.lastTime, p.time);
      }
      return levels.map(l => ({
        ...l,
        strength: l.touches >= 5 ? 'major' : l.touches >= 3 ? 'significant' : 'minor'
      }));
    }
    const resist = cluster(highs, 'resistance').filter(l => l.price > price).sort((a, b) => a.price - b.price);
    const support = cluster(lows, 'support').filter(l => l.price < price).sort((a, b) => b.price - a.price);
    return { resist, support };
  }
  // RSI divergence at recent pivots (bullish: price lower low, RSI higher low; bearish mirrored)
  function detectDivergence(candles, rsiArr) {
    const { highs, lows } = findPivots(candles, 3, 3);
    const out = { bull: false, bear: false };
    if (lows.length >= 2) {
      const a = lows[lows.length - 2], b = lows[lows.length - 1];
      const ra = rsiArr[a.idx], rb = rsiArr[b.idx];
      if (ra != null && rb != null && b.price < a.price && rb > ra) out.bull = true;
    }
    if (highs.length >= 2) {
      const a = highs[highs.length - 2], b = highs[highs.length - 1];
      const ra = rsiArr[a.idx], rb = rsiArr[b.idx];
      if (ra != null && rb != null && b.price > a.price && rb < ra) out.bear = true;
    }
    return out;
  }
  // VWAP anchored at UTC midnight over given candles (uses typical price * volume)
  function vwap(candles) {
    const out = new Array(candles.length).fill(null);
    let pv = 0, v = 0, day = null;
    for (let i = 0; i < candles.length; i++) {
      const d = new Date(candles[i].time).getUTCDate();
      if (d !== day) { day = d; pv = 0; v = 0; }
      const tp = (candles[i].high + candles[i].low + candles[i].close) / 3;
      pv += tp * candles[i].volume; v += candles[i].volume;
      out[i] = v > 0 ? pv / v : candles[i].close;
    }
    return out;
  }

  // ---------- signal engine (closed candles only — non-repainting) ----------
  // candles: array of CLOSED candles. ctx: {bookImbalance, aggressorDelta, levels}
  // Returns null (no-trade) or a signal object. Never uses the live candle.
  function computeSignal(candles, mode, ctx) {
    const n = candles.length;
    if (n < 40) return null;
    const closes = candles.map(c => c.close);
    const e9 = ema(closes, 9), e21 = ema(closes, 21);
    const r = rsi(closes, 14), a = atr(candles, 14), vw = vwap(candles);
    const i = n - 1; // last CLOSED candle
    const c = candles[i], prev = candles[i - 1];
    if (e9[i] == null || e21[i] == null || r[i] == null || a[i] == null) return null;
    const volAvg = sma(candles.map(x => x.volume), 20)[i];
    const div = detectDivergence(candles.slice(0, n), r);
    const { highs, lows } = findPivots(candles);
    // BOS / CHoCH: close beyond the most recent swing high/low
    const lastSwingHigh = highs.length ? highs[highs.length - 1].price : null;
    const lastSwingLow = lows.length ? lows[lows.length - 1].price : null;
    const bosUp = lastSwingHigh != null && c.close > lastSwingHigh && prev.close <= lastSwingHigh;
    const bosDown = lastSwingLow != null && c.close < lastSwingLow && prev.close >= lastSwingLow;
    const uptrend = e9[i] > e21[i], downtrend = e9[i] < e21[i];
    const aboveVwap = c.close > vw[i], belowVwap = c.close < vw[i];
    const volOk = volAvg ? c.volume > volAvg * 0.9 : true;
    const imb = ctx.bookImbalance || 0;       // -1..1, + = bid heavy
    const delta = ctx.aggressorDelta || 0;    // -1..1, + = buyers aggressive
    const atrV = a[i];

    function build(dir, score, reasons, kind) {
      const entry = c.close;
      const stopDist = Math.max(atrV * 1.0, entry * 0.001);
      const inv = dir === 'long' ? entry - stopDist : entry + stopDist;
      return {
        id: 'SIG-' + c.time + '-' + dir,
        time: c.time, timeframe: ctx.timeframe || '15m', mode, kind,
        direction: dir, score: Math.round(Math.min(100, Math.max(0, score))),
        entry, invalidation: inv,
        target1: dir === 'long' ? entry + stopDist : entry - stopDist,
        target2: dir === 'long' ? entry + 2 * stopDist : entry - 2 * stopDist,
        atr: atrV, rsi: r[i], reasons,
        priceAtSignal: entry
      };
    }

    if (mode === 'reversal') {
      const lvls = ctx.levels || { resist: [], support: [] };
      const nearSup = lvls.support.find(l => Math.abs(c.low - l.price) / l.price < 0.004);
      const nearRes = lvls.resist.find(l => Math.abs(c.high - l.price) / l.price < 0.004);
      if (div.bull && nearSup && r[i] < 45) {
        return build('long', 55 + (45 - r[i]) * 0.5 + (nearSup.strength === 'major' ? 12 : nearSup.strength === 'significant' ? 7 : 3),
          ['Bullish RSI divergence at pivot', 'Rejection near ' + nearSup.strength + ' support $' + fmt0(nearSup.price), 'RSI ' + fmt(r[i], 1)], 'reversal');
      }
      if (div.bear && nearRes && r[i] > 55) {
        return build('short', 55 + (r[i] - 55) * 0.5 + (nearRes.strength === 'major' ? 12 : nearRes.strength === 'significant' ? 7 : 3),
          ['Bearish RSI divergence at pivot', 'Rejection near ' + nearRes.strength + ' resistance $' + fmt0(nearRes.price), 'RSI ' + fmt(r[i], 1)], 'reversal');
      }
      return null;
    }

    const need = mode === 'aggressive' ? 1 : 2;
    // LONG — a fresh break of structure on the last closed candle is mandatory;
    // VWAP/RSI/volume/book/delta are confluences, not substitutes for the break.
    if (uptrend && bosUp) {
      let conf = 0; const reasons = ['EMA 9 above EMA 21 (uptrend)'];
      if (bosUp) { conf++; reasons.push('Break of structure up (closed above swing high $' + fmt0(lastSwingHigh) + ')'); }
      if (aboveVwap) { conf++; reasons.push('Price above session VWAP'); }
      if (r[i] >= 50 && r[i] <= 72) { conf++; reasons.push('RSI ' + fmt(r[i], 1) + ' (healthy momentum)'); }
      if (volOk) { conf++; reasons.push('Volume at/above 20-candle average'); }
      if (imb > 0.1) { conf++; reasons.push('Order-book imbalance bid-heavy (' + (imb * 100).toFixed(0) + '%)'); }
      if (delta > 0.1) { conf++; reasons.push('Aggressor delta buyer-dominant (' + (delta * 100).toFixed(0) + '%)'); }
      if (conf >= need) {
        let score = 45 + conf * 7 + Math.min(10, Math.max(0, (r[i] - 50) * 0.5));
        if (r[i] > 80) score -= 10; // overbought: reduce score, don't hard-block strong trends
        return build('long', score, reasons, mode);
      }
    }
    // SHORT — same structure, mirrored.
    if (downtrend && bosDown) {
      let conf = 0; const reasons = ['EMA 9 below EMA 21 (downtrend)'];
      if (bosDown) { conf++; reasons.push('Break of structure down (closed below swing low $' + fmt0(lastSwingLow) + ')'); }
      if (belowVwap) { conf++; reasons.push('Price below session VWAP'); }
      if (r[i] <= 50 && r[i] >= 28) { conf++; reasons.push('RSI ' + fmt(r[i], 1) + ' (healthy momentum)'); }
      if (volOk) { conf++; reasons.push('Volume at/above 20-candle average'); }
      if (imb < -0.1) { conf++; reasons.push('Order-book imbalance ask-heavy (' + (imb * 100).toFixed(0) + '%)'); }
      if (delta < -0.1) { conf++; reasons.push('Aggressor delta seller-dominant (' + (delta * 100).toFixed(0) + '%)'); }
      if (conf >= need) {
        let score = 45 + conf * 7 + Math.min(10, Math.max(0, (50 - r[i]) * 0.5));
        if (r[i] < 20) score -= 10; // oversold: reduce score, don't hard-block strong trends
        return build('short', score, reasons, mode);
      }
    }
    return null;
  }

  // ---------- backtest (no lookahead: signals on closed candles, entry at next open) ----------
  // Returns metrics over the OUT-OF-SAMPLE tail (last 70% of candles).
  function backtest(candles, mode, opts) {
    const fee = 0.001, slip = 0.0005; // per side
    const oosStart = Math.floor(candles.length * 0.3);
    const trades = [];
    let equity = 0, peak = 0, maxDD = 0;
    const RISK = 100; // $100 risk per trade
    for (let i = Math.max(40, oosStart); i < candles.length - 1; i++) {
      const window = candles.slice(0, i + 1); // closed candles only, up to i
      const sig = computeSignal(window, mode, { timeframe: opts.timeframe || '15m', bookImbalance: 0, aggressorDelta: 0, levels: clusterLevels(window) });
      if (!sig) continue;
      const entryCandle = candles[i + 1]; // latency: enter at NEXT candle open
      const entry = entryCandle.open;
      const stopDist = Math.abs(sig.entry - sig.invalidation);
      const riskPerUnit = stopDist / entry; // fractional
      const size = RISK / riskPerUnit; // notional
      let exit = null, reason = 'open';
      const dir = sig.direction === 'long' ? 1 : -1;
      for (let j = i + 1; j < candles.length; j++) {
        const cj = candles[j];
        const t2 = dir === 1 ? entry + 2 * stopDist : entry - 2 * stopDist;
        const inv = dir === 1 ? entry - stopDist : entry + stopDist;
        if (dir === 1) {
          if (cj.low <= inv) { exit = inv; reason = 'stop (invalidation)'; break; }
          if (cj.high >= t2) { exit = t2; reason = 'target 2R'; break; }
        } else {
          if (cj.high >= inv) { exit = inv; reason = 'stop (invalidation)'; break; }
          if (cj.low <= t2) { exit = t2; reason = 'target 2R'; break; }
        }
        if (j === candles.length - 1) { exit = cj.close; reason = 'end of data'; }
      }
      if (exit == null) continue;
      const gross = dir * (exit - entry) / entry * size;
      const costs = size * (fee + slip) * 2;
      const pnl = gross - costs;
      trades.push({ time: candles[i].time, dir: sig.direction, entry, exit, pnl, r: pnl / RISK, reason });
      equity += pnl;
      peak = Math.max(peak, equity);
      maxDD = Math.min(maxDD, equity - peak);
    }
    const wins = trades.filter(t => t.pnl > 0).length;
    const totalR = trades.reduce((s, t) => s + t.r, 0);
    // Binary model: same signals, 15m expiry vs strike = entry; assumed 50c entry, $1 payout.
    const binary = trades.map(t => {
      const expiryCandle = candles.find(c => c.time >= t.time + 15 * 60 * 1000) || candles[candles.length - 1];
      const won = (t.dir === 'long' && expiryCandle.close > t.entry) || (t.dir === 'short' && expiryCandle.close < t.entry);
      return { won, pnl: won ? 0.50 : -0.50 }; // 50c entry, $1 payout -> +50c win / -50c loss
    });
    const binWins = binary.filter(b => b.won).length;
    return {
      trades: trades.length,
      wins,
      winRate: trades.length ? wins / trades.length : null,
      netPnl: equity,
      totalR,
      maxDrawdown: maxDD,
      sample: candles.length - oosStart,
      oosStart,
      tradeList: trades.slice(0, 50),
      binary: { trades: binary.length, wins: binWins, winRate: binary.length ? binWins / binary.length : null, netPnl: binary.reduce((s, b) => s + b.pnl, 0) }
    };
  }

  // ---------- strike-aware candidate status (pure, heuristic — TASK-0060) ----------
  // The directional call comes ONLY from computeSignal on closed 5m candles
  // (non-repainting). The LIVE price is used only for strike distance and for
  // exit checks on an open paper position. Returns {status, reason} with
  // status one of 'UP' | 'DOWN' | 'WAIT' | 'EXIT'. This is a heuristic
  // candidate label, not a prediction.
  // input: { strike, lastPrice, signal, openPosition:{side, stop} | null }
  function candidateStatus(input) {
    const strike = input.strike != null ? input.strike : null;
    const price = input.lastPrice != null ? input.lastPrice : null;
    const sig = input.signal || null;
    const pos = input.openPosition || null;
    // EXIT first: an open paper position whose thesis is broken.
    if (pos && price != null) {
      const stop = pos.stop != null ? pos.stop : null;
      if (pos.side === 'long') {
        if (strike != null && price < strike) return { status: 'EXIT', reason: 'Open long paper position and live price is back below your strike ($' + fmt0(strike) + ').' };
        if (stop != null && price <= stop) return { status: 'EXIT', reason: 'Open long paper position and live price hit its invalidation / stop ($' + fmt0(stop) + ').' };
      } else if (pos.side === 'short') {
        if (strike != null && price > strike) return { status: 'EXIT', reason: 'Open short paper position and live price is back above your strike ($' + fmt0(strike) + ').' };
        if (stop != null && price >= stop) return { status: 'EXIT', reason: 'Open short paper position and live price hit its invalidation / stop ($' + fmt0(stop) + ').' };
      }
    }
    if (strike == null) return { status: 'WAIT', reason: 'No price to beat entered — enter the strike to activate the strike-aware candidate.' };
    if (price == null) return { status: 'WAIT', reason: 'Waiting for the live Coinbase price.' };
    if (!sig) return { status: 'WAIT', reason: 'No 5m closed-candle signal right now (no-trade state). Waiting is a valid outcome.' };
    if (sig.direction === 'long' && price > strike) return { status: 'UP', reason: '5m closed-candle LONG signal and live price is above your strike.' };
    if (sig.direction === 'short' && price < strike) return { status: 'DOWN', reason: '5m closed-candle SHORT signal and live price is below your strike.' };
    if (sig.direction === 'long') return { status: 'WAIT', reason: '5m LONG signal, but live price is at or below your strike — the Up side is not currently winning.' };
    return { status: 'WAIT', reason: '5m SHORT signal, but live price is at or above your strike — the Down side is not currently winning.' };
  }

  // Expose pure functions for Node-based unit tests
  if (typeof window !== 'undefined') window.CST = { sma, ema, rsi, atr, findPivots, clusterLevels, detectDivergence, vwap, computeSignal, backtest, bucketStart, tfSeconds, candidateStatus };
  if (typeof module !== 'undefined') module.exports = { sma, ema, rsi, atr, findPivots, clusterLevels, detectDivergence, vwap, computeSignal, backtest, bucketStart, tfSeconds, candidateStatus };

  // ---------- state ----------
  const state = {
    tf: '15m',
    candles: { '1m': [], '5m': [], '15m': [] },
    bootstrapped: false,
    lastPrice: null, prevClose24: null,
    high24: null, low24: null, vol24: null,
    bids: new Map(), asks: new Map(),
    bookImbalance: 0,
    aggressorBuy: 0, aggressorSell: 0, aggressorDelta: 0,
    lastTickAt: 0, lastMsgAt: 0,
    cbConnected: false, cbReconnects: 0,
    mode: 'confirmation', sigTf: '15m',
    strike: null, _sigCache: null,
    signals: [], journal: [], paper: [],
    liq: [], liqBin: 0, liqByb: 0,
    polyIntl: null, polyUS: null,
    alerted: new Set(), audioOn: false,
    lastSignalCandleTime: {}
  };

  // ---------- storage ----------
  function loadStore() {
    try {
      state.journal = JSON.parse(localStorage.getItem('cst_journal') || '[]');
      state.paper = JSON.parse(localStorage.getItem('cst_paper') || '[]');
      state.alerted = new Set(JSON.parse(localStorage.getItem('cst_alerted') || '[]'));
      const sk = parseFloat(localStorage.getItem('cst_strike'));
      state.strike = (isFinite(sk) && sk > 0) ? sk : null;
    } catch (e) { /* fresh start */ }
  }
  function saveStore() {
    try {
      localStorage.setItem('cst_journal', JSON.stringify(state.journal.slice(-300)));
      localStorage.setItem('cst_paper', JSON.stringify(state.paper.slice(-200)));
      localStorage.setItem('cst_alerted', JSON.stringify([...state.alerted].slice(-200)));
      localStorage.setItem('cst_strike', state.strike ? String(state.strike) : '');
    } catch (e) { /* storage unavailable — journal stays in-memory */ }
  }

  // ---------- audio alerts (optional, user toggled) ----------
  let audioCtx = null;
  function beep(freq = 880, dur = 0.15) {
    if (!state.audioOn) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = freq; o.type = 'sine';
      g.gain.setValueAtTime(0.12, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + dur);
    } catch (e) { /* audio unavailable */ }
  }

  // ---------- Coinbase REST bootstrap ----------
  async function bootstrapCandles() {
    const overlays = ['chartOverlay', 'chartOverlay1m', 'chartOverlay5m'].map(id => $(id)).filter(Boolean);
    for (const o of overlays) { o.textContent = 'Loading candles from Coinbase…'; o.classList.remove('hidden'); }
    const now = nowMs();
    for (const tf of ['1m', '5m', '15m']) {
      const gran = tfSeconds[tf];
      const end = new Date(Math.floor(now / 1000) * 1000).toISOString();
      const start = new Date(now - 300 * gran * 1000).toISOString();
      try {
        const res = await fetch(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=${gran}&start=${start}&end=${end}`);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const rows = await res.json(); // [time, low, high, open, close, volume]
        state.candles[tf] = rows.map(r => ({ time: r[0] * 1000, low: r[1], high: r[2], open: r[3], close: r[4], volume: r[5] }))
          .sort((a, b) => a.time - b.time);
      } catch (e) {
        console.warn('Candle bootstrap failed for ' + tf, e);
        state.candles[tf] = state.candles[tf] || [];
      }
    }
    state.bootstrapped = state.candles['15m'].length > 50;
    for (const o of overlays) o.classList.add('hidden');
    renderAll();
  }

  // ---------- candle aggregation from live matches ----------
  function applyTrade(price, size, side, ts) {
    state.lastPrice = price;
    state.lastTickAt = ts;
    if (side === 'buy') state.aggressorBuy += size; else state.aggressorSell += size;
    const total = state.aggressorBuy + state.aggressorSell;
    if (total > 0) state.aggressorDelta = (state.aggressorBuy - state.aggressorSell) / total;
    // decay: keep only a rolling window by shrinking totals periodically
    if (total > 500) { state.aggressorBuy *= 0.5; state.aggressorSell *= 0.5; }
    for (const tf of ['1m', '5m', '15m']) {
      const arr = state.candles[tf];
      if (!arr.length) continue;
      const b = bucketStart(ts, tf);
      let cur = arr[arr.length - 1];
      if (cur.time < b) {
        // close previous candle (it becomes final) and start a new live one
        arr.push({ time: b, open: price, high: price, low: price, close: price, volume: size });
        if (arr.length > 400) arr.splice(0, arr.length - 400);
        onCandleClosed(tf, arr[arr.length - 2]);
      } else if (cur.time === b) {
        cur.high = Math.max(cur.high, price);
        cur.low = Math.min(cur.low, price);
        cur.close = price;
        cur.volume += size;
      }
    }
  }
  function onCandleClosed(tf, closed) {
    if (!closed) return;
    if (tf === state.sigTf) evaluateSignals(tf);
    if (tf === state.tf) renderAll();
  }

  // ---------- Coinbase WebSocket ----------
  let cbWs = null, cbRetryMs = 1000, cbPingTimer = null;
  function connectCoinbase() {
    try { if (cbWs) cbWs.close(); } catch (e) {}
    const ws = new WebSocket('wss://ws-feed.exchange.coinbase.com');
    cbWs = ws;
    ws.onopen = () => {
      state.cbConnected = true; cbRetryMs = 1000;
      $('cbState').textContent = 'live';
      $('cbDot').className = 'dot dot-conn';
      ws.send(JSON.stringify({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['ticker', 'matches', 'level2_batch'] }));
      // refresh bootstrap after a reconnect (backfill any gap)
      if (state.bootstrapped) bootstrapCandles();
    };
    ws.onmessage = (ev) => {
      state.lastMsgAt = nowMs();
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === 'ticker' && m.product_id === 'BTC-USD') {
        state.lastPrice = parseFloat(m.price);
        state.lastTickAt = nowMs();
        state.high24 = parseFloat(m.high_24h); state.low24 = parseFloat(m.low_24h);
        state.vol24 = parseFloat(m.volume_24h);
        updatePriceStrip(m);
      } else if (m.type === 'match' && m.product_id === 'BTC-USD') {
        applyTrade(parseFloat(m.price), parseFloat(m.size), m.side, new Date(m.time).getTime());
        scheduleLiveRender();
      } else if (m.type === 'snapshot' && m.product_id === 'BTC-USD') {
        state.bids = new Map(m.bids.map(b => [parseFloat(b[0]), parseFloat(b[1])]));
        state.asks = new Map(m.asks.map(a => [parseFloat(a[0]), parseFloat(a[1])]));
        updateBook();
      } else if (m.type === 'l2update' && m.product_id === 'BTC-USD') {
        for (const ch of m.changes) {
          const [side, price, size] = [ch[0], parseFloat(ch[1]), parseFloat(ch[2])];
          const map = side === 'buy' ? state.bids : state.asks;
          if (size === 0) map.delete(price); else map.set(price, size);
        }
        updateBook();
      }
    };
    ws.onclose = () => {
      state.cbConnected = false; state.cbReconnects++;
      $('cbState').textContent = 'reconnecting…';
      $('cbDot').className = 'dot dot-disc';
      setTimeout(connectCoinbase, cbRetryMs);
      cbRetryMs = Math.min(cbRetryMs * 2, 30000);
    };
    ws.onerror = () => { try { ws.close(); } catch (e) {} };
  }

  // ---------- latency / stale-feed watchdog ----------
  setInterval(() => {
    const gap = nowMs() - state.lastMsgAt;
    const stale = state.cbConnected && gap > 15000;
    $('staleBadge').classList.toggle('hidden', !stale);
    if (state.cbConnected) $('latency').textContent = 'last msg ' + (gap < 1000 ? '<1s' : Math.round(gap / 1000) + 's') + ' ago';
    else $('latency').textContent = 'latency —';
    // countdowns to 5m / 15m candle close (epoch-aligned = wall-clock boundaries)
    const now = nowMs();
    $('cd5m').textContent = countdown(now, 300000);
    $('cd15m').textContent = countdown(now, 900000);
    $('cdMain').textContent = countdown(now, 300000);
    // main-view status refresh (distance/status use the live price)
    renderMainStatus();
    // paper-trade live P&L refresh
    renderPaper();
  }, 1000);
  function countdown(now, periodMs) {
    const remain = periodMs - (now % periodMs);
    const m = Math.floor(remain / 60000), s = Math.floor((remain % 60000) / 1000);
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  // ---------- price strip / order book ----------
  function updatePriceStrip(m) {
    $('lastPrice').textContent = '$' + fmt(parseFloat(m.price));
    const bestBid = parseFloat(m.best_bid), bestAsk = parseFloat(m.best_ask);
    if (bestBid && bestAsk) $('spread').textContent = '$' + fmt(bestAsk - bestBid);
    if (state.high24) $('high24').textContent = '$' + fmt0(state.high24);
    if (state.low24) $('low24').textContent = '$' + fmt0(state.low24);
    if (state.vol24) $('vol24').textContent = fmt0(state.vol24) + ' BTC';
    const el = $('priceChg');
    if (m.open_24h) {
      const chg = (parseFloat(m.price) - parseFloat(m.open_24h)) / parseFloat(m.open_24h) * 100;
      el.textContent = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '% (24h)';
      el.className = 'chg ' + (chg >= 0 ? 'up' : 'down');
    }
    scheduleLiveRender();
  }
  function updateBook() {
    const bids = [...state.bids.entries()].sort((a, b) => b[0] - a[0]).slice(0, 10);
    const asks = [...state.asks.entries()].sort((a, b) => a[0] - b[0]).slice(0, 10);
    $('obBids').innerHTML = bids.map(([p, s]) => `<li><span class="p">$${fmt(p)}</span><span>${fmt(s, 4)} BTC</span></li>`).join('') || '<li>No data yet</li>';
    $('obAsks').innerHTML = asks.map(([p, s]) => `<li><span class="p">$${fmt(p)}</span><span>${fmt(s, 4)} BTC</span></li>`).join('') || '<li>No data yet</li>';
    const b20 = [...state.bids.entries()].sort((a, b) => b[0] - a[0]).slice(0, 20).reduce((s, [, v]) => s + v, 0);
    const a20 = [...state.asks.entries()].sort((a, b) => a[0] - b[0]).slice(0, 20).reduce((s, [, v]) => s + v, 0);
    if (b20 + a20 > 0) {
      state.bookImbalance = (b20 - a20) / (b20 + a20);
      const el = $('bookImb');
      el.textContent = (state.bookImbalance >= 0 ? '+' : '') + (state.bookImbalance * 100).toFixed(0) + '% ' + (state.bookImbalance >= 0 ? 'bid-heavy' : 'ask-heavy');
      el.style.color = state.bookImbalance >= 0 ? 'var(--green2)' : 'var(--red2)';
    }
  }

  // ---------- chart rendering ----------
  // Parameterized canvas renderer. The advanced chart uses every feature
  // (EMA, volume, signal markers); the two main-screen charts stay clean:
  // candles + S/R lines + strike line + last-price line only.
  function drawChart(canvas, tf, opts) {
    const o = Object.assign({ height: 340, ema: true, volume: true, markers: true, srCount: 3, strikeLine: true }, opts || {});
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = o.height;
    if (canvas.width !== w * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const candles = state.candles[tf];
    if (!candles || candles.length < 10) {
      ctx.fillStyle = '#8b93a5'; ctx.font = '13px sans-serif';
      ctx.fillText('Waiting for candle data…', 16, 40);
      return;
    }
    const N = Math.min(candles.length, Number(canvas.dataset.bars) || 90);
    const data = candles.slice(-N);
    let lo = Infinity, hi = -Infinity;
    for (const c of data) { lo = Math.min(lo, c.low); hi = Math.max(hi, c.high); }
    if (o.strikeLine && state.strike && !canvas.dataset.bars) { lo = Math.min(lo, state.strike); hi = Math.max(hi, state.strike); }
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const plotH = o.volume ? h - 46 : h - 30, volH = 30;
    const x = (i) => (i + 0.5) * (w / N);
    const y = (p) => 8 + (hi - p) / (hi - lo) * plotH;
    const bw = Math.max(2, w / N * 0.62);
    const closes = candles.map(c => c.close);
    const e9 = ema(closes, 9), e21 = ema(closes, 21);
    const baseIdx = candles.length - data.length;
    // S/R lines
    const lvls = clusterLevels(candles);
    ctx.setLineDash([4, 4]);
    for (const l of [...lvls.resist.slice(0, o.srCount), ...lvls.support.slice(0, o.srCount)]) {
      if (l.price < lo || l.price > hi) continue;
      ctx.strokeStyle = l.strength === 'major' ? '#ffb300' : l.strength === 'significant' ? '#b07d2b' : '#5a4a1f';
      ctx.beginPath(); ctx.moveTo(0, y(l.price)); ctx.lineTo(w, y(l.price)); ctx.stroke();
      ctx.fillStyle = '#ffb300'; ctx.font = '10px sans-serif';
      ctx.fillText('$' + fmt0(l.price) + ' ' + l.strength, 4, y(l.price) - 3);
    }
    ctx.setLineDash([]);
    // strike line (the user-entered price to beat — drawn as entered, never derived or shifted)
    if (o.strikeLine && state.strike && state.strike >= lo && state.strike <= hi) {
      ctx.strokeStyle = '#42a5f5'; ctx.setLineDash([6, 3]);
      ctx.beginPath(); ctx.moveTo(0, y(state.strike)); ctx.lineTo(w, y(state.strike)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#42a5f5'; ctx.font = 'bold 10px sans-serif';
      ctx.fillText('STRIKE $' + fmt0(state.strike), 4, y(state.strike) - 3);
    }
    // candles + volume
    let maxV = 0; for (const c of data) maxV = Math.max(maxV, c.volume);
    for (let i = 0; i < data.length; i++) {
      const c = data[i], up = c.close >= c.open;
      const col = up ? '#00c853' : '#ff5252';
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(x(i), y(c.high)); ctx.lineTo(x(i), y(c.low)); ctx.stroke();
      const top = y(Math.max(c.open, c.close)), bot = y(Math.min(c.open, c.close));
      ctx.fillRect(x(i) - bw / 2, top, bw, Math.max(1, bot - top));
      if (o.volume) {
        ctx.globalAlpha = 0.35;
        const vh = maxV ? c.volume / maxV * volH : 0;
        ctx.fillRect(x(i) - bw / 2, h - 8 - vh, bw, vh);
        ctx.globalAlpha = 1;
      }
    }
    // EMA overlays
    function drawEma(arr, color) {
      ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.beginPath();
      let started = false;
      for (let i = 0; i < data.length; i++) {
        const v = arr[baseIdx + i];
        if (v == null) continue;
        if (!started) { ctx.moveTo(x(i), y(v)); started = true; } else ctx.lineTo(x(i), y(v));
      }
      ctx.stroke(); ctx.lineWidth = 1;
    }
    if (o.ema) { drawEma(e9, '#42a5f5'); drawEma(e21, '#ab47bc'); }
    // signal markers (closed candles only; advanced chart only)
    for (const s of o.markers ? state.signals.filter(s => s.timeframe === tf) : []) {
      const idx = data.findIndex(c => c.time === s.time);
      if (idx < 0) continue;
      const c = data[idx];
      ctx.fillStyle = s.direction === 'long' ? '#00c853' : '#ff5252';
      ctx.font = 'bold 13px sans-serif';
      ctx.fillText(s.direction === 'long' ? '▲' : '▼', x(idx) - 6, s.direction === 'long' ? y(c.low) + 16 : y(c.high) - 8);
    }
    // last price line
    if (state.lastPrice) {
      ctx.strokeStyle = '#e6e9ef'; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(0, y(state.lastPrice)); ctx.lineTo(w, y(state.lastPrice)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#e6e9ef'; ctx.font = '11px sans-serif';
      ctx.fillText('$' + fmt(state.lastPrice), w - 82, y(state.lastPrice) - 4);
    }
    // time labels
    ctx.fillStyle = '#8b93a5'; ctx.font = '10px sans-serif';
    for (let i = 0; i < data.length; i += Math.ceil(N / 5)) {
      const d = new Date(data[i].time);
      ctx.fillText(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), x(i) - 14, h - 12);
    }
  }
  function renderChart() { drawChart($('chart'), state.tf, { height: 340, ema: true, volume: true, markers: true }); }
  let liveFrame = 0;
  function scheduleLiveRender() {
    if (liveFrame) return;
    liveFrame = requestAnimationFrame(() => {
      liveFrame = 0;
      renderMain();
      if (!$('advancedWrap').classList.contains('hidden')) renderChart();
    });
  }
  function initChartZoom() {
    for (const id of ['chart1m','chart5m']) {
      const canvas = $(id);
      const controls = document.createElement('div');
      controls.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px';
      const label = document.createElement('span');
      label.textContent = '90 candles';
      const change = (factor) => {
        const n = Math.max(10, Math.min(300, Math.round((Number(canvas.dataset.bars)||90)*factor)));
        canvas.dataset.bars = String(n);
        label.textContent = n + ' candles';
        renderMainCharts();
      };
      for (const [name, fn] of [['Zoom +',()=>change(.7)],['Zoom −',()=>change(1.4)],['Reset',()=>{delete canvas.dataset.bars;label.textContent='90 candles';renderMainCharts();}]]) {
        const b = document.createElement('button'); b.type='button'; b.className='btn small'; b.textContent=name; b.addEventListener('click',fn); controls.appendChild(b);
      }
      controls.appendChild(label); canvas.before(controls);
      canvas.addEventListener('wheel', e=>{e.preventDefault();change(e.deltaY<0?.85:1.18);},{passive:false});
    }
  }
  function renderMainCharts() {
    const clean = { height: 240, ema: false, volume: false, markers: false };
    drawChart($('chart1m'), '1m', clean);
    drawChart($('chart5m'), '5m', clean);
  }

  // Latest closed-candle signal for a timeframe, cached per closed candle +
  // mode so per-tick renders stay cheap. Same inputs as evaluateSignals;
  // never journals or alerts — display only.
  function currentSignal(tf) {
    const closed = state.candles[tf].slice(0, -1); // exclude the live candle
    if (closed.length < 40) return null;
    const key = tf + '|' + state.mode + '|' + closed[closed.length - 1].time;
    if (state._sigCache && state._sigCache.key === key) return state._sigCache.sig;
    const sig = computeSignal(closed, state.mode, {
      timeframe: tf, bookImbalance: state.bookImbalance,
      aggressorDelta: state.aggressorDelta, levels: clusterLevels(closed)
    });
    state._sigCache = { key, sig };
    return sig;
  }

  // ---------- main view (TASK-0060) ----------
  function renderMain() {
    renderMainCharts();
    renderMainStatus();
  }
  function renderMainStatus() {
    const price = state.lastPrice, strike = state.strike;
    $('distPrice').textContent = price != null ? '$' + fmt(price) : '—';
    const dEl = $('distValue');
    if (strike == null) {
      dEl.textContent = 'Enter the price to beat to see distance';
      dEl.className = 'dist-val';
    } else if (price == null) {
      dEl.textContent = '—';
      dEl.className = 'dist-val';
    } else {
      const d = price - strike, pct = d / strike * 100;
      dEl.textContent = (d >= 0 ? '+' : '-') + '$' + fmt(Math.abs(d)) + ' (' + (d >= 0 ? '+' : '-') + Math.abs(pct).toFixed(3) + '%)';
      dEl.className = 'dist-val ' + (d > 0 ? 'pos' : d < 0 ? 'neg' : '');
    }
    // candidate status: 5m closed-candle engine + strike + open paper position
    const sig5 = currentSignal('5m');
    const openPos = state.paper.find(p => p.status === 'open') || null;
    const res = candidateStatus({ strike, lastPrice: price, signal: sig5, openPosition: openPos ? { side: openPos.side, stop: openPos.stop } : null });
    const stEl = $('candStatus');
    stEl.textContent = res.status;
    stEl.className = 'cand-status ' + res.status.toLowerCase();
    $('candReason').textContent = res.reason;
    $('candDetail').textContent = sig5
      ? '5m engine: ' + sig5.direction.toUpperCase() + ' candidate · heuristic strength ' + sig5.score + '/100 (not a probability) · entry $' + fmt(sig5.entry) + ' · invalidation $' + fmt(sig5.invalidation) + ' · mode ' + state.mode + ' · closed candle ' + new Date(sig5.time).toLocaleTimeString()
      : '5m engine: no signal on the last closed candle · mode ' + state.mode + ' · closed candles only (non-repainting)';
    // nearest S/R + conditional targets — 5m clusterLevels output, market-derived only
    const candles5 = state.candles['5m'];
    if (candles5 && candles5.length >= 10) {
      const lv = clusterLevels(candles5);
      const R = lv.resist[0] || null, S = lv.support[0] || null;
      const lvlTxt = (l, kind) => l
        ? kind + ' <b>$' + fmt0(l.price) + '</b> <span class="badge ' + (l.strength === 'major' ? 'major' : l.strength === 'significant' ? 'sig' : 'minor') + '">' + l.strength.toUpperCase() + '</span> · ' + l.touches + ' touches'
        : kind + ' <b>—</b>';
      $('srNear').innerHTML = lvlTxt(R, 'Resistance') + ' &nbsp;·&nbsp; ' + lvlTxt(S, 'Support');
      $('targetLine').textContent = strike != null
        ? 'Above strike → target: resistance ' + (R ? '$' + fmt0(R.price) : '—') + ' · Below strike → target: support ' + (S ? '$' + fmt0(S.price) : '—')
        : 'Conditional targets: above the strike → resistance ' + (R ? '$' + fmt0(R.price) : '—') + ' · below the strike → support ' + (S ? '$' + fmt0(S.price) : '—') + ' (enter a strike to activate)';
    } else {
      $('srNear').textContent = 'Waiting for 5m candles…';
      $('targetLine').textContent = '';
    }
  }

  // ---------- indicators strip / S&R / projection ----------
  function renderIndicators() {
    const candles = state.candles[state.tf];
    const el = $('indicatorStrip');
    if (!candles || candles.length < 40) { el.innerHTML = '<span class="lbl">Waiting for enough candles…</span>'; return; }
    const closes = candles.map(c => c.close);
    const r = rsi(closes, 14), a = atr(candles, 14), vw = vwap(candles);
    const i = candles.length - 1; // live candle — indicators shown for context only, signals never use it
    const e9 = ema(closes, 9), e21 = ema(closes, 21);
    const volAvg = sma(candles.map(c => c.volume), 20)[i];
    const trend = e9[i] > e21[i] ? 'Uptrend' : e9[i] < e21[i] ? 'Downtrend' : 'Flat';
    el.innerHTML = `
      <div><span class="lbl">Trend (EMA 9/21)</span><b>${trend}</b></div>
      <div><span class="lbl">RSI(14) · live candle</span><b>${r[i] != null ? fmt(r[i], 1) : '—'}</b></div>
      <div><span class="lbl">ATR(14)</span><b>$${a[i] != null ? fmt(a[i]) : '—'}</b></div>
      <div><span class="lbl">VWAP (session)</span><b>$${vw[i] != null ? fmt0(vw[i]) : '—'}</b></div>
      <div><span class="lbl">Volume vs 20-avg</span><b>${volAvg ? (candles[i].volume / volAvg * 100).toFixed(0) + '%' : '—'}</b></div>
      <div><span class="lbl">Aggressor delta (last 100 trades)</span><b>${(state.aggressorDelta * 100).toFixed(0)}% ${state.aggressorDelta >= 0 ? 'buy' : 'sell'}</b></div>`;
    // S/R ladders
    const lvls = clusterLevels(candles);
    const renderLvl = (l) => `<li>$${fmt0(l.price)} <span class="badge ${l.strength === 'major' ? 'major' : l.strength === 'significant' ? 'sig' : 'minor'}">${l.strength.toUpperCase()}</span> · ${l.touches} touches
      <br><span class="fine">${l.kind === 'resistance' ? 'Break-and-hold target $' + fmt0(l.price * 1.002) + ' · rejection/bounce target $' + fmt0(l.price * 0.998) : 'Break-and-hold target $' + fmt0(l.price * 0.998) + ' · rejection/bounce target $' + fmt0(l.price * 1.002)}</span></li>`;
    $('srResist').innerHTML = lvls.resist.slice(0, 4).map(renderLvl).join('') || '<li class="fine">No resistance levels above price in the current window.</li>';
    $('srSupport').innerHTML = lvls.support.slice(0, 4).map(renderLvl).join('') || '<li class="fine">No support levels below price in the current window.</li>';
    // Projection (model estimate)
    const last = candles[i];
    const atrV = a[i];
    if (atrV != null) {
      $('projection').innerHTML = `Next ${state.tf} candle — <b>model estimate</b>: projected range <b>$${fmt0(last.close - atrV)} – $${fmt0(last.close + atrV)}</b> (last close $${fmt0(last.close)} ± 1× ATR $${fmt0(atrV)}). Projected 15m close: $${fmt0(last.close)} ± $${fmt0(atrV)} — i.e. roughly $${fmt0(last.close - atrV)} to $${fmt0(last.close + atrV)}. <span class="fine">This band describes normal volatility; price routinely closes outside it.</span>`;
    }
    $('chartProv').textContent = `Source: Coinbase Exchange (api.exchange.coinbase.com REST candles + wss://ws-feed.exchange.coinbase.com). ${candles.length} ${state.tf} candles loaded; last candle ${new Date(last.time).toLocaleString()}. Timestamps in your local time. No data is fabricated; if a feed drops, the stale-feed badge appears and candles stop updating.`;
  }

  // ---------- signals ----------
  function evaluateSignals(tf) {
    const closed = state.candles[tf].slice(0, -1); // exclude the live candle
    const lvls = clusterLevels(closed);
    const sig = computeSignal(closed, state.mode, {
      timeframe: tf, bookImbalance: state.bookImbalance,
      aggressorDelta: state.aggressorDelta, levels: lvls
    });
    if (sig && state.lastSignalCandleTime[tf] !== sig.time) {
      state.lastSignalCandleTime[tf] = sig.time;
      state.signals.unshift(sig);
      state.signals = state.signals.slice(0, 50);
      state.journal.unshift({ id: sig.id, time: sig.time, tf, mode: sig.mode, direction: sig.direction, score: sig.score, entry: sig.entry, invalidation: sig.invalidation, target1: sig.target1, target2: sig.target2, reasons: sig.reasons, outcome: 'pending', notedAt: nowMs() });
      saveStore();
      if (!state.alerted.has(sig.id)) {
        state.alerted.add(sig.id); saveStore();
        beep(sig.direction === 'long' ? 880 : 440, 0.25);
      }
      renderSignals(); renderJournal();
    }
    renderSignals();
  }
  function renderSignals() {
    const list = state.signals.filter(s => s.timeframe === state.sigTf);
    $('sigCount').textContent = state.signals.length;
    const box = $('signalList');
    $('noTrade').classList.toggle('off', list.length > 0);
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = list.slice(0, 10).map(s => `
      <div class="sig-card ${s.direction}">
        <div class="sig-head">
          <span class="sig-dir ${s.direction}">${s.direction === 'long' ? '▲ LONG' : '▼ SHORT'} candidate</span>
          <span class="sig-score">Heuristic strength <b>${s.score}/100</b> (not a probability)</span>
        </div>
        <div class="sig-meta">${s.timeframe} · ${s.mode} mode · closed candle ${new Date(s.time).toLocaleString()} · Coinbase BTC-USD</div>
        <div class="sig-meta">Entry (signal close) <b>$${fmt(s.entry)}</b> · Invalidation <b>$${fmt(s.invalidation)}</b> · Target 1R <b>$${fmt(s.target1)}</b> · Target 2R <b>$${fmt(s.target2)}</b> · ATR $${fmt(s.atr)} · RSI ${fmt(s.rsi, 1)}</div>
        <div class="sig-reasons">${s.reasons.map(r => '• ' + r).join('<br>')}</div>
        <div class="sig-actions">
          <button class="btn small ghost" data-log-paper="${s.id}">Log as paper trade</button>
        </div>
      </div>`).join('');
    box.querySelectorAll('[data-log-paper]').forEach(btn => {
      btn.addEventListener('click', () => {
        const s = state.signals.find(x => x.id === btn.getAttribute('data-log-paper'));
        if (!s) return;
        state.paper.unshift({ id: 'PT-' + s.time, side: s.direction, entry: s.entry, stop: s.invalidation, target: s.target2, size: 100, openedAt: nowMs(), status: 'open' });
        saveStore(); renderPaper();
        btn.textContent = 'Logged ✓';
      });
    });
  }

  function renderAll() {
    renderChart(); renderIndicators(); renderSignals(); renderPaper(); renderJournal(); renderMain();
  }

  // ---------- contracts: Polymarket (intl + US) ----------
  // Polymarket intl: slug lookup is exact — btc-updown-15m-<15m-window-epoch>.
  // Fuzzy /public-search returns unrelated markets, so it is NOT used.
  async function fetchPolymarketIntl() {
    const tag = $('polyIntlTag'), body = $('polyIntlBody');
    try {
      const nowSec = Math.floor(nowMs() / 1000);
      const curEpoch = Math.floor(nowSec / 900) * 900;
      const epochs = [curEpoch, curEpoch + 900];
      let html = '';
      let found = 0;
      for (const ep of epochs) {
        const res = await fetch('https://gamma-api.polymarket.com/markets?slug=btc-updown-15m-' + ep);
        if (!res.ok) continue;
        const arr = await res.json();
        const m = Array.isArray(arr) ? arr[0] : null;
        if (!m) continue;
        found++;
        let up = null, down = null;
        try {
          const prices = JSON.parse(m.outcomePrices || '[]');
          const outcomes = JSON.parse(m.outcomes || '[]');
          const ui = outcomes.findIndex(o => /up/i.test(o)), di = outcomes.findIndex(o => /down/i.test(o));
          if (ui >= 0) up = parseFloat(prices[ui]);
          if (di >= 0) down = parseFloat(prices[di]);
        } catch (e) { /* keep nulls */ }
        html += `<div class="row"><span>Market</span><span>${m.question || m.slug}</span></div>
          <div class="row"><span>Up price</span><span class="price-up">${up != null ? (up * 100).toFixed(1) + '¢' : '—'}</span></div>
          <div class="row"><span>Down price</span><span class="price-down">${down != null ? (down * 100).toFixed(1) + '¢' : '—'}</span></div>
          <div class="row"><span>Ends</span><span>${m.endDate ? new Date(m.endDate).toLocaleString() : '—'}</span></div>
          <div class="row"><span>Price to beat</span><span>Not published in Polymarket's feed — it's the Chainlink BTC price at the ${new Date(ep * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} window start; check the market page</span></div>
          <div class="row"><span>Fee-aware break-even (Up)</span><span>${up != null ? 'win prob &gt; ' + (up * 100).toFixed(1) + '% to profit (no Polymarket trading fee)' : '—'}</span></div>
          <div class="row"><span>Settlement</span><span>Chainlink BTC-USD TWAP vs price at range start (per market)</span></div>`;
      }
      if (!found) throw new Error('no live btc-updown-15m market found for the current/next window');
      body.innerHTML = html + `<p class="fine">Source: Polymarket Gamma API (gamma-api.polymarket.com, public, no key) · fetched ${new Date().toLocaleTimeString()}. Prices are live market prices.</p>`;
      tag.textContent = 'live';
      state.polyIntl = { at: nowMs() };
    } catch (e) {
      tag.textContent = 'unavailable';
      body.innerHTML = `<p class="fine">Polymarket international feed unavailable right now (${e.message}). Use the manual contract panel below — values you type are labelled PROXY, not live data.</p>`;
    }
  }
  // Polymarket US: public search is fuzzy and has returned unrelated markets,
  // so results are strictly filtered to BTC 15m Up/Down. If nothing matches,
  // say so honestly instead of showing a wrong market.
  async function fetchPolymarketUS() {
    const tag = $('polyUSTag'), body = $('polyUSBody');
    try {
      const res = await fetch('https://gateway.polymarket.us/v1/search?q=bitcoin');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const all = (data.markets || data.results || data.events || []);
      const markets = all.filter(m => {
        const t = ((m.title || '') + ' ' + (m.question || '') + ' ' + (m.slug || '')).toLowerCase();
        return /bitcoin|btc/.test(t) && /(15|up.?down|updown)/.test(t);
      }).slice(0, 2);
      if (!markets.length) throw new Error('public search returned no BTC 15m market');
      let html = '';
      for (const m of markets) {
        html += `<div class="row"><span>Market</span><span>${m.title || m.question || m.slug || 'BTC market'}</span></div>
          <div class="row"><span>Slug</span><span>${m.slug || '—'}</span></div>`;
        if (m.slug) {
          try {
            const bbo = await fetch('https://gateway.polymarket.us/v1/markets/' + encodeURIComponent(m.slug) + '/bbo');
            if (bbo.ok) {
              const b = await bbo.json();
              const up = b.Up || b.up, down = b.Down || b.down;
              if (up) html += `<div class="row"><span>Up best bid/ask</span><span class="price-up">${up.bid != null ? (up.bid * 100).toFixed(1) + '¢ / ' : ''}${up.ask != null ? (up.ask * 100).toFixed(1) + '¢' : '—'}</span></div>`;
              if (down) html += `<div class="row"><span>Down best bid/ask</span><span class="price-down">${down.bid != null ? (down.bid * 100).toFixed(1) + '¢ / ' : ''}${down.ask != null ? (down.ask * 100).toFixed(1) + '¢' : '—'}</span></div>`;
            }
          } catch (e) { /* BBO optional */ }
        }
      }
      body.innerHTML = html + `<p class="fine">Source: Polymarket US gateway (gateway.polymarket.us, public, no key) · fetched ${new Date().toLocaleTimeString()}. Settlement per the market's own resolution source.</p>`;
      tag.textContent = 'live';
      state.polyUS = { at: nowMs() };
    } catch (e) {
      tag.textContent = 'not found';
      body.innerHTML = `<p class="fine">The current Polymarket US 15m BTC market could not be located through the public search API (${e.message}). The US 15m slug pattern differs from the international one and is not published in the docs. Use the manual contract panel below with the strike/expiry from polymarket.us — those values are labelled PROXY, not live data.</p>`;
    }
  }
  // Kalshi: direct browser fetch is CORS-blocked (verified). Attempt once, show honest status.
  async function fetchKalshi() {
    const body = $('kalshiBody'), tag = $('kalshiTag');
    try {
      const res = await fetch('https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=open&limit=5');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      const mkts = (data.markets || []).slice(0, 3);
      if (!mkts.length) throw new Error('no open KXBTC15M markets returned');
      body.innerHTML = mkts.map(m => `
        <div class="row"><span>${m.ticker || '—'}</span><span>Yes ${m.yes_bid != null ? m.yes_bid + '¢' : '—'} / No ${m.no_bid != null ? m.no_bid + '¢' : '—'}</span></div>
        <div class="row"><span>Strike / floor</span><span>${m.floor_strike != null ? '$' + fmt0(m.floor_strike / 100) : '—'} · expires ${m.expiration_time ? new Date(m.expiration_time).toLocaleString() : '—'}</span></div>
        <div class="row"><span>Fee-aware break-even (Yes)</span><span>${m.yes_ask != null ? 'win prob &gt; ' + (m.yes_ask + 7) + '% (ask ' + m.yes_ask + '¢ + ~7¢ Kalshi fee)' : '—'}</span></div>`).join('')
        + `<p class="fine">Source: Kalshi public API (api.elections.kalshi.com) · fetched ${new Date().toLocaleTimeString()}. Settlement on CF Benchmarks BRTI. Prices in cents; payout $1.</p>`;
      tag.textContent = 'live';
    } catch (e) {
      tag.textContent = 'browser fetch blocked';
      body.innerHTML = `<p class="fine"><b>Kalshi live data is unavailable from this page.</b> Kalshi's public API does not send CORS headers to browsers (verified: fetch fails / HTTP 403 on some networks), and its WebSocket needs a private API key, which must never live in page JavaScript. <b>Kalshi needs a server-side relay</b> (e.g. a Supabase Edge Function) before live prices can appear here. Until then, use the manual contract panel below with the current KXBTC15M strike/expiry from kalshi.com — those values are labelled PROXY, not live data.</p>
      <p class="fine">Series: KXBTC15M · market tickers look like KXBTC15M-26NOV051445-45 · fee ≈ $0.07/contract · settlement on CF Benchmarks BRTI.</p>`;
    }
  }
  // Manual contract calculator
  function calcManual() {
    const venue = $('manVenue').value;
    const strike = parseFloat($('manStrike').value);
    const up = parseFloat($('manUp').value), down = parseFloat($('manDown').value);
    const fee = parseFloat($('manFee').value) || 0;
    const expiry = $('manExpiry').value;
    const out = $('manResult');
    if (isNaN(strike) || isNaN(up) || isNaN(down)) { out.textContent = 'Fill in strike, Up price and Down price to calculate.'; return; }
    const last = state.lastPrice;
    const dist = last != null ? last - strike : null;
    const distPct = dist != null ? dist / strike * 100 : null;
    out.innerHTML = `<b>PROXY — manual inputs, not live market data.</b><br>
      Venue: ${venue} · Strike $${fmt0(strike)} · Expiry ${expiry ? new Date(expiry).toLocaleString() : 'not set'}<br>
      Current Coinbase spot: ${last != null ? '$' + fmt(last) : '—'} → price-to-beat distance: ${dist != null ? (dist >= 0 ? '+' : '') + '$' + fmt(dist) + ' (' + (distPct >= 0 ? '+' : '') + distPct.toFixed(3) + '%)' : '—'} ${dist != null ? (dist >= 0 ? '— Up is currently winning' : '— Down is currently winning') : ''}<br>
      Up ${up}¢ + ${fee}¢ fee → break-even win probability &gt; <b>${(up + fee).toFixed(1)}%</b> (payout $1). Down ${down}¢ + ${fee}¢ fee → break-even &gt; <b>${(down + fee).toFixed(1)}%</b>.<br>
      <span class="fine">Countdown to expiry: ${expiry ? countdownTo(new Date(expiry).getTime()) : '—'}</span>`;
  }
  function countdownTo(t) {
    const d = t - nowMs();
    if (d <= 0) return 'expired';
    const m = Math.floor(d / 60000), s = Math.floor((d % 60000) / 1000);
    return m + 'm ' + String(s).padStart(2, '0') + 's';
  }

  // ---------- liquidations: Binance + Bybit (observed events only) ----------
  const LIQ_MAX = 40;
  function pushLiq(evt) {
    state.liq.unshift(evt);
    state.liq = state.liq.slice(0, LIQ_MAX);
    renderLiq();
  }
  function connectLiquidations() {
    // Binance USD-M: per-symbol forceOrder stream (routed /market/ path; legacy /ws/ decommissioned 2026-04-23)
    try {
      const b = new WebSocket('wss://fstream.binance.com/market/ws/btcusdt@forceOrder');
      b.onopen = () => { $('binStatus').textContent = 'live'; $('binStatus').style.color = 'var(--green2)'; };
      b.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        const o = m.o; if (!o) return;
        // Binance "S" = side of the closing order (opposite of the liquidated position)
        const liqSide = o.S === 'SELL' ? 'long' : 'short';
        state.liqBin++;
        pushLiq({ venue: 'Binance USD-M', symbol: o.s, side: liqSide, price: parseFloat(o.p), qty: parseFloat(o.q), at: nowMs(), note: 'order side ' + o.S + ' → liquidated ' + liqSide });
      };
      b.onclose = () => { $('binStatus').textContent = 'unavailable (check network / US geo-restriction)'; $('binStatus').style.color = 'var(--red2)'; };
      b.onerror = () => { try { b.close(); } catch (e) {} };
    } catch (e) { $('binStatus').textContent = 'unavailable'; }
    // Bybit V5: allLiquidation stream (side = liquidated position side)
    try {
      const y = new WebSocket('wss://stream.bybit.com/v5/public/linear');
      y.onopen = () => {
        $('bybStatus').textContent = 'live'; $('bybStatus').style.color = 'var(--green2)';
        y.send(JSON.stringify({ op: 'subscribe', args: ['allLiquidation.BTCUSDT'] }));
      };
      y.onmessage = (ev) => {
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!m.data) return;
        for (const d of m.data) {
          state.liqByb++;
          pushLiq({ venue: 'Bybit', symbol: d.symbol, side: d.side === 'Buy' ? 'long' : 'short', price: parseFloat(d.price), qty: parseFloat(d.size), at: nowMs(), note: 'side = liquidated position side' });
        }
      };
      y.onclose = () => { $('bybStatus').textContent = 'unavailable'; $('bybStatus').style.color = 'var(--red2)'; };
      y.onerror = () => { try { y.close(); } catch (e) {} };
    } catch (e) { $('bybStatus').textContent = 'unavailable'; }
  }
  function renderLiq() {
    const longs = state.liq.filter(l => l.side === 'long'), shorts = state.liq.filter(l => l.side === 'short');
    const longVol = longs.reduce((s, l) => s + l.qty * l.price, 0);
    const shortVol = shorts.reduce((s, l) => s + l.qty * l.price, 0);
    $('liqSummary').innerHTML = state.liq.length
      ? `Observed in this session: <b>${state.liq.length}</b> events — ${longs.length} liquidated longs ($${fmt0(longVol)}), ${shorts.length} liquidated shorts ($${fmt0(shortVol)}). Binance events: ${state.liqBin} · Bybit events: ${state.liqByb}. <span class="fine">Binance publishes only a subset of liquidations.</span>`
      : 'Waiting for events… (liquidations are sporadic; an empty list means none observed yet, not zero liquidations market-wide.)';
    $('liqList').innerHTML = state.liq.slice(0, 20).map(l =>
      `<li class="${l.side === 'long' ? 'long-liq' : 'short-liq'}">${new Date(l.at).toLocaleTimeString()} · <b>${l.venue}</b> · liquidated <b>${l.side.toUpperCase()}</b> · ${fmt(l.qty, 4)} BTC @ $${fmt(l.price)} (~$${fmt0(l.qty * l.price)}) · <span class="fine">${l.note}</span></li>`).join('')
      || '<li class="fine">No observed events yet.</li>';
    // Estimated zones (ATR bands — clearly labeled estimates)
    const candles = state.candles['15m'];
    if (candles && candles.length > 40 && state.lastPrice) {
      const a = atr(candles, 14), last = candles[candles.length - 1];
      const atrV = a[a.length - 1];
      if (atrV) {
        $('liqZones').innerHTML = `
          <li>Estimated long-liquidation cluster (below): ~$${fmt0(state.lastPrice - 2 * atrV)} to $${fmt0(state.lastPrice - 3 * atrV)} — 2–3× ATR below spot. <span class="fine">ESTIMATE</span></li>
          <li>Estimated short-liquidation cluster (above): ~$${fmt0(state.lastPrice + 2 * atrV)} to $${fmt0(state.lastPrice + 3 * atrV)} — 2–3× ATR above spot. <span class="fine">ESTIMATE</span></li>`;
      }
    }
  }

  // ---------- paper trading + journal ----------
  function renderPaper() {
    const open = state.paper.filter(p => p.status === 'open');
    const closed = state.paper.filter(p => p.status !== 'open');
    const pnl = (p) => {
      if (state.lastPrice == null) return null;
      const dir = p.side === 'long' ? 1 : -1;
      return dir * (state.lastPrice - p.entry) / p.entry * p.size;
    };
    $('ptOpen').innerHTML = open.length ? `<h4>Open paper trades</h4><table class="pt-table"><tr><th>Side</th><th>Entry</th><th>Live P&L</th><th>Stop</th><th>Target</th><th></th></tr>` +
      open.map(p => { const v = pnl(p); return `<tr><td>${p.side}</td><td>$${fmt(p.entry)}</td><td class="${v >= 0 ? 'pos' : 'neg'}">${v != null ? (v >= 0 ? '+' : '') + '$' + fmt(v) : '—'}</td><td>$${fmt(p.stop)}</td><td>$${fmt(p.target)}</td><td><button class="btn small ghost" data-close-pt="${p.id}">Close</button></td></tr>`; }).join('') + '</table>'
      : '<p class="fine">No open paper trades.</p>';
    $('ptOpen').querySelectorAll('[data-close-pt]').forEach(btn => btn.addEventListener('click', () => {
      const p = state.paper.find(x => x.id === btn.getAttribute('data-close-pt'));
      if (!p || state.lastPrice == null) return;
      p.status = 'closed'; p.exit = state.lastPrice; p.closedAt = nowMs();
      p.pnl = (p.side === 'long' ? 1 : -1) * (p.exit - p.entry) / p.entry * p.size;
      saveStore(); renderPaper();
    }));
    $('ptClosed').innerHTML = closed.length ? `<h4>Closed paper trades</h4><table class="pt-table"><tr><th>Side</th><th>Entry → Exit</th><th>P&L</th></tr>` +
      closed.slice(0, 20).map(p => `<tr><td>${p.side}</td><td>$${fmt(p.entry)} → $${fmt(p.exit)}</td><td class="${p.pnl >= 0 ? 'pos' : 'neg'}">${p.pnl >= 0 ? '+' : ''}$${fmt(p.pnl)}</td></tr>`).join('') + '</table>' : '';
  }
  function renderJournal() {
    const el = $('journalList');
    if (!state.journal.length) { el.innerHTML = '<li class="fine">No signals journaled yet. Signals appear here automatically when they fire on closed candles.</li>'; return; }
    el.innerHTML = state.journal.slice(0, 50).map(j => `
      <li><b>${j.direction === 'long' ? '▲ LONG' : '▼ SHORT'}</b> · ${j.tf} · ${j.mode} · score ${j.score}/100 (heuristic) · ${new Date(j.time).toLocaleString()}
      <br>Entry $${fmt(j.entry)} · Invalidation $${fmt(j.invalidation)} · T1 $${fmt(j.target1)} · T2 $${fmt(j.target2)}
      <br><span class="fine">${j.reasons.join(' · ')}</span>
      <br>Outcome: <select data-journal-outcome="${j.id}">
        ${['pending', 'win', 'loss', 'invalidated', 'skipped'].map(o => `<option value="${o}" ${j.outcome === o ? 'selected' : ''}>${o}</option>`).join('')}
      </select></li>`).join('');
    el.querySelectorAll('[data-journal-outcome]').forEach(sel => sel.addEventListener('change', () => {
      const j = state.journal.find(x => x.id === sel.getAttribute('data-journal-outcome'));
      if (j) { j.outcome = sel.value; saveStore(); }
    }));
  }

  // ---------- backtest UI ----------
  async function runBacktest() {
    const tf = $('btTf').value, mode = $('btMode').value;
    const candles = state.candles[tf];
    const out = $('btResults');
    if (!candles || candles.length < 100) {
      out.innerHTML = '<p class="fine">Not enough candles yet (' + (candles ? candles.length : 0) + ' loaded — need 100+). Wait for the bootstrap to finish, then run again.</p>';
      return;
    }
    out.innerHTML = '<p class="fine">Running…</p>';
    // let the UI paint before the (fast but synchronous) compute
    await new Promise(r => setTimeout(r, 30));
    const res = backtest(candles, mode, { timeframe: tf });
    const wr = res.winRate == null ? '— (no trades)' : (res.winRate * 100).toFixed(1) + '%';
    out.innerHTML = `<table>
      <tr><td>Evaluation window (out-of-sample, last 70%)</td><td>${res.sample} candles · ${tf} · ${mode} mode</td></tr>
      <tr><td>Signals evaluated / trades taken</td><td><b>${res.trades}</b></td></tr>
      <tr><td>Win rate</td><td><b>${wr}</b> (${res.wins} wins / ${res.trades} trades)</td></tr>
      <tr><td>Net P&amp;L ($100 risk/trade, after 0.10% fee + 0.05% slippage per side)</td><td><b class="${res.netPnl >= 0 ? 'pos' : 'neg'}">${res.netPnl >= 0 ? '+' : ''}$${fmt(res.netPnl)}</b></td></tr>
      <tr><td>Total return in R</td><td>${res.totalR.toFixed(2)}R</td></tr>
      <tr><td>Max drawdown</td><td class="neg">$${fmt(res.maxDrawdown)}</td></tr>
      <tr><td>Sample size</td><td>${res.trades} trades — ${res.trades < 20 ? '<b>small sample: treat results as weak evidence</b>' : 'adequate for a rough read'}</td></tr>
    </table>
    <p class="fine">Entry at next candle open (1-candle latency modeled). Exits at 2R target or invalidation stop. No lookahead: every signal used only candles closed before its entry candle. Parameters were fixed before the evaluation window.</p>
    ${res.tradeList.length ? '<details><summary class="fine">First ' + res.tradeList.length + ' trades</summary><table><tr><th>Time</th><th>Side</th><th>Entry</th><th>Exit</th><th>P&amp;L</th><th>Reason</th></tr>' + res.tradeList.map(t => `<tr><td>${new Date(t.time).toLocaleString()}</td><td>${t.dir}</td><td>$${fmt(t.entry)}</td><td>$${fmt(t.exit)}</td><td class="${t.pnl >= 0 ? 'pos' : 'neg'}">$${fmt(t.pnl)}</td><td>${t.reason}</td></tr>`).join('') + '</table></details>' : ''}`;
    const b = res.binary;
    $('btBinary').innerHTML = `<table>
      <tr><td>Binary signals modeled</td><td><b>${b.trades}</b></td></tr>
      <tr><td>Modeled win rate (spot closed above/below strike at expiry)</td><td><b>${b.winRate == null ? '—' : (b.winRate * 100).toFixed(1) + '%'}</b></td></tr>
      <tr><td>Modeled net P&amp;L (assumed 50¢ entry, $1 payout, no fees)</td><td><b class="${b.netPnl >= 0 ? 'pos' : 'neg'}">${b.netPnl >= 0 ? '+' : ''}$${fmt(b.netPnl)}</b></td></tr>
    </table><p class="fine">ILLUSTRATIVE MODEL: no real contract prices were used. Real Polymarket/Kalshi prices differ from 50¢ and carry fees; real results would differ.</p>`;
  }

  // ---------- wiring / init ----------
  function initTabs() {
    document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(x => x.classList.remove('active'));
      document.querySelectorAll('.panel').forEach(x => x.classList.remove('active'));
      t.classList.add('active');
      $('tab-' + t.getAttribute('data-tab')).classList.add('active');
      if (t.getAttribute('data-tab') === 'chart') renderChart();
      if (t.getAttribute('data-tab') === 'liq') renderLiq();
    }));
    document.querySelectorAll('.tf').forEach(b => b.addEventListener('click', () => {
      document.querySelectorAll('.tf').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      state.tf = b.getAttribute('data-tf');
      renderAll();
    }));
    $('modeSelect').addEventListener('change', (e) => { state.mode = e.target.value; renderSignals(); renderMainStatus(); });
    $('sigTfSelect').addEventListener('change', (e) => { state.sigTf = e.target.value; renderSignals(); });
    $('alertsToggle').addEventListener('change', (e) => {
      state.audioOn = e.target.checked;
      if (state.audioOn) beep(660, 0.1);
    });
    // main view: strike input — user-entered only, never auto-filled or derived
    const strikeEl = $('strikeInput');
    if (state.strike) strikeEl.value = String(state.strike);
    strikeEl.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      state.strike = (isFinite(v) && v > 0) ? v : null;
      saveStore();
      renderMain(); // strike line on both charts + distance + status update immediately
    });
    $('strikeClear').addEventListener('click', () => {
      strikeEl.value = '';
      state.strike = null;
      saveStore();
      renderMain();
    });
    // Advanced section toggle (everything else lives behind this)
    $('advToggle').addEventListener('click', () => {
      const wrap = $('advancedWrap');
      const nowHidden = wrap.classList.toggle('hidden');
      $('advToggle').textContent = nowHidden
        ? 'Advanced ▸ — signals, contracts, liquidations, backtest, journal & paper trading'
        : 'Advanced ▾ (tap to hide)';
      if (!nowHidden) { renderChart(); renderLiq(); } // canvases need a redraw once visible (clientWidth was 0)
    });
    $('manCalc').addEventListener('click', calcManual);
    $('btRun').addEventListener('click', runBacktest);
    $('ptAdd').addEventListener('click', () => {
      const entry = parseFloat($('ptEntry').value) || state.lastPrice;
      const stop = parseFloat($('ptStop').value), target = parseFloat($('ptTarget').value);
      const size = parseFloat($('ptSize').value) || 100;
      if (!entry || !stop || !target) { alert('Fill in entry, stop and target (entry defaults to the live price).'); return; }
      state.paper.unshift({ id: 'PT-' + nowMs(), side: $('ptSide').value, entry, stop, target, size, openedAt: nowMs(), status: 'open' });
      saveStore(); renderPaper();
    });
    $('journalExport').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state.journal, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'crypto-signal-terminal-journal.json'; a.click();
    });
    $('journalClear').addEventListener('click', () => {
      if (!confirm('Clear the whole journal on this device?')) return;
      state.journal = []; saveStore(); renderJournal();
    });
    window.addEventListener('resize', () => { renderChart(); renderMainCharts(); });
    // refresh contract panels every 60s
    setInterval(() => { fetchPolymarketIntl(); fetchPolymarketUS(); }, 60000);
  }

  loadStore();
  initTabs();
  initChartZoom();
  renderAll();
  bootstrapCandles().then(() => {
    // evaluate signals once on the loaded history (closed candles only)
    for (const tf of ['1m', '5m', '15m']) {
      const closed = state.candles[tf].slice(0, -1);
      if (closed.length < 40) continue;
      const sig = computeSignal(closed, state.mode, { timeframe: tf, bookImbalance: 0, aggressorDelta: 0, levels: clusterLevels(closed) });
      if (sig && !state.signals.find(s => s.id === sig.id)) {
        state.signals.unshift(sig);
        state.journal.unshift({ id: sig.id, time: sig.time, tf, mode: sig.mode, direction: sig.direction, score: sig.score, entry: sig.entry, invalidation: sig.invalidation, target1: sig.target1, target2: sig.target2, reasons: sig.reasons, outcome: 'pending', notedAt: nowMs() });
      }
    }
    saveStore(); renderAll();
  });
  // Independent Polymarket reference feed; never substitute for Coinbase candles.
  function connectPolyReference() {
    const row = document.createElement('div');
    row.className = 'fine';
    row.style.cssText = 'padding:8px 0;font-size:13px';
    $('distPrice').parentElement.appendChild(row);
    let last = null, socket, retry = 1000, ping;
    function show() {
      if (!last || Date.now()-last.received > 10000 || Date.now()-last.timestamp > 10000 || socket?.readyState !== 1) {
        row.textContent = 'Polymarket Chainlink reference: unavailable / stale'; return;
      }
      const age = Date.now()-last.timestamp;
      const delta = state.strike ? ' · strike distance '+(last.price-state.strike>=0?'+':'')+fmt(last.price-state.strike) : '';
      row.textContent = 'Polymarket Chainlink reference: 
  fetchPolymarketIntl();
  fetchPolymarketUS();
  fetchKalshi();
})();
+fmt(last.price)+delta+' · source age '+Math.round(age)+' ms (local clock)';
    }
    function open() {
      socket = new WebSocket('wss://ws-live-data.polymarket.com');
      socket.onopen = () => {
        retry=1000;
        socket.send(JSON.stringify({action:'subscribe',subscriptions:[{topic:'crypto_prices_chainlink',type:'*',filters:JSON.stringify({symbol:'btc/usd'})}]}));
        ping=setInterval(()=>{if(socket.readyState===1)socket.send('PING');},5000);
      };
      socket.onmessage = e => {
        let m; try {m=JSON.parse(e.data);} catch {return;}
        const p=m.payload;
        if(m.topic!=='crypto_prices_chainlink'||!p||String(p.symbol).toLowerCase()!=='btc/usd')return;
        const price=Number(p.value), timestamp=Number(p.timestamp);
        if(!Number.isFinite(price)||price<=0||!Number.isFinite(timestamp)||timestamp<1e12|| (last&&timestamp<last.timestamp))return;
        last={price,timestamp,received:Date.now()};show();
      };
      socket.onclose=()=>{clearInterval(ping);show();setTimeout(open,retry);retry=Math.min(30000,retry*2);};
      socket.onerror=()=>socket.close();
    }
    setInterval(show,1000);show();open();
  }
  connectCoinbase();
  connectPolyReference();
  connectLiquidations();
  fetchPolymarketIntl();
  fetchPolymarketUS();
  fetchKalshi();
})();
