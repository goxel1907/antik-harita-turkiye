'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {MAX_BYTES,prepareCompleteDecisionRequest,expandDecisionState}=require('../jev-complete-context');
const {expandMarketPacket}=require('../jev-wire-market');
const request=()=>({model:'test',state:{record:{contract:'SPARTACUS_COMMANDER_V1',symbol:'TESTUSDT',evidence:{
  chart:Array.from({length:600},(_,i)=>({at:1797000000000+i,price:0.01234567890123456+i/1e6,buy:0,sell:i,available:false,missing:null,formation:'TERS YÖN: çığ, şüphe',opposingEvidence:{side:'SHORT',level:2}})),
  uniqueEvidence:{counterexample:'Do not discard the only adverse observation',funding:-1.614444,mark:0.0743151,index:0.08324577}}},description:'Do not infer unavailable evidence.'},questions:{decision:{type:'choice',criteria:{LONG:'Buy',SHORT:'Sell',WAIT:'Wait'}}}});
test('complete context keeps every value, timestamp, opposing fact and question within byte cap',()=>{
 const b=request(),before=JSON.stringify(b),r=prepareCompleteDecisionRequest(b);
 assert.equal(r.ok,true,r.diagnostics.blockReason);assert.ok(r.diagnostics.bytes<=MAX_BYTES);
 assert.deepEqual({...r.body,state:expandDecisionState(r.body.state)},b);
 assert.equal(JSON.stringify(b),before);assert.equal(r.diagnostics.fullContextProtected,true);
 assert.equal(r.diagnostics.fullContextHashBefore,r.diagnostics.fullContextHashAfter);
 assert.equal(Buffer.byteLength(r.serialized),r.diagnostics.bytes);
});
test('all four archived commander inputs preserve their expanded full state or explicitly block',()=>{
 for(const f of require('./fixtures/r241-commanders.json')){
  const b=structuredClone(f.body);b.state.coreMarketPacket=expandMarketPacket(b.state.coreMarketPacket);b.state.record.evidence=expandMarketPacket(b.state.record.evidence);
  const r=prepareCompleteDecisionRequest(b);
  assert.deepEqual({...r.body,state:expandDecisionState(r.body.state)},b);
  assert.equal(r.diagnostics.fullContextProtected,true);assert.equal(r.ok,r.diagnostics.bytes<=MAX_BYTES);
 }
});
test('uncompressible single observation above cap is blocked, never truncated',()=>{
 const b=request();b.state.record.evidence.uniqueEvidence.text=Array.from({length:4000},(_,i)=>require('node:crypto').createHash('sha256').update('unique'+i).digest('hex')).join('');
 const r=prepareCompleteDecisionRequest(b);assert.equal(r.ok,false);assert.equal(r.diagnostics.blockReason,'JEV_COMPLETE_CONTEXT_TOO_LARGE');
 assert.deepEqual({...r.body,state:expandDecisionState(r.body.state)},b);
});
test('lower retry budget never deletes information and original array markers remain literal',()=>{
 const b=request();b.state.record.evidence.literalArrays=[['a',1],['$',2],['Z',3]];
 const r=prepareCompleteDecisionRequest(b,{maxBytes:1000});assert.equal(r.ok,false);
 assert.deepEqual({...r.body,state:expandDecisionState(r.body.state)},b);
});

