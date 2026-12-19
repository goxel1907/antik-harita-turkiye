'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {facts,simulate,history,create}=require('../spartacus-exit-lessons');
const sp=require('../spartacus');
const t=1800000015000,m=Math.floor(t/60000)*60000,now=m+62*60000;
const row=(extra={})=>({id:'a',sym:'ABCUSDT',side:'LONG',mode:'LIVE',why:'STOP',entry:100,initialStop:99,finalStop:100.2,
 entryAt:new Date(t-30000).toISOString(),exitAt:new Date(t+100).toISOString(),netUsd:-1,feeUsd:1,rMultiple:-.1,riskUsd:10,
 initialQty:10,fillsVerified:true,exitQuantityComplete:true,fillHistoryComplete:true,partialDone:true,
 exitEvidence:{matched:true,actualOrderId:2},exitTiming:{lastExitFillAt:t},exitFills:[
 {time:t-1000,orderId:1,qty:4,price:100.75},{time:t,orderId:2,qty:2,price:99.4},{time:t,orderId:2,qty:4,price:99.55}],
 jevManageLog:[{at:t+1,action:'HOLD'}],...extra});
const bars=()=>Array.from({length:60},(_,i)=>[m+(i+1)*60000,100,100.8,99.3,100.2]);
const sample=(tail=[],minutes=bars())=>({tail,minutes});
test('R336 weighted last stop only, signed delta and late decision',()=>{
 const f=facts(row());a.equal(f.qty,6);a.equal(f.price,99.5);a.equal(f.gapUsd,4.2);a.equal(f.afterFill,1);
 a.equal(facts(row({side:'SHORT',initialStop:101,finalStop:98.8})).gapUsd,4.2);
 a.equal(facts(row({exitEvidence:{matched:true,actualOrderId:1}})),null);
 a.equal(facts(row({initialQty:11})),null);
});
test('R336 no trade lesson for missing, external or mismatched proof',()=>{
 for(const override of [{fillsVerified:false},{fillHistoryComplete:false},{netUsd:null},{exitQuantityComplete:false},{side:'X'},{entry:0},{exitEvidence:null}]){
   a.equal(facts(row(override)),null);
 }
 const b=sp.createSpartacusBrain({clock:()=>now});
 b.record(row({why:'EXTERNAL_UNKNOWN'}));a.equal(b.all()[0].exitStudy,undefined);
});
test('R336 actual partial PnL retained, no whole-size rebooking, both signs',()=>{
 let r=simulate(facts(row()),sample([[t+1,101.2]]),now);
 a.equal(r.one.status,'TARGET');a.equal(r.one.netUsd,8);a.equal(r.one.deltaUsd,9);
 r=simulate(facts(row({side:'SHORT',initialStop:101,netUsd:4})),sample([[t+20,101]]),now);
 a.equal(r.one.status,'STOP');a.equal(r.one.netUsd,-5);
});
test('R336 ignore early candle, prohibit gaps, future events and ambiguous bars',()=>{
 const f=facts(row()),b=bars();b[0][2]=102;b[0][3]=98;
 a.equal(simulate(f,sample([],b),now).one.status,'UNKNOWN_ORDER');
 a.equal(simulate(f,sample([],b),now).one.deltaUsd,null);
 a.throws(()=>simulate(f,sample([[t,101]]),now));
 a.throws(()=>simulate(f,sample(),t+2000));
 a.throws(()=>simulate(f,sample([],b.slice(1)),now));
 b[2][0]++;a.throws(()=>simulate(f,sample([],b),now));
});
test('R336 target timings, timeout, already beyond and half-R outcomes distinct',()=>{
 const b=bars();b[20][2]=101.3;
 const r=simulate(facts(row()),sample([],b),now);
 a.equal(r.one.status,'TARGET');a.equal(r.one.minute,21);a.equal(r.half.status,'TARGET');a.equal(r.stretch.status,'TIME');
 a.equal(simulate(facts(row({side:'SHORT',initialStop:101})),sample(),now).half.status,'ALREADY');
});
test('R336 fill replay is idempotent, survives restart, scoped by mode, no exit authority',async()=>{
 const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'r336-brain-'));
 const opt={dataDir,clock:()=>now};let b=sp.createSpartacusBrain(opt);
 for(const [i,why] of ['KAR_STOPU','ERKEN_IPTAL','ILK20_ARTI_YOK','JEV_CIK','MANUAL_CLOSE'].entries()){
   b.record(row({why,id:'case'+i,netUsd:i===0?3:-1}));
 }
 let calls=0;const fetch=async()=>{calls++;return sample([[t+1,101]])};
 for(let i=0;i<6;i++)await b.reviewExits(fetch);
 a.equal(calls,4);b=sp.createSpartacusBrain(opt);
 a.equal(b.all().filter(x=>x.exitStudy).length,4);
 a.equal(b.all()[0].stopCosts.adverseFillUsd,4.2);
 a.equal(b.all()[0].netUsd,3);
 const c=b.jevContext('ABCUSDT','LONG','X','LIVE').exitLearning.alternatives;
 a.equal(c.n,4);a.equal(c.wins,1);a.equal(c.losses,3);a.equal(c.canExecute,false);
 a.equal(b.jevContext('ABCUSDT','LONG','X','TEST').exitLearning.alternatives.n,0);
 a.equal(b.jevContext('ABCUSDT','SHORT','X','LIVE').exitLearning.alternatives.n,0);
 await b.reviewExits(fetch);a.equal(calls,4);
});
test('R336 HTTP rate limit delays retry without false result or overlapping reads',async()=>{
 const b=sp.createSpartacusBrain({clock:()=>now});b.record(row());
 let calls=0;const fail=async()=>{calls++;throw Error('RATE_LIMIT')};
 await Promise.all([b.reviewExits(fail),b.reviewExits(fail)]);await b.reviewExits(fail);
 a.equal(calls,1);a.equal(b.all()[0].exitStudy,undefined);
});
test('R336 only public fixed endpoints, same timestamp pagination and time bounds',async()=>{
 let count=0;const h=await history(facts(row()),async url=>{
   count++;const u=new URL(url);a.equal(u.host,'fapi.binance.com');
   if(u.pathname.endsWith('klines'))return new Response(JSON.stringify(bars()));
   if(u.searchParams.has('fromId')){a.equal(u.searchParams.get('fromId'),'1001');return new Response(JSON.stringify([{a:1001,T:t+1,p:'101'}]))}
   return new Response(JSON.stringify(Array.from({length:1000},(_,i)=>({a:i+1,T:t+1,p:'100'}))));
 });
 a.equal(h.tail.length,1001);a.equal(count,3);
 a.equal(simulate(facts(row()),h,now).one.status,'TARGET');
});

