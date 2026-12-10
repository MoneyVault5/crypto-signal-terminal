'use strict';
const test=require('node:test'), a=require('node:assert/strict');
const {captureDecision,simulateRoundTrip,summarize}=require('./btc-paper-validation');
const started=1796853600000, expiresAt=started+900000, ticker='KXBTC15M-26DEC092100-00', build='decision-validation-2026-12-09a';
const quote=(receivedAt, bid=.43, ask=.47, quantity=10)=>({
  ticker,receivedAt,exchangeAt:null,integrity:'valid',sides:{UP:{bid:{price:bid,quantity},ask:{price:ask,quantity}},
    DOWN:{bid:{price:1-ask,quantity},ask:{price:1-bid,quantity}}}
});
const decision=(ex={})=>captureDecision({source:'live',strategyBuild:build,decisionId:'decision-1',setupId:'setup-1',decidedAt:started,ticker,
  strike:95000,expiresAt,spot:95030,status:'ENTER_NOW',side:'UP',quote:quote(started-500),marketRegime:'trend',...ex});
const sim=(signal=decision(),ex={})=>simulateRoundTrip({signal,quantity:2,feeSchedule:'fixture-fees',fee:({action})=>action==='settlement'?0:.03,
  exit:{kind:'quote',at:started+5000,quote:quote(started+4500,.64,.65),falseEntry:false},...ex});
test('captures only allowed evidence and preserves target slot numbering',()=>{
  const original={bid:{price:.43,quantity:10},ask:{price:.47,quantity:10}};
  const captured=decision({targets:[95100,null,95200],authToken:'private',flow:{netShare:-.13},quote:{...quote(started-500),sides:{UP:original}}});
  original.ask.price=.99; a.equal(captured.quote.sides.UP.ask.price,.47);
  a.equal(captured.authToken,undefined);a.equal(captured.flow.netShare,-.13);a.deepEqual(captured.targets,[95100,null,95200]);
  a.equal(captured.quoteAgeMs,500);
});
test('cannot include a quote from the future or another contract',()=>{
  for(const q of [quote(started+1),{...quote(started-500),ticker:ticker+'X'},{...quote(started-500),exchangeAt:started}])
    a.equal(decision({quote:q}).quote,null);
});
test('same-time ask, later bid, quantity and both fees determine paper P&L',()=>{
  const r=sim();
  a.equal(r.scored,true);a.equal(r.entry.price,.47);a.equal(r.exit.price,.64);a.equal(r.fees,.06);a.ok(Math.abs(r.net-.28)<1e-10);
  const s=sim(decision(),{slippagePerContract:.01}); a.ok(Math.abs(s.net-.24)<1e-10);
});
test('rejects stale, one tick in the future, unverified, crossed and thin entry quotes',()=>{
  for(const entryQuote of [quote(started-2001),quote(started+1),{...quote(started-500),integrity:'unverified'},
    quote(started-500,.48,.47),quote(started-500,.43,.47,1)])
    a.equal(sim(decision(),{entryQuote}).reason,'entry_quote_unusable');
});
test('rejects missing fee and integrity failures instead of scoring optimistic defaults',()=>{
  a.equal(sim(decision(),{fee:undefined}).reason,'cost_or_size_unknown');
  a.equal(sim(decision(),{fee:()=>NaN}).reason,'fee_unknown');
  a.equal(sim(decision({integrityFlags:['trade_gap']})).reason,'signal_integrity_unverified');
  a.equal(sim(decision({status:'ENTER_AT'})).reason,'invalid_signal');
});
test('requires exact official settlement and never uses spot as proxy',()=>{
  const final={kind:'settlement',ticker,official:true,outcome:'UP',strike:95000,publishedAt:expiresAt+400};
  a.ok(Math.abs(sim(decision(),{exit:final}).net-1.03)<1e-10);
  for(const patch of [{strike:95001},{official:false},{publishedAt:expiresAt-1},{ticker:ticker+'X'},{outcome:null}])
    a.equal(sim(decision(),{exit:{...final,...patch}}).reason,'official_settlement_unavailable');
});
test('does not score stale exits, sales after expiry, or absent outcomes',()=>{
  a.equal(sim(decision(),{exit:null}).reason,'exit_unobserved');
  a.equal(sim(decision(),{exit:{kind:'quote',at:expiresAt,quote:quote(expiresAt-500)}}).reason,'invalid_exit_time');
  a.equal(sim(decision(),{exit:{kind:'quote',at:started+4000,quote:quote(started+1000)}}).reason,'exit_quote_unusable');
});
test('segregates actual and fixture inputs; computes sample measures chronologically',()=>{
  const w=sim(),loss={...w,decisionId:'b',endedAt:w.endedAt+100,net:-.5,falseEntry:true,marketRegime:'range'};
  const recovery={...w,decisionId:'c',endedAt:w.endedAt+200,net:.1,falseEntry:null};
  const fixture={...w,decisionId:'d',source:'synthetic',net:100};
  const unscored={...w,decisionId:'e',scored:false};
  const r=summarize([recovery,w,w,loss,fixture,unscored],{source:'live',strategyBuild:build});
  a.equal(r.n,3);a.equal(r.attempts,4);a.equal(r.unscored,1);a.equal(r.realizedMaxDrawdown,.5);
  a.equal(r.winRate,2/3);a.equal(r.falseEntryRate,.5);a.equal(r.falseEntryN,2);
  a.equal(r.byMarketRegime.range.losses,1);a.equal(r.byMarketRegime.trend.n,2);
  a.equal(summarize([w],{source:'synthetic',strategyBuild:build}).winRate,null);
});

test('server book receipt age is distinct from browser receipt and exchange time',()=>{
  const q={...quote(started-500),bookReceiptAt:started-1500};
  a.equal(decision({quote:q}).quoteAgeMs,1500);
  a.equal(decision({quote:q}).quote.bookReceiptAt,started-1500);
  a.equal(decision({quote:q}).quote.exchangeAt,null);
  a.equal(sim(decision(),{entryQuote:{...q,bookReceiptAt:started-2001}}).reason,'entry_quote_unusable');
  a.equal(decision({quote:{...q,bookReceiptAt:started-100}}).quote,null);
  a.equal(decision({quote:{...q,receivedAt:started+10}}).quote,null);
});

test('sub-cent floating-point noise is not counted as a paper win',()=>{
  const r=sim(decision(),{quantity:1,fee:()=>.01,exit:{kind:'quote',at:started+5000,quote:quote(started+4500,.49,.51)}});
  a.equal(r.net,0);
  const x=summarize([r],{source:'live',strategyBuild:build});a.equal(x.breakeven,1);a.equal(x.wins,0);
});
