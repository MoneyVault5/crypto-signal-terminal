// Node unit tests for crypto-signal-terminal pure functions (TASK-0059 QA)
const fs = require('fs');
const path = require('path');

// --- browser stubs (enough for app.js init to run without throwing) ---
function makeCtx() {
  return new Proxy({}, { get: (t, k) => (k === 'canvas' ? {} : (...a) => undefined), set: () => true });
}
function makeEl() {
  const el = {
    textContent: '', innerHTML: '', value: '', clientWidth: 800,
    style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, querySelectorAll: () => [], getContext: () => makeCtx(),
    setAttribute() {}, click() {},
  };
  return el;
}
const els = {};
global.document = {
  getElementById: (id) => (els[id] = els[id] || makeEl()),
  querySelectorAll: () => [],
  createElement: () => makeEl(),
};
global.window = { addEventListener() {} };
global.localStorage = { _d: {}, getItem(k) { return this._d[k] || null; }, setItem(k, v) { this._d[k] = v; } };
global.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
global.alert = () => {}; global.confirm = () => false;

const CST = require('/home/hatch/workspace/crypto-signal-terminal/app.js');
const assert = require('assert');
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { fail++; console.log('FAIL  ' + name + ' — ' + e.message); }
}

// synthetic candles helper: trending up then down
function synthCandles(n, start, step, vol = 10) {
  const out = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const open = p, close = p + step, high = Math.max(open, close) + 5, low = Math.min(open, close) - 5;
    out.push({ time: 1700000000000 + i * 900000, open, high, low, close, volume: vol + (i % 5) });
    p = close;
  }
  return out;
}

