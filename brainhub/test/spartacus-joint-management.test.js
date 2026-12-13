const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createJevClient}=require('../jev-decision');
const {commanderEntryContext,managementMicroContext}=require('../spartacus');
function fixture(answer){const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-joint-manage-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let sent;return {get sent(){return sent},client:createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,i)=>{sent=JSON.parse(i.body);return new Response(JSON.stringify({answers:{pos_1:answer}}));}})}}
const pos={id:'p1',sym:'MINIMAXUSDT',side:'SHORT',setup:'JEV_COMMANDER_15M',pnlR:-.58,chartPulse:{m15Closed:{close:20.61}},quoteEvidence:{last:{bid:20.72,ask:20.73}}};
test('one joint choice carries its own action and evidence category; no question depends on another answer',async()=>{
 const f=fixture({choice:'EXIT_EXECUTION',probabilities:{HOLD_THESIS:.27,EXIT_EXECUTION:.66},confidence:.55});
 const r=await f.client.sovereignSpartacusManage({openPositions:[pos]});
 assert.equal(r.posActions[0].action,'EXIT_NOW');assert.equal(r.posActions[0].reason,'EXECUTION_RISK');
 assert.equal(r.posActions[0].decision.choice,'EXIT_EXECUTION');assert.equal(r.posActions[0].decision.reasonStatus,'JOINT_CHOICE_LABEL');
 assert.deepEqual(Object.keys(f.sent.questions),['pos_1']);assert.ok(f.sent.questions.pos_1.criteria.HOLD_UNCERTAIN);
});
test('a legacy contradictory triple cannot silently execute under the joint schema',async()=>{
 const f=fixture({choice:'EXIT_NOW'});const r=await f.client.sovereignSpartacusManage({openPositions:[pos]});
 assert.equal(r.ok,false);assert.equal(r.posActions.length,0);assert.equal(r.reason,'SPARTACUS_MANAGE_SCHEMA_MISMATCH');
});
test('entry identity and supplied opposing evidence survive; initial risk stop is not invented structural proof',()=>{
 const c=commanderEntryContext({cand:{side:'SHORT',px:20.49,stopPx:20.92,targetPx:19.63},jev:{entryTrace:{requestId:'entry-123'},p1R:.52,confidence:.14,reason:'STRUCTURE'},evidence:{snapshotId:'snap',timing:{packedAt:123},chartNow:{trends:{'15m':'UP'},trendAgainst:{SHORT:['15m','1h','4h']},below:{price:20.485}},chart:{formations:[{name:'DOUBLE_TOP',status:'FORMING'}]},binance:{takerFlow:{available:true,windows:{'30s':{buyPct:79.73}}}}}});
 assert.equal(c.entryRequestId,'entry-123');assert.deepEqual(c.trendAgainst,['15m','1h','4h']);
 assert.equal(c.invalidation.basis,'OFFERED_PLAN_RISK_STOP');assert.equal(c.invalidation.structuralThesisVerified,false);
 assert.equal(c.flow.windows['30s'].buyPct,79.73);assert.equal(c.formations[0].status,'FORMING');
});
test('missing micro source has a reason and partial CVD never becomes complete flow',()=>{
 const m=managementMicroContext({available:false,note:'STREAM_WARMING'},123);
 assert.equal(m.available,false);assert.equal(m.reason,'STREAM_WARMING');
 const p=managementMicroContext({available:true,asOf:100,cvdQuote120s:3,cvdComplete:false,cvdCoverageMs:4000},123);
 assert.equal(p.flow.cvd.complete,false);assert.equal(p.flow.cvd.coverageMs,4000);assert.equal(p.ageMs,23);
});

