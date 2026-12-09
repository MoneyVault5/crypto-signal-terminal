const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync(process.argv[2]||'market-mechanics.html','utf8'), cut=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const context=vm.createContext({Date,spot:50000,lastTrade:0,coinbaseReceivedAt:0,kraken:NaN,krakenAt:0,krakenTradeAt:0,krakenTradeId:-1});
const api=vm.runInContext(cut('function applyKrakenTrades','function krakenConnect')+';({applyKrakenTrades,spotTiming})',context);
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

let now=t+4800,writes=0;const control={textContent:''};const c=vm.createContext({Date:class extends Date{static now(){return now}},document:{visibilityState:'visible'},Math,Number,
 mmEnabled:true,mmSession:{},mmBusy:false,mmAttemptBucket:-1,mmSaved:0,mmCapture:control,
 snapshot:()=>({spot:50000,historyAgeSeconds:1,flow:{coverageSeconds:0}}),closedCandles:()=>[{t:t/1000-60}],
 spotTiming:()=>({kraken:null}),strike:()=>NaN,targetMeta:null,targetWindow:t,mmStatus:()=>{},mmPause:()=>{},mmError:x=>x.message,
 mmClient:{from:()=>({insert:async()=>{writes++;now+=500;return{status:201}}})}});
const save=vm.runInContext(cut('async function mmSave(){','setInterval(mmSave,')+';mmSave',c);
(async()=>{await save();assert.equal(writes,1);now=t+9900;await save();assert.equal(writes,2,'next bucket can write even after a slow response');await save();assert.equal(writes,3,'crossing into the next five-second bucket is allowed');await save();assert.equal(writes,3,'same bucket never retries');now=t+160000;await save();assert.equal(writes,3,'stale candles disallow writes');console.log('feed timing and capture scheduling tests passed');})().catch(e=>{console.error(e);process.exitCode=1;});
