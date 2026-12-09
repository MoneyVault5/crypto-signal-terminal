import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const MAX_GAP_MS=7500, MAX_AGE_MS=10000, WINDOW_MS=900000;
const STATUS=new Set(['ENTER_NOW','EXIT_TP_NOW','EXIT_SETUP_FAILED','REVERSAL','EXPIRED','STALE','WAIT','NO_ENTRY','ENTER_AT','HOLD','MARK_TAKEN','MARK_CLEARED']);
const MODES=new Set(['panel','model','manual']);
const epoch=x=>{
 if(typeof x==='string'&&/^\d{4}-\d\d-\d\dT/.test(x))x=Date.parse(x);
 return Number.isSafeInteger(x)&&x>=1000000000000&&x<=4102444800000?x:null;
};
const price=x=>typeof x==='number'&&Number.isFinite(x)&&x>0?x:null;
const side=x=>x==='UP'||x==='DOWN'?x:null;
const venue=x=>x==='kalshi'||x==='polymarket'?x:null;
const ageOk=(ref,t)=>t!==null&&ref-t>=-2000&&ref-t<=MAX_AGE_MS;
const pairKey=(r,s)=>JSON.stringify([r,s]);
const strikeKey=x=>x!==null&&Number.isSafeInteger(Math.round(x*100))?x:null;
const samePrice=(a,b)=>a!==null&&b!==null&&Math.abs(a-b)<1e-8;
const rate=(n,d)=>d?n/d:null;
const getCounter=()=>Object.create(null);
function count(obj,k){obj[k]=(obj[k]||0)+1}
function payload(r){return r?.payload&&typeof r.payload==='object'?r.payload:r}
function contractKey(info){
 if(![info.windowStartMs,info.windowEndMs].every(epoch)||info.windowStartMs%WINDOW_MS!==0||info.windowEndMs-info.windowStartMs!==WINDOW_MS||typeof info.ticker!=='string'||!info.ticker.trim()||strikeKey(price(info.strike))===null)return null;
 const inferred=/^KXBTC15M-/.test(info.ticker)?'kalshi':/^btc-updown-15m-/.test(info.ticker)?'polymarket':null;
 const v=venue(info.venue)||inferred;
 if(!v||(inferred&&v!==inferred))return null;
 return JSON.stringify([v,info.ticker.trim(),info.windowStartMs,info.windowEndMs,strikeKey(info.strike)]);
}
function officialOutcomes(rows){
 const result=new Map(), bad=new Set();
 for(const row of rows){
  if(!row||row.official!==true||!side(row.outcome))continue;
  const k=contractKey(row);if(!k)continue;
  if(result.has(k)&&result.get(k)!==row.outcome)bad.add(k);
  else result.set(k,row.outcome);
 }
 for(const k of bad)result.delete(k);
 return {result,bad};
}
function spotPoint(p){
 const t=epoch(p?.timestamp??p?.observedAtMs??p?.sampleAtMs);
 const s=price(p?.spot??p?.coinbaseSpot??p?.coinbase?.price);
 const timing=p?.feedTiming?.coinbase??p?.coinbase??{};
 const st=p?.feedFreshness?.coinbase?.state;
 const source=epoch(timing.exchangeAt??timing.sourceAtMs??p?.sourceAtMs);
 const received=epoch(timing.receivedAt??timing.receivedAtMs??p?.receivedAtMs);
 if(t===null||s===null||!ageOk(t,source)||!ageOk(t,received)||source-received>2000||st&&st!=='fresh')return null;
 return {t,s,source,received};
}
function sortedSpot(rows){
 const byTime=new Map(),bad=new Set();
 for(const row of rows){const p=spotPoint(payload(row));if(!p)continue;if(byTime.has(p.t)&&!samePrice(byTime.get(p.t).s,p.s))bad.add(p.t);else byTime.set(p.t,p)}
 for(const t of bad)byTime.delete(t);
 return {points:[...byTime.values()].sort((a,b)=>a.t-b.t),bad};
}
function upperIndex(points,t){let lo=0,hi=points.length;while(lo<hi){const mid=(lo+hi)>>1;if(points[mid].t<=t)lo=mid+1;else hi=mid}return lo}
function replay(entry,points){
 const dir=entry.side==='UP'?1:-1, p0=price(entry.markSpot??entry.spot), invalid=price(entry.invalidationPrice);
 const targets=(Array.isArray(entry.targets)?entry.targets:[entry.targetPrice]).slice(0,3).map(x=>price(typeof x==='object'?x?.price:x));
 if(!p0||!invalid||!targets.length||targets.some(t=>t===null)||targets.some((t,i)=>dir*(t-(targets[i-1]??p0))<=0)||dir*(p0-invalid)<=0)return {kind:'levels_unverified',highestTP:0,invalidated:false};
 const t0=entry.observedAtMs, end=epoch(entry.windowEndMs)??(Math.floor(t0/WINDOW_MS)+1)*WINDOW_MS;
 if(end<=t0||end>t0+WINDOW_MS)return {kind:'window_unverified',highestTP:0,invalidated:false};
 let last=t0, latestSource=entry.sourceAtMs, highestTP=0, first=null;
 for(let i=upperIndex(points,t0);i<points.length;i++){
  const p=points[i];if(p.t>end)break;
  if(p.source<=latestSource)continue;
  if(p.t-last>MAX_GAP_MS)return {kind:first??'censored_gap',highestTP,invalidated:false,followupCensored:true};
  last=p.t;latestSource=p.source;
  if(dir*(p.s-invalid)<=0)return {kind:first??'invalidation_first',highestTP,invalidated:true};
  while(highestTP<targets.length&&dir*(p.s-targets[highestTP])>=0){highestTP++;first??='tp1_first'}
  if(highestTP===targets.length)return {kind:first,highestTP,invalidated:false};
 }
 // Do not treat an imminent settlement as covered just because the prior mark was recent.
 if(end-last>MAX_GAP_MS)return {kind:first??'censored_missing_close',highestTP,invalidated:false,followupCensored:true};
 return {kind:first??'neither_by_last_sample',highestTP,invalidated:false};
}

