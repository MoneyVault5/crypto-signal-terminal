(function (root) {
  'use strict';
  const STATUSES = new Set(['WAIT','ENTER_AT','ENTER_NOW','EXIT_TP_NOW','EXIT_SETUP_FAILED','REVERSAL','EXPIRED','STALE','HOLD','NO_ENTRY','MARK_TAKEN','MARK_CLEARED']);
  const num = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
  const integer = (value, cap) => Number.isSafeInteger(value) && value > 0 && value <= cap ? value : null;
  const label = value => String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  function epoch(value) {
    if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) value = Date.parse(value);
    if (!Number.isFinite(value)) return null;
    if (value >= 1000000000 && value < 10000000000) value *= 1000;
    return Number.isSafeInteger(value) && value >= 1000000000000 && value <= 4102444800000 ? value : null;
  }
  function create(opts = {}) {
    const capacity = integer(opts.capacity, 256) || 96;
    const maxBatch = Math.min(capacity, integer(opts.maxBatch, 48) || 16);
    const runId = opts.runId || root.crypto?.randomUUID?.() || Array.from(root.crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('');
    let buffer = [], sequence = 0, setupSequence = 0;
    const previous = new Map();
    let highestPrepared = 0, oldestDiscarded = 0, overflowTotal = 0, clearedTotal = 0;
    const setupTokens = new Map();
    function observe(input, now = Date.now()) {
      if (!input || !epoch(now) || typeof now !== 'number' || now < 1000000000000) return false;
      const status = label(input.status);
      if (!STATUSES.has(status)) return false;
      const rawSide = label(input.side);
      const side = ['UP','LONG','BULLISH'].includes(rawSide) ? 'UP' : ['DOWN','SHORT','BEARISH'].includes(rawSide) ? 'DOWN' : null;
      const f = Number(String(input.sourceFrame ?? '').toLowerCase().replace(/m$/,''));
      const timeframeMinutes = [1,5,15].includes(f) ? f : null;
      const rawKey = typeof input.setupId === 'string' || typeof input.setupId === 'number' ? String(input.setupId).slice(0,160) : '';
      // The engine's raw setup identifier never leaves this closure.
      if (rawKey && !setupTokens.has(rawKey)) {
        if (setupTokens.size >= 128) setupTokens.delete(setupTokens.keys().next().value);
        setupTokens.set(rawKey, ++setupSequence);
      }
      const setup = rawKey ? setupTokens.get(rawKey) : null;
      const hit = Number(String(input.targetHit ?? '').toUpperCase().replace(/^TP/,''));
      const targetHit = status === 'EXIT_TP_NOW' && [1,2,3].includes(hit) ? hit : null;
      const mode = ['panel','model','manual'].includes(input.mode) ? input.mode : 'panel';
      const windowStartMs = epoch(input.windowStartMs), windowEndMs = epoch(input.windowEndMs);
      const ticker = typeof input.ticker === 'string' && /^KXBTC15M-[A-Z0-9]+-\d{2}$/.test(input.ticker) &&
        windowStartMs && windowStartMs % 900000 === 0 && windowEndMs === windowStartMs+900000 && num(input.strike)
        ? input.ticker : null;
      const strength = ['Strong','Moderate','Limited','Unavailable'].includes(input.strength) ? input.strength : null;
      const targets = Array.isArray(input.targets) ? input.targets.slice(0,3).map(num).filter(v=>v!==null) : [];
      const stream = mode==='panel' ? mode : mode+':'+(setup??'');
      const key = JSON.stringify([status,setup,side,timeframeMinutes,targetHit,ticker]);
      if (key === previous.get(stream)) return false;
      previous.delete(stream);
      if(previous.size>=256)previous.delete(previous.keys().next().value);
      previous.set(stream,key);
      if (buffer.length >= capacity) {
        const lost = buffer.shift(); oldestDiscarded = lost.sequence; overflowTotal++;
      }
      const seq=++sequence;
      let evidence=null;
      try {
        const raw=typeof input.evidence==='function'?input.evidence({decisionId:runId+':'+seq,setupId:setup?runId+':s'+setup:null}):null;
        if(raw&&raw.version===1){const packed=JSON.stringify(raw);if(packed.length<=6500)evidence=Object.freeze(JSON.parse(packed));}
      }catch{}
      buffer.push(Object.freeze({
        sequence: seq,
        ...(evidence?{decisionId:runId+':'+seq,evidence}:{}),
        observedAtMs: now,
        status, mode, setup, side, timeframeMinutes, targetHit, strength,
        ticker, windowStartMs:ticker?windowStartMs:null, windowEndMs:ticker?windowEndMs:null, strike:ticker?num(input.strike):null,
        targets:Object.freeze(targets), markSpot:num(input.markSpot),
        sourceAtMs:epoch(input.sourceAtMs), receivedAtMs:epoch(input.receivedAtMs),
        entryPrice: num(input.entryPrice),
        targetPrice: num(input.targetPrice),
        invalidationPrice: num(input.invalidationPrice),
        spot: num(input.spot),
        candleCloseAtMs: epoch(input.candleCloseAt)
      }));
      return true;
    }
    function prepare(maxBytes=Number.POSITIVE_INFINITY) {
      const events=[];
      let used=430;
      const length=row=>new TextEncoder().encode(JSON.stringify(row)).length*1.10+75;
      for(const event of buffer.slice(0,maxBatch)){
        let candidate=event, cost=length(candidate);
        if(used+cost>maxBytes&&events.length===0&&event.evidence){
          const {evidence,...rest}=event;
          candidate={...rest,evidenceOmitted:'snapshot_budget'};
          cost=length(candidate);
        }
        if(used+cost>maxBytes)break;
        events.push(candidate);used+=cost;
      }
      const throughSequence = events.at(-1)?.sequence ?? 0;
      highestPrepared = Math.max(highestPrepared,throughSequence);
      return {
        version:2, strategyBuild:opts.strategyBuild==='decision-validation-2026-12-09a'?opts.strategyBuild:null, source:'browser', runId, throughSequence, overflowTotal, clearedTotal,
        latestDiscardedSequence:oldestDiscarded, pendingAfterBatch:buffer.length-events.length,
        events
      };
    }
    function acknowledge(prepared) {
      if (!prepared || prepared.runId !== runId || !Number.isSafeInteger(prepared.throughSequence) ||
        prepared.throughSequence < 1 || prepared.throughSequence > highestPrepared) return false;
      buffer = buffer.filter(event => event.sequence > prepared.throughSequence);
      return true;
    }
    function clear() {
      if (buffer.length) oldestDiscarded = buffer.at(-1).sequence;
      clearedTotal += buffer.length;
      buffer = []; previous.clear(); setupTokens.clear();
    }
    function stats() { return { pending:buffer.length, overflow:overflowTotal, cleared:clearedTotal }; }
    return Object.freeze({observe,prepare,acknowledge,clear,stats});
  }
  const api = Object.freeze({create});
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BTCDecisionJournal = api;
})(globalThis);
