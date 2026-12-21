'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {r349,r348,erkenKismiGerekli}=require('../spartacus');
const add={symbol:'MAGMAUSDT',side:'SELL',executedQty:'4075',orderId:43,cumQuote:'825.00485',avgPrice:'0'};
const ep=839.38702/4146;
const plan={sym:'MAGMAUSDT',side:'SHORT',qty:4075,orderId:'43'};
const fill={symbol:plan.sym,orderId:43,side:'SELL',id:1,price:825.00485/4075,qty:4075};
test('349 no quote fallback, order identity, quantity, duplicate, stale price',()=>{
 assert.equal(r349.quote(add,plan),825.00485);
 assert.equal(r349.quote({...add,cumQuote:0},plan),null);
 for(const bad of [{symbol:'X'},{side:'BUY'},{executedQty:1},{orderId:44},{avgPrice:.203}])assert.equal(r349.quote({...add,...bad},plan),null);
 assert.equal(r349.fills([fill],plan),825.00485);
 for(const bad of [{qty:1},{side:'BUY'},{id:null},{symbol:'X'},{orderId:44}])assert.equal(r349.fills([{...fill,...bad}],plan),null);
 assert.equal(r349.fills([{...fill,qty:2000},{...fill,qty:2075}],plan),null);
});
for(const side of ['LONG','SHORT']){
 test('349 '+side+' verified total reanchors risk, removes phantom peak, updates leverage',()=>{
 const l={sym:plan.sym,side,qty:4146,origQty:4146,entryPrice:.20269,initialStop:side==='SHORT'?.20489:.20002,stopPx:side==='SHORT'?.20489:.20002,
 marginQuote:70,leverageAudit:{appliedLeverage:12},status:'OPEN',bestPct:.09,curPct:.01,worstPct:-.01,signalPx:.20256};
 r349.rebase(l,839.38702,100);
 assert.equal(l.entryPrice,ep);assert.equal(l.bestPct,0);assert.equal(l.worstPct,0);assert.equal(l.leverageAudit.notionalImpliedLeverage,11.99);
 assert.ok(Math.abs(l.riskUsd-Math.abs(l.stopPx-ep)*4146)<1e-7);
 l.bestPct=l.curPct=(ep-.20123)/ep;assert.equal(erkenKismiGerekli(l),false);
 l.bestPct=l.curPct=l.slPct*.62;assert.equal(erkenKismiGerekli(l),true);l.entryBasisVerified=false;assert.equal(erkenKismiGerekli(l),false);
 });
 test('349 '+side+' reliable window lost triggers review, missing throughout is not reversal',()=>{
 const w={reliable:true,sourceAt:9000,coverageMs:29000,trades:20,buyRatio:.6};
 const p={at:10000,kartalFlow30s:w};
 assert.equal(r349.shift(side,p,p,null,null,10000),null);
 assert.equal(r349.shift(side,p,p,null,null,14000),'FLOW_LOST_30S');
 assert.equal(r349.shift(side,{},p,null,null,14000),null);
 assert.equal(r349.shift(side,{at:10000,kartalFlow120s:{...w,coverageMs:110000}},p,null,null,11000),'FLOW_LOST_120S');
 });
}
const rec={id:'X',mode:'LIVE',sym:plan.sym,side:'SHORT',fillsVerified:true,exitQuantityComplete:true,fillHistoryComplete:true,initialStop:.20489,
 qty:4146,tamMarj:{dolan:4075},entry:.20268787264833577,exitExact:.20187774722624213,grossUsd:2.4019,netUsd:1.5637,feeUsd:.8382,
 riskVersion:1,mfeR:.66,maeR:-.09,quoteEvidence:{minAsk:.20123,maxBid:.20278},rMultiple:.1713,why:'KAR_STOPU'};