function setupValue(x){return (Number.isSafeInteger(x)&&x>0)?x:null}
function versionedEvents(rows){
 const events=new Map(), conflicting=new Set(), runs=new Map();
 const diag={version1Rows:0,version2Rows:0,invalidEvents:0,duplicates:0,conflicting:0,reportedOverflow:0,reportedCleared:0,sequenceGapsObserved:0};
 for(const row of rows){
  const p=payload(row),j=p?.decisionResearch;
  if(j?.version===1){diag.version1Rows++;continue}
  if(j?.version!==2||j?.source!=='browser'||p?.capture?.source&&p.capture.source!=='browser')continue;
  diag.version2Rows++;
  if(typeof j.runId!=='string'||!j.runId||j.runId.length>128||!Array.isArray(j.events))continue;
  const run=runs.get(j.runId)??{overflow:0,cleared:0};
  run.overflow=Math.max(run.overflow,Number.isSafeInteger(j.overflowTotal)&&j.overflowTotal>=0?j.overflowTotal:0);
  run.cleared=Math.max(run.cleared,Number.isSafeInteger(j.clearedTotal)&&j.clearedTotal>=0?j.clearedTotal:0);
  runs.set(j.runId,run);
  for(const e of j.events){
   if(!e||!STATUS.has(e.status)||!MODES.has(e.mode)||epoch(e.observedAtMs)===null||!Number.isSafeInteger(e.sequence)||e.sequence<1){diag.invalidEvents++;continue}
   const clean={...e,runId:j.runId};
   const canonical=JSON.stringify(Object.keys(clean).sort().map(key=>[key,clean[key]]));
   const k=pairKey(j.runId,e.sequence),seen=events.get(k);
   if(seen){if(seen.canonical===canonical)diag.duplicates++;else conflicting.add(k)}
   else events.set(k,{clean,canonical});
  }
 }
 for(const k of conflicting)events.delete(k);
 diag.conflicting=conflicting.size;
 for(const v of runs.values()){diag.reportedOverflow+=v.overflow;diag.reportedCleared+=v.cleared}
 const sorted=[...events.values()].map(x=>x.clean).sort((a,b)=>a.runId.localeCompare(b.runId)||a.sequence-b.sequence);
 const seq=new Map();
 for(const e of sorted){const old=seq.get(e.runId);if(old!==undefined&&e.sequence>old+1)diag.sequenceGapsObserved+=e.sequence-old-1;seq.set(e.runId,e.sequence)}
 return {events:sorted,diag};
}
export function analyze(input){
 const rows=Array.isArray(input)?input:input?.snapshots;
 if(!Array.isArray(rows))throw Error('Provide snapshots as an array or {snapshots:[...], settlements:[...]}');
 const settleRows=Array.isArray(input.settlements)?input.settlements:[];
 const modeCounts={model:getCounter(),panel:getCounter(),manual:getCounter()};
 const {events,diag}=versionedEvents(rows);
 const grouped=new Map(), opens=new Map(), terminals=new Map(), enteredWithMissingSetup=[];
 for(const e of events){
  count(modeCounts[e.mode],e.status);
  if(e.mode!=='model')continue;
  const setup=setupValue(e.setup);
  if(setup===null){if(e.status==='ENTER_NOW')enteredWithMissingSetup.push(e);continue}
  const k=pairKey(e.runId,setup);
  if(!grouped.has(k))grouped.set(k,[]);
  grouped.get(k).push(e);
  if(e.status==='ENTER_NOW'&&!opens.has(k))opens.set(k,e);
  if(['EXIT_TP_NOW','EXIT_SETUP_FAILED','REVERSAL','EXPIRED'].includes(e.status)&&opens.has(k))terminals.set(k,(terminals.get(k)||0)+1);
 }
 const spotRows=Array.isArray(input?.spotSamples)?input.spotSamples:rows;
 const spot=sortedSpot(spotRows), outcomes=officialOutcomes(settleRows);
 const candidatesByWindow=new Map(), replayCounts=getCounter();
 const tp={tp1:0,tp2:0,tp3:0};const eligible={tp1:0,tp2:0,tp3:0};
 let entries=0,invalidEntries=0,ambiguousSetups=0,confirmedOfficialCandidates=0,entriesWithJournalExits=0,sourceAware=0,followupCensored=0;
 for(const [k,e] of opens){
  entries++;
  const t=epoch(e.observedAtMs),source=epoch(e.sourceAtMs),receipt=epoch(e.receivedAtMs),candle=epoch(e.candleCloseAtMs);
  const group=grouped.get(k);
  if(group.some(x=>x.side&&side(x.side)!==e.side)||group.some((x,i)=>i>0&&x.observedAtMs<group[i-1].observedAtMs)){ambiguousSetups++;continue}
  if(!side(e.side)||!ageOk(t,source)||!ageOk(t,receipt)||source>receipt+2000||candle!==null&&candle>t){invalidEntries++;continue}
  sourceAware++;
  if(terminals.has(k))entriesWithJournalExits++;
  const r=replay(e,spot.points);count(replayCounts,r.kind);
  if(r.followupCensored)followupCensored++;
  for(let i=1;i<=3;i++){
   const field='tp'+i;
   if(r.highestTP>=i)tp[field]++;
   const candidates=Array.isArray(e.targets)?e.targets:[e.targetPrice];
   if(candidates.length>=i&&r.kind!=='levels_unverified'&&r.kind!=='window_unverified'&&
    (r.highestTP>=i||(!r.followupCensored&&(r.invalidated||r.kind==='neither_by_last_sample'))))eligible[field]++;
  }
  const ck=contractKey(e);
  if(!ck||t<e.windowStartMs||t>=e.windowEndMs)continue;
  confirmedOfficialCandidates++;
  const id=JSON.stringify([venue(e.venue)||(/^KXBTC15M-/.test(e.ticker)?'kalshi':'polymarket'),e.windowStartMs]);
  const old=candidatesByWindow.get(id);
  if(!old||t<old.event.observedAtMs)candidatesByWindow.set(id,{event:e,ck});
  else if(t===old.event.observedAtMs&&(e.side!==old.event.side||ck!==old.ck))old.ambiguous=true;
 }
 let labeled=0,correct=0,uncertainTies=0;
 for(const {event,ck,ambiguous} of candidatesByWindow.values()){
  if(ambiguous){uncertainTies++;continue}
  const outcome=outcomes.result.get(ck);if(!outcome)continue;
  labeled++;if(outcome===event.side)correct++;
 }
 const falseEntries=replayCounts.invalidation_first||0, tpFirst=replayCounts.tp1_first||0;
 return {
  version:1,
  journal:{...diag,events:events.length,modeStatusCounts:modeCounts},
  modelEntries:{uniqueSetups:entries,withoutSetupId:enteredWithMissingSetup.length,ineligibleFreshnessOrSide:invalidEntries,ambiguousSetups,sourceAware,entriesWithJournalExits},
  spotReplay:{samples:spot.points.length,conflictingSampleTimestamps:spot.bad.size,gapBudgetMs:MAX_GAP_MS,counts:replayCounts,followupCensored,tpHits:tp,tpEligible:eligible,
   falseEntrySampled:{count:falseEntries,eligibleFirstHit:falseEntries+tpFirst,rate:rate(falseEntries,falseEntries+tpFirst)}},
  officialDirectional:{eligibleEntries:confirmedOfficialCandidates,windows:candidatesByWindow.size,ambiguousEarliestTies:uncertainTies,conflictingSettlements:outcomes.bad.size,labeled,unlabeled:candidatesByWindow.size-labeled-uncertainTies,correct,accuracy:rate(correct,labeled),unit:'first eligible model entry per venue and 15-minute window'},
  notMeasured:{missedOpportunity:'No frozen independent opportunity definition plus complete decision coverage.',
   prematureExit:'No verified user fills or executable instrument bid/ask and continuous counterfactual.',
   profitAndLoss:'No executable instrument quotes, fills, fees or slippage.',
   note:'All replay hits are BTC spot samples, not trades or contract fills. Sampling can miss crossings. Final unreported browser buffer loss remains possible.'}
 };
}
function parseFile(name){
 const t=readFileSync(name==='-'?0:name,'utf8');
 try{return JSON.parse(t)}catch{const a=t.trim().split(/\r?\n/).filter(Boolean);return a.map((line,i)=>{try{return JSON.parse(line)}catch{throw Error('Invalid JSON on line '+(i+1))}})}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 try{
  const [name,settlementFile]=process.argv.slice(2);
  if(!name||name==='--help'){console.error('Usage: node research/decision-outcomes.mjs snapshots.json|snapshots.ndjson|- [official-settlements.json]');process.exitCode=name?0:2}
  else {
   let input=parseFile(name);
   if(settlementFile){const s=parseFile(settlementFile);input={...(Array.isArray(input)?{snapshots:input}:input),settlements:Array.isArray(s)?s:s.settlements}}
   console.log(JSON.stringify(analyze(input),null,2));
  }
 }catch(error){console.error(error.message);process.exitCode=1}
}

