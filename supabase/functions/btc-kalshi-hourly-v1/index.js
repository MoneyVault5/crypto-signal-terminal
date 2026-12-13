// Read-only relay for hourly threshold contracts. Separate from the 15m relays.
const ORIGIN='https://moneyvault5.github.io', HOST='https://external-api.kalshi.com/trade-api/v2';
const HOUR=3600000, SERIES='KXBTCD', INDEX='CF Benchmarks BRTI';
const TICKER=/^KXBTCD-[A-Z0-9]+-T\d+(\.\d+)?$/;
const headers={'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'authorization, apikey','Access-Control-Allow-Methods':'GET, OPTIONS','Cache-Control':'no-store','Vary':'Origin'};
const response=(status,data)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json','X-Content-Type-Options':'nosniff'}});
function snapshot(m,start,end){
 const open=Date.parse(m.open_time),close=Date.parse(m.close_time),expires=Date.parse(m.expiration_time||m.expected_expiration_time);
 if(m.status!=='active'||open!==start||close!==end||!(expires>=close&&expires-close<=1800000)||
    !TICKER.test(m.ticker)||!/^KXBTCD-[A-Z0-9]+$/.test(m.event_ticker)||!m.ticker.startsWith(m.event_ticker+'-T')||
    m.strike_type!=='greater'||typeof m.floor_strike!=='number'||m.floor_strike<=0||!Number.isFinite(m.floor_strike)||
    Number(m.ticker.split('-T').at(-1))!==m.floor_strike||!m.rules_primary?.includes('Bitcoin Real-Time Index (BRTI)'))return null;
 return {series:SERIES,index:INDEX,ticker:m.ticker,event:m.event_ticker,strike:m.floor_strike,strikeType:m.strike_type,open,close,expires};
}
const bid=(a)=>Array.isArray(a)?Math.max(0,...a.slice(0,5).filter(x=>Array.isArray(x)&&x.length===2&&x.every(v=>typeof v==='string'&&/^\d+(\.\d+)?$/.test(v))&&Number(x[0])>0&&Number(x[0])<1&&Number(x[1])>=1).map(x=>Number(x[0]))):0;
let memo=null;
async function markets(start,end){
 if(memo?.start===start&&Date.now()-memo.at<=30000)return memo.rows;
 const params=new URLSearchParams({series_ticker:SERIES,status:'open',limit:'1000',min_close_ts:String((end-1000)/1000),max_close_ts:String((end+1000)/1000)});
 const r=await fetch(HOST+'/markets?'+params,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(3500),redirect:'error'});
 if(!r.ok)throw Error();
 const j=await r.json();
 if(j.cursor||!Array.isArray(j.markets)||j.markets.length>1000)throw Error();
 const rows=j.markets.map(m=>snapshot(m,start,end)).filter(Boolean).sort((a,b)=>a.strike-b.strike);
 if(!rows.length||new Set(rows.map(x=>x.event)).size!==1||new Set(rows.map(x=>x.ticker)).size!==rows.length)throw Error();
 memo={start,at:Date.now(),rows};return rows;
}
async function book(ticker){
 const r=await fetch(HOST+'/markets/'+encodeURIComponent(ticker)+'/orderbook?depth=5',{headers:{Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(2500),redirect:'error'});
 if(!r.ok)return null;
 const o=(await r.json()).orderbook_fp, local=Date.now();
 const date=Date.parse(r.headers.get('date')),age=Number(r.headers.get('age')||0);
 if(!Number.isFinite(date)||date>local+1500||!Number.isFinite(age)||age<0)return null;
 const observedAt=Math.min(local,date,local-age*1000);
 const y=bid(o?.yes_dollars),n=bid(o?.no_dollars);
 return y&&n&&y+n<1-1e-9&&local-observedAt<=12000?{ticker,observedAt,yes:{bid:y,ask:Number((1-n).toFixed(4))},no:{bid:n,ask:Number((1-y).toFixed(4))}}:null;
}
Deno.serve(async req=>{
 if(req.headers.get('origin')!==ORIGIN)return new Response(null,{status:403});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='GET')return response(405,{error:'GET only'});
 const url=new URL(req.url), p=url.searchParams,ticker=p.get('ticker'),ref=p.get('reference');
 if([...p.keys()].some(k=>!['ticker','reference'].includes(k))||p.getAll('ticker').length>1||p.getAll('reference').length>1||
  ticker!==null&&!TICKER.test(ticker)||ref!==null&&(!/^\d{1,8}(\.\d{1,2})?$/.test(ref)||Number(ref)<=0)||(!ticker&&!ref))return response(400,{error:'Invalid hourly selector'});
 const base=Deno.env.get('SUPABASE_URL'),authorization=req.headers.get('authorization'),apikey=req.headers.get('apikey');
 if(!base||!authorization?.startsWith('Bearer ')||!apikey?.startsWith('sb_publishable_'))return response(401,{error:'Sign-in required'});
 try{
  const auth=await fetch(base+'/auth/v1/user',{headers:{authorization,apikey},signal:AbortSignal.timeout(2200),redirect:'error'});
  if(!auth.ok)return response(401,{error:'Sign-in required'});
  const user=await auth.json();if(user.role!=='authenticated'||user.is_anonymous===true||!user.id)return response(403,{error:'Private terminal sign-in required'});
  const start=Math.floor(Date.now()/HOUR)*HOUR,end=start+HOUR;
  const rows=await markets(start,end), k=Number(ref);
  const chosen=rows.find(x=>x.ticker===ticker)??(k>0?rows.reduce((a,b)=>Math.abs(b.strike-k)<Math.abs(a.strike-k)?b:a):null);
  if(!chosen)return response(404,{error:'Active strike not found'});
  let q=null;try{q=await book(chosen.ticker);}catch{}
  if(Date.now()>=end)return response(409,{error:'Hourly contract rolled over'});
  const i=rows.indexOf(chosen),begin=Math.max(0,i-25);
  return response(200,{selected:chosen,ladder:rows.slice(begin,begin+51),book:q});
 }catch{return response(503,{error:'Verified hourly market currently unavailable'});}
});
