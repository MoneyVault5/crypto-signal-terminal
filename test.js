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
    setAttribute() {}, click() {}, append() {}, prepend() {}, appendChild() {},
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

// --- S/R ranked selection: roles from last CLOSED close, breakout flips, tiers ---
const mkLvl = (price, touches, strength) => ({ price, touches, kind: 'x', lastTime: 0, strength: strength || (touches >= 5 ? 'major' : touches >= 3 ? 'significant' : 'minor') });
check('selectLevels: nearest-first S1/S2/S3 + R1/R2/R3, capped at 3 per side', () => {
  const levels = {
    resist: [mkLvl(100500, 2), mkLvl(101000, 6), mkLvl(101500, 4), mkLvl(102000, 1)],
    support: [mkLvl(99500, 3), mkLvl(99000, 5), mkLvl(98500, 2), mkLvl(98000, 1)],
  };
  const out = CST.selectLevels(levels, 100000);
  assert.strictEqual(out.length, 6, 'expected 3R + 3S, got ' + out.length);
  const R = out.filter(l => l.role === 'R'), S = out.filter(l => l.role === 'S');
  assert.deepStrictEqual(R.map(l => [l.rank, l.price]), [[1, 100500], [2, 101000], [3, 101500]]);
  assert.deepStrictEqual(S.map(l => [l.rank, l.price]), [[1, 99500], [2, 99000], [3, 98500]]);
});
check('selectLevels: role comes from the closed close, not the source list', () => {
  // A level clusterLevels filed under "support" but sitting ABOVE the last
  // closed close must be drawn as resistance (and vice versa).
  const a = CST.selectLevels({ resist: [], support: [mkLvl(100400, 3)] }, 100000);
  assert.strictEqual(a.length, 1); assert.strictEqual(a[0].role, 'R'); assert.strictEqual(a[0].rank, 1);
  const b = CST.selectLevels({ resist: [mkLvl(99600, 3)], support: [] }, 100000);
  assert.strictEqual(b.length, 1); assert.strictEqual(b[0].role, 'S'); assert.strictEqual(b[0].rank, 1);
});
check('selectLevels: confirmed breakout flips resistance into support', () => {
  const levels = { resist: [mkLvl(100500, 6)], support: [] };
  const before = CST.selectLevels(levels, 100000); // last closed close below the level
  assert.strictEqual(before[0].role, 'R');
  const after = CST.selectLevels(levels, 100600); // a candle has now CLOSED above it
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].role, 'S'); assert.strictEqual(after[0].rank, 1);
  assert.strictEqual(after[0].price, 100500); // same level, flipped role, price unchanged
});
check('selectLevels: confirmed breakdown flips support into resistance', () => {
  const levels = { resist: [], support: [mkLvl(99500, 4)] };
  assert.strictEqual(CST.selectLevels(levels, 100000)[0].role, 'S');
  const after = CST.selectLevels(levels, 99400); // closed below the level
  assert.strictEqual(after[0].role, 'R'); assert.strictEqual(after[0].price, 99500);
});
check('selectLevels: thickness tiers — major 3px, significant 2px, minor 1px', () => {
  const levels = { resist: [], support: [mkLvl(99500, 6), mkLvl(99000, 4), mkLvl(98500, 1)] };
  const out = CST.selectLevels(levels, 100000);
  assert.deepStrictEqual(out.map(l => [l.tier, l.width]), [['major', 3], ['significant', 2], ['minor', 1]]);
  // an explicit strength from clusterLevels wins over the touch-count fallback
  const forced = CST.selectLevels({ resist: [mkLvl(100500, 1, 'major')], support: [] }, 100000);
  assert.strictEqual(forced[0].tier, 'major'); assert.strictEqual(forced[0].width, 3);
});
check('selectLevels: duplicate price across lists merges (keeps most touches)', () => {
  const out = CST.selectLevels({ resist: [mkLvl(100500, 2)], support: [mkLvl(100500, 7)] }, 100000);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].touches, 7); assert.strictEqual(out[0].tier, 'major'); assert.strictEqual(out[0].role, 'R');
});
check('selectLevels: no closed close (or no levels) → empty selection', () => {
  assert.deepStrictEqual(CST.selectLevels({ resist: [mkLvl(100500, 3)], support: [] }, null), []);
  assert.deepStrictEqual(CST.selectLevels(null, 100000), []);
  assert.deepStrictEqual(CST.selectLevels({ resist: [], support: [] }, 100000), []);
});

