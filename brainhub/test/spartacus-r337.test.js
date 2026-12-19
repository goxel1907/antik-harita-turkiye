'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const study=require('../spartacus-exit-lessons'),mm=require('../microstructure-state');
const {createCommittee}=require('../model-committee');
const start=Date.UTC(2026,11,16,10),f={sym:'EDENUSDT',last:start+33000,minute:start,readyAt:start+61*60000};
test('R337 older history routes to verified archive, never substitutes the whole closing candle',async()=>{
 const routes=[];
 const h=await study.history(f,async u=>{routes.push(new URL(u).pathname);return new Response('[]')},
   {now:start+3*86400000,archive:async x=>{a.equal(x.last,f.last);return [[x.last+1,1]]}});
 a.deepEqual(routes,['/fapi/v1/klines']);a.deepEqual(h.tail,[[f.last+1,1]]);a.equal(h.archive,true);
});
test('R337 exchange -4166 falls back once, rate limit never fans out',async()=>{
 let hits=0;const opts={now:f.readyAt,archive:async()=>{hits++;return []}};
 const get=status=>async u=>u.includes('/klines')?new Response('[]'):new Response('{"code":-4166}',{status});
 await study.history(f,get(400),opts);a.equal(hits,1);
 await a.rejects(()=>study.history(f,get(429),opts),/RATE_LIMIT/);a.equal(hits,1);
});
test('R337 archive rejects tampering, missing ID range and unsorted timestamps',async()=>{
 const zip=Buffer.from('bad archive');
 await a.rejects(()=>study.extractTail(zip,'0'.repeat(64),f),/ARCHIVE_CHECKSUM/);
 const line=(i,t)=>[i,1,2,3,4,t,'true'].join(',');
 a.throws(()=>study.archiveRows([line(1,f.last),line(3,f.last+1)],f),/INCOMPLETE/);
 a.throws(()=>study.archiveRows([line(1,f.last+2),line(2,f.last+1)],f),/INCOMPLETE/);
 a.deepEqual(study.archiveRows([line(1,f.last),line(2,f.last+1),line(3,start+60000)],f),[[f.last+1,1]]);
});
test('R337 committee cooldown recovery rotates a bounded independent member without changing global cooldown',async()=>{
 let t=start,slow=true,count=0;const asks=[];
 const c=createCommittee({clock:()=>t,members:['a','b','c'].map(id=>({id,call:async x=>{
 if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};
 asks.push([id,x.fastReview]);count++;return slow?{ok:false,reason:'TIMEOUT'}:{ok:true,text:'WAIT'};
 }}))});
 await c.probe({force:true});const poll=()=>c.poll({prompt:'x',system:'s',size:3,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:4500,onProgress:()=>{},fastReview:true});
 await poll();await poll();const n=count;
 await poll();a.equal(count,n);t+=31000;slow=false;
 const res=await poll();a.equal(count,n+1);a.equal(res.votes[0].ok,true);a.equal(asks.at(-1)[1],true);
});
test('R337 independent spot history survives primary ACK loss, rejects pre-ack, old and cross-symbol packets',()=>{
 let t=start;const conns=[];
 class Socket{
   constructor(){conns.push(this);this.cb={};this.readyState=0}
   addEventListener(k,fn){this.cb[k]=fn}open(){this.readyState=1;this.cb.open()}
   send(s){this.msg=JSON.parse(s)}close(){this.readyState=3}
   quote(n,sym='edenusdt'){this.cb.message({data:JSON.stringify({stream:sym+'@depth5@100ms',data:{lastUpdateId:n,bids:[['1','1']],asks:[['1.01','1']]}})})}
   ack(){this.cb.message({data:JSON.stringify({id:this.msg.id,result:null})})}
 }
 const o=mm.createObserver({states:new Map(),Socket,backupSocket:Socket,clock:()=>t});
 try{o.watch(['EDENUSDT']);o.pollSpot();a.equal(conns.length,2);const [p,b]=conns;p.open();b.open();
 b.quote(1);a.equal(o.status().backupAccepted,0);b.ack();b.quote(2,'xxusdt');b.quote(2);
 t+=6500;b.quote(3);o.pollSpot();a.equal(o.status().spotAckTimeouts,1);a.equal(o.status().backupAccepted,2);
 t+=800;b.quote(2);a.equal(o.status().readySpot,0);b.quote(4);a.equal(o.status().readySpot,1);
 }finally{o.stop()}
});

