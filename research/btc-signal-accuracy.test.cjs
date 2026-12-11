const test=require('node:test');
const assert=require('node:assert/strict');
const A=require('../btc-signal-accuracy');
const W=Date.UTC(2026,11,11,18,0);
const cfg={source:'live',strategyBuild:'frozen-test',scoringBuild:'v-test'};
const hit=(target,after,price=110)=>({target,at:W+after,knownAt:W+after,price});
const record=(id,over={})=>({
 type:'FINAL',source:'live',setupId:id,side:'UP',strategyBuild:'frozen-test',scoringVersion:'v-test',openedAt:W,
 streamId:'a',windowEnd:W+900000,finalAt:W+900040,entry:100,targets:[110,120,130],invalidation:92,
 score:{score:8,grade:'A−',conditions:[{id:'flow60',status:'confirmed'},{id:'cvd4',status:'unavailable'}]},
 integrity:'complete',followThroughIntegrity:'complete',expirySpot:112,expirySpotAt:W+899400,
 outcome:'EXPIRED',mfe:14,mae:4,hits:[],marketRegime:'Trend up',references:{frozen:'UP',momentum:'DOWN'},
 ...over
});
test('empty cohorts render no percentage or inferred losses',()=>{
 const a=A.summarize([],cfg);
 assert.equal(a.setups,0);
 assert.deepEqual(a.hits[0].rate,{k:0,n:0,value:null});
 assert.deepEqual(a.breakdowns.direction.map(x=>x.label),['LONG','SHORT']);
 assert.equal(a.breakdowns.score.length,12);
});
test('provenance, duplicate uploads, unrelated builds and pending rows stay out',()=>{
 const r=record('a');
 const a=A.summarize([r,{...r,event_id:'retransmission'},record('practice',{source:'synthetic'}),record('demo',{demo:true}),
   record('other',{scoringVersion:'other'}),{...r,type:'OPEN',setupId:'pending'}],cfg);
 assert.equal(a.setups,1);assert.equal(a.duplicates,1);assert.equal(a.rejected,2);assert.equal(a.pending,1);
 assert.deepEqual(a.versions.map(x=>x.scoringBuild).sort(),['other','v-test']);
});
test('the earliest OPEN requires matching FINAL from the same stream',()=>{
 const r=record('multi'), latter={...r,streamId:'b',openedAt:r.openedAt+1000};
 const idTie=record('ambiguous');
 const a=A.summarize([{...r,type:'OPEN'},{...latter,type:'OPEN'},latter,
  {...idTie,type:'OPEN'},{...idTie,type:'OPEN',streamId:'c'},idTie],cfg);
 assert.equal(a.setups,0);assert.equal(a.pending,1);assert.equal(a.conflicting,1);
 const b=A.summarize([{...r,type:'OPEN'},r,{...latter,type:'OPEN'},latter],cfg);
 assert.equal(b.setups,1);assert.equal(b.conflicting,0);
});
test('conflicting FINAL records are excluded independent of receipt ordering',()=>{
 const r=record('a'),alt={...r,expirySpot:96};
 for(const rows of [[r,alt],[alt,r]]){
  const result=A.summarize(rows,cfg);assert.equal(result.setups,0);assert.equal(result.conflicting,1);
 }
});
test('all percentages and means carry their own observed denominator',()=>{
 const up=record('up',{hits:[hit(1,30000),hit(2,40000,120)],mfe:20,mae:2});
 const down=record('down',{side:'DOWN',invalidation:105,targets:[90],expirySpot:90,marketRegime:'Trend down',
   score:{score:3,conditions:[{id:'flow60',status:'contradictory'}]},references:{frozen:null,momentum:'DOWN'}});
 const fail=record('fail',{outcome:'INVALIDATED',invalidationAt:W+60000,invalidationKnownAt:W+61000,afterFailureTargetAt:W+90000,
   expirySpot:91,mfe:5,mae:9,references:{frozen:'DOWN',momentum:null}});
 const gap=record('gap',{outcome:'CENSORED',integrity:'censored',followThroughIntegrity:'censored',expirySpot:null,mfe:60});
 const later=record('tied',{expirySpot:100,followThroughIntegrity:'complete',mfe:null,mae:null});
 const a=A.summarize([up,down,fail,gap,later],cfg);
 assert.equal(a.setups,5);assert.equal(a.complete,4);assert.equal(a.censored,1);
 assert.deepEqual(a.directional,{k:2,n:3,value:2/3});assert.equal(a.tiesAtExpiry,1);
 assert.deepEqual(a.hits.map(x=>[x.rate.k,x.rate.n]),[[1,4],[1,3],[0,3]]);
 assert.deepEqual(a.hits[0].meanSeconds,{n:1,value:30});
 assert.deepEqual(a.failure,{k:1,n:4,value:.25});
 assert.deepEqual(a.earlyFailure,{k:1,n:4,value:.25});
 assert.deepEqual(a.postFailureTarget,{k:1,n:1,value:1});
 assert.deepEqual(a.failureSeconds,{n:1,value:61});
 assert.deepEqual(a.mfe,{n:3,value:13});
 assert.deepEqual(a.paired.frozen,{model:{k:1,n:2,value:.50},reference:{k:2,n:2,value:1}});
 assert.deepEqual(a.paired.momentum,{model:{k:2,n:2,value:1},reference:{k:1,n:2,value:.50}});
 assert.ok(a.breakdowns.condition.some(r=>r.label==='60s executed pressure · contradictory'));
 assert.ok(a.breakdowns.timeRemaining.find(r=>r.label==='10 to 15 min').setups===5);
 assert.ok(a.breakdowns.grade.find(r=>r.label==='C').setups===1);
});
test('terminal-before-gap can score primary targets, but no later path is inferred',()=>{
 const r=record('tp',{outcome:'TP3',hits:[hit(1,20000),hit(2,30000,120),hit(3,40000,130)],finalAt:W+90000,
   followThroughIntegrity:'censored',mfe:30});
 const a=A.summarize([r],cfg);
 assert.equal(a.hits[2].rate.k,1);assert.equal(a.directional.n,0);assert.equal(a.mfe.value,30);
});
test('future or old expiry spots are censored only from the directional sample',()=>{
 const near=A.summarize([record('stale',{expirySpotAt:W+889999}),record('future',{expirySpotAt:W+900001})],cfg);
 assert.equal(near.directional.n,0);assert.equal(near.hits[0].rate.n,2);
});
test('early timeout is not a safe unobserved pass; look-ahead hit and malformed geometry excluded',()=>{
 const e=record('short-window',{openedAt:W+780000});
 const l=record('look-ahead',{hits:[{target:1,at:W+60000,knownAt:W+980000,price:110}]});
 const g=record('passed',{entry:124});
 const a=A.summarize([e,l,g],cfg);
 assert.equal(a.setups,1);assert.equal(a.rejected,2);assert.equal(a.earlyFailure.n,0);
 assert.equal(a.breakdowns.timeRemaining[0].setups,1);
});
