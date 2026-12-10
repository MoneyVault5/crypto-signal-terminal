'use strict';
// Offline, paper-only analysis. No network requests or credential access.
const {captureDecision,simulateRoundTrip,summarize}=require('../btc-paper-validation');
const WINDOW=900000, KX=/^KXBTC15M-[A-Z0-9]+-\d{2}$/;
const FEE_BUILD='KXBTC15M-quadratic-1-est-2026-12-10';
const FEE_SOURCE='https://kalshi.com/docs/kalshi-fee-schedule.pdf';
const SERIES_SOURCE='https://external-api.kalshi.com/trade-api/v2/series/KXBTC15M';
const timestamp=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT/.test(x)?timestamp(Date.parse(x)):Number.isSafeInteger(x)&&x>=1e12&&x<=4102444800000?x:null;
const number=x=>typeof x==='number'&&Number.isFinite(x)?x:typeof x==='string'&&/^\d+(\.\d+)?$/.test(x)&&Number.isFinite(Number(x))?Number(x):null;
const side=x=>x==='UP'||x==='DOWN'?x:null;
const key=(t,w,s)=>JSON.stringify([t,w,s]);
const id=(x)=>typeof x==='string'&&x&&x.length<=160?x:null;
const T=new Set(['EXIT_TP_NOW','EXIT_SETUP_FAILED','REVERSAL','EXPIRED']);
const TP='EXIT_TP_NOW';
const safeCeil=(x,scale)=>Math.ceil(x*scale-1e-9)/scale;
const safeFloor=(x,scale)=>Math.floor(x*scale+1e-9)/scale;
// Conservative cash rounding estimate: no rounding rebates, no maker fills.
// The caller must ensure no effective-dated series or event override/waiver.
function estimatedStandardTakerFee({action,quantity,price,ticker}){
  if(!KX.test(ticker)||!Number.isSafeInteger(quantity)||quantity<1||!Number.isFinite(price)||price<0||price>1)return NaN;
  if(action==='settlement')return 0;
  if(action!=='buy'&&action!=='sale')return NaN;
  const notional=(action==='buy'?1:-1)*quantity*price, raw=.07*quantity*price*(1-price);
  const centicentCharge=Math.max(0,safeCeil(notional+raw,1e4)-notional);
  const estimatedDebit=safeCeil(notional+centicentCharge,100);
  return Math.max(0,estimatedDebit-notional); // For a sale, next cent means lower proceeds.
}
function evaluateJournal({snapshots=[],settlements=[],source='live',strategyBuild,fromMs,toMs,quantity=1,maxAgeMs=2500,
  fees=null,slippagePerContract=0}={}){
  if(!['live','synthetic'].includes(source)||!id(strategyBuild)||!timestamp(fromMs)||!timestamp(toMs)||fromMs>=toMs)
    throw new TypeError('Select one evidence source, one build, and an explicit time range');
  const runs=new Map(), ambiguous=new Set(), labelMap=new Map(), labelConflicts=new Set(), rows=[];
  let legacyTransitions=0, malformedEvidence=0, integrityExcluded=0, dupeRows=0, highWaterOverflow=0, repeatedWindows=0, ambiguousWindows=0;
  for(const snap of snapshots){
    const b=(snap?.payload??snap)?.decisionResearch;
    if(!b||b.version!==2||b.strategyBuild!==strategyBuild||!id(b.runId)||!Array.isArray(b.events)||b.source!=='browser')continue;
    highWaterOverflow=Math.max(highWaterOverflow,Number.isSafeInteger(b.overflowTotal)?b.overflowTotal:0);
    if(!runs.has(b.runId))runs.set(b.runId,new Map());
    const r=runs.get(b.runId);
    for(const e of b.events){
      if(!Number.isSafeInteger(e?.sequence)||e.sequence<1||!timestamp(e.observedAtMs)||!['panel','model','manual'].includes(e.mode))continue;
      if(r.has(e.sequence)){
        dupeRows++;
        if(JSON.stringify(r.get(e.sequence))!==JSON.stringify(e))ambiguous.add(JSON.stringify([b.runId,e.sequence]));
        continue;
      }
      r.set(e.sequence,e);
    }
  }
  for(const settle of settlements){
    // These must come from the official pilot's settlement table or equivalent verified export.
    const w=timestamp(settle?.window_start),expiresAt=timestamp(settle?.window_end),at=timestamp(settle?.published_at);
    const strike=number(settle?.strike),outcome=side(settle?.outcome);
    if(!KX.test(settle?.ticker)||!w||w%WINDOW!==0||expiresAt!==w+WINDOW||strike===null||strike<=0)continue;
    const k=key(settle.ticker,w,strike);
    if(settle.conflicted===true){labelConflicts.add(k);continue;}
    if(settle.conflicted!==false||!at||at<expiresAt||!outcome)continue;
    const prev=labelMap.get(k);
    if(prev&&prev.outcome!==outcome){labelConflicts.add(k);continue;}
    if(!prev||prev.publishedAt>at)labelMap.set(k,{kind:'settlement',ticker:settle.ticker,strike,outcome,publishedAt:at,official:true});
  }
  const usable=(event,runId)=>{
    const e=event?.evidence;
    if(!e||e.version!==1||ambiguous.has(JSON.stringify([runId,event.sequence])))return null;
    const ids={decisionId:JSON.stringify([runId,event.sequence]),setupId:JSON.stringify([runId,event.setup])};
    if(e.decidedAt!==undefined){
      if(e.strategyBuild!==strategyBuild||e.source!==source||e.status!==event.status||e.decidedAt!==event.observedAtMs||
        e.ticker!==event.ticker||e.strike!==event.strike||e.expiresAt!==event.windowEndMs||e.side!==event.side)return null;
      return captureDecision({...e,...ids});
    }
    // Production v2 compact envelope: shared identifiers are on the immutable parent event.
    // This envelope is assembled only in the authenticated live recorder, never in the fixture demo.
    if(source!=='live'||e.decisionAt!==event.observedAtMs||!id(e.release)||e.source&&e.source!=='live')return null;
    const q=e.quote;
    const quote=q?.ticker===event.ticker&&q.windowStart===event.windowStartMs&&q.strike===event.strike?
      {...q,exchangeAt:null,bookReceiptAt:q.relayAt}:null;
    const integrityFlags=[];
    if(event.status!=='EXPIRED'&&e.integrity?.quality!=='fresh')integrityFlags.push('decision_spot_unverified');
    if(event.status==='ENTER_NOW'&&e.integrity?.flowReady!==true)integrityFlags.push('decision_flow_unverified');
    return captureDecision({...ids,source,strategyBuild,decidedAt:event.observedAtMs,status:event.status,side:event.side,
      ticker:event.ticker,strike:event.strike,expiresAt:event.windowEndMs,spot:event.spot,entry:event.entryPrice,
      observedEntrySpot:event.markSpot,targets:event.targets,invalidation:event.invalidationPrice,frames:e.frames,
      marketRegime:e.frames?.[15]?.trend??null,integrityFlags,quote,feeSchedule:e.feeSchedule,estimatedCosts:e.estimatedCosts,
      flow:{buy:e.flow?.buyBTC,sell:e.flow?.sellBTC,netShare:e.flow?.netShare,cvd:e.flow?.cumulativeBTC,coverageSeconds:e.flow?.coverageSeconds}});
  };
  const starts=[];
  for(const [runId,events] of runs)for(const event of events.values()){
    if(event.mode!=='model'||event.status!=='ENTER_NOW'||event.observedAtMs<fromMs||event.observedAtMs>=toMs)continue;
    if(!event.evidence){if(source!=='live')continue;legacyTransitions++;}
    else if((event.evidence.source??'live')!==source)continue;
    if(!Number.isSafeInteger(event.setup)||event.setup<1||!KX.test(event.ticker)||!timestamp(event.windowStartMs)||
      event.windowStartMs%WINDOW!==0||event.windowEndMs!==event.windowStartMs+WINDOW||
      event.observedAtMs<event.windowStartMs||event.observedAtMs>=event.windowEndMs||!side(event.side)||!(number(event.strike)>0)){
      malformedEvidence++;continue;
    }
    starts.push({runId,event,events});
  }
  starts.sort((a,b)=>a.event.observedAtMs-b.event.observedAtMs||a.runId.localeCompare(b.runId)||a.event.sequence-b.event.sequence);
  const windows=new Map(),tied=new Set();
  for(const x of starts){
    const first=windows.get(x.event.windowStartMs);
    if(!first)windows.set(x.event.windowStartMs,x);
    else{
      repeatedWindows++;
      if(x.event.ticker!==first.event.ticker||x.event.strike!==first.event.strike||
        (x.event.observedAtMs===first.event.observedAtMs&&x.event.side!==first.event.side))tied.add(x.event.windowStartMs);
    }
  }
  let labels=0,modelCorrect=0,paired=0,pairedModel=0,pairedBaseline=0,modelOnly=0,baselineOnly=0,falseN=0,falseCount=0;
  const days=new Set(), regimes=new Map(), closed={TP1:0,TP2:0,TP3:0,failure:0,reversal:0,expired:0,unknown:0}, reasonCounts=Object.create(null);
  for(const [windowStart,{runId,event,events}] of windows){
    if(tied.has(windowStart)){ambiguousWindows++;continue;}
    const signal=usable(event,runId);
    if(!signal){if(event.evidence)malformedEvidence++;continue;}
    if(signal.integrityFlags.some(x=>!['quote_unavailable','quote_unusable_at_decision','quote_integrity_unverified'].includes(x))){
      integrityExcluded++;continue;
    }
    const labelKey=key(event.ticker,windowStart,event.strike),label=labelConflicts.has(labelKey)?null:labelMap.get(labelKey);
    const rs=regimes.get(signal.marketRegime??'unknown')??{eligible:0,labeled:0,paired:0,correct:0,baselineCorrect:0};
    regimes.set(signal.marketRegime??'unknown',rs);rs.eligible++;
    if(label){
      labels++;rs.labeled++;const rw=signal.side===label.outcome;modelCorrect+=Number(rw);
      const baseline=signal.spot>signal.strike?'UP':signal.spot!==null&&signal.spot<signal.strike?'DOWN':null;
      if(baseline){
        paired++;rs.paired++; const bw=baseline===label.outcome;
        pairedModel+=Number(rw);rs.correct+=Number(rw);pairedBaseline+=Number(bw);rs.baselineCorrect+=Number(bw);
        modelOnly+=Number(rw&&!bw);baselineOnly+=Number(!rw&&bw);
        days.add(new Date(windowStart).toISOString().slice(0,10));
      }
    }
    const terminal=[...events.values()].filter(e=>e.sequence>event.sequence&&e.mode==='model'&&e.setup===event.setup&&
      e.ticker===event.ticker&&e.strike===event.strike&&e.windowStartMs===windowStart&&e.side===event.side&&T.has(e.status))
      .sort((a,b)=>a.sequence-b.sequence)[0];
    let exit=null;
    if(terminal&&terminal.sequence-event.sequence<=4096){
      let contiguous=true;
      for(let sequence=event.sequence+1;sequence<=terminal.sequence;sequence++)
        if(!events.has(sequence)||ambiguous.has(JSON.stringify([runId,sequence]))){contiguous=false;break;}
      const detail=contiguous&&usable(terminal,runId);
      if(detail&&!detail.integrityFlags.some(x=>!['quote_unavailable','quote_unusable_at_decision','quote_integrity_unverified'].includes(x))&&
        detail.decidedAt>=signal.decidedAt&&(terminal.status==='EXPIRED'?detail.decidedAt>=signal.expiresAt:detail.decidedAt<signal.expiresAt)){
        const falseEntry=terminal.status==='EXIT_SETUP_FAILED'||terminal.status==='REVERSAL';
        falseN++;falseCount+=Number(falseEntry);
        if(terminal.status==='EXPIRED'){
          closed.expired++;
          if(label)exit={...label,falseEntry};
        }else{
          if(terminal.status==='EXIT_SETUP_FAILED')closed.failure++;
          else if(terminal.status==='REVERSAL')closed.reversal++;
          else if([1,2,3].includes(terminal.targetHit))closed['TP'+terminal.targetHit]++;
          exit={kind:'quote',at:detail.decidedAt,quote:detail.quote,falseEntry};
        }
      }else closed.unknown++;
    }else closed.unknown++;
    // Opt into an effective-dated fee assumption; the quote is never borrowed from another timestamp.
    const fee=typeof fees?.quote==='function'&&typeof fees.appliesTo==='function'&&fees.appliesTo({signal,exit})===true?fees.quote:null;
    const simulated=simulateRoundTrip({signal,exit,quantity,maxAgeMs,slippagePerContract,fee,feeSchedule:fee?fees.id:null});
    rows.push(simulated);
    if(!simulated.scored)reasonCounts[simulated.reason]=(reasonCounts[simulated.reason]??0)+1;
  }
  const eligible=rows.length,coverage=eligible?labels/eligible:null;
  return {source,strategyBuild,fromMs,toMs,coverage:{liveRunCount:runs.size,legacyTransitions,malformedEvidence,integrityExcluded,
    dupeRows,highWaterOverflow,repeatedWindows,ambiguousWindows,eligible,labeled:labels,labelCoverage:coverage},
    direction:{correct:modelCorrect,n:labels,accuracy:labels?modelCorrect/labels:null,
      paired:{n:paired,modelCorrect:pairedModel,baselineCorrect:pairedBaseline,modelOnly,baselineOnly,utcDays:days.size},
      minimumForReviewMet:paired>=100&&days.size>=5&&coverage>=.95,edgeVerified:false,
      byMarketRegime:Object.fromEntries(regimes)},
    outcomes:{...closed,falseEntryCount:falseCount,falseEntryN:falseN,falseEntryRate:falseN?falseCount/falseN:null},
    paper:{...summarize(rows,{source,strategyBuild}),unscoredByReason:reasonCounts}};
}
module.exports={evaluateJournal,estimatedStandardTakerFee,FEE_BUILD,FEE_SOURCE,SERIES_SOURCE};
