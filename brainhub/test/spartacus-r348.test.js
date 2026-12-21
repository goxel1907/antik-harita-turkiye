'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {r348,computeStageBarrierGeometry,erkenIptalGerekli}=require('../spartacus');
const A=require('../atesleme-ajanlari');
const now=2000000, at=now-10;
function prov(a,b){
 const w=(buyRatio,ms)=>({sourceAt:at,reliable:true,trades:15,coverageMs:ms,buyRatio});
 return {kartalFlow30s:w(a,30000),kartalFlow120s:w(b,120000)};
}
for(const side of ['LONG','SHORT']){
 const L=side==='LONG',p=prov(L?.0959:.9041,L?.2693:.7307);
 const t={side,at,sym:'ABCUSDT',px:10,id:'1',ajan:'ATES'};
 test(side+' 348: signal identity, original TTL and opposite drift',()=>{
 const sig={...t,atesleme:t};
 assert.ok(A.tetikTaze(sig,now,10));
 for(const bad of [{sym:'X'},{side:L?'SHORT':'LONG'},{side:'X'},{at:now+1},{ajan:'KIVILCIM'}])
 assert.equal(A.tetikTaze({...sig,atesleme:{...t,...bad}},now,10),null);
 assert.equal(A.tetikTaze(sig,at+A.ATESLEME.tetikOmurMs+1,10),null);
 assert.equal(A.tetikTaze(sig,now,L?9:11),null);
 });
 test(side+' 348: processed triggers cannot starve third, busy is not a decision',()=>{
 const m=new Map([['1',{durum:'GIRILDI',at}],['2',{durum:'JEV_BEKLE',at}],['3',{durum:'BEKLIYOR',neden:'KOMUTAN_MESGUL',at}]]);
 const arr=['1','2','3'].map(id=>({...t,id}));
 assert.deepEqual(r348.ready(arr,m,now).map(x=>x.id),['3']);
 });
 test(side+' 348: sustained pressure first seen at order requires fresh JEV decision, same evidence once',()=>{
 const n=prov(.51,.5);
 assert.equal(r348.shift(side,n,p,null,null,now),'DUAL_AGAINST');
 assert.equal(r348.shift(side,p,p,null,null,now),null);
 assert.equal(r348.shift(side,n,p,null,null,now+4000),null);
 for(const bad of [{coverageMs:4},{reliable:false},{buyRatio:null},{sourceAt:now+1}]){
 assert.equal(r348.shift(side,n,{...p,kartalFlow30s:{...p.kartalFlow30s,...bad}},null,null,now),null);}
 assert.equal(r348.bias(side,p,now).aligned30,L?.0959:.0959);
 });
 test(side+' 348: near fee barrier lost, no refresh on sustained clearance',()=>{
 const b={price:2,cleared:false,netAfterFeeR:.0199},c={...b,netAfterFeeR:-.023};
 assert.equal(r348.shift(side,p,p,b,c,now),'NET_ROOM_LOST');
 for(const x of [{price:3},{cleared:true},{netAfterFeeR:null}])assert.equal(r348.shift(side,p,p,b,{...c,...x},now),null);
 });
 test(side+' 348: protection intact and actual cut visible',()=>{
 const lot={side,slPct:.01,bestPct:0,curPct:-.006,status:'OPEN',priceAt:now};
 assert.ok(erkenIptalGerekli(lot,now));assert.equal(r348.early(lot,now).cutR,.56);
 assert.equal(erkenIptalGerekli({...lot,partialDone:true},now),false);
 });
}
test('348: grouped opinions never rewrite HOLD or EXIT',()=>{
 for(const action of ['HOLD','EXIT_NOW','TIGHTEN','PARTIAL_TP']){
 const a={action},l={};assert.equal(r348.advice(a,l,{exitSum:.54},now),a);assert.equal(l.groupReview348.applied,false);}
});
test('348: fill clock inversion needs exact exit identity',()=>{
 const x={at:now,requestId:'x',action:'EXIT_NOW',isModelDecision:true},l={jevManageLog:[x,{...x,requestId:'old'}],exitDecision348:x};
 assert.deepEqual(r348.clean(l,at,'JEV_CIK',true),[x]);
 assert.deepEqual(r348.clean(l,at,'JEV_CIK',false),[]);
 assert.deepEqual(r348.clean(l,at,'STOP',true),[]);
});
test('348: missing, stale, future and mismatched evidence remains unavailable',()=>{
 const d={symbol:'ABC',sampleAt:now-300000,fetchedAt:now,delta5mPct:.2};
 for(const bad of [{symbol:'DEF'},{sampleAt:now+1},{sampleAt:1},{fetchedAt:now+1},{delta5mPct:null}])
 assert.equal(r348.oi('ABC',{...d,...bad},now),null);
 assert.equal(r348.oi('ABC',d,now).delta5mPct,.2);
});

