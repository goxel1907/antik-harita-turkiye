'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createJevClient}=require('../jev-decision');
function fixture(fetcher){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-manage-audit-'));
 fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config','jev.json'),'{"enabled":true}');
 let now=1796369229000;
 return {root,client:createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),clock:()=>now,fetchImpl:async(u,i)=>{now+=250;return fetcher(u,i);}})};
}
const position={marketLiquidations:{version:'MARKET_LIQUIDATIONS_V1',observed:{kind:'OBSERVED',zones:[]},modeled:{kind:'ESTIMATED',available:false},executionAuthority:false},id:'sp-fixture',sym:'OUSDT',side:'SHORT',setup:'JEV_COMMANDER_15M',entry:.6309,curPx:.6403,pnlR:-.48,chartPulse:{packedAt:1796369229000,frames:{'5m':{closedStatus:'CURRENT',lastClosedAt:1796369099999}}}};
test('management preserves exact sent packet, categorical evidence and action correlation',async()=>{
 let sent;
 const {root,client}=fixture(async(_u,i)=>{sent=JSON.parse(i.body);return new Response(JSON.stringify({answers:{pos_1:{choice:'EXIT_FLOW'}}}));});
 const result=await client.sovereignSpartacusManage({openPositions:[position],brain:{n:1}});
 assert.equal(result.ok,true);assert.equal(result.posActions[0].action,'EXIT_NOW');
 assert.equal(result.posActions[0].reason,'FLOW_REVERSAL');assert.equal(result.posActions[0].evidenceRef,'MICROSTRUCTURE');
 assert.deepEqual(Object.keys(sent.questions),['pos_1']);
 assert.equal(result.managementTrace.recorded,true);
 const saved=JSON.parse(fs.readFileSync(path.join(root,result.managementTrace.relativeFile),'utf8'));
 assert.deepEqual(saved.body,sent);assert.deepEqual(sent.state.record.openPositions[0].marketLiquidations,position.marketLiquidations);assert.equal(saved.status,'REPLIED');assert.equal(saved.positions[0].id,position.id);
 assert.equal(saved.reply.answers.pos_1.choice,'EXIT_FLOW');assert.ok(saved.durationMs>=250);assert.ok(saved.completedAt);
 assert.equal(result.posActions[0].managementTrace.requestId,saved.requestId);
 assert.ok(!JSON.stringify(saved).includes('sk-or-v1-'));
});
test('joint exit remains executable when audit archival fails',async()=>{
 const {root,client}=fixture(async()=>new Response(JSON.stringify({answers:{pos_1:{choice:'EXIT_EXECUTION'}}})));
 fs.mkdirSync(path.join(root,'logs'));fs.writeFileSync(path.join(root,'logs','management-decisions'),'blocked-directory');
 const result=await client.sovereignSpartacusManage({openPositions:[position]});
 assert.equal(result.ok,true);assert.equal(result.posActions[0].action,'EXIT_NOW');
 assert.equal(result.posActions[0].reason,'EXECUTION_RISK');assert.equal(result.posActions[0].decision.reasonStatus,'JOINT_CHOICE_LABEL');
 assert.equal(result.managementTrace.recorded,false);assert.equal(result.managementTrace.reason,'MANAGEMENT_TRACE_WRITE_FAILED');
});
const spLib=require('../spartacus');
const {recordManagementExecution,saveManagementTrace}=require('../spartacus-management-audit');
test('audit redacts nested credentials and bounds capacity without deleting existing files',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-audit-privacy-'));
 const body={model:'fixture',state:{record:{contract:'R2544.232_SPARTACUS_MANAGE',openPositions:[],apiKey:'PRIVATE'},headers:{authorization:'PRIVATE'}},questions:{}};
 const prepared={ok:true,body,serialized:JSON.stringify(body),diagnostics:{bytes:123}};
 const trace=saveManagementTrace(root,prepared,{at:new Date().toISOString()});
 assert.equal(trace.recorded,true);assert.ok(!fs.readFileSync(path.join(root,trace.relativeFile),'utf8').includes('PRIVATE'));
 const large=path.join(root,'logs','management-decisions','capacity-fixture');const fd=fs.openSync(large,'w');fs.ftruncateSync(fd,128*1024*1024);fs.closeSync(fd);
 const after=saveManagementTrace(root,prepared,{at:new Date().toISOString()});assert.equal(after.recorded,true);assert.equal(fs.statSync(large).size,128*1024*1024);
 assert.equal(recordManagementExecution(root,{requestId:'../escape'},{id:'sp1'}).recorded,false);
});
test('quote samples and management execution remain linked through an actual simulated close',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-audit-execution-'));let now=1796369100000,closed=false;
 spLib.writeConfig(root,{enabled:true,test:true,live:false,marginQuote:20,leverage:10,entryMode:'MARKET'});
 const sp=spLib.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,testMode:()=>true,armed:()=>true,balance:()=>({ok:true,available:500}),credentials:()=>({apiKey:'TEST',apiSecret:'TEST'}),
 transport:{async _fetchJson(_m,p,{params={}}={}){
  if(p.endsWith('exchangeInfo'))return {symbols:[{symbol:'SOLUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'.1',minQty:'.1'},{filterType:'PRICE_FILTER',tickSize:'.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
  if(p.endsWith('dual'))return {dualSidePosition:false};if(p.endsWith('leverage'))return {leverage:10};
  if(p.endsWith('/order')){if(params.side==='SELL')closed=true;return {orderId:closed?502:501,status:'FILLED',avgPrice:closed?'99':'100',executedQty:'2'};}
  if(p.endsWith('userTrades'))return [{time:now,side:'BUY',qty:'2',price:'100',realizedPnl:'0',commission:'.1'},...(closed?[{time:now,side:'SELL',qty:'2',price:'99',realizedPnl:'-2',commission:'.1'}]:[])];return [];
 },async placeRunnerStop(){return {ok:true,algoId:1}},async cancelAlgoOrder(){return {ok:true}}}});
 const lot=await sp.openLot({cand:{sym:'SOLUSDT',side:'LONG',setup:'SWEEP_RECLAIM',px:100,stopPx:98,targetPx:104,stopPct:.02,targetPct:.04,rr:2},book:{bid:99.98,ask:100,bq:50,aq:50},entryStyle:'MARKET',leverageWant:10});assert.equal(lot.ok,true,JSON.stringify(lot));
 now+=1000;sp.onPrice('SOLUSDT',99,99.02,now);now+=5000;sp.onPrice('SOLUSDT',99.5,99.52,now,{exchangeAt:now-4000,receivedAt:now-3000});
 assert.equal(sp.status().telemetry.rejectedQuotes,1);sp.onPrice('SOLUSDT',99.5,99.52,now,{exchangeAt:now-400,receivedAt:now-300});
 const result=await sp.applyJevManage(lot.id,'EXIT_NOW',{now,reason:'FLOW_REVERSAL',evidenceRef:'MICROSTRUCTURE',managementTrace:{requestId:'audit-fixture',requestHash:'hash'}});
 assert.equal(result.ok,true);assert.equal(result.closeOrder.orderId,502);
 assert.equal(result.quoteEvidence.samples,2);assert.equal(result.quoteEvidence.maxGapMs,5000);assert.equal(result.quoteEvidence.last.bid,99.5);assert.equal(result.quoteEvidence.last.exchangeAt,now-400);assert.equal(result.quoteEvidence.last.receivedAt,now-300);
 assert.equal(result.jevManageLog.at(-1).requestId,'audit-fixture');
 const execution=JSON.parse(fs.readFileSync(path.join(root,'logs','management-decisions','audit-fixture.execution.jsonl'),'utf8').trim());
 assert.equal(execution.id,lot.id);assert.equal(execution.result.closeOrder.orderId,502);assert.equal(execution.reason,'FLOW_REVERSAL');assert.equal(execution.result.netUsd,-2.2);
});

