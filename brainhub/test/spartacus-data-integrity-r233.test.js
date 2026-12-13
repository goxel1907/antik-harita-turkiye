'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {expectedFrameClose}=require('../spartacus');
test('frame cache refreshes at 5m boundary even when 15m remains current',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const code=source.slice(source.indexOf('async function spartacusFetchFrames('),source.indexOf("const {buildMarketMakerEvidence}"));
 const now=1796369105853;let calls=[];
 const old={'5m':[{closeTime:1796368799999}],'15m':[{closeTime:1796368499999}],'1h':[],'4h':[]};
 const scope={Date:{now:()=>now},spFrameCache:new Map([['OUSDT',{at:now-20000,frames:old}]]),spHtfCache:new Map([['OUSDT',{at:now,...Object.fromEntries(['30m','1h','4h'].map(tf=>[tf,[{closeTime:expectedFrameClose(tf,now)}]])),observations:{}}]]),expectedFrameClose,
  fetch:async url=>{calls.push(url);return {ok:true,json:async()=>[]}},AbortSignal,parseSpartacusFrame:()=>({candles:[{closeTime:1796369099999}],observation:{observedAt:now}})};
 vm.runInNewContext(code+';this.run=spartacusFetchFrames;',scope);await scope.run('OUSDT');
 assert.equal(calls.length,4,'1m, 3m, 5m and 15m refreshed rather than returning old 5m');
});
test('derivative projection uses one timestamped canonical packet and rejects expired data as fresh',()=>{
 const {commanderDerivatives}=require('../spartacus');
 const now=1796370822659;
 const old={available:true,asOf:now-90000,oi:{current:94332736},funding:{ratePct:-.1311,markPrice:.03636045}};
 const core={derivatives:{available:true,asOf:now-20000,source:'BINANCE',fundingRate:-.00101138,openInterest:{current:96792357,time:now-21000},oiDelta5mPct:.3963,funding:{markPrice:.03146,indexPrice:.0315,time:now-20000}}};
 const out=commanderDerivatives(core,old,now);assert.equal(out.oi.current,96792357);assert.equal(out.funding.markPrice,.03146);assert.equal(out.asOf,now-20000);assert.ok(Math.abs(out.funding.ratePct+.101138)<1e-9);
 const expired=commanderDerivatives({derivatives:{...core.derivatives,asOf:now-90000}},old,now);assert.equal(expired.available,false);assert.equal(expired.reason,'DERIVATIVES_STALE');
});
const os=require('node:os');const {createSpartacus,writeConfig}=require('../spartacus');
function positionFixture(algo,fullPage=false,incompleteQty=false){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-exit-integrity-'));writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});let now=1796372150000,fail=false,flat=true;
 const sp=createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>({apiKey:'FAKE',apiSecret:'FAKE'}),transport:{async _fetchJson(_m,ep){
  if(ep.endsWith('positionRisk')){if(fail)throw Object.assign(new Error('BINANCE_HTTP_400'),{status:400,body:{code:-1021,msg:'timestamp'}});return flat?[]:[{symbol:'SOLUSDT',positionAmt:'1'}]}
  if(ep.endsWith('userTrades'))return Array.from({length:fullPage?100:1},(_,i)=>({time:now-1000-i,side:'SELL',qty:fullPage||incompleteQty?'.01':'1',price:'101',realizedPnl:'.01',commission:'.001',orderId:12}));
  if(ep.endsWith('algoOrder')){if(algo instanceof Error)throw algo;return algo;}return [];
 },async cancelAlgoOrder(){return {ok:true}}}});
 sp._test.lots.set('sp-test',{id:'sp-test',sym:'SOLUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',mode:'TEST',status:'OPEN',openedAt:now-60000,entryPrice:100,curPx:101,curPct:.01,bestPct:0,worstPct:0,slPct:.02,qty:1,origQty:1,marginQuote:10,leverage:10,stopPx:98,initialStopPx:98,stopAlgoId:1,stopMoves:0,stopPhase:'KORUMA',tickSize:.01,lotStep:.1});
 return {sp,setRiskError(x){fail=x;flat=false;now+=16000}};
}
test('external flatten is STOP only when the stored algo matches an actual exit fill',async()=>{
 for(const [algo,expected] of [[{algoId:1,algoStatus:'NEW'},'EXTERNAL_UNKNOWN'],[{algoId:1,algoStatus:'FINISHED',actualOrderId:99},'EXTERNAL_UNKNOWN'],[new Error('unavailable'),'EXTERNAL_UNKNOWN'],[{algoId:1,algoStatus:'FINISHED',actualOrderId:12},'STOP']]){
  const {sp}=positionFixture(algo);await sp.manageTick();assert.equal(sp.status().recentTrades[0].why,expected);
 }
});
test('position-risk errors expose exchange code and clear active error after successful check',async()=>{
 const f=positionFixture({});f.setRiskError(true);await f.sp.manageTick();assert.equal(f.sp.status().telemetry.positionRisk.lastExchangeCode,-1021);assert.match(f.sp.status().lastError,/spPosRisk/);
 f.setRiskError(false);await f.sp.manageTick();assert.equal(f.sp.status().telemetry.positionRisk.consecutiveErrors,0);assert.equal(f.sp.status().lastError,null);
});