// --- contract windows / countdown math ---
check('contractWindow: 15m contracts align to :00/:15/:30/:45', () => {
  const now = Date.parse('2026-11-28T12:07:30Z');
  const w = CST.contractWindow(now, 15);
  assert.strictEqual(w.start, Date.parse('2026-11-28T12:00:00Z'));
  assert.strictEqual(w.end, Date.parse('2026-11-28T12:15:00Z'));
  assert.strictEqual(w.remainSec, 450);
});
check('contractWindow: 5m contracts align to :00/:05 boundaries', () => {
  const now = Date.parse('2026-11-28T12:07:30Z');
  const w = CST.contractWindow(now, 5);
  assert.strictEqual(w.start, Date.parse('2026-11-28T12:05:00Z'));
  assert.strictEqual(w.end, Date.parse('2026-11-28T12:10:00Z'));
  assert.strictEqual(w.remainSec, 150);
});
check('contractWindow: exact boundary starts a fresh window', () => {
  const w = CST.contractWindow(Date.parse('2026-11-28T12:15:00Z'), 15);
  assert.strictEqual(w.start, Date.parse('2026-11-28T12:15:00Z'));
  assert.strictEqual(w.remainSec, 900);
});
check('entryCutoffSec: 120s for 15m contracts, 90s for 5m', () => {
  assert.strictEqual(CST.entryCutoffSec(15), 120);
  assert.strictEqual(CST.entryCutoffSec(5), 90);
});
check('trendDirection: EMA 9/21 separation on closed candles', () => {
  assert.strictEqual(CST.trendDirection(synthCandles(60, 90000, 100)), 'up');
  assert.strictEqual(CST.trendDirection(synthCandles(60, 90000, -100)), 'down');
  assert.strictEqual(CST.trendDirection(synthCandles(10, 90000, 100)), null);
});
// --- take-profit targets ---
check('computeTargets: ATR-only distances, up and down', () => {
  const up = CST.computeTargets({ direction: 'long', entry: 100000, levels: [], atr: 200, rsi: 55, remainRatio: 1 });
  assert.deepStrictEqual([up.tp1, up.tp2, up.tp3], [100150, 100300, 100500]);
  const dn = CST.computeTargets({ direction: 'short', entry: 100000, levels: [], atr: 200, rsi: 45, remainRatio: 1 });
  assert.deepStrictEqual([dn.tp1, dn.tp2, dn.tp3], [99850, 99700, 99500]);
});
check('computeTargets: level blend — TP1/TP2 nearer of level vs ATR, TP3 farther', () => {
  const t = CST.computeTargets({ direction: 'long', entry: 100000, levels: [{ price: 100300 }, { price: 100900 }, { price: 101800 }], atr: 200, rsi: 65, remainRatio: 1 });
  // strong momentum m=1.15: ATR distances 172.5 / 345 / 575
  assert.strictEqual(t.tp1, 100172.5); // nearer(300, 172.5)
  assert.strictEqual(t.tp2, 100345);   // nearer(900, 345)
  assert.strictEqual(t.tp3, 101800);   // farther(1800, 575) — through the level
});
check('computeTargets: time scaling pulls targets in as expiry approaches', () => {
  const full = CST.computeTargets({ direction: 'long', entry: 100000, levels: [], atr: 200, rsi: 55, remainRatio: 1 });
  const late = CST.computeTargets({ direction: 'long', entry: 100000, levels: [], atr: 200, rsi: 55, remainRatio: 0 });
  assert.deepStrictEqual([late.tp1, late.tp2, late.tp3], [100075, 100150, 100250]); // scale 0.5
  assert.ok(late.tp1 < full.tp1 && late.tp3 < full.tp3 && late.tp1 < late.tp2 && late.tp2 < late.tp3);
  assert.strictEqual(CST.computeTargets({ direction: 'long', entry: 100000, levels: [], atr: 0, rsi: 55, remainRatio: 1 }), null);
});
// --- entry-decision state machine ---
const aligned = { trend15: 'up', sig5: { direction: 'long' }, sig1: { direction: 'long' }, price: 100100, strike: 100000, feedAgeMs: 500, remainSec: 600, contractMin: 15 };
check('decideEntry: fully aligned + above strike + fresh + time ok → ENTER_UP', () => {
  const d = CST.decideEntry(aligned);
  assert.strictEqual(d.action, 'ENTER_UP');
  assert.ok(/Strong/.test(d.confluence), d.confluence);
  const d2 = CST.decideEntry({ ...aligned, trend15: 'neutral-up' });
  assert.strictEqual(d2.action, 'ENTER_UP');
  assert.ok(/Moderate/.test(d2.confluence), d2.confluence);
});
check('decideEntry: aligned DOWN mirrors → ENTER_DOWN', () => {
  const d = CST.decideEntry({ trend15: 'down', sig5: { direction: 'short' }, sig1: { direction: 'short' }, price: 99900, strike: 100000, feedAgeMs: 100, remainSec: 300, contractMin: 15 });
  assert.strictEqual(d.action, 'ENTER_DOWN');
});
check('decideEntry: 15m+5m aligned but 1m unconfirmed → WAIT', () => {
  const d = CST.decideEntry({ ...aligned, sig1: null });
  assert.strictEqual(d.action, 'WAIT');
  assert.strictEqual(d.direction, 'long');
});
check('decideEntry: fully aligned but price on wrong side of strike → WAIT', () => {
  const d = CST.decideEntry({ ...aligned, price: 99900 });
  assert.strictEqual(d.action, 'WAIT');
});
check('decideEntry: stale feed → SUPPRESSED (no entry)', () => {
  assert.strictEqual(CST.decideEntry({ ...aligned, feedAgeMs: 6000 }).action, 'SUPPRESSED');
  assert.strictEqual(CST.decideEntry({ ...aligned, feedAgeMs: Infinity }).action, 'SUPPRESSED');
});
check('decideEntry: below the entry cutoff → SUPPRESSED; 5m cutoff is 90s', () => {
  assert.strictEqual(CST.decideEntry({ ...aligned, remainSec: 60 }).action, 'SUPPRESSED');
  const ok5 = CST.decideEntry({ ...aligned, remainSec: 100, contractMin: 5 });
  assert.strictEqual(ok5.action, 'ENTER_UP');
});
check('decideEntry: chop / no-trade (no 5m or 1m signal) → NONE', () => {
  const d = CST.decideEntry({ ...aligned, sig5: null, sig1: null });
  assert.strictEqual(d.action, 'NONE');
  assert.ok(d.reasons.some(r => /no-trade/.test(r)), d.reasons.join(';'));
});
check('decideEntry: 15m trend opposing the setup blocks the entry', () => {
  const d = CST.decideEntry({ ...aligned, trend15: 'down' });
  assert.strictEqual(d.action, 'NONE');
});
// --- dedupe / contradiction ---
check('canFireEnter: active signal blocks both directions; same direction never re-fires in a window', () => {
  const W = 1700000000000;
  const log = [{ type: 'ENTER', direction: 'long', windowStart: W }];
  assert.strictEqual(CST.canFireEnter(log, { direction: 'long' }, 'short', W), false); // active blocks
  assert.strictEqual(CST.canFireEnter(log, null, 'long', W), false);  // already fired this window
  assert.strictEqual(CST.canFireEnter(log, null, 'short', W), true);  // resolved + opposite: allowed
  assert.strictEqual(CST.canFireEnter(log, null, 'long', W + 900000), true); // new window
  assert.strictEqual(CST.canFireEnter([], null, 'long', W), true);
});
// --- TP hits / invalidation / expiration outcome ---
check('resolveTpHits: tick touch marks newly reached levels only, both directions', () => {
  const a = { direction: 'long', tp1: 100100, tp2: 100200, tp3: 100300, tpHit: {} };
  assert.deepStrictEqual(CST.resolveTpHits(a, 100250), [1, 2]);
  a.tpHit = { 1: true, 2: true };
  assert.deepStrictEqual(CST.resolveTpHits(a, 100260), []);
  const s = { direction: 'short', tp1: 99900, tp2: 99800, tp3: 99700, tpHit: {} };
  assert.deepStrictEqual(CST.resolveTpHits(s, 99750), [1, 2]);
});
check('checkInvalidation: closed 1m candle beyond invalidation or across strike', () => {
  const a = { direction: 'long', invalidation: 99000, strike: 100000 };
  assert.ok(/invalidation/.test(CST.checkInvalidation(a, 98900)));
  assert.ok(/strike/.test(CST.checkInvalidation(a, 99950))); // back below strike, above invalidation
  assert.strictEqual(CST.checkInvalidation(a, 100100), null);
  const s = { direction: 'short', invalidation: 101000, strike: 100000 };
  assert.ok(/invalidation/.test(CST.checkInvalidation(s, 101100)));
  assert.strictEqual(CST.checkInvalidation(s, 99900), null);
});
check('expirationOutcome: final price vs strike — a price fact, null without a strike', () => {
  assert.strictEqual(CST.expirationOutcome(100100, 100000), 'above');
  assert.strictEqual(CST.expirationOutcome(99900, 100000), 'below');
  assert.strictEqual(CST.expirationOutcome(100100, null), null);
});
check('summarizeLog: TP1-before-invalidation vs invalidated vs expired counts', () => {
  const log = [
    { type: 'ENTER', tpHitAt: { 1: 1000 }, resolution: 'tp3', outcome: 'above' },
    { type: 'ENTER', invalidatedAt: 2000, resolution: 'invalidated', outcome: 'below' },
    { type: 'ENTER', tpHitAt: { 1: 500 }, invalidatedAt: 900, resolution: 'invalidated' },
    { type: 'ENTER', resolution: 'expired', outcome: 'above' },
    { type: 'TP', note: 'not an entry' },
  ];
  const s = CST.summarizeLog(log);
  assert.deepStrictEqual([s.entries, s.tp1First, s.invalidatedFirst, s.expired, s.open, s.above, s.below], [4, 2, 1, 1, 0, 2, 1]);
});

