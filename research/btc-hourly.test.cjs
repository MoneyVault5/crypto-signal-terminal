const assert=require('node:assert/strict'),test=require('node:test'),H=require('../btc-hourly');
const now=Date.parse('2026-12-13T15:12:02Z'), end=H.bucket(now)+H.HOUR;
function fixture(){
 const result={};
 for(const f of H.F){
  const t=Math.floor((now-1000)/(f*60000))*f*60-f*60;
  result[f]=Array.from({length:23},(_,i)=>{const c=79+i;return {t:t-(22-i)*f*60,c,o:c-.4,h:c+1,l:c-1,v:100,final:true};});
 }
 const bars=result[15];Object.assign(bars.at(-1),{o:101,c:102.2,h:102.5,l:100.75,v:155});
 Object.assign(result[5].at(-2),{o:101.6,h:101.7,l:100.9,c:101.1});
 Object.assign(result[5].at(-1),{o:101.05,h:101.45,l:101.02,c:101.3});
 Object.assign(result[1].at(-1),{o:101.32,c:101.39,l:101.31,h:101.43});
 return result;
}
test('hourly setup is causal, two-sided and does not require a contract',()=>{
 const history=fixture(),x={now,spot:101.4,fresh:true,history,flow:.15};
 const a=H.evaluate(x);
 assert.equal(a.entry?.direction,'LONG',JSON.stringify(a.directions));
 assert.equal(a.entry.targets.length,3);
 assert.equal(a.directions[1].scored[0].status,'Contradictory');
 assert.equal(H.evaluate({...x,flow:null}).entry,undefined);
 assert.equal(H.evaluate({...x,fresh:false}).entry,undefined);
 assert.equal(H.evaluate({...x,spot:104}).entry,undefined);
 history[1].at(-1).final=false;
 assert.equal(H.evaluate(x).entry,undefined);
});
const d={direction:'LONG',sign:1,targets:[101,102,103],invalid:99,eligible:true,key:'s',end,score:8};
const contract={ticker:'hour',close:end,book:{ticker:'hour',observedAt:now,yes:{bid:.42,ask:.46},no:{bid:.54,ask:.58}}};
test('tracker freezes levels, deduplicates, records TP1–3 and estimates sized quote P&L separately',()=>{
 const events=[],writes=[];const a=H.create({save:r=>writes.push(r),onTransition:r=>events.push(r.status)});
 assert.ok(a.open(d,100,now,contract));
 a.tick({now:now+1000,spot:101.1,fresh:true,contract});
 a.tick({now:now+1500,spot:101.12,fresh:true,contract});
 a.tick({now:now+2000,spot:102.1,fresh:true,contract});
 a.tick({now:now+3000,spot:103.1,fresh:true,contract});
 assert.deepEqual(events,['open','tp1','tp2','tp3']);
 assert.equal(a.last.invalid,99);assert.deepEqual(a.last.targets,[101,102,103]);
 assert.equal(a.last.mfe,103.1-100);
 assert.equal(a.last.paperResult,-.08);assert.ok(writes.length>=4);assert.equal(a.open(d,100,now+4000,contract),false);
});
test('stale, crossed, mismatched or absent quotes never generate simulated fills',()=>{
 assert.ok(H.quote(contract,now));assert.equal(H.quote(contract,now+12001),null);
 assert.equal(H.quote({...contract,ticker:'other'},now),null);
 assert.equal(H.quote({...contract,book:{...contract.book,yes:{bid:.6,ask:.5}}},now),null);
 const a=H.create();a.open(d,100,now);a.tick({now:now+10,spot:99,fresh:true});
 assert.equal(a.last.status,'invalidated');assert.equal(a.last.paperResult,null);assert.equal(H.summarize(a.rows).failedBreakout,1);
});
test('no late price can fill a target; missing paths and early exits are separate',()=>{
 const a=H.create();a.open(d,100,now);
 a.tick({now:now+60000,spot:101,fresh:true,gap:true});
 assert.equal(a.last.status,'censored');assert.equal(H.summarize(a.rows).valid,0);
 a.open({...d,key:'z'},100,now);
 a.tick({now:end-120000,spot:100.25,fresh:true});
 assert.equal(a.last.status,'time-exit');assert.equal(H.summarize(a.rows).earlyPositive,1);
 a.open({...d,key:'w'},100,now);
 a.tick({now:end,spot:105,fresh:true});
 assert.equal(a.last.status,'hour-end');assert.equal(a.last.exit,null);assert.equal(a.last.hits.length,0);
});
test('a four-hour candle requires all four finalized UTC one-hour components',()=>{
 const a=Array.from({length:4},(_,i)=>({t:14400+i*3600,o:i,l:i-1,h:i+7,c:i+2,v:i,final:true}));
 assert.deepEqual(H.aggregate(a,4),[{t:14400,o:0,l:-1,h:10,c:5,v:6,final:true}]);
 assert.deepEqual(H.aggregate(a.filter((_,i)=>i!==2),4),[]);
 a[3].final=false;assert.deepEqual(H.aggregate(a,4),[]);
});