check('bucketStart aligns to 15m boundary', () => {
  const t = Date.parse('2026-11-28T12:07:30Z');
  assert.strictEqual(CST.bucketStart(t, '15m'), Date.parse('2026-11-28T12:00:00Z'));
  assert.strictEqual(CST.bucketStart(t, '5m'), Date.parse('2026-11-28T12:05:00Z'));
  assert.strictEqual(CST.bucketStart(t, '1m'), Date.parse('2026-11-28T12:07:00Z'));
});
check('RSI: strong uptrend gives RSI > 70', () => {
  const c = synthCandles(40, 90000, 100);
  const r = CST.rsi(c.map(x => x.close));
  assert.ok(r[39] > 70, 'RSI was ' + r[39]);
});
check('RSI: flat series is neutral-ish (no crash)', () => {
  const c = synthCandles(40, 90000, 0);
  const r = CST.rsi(c.map(x => x.close));
  assert.ok(r[39] === 100 || r[39] === null || isFinite(r[39]));
});
check('EMA: fast above slow in uptrend', () => {
  const c = synthCandles(40, 90000, 100);
  const closes = c.map(x => x.close);
  assert.ok(CST.ema(closes, 9)[39] > CST.ema(closes, 21)[39]);
});
check('ATR: positive and proportional to range', () => {
  const c = synthCandles(40, 90000, 100);
  const a = CST.atr(c);
  assert.ok(a[39] > 100 && a[39] < 300, 'ATR was ' + a[39]);
});
check('findPivots detects swing high/low in zigzag data', () => {
  const c = [];
  let p = 100;
  for (let i = 0; i < 30; i++) {
    const dir = Math.floor(i / 5) % 2 === 0 ? 10 : -10;
    const open = p, close = p + dir;
    c.push({ time: i * 60000, open, high: Math.max(open, close) + 2, low: Math.min(open, close) - 2, close, volume: 5 });
    p = close;
  }
  const { highs, lows } = CST.findPivots(c);
  assert.ok(highs.length >= 2, 'highs=' + highs.length);
  assert.ok(lows.length >= 2, 'lows=' + lows.length);
});
check('clusterLevels classifies touches and splits above/below price', () => {
  const c = [];
  let p = 90000;
  for (let i = 0; i < 120; i++) {
    const dir = Math.floor(i / 10) % 2 === 0 ? 200 : -200;
    const open = p, close = p + dir;
    c.push({ time: 1700000000000 + i * 900000, open, high: Math.max(open, close) + 30, low: Math.min(open, close) - 30, close, volume: 10 });
    p = close;
  }
  const lv = CST.clusterLevels(c);
  assert.ok(lv.resist.length + lv.support.length > 0, 'no levels found');
  for (const l of [...lv.resist, ...lv.support]) assert.ok(['minor', 'significant', 'major'].includes(l.strength));
});
check('computeSignal: strong uptrend + BOS returns LONG in aggressive mode', () => {
  // Rising staircase: 5 up, 4 down, repeating — creates real swing highs to break.
  const c = [];
  let p = 90000;
  for (let i = 0; i < 60; i++) {
    const step = (i % 9) < 5 ? 150 : -60;
    const open = p, close = p + step;
    c.push({ time: 1700000000000 + i * 900000, open, high: Math.max(open, close) + 20, low: Math.min(open, close) - 20, close, volume: 10 + (i % 3) });
    p = close;
  }
  // BOS fires on the break candle — scan prefixes for the first LONG signal.
  let sig = null;
  for (let n = 40; n <= 60 && !sig; n++) {
    sig = CST.computeSignal(c.slice(0, n), 'aggressive', { timeframe: '15m', bookImbalance: 0.3, aggressorDelta: 0.3, levels: CST.clusterLevels(c.slice(0, n)) });
  }
  assert.ok(sig, 'expected a LONG signal somewhere in the staircase, got none');
  assert.strictEqual(sig.direction, 'long');
  assert.ok(sig.score >= 0 && sig.score <= 100);
  assert.ok(sig.invalidation < sig.entry, 'long invalidation must be below entry');
  assert.ok(sig.target2 > sig.target1 && sig.target1 > sig.entry);
  assert.ok(sig.reasons.some(r => /Break of structure/.test(r)), 'BOS reason missing: ' + sig.reasons.join('; '));
});
check('computeSignal: flat/no-trend data returns null (no-trade)', () => {
  const c = synthCandles(60, 90000, 0, 10);
  const sig = CST.computeSignal(c, 'confirmation', { timeframe: '15m', bookImbalance: 0, aggressorDelta: 0, levels: CST.clusterLevels(c) });
  assert.strictEqual(sig, null);
});
check('computeSignal: too few candles returns null', () => {
  assert.strictEqual(CST.computeSignal(synthCandles(10, 90000, 100), 'aggressive', {}), null);
});
check('backtest: clean uptrend produces winning longs (mechanics control)', () => {
  // Rising staircase: 5 up (+300), 4 down (-150), repeating — repeated BOS events.
  const c = [];
  let p = 90000;
  for (let i = 0; i < 300; i++) {
    const step = (i % 9) < 5 ? 300 : -150;
    const open = p, close = p + step;
    c.push({ time: 1700000000000 + i * 900000, open, high: Math.max(open, close) + 100, low: Math.min(open, close) - 100, close, volume: 10 + (i % 5) });
    p = close;
  }
  const res = CST.backtest(c, 'aggressive', { timeframe: '15m' });
  assert.ok(res.trades > 0, 'expected trades in a clean uptrend, got 0');
  assert.ok(res.wins > 0, 'expected some wins in a clean uptrend, got 0/' + res.trades);
  console.log('      uptrend control: ' + res.trades + ' trades, ' + res.wins + ' wins, net $' + res.netPnl.toFixed(2));
});
check('backtest: runs on synthetic trend data, finite metrics, no lookahead by construction', () => {
  const c = [];
  let p = 90000;
  for (let i = 0; i < 300; i++) {
    const step = Math.sin(i / 12) * 120 + (i % 7 === 0 ? 40 : 0);
    const open = p, close = p + step;
    c.push({ time: 1700000000000 + i * 900000, open, high: Math.max(open, close) + 25, low: Math.min(open, close) - 25, close, volume: 10 + (i % 4) });
    p = close;
  }
  const res = CST.backtest(c, 'confirmation', { timeframe: '15m' });
  assert.ok(Number.isFinite(res.netPnl), 'netPnl not finite');
  assert.ok(Number.isFinite(res.maxDrawdown));
  assert.ok(res.trades >= 0 && res.sample === 210, 'sample=' + res.sample);
  assert.ok(res.binary.trades === res.trades);
  if (res.trades > 0) assert.ok(res.winRate >= 0 && res.winRate <= 1);
  console.log('      backtest on synthetic data: ' + res.trades + ' trades, win rate ' + (res.winRate == null ? '—' : (res.winRate * 100).toFixed(1) + '%') + ', net $' + res.netPnl.toFixed(2));
});
check('backtest: flat data produces zero trades (no false signals)', () => {
  const c = synthCandles(300, 90000, 0, 10);
  const res = CST.backtest(c, 'confirmation', { timeframe: '15m' });
  assert.strictEqual(res.trades, 0);
});
// --- TASK-0060: strike-aware candidate status ---
const longSig = { direction: 'long', entry: 100, invalidation: 95 };
const shortSig = { direction: 'short', entry: 100, invalidation: 105 };
check('candidateStatus: LONG signal + price above strike → UP', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 105, signal: longSig, openPosition: null });
  assert.strictEqual(r.status, 'UP');
});
check('candidateStatus: SHORT signal + price below strike → DOWN', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 95, signal: shortSig, openPosition: null });
  assert.strictEqual(r.status, 'DOWN');
});
check('candidateStatus: no strike entered → WAIT', () => {
  const r = CST.candidateStatus({ strike: null, lastPrice: 105, signal: longSig, openPosition: null });
  assert.strictEqual(r.status, 'WAIT');
});
check('candidateStatus: LONG signal but price below strike → WAIT', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 99, signal: longSig, openPosition: null });
  assert.strictEqual(r.status, 'WAIT');
});
check('candidateStatus: SHORT signal but price above strike → WAIT', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 101, signal: shortSig, openPosition: null });
  assert.strictEqual(r.status, 'WAIT');
});
check('candidateStatus: no signal → WAIT', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 105, signal: null, openPosition: null });
  assert.strictEqual(r.status, 'WAIT');
});
check('candidateStatus: open long position + price back below strike → EXIT', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 98, signal: longSig, openPosition: { side: 'long', stop: 90 } });
  assert.strictEqual(r.status, 'EXIT');
});
check('candidateStatus: open short position + price hits invalidation → EXIT', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 106, signal: null, openPosition: { side: 'short', stop: 105 } });
  assert.strictEqual(r.status, 'EXIT');
});
check('candidateStatus: open long position, price at invalidation → EXIT even without strike cross', () => {
  const r = CST.candidateStatus({ strike: 90, lastPrice: 95, signal: null, openPosition: { side: 'long', stop: 95 } });
  assert.strictEqual(r.status, 'EXIT');
});
check('candidateStatus: open position healthy + aligned signal → stays UP (EXIT has priority, not exclusivity)', () => {
  const r = CST.candidateStatus({ strike: 100, lastPrice: 110, signal: longSig, openPosition: { side: 'long', stop: 95 } });
  assert.strictEqual(r.status, 'UP');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