// ---------- feed separation: Chainlink reference is display-only ----------
const FNOW = 1700000000000;
const freshRef = { price: 90100, timestamp: FNOW - 2000, received: FNOW - 1500, open: true };
check('chainlinkFresh: fresh passes; stale timestamp / stale receipt / closed socket / missing all fail', () => {
  assert.strictEqual(CST.chainlinkFresh(freshRef, FNOW), true);
  assert.strictEqual(CST.chainlinkFresh({ ...freshRef, timestamp: FNOW - 10001 }, FNOW), false);
  assert.strictEqual(CST.chainlinkFresh({ ...freshRef, received: FNOW - 10001 }, FNOW), false);
  assert.strictEqual(CST.chainlinkFresh({ ...freshRef, open: false }, FNOW), false);
  assert.strictEqual(CST.chainlinkFresh(null, FNOW), false);
  assert.strictEqual(CST.chainlinkFresh({ price: null, timestamp: FNOW, received: FNOW, open: true }, FNOW), false);
  assert.strictEqual(CST.CHAINLINK_FRESH_MS, 10000);
});
check('chainlinkDistance: from the Chainlink reference only, and only while fresh', () => {
  const d = CST.chainlinkDistance(freshRef, 90000, FNOW);
  assert.deepStrictEqual([Math.round(d.delta), d.side], [100, 'above']);
  const d2 = CST.chainlinkDistance({ ...freshRef, price: 89900 }, 90000, FNOW);
  assert.deepStrictEqual([Math.round(d2.delta), d2.side], [-100, 'below']);
  assert.strictEqual(CST.chainlinkDistance({ ...freshRef, timestamp: FNOW - 20000, received: FNOW - 20000 }, 90000, FNOW), null); // stale -> no distance shown
  assert.strictEqual(CST.chainlinkDistance(freshRef, null, FNOW), null); // no strike -> no distance
});
check('feedDiscrepancy: opposite sides warn; agreeing sides / at-strike / missing inputs do not', () => {
  assert.deepStrictEqual(CST.feedDiscrepancy(90100, 89900, 90000), { cbSide: 'above', clSide: 'below' });
  assert.deepStrictEqual(CST.feedDiscrepancy(89900, 90100, 90000), { cbSide: 'below', clSide: 'above' });
  assert.strictEqual(CST.feedDiscrepancy(90100, 90200, 90000), null); // agree above
  assert.strictEqual(CST.feedDiscrepancy(89900, 89800, 90000), null); // agree below
  assert.strictEqual(CST.feedDiscrepancy(90000, 89900, 90000), null); // Coinbase exactly at strike -> no side
  assert.strictEqual(CST.feedDiscrepancy(null, 89900, 90000), null);
});
check('discrepancy gating: a stale Chainlink reference yields no distance and no warning inputs', () => {
  const stale = { price: 89900, timestamp: FNOW - 60000, received: FNOW - 60000, open: true };
  assert.strictEqual(CST.chainlinkFresh(stale, FNOW), false);
  assert.strictEqual(CST.chainlinkDistance(stale, 90000, FNOW), null);
});
check('expiry outcomes are always projected (Coinbase) + UNVERIFIED, never a verified venue result', () => {
  const ef = CST.expiryEventFields(90100, 90000);
  assert.strictEqual(ef.outcome, 'above');
  assert.strictEqual(ef.basis, 'Coinbase spot (proxy)');
  assert.strictEqual(ef.settlement, 'UNVERIFIED — official settlement data unavailable');
  assert.strictEqual(CST.expiryEventFields(89900, 90000).outcome, 'below');
  assert.strictEqual(CST.expiryEventFields(90100, null).outcome, null);
  const txt = CST.projectedOutcomeText('above');
  assert.ok(txt.includes('projected (Coinbase, unverified)'), txt);
  assert.ok(txt.includes('UNVERIFIED'), txt);
  assert.ok(!/\bwon\b|\blost\b/i.test(txt), txt);
  assert.strictEqual(CST.OUTCOME_BASIS, 'Coinbase spot (proxy)');
  assert.strictEqual(CST.SETTLEMENT_STATUS, 'UNVERIFIED — official settlement data unavailable');
});

