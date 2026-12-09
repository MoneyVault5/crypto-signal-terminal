// Experimental offline Kalshi 15-minute direction evaluation; inputs are private/local, never commit exports.
const W=900000,D=180000,F=12000,M=40,GRID=[.35,.55,.75];
const time=v=>typeof v==='string'?Date.parse(v):NaN;
const good=v=>Number.isFinite(v)&&v>0;
const direction=x=>x>0?'UP':x<0?'DOWN':'WAIT';
const pick=(x,t)=>t!==null&&Math.abs(x)>=t?direction(x):'WAIT';
function summary(rows,total){
 const hits=rows.filter(r=>r.pred===r.actual).length;
 const counts=Object.fromEntries(['UP','DOWN'].map(side=>{const a=rows.filter(r=>r.pred===side);return [side,{calls:a.length,falseSignals:a.filter(r=>r.actual!==side).length}]}));
 return {calls:rows.length,hits,falseSignals:rows.length-hits,falseSignalRate:rows.length?(rows.length-hits)/rows.length:null,waits:total-rows.length,byDirection:counts,accuracy:rows.length?hits/rows.length:null,coverage:total?rows.length/total:null};
}
export function backtest(snapshots, settlements, {holdoutStartsAt=null}={}) {
 if(!Array.isArray(snapshots)||!Array.isArray(settlements))throw Error('Both inputs must be arrays');
 const validStart=t=>Number.isFinite(t)&&t%W===0, observed=new Map(), official=new Map();
 for(const row of snapshots){
  const p=row?.payload, start=time(p?.targetWindow), at=time(row?.received_at), captured=time(p?.timestamp), f=p?.flow;
  if(!validStart(start)||p.targetSource!=='kalshi'||p.source!=='Coinbase BTC-USD'||!Number.isFinite(at)||at>start+D||at<start+D-F||
   !Number.isFinite(captured)||captured<start||captured>at+500||at-captured>F||!good(p.spot)||!good(p.strike)||
   !Number.isFinite(p.tradeAgeSeconds)||p.tradeAgeSeconds<0||p.tradeAgeSeconds>5||
   !Number.isFinite(f?.coverageSeconds)||f.coverageSeconds<59||!Number.isFinite(f.buyBTC)||!Number.isFinite(f.sellBTC)||f.buyBTC<0||f.sellBTC<0||f.buyBTC+f.sellBTC<=0)continue;
  const basis=10000*(p.spot-p.strike)/p.strike, flow=(f.buyBTC-f.sellBTC)/(f.buyBTC+f.sellBTC);
  const o={at,strike:p.strike,score:.65*Math.tanh(basis/12)+.35*flow,baseline:direction(basis)};
  const old=observed.get(start);
  if(!old||old.at<at)observed.set(start,o);
  else if(old.at===at&&!old.ambiguous&&(old.score!==o.score||old.strike!==o.strike))observed.set(start,{at,ambiguous:true});
 }
 for(const m of settlements){
  const start=time(m?.windowStart),end=time(m?.windowEnd),published=time(m?.publishedAt);
  if(!validStart(start)||end!==start+W||!Number.isFinite(published)||published<end||
   m.venue!=='kalshi'||m.series!=='KXBTC15M'||m.final!==true||!/^KXBTC15M-[A-Z0-9]+-\d{2}$/.test(m.ticker||'')||
   !good(m.strike)||!['UP','DOWN'].includes(m.outcome))continue;
  const n={start,published,strike:m.strike,ticker:m.ticker,actual:m.outcome}, old=official.get(start);
  if(!old)official.set(start,n);
  else if(!old.ambiguous){
   if(old.strike!==n.strike||old.actual!==n.actual||old.ticker!==n.ticker)official.set(start,{ambiguous:true});
   else if(n.published<old.published)official.set(start,n);
  }
 }
 const canonical=[...official.values()].filter(m=>!m.ambiguous).sort((a,b)=>a.start-b.start);
 const rows=canonical.flatMap(m=>{const c=observed.get(m.start);return c&&!c.ambiguous&&Math.abs(c.strike-m.strike)<1e-7?[{...m,...c}]:[]});

 const tests=[], bins=[[.35,.55],[.55,.75],[.75,1.000001]];
 const bin=v=>bins.findIndex(([l,h])=>Math.abs(v)>=l&&Math.abs(v)<h);
 const cutoff=holdoutStartsAt===null?null:time(holdoutStartsAt);
 if(cutoff!==null&&!validStart(cutoff))throw Error('Holdout start must be a UTC quarter-hour');
 const dev=cutoff===null?null:rows.filter(r=>r.start<cutoff&&r.published<=cutoff);
 function choose(train){
  return GRID.map(t=>{
   const a=train.map(r=>({pred:pick(r.score,t),actual:r.actual})).filter(r=>r.pred!=='WAIT');
   const s=summary(a,train.length);return {t,n:s.calls,value:(s.hits+1)/(s.calls+2)};
  }).filter(x=>x.n>=Math.max(10,Math.ceil(train.length*.2))).sort((a,b)=>b.value-a.value||b.n-a.n||b.t-a.t)[0]?.t??null;
 }
 const fixed=dev&&dev.length>=M?choose(dev):null;
 const trainedBins=dev?bins.map(([low,high],i)=>{
  const a=dev.filter(r=>pick(r.score,fixed)!=='WAIT'&&bin(r.score)===i), hits=a.filter(r=>direction(r.score)===r.actual).length;
  return {low,high:Math.min(high,1),developmentCalls:a.length,developmentHits:hits,
   estimate:a.length>=10?(hits+1)/(a.length+2):null};
 }):[];
 for(const cur of rows){
  if(dev&&cur.start<cutoff)continue;
  const train=dev??rows.filter(r=>r.start<cur.start&&r.published<=cur.start+D);
  if(train.length<M)continue;
  const threshold=dev?fixed:choose(train),pred=pick(cur.score,threshold),i=bin(cur.score);
  tests.push({...cur,pred,threshold,training:train.length,bin:i,estimatedCorrect:pred==='WAIT'?null:trainedBins[i]?.estimate??null});

 }
 const strategy=tests.filter(r=>r.pred!=='WAIT'), baseline=tests.filter(r=>r.baseline!=='WAIT').map(r=>({...r,pred:r.baseline})), matched=strategy.filter(r=>r.baseline!=='WAIT');
 return {
  label:'Directional accuracy only; no fees, prices, fills, slippage, returns, or edge claim.',
  decisionMinutesFromOpening:D/60000,settlementWindowMinutes:W/60000,minTrainingWindows:M,
  officialWindows:canonical.length,eligibleWindows:rows.length,testWindows:tests.length,
  evaluation:dev?'Frozen chronological holdout':'Exploratory walk-forward',
  holdoutStartsAt:dev?new Date(cutoff).toISOString():null,developmentWindows:dev?.length??null,frozenThreshold:dev?fixed:null,
  status:strategy.length<30?'Insufficient out-of-sample evidence':dev?'Held-out research, not a validated trading edge':'Exploratory; require an untouched forward holdout',
  calibration:dev?(()=>{
   const calibrated=strategy.filter(r=>r.estimatedCorrect!==null);
   return {method:'Development-only beta(1,1) smoothed hit rate per fixed score band; minimum 10 calls per band.',
    estimatedCalls:calibrated.length,unestimatedCalls:strategy.length-calibrated.length,
    brierScore:calibrated.length?calibrated.reduce((v,r)=>v+(r.estimatedCorrect-Number(r.pred===r.actual))**2,0)/calibrated.length:null,
    bins:trainedBins.map((b,i)=>{const a=strategy.filter(r=>r.bin===i),hits=a.filter(r=>r.pred===r.actual).length;return {...b,holdoutCalls:a.length,holdoutHits:hits,observedCorrect:a.length?hits/a.length:null};})};
  })():null,
  strategy:summary(strategy,tests.length),spotVsStrikeBaseline:summary(baseline,tests.length),
  matchedStrategy:summary(matched,matched.length),matchedSpotVsStrikeBaseline:summary(matched.map(r=>({...r,pred:r.baseline})),matched.length),
  predictions:tests.map(({start,ticker,actual,pred,training,threshold,estimatedCorrect})=>({windowStart:new Date(start).toISOString(),ticker,actual,pred,training,threshold,estimatedCorrect}))
 };
}