test('canonical derivative pair keeps measurement buckets and shares availability after delayed preparation',()=>{
 const {commanderDerivativePair}=require('../spartacus');const now=1796370822659;
 const context={derivatives:{available:true,asOf:now-59000,source:'BINANCE',fundingRate:-.001,openInterest:{current:1},bucketAgeMin:12,bucketTimes:{taker:now-1020000}}};
 const pair=commanderDerivativePair(context,{available:true,asOf:now-1000,oi:{current:2},funding:{ratePct:-.1}},now);
 assert.equal(pair.evidence.bucketAgeMin,12);assert.equal(pair.core.bucketTimes.taker,now-1020000);assert.equal(pair.core.openInterest.current,pair.evidence.oi.current);
 const delayed=commanderDerivativePair(context,{available:true,asOf:now-1000,oi:{current:2},funding:{ratePct:-.1}},now+2000);
 assert.equal(delayed.core.openInterest.current,2);assert.equal(delayed.evidence.oi.current,2);
 const expired=commanderDerivativePair(context,{available:true,asOf:now-90000},now+2000);assert.equal(expired.core.available,false);assert.equal(expired.evidence.available,false);
});
test('partial take-profit and stop update archive requested quantity separately from actual order acknowledgement',async()=>{
 const f=positionFixture({});const l=f.sp._test.lots.get('sp-test');l.minQty=.1;l.lotStep=.1;l.curPx=102;l.curPct=.02;l.bestPct=.02;l.slPct=.01;
 // Override only the isolated fake transport before creating this case through a dedicated fixture below.
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-partial-proof-'));writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});
 const sp=createSpartacus({root,dataDir:path.join(root,'data'),autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>({apiKey:'FAKE',apiSecret:'FAKE'}),transport:{
  async _fetchJson(){return {orderId:77,executedQty:'.4',avgPrice:'102',status:'FILLED'}},
  async placeRunnerStop(){return {ok:true,algoId:88}},async cancelAlgoOrder(){return {ok:true}}
 }});sp._test.lots.set(l.id,{...l});const out=await sp.applyJevManage(l.id,'PARTIAL_TP');
 assert.equal(out.order.orderId,77);assert.equal(out.requestedQty,.4);assert.equal(out.executedQty,.4);assert.equal(out.stopUpdate.algoId,88);assert.equal(out.stopUpdate.previousAlgoId,1);
});

