'use strict';
const test=require('node:test'), a=require('node:assert/strict');
const {captureDecision}=require('../btc-paper-validation');
const {evaluateJournal,estimatedStandardTakerFee,FEE_BUILD}=require('./evaluate-decision-journal');
const WINDOW=900000, w=Math.floor(1796853600000/WINDOW)*WINDOW, ticker='KXBTC15M-26DEC092100-00', build='decision-validation-2026-12-09a';
function q(t,bid=.40,ask=.47){return {ticker,receivedAt:t-400,bookReceiptAt:t-650,integrity:'valid',sides:{UP:{bid:{price:bid,quantity:5},ask:{price:ask,quantity:5}},DOWN:{bid:{price:1-ask,quantity:5},ask:{price:1-bid,quantity:5}}}}}
function e(sequence,status,t,opts={}){
  const x={sequence,status,mode:'model',setup:1,observedAtMs:t,side:'UP',ticker,strike:95000,windowStartMs:w,windowEndMs:w+WINDOW,...opts};
  x.evidence=captureDecision({source:opts.source??'live',strategyBuild:build,decisionId:'fixture-'+sequence,setupId:'s1',
    decidedAt:x.observedAtMs,status:x.status,side:x.side,ticker:x.ticker,strike:x.strike,expiresAt:x.windowEndMs,
    spot:opts.spot??95012,quote:opts.quote===undefined?q(t):opts.quote,integrityFlags:opts.flags,marketRegime:'trending'});
  return x;
}
function snap(events,runId='r1'){return {payload:{decisionResearch:{version:2,strategyBuild:build,source:'browser',runId,events}}};}
const start=e(1,'ENTER_NOW',w+60000), tp=e(2,'EXIT_TP_NOW',w+90000,{targetHit:1,quote:q(w+90000,.65,.67)});
const settlement={window_start:new Date(w).toISOString(),window_end:new Date(w+WINDOW).toISOString(),ticker,strike:'95000.00',
  published_at:new Date(w+WINDOW+200).toISOString(),conflicted:false,outcome:'UP'};
