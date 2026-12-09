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

console.log('directional backtest tests passed');

