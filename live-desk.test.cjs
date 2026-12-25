const {test}=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const c=vm.createContext({document:{addEventListener(){},hidden:false},window:{addEventListener(){}},page:5,Date,console,setTimeout,clearTimeout,setInterval,clearInterval});
vm.runInContext(fs.readFileSync('live-desk.js','utf8'),c);
const run=s=>vm.runInContext(s,c);c.N=Date.UTC(2026,11,25,7,2);
test('no orders, no paper execution, no positions',()=>{assert.equal(run('polyReadOnly'),true);run('togglePaper();paperProcess({eligible:true})');assert.equal(run('autoPaper'),false);assert.equal(run('paper.open'),null)});
test('both windows start unavailable and chart is blank',()=>{assert.equal(run('freshQuote(5,N)'),null);assert.equal(run('freshQuote(15,N)'),null);assert.match(run('chart(N)'),/Waiting for verified/)});
test('frame isolation and stale quote rejection',()=>{run('for(const f of [5,15]){pstate.frames[f]={market:{event:slugFor(f,N),end:N+60000},marketAt:N,quote:{ts:N},quoteAt:N,error:""}}');assert.ok(run('freshQuote(5,N)'));assert.ok(run('freshQuote(15,N)'));run('pstate.frames[5].error="blocked"');assert.equal(run('freshQuote(5,N)'),null);assert.ok(run('freshQuote(15,N)'));assert.equal(run('freshQuote(15,N+21000)'),null)});