test('a malformed lossless audit record cannot throw through the management boundary',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-audit-invalid-wire-'));
 const body={state:{record:{contract:'R2544.232_SPARTACUS_MANAGE',wire:{version:'INVALID',fields:{}},openPositions:[]}}};
 const prepared={body,serialized:JSON.stringify(body),diagnostics:{bytes:100},ok:true};
 let result;assert.doesNotThrow(()=>{result=saveManagementTrace(root,prepared,{at:new Date().toISOString()})});
 assert.equal(result.recorded,false);assert.equal(result.reason,'MANAGEMENT_TRACE_WRITE_FAILED');
});
test('oversized pair splits before transport with separate trace IDs, no truncation or replay',async()=>{
 const calls=[];
 const {client}=fixture(async(_u,i)=>{calls.push(i.body);return new Response(JSON.stringify({answers:{pos_1:{choice:'EXIT_FLOW'}}}));});
 const rows=['A','B'].map(c=>({...position,id:'lot'+c,detail:c.repeat(105000)}));
 const out=await client.sovereignSpartacusManage({openPositions:rows});
 assert.equal(out.split,true,out.reason);assert.equal(calls.length,2);
 assert.deepEqual(out.posActions.map(x=>x.id),['lotA','lotB']);
 assert.equal(new Set(out.posActions.map(x=>x.managementTrace.requestId)).size,2);
 assert.ok(calls.every((b,i)=>b.includes(rows[i].detail)));
 const blocked=await client.sovereignSpartacusManage({openPositions:[{...position,detail:'Z'.repeat(201000)}]});
 assert.equal(blocked.called,false);assert.equal(calls.length,2);
});
