/* Independent experimental BTC spot research strategy. No order execution. */
(function(root,factory){const api=factory();if(typeof module==='object')module.exports=api;else root.BTCHourly=api;})(globalThis,()=>{
'use strict';
const BUILD='btc-hourly-experiment-v1', HOUR=3600000, F=[240,60,15,5,1];
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
const num=(v)=>typeof v==='number'&&Number.isFinite(v);
const bucket=t=>Math.floor(t/HOUR)*HOUR;
function aggregate(a,n){
 const groups=new Map();
 for(const c of a||[]){if(!c.final)continue;const t=Math.floor(c.t/14400)*14400;(groups.get(t)||groups.set(t,[]).get(t)).push(c);}
 return [...groups].filter(([t,a])=>a.length===n&&a.every((c,i)=>c.t===t+i*3600&&num(c.v))).map(([t,a])=>({t,o:a[0].o,c:a.at(-1).c,h:Math.max(...a.map(x=>x.h)),l:Math.min(...a.map(x=>x.l)),v:a.reduce((s,c)=>s+c.v,0),final:true}));
}
function closed(a,f,now,n=22){
 const last=Math.floor((now-1000)/(f*60000))*f*60-f*60;
 const b=(a||[]).filter(c=>c.final&&c.t<=last).slice(-n);
 return b.length===n&&b.every((c,i)=>c.t===last-(n-1-i)*f*60&&[c.o,c.h,c.l,c.c,c.v].every(num))?b:null;
}
function frame(a){
 if(!a)return null;
 const last=a.at(-1),short=mean(a.slice(-6).map(c=>c.c)),long=mean(a.slice(-18).map(c=>c.c));
 const prev=mean(a.slice(-9,-3).map(c=>c.c)),prior=a.slice(-9,-1);
 const atr=mean(a.slice(-14).map((c,i)=>{const p=a[a.length-15+i].c;return Math.max(c.h-c.l,Math.abs(c.h-p),Math.abs(c.l-p));}));
 const vol=mean(a.slice(-21,-1).map(c=>c.v));
 return {last,trend:short>long&&short>prev&&last.c>short?1:short<long&&short<prev&&last.c<short?-1:0,
   support:Math.min(...prior.map(c=>c.l)),resistance:Math.max(...prior.map(c=>c.h)),atr,rvol:vol>0?last.v/vol:null};
}
const grade=n=>n===11?'A+':n>=9?'A':n>=7?'A−':n>=5?'B':n>=3?'C':'D';
function evaluate({now,spot,fresh,history,flow},{buffer=.08,relVol=1.15,flowMin=.08,minLeft=12, candleOnly=false}={}){
 const end=bucket(now)+HOUR;
 const candles=Object.fromEntries(F.map(f=>[f,closed(history[f],f,now,f===15?23:22)]));
 const frames=Object.fromEntries(F.map(f=>[f,frame(candles[f])]));
 const [h4,h1,current15,m5,m1]=F.map(f=>frames[f]);
 const previous15=frame(candles[15]?.slice(0,-1));
 const directions=[1,-1].map(sign=>{
  const direction=sign===1?'LONG':'SHORT';
  const dir=x=>!x?null:x.trend===0?0:x.trend===sign?1:-1;
  const d=(x,b)=>sign*(x-b);
  const priorBreak=[current15,previous15].find(x=>x&&x.atr>0&&d(x.last.c,sign===1?x.resistance:x.support)>x.atr*buffer);
  const m15=priorBreak??current15;
  const level=m15?(sign===1?m15.resistance:m15.support):null;
  const zone=m15?m15.atr*buffer:null;
  const br=m15&&zone>0?d(m15.last.c,level)>zone?1:d(m15.last.c,level)<-zone?-1:0:null;
  const r=candles[5]?.slice(-5).find(c=>m15&&c.t>=m15.last.t+900&&
   c.t<m5.last.t&&c.l<=level+zone&&c.h>=level-zone&&d(c.c,level)>=-zone);
  const ret=m5&&m15?!!r&&d(m5.last.c,level)>=zone&&d(m5.last.c,m5.last.o)>0:null;
  const confirm=m1&&m5?ret&&m1.last.t>=m5.last.t+300&&d(m1.last.c,m5.last.c)>=0&&d(m1.last.c,m1.last.o)>0:null;
  const trigger=ret?m5.last.c:null;
  const invalid=ret?sign===1?Math.min(level-zone,r.l):Math.max(level+zone,r.h):null;
  const risk=ret&&num(spot)?d(spot,invalid):null;
  const geometry=ret&&num(risk)&&risk>=zone*.5&&risk<=m15.atr*.8&&d(spot,trigger)>=0&&d(spot,trigger)<=m15.atr*.35;
  const rel=m15?.rvol;
  const momentum=m15?d(m15.last.c,m15.last.o)>=.25*m15.atr:null;
  const scored=[
    ['4H bias',dir(h4)],['1H primary trend',dir(h1)],['15M breakout beyond prior eight bars',br],
    ['15M relative volume',rel==null?null:rel>=relVol],['15M range displacement',momentum],
    ['5M level retest',m5&&m15?!!r:null],['5M close back through zone',ret],['1M continuation close',confirm],
    ['180s executed flow share',flow==null?null:sign*flow>=flowMin?1:sign*flow<=-flowMin?-1:0],
    ['1H close on favorable side of setup',h1&&m15?d(h1.last.c,level)>=-1.5*m15.atr:null],
    ['Defined spot risk; no chase',m15&&m5&&num(spot)?geometry:null]
  ].map(([rule,s])=>({rule,status:s==null?'Unavailable':s===1||s===true?'Confirmed':s===-1?'Contradictory':'Unconfirmed'}));
  const score=scored.filter(s=>s.status==='Confirmed').length;
  const eligible=fresh&&num(spot)&&end-now>=minLeft*60000&&dir(h4)===1&&dir(h1)===1&&br===1&&rel>=relVol&&ret&&confirm&&geometry&&(candleOnly||(flow!=null&&sign*flow>=flowMin));
  return {direction,sign,score,grade:grade(score),scored,eligible:!!eligible,trigger,invalid,level,zone,
   breakout:br===1, risk, key:m15?direction+':'+m15.last.t:null, end,
   targets:geometry?[1,1.75,2.5].map(rr=>spot+sign*rr*risk):[],
   reason:!fresh?'Waiting for fresh Coinbase trades.':!F.every(f=>frames[f])?'Waiting for contiguous finalized candles on all five timeframes.':end-now<minLeft*60000?'No new entries with fewer than '+minLeft+' minutes in the hour.':dir(h4)!==1||dir(h1)!==1?'4H bias and 1H trend must agree.':br!==1?'Waiting for a 15M close beyond the range.':!(rel>=relVol)?'15M breakout needs enough completed volume.':!ret?'Waiting for the 5M test and reclaim of the breakout zone.':!confirm?'Waiting for a 1M continuation close after the 5M reclaim.':!geometry?'Waiting for spot within the entry band and a defined stop.':!eligible?'Waiting for aligned 180-second executed pressure.':'Trend, breakout, retest, execution close and flow agree.'};
 });
 return {frames,directions,entry:directions.find(d=>d.eligible),end};
}
const fee=p=>Math.ceil((0.07*p*(1-p)-1e-10)*100)/100;
function quote(contract,now){
 const q=contract?.book;
 return q&&q.ticker===contract.ticker&&q.observedAt<=now&&now-q.observedAt<=12000&&now<contract.close&&
  ['yes','no'].every(s=>q[s]&&['bid','ask'].every(k=>q[s][k]>0&&q[s][k]<1)&&q[s].bid<q[s].ask)?q:null;
}
function create({save=()=>{},initial=[],onTransition=()=>{}}={}){
 let active=null,last=null, rows=initial.filter(x=>x?.build===BUILD).slice(-500),keys=new Set(rows.map(x=>x.key));
 function persist(){save(rows.map(x=>({...x}))); }
 function finish(a,outcome,now,spot,contract){
  const q=quote(contract,now),same=contract?.ticker===a.paper?.ticker;
  let paperResult=null;
  if(a.paper&&same&&q&&outcome!=='censored'&&outcome!=='hour-end'){
   const bid=q[a.paper.side].bid;
   paperResult=Number((bid-a.paper.ask-fee(a.paper.ask)-fee(bid)).toFixed(4));
  }
  last={...a,status:outcome,closedAt:now,exit:spot,paperResult};
  rows=rows.map(x=>x.key===a.key?last:x);
  active=null;persist();onTransition(last);
 }
 return {
  get active(){return active},get last(){return last},get rows(){return rows},
  open(d,spot,now,contract){
   if(active||!d?.eligible||keys.has(d.key)||now>=d.end)return false;
   const q=quote(contract,now),side=d.sign===1?'yes':'no';
   active={...d,targets:[...d.targets],scored:d.scored?.map(x=>({...x})),build:BUILD,openedAt:now,entry:spot,status:'open',mfe:0,mae:0,hits:[],
    paper:q?{ticker:q.ticker,side,ask:q[side].ask,quoteAt:q.observedAt}:null};
   keys.add(d.key);rows=[...rows.slice(-499),active];persist();onTransition(active);return true;
  },
  tick({now,spot,fresh,gap=false,contract}){
   const a=active;if(!a)return;
   if(!fresh||gap||!num(spot)){finish(a,'censored',now,null,contract);return;}
   if(now>=a.end){finish(a,'hour-end',now,a.lastSpot??null,contract);return;}
   const move=a.sign*(spot-a.entry);
   a.lastSpot=spot;a.mfe=Math.max(a.mfe,move);a.mae=Math.max(a.mae,-move);
   if(a.sign*(spot-a.invalid)<=0){finish(a,'invalidated',now,spot,contract);return;}
   let hit=false;
   while(a.hits.length<a.targets.length&&a.sign*(spot-a.targets[a.hits.length])>=0){a.hits.push(now);hit=true;}
   if(a.hits.length===3){finish(a,'tp3',now,spot,contract);return;}
   if(now>=a.end-120000){finish(a,'time-exit',now,spot,contract);return;}
   if(hit){persist();onTransition({...a,status:'tp'+a.hits.length});}
  }
 };
}
function summarize(rows){
 const valid=rows.filter(a=>a.status!=='open'&&a.status!=='censored');
 const moves=valid.filter(a=>num(a.exit)).map(a=>a.sign*(a.exit-a.entry));
 const paper=valid.filter(a=>num(a.paperResult)).sort((a,b)=>a.closedAt-b.closedAt).map(a=>a.paperResult);
 function drawdown(values){let cash=0,peak=0,dd=0;for(const d of values){cash+=d;peak=Math.max(peak,cash);dd=Math.max(dd,peak-cash);}return dd;}
 return {total:rows.length,valid:valid.length,censored:rows.filter(a=>a.status==='censored').length,
  open:rows.filter(a=>a.status==='open').length,positive:moves.filter(v=>v>0).length,directionalN:moves.length,
  targets:[1,2,3].map(i=>valid.filter(a=>a.hits.length>=i).length),
  invalid:valid.filter(a=>a.status==='invalidated').length,
  failedBreakout:valid.filter(a=>a.status==='invalidated'&&!a.hits.length).length,
  early:valid.filter(a=>a.status==='time-exit').length,
  earlyPositive:valid.filter(a=>a.status==='time-exit'&&a.sign*(a.exit-a.entry)>0).length,
  mfe:valid.length?mean(valid.map(a=>a.mfe)):null,mae:valid.length?mean(valid.map(a=>a.mae)):null,
  paperN:paper.length,paperWins:paper.filter(x=>x>0).length,paperNet:paper.reduce((a,b)=>a+b,0),paperDrawdown:drawdown(paper),spotDrawdown:drawdown(valid.filter(a=>num(a.exit)).sort((a,b)=>a.closedAt-b.closedAt).map(a=>a.sign*(a.exit-a.entry)))};
}
return {BUILD,F,HOUR,bucket,aggregate,closed,frame,grade,evaluate,quote,fee,create,summarize};
});
