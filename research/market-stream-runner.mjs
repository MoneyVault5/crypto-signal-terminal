#!/usr/bin/env node
import {createWriteStream,realpathSync} from 'node:fs';
import {dirname,isAbsolute,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createGzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {CAPTURE_BUILD,PRODUCT,SERIES,COINBASE_WS,KALSHI_HTTP,TradeCapture,normalizeTrade,
  selectMarket,normalizeQuote,normalizeSettlement,recoverTrades,getJson,iso} from './market-stream.mjs';

const options=new Map();
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i];if(!['--out','--seconds','--max-mib','--verify-reconnect'].includes(key)||!process.argv[i+1]||options.has(key))throw new Error('Usage: node research/market-stream-runner.mjs --out /private/file.ndjson.gz --seconds 180 [--max-mib 96] [--verify-reconnect 0]');options.set(key,process.argv[i+1]);}
const output=options.get('--out');
const seconds=Number(options.get('--seconds')??180),maxMiB=Number(options.get('--max-mib')??96);
const reconnectAfter=+options.get('--verify-reconnect')||0;
if(!output||!isAbsolute(output)||!output.endsWith('.ndjson.gz')||!Number.isInteger(seconds)||seconds<10||seconds>21600||
    !Number.isInteger(maxMiB)||maxMiB<1||maxMiB>512||reconnectAfter<0||reconnectAfter>=seconds-5)
  throw new Error('Absolute .ndjson.gz path outside the repository required; duration 10–21600 seconds and 1–512 MiB raw limit.');
const repoRoot=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const target=resolve(realpathSync(dirname(output)),resolve(output).split(sep).at(-1));
if(target.startsWith(repoRoot+sep))throw new Error('Capture data must be stored outside the repository.');
const outputFile=createWriteStream(target,{flags:'wx',mode:0o600});
const gzip=createGzip({level:3});
const done=pipeline(gzip,outputFile);
const started=Date.now(), deadline=started+seconds*1000;
const totals={},maxBytes=maxMiB*1024*1024;
let bytes=0,stopReason='deadline',written=0,stopping=false,archiveError=null;
done.catch(e=>{ archiveError=e; stopReason='output_error';stopping=true;});
let websocket=null,wsToken=0,lastFrame=0,lastConnect=0,openDeadline=0,nextConnect=started,backoff=250;
let forced=false, blackOut=0, previousStatsAt=0, maxActiveAge=0, recoverBusy=false,nextRecover=0,gapFirst=0;
let kalshiBusy=false,kalshiPromise, active=null, latestQuote=null, nextLookup=0,nextQuote=0,nextSettlement=0;
let verifiedStates=0,usableFlow=0,usableQuotes=0,maxReceiptLag=0,lagSamples=[],lastFlow=null;
const markets=new Map(),settlements=new Set(),barStarts=new Set();
function emit(e,finish=false){
  if(archiveError||(stopping&&!finish))return;
  const line=JSON.stringify({build:CAPTURE_BUILD,...e})+'\n';
  if(!finish&&(bytes+Buffer.byteLength(line)>maxBytes||gzip.writableLength>2*1024*1024)){
    stopping=true;stopReason='archive_size_or_backpressure_limit';return;
  }
  bytes+=Buffer.byteLength(line);gzip.write(line);totals[e.t]=(totals[e.t]??0)+1;written++;
}
const c=new TradeCapture(emit);
function drop(token,why,forcedDelay=0){
  if(token!==wsToken)return;
  wsToken++;
  c.close(Date.now(),why);
  const old=websocket;websocket=null;
  try{old?.close(1000,why.slice(0,100));}catch{}
  nextConnect=Date.now()+Math.max(backoff,forcedDelay);backoff=Math.min(backoff*2,10_000);
}
function connect(){
  const token=++wsToken;
  lastConnect=Date.now();openDeadline=lastConnect+9000;lastFrame=lastConnect;
  try{websocket=new WebSocket(COINBASE_WS);}catch{drop(token,'socket_create');return;}
  const local=websocket;
  local.addEventListener('open',()=>{
    if(token!==wsToken||stopping)return;
    c.open(Date.now());
    local.send(JSON.stringify({type:'subscribe',product_ids:[PRODUCT],channels:['heartbeat','matches']}));
  });
  local.addEventListener('message',({data})=>{
    if(token!==wsToken||stopping)return;
    const receipt=Date.now();lastFrame=receipt;
    let x;try{x=JSON.parse(data);}catch{c.mark('ws_invalid_json',receipt);return;}
    if(x.type==='error'){drop(token,'provider_ws_error');return;}
    if(x.product_id!==PRODUCT)return;
    if(x.type==='heartbeat'){c.heartbeat(x,receipt);backoff=250;return;}
    if(x.type!=='match')return;
    const event=normalizeTrade(x,receipt,'ws');
    if(!event){c.mark('ws_invalid_trade',receipt);return;}
    const age=receipt-event.exchangeMs;
    lagSamples.push(age);maxReceiptLag=Math.max(maxReceiptLag,age);
    if(lagSamples.length>200_000)lagSamples.splice(0,25_000);
    c.trade(event);
  });
  local.addEventListener('close',evt=>drop(token,'socket_closed_'+evt.code));
  local.addEventListener('error',()=>drop(token,'socket_error'));
}

