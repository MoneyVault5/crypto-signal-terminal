import {backtest} from './directional-backtest.mjs';

const base=Date.UTC(2026,11,1), w=900000, iso=t=>new Date(t).toISOString();
const snapshots=[], outcomes=[];
for(let i=0;i<80;i++){
 const t=base+i*w, even=i%2===0;
 snapshots.push({received_at:iso(t+179500),payload:{source:'Coinbase BTC-USD',targetWindow:iso(t),timestamp:iso(t+179000),targetSource:'kalshi',spot:even?50100:49900,strike:50000,tradeAgeSeconds:1,flow:{coverageSeconds:60,buyBTC:even?9:1,sellBTC:even?1:9}}});
 outcomes.push({venue:'kalshi',series:'KXBTC15M',ticker:'KXBTC15M-26DEC010000-00',windowStart:iso(t),windowEnd:iso(t+w),publishedAt:iso(t+w+1000),strike:50000,outcome:even?'UP':'DOWN',final:true});
}
const eq=(x,y,label)=>{if(JSON.stringify(x)!==JSON.stringify(y))throw Error(label+' expected '+y+' got '+x)};
eq(backtest([],[]).status,'Insufficient out-of-sample evidence','empty gate');
const b=backtest(snapshots,outcomes);eq(b.testWindows,40,'40 prior windows');eq(b.strategy.accuracy,1,'synthetic direction');eq(b.strategy.coverage,1,'synthetic coverage');
function mutate(f,g){const a=JSON.parse(JSON.stringify(snapshots)),o=JSON.parse(JSON.stringify(outcomes));f(a,o);return g(backtest(a,o));}
eq(mutate((a,o)=>a[0].received_at=iso(base+181000),x=>x.eligibleWindows),79,'late receipt excluded');
eq(mutate((a,o)=>a[0].payload.targetSource='manual override',x=>x.eligibleWindows),79,'manual strike excluded');
eq(mutate((a,o)=>a[0].payload.strike=50001,x=>x.eligibleWindows),79,'mismatched actual strike excluded');
eq(mutate((a,o)=>a[0].payload.tradeAgeSeconds=6,x=>x.eligibleWindows),79,'stale spot excluded');
eq(mutate((a,o)=>o[0].publishedAt=iso(base+500000),x=>x.eligibleWindows),79,'nonfinal timestamp excluded');
eq(mutate((a,o)=>{o[39].publishedAt=iso(base+41*w+100000);},x=>x.predictions[0].training),41,'future-settled label excludes first test');
eq(mutate((a,o)=>o.push({...o[1],outcome:'UP'}),x=>x.eligibleWindows),79,'conflicting labels excluded');
eq(mutate((a,o)=>{a[79].payload.spot=50000;a[79].payload.flow.buyBTC=2;a[79].payload.flow.sellBTC=2;},x=>x.predictions.at(-1).pred),'WAIT','abstain on weak features');


const freeze=iso(base+50*w), held=(a,o)=>backtest(a,o,{holdoutStartsAt:freeze}),h=held(snapshots,outcomes);
eq(h.developmentWindows,49,'preceding window settled after cutoff, so excluded');
eq(h.testWindows,30,'only holdout tests');
eq(h.predictions.at(-1).training,49,'no holdout labels in training');
eq(h.calibration.estimatedCalls,30,'estimates supported by development');
eq(h.strategy.falseSignals,0,'false calls');
const flipped=outcomes.map((r,i)=>i>=50?{...r,outcome:r.outcome==='UP'?'DOWN':'UP'}:r), h2=held(snapshots,flipped);
eq(h2.predictions.map(x=>[x.pred,x.estimatedCorrect,x.threshold]),h.predictions.map(x=>[x.pred,x.estimatedCorrect,x.threshold]),'no holdout outcome leakage');
eq(h2.strategy.falseSignals,30,'count false calls');eq(h2.strategy.byDirection.UP.falseSignals,15,'count false calls by side');
if(h2.calibration.brierScore<.9)throw Error('calibration scoring');
const unseen=snapshots.map((r,i)=>i>=50?r:{...r,payload:{...r.payload,spot:i%2===0?50037.5:49962.5}});
eq(held(unseen,outcomes).calibration.estimatedCalls,0,'unsupported band confidence suppressed');
const late=outcomes.map((r,i)=>i===48?{...r,publishedAt:iso(base+51*w)}:r);
eq(held(snapshots,late).developmentWindows,48,'unpublished training labels excluded');

console.log('directional holdout tests passed');

