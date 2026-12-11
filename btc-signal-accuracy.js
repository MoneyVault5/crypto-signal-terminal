/* The report consumes exact as-observed, terminal BTC spot records, never trades. */
(function(root,factory){
 const api=factory(root);
 if(typeof module==='object'&&module.exports)module.exports=api;else root.BTCSignalAccuracy=api;
})(globalThis,function(root){
'use strict';
const WINDOW=900000, EARLY=180000, EXPIRY_MAX_AGE=10000;
const LABELS={trend15:'15m trend',structure5:'5m structure',close1:'1m entry close',level:'Support / resistance',flow60:'60s executed pressure',
 cvd4:'Earlier 4m CVD',break5:'5m structural break',relativeVolume:'1m relative volume',momentum1:'1m directional momentum',
 executionPattern:'Retest sequence',rewardRisk:'Spot reward / risk'};
const FINAL=new Set(['TP3','INVALIDATED','EXPIRED','CENSORED']);
const GRADES=['A+','A','A−','B','C','D'];
const good=n=>Number.isFinite(n), pos=n=>good(n)&&n>0, at=n=>Number.isSafeInteger(n)&&n>=1e12&&n<=4102444800000;
const bounded=(v,max=160)=>typeof v==='string'&&v.length>0&&v.length<=max?v:null;
const direction=s=>s==='UP'||s==='LONG'?'LONG':s==='DOWN'||s==='SHORT'?'SHORT':null;
const rate=(k,n)=>({k,n,value:n?k/n:null});
const mean=a=>({n:a.length,value:a.length?a.reduce((s,x)=>s+x,0)/a.length:null});
const gradeOf=x=>x===11?'A+':x>=9?'A':x>=7?'A−':x>=5?'B':x>=3?'C':'D';
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const key=(...x)=>JSON.stringify(x);
const provenance=(r,source)=>r&&r.practice!==true&&r.synthetic!==true&&r.demo!==true&&(r.source??r.mode??source)==='live';
function normalize(r,source){
 if(!provenance(r,source)||r.type!=='FINAL')return null;
 const s=direction(r.side),id=bounded(r.setupId,200),strategy=bounded(r.strategyBuild),scoreBuild=bounded(r.scoringVersion??r.scoringBuild);
 if(!s||!id||!strategy||!scoreBuild||!FINAL.has(r.outcome)||!pos(r.entry)||!pos(r.invalidation)||!Array.isArray(r.targets)||
  !r.targets.length||r.targets.length>3||!r.targets.every(pos)||![r.openedAt,r.windowEnd,r.finalAt].every(at)||
  r.openedAt>=r.windowEnd||r.finalAt<r.openedAt||r.windowEnd-r.openedAt>WINDOW||
  !['complete','censored'].includes(r.integrity)||(r.outcome==='CENSORED')!==(r.integrity==='censored'))return null;
 const sign=s==='LONG'?1:-1;
 if((r.entry-r.invalidation)*sign<=0||r.targets.some((v,i)=>(v-(i?r.targets[i-1]:r.entry))*sign<=0))return null;
 if(r.outcome==='EXPIRED'&&r.finalAt<r.windowEnd)return null;
 const score=r.score?.score??(typeof r.score==='number'?r.score:null);
 const validScore=Number.isInteger(score)&&score>=0&&score<=11, observedGrade=bounded(r.score?.grade,3)?.replace('A-','A−');
 const conditionsRaw=Array.isArray(r.score?.conditions)?r.score.conditions:(Array.isArray(r.conditions)?r.conditions:[]);
 const cleanStatus=v=>typeof v==='string'&&['confirmed','unconfirmed','contradictory','unavailable'].includes(v.toLowerCase())?v.toLowerCase():'unavailable';
 const conditions=Object.fromEntries(conditionsRaw.slice(0,11).map((x,i)=>{
  const id=bounded(x?.id??x?.key??x?.name,60)??String(i+1);
  return [id,{label:bounded(x?.label??x?.name,75)??(Object.hasOwn(LABELS,id)?LABELS[id]:'Condition '+id),status:cleanStatus(x?.status??x?.state)}];
 }));
 const hitTimes={};
 for(const hit of Array.isArray(r.hits)?r.hits:[]){
  if(!Number.isInteger(hit?.target)||hit.target<1||hit.target>r.targets.length||!at(hit.at)||hit.at<r.openedAt||hit.at>Math.min(r.finalAt,r.windowEnd))return null;
  const know=hit.knownAt??hit.at;
  if(!at(know)||know<hit.at||know>Math.min(r.finalAt,r.windowEnd))return null;
  if(hit.target>1&&(!hitTimes[hit.target-1]||hitTimes[hit.target-1].at>hit.at)||hitTimes[hit.target])return null;
  hitTimes[hit.target]={at:hit.at,knownAt:know};
 }
 if(r.outcome==='TP3'&&(!hitTimes[r.targets.length]||hitTimes[r.targets.length].knownAt>r.finalAt))return null;
 const invalidAt=r.invalidationKnownAt??r.invalidationAt??null;
 if(r.outcome==='INVALIDATED'&&(!at(invalidAt)||invalidAt<r.openedAt||invalidAt>Math.min(r.finalAt,r.windowEnd)))return null;
 if(invalidAt!==null&&(!at(invalidAt)||invalidAt>Math.min(r.finalAt,r.windowEnd)||invalidAt<r.openedAt))return null;
 const follow=r.followThroughIntegrity==='complete'&&r.finalAt>=r.windowEnd,
  expiry=follow&&pos(r.expirySpot)&&at(r.expirySpotAt)&&r.expirySpotAt<=r.windowEnd&&r.expirySpotAt>=r.windowEnd-EXPIRY_MAX_AGE?r.expirySpot:null;
 const failedFirst=r.outcome==='INVALIDATED'&&(!hitTimes[1]||hitTimes[1].knownAt>=invalidAt);
 const afterFailureAt=failedFirst&&at(r.afterFailureTargetAt)&&r.afterFailureTargetAt>invalidAt&&r.afterFailureTargetAt<=r.windowEnd?r.afterFailureTargetAt:null;
 return {id,strategy,scoreBuild,s,stream:bounded(r.streamId,200),refs:{frozen:direction(r.references?.frozen),momentum:direction(r.references?.momentum??r.referenceDirection)},
  openedAt:r.openedAt,windowEnd:r.windowEnd,finalAt:r.finalAt,outcome:r.outcome,
  integrity:r.integrity,entry:r.entry,invalidation:r.invalidation,targets:[...r.targets],score:validScore?score:null,
  grade:validScore?(GRADES.includes(observedGrade)?observedGrade:gradeOf(score)):null,conditions,regime:bounded(r.marketRegime,65)??'Unclassified',
  hitTimes,invalidAt,expiry,failedFirst,follow,afterFailureAt,
  mfe:good(r.mfe)&&r.mfe>=0?r.mfe:null,mae:good(r.mae)&&r.mae>=0?r.mae:null};
}
function measurements(rows){
 const full=rows.filter(r=>r.integrity==='complete'), expired=rows.filter(r=>r.expiry!==null);
 const signs=expired.filter(r=>r.expiry!==r.entry), hits=[1,2,3].map(i=>{
  const n=full.filter(r=>r.targets.length>=i);
  const achieved=n.filter(r=>r.hitTimes[i]&&(!r.invalidAt||r.hitTimes[i].knownAt<r.invalidAt));
  return {rate:rate(achieved.length,n.length),meanSeconds:mean(achieved.map(r=>(r.hitTimes[i].knownAt-r.openedAt)/1000))};
 });
 const paired=name=>{
  const rows=signs.filter(r=>r.refs[name]);
  const correct=(r,s)=>(r.expiry>r.entry)===(s==='LONG');
  return {model:rate(rows.filter(r=>correct(r,r.s)).length,rows.length),reference:rate(rows.filter(r=>correct(r,r.refs[name])).length,rows.length)};
 };
 const early=full.filter(r=>r.hitTimes[1]||r.failedFirst||r.finalAt>=r.openedAt+EARLY);
 const failing=full.filter(r=>r.failedFirst);
 const observedAfterFailure=failing.filter(r=>r.follow);
 return {setups:rows.length,complete:full.length,censored:rows.length-full.length,tiesAtExpiry:expired.length-signs.length,
  directional:rate(signs.filter(r=>(r.expiry>r.entry)===(r.s==='LONG')).length,signs.length),
  alwaysLong:rate(signs.filter(r=>r.expiry>r.entry).length,signs.length),
  paired:{frozen:paired('frozen'),momentum:paired('momentum')},
  alwaysShort:rate(signs.filter(r=>r.expiry<r.entry).length,signs.length),
  hits,failure:rate(failing.length,full.length),
  earlyFailure:rate(early.filter(r=>r.failedFirst&&r.invalidAt-r.openedAt<=EARLY).length,early.length),
  postFailureTarget:rate(observedAfterFailure.filter(r=>r.afterFailureAt!==null).length,observedAfterFailure.length),
  mfe:mean(full.filter(r=>r.mfe!==null).map(r=>r.mfe)),
  mae:mean(full.filter(r=>r.mae!==null).map(r=>r.mae)),
  failureSeconds:mean(failing.map(r=>(r.invalidAt-r.openedAt)/1000))};
}
const groups=(rows,grouping,preset=[])=>{
 const by=new Map(preset.map(label=>[label,[]]));
 for(const r of rows){const names=grouping(r);for(const label of Array.isArray(names)?names:[names])if(label!==null){if(!by.has(label))by.set(label,[]);by.get(label).push(r);}}
 return [...by].map(([label,members])=>({label,...measurements(members)}));
};
function summarize(records=[],{source,strategyBuild,scoringBuild,fromMs,toMs}={}){
 if(!Array.isArray(records))throw new TypeError('Records must be an array');
 const candidates=new Map(),cohorts=new Map(),bad=new Set();
 let duplicates=0,rejected=0,nonterminal=0,pending=0;
 const candidate=(id,cohort)=>{if(!candidates.has(id))candidates.set(id,{cohort,opens:[],finals:[]});return candidates.get(id);};
 for(const raw of records){
  if(raw?.type==='OPEN'&&provenance(raw,source)){
   nonterminal++;
   const setup=bounded(raw.setupId,200),strategy=bounded(raw.strategyBuild),score=bounded(raw.scoringVersion??raw.scoringBuild);
   if(!setup||!strategy||!score||!at(raw.openedAt))continue;
   if((at(fromMs)&&raw.openedAt<fromMs)||(at(toMs)&&raw.openedAt>=toMs))continue;
   const cohort=key(strategy,score);
   candidate(key(cohort,setup),cohort).opens.push({at:raw.openedAt,stream:bounded(raw.streamId,200)});
   continue;
  }
  if(raw?.type!=='FINAL'){nonterminal++;continue;}
  const row=normalize(raw,source);
  if(!row){rejected++;continue;}
  if((at(fromMs)&&row.openedAt<fromMs)||(at(toMs)&&row.openedAt>=toMs))continue;
  const cohort=key(row.strategy,row.scoreBuild);
  candidate(key(cohort,row.id),cohort).finals.push(row);
 }
 for(const [id,{cohort,opens,finals}] of candidates){
  const firstAt=opens.length?Math.min(...opens.map(x=>x.at)):null;
  const streams=new Set(opens.filter(x=>x.at===firstAt).map(x=>x.stream));
  if(streams.size>1){bad.add(id);continue;}
  const matching=opens.length?finals.filter(r=>r.stream===streams.values().next().value&&r.openedAt===firstAt):finals;
  if(!matching.length){pending++;continue;}
  const distinct=new Set(matching.map(row=>JSON.stringify(stable(row))));
  duplicates+=matching.length-distinct.size;
  if(distinct.size>1){bad.add(id);continue;}
  if(!cohorts.has(cohort))cohorts.set(cohort,[]);
  cohorts.get(cohort).push(matching[0]);
 }
 const versions=[...cohorts].map(([v,r])=>{const [strategyBuild,scoringBuild]=JSON.parse(v);return {strategyBuild,scoringBuild,setups:r.length,latest:Math.max(...r.map(x=>x.openedAt))};}).sort((a,b)=>b.latest-a.latest);
 const chosen=versions.find(v=>(!strategyBuild||v.strategyBuild===strategyBuild)&&(!scoringBuild||v.scoringBuild===scoringBuild))??{strategyBuild:strategyBuild??null,scoringBuild:scoringBuild??null};
 const rows=cohorts.get(key(chosen.strategyBuild,chosen.scoringBuild))??[];
 const conditionLabels=new Map(rows.flatMap(r=>Object.entries(r.conditions)));
 const confirmed=r=>Object.entries(r.conditions).filter(([,x])=>x.status==='confirmed').map(([id,x])=>[id,x.label]);
 const combination=r=>{
  const found=confirmed(r).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}));
  return found.length?found.map(([,label])=>label).join(' + '):(Object.keys(r.conditions).length?'None confirmed':'Not recorded');
 };
 const timeBand=r=>{const seconds=(r.windowEnd-r.openedAt)/1000;return seconds<300?'Under 5 min':seconds<600?'5 to <10 min':'10 to 15 min';};
 return {...chosen,...measurements(rows),versions,rejected,duplicates,conflicting:bad.size,nonterminal,pending,
  breakdowns:{direction:groups(rows,r=>r.s,['LONG','SHORT']),
   grade:groups(rows,r=>r.grade??'Not recorded',GRADES),score:groups(rows,r=>r.score===null?'Not recorded':r.score+'/11',Array.from({length:12},(_,i)=>(11-i)+'/11')),
   condition:groups(rows,r=>[...conditionLabels.keys()].map(id=>(conditionLabels.get(id)?.label??id)+' · '+(r.conditions[id]?.status??'unavailable'))),
   combination:groups(rows,combination).sort((a,b)=>b.setups-a.setups||a.label.localeCompare(b.label)),
   regime:groups(rows,r=>r.regime),timeRemaining:groups(rows,timeBand,['Under 5 min','5 to <10 min','10 to 15 min'])}};
}
const css=`
.btc-accuracy{color:#e4edf6;line-height:1.42}.btc-accuracy *{box-sizing:border-box}.btc-accuracy .ar-kicker{color:#9ddcff;letter-spacing:.07em;font-size:.75rem}.btc-accuracy h2{margin:.2rem 0 .4rem}.btc-accuracy h3{margin:.8rem 0 .4rem}.btc-accuracy .ar-muted{color:#adbed2;font-size:.86rem}.btc-accuracy .ar-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:.4rem;margin:.7rem 0}.btc-accuracy .ar-tile{display:grid;gap:.25rem;padding:.5rem .65rem;border:1px solid #384d63;background:#121d29;border-radius:7px}.btc-accuracy .ar-tile small{color:#adbed2}.btc-accuracy .ar-number{font-size:1rem;color:#e5f3ff}.btc-accuracy details{margin:.35rem 0;border:1px solid #35485e;border-radius:7px;background:#121b28;padding:.35rem .6rem}.btc-accuracy summary{cursor:pointer;color:#d0e5f8;padding:.22rem 0}.btc-accuracy .ar-scroll{max-width:100%;overflow:auto}.btc-accuracy table{width:100%;border-collapse:collapse;font-size:.8rem;text-align:left}.btc-accuracy th,.btc-accuracy td{padding:.36rem .4rem;border-bottom:1px solid #314155}.btc-accuracy td{white-space:nowrap}.btc-accuracy tbody th{font-weight:550;min-width:105px;max-width:340px}.btc-accuracy thead th{color:#b5cce1}.btc-accuracy .ar-terms{font-size:.85rem;line-height:1.45;padding-inline-start:1.4rem}.btc-accuracy .ar-terms li{margin:.35rem 0}.btc-accuracy .ar-version{margin:.45rem 0}.btc-accuracy select{padding:.3rem .5rem;color:#e4edf6;background:#1a293a;border:1px solid #4f6b86;border-radius:5px}.btc-accuracy .ar-empty{padding:.45rem .65rem;border-left:3px solid #7090ad;background:#161f2a}`;
const percent=x=>x.n?(x.value*100).toFixed(1)+'% ('+x.k+'/'+x.n+')':'— (n=0)';
const avg=(x,symbol='')=>x.n?symbol+x.value.toFixed(1)+' (n='+x.n+')':'— (n=0)';
function render(container,opts={}){
 if(!container?.ownerDocument)throw new TypeError('Report container required');
 const d=container.ownerDocument, mk=(tag,s,cl)=>{
  const el=d.createElement(tag);if(s!==null&&s!==undefined)el.textContent=s;if(cl)el.className=cl;return el;
 };
 const rec=opts.records??[];
 const data=summarize(rec,opts);
 const renderOpts={...opts,strategyBuild:data.strategyBuild,scoringBuild:data.scoringBuild};
 const shell=mk('div',null,'btc-accuracy'), style=mk('style',css);
 shell.append(style,mk('div','EXPERIMENTAL • BTC SPOT ONLY','ar-kicker'),mk('h2','Signal accuracy report'));
 shell.append(mk('p',opts.collectionNote??'This report includes observed terminal signals only. It does not read Kalshi quotes, calculate trading P&L, or include practice scenarios.','ar-muted'));
 if(data.versions.length>1){
  const label=mk('label','Cohort: ','ar-version'), select=mk('select');
  for(const v of data.versions){
   const o=mk('option',v.strategyBuild+' / '+v.scoringBuild+' ('+v.setups+')');o.value=key(v.strategyBuild,v.scoringBuild);
   if(v.strategyBuild===data.strategyBuild&&v.scoringBuild===data.scoringBuild)o.selected=true;select.append(o);
  }
  select.addEventListener('change',()=>{const [strategyBuild,scoringBuild]=JSON.parse(select.value);render(container,{...renderOpts,strategyBuild,scoringBuild});});
  label.append(select);shell.append(label);
 }
 shell.append(mk('p','Strategy: '+(data.strategyBuild??'—')+' · Scoring: '+(data.scoringBuild??'—'),'ar-muted'));
 shell.append(mk('p',data.setups+' finalized setups · '+data.complete+' complete paths · '+data.censored+' censored · '+data.conflicting+' conflicting setups excluded · '+data.pending+' open setups without a matching final','ar-muted'));
 if(!data.complete)shell.append(mk('p','No completed, eligible live paths to score yet. A dash means no measurable sample, not 0%.','ar-empty'));
 const summary=mk('div',null,'ar-summary');
 for(const [label,value] of [
  ['Directional accuracy',percent(data.directional)],['TP1 before invalidation',percent(data.hits[0].rate)],
  ['TP2 before invalidation',percent(data.hits[1].rate)],['TP3 before invalidation',percent(data.hits[2].rate)],
  ['Failed before TP1',percent(data.failure)],['Failed within 3 minutes',percent(data.earlyFailure)],
  ['TP1 after failure (proxy)',percent(data.postFailureTarget)],['Average favorable move',avg(data.mfe,'$')],
  ['Average adverse move',avg(data.mae,'$')],['Average seconds to TP1',avg(data.hits[0].meanSeconds)],
  ['Average seconds to TP2',avg(data.hits[1].meanSeconds)],['Average seconds to TP3',avg(data.hits[2].meanSeconds)],
  ['Average seconds to failure',avg(data.failureSeconds)]
 ]){
  const tile=mk('div',null,'ar-tile');tile.append(mk('small',label),mk('strong',value,'ar-number'));summary.append(tile);
 }
 shell.append(summary,mk('p','Same expiry observations: always LONG '+percent(data.alwaysLong)+' · always SHORT '+percent(data.alwaysShort)+'. Exact ties excluded: '+data.tiesAtExpiry+'. These are comparisons, not a verified edge.','ar-muted'));
 shell.append(mk('p','Matched at the same expiry: graded '+percent(data.paired.frozen.model)+' vs frozen engine '+percent(data.paired.frozen.reference)+'; graded '+percent(data.paired.momentum.model)+' vs prior 1m momentum '+percent(data.paired.momentum.reference)+'. A reference that did not give a direction is excluded from its own pair.','ar-muted'));
 const names={direction:'Direction',grade:'Confluence grade',score:'Exact confluence score',condition:'Individual conditions and states',combination:'Exact combination of confirmed conditions',regime:'Market conditions',timeRemaining:'Time remaining at entry'};
 for(const [id,group] of Object.entries(data.breakdowns)){
  const sec=mk('details');sec.open=id==='direction'||id==='grade';sec.append(mk('summary',names[id]));
  if(!group.length){sec.append(mk('p','No observed groups yet.','ar-muted'));shell.append(sec);continue;}
  const scroll=mk('div',null,'ar-scroll'), table=mk('table'), head=mk('thead'), hr=mk('tr');
  for(const t of ['Group','Setups','Censored','Direction','TP1','TP2','TP3','Failure','Early failure','TP1 after failure','Avg. MFE','Avg. MAE','Avg. TP1 sec']){
   const h=mk('th',t);h.scope='col';hr.append(h);
  }
  head.append(hr);table.append(head);const b=mk('tbody');
  for(const row of group){
   const line=mk('tr'), label=mk('th',row.label);label.scope='row';line.append(label);
   for(const v of [row.setups,row.censored,percent(row.directional),...row.hits.map(x=>percent(x.rate)),percent(row.failure),percent(row.earlyFailure),percent(row.postFailureTarget),avg(row.mfe,'$'),avg(row.mae,'$'),avg(row.hits[0].meanSeconds)]) line.append(mk('td',v));
   b.append(line);
  }
  table.append(b);scroll.append(table);sec.append(scroll);shell.append(sec);
 }
 const method=mk('details'), list=mk('ul',null,'ar-terms');
 method.append(mk('summary','How outcomes and denominators are counted'));
 for(const s of [
  'This experimental layer uses the existing eligible spot signal, not a grade-based entry filter. Available frozen-engine and prior 1m momentum calls are compared only on the identical later BTC observations. Comparisons across grades are descriptive and not proof of a better strategy.',
  'Directional accuracy compares the call to BTC spot at the original window end versus the observed entry spot. It requires complete follow-through and a final pre-expiry spot no more than 10 seconds old, even if targets or invalidation occurred earlier; ties are excluded.',
  'A TP hit counts only before confirmed invalidation on a complete observed path and only if that target existed at entry. Failure counts an invalidation confirmed before TP1, including an equal-time ordering tie where TP1 was not known first.',
  'Early failure is a proxy for premature entry: failure before TP1 within 180 seconds. It requires observation through TP1, failure, or 180 seconds. It is not proof a later entry was preferable.',
  'A strictly later TP1 touch after failure is a proxy for a premature exit, calculated only among failures before TP1 with complete follow-through to expiry. It does not imply the setup, risk limit, or exit decision was wrong.',
  'Excursions are mean observed dollar moves from entry through the primary outcome, excluding censored paths. Time-to-target and time-to-failure use when the event became known, not assumed fills or a backdated candle time.',
  'Unfinished setups, feed gaps, integrity failures, and unavailable expiry coverage are never treated as observed losses or wins. One setup is counted at most once per strategy/scoring build. Cohorts are never pooled.',
  'Rates report numerator and denominator. Average values carry their own independent sample sizes. Grading is technical evidence, not win probability. Kalshi P&L belongs in a separate report.'
 ])list.append(mk('li',s));
 method.append(list);shell.append(method);container.replaceChildren(shell);return data;
}
const STORE='btc-accuracy-once-v1:';
const TOKEN=/^[a-f0-9]{32}$/;
function open(records,opts={}){
 if(!root.crypto||!root.sessionStorage||!root.location)throw new Error('This report requires session storage');
 const token=[...root.crypto.getRandomValues(new Uint8Array(16))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const source=opts.source??'live';
 // Transfer normalized live candidates only. No identity or authentication data.
 const rows=(Array.isArray(records)?records:[]).filter(r=>r?.type==='OPEN'&&provenance(r,source)||normalize(r,source))
  .map(({type,setupId,side,score,strategyBuild,scoringVersion,scoringBuild,openedAt,windowEnd,finalAt,outcome,integrity,hits,entry,invalidation,targets,
    references,streamId,source,mode,invalidationAt,invalidationKnownAt,expirySpot,expirySpotAt,followThroughIntegrity,afterFailureTargetAt,marketRegime,mfe,mae})=>
    ({type,setupId,side,score,strategyBuild,scoringVersion,scoringBuild,openedAt,windowEnd,finalAt,outcome,integrity,hits,entry,invalidation,targets,
      references,streamId,source,mode,invalidationAt,invalidationKnownAt,expirySpot,expirySpotAt,followThroughIntegrity,afterFailureTargetAt,marketRegime,mfe,mae}));
 const {strategyBuild,scoringBuild,collectionNote,fromMs,toMs}=opts;
 root.sessionStorage.setItem(STORE+token,JSON.stringify({expires:Date.now()+120000,records:rows,opts:{source,strategyBuild,scoringBuild,collectionNote,fromMs,toMs}}));
 root.location.assign('./btc-signal-accuracy.html#'+token);
}
function takeSession(token){
 if(!TOKEN.test(token))return null;
 let value;
 try{const storage=root.sessionStorage;const raw=storage.getItem(STORE+token);storage.removeItem(STORE+token);value=JSON.parse(raw??'null');}catch{return null;}
 return value&&Array.isArray(value.records)&&value.expires>=Date.now()?value:null;
}
return Object.freeze({summarize,render,open,takeSession});
});
