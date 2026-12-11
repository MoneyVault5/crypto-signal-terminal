const {test}=require('node:test'),a=require('node:assert/strict');
const T=require('../btc-signal-tracker.js');
const W=Date.UTC(2026,11,11,10,0), S=W+802_000, E=W+900_000;
const rule=Array.from({length:11},(_,i)=>({id:'rule'+i,status:i<7?'confirmed':i<9?'unconfirmed':'contradictory'}));
const plan={eligible:true,setupId:'long-one',side:'UP',entry:100,invalidation:90,targets:[103,105,107],score:{score:7,grade:'A−',conditions:rule},strategyBuild:'test-engine',scoringVersion:'test-score',referenceDirection:'UP',frozenDecision:'WAIT'};
const tick=(now,spot=100,extra={})=>({now,spot,sourceAt:now-3,receivedAt:now-2,...extra});
const candle=(closedAt,close,extra={})=>({closedAt,close,...extra});
function loop(t,from,to,callback){
 for(let n=from;n<=to;n+=1_000){
  const candidates=[W+840_000].filter(x=>x<=n).map(x=>candle(x,100));
  t.observe(tick(n,callback?.(n)??100,{closed1m:candidates}));
 }
}
test('opens automatically without strike or quote and freezes all original levels, observed entry and score',()=>{
 const t=T.create(), p=structuredClone(plan);
 const [opened]=t.observe(tick(S,101),p);a.equal(opened.type,'OPEN');a.equal(opened.entry,101);a.equal(opened.conditionalEntry,100);
 a.equal(opened.horizonSource,'utc-quarter-observation');a.equal(opened.ticker,null);
 a.equal(opened.referenceDirection,'UP');a.equal(opened.frozenDecision,'WAIT');
 p.entry=99;p.targets[0]=222;p.score.conditions[0].status='unavailable';
 a.deepEqual(t.observe(tick(S+1000),p),[]);t.active()[0].targets.pop();
 a.deepEqual(t.active()[0].targets,[103,105,107]);a.equal(t.active()[0].score.conditions[0].status,'confirmed');
});
test('all hits, excursions and directional expiry use observed pre-expiry spot',()=>{
 const t=T.create();t.observe(tick(S,101),plan);
 loop(t,S+1000,E-1000,n=>n===S+2000?95:n===S+5000?103:n===S+6000?106:n===S+7000?110:102);
 const [r]=t.observe(tick(E,80));
 a.deepEqual(r.hits.map(x=>[x.target,x.timeToHitMs]),[[1,5_000],[2,6_000],[3,7_000]]);
 a.equal(r.outcome,'TP3');a.equal(r.integrity,'complete');a.equal(r.followThroughIntegrity,'complete');
 a.equal(r.mfe,9);a.equal(r.mae,6);a.equal(r.expirySpot,102);a.equal(r.expiryDirectionCorrect,true);
});
test('short targets are separate, inverted excursions and exact official contract kept only if matching quarter',()=>{
 const t=T.create(), s={...plan,setupId:'short',side:'SHORT',entry:100,invalidation:110,targets:[97,95,93],
 contract:{ticker:'KXBTC15M-26DEC111015-15',source:'kalshi',windowStart:W,windowEnd:E}};
 const [open]=t.observe(tick(S,99),s);a.equal(open.horizonSource,'official-contract-expiry');
 a.equal(open.side,'DOWN');a.equal(open.entry,99);
 loop(t,S+1000,E-1000,n=>n===S+1000?104:n===S+2000?93:101);
 const [r]=t.observe(tick(E,85));
 a.equal(r.expiryDirectionCorrect,false);a.equal(r.mae,5);a.equal(r.mfe,6);
});
test('buffer after candle boundary never scores a target over prior confirmed invalidation; detect later continuation separately',()=>{
 const t=T.create();t.observe(tick(W+837_000),plan);t.observe(tick(W+838_000,85));
 t.observe(tick(W+839_000,100));
 a.deepEqual(t.observe(tick(W+840_000,108)),[]);
 a.deepEqual(t.observe(tick(W+841_000,108,{lastClosed:candle(W+840_000,89,{knownAt:W+842_000})})),[]);
 const ev=t.observe(tick(W+842_000,108,{lastClosed:candle(W+840_000,89)}));
 a.deepEqual(ev.map(e=>e.type),['INVALIDATION']);
 loop(t,W+843_000,E-1000,()=>102);
 const [r]=t.observe(tick(E,120));
 a.equal(r.outcome,'INVALIDATED');a.deepEqual(r.hits,[]);a.equal(r.invalidationAt,W+840_000);
 a.equal(r.invalidationKnownAt,W+842_000);a.equal(r.afterFailureTargetAt,W+842_000);a.equal(r.mae,15);
});
test('valid delayed finalized close retains original touch timestamp and exposes later observation eligibility',()=>{
 const t=T.create();t.observe(tick(W+839_000),plan);
 t.observe(tick(W+840_000,103));
 const ev=t.observe(tick(W+841_000,100,{lastClosed:candle(W+840_000,100)}));
 a.equal(ev[0].type,'TARGET');a.equal(ev[0].at,W+840_000);a.equal(ev[0].knownAt,W+841_000);
});
test('an unobserved gap or stale source censors and cannot be backfilled by a later profitable price',()=>{
 const t=T.create();t.observe(tick(S),plan);
 let ev=t.observe(tick(S+11_000,110));a.equal(ev[0].outcome,'CENSORED');a.equal(ev[0].censorReason,'observation_gap');
 a.equal(ev[0].expirySpot,null);a.deepEqual(ev[0].hits,[]);
 a.equal(t.observe(tick(S+12_000),plan).length,0);
 const b=T.create();b.observe(tick(S),plan);
 ev=b.observe(tick(S+1_000,104,{integrity:{coinbase:'delayed'}}));a.equal(ev[0].followThroughIntegrity,'censored');
});
test('an already resolved target path remains scoreable if subsequent directional coverage is lost',()=>{
 const t=T.create();t.observe(tick(S),plan);t.observe(tick(S+1000,108));
 const [r]=t.observe(tick(S+20_000,110));
 a.equal(r.outcome,'TP3');a.equal(r.integrity,'complete');a.equal(r.followThroughIntegrity,'censored');a.equal(r.expiryDirectionCorrect,null);
});
test('missing or conflicting close times censor rather than post a higher target',()=>{
 const t=T.create();t.observe(tick(W+839_000),plan);
 for(let n=W+840_000;n<W+855_000;n+=1000)a.deepEqual(t.observe(tick(n,109)),[]);
 const [r]=t.observe(tick(W+855_000,110,{closed1m:[candle(W+840_000,100),candle(W+840_000,102)]}));
 a.equal(r.outcome,'CENSORED');a.equal(r.censorReason,'unverified_finalized_close');a.deepEqual(r.hits,[]);
});
test('allow distinct same-ms trades in causal ID order, never invent a retroactive touch',()=>{
 const t=T.create();t.observe(tick(S,100,{tradeId:1}),plan);
 a.equal(t.observe(tick(S,103,{tradeId:2}))[0].target,1);
 a.deepEqual(t.observe(tick(S,130,{tradeId:2})),[]);
 a.deepEqual(t.observe(tick(S-100,130,{tradeId:99})),[]);
});
test('checkpoint, exact replay, and continuous event capture agree; expiry tie not counted',()=>{
 const ts=[{input:tick(S),signal:plan}];
 for(let n=S+1000;n<=E;n+=1000)ts.push({input:tick(n,n===S+10_000?104:100,
 {closed1m:n>=W+840_000?[candle(W+840_000,100)]:[]})});
 const one=T.create(), restored=T.create();let ev=[];
 for(const {input,signal} of ts.slice(0,24))ev.push(...one.observe(input,signal));
 a.equal(restored.restore(one.checkpoint(),{now:ts[24].input.now}),true);
 for(const {input,signal} of ts.slice(24))ev.push(...restored.observe(input,signal));
 const replay=T.replay(ts);a.deepEqual(replay.events,ev);a.deepEqual(restored.records(),replay.records);
 a.equal(replay.records[0].expiryDirectionCorrect,null);
});
test('reject future and invalid geometry and do not let a new-window trade become old expiry',()=>{
 const t=T.create();a.deepEqual(t.observe(tick(S,100,{sourceAt:S+10}),plan),[]);
 a.deepEqual(t.observe(tick(S+1000),{...plan,invalidation:104}),[]);
 t.observe(tick(E-2000),plan);
 const events=t.observe(tick(E,85),{...plan,setupId:'new',entry:85,invalidation:80});
 a.deepEqual(events.map(x=>x.type),['FINAL','OPEN']);a.equal(events[0].expirySpot,100);
 a.equal(events[1].windowEnd,E+900_000);
});
