'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { commanderTradeFlow } = require('../market');
const { commanderChartNow } = require('../spartacus');

test('warming Binance stream recovers contradictory 30s and 120s taker windows from a fresh public sample', async () => {
  const at = 1796322523683;
  const previousFetch = global.fetch;
  let urls = [];
  global.fetch = async url => {
    urls.push(new URL(url));
    return new Response(JSON.stringify([
      {p:'1',q:'600',T:at-80000,m:true},
      {p:'1',q:'150',T:at-22000,m:false},
      {p:'1',q:'30',T:at-1000,m:true}
    ]));
  };
  try {
    const result = await commanderTradeFlow('NIGHTUSDT', at, {snapshot:()=>({available:false})});
    assert.equal(urls.length,1);
    assert.equal(urls[0].pathname,'/fapi/v1/aggTrades');
    assert.equal(Number(urls[0].searchParams.get('endTime')),at);
    assert.equal(result.asOf,at);
    assert.equal(result.source,'BINANCE_REST_AGGTRADES');
    assert.equal(result.windows['30s'].buyQuote,150);
    assert.equal(result.windows['30s'].sellQuote,30);
    assert.equal(result.windows['30s'].deltaQuote,120);
    assert.equal(result.windows['120s'].deltaQuote,-480);
  } finally {
    global.fetch = previousFetch;
  }
});

test('Commander displays the contradictory timeframes and nearest current quote levels',()=>{
  const context={coreFrames:{'15m':{trend:'UP',asOf:1796322599999,closedCandle:{close:19.03}},
    '5m':{trend:'UP',asOf:1796322599999,patterns:[{side:'LONG',status:'CONFIRMED',at:1796322599999,type:'SUPPORT_RECLAIM'}]}},
    higherContext:{'1h':{trend:'UP'},'4h':{trend:'UP'}},
    levelMap:{above:[{p:19.04,k:'15m:LIQ_SHORTS'}],below:[{p:18.89,k:'5m:RANGE_H'}]}};
  const levels=commanderChartNow(context,{bid:18.93,ask:18.94},{frames:{}});
  assert.deepEqual(levels.trendAgainst.SHORT,['5m','15m','1h','4h']);
  assert.deepEqual(levels.closed5mPatterns.LONG,['SUPPORT_RECLAIM']);
  assert.equal(levels.below.price,18.89);
  assert.equal(levels.above.price,19.04);
});

test('freshly reconnected stream must rebuild a complete trade window', async () => {
  const at=1796322523683;
  const previousFetch=global.fetch;
  let calls=0;
  global.fetch=async()=>{
    calls++;
    return new Response(JSON.stringify(Array.from({length:1000},()=>({}))));
  };
  const roll={buyQuote:100,sellQuote:10,deltaQuote:90,buyRatio:100/110,trades:5};
  const data={cvdAsOf:at-500,cvdCoverageMs:120000,orderFlow:{windows:{'30s':roll,'120s':roll}}};
  try {
    const complete=await commanderTradeFlow('NIGHTUSDT',at,{snapshot:()=>({...data,aggTradeStreamSince:at-130000})});
    assert.equal(complete.source,'BINANCE_WS_AGGTRADES');
    assert.equal(calls,0);
    const limited=await commanderTradeFlow('NIGHTUSDT',at,{snapshot:()=>({...data,aggTradeStreamSince:at-1000})});
    assert.equal(calls,2);
    assert.equal(limited.available,false);
    assert.equal(limited.reason,'REST_WINDOW_TRUNCATED');
  } finally {global.fetch=previousFetch;}
});

test('a capped 120s public response preserves a separately measured complete 30s', async()=>{
  const at=1796322523683;
  const previousFetch=global.fetch;
  global.fetch=async input=>{
    const start=Number(new URL(input).searchParams.get('startTime'));
    return new Response(JSON.stringify(start===at-120000?Array.from({length:1000},()=>({})):
      [{p:'2',q:'5',m:false,T:at-1500}]));
  };
  try {
    const result=await commanderTradeFlow('NIGHTUSDT',at,{snapshot:()=>null});
    assert.equal(result.available,true);
    assert.equal(result.windows['120s'],null);
    assert.equal(result.windows['30s'].buyQuote,10);
    assert.equal(result.reason,'REST_120S_TRUNCATED');
  } finally {global.fetch=previousFetch;}
});
