'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const sp=require('../spartacus'),mm=require('../microstructure-state');
const now=1800000000000;
test('R334 volatile radar rotates equally without lowering pulse, top3 or entry requirements',()=>{
 const pool=['TOP6','ADAY','ADAY','ADAY','VOLATIL','VOLATIL'].map((tier,i)=>({u:{tier,sym:i+'USDT'},peakScore:90-i}));
 const turns=[0,1,2,3].map(i=>sp.fairRadar(pool,i).map(p=>p.u.sym));
 a.deepEqual(turns.map(x=>x[0]),['0USDT','4USDT','0USDT','5USDT']);
 for(const t of turns){a.equal(new Set(t).size,5);a.ok(['0USDT','1USDT','2USDT','4USDT','5USDT'].every(k=>t.includes(k)))}
 a.equal(sp.fairRadar(pool.slice(0,4),1).length,3);
 a.equal(pool[4].u.tier,'VOLATIL');
});
test('R334 new book alone cannot confirm a vanished signal on an unchanged tape',async()=>{
 const p={symbol:'A',cvdAsOf:10,bookAsOf:9};let n=0;
 const tick=await sp.nextArenaTick('A',p,()=>({symbol:'A',cvdAsOf:++n===1?10:11,bookAsOf:11}),async()=>{},true);
 a.equal(tick.cvdAsOf,11);
 for(const s of [{...p,bookAsOf:15},{...p,cvdAsOf:14,bookAsOf:6},{...p,symbol:'B',cvdAsOf:15}]){
  a.equal(await sp.nextArenaTick('A',p,()=>s,async()=>{},true),null);
 }
});
test('R334 rejects changed side, trigger, agent, future and stale on repeat',()=>{
 const orig={sym:'A',agent:'AA',side:'LONG',trigger:'UP',triggered:true,at:now};
 for(const x of [{side:'SHORT'},{agent:'X'},{trigger:'Z'},{at:now+1},{at:now-15001},{sym:'B'}])a.equal(sp.arenaReviewSignal(orig,{...orig,...x},now),null)
});
function socketRig(){
 let t=now,all=[];
 class Socket{
  constructor(){all.push(this);this.readyState=0;this.handlers={};this.sent=[]}
  send(b){this.sent.push(JSON.parse(b))}
  close(){this.readyState=3;this.handlers.close()}
  addEventListener(k,f){this.handlers[k]=f}
  open(){this.readyState=1;this.handlers.open()}
  msg(x){this.handlers.message({data:JSON.stringify(x)})}
  quote(u,b=1){this.msg({stream:'aausdt@bookTicker',data:{s:'AAUSDT',u,b,a:b+.1}})}
 }
 const observer=mm.createObserver({clock:()=>t,states:new Map(),Socket});
 observer.watch(['AAUSDT','BBUSDT']);observer.pollSpot();
 return {observer,all,advance:ms=>{t+=ms;observer.pollSpot()}};
}
test('R334 spot rejects error ack, reconnects, no late messages from old session',()=>{
 const {observer:o,all,advance}=socketRig();
 try{
  const s=all[0];s.open();a.equal(o.status().spotConfirmed,0);
  s.msg({id:s.sent[0].id,code:2,msg:'invalid'});
  a.equal(o.status().spotAckErrors,1);
  advance(16000);a.equal(all.length,2);s.quote(123);
  const fresh=all[1];fresh.open();fresh.msg({id:fresh.sent[0].id,result:null});a.equal(o.status().spotConfirmed,2);
  a.equal(o.status().readySpot,0);fresh.quote(40);a.equal(o.status().readySpot,1);
  advance(800);fresh.quote(39);a.equal(o.status().readySpot,0);
  fresh.quote(40);a.equal(o.status().readySpot,0);
  fresh.quote(41);a.equal(o.status().readySpot,1);
 }finally{o.stop()}
});
test('R334 spot missing ack and silent single symbol repaired with bounded requests',()=>{
 const {observer:o,all,advance}=socketRig();
 try{
  const s=all[0];s.open();advance(6500);a.equal(o.status().spotAckTimeouts,1);
  advance(10000);const ws=all[1];ws.open();ws.msg({id:ws.sent[0].id,result:null});
  advance(5000);ws.quote(1);advance(5100);ws.quote(2);advance(2500);
  a.ok(ws.sent.some(x=>x.method==='SUBSCRIBE'&&x.params.length===2&&x.params[0]==='bbusdt@bookTicker'));
  a.equal(ws.sent.length,2);
 }finally{o.stop()}
});
test('R334 spot silence watchdog does not let old prices survive or reconnect after stop',()=>{
 const {observer:o,all,advance}=socketRig();
 try{const s=all[0];s.open();s.msg({id:s.sent[0].id,result:null});s.quote(1);
  advance(21000);a.equal(o.status().readySpot,0);a.equal(all.length,2);
  o.stop();advance(60000);a.equal(all.length,2)
 }finally{o.stop()}
});

