'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const study=require('../spartacus-exit-lessons'),mm=require('../microstructure-state');
const {createCommittee}=require('../model-committee');
const start=Date.UTC(2026,11,16,10),f={sym:'EDENUSDT',last:start+33000,minute:start,readyAt:start+61*60000};

const sym='EDENUSDT',tick=()=>new Promise(r=>setImmediate(r));
function harness(){
 let t=start;const conns=[];
 class Socket{
   constructor(){conns.push(this);this.cb={};this.readyState=0}
   addEventListener(k,fn){this.cb[k]=fn}open(){this.readyState=1;this.cb.open()}
   send(s){this.msg=JSON.parse(s)}close(){this.readyState=3}
   quote(n,sym='edenusdt'){this.cb.message({data:JSON.stringify({stream:sym+'@depth5@100ms',data:{lastUpdateId:n,bids:[['1','1']],asks:[['1.01','1']]}})})}
   ack(){this.cb.message({data:JSON.stringify({id:this.msg.id,result:null})})}
 }

 const o=mm.createObserver({states:new Map(),Socket,clock:()=>t});
 o.watch([sym]);o.pollSpot();const p=conns[0];p.open();p.ack();p.quote(1);
 return {o,p,add:ms=>t+=ms}
}
test('R338 preserve confirmed symbol on one lost incremental ACK, reject delayed ACK and stop on second failure',()=>{
 const {o,p,add}=harness();
 try{o.watch(['PUMPUSDT']);o.pollSpot();const first=p.msg;
 add(6200);p.quote(2);o.pollSpot();a.equal(o.status().readySpot,1);a.notEqual(p.msg.id,first.id);a.deepEqual(p.msg.params,first.params);
 p.cb.message({data:JSON.stringify({id:first.id,result:null})});p.quote(3,'pumpusdt');a.equal(o.status().readySpot,1);
 add(6200);o.pollSpot();a.equal(p.readyState,3);
 }finally{o.stop()}
});
function setup(){
 let t=start,n=0;const s={bookHistory:[],trades:[],liquidations:[]};
 const o=mm.createObserver({states:new Map([[sym,s]]),clock:()=>t,spotDepth:async key=>{
 n++;const data={lastUpdateId:9,bids:[['100','1']],asks:[['101','1']]};
 return {data,requestedAt:t}
 }});
 o.watch([sym]);
 return {o,s,n:()=>n,at:(ms,lag=0)=>{t=start+ms;s.book={at:t-lag,bid:100,ask:101,receivedAt:t-lag};s.bookHistory.push(s.book)}}
}
test('R338 no guessed reference, two fresh independent spot snapshots and expiry',async()=>{
 const {o,at,n}=setup();
 try{at(0);o.focus(sym);o.focus(sym);await tick();a.equal(n(),1);a.notEqual(o.read(sym).spot.state,'ALIGNED');
 at(3000);o.focus(sym);await tick();const p=o.read(sym);a.equal(p.spot.feed,'REST_DEPTH5');a.equal(p.spot.updated,false);a.equal(p.canExecute,false);
 at(3800);a.notEqual(o.read(sym).spot.state,'ALIGNED')}finally{o.stop()}
});
test('R338 REST latency is included in skew and age; no timestamp laundering',()=>{
 const q=at=>({at,bid:100,ask:101}),t={book:q(start),bookHistory:[q(start-3000),q(start)],trades:[]};
 const rows=t.bookHistory.map(x=>({...x,requestedAt:x.at-301,seq:1}));
 a.notEqual(mm.measure(t,start,rows).spot.state,'ALIGNED');
});
test('R338 no REST on unlisted, bad sequence, mismatched pair or late response',async()=>{
 let t=start,n=0;
 const o=mm.createObserver({clock:()=>t,states:new Map(),excluded:k=>k==='OFFUSDT',spotDepth:async key=>{
 const data={lastUpdateId:[5,4,5,6,7][n++],bids:[[n===3?'2':'1','1']],asks:[['3','1']]};
 if(n===4)data.symbol='OTHERUSDT';return {data,requestedAt:t-(n===5?701:0)}
 }});
 try{o.watch([sym,'OFFUSDT']);o.focus('OFFUSDT');o.focus('XUSDT');await tick();a.equal(n,0);
 for(let i=0;i<5;i++){t+=1000;o.focus(sym);await tick()}a.equal(n,5);a.equal(o.status().restAccepted,1)
 }finally{o.stop()}
});
test('R338 fast committee no duplicate in flight and bounded timeout forwarded',async()=>{
 let release,n=0,budget;
 const c=createCommittee({clock:()=>start,members:[{id:'one',call:async x=>{
 if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};
 n++;budget=x.reviewTimeoutMs;return new Promise(r=>release=r)
 }}]});await c.probe({force:true});
 const run=()=>c.poll({prompt:'x',system:'s',size:1,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:7000,onProgress:()=>{},fastReview:true});
 const first=run();await tick();const next=run();await tick();release({ok:true,text:'WAIT'});a.equal(n,1);a.equal(budget,6900);a.equal((await next).asked,0);await first;
});
test('R338 stagger distinct cooled members, never repeat inside 30s',async()=>{
 let t=start;const ids=[];const c=createCommittee({clock:()=>t,members:['x','y','z'].map(id=>({id,call:async x=>{
 if(x.prompt==='ping')return {ok:true,text:'{"ok":true}'};ids.push(id);return {ok:false,reason:'TIMEOUT'}
 }}))});await c.probe({force:true});
 const run=()=>c.poll({prompt:'x',system:'s',size:3,parse:vote=>({ok:true,vote}),validate:()=>true,callTimeoutMs:7000,onProgress:()=>{},fastReview:true});
 await run();await run();t+=31000;await run();const n=ids.length;await run();a.equal(ids.length,n);t+=5100;await run();a.equal(ids.length,n+1);a.notEqual(ids.at(-1),ids.at(-2))
});
test('R338 active market overlaps missing CVD with candles, avoids duplicate when stream complete',async()=>{
 const m=require('../market');let requests=0;const fill=async()=>++requests;
 a.equal(m.preloadCvd({}, {},sym,start,fill),null);
 a.equal(m.preloadCvd({commander:true},{cvdComplete:true},sym,start,fill),null);
 const result=m.preloadCvd({commander:true},{cvdComplete:false},sym,start,fill);
 a.equal(requests,1);a.equal((await result).value,1);
 a.ok((await m.preloadCvd({commander:true},{},sym,start,async()=>{throw Error('timeout')})).error)
});
test('R338 radar cannot displace commander focus, new review may preempt',async()=>{
 let t=start;const asked=[];
 const o=mm.createObserver({states:new Map(),clock:()=>t,spotDepth:async key=>{
 asked.push(key);return {requestedAt:t,data:{lastUpdateId:5,bids:[['1','2']],asks:[['2','2']]}}
 }});
 try{o.watch([sym,'PUMPUSDT']);o.focus(sym,true);await tick();t+=600;o.focus('PUMPUSDT');await tick();
 a.ok(!asked.includes('PUMPUSDT'));t+=600;o.focus('PUMPUSDT',true);await tick();a.equal(asked.at(-1),'PUMPUSDT')
 }finally{o.stop()}
});
test('R338 only nonblocking partial board gets background time; normal and exit budgets unchanged',async()=>{
 const code=require('node:fs').readFileSync(require.resolve('../server.js'),'utf8');
 const part=code.slice(code.indexOf('async function spartacusCommitteeVote('),code.indexOf('function spartacusCommitteeStatus('));
 const times=[],poll=async p=>{times.push([p.callTimeoutMs,typeof p.onProgress==='function']);return {votes:[]}};
 const run=require('node:vm').runInNewContext('('+part.trim()+')',{deskCommittee:{poll},require});
 const req={sym:'EDENUSDT',cand:{side:'BOTH'},reviewPlans:[{side:'LONG'},{side:'SHORT'}]};
 for(const arg of [req,{...req,onPartial(){}},{...req,reviewPlans:null}])a.equal(await run(arg),null);
 a.deepEqual(times,[[4500,false],[7000,true],[15000,false]]);
 a.equal(require('../spartacus').KURUL_BEKLEME_MS,300);
});