test('R337 backup aligns only independent paired endpoints, never revives stale quotes',()=>{
 let t=start;const conns=[];
 class Socket{
  constructor(){conns.push(this);this.cb={};this.readyState=0}
  addEventListener(k,fn){this.cb[k]=fn}close(){}
  send(s){this.cb.message({data:JSON.stringify({id:JSON.parse(s).id,result:null})})}
  quote(n){this.cb.message({data:JSON.stringify({stream:'edenusdt@depth5@100ms',data:{lastUpdateId:n,bids:[['1','1']],asks:[['1.01','1']]}})})}
 }
 const q=at=>({at,receivedAt:at,bid:1,ask:1.01,bidQty:20,askQty:20});
 const state={book:q(start+3000),bookHistory:[q(start),q(start+3000)],trades:[],nearDepth:[]};
 const o=mm.createObserver({states:new Map([['EDENUSDT',state]]),Socket,backupSocket:Socket,clock:()=>t});
 try{
   o.watch(['EDENUSDT']);o.pollSpot();const b=conns[1];b.readyState=1;b.cb.open();b.quote(10);t+=3000;b.quote(11);
   const x=o.read('EDENUSDT');a.equal(x.spot?.state,'ALIGNED');a.equal(x.spot.feed,'DEPTH5_BACKUP');
   t+=800;a.notEqual(o.read('EDENUSDT').spot?.state,'ALIGNED');
 }finally{o.stop()}
});
test('R337 free advisory fast path retains full input, rejects paid routes and aborts slow calls softly',async()=>{
 const {createOpenRouterFreeWorker}=require('../openrouter-free-worker');
 let seen;
 const w=createOpenRouterFreeWorker({apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,o)=>{
   if(!o.body)return new Response('{}');seen=JSON.parse(o.body);throw new DOMException('expired','TimeoutError')
 }});
 const args={system:'s',prompt:'same text',role:'TRADER',fastReview:true};
 a.equal((await w.reviewModel('x/paid',args)).called,false);
 const res=await w.reviewModel('x/model:free',args);
 a.equal(res.reason,'TIMEOUT');a.equal(seen.messages[1].content,args.prompt);
 a.deepEqual(seen.provider.max_price,{prompt:0,completion:0});a.equal(seen.reasoning.enabled,false);
});
test('R337 Goxel reads all frames in two waves, refreshes at hour rollover and retries missing data',async()=>{
 const src=require('node:fs').readFileSync(require.resolve('../live-controller'),'utf8');
 const body=src.slice(src.indexOf('async function gxScreens('),src.indexOf('const advisorCache=',src.indexOf('async function gxScreens(')));
 let wave=0,hits=0,failed=true;
 const tr={_fetchJson:async(m,p,{params})=>{hits++;const j=wave;await Promise.resolve();wave=Math.max(wave,j+1);
 if(params.interval==='4h'&&failed)throw Error('missing');
 return params.interval?[params.interval]:null}};
 const read=Function('transport','finite','IZ','TB','KESIF','gxHtf',body+';return gxScreens')(tr,()=>0,{}, {FETCH:{}},{packet:x=>x.k},new Map());
 const t=start+3590000;
 a.deepEqual((await read('A',t)).pk.h4,[]);a.equal(hits,9);a.equal(wave,2);
 failed=false;const pk=(await read('A',t+1000)).pk;
 a.deepEqual(pk,{m5:['5m'],m15:['15m'],h1:['1h'],h4:['4h'],d1:['1d']});a.equal(hits,18);
 await read('A',t+2000);a.equal(hits,24);
 await read('A',t+12000);a.equal(hits,33);
});