function repair(now){
  const bounds=c.repairBounds();
  if(!bounds){gapFirst=0;return;}
  gapFirst ||= now;
  if(recoverBusy||now<nextRecover||now-gapFirst<500)return;
  if(now-gapFirst>35_000||bounds.to-bounds.from>10_000){
    c.reset(now,'unrecovered_trade_gap');gapFirst=0;return;
  }
  recoverBusy=true;nextRecover=now+2500;
  recoverTrades(bounds,trade=>{if(!stopping)c.trade(trade);}).then(r=>{
    if(!stopping)c.note('repair_result',Date.now(),r);
  },()=>{if(!stopping)c.note('repair_error',Date.now());}).finally(()=>{recoverBusy=false;});
}

function currentQuote(now){
  if(!latestQuote||!active||latestQuote.ticker!==active.ticker||now>=active.closeMs)
    return {quality:'unavailable',ageMs:null,usable:false};
  const ageMs=now-Date.parse(latestQuote.receiptAt);
  return {...latestQuote,ageMs,usable:latestQuote.quality==='usable_depth'&&ageMs>=0&&ageMs<=6_000};
}
async function kalshi(now){
  const windowStart=Math.floor(now/900_000)*900_000;
  if(active?.openMs!==windowStart){active=null;latestQuote=null;}
  if(now>=nextLookup){
    nextLookup=now+4000;
    try{
      const {data,receipt}=await getJson(KALSHI_HTTP+'/markets?series_ticker='+SERIES+'&status=open&limit=15');
      const candidate=selectMarket(data?.markets,receipt);
      if(candidate){
        if(!active||active.ticker!==candidate.ticker||active.strike!==candidate.strike||active.status!==candidate.status){
          latestQuote=null;emit({t:'contract',receiptAt:iso(receipt),...candidate});
        }
        if(candidate.strike&&candidate.status==='active')nextLookup=receipt+30_000;
        active=candidate;
        // Carry exact observed metadata into the later label lookup, not into the next active window.
        markets.set(candidate.ticker,candidate);
      }else{active=null;latestQuote=null;emit({t:'contract_unavailable',receiptAt:iso(receipt)});}
    }catch{active=null;latestQuote=null;emit({t:'contract_error',receiptAt:iso(Date.now())});}
  }
  if(active?.strike&&active.status==='active'&&now>=nextQuote){
    const requested=Date.now(),exact=active;nextQuote=requested+5000;
    try{
      const {data,receipt}=await getJson(KALSHI_HTTP+'/markets/'+encodeURIComponent(exact.ticker)+'/orderbook?depth=5');
      const quote=normalizeQuote(data,exact,requested,receipt);
      latestQuote=quote;if(quote.quality==='usable_depth')usableQuotes++;
      emit(quote);
    }catch{latestQuote=null;emit({t:'quote_error',ticker:exact.ticker,receiptAt:iso(Date.now())});}
  }
  if(now>=nextSettlement){
    nextSettlement=now+7000;
    for(const [ticker,exact] of markets){
      if(settlements.has(ticker)||now<exact.closeMs)continue;
      try{
        const {data,receipt}=await getJson(KALSHI_HTTP+'/markets/'+encodeURIComponent(ticker));
        const settled=normalizeSettlement(data?.market,exact,receipt);
        if(settled){settlements.add(ticker);emit(settled);}
      }catch{emit({t:'settlement_error',ticker,receiptAt:iso(Date.now())});}
      break;
    }
  }
}
function stats(now){
  const market=c.state(now);
  if(market.integrity.status==='verified'){verifiedStates++;const age=now-Date.parse(market.integrity.checkpointAt);maxActiveAge=Math.max(maxActiveAge,age);}
  if(market.flow.usable){usableFlow++;lastFlow=market.flow;}
  for(const b of market.bars)if(b.complete&&!barStarts.has(b.periodMs+'|'+b.openAt)){
    barStarts.add(b.periodMs+'|'+b.openAt);emit({t:'closed_bar',receiptAt:iso(now),...b});
  }
  const contract=active&&now<active.closeMs&&now>=active.openMs?active:null;
  emit({...market,contract:contract?{ticker:contract.ticker,strike:contract.strike,openAt:contract.openAt,closeAt:contract.closeAt,remainingMs:contract.closeMs-now}:null,
        quote:currentQuote(now),executionMode:'paper-only-no-orders'});
}
const signal=()=>{stopReason='interrupt';stopping=true;};
process.once('SIGINT',signal);process.once('SIGTERM',signal);
emit({t:'start',receiptAt:iso(started),plannedStopAt:iso(deadline),maxRawBytes:maxBytes,mode:'bounded-archive'});
while(!stopping&&Date.now()<deadline){
  const now=Date.now();
  if(reconnectAfter&&!forced&&now>=started+reconnectAfter*1000&&websocket){
    forced=true;blackOut=now+2000;drop(wsToken,'intentional_verification_disconnect',2000);
  }
  if(!websocket&&now>=nextConnect&&now>=blackOut)connect();
  if(websocket&&((!c.connected&&now>openDeadline)||(c.connected&&(now-lastFrame>5500||
      (c.checkpoint?now-c.checkpoint.receiptMs>5500:now>openDeadline)))))drop(wsToken,'silent_or_open_timeout');
  repair(now);
  if(!kalshiBusy&&(now>=nextLookup||(active?.strike&&now>=nextQuote)||now>=nextSettlement||
      (active&&now>=active.closeMs))){
    if(active&&now>=active.closeMs)nextLookup=now;
    kalshiBusy=true;kalshiPromise=kalshi(now).finally(()=>{kalshiBusy=false;});
  }
  if(now>=previousStatsAt+1000){previousStatsAt=now;stats(now);}
  await sleep(50);
}
c.close(Date.now(),stopReason);
stopping=true;
try{websocket?.close();}catch{}
const p=[...lagSamples].sort((a,b)=>a-b), pct=x=>p.length?p[Math.min(p.length-1,Math.floor(x*p.length))]:null;
const summary={t:'finish',receiptAt:iso(Date.now()),reason:stopReason,stats:{...totals},rawBytes:bytes,archiveRows:written,
  liveTrades:c.accepted-c.recovered,recoveredTrades:c.recovered,duplicates:c.duplicates,outOfOrder:c.late,idGapEvents:c.gaps,
  verifiedStates,usableFlow,usableQuotes,closedBars:barStarts.size,finalizedContracts:settlements.size,
  maxHeartbeatReceiptAgeMs:maxActiveAge,tradeReceiptLagP50Ms:pct(.50),tradeReceiptLagP95Ms:pct(.95),tradeReceiptLagMaxMs:maxReceiptLag,
  forcedReconnect:forced,lastFlow,lastConnectAt:iso(lastConnect||started)};
emit(summary,true);gzip.end();await done;
console.log(JSON.stringify(summary));
if(stopReason==='archive_size_or_backpressure_limit')process.exitCode=2;
// A network request already in flight may fail on shutdown. It is never serialized after the finish record.
if(kalshiPromise)await Promise.race([kalshiPromise,sleep(100)]);