const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {marketPacket}=require('../jev-market-packet'),engine=require('../engine');
function harness(extra={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r334-test-'));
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
const universe=async()=>['AABUSDT','BBCUSDT','DDDUSDT','EEEUSDT','FFFUSDT','GGGUSDT'].map((symbol,i)=>({symbol,quoteVolume:2e8,priceChangePercent:42-i,rank:i+1,tier:'TOP6'}));
test('R334 burst while busy does not fan out one scan into six requests',async()=>{
 const {service,state}=harness({options:{fetchUniverse:universe}});
 try{
  service._test.setCommanderBusy(true);
  a.equal((await service.scanTick()).ok,true);
  const t=service.status().telemetry;
  a.equal(t.posta_added,1);a.equal(t.postaTaramaSirada,1);
  a.ok(service._test.mailbox().args._scanTicket.remaining.length>=2);
  service._test.setCommanderBusy(false);service._test.komutanPostasiniIsle();await drain();
  a.equal(state.packets.length,1);a.equal(state.orders,0);
  a.equal(service._test.mailbox(),null);
 }finally{service.stop()}
});
test('R334 rejected head hands off once, original scan deadline never renewed',async()=>{
 const {service,state}=harness({options:{fetchUniverse:universe}});
 try{
  service._test.setCommanderBusy(true);await service.scanTick();
  const msg=service._test.mailbox(),first=msg.args.sym;
  msg.args.uRow.chg24=-1;
  service._test.setCommanderBusy(false);service._test.komutanPostasiniIsle();await drain();
  a.equal(state.packets.length,1);a.notEqual(state.packets[0].sym,first);
  a.equal(service.status().telemetry.postaAlternatif_added,1);
  a.equal(state.orders,0);
 }finally{service.stop()}
});
test('R334 expired scan alternatives cannot send or promote an aged review',async()=>{
 const {service,state}=harness({options:{fetchUniverse:universe}});
 try{
  service._test.setCommanderBusy(true);await service.scanTick();
  state.t+=15001;service._test.setCommanderBusy(false);service._test.komutanPostasiniIsle();await drain();
  a.equal(state.packets.length,0);a.equal(state.orders,0);
  a.equal(service.status().telemetry.komutanMesgulDusen,1);
 }finally{service.stop()}
});

test('R334 a regular scan cannot overwrite a valid live pulse in the queue',()=>{
 const m=sp.commanderQueue(15000);
 const sig={sym:'XUSDT',triggered:true,side:'LONG',at:now,agent:'A',trigger:'B'};
 a.equal(m.put({sym:sig.sym,arenaSignal:sig},now,now),'added');
 a.equal(m.put({sym:sig.sym},now+1,now+1),'covered');
 a.equal(m.take().args.arenaSignal,sig);
});
test('R334 duplicate radar reads join only the same minute, forced evidence fetch stays independent',async()=>{
 const text=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const code=text.slice(text.indexOf('async function spartacusFetchFrames('),text.indexOf('const {buildMarketMakerEvidence}'));
 let t=now+59000,n=0,unlock;
 const gate=new Promise(r=>unlock=r);
 const scope={Date:{now:()=>t},spFrameCache:new Map(),spHtfCache:new Map(),expectedFrameClose:sp.expectedFrameClose,AbortSignal,
 fetch:async()=>{n++;await gate;return {ok:false}}};
 require('node:vm').runInNewContext(code+';this.run=spartacusFetchFrames;',scope);
 const a1=scope.run('AAAUSDT'),a2=scope.run('AAAUSDT');
 a.equal(n,7);const a3=scope.run('AAAUSDT',{fresh:true});a.equal(n,14);
 t+=2000;const a4=scope.run('AAAUSDT');a.equal(n,21);unlock();
 const results=await Promise.all([a1,a2,a3,a4]);
 a.equal(results[0],results[1]);a.notEqual(results[1],results[2]);a.notEqual(results[1],results[3]);
 await scope.run('AAAUSDT');a.equal(n,28);
});
test('R334 disabled provider is counted without treating an unsent packet as an answer or order',async()=>{
 const {service,state}=harness({options:{jevCommander:async()=>({called:false,ok:false,reason:'JEV_CREDIT_COOLDOWN'})}});
 try{
  await service.scanTick();await drain();
  const t=service.status().telemetry;
  a.equal(t.jevKrediBekleme,1);a.equal(t.jevEntryCalls,0);a.equal(t.entriesOpened,0);a.equal(state.orders,0);
 }finally{service.stop()}
});

test('R334 timer releases while JEV is pending, one commander remains and stop fences a late approval',{timeout:3000},async()=>{
 let enter,release;
 const started=new Promise(r=>enter=r),wait=new Promise(r=>release=r);
 const {service,state,frames,book}=harness({options:{jevCommander:async x=>{
   state.packets.push(x);enter();await wait;
   return {called:true,ok:true,decision:'APPROVE',side:'LONG',p1R:.85,confidence:.99};
 }}});
 const row=sym=>({sym,ev:sp.evaluateCandidate({sym,frames:frames(),ticker:{symbol:sym,priceChangePercent:42,lastPrice:book.bid},cfg:sp.DEFAULT_CFG,now:state.t}),uRow:{sym,rank:4,chg24:42,tier:'TOP6'},frames:frames(),book,candidateAt:state.t});
 try{
  a.equal(await service._test.radarSubmit({...row('AAAUSDT'),uRow:{chg24:-1}},true),false);
  const x=service._test.radarSubmit(row('AAAUSDT'),true);
  a.equal(await x,true,service.status().lastError);await started;
  await service._test.radarSubmit(row('BBBUSDT'),true);
  a.equal(state.packets.length,1);a.equal(service._test.mailbox().args.sym,'BBBUSDT');
  service.stop();release();await drain();
  a.equal(state.orders,0);a.equal(state.packets.length,1);
  a.equal(service.status().telemetry.jevYanitOturumDegisti,1);
 }finally{release();service.stop()}
});
