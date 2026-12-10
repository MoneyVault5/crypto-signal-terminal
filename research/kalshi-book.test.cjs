const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const code=readFileSync(require('node:path').resolve(__dirname,'../supabase/functions/btc-kalshi-book-v1/index.js'),'utf8');
const now=Date.UTC(2026,11,9,21,2);
const win=Math.floor(now/900000)*900000;
const origin='https://moneyvault5.github.io';
const contract={series:'KXBTC15M',ticker:'KXBTC15M-26DEC091515-15',strike:50001,windowStart:win,windowEnd:win+900000,index:'CF Benchmarks BRTI'};
function app({auth=true,m=contract,b={yes_dollars:[['0.42','7']],no_dollars:[['0.51','5']]},roll=false}={}){
 let handler,t=now;const calls=[];
 vm.runInNewContext(code,{Deno:{env:{get:()=> 'https://supabase.invalid'},serve:fn=>handler=fn},Request,Response,URL,AbortSignal,Date:{now:()=>t},
  fetch:async(url)=>{calls.push(url);if(url.startsWith('https://supabase.invalid'))return Response.json(auth?m:{},{status:auth?200:401});
    if(roll)t=win+900000;return Response.json({orderbook_fp:b});}});
 const request=(opts={},query='')=>handler(new Request('https://example.invalid/'+query,{headers:{origin,authorization:'Bearer test',apikey:'sb_publishable_test'},...opts}));
 return {request,calls};
}
test('CORS, credentials, verbs and caller-supplied market guards prevent upstream calls',async()=>{
 const {request,calls}=app();
 assert.equal((await request({headers:{origin:'https://invalid.example'}})).status,403);
 assert.equal((await request({headers:{origin}})).status,401);
 assert.equal((await request({method:'POST'})).status,405);
 assert.equal((await request({},'?ticker=arbitrary')).status,400);
 assert.equal((await request({method:'OPTIONS'})).status,204);
 assert.deepEqual(calls,[]);
});
test('owner relay must authorize and verify exact current contract before quote lookup',async()=>{
 let a=app({auth:false});assert.equal((await a.request()).status,401);assert.equal(a.calls.length,1);
 a=app({m:{...contract,windowStart:win-900000}});assert.equal((await a.request()).status,503);assert.equal(a.calls.length,1);
});
test('fresh exact quote uses complement, size and relay receipt, not exchange timestamp',async()=>{
 const a=app();const r=await a.request();assert.equal(r.status,200);
 const x=await r.json();assert.equal(x.ticker,contract.ticker);assert.equal(x.strike,50001);
 assert.equal(x.relayAt,now);assert.equal(x.exchangeAt,null);
 assert.deepEqual(x.sides,{UP:{bid:{price:.42,quantity:7},ask:{price:.49,quantity:5}},DOWN:{bid:{price:.51,quantity:5},ask:{price:.58,quantity:7}}});
});
test('crossed, empty and mid-request contract rollover are rejected',async()=>{
 for(const a of [app({roll:true}),app({b:{yes_dollars:[['.70','7']],no_dollars:[['0.51','5']]}}),app({b:{yes_dollars:[],no_dollars:[]}}),
  app({b:{yes_dollars:[['0.70','7']],no_dollars:[['0.51','5']]}})]) assert.equal((await a.request()).status,503);
});