test('short dictionaries reject cycles, invalid indexes and malformed schemas',()=>{
 const r=prepareCompleteDecisionRequest(request(),{targetBytes:44000});assert.ok(r.body.state.wire);
 const state=structuredClone(r.body.state),w=state.wire;
 if(w.version==='JEV_FULL_STATE_V1'){
  const cyc=structuredClone(state);cyc.wire.values[0]=cyc.wire.valuePrefix+'0';cyc.record=cyc.wire.valuePrefix+'0';
  assert.throws(()=>expandDecisionState(cyc),/VALUE_INVALID/);
  const bad=structuredClone(state);bad.record=bad.wire.valuePrefix+'999999';assert.throws(()=>expandDecisionState(bad),/VALUE_INVALID/);
  const schema=structuredClone(state);Object.values(schema.wire.fields)[0][0]='__proto__';assert.throws(()=>expandDecisionState(schema),/SCHEMA_INVALID/);
 }
});
test('encoding is idempotent; source strings resembling references are preserved',()=>{
 const b=request();b.state.record.evidence.literals=['#0','#~0','a','["@v",0]'];
 const first=prepareCompleteDecisionRequest(b),second=prepareCompleteDecisionRequest(first.body);
 assert.equal(second.ok,true);assert.deepEqual({...second.body,state:expandDecisionState(second.body.state)},b);
 assert.equal(first.serialized,second.serialized);
});
test('production dispatch applies full transport and preserves reported freshness when correcting stale candles',()=>{
 const {prepareTransportRequest}=require('../jev-decision');const b=request();
 b.state.record.evidence.timing={packedAt:1800000001000};
 b.state.coreMarketPacket={coreFrames:{'5m':{available:true,fresh:true,asOf:1799999399999},'15m':{available:true,fresh:true,asOf:1799999999999}}};
 const r=prepareTransportRequest(b),state=expandDecisionState(r.body.state);
 assert.equal(r.diagnostics.policy,'JEV_FULL_STATE_V1');assert.equal(r.ok,true);
 assert.equal(state.coreMarketPacket.coreFrames['5m'].fresh,false);
 assert.equal(state.coreMarketPacket.coreFrames['5m'].transportFreshness.reportedFresh,true);
 assert.equal(state.coreMarketPacket.coreFrames['15m'].fresh,true);assert.equal(b.state.coreMarketPacket.coreFrames['5m'].fresh,true);
});
test('mock provider receives complete entry evidence and archive identifies the encoded record',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {createJevClient}=require('../jev-decision');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-complete-entry-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let sent;
 const client=createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(url,init)=>{sent=JSON.parse(init.body);return new Response(JSON.stringify({answers:{decision:{choice:'WAIT',confidence:.7},reason:{choice:'EVIDENCE'}}}));}});
 const evidence=request().state.record.evidence;
 const out=await client.sovereignSpartacusCommander({sym:'TESTUSDT',plans:[{side:'LONG',px:100,stopPx:99}],evidence});
 assert.ok(sent);assert.deepEqual(expandDecisionState(sent.state).record.evidence,evidence);
 assert.equal(out.entryTrace.recorded,true);assert.equal(out.entryTrace.symbol,'TESTUSDT');
 const archived=JSON.parse(fs.readFileSync(path.join(root,out.entryTrace.relativeFile)));
 assert.equal(archived.requestSize.fullContextProtected,true);assert.deepEqual(archived.body,sent);
});
test('mock provider is never called for an oversized full-context entry',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {createJevClient}=require('../jev-decision');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-complete-block-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let calls=0;
 const client=createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async()=>{calls++;throw new Error('MUST_NOT_SEND');}});
 const out=await client.sovereignSpartacusCommander({sym:'TESTUSDT',plans:[{side:'LONG',px:100,stopPx:99}],evidence:{singleUniqueObservation:'x'.repeat(MAX_BYTES+1000)}});
 assert.equal(calls,0);assert.equal(out.ok,false);assert.equal(out.reason,'JEV_COMPLETE_CONTEXT_TOO_LARGE');
});
test('management mock and audit keep complete evidence for both open positions',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {createJevClient}=require('../jev-decision');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-complete-manage-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let sent;
 const client=createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(url,init)=>{sent=JSON.parse(init.body);return new Response(JSON.stringify({answers:{pos_1:{choice:'HOLD_UNCERTAIN'},pos_2:{choice:'HOLD_UNCERTAIN'}}}));}});
 const openPositions=[{id:'p1',sym:'TESTUSDT',side:'LONG',chart:request().state.record.evidence.chart},{id:'p2',sym:'SECONDUSDT',side:'SHORT',opposingEvidence:{flow:0,trend:'UP',available:false}}];
 await client.sovereignSpartacusManage({openPositions});assert.ok(sent);
 assert.deepEqual(expandDecisionState(sent.state).record.openPositions,openPositions);
 const files=fs.readdirSync(path.join(root,'logs/management-decisions')).filter(n=>n.endsWith('.json'));
 assert.equal(files.length,1);const doc=JSON.parse(fs.readFileSync(path.join(root,'logs/management-decisions',files[0])));
 assert.equal(doc.positions.length,2);assert.equal(doc.requestSize.fullContextProtected,true);assert.deepEqual(doc.body,sent);
});

