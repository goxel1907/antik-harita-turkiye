'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createKartalGoz}=require('../kartal-goz');
const input=(now,buy=.7,move=12)=>({symbol:'XUSDT',now,rank:1,tier:'TOP6',stream:{available:true,asOf:now,bookAsOf:now,cvdAsOf:now,spreadBps:2,orderFlow:{windows:{'30s':{buyRatio:buy,priceMoveBps:move,trades:100,coverageMs:30000},'120s':{buyRatio:buy,priceMoveBps:move,trades:400,coverageMs:120000}}}},frames:{}});
test('high rank/150 percent gain cannot veto LONG; symmetric price response reaches both theses',()=>{const f=createKartalGoz(),x=f({...input(1000000),changePct:150}),y=createKartalGoz()(input(1000000,.3,-12));assert.ok(x.theses.LONG.support.includes('30s:BUY_PRICE_PROGRESS'));assert.ok(y.theses.SHORT.support.includes('30s:SELL_PRICE_PROGRESS'));assert.equal(x.canExecute,false);assert.equal(x.canVeto,false);assert.equal(x.action,undefined);});
test('stale future partial missing and invalid flow never become directional evidence',()=>{for(const mutate of [s=>s.asOf-=6000,s=>s.asOf+=1,s=>s.orderFlow.windows['30s'].coverageMs=100,s=>s.orderFlow.windows['30s'].buyRatio=null,s=>s.orderFlow.windows['30s'].buyRatio=1.2]){const i=input(1000000);mutate(i.stream);const x=createKartalGoz()(i);assert.equal(x.windows['30s'].valid,false);assert.ok(!x.theses.LONG.support.some(s=>s.startsWith('30s:')));}});
test('absorption is hypothesis, not automatic reversal; changing flow creates ordered evidence',()=>{const f=createKartalGoz();const a=f(input(1000000,.3,0));assert.equal(a.windows['30s'].state,'SELL_PRESSURE_WITHOUT_PROGRESS');assert.ok(!a.theses.LONG.support.includes('30s:SELL_PRESSURE_WITHOUT_PROGRESS'));const b=f(input(1001000,.7,12));assert.equal(b.sequence.transition,'SELL_RESISTED_THEN_BUY_PROGRESS');assert.equal(b.participantIntent,'UNKNOWN');assert.equal(b.probability,undefined);});
test('symbols isolated, duplicate observations do not build sequence and gaps reset',()=>{const f=createKartalGoz();f(input(1000000));assert.equal(f(input(1000000)).sequence.samples.length,1);assert.equal(f({...input(1001000),symbol:'YUSDT'}).sequence.samples.length,1);assert.equal(f(input(1200001)).sequence.samples.length,1);});
test('closed structure ignores forming candles and future observations',()=>{const i=input(1000000);i.frames={'1m':[{openTime:0,closeTime:899999,open:100,high:102,low:99,close:101},{openTime:900000,closeTime:959999,open:101,high:103,low:100,close:102.5},{openTime:960000,closeTime:1019999,open:102,high:105,low:80,close:81}],observations:{'1m':{observedAt:1000000}}};const x=createKartalGoz()(i);assert.equal(x.structure['1m'].lastClosedAt,959999);assert.equal(x.structure['1m'].state,'BREAK_UP');});


test('trade clock and quote clock are independent; wrong symbol cannot supply flow',()=>{
 for(const mutate of [s=>s.cvdAsOf-=6000,s=>s.bookAsOf-=6000,s=>s.symbol='OTHERUSDT',s=>s.cvdAsOf=null]){
  const i=input(1000000);mutate(i.stream);const x=createKartalGoz()(i);assert.equal(x.windows['30s'].valid,false);
 }
});
test('fresh displayed liquidity remains separate from execution and stale local L2 is unknown',()=>{
 const i=input(1000000);i.stream.localL2={available:true,sequenceHealthy:true,ageMs:0,liquidityPull:{side:'ASK'},replenishment:{side:'BID'}};
 const x=createKartalGoz()(i);assert.equal(x.displayedLiquidity.pulls,'ASK');assert.equal(x.participantIntent,'UNKNOWN');
 assert.ok(!JSON.stringify(x.theses).includes('ASK'));
 i.stream.localL2.ageMs=6000;assert.equal(createKartalGoz()(i).displayedLiquidity.pulls,null);
});
test('conflicting windows and outside-bar sweeps preserve both sides and do not choose a trade',()=>{
 const i=input(1000000);Object.assign(i.stream.orderFlow.windows['120s'],{buyRatio:.3,priceMoveBps:-12});
 const x=createKartalGoz()(i);assert.ok(x.theses.LONG.support.length);assert.ok(x.theses.LONG.oppose.length);
 assert.ok(x.theses.SHORT.support.length);assert.equal(x.canSize,false);
});
test('real StreamingMarket trade and book timestamps feed the agent without guessed freshness',()=>{
 const {StreamingMarket}=require('../market');let now=880000;const stream=new StreamingMarket({WebSocketImpl:null,now:()=>now});stream.ensureSymbol('XUSDT');
 for(let i=0;i<=120;i++){now=880000+i*1000;stream.ingest({e:'aggTrade',s:'XUSDT',E:now,T:now,p:String(100+i*.01),q:'10',m:false});}
 stream.ingest({e:'bookTicker',s:'XUSDT',E:now,b:'101.19',a:'101.21',B:'100',A:'100'});
 const snap=stream.snapshot('XUSDT');assert.equal(snap.bookAsOf,now);assert.equal(snap.cvdAsOf,now);
 const x=createKartalGoz()({symbol:'XUSDT',now,stream:snap});assert.equal(x.windows['30s'].valid,true);assert.ok(x.theses.LONG.support.includes('30s:BUY_PRICE_PROGRESS'));stream.shutdown();
});

test('future chart observation and missing prior closed bar do not assert a break',()=>{
 const i=input(1000000);i.frames={'1m':[{openTime:900000,closeTime:959999,open:101,high:103,low:100,close:102.5}],observations:{'1m':{observedAt:1000001}}};
 assert.equal(createKartalGoz()(i).structure['1m'].valid,false);
});
test('history stays bounded and one symbol cannot inherit another pressure sequence',()=>{
 const f=createKartalGoz();f(input(1000000,.3,0));for(let n=0;n<70;n++)f({...input(1000001),symbol:'S'+n+'USDT'});
 assert.equal(f(input(1000002)).sequence.samples.length,1);
});
