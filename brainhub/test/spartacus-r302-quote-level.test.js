'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const sp=require('../spartacus'),{createJevClient}=require('../jev-decision');
const root=()=>fs.mkdtempSync(path.join(os.tmpdir(),'r302-'));
function rig(opts={}){
  const t={now:Date.now()},l={sym:'JOEUSDT',id:'one',side:'LONG',entryPrice:100,curPx:100,curPct:0,slPct:.02,stopPx:98,initialStopPx:98,origQty:2,qty:2,status:'OPEN',mode:'TEST',openedAt:t.now-35000,setup:'JEV_COMMANDER_15M'};
  const bot=sp.createSpartacus({root:root(),clock:()=>t.now,autoTimers:false,...opts});
  bot._test.lots.set(l.id,l);
  return {bot,t,l};
}
test('R302 JOE: nearby resistance vs distant 15m pool, rejection evidence only',()=>{
 const v=sp.levelEvidence({side:'LONG',px:.02550,stopPx:.02497,nextLiqR:4.28},{above:{price:.02557}},{
   closed1m:{status:'CURRENT',candles:[{high:.02558,low:.02539,close:.02548}]},flow:{windowConflict:true},mmTrapRisk:{adverseSweep:true}});
 assert.equal(v.roomR,.1321);assert.equal(v.closedTest,'REJECTED');assert.equal(v.pool15mR,4.28);assert.equal(v.sweepAgainst,true);assert.equal(v.advisoryOnly,true);
});
test('R302 mirrored SHORT, no fake breakout from forming or stale candle',()=>{
 const p={side:'SHORT',px:100,stopPx:102},c={below:{price:99}},x={closed1m:{status:'CURRENT',candles:[{low:98,high:101,close:98.7}]}};
 assert.equal(sp.levelEvidence(p,c,x).closedTest,'CLOSED_BEYOND');
 x.closed1m.status='STALE';assert.equal(sp.levelEvidence(p,c,x).closedTest,'UNKNOWN');
 assert.equal(sp.levelEvidence(p,{},x).roomR,null);
 assert.equal(sp.levelEvidence({...p,px:98},c,x).roomR,-.25);
});
test('R302 dedicated fresh lookup bypasses bulk, coalesces and records first blind interval',async()=>{
 let calls=0;
 const {bot,t,l}=rig({fetchBook:async(sym,opts)=>{calls++;assert.equal(opts.fresh,true);return {symbol:sym,bid:99.5,ask:99.6,exchangeAt:t.now-1800,receivedAt:t.now}}});
 await Promise.all([bot._test.refreshQuote(l),bot._test.refreshQuote(l)]);
 assert.equal(calls,1);assert.equal(l.curPx,99.5);assert.equal(l.quoteEvidence.firstDelayMs,35000);
 assert.equal(l.quoteEvidence.samples,1);
});
test('R302 newest valid depth replaces stale ticker with no REST and uses ask for SHORT',async()=>{
 let calls=0;
 const {bot,t,l}=rig({fetchBook:async()=>{calls++},streamSnapshotOf:symbol=>({symbol,bid:99,ask:100,bookAsOf:t.now-4000,bookReceivedAt:t.now,depthAsOf:t.now-500,depthQuote:{at:t.now-500,receivedAt:t.now-30,bid:100.4,ask:100.5,source:'WS_DEPTH20'}})});
 l.side='SHORT';l.stopPx=102;
 await bot._test.refreshQuote(l);assert.equal(calls,0);assert.equal(l.curPx,100.5);assert.equal(l.quoteEvidence.last.source,'WS_DEPTH20');
});
test('R302 wrong symbol, stale, missing or future time and late response cannot update position',async()=>{
 let value;
 const {bot,t,l}=rig({fetchBook:async()=>value});
 for(const delta of [-3001,1,null,0]){
 value={symbol:delta===0?'OTHER':l.sym,bid:100,ask:101,exchangeAt:delta===null?null:t.now+delta,receivedAt:t.now};
 await bot._test.refreshQuote(l);t.now+=2000;
 }
 assert.ok(!l.quoteEvidence);assert.ok(l.quoteRejects.STALE);
 const late=bot._test.refreshQuote(l);bot._test.lots.clear();await late;assert.ok(!l.quoteEvidence);
});
test('R302 real JEV request: stale PnL unknown, fresh zero meaningful, two positions isolated',async()=>{
 let body;const home=root();fs.mkdirSync(path.join(home,'config'));fs.writeFileSync(path.join(home,'config/jev.json'),'{"enabled":true}');
 const client=createJevClient({root:home,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,o)=>{
 body=JSON.parse(o.body);return new Response(JSON.stringify({answers:{pos_1:{choice:'HOLD_UNCERTAIN'},pos_2:{choice:'HOLD_THESIS'}}}))}});
 const p={sym:'JOEUSDT',id:'j',side:'LONG',curPx:100,entry:100,pnlR:0,pnlPct:0,priceFresh:false};
 await client.sovereignSpartacusManage({openPositions:[p,{...p,sym:'ABCUSDT',id:'b',priceFresh:true,quoteEvidence:{last:{exchangeAt:Date.now(),receivedAt:Date.now()}}}]});
 assert.ok(body);const [a,b]=body.state.record.openPositions;
 assert.deepEqual([a.curPx,a.pnlR,a.pnlPct],[null,null,null]);assert.equal(b.pnlR,0);
 assert.match(body.questions.pos_1.instructions,/unknown/i);assert.doesNotMatch(body.questions.pos_1.instructions,/0R|nullR/);
 assert.match(body.questions.pos_2.instructions,/0R/);
});

