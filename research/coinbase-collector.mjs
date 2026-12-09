export const COINBASE_TICKER = 'https://api.exchange.coinbase.com/products/BTC-USD/ticker';
const CLOCK_SKEW_MS=3000, MAX_TRADE_AGE_MS=20000, COLLECTOR_TIMEOUT_MS=3500;
function positiveDecimal(value){
  if(typeof value!=='string'||!/^\d+(?:\.\d+)?$/.test(value)||!Number.isFinite(Number(value))||Number(value)<=0)return null;
  return value;
}
export function normalizeCoinbaseTicker(data,receivedMs,rttMs){
  if(!data||typeof data!=='object'||Array.isArray(data)||!Number.isFinite(receivedMs)||!Number.isFinite(rttMs)||rttMs<0)
    return {ok:false,kind:'invalid_payload'};
  const tradeId=data.trade_id, price=positiveDecimal(data.price);
  const exchangeMs=typeof data.time==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(data.time)?Date.parse(data.time):NaN;
  if(!Number.isSafeInteger(tradeId)||tradeId<=0||price===null||!Number.isFinite(exchangeMs))
    return {ok:false,kind:'invalid_trade'};
  const ageMs=receivedMs-exchangeMs;
  if(ageMs< -CLOCK_SKEW_MS)return {ok:false,kind:'clock_skew',ageMs};
  if(ageMs>MAX_TRADE_AGE_MS)return {ok:false,kind:'stale_trade',ageMs};
  const bid=positiveDecimal(data.bid),ask=positiveDecimal(data.ask);
  const hasQuote=bid!==null&&ask!==null&&Number(bid)<=Number(ask);
  return {ok:true,sample:{
    kind:'server_spot_ticker_v1', source:'coinbase_exchange', symbol:'BTC-USD',
    observed_at:new Date(receivedMs).toISOString(), trade_at:data.time,
    trade_id:tradeId, spot_usd:price, trade_age_ms:ageMs, request_duration_ms:Math.round(rttMs),
    bid_usd:hasQuote?bid:null, ask_usd:hasQuote?ask:null,
    quote_time_basis:'ticker fetch; independent quote timestamp unavailable',
    slot_at:new Date(Math.floor(receivedMs/60000)*60000).toISOString(),
  }};
}
function retrySeconds(h,nowMs){
  if(!h)return null;
  const num=/^\d+$/.test(h)?Number(h):Math.ceil((Date.parse(h)-nowMs)/1000);
  return Number.isFinite(num)&&num>=0?num:null;
}
export async function collectCoinbaseTicker(fetchFn=fetch,now=Date.now,mono=()=>performance.now()){
  const started=mono();
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),COLLECTOR_TIMEOUT_MS);
  try{
    const response=await fetchFn(COINBASE_TICKER,{method:'GET',redirect:'error',cache:'no-store',signal:ctrl.signal,headers:{Accept:'application/json'}});
    if(!response.ok)return {ok:false,kind:response.status===429?'rate_limited':'provider_http',status:response.status,retry_after_seconds:retrySeconds(response.headers.get('retry-after'),now())};
    let data;
    try{data=await response.json()}catch{return {ok:false,kind:ctrl.signal.aborted?'timeout':'invalid_json'}}
    return normalizeCoinbaseTicker(data,now(),mono()-started);
  }catch{return {ok:false,kind:ctrl.signal.aborted?'timeout':'transport_failure'}}
  finally{clearTimeout(timer)}
}
