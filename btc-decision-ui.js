(() => {
  const get = id => document.getElementById(id);
  const panel=get('decisionPanel'), take=get('decisionTake'), clear=get('decisionClear'), visual=get('decisionVisual'), audio=get('decisionAudio');
  if(!panel || !take || !clear || !visual || !audio)return;
  const engine=window.BTCDecisionEngine, paper=window.BtcPaperValidation, journal=window.BTCDecisionJournal?.create({strategyBuild:engine?.strategyBuild===panel.dataset.build?engine?.strategyBuild:null});
  const feeSchedule='KXBTC15M-quadratic-1-est-2026-12-10';
  const fee=({action,price,quantity})=>action==='settlement'?0:Math.ceil((.07*quantity*price*(1-price)-1e-12)*100)/100;
  const sessionKey='btc-decision-scenario-v1';
  const price=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  const set=(id,value)=>{const e=get(id); if(e&&e.textContent!==value)e.textContent=value;};
  const events=new Set(),shadow=new Map(),shadowSeen=new Set(),paperOpen=new Map(),paperRows=[];
  let visiblePaperSummary='';
  let captureOn=false;
  let active=null,input=null,selection=null,lastSaved='',sound=null,alertUntil=0,showAlert='';
  try{
    const x=JSON.parse(sessionStorage.getItem(sessionKey)||'null');
    if(x&&['UP','DOWN'].includes(x.side)&&Number.isFinite(x.entry)&&Number.isFinite(x.invalidation)&&
       Number.isFinite(x.openedAt)&&Array.isArray(x.targets)&&x.targets.length<=3&&x.targets.every(Number.isFinite))active=x;
    visual.checked=localStorage.getItem('btc-decision-visual')==='1';
  }catch{}
  function save(){
    try{const data=active?JSON.stringify(active):'';if(data===lastSaved)return;
      if(data)sessionStorage.setItem(sessionKey,data);else sessionStorage.removeItem(sessionKey);
      lastSaved=data;
    }catch{}
  }
  visual.onchange=()=>{
    try{localStorage.setItem('btc-decision-visual',visual.checked?'1':'0')}catch{}
    if(!visual.checked){get('decisionAlert').hidden=true;showAlert=''}
  };
  audio.onchange=async()=>{
    if(!audio.checked)return;
    try{const AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw Error();
      sound??=new AC();await sound.resume();
    }catch{audio.checked=false;}
  };
  function beep(type){
    if(!audio.checked||sound?.state!=='running')return;
    try{
      const o=sound.createOscillator(),g=sound.createGain(),t=sound.currentTime;
      o.frequency.value=type==='ENTER_NOW'?660:type==='TP'?880:330;
      g.gain.setValueAtTime(.08,t);g.gain.exponentialRampToValueAtTime(.002,t+.22);
      o.connect(g);g.connect(sound.destination);o.start(t);o.stop(t+.23);
    }catch{}
  }
  function alert(result,levels){
    const status=result.state;
    if(!['ENTER_AT','ENTER_NOW','TP','FAILED','REVERSAL','EXPIRED'].includes(status))return;
    if(!visual.checked&&!audio.checked)return;
    const key=[levels?.setupId??selection?.setupId??Math.floor(input.now/900000),status,result.targetHit??''].join(':');
    if(events.has(key))return;
    events.add(key);if(events.size>120)events.delete(events.values().next().value);
    if(visual.checked){showAlert=headlineFor(result,levels);alertUntil=Date.now()+12000;}
    beep(status);
  }
  function clearActive(){
    if(captureOn&&active&&input)observe({state:'MARK_CLEARED'},active,{...input,now:Date.now()},'manual');
    active=null;lastSaved='';try{sessionStorage.removeItem(sessionKey)}catch{}
    if(input)update(input,captureOn);
  }
  clear.onclick=clearActive;
  take.onclick=()=>{
    if(active||!input||!engine||Date.now()-input.now>2500)return;
    const candidate=engine.evaluate({...input,now:Date.now()});
    const position=engine.freeze(candidate,Date.now());
    if(!position)return;
    active=position;save();
    if(captureOn)observe({state:'MARK_TAKEN'},active,{...input,now:Date.now()},'manual');
    update(input,captureOn);
  };
  function officialText(c,now){
    const s=Math.ceil((Number.isFinite(c?.remainingMs)?c.remainingMs:
      (Number.isFinite(c?.windowEnd)?c.windowEnd:Math.floor(now/900000)*900000+900000)-now)/1000);
    const total=Math.max(0,s),time=Math.floor(total/60)+':'+String(total%60).padStart(2,'0');
    return (Number.isFinite(c?.strike)?'Kalshi strike '+price(c.strike):'Official Kalshi strike unavailable')+' · '+time+' left';
  }
  function facts(x,r,l){
    const pieces=[15,5,1].map(f=>f+'m: '+(x.frames[f]?.fresh?[
      x.frames[f].trend,x.frames[f].state
    ].filter(Boolean).join(' · '):'fresh candles not available'));
    pieces.push('60s Coinbase executed flow: '+(Number.isFinite(x.flowShare)?(100*x.flowShare).toFixed(1)+'% net share':'not ready')+'; resting orders are not executed trades.');
    if(l?.contract&&active)pieces.push('Frozen contract: '+l.contract.ticker+' · '+officialText(r.contract??l.contract,x.now)+'.');
    if(active?.terminal)pieces.push('Recorded scenario end: '+active.terminal.reason);
    const node=get('decisionDetails');
    const lines=pieces.join('\n');
    if(node.dataset.lines!==lines){
      node.replaceChildren(...pieces.map(p=>{const el=document.createElement('p');el.textContent=p;return el}));node.dataset.lines=lines;
    }
  }
  function headlineFor(r,l){
    if(r.state==='TP')return 'TAKE PROFIT NOW'+(r.targetHit?' — TP'+r.targetHit:'');
    if(r.state==='EXPIRED')return 'CONTRACT EXPIRED';
    if(r.state==='ENTER_AT'&&Number.isFinite(l?.entry))return 'ENTER AT '+price(l.entry)+' — '+l.side;
    if(r.state==='ENTER_NOW')return 'ENTER NOW — '+l.side;
    return r.label??r.state;
  }
  function contractQuote(x,c){
    return c&&x.quote?.ticker===c.ticker&&x.quote.windowStart===c.windowStart&&x.quote.strike===c.strike&&
      x.quote.receivedAt<=x.now&&x.now-x.quote.receivedAt<=12000?x.quote:null;
  }
  // Simulation freshness uses relay book receipt, but its as-of eligibility still uses browser receipt.
  function forPaper(q){return q?{...q,exchangeAt:null,bookReceiptAt:Math.min(q.relayAt,q.receivedAt)}:null;}
  function quoteText(q,now){
    if(!q)return 'Kalshi bid/ask unavailable. Sign in for official contract quotes.';
    const cents=v=>Number.isFinite(v)?(v*100).toLocaleString('en-US',{maximumFractionDigits:2})+'¢':'—';
    const pair=s=>cents(q.sides?.[s]?.bid?.price)+' / '+cents(q.sides?.[s]?.ask?.price);
    const age=now-(q.relayAt??q.receivedAt);
    return 'Kalshi bid / ask · UP '+pair('UP')+' · DOWN '+pair('DOWN')+
      ' · sampled '+Math.max(0,Math.floor(age/1000))+'s ago · not a fill';
  }
  function decisionEvidence(result,status,levels,x,ids){
    const c=levels?.contract??null,q=contractQuote(x,c);
    const frame=f=>{
      const v=x.frames?.[f]??{};
      return {fresh:!!v.fresh,trend:v.trend??null,state:v.state??null,reason:v.reason??null,
        kind:v.kind??null,stage:v.stage??null,entry:v.entry??null,invalidation:v.invalidation??null,
        opposing:v.opposing??null,level:v.level??null,zone:v.zone??null,rvol:v.relativeVolume??null,
        started:v.started??null,confirmedAt:v.confirmedAt??null,
        support:x.frameLevels?.[f]?.support??[],resistance:x.frameLevels?.[f]?.resistance??[]};
    };
    const integrityFlags=[];
    if(status!=='EXPIRED'&&engine.dataState(x)!=='fresh')integrityFlags.push('coinbase_not_fresh');
    if(status==='ENTER_NOW'&&x.integrity?.flowReady===false)integrityFlags.push('trade_flow_unverified');
    if(status==='ENTER_NOW'&&![1,5,15].every(f=>x.frames?.[f]?.fresh))integrityFlags.push('timeframes_unverified');
    if(!c)integrityFlags.push('contract_unverified');
    const summary=paper?.captureDecision({source:'live',strategyBuild:engine.strategyBuild,decidedAt:x.now,...ids,
      status,side:levels?.side,ticker:c?.ticker,strike:c?.strike,expiresAt:c?.windowEnd,spot:x.spot,entry:levels?.entry,
      observedEntrySpot:levels?.observedSpot,targets:levels?.targets,invalidation:levels?.invalidation,
      frames:{1:frame(1),5:frame(5),15:frame(15)},marketRegime:x.frames?.[15]?.trend,
      flow:{buy:x.flowEvidence?.buyBTC,sell:x.flowEvidence?.sellBTC,netShare:x.flowShare,cvd:x.flowEvidence?.cumulativeBTC,
        coverageSeconds:x.flowEvidence?.coverageSeconds},quote:forPaper(q),feeSchedule,integrityFlags,
      estimatedCosts:q&&levels?.side&&Number.isFinite(q.sides?.[levels.side]?.ask?.price)?fee({action:'buy',quantity:1,price:q.sides[levels.side].ask.price}):null});
    if(!summary)return null;
    return {...summary,release:panel.dataset.release,reason:result.reason??null,engineInputs:{
      frames:{1:frame(1),5:frame(5),15:frame(15)},closed1m:(x.closed1m??(x.lastClosed?[x.lastClosed]:[])).slice(-16),
      pivots:x.pivots??{},flow:{...x.flowEvidence,netShare:x.flowShare??null},
      integrity:{...x.integrity,quality:engine.dataState(x),quote:q?'receipt_observed':'unavailable'},
      contractReceiptAt:x.contractReceiptAt??null,quote:q,quoteAgeMs:q?x.now-(q.relayAt??q.receivedAt):null,
      confirmedAt:x.frames?.[1]?.confirmedAt??null}};
  }
  function observe(result,levels,x,mode){
    if(!journal)return;
    const status=({TP:'EXIT_TP_NOW',FAILED:'EXIT_SETUP_FAILED',REVERSAL:'REVERSAL',EXPIRED:'EXPIRED',STALE:'STALE'})[result.state]??result.state;
    const hits=result.state==='TP'&&result.reachedTargets?.length?result.reachedTargets:[result.targetHit??null];
    for(const hit of hits)journal.observe({status,mode,setupId:levels?.setupId,side:levels?.side,sourceFrame:1,strength:levels?.strength,targets:levels?.targets,
      entryPrice:levels?.entry,targetPrice:hit?levels?.targets?.[hit-1]:levels?.targets?.[0],
      targetHit:hit,invalidationPrice:levels?.invalidation,spot:x.spot,markSpot:levels?.observedSpot,
      sourceAtMs:x.sourceAt,receivedAtMs:x.receivedAt,candleCloseAt:levels?.failureCloseAt??x.lastClosed?.closedAt,
      ticker:levels?.contract?.ticker,windowStartMs:levels?.contract?.windowStart,windowEndMs:levels?.contract?.windowEnd,strike:levels?.contract?.strike,
      evidence:ids=>decisionEvidence(result,status,levels,x,ids)},x.now);
  }

  function shadowTick(x,s){
    if(s.state==='ENTER_NOW'&&s.setupId&&!shadowSeen.has(s.setupId)&&shadow.size<12){
      const p=engine.freeze(s,x.now);
      if(p){
        shadow.set(s.setupId,p);shadowSeen.add(s.setupId);observe(s,p,x,'model');
        if(paper){
          const q=forPaper(contractQuote(x,p.contract));
          const f=x.frames?.[15]?.trend??'Unknown';
          paperOpen.set(s.setupId,{source:'live',strategyBuild:engine.strategyBuild,
            decisionId:s.setupId+':'+x.now,status:'ENTER_NOW',ticker:p.contract.ticker,strike:p.contract.strike,
            expiresAt:p.contract.windowEnd,decidedAt:x.now,side:p.side,marketRegime:f,quote:q});
        }
      }
    }
    for(const [id,p] of shadow){
      const r=engine.advance(p,x);
      if(r.active)shadow.set(id,r.active);
      observe(r,r.active??p,x,'model');
      const marked=paperOpen.get(id);
      if(marked&&['TP','FAILED','REVERSAL','EXPIRED'].includes(r.state)){
        const q=forPaper(contractQuote(x,p.contract));
        if(paperRows.length<512)paperRows.push(paper.simulateRoundTrip({signal:marked,quantity:1,maxAgeMs:2500,
          fee,feeSchedule,slippagePerContract:.01,exit:r.state==='EXPIRED'?null:{kind:'quote',at:x.now,quote:q,
            falseEntry:r.state==='FAILED'||r.state==='REVERSAL'?p.progress===0:false}}));
        paperOpen.delete(id);
      }
      if(r.active?.terminal||r.state==='EXPIRED'){shadow.delete(id);paperOpen.delete(id);}
    }
    if(shadowSeen.size>120)shadowSeen.delete(shadowSeen.values().next().value);
  }
  function update(x,capture){
    input=x;captureOn=!!capture;
    if(!engine){set('decisionHeadline','DECISION ENGINE UNAVAILABLE');set('decisionReason','Refresh to load the analysis module. The charts and private capture are separate.');return;}
    const s=selection=engine.evaluate(x);
    const r=active?engine.advance(active,x):s;
    if(active&&r.active){active=r.active;save();}
    const l=active??s;
    panel.dataset.state=r.state;
    set('decisionHeadline',headlineFor(r,l));
    set('decisionReason',r.reason??'Waiting for market evidence.');
    set('decisionStrength',(l.side?l.side+' · ':'')+(l.strength??'Unavailable')+' evidence'+(active?' · frozen at mark':''));
    const age=Math.max(x.now-x.sourceAt,x.now-x.receivedAt,0);
    const quality=engine.dataState(x);
    set('decisionFresh','Coinbase '+quality+(Number.isFinite(age)&&x.sourceAt>0&&x.receivedAt>0?' · '+Math.round(age/1000)+'s':''));
    panel.dataset.side=l.side??'';
    if(!get('decisionSpot')?.hasAttribute('data-live-spot'))set('decisionSpot',Number.isFinite(x.spot)?'BTC spot '+price(x.spot):'BTC spot unavailable');
    const contract=active?(r.contract??active.contract):s.contract;
    set('decisionContract',officialText(contract,x.now));
    set('decisionQuote',quoteText(contractQuote(x,contract),x.now));
    const q=x.frames?.[1];
    set('decisionConfirmation',active?'Frozen when marked. A completed 1m close beyond invalidation confirms failure.':
      q?.stage==='confirmed'?'1m retest observed. Entry still requires fresh flow, broader agreement and the current Kalshi strike.':
      'Confirmation: retest, then a completed 1m close on the setup side. A wick alone does not confirm.');
    renderPaper();
    set('decisionEntryLabel',active?'Frozen entry reference':'Conditional entry');
    set('decisionEntry',Number.isFinite(l.entry)?price(l.entry)+(active?(Number.isFinite(l.observedSpot)?' · marked at spot '+price(l.observedSpot):''):(' · 1m close '+(l.side==='UP'?'above':'below'))):'—');
    set('decisionTargets',l.targets?.length?l.targets.map((v,i)=>'TP'+(i+1)+' '+price(v)+((active?.progress??0)>i?' ✓':'')).join(' · '):'—');
    set('decisionInvalid',Number.isFinite(l.invalidation)?'1m close '+(l.side==='UP'?'below ':'above ')+price(l.invalidation):'—');
    take.hidden=!!active;take.disabled=s.state!=='ENTER_NOW';
    clear.hidden=!active;
    facts(x,r,l);
    set('decisionAlternate',active&&s.setupId&&s.setupId!==active.setupId&&Number.isFinite(s.entry)?
      'Separate developing setup: '+s.side+' at '+price(s.entry)+'. It does not change the frozen scenario.':'');
    if(capture){observe(s,s,x,'panel');if(active)observe(r,l,x,'manual');shadowTick(x,s);}
    const stats=journal?.stats();
    set('decisionJournalStatus',capture&&stats?'Private research queue: '+stats.pending+' · overflow '+stats.overflow+' · discarded on pause '+stats.cleared:'');
    alert(r,l);
    const visible=visual.checked&&showAlert&&Date.now()<alertUntil;
    get('decisionAlert').hidden=!visible;if(visible)set('decisionAlert',showAlert);
  }
  function renderPaper(){
    const state=paper?.summarize(paperRows,{source:'live',strategyBuild:engine.strategyBuild});
    if(!state)return;
    const percent=v=>v==null?'—':(100*v).toFixed(1)+'%';
    const line=state.n?'This session only · '+state.n+' scored / '+state.attempts+' closed attempts · win rate '+percent(state.winRate)+
      ' · net '+price(state.net)+' · expectancy '+price(state.expectancy)+' · max realized drawdown '+price(state.realizedMaxDrawdown)+
      ' · false entry '+percent(state.falseEntryRate)+' ('+state.falseEntryCount+'/'+state.falseEntryN+') · '+
      Object.entries(state.byMarketRegime).map(([name,row])=>name+': '+row.n+' scored').join('; ')+'. Not validated.':
      'No eligible paper outcomes in this session ('+state.attempts+' closed attempts). Quotes and applicable costs are required.';
    if(line!==visiblePaperSummary){visiblePaperSummary=line;set('decisionPaper',line);}
  }
  const demo=get('decisionDemo');
  if(demo&&engine){
    const w=Date.UTC(2026,11,9,21,0),now=w+185000;
    const d={now,spot:50024,sourceAt:now-100,receivedAt:now-50,flowShare:.32,
      frames:{1:{fresh:true,kind:'support',stage:'confirmed',entry:50020,invalidation:49985,opposing:50065,started:w+2000,confirmedAt:w+180000},
         5:{fresh:true,trend:'Higher highs / higher lows'},15:{fresh:true,trend:'Higher highs / higher lows'}},
      lastClosed:{close:50022,closedAt:w+180000},pivots:{resistance:[50110,50140,50065],support:[49980,49960]},
      contract:{source:'kalshi',ticker:'KXBTC15M-26DEC091515-15',strike:50001,windowStart:w,windowEnd:w+900000}};
    let stage=0,practice=null;
    const next=get('demoNext'),fail=get('demoFail');
    function show(r) {
      set('demoHeadline',headlineFor(r,r));
      set('demoReason',r.reason??'');
      const entry=r.entry!=null?'Entry '+price(r.entry):'', targets=r.targets?.map((v,i)=>'TP'+(i+1)+' '+price(v)).join(' · '),
        invalid=r.invalidation!=null?'Invalidation '+price(r.invalidation):'';
      set('demoLevels',[entry,targets,invalid].filter(Boolean).join(' · '));
      next.disabled=stage>=6;fail.disabled=!practice||stage>=6;
      next.textContent=['Show developing setup','Confirm entry','Mark practice setup taken','Reach TP1','Reach TP2','Reach TP3','Finished'][stage];
    }
    function reset(){
      stage=0;practice=null;show(engine.evaluate({...d,frames:{...d.frames,1:{fresh:true}}}));
    }
    get('decisionPractice').onclick=()=>{reset();demo.showModal();};
    get('demoReset').onclick=reset;
    next.onclick=()=>{
      stage++;
      if(stage===1)return show(engine.evaluate({...d,frames:{...d.frames,1:{...d.frames[1],stage:'retest'}}}));
      if(stage===2)return show(engine.evaluate(d));
      if(stage===3){practice=engine.freeze(engine.evaluate(d),now);return show(engine.advance(practice,d));}
      const r=engine.advance(practice,{...d,spot:[50065,50110,50140][stage-4]});practice=r.active;show(r);
    };
    fail.onclick=()=>{
      if(!practice)return;
      const at=w+241000,r=engine.advance(practice,{...d,now:at,spot:49975,sourceAt:at-100,receivedAt:at-50,
        lastClosed:{close:49975,closedAt:w+240000}});
      practice=r.active;stage=6;show(r);
    };
  }
  window.BTCDecisionUI={update,clearResearch:()=>{captureOn=false;shadow.clear();shadowSeen.clear();paperOpen.clear();paperRows.length=0;journal?.clear()},prepareResearch:maxBytes=>journal?.prepare(maxBytes),
    acknowledgeResearch:p=>journal?.acknowledge(p),researchStats:()=>journal?.stats()};
})();
