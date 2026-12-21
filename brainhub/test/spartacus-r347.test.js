'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const sp=require('../spartacus'),r=sp.r347,studies=require('../spartacus-exit-lessons');
const now=1800000000500, win={valid:true,trades:33,coverageMs:29000,moveBps:-4,spreadBps:1,buyRatio:.23,state:'SELL_PRICE_PROGRESS',sourceAt:now-200};
const prior={reliable:true,buyRatio:.63,trades:25,sourceAt:now-2000};
test('R347 dispatch needs confirmed adverse evidence for both directions',()=>{
 a.equal(r.shift('LONG',prior,win,now),true);
 a.equal(r.shift('SHORT',prior,win,now),false);
 a.equal(r.shift('SHORT',{...prior,buyRatio:.3},{...win,moveBps:5,buyRatio:.73,state:'BUY_PRICE_PROGRESS'},now),true);
 for(const patch of [{valid:false},{sourceAt:now+1},{sourceAt:now-5000},{trades:2},{moveBps:0},{coverageMs:2000}])a.equal(r.shift('LONG',prior,{...win,...patch},now),false);
});
test('R347 recovery only after two unresolved real calls and fresh breakdown',()=>{
 const row={actor:'JEV_MODEL',decision:{choice:'HOLD_UNCERTAIN'},action:'HOLD'};
 const lot={side:'LONG',jevRefereeCalls:2,lastJevRefereeAt:now-70000,jevManageLog:[row,row],lastJevRefereeState:{at:now-68000,curR:-.1,choice:'HOLD_UNCERTAIN'}};
 const check=(l={},w={},alarm=true,curR=-.45)=>sp.evaluateRefereeQuotaDecision({now,lot:{...lot,...l},posRow:{thesisGuard:{thesisBroken:true},kartalGoz:{windows:{'30s':{...win,...w}}}},danger:{curR,bestR:.1},confirmedAlarm:alarm});
 a.equal(check().recovery,true);a.equal(check().allow,true);
 for(const q of [check({}, {},false),check({}, {valid:false}),check({jevRefereeCalls:3}),check({lastJevRefereeAt:now-4000}),check({jevManageLog:[row,{...row,decision:{choice:'HOLD_THESIS'}}]}),check({}, {},true,-.15)])a.equal(q.allow,false);
});
test('R347 final bar must be followed by current live interval, no premature reuse',()=>{
 const ct=sp.expectedFrameClose('1m',now),last=[ct-59999,1,2,1,1.8,20,ct],live=[ct+1,1.8,2,1,1.9,7,ct+60000];
 a.equal(r.confirmed([last,live],'1m',now),true);
 a.equal(r.confirmed([last],'1m',now),false);
 a.equal(r.confirmed([last,live],'1m',ct),false);
 a.equal(r.confirmed([last,live],'3m',now),false);
});
test('R347 wait dedup expires on price, flow, candle or new trigger, never on retry',()=>{
 const h={key:'A',at:now,px:100};a.equal(r.repeat(h,{...h,at:now+1500}),true);
 for(const patch of [{at:now-1},{at:now+30001},{px:100.1},{key:'B'},{retry:true}])a.equal(r.repeat(h,{...h,...patch}),false);
});
test('R347 continuation is advisory and fails closed with stale/one-sided evidence',()=>{
 const w={...win,coverageMs:115000},kg={windows:{'30s':win,'120s':w}};
 a.equal(r.continuation('SHORT',kg,now).aligned,true);
 a.equal(r.continuation('LONG',kg,now).aligned,false);
 a.equal(r.continuation('SHORT',kg,now+5000).aligned,false);
 a.equal(r.continuation('SHORT',null,now).canExecute,false);
});
test('R347 verified bot close under profit-stop label uses only the final remaining qty',()=>{
 const t={id:'a',why:'KAR_STOPU',mode:'LIVE',side:'LONG',sym:'SKYAIUSDT',entry:10,initialStop:9,initialQty:4,finalStop:10.1,netUsd:2,feeUsd:.1,partialDone:true,fillsVerified:true,exitQuantityComplete:true,fillHistoryComplete:true,exitFills:[{time:now-1,qty:2,price:10.5,orderId:1},{time:now,qty:2,price:11,orderId:2}],closeOrder:{orderId:2,status:'FILLED',executedQty:2},exitTiming:{detectionSource:'BOT_CLOSE_ORDER'},exitAttribution:{authority:'SYSTEM',exitLearningEligible:true}};
 a.equal(studies.facts(t)?.qty,2);a.equal(studies.facts(t)?.gapUsd,null);
 for(const patch of [{closeOrder:null},{closeOrder:{...t.closeOrder,orderId:3}},{exitAttribution:{authority:'USER'}},{fillHistoryComplete:false}])a.equal(studies.facts({...t,...patch}),null);
});
test('R347 clock uncertainty is bounded, never synthesize a missing exchange execution',()=>{
 const s={sent:now-180,received:now-100,server:now-205,mono:400};
 a.deepEqual(r.clockBounds(s,now,500),{sampleAt:s.received,serverMinusLocalMinMs:-105,serverMinusLocalMaxMs:-25});
 a.equal(r.clockBounds(s,now+61000,61500),null);a.equal(r.clockBounds(s,now,2400),null);
 a.equal(r.exchangeTime({updateTime:'0',transactTime:now}),now);
 a.equal(r.exchangeTime({time:now,updateTime:null}),null);
});
test('R347 distinguish quota events from repeated polling and preserve stop evidence',()=>{
 const lot={jevRefereeCalls:2,stopPx:24.2,stopAlgoId:555,stopPhase:'BASABAS'};
 const q=(dt,v=-.23)=>r.quotaEvent(lot,{curR:v,signals:['A','B']},now+dt);
 a.equal(q(0).event,1);a.equal(q(500).hits,2);a.equal(q(2000).stop,24.2);
 a.equal(q(3000,-.55).event,2);a.equal(q(65000,-.55).event,3);
});
test('R347 actual serialized entry and management carry lesson links and advisory flow only with fresh quotes',async()=>{
 const root=require('fs').mkdtempSync(require('path').join(require('os').tmpdir(),'r347-wire-'));
 const fs=require('node:fs'),path=require('node:path');
 fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');
 const jcc=require('../jev-complete-context'),captured=[];
 const client=require('../jev-decision').createJevClient({root,clock:()=>now,apiKey:'sk-or-v1-'+'a'.repeat(40),
   fetchImpl:async(_url,init)=>{a.ok(Buffer.byteLength(init.body)<=190000);
   captured.push(jcc.expandDecisionState(JSON.parse(init.body).state).record);
   return new Response(JSON.stringify({answers:{pos_1:{choice:'HOLD_UNCERTAIN',confidence:.5}}}))}});
 const example={originRequestId:'linked-test',hypothetical:true,actualUsd:-1,finalQty:4,deltaByTargetR:{hold:['TIME',1]}};
 const cases={SHORT:{exitLearning:{alternatives:{examples:[example]}}}};
 await client.sovereignSpartacusCommander({sym:'CKBUSDT',plans:[{side:'SHORT',px:2,stopPx:3}],evidence:{sameModeCases:cases}});
 a.deepEqual(captured[0]?.evidence?.sameModeCases?.SHORT?.exitLearning?.alternatives?.examples[0],example);
 const pos={id:'p1',sym:'CKBUSDT',side:'SHORT',curPx:1.97,priceFresh:true,pnlR:.03,
   continuation347:{at:now,oldestAt:now-450,aligned:true,canExecute:false,valid:true}};
 await client.sovereignSpartacusManage({openPositions:[{...pos,quoteEvidence:{last:{observedAt:now-250}}}]});
 a.equal(captured.at(-1).openPositions[0].continuation347.aligned,true);
 await client.sovereignSpartacusManage({openPositions:[{...pos,quoteEvidence:{last:{observedAt:now-4100}}}]});
 a.equal(captured.length,3);a.equal(captured.at(-1).openPositions[0].continuation347,null);
 await client.sovereignSpartacusManage({openPositions:[{...pos,quoteEvidence:{last:{observedAt:now-100}},continuation347:{...pos.continuation347,oldestAt:now-3100}}]});
 a.equal(captured.length,4);a.equal(captured.at(-1).openPositions[0].continuation347,null);
});
