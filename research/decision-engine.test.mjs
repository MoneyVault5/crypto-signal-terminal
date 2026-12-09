import {createRequire} from 'node:module';
const E=createRequire(import.meta.url)('../decision-engine.js');

const w=Date.UTC(2026,11,9,21,0),now=w+185000;
const a={now,spot:50024,sourceAt:now-100,receivedAt:now-50,
 frames:{1:{fresh:true,kind:'support',stage:'confirmed',entry:50020,invalidation:49985,opposing:50065,started:w+2000,confirmedAt:w+180000},5:{fresh:true,trend:'Higher highs / higher lows'},15:{fresh:true,trend:'Higher highs / higher lows'}},
 lastClosed:{close:50022,closedAt:w+180000},pivots:{resistance:[50110,50140,50065,50065.001,50013],support:[49980,49960]},
 flowShare:.32,contract:{source:'kalshi',ticker:'KXBTC15M-26DEC091515-15',strike:50001,windowStart:w,windowEnd:w+900000}};
const eq=(label,x,y)=>{if(JSON.stringify(x)!==JSON.stringify(y))throw Error(label+': '+JSON.stringify(x)+' ≠ '+JSON.stringify(y));};
const evals=(o,expected)=>eq('evaluation',E.evaluate({...a,...o}).state,expected);
eq('bullish',E.evaluate(a).state,'ENTER_NOW');
eq('strength no probability',E.evaluate(a).strength,'Strong');
eq('target x3 ordered and real',E.evaluate(a).targets,[50065,50110,50140]);
eq('official strike is distinct',E.evaluate(a).contract.strike,50001);
evals({frames:{...a.frames,1:{...a.frames[1],stage:'retest'}}},'ENTER_AT');
evals({sourceAt:now-10500},'WAIT');
evals({sourceAt:now-30001},'STALE');
evals({receivedAt:now-31000},'STALE');
evals({contract:{...a.contract,source:'manual'}},'WAIT');
evals({contract:{...a.contract,windowStart:w-900000}},'WAIT');
evals({spot:50066},'NO_ENTRY');
evals({spot:50039},'NO_ENTRY');
evals({frames:{...a.frames,5:{fresh:true,trend:'Lower highs / lower lows'}}},'NO_ENTRY');
evals({flowShare:-.5},'NO_ENTRY');
evals({flowShare:null},'WAIT');
evals({lastClosed:{close:50000,closedAt:w+180000}},'ENTER_AT');
evals({frames:{...a.frames,1:{...a.frames[1],confirmedAt:w+60000}}},'ENTER_AT');
evals({frames:{...a.frames,1:{...a.frames[1],confirmedAt:w+240000}}},'ENTER_AT');
evals({frames:{...a.frames,1:{...a.frames[1],confirmedAt:undefined}}},'ENTER_AT');
evals({now:w+865000,sourceAt:w+864900,receivedAt:w+864950,lastClosed:{close:50023,closedAt:w+840000}},'NO_ENTRY');
const frozen=E.freeze(E.evaluate(a),now);
eq('observed mark not trigger or fill',frozen.observedSpot,50024);
eq('manual freeze',frozen.targets,[50065,50110,50140]);
eq('conditional no freeze',E.freeze(E.evaluate({...a,spot:50010}),now),null);
eq('frozen immutable',Object.isFrozen(frozen)&&Object.isFrozen(frozen.targets)&&Object.isFrozen(frozen.contract),true);
const tick=(setup,at,over={})=>E.advance(setup,{...a,now:at,sourceAt:at-10,receivedAt:at-5,...over});
eq('hold keeps original levels',tick(frozen,now+1000,{frames:{},pivots:{resistance:[99999]}}).targets,[50065,50110,50140]);
const multi=tick(frozen,now+1000,{spot:50120});
eq('multiple crossed TP sequential',multi.reachedTargets,[1,2]);
eq('TP over many',multi.state,'TP');
eq('nearest untouched',multi.nextTarget,50140);
eq('TP cannot fire on stale',tick(frozen,now+40000,{spot:50150,sourceAt:now}).state,'STALE');
eq('wick not failed',tick(frozen,now+1000,{spot:49970}).state,'HOLD');
const fail=tick(frozen,w+241000,{spot:49970,lastClosed:{close:49970,closedAt:w+240000}});
eq('closed failure',fail.state,'FAILED');
eq('exit now label',fail.label,'EXIT NOW — SETUP FAILED');
eq('terminal failure sticky',tick(fail.active,w+250000,{spot:50150}).state,'FAILED');
eq('closing from before tracking does not fail',tick(frozen,now+1000,{spot:49970,lastClosed:{close:49960,closedAt:w+180000}}).state,'HOLD');
const rev=tick(frozen,w+241000,{spot:50000,lastClosed:{close:50000,closedAt:w+240000},flowShare:-.35,
 frames:{...a.frames,1:{fresh:true,kind:'resistance',stage:'confirmed',entry:50010,confirmedAt:w+240000},5:{fresh:true,trend:'Lower highs / lower lows'}}});