// ---------- fix pass: S3/R3 starvation (clustering tolerance) ----------
check('selectLevels: tight-spaced clustered set yields S1/S2/S3 + R1/R2/R3 when merge tol matches clustering tol', () => {
  // Levels $60 apart at $59k (0.10% spacing) — a realistic clustered set.
  const levels = {
    resist: [mkLvl(59060, 2), mkLvl(59120, 4), mkLvl(59180, 1)],
    support: [mkLvl(58940, 3), mkLvl(58880, 5), mkLvl(58820, 2)],
  };
  // Root cause of the live defect: at the default 0.15% merge tolerance
  // (~$88) these distinct levels collapse into one per side.
  assert.strictEqual(CST.selectLevels(levels, 59000).length, 2);
  // With the ranked path's matching 0.05% tolerance all six survive,
  // nearest first on both sides.
  const out = CST.selectLevels(levels, 59000, CST.RANKED_TOL_PCT);
  assert.strictEqual(out.length, 6, 'expected 3R + 3S, got ' + out.length);
  const R = out.filter(l => l.role === 'R'), S = out.filter(l => l.role === 'S');
  assert.deepStrictEqual(R.map(l => [l.rank, l.price]), [[1, 59060], [2, 59120], [3, 59180]]);
  assert.deepStrictEqual(S.map(l => [l.rank, l.price]), [[1, 58940], [2, 58880], [3, 58820]]);
});
check('rankedLevels: full-history zigzag yields 3 resistances + 3 supports, nearest first', () => {
  // Linear ramps between turning points; each turning point is a clean
  // 3/3 pivot. Highs: 59500/59700/59900/60100, lows: 58900/58700/59100/58500,
  // final close 59300 sits mid-range.
  const turns = [59000, 59500, 58900, 59700, 58700, 59900, 59100, 60100, 58500, 59300];
  const candles = [];
  let t = 1700000000000;
  for (let leg = 0; leg < turns.length - 1; leg++) {
    const A = turns[leg], B = turns[leg + 1];
    for (let k = 1; k <= 8; k++) {
      const close = A + (B - A) * (k / 8);
      const open = A + (B - A) * ((k - 1) / 8);
      candles.push({ time: t, open, high: Math.max(open, close) + 2, low: Math.min(open, close) - 2, close, volume: 10 });
      t += 60000;
    }
  }
  const out = CST.rankedLevels(candles, 59300);
  const R = out.filter(l => l.role === 'R'), S = out.filter(l => l.role === 'S');
  assert.strictEqual(R.length, 3, 'expected 3 resistances, got ' + R.length + ': ' + JSON.stringify(out));
  assert.strictEqual(S.length, 3, 'expected 3 supports, got ' + S.length + ': ' + JSON.stringify(out));
  assert.deepStrictEqual(R.map(l => l.rank), [1, 2, 3]);
  assert.deepStrictEqual(S.map(l => l.rank), [1, 2, 3]);
  assert.ok(R[0].price < R[1].price && R[1].price < R[2].price, 'resistances nearest-first (ascending)');
  assert.ok(S[0].price > S[1].price && S[1].price > S[2].price, 'supports nearest-first (descending)');
  assert.ok(Math.abs(R[0].price - 59502) <= 3 && Math.abs(S[0].price - 59098) <= 3, 'nearest levels are the closest turning points: R1=' + R[0].price + ' S1=' + S[0].price);
});
check('rankedLevels: degenerate inputs return no levels', () => {
  assert.deepStrictEqual(CST.rankedLevels([], 59000), []);
  assert.deepStrictEqual(CST.rankedLevels(null, 59000), []);
  const short = Array.from({ length: 6 }, (_, i) => ({ time: i * 60000, open: 59000 + i, high: 59002 + i, low: 58998 + i, close: 59001 + i, volume: 1 }));
  assert.deepStrictEqual(CST.rankedLevels(short, null), []);
  assert.deepStrictEqual(CST.rankedLevels(short, 59003), []); // too short for any 3/3 pivot -> nothing to rank
});

