(function(root){
  'use strict';
  const str=(v,n=100)=>typeof v==='string'&&v.trim()&&v.length<=n?v:null;
  const n=(v,min=-Infinity,max=Infinity)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
  const time=v=>Number.isSafeInteger(v)&&v>=1e12&&v<=4102444800000?v:null;
  const dir=v=>v==='UP'||v==='DOWN'?v:null;
  const usd=v=>Number(v.toFixed(8)); // Keep binary floating-point noise from creating a phantom win or loss.
  const source=v=>v==='live'||v==='synthetic'?v:null;
  const states=new Set(['WAIT','ENTER_AT','ENTER_NOW','HOLD','EXIT_TP_NOW','EXIT_SETUP_FAILED','REVERSAL','EXPIRED','STALE','NO_ENTRY','MARK_TAKEN','MARK_CLEARED']);
  const cleanArray=(values,min=0)=>Array.isArray(values)?values.slice(0,3).map(x=>n(x,min)):[]; // Preserve TP slots.
  const quoteSides=(raw)=>Object.fromEntries(['UP','DOWN'].map(side=>[side,Object.fromEntries(['bid','ask'].map(kind=>{
    const x=raw?.[side]?.[kind];
    return [kind,x&&n(x.price,0,1)!==null&&n(x.quantity,Number.MIN_VALUE)!==null?{price:x.price,quantity:x.quantity}:null];
  }))]));
  function cleanQuote(q){
    const ticker=str(q?.ticker),receivedAt=time(q?.receivedAt),exchangeAt=time(q?.exchangeAt),bookReceiptAt=time(q?.bookReceiptAt);
    return ticker&&receivedAt&&(q.exchangeAt==null||exchangeAt!==null)&&(q.bookReceiptAt==null||bookReceiptAt!==null)?
      {ticker,receivedAt,bookReceiptAt,exchangeAt,sides:quoteSides(q.sides),integrity:q.integrity==='valid'?'valid':'unverified'}:null;
  }
  function age(q,at){
    if(!q||q.receivedAt>at||(q.bookReceiptAt!==null&&q.bookReceiptAt>q.receivedAt)||
      (q.exchangeAt!==null&&q.exchangeAt>(q.bookReceiptAt??q.receivedAt)))return null;
    return at-(q.bookReceiptAt??q.exchangeAt??q.receivedAt);
  }
  function cleanFrame(f){
    return {trend:str(f?.trend,40),state:str(f?.state,50),support:cleanArray(f?.support),resistance:cleanArray(f?.resistance),
      rvol:n(f?.rvol,0),closed:Array.isArray(f?.closed)?f.closed.slice(-3).map(c=>({
        at:time(c?.at),open:n(c?.open,0),high:n(c?.high,0),low:n(c?.low,0),close:n(c?.close,0),volume:n(c?.volume,0)
      })):[]};
  }
  function captureDecision(d){
    const decidedAt=time(d?.decidedAt),sourceType=source(d?.source),strategyBuild=str(d?.strategyBuild),decisionId=str(d?.decisionId,160);
    if(!decidedAt||!sourceType||!strategyBuild||!decisionId||!states.has(d?.status))return null;
    const ticker=str(d.ticker),q=cleanQuote(d.quote),quoteAgeMs=age(q,decidedAt);
    const validQuote=!!ticker&&ticker===q?.ticker&&quoteAgeMs!==null;
    const integrityFlags=(Array.isArray(d.integrityFlags)?d.integrityFlags.slice(0,12).map(s=>str(s,60)).filter(Boolean):[]);
    if(!validQuote)integrityFlags.push(q?'quote_unusable_at_decision':'quote_unavailable');
    if(validQuote&&q.integrity!=='valid')integrityFlags.push('quote_integrity_unverified');
    return {version:1,source:sourceType,strategyBuild,decisionId,setupId:str(d.setupId,160),decidedAt,status:d.status,side:dir(d.side),
      marketRegime:str(d.marketRegime,50),ticker,strike:n(d.strike,Number.MIN_VALUE),expiresAt:time(d.expiresAt),
      spot:n(d.spot,Number.MIN_VALUE),entry:n(d.entry,Number.MIN_VALUE),observedEntrySpot:n(d.observedEntrySpot,Number.MIN_VALUE),
      targets:cleanArray(d.targets),invalidation:n(d.invalidation,Number.MIN_VALUE),
      frames:Object.fromEntries([1,5,15].map(k=>[k,cleanFrame(d.frames?.[k])])),
      flow:{buy:n(d.flow?.buy,0),sell:n(d.flow?.sell,0),netShare:n(d.flow?.netShare,-1,1),cvd:n(d.flow?.cvd),coverageSeconds:n(d.flow?.coverageSeconds,0)},
      quote:validQuote?q:null,quoteAgeMs:validQuote?quoteAgeMs:null,feeSchedule:str(d.feeSchedule,80),estimatedCosts:n(d.estimatedCosts,0),
      settlementLabel:dir(d.settlementLabel),integrityFlags:[...new Set(integrityFlags)]};
  }
  function simulateRoundTrip({signal:s,entryQuote=null,exit=null,quantity=1,maxAgeMs=2000,fee,feeSchedule,slippagePerContract=0}={}){
    const base={source:source(s?.source),strategyBuild:str(s?.strategyBuild),decisionId:str(s?.decisionId,160),ticker:str(s?.ticker),
      marketRegime:str(s?.marketRegime,50)||'unknown',side:dir(s?.side),startedAt:time(s?.decidedAt),expiresAt:time(s?.expiresAt)};
    const skip=reason=>({...base,scored:false,reason});
    if(!base.source||!base.strategyBuild||!base.decisionId||!base.ticker||!base.side||!base.startedAt||!base.expiresAt||
      base.startedAt>=base.expiresAt||!n(s?.strike,Number.MIN_VALUE)||(base.source==='live'&&s?.status!=='ENTER_NOW'))return skip('invalid_signal');
    if(s.integrityFlags?.some(flag=>!['quote_unavailable','quote_unusable_at_decision','quote_integrity_unverified'].includes(flag)))return skip('signal_integrity_unverified');
    if(!Number.isSafeInteger(quantity)||quantity<1||n(maxAgeMs,0)===null||n(slippagePerContract,0,1)===null||typeof fee!=='function'||!str(feeSchedule,80))return skip('cost_or_size_unknown');
    function fill(raw,at,kind){
      const q=cleanQuote(raw),a=age(q,at);
      if(!q||q.integrity!=='valid'||q.ticker!==base.ticker||a===null||a>maxAgeMs)return null;
      const book=q.sides[base.side],point=book[kind],adjusted=point?.price+(kind==='ask'?slippagePerContract:-slippagePerContract);
      if(!point||point.quantity<quantity||n(adjusted,0,1)===null||(book.bid&&book.ask&&book.bid.price>=book.ask.price))return null;
      return {price:adjusted,quotePrice:point.price,quoteAgeMs:a,receivedAt:q.receivedAt,availableQuantity:point.quantity};
    }
    const opened=fill(entryQuote??s.quote,base.startedAt,'ask');
    if(!opened)return skip('entry_quote_unusable');
    let closed,endedAt,kind;
    if(exit?.kind==='settlement'){
      if(base.ticker!==exit.ticker||s.strike!==exit.strike||!dir(exit.outcome)||exit.official!==true||
        !(endedAt=time(exit.publishedAt))||endedAt<base.expiresAt)return skip('official_settlement_unavailable');
      closed={price:exit.outcome===base.side?1:0};kind='settlement';
    }else if(exit?.kind==='quote'){
      if(!(endedAt=time(exit.at))||endedAt<base.startedAt||endedAt>=base.expiresAt)return skip('invalid_exit_time');
      closed=fill(exit.quote,endedAt,'bid');kind='sale';
      if(!closed)return skip('exit_quote_unusable');
    }else return skip('exit_unobserved');
    function charge(action,price){
      try{return n(fee({action,quantity,price,ticker:base.ticker}),0);}catch{return null;}
    }
    const entryFee=charge('buy',opened.price),exitFee=charge(kind,closed.price);
    if(entryFee===null||exitFee===null)return skip('fee_unknown');
    return {...base,scored:true,kind,endedAt,quantity,entry:opened,exit:closed,feeSchedule,
      fees:usd(entryFee+exitFee),net:usd((closed.price-opened.price)*quantity-entryFee-exitFee),
      falseEntry:typeof exit.falseEntry==='boolean'?exit.falseEntry:null};
  }
  function summarize(rows,{source:which,strategyBuild}={}){
    if(!source(which)||!str(strategyBuild))throw new TypeError('Choose one source and strategy build');
    const seen=new Set(),all=[];
    for(const r of rows??[]){
      if(r?.source!==which||r.strategyBuild!==strategyBuild||!str(r.decisionId,160)||seen.has(r.decisionId))continue;
      seen.add(r.decisionId);all.push(r);
    }
    function stats(sample){
      const scored=sample.filter(r=>r.scored===true&&n(r.net)!==null&&time(r.endedAt)).sort((a,b)=>a.endedAt-b.endedAt||a.decisionId.localeCompare(b.decisionId));
      let net=0,peak=0,maxDrawdown=0,wins=0,losses=0,falseN=0,falseCount=0;
      for(const r of scored){
        net=usd(net+r.net);peak=Math.max(peak,net);maxDrawdown=Math.max(maxDrawdown,usd(peak-net));
        wins+=Number(r.net>0);losses+=Number(r.net<0);
        if(typeof r.falseEntry==='boolean'){falseN++;falseCount+=Number(r.falseEntry);}
      }
      return {attempts:sample.length,n:scored.length,unscored:sample.length-scored.length,wins,losses,breakeven:scored.length-wins-losses,
        winRate:scored.length?wins/scored.length:null,net:scored.length?net:null,expectancy:scored.length?net/scored.length:null,
        realizedMaxDrawdown:scored.length?maxDrawdown:null,falseEntryCount:falseCount,falseEntryN:falseN,falseEntryRate:falseN?falseCount/falseN:null};
    }
    const regimes=[...new Set(all.map(r=>str(r.marketRegime,50)||'unknown'))];
    return {source:which,strategyBuild,...stats(all),byMarketRegime:Object.fromEntries(regimes.map(name=>[name,stats(all.filter(r=>(str(r.marketRegime,50)||'unknown')===name))]))};
  }
  const api=Object.freeze({captureDecision,simulateRoundTrip,summarize});
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BtcPaperValidation=api;
})(globalThis);