test('full trade-history page cannot prove final stop fill or complete profit',async()=>{
 const {sp}=positionFixture({algoId:1,algoStatus:'FINISHED',actualOrderId:12},true);await sp.manageTick();const out=sp.status().recentTrades[0];
 assert.equal(out.why,'EXTERNAL_UNKNOWN');assert.equal(out.fillsVerified,false);assert.equal(out.fillHistoryComplete,false);assert.equal(out.netUsd,null);
});

test('Commander refreshes expired derivatives for a candidate outside the first six',async()=>{
 const engine=require('../engine'),{marketPacket}=require('../jev-market-packet');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-late-candidate-cache-'));writeConfig(root,{commanderScan:true,test:true,live:false,jevEnabled:true,committeeEnabled:false});
 let now=Date.parse('2026-12-03T14:20:00+03:00'),reads={},decisions=0;
 const frames=()=>Object.fromEntries([['5m',300000],['15m',900000],['1h',3600000],['4h',14400000]].map(([tf,ms])=>[tf,Array.from({length:64},(_,i)=>{const ot=Math.floor(now/ms)*ms-(64-i)*ms;return {openTime:ot,closeTime:ot+ms-1,open:100,high:100.22,low:99.78,close:100,volume:1000,quoteVolume:100000}})]));
 const sp=createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,testMode:()=>true,armed:()=>true,
  fetchUniverse:async()=>Array.from({length:7},(_,i)=>({symbol:'T'+i+'USDT',quoteVolume:90e6})),fetchBook:async()=>({bid:99.99,ask:100.01,bq:500,aq:500}),fetchFrames:async()=>frames(),
  derivativesOf:async sym=>{reads[sym]=(reads[sym]||0)+1;return {available:true,asOf:now,oi:{current:reads[sym]},funding:{ratePct:.01}}},
  commanderMarket:async sym=>sym==='T6USDT'?marketPacket({symbol:sym,frames:Object.fromEntries(Object.entries(frames()).map(([tf,bars])=>[tf,engine.structure(bars,tf)])),derivatives:{available:false},livePrice:100}):null,
  jevCommander:async()=>{decisions++;return {ok:true,called:true,decision:'WAIT'};}});
 await sp.scanTick();assert.equal(reads.T6USDT,1);assert.equal(decisions,1);
 now+=900000;await sp.scanTick();assert.equal(reads.T6USDT,2,'late candidate must fetch again rather than keep expired fallback');assert.equal(decisions,2);
});

test('unverified outcomes stay in history but never become zero-return trades in decision statistics',()=>{
 const {createSpartacusBrain}=require('../spartacus');const brain=createSpartacusBrain();
 brain.record({id:'verified',sym:'SOLUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',mode:'TEST',fillsVerified:true,netUsd:1,rMultiple:1});
 brain.record({id:'unknown',sym:'SOLUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',mode:'TEST',fillsVerified:false,fillHistoryComplete:false,netUsd:null,rMultiple:null});
 const d=brain.digest('TEST');assert.equal(d.total.n,1);assert.equal(d.total.winPct,100);assert.equal(d.total.avgR,1);assert.equal(d.total.unverified,1);assert.equal(d.bySetup.JEV_COMMANDER_15M.n,1);
});
test('Office renders unknown money and R as unknown rather than zero',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../office-dashboard/public/office.html'),'utf8');
 for(const name of ['spFmtUsd','spFmtR']){const line=source.split('\n').find(l=>l.startsWith('function '+name+'('));const scope={};vm.runInNewContext(line+';this.format='+name,scope);assert.equal(scope.format(null),'—');assert.equal(scope.format(undefined),'—');}
});

test('a short history page still cannot prove closure if recorded exit quantity is incomplete',async()=>{
 const {sp}=positionFixture({algoId:1,algoStatus:'FINISHED',actualOrderId:12},false,true);await sp.manageTick();const out=sp.status().recentTrades[0];
 assert.equal(out.why,'EXTERNAL_UNKNOWN');assert.equal(out.fillsVerified,false);assert.equal(out.netUsd,null);assert.equal(out.exitQuantityComplete,false);
});