// ---------- fix pass: strike gating for every distance path ----------
check('validStrike: only finite positive numbers qualify', () => {
  assert.strictEqual(CST.validStrike(59244), true);
  assert.strictEqual(CST.validStrike(0), false);
  assert.strictEqual(CST.validStrike(-100), false);
  assert.strictEqual(CST.validStrike(NaN), false);
  assert.strictEqual(CST.validStrike(null), false);
  assert.strictEqual(CST.validStrike(undefined), false);
  assert.strictEqual(CST.validStrike(Infinity), false);
});
check('chainlinkDistance gating: zero / negative / NaN / missing strike -> null, never price-sized', () => {
  // Regression for the live defect: with strike 0 the old guard returned
  // delta = ref.price - 0 = the price itself (~+$59,244 rendered).
  assert.strictEqual(CST.chainlinkDistance(freshRef, 0, FNOW), null);
  assert.strictEqual(CST.chainlinkDistance(freshRef, -5, FNOW), null);
  assert.strictEqual(CST.chainlinkDistance(freshRef, NaN, FNOW), null);
  assert.strictEqual(CST.chainlinkDistance(freshRef, undefined, FNOW), null);
  // The live numbers: Chainlink 59,307 vs strike 59,244 -> +63 exactly.
  const ref = { price: 59307, timestamp: FNOW - 1000, received: FNOW - 1000, open: true };
  const d = CST.chainlinkDistance(ref, 59244, FNOW);
  assert.deepStrictEqual([Math.round(d.delta), d.side], [63, 'above']);
});
check('strike gating is shared: discrepancy, expiry outcome and candidate status reject invalid strikes', () => {
  assert.strictEqual(CST.feedDiscrepancy(90100, 89900, 0), null);
  assert.strictEqual(CST.feedDiscrepancy(90100, 89900, NaN), null);
  assert.strictEqual(CST.expirationOutcome(90100, 0), null);
  assert.strictEqual(CST.expirationOutcome(90100, NaN), null);
  const r = CST.candidateStatus({ strike: 0, lastPrice: 105, signal: null, openPosition: null });
  assert.strictEqual(r.status, 'WAIT');
  assert.ok(/No price to beat/.test(r.reason), r.reason);
});

