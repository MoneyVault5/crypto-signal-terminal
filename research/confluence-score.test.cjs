const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../confluence-score.js');
const now=Date.UTC(2026,11,11,12,0,5), minute=60000;
const closeAt=Math.floor(now/minute)*minute;
function bars(m,n,produce){
 const step=minute*m,end=Math.floor(now/step)*step;
 return Array.from({length:n},(_,i)=>{
  const t=(end-(n-i)*step)/1000,c=produce(i);
  return {t,final:true,o:c-1,c,h:c+2,l:c-2,v:i===n-1?2:1,availableAt:t*1000+step+100};
 });
}
const frames={
 1:{fresh:true,kind:'support',stage:'confirmed',started:now-84000,testedAt:now-82000,awayAt:now-60000,retestAt:now-30000,confirmedAt:closeAt,
    level:50000,entry:50010,invalidation:49990,opposing:50090},
 5:{fresh:true,trend:'Higher highs / higher lows'},15:{fresh:true,trend:'Higher highs / higher lows'}
};
function fixture(){
 return {now,sourceAt:now-400,receivedAt:now-200,spot:50015,frames:structuredClone(frames),lastClosed:{close:50014,closedAt:closeAt},
  pivots:{support:[49990,49920],resistance:[50095,50100]},
  frameLevels:{5:{support:[50004],resistance:[50090]},15:{support:[50010],resistance:[50100]}},
  flowShare:.40,flowEvidence:{coverageSeconds:60,buyBTC:7,sellBTC:3}, integrity:{flowReady:true,coinbase:'fresh'},
  candles:{1:bars(1,21,i=>i===20?50014:49970+i*2),5:bars(5,7,i=>i===6?50065:49900+i*3)},
  cvdHistory:Array.from({length:301},(_,i)=>({t:now-(301-i)*1000,v:i*.003}))};
}
const condition=(x,side,id)=>x[side].conditions.find(c=>c.id===id);
test('all eleven rules and grade scale have deterministic predeclared boundaries',()=>{
 assert.equal(S.rules.length,11);assert.equal(new Set(S.rules.map(x=>x.id)).size,11);
 assert.deepEqual(Array.from({length:12},(_,v)=>S.grade(v)),['D','D','D','C','C','B','B','A−','A−','A','A','A+']);
});
test('strong long is independently scored; only unsigned relative volume also confirms short',()=>{
 const r=S.score(fixture());
 assert.equal(r.version,'btc-confluence-2026-12-11a');assert.equal(r.LONG.score,11);assert.equal(r.LONG.grade,'A+');assert.equal(r.SHORT.score,1);
 assert.equal(condition(r,'SHORT','flow60').status,'contradictory'); assert.equal(condition(r,'SHORT','relativeVolume').status,'confirmed');
 assert.equal(r.LONG.geometry.entryConfirmed,true);assert.equal(r.LONG.geometry.riskReward,3);
 assert.deepEqual(r.LONG.geometry.targets,[50090,50095,50100]);assert.equal(r.SHORT.geometry,null);
});
test('short rule directions mirror long and do not need an official ticker, quote or manual entry',()=>{
 const x=fixture(),mirror=v=>100000-v;
 x.spot=mirror(x.spot);
 for(const key of ['level','entry','invalidation','opposing'])x.frames[1][key]=mirror(x.frames[1][key]);
 x.frames[1].kind='resistance';x.frames[5].trend=x.frames[15].trend='Lower highs / lower lows';
 x.frameLevels[5].resistance=[49996];
 x.frameLevels[15].resistance=[49990];
 x.pivots.support=[49905,49900];
 x.lastClosed.close=mirror(x.lastClosed.close);
 x.flowEvidence.buyBTC=3;x.flowEvidence.sellBTC=7;
 x.cvdHistory=x.cvdHistory.map(y=>({...y,v:-y.v}));
 for(const row of Object.values(x.candles).flat()){
  const lo=mirror(row.h),hi=mirror(row.l);
  Object.assign(row,{o:mirror(row.o),c:mirror(row.c),l:lo,h:hi});
 }
 const r=S.score(x);
 assert.equal(r.SHORT.geometry.entryConfirmed,true);assert.equal(r.SHORT.score,11);assert.equal(r.LONG.score,1);
});
test('stale and delayed feeds cannot award points; absent context is not contradictory evidence',()=>{
 const x=fixture();x.sourceAt=now-10001;
 let r=S.score(x); assert.equal(r.quality,'delayed');assert.equal(r.LONG.unavailable,11);assert.equal(r.LONG.geometry,null);
 x.sourceAt=now-31000;
 r=S.score(x);assert.equal(r.quality,'stale');assert.equal(r.SHORT.unavailable,11);
 const y=fixture();delete y.candles;delete y.cvdHistory;delete y.frameLevels;
 r=S.score(y);assert.equal(r.LONG.conditions.filter(z=>z.status==='unavailable').length,5);assert.equal(r.LONG.contradictory,0);
});
test('an observed retest sequence without a finalized trigger scores only the sequence',()=>{
 const x=fixture(); x.frames[1].stage='retest';x.frames[1].confirmedAt=undefined;x.lastClosed.close=50008;
 const r=S.score(x);
 assert.equal(condition(r,'LONG','executionPattern').status,'confirmed');
 assert.equal(condition(r,'LONG','close1').status,'unconfirmed');assert.equal(r.LONG.geometry.entryConfirmed,false);
});
test('as-of recomputation ignores future candles and rejects contradictory duplicate closed candles',()=>{
 const x=fixture(),r=S.score(x), future={...x.candles[1].at(-1),t:closeAt/1000,o:60000,l:59999,h:60001,c:60000,v:9999,availableAt:now+1};
 x.candles[1].push(future);
 assert.deepEqual(S.score(x),r);
 x.candles[1].push({...x.candles[1].at(-2),v:1000});
 assert.equal(condition(S.score(x),'LONG','relativeVolume').status,'unavailable');
});
test('an unavailable latest candle cannot become retrospectively available at the earlier snapshot',()=>{
 const x=fixture();x.candles[1].at(-1).availableAt=now+1;
 assert.equal(condition(S.score(x),'LONG','momentum1').status,'unavailable');
 x.candles[1].at(-1).availableAt=now;
 assert.equal(condition(S.score(x),'LONG','momentum1').status,'confirmed');
});
test('CVD scoring uses a separate gap-free window and excludes the newest minute',()=>{
 const x=fixture(),r=S.score(x);
 x.cvdHistory=x.cvdHistory.map(row=>row.t>now-minute?{...row,v:-1000}:row);
 assert.equal(condition(S.score(x),'LONG','cvd4').status,condition(r,'LONG','cvd4').status);
 x.cvdHistory=x.cvdHistory.filter(row=>!(row.t>=now-100000&&row.t<=now-96000));
 assert.equal(condition(S.score(x),'LONG','cvd4').status,'unavailable');
});
test('a passed target or invalidation forbids favorable R/R, despite other confirming evidence',()=>{
 const x=fixture();x.spot=50090;
 let r=S.score(x);assert.equal(r.LONG.geometry.riskReward,null);assert.equal(condition(r,'LONG','rewardRisk').status,'contradictory');
 x.frames[1].stage='invalid';x.spot=49975;
 r=S.score(x);assert.equal(r.LONG.geometry.entryConfirmed,false);assert.equal(condition(r,'LONG','close1').status,'contradictory');
});
test('equal or opposing thresholds do not borrow signs from the selected side',()=>{
 const x=fixture();x.flowEvidence.buyBTC=55;x.flowEvidence.sellBTC=45;
 let r=S.score(x);assert.equal(condition(r,'LONG','flow60').status,'confirmed');
 assert.equal(condition(r,'SHORT','flow60').status,'contradictory');
 x.flowEvidence.buyBTC=52;x.flowEvidence.sellBTC=48;
 r=S.score(x);assert.equal(condition(r,'SHORT','flow60').status,'unconfirmed');assert.equal(condition(r,'LONG','flow60').status,'unconfirmed');
});
