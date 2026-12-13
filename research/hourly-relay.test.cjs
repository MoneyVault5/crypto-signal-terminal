const {test}=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const code=fs.readFileSync(require.resolve('../supabase/functions/btc-kalshi-hourly-v1/index.js'),'utf8');
const start=Date.parse('2026-12-13T15:00:00Z'),end=start+3600000,now=start+15000;
const iso=t=>new Date(t).toISOString();
const m=(strike,options={})=>({ticker:'KXBTCD-26DEC1311-T'+strike,event_ticker:'KXBTCD-26DEC1311',status:'active',
 open_time:iso(start),close_time:iso(end),expected_expiration_time:iso(end+300000),strike_type:'greater',floor_strike:strike,
 rules_primary:'Bitcoin Real-Time Index (BRTI)',...options});
function fixture({auth=true,rows=[m(47999.99),m(48099.99),m(47899.99)], stale=false, thin=false}={}){
 let serve;const requests=[];
 class Time extends Date{static now(){return now;}}
 vm.runInNewContext(code,{Deno:{serve:f=>serve=f,env:{get:()=>'https://supabase.example'}},Date:Time,URL,URLSearchParams,Response,AbortSignal,
 fetch:async u=>{requests.push(u);
 if(u.endsWith('/auth/v1/user'))return auth?Response.json({role:'authenticated',id:'test'}):new Response('',{status:401});
 if(u.includes('/markets?'))return Response.json({markets:rows,cursor:''});
 return Response.json({orderbook_fp:{yes_dollars:[['0.4200',thin?'0.5':'1.5']],no_dollars:[['0.5300','3']]}},{headers:{date:new Date(stale?now-18000:now).toUTCString()}});
 }});
 return {requests,call:(q,method='GET',origin='https://moneyvault5.github.io')=>serve(new Request('https://supabase.example/function?'+q,{method,headers:{origin,authorization:'Bearer fixture',apikey:'sb_publishable_fixture'}}))};
}
test('nearest official active hourly strike, distinct close and expected expiration, sized complementary quotes',async()=>{
 const t=fixture(), r=await t.call('reference=48012.25');
 a.equal(r.status,200);const b=await r.json();a.equal(b.selected.strike,47999.99);a.equal(b.selected.close,end);a.equal(b.selected.expires,end+300000);
 a.deepEqual(b.book.yes,{bid:.42,ask:.47});a.equal(b.book.ticker,b.selected.ticker);
 a.equal((await (await t.call('reference=48012.25&ticker=KXBTCD-26DEC1311-T48099.99')).json()).selected.strike,48099.99);
});
test('no mixed 15m/wrong-window, invalid auth or mixed event responses',async()=>{
 const t=fixture();
 a.equal((await t.call('ticker=KXBTC15M-XX-12')).status,400);
 a.equal((await t.call('reference=48000','POST')).status,405);
 a.equal((await t.call('reference=48000','GET','https://wrong.example')).status,403);
 a.equal((await fixture({auth:false}).call('reference=48000')).status,401);
 a.equal((await fixture({rows:[m(47999.99,{close_time:iso(start+900000)})]}).call('reference=48000')).status,503);
});
test('stale cached or insufficient sized depth cannot be a paper quote',async()=>{
 for(const options of [{stale:true},{thin:true}]){
  const b=await (await fixture(options).call('reference=48000')).json();a.equal(b.book,null);
 }
});