// ---------- fix pass: popup time-remaining refresh ----------
check('popupTimerText: clock format ticks down once per second and clamps at zero', () => {
  const end = 1700000000000 + 900000; // 15m window end
  assert.strictEqual(CST.popupTimerText(end, end - 659000, 'clock'), '10:59');
  assert.strictEqual(CST.popupTimerText(end, end - 658000, 'clock'), '10:58'); // +1s -> one second less (the live defect: this never changed)
  assert.strictEqual(CST.popupTimerText(end, end - 1000, 'clock'), '00:01');
  assert.strictEqual(CST.popupTimerText(end, end, 'clock'), '00:00');
  assert.strictEqual(CST.popupTimerText(end, end + 30000, 'clock'), '00:00'); // past the end clamps, never negative
  assert.strictEqual(CST.popupTimerText(end, end - 659000), '10:59'); // default format is clock
});
check('popupTimerText: seconds format for the expiry warning', () => {
  const end = 1700000000000 + 900000;
  assert.strictEqual(CST.popupTimerText(end, end - 45000, 'sec'), '45s');
  assert.strictEqual(CST.popupTimerText(end, end - 44000, 'sec'), '44s');
  assert.strictEqual(CST.popupTimerText(end, end + 5000, 'sec'), '0s');
});

// ---------- TASK-0062: venue reference headline + status suppression ----------
check('venueHeadline: Polymarket mode shows the fresh Chainlink price, Coinbase stays separate', () => {
  const h = CST.venueHeadline({ venue: 'poly', ref: freshRef, cbPrice: 90050, now: FNOW });
  assert.strictEqual(h.price, 90100);
  assert.ok(/Chainlink/.test(h.label), h.label);
  const stale = CST.venueHeadline({ venue: 'poly', ref: { ...freshRef, timestamp: FNOW - 20000 }, cbPrice: 90050, now: FNOW });
  assert.strictEqual(stale.price, null); // never falls back to Coinbase in Polymarket mode
  assert.ok(/stale/.test(stale.unavailableText), stale.unavailableText);
  const cb = CST.venueHeadline({ venue: 'cb', ref: freshRef, cbPrice: 90050, now: FNOW });
  assert.strictEqual(cb.price, 90050);
  assert.ok(/Coinbase/.test(cb.label), cb.label);
  const k = CST.venueHeadline({ venue: 'kalshi', ref: freshRef, cbPrice: 90050, now: FNOW });
  assert.strictEqual(k.price, null);
  assert.ok(/unavailable/i.test(k.label), k.label);
});
check('venueGate: Kalshi suppresses, stale Polymarket suppresses, fresh+agreeing allows, discrepancy suppresses', () => {
  assert.ok(/unavailable/.test(CST.venueGate({ venue: 'kalshi', ref: freshRef, cbPrice: 90100, strike: 90000, now: FNOW }) || ''));
  assert.ok(/stale/.test(CST.venueGate({ venue: 'poly', ref: { ...freshRef, timestamp: FNOW - 20000 }, cbPrice: 90100, strike: 90000, now: FNOW }) || ''));
  assert.strictEqual(CST.venueGate({ venue: 'poly', ref: freshRef, cbPrice: 90100, strike: 90000, now: FNOW }), null); // both above strike: agree
  assert.ok(/disagree/.test(CST.venueGate({ venue: 'poly', ref: freshRef, cbPrice: 89900, strike: 90000, now: FNOW }) || '')); // CB below, Chainlink above
  assert.strictEqual(CST.venueGate({ venue: 'cb', ref: freshRef, cbPrice: 90100, strike: 90000, now: FNOW }), null);
  assert.strictEqual(CST.venueGate({ venue: 'poly', ref: freshRef, cbPrice: 90100, strike: 0, now: FNOW }), null); // no strike: candidateStatus owns it
});
check('kalshiMarketView: live 2026-11-29 payload shape (dollar strings, dollar floor strike)', () => {
  const live = {
    ticker: 'KXBTC15M-26NOV282230-30', floor_strike: 59368.32,
    yes_bid_dollars: '0.1600', yes_ask_dollars: '0.1700', no_bid_dollars: '0.8300',
    expected_expiration_time: '2026-11-29T03:35:00Z',
  };
  const v = CST.kalshiMarketView(live);
  assert.strictEqual(v.ticker, 'KXBTC15M-26NOV282230-30');
  assert.deepStrictEqual([v.yesBidC, v.yesAskC, v.noBidC], [16, 17, 83]);
  assert.strictEqual(v.strikeDollars, 59368.32); // dollars, NOT /100 (old code would show $593.68)
  assert.strictEqual(v.expiryMs, Date.parse('2026-11-29T03:35:00Z'));
  // Legacy cents shape still accepted
  const legacy = { ticker: 'KXBTC15M-26NOV282200-00', floor_strike: 5936832, yes_bid: 16, yes_ask: 17, no_bid: 83, expiration_time: '2026-11-29T03:30:00Z' };
  const v2 = CST.kalshiMarketView(legacy);
  assert.deepStrictEqual([v2.yesBidC, v2.yesAskC, v2.noBidC], [16, 17, 83]);
  assert.strictEqual(v2.strikeDollars, 59368.32);
  assert.strictEqual(v2.expiryMs, Date.parse('2026-11-29T03:30:00Z'));
  assert.strictEqual(CST.kalshiMarketView(null), null);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
