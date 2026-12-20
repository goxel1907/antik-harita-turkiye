'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const sp=require('../spartacus'),mm=require('../microstructure-state');
const now=1800000000123,tfs=['1m','3m','5m','15m','30m','1h','4h'];
function bundle(){
 const context={coreFrames:{},higherContext:{},timingFrames:{}};
 for(const tf of tfs){
  const end=now-124;
  const bucket=['1m','3m'].includes(tf)?'timingFrames':['5m','15m'].includes(tf)?'coreFrames':'higherContext';
  context[bucket][tf]={available:true,asOf:end,trend:'DOWN',closedCandle:{closeTime:end,close:0.000294},exchangeClose:.0002944};
 }
 return context;
}
const side='LONG',evidence={kartalGoz:{theses:{LONG:{oppose:['3m:HIGH_SWEEP_REJECT'],support:[]}}},executionContexts:[{side,localTest:{closedTest:'REJECTED',roomR:.05}}]};
const digest=c=>sp.reviewSeven(c,evidence,now);
test('341 exact price, seven cutoffs and opposite side warnings persist',()=>{
 const d=digest(bundle());a.deepEqual(Object.keys(d.frames),tfs);
 a.equal(d.frames['30m'].close,.0002944);a.equal(d.frames['15m'].status,'CURRENT');
 a.deepEqual(d.LONG.opposingTF,tfs);a.equal(d.LONG.rejection,true);
 a.deepEqual(d.LONG.against,['3m:HIGH_SWEEP_REJECT']);a.deepEqual(d.SHORT.opposingTF,[]);
});
test('341 never promotes stale, missing, future or synthetic upper closes',()=>{
 const c=bundle();delete c.higherContext['30m'];c.higherContext['4h'].synthetic=true;
 c.higherContext['1h'].asOf+=1;c.coreFrames['5m'].asOf-=300000;
 const d=digest(c);for(const tf of ['30m','4h','1h','5m']){a.notEqual(d.frames[tf].status,'CURRENT');a.equal(d.frames[tf].trend,null)}
});
test('341 compares only identical exchange cutoff and never rounded approximations',()=>{
 const c=bundle();c.coreFrames['15m'].exchangeClose=.000295;
 a.ok(digest(c).conflicts.includes('15m'));delete c.coreFrames['15m'].exchangeClose;
 a.deepEqual(digest(c).conflicts,[]);
});
function tape(flow,n=6,usd=900,response=flow,age=100){
 const w={flow,n,usd,response,depth:true,move:response,ofi:flow};
 return mm.brief({at:now,state:'OBSERVED',tradeAgeMs:age,trend:w,short:w,LONG:{phase:'WATCH'},SHORT:{phase:'WATCH'}});
}
const change=(p,q,s=side,t=now)=>sp.entryChange({side:s,entryContext:{at:now,reviewSeven:digest(bundle())},mmDecision:p},q,t);
for(const [s,d] of [['LONG',1],['SHORT',-1]]){
 test('341 '+s+' reversal needs observed pressure plus adverse price',()=>{
  const p=tape(d*.7);a.equal(change(p,tape(-d*.8),s),'FLOW_REVERSAL');
  for(const q of [tape(-d*.8,1),tape(-d*.8,9,5),tape(-d*.8,6,900,0),tape(-d*.8,6,900,-d,3100),tape(null),tape(d)])a.equal(change(p,q,s),null);
  a.equal(change(null,tape(-d),s),null);
 });
}
test('341/344 1m rollover keeps approval; 15m thesis rollover triggers NEW_CANDLE',()=>{
 a.equal(change(null,null,side,now+60000),null);
 a.equal(change(null,null,side,now+900000),'NEW_CANDLE');
 a.equal(change(null,null,side,now),null);
});
test('341 legacy archives distinguish missing from neutral and unconfirmed from confirmed',()=>{
 const row={side,mmDecision:{at:100,flow3s:.5},mmDispatch:{at:900,flow3s:-.8},entryContext:{at:100,...evidence}};
 const l=sp.entryShift(row);a.equal(l.elapsedMs,800);a.equal(l.opposite,true);a.equal(l.confirmed,false);a.equal(l.warnings,1);
 a.equal(sp.entryShift({...row,mmDecision:null}).opposite,null);
 a.equal(sp.entryShift({...row,mmDispatch:{at:99}}),null);
});
test('341 reference must end at the same minute as 15m, not latest 1m',()=>{
 const c=bundle(),t=now+60000,end=now-124;
 c.timingFrames['1m'].asOf=end+60000;c.timingFrames['1m'].closedCandle.closeTime=end+60000;
 const raw={requireShortFrames:true,candleSource:'BINANCE_USDM','1m':[{closeTime:end,close:.0002945},{closeTime:end+60000,close:.0002944}]};
 a.ok(sp.reviewSeven(c,evidence,t,raw).conflicts.includes('15m'));
 raw['1m'][0].close=.0002944;a.deepEqual(sp.reviewSeven(c,evidence,t,raw).conflicts,[]);
});
test('341 missing 30m restored only with observed continuous closed exchange candles',()=>{
 const end=now-124,c=bundle();delete c.higherContext['30m'];
 const raw={observations:{'30m':{requestAt:now-40,observedAt:now-10}},'30m':Array.from({length:72},(_,i)=>{
 const closeTime=end-(71-i)*1800000;return {closeTime,openTime:closeTime-1799999,open:2,high:3,low:1,close:2,volume:5}})};
 const run=()=>sp.recoverUpper(c,raw,now).higherContext['30m'];
 a.equal(run().asOf,end);a.equal(run().available,true);
 raw['30m'][13].closeTime--;a.equal(run().available,false);
 raw['30m'][13].closeTime++;raw.observations['30m'].requestAt=end;a.equal(run().available,false);
});
test('341 same-side verified outcomes remain financial observations, no exit claim',()=>{
 const r={side:'LONG',entryContext:{at:now,...evidence},mmDecision:{flow3s:.4},mmDispatch:{at:now+10,flow3s:-.5}};
 const s=sp.shiftSummary([{...r,netUsd:2},{...r,netUsd:-5},{...r,netUsd:-80,fillsVerified:false},{...r,netUsd:-1,mmDecision:null}]);
 a.equal(s.wins.samples,1);a.equal(s.losses.known,1);a.equal(s.losses.opposite,1);
 a.equal(s.losses.netUsd,-6);a.equal(s.losses.confirmed,0);
});