test('349 MAGMA verified accounting read correction is immutable and idempotent',()=>{
 const x=r349.lesson(rec);assert.equal(x.rMultiple,.155);assert.equal(x.mfeR,.5044);assert.equal(x.netUsd,rec.netUsd);
 assert.equal(rec.mfeR,.66);assert.equal(r349.lesson(x),x);
 assert.equal(r349.lesson({...rec,fillsVerified:false}).rMultiple,null);
 assert.equal(r349.lesson({...rec,mode:'TEST'}).rMultiple,.1713);
});
test('349 no false authority for external exits, partial fills stay out of R without final proof',()=>{
 assert.equal(r349.lesson({...rec,exitQuantityComplete:false}).mfeR,null);
 assert.equal(r349.lesson({...rec,side:'LONG',entry:.201,initialStop:.199,why:'USER_MANUAL'}).why,'USER_MANUAL');
});
for(const side of ['LONG','SHORT'])test('349 '+side+' retries cannot monopolize both ignition seats',()=>{
 const now=1e6,arr=['1','2','3','4'].map(id=>({side,at:now-30,sym:'ABC'+id+'USDT',px:10,id,ajan:'ATES'}));
 const seen=new Map(arr.slice(0,2).map(t=>[t.id,{at:now-15000,durum:'ATLANDI'}]));
 assert.deepEqual(r348.ready(arr,seen,now).map(t=>t.id),['3','4']);
});
test('349 reserve independent voters after quick timeouts, without changing hard exclusions',async()=>{
 let now=1e6,ids=[];
 const c=require('../model-committee').createCommittee({clock:()=>now,members:Array.from({length:9},(_,i)=>({id:'FREE:p'+i+'/m',call:async x=>{if(x.prompt==='ping')return {ok:true,text:JSON.stringify({ok:true})};ids.push(i);return {ok:false,reason:'TIMEOUT'}}}))});
 await c.probe({force:true});
 const run=()=>c.poll({prompt:'x',system:'s',size:7,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:7000,onProgress:()=>{},fastReview:true});
 await run();assert.equal(ids.length,3);now+=1000;await run();assert.equal(new Set(ids).size,6);
});
test('349 provider probe rotation, same provider cannot consume consecutive soft retries',async()=>{
 let t=1000000;const ids=[];
 const c=require('../model-committee').createCommittee({clock:()=>t,members:['ROUTER:a/1','ROUTER:a/2','ROUTER:b/3'].map(id=>({id,call:async x=>{
 if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};ids.push(id);return {ok:false,reason:'TIMEOUT'}
 }}))});await c.probe({force:true});
 const run=()=>c.poll({prompt:'x',system:'s',size:3,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:7000,onProgress:()=>{},fastReview:true});
 await run();await run();t+=31000;await run();const a=ids.at(-1);t+=5100;await run();
 assert.equal(ids.length,8);assert.notEqual(a.split('/')[0],ids.at(-1).split('/')[0]);
});
test('349 price proof excludes another client order even if the exchange ID was repeated',()=>{
 assert.equal(r349.quote({...add,clientOrderId:'x'},{...plan,cid:'y'}),null);
});
test('349 recovered orders without numeric ID require an exact client ID',()=>{
 const row={...add,orderId:undefined,clientOrderId:'same'};
 const ref={...plan,orderId:'',cid:'same'};
 assert.equal(r349.quote(row,ref),825.00485);
 assert.equal(r349.quote({...row,clientOrderId:'other'},ref),null);
 assert.equal(r349.quote({...row,clientOrderId:undefined},ref),null);
});
test('349 withdrawn review releases active seats, no false vote, no health penalty',async()=>{
 const ctl=new AbortController();let calls=0,cancelled=0;
 const c=require('../model-committee').createCommittee({members:[{id:'a',call:async x=>{
   if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};
   calls++;
   if(calls===1)return new Promise(res=>x.reviewSignal?.addEventListener('abort',()=>{cancelled++;res({ok:false,reason:'aborted'})},{once:true}));
   return {ok:true,text:'LONG'};
 }}]});
 await c.probe({force:true});
 const run=signal=>c.poll({prompt:'review',system:'s',size:1,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:100,onProgress:()=>{},fastReview:true,reviewSignal:signal});
 const pending=run(ctl.signal);ctl.abort();const result=await pending;
 assert.equal(cancelled,1);assert.equal(result.votes.filter(v=>v.ok).length,0);
 assert.equal((await run()).votes.filter(v=>v.ok).length,1);
});
