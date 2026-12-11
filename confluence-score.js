/* Pure experimental BTC confluence scoring. It does not enable orders, gate the frozen
   strategy, consume Kalshi quotes, or estimate a probability. */
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BTCConfluence=api;
})(globalThis,function(){
'use strict';
const VERSION='btc-confluence-2026-12-11a';
const MINUTE=60000;
const C='confirmed',U='unconfirmed',X='contradictory',NA='unavailable';
const FRESH=10000, STALE=30000;
const f=Number.isFinite, price=x=>f(x)&&x>0;
const RULES=Object.freeze([
 ['trend15','15m trend','swing structure','Last two confirmed swing highs and last two confirmed swing lows both rise for LONG or both fall for SHORT. An existing pivot is confirmed only after two subsequent closed bars. Mixed swings do not score.'],
 ['structure5','5m structure','swing structure','Same two-high/two-low swing test on 5m closes. A shorter structure sample is complementary context, not independent from the 15m trend.'],
 ['close1','1m entry close','retest setup','The latest finalized 1m close must occur after the retest and be on the favorable side of the conditional entry edge. The recorded confirmation must be at most 90s old; the latest close at most 85s old. A wick or an invalidating close does not qualify.'],
 ['level','Support / resistance','swing structure','The tracked 1m support (LONG) or resistance (SHORT) must be within max($2, 0.015% of the level) of a same-side pre-existing 5m or 15m pivot displayed at the decision. This tests location, not the retest candle.'],
 ['flow60','60s executed pressure','executed flow','Over a continuous 60s Coinbase trade window, (aggressive buy BTC minus aggressive sell BTC) divided by total executed BTC must be ≥ +10% for LONG or ≤ −10% for SHORT. Coinbase maker side is inverted.'],
 ['cvd4','Earlier 4m CVD','executed flow','Cumulative aggressive buy minus sell BTC must rise by at least 0.25 BTC for LONG or fall by at least 0.25 BTC for SHORT across the previous 4 minutes, excluding the latest 60s. Same-session receipt samples only; endpoints within 4s, no internal sample gap above 3s, with 1s reserved to avoid partly overlapping samples.'],
 ['break5','5m structural break','price action','Latest finalized 5m close exceeds the highest high of the previous six full 5m bars (LONG) or falls below their lowest low (SHORT). The previous close is inside that range, so this is a new break proxy, not a confirmed trend reversal.'],
 ['relativeVolume','1m relative volume','activity','Latest finalized 1m volume divided by the mean volume of the previous 20 contiguous finalized 1m bars must be at least 1.25×. This is unsigned activity evidence and can confirm for both sides; it gives no directional advantage.'],
 ['momentum1','1m directional momentum','price action','The close change over three minutes immediately before the latest finalized 1m candle must be at least 0.75× the mean high–low range of the preceding 14 1m bars (excluding the latest candle), in the evaluated direction. The trigger candle is not used.'],
 ['executionPattern','Retest sequence','retest setup','The same fixed 1m zone was tested, price moved away by two zone half-widths, then returned to it at least two seconds later. A recorded approach/test/departure alone is not enough. This pattern can score before an entry candle closes.'],
 ['rewardRisk','Spot reward / risk','geometry','Distance from the worse of current spot and conditional entry to the first genuine opposing pivot divided by distance to invalidation must be ≥1.0×. Disqualify the geometry if the target has been passed or spot is at/beyond invalidation. This is not Kalshi pay-off or a fill.']
].map(([id,label,group,definition])=>Object.freeze({id,label,group,definition})));
const ruleMap=Object.fromEntries(RULES.map(x=>[x.id,x]));
const directionOf=kind=>kind==='support'?1:kind==='resistance'?-1:0;
const signTrend=t=>/^higher highs\s*\/\s*higher lows/i.test(t??'')?1:/^lower highs\s*\/\s*lower lows/i.test(t??'')?-1:0;
const grade=s=>s===11?'A+':s>=9?'A':s>=7?'A−':s>=5?'B':s>=3?'C':'D';
const px=p=>price(p)?'$'+p.toFixed(2):'unavailable';
const fmt=(x,n=2)=>x.toFixed(n);
function dataState(x){
 const {now,sourceAt,receivedAt}=x??{};
 if(![now,sourceAt,receivedAt].every(f)||sourceAt<=0||receivedAt<=0||
    now-sourceAt< -1000||now-receivedAt< -1000||sourceAt-receivedAt>1000)return 'stale';
 const age=Math.max(now-sourceAt,now-receivedAt);
 if(age>STALE||x.integrity?.coinbase==='stale'||x.integrity?.coinbase==='unavailable')return 'stale';
 if(age>FRESH||x.integrity?.coinbase==='delayed')return 'delayed';
 return price(x.spot)?'fresh':'unavailable';
}
function candles(x,m,n){
 const step=m*MINUTE, end=Math.floor(x.now/step)*step, raw=x.candles?.[m];
 if(!x.frames?.[m]?.fresh||!Array.isArray(raw))return null;
 const by=new Map();
 for(const row of raw){
  const start=row?.t*1000;
  if(row?.final!==true||!Number.isSafeInteger(start)||start%step||start<end-step*n||start>=end||
    (row.availableAt!==undefined&&(!f(row.availableAt)||row.availableAt>x.now||row.availableAt<start+step))||
    ![row.o,row.h,row.l,row.c].every(price)||row.l>Math.min(row.o,row.c)||row.h<Math.max(row.o,row.c)||!f(row.v)||row.v<0)continue;
  if(by.has(start))return null;
  by.set(start,row);
 }
 if(by.size!==n)return null;
 return [...by.entries()].sort((a,b)=>a[0]-b[0]).map(a=>a[1]);
}
function earlierCvd(x){
 const points=x.cvdHistory;
 if(!Array.isArray(points)||points.length<2||x.integrity?.flowReady===false)return null;
 const a=x.now-5*MINUTE,b=x.now-MINUTE;
 const accepted=points.filter(p=>f(p?.t)&&f(p?.v)&&p.t>=a-4000&&p.t<=b-1000);
 const first=accepted.findLastIndex(p=>p.t<=a-1000),last=accepted.length-1;
 if(first<0||last<=first||accepted[last].t<b-4000)return null;
 for(let i=first+1;i<=last;i++){
  const gap=accepted[i].t-accepted[i-1].t;
  if(gap<=0||gap>3000)return null;
 }
 return accepted[last].v-accepted[first].v;
}
function orderedPattern(q,now){
 return [q?.started,q?.testedAt,q?.awayAt,q?.retestAt].every(f)&&
   q.started<=q.testedAt&&q.testedAt<q.awayAt&&q.awayAt+2000<=q.retestAt&&q.retestAt<=now;
}
function geometry(x,dir,q){
 if(directionOf(q?.kind)!==dir||!price(q.entry)||!price(q.invalidation)||(q.entry-q.invalidation)*dir<=0)return null;
 const levels=dir===1?x.pivots?.resistance:x.pivots?.support;
 const targets=[q.opposing,...(Array.isArray(levels)?levels:[])]
  .filter(v=>price(v)&&(v-q.entry)*dir>0).sort((a,b)=>(a-b)*dir)
  .filter((v,i,a)=>i===0||Math.abs(v-a[i-1])>=.01).slice(0,3);
 const close=x.lastClosed, start=q.started??x.setupStartedAt;
 const invalidated=q.stage==='invalid'||(price(close?.close)&&f(close?.closedAt)&&f(q.testedAt)&&close.closedAt>q.testedAt&&close.closedAt<=x.now&&(close.close-q.invalidation)*dir<0);
 const entryConfirmed=!invalidated&&orderedPattern(q,x.now)&&q.stage==='confirmed'&&Number.isSafeInteger(q.confirmedAt)&&
  q.confirmedAt%MINUTE===0&&q.confirmedAt>q.retestAt&&q.confirmedAt<=x.now&&x.now-q.confirmedAt<=90000&&
  price(close?.close)&&Number.isSafeInteger(close?.closedAt)&&close.closedAt%MINUTE===0&&
  close.closedAt>=q.confirmedAt&&close.closedAt===Math.floor(x.now/MINUTE)*MINUTE&&x.now-close.closedAt<=85000&&
  (close.close-q.entry)*dir>=0;
 const reference=price(x.spot)?((x.spot-q.entry)*dir>=0?x.spot:q.entry):null;
 const risk=reference===null?NaN:(reference-q.invalidation)*dir,reward=reference===null?NaN:(targets[0]-reference)*dir;
 const riskReward=!invalidated&&price(x.spot)&&(x.spot-q.invalidation)*dir>0&&risk>0&&reward>0?reward/risk:null;
 return Object.freeze({entry:q.entry,invalidation:q.invalidation,targets:Object.freeze(targets),confirmedAt:f(q.confirmedAt)?q.confirmedAt:null,setupStartedAt:f(start)?start:null,
   entryConfirmed,invalidated,riskReward});
}
const mk=(id,status,explanation)=>Object.freeze({...ruleMap[id],status,explanation});
function evaluateSide(x,direction,quality,series){
 const dir=direction==='LONG'?1:-1, opposite=dir===1?'SHORT':'LONG';
 const q=x.setups?.[direction]??x.frames?.[1];
 const own=directionOf(q?.kind)===dir;
 const g=quality==='fresh'&&q?.fresh&&own?geometry(x,dir,q):null;
 function classify(id,value,limit,explanation){
   return mk(id,(value+1e-10)>=limit?C:(value-1e-10)<=-limit?X:U,explanation);
 }
 function trend(id,b){
   if(!b?.fresh||typeof b.trend!=='string'||/unavailable|insufficient/i.test(b.trend))return mk(id,NA,'Fresh confirmed swing pairs are unavailable.');
   const sign=signTrend(b.trend);
   return mk(id,sign===dir?C:sign===-dir?X:U,b.trend+'.');
 }
 function entryClose(){
   if(!x.frames?.[1]?.fresh)return mk('close1',NA,'Fresh completed 1m structure is unavailable.');
   if(!own)return mk('close1',U,'No '+direction.toLowerCase()+' trigger is being tracked.');
   if(!g)return mk('close1',NA,'The tracked entry and invalidation levels are unavailable.');
   if(g.invalidated)return mk('close1',X,'The tracked 1m setup is invalidated.');
   if(!price(x.lastClosed?.close)||x.lastClosed?.closedAt!==Math.floor(x.now/MINUTE)*MINUTE)return mk('close1',NA,'The latest finalized 1m close has not arrived.');
   return mk('close1',g.entryConfirmed?C:U,'Latest 1m close '+px(x.lastClosed.close)+'; conditional trigger '+px(g.entry)+'. '+(g.entryConfirmed?'Current retest close confirmed.':'A qualifying post-retest close is still required.'));
 }
 function level(){
   if(!x.frames?.[1]?.fresh)return mk('level',NA,'Fresh 1m level observations are unavailable.');
   if(!own||!price(q.level))return mk('level',U,'No '+direction.toLowerCase()+' 1m zone is being tracked.');
   if(g?.invalidated)return mk('level',X,'The tracked level was invalidated.');
   const side=dir===1?'support':'resistance', keys=[5,15].filter(m=>x.frames?.[m]?.fresh&&Array.isArray(x.frameLevels?.[m]?.[side]));
   if(!keys.length)return mk('level',NA,'No fresh higher-timeframe pivot list is available.');
   const tolerance=Math.max(2,q.level*.00015);
   const same=keys.flatMap(m=>x.frameLevels[m][side].filter(price).map(p=>({m,p,delta:Math.abs(p-q.level)}))).sort((a,b)=>a.delta-b.delta)[0];
   return mk('level',same&&same.delta<=tolerance?C:U,px(q.level)+' 1m '+side+(same?' vs '+px(same.p)+' '+same.m+'m pivot.':'; no same-side pivot found.')+' Allowed distance '+px(tolerance)+'.');
 }
 function flow(){
   const v=x.flowEvidence,tot=(v?.buyBTC??NaN)+(v?.sellBTC??NaN);
   const share=f(v?.buyBTC)&&f(v?.sellBTC)&&v.buyBTC>=0&&v.sellBTC>=0&&tot>0?(v.buyBTC-v.sellBTC)/tot:x.flowShare;
   if(x.integrity?.flowReady===false||!f(v?.coverageSeconds)||v.coverageSeconds<60||!f(share)||Math.abs(share)>1)
     return mk('flow60',NA,'A gap-free 60s Coinbase trade window is unavailable.');
   return classify('flow60',dir*share,.10,'Executed net pressure '+fmt(100*share,1)+'% (buy minus sell share).');
 }
 function cvd(){
   const v=series.cvd;
   return v===null?mk('cvd4',NA,'The older four-minute same-session CVD segment is incomplete.'):classify('cvd4',dir*v,.25,'Older CVD change '+fmt(v,3)+' BTC; excludes the latest minute.');
 }
 function break5(){
   if(!series.breaks)return mk('break5',NA,'Seven contiguous finalized 5m bars are required.');
   const a=series.breaks,prior=a.slice(0,-1),current=a.at(-1).c;
   const hi=Math.max(...prior.map(b=>b.h)),lo=Math.min(...prior.map(b=>b.l)),before=prior.at(-1).c;
   if(before<lo||before>hi)return mk('break5',NA,'Prior finalized close is outside its own range.');
   const s=current>hi?1:current<lo?-1:0;
   return mk('break5',s===dir?C:s===-dir?X:U,'Latest 5m close '+px(current)+'; prior 30-minute range '+px(lo)+'–'+px(hi)+'.');
 }
 function relativeVolume(){
   if(!series.vol)return mk('relativeVolume',NA,'21 contiguous finalized 1m bars are required.');
   const baseline=series.vol.slice(0,-1).reduce((a,b)=>a+b.v,0)/20;
   if(baseline<=0)return mk('relativeVolume',NA,'Previous 20-bar mean volume is zero.');
   const v=series.vol.at(-1).v/baseline;
   return mk('relativeVolume',v>=1.25?C:U,fmt(v)+'× recent 1m volume; unsigned threshold 1.25×.');
 }
 function momentum(){
   if(!series.mom)return mk('momentum1',NA,'15 contiguous finalized 1m bars are required.');
   const prior=series.mom.slice(0,-1);
   const baseline=prior.reduce((a,b)=>a+b.h-b.l,0)/14;
   if(baseline<=0)return mk('momentum1',NA,'The average earlier candle range is zero.');
   const move=prior.at(-1).c-prior.at(-4).c, m=move/baseline;
   return classify('momentum1',dir*m,.75,'Earlier 3m close change '+fmt(move)+' USD ('+fmt(m)+'× mean range).');
 }
 function pattern(){
   if(!x.frames?.[1]?.fresh)return mk('executionPattern',NA,'Fresh 1m retest observations are unavailable.');
   if(!own)return mk('executionPattern',U,'No '+direction.toLowerCase()+' 1m retest sequence observed.');
   if(q.stage==='invalid')return mk('executionPattern',X,'The tracked 1m retest was invalidated.');
   return mk('executionPattern',orderedPattern(q,x.now)?C:U,orderedPattern(q,x.now)?'Test, two-zone move away and subsequent return were all observed.':'Waiting for an ordered test, two-zone move away and return.');
 }
 function rr(){
   if(!g||!g.targets.length)return mk('rewardRisk',NA,'A fixed entry, opposing pivot target and invalidation are required.');
   if(g.riskReward===null)return mk('rewardRisk',X,'The first target was passed or the setup is at/beyond invalidation.');
   return mk('rewardRisk',g.riskReward>=1?C:U,'Spot reward/risk to TP1 '+fmt(g.riskReward)+'× from the less favorable entry reference.');
 }
 const conditions=quality==='fresh'?[
   trend('trend15',x.frames?.[15]),trend('structure5',x.frames?.[5]),entryClose(),level(),flow(),cvd(),break5(),relativeVolume(),momentum(),pattern(),rr()
 ]:RULES.map(r=>mk(r.id,NA,'Coinbase spot is '+quality+'; no live points awarded.'));
 const tally=status=>conditions.filter(c=>c.status===status).length;
 const points=tally(C);
 return Object.freeze({direction,score:points,grade:grade(points),confirmed:points,unconfirmed:tally(U),contradictory:tally(X),unavailable:tally(NA),
   conditions:Object.freeze(conditions),geometry:g});
}
function score(input){
 const x=input??{},quality=dataState(x), series=quality==='fresh'?{cvd:earlierCvd(x),breaks:candles(x,5,7),vol:candles(x,1,21),mom:candles(x,1,15)}:{};
 return Object.freeze({version:VERSION,quality,LONG:evaluateSide(x,'LONG',quality,series),SHORT:evaluateSide(x,'SHORT',quality,series)});
}
return Object.freeze({version:VERSION,rules:RULES,grade,score});
});
