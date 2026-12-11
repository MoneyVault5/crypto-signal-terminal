/* Experimental BTC-only eligibility and observation. Existing decision engine remains separate. */
(function(root){
  'use strict';
  const strategyBuild='btc-spot-observation-v1', windowMs=900000;
  const positive=x=>Number.isFinite(x)&&x>0;
  const validTime=x=>Number.isSafeInteger(x)&&x>0;
  const sign=t=>/^higher/i.test(t??'')?1:/^lower/i.test(t??'')?-1:0;
  const direction=x=>x>0?'UP':x<0?'DOWN':null;
  function choose(x,grading,frozen){
    if(!x||!validTime(x.now)||!positive(x.spot)||![x.sourceAt,x.receivedAt].every(t=>validTime(t)&&t<=x.now&&x.now-t<=10000)||
      x.integrity?.tradeGap||x.integrity?.coinbase&&x.integrity.coinbase!=='fresh')
      return {instruction:'DATA STALE',reason:'Fresh Coinbase trade and receipt are required.'};
    if(![1,5,15].every(f=>x.frames?.[f]?.fresh))
      return {instruction:'WAIT',reason:'Waiting for completed candles on all three timeframes.'};
    const win=Math.floor(x.now/windowMs)*windowMs, expiry=win+windowMs;
    const side=x.frames[1].kind==='support'?'LONG':x.frames[1].kind==='resistance'?'SHORT':null;
    const v=grading?.[side],g=v?.geometry,d=side==='LONG'?1:-1;
    if(!g||!positive(g.entry)||!positive(g.invalidation)||(g.entry-g.invalidation)*d<=0)
      return {instruction:'WAIT',reason:'No fixed 1m setup is ready.'};
    const targets=(g.targets??[]).filter(positive).slice(0,3);
    const base={geometry:g,side,targets};
    if((x.spot-g.invalidation)*d<=0||!targets.length||(targets[0]-x.spot)*d<=0)
      return {...base,instruction:'NO ENTRY',reason:'Spot is past invalidation or the first target, or no valid target is available.'};
    if(expiry-x.now<60000)return {...base,instruction:'NO ENTRY',reason:'Less than a minute remains in the observation window.'};
    const align=[sign(x.frames[5].trend),sign(x.frames[15].trend)];
    if(align.includes(-d))return {...base,instruction:'NO ENTRY',reason:'A higher timeframe opposes this 1m setup.'};
    const c=x.lastClosed, confirm=g.confirmedAt;
    if(!g.entryConfirmed||!validTime(confirm)||confirm<=win||confirm>x.now||x.now-confirm>90000||
      !validTime(c?.closedAt)||c.closedAt<confirm||c.closedAt>x.now||x.now-c.closedAt>85000||
      !positive(c.close)||(c.close-g.entry)*d<0||(x.spot-g.entry)*d<0)
      return {...base,instruction:'ENTER AT',reason:'Wait for a retest and a completed 1m close past the trigger this window.'};
    if(!align.includes(d)||!Number.isFinite(x.flowShare)||Math.abs(x.flowShare)>1||x.flowShare*d<.1)
      return {...base,instruction:'WAIT',reason:'Entry awaits aligned executed flow and at least one confirming higher timeframe.'};
    if((targets[0]-x.spot)*d<(x.spot-g.invalidation)*d)
      return {...base,instruction:'NO ENTRY',reason:'BTC reward to the first target is smaller than the risk to invalidation.'};
    const closed=x.closed1m??[], prior=closed.at(-2), end=closed.at(-1);
    const momentum=end&&prior&&end.closedAt-prior.closedAt===60000&&end.closedAt<=x.now&&positive(end.close)&&positive(prior.close)?
      direction(end.close-prior.close):null;
    const references={momentum,frozen:frozen?.state==='ENTER_NOW'&&['UP','DOWN'].includes(frozen.side)?frozen.side:null};
    const regime=x.frames[15].trend??'Unknown', entryConfirmedAt=g.confirmedAt;
    const validContract=x.contract?.source==='kalshi'&&positive(x.contract?.strike)&&x.contract?.windowStart===win&&x.contract?.windowEnd===expiry;
    return {...base,instruction:'ENTER NOW',reason:'Same-window 1m retest confirmed with aligned flow and higher-timeframe evidence.',
      signal:{eligible:true,setupId:[win,side,entryConfirmedAt,g.entry.toFixed(2),g.invalidation.toFixed(2)].join(':'),
        side:direction(d),entry:g.entry,targets,invalidation:g.invalidation,score:v,confirmedAt:entryConfirmedAt,
        strategyBuild,scoringVersion:grading.version,marketRegime:regime,contract:validContract?x.contract:null,
        references,referenceDirection:references.momentum,frozenDecision:references.frozen}};
  }
  if(typeof module==='object'&&module.exports){module.exports={choose,strategyBuild};return;}
  const el=id=>document.getElementById(id), line=(id,s)=>{const e=el(id);if(e&&e.textContent!==s)e.textContent=s;};
  const panel=el('confluencePanel'), scorer=root.BTCConfluence, tracking=root.BTCSignalTracker;
  if(!panel||!scorer||!tracking)return;
  const usd=n=>positive(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  let tracker, local=[], queued=new Map(), detailsKey='', latest=new Map(), streamId='', scope='', connection=null, reader=null;
  let lastInput=null,lastRefresh=0,loading=false,busy=false,failures=0,generation=0,overflow=0,persisted=0,hasMore=false;
  const table='btc_spot_signal_events_v1',allowed=new Set(['OPEN','TARGET','INVALIDATION','FINAL']);
  function reset(){
    generation++; local=[]; queued=new Map(); latest=new Map(); connection=null; reader=null; lastInput=null;lastRefresh=0;
    busy=false;loading=false;failures=0;overflow=0;persisted=0;hasMore=false;
    streamId=root.crypto.randomUUID();
    tracker=tracking.create({emit:receive});
  }
  reset();
  function setSession(auth,enabled,client){
    const who=auth?.user?.id??null,pending=who?who+(enabled?':capture':':read'):'local';
    if(pending!==scope){
      scope=pending;reset();
      const report=el('conReportSection');
      if(report){report.hidden=true;el('conReportBody').replaceChildren();}
    }
    reader=who?client:null; connection=who&&enabled?client:null;
  }
  function receive(e){
    if(!allowed.has(e?.type))return;
    const suffix=e.type==='TARGET'?':'+e.target:'';
    const eventId=streamId+':'+e.setupId+':'+e.type+suffix;
    const payload={...e,references:{momentum:e.referenceDirection??null,frozen:e.frozenDecision??null},source:'live',streamId,eventId};
    latest.set(e.setupId,payload);
    if(latest.size>80)latest.delete(latest.keys().next().value);
    local.push(payload);
    if(local.length>780)local.shift();
    if(!connection)return;
    if(queued.size>=160){overflow++;return;}
    queued.set(eventId,{event_id:eventId,setup_id:e.setupId,event_type:e.type,payload});
  }
  async function flush(){
    if(!connection||busy||!queued.size||Date.now()<lastRefresh)return;
    const g=generation,client=connection,queue=queued;
    const values=[...queue.values()].slice(0,12);
    busy=true;lastRefresh=Date.now()+2500;
    try{
      const {error}=await client.from(table).upsert(values,{onConflict:'owner_id,event_id',ignoreDuplicates:true,defaultToNull:false});
      if(error)throw Error('private signal write failed');
      if(g!==generation)return;
      values.forEach(x=>queue.delete(x.event_id));persisted+=values.length;failures=0;
    }catch{
      if(g===generation){failures++;lastRefresh=Date.now()+Math.min(45000,2500*2**Math.min(5,failures));}
    }finally{if(g===generation)busy=false;}
  }
  function drawConditions(grading){
    for(const side of ['LONG','SHORT']){
      const v=grading[side];
      if(!v){line(side==='LONG'?'conLong':'conShort',side+' — unavailable');continue;}
      const na=v.conditions.filter(c=>c.status==='unavailable').length;
      line(side==='LONG'?'conLong':'conShort',side+' · '+v.score+'/11 · '+v.grade+(na?' · '+na+' unavailable':''));
    }
    if(!el('conWhy').open)return;
    const key=JSON.stringify(['LONG','SHORT'].map(side=>grading[side]?.conditions??[]));
    if(key===detailsKey)return;
    detailsKey=key;const target=el('conRules');
    const columns=['LONG','SHORT'].map(side=>{
      const box=document.createElement('div'),title=document.createElement('strong'),list=document.createElement('ol');
      title.textContent=side;box.append(title,list);
      for(const c of grading[side]?.conditions??[]){
        const li=document.createElement('li'),name=document.createElement('b'),why=document.createElement('small'),definition=document.createElement('small');
        name.textContent=c.label+' · '+c.status;name.dataset.status=c.status;
        why.textContent=c.explanation??'';definition.textContent=c.definition??'';li.append(name,why,definition);list.append(li);
      }
      return box;
    });
    target.replaceChildren(...columns);
  }
  function show(decision,x){
    const live=tracker.active().sort((a,b)=>b.openedAt-a.openedAt)[0];
    const event=live?latest.get(live.setupId):[...latest.values()].reverse().find(z=>z.type==='FINAL'&&x.now-z.finalAt<12000);
    let label=decision.instruction,reason=decision.reason;
    if(live&&label!=='DATA STALE'){
      label=event?.type==='INVALIDATION'?'EXIT NOW — SETUP FAILED':
        event?.type==='TARGET'&&(event.target===3||x.now-event.knownAt<12000)?'TAKE PROFIT NOW — TP'+event.target:
        x.now-live.openedAt<12000?'ENTER NOW — '+live.side:'HOLD — '+live.side;
      reason=label.startsWith('EXIT')?'A completed 1m candle broke the frozen invalidation.':
        label.startsWith('TAKE')?'Observed Coinbase spot reached a frozen target. This is not a Kalshi fill.':
        'Automatic BTC spot observation. Entry conditions and levels remain frozen.';
    }else if(!live&&event?.type==='FINAL'&&label!=='DATA STALE'&&label!=='ENTER NOW'){
      label=event.outcome==='CENSORED'?'OBSERVATION INCOMPLETE':event.outcome==='EXPIRED'?'OBSERVATION EXPIRED':
        event.outcome==='INVALIDATED'?'EXIT NOW — SETUP FAILED':'TAKE PROFIT NOW — TP3';
      reason=event.censorReason?'Follow-through could not be verified; this is excluded where coverage is required.':reason;
    }
    if(!live&&decision.instruction==='ENTER AT'&&decision.geometry)
      label='ENTER AT '+usd(decision.geometry.entry)+' — '+(decision.side==='LONG'?'UP':'DOWN');
    line('conInstruction',label);line('conReason',reason);
    line('conGeometry',live?'Confirmed '+usd(live.entry)+' · trigger '+usd(live.conditionalEntry)+' · frozen '+live.score.score+'/11 '+live.score.grade+
      ' · '+live.targets.map((v,i)=>'TP'+(i+1)+' '+usd(v)).join(' · ')+' · invalidation '+usd(live.invalidation):
      decision.geometry?'Trigger '+usd(decision.geometry.entry)+' · invalidation '+usd(decision.geometry.invalidation):'');
    line('conSave',connection?failures?'Private save retrying · '+queued.size+' pending':queued.size?'Private journal · '+queued.size+' pending':
      'Private journal enabled'+(persisted?' · saved this session':''):'This tab only · sign in and start private capture to save history.');
    if(overflow)line('conSave','Private queue limit reached · '+overflow+' events not saved.');
  }
  function update(input,auth,enabled,client){
    setSession(auth,enabled,client);
    lastInput=input;
    const grading=scorer.score(input);
    drawConditions(grading);
    const frozen=root.BTCDecisionEngine?.evaluate(input);
    const decision=choose(input,grading,frozen);
    tracker.observe({...input,tradeId:null},decision.signal);
    show(decision,input);
    void flush();
  }
  function trade(t){
    if(!lastInput)return;
    tracker.observe({...lastInput,...t,integrity:{...lastInput.integrity,...t.integrity}});
  }
  const report=el('conReportSection'),reportButton=el('conReportButton');
  function merge(a,b){
    const m=new Map();
    for(const x of [...a,...b])if(x?.eventId)m.set(x.eventId,x);
    return [...m.values()];
  }
  async function renderReport(){
    if(loading)return;
    if(!root.BTCSignalAccuracy?.render)return line('conReportStatus','The report could not load. Refresh and try again.');
    const g=generation,auth=reader;let rows=[],message='This tab only. Closing or backgrounding it may leave observation gaps.';
    hasMore=false;loading=true;line('conReportStatus','Loading observations…');
    try{
      if(auth){
        for(let start=0;start<1600;start+=400){
          const q=await auth.from(table).select('payload').order('received_at',{ascending:false}).order('event_id',{ascending:false}).range(start,start+399);
          if(g!==generation)return;
          if(q?.error)throw Error('private history unavailable');
          rows.push(...(q.data??[]).map(x=>x.payload));
          if((q.data??[]).length<400)break;
        }
        hasMore=rows.length>=1600;
        message=(hasMore?'Most recent 1,600 private observations plus this tab. ':'Private saved observations plus this tab. ')+
          'A missing final event means incomplete observation, not a loss. This experiment is not collected by an always-on server.';
      }
    }catch{if(g!==generation)return;message='Could not read private history. Showing only observations from this tab.';}
    finally{if(g===generation)loading=false;}
    if(g!==generation)return;
    line('conReportStatus',message);
    const observations=merge(rows,local);
    const opens=new Set(observations.filter(r=>r.type==='OPEN').map(r=>r.streamId+'|'+r.setupId));
    const usable=hasMore?observations.filter(r=>r.type!=='FINAL'||opens.has(r.streamId+'|'+r.setupId)):observations;
    root.BTCSignalAccuracy.render(el('conReportBody'),{records:usable,source:'live',strategyBuild,scoringBuild:scorer.VERSION??scorer.version,collectionNote:message});
  }
  if(reportButton&&report){
    reportButton.onclick=()=>{report.hidden=false;report.focus();void renderReport();};
    el('conReportClose').onclick=()=>{report.hidden=true;reportButton.focus();};
    el('conReportRefresh').onclick=()=>void renderReport();
  }
  root.BTCConfluenceUI={update,trade,reset,setSession,stats:()=>({events:local.length,pending:queued.size,persisted})};
})(globalThis);
