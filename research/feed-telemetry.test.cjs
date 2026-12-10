const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'market-mechanics.html','utf8'), cut=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const context=vm.createContext({Date,cbFeed:{ready:()=>true},krFeed:{ready:()=>true},spot:50000,lastTrade:0,coinbaseReceivedAt:0,kraken:NaN,krakenAt:0,krakenTradeAt:0,krakenTradeId:-1});
const clock=vm.runInContext(cut('function quoteFreshness','function feedLabel')+';quoteFreshness',vm.createContext({Math}));
assert.equal(clock(20_000,10_000,10_900,true).state,'fresh');
assert.equal(clock(20_001,10_000,10_900,true).state,'delayed');
assert.equal(clock(40_000,10_000,10_900,true).state,'delayed');
assert.equal(clock(40_001,10_000,10_900,true).state,'stale');
assert.equal(clock(20_000,19_500,19_900,false).state,'delayed');
const api=vm.runInContext(cut('function quoteFreshness','function applyCoinbaseTrade')+cut('function applyKrakenTrades','const krFeed=watchedSocket')+';({applyKrakenTrades,spotTiming})',context);
const t=Date.UTC(2026,11,9,22);
const msg=(id,ts,price=50002)=>({channel:'trade',type:'update',data:[{symbol:'BTC/USD',trade_id:id,timestamp:new Date(ts).toISOString(),price}]});
context.lastTrade=t-500;context.coinbaseReceivedAt=t-400;api.applyKrakenTrades(msg(1,t-800),t-700);
assert.equal(api.spotTiming(t).spotDifferenceUsd,2);
assert.equal(api.spotTiming(t).eventTimeSkewMs,300);
api.applyKrakenTrades(msg(1,t-600,2),t-500);
assert.equal(api.spotTiming(t).spotDifferenceUsd,2,'duplicates do not replace latest quote');
api.applyKrakenTrades(msg(2,t-200,50004),t-100);
assert.equal(api.spotTiming(t).spotDifferenceUsd,4);
context.lastTrade=t-3000;assert.equal(api.spotTiming(t).spotDifferenceUsd,null,'fresh but not synchronized');
assert.equal(api.spotTiming(t+16000).kraken,null,'stale trade excluded even if socket was active');
context.lastTrade=t+3000;assert.equal(api.spotTiming(t).coinbase,null,'large future clock mismatch excluded');

let timerTime=0, tasks=[], instances=[], links=0;
class Socket{constructor(){instances.push(this)}send(){}close(){this.onclose?.()}}
const watched=vm.runInContext(cut('function watchedSocket','function quoteFreshness')+';watchedSocket',vm.createContext({JSON,Math}));
const fw=watched('wss://test',{type:'subscribe'},m=>m.ok,()=>links++,{WS:Socket,now:()=>timerTime,schedule:(fn,delay)=>(tasks.push({fn,delay}),tasks.length),cancel:()=>{},online:()=>true});
fw.connect();instances[0].onopen();instances[0].onmessage({data:'{"ok":true}'});assert.equal(fw.ready(),true);
timerTime=13000;fw.check();assert.equal(fw.ready(),false);assert.equal(links,1);
tasks[0].fn();assert.equal(instances.length,2);instances[0].onmessage({data:'{"ok":true}'});assert.equal(fw.ready(),false);
instances[1].onopen();instances[1].onmessage({data:'{"ok":true}'});assert.equal(fw.ready(),true);

let now=t+4800,writes=0;const control={textContent:''};const c=vm.createContext({Date:class extends Date{static now(){return now}},document:{visibilityState:'visible'},window:{},Math,Number,TextEncoder,
 mmEnabled:true,mmSession:{},mmBusy:false,mmAttemptBucket:-1,mmSaved:0,mmCapture:control,
 snapshot:()=>({spot:50000,historyAgeSeconds:1,flow:{coverageSeconds:0}}),closedCandles:()=>[{t:t/1000-60}],
 spotTiming:()=>({kraken:null}),strike:()=>NaN,targetMeta:null,targetWindow:t,mmStatus:()=>{},mmPause:()=>{},mmError:x=>x.message,
 mmClient:{from:()=>({insert:async()=>{writes++;now+=500;return{status:201}}})}});
const save=vm.runInContext(cut('async function mmSave(){','setInterval(mmSave,')+';mmSave',c);
(async()=>{await save();assert.equal(writes,1);now=t+9900;await save();assert.equal(writes,2,'next bucket can write even after a slow response');await save();assert.equal(writes,3,'crossing into the next five-second bucket is allowed');await save();assert.equal(writes,3,'same bucket never retries');now=t+160000;await save();assert.equal(writes,3,'stale candles disallow writes');console.log('feed timing and capture scheduling tests passed');})().catch(e=>{console.error(e);process.exitCode=1;});