test('the real open and manage loop keeps entry identity and reports unavailable live flow without guessing',async()=>{
 const spLib=require('../spartacus');let now=Date.parse('2026-12-04T17:00:43Z');const f=fixture({choice:'HOLD_UNCERTAIN'});
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-context-loop-'));
 spLib.writeConfig(root,{enabled:true,test:false,live:true,marginQuote:20,leverage:10,entryMode:'MARKET'});
 const bars=ms=>Array.from({length:64},(_,i)=>{const at=Math.floor(now/ms)*ms-(64-i)*ms;return {openTime:at,closeTime:at+ms-1,open:100,high:100.2,low:99.8,close:100,volume:1000}});
 const entryContext={version:'SP_ENTRY_CONTEXT_V1',ownerTF:'15m',entryRequestId:'entry-321',nearestBelow:{price:99.7},trendAgainst:['1h']};
 const sp=spLib.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,testMode:()=>false,armed:()=>true,
  credentials:()=>({apiKey:'TESTKEY',apiSecret:'TESTSECRET'}),credentialsReady:()=>true,
  fetchFrames:async()=>({'1m':bars(60000),'5m':bars(300000),'15m':bars(900000),observations:{'1m':{observedAt:now}}}),
  fetchBook:async()=>({bid:100,ask:100.01,bq:50,aq:50}),microstructureOf:async()=>({available:false,reason:'WS_GAP',source:'BINANCE_WS',asOf:now-60000}),
  streamSnapshotOf:symbol=>({symbol,available:true,asOf:now,bookAsOf:now,cvdAsOf:now,spreadBps:1,orderFlow:{windows:{'30s':{buyRatio:.3,priceMoveBps:-12,trades:50,coverageMs:29999}}}}),
  jevManage:f.client.sovereignSpartacusManage,
  transport:{async _fetchJson(method,url,{params={}}={}){
   if(url.endsWith('exchangeInfo'))return {symbols:[{symbol:'SOLUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'.01',minQty:'.01'},{filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
   if(url.endsWith('leverage'))return {leverage:10};
   if(url.endsWith('positionRisk'))return [{symbol:'SOLUSDT',positionAmt:'2'}];
   if(url.endsWith('order'))return {orderId:1,status:'FILLED',executedQty:params.quantity,avgPrice:'100'};
   return [];
  },async placeRunnerStop(){return {ok:true,algoId:1}}}
 });
 const lot=await sp.openLot({cand:{sym:'SOLUSDT',side:'LONG',setup:'SWEEP_RECLAIM',stopBasis:'1M_VURKAC_SWING',top3Agent:'TOP3_PULLBACK_CONTINUATION',px:100,stopPx:98,targetPx:104,stopPct:.02,targetPct:.04,rr:2,entryContext},book:{bid:99.99,ask:100,bq:50,aq:50},entryStyle:'MARKET',leverageWant:10});
 assert.equal(lot.ok,true,JSON.stringify(lot));
 sp._test.lots.get(lot.id).lastJev={action:'APPROVE',at:now};
 now+=29999;await sp.manageTick();assert.equal(f.sent,undefined,'routine recheck must wait for the 30-second interval');
 now+=1;await sp.manageTick();
 assert.equal(f.sent.state.record.openPositions[0].executionContext.closed1m.candles.rows.length,64);
 const sent=require('../jev-complete-context').expandDecisionState(f.sent.state).record.openPositions[0];assert.equal(sent.entryContext.entryRequestId,'entry-321');assert.equal(sent.microContext.reason,'WS_GAP');
 assert.equal(sent.microContext.ageMs,60000);assert.equal(sent.microContext.flow.cvd.quote,null);
 assert.equal(sent.kartalGoz.windows['30s'].valid,true);assert.ok(sent.kartalGoz.theses.SHORT.support.includes('30s:SELL_PRICE_PROGRESS'));
 assert.equal(sent.ownerTF,'1m');assert.equal(sent.entryContext.ownerTF,'1m');assert.equal(sent.stopBasis,'1M_VURKAC_SWING');
 assert.equal(sent.top3Agent,'TOP3_PULLBACK_CONTINUATION');assert.equal(sent.executionContext.closed1m.status,'CURRENT');
 assert.equal(sent.executionContext.closed1m.candles.length,64);assert.equal(sent.executionContext.advisoryOnly,true);
 const saved=JSON.parse(fs.readFileSync(path.join(root,'data/spartacus/spartacus-open.json')));
 assert.equal(saved[0].entryContext.entryRequestId,'entry-321');assert.equal(saved[0].lastJev.decision.choice,'HOLD_UNCERTAIN');
});