test('348: both last dispatch checks use original detection time and identity',()=>{
 for(const side of ['LONG','SHORT']){
 const a={sym:'ABCUSDT',id:'t',side,tespitAt:at,tespitPx:10,ajan:'ATES'};
 const c={sym:a.sym,top3Agent:'ATESLEME',side,atesleme:a},q={bid:9.99,ask:10.01};
 assert.ok(r348.validIgnition(c,now,q));assert.ok(!r348.validIgnition(c,now+120001,q));
 assert.ok(!r348.validIgnition({...c,side:side==='LONG'?'SHORT':'LONG'},now,q));
 assert.ok(!r348.validIgnition({...c,sym:'ZZZUSDT'},now,q));
 }
});
test('348: tentative reclaim does not make remote target directly accessible',()=>{
 for(const side of ['LONG','SHORT']){
 const L=side==='LONG',b={side,refPx:10,planPx:10,stopPx:L?9:11,immediateLevel:L?9.95:10.05,closedTest:'CLOSED_BEYOND',distantPoolPx:L?13:7};
 for(const state of ['TENTATIVE_RECLAIM_UNCONFIRMED','MULTI_CROSS_UNCONFIRMED','SWEPT_AND_RECLAIMED','MULTI_SWEEP_RECLAIMED','SUSTAINED_BREAK_BEYOND']){
 const g=computeStageBarrierGeometry({...b,secondLevelTest:{state}});
 assert.equal(g.immediateBarrier.cleared,state==='SUSTAINED_BREAK_BEYOND');
 assert.equal(g.conditionalDistantTarget.directlyAccessibleNow,g.immediateBarrier.cleared);
 }}
});
test('348: public recovery respects rate limits, quote identity and OI timestamps',async()=>{
 const {createRecovery}=require('../spartacus-recovery');
 let n=0;const sym='ABCUSDT',ts=now-200000;
 const recover=createRecovery(async url=>{
 n++;return {ok:true,json:async()=>url.includes('Hist')?[{symbol:sym,timestamp:ts-300000,sumOpenInterest:'10'},{symbol:sym,timestamp:ts,sumOpenInterest:'11'}]:
 {E:now-60,asks:[11,12,13,14,15].map(x=>[x,5]),bids:[10,9,8,7,6].map(x=>[x,5])}};
 },()=>now);
 const need={depth:true,oi:true},v=await recover(sym,need);
 assert.equal(v.oi.delta5mPct,10);assert.equal(n,2);assert.equal(await recover(sym,need),null);assert.equal(n,2);
 const q={bid:10,ask:11};
 assert.ok(r348.depth(sym,v.book,q,now));assert.equal(r348.depth(sym,v.book,q,now+1001),null);
 assert.equal(r348.depth(sym,v.book,{...q,ask:12},now),null);
 const pair={core:{fundingRate:-.03},evidence:{oi:{current:5}}};r348.enrich(pair,sym,null,v.oi,now);
 assert.equal(pair.core.openInterest.sampleAt,ts);assert.equal(pair.evidence.oi.current,5);
 assert.equal(pair.core.oiDelta5mPct,pair.evidence.oi.delta5mPct);assert.equal(pair.core.fundingRate,-.03);
 const newer={symbol:sym,asOf:now,oi:{sampleAt:now-10000,delta5mPct:-3}};
 r348.enrich(pair,sym,newer,v.oi,now);assert.equal(pair.core.oiDelta5mPct,-3);
});
test('348: timeouts and 429 never invent observations, both endpoints back off',async()=>{
 let n=0,t=now;
 const recover=require('../spartacus-recovery').createRecovery(async()=>{n++;return {ok:false,status:429}},()=>t);
 const v=await recover('ABCUSDT',{oi:true});assert.equal(v.oi,null);t+=10000;
 assert.equal(await recover('DEFUSDT',{depth:true}),null);assert.equal(n,1);
});
test('348: historical HOLD exit is system, real JEV remains JEV, unknown cannot teach',()=>{
 const f=require('../spartacus').spartacusExitAttribution;
 const x={mode:'LIVE',why:'JEV_CIK',fillsVerified:true,exitQuantityComplete:true,hybridRefereeSummary:{lastState:{choice:'HOLD_UNCERTAIN',action:'EXIT_NOW'}}};
 assert.equal(f(x).category,'LEGACY_GROUP_EXIT');assert.equal(f(x).authority,'SYSTEM');
 assert.equal(f({...x,hybridRefereeSummary:null}).authority,'JEV');
 assert.equal(f({...x,why:'OTHER_CLOSE'}).exitLearningEligible,false);
 assert.equal(f({...x,fillsVerified:false}).exitLearningEligible,false);
});
test('348: REAL snapshots projected, not JEV output predictions',()=>{
 const d=prov(.3336,.4127),p=prov(.3299,.4113),b={price:.12313,netAfterFeeR:.0199,cleared:false};
 assert.equal(r348.shift('SHORT',d,p,b,{...b,netAfterFeeR:-.023},now),'NET_ROOM_LOST');
 const m=prov(.0032,.2287);m.kartalFlow30s.reliable=false;
 assert.equal(r348.shift('LONG',m,prov(.0959,.2693),null,null,now),'DUAL_AGAINST');
});
