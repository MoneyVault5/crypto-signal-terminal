import test from 'node:test';
import assert from 'node:assert/strict';
import {TradeCapture,normalizeTrade,recoverTrades,normalizeMarket,selectMarket,normalizeQuote,normalizeSettlement,iso} from './market-stream.mjs';
const start=Date.parse('2026-12-10T02:00:00Z');
const make=(id,ms,side='sell',price='100.00',size='0.50000000')=>({trade_id:id,time:iso(ms),side,price,size});
const feed=(c,id,exchange,observed=exchange,side='sell',price='100.00',size='0.50000000',via='ws')=>
  c.trade(normalizeTrade(make(id,exchange,side,price,size),observed,via));
const hb=(c,id,at,receipt=at)=>c.heartbeat({last_trade_id:id,time:iso(at)},receipt);
const fixture={ticker:'KXBTC15M-26DEC092115-15',market_type:'binary',open_time:iso(start),close_time:iso(start+900_000),
    expected_expiration_time:iso(start+1_200_000),floor_strike:49000.12,strike_type:'greater_or_equal',status:'active'};

test('preserves provider timestamps and exact quantities; flips maker to aggressor and rejects malformed values',()=>{
  const t=normalizeTrade(make(50,start,'buy','100.121','0.00000001'),start+13);
  assert.equal(t.aggressor,'sell');assert.equal(t.qty,'0.00000001'); assert.equal(t.price,'100.121');
  assert.equal(t.exchangeAt,iso(start)); assert.equal(t.receiptAt,iso(start+13));
  for(const x of [{trade_id:0},{time:iso(start+5000)},{price:'NaN'},{size:'0.001000001'},{side:'none'}])
    assert.equal(normalizeTrade({...make(50,start),...x},start),null);
});
test('unresolved gap blocks pressure; out-of-order repair restores continuity and retains first receipt',()=>{
  const events=[], c=new TradeCapture(e=>events.push(e));
  c.open(start); hb(c,100,start); feed(c,101,start+59_500); feed(c,103,start+59_800);
  hb(c,103,start+60_100);
  assert.deepEqual(c.repairBounds(),{from:102,to:103});
  assert.equal(c.state(start+60_100).flow.usable,false);
  assert.ok(c.health(start+60_100).reasons.includes('unresolved_trade_ids'));
  feed(c,102,start+59_700,start+61_000,'buy','99','0.75');
  assert.equal(c.repairBounds(),null);assert.equal(c.late,1);
  assert.equal(c.state(start+61_000).flow.netRatio,1/7);
  feed(c,102,start+59_700,start+61_300,'buy','99','0.75');
  assert.equal(c.duplicates,1);
  const found=events.filter(x=>x.t==='trade'&&x.id===102);
  assert.equal(found.length,1);assert.equal(found[0].receiptAt,iso(start+61_000));
});
test('disconnect is unverified until a fresh heartbeat and missing IDs recovered; repaired events do not leak earlier',()=>{
  const c=new TradeCapture();
  c.open(start); hb(c,8,start);
  feed(c,9,start+59_000);hb(c,9,start+60_000);
  assert.equal(c.state(start+60_000).flow.usable,true);
  c.close(start+60_100,'test disconnect');
  assert.equal(c.state(start+60_100).flow.usable,false);
  c.open(start+61_000);feed(c,11,start+60_900,start+61_020);hb(c,11,start+61_100);
  assert.equal(c.state(start+61_100).flow.usable,false);
  feed(c,10,start+60_550,start+61_250,'buy','99','0.25','rest');
  assert.equal(c.recovered,1);assert.equal(c.state(start+61_250).flow.usable,true);
  assert.equal(c.state(start+65_000).flow.usable,false);
  assert.ok(c.health(start+65_000).reasons.includes('heartbeat_stale'));
});
test('computed closed 1m, 5m and 15m OHLCV is exact and signs CVD; heartbeat watermark gates completed candles',()=>{
  const c=new TradeCapture();c.open(start-1000);hb(c,100,start-1000);
  let id=100;
  for(let i=0;i<15;i++){
    const base=start+i*60_000;
    feed(c,++id,base+100,base+100,'sell',String(100+i),'0.10');
    feed(c,++id,base+15_000,base+15_000,'buy',String(98+i),'0.20');
    feed(c,++id,base+40_000,base+40_000,'sell',String(104+i),'0.30');
    feed(c,++id,base+59_900,base+59_900,'sell',String(102+i),'0.40');
    hb(c,id,base+59_950);
  }
  assert.ok(c.state(start+900_000).bars.every(b=>!b.complete));
  hb(c,id,start+900_000);
  const s=c.state(start+900_100);
  assert.deepEqual(s.bars.map(b=>[b.complete,b.o,b.h,b.l,b.c,b.v,b.buy,b.sell,b.trades]),[
    [true,'114','118','112','116','1.00000000','0.80000000','0.20000000',4],
    [true,'110','118','108','116','5.00000000','4.00000000','1.00000000',20],
    [true,'100','118','98','116','15.00000000','12.00000000','3.00000000',60]
  ]);
  assert.equal(s.cumulativeDelta.btc,'8.90000000');
  assert.equal(s.flow.buy,'0.70000000'); assert.equal(s.flow.sell,'0.20000000');
});
test('conflicting payload fails closed and reset never claims previously missing intervals',()=>{
  const events=[],c=new TradeCapture(e=>events.push(e));c.open(start);hb(c,100,start);
  feed(c,101,start+100);feed(c,101,start+100,start+101,'buy');hb(c,101,start+1000);
  assert.match(c.health(start+1000).reasons.join(),/conflicting/);
  c.reset(start+1100,'test');hb(c,110,start+1200);
  assert.equal(c.state(start+1200).flow.usable,false);
  assert.ok(events.find(e=>e.t==='integrity_reset'));
});
test('recovery pages backward with exact bounds, deduplicates REST entries and uses receipt time',async()=>{
  const calls=[]; const tape=[];
  const fetcher=async (u)=>{
    calls.push(u); const data=calls.length===1?[12,11,10]:[9,8,7];
    return new Response(JSON.stringify(data.map(id=>make(id,start))),{headers:{'cb-after':String(data.at(-1))}});
  };
  const r=await recoverTrades({from:8,to:12},t=>tape.push(t),{fetcher});
  assert.deepEqual(r,{fetched:5,remaining:0});assert.equal(calls.length,2);
  assert.ok(calls[1].endsWith('&after=10'));assert.ok(tape.every(t=>t.via==='rest'&&t.receiptAt!==t.exchangeAt));
  const partial=await recoverTrades({from:8,to:12},()=>{}, {maxPages:1,fetcher:async()=>new Response(JSON.stringify([make(12,start)]))});
  assert.deepEqual(partial,{fetched:1,remaining:4});
});
test('contract clock uses close, not possible settlement time; rejects wrong and ambiguous windows',()=>{
  const m=normalizeMarket(fixture);
  assert.equal(m.closeAt,iso(start+900_000));assert.equal(m.expectedSettlementAt,iso(start+1_200_000));
  assert.equal(m.strike,'49000.12');assert.equal(selectMarket([fixture],start+10).ticker,m.ticker);
  assert.equal(selectMarket([fixture],start+900_000),null);
  assert.equal(selectMarket([fixture,{...fixture,ticker:fixture.ticker+'A'}],start+100),null);
  assert.equal(selectMarket([{...fixture,is_provisional:true}],start+100),null);
  assert.equal(normalizeMarket({...fixture,floor_strike:null}).strike,null);
});
test('quote prices are complementary with observed sizes and strict rollover; unavailable/locked/crossed stay non-executable',()=>{
  const m=normalizeMarket(fixture), book={orderbook_fp:{yes_dollars:[['0.5900','99'],['0.6000','5']],no_dollars:[['0.3700','20']]}};
  const q=normalizeQuote(book,m,start,start+30);
  assert.deepEqual([q.quality,q.yesBid,q.yesAsk,q.yesBidSize,q.yesAskSize,q.noAsk,q.noAskSize],
                  ['usable_depth','0.6000','0.6300','5','20','0.4000','5']);
  assert.equal(normalizeQuote(book,m,start+899_999,start+900_000).quality,'no_current_verified_contract');
  assert.equal(normalizeQuote({},m,start,start+10).quality,'book_unavailable');
  book.orderbook_fp.no_dollars=[['0.4000','2']];
  assert.equal(normalizeQuote(book,m,start,start+30).quality,'locked');
  book.orderbook_fp.no_dollars=[['0.4100','2']];
  assert.equal(normalizeQuote(book,m,start,start+30).quality,'crossed');
});
test('settlement is exact official result only, and cannot leak before receipt',()=>{
  const m=normalizeMarket(fixture),after=start+920_000,final={...fixture,status:'finalized',result:'no',settlement_ts:iso(start+912_000)};
  const s=normalizeSettlement(final,m,after);
  assert.equal(s.officialResult,'no');assert.equal(s.receiptAt,iso(after));
  assert.equal(normalizeSettlement({...final,status:'determined'},m,after),null);
  assert.equal(normalizeSettlement({...final,floor_strike:49100},m,after),null);
  assert.equal(normalizeSettlement(final,m,start+906_000),null);
});


test('equivalent REST and stream timestamps tolerate only observed one-microsecond representation differences within one UTC minute',()=>{
  const events=[],c=new TradeCapture(e=>events.push(e));c.open(start);hb(c,100,start);
  const raw=make(101,start+59000,'sell','100.1');
  const ws={...raw,time:'2026-12-10T02:00:59.000001Z'};
  const rest={...raw,price:'100.10000000',time:'2026-12-10T02:00:59.000002Z'};
  c.trade(normalizeTrade(ws,start+59100));
  c.trade(normalizeTrade(rest,start+59200,'rest'));hb(c,101,start+59900);
  assert.equal(c.health(start+59900).status,'verified');
  assert.equal(events.find(e=>e.t==='provider_timestamp_representation').deltaNs,1000);
  c.trade(normalizeTrade({...rest,time:'2026-12-10T02:00:59.000010Z'},start+59950,'rest'));
  assert.equal(c.health(start+59950).status,'unverified');
});