const fees={id:FEE_BUILD,quote:estimatedStandardTakerFee,appliesTo:()=>true};
const evalJ=(snapshots=[snap([start,tp])],settlements=[settlement],other={})=>evaluateJournal({snapshots,settlements,strategyBuild:build,fromMs:w,toMs:w+WINDOW,fees,...other});
test('true fee estimate requires exact ticker, applies conservative cash rounding and no settlement fee',()=>{
  for(const [action,quantity,price,want] of [['buy',1,.50,.02],['buy',100,.50,1.75],['sale',1,.65,.02],['buy',1,.501,.019],['settlement',1,1,0]])
    a.ok(Math.abs(estimatedStandardTakerFee({action,quantity,price,ticker})-want)<1e-9);
  a.ok(Number.isNaN(estimatedStandardTakerFee({action:'buy',quantity:1,price:.50,ticker:'another'})));
});
test('selects first captured model entry only, deduplicates transport, and follows first model target',()=>{
  const manual=e(3,'MARK_TAKEN',w+91000,{mode:'manual'});
  const second=e(1,'ENTER_NOW',w+65000,{side:'DOWN'});
  const r=evalJ([snap([start]),snap([start,tp,manual]),snap([second],'r2')]);
  a.equal(r.coverage.eligible,1);a.equal(r.coverage.repeatedWindows,1);a.equal(r.coverage.dupeRows,1);
  a.equal(r.direction.accuracy,1);a.equal(r.direction.paired.baselineCorrect,1);a.equal(r.direction.edgeVerified,false);
  a.equal(r.outcomes.TP1,1);a.equal(r.outcomes.falseEntryRate,0);a.equal(r.paper.n,1);a.ok(Math.abs(r.paper.net-.14)<1e-9);
});
test('exact pilot label independently of quotes; conflicting window, strike or outcome is not inferred',()=>{
  for(const row of [{...settlement,strike:95001},{...settlement,window_start:new Date(w-WINDOW).toISOString()},{...settlement,conflicted:true}])
    a.equal(evalJ([snap([start,tp])],[row]).direction.n,0);
  a.equal(evalJ([snap([start,tp])],[settlement,{...settlement,outcome:'DOWN'}]).direction.n,0);
  const r=evalJ([snap([e(1,'ENTER_NOW',w+60000,{quote:null}),tp])]);
  a.equal(r.direction.n,1);a.equal(r.paper.n,0);a.equal(r.paper.unscoredByReason.entry_quote_unusable,1);
});
test('unknown first entry never promotes later signal in same window',()=>{
  const first={...start,evidence:null};const r=evalJ([snap([first]),snap([e(1,'ENTER_NOW',w+65000)],'r2')]);
  a.equal(r.coverage.legacyTransitions,1);a.equal(r.coverage.eligible,0);
});
test('paper expiry uses only explicit observed expiry and matching settlement; no fallback after missing TP bid',()=>{
  const expiry=e(2,'EXPIRED',w+WINDOW+100,{quote:null});
  const r=evalJ([snap([start,expiry])]);
  a.equal(r.outcomes.expired,1);a.equal(r.paper.n,1);a.ok(Math.abs(r.paper.net-.51)<1e-9);
  const missingBid=e(2,'EXIT_TP_NOW',w+90000,{targetHit:1,quote:null});
  a.equal(evalJ([snap([start,missingBid])]).paper.unscoredByReason.exit_quote_unusable,1);
  a.equal(evalJ([snap([start])]).paper.unscoredByReason.exit_unobserved,1);
});
test('journal sequence gaps invalidate exit classification; observed failures have their own denominator',()=>{
  const failed=e(2,'EXIT_SETUP_FAILED',w+90000,{quote:null});
  const r=evalJ([snap([start,failed])]);a.equal(r.outcomes.failure,1);a.equal(r.outcomes.falseEntryRate,1);
  a.equal(r.paper.n,0);
  const gap=e(3,'EXIT_SETUP_FAILED',w+90000);
  const rg=evalJ([snap([start,gap])]);a.equal(rg.outcomes.unknown,1);a.equal(rg.outcomes.falseEntryRate,null);
});
test('never mixes metadata fixtures, real signals, unknown contracts or unverified fees',()=>{
  const fixture=e(1,'ENTER_NOW',w+60000,{source:'synthetic'});a.equal(evalJ([snap([fixture])]).coverage.eligible,0);
  a.equal(evalJ([snap([fixture])],[settlement],{source:'synthetic'}).coverage.eligible,1);
  a.equal(evalJ(undefined,undefined,{fees:null}).paper.unscoredByReason.cost_or_size_unknown,1);
  const bad=e(1,'ENTER_NOW',w+60000,{flags:['missing_trade_ids']});
  a.equal(evalJ([snap([bad])]).coverage.integrityExcluded,1);
});

test('scores production evidence envelope with matching relay receipt and same-time spot',()=>{
  const wire=(original,changes={})=>({...original,spot:95012,entryPrice:95005,targets:[95042],invalidationPrice:94995,
    evidence:{version:1,decisionAt:original.observedAtMs,release:'paper-release-a',
      quote:{...original.evidence.quote,windowStart:w,strike:95000,relayAt:original.observedAtMs-650},
      integrity:{quality:'fresh',flowReady:true},frames:{15:{trend:'trending'}},...changes}});
  const r=evalJ([snap([wire(start),wire(tp)])]);a.equal(r.coverage.eligible,1);a.equal(r.paper.n,1);a.equal(r.paper.byMarketRegime.trending.n,1);
  const bad=wire(start);bad.evidence.quote.windowStart=w-WINDOW;
  a.equal(evalJ([snap([bad,wire(tp)])]).paper.unscoredByReason.entry_quote_unusable,1);
  const gap=wire(start,{integrity:{quality:'fresh',flowReady:false}});
  a.equal(evalJ([snap([gap,wire(tp)])]).coverage.integrityExcluded,1);
});
