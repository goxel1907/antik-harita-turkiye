'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs');
const rate=require('../binance-rate-limit'),mm=require('../microstructure-state'),market=require('../market');
const sym='PUMPUSDT',tick=()=>new Promise(resolve=>setImmediate(resolve));
const bars=n=>Array.from({length:n},(_,i)=>[i]);
test('R339 order > account > focused spot > commander > scan, public counters intact',async()=>{
 const before=process.env.BINANCE_REST_MAX_CONCURRENT;process.env.BINANCE_REST_MAX_CONCURRENT='1';rate.resetForTests();
 try{
 const first=await rate.acquire({path:'/a'}),order=[];
 const add=(kind,priority)=>rate.acquire({path:'/b',kind,priority}).then(v=>{order.push(priority||kind);v.release()});
 const waiting=[add('PUBLIC'),add('PUBLIC','REVIEW'),add('PUBLIC','SPOT'),add('LIVE_READ'),add('LIVE_WRITE')];
 first.release();await Promise.all(waiting);
 a.deepEqual(order,['LIVE_WRITE','LIVE_READ','SPOT','REVIEW','PUBLIC']);
 const s=rate.status();a.equal(s.publicRequests1m,4);a.equal(s.active,0);a.equal(s.queued,0);a.equal(s.reviewTiming.REVIEW.count,1)
 }finally{if(before==null)delete process.env.BINANCE_REST_MAX_CONCURRENT;else process.env.BINANCE_REST_MAX_CONCURRENT=before;rate.resetForTests()}
});
test('R339 shared candles use the same bounded epoch, preserve requested lengths and isolate symbols',async()=>{
 const requested=[],batch={at:Date.now(),reads:new Map()};
 const get=async(base,path)=>{const p=new URL(path,base).searchParams;requested.push(p);return {data:bars(+p.get('limit')),requestedAt:batch.at+50}};
 for(const tf of ['5m','15m','1h','4h','1d']){
  const n=tf==='15m'?180:72;
  const [m,g]=await Promise.all([market.reviewFrame(sym,tf,n,batch,get),market.reviewFrame(sym,tf,80,batch,get)]);
  a.equal(m.data.length,n);a.equal(g.data.length,80);a.deepEqual(g.data.at(-1),m.data.at(-1));a.equal(m.requestedAt,batch.at-1);
 }
 a.equal(requested.length,5);a.ok(requested.every(p=>+p.get('endTime')===batch.at-1));
 await market.reviewFrame('ETHUSDT','5m',80,batch,get);a.equal(requested.length,6);
 await market.reviewFrame(sym,'5m',80,{at:batch.at+1,reads:new Map()},get);a.equal(requested.length,7);
});
test('R339 incomplete source fails closed and retry has a clean slot',async()=>{
 const b={at:Date.now(),reads:new Map()};let n=0;
 const get=async()=>({data:++n===1?null:bars(80),requestedAt:b.at});
 await a.rejects(market.reviewFrame(sym,'5m',80,b,get));a.equal((await market.reviewFrame(sym,'5m',80,b,get)).data.length,80);a.equal(n,2);
});
test('R339 actual Goxel reader shares five matching frames and preserves four independent flow reads',async()=>{
 const src=fs.readFileSync(require.resolve('../live-controller'),'utf8'),i=src.indexOf('async function gxScreens(');
 const body=src.slice(i,src.indexOf('const advisorCache=',i));
 let hits=0,flows=0;const tr={_fetchJson:async()=>{flows++;return null}};
 const read=Function('transport','finite','IZ','TB','KESIF','gxHtf','reviewFrame',body+';return gxScreens')(tr,()=>0,{}, {FETCH:{m5:80,m15:80,h1:80,h4:80,d1:80}},{packet:x=>x.k},new Map(),async()=>{hits++;return {data:bars(80)}});
 const b={at:Date.now(),reads:new Map()},r=await read(sym,b.at,b);
 a.equal(hits,5);a.equal(flows,4);a.equal(r.pk.m15.length,80)
});
test('R339 focus sticks for reference, commander preempts, timer never refreshes a stale price',async()=>{
 let t=100000;const keys=[];
 const o=mm.createObserver({clock:()=>t,states:new Map(),spotDepth:async k=>{keys.push(k);return {requestedAt:t,data:{lastUpdateId:1,bids:[[1,1]],asks:[[2,1]]}}}});
 try{o.watch([sym,'ETHUSDT']);o.focus(sym);await tick();t+=600;o.focus('ETHUSDT');await tick();a.ok(!keys.includes('ETHUSDT'));
 t+=600;o.focus('ETHUSDT',true);await tick();a.equal(keys.at(-1),'ETHUSDT')
 }finally{o.stop()}
});
test('R339 queue expiry classified, no instant retry, recovery without 2.5s gap',async()=>{
 let t=100000,n=0;const o=mm.createObserver({clock:()=>t,states:new Map(),spotDepth:async k=>{n++;throw Object.assign(Error(),{code:'BINANCE_REST_QUEUE_TIMEOUT'})}});
 try{o.watch([sym]);o.focus(sym,true);await tick();t+=100;o.focus(sym,true);await tick();a.equal(n,1);t+=600;o.focus(sym,true);await tick();
 a.equal(n,2);a.equal(o.status().restFailures.QUEUE,2)
 }finally{o.stop()}
});
test('R339 429 remains on hold, no escalation around rate guards',async()=>{
 let t=100000,n=0;const o=mm.createObserver({clock:()=>t,states:new Map(),spotDepth:async()=>{n++;throw Object.assign(Error(),{status:429})}});
 try{o.watch([sym]);o.focus(sym,true);await tick();t+=59999;o.focus(sym,true);await tick();a.equal(n,1);a.equal(o.status().restFailures.RATE,1)}finally{o.stop()}
});
test('R339 repeated three-second pairing does not recompute full microstructure',async()=>{
 let t=100000,runs=0;
 const trades=[];trades.filter=function(...args){runs++;return Array.prototype.filter.apply(this,args)};
 const state={bookHistory:[],trades};const o=mm.createObserver({clock:()=>t,states:new Map([[sym,state]]),spotDepth:async()=>({requestedAt:t,data:{lastUpdateId:1,bids:[[1,1]],asks:[[2,1]]}})});
 try{o.watch([sym]);for(const at of [100000,103000]){t=at;state.book={at,bid:1,ask:2};state.bookHistory.push(state.book);o.focus(sym,true);await tick()}
 mm.measure(state,t,[]);const base=runs;runs=0;const p=o.read(sym);a.equal(p.spot.feed,'REST_DEPTH5');a.equal(runs,base);a.equal(p.canExecute,false);
 }finally{o.stop()}
});
test('R339 bounded tasks do not lose or reorder failed derivative observations',async()=>{
 let active=0,max=0;
 const out=await market.reviewSettled([1,2,3,4,5],2,async v=>{active++;max=Math.max(active,max);await tick();active--;if(v===2)throw Error('missing');return v});
 a.equal(max,2);a.deepEqual(out.map(v=>v.value),[1,undefined,3,4,5]);a.equal(out[1].status,'rejected');
});

test('R339 commander CVD fallback competes with reviews, not background',async()=>{
 let args;await market.preloadCvd({commander:true},{},sym,123,async(...x)=>{args=x});a.deepEqual(args,[sym,123,true]);
});
test('R339 one eligible slow voter cannot indefinitely hide a cooled second, all time limits still apply',async()=>{
 let now=1000000,calls=[];const c=require('../model-committee').createCommittee({clock:()=>now,members:['a','b'].map(id=>({id,call:async x=>{
  if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};
  calls.push(id);return id==='a'||now>=1030000?{ok:true,text:'WAIT'}:{ok:false,reason:'TIMEOUT'}
 }}))});await c.probe({force:true});
 const run=()=>c.poll({prompt:'x',system:'s',size:2,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:7000,onProgress:()=>{},fastReview:true});
 await run();await run();calls=[];now+=29999;await run();a.deepEqual(calls,['a']);calls=[];now+=1;await run();a.deepEqual(calls.sort(),['a','b']);
});