test('R302 shared 1m candle: both sides evaluated without duplicating OHLCV',()=>{
 const p={side:'SHORT',px:100,stopPx:102},c={below:{price:99}},x={closed1m:{status:'CURRENT',lastClosedAt:1000,candlesSharedRef:'executionContexts[0]'}};
 const shared={lastClosedAt:1000,candles:[{low:98,high:101,close:99.7}]};
 assert.equal(sp.levelEvidence(p,c,x,shared).closedTest,'REJECTED');
 shared.lastClosedAt=999;assert.equal(sp.levelEvidence(p,c,x,shared).closedTest,'UNKNOWN');
});
test('R302 missing current price leaves history intact and no artificial MFE/MAE at first read',async()=>{
 const {bot,t,l}=rig();
 const fields=()=>bot._test.positionPriceFields(l,t.now);
 assert.equal(fields().pnlR,null);assert.equal(fields().maeR,null);
 bot.onPrice(l.sym,99.5,99.6,t.now,{symbol:l.sym,receivedAt:t.now,exchangeAt:t.now-500});
 assert.equal(fields().pnlR,-.25);
 t.now+=2501;assert.equal(fields().curPx,null);assert.equal(fields().pnlPct,null);assert.equal(fields().maeR,-.25);
 assert.equal(fields().quoteEvidence.last.bid,99.5);
});
test('R302 independent quote race: late REST must not rewind stream, duplicate count or trigger orders',async()=>{
 let finish;
 const {bot,t,l}=rig({fetchBook:()=>new Promise(r=>{finish=r})});
 const pending=bot._test.refreshQuote(l);await Promise.resolve();
 bot.onPrice(l.sym,100,100.01,t.now,{symbol:l.sym,receivedAt:t.now,exchangeAt:t.now-100});
 finish({symbol:l.sym,receivedAt:t.now,exchangeAt:t.now-300,bid:97,ask:97.1});
 await pending;
 assert.equal(l.quoteEvidence.samples,1);assert.equal(l.curPx,100);assert.equal(l.status,'OPEN');
});
test('R302 time bound subtracts only proven PC lead. Slow, expired or shifted clocks fall back to raw time',()=>{
 const sample={sent:10000,server:8500,received:10400,mono:300};
 assert.equal(sp.provenClockLead(sample,11000,900),1500);
 assert.equal(sp.provenClockLead(sample,11000,400),0);
 assert.equal(sp.provenClockLead(sample,100000,89900),0);
 assert.equal(sp.provenClockLead({...sample,received:10999},11000,301),0);
 assert.equal(sp.provenClockLead({...sample,server:12000},11000,900),0);
});
test('R302 raw exchange time remains unchanged, stale quote cannot pass even with measured clock lead',async()=>{
 let age=3100;
 const {bot,t,l}=rig({fetchServerTime:async()=>t.now-1400,fetchBook:async symbol=>({symbol,bid:99.9,ask:100,receivedAt:t.now,exchangeAt:t.now-age})});
 await bot._test.refreshQuote(l);
 assert.equal(l.quoteEvidence.last.exchangeAt,t.now-3100);
 assert.equal(bot._test.positionPriceFields(l,t.now).priceFresh,true);
 t.now+=2000;age=4600;
 await bot._test.refreshQuote(l);assert.equal(l.quoteEvidence.samples,1);
 assert.equal(bot._test.positionPriceFields(l,t.now).priceFresh,false);
});
