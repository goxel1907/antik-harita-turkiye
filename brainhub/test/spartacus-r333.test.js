'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const sp=require('../spartacus'),mm=require('../microstructure-state');
const now=1800000000000;
const q=(age,p=10)=>({at:now-age,receivedAt:now-age+600,bid:p,ask:p+.01,bidQty:10,askQty:10});
const spot=age=>({...q(age),at:now-age+600,seq:now-age});
function frame(){return {book:q(30),bookHistory:[q(3430),q(3010),q(440),q(30)],trades:[],nearDepth:[]}}
test('R333 historical search rescues an aligned pair without rolling back the live side',()=>{
 const f=frame(),p=mm.measure(f,now,[spot(3460),spot(50)],null,now+600).spot;
 a.equal(p.state,'ALIGNED');a.equal(p.perpSpanMs,3400);a.equal(p.skewMs,30);
 a.equal(mm.measure(f,now,[spot(3460),spot(440)],null,now+600).spot.state,'UNAVAILABLE');
});
test('R333 expired ticker can only use a real, aligned depth BBO without inventing OFI',()=>{
 const f=frame();f.book=q(1800);f.bookHistory=[f.book];f.depthBestHistory=[q(40)];
 const before=JSON.stringify(f),read=()=>mm.measure(f,now,[],null,now+600);
 a.equal(read().state,'OBSERVED');a.equal(read().bookSource,'DEPTH20');a.equal(read().bookAt,now-40);
 a.equal(JSON.stringify(f),before);
 for(const bad of [q(501),q(-1),{...q(10),ask:1},{...q(20),receivedAt:now+700},{...q(20),receivedAt:now+120}]){
  f.depthBestHistory=[bad];a.equal(read().state,'STALE_OR_MISSING');
 }
});
test('R333 FIFO coalesces the same symbol, no refresh of an expired timestamp',()=>{
 const m=sp.commanderQueue(15000,3);
 const put=(sym,t)=>m.put({sym},t,now);
 a.equal(put('A',now-200),'added');a.equal(put('B',now-100),'added');
 a.equal(put('A',now),'merged');a.equal(put('A',now-400),'older');
 a.equal(put('C',now),'added');a.equal(put('D',now),'full');
 a.equal(m.peek().at,now);a.equal(m.take().args.sym,'A');
 a.equal(m.expire(now+14950),1);a.equal(m.take().args.sym,'C');a.equal(m.size,0);
 a.equal(put('D',now+1),'expired');a.equal(put('D',now-15001),'expired');
});
test('R333 one bounded retry requires an advancing, same symbol fresh event',async()=>{
 const prev={symbol:'A',bookAsOf:10,cvdAsOf:10};
 for(const [s,expected] of [[prev,false],[{...prev,symbol:'B',bookAsOf:12},false],[{...prev,bookAsOf:13},true],[{...prev,cvdAsOf:12},true],[{...prev,bookAsOf:12,cvdAsOf:9},false]]){
  let n=0;const next=await sp.nextArenaTick('A',prev,()=>{n++;return s},async()=>{});
  a.equal(!!next,expected);a.ok(n<=2);
 }
});
test('R333 committee snapshot keeps real votes and distinguishes silence',()=>{
 const t=sp.committeeSnapshot;
 const v={ok:true,member:'FREE:model',vote:{vote:'LONG',why:'trend'}};
 const partial=t({votes:[v],asked:4},['WAIT','LONG'],4,true);
 a.equal(partial.voters,1);a.equal(partial.majority,'LONG');a.equal(partial.pending,true);
 a.equal(partial.authority,'EVIDENCE_ONLY');a.equal(t({votes:[]},['WAIT','LONG'],4),null);
 a.equal(t({votes:[v]},['WAIT','SHORT'],4),null);
});
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {marketPacket}=require('../jev-market-packet'),engine=require('../engine');
const {createCommittee}=require('../model-committee');
const {expandDecisionState,MAX_BYTES}=require('../jev-complete-context');
const {createJevClient}=require('../jev-decision');
test('R333 no quorum wait for a real partial and soft recovery is single and paced',async()=>{
 let clock=now,count=0,timeout=false,done;
 const slow=new Promise(r=>done=r);
 const members=['a','b','c'].map(id=>({id,call:async({prompt})=>{
  if(prompt==='ping')return {ok:true,text:'{"ok":true}'};
  count++;if(timeout)return {ok:false,reason:'TIMEOUT'};
  if(id!=='a')await slow;
  return {ok:true,text:'WAIT'};
 }}));
 const c=createCommittee({members,clock:()=>clock});await c.probe({force:true});
 let first;
 const seen=new Promise(r=>first=r);
 const poll=()=>c.poll({system:'a',prompt:'s',parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:100,onProgress:first});
 const job=poll();const partial=await seen;a.equal(partial.votes.length,1);done();a.ok((await job).ok);
 timeout=true;await poll();await poll();const n=count;
 a.equal((await poll()).reason,'QUICK_COOLING');a.equal(count,n);
 clock+=60001;await poll();await poll();a.equal(count,n+1);
});
function harness(extra={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r333-test-'));
 const state={t:now+(extra.roll?899900:60000),packets:[],calls:0,orders:0};
 const frames=()=>Object.fromEntries(Object.entries({'5m':300000,'15m':900000,'1h':3600000,'4h':14400000}).map(([tf,ms])=>[tf,Array.from({length:64},(_,i)=>{
  const ot=Math.floor(state.t/ms)*ms-(64-i)*ms,base=100+i*.12;
  return {openTime:ot,closeTime:ot+ms-1,open:base,high:base+.9,low:base-.45,close:base+.1,volume:1500,quoteVolume:150000};
 })]));
 const px=frames()['15m'].at(-1).close;
 const book={bid:px,ask:px*1.0002,bq:5000,aq:2500};
 sp.writeConfig(root,{geriCekilmeR:0,commanderScan:true,test:true,live:false,committeeEnabled:true,entryMode:'MARKET',marginQuote:35,leverage:10,maxStopPct:.04});
 const service=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>state.t,autoTimers:false,testMode:()=>true,armed:()=>true,
  fetchUniverse:async()=>[{symbol:'STRKUSDT',quoteVolume:200e6,priceChangePercent:40}],
  fetchFrames:async()=>frames(),fetchBook:async()=>book,
  microstructureOf:async()=>({available:true,l2DepthUsd:40000,state:'NEUTRAL'}),
  committeeVote:async()=>null,
  commanderMarket:async sym=>{
   const analyses=Object.fromEntries(Object.entries(frames()).map(([tf,bars])=>[tf,engine.structure(bars,tf)]));
   analyses['15m'].liquiditySweep={side:'SHORT'};
   const packet=marketPacket({symbol:sym,frames:analyses,livePrice:px,microstructure:{available:true}});
   if(extra.roll&&state.calls++===0)state.t+=200;
   return packet;
  },
  jevCommander:async arg=>{state.packets.push(arg);return {ok:true,called:true,decision:'WAIT',reason:'STRUCTURE'}},
  transport:{_fetchJson:async(method,ep)=>{if(method!=='GET'||/order/i.test(ep))state.orders++;return {}}},
  ...extra.options
 });
 return {service,state,root,frames,book};
}
async function drain(){for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r))}
test('R333 crossing 15m rebuilds once and never sends old frame',async()=>{
 const {service,state}=harness({roll:true});
 try{
  await service.scanTick();await drain();
  a.equal(state.packets.length,1,JSON.stringify(service.status().telemetry.blocked));
  a.equal(state.packets[0].coreMarketPacket.coreFrames['15m'].asOf,now+900000-1);
  a.equal(state.orders,0);a.equal(service.status().telemetry.yenidenGonderim_MUM,1);
 }finally{service.stop()}
});
test('R333 queue survives a rejected head, pays only once for merged symbol and stops safely',async()=>{
 const {service,state,frames,book}=harness();
 const add=sym=>service._test.reviewWithCommander({sym,uRow:{sym,tier:'TOP6',rank:4,chg24:sym==='BADUSDT'?-2:42},frames:frames(),book,candidateAt:state.t});
 const busy=service._test.setCommanderBusy;
 try{
  busy(true);for(const sym of ['BADUSDT','AAAUSDT','BBBUSDT','AAAUSDT'])await add(sym);
  busy(false);service._test.komutanPostasiniIsle();await drain();
  a.deepEqual(state.packets.map(x=>x.sym),['AAAUSDT','BBBUSDT']);
  busy(true);await add('CCCUSDT');busy(false);service._test.komutanPostasiniIsle();service.stop();await drain();
  a.equal(state.packets.length,2);a.equal(state.orders,0);
 }finally{service.stop()}
});
test('R333 real serializer carries frozen pending votes, never stale committee; over budget cannot call',async()=>{
 const {service,state,root}=harness({options:{committeeVote:async({onPartial})=>{
  onPartial(sp.committeeSnapshot({votes:[{ok:true,member:'FREE:m',vote:{vote:'WAIT',why:'akış'}}],asked:4},['WAIT','SHORT'],4,true));
  return new Promise(()=>{});
 }}});
 try{
  await service.scanTick();const arg=state.packets[0];a.ok(arg);
  a.equal(arg.evidence.agents.committeeStatus,'PARTIAL');a.equal(arg.evidence.agents.committee.voters,1);
  fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');
  let calls=0,wire,bytes;
  const client=createJevClient({root,clock:()=>state.t,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,i)=>{
   calls++;bytes=Buffer.byteLength(i.body);wire=expandDecisionState(JSON.parse(i.body).state);
   return new Response(JSON.stringify({answers:{decision:{choice:'WAIT',confidence:.8,probabilities:{WAIT:.8}},reason:{choice:'EVIDENCE'}}}));
  }});
  arg.evidence.agents.mm=mm.brief(mm.measure(frame(),now,[spot(3460),spot(50)],null,now+600));
  const alt={canExecute:false,n:12,byTarget:{hold:{better:3,worse:9}},examples:[{sym:'EDENUSDT',stopGapUsd:5.08119,deltaByTargetR:{1:['STOP',-1.12346]}}]};
  arg.evidence.sameModeCases={LONG:{exitLearning:{alternatives:alt}}};
  const out=await client.sovereignSpartacusCommander(arg);
  a.deepEqual(wire.record.evidence.sameModeCases.LONG.exitLearning.alternatives,alt);
  a.equal(client.budgetStatus().costBreakdown.entry.calls,1);
  a.ok(wire,out.reason);a.equal(out.decision,'WAIT');a.equal(wire.record.evidence.agents.committeeStatus,'PARTIAL');
  a.equal(wire.record.evidence.agents.committee.votes[0].why,'akış');a.equal(wire.record.evidence.agents.mm.spot.state,'ALIGNED');
  a.ok(bytes<=MAX_BYTES);console.log('R333 fixture wire bytes',bytes,'limit',MAX_BYTES);
  arg.evidence.testPadding='x'.repeat(MAX_BYTES+1);
  const rejected=await client.sovereignSpartacusCommander(arg);a.equal(rejected.ok,false);a.equal(calls,1);
 }finally{service.stop()}
});
test('R333 stale observer retries before dispatch once, permanently stale stays blocked',async()=>{
 for(const recover of [false,true]){
  let reads=0;
  const obs={watch(){},stop(){},status(){return {}},record(){},read(){
   if(++reads===1||!recover)return {state:'STALE_OR_MISSING'};
   return mm.measure(frame(),now,[spot(3460),spot(50)],null,now+600);
  }};
  const {service,state}=harness({options:{mmObserver:obs}});
  try{
   await service.scanTick();await drain();
   a.equal(reads,2);a.equal(state.packets.length,+recover);
   if(recover)a.equal(state.packets[0].evidence.agents.mm.spot.state,'ALIGNED');
   a.equal(state.orders,0);
  }finally{service.stop()}
 }
});
test('R333 neutral missing committee is not a vote',async()=>{
 const {service,state}=harness({options:{committeeVote:async({onUnavailable})=>{onUnavailable('QUICK_COOLING');return null}}});
 try{
  await service.scanTick();a.equal(state.packets.length,1);
  const g=state.packets[0].evidence.agents;a.equal(g.committee,null);a.equal(g.committeeStatus,'QUICK_COOLING');a.equal(g.liveChecks.modelVotes,0);a.equal(g.liveChecks.authority,'OBSERVATIONS_ONLY_JEV_DECIDES');
  a.equal(state.orders,0);
 }finally{service.stop()}
});
test('R333 no dispatch when a queue entry expires during refresh',async()=>{
 const {service,state,frames,book}=harness({options:{fetchFrames:async()=>{state.t+=15001;return frames()}}});
 try{
  service._test.setCommanderBusy(true);
  await service._test.reviewWithCommander({sym:'AAAUSDT',uRow:{sym:'AAAUSDT',tier:'TOP6',rank:5,chg24:32},candidateAt:state.t,book,frames:frames()});
  service._test.setCommanderBusy(false);service._test.komutanPostasiniIsle();await drain();
  a.equal(service.status().telemetry.postaTazeVeriYok,1);a.equal(state.packets.length,0);a.equal(state.orders,0);
 }finally{service.stop()}
});
test('R333 radar refresh uses a new quote and cannot renew an expired print with book changes',async()=>{
 const sym='CKBUSDT',t=now+60000;
 const tick={symbol:sym,available:true,asOf:t-100,ageMs:100,bookAsOf:t-100,cvdAsOf:t-100,bid:.015,ask:.01501,
  orderFlow:{windows:{'30s':{buyRatio:.68,sellRatio:.32,priceMoveBps:28,trades:95},'3s':{buyRatio:.72,sellRatio:.28}},tradeClock:{fast:{buyRatio:.72,priceMoveBps:14},noiseBps20:6,intensityRatio:2.1}}};
 const input={sym,uRow:{rank:1,chg24:89.66},deriv:{oi:{delta5mPct:.65}}};
 let n=0;const stats={};
 const out=await sp.confirmRadar(input,()=>++n===1?{...tick,orderFlow:null,bookAsOf:t-200}:tick,()=>t,stats);
 a.equal(out.triggered,true);a.equal(stats.radarYeniTetik,1);
 const stale={...tick,cvdAsOf:t-11881};
 a.equal(await sp.nextArenaTick(sym,stale,()=>({...stale,bookAsOf:t-50}),async()=>{}),null);
 a.equal((await sp.nextArenaTick(sym,stale,()=>tick,async()=>{})).cvdAsOf,t-100);
});
test('R333 actual confidence threshold preserved with a positive EV and weak confidence',async()=>{
 const {service,state}=harness({options:{
  jevCommander:async()=>({ok:true,called:true,decision:'APPROVE',side:'LONG',p1R:.67,confidence:.01,reason:'FLOW'}),
  derivativesOf:async()=>({available:true,asOf:now+60000,oi:{delta5mPct:.4}})
 }});
 try{
  await service.scanTick();
  const d=service.status().recentDecisions[0];a.equal(d.reason,'SPARTACUS_NEGATIVE_EV');
  a.equal(d.detail.evFail,false);a.equal(d.detail.confFail,true);a.ok(d.detail.minConfidence>.01);
  a.ok(d.detail.evR>d.detail.minEv);a.equal(state.orders,0);
 }finally{service.stop()}
});
