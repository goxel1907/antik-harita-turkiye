'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs');
const m=require('../market'),mm=require('../microstructure-state'),{createCommittee}=require('../model-committee');
const tick=()=>new Promise(r=>setImmediate(r)),sym='PUMPUSDT',other='EDENUSDT',t=1800000000000;
const q=at=>({at,bid:10,ask:11,receivedAt:at,bidQty:5,askQty:5});
function obs(){let n=t;const seen=[];
 const o=mm.createObserver({states:new Map(),clock:()=>n,spotDepth:async s=>{seen.push(s);return {requestedAt:n,data:{lastUpdateId:n,bids:[[1,1]],asks:[[2,1]]}}}});
 o.watch([sym,other]);o.focus(sym,true);return {o,seen,step:x=>n+=x}}
test('R341 completed review hands spot sampling to next queued pair without waiting 11s',async()=>{
 const {o,seen,step}=obs();try{await tick();step(600);o.releaseReview(sym,other);await tick();a.deepEqual(seen,[sym,other])}finally{o.stop()}
});
test('R341 handoff respects global 500ms spacing, review priority and stale owner',async()=>{
 const {o,seen,step}=obs();try{await tick();step(10);o.releaseReview(sym,other);await tick();a.equal(seen.length,1);
 step(500);o.focus(other,true);await tick();step(550);o.releaseReview(sym,sym);o.focus(sym);await tick();a.equal(seen.at(-1),other)}finally{o.stop()}
});
const measure=(dense,spot=[q(t),q(t+3000)])=>mm.measure({book:q(t+3000),bookHistory:[q(t-450),q(t+3000)],pairTickerHistory:dense,trades:[]},t+3000,spot);
test('R341 pair can use observed high resolution reference without changing OFI series',()=>{
 const h=[q(t-90),q(t+3000)],s=measure(h).spot;a.equal(s.state,'ALIGNED');a.equal(s.perpSpanMs,3090)
});
test('R341 newest real ticker wins even if previous sampled tick would fit',()=>{
 const s=measure([q(t),q(t+2630),q(t+3000)],[q(t),q(t+2630)]).spot;a.notEqual(s.state,'ALIGNED')
});
test('R341 missing or future reference cannot manufacture an aligned pair',()=>{
 for(const h of [[q(t+1),q(t+3000)],[q(t-501),q(t+3000)]])a.notEqual(measure(h).spot.state,'ALIGNED')
});
function extract(mod,name){const s=fs.readFileSync(require.resolve('../'+mod),'utf8'),i=s.indexOf('function '+name+'(');a.ok(i>0,name);return Function('return ('+s.slice(i,s.indexOf('\n}',i)+2)+')')()}
test('R341 forced batch belongs to one refresh and symbol, no cache replay',()=>{
 const claim=extract('market','claimReviewBatch'),b={reads:new Map(),at:t,freshFor:sym};
 a.equal(claim(other,b,true),false);a.ok(claim(sym,b,true));a.equal(claim(sym,b,true),false);
 a.equal(claim(sym,{reads:new Map(),at:t},true),false);a.equal(claim(sym,{reads:new Map(),at:t},false),true)
});
test('R341 cold Goxel issues shared upper frames while flow is pending',async()=>{
 const src=fs.readFileSync(require.resolve('../live-controller'),'utf8'),i=src.indexOf('async function gxScreens('),body=src.slice(i,src.indexOf('const advisorCache=',i));
 let finish;const calls=[],slow=new Promise(r=>finish=r);
 const gx=Function('transport','finite','IZ','TB','KESIF','gxHtf','reviewFrame',body+';return gxScreens')({_fetchJson:()=>slow},()=>0,{}, {FETCH:{m5:80,m15:80,h1:80,h4:80,d1:80}},{packet:x=>x.k},new Map(),async(s,tf)=>{calls.push(tf);return {data:[1]}});
 const job=gx(sym,t,{at:t,reads:new Map()});await tick();const issued=calls.length;finish(null);await job;a.equal(issued,5);a.equal(calls.length,5)
});
test('R341 first vote grace is bounded and never spent on urgent, queued or rollover cases',()=>{
 const grace=extract('spartacus','firstVoteGrace'),x={now:t+2000,elapsed:1000,last:{at:t,ms:1150},budget:300};
 a.equal(grace(x),200);for(const arg of [{urgent:true},{now:t+59990},{last:null},{last:{at:t,ms:2400}},{now:t+660000}])a.equal(grace({...x,...arg}),0);
 a.equal(grace({...x,elapsed:25,last:null}),275)
});
test('R341 recent valid real fast vote latency outranks generic historical ping latency',async()=>{
 let now=t,seen=[];const c=createCommittee({clock:()=>now,members:['x','y'].map(id=>({id,call:async r=>{
 if(r.prompt==='ping'){if(id==='y')now+=8000;return {ok:true,text:'{"ok":true}'}}
 seen.push(id);if(id==='x'){await tick();now+=1000}return {ok:true,text:'WAIT'}
 }}))});await c.probe({force:true});
 const run=size=>c.poll({system:'s',prompt:'x',size,callTimeoutMs:7000,fastReview:true,onProgress:()=>{},validate:()=>true,parse:vote=>({ok:true,vote})});
 await run(2);seen=[];await run(1);a.deepEqual(seen,['y'])
});
test('R341 real streaming ticker retains reference skipped by 100ms OFI without synthetic timestamps',()=>{
 let n=t-40;const stream=new m.StreamingMarket({WebSocketImpl:null,now:()=>n});stream.ensureSymbol(sym);
 const send=(at,u)=>{n=at;stream.ingest({e:'bookTicker',s:sym,E:at,u,b:'10',a:'11',B:'3',A:'5'})};
 send(t-40,1);send(t,2);send(t+3000,3);
 const st=stream.states.get(sym);a.equal(st.bookHistory.length,2);a.equal(st.pairTickerHistory.length,3);
 a.equal(mm.measure(st,n,[q(t),q(n)]).spot.perpSpanMs,3000);
 for(let j=1;j<250;j++)send(t+3000+j*25,j+3);
 a.ok(st.pairTickerHistory.length<=200);const end=st.pairTickerHistory.at(-1);
 send(n+1,1);a.equal(st.pairTickerHistory.at(-1),end)
});
test('R341 archived first vote is discarded when time runs backwards or sample has expired',()=>{
 const grace=extract('spartacus','firstVoteGrace');
 for(const at of [t+1,t-600001])a.equal(grace({now:t,elapsed:500,last:{at,ms:550},budget:300}),0)
});
for(const cancel of [false,true])test('R341 no-seat review can reuse a released seat, never another vote, cancelled='+cancel,async()=>{
 const seen=[];let release;const busy=new Promise(r=>release=r);
 const c=createCommittee({members:[{id:'s',call:async r=>{
 if(r.prompt==='ping')return {ok:true,text:'{"ok":true}'};
 seen.push(r.prompt);if(r.prompt==='old')await busy;return {ok:true,text:r.prompt}
 }}]});await c.probe({force:true});
 const run=(prompt,waitSignal)=>c.poll({system:'s',prompt,size:1,callTimeoutMs:7000,fastReview:true,waitSignal,onProgress:()=>{},validate:()=>true,parse:vote=>({ok:true,vote})});
 const first=run('old');await tick();const controller=new AbortController(),next=run('new',controller.signal);
 await tick();a.deepEqual(seen,['old']);if(cancel)controller.abort();release();await first;
 const r=await next;a.deepEqual(seen,cancel?['old']:['old','new']);if(!cancel)a.equal(r.votes[0].vote.vote,'new');else a.equal(r.votes.length,0)
});
