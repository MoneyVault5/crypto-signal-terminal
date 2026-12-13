// Public Coinbase closed bars only. This cannot reproduce live trade flow or paper fills.
const H=require('../btc-hourly');
const fs=require('node:fs');
const src=JSON.parse(fs.readFileSync(process.argv[2]));
const clean=(a)=>[...new Map(a.map(([t,l,h,o,c,v])=>[t,{t,l,h,o,c,v,final:true}])).values()].sort((a,b)=>a.t-b.t);
const history=Object.fromEntries([1,5,15,60].map(f=>[f,clean(src[f])]));
history[240]=H.aggregate(history[60],4);
const a=history[1], warm=a[0].t+22*60, dates=a.filter(c=>c.t>=warm);
const cutoff=dates[Math.floor(dates.length*.65)].t;
function run(config,part){
 const counts={signal:0,tp1BeforeStop:0,stopBeforeTp1:0,ambiguous:0,neither:0,incomplete:0};
 const seen=new Set();
 for(let i=0;i<a.length;i++){
  const bar=a[i], at=(bar.t+60)*1000+1001;
  if(bar.t<warm||(part==='fit')!==(bar.t<cutoff))continue;
  // Avoid a fit outcome that crosses into the holdout.
  if(part==='fit'&&H.bucket(at)+H.HOUR>=cutoff*1000)continue;
  const input=Object.fromEntries(H.F.map(f=>[f,history[f].filter(c=>(c.t+f*60)*1000<=at-1000).slice(-23)]));
  const d=H.evaluate({now:at,spot:bar.c,fresh:true,history:input,flow:null},{...config,candleOnly:true}).entry;
  if(!d||seen.has(d.key))continue;seen.add(d.key);counts.signal++;
  let outcome='incomplete';
  const horizon=d.end/1000-120;
  for(let j=i+1,t=bar.t+60;t<horizon&&j<a.length;t+=60,j++){
   const next=a[j];if(next.t!==t)break;
   const stop=d.sign===1?next.l<=d.invalid:next.h>=d.invalid;
   const tp=d.sign===1?next.h>=d.targets[0]:next.l<=d.targets[0];
   if(stop||tp){outcome=stop&&tp?'ambiguous':stop?'stopBeforeTp1':'tp1BeforeStop';break;}
   if(t+60>=horizon)outcome='neither';
  }
  counts[outcome]++;
 }
 return counts;
}
const grid=[[.05,1],[.08,1.15],[.12,1.3]];
console.log(JSON.stringify({first:new Date(dates[0].t*1000).toISOString(),last:new Date(a.at(-1).t*1000).toISOString(),cutoff:new Date(cutoff*1000).toISOString(),
 arbitraryConfigurations:grid.map(([buffer,relVol])=>({buffer,relVol,fit:run({buffer,relVol},'fit'),holdout:run({buffer,relVol},'holdout')}))},null,2));
