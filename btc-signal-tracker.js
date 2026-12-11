/* Experimental causal BTC spot tracker. It never reads contract prices, submits orders, or changes strategy rules. */
(function (root,factory) {
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BTCSignalTracker=api;
})(globalThis,function(){
  'use strict';
  const VERSION='btc-spot-tracker-v1', MINUTE=60_000, WINDOW=900_000;
  const validTime=t=>Number.isSafeInteger(t)&&t>0;
  const validPrice=p=>Number.isFinite(p)&&p>0;
  const validVersion=s=>typeof s==='string'&&s.length>0&&s.length<=80;
  const validId=s=>typeof s==='string'&&s.length>0&&s.length<=200;
  const copy=s=>JSON.parse(JSON.stringify(s));
  const dir=s=>s==='UP'||s==='LONG'?1:s==='DOWN'||s==='SHORT'?-1:0;
  const size=(n,def,max)=>Number.isSafeInteger(n)&&n>0?Math.min(max,n):def;
  const nextQuarter=t=>Math.floor(t/WINDOW)*WINDOW+WINDOW;
  const nextClose=t=>Math.floor(t/MINUTE)*MINUTE+MINUTE;
  function compactScore(s){
    const grades=['A+','A','A−','A-','B','C','D'];
    if(!s||!Number.isInteger(s.score)||s.score<0||s.score>11||!grades.includes(s.grade)||!Array.isArray(s.conditions))return null;
    const rules=s.conditions.slice(0,11).map(c=>({id:c?.id,status:c?.status})), ids=new Set(rules.map(c=>c.id));
    if(rules.length!==11||ids.size!==11||rules.some(c=>!validVersion(c.id)||typeof c.status!=='string'||!c.status||c.status.length>24))return null;
    return {score:s.score,grade:s.grade,conditions:rules};
  }
  function freezeGeometry(s,t){
    if(!s||(s.state!=='ENTER_NOW'&&s.eligible!==true)||!validId(s.setupId)||!validVersion(s.strategyBuild)||!validVersion(s.scoringVersion))return null;
    const d=dir(s.side??s.direction), entry=t.spot, conditionalEntry=s.entry??s.conditionalEntry??entry, inv=s.invalidation, score=compactScore(s.score);
    const targets=Array.isArray(s.targets)?s.targets.slice():[];
    if(!d||!score||!validPrice(conditionalEntry)||!validPrice(inv)||(entry-inv)*d<=0||(conditionalEntry-inv)*d<=0||
      (entry-conditionalEntry)*d<0||!targets.length||targets.length>3||targets.some((p,i)=>!validPrice(p)||(p-(targets[i-1]??entry))*d<=0))return null;
    const qEnd=nextQuarter(t.now), c=s.contract, official=c&&validId(c.ticker)&&/^KXBTC15M-[A-Z0-9-]+$/.test(c.ticker)&&c.windowEnd===qEnd&&(!c.windowStart||c.windowStart===qEnd-WINDOW)&&(c.source==null||c.source==='kalshi');
    return {setupId:s.setupId,side:d===1?'UP':'DOWN',entry,conditionalEntry,targets,invalidation:inv,score,openedAt:t.now,
      windowEnd:qEnd,timeRemainingAtEntryMs:qEnd-t.now,ticker:official?c.ticker:null,horizonSource:official?'official-contract-expiry':'utc-quarter-observation',
      strategyBuild:s.strategyBuild,scoringVersion:s.scoringVersion,trackerVersion:VERSION,
      marketRegime:validVersion(s.marketRegime)?s.marketRegime:null,
      confirmedAt:validTime(s.confirmedAt)&&s.confirmedAt<=t.now?s.confirmedAt:null,
      entrySourceAt:t.sourceAt,entryReceivedAt:t.receivedAt,
      referenceDirection:dir(s.referenceDirection)===1?'UP':dir(s.referenceDirection)===-1?'DOWN':null,
      frozenDecision:validVersion(s.frozenDecision)?s.frozenDecision:null};
  }
  function create({maxGapMs=10_000,maxActive=24,maxRecords=240,emit=()=>{}}={}){
    maxGapMs=size(maxGapMs,10_000,30_000);maxActive=size(maxActive,24,64);maxRecords=size(maxRecords,240,512);
    const active=new Map(),seen=new Map(),results=[];
    let cursor=0,cursorId=null;
    const out=[];
    function publish(type,a,extra={}){
      const event=copy({type,...a.plan,...extra});
      out.push(event);
      try{emit(copy(event));}catch{/* callbacks do not affect canonical replay */}
      return event;
    }
    function remember(id,when){
      seen.set(id,when);
      for(const [key,date] of seen){
        if(when-date>=24*3600_000||seen.size>1024)seen.delete(key);
        else break;
      }
    }
    function readTick(x){
      if(!validPrice(x.spot)||!validTime(x.sourceAt)||!validTime(x.receivedAt)||x.sourceAt>x.now||x.receivedAt>x.now||
        x.now-x.sourceAt>maxGapMs||x.now-x.receivedAt>maxGapMs||x.sourceAt-x.receivedAt>1_000)return null;
      if(x.integrity==='unverified'||x.integrity==='stale'||x.integrity===false||x.integrity?.tradeGap===true||
        x.integrity?.spot&&x.integrity.spot!=='fresh'||x.integrity?.coinbase&&x.integrity.coinbase!=='fresh')return null;
      return {now:x.now,spot:x.spot,sourceAt:x.sourceAt,receivedAt:x.receivedAt,tradeId:Number.isSafeInteger(x.tradeId)?x.tradeId:null};
    }
    function closes(x){
      const byTime=new Map();
      for(const c of [...(Array.isArray(x.closed1m)?x.closed1m.slice(-32):[]),x.lastClosed]){
        if(!c||!validPrice(c.close)||!validTime(c.closedAt)||c.closedAt%MINUTE||c.closedAt>x.now||
          c.final===false||[c.knownAt,c.receivedAt,c.observedAt].some(t=>t!=null&&(!validTime(t)||t>x.now)))continue;
        const prior=byTime.get(c.closedAt);
        if(prior===undefined)byTime.set(c.closedAt,c.close);
        else if(prior!==c.close)byTime.set(c.closedAt,null);
      }
      return byTime;
    }
    function final(a,now,reason=null){
      active.delete(a.plan.setupId);
      const outcome=a.terminal??(reason?'CENSORED':'EXPIRED');
      const scoreableExpiry=!reason;
      const r=publish('FINAL',a,{
        outcome,finalAt:now,primaryAt:a.terminalAt??(scoreableExpiry?a.plan.windowEnd:null),
        integrity:reason&&!a.terminal?'censored':'complete',
        followThroughIntegrity:reason?'censored':'complete',censorReason:reason,
        hits:a.hits,invalidationAt:a.invalidationAt,invalidationKnownAt:a.invalidationKnownAt,
        timeToInvalidationMs:a.invalidationAt!==null?a.invalidationAt-a.plan.openedAt:null,
        afterFailureTargetAt:a.afterFailureTargetAt,mfe:a.mfe,mae:a.mae,lastSpot:a.lastSpot,
        lastObservedAt:a.lastObservedAt,expirySpot:scoreableExpiry?a.lastSpot:null,
        expirySpotAt:scoreableExpiry?a.lastObservedAt:null,
        expiryDirectionCorrect:scoreableExpiry&&a.lastSpot!==a.plan.entry?
          (a.lastSpot-a.plan.entry)*dir(a.plan.side)>0:null
      });
      results.push(r);if(results.length>maxRecords)results.shift();
    }
    function tickPath(a,t,knownAt=t.now){
      const {plan}=a, signed=(t.spot-plan.entry)*dir(plan.side);
      if(!a.terminal){
        a.mfe=Math.max(a.mfe,signed);a.mae=Math.max(a.mae,-signed);
        while(a.hits.length<plan.targets.length&&(t.spot-plan.targets[a.hits.length])*dir(plan.side)>=0){
          const hit={target:a.hits.length+1,at:t.now,price:t.spot,knownAt,sourceAt:t.sourceAt,receivedAt:t.receivedAt,timeToHitMs:t.now-plan.openedAt};
          a.hits.push(hit);publish('TARGET',a,{...hit});
        }
        if(a.hits.length===3){a.terminal='TP3';a.terminalAt=t.now;}
      }else if(a.terminal==='INVALIDATED'&&a.hits.length===0&&a.afterFailureTargetAt===null&&
        t.now>=a.invalidationKnownAt&&(t.spot-plan.targets[0])*dir(plan.side)>=0) a.afterFailureTargetAt=t.now;
    }
    function advance(a,x,t,candles){
      const {plan}=a, atExpiry=x.now>=plan.windowEnd;
      if(atExpiry){
        // Latest actual observation must precede the horizon; the new-window quote is never inserted into the old path.
        const near=[a.lastObservedAt,a.sourceAt,a.receivedAt].every(v=>plan.windowEnd-v<=maxGapMs);
        const gapFlag=x.integrity?.tradeGap===true||x.integrity==='unverified'||x.integrity===false;
        const unresolved=!a.terminal&&(a.pending.length>0||a.expectedClose<plan.windowEnd);
        if(!near||gapFlag||unresolved){final(a,x.now,!near||gapFlag?'expiry_observation_gap':'unverified_finalized_close');return;}
        final(a,x.now);return;
      }
      if(x.now-a.lastObservedAt>maxGapMs){final(a,x.now,'observation_gap');return;}
      if(!t||t.receivedAt<a.receivedAt||t.sourceAt<a.sourceAt||
        t.receivedAt===a.receivedAt&&t.sourceAt===a.sourceAt&&t.spot!==a.lastSpot&&
          !(t.tradeId!==null&&a.tradeId!==null&&t.tradeId>a.tradeId)){
        final(a,x.now,'stale_or_inconsistent_spot');return;
      }
      a.lastSpot=t.spot;a.lastObservedAt=t.now;a.receivedAt=t.receivedAt;a.sourceAt=t.sourceAt;if(t.tradeId!==null)a.tradeId=t.tradeId;
      if(a.terminal){tickPath(a,t);return;}
      if(a.expectedClose<=t.now){
        // Wait for exact finalized close at a crossed minute boundary before examining any post-boundary ticks.
        // If it is not verified promptly, end rather than assuming targets won a race we did not observe.
        const c=candles.get(a.expectedClose);
        if(!validPrice(c)){
          if(t.now-a.expectedClose>=15_000||a.pending.length>=512){final(a,t.now,'unverified_finalized_close');return;}
          a.pending.push(t);return;
        }
        const left=(c-plan.invalidation)*dir(plan.side)<0;
        if(left){
          const closedSigned=(c-plan.entry)*dir(plan.side);
          a.mfe=Math.max(a.mfe,closedSigned);a.mae=Math.max(a.mae,-closedSigned);
          a.terminal='INVALIDATED';a.terminalAt=a.expectedClose;a.invalidationAt=a.expectedClose;
          a.invalidationKnownAt=t.now;
          publish('INVALIDATION',a,{at:a.expectedClose,knownAt:t.now,close:c,timeToInvalidationMs:a.expectedClose-plan.openedAt});
        }
        const pending=a.pending.splice(0);a.expectedClose+=MINUTE;
        if(!a.terminal)for(const buffered of pending)tickPath(a,buffered,t.now);
      }
      tickPath(a,t);
    }
    function open(s,t){
      if(active.size>=maxActive||seen.has(s?.setupId))return;
      const plan=freezeGeometry(s,t);if(!plan)return;
      const a={plan,lastObservedAt:t.now,lastSpot:t.spot,sourceAt:t.sourceAt,receivedAt:t.receivedAt,tradeId:t.tradeId,expectedClose:nextClose(t.now),pending:[],
        mfe:0,mae:0,hits:[],terminal:null,terminalAt:null,invalidationAt:null,invalidationKnownAt:null,afterFailureTargetAt:null};
      remember(plan.setupId,t.now);active.set(plan.setupId,a);publish('OPEN',a);
    }
    function observe(x,s){
      out.length=0;
      if(!x||!validTime(x.now)||x.now<cursor)return [];
      const id=Number.isSafeInteger(x.tradeId)?x.tradeId:null;
      if(x.now===cursor&&(id===null||cursorId!==null&&id<=cursorId)){
        // A UI decision callback can share the most recent trade's receipt millisecond.
        // Allow the new decision, never replay or replace an already scored observation.
        const t=id===null&&readTick(x);
        if(t)for(const candidate of Array.isArray(s)?s.slice(0,2):[s])open(candidate,t);
        return copy(out);
      }
      cursor=x.now;cursorId=id;
      const t=readTick(x),c=active.size?closes(x):null;
      for(const a of active.values())advance(a,x,t,c);
      if(t)for(const signal of Array.isArray(s)?s.slice(0,2):[s])open(signal,t);
      return copy(out);
    }
    function checkpoint(){
      return copy({version:VERSION,cursor,cursorId,active:[...active.values()],seen:[...seen],records:results});
    }
    function restore(state,{now}={}){
      if(active.size||results.length||cursor!==0||state?.version!==VERSION||!validTime(state.cursor)||
        !Array.isArray(state.active)||state.active.length>maxActive||!Array.isArray(state.seen)||state.seen.length>1024||
        !Array.isArray(state.records)||state.records.length>maxRecords||JSON.stringify(state).length>1_250_000||
        (validTime(now)&&state.cursor>now))return false;
      const restored=copy(state);
      if(restored.active.some(a=>!validId(a?.plan?.setupId)||!validTime(a.plan.openedAt)||a.plan.windowEnd!==nextQuarter(a.plan.openedAt)||
        !validPrice(a.plan.entry)||!validPrice(a.plan.invalidation)||!dir(a.plan.side)||!compactScore(a.plan.score)||
        !Array.isArray(a.plan.targets)||a.plan.targets.length<1||a.plan.targets.length>3||
        !Array.isArray(a.hits)||!Array.isArray(a.pending)||a.pending.length>512||!validTime(a.lastObservedAt)))return false;
      if(restored.seen.some(s=>!Array.isArray(s)||!validId(s[0])||!validTime(s[1])))return false;
      if(restored.records.some(s=>s.type!=='FINAL'||!validId(s?.setupId)||s.trackerVersion!==VERSION))return false;
      cursor=state.cursor;cursorId=Number.isSafeInteger(state.cursorId)?state.cursorId:null;
      for(const a of restored.active)active.set(a.plan.setupId,a);
      for(const kv of restored.seen)seen.set(...kv);
      results.push(...restored.records);
      return true;
    }
    return Object.freeze({observe,active:()=>copy([...active.values()].map(a=>a.plan)),records:()=>copy(results),checkpoint,restore});
  }
  function replay(ticks,options){
    const tracker=create(options),events=[];
    for(const {input,signals,signal} of ticks)events.push(...tracker.observe(input,signals??signal));
    return {events,records:tracker.records()};
  }
  return Object.freeze({VERSION,create,replay});
});
