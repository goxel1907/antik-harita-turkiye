'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {expandDecisionState,prepareCompleteDecisionRequest:prepare}=require('../jev-complete-context');
const {protectedCoreTruth}=require('../jev-decision');
const table='JEV_OHLCV_TABLES_V1';
const frames=(side='LONG')=>({side,symbol:'DEMOUSDT',timeframes:{'3m':{candles:[],lastClosedAt:null},'5m':{candles:[],lastClosedAt:null}},closed1m:{lastClosedAt:1797000000000+79*60000-1,candles:Array.from({length:79},(_,i)=>({
  openTime:1797000000000+i*60000,open:0.000012300001,high:2,low:0.00001,close:0.00001345678901234,
  volume:i,closeTime:1797000059999+i*60000,quoteVolume:i===4?null:2.75,takerBuyQuote:0}))}});
const body=manage=>({model:'typesafe/jev-1.13',state:{description:'Keep SHORT and LONG evidence',record:manage?
  {contract:'R2544.232_SPARTACUS_MANAGE',openPositions:['LONG','SHORT'].map(side=>({side,executionContext:frames(side),stopPx:1,pnlR:0,partialDone:false}))}:
  {contract:'SPARTACUS_COMMANDER_V1',symbol:'DEMOUSDT',executablePlans:{LONG:{}},evidence:{executionContexts:[frames()],opposing:{valid:false,reason:'çelişki'}}}},
  questions:{decision:{type:'choice',criteria:{LONG:'L',SHORT:'S',WAIT:'W'}}}});
for(const manage of [false,true])test('R300 lossless readable candle tables, no state between calls '+(manage?'manage':'entry'),()=>{
 const b=body(manage),old=JSON.stringify(b),r=prepare(b);
 assert.equal(r.ok,true);assert.equal(r.diagnostics.encoding,table);
 assert.ok(r.diagnostics.bytes<r.diagnostics.beforeBytes*.8);
 const x=JSON.parse(r.serialized),restored=expandDecisionState(x.state);
 assert.equal(JSON.stringify({...x,state:restored}),old);assert.equal(JSON.stringify(b),old);
 assert.deepEqual(protectedCoreTruth(x),protectedCoreTruth(b));
 assert.equal(r.diagnostics.contextBudget.omittedFields,0);
 assert.equal(r.diagnostics.fullContextHashBefore,r.diagnostics.fullContextHashAfter);
 assert.equal(prepare(x).serialized,r.serialized);
 assert.deepEqual(x.questions,b.questions);
 const c=manage?x.state.record.openPositions[1].executionContext:x.state.record.evidence.executionContexts[0];
 assert.deepEqual(c.closed1m.candles.columns,Object.keys(frames().closed1m.candles[0]));
 assert.equal(c.closed1m.candles.rows.length,79);
 c.closed1m.candles.rows[0].pop();assert.equal(prepare(x).ok,false);
});
test('R300 refuses malformed wire headers, nonuniform data stays literal, nested secrets blocked',()=>{
 const b=body(false),list=b.state.record.evidence.executionContexts[0].closed1m.candles;
 list[5].unknown='do not lose';assert.deepEqual(prepare(b).body,b);
 delete list[5].unknown;const packed=prepare(b).body;
 packed.state.record.evidence.executionContexts[0].closed1m.candles.columns[0]='__proto__';
 assert.equal(prepare(packed).ok,false);
 list[6].apiKey='sensitive';assert.equal(prepare(b).ok,false);
 assert.equal(prepare(b).serialized.includes('sensitive'),false);
});
test('R300 small or unrelated contexts remain unchanged, size cap still enforced',()=>{
 const b=body(false); b.state.record.contract='OTHER';assert.deepEqual(prepare(b).body,b);
 assert.equal(prepare(body(true),{maxBytes:100}).ok,false);
 const small=body(false);small.state.record.evidence.executionContexts[0].closed1m.candles.length=1;
 assert.deepEqual(prepare(small).body,small);
});