test('R336 hold has no profit ceiling, all four tallies and a slip flip without fake advice',async()=>{
 const b=sp.createSpartacusBrain({clock:()=>now});b.record(row({mfeR:1.8,setup:'X'}));
 await b.reviewExits(async()=>sample([[t+1,102],[t+2,98]]));
 const c=b.jevContext('ABCUSDT','LONG','X','LIVE'),s=c.exitLearning.alternatives;
 a.equal(s.byTarget.hold.worse,1);a.equal(s.byTarget['1.5'].better,1);
 a.deepEqual(s.examples[0].deltaByTargetR.hold,['STOP',-3]);
 a.equal(c.cases[0].hypothesis,undefined);a.match(c.advisories[0],/dolum farkı/);
 a.equal(c.cases[0].managementFlow.finalQty,6);
});
test('R336 broken file blocked, untrusted embedded results rejected, original preserved',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r336-block-')),file=path.join(dir,'spartacus-exit-studies-v1.json');
 fs.writeFileSync(file,'broken');
 const b=create(dir,()=>now,()=>true);let calls=0;
 const x=row({exitStudy:{one:{deltaUsd:100}}});
 await b.review([x],async()=>{calls++;return sample()});
 a.equal(calls,0);a.equal(b.status().blocked,true);
 a.equal(b.view(x).exitStudy,undefined);a.equal(fs.readFileSync(file,'utf8'),'broken');
});
test('R336 pending until horizon, skip expired, never reuse after changed fills',async()=>{
 let clock=t+1,calls=0;const b=create(null,()=>clock,()=>true);
 const x=row(),load=async()=>{calls++;return sample()};
 await b.review([x],load);a.equal(calls,0);
 clock=now;await b.review([x],load);a.equal(calls,1);
 a.equal(b.view(x).exitStudy.one.status,'TIME');
 a.equal(b.view(row({netUsd:-1.2})).exitStudy,undefined);
 clock=now+8*86400000;await b.review([row({id:'older'})],load);a.equal(calls,1);
});
