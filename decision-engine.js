/* Pure BTC spot-scenario decision logic. No orders, fills or probabilities. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BTCDecisionEngine=api;})(globalThis,function(){
'use strict';
const W=900000,FRESH=10000,STALE=30000,MIN_REMAINING=60000,CONFIRM_MAX=90000,MIN_SPOT_REWARD_RISK=1,CLOSE_GRACE=15000,MINUTE=60000;
const num=Number.isFinite, price=v=>num(v)&&v>0;
const status={WAIT:'WAIT',NO_ENTRY:'NO ENTRY',ENTER_AT:'ENTER AT',ENTER_NOW:'ENTER NOW',HOLD:'HOLD',TP:'EXIT NOW — TAKE PROFIT',FAILED:'EXIT NOW — SETUP FAILED',REVERSAL:'EXIT NOW — REVERSAL',STALE:'DATA STALE',EXPIRED:'SETUP EXPIRED'};
const sign=x=>x==='UP'?1:x==='DOWN'?-1:0;
const direction=f=>f?.kind==='support'?'UP':f?.kind==='resistance'?'DOWN':null;
const trend=f=>/^higher/i.test(f?.trend||'')?1:/^lower/i.test(f?.trend||'')?-1:0;
const result=(state,reason,rest={})=>({state,label:status[state],reason,...rest});
function dataState(input){
 const {now,sourceAt,receivedAt}=input||{};
 if(![now,sourceAt,receivedAt].every(num)||Math.min(now-sourceAt,now-receivedAt)<-1000)return 'stale';
 const ms=Math.max(now-sourceAt,now-receivedAt);
 return ms>STALE?'stale':ms>FRESH?'delayed':'fresh';
}
function getContract(c,now){
 const {windowStart,windowEnd,ticker,strike}=c||{};
 if(c?.source!=='kalshi'||!price(strike)||!num(now)||!num(windowStart)||windowStart%W!==0||windowEnd!==windowStart+W||
  now<windowStart||now>=windowEnd||!/^KXBTC15M-[A-Z0-9]+-\d{2}$/.test(ticker??''))return null;
 return {source:'kalshi',reference:'CF Benchmarks BRTI',ticker,strike,windowStart,windowEnd,remainingMs:windowEnd-now};
}
function closed(c,now){
 return c&&price(c.close)&&num(c.closedAt)&&c.closedAt%60000===0&&c.closedAt<=now&&now-c.closedAt<=85000;
}
function freshConfirmation(frame,lastClosed,now){
 return frame?.stage==='confirmed'&&num(frame.confirmedAt)&&frame.confirmedAt%60000===0&&
   frame.confirmedAt<=now&&now-frame.confirmedAt<=CONFIRM_MAX&&closed(lastClosed,now)&&lastClosed.closedAt>=frame.confirmedAt;
}
function targetsFor(q,pivots,side,beyond){
 const s=sign(side), a=s>0?pivots?.resistance:pivots?.support;
 const vals=[q.opposing,...(Array.isArray(a)?a:[])].filter(v=>price(v)&&(v-beyond)*s>0).sort((a,b)=>(a-b)*s);
 return vals.filter((v,i)=>i===0||Math.abs(v-vals[i-1])>=.01).slice(0,3);
}
function evaluate(input){
 const {now,spot,frames,flowShare,lastClosed}=input||{}, q=frames?.[1], contract=getContract(input?.contract,now);
 let base={side:null,entry:null,invalidation:null,targets:[],strength:'Unavailable',contract,setupId:null,observedSpot:null,spotRewardRisk:null};
 const quality=dataState(input);
 if(quality==='stale')return result('STALE','Coinbase trade or receipt is missing or more than 30 seconds old. No new entry or exit judgement.',base);
 if(quality==='delayed')return result('WAIT','Coinbase is delayed (over 10 seconds). Levels are context only.',base);
 if(!price(spot)||![1,5,15].every(f=>frames?.[f]?.fresh))return result('WAIT','Wait for fresh spot and completed candles across 1m, 5m and 15m.',base);
 const side=direction(q), dir=sign(side);
 if(!dir||!price(q.entry)||!price(q.invalidation)||(q.entry-q.invalidation)*dir<=0||q.stage==='invalid')return result('WAIT','There is no valid fixed 1m setup to track.',base);
 const targets=targetsFor(q,input?.pivots,side,q.entry);
 const setupId=[contract?.windowStart??Math.floor(now/W)*W,side,q.started??'',q.entry,q.invalidation].join(':');
 const trends=[trend(frames[5]),trend(frames[15])];
 const existsFlow=num(flowShare)&&Math.abs(flowShare)<=1;
 const flow=existsFlow?dir*flowShare:null;
 const aligned=trends.every(x=>x===dir), conflict=trends.some(x=>x===-dir);
 const freshConfirm=freshConfirmation(q,lastClosed,now)&&!!contract&&q.confirmedAt>contract.windowStart, reference=(spot-q.entry)*dir>=0?spot:q.entry;
 const risk=(reference-q.invalidation)*dir,reward=targets.length?(targets[0]-reference)*dir:NaN;
 const spotRewardRisk=risk>0&&reward>0?reward/risk:null;
 base={...base,side,entry:q.entry,invalidation:q.invalidation,targets,setupId,observedSpot:spot,spotRewardRisk,
  strength:aligned&&flow!==null&&flow>=.25&&freshConfirm?'Strong':!conflict&&flow!==null&&flow>=.10&&freshConfirm?'Moderate':'Limited'};
 if(conflict)return result('NO_ENTRY','At least one higher timeframe opposes this 1m setup.',base);
 if(flow!==null&&flow<-.15)return result('NO_ENTRY','Executed trade flow opposes this setup.',base);
 if((spot-q.invalidation)*dir<=0)return result('NO_ENTRY','Spot is already beyond the invalidation level. Watch the next completed 1m candle.',base);
 if(!targets.length)return result('NO_ENTRY','No genuine opposing pivot supports a take-profit level.',base);
 if((spot-targets[0])*dir>=0)return result('NO_ENTRY','Spot already reached the first pivot. Do not treat a passed target as a new setup.',base);
 if(!contract)return result('WAIT','A verified strike for the current Kalshi window is unavailable. These BTC levels are context only.',base);
 if(contract.remainingMs<MIN_REMAINING)return result('NO_ENTRY','Less than one minute remains in this Kalshi window. No new entry scenario.',base);
 if(spotRewardRisk===null||spotRewardRisk<MIN_SPOT_REWARD_RISK)
  return result('NO_ENTRY','The distance to the first pivot is smaller than the distance to spot invalidation. This is not contract reward-to-risk.',base);
 if(!freshConfirm||(lastClosed.close-q.entry)*dir<0||(spot-q.entry)*dir<0)
  return result('ENTER_AT','Watch the entry level; wait for a confirmed 1m retest in this Kalshi window and a completed candle at or beyond it.',base);
 if(flow===null||flow<.10||!trends.some(x=>x===dir))return result('WAIT','The 1m level held, but executed flow and at least one broader timeframe do not corroborate it yet.',base);
 return result('ENTER_NOW','The confirmed 1m retest, spot and executed flow support this scenario. These are BTC spot levels, not a contract fill or guaranteed result.',base);
}
function freeze(signal,now,observedSpot=signal?.observedSpot){
 if(signal?.state!=='ENTER_NOW'||!num(now)||!signal.contract||now>=signal.contract.windowEnd||now<signal.contract.windowStart||
  !sign(signal.side)||!price(signal.entry)||!price(signal.invalidation)||!signal.targets?.length)return null;
 const {setupId,side,entry,targets,invalidation,contract,strength,spotRewardRisk}=signal;
 return Object.freeze({setupId,side,entry,targets:Object.freeze([...targets]),invalidation,contract:Object.freeze({...contract}),openedAt:now,observedSpot:price(observedSpot)?observedSpot:null,spotRewardRisk,progress:0,terminal:null,strength});
}
function advance(active,input){
 const {now,spot,lastClosed,closed1m,frames,flowShare}=input||{};
 if(!active||!sign(active.side)||!price(active.invalidation)||!Array.isArray(active.targets)||!active.targets.length||!num(active.openedAt)||!num(active.contract?.windowEnd))return evaluate(input);
 const dir=sign(active.side), next=(a)=>a.targets[a.progress]??null;
 const show=(state,reason,a=active,hit=null,reachedTargets=[])=>result(state,reason,{
  active:a,side:a.side,entry:a.entry,invalidation:a.invalidation,targets:a.targets,setupId:a.setupId,strength:a.strength,observedSpot:a.observedSpot??null,spotRewardRisk:a.spotRewardRisk??null,
  targetHit:hit,nextTarget:next(a),reachedTargets,
  contract:{...a.contract,remainingMs:num(now)?Math.max(0,a.contract.windowEnd-now):null}
 });
 function end(state,reason,a=active,hit=null,reached=[]){
  const done=Object.freeze({...a,terminal:Object.freeze({state,reason,hit})});return show(state,reason,done,hit,reached);
 }
 if(!num(now))return show('STALE','The local clock is unavailable. Tracking levels are frozen.');
 if(!active.terminal&&now>=active.contract.windowEnd)return end('EXPIRED','The original Kalshi window ended. No simulated exit, fill or settlement was recorded.');
 const quality=dataState(input);
 if(quality==='stale')return show('STALE','Coinbase trade or receipt is stale; exit conditions cannot be checked.');
 if(quality==='delayed'||!price(spot))return show('WAIT','Spot data is delayed or unavailable. Frozen levels are context only.');
 if(active.terminal){const {state,reason,hit}=active.terminal;return show(state,reason,active,hit??null);}
 if(input?.contract?.source==='kalshi'&&getContract(input.contract,now)?.ticker&&getContract(input.contract,now).ticker!==active.contract.ticker)
  return show('WAIT','The active market identifier differs from the frozen setup. No exit judgement.');
 // Check the whole post-mark candle path before considering a later spot touch.
 const firstClose=(Math.floor(active.openedAt/MINUTE)+1)*MINUTE;
 const byClose=new Map();
 for(const c of [...(Array.isArray(closed1m)?closed1m:[]),lastClosed]){
  if(!price(c?.close)||!num(c.closedAt)||c.closedAt%MINUTE!==0||c.closedAt<firstClose||c.closedAt>now)continue;
  if(!byClose.has(c.closedAt))byClose.set(c.closedAt,c.close);
  else if(byClose.get(c.closedAt)!==c.close)byClose.set(c.closedAt,null);
 }
 let checkedClose=null;
 for(let at=firstClose;at<=now;at+=MINUTE){
  const c=byClose.get(at);
  if(!price(c))return show('WAIT',now-at>=CLOSE_GRACE?
   'A required completed 1m candle after the mark is missing or inconsistent. No later target can be scored until the gap is resolved.':
   'Waiting for the newly completed 1m candle to finalize before evaluating targets.');
  if((c-active.invalidation)*dir<0)
   return end('FAILED','A completed 1m candle closed beyond the original invalidation. No simulated fill.',{...active,failureCloseAt:at});
  checkedClose={close:c,closedAt:at};
 }
 const newerClose=closed(checkedClose,now);
 const opposite=frames?.[1];
 if(newerClose&&opposite?.fresh&&freshConfirmation(opposite,checkedClose,now)&&opposite.confirmedAt>active.openedAt&&sign(direction(opposite))===-dir&&price(opposite.entry)&&
    (checkedClose.close-opposite.entry)*dir<=0&&frames?.[5]?.fresh&&trend(frames[5])===-dir&&
    num(flowShare)&&Math.abs(flowShare)<=1&&flowShare*dir<=-.25)
  return end('REVERSAL','Confirmed opposing 1m structure, 5m trend and executed flow. No simulated fill.');
 if((spot-active.invalidation)*dir<0)
  return show('HOLD','Spot penetrated invalidation, but a completed 1m candle has not confirmed failure.');
 let n=active.progress;
 while(n<active.targets.length&&(spot-active.targets[n])*dir>=0)n++;
 if(n>active.progress){
  const a=Object.freeze({...active,progress:n}), reached=Array.from({length:n-active.progress},(_,i)=>active.progress+i+1);
  const why='Spot reached TP'+(reached.length>1?reached[0]+' through TP'+n:n)+'. This is a level touch, not a fill.';
  return n===a.targets.length?end('TP',why,a,n,reached):show('TP',why,a,n,reached);
 }
 if(n>0&&(spot-active.targets[n-1])*dir>=0)return show('TP','Spot remains beyond TP'+n+'. No fill or P&L is assumed.',active,n);
 return show('HOLD','The original scenario remains active; the frozen invalidation and next pivot still apply.');
}
return Object.freeze({evaluate,freeze,advance,dataState,strategyBuild:'decision-validation-2026-12-09a'});
});
