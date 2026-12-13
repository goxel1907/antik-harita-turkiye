const test=require('node:test'), assert=require('node:assert/strict');
const {StreamingMarket}=require('../market'),{createKartalGoz}=require('../kartal-goz');
const {createSpartacus,writeConfig}=require('../spartacus');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const now=1797180060000, symbol='CFXUSDT';
const freshBook={symbol,bid:100,ask:100.01,receivedAt:now-20,exchangeAt:now-200};
const snap={symbol,available:false,asOf:now-50,bookAsOf:now-18379,cvdAsOf:now-120,orderFlow:{windows:Object.fromEntries([30,120].map(n=>[n+'s',{trades:25,buyRatio:.62,priceMoveBps:10,coverageMs:n*1000-500}]))}};
const see=(stream,verifiedBook)=>createKartalGoz()({symbol,now,stream,verifiedBook});
test('R301 independent timestamped quote recovers flow, never invents OFI or trade history',()=>{
 const r=see(snap,freshBook);
 assert.equal(r.windows['30s'].valid,true);assert.equal(r.windows['120s'].quoteAt,freshBook.exchangeAt);
 assert.equal(r.windows['30s'].quoteSource,'REST_BOOK');assert.equal(r.multiLevelBook.valid,false);
 const short=structuredClone(snap);short.orderFlow.windows['120s'].coverageMs=69122;
 assert.equal(see(short,freshBook).windows['120s'].valid,false);
 for(const bad of [{exchangeAt:null},{exchangeAt:now+1},{exchangeAt:now-5001},{receivedAt:now-7000},{bid:101},{symbol:'OTHERUSDT'}])
   assert.equal(see(snap,{...freshBook,...bad}).windows['30s'].valid,false);
 for(const bad of [{cvdAsOf:now-5001},{symbol:'OTHERUSDT'}])assert.equal(see({...snap,...bad},freshBook).windows['30s'].valid,false);
});
function feed(){
 const m=new StreamingMarket({WebSocketImpl:null,now:()=>now});m.ensureSymbol(symbol);
 const step=(i,extra={})=>m.ingest({e:'depthUpdate',s:symbol,E:now-4100+i*500,u:100+i,
 b:Array.from({length:20},(_,j)=>[100-j*.01,10+i]),a:Array.from({length:20},(_,j)=>[100.01+j*.01,10]),...extra});
 return {m,step};
}
test('R301 sequenced partial depth provides labelled alternative, independent of stale L1',()=>{
 const {m,step}=feed();for(let i=0;i<=8;i++)step(i);
 const z=m.snapshot(symbol,now);assert.ok(!z.bookAsOf);assert.ok(!z.level1Ofi.windows['5s'].available);
 const result=see({...z,cvdAsOf:snap.cvdAsOf,orderFlow:snap.orderFlow});
 assert.equal(result.windows['30s'].valid,true);assert.equal(result.windows['30s'].quoteSource,'WS_DEPTH20');
 assert.equal(result.multiLevelBook.valid,true);assert.equal(result.multiLevelBook.ofiSource,'WS_DEPTH20');
 assert.equal(result.multiLevelBook.ofi5s,1);
 step(9,{E:now-10,u:101});assert.equal(m.snapshot(symbol,now).depthAsOf,now-100);
 assert.equal(see(m.snapshot(symbol,now+6000)).multiLevelBook.valid,false);
});
test('R301 short, malformed, future or unsequenced histories cannot generate a confirmed book',()=>{
 for(const extra of [{u:42},{b:[[100,10]]},{E:now+1},{b:Array(20).fill([101,10])},{u:null}]){
   const {m,step}=feed();for(let i=0;i<=8;i++)step(i,extra);
   assert.equal(see(m.snapshot(symbol,now),freshBook).multiLevelBook.valid,false);
 }
});
test('R301 scanner overlaps at most two market reads, rejects wide spreads before candles and keeps cursor order',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r301-scan-'));
 writeConfig(root,{enabled:true,test:true,live:false,commanderScan:true,jevEnabled:true,committeeEnabled:false});
 const syms=['CFXUSDT','LITUSDT','SHELLUSDT','DATAIPUSDT','ETHUSDT'];let active=0,peak=0,calls=[];
 const sp=createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,armed:()=>true,testMode:()=>true,
 fetchUniverse:async()=>syms.map((sym,i)=>({sym,symbol:sym,rank:i+1,tier:'TOP6',quoteVolume:1e8,lastPrice:100})),
 fetchBook:async s=>({...freshBook,bq:1000,aq:1000,ask:s===syms[2]?105:100.01}),
 fetchFrames:async s=>{calls.push(s);peak=Math.max(peak,++active);await new Promise(r=>setTimeout(r,12));active--;return null}});
 const r=await sp.scanTick();assert.equal(r.ok,true,r.error);assert.deepEqual(calls,syms.filter(s=>s!==syms[2]));assert.equal(peak,2);
});

test('R301 aligned exchange clock and local snapshot expiry stay independent',()=>{
 const {m,step}=feed();
 for(let i=0;i<=8;i++)step(i,{E:now-5800+i*500});
 m.eventLag.ms=1500;
 const z=m.snapshot(symbol,now), kg=see(z);
 assert.equal(kg.multiLevelBook.ofiSource,'WS_DEPTH20');
 assert.equal(kg.multiLevelBook.depthAt,now-1800);
 assert.equal(createKartalGoz()({symbol,now:now+1100,stream:z}).multiLevelBook.valid,false);
 assert.equal(see({...z,symbol:'MISMATCHUSDT'}).multiLevelBook.valid,false);
 const ws={...z,available:true,asOf:now-100,bookAsOf:now-150,spreadBps:2,
   level1Ofi:{windows:{'5s':{available:true,coverageMs:3000,transitions:6,normalizedOfi:-.72}}}};
 assert.equal(see(ws,freshBook).multiLevelBook.ofi5s,-.72);
 assert.equal(see(ws,freshBook).multiLevelBook.ofiSource,'WS_BOOKTICKER');
});
test('R301 paired scans share only a current bulk quote, never a forced refresh',async()=>{
 const txt=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
 const code=txt.slice(txt.indexOf('let spBulkBook='),txt.indexOf('async function spartacusFetchFrames'));
 let bulk=0,single=0,at=100000;
 const fetch=async url=>{
   if(url.includes('?symbol=')){single++;return {ok:true,json:async()=>({symbol,bidPrice:'100',askPrice:'101',time:at})}}
   if(++bulk>1)throw Error('expired');
   return {json:async()=>[symbol,'LITUSDT'].map(symbol=>({symbol,bidPrice:'100',askPrice:'100.01',time:at}))};
 };
 const read=require('node:vm').runInNewContext(code+';spartacusFetchBook',{fetch,AbortSignal,Date:{now:()=>at},parseSpartacusBookTicker:require('../spartacus').parseSpartacusBookTicker});
 const both=await Promise.all([read(symbol),read('LITUSDT')]);
 assert.equal(bulk,1);assert.equal(both[1].ask,100.01);assert.equal(single,0);
 assert.equal((await read(symbol,{fresh:true})).ask,101);assert.equal(single,1);
 at+=5000;assert.equal((await read(symbol)).ask,101);assert.equal(single,2);
});
