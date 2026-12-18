'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {measure,guard,brief}=require('../microstructure-state');
const {StreamingMarket}=require('../market');
const {createJevClient}=require('../jev-decision');
test('R331 JEV receives the actual paired or explicitly absent context, without granting an order',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'r331-fake-'));
 fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');
 let wire;
 const client=createJevClient({root,clock:()=>now+640,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,i)=>{
  wire=JSON.parse(i.body);
  return new Response(JSON.stringify({answers:{decision:{choice:'WAIT',confidence:.8,probabilities:{WAIT:.8}},reason:{choice:'EVIDENCE'}}}));
 }});
 for(const spots of [[spot(3020,9),spot(55)],[]]){
  wire=null;
  const mm=brief(measure(frame(),now,spots,null,now+640));
  const out=await client.sovereignSpartacusCommander({sym:'ZILUSDT',plans:[{side:'LONG',px:100,stopPx:99}],
    evidence:{agents:{mm},snapshotId:'ZILUSDT:'+spots.length}});
  assert.ok(wire,out.reason);assert.deepEqual(wire.state.record.evidence.agents.mm,JSON.parse(JSON.stringify(mm)));
  assert.equal(out.decision,'WAIT');assert.ok(Buffer.byteLength(JSON.stringify(wire))<48000);
 }
});
const {createObserver}=require('../microstructure-state');
const {tetikAkisYasi}=require('../spartacus');
test('R331 snapshot with missing or future trade age is not a renewed trigger',()=>{
 const s={ageMs:80,asOf:10000,bookAsOf:10000,cvdAsOf:9960};
 assert.equal(tetikAkisYasi(s).tradeAgeMs,120);
 assert.equal(tetikAkisYasi({...s,cvdAsOf:10100}).ok,false);
 assert.equal(tetikAkisYasi({...s,cvdAsOf:1000,cvdAgeMs:10}).ok,false);
 assert.equal(tetikAkisYasi({...s,cvdAgeMs:6000}).ok,false);
 for(const cvdAgeMs of [null,-1,5001]){
  assert.equal(tetikAkisYasi({ageMs:20,asOf:10000,bookAsOf:9990,cvdAgeMs}).ok,false);
 }
});
test('R331 catalogue does not fabricate spot availability and expires',async()=>{
 let clock=now;
 const obs=createObserver({states:new Map([['ZILUSDT',frame()]]),clock:()=>clock,alignedNow:x=>x-640,
   spotCatalog:async()=>({symbols:Array.from({length:200},(_,i)=>({symbol:'A'+i+'USDT',status:'TRADING',isSpotTradingAllowed:true}))})});
 try{
  obs.watch(['ZILUSDT']);await new Promise(r=>setImmediate(r));
  const p=obs.read('ZILUSDT',now+640);
  assert.equal(p.spot.reason,'NO_SPOT_PAIR');assert.equal(p.spot.spotBps,null);
  clock+=3600001;
  assert.equal(obs.read('ZILUSDT',now+640).spot.reason,'NO_FRESH_SPOT');
 }finally{obs.stop()}
});
const now=1800000000000;
const q=(age,price=10,lag=640)=>({at:now-age,receivedAt:now-age+lag,bid:price,ask:price+.01,bidQty:4,askQty:5});
function frame(){return {book:q(80),bookHistory:[q(80)],depthBestHistory:[q(3080,9),q(80)],trades:[],nearDepth:[]}}
const spot=(age,price=10)=>({...q(age,price),at:now+640-age,source:'DEPTH5',seq:10000-age});
const pair=(t,s)=>measure(t,now,s,null,now+640).spot;
test('R331 sparse ticker uses a complete independent depth pair without writing OFI',()=>{
 const t=frame(),before=JSON.stringify(t);
 const p=pair(t,[spot(3020,9),spot(55)]);
 assert.equal(p.state,'ALIGNED');assert.equal(p.perpSource,'DEPTH20');assert.equal(p.gapBps,0);
 assert.equal(JSON.stringify(t),before);
});
test('R331 find closest valid receipt pair, never mix ticker and depth endpoints',()=>{
 const t=frame();t.bookHistory=[q(3440),q(410)];t.depthBestHistory=[];
 const a=pair(t,[spot(3440),spot(3010),spot(410),spot(15)]);
 assert.equal(a.state,'ALIGNED');assert.equal(a.skewMs,0);
 t.bookHistory=[q(3080)];t.depthBestHistory=[q(80)];
 assert.equal(pair(t,[spot(3080),spot(80)]).state,'UNAVAILABLE');
});
test('R331 stale, future, crossed, delayed and skewed samples stay unknown',()=>{
 for(const bad of [q(3600),q(2999),{...q(3050),ask:1},q(3050,10,1700)]){
  const t=frame();t.depthBestHistory[0]=bad;
  assert.equal(pair(t,[spot(3050),spot(60)]).state,'UNAVAILABLE');
 }
 const t=frame();
 for(const a of [[spot(3080),spot(-10)],[spot(3080),spot(440)],[],[spot(3751),spot(10)]]){
  const p=pair(t,a);assert.equal(p.state,'UNAVAILABLE');assert.ok(p.reason);
 }
});
test('R331 spot missing never grants or vetoes an order and tape silence is explicit',()=>{
 const p=measure(frame(),now,[],null,now+640);
 assert.equal(brief(p).tradeState,'NO_RECENT_PRINT'); assert.equal(p.canExecute,false);
 assert.equal(guard({...p,LONG:{phase:'WATCH'},SHORT:{phase:'WATCH'}},'LONG'),null);
});
test('R331 trade subscriptions are partitioned and have independent connection age',()=>{
 const m=new StreamingMarket({WebSocketImpl:null,now:()=>now,publicShardSize:2,tradeShards:true});
 m.ensureSymbols(['BTCUSDT','ETHUSDT','ZILUSDT','INITUSDT','EIGENUSDT']);
 const c=Object.values(m.channels).filter(x=>x.streams.includes('aggTrade'));
 assert.equal(c.length,3);assert.ok(c.every(x=>x.symbols.size<=2));
 assert.equal(new Set(c.flatMap(x=>[...x.symbols])).size,5);
 assert.equal(m.tradeChannel('EIGENUSDT'),c[2]);
});
test('R331 delayed WS packets and REST recovery never double count or extend event age',()=>{
 const m=new StreamingMarket({WebSocketImpl:null,now:()=>now,tradeShards:true,publicShardSize:2});
 const sym='BTCUSDT',t=m.ensureSymbol(sym);
 const row=(a,T)=>({s:sym,e:'aggTrade',E:T,a,T,p:'100',q:'3',m:false});
 m.ingest(row(1,now-9000));
 const fill=[row(2,now-6000),row(3,now-400)];
 for(const rows of [[row(3,now-500)],[{...fill[0],s:'ETHUSDT'},fill[1]],[fill[0],row(3,now+1)],[row(2,now-6001)],[fill[0],{...fill[1],m:undefined}]]){
  assert.equal(m.recoverTape(sym,rows,now),false);
 }
 assert.equal(m.recoverTape(sym,fill,now),true);
 m.ingest(fill[1]);assert.equal(t.trades.length,3);assert.equal(t.tradeAt,now-400);
 assert.equal(m.snapshot(sym,now).cvdAgeMs,400);
 assert.equal(m.recoverTape(sym,fill,now),false);
});