test('literal legacy value tags do not become dictionary references',()=>{
 const b=request();b.state.record.evidence.literal=['@v',0];
 const r=prepareCompleteDecisionRequest(b);assert.deepEqual({...r.body,state:expandDecisionState(r.body.state)},b);
});
test('sensitive context is blocked and cannot leak into the saved request body',()=>{
 const b=request();b.state.record.evidence.hidden={apiKey:'SYNTHETIC_SECRET_ONLY'};
 const r=prepareCompleteDecisionRequest(b);assert.equal(r.ok,false);
 assert.equal(r.diagnostics.validationError,'JEV_COMPLETE_SENSITIVE_CONTEXT');assert.ok(!r.serialized.includes('SYNTHETIC_SECRET_ONLY'));
});

test('a full 128k observation stays readable plain JSON, not a lossy 48k projection',()=>{
 const b=request();b.state.record.evidence.chart=[];
 b.state.record.evidence.fullText='observation; '.repeat(9800);
 const r=prepareCompleteDecisionRequest(b);
 assert.equal(r.ok,true);assert.ok(r.diagnostics.bytes>48000);
 assert.equal(r.diagnostics.encoding,'PLAIN_JSON');assert.deepEqual(r.body,b);
 assert.equal(r.diagnostics.contextBudget.omittedFields,0);
});

test('provider size rejection never turns into missing evidence or permission to trade',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {createJevClient}=require('../jev-decision');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-complete-provider-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let calls=0;
 const evidence={fullText:'full observation; '.repeat(7000)};
 const client=createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(url,init)=>{
  calls++;assert.equal(init.headers['TypeSafe-Danger-Zone-Long-Context'],'true');
  assert.deepEqual(expandDecisionState(JSON.parse(init.body).state).record.evidence,evidence);
  return new Response(JSON.stringify({error:{message:'max_tokens_exceeded'}}),{status:400});
 }});
 const out=await client.sovereignSpartacusCommander({sym:'TESTUSDT',plans:[{side:'LONG',px:100,stopPx:99}],evidence});
 assert.equal(calls,1);assert.equal(out.ok,false);assert.equal(out.reason,'JEV_HTTP_ERROR');
});

test('provider token limit retries exact dictionary once and remembers it without dropping evidence',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {createJevClient}=require('../jev-decision');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'jev-complete-retry-'));fs.mkdirSync(path.join(root,'config'));fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');let calls=0;
 const evidence=request().state.record.evidence;const bodies=[];
 const client=createJevClient({root,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(url,init)=>{
  calls++;const body=JSON.parse(init.body);bodies.push(body);
  assert.deepEqual(expandDecisionState(body.state).record.evidence,evidence);
  if(calls===1)return new Response(JSON.stringify({error:{message:'max_tokens_exceeded'}}),{status:400});
  assert.ok(body.state.wire);
  return new Response(JSON.stringify({answers:{decision:{choice:'WAIT',confidence:.8},reason:{choice:'EVIDENCE'}}}));
 }});
 const input={sym:'TESTUSDT',plans:[{side:'LONG',px:100,stopPx:99}],evidence};
 assert.equal((await client.sovereignSpartacusCommander(input)).ok,true);assert.equal(calls,2);
 assert.equal((await client.sovereignSpartacusCommander(input)).ok,true);assert.equal(calls,3);
 assert.deepEqual(expandDecisionState(bodies[0].state),expandDecisionState(bodies[1].state));
});
