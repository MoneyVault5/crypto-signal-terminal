// Read-only Kalshi top of book. Authentication is enforced by the existing owner-only strike relay.
const origin='https://moneyvault5.github.io';
const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey',
  'Access-Control-Allow-Methods':'GET, OPTIONS','Cache-Control':'no-store','Vary':'Origin'};
const host='https://external-api.kalshi.com/trade-api/v2';
const duration=900000;
const tickerRe=/^KXBTC15M-[A-Z0-9]+-\d{2}$/;
const response=(status,body)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json','X-Content-Type-Options':'nosniff'}});
function best(a) {
  if(!Array.isArray(a)||a.length>10)return null;
  const vals=a.map(row=>Array.isArray(row)&&row.length===2&&row.every(z=>typeof z==='string'&&/^\d+(\.\d+)?$/.test(z))
    ?{price:Number(row[0]),quantity:Number(row[1])}:null);
  if(vals.some(x=>!x||!Number.isFinite(x.price)||x.price<=0||x.price>=1||!Number.isFinite(x.quantity)||x.quantity<=0))return null;
  return vals.reduce((a,b)=>!a||b.price>a.price?b:a,null);
}
const ask=b=>({price:Number((1-b.price).toFixed(4)),quantity:b.quantity});
Deno.serve(async req=>{
  if(req.headers.get('origin')!==origin)return new Response(null,{status:403});
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(req.method!=='GET')return response(405,{error:'GET only'});
  if(new URL(req.url).search)return response(400,{error:'Query parameters not accepted'});
  const authorization=req.headers.get('authorization'),apikey=req.headers.get('apikey');
  if(!authorization?.startsWith('Bearer ')||!apikey?.startsWith('sb_publishable_'))return response(401,{error:'Private terminal sign-in required'});
  const supabaseURL=Deno.env.get('SUPABASE_URL');
  if(!supabaseURL)return response(503,{error:'Project URL unavailable'});
  try{
    const s=await fetch(supabaseURL+'/functions/v1/btc-kalshi-strike',{
      headers:{origin,authorization,apikey},signal:AbortSignal.timeout(6500),redirect:'error'});
    if(!s.ok)return response([401,403].includes(s.status)?s.status:503,{error:'Current authorized strike unavailable'});
    const m=await s.json(),now=Date.now(),start=Math.floor(now/duration)*duration;
    if(m.series!=='KXBTC15M'||m.index!=='CF Benchmarks BRTI'||!tickerRe.test(m.ticker)||
      m.windowStart!==start||m.windowEnd!==start+duration||!Number.isFinite(m.strike)||m.strike<=0)
      return response(503,{error:'Current contract not verified'});
    const r=await fetch(host+'/markets/'+encodeURIComponent(m.ticker)+'/orderbook?depth=5',{
      headers:{Accept:'application/json'},signal:AbortSignal.timeout(3000),redirect:'error'});
    if(!r.ok)return response(503,{error:'Order book unavailable'});
    const b=(await r.json()).orderbook_fp;
    const relayAt=Date.now();
    if(relayAt>=m.windowEnd)return response(503,{error:'Contract rolled over'});
    const yes=best(b?.yes_dollars),no=best(b?.no_dollars);
    if(!yes||!no||yes.price+no.price>=1-1e-10)return response(503,{error:'Two-sided, uncrossed depth unavailable'});
    return response(200,{ticker:m.ticker,strike:m.strike,windowStart:m.windowStart,windowEnd:m.windowEnd,
      relayAt,exchangeAt:null,integrity:'valid',sides:{UP:{bid:yes,ask:ask(no)},DOWN:{bid:no,ask:ask(yes)}}});
  }catch{return response(503,{error:'Verified current order book unavailable'});}
});
