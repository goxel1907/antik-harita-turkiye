'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { measure, guard, compare, createObserver } = require('../microstructure-state');
const now=1800000000000;
function tape(d=1,kind='absorb'){
 const t={bookHistory:[],trades:[],nearDepth:[],liquidations:[]};
 for(let i=0;i<=40;i++){
  const at=now-4000+i*100, move=kind==='go'?d*i*.01:0;
  const bid=100+move,ask=bid+.01;
  t.bookHistory.push({at,bid,ask,bidQty:100+i*d,askQty:100-i*d});
  t.nearDepth.push({at,bid,ask,bidQty:d===-1?10:50,askQty:d===1?10:50});
  t.trades.push({at,price:d>0?ask:bid,sign:d,qty:5,quote:500});
 }
 t.book=t.bookHistory.at(-1);return t;
}
for (const [d,side] of [[1,'LONG'],[-1,'SHORT']]){
 test('R329 '+side+' passive refill blocks chase without reversal order',()=>{
  const p=measure(tape(d),now);
  assert.equal(p[side].phase,'ABSORPTION');
  assert.match(guard(p,side),/ABSORPTION/);
  assert.equal(p[side].flow,1);assert.equal(p[side].response,0);
  assert.equal(p.canExecute,false);
 });
 test('R329 '+side+' movement and volume are separate',()=>{
  const p=measure(tape(d,'go'),now);
  assert.ok(p[side].response>1);assert.equal(guard(p,side),null);
 });
}
test('R329 stale, crossed or missing markets never create permission',()=>{
 const t=tape();assert.ok(guard(measure(t,now+4000),'LONG'));
 t.book.ask=t.book.bid;assert.ok(guard(measure(t,now),'SHORT'));
 assert.ok(guard(null,'LONG'));
 assert.equal(measure(tape(),now).spot.state,'UNAVAILABLE');
});
test('R329 no future event, no opposite-side synthetic confirmation',()=>{
 const t=tape();const p=measure(t,now);
 t.trades.push({at:now+1,sign:-1,quote:9e8,qty:1e7,price:1});
 assert.deepEqual(measure(t,now),p);
 assert.notEqual(p.SHORT.phase,'CONTINUE');
});
test('R329 divergences are directional context, OI cannot authorize',()=>{
 assert.equal(compare(50,0,1).phase,'PERP_ONLY_UP');
 assert.equal(compare(-50,0,-1).phase,'LONG_UNWIND_POSSIBLE');
 assert.equal(compare(50,45,null).phase,'SPOT_CONFIRMS');
 assert.equal(compare(-30,null,0).state,'UNAVAILABLE');
});
test('R329 audit and observation are independent of the order transmitter',()=>{
 const o=createObserver({states:new Map([['XUSDT',tape()]])});
 assert.equal(o.read('XUSDT',now).LONG.phase,'ABSORPTION');
 assert.ok(guard(o.read('BADUSDT',now),'LONG'));o.stop();
});

test('R329 distinguish verified early safety cut, fees and external exits',()=>{
 const {spartacusExitAttribution:f}=require('../spartacus');
 const base={mode:'LIVE',fillsVerified:true,exitQuantityComplete:true};
 assert.equal(f({...base,why:'ILK20_ARTI_YOK'}).authority,'SYSTEM');
 assert.equal(f({...base,why:'ILK20_ARTI_YOK',exitQuantityComplete:false}).exitLearningEligible,false);
 assert.equal(f({...base,why:'EXTERNAL_UNKNOWN'}).exitLearningEligible,false);
 assert.equal(f({...base,why:'KAR_STOPU',netUsd:-.03}).category,'BOT_SL');
});
test('R329 tier specialist cannot use a high rank to invent a direction',()=>{
 const {specialist,brief}=require('../microstructure-state');
 const p=measure(tape(1,'go'),now);
 assert.equal(brief(p).ask,p.ask);
 for(const [tier,rank,lane] of [['TOP6',3,'TOP3'],['ADAY',13,'EARLY']]){
 const a=specialist(tier,rank,p.short,p.trend,p,p.spot,12);
 assert.equal(a.lane,lane);assert.equal(a.advisoryOnly,true);assert.equal(a.LONG.state,'FOLLOW');assert.equal(a.SHORT.score,null);
 assert.equal(specialist(tier,rank,{},{}).LONG.score,null);
 }
});
test('R329 missing, skewed or expired spot and OI are not used as confirmations',()=>{
 const t=tape(1,'go'), spots=t.bookHistory.map(q=>({...q}));
 const deriv={bucketTimes:{oiDelta5m:now-300000},oi:{delta5mPct:2}};
 const a=measure(t,now,spots,deriv);
 assert.equal(a.spot.gapBps,0);assert.equal(a.spot.oiContext,'EXPANDING');
 deriv.bucketTimes.oiDelta5m=now-800000;
 assert.equal(measure(t,now,spots,deriv).spot.oi5mPct,null);
 assert.equal(measure(t,now,spots.slice(0,-4),deriv).spot.state,'UNAVAILABLE');
});
test('R329 stored evidence includes contemporaneous quotes and tape, never future rows',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sp-r329-'));
 const t=tape();t.trades.push({...t.trades[0],at:now+50});
 const o=createObserver({states:new Map([['XUSDT',t]]),dir,clock:()=>now});
 o.record('ENTRY','XUSDT',o.read('XUSDT'),{rank:2});o.stop();
 for(let n=0;n<100&&!o.status().written;n++)await new Promise(r=>setTimeout(r,10));
 const d=path.join(dir,'mm-r329'),x=JSON.parse(fs.readFileSync(path.join(d,fs.readdirSync(d)[0]),'utf8'));
 assert.ok(x.raw.book.length&&x.raw.depth.length&&x.raw.trades.length&&x.raw.trades.every(v=>v.at<=now));
 assert.equal(x.rank,2);assert.equal(x.p.LONG.phase,'ABSORPTION');
});

test('R329 delayed host and exchange clocks stay separate in live streams',()=>{
 const t=tape(1,'go'),spots=t.bookHistory.map(q=>({...q,at:q.at+570}));
 t.bookHistory.forEach(q=>q.receivedAt=q.at+570);
 const observer=createObserver({states:new Map([['XUSDT',t]]),alignedNow:n=>n-570});
 const p=observer.read('XUSDT',now+570);observer.stop();
 assert.equal(p.eventAt,now);assert.equal(p.at,now+570);assert.equal(p.short.depth,true);
 assert.equal(measure(t,now,spots,null,now+570).spot.gapBps,0);
 assert.equal(measure(t,now,spots,null,now+4500).state,'STALE_OR_MISSING');
});
