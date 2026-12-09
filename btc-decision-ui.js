(() => {
  const get = id => document.getElementById(id);
  const panel=get('decisionPanel'), take=get('decisionTake'), clear=get('decisionClear'), visual=get('decisionVisual'), audio=get('decisionAudio');
  if(!panel || !take || !clear || !visual || !audio)return;
  const engine=window.BTCDecisionEngine, journal=window.BTCDecisionJournal?.create({strategyBuild:engine?.strategyBuild===panel.dataset.build?engine?.strategyBuild:null});
  const sessionKey='btc-decision-scenario-v1';
  const price=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD'}):'—';
  const set=(id,value)=>{const e=get(id); if(e&&e.textContent!==value)e.textContent=value;};
  const events=new Set(),shadow=new Map(),shadowSeen=new Set();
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
    if(!['WAIT','NO_ENTRY','ENTER_AT','ENTER_NOW','HOLD','TP','FAILED','REVERSAL','EXPIRED','STALE'].includes(status))return;
    if(!visual.checked&&!audio.checked)return;
    const key=[levels?.setupId??selection?.setupId??Math.floor(input.now/900000),status,result.targetHit??''].join(':');
    if(events.has(key))return;
    events.add(key);if(events.size>120)events.delete(events.values().next().value);
    if(visual.checked){showAlert=result.label;alertUntil=Date.now()+12000;}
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
  function observe(result,levels,x,mode){
    if(!journal)return;
    const status=({TP:'EXIT_TP_NOW',FAILED:'EXIT_SETUP_FAILED',REVERSAL:'REVERSAL',EXPIRED:'EXPIRED',STALE:'STALE'})[result.state]??result.state;
    const hits=result.state==='TP'&&result.reachedTargets?.length?result.reachedTargets:[result.targetHit??null];
    for(const hit of hits)journal.observe({status,mode,setupId:levels?.setupId,side:levels?.side,sourceFrame:1,strength:levels?.strength,targets:levels?.targets,
      entryPrice:levels?.entry,targetPrice:hit?levels?.targets?.[hit-1]:levels?.targets?.[0],
      targetHit:hit,invalidationPrice:levels?.invalidation,spot:x.spot,markSpot:levels?.observedSpot,
      sourceAtMs:x.sourceAt,receivedAtMs:x.receivedAt,candleCloseAt:levels?.failureCloseAt??x.lastClosed?.closedAt,
      ticker:levels?.contract?.ticker,windowStartMs:levels?.contract?.windowStart,windowEndMs:levels?.contract?.windowEnd,strike:levels?.contract?.strike},x.now);
  }

  function shadowTick(x,s){
    if(s.state==='ENTER_NOW'&&s.setupId&&!shadowSeen.has(s.setupId)&&shadow.size<12){
      const p=engine.freeze(s,x.now);
      if(p){shadow.set(s.setupId,p);shadowSeen.add(s.setupId);observe(s,p,x,'model');}
    }
    for(const [id,p] of shadow){
      const r=engine.advance(p,x);
      if(r.active)shadow.set(id,r.active);
      observe(r,r.active??p,x,'model');
      if(r.active?.terminal||r.state==='EXPIRED')shadow.delete(id);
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
    let headline=r.label??r.state;
    if(r.state==='TP'&&r.targetHit)headline+=' · TP'+r.targetHit;
    if(!active&&r.state==='ENTER_AT'&&Number.isFinite(l.entry))headline='ENTER AT '+price(l.entry)+' · '+l.side;
    if(!active&&r.state==='ENTER_NOW')headline='ENTER NOW · '+l.side;
    set('decisionHeadline',headline);
    set('decisionReason',r.reason??'Waiting for market evidence.');
    set('decisionStrength',(l.side?l.side+' · ':'')+(l.strength??'Unavailable')+' evidence'+(active?' · frozen at mark':''));
    const age=Math.max(x.now-x.sourceAt,x.now-x.receivedAt,0);
    const quality=engine.dataState(x);
    set('decisionFresh','Coinbase '+quality+(Number.isFinite(age)&&x.sourceAt>0&&x.receivedAt>0?' · '+Math.round(age/1000)+'s':''));
    panel.dataset.side=l.side??'';
    set('decisionContract',officialText(s.contract,x.now));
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
  window.BTCDecisionUI={update,clearResearch:()=>{captureOn=false;shadow.clear();shadowSeen.clear();journal?.clear()},prepareResearch:()=>journal?.prepare(),
    acknowledgeResearch:p=>journal?.acknowledge(p),researchStats:()=>journal?.stats()};
})();
