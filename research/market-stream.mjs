// Paper-only browser-independent collector. No account credentials or trading methods.
export const CAPTURE_BUILD = 'market-stream-v1';
export const PRODUCT = 'BTC-USD';
export const SERIES = 'KXBTC15M';
export const BUCKETS = [60_000,300_000,900_000];
export const COINBASE_WS = 'wss://ws-feed.exchange.coinbase.com';
export const COINBASE_HTTP = 'https://api.exchange.coinbase.com';
export const KALSHI_HTTP = 'https://external-api.kalshi.com/trade-api/v2';
export const iso = ms => new Date(ms).toISOString();
const positive = x => typeof x === 'string' && /^\d+(?:\.\d+)?$/.test(x) && Number.isFinite(+x) && +x>0;
const stamp = x => typeof x === 'string' && Number.isFinite(Date.parse(x)) ? Date.parse(x) : null;
const units = x => { const [a,b=''] = x.split('.'); return BigInt(a)*100_000_000n+BigInt(b.padEnd(8,'0')); };
const canonicalDecimal = x => x.includes('.') ? x.replace(/0+$/,'').replace(/\.$/,'') : x;
const fractionalNanoseconds = s => Number((s.match(/\.(\d{1,9})Z$/)?.[1]??'').padEnd(9,'0'));
function timeDiffNs(a,b) {
  return Math.abs((Math.floor(a.exchangeMs/1000)-Math.floor(b.exchangeMs/1000))*1e9+
    fractionalNanoseconds(a.exchangeAt)-fractionalNanoseconds(b.exchangeAt));
}
const decimal = x => {const v=x<0n?-x:x;return (x<0n?'-':'')+(v/100_000_000n)+'.'+String(v%100_000_000n).padStart(8,'0');};
export function normalizeTrade(raw, receiptMs, via='ws'){
  const id=raw?.trade_id, at=stamp(raw?.time);
  if(!Number.isSafeInteger(id) || id<=0 || at===null || at>receiptMs+3000 ||
     !positive(raw?.price) || !positive(raw?.size) || !/^\d+(?:\.\d{1,8})?$/.test(raw.size) ||
     !['buy','sell'].includes(raw?.side) || !Number.isSafeInteger(receiptMs)) return null;
  return {t:'trade',id,price:raw.price,qty:raw.size,aggressor:raw.side==='sell'?'buy':'sell',
          exchangeAt:raw.time,receiptAt:iso(receiptMs),via,exchangeMs:at,receiptMs};
}

