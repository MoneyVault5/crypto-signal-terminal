const test=require('node:test'), assert=require('node:assert/strict');
const P=require('../btc-confluence-ui'), S=require('../confluence-score'), T=require('../btc-signal-tracker');
const w=Date.UTC(2026,11,11,12),confirm=w+180000,now=confirm+2500;
const source='Higher highs / higher lows';
function fixture(){
 return {now,spot:50015,sourceAt:now-220,receivedAt:now-100,
  frames:{1:{fresh:true,kind:'support',stage:'confirmed',started:w+60000,testedAt:w+62000,awayAt:w+80000,retestAt:w+150000,confirmedAt:confirm,level:50000,entry:50010,invalidation:49990,opposing:50090},
  5:{fresh:true,trend:source},15:{fresh:true,trend:source}},
  lastClosed:{close:50014,closedAt:confirm},closed1m:[{close:50004,closedAt:confirm-60000},{close:50014,closedAt:confirm}],
  pivots:{support:[49980],resistance:[50095,50100]},
  flowShare:.4,flowEvidence:{buyBTC:7,sellBTC:3,coverageSeconds:60},
  integrity:{coinbase:'fresh',flowReady:true},contract:null};
}
test('BTC spot policy produces an automatic signal without a Kalshi strike, quote, or high grade',()=>{
 const x=fixture(), grading=S.score(x), decision=P.choose(x,grading,{state:'WAIT'});
 assert.ok(grading.LONG.score<=6);assert.equal(decision.instruction,'ENTER NOW');assert.equal(decision.signal.contract,null);
 assert.equal(decision.signal.referenceDirection,'UP');assert.equal(decision.signal.frozenDecision,null);
 const t=T.create();
 const [e]=t.observe(x,decision.signal);assert.equal(e.type,'OPEN');assert.equal(e.conditionalEntry,50010);
 assert.equal(e.entry,50015);assert.equal(e.horizonSource,'utc-quarter-observation');
 assert.deepEqual(e.targets,[50090,50095,50100]);
 const later={...x,now:now+1000,sourceAt:now+950,receivedAt:now+980,spot:50110};
 const targets=t.observe(later);assert.deepEqual(targets.map(z=>z.target),[1,2,3]);
});
test('stale, invalidation, missing trigger close, conflicting timeframe and rollover cannot open a signal',()=>{
 const x=fixture(),grade=S.score(x);
 for(const y of [
  {...x,sourceAt:now-10001},{...x,spot:49980},
  {...x,lastClosed:{close:50001,closedAt:confirm}},
  {...x,frames:{...x.frames,5:{fresh:true,trend:'Lower highs / lower lows'}}},
  {...x,now:w+900500,sourceAt:w+900100,receivedAt:w+900200}
 ])assert.ok(!P.choose(y,grade).signal);
});
