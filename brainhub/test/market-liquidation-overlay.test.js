'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {BybitLiquidations,buildLiquidationOverlay}=require('../market-liquidation-overlay');
test('Bybit Buy means LONG liquidated and bankruptcy price is labelled, not future liquidation',()=>{
 const c=new BybitLiquidations({WebSocketImpl:null,now:()=>100000});c.ensureSymbol('INITUSDT');c.ingest({topic:'allLiquidation.INITUSDT',data:[{T:99000,s:'INITUSDT',S:'Buy',v:'100',p:'.12'}]});const s=c.snapshot('INITUSDT');assert.equal(s.zones[0].side,'LONG_LIQUIDATED');assert.equal(s.zones[0].priceBasis,'BANKRUPTCY_PRICE');assert.equal(s.zones[0].quote,12);assert.equal(s.kind,'OBSERVED');c.stop();
});
test('Bybit duplicate, future/invalid events and topic-symbol mismatches are rejected',()=>{
 const c=new BybitLiquidations({WebSocketImpl:null,now:()=>100000});c.ensureSymbol('INITUSDT');const e={topic:'allLiquidation.INITUSDT',data:[{T:99000,s:'INITUSDT',S:'Sell',v:'10',p:'.12'}]};c.ingest(e);c.ingest(e);c.ingest({...e,data:[{...e.data[0],s:'BTCUSDT'}]});c.ingest({...e,data:[{...e.data[0],T:999999}]});assert.equal(c.snapshot('INITUSDT').zones.length,1);c.stop();
});
test('observed sources remain distinct from model weights, with explicit scope and freshness',()=>{
 const o=buildLiquidationOverlay({symbol:'INITUSDT',referencePrice:.12,now:100000,binance:{connected:true,asOf:99000,zones:[{price:.118,lo:.117,hi:.119,quote:500,side:'LONG_LIQUIDATED',lastAt:99000}]},bybit:{connected:false,zones:[]},model:{available:true,asOf:99000,dataAt:99000,referencePrice:.12,density:{aboveNear:.3,belowNear:.7}}});
 assert.equal(o.observed.zones[0].kind,'OBSERVED');assert.equal(o.modeled.bands[0].kind,'ESTIMATED');assert.equal(o.modeled.bands[0].quote,undefined);assert.equal(o.executionAuthority,false);assert.equal(o.sources.length,2);assert.match(o.scope,/Binance.*Bybit/);assert.equal(o.sources[1].connected,false);
 const stale=buildLiquidationOverlay({symbol:'INITUSDT',referencePrice:.12,now:100000,model:{available:true,asOf:1,dataAt:1,density:{aboveNear:1}}});assert.equal(stale.modeled.available,false);
});
test('Bybit subscription cache rotates to new symbols instead of permanently filling',()=>{
 let now=100000;const c=new BybitLiquidations({WebSocketImpl:null,now:()=>++now});for(let i=0;i<33;i++)assert.equal(c.ensureSymbol('T'+i+'USDT'),true);assert.equal(c.symbols.size,32);assert.equal(c.symbols.has('T32USDT'),true);assert.equal(c.symbols.has('T0USDT'),false);c.stop();
});
test('far model tail mass is preserved but never painted into an invented 5–15 percent band',()=>{
 const o=buildLiquidationOverlay({symbol:'BTCUSDT',referencePrice:100,now:100000,model:{available:true,asOf:99900,dataAt:99900,density:{belowFar:1}}});assert.equal(o.modeled.bands.length,0);assert.equal(o.modeled.tails.below,1);assert.equal(o.modeled.tails.locationUnknown,true);
});
test('Bybit subscription ack, pong staleness, unsubscribe and reconnect keep honest connection state',()=>{
 let now=100000;class WS{constructor(){this.readyState=0;this.handlers={};this.sent=[];WS.last=this}addEventListener(n,f){this.handlers[n]=f}send(t){this.sent.push(JSON.parse(t))}fire(n,data){if(n==='open')this.readyState=1;this.handlers[n]?.(data)}close(){this.readyState=3;this.fire('close')}}
 const c=new BybitLiquidations({WebSocketImpl:WS,now:()=>now});c.ensureSymbol('BTCUSDT');const ws=WS.last;ws.fire('open');let sub=ws.sent[0];ws.fire('message',{data:JSON.stringify({op:'subscribe',req_id:sub.req_id,success:true})});assert.equal(c.snapshot('BTCUSDT').connected,true);now+=61000;assert.equal(c.snapshot('BTCUSDT').connected,false);ws.close();assert.equal(c.disconnects,1);assert.equal(c.snapshot('BTCUSDT').connected,false);c.stop();
});
test('compact JEV context preserves sampling, price basis and noncontinuous coverage limits',()=>{
 const {compactLiquidationContext}=require('../market-liquidation-overlay');const o=compactLiquidationContext(buildLiquidationOverlay({symbol:'INITUSDT',now:100000,referencePrice:.12}));assert.equal(o.sources[0].priceBasis,'PUBLISHED_ORDER_PRICE');assert.equal(o.sources[0].continuousCoverage,false);assert.match(o.observed.limitations,/submitted/);assert.match(o.observed.limitations,/dedup/);
});