export class TradeCapture {
  constructor(emit=()=>{},options={}){
    this.emit=emit; this.maxHeartbeatAge=options.maxHeartbeatAge??3500;
    this.retention=options.retention??45*60_000; this.maxPending=options.maxPending??200_000;
    this.pending=new Map(); this.seen=new Map(); this.trades=[]; this.head=null;
    this.maxSeen=null; this.checkpoint=null; this.connected=false; this.session=0;
    this.anchor=null; this.unhealthySince=null; this.accepted=0; this.duplicates=0;
    this.late=0; this.gaps=0; this.recovered=0; this.dataFault=false;
  }
  note(type,ms,extra={}){ this.emit({t:type,receiptAt:iso(ms),session:this.session,...extra}); }
  open(ms){ this.session++; this.connected=true; this.checkpoint=null; this.mark('session_open',ms); }
  close(ms,reason){ if(!this.connected)return; this.connected=false;this.checkpoint=null;this.mark('session_closed',ms,{reason}); }
  mark(type,ms,extra={}){ if(this.unhealthySince===null)this.unhealthySince=ms;this.note(type,ms,extra); }
  heartbeat(raw,ms){
    const at=stamp(raw?.time),id=raw?.last_trade_id;
    if(!Number.isSafeInteger(id)||id<=0||at===null||at>ms+3000 || ms-at>this.maxHeartbeatAge){
      this.mark('heartbeat_invalid',ms);this.checkpoint=null;return;
    }
    if(this.checkpoint && (id<this.checkpoint.id || at<this.checkpoint.exchangeMs)){
      this.note('heartbeat_out_of_order',ms,{id});return;
    }
    if(this.head===null){ this.head=id;this.anchor=at;this.maxSeen=Math.max(id,this.maxSeen??id);
      for(const key of this.pending.keys())if(key<=id)this.pending.delete(key);
      this.drain();
    }
    this.checkpoint={id,exchangeMs:at,receiptMs:ms}; this.note('heartbeat',ms,{id,exchangeAt:raw.time});
    this.health(ms);
  }
  trade(trade){
    if(!trade)return;
    const {id,receiptMs:ms}=trade;
    const prior=this.seen.get(id);
    if(prior){
      // Exchange REST can serialize the same match one microsecond later than WS.
      // Never tolerate a time discrepancy that could move the match to a different UTC bar.
      const ns=timeDiffNs(prior,trade);
      const sameTime=ns===0||(prior.via!==trade.via&&ns<=1000&&Math.floor(prior.exchangeMs/60_000)===Math.floor(trade.exchangeMs/60_000));
      if(sameTime&&canonicalDecimal(prior.price)===canonicalDecimal(trade.price)&&units(prior.qty)===units(trade.qty)&&prior.aggressor===trade.aggressor){
        if(ns) this.note('provider_timestamp_representation',ms,{id,deltaNs:ns});
        if(trade.via==='ws'){this.duplicates++;this.note('duplicate',ms,{id,via:trade.via});}
      }else{
        this.dataFault=true;this.mark('conflicting_trade',ms,{id});
      }
      return;
    }
    // Prior to the first heartbeat, retain observations but never claim their continuity.
    if(this.head!==null && id<=this.head){if(trade.via==='ws'){this.late++;this.note('late_or_preanchor',ms,{id});}return;}
    if(this.head!==null && id>this.head+1 && (this.maxSeen??this.head)<=this.head){
      this.gaps++;this.mark('trade_gap',ms,{from:this.head+1,to:id-1});
    }
    if(this.maxSeen!==null && id<this.maxSeen && trade.via==='ws'){this.late++;this.note('out_of_order',ms,{id});}
    if(this.pending.size>=this.maxPending){this.reset(ms,'pending_limit');return;}
    this.maxSeen=Math.max(id,this.maxSeen??id); this.seen.set(id,trade);this.pending.set(id,trade);
    this.trades.push(trade); this.accepted++; if(trade.via==='rest')this.recovered++;
    const {exchangeMs,receiptMs,...journal}=trade;
    this.emit({...journal,session:this.session});
    if(this.head!==null)this.drain();
  }
  drain(){while(this.pending.has(this.head+1)){this.pending.delete(++this.head);}}
  reset(ms,reason){
    this.mark('integrity_reset',ms,{reason,previousHead:this.head,previousMax:this.maxSeen});
    this.pending.clear();this.seen.clear();this.trades=[];this.head=null;this.maxSeen=null;
    this.checkpoint=null;this.anchor=null;this.dataFault=false;
  }
  health(ms){
    const cp=this.checkpoint;
    const bound=cp?Math.max(cp.id,this.maxSeen??cp.id):this.maxSeen;
    const reasons=[];
    if(!this.connected)reasons.push('disconnected');
    if(!cp || ms-cp.receiptMs>this.maxHeartbeatAge || ms-cp.exchangeMs>this.maxHeartbeatAge) reasons.push('heartbeat_stale');
    if(this.head===null)reasons.push('no_anchor');
    if(this.head!==null && bound!==null && this.head<bound)reasons.push('unresolved_trade_ids');
    if(this.dataFault)reasons.push('conflicting_trade');
    if(reasons.length){
      if(this.unhealthySince===null)this.mark('integrity_lost',ms,{reasons,head:this.head,bound});
    }else if(this.unhealthySince!==null){
      this.note('integrity_recovered',ms,{since:iso(this.unhealthySince),head:this.head});
      this.unhealthySince=null;
    }
    return {status:reasons.length?'unverified':'verified',reasons,head:this.head,watermark:cp?.id??null,
            checkpointAt:cp?iso(cp.receiptMs):null,sequenceTarget:bound};
  }
  repairBounds(){
    if(this.head===null||this.checkpoint===null||!this.connected)return null;
    const end=Math.max(this.checkpoint.id,this.maxSeen??0);
    return end>this.head?{from:this.head+1,to:end}:null;
  }
  state(asOf){
    // State is called in real time. Archive replay must feed records in recorded receipt order.
    const integrity=this.health(asOf);
    this.trades=this.trades.filter(t=>this.pending.has(t.id)||t.exchangeMs>=asOf-this.retention);
    if(this.seen.size>this.trades.length+5000){
      this.seen=new Map(this.trades.map(t=>[t.id,t]));
    }
    const flowStart=asOf-60_000;
    let buy=0n,sell=0n,cvd=0n;
    const flowUsable=integrity.status==='verified'&&this.anchor!==null&&this.anchor<=flowStart;
    // CVD is computed over the retained trailing 15 minutes, not over only the current bar.
    const cvdStart=asOf-900_000;
    const cvdUsable=integrity.status==='verified'&&this.anchor!==null&&this.anchor<=cvdStart;
    const closed=BUCKETS.map(periodMs=>{
      const end=Math.floor(asOf/periodMs)*periodMs;
      return {periodMs,start:end-periodMs,end,bar:null,trades:0,open:null,close:null,low:null,high:null,buy:0n,sell:0n};
    });
    const watermark=this.checkpoint?.exchangeMs??-Infinity;
    for(const t of this.trades){
      if(t.receiptMs>asOf || t.exchangeMs>asOf || this.anchor===null || t.exchangeMs<this.anchor || t.id>this.head)continue;
      const qty=units(t.qty);
      if(t.exchangeMs>flowStart){if(t.aggressor==='buy')buy+=qty;else sell+=qty;}
      if(t.exchangeMs>cvdStart)cvd+=t.aggressor==='buy'?qty:-qty;
      for(const b of closed){
        if(t.exchangeMs<b.start||t.exchangeMs>=b.end)continue;
        b.trades++;if(b.open===null||t.id<b.open.id)b.open=t;if(b.close===null||t.id>b.close.id)b.close=t;
        if(b.low===null||+t.price<+b.low)b.low=t.price;if(b.high===null||+t.price>+b.high)b.high=t.price;
        if(t.aggressor==='buy')b.buy+=qty;else b.sell+=qty;
      }
    }
    const bars=closed.map(b=>{
      const complete=integrity.status==='verified'&&this.anchor!==null&&this.anchor<=b.start&&watermark>=b.end;
      return {periodMs:b.periodMs,openAt:iso(b.start),closeAt:iso(b.end),complete,
              ...(complete&&b.trades?{o:b.open.price,h:b.high,l:b.low,c:b.close.price,v:decimal(b.buy+b.sell),
                buy:decimal(b.buy),sell:decimal(b.sell),trades:b.trades}:{}),
              ...(complete&&!b.trades?{trades:0,noTrade:true}:{})};
    });
    const latest=this.seen.get(this.head)??null;
    return {t:'state',receiptAt:iso(asOf),integrity,latest:latest&&latest.receiptMs<=asOf?
      {id:latest.id,price:latest.price,exchangeAt:latest.exchangeAt,receiptAt:latest.receiptAt}:null,
      flow:{windowMs:60_000,usable:flowUsable,buy:flowUsable?decimal(buy):null,sell:flowUsable?decimal(sell):null,
        netRatio:flowUsable&&buy+sell>0n?Number(buy-sell)/Number(buy+sell):null},
      cumulativeDelta:{windowMs:900_000,usable:cvdUsable,btc:cvdUsable?decimal(cvd):null},bars};
  }
}

