'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const sp=require('../spartacus'),audit=require('../spartacus-management-audit');
const {createKartalGoz}=require('../kartal-goz');
const now=1797117788463;
test('book clock is independent, monotonic and rejects repeated updates',()=>{
  const last={exchangeAt:now-500,updateId:21};
  const valid=(exchangeAt,updateId)=>sp.acceptPositionQuote('JOEUSDT',.02181,.02182,now,{symbol:'JOEUSDT',exchangeAt,receivedAt:now,updateId},last);
  assert.equal(valid(now-10374,20),false);
  assert.equal(valid(now-400,21),false);
  assert.equal(valid(now-500,22),true);
  assert.equal(valid(now+1,22),false);
  assert.equal(valid(null,22),false);
  assert.equal(valid(now-400,23),true);
});
test('full legacy audit rolls to a new segment without discarding earlier evidence',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-audit297-'));
  const dir=path.join(root,'logs','management-decisions');
  fs.mkdirSync(dir,{recursive:true});
  const marker=path.join(dir,'previous.json');
  const fd=fs.openSync(marker,'wx');fs.ftruncateSync(fd,128*1024*1024);fs.closeSync(fd);
  const body={state:{record:{contract:audit.CONTRACT,openPositions:[]}},questions:{}};
  const prep={ok:true,body,serialized:JSON.stringify(body),diagnostics:{bytes:100}};
  const trace=audit.saveManagementTrace(root,prep,{at:new Date(now).toISOString()});
  assert.equal(trace.recorded,true);
  const done=audit.saveManagementTrace(root,prep,{trace,status:'REPLIED'});
  assert.equal(done.relativeFile,trace.relativeFile);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,done.relativeFile))).status,'REPLIED');
  assert.equal(audit.recordManagementExecution(root,done,{at:now}).recorded,true);
  assert.equal(fs.statSync(marker).size,128*1024*1024);
});
test('no flow is not zero buyers, and stale formations are not votes',()=>{
  const c=sp.executionContextEvidence({side:'LONG'},{},{flow:{window30s:{buyRatio:null},window120s:{buyRatio:.65}}},now);
  assert.equal(c.flow.buyRatio30s,null);assert.equal(c.flow.windowConflict,null);
});
test('quiet event does not retrigger, a worsening price can rearm',()=>{
  const l={status:'OPEN',side:'LONG',curPct:-.004,slPct:.01,lastJevAttemptAt:now-7000};
  const a=sp.evaluateFastManageTrigger(l,{now});
  assert.equal(a.urgent,true);
  l.lastReviewEvent=sp.reviewEvent(l,a,null);
  assert.equal(sp.evaluateFastManageTrigger(l,{now:now+1}).due,false);
  l.curPct=-.006;
  assert.equal(sp.evaluateFastManageTrigger(l,{now:now+2}).urgent,true);
});
test('cold rank and rolling volume do not invent minute turnover or reuse 90s as 5m',()=>{
  const ticker={lastPrice:101,quoteVolume:11000000,rngPct:80};
  const iv=sp.scoreInstantVolatility({ticker,histRows:[{at:now-90000,px:100,qv:10000000}],now});
  assert.equal(iv.move5mPct,null);assert.equal(iv.volAccel,null);
  assert.ok(sp.scoreInstantVolatility({ticker,now}).instantScore<=3);
});
test('unverified LIVE outcomes cannot teach bot exits',()=>{
  assert.equal(sp.spartacusExitAttribution({mode:'LIVE',why:'STOP'}).exitLearningEligible,false);
  assert.equal(sp.spartacusExitAttribution({mode:'LIVE',why:'STOP',fillsVerified:true,exitQuantityComplete:true}).exitLearningEligible,true);
});
test('JOE stop distance and adverse execution loss are distinct',()=>{
  const o=sp.stopCostEvidence({entryPrice:.02181,origQty:23383,initialStop:.02154,side:'LONG',slPct:.012},.02149,23383);
  assert.equal(o.stopRiskUsd,6.31341);assert.equal(o.adverseFillUsd,1.16915);
});
test('partial 15s flow alone cannot produce burst, aligned depth or squeeze',()=>{
  const r=createKartalGoz()({symbol:'JOEUSDT',now,stream:{available:true,asOf:now,bookAsOf:now,cvdAsOf:now,depthAsOf:now-11000,depth20Imbalance:.8,level1Ofi:{windows:{'5s':{available:true,normalizedOfi:.9}}},orderFlow:{windows:{'15s':{buyQuote:9500,sellQuote:500,trades:8,coverageMs:11000}}}},deriv:{available:false,oi:{delta5mPct:3},funding:{ratePct:-.04}}});
  assert.equal(r.vpinBurst.toxicBurst,false);assert.equal(r.derivativesRegime.valid,false);
  assert.notEqual(r.multiLevelBook.alignment,'ML_OFI_ALIGNED_LONG');
});
test('dual plan binds both directions and each shared array after transport',()=>{
  const {validateSharedFrames:valid,prepareCompleteDecisionRequest:prep}=require('../jev-complete-context');
  const frame=(tf,shared)=>({lastClosedAt:now,status:'CURRENT',...(shared?{candleCount:1,candleSha256:require('node:crypto').createHash('sha256').update(JSON.stringify([{closeTime:now}])).digest('hex'),candlesSharedRef:'executionContexts[0]',candlePath:tf==='1m'?'closed1m.candles':'timeframes.'+tf+'.candles'}:{candles:[{closeTime:now}]})});
  const record={executablePlans:{LONG:{},SHORT:{}},evidence:{executionContexts:['LONG','SHORT'].map((side,i)=>({side,closed1m:frame('1m',i),timeframes:{'3m':frame('3m',i),'5m':frame('5m',i)}}))}};
  const body={state:{record},questions:{}};
  assert.equal(valid(record),true);
  assert.equal(prep(body,{targetBytes:1}).ok,true);
  for(const change of [a=>a.pop(),a=>a[1].symbol='OTHER',a=>a[0].closed1m.candles[0].high=777,a=>a[1].side='LONG',a=>a[1].timeframes['3m'].candlePath='timeframes.5m.candles',a=>a[0].closed1m.candles[0].closeTime--,a=>a[1].closed1m.candleCount++,a=>delete a[1].timeframes['5m']]){
    const r=structuredClone(record);change(r.evidence.executionContexts);
    assert.equal(valid(r),false);assert.equal(prep({state:{record:r},questions:{}}).diagnostics.blockReason,'JEV_SHARED_FRAME_MISMATCH');
  }
});
test('legacy quotes without provider clock can be replaced once, stale L2 cannot trigger a review',()=>{
  assert.equal(sp.acceptPositionQuote('JOEUSDT',1,2,now,{exchangeAt:now-100,receivedAt:now},{observedAt:now-80000}),true);
  const l={status:'OPEN',side:'LONG',lastJev:{at:now-8000},slPct:.01,curPct:0};
  for(const ageMs of [null,-1,5001,100]){
    const snap={localL2:{available:true,sequenceHealthy:true,ageMs,liquidityPull:{side:'BID'}}};
    assert.equal(sp.evaluateFastManageTrigger(l,{now,snap}).urgent,ageMs===100);
  }
});
test('one rejected local exit never repeats on an identical quote but a new observation allows retry',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r297-exit-'));
  sp.writeConfig(root,{enabled:false,test:true,live:false,jevEnabled:false});
  let t=now,at=t,seq=1,orders=0;
  const api=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>true,armed:()=>false,
    streamSnapshotOf:()=>({symbol:'JOEUSDT',available:true,asOf:t,cvdAsOf:t,bookAsOf:at,bookReceivedAt:at,bookUpdateId:seq,bid:.02149,ask:.02150}),
    transport:{async placeRunnerStop(){},async _fetchJson(verb,route){if(verb==='POST'&&route.endsWith('/order'))orders++;throw Error('TEST_REJECTION')}}});
  const l={id:'spfixture',status:'OPEN',mode:'TEST',sym:'JOEUSDT',side:'LONG',entryPrice:.02181,slPct:.012,stopPx:.02154,stopAlgoId:100,openedAt:t-10000,qty:23383,origQty:23383};
  api._test.lots.set(l.id,l);
  await api.top3ArenaTick();assert.equal(orders,1);
  for(const ms of [1000,2600,10374]){t=now+ms;await api.top3ArenaTick();}
  assert.equal(orders,1);assert.equal(l.quoteEvidence.samples,1);assert.equal(l.status,'OPEN');
  at=t;seq++;await api.top3ArenaTick();assert.equal(orders,2);
  assert.equal(l.stopAlgoId,100);
});
test('generated dual contexts match transmitted candles, foreign symbol blocks the request',()=>{
  const {prepareCompleteDecisionRequest:prep}=require('../jev-complete-context');
  const symbol='JOEUSDT',frames=Object.fromEntries(['1m','3m','5m'].map(tf=>[tf,[{open:2,high:3,low:1,close:2,volume:7,closeTime:now-10000}]]));
  const executionContexts=['LONG','SHORT'].map((side,i)=>sp.executionContextEvidence({sym:symbol,side},frames,null,now,{omitCandles:i>0}));
  const record={symbol,executablePlans:{LONG:{},SHORT:{}},evidence:{executionContexts}};
  assert.ok(executionContexts[0].closed1m.candles.length);
  assert.equal(prep({state:{record},questions:{}},{targetBytes:1}).ok,true);
  record.symbol='IDOLUSDT';
  assert.equal(prep({state:{record},questions:{}}).diagnostics.blockReason,'JEV_SHARED_FRAME_MISMATCH');
});
