(function(){
'use strict';
const H=window.BTCHourly, get=id=>document.getElementById(id);
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}), money=n=>typeof n==='number'&&Number.isFinite(n)?usd.format(n):'—';
const txt=(id,v)=>{const e=get(id);if(e.textContent!==v)e.textContent=v;};
const key='btc-hourly-experiment-v1-local';
let storage=true, saved=[];
try{const a=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(a))saved=a.map(r=>r.status==='open'?{...r,status:'censored',closedAt:Date.now(),exit:null}:r);}catch{storage=false;}
let transition=null,lastTransition=0, audio;
const tracker=H.create({initial:saved,save(rows){try{localStorage.setItem(key,JSON.stringify(rows));}catch{storage=false;}},
 onTransition(a){transition=a;lastTransition=Date.now();if(get('hourAudio').checked&&audio?.state==='running'){try{
  const o=audio.createOscillator(),g=audio.createGain();o.frequency.value=a.status==='invalidated'?300:680;g.gain.value=.09;o.connect(g);g.connect(audio.destination);o.start();o.stop(audio.currentTime+.13);
 }catch{}}}});
get('hourAudio').addEventListener('change',async e=>{if(!e.target.checked)return;try{const C=window.AudioContext||window.webkitAudioContext;audio??=new C();await audio.resume();}catch{e.target.checked=false;txt('hourAlert','Sound unavailable in this browser.');}});
let contract=null, contractMsg='Sign in with the existing private connection for the hourly Kalshi ladder.';
let busy=false, attempted=0, preferred=null, ladderKey='', held=null, bookRequest=null;
function validContract(c,now){
 return c&&c.series==='KXBTCD'&&c.index==='CF Benchmarks BRTI'&&/^KXBTCD-[A-Z0-9]+-T\d+(\.\d+)?$/.test(c.ticker)&&
 /^KXBTCD-[A-Z0-9]+$/.test(c.event)&&c.ticker.startsWith(c.event+'-T')&&
 c.open===H.bucket(now)&&c.close===H.bucket(now)+H.HOUR&&
 c.expires>=c.close&&c.expires-c.close<=1800000&&Number.isFinite(c.strike)&&c.strike>0&&c.strikeType==='greater';
}
function current(now){return validContract(contract,now)?contract:null;}
async function poll({now,spot,active,session,request}){
 if(!session?.access_token){contract=null;held=null;bookRequest=null;attempted=0;contractMsg='Sign in for official hourly Kalshi strikes and quotes. BTC tracking does not require sign-in.';return;}
 bookRequest={active,session,request};
 if(!active&&!tracker.active||busy||now-attempted<10000||document.hidden)return;
 if(!Number.isFinite(spot)&&!preferred&&!tracker.active?.paper)return;
 attempted=now;busy=true;
 try{
  const requested=tracker.active?.paper?.ticker??preferred??current(now)?.ticker;
  const j=await request(session,spot,requested);
  const at=Date.now();
  if(session.access_token!==bookRequest?.session?.access_token||(preferred&&requested!==preferred&&!tracker.active?.paper))return;
  if(!validContract(j.selected,at)||!Array.isArray(j.ladder)||!j.ladder.length||j.ladder.length>100||
     !j.ladder.every(c=>validContract(c,at))||!j.ladder.some(c=>c.ticker===j.selected.ticker))throw Error();
  const nextKey=j.selected.event+':'+j.ladder.map(c=>c.ticker).join(',');
  if(ladderKey!==nextKey){ladderKey=nextKey;get('hourStrikeChoice').replaceChildren(...j.ladder.map(c=>new Option('BTC above '+money(c.strike),c.ticker)));}
  if(preferred&&!j.ladder.some(c=>c.ticker===preferred))preferred=null;
  const b=j.book, observedAt=b?.observedAt;
  const validBook=Number.isFinite(observedAt)&&observedAt<=at+1500&&at-observedAt<=12000?
    {...b,observedAt:Math.min(at,observedAt)}:null;
  contract={...j.selected,book:validBook};
  if(tracker.active?.paper?.ticker===contract.ticker)held=contract;
  get('hourStrikeChoice').value=contract.ticker;
  contractMsg='';
 }catch{
  contractMsg=current(Date.now())?'Hourly quote refresh failed. Stale quotes are withheld.':'Verified hourly Kalshi ladder unavailable.';
 }finally{busy=false;}
}
get('hourStrikeChoice').onchange=e=>{preferred=e.target.value;contract=null;attempted=0;};
const tape=[];let start=0;
function trade({now,spot,sourceAt,qty,buy,fresh,gap}){
 if(gap||!fresh){tape.length=0;start=0;}
 tracker.tick({now,spot,fresh,gap,contract:held??current(now)});
 if(!fresh)return;
 if(!start)start=now;
 if(Number.isFinite(qty))tape.push({t:sourceAt,q:qty,buy});
 // Trim on the analytical timer; retain bounded memory even if background timers stall.
 if(tape.length>60000){tape.splice(0,12000);start=now;tape.length=0;}
}
function flow(now){
 let n=0,b=0,s=0;
 while(n<tape.length&&tape[n].t<now-180000)n++;
 if(n)tape.splice(0,n);
 if(!start||now-start<180000)return null;
 for(const p of tape){if(p.t>now+2000)continue;if(p.buy)b+=p.q;else s+=p.q;}
 return b+s?{b,s,share:(b-s)/(b+s)}:null;
}
function stateLabel(a){return ({open:'ENTER NOW',tp1:'TAKE PROFIT NOW · TP1',tp2:'TAKE PROFIT NOW · TP2',tp3:'TAKE PROFIT NOW · TP3',invalidated:'EXIT NOW · SETUP FAILED','time-exit':'EXIT NOW · TIME LIMIT','hour-end':'CONTRACT WINDOW ENDED',censored:'DATA GAP · OUTCOME NOT SCORED'})[a?.status]||'WAIT';}
let scoreKey='',currentFrame=null,lastReport='';
function renderReport(){
 const block=(name,a)=>{
  const s=H.summarize(a), pct=(n,d)=>d?Math.round(n/d*100)+'% ('+n+'/'+d+')':'— (0 scored)';
  return name+' · '+s.total+' signals, '+s.open+' open, '+s.censored+' incomplete\n'+
   'BTC moved in call direction at exit: '+pct(s.positive,s.directionalN)+'\n'+
   'TP1 / TP2 / TP3: '+s.targets.map(x=>pct(x,s.valid)).join(' · ')+'\n'+
   'Invalidated: '+pct(s.invalid,s.valid)+' · failed breakout before TP1: '+pct(s.failedBreakout,s.valid)+'\n'+
   'Time exits: '+s.early+'; favorable at that exit: '+pct(s.earlyPositive,s.early)+'\n'+
   'Average favorable / adverse excursion: '+money(s.mfe)+' / '+money(s.mae)+' · BTC path drawdown '+(s.directionalN?money(s.spotDrawdown):'—')+'\n'+
   'Kalshi paper, after modeled fees: '+(s.paperN?money(s.paperNet)+' net · '+pct(s.paperWins,s.paperN)+' profitable · '+money(s.paperDrawdown)+' max drawdown':'No paired executable entry/exit quotes')+'.';
 };
 const all=tracker.rows;const report=[block('All hourly calls',all),...['LONG','SHORT'].map(d=>block(d,all.filter(a=>a.direction===d)))].join('\n\n');
 if(report!==lastReport){lastReport=report;txt('hourReportBody',report);}
}
function update({now,spot,fresh,history,active,session,request,sourceAt,receivedAt}){
 const pressure=flow(now);
 poll({now,spot,active,session,request});
 const {frames,directions,entry,end}=H.evaluate({now,spot,fresh,history,flow:fresh?pressure?.share??null:null});
 currentFrame=frames;
 const c=current(now);
 tracker.tick({now,spot,fresh,contract:held??c});
 if(entry&&!tracker.active){
   held=null;
   tracker.open({...entry,sourceAt,receivedAt,pressure},spot,now,c);
   if(tracker.active?.paper)held=c;
 }
 if(!active)return;
 H.F.forEach(f=>{const v=frames[f];txt('hourTrend'+f,v?v.trend>0?'Trending up':v.trend<0?'Trending down':'Mixed / consolidating':'Waiting for closed candles');
  txt('hourLevel'+f,v?'S '+money(v.support)+' · R '+money(v.resistance)+' · RVOL '+(v.rvol==null?'—':v.rvol.toFixed(2)+'×'):'Levels unavailable');});
 const recent=transition&&now-lastTransition<11000, shown=recent?transition:tracker.active;
 const lead=directions.slice().sort((a,b)=>b.score-a.score)[0];
 const conditional=lead.trigger!=null&&lead.score>directions.find(d=>d!==lead).score;
 const label=recent?stateLabel(shown)+(shown.direction?' · '+shown.direction:''):tracker.active?'HOLD · '+shown.direction:!fresh?'DATA STALE':conditional?'WAIT · '+lead.direction:'WAIT';
 txt('hourHeadline',label);get('hourPanel').dataset.state=label.split(' · ')[0].split(' ')[0];
 txt('hourReason',recent?(shown.status==='open'?shown.reason:shown.status==='censored'?'The trade path was not complete. This outcome is excluded.':shown.status==='time-exit'?'Observation exit two minutes before the hourly close.':shown.status==='invalidated'?'Spot crossed the original frozen invalidation price.':'Spot reached the frozen target.'):tracker.active?'Tracking the original BTC entry, targets and invalidation.':lead.reason);
 txt('hourEntry',shown?money(shown.entry)+' observed':conditional?money(lead.trigger)+' conditional':'—');
 txt('hourTake',shown?shown.targets.map((p,i)=>'TP'+(i+1)+' '+money(p)).join(' · '):'—');
 txt('hourStop',money(shown?.invalid??(conditional?lead.invalid:null)));
 txt('hourBuySell',pressure&&fresh?'BUY '+(100*pressure.b/(pressure.b+pressure.s)).toFixed(1)+'% · SELL '+(100*pressure.s/(pressure.b+pressure.s)).toFixed(1)+'% · '+(pressure.b-pressure.s).toFixed(3)+' BTC delta':'Waiting for 180 seconds of intact Coinbase executed trades.');
 const secs=Math.max(0,Math.ceil((end-now)/1000));
 txt('hourClock',Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0'));
 txt('hourClockLabel',c?'Kalshi trading close · settlement can follow':'BTC observation clock · Kalshi contract not verified');
 get('hourStrikeChoice').disabled=!c||!!tracker.active?.paper;
 txt('hourContract',c?c.ticker+' · official strike '+money(c.strike)+' · expected expiration '+new Date(c.expires).toLocaleTimeString()+ (tracker.active?.paper?' · frozen for paper tracking':''):contractMsg);
 const q=H.quote(c,now);
 txt('hourQuote',q?'YES bid/ask '+money(q.yes.bid)+' / '+money(q.yes.ask)+' · NO '+money(q.no.bid)+' / '+money(q.no.ask)+' · observed '+Math.floor((now-q.observedAt)/1000)+'s ago':'Hourly quotes unavailable or stale. Spot levels are not contract prices.');
 txt('hourAlert',recent&&get('hourVisual').checked?label:'');
 for(const d of directions)txt('hour'+d.direction,d.direction+' · '+d.score+'/11 · '+d.grade);
 const next=directions.map(d=>d.scored.map(e=>e.status).join()).join(':');
 if(next!==scoreKey){scoreKey=next;get('hourRulesBody').replaceChildren(...directions.map(d=>{
  const el=document.createElement('div'),h=document.createElement('b'),list=document.createElement('ol');h.textContent=d.direction;
  list.replaceChildren(...d.scored.map(r=>{const li=document.createElement('li');li.textContent=r.rule+' · '+r.status;return li;}));el.append(h,list);return el;
 }));}
 if(get('hourReport').open)renderReport();
 txt('hourJournalStatus',storage?'Hourly study saved on this browser only. Switching modes does not stop it; closing the page can leave an outcome incomplete.':'Browser storage unavailable; hourly results will not survive reload.');
}
get('hourReport').addEventListener('toggle',()=>{if(get('hourReport').open)renderReport();});
window.BTCHourlyUI={trade,update,current,frames:()=>currentFrame};
})();