export function normalizeMarket(m){
  const open=stamp(m?.open_time),close=stamp(m?.close_time);
  if(typeof m?.ticker!=='string'||!/^KXBTC15M-[A-Z0-9-]+$/.test(m.ticker)||m.market_type!=='binary'||
      m.is_provisional===true||m.strike_type!=='greater_or_equal'||open===null||close===null||close-open!==900_000||open%900_000!==0)return null;
  const strike=(typeof m.floor_strike==='number' || positive(m.floor_strike))&&Number.isFinite(+m.floor_strike)&&+m.floor_strike>0?String(m.floor_strike):null;
  return {ticker:m.ticker,openAt:iso(open),closeAt:iso(close),
          expectedSettlementAt:stamp(m.expected_expiration_time)!==null?m.expected_expiration_time:null,
          strike,rule:m.strike_type??null,status:m.status??null,openMs:open,closeMs:close};
}
export function selectMarket(list,at){
  const start=Math.floor(at/900_000)*900_000;
  const matches=(Array.isArray(list)?list:[]).map(normalizeMarket).filter(m=>m&&m.openMs===start&&at<m.closeMs);
  return matches.length===1?matches[0]:null;
}
export function normalizeQuote(book,market,requested,receipt){
  if(!market||!market.strike||receipt>=market.closeMs||receipt<market.openMs||market.status!=='active')
    return {t:'quote',quality:'no_current_verified_contract',receiptAt:iso(receipt)};
  const k=book?.orderbook_fp;
  const best=list=>(Array.isArray(list)?list:[]).filter(x=>Array.isArray(x)&&positive(x[0])&&+x[0]<1&&positive(x[1])).sort((a,b)=>+b[0]-+a[0])[0]??null;
  const yes=best(k?.yes_dollars),no=best(k?.no_dollars);
  const base={t:'quote',ticker:market.ticker,strike:market.strike,closeAt:market.closeAt,requestedAt:iso(requested),receiptAt:iso(receipt),timestampBasis:'collector_receipt'};
  if(!yes||!no)return {...base,quality:'book_unavailable'};
  const yesTicks=Math.round(+yes[0]*10000),noTicks=Math.round(+no[0]*10000);
  if(yesTicks+noTicks>=10000)return {...base,quality:yesTicks+noTicks===10000?'locked':'crossed'};
  const tick=x=>(x/10000).toFixed(4);
  return {...base,quality:'usable_depth',yesBid:yes[0],yesBidSize:yes[1],yesAsk:tick(10000-noTicks),yesAskSize:no[1],
          noBid:no[0],noBidSize:no[1],noAsk:tick(10000-yesTicks),noAskSize:yes[1]};
}
export function normalizeSettlement(raw,exact,receipt){
  const m=normalizeMarket(raw),result=raw?.result,settlement=stamp(raw?.settlement_ts);
  if(!m||!exact||m.ticker!==exact.ticker||m.openMs!==exact.openMs||m.closeMs!==exact.closeMs||
      !m.strike||(exact.strike&&m.strike!==exact.strike)||m.status!=='finalized'||!['yes','no'].includes(result)||
      settlement===null||settlement<m.closeMs||settlement>receipt)return null;
  return {t:'settlement',ticker:m.ticker,strike:m.strike,openAt:m.openAt,closeAt:m.closeAt,
          officialResult:result,officialSettlementAt:raw.settlement_ts,receiptAt:iso(receipt)};
}
export async function getJson(url,fetcher=fetch){
  const res=await fetcher(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500),headers:{Accept:'application/json'}});
  if(!res.ok)throw new Error('HTTP '+res.status);
  return {data:await res.json(),headers:res.headers,receipt:Date.now()};
}
export async function recoverTrades(bounds,accept,{fetcher=fetch,maxPages=4}={}){
  let cursor=null,remaining=bounds.to-bounds.from+1;
  const seen=new Set();
  for(let page=0;page<maxPages;page++){
    const {data,headers,receipt}=await getJson(COINBASE_HTTP+'/products/'+PRODUCT+'/trades?limit=1000'+(cursor?'&after='+encodeURIComponent(cursor):''),fetcher);
    if(!Array.isArray(data)||!data.length)break;
    let oldest=Infinity;
    for(const raw of data){
      const candidate=normalizeTrade(raw,receipt,'rest');if(!candidate)continue;
      oldest=Math.min(oldest,candidate.id);
      if(candidate.id<bounds.from||candidate.id>bounds.to||seen.has(candidate.id))continue;
      seen.add(candidate.id);remaining--;accept(candidate);
    }
    if(oldest<=bounds.from||remaining<=0)break;
    const after=headers.get('cb-after');
    if(!after||after===cursor)break;
    cursor=after;
  }
  return {fetched:seen.size,remaining};
}