export function normalizeKalshiPage(page) {
 if(!Array.isArray(page?.markets))throw Error('Expected an official Kalshi /markets JSON response');
 return page.markets.flatMap(m=>{
  if(m?.status!=='finalized'||m.market_type!=='binary'||m.is_provisional===true||m.strike_type!=='greater_or_equal'||
   !/^KXBTC15M-[A-Z0-9]+-\d{2}$/.test(m.ticker||'')||!['yes','no'].includes(m.result)||!good(m.floor_strike)||
   !/BTC price up in next 15 mins/i.test(m.title||'')||!(/CF Benchmarks.*BRTI/i.test(m.rules_primary||''))||
   !Number.isFinite(time(m.settlement_ts)))return [];
  const updated=time(m.updated_time), settled=time(m.settlement_ts);
  const publishedAt=new Date(Number.isFinite(updated)?Math.max(updated,settled):settled).toISOString();
  return [{venue:'kalshi',series:'KXBTC15M',ticker:m.ticker,windowStart:m.open_time,windowEnd:m.close_time,publishedAt,strike:m.floor_strike,outcome:m.result==='yes'?'UP':'DOWN',final:true}];
 });
}
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const read=p=>JSON.parse(readFileSync(p,'utf8'));
 if(![4,5].includes(process.argv.length)){console.error('Usage: node directional-backtest.mjs snapshots.json finalized-kalshi-settlements-or-api-page.json [holdout-start-UTC]');process.exitCode=2;}
 else try{const official=read(process.argv[3]);console.log(JSON.stringify(backtest(read(process.argv[2]),Array.isArray(official)?official:normalizeKalshiPage(official),{holdoutStartsAt:process.argv[4]??null}),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}