eq('confirmed reversal',rev.state,'REVERSAL');
eq('window ends exactly',tick(frozen,w+900000,{spot:50180}).state,'EXPIRED');
eq('after window never TP',tick(frozen,w+900999,{spot:50800}).state,'EXPIRED');
const down={...a,spot:49981,lastClosed:{close:49982,closedAt:w+180000},flowShare:-.31,
 frames:{1:{fresh:true,kind:'resistance',entry:49985,invalidation:50000,stage:'confirmed',opposing:49960,confirmedAt:w+180000},
 5:{fresh:true,trend:'Lower highs / lower lows'},15:{fresh:true,trend:'Lower highs / lower lows'}},
 pivots:{support:[49930,49950,49960],resistance:[50020]}};
const short=E.evaluate(down);
eq('bearish mirrored',short.side,'DOWN');
eq('bearish active',short.state,'ENTER_NOW');
eq('bearish order',short.targets,[49960,49950,49930]);
const fs=E.freeze(short,now);
eq('bearish target',tick(fs,now+1000,{spot:49955}).targetHit,1);
eq('bearish failed',tick(fs,w+241000,{spot:50030,lastClosed:{close:50030,closedAt:w+240000}}).state,'FAILED');


const revived=w+361000;
const gapClose={close:50025,closedAt:w+360000};
const history=[
 {close:49970,closedAt:w+240000},
 {close:50022,closedAt:w+300000},
 gapClose
];
const historyFail=tick(frozen,revived,{spot:50150,lastClosed:gapClose,closed1m:history.slice().reverse()});
eq('earliest invalidation wins after recovery',historyFail.state,'FAILED');
eq('first finalized close failure audited',historyFail.active.failureCloseAt,w+240000);
eq('missing first close blocks later TP',tick(frozen,revived,{spot:50150,lastClosed:gapClose,closed1m:history.slice(1)}).state,'WAIT');
eq('missing interior close blocks later TP',tick(frozen,revived,{spot:50150,lastClosed:gapClose,closed1m:[{...history[0],close:50020},gapClose]}).state,'WAIT');
eq('new close pending within grace blocks TP',tick(frozen,w+243000,{spot:50150,lastClosed:a.lastClosed,closed1m:[]}).state,'WAIT');
eq('completed valid close resumes TP',tick(frozen,w+243000,{spot:50150,lastClosed:{close:50027,closedAt:w+240000},closed1m:[]}).state,'TP');
const w2=w+900000, t2=w2+20000;
const nextWindow={...a,now:t2,sourceAt:t2-100,receivedAt:t2-50,lastClosed:{close:50022,closedAt:w2},
 contract:{...a.contract,ticker:'KXBTC15M-26DEC091530-30',windowStart:w2,windowEnd:w2+900000},
 frames:{...a.frames,1:{...a.frames[1],confirmedAt:w2-60000}}};
eq('preceding contract confirmation cannot enter',E.evaluate(nextWindow).state,'ENTER_AT');
eq('boundary close belongs to preceding contract',E.evaluate({...nextWindow,frames:{...nextWindow.frames,1:{...nextWindow.frames[1],confirmedAt:w2}}}).state,'ENTER_AT');
eq('first completed candle of current window can confirm',E.evaluate({...nextWindow,now:w2+65000,sourceAt:w2+64900,receivedAt:w2+64950,lastClosed:{close:50022,closedAt:w2+60000},frames:{...nextWindow.frames,1:{...nextWindow.frames[1],confirmedAt:w2+60000}}}).state,'ENTER_NOW');
console.log('Decision-engine tests passed');
