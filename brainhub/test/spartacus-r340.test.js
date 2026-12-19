'use strict';
const test=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const m=require('../market'),mm=require('../microstructure-state'),{createCommittee}=require('../model-committee');
const src=fs.readFileSync(require.resolve('../server'),'utf8'),sym='PUMPUSDT',start=1800000000000;
const get=(from,to,ctx={})=>vm.runInNewContext('('+src.slice(src.indexOf(from),src.indexOf(to,src.indexOf(from))).trim()+')',ctx);
const tick=()=>new Promise(r=>setImmediate(r));
const vote={system:'test',prompt:'{}',validate:()=>true,fastReview:true,reviewTimeoutMs:1850};
test('R340 router honours fast deadline, standard request keeps full budget',async()=>{
 const calls=[];const fn=get('async function routerAsk(','// R2544.115: which',{committeeSeesCharts:()=>false,THINK_MS:150000,callModel:async(...args)=>{calls.push(args);return {text:'{}'}}});
 await fn('nvidia/x',vote);await fn('nvidia/x',{...vote,fastReview:false});
 a.equal(calls[0][2],1850);a.equal(calls[0][3].maxTokens,512);a.equal(calls[1][2],145000);a.equal(calls[1][3].maxTokens,8000);
});
test('R340 direct fast seat cannot outlive its poll or launch a second request',async()=>{
 const fn=get('async function directAsk(','const directMembers=()=>',{AbortSignal:{timeout:x=>x}});let calls=0;
 const d={id:'test',maxTokens:8000,timeoutMs:150000,model:'test',base:'https://example.invalid'};
 const r=await fn(d,vote,async(url,o)=>{calls++;a.equal(o.signal,1850);a.equal(JSON.parse(o.body).max_tokens,512);return {ok:true,text:async()=>JSON.stringify({choices:[{message:{content:'{}'}}]})}});
 a.ok(r.ok,r.reason);a.equal(calls,1)
});
test('R340 fast vote schema retains side, zero, false and does not send null branches or invent evidence',async()=>{
 let arg;
 const fn=get('async function spartacusCommitteeVote(','function spartacusCommitteeStatus(',{require,deskCommittee:{poll:async x=>{arg=x;return {votes:[]}}}});
 await fn({sym,cand:{side:'BOTH',humanChart:{trend:'UP'}},micro:{spreadBps:0,trapReason:false},reviewPlans:[{side:'LONG',px:2,stopPx:1}],onPartial(){}});
 const p=JSON.parse(arg.prompt);a.equal(p.micro.spreadBps,0);a.equal(p.micro.trapReason,false);a.equal(p.reviewPlans[0].px,2);a.equal(p.humanChart.trend,'UP');a.ok(!arg.prompt.includes(':null'));a.equal(arg.validate('{"vote":"SHORT"}'),false);a.match(arg.system,/"vote"/)
});
test('R340 cooldown recovery prioritizes a proven timely vote over a fast ping',async()=>{
 let now=start,seen=[];
 const c=createCommittee({clock:()=>now,members:['x','y'].map(id=>({id,call:async r=>{
 if(r.prompt==='ping')return {ok:true,text:'{"ok":true}'};
 seen.push(id);if(id==='x')return {ok:false,reason:'TIMEOUT'};return {ok:true,text:'WAIT'}
 }}))});await c.probe({force:true});
 const run=size=>c.poll({system:'s',prompt:'x',size,callTimeoutMs:7000,fastReview:true,onProgress:()=>{},validate:()=>true,parse:vote=>({ok:true,vote})});
 await run(2);seen=[];await run(1);a.deepEqual(seen,['y'])
});
function harness(){
 let t=start;const sockets=[];
 class Socket{constructor(){this.cb={};this.readyState=0;sockets.push(this)}
 addEventListener(k,cb){this.cb[k]=cb} close(){this.readyState=3}
 open(){this.readyState=1;this.cb.open()}
 send(x){this.msg=JSON.parse(x);this.cb.message({data:JSON.stringify({id:this.msg.id,result:null})})}
 sendPrice(seq,key=sym){this.cb.message({data:JSON.stringify({stream:key.toLowerCase()+'@depth5@100ms',data:{lastUpdateId:seq,bids:[['1','1']],asks:[['1.01','1']]}})})}}
 const q=at=>({at,receivedAt:at,bid:1,ask:1.01,bidQty:4,askQty:4});
 const s={book:q(start+3000),bookHistory:[q(start),q(start+3000)],trades:[]};
 const o=mm.createObserver({states:new Map([[sym,s]]),clock:()=>t,Socket,backupSocket:Socket});
 return {sockets,o,add:n=>t+=n}
}
test('R340 fresh symbol subscribes before 2s sweep, expired stop cannot resurrect feed',async()=>{
 const {sockets,o,add}=harness();
 try{o.watch([sym]);await tick();a.equal(sockets.length,2);sockets.forEach(s=>s.open());add(600);o.watch(['ABCUSDT']);await tick();
 a.ok(sockets.every(k=>k.msg.params.includes('abcusdt@depth5@100ms')));o.watch(['ZEDUSDT']);o.stop();await tick();a.equal(sockets.length,2)
 }finally{o.stop()}
});
test('R340 choose lowest skew fresh complete source without splicing two sockets',()=>{
 const {sockets,o,add}=harness();try{
 o.watch([sym]);o.pollSpot();const [x,y]=sockets;x.open();y.open();x.sendPrice(1);add(3000);y.sendPrice(20);
 a.notEqual(o.read(sym).spot.state,'ALIGNED')
 }finally{o.stop()}
});
test('R340 simultaneous spot sources prefer a closer intact observation and expire it',()=>{
 const {sockets,o,add}=harness();try{
 o.watch([sym]);o.pollSpot();const [x,y]=sockets;x.open();y.open();x.sendPrice(1);y.sendPrice(10);add(2750);x.sendPrice(2);add(250);y.sendPrice(11);
 const p=o.read(sym);a.equal(p.spot.skewMs,0);a.equal(p.spot.feed,'DEPTH5_BACKUP');add(800);a.notEqual(o.read(sym).spot.state,'ALIGNED')
 }finally{o.stop()}
});
test('R340 burst ingestion does not refilter unchanged series, no expired or future row survives',()=>{
 const clean=m.marketStream.cleanup.bind(m.marketStream);
 const s={trades:[{at:start-120000}],liquidations:[],bookHistory:[],depthHistory:[]};
 clean(s,start,true);const prev=s.trades;clean(s,start,true);a.equal(s.trades,prev);
 s.trades.push({at:start+1},{at:start-130000},{at:start+40});clean(s,start+1,true);a.deepEqual(s.trades,[{at:start+1}]);
 clean(s,start,true);a.equal(s.trades.length,0)
});
test('R340 incremental and reference cleanup agree over disorder, replacement and changing clocks',()=>{
 const clean=m.marketStream.cleanup.bind(m.marketStream),s={trades:[],liquidations:[],bookHistory:[],depthHistory:[]},r=structuredClone(s);
 for(let i=0;i<340;i++){const now=start+i*600-(i%11===0?1700:0);
 for(const k of Object.keys(r)){const row={at:now+(i%5===0?40:i%7===0?-201000:-50),i};if(i===138)s[k]=s[k].slice();s[k].push(row);r[k].push(row)}
 clean(r,now);clean(s,now,true);for(const k of Object.keys(r))a.deepEqual(s[k],r[k])}
});

const worker=require('../openrouter-free-worker').createOpenRouterFreeWorker;
test('R340 fast votes share quota discovery and do not call a depleted provider',async()=>{
 const calls=[],w=worker({apiKey:'sk-or-v1-test',autoDiscovery:true,fetchImpl:async url=>{calls.push(url.split('/').pop());return {ok:true,text:async()=>JSON.stringify({data:url.endsWith('/models')?[]:{free_model_daily_requests:{used:2,limit:2}}})}}});
 const r=await Promise.all(['mock/x:free','mock/y:free'].map(id=>w.reviewModel(id,vote)));
 a.deepEqual(calls,['models','key']);a.ok(r.every(v=>v.reason==='OPENROUTER_FREE_QUOTA_EXHAUSTED'&&!v.called))
});
test('R340 fast free pool uses one short attempt without retries',async()=>{
 const bodies=[],w=worker({apiKey:'sk-or-v1-test',autoDiscovery:false,fetchImpl:async(url,o)=>{bodies.push(JSON.parse(o.body));throw Object.assign(new Error('timeout'),{name:'TimeoutError'})}});
 const r=await w.review(vote);a.equal(r.reason,'TIMEOUT');a.equal(bodies.length,1);a.equal(bodies[0].max_tokens,512)
});
