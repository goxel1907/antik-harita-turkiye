'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const lib=require('../spartacus');
const lot={id:'sp-evidence',mode:'LIVE',sym:'SOLUSDT',side:'LONG',hedge:false,status:'OPEN',entryPrice:100,entryOrderId:'11',openedAt:1000,origQty:10,qty:6,lotStep:.1,stopPx:98,initialStopPx:98,stopPhase:'KORUMA',stopMoves:0,stopAlgoId:1,curPx:101,curPct:.01,bestPct:0,slPct:.02,marginQuote:100,leverage:10,partialDone:true,partialOrder:{orderId:'22',requestedQty:4,status:'FILLED',executedQty:4}};
const risk={symbol:'SOLUSDT',positionSide:'BOTH',positionAmt:'6',entryPrice:'100',liquidationPrice:'90',markPrice:'101',unRealizedProfit:'6',updateTime:1000};
const entry=[{id:1,symbol:'SOLUSDT',orderId:11,side:'BUY',positionSide:'BOTH',qty:'10',price:'100',realizedPnl:'0',commission:'1',commissionAsset:'USDT',time:1000}];
const exits=[{id:2,symbol:'SOLUSDT',orderId:22,side:'SELL',positionSide:'BOTH',qty:'4',price:'102',realizedPnl:'8',commission:'.408',commissionAsset:'USDT',time:2000}];
test('liquidation evidence matches position side/quantity and zero stays unknown',()=>{
 const e=lib.spartacusRiskEvidence(lot,[{...risk,positionAmt:'-6',positionSide:'SHORT'},risk],5000);assert.equal(e.available,true);assert.equal(e.liquidationPrice,90);assert.equal(e.observedAt,5000);
 assert.equal(lib.spartacusRiskEvidence(lot,[{...risk,positionAmt:'8'}],5000).available,false);
 assert.equal(lib.spartacusRiskEvidence(lot,[{...risk,entryPrice:'200'}],5000).available,false);
 assert.equal(lib.spartacusRiskEvidence(lot,[{...risk,liquidationPrice:'0'}],5000).liquidationPrice,null);
 assert.equal(lib.spartacusRiskEvidence({...lot,hedge:true},[{...risk,positionSide:'SHORT'}],5000).available,false);
});
test('partial realized PnL includes exit fees plus proportional entry fees, excludes other orders',()=>{
 const p=lib.spartacusPartialEvidence(lot,entry,[...exits,{...exits[0],id:3,orderId:999}],5000);assert.equal(p.verified,true);assert.ok(Math.abs(p.netUsd-7.192)<1e-10);assert.equal(p.entryFeeAllocatedUsd,.4);assert.equal(p.grossUsd,8);assert.equal(p.fundingIncluded,false);
});
test('partial evidence rejects missing fills, currency conversion, duplicate fills and mismatched hedge side',()=>{
 for(const rows of [[],[{...exits[0],qty:'3'}],[{...exits[0],commissionAsset:'BNB'}],[...exits,...exits],[{...exits[0],positionSide:'SHORT'}]])assert.equal(lib.spartacusPartialEvidence(lot,entry,rows,5000).verified,false);
 assert.equal(lib.spartacusPartialEvidence({...lot,entryOrderId:null},entry,exits,5000).verified,false);
 assert.equal(lib.spartacusPartialEvidence(lot,entry,null,5000).verified,false);
});
function fixture({universe=null}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-evidence-'));lib.writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});let now=100000,fail=false;const calls=[],events=[];
 const sp=lib.createSpartacus({root,dataDir:path.join(root,'data'),autoTimers:false,clock:()=>now,armed:()=>true,testMode:()=>false,credentials:()=>({apiKey:'FAKE',apiSecret:'FAKE'}),fetchUniverse:universe,fetchFrames:async()=>({}),journal:(kind,sym,e)=>events.push({kind,sym,...e}),transport:{async _fetchJson(m,ep,{params}){calls.push({m,ep,params});if(fail)throw new Error('timeout apiKey=PRIVATE');if(ep.endsWith('positionRisk'))return [risk];if(ep.endsWith('/order'))return {orderId:22,status:'FILLED',executedQty:'4',avgPrice:'102'};if(ep.endsWith('userTrades'))return String(params.orderId)==='11'?entry:exits;return []}}});
 return {sp,root,calls,events,advance(){now+=31000},fail(v){fail=v}};
}
test('manage tick exposes risk and partial evidence with GET only and persists verified partial across restart',async()=>{
 const f=fixture();f.sp._test.lots.set(lot.id,{...lot});await f.sp.manageTick();await f.sp._test.waitEvidence();const p=f.sp.status().open[0];assert.equal(p.liquidation.available,true);assert.equal(p.partialRealized.verified,true);assert.equal(f.calls.filter(x=>x.ep.endsWith('userTrades')).length,2);assert.ok(f.calls.every(x=>x.m==='GET'));
 f.advance();f.fail(true);await f.sp.manageTick();assert.equal(f.sp.status().open[0].liquidation.current,false);assert.equal(f.sp.status().open[0].partialRealized.verified,true);
 const stored=JSON.parse(fs.readFileSync(path.join(f.root,'data/spartacus/spartacus-open.json')))[0];assert.equal(stored.partialOrder.orderId,'22');assert.equal(stored.partialRealized.verified,true);
});
test('timeout diagnostics preserve stage/time/duration, redact secrets and record subsequent recovery',async()=>{
 let fail=true;const f=fixture({universe:async()=>{if(fail)throw Object.assign(new Error('timeout apiKey=PRIVATE https://secret?token=PRIVATE'),{code:'ETIMEDOUT'});return []}});
 await f.sp.scanTick();const d=f.sp.status().diagnostics;assert.equal(d.lastFailure.stage,'fetchUniverse');assert.equal(d.lastFailure.errorType,'TIMEOUT');assert.equal(d.activeFailures.length,1);assert.ok(!JSON.stringify(f.events).includes('PRIVATE'));
 fail=false;f.advance();await f.sp.scanTick();assert.equal(f.sp.status().diagnostics.activeFailures.length,0);assert.ok(f.sp.status().diagnostics.lastFailure.recoveredAt);assert.ok(f.events.some(e=>e.kind==='SPARTACUS_OPERATION_RECOVERED'));
});
test('a pending fill lookup does not block following price/stop management ticks',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-background-'));lib.writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});let now=100000,resolveEntry,books=0;
 const sp=lib.createSpartacus({root,autoTimers:false,clock:()=>now,testMode:()=>false,fetchBook:async()=>{books++;return {bid:100,ask:100.01}},transport:{async _fetchJson(m,ep,{params}){if(ep.endsWith('positionRisk'))return [risk];if(ep.endsWith('userTrades'))return String(params.orderId)==='11'?await new Promise(r=>resolveEntry=r):exits;return []}}});
 sp._test.lots.set(lot.id,{...lot});await sp.manageTick();assert.equal(typeof resolveEntry,'function');now+=4000;await sp.manageTick();assert.equal(books,2);resolveEntry(entry);await sp._test.waitEvidence();assert.equal(sp.status().open[0].partialRealized.verified,true);
});
test('risk transport recovery is not declared when the next response schema is invalid',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-schema-'));lib.writeConfig(root,{enabled:true,test:true,live:false,jevEnabled:false});let now=100000,phase=0;
 const sp=lib.createSpartacus({root,autoTimers:false,clock:()=>now,testMode:()=>false,transport:{async _fetchJson(){if(phase===0)throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT'});return phase===1?{unexpected:true}:[risk]}}});sp._test.lots.set(lot.id,{...lot,partialDone:false});
 await sp.manageTick();phase=1;now+=4000;await sp.manageTick();assert.equal(sp.status().diagnostics.activeFailures.length,1);assert.equal(sp.status().diagnostics.lastFailure.code,'SCHEMA_INVALID');assert.equal(sp.status().diagnostics.lastFailure.recoveredAt,null);
 phase=2;now+=4000;await sp.manageTick();assert.equal(sp.status().diagnostics.activeFailures.length,0);
});
test('a change in remaining quantity invalidates a recent liquidation observation',async()=>{
 const f=fixture();f.sp._test.lots.set(lot.id,{...lot,partialDone:false});await f.sp.manageTick();assert.equal(f.sp.status().open[0].liquidation.current,true);f.sp._test.lots.get(lot.id).qty=4;assert.equal(f.sp.status().open[0].liquidation.current,false);
});

test('partial order identity is persisted before the stop update can fail',async()=>{
 const f=fixture(),l={...lot,qty:10,partialDone:false,partialOrder:null};f.sp._test.lots.set(l.id,l);const result=await f.sp._test.partialTakeProfit(l);assert.equal(result.ok,true);assert.equal(l.partialOrder.orderId,22);assert.equal(l.partialOrder.requestedQty,4);const stored=JSON.parse(fs.readFileSync(path.join(f.root,'data/spartacus/spartacus-open.json')))[0];assert.equal(stored.partialOrder.orderId,22);assert.equal(stored.qty,6);
});
