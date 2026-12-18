'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {measure,brief,guard}=require('../microstructure-state');
const {createJevClient}=require('../jev-decision');
const now=1800000000000;
test('R332 shard does not fabricate buyer or trade time on malformed WS prints',()=>{
 const {StreamingMarket}=require('../market');
 const m=new StreamingMarket({WebSocketImpl:null,now:()=>now,tradeShards:true,publicShardSize:7});
 assert.equal(m.tradeShards,true);
 const t=m.ensureSymbol('BTCUSDT'),x={e:'aggTrade',s:'BTCUSDT',E:now,T:now,a:1,p:'100',q:'600',m:false};
 for(const invalid of [{m:null},{T:undefined},{a:undefined},{T:0},{m:'false'}])m.ingest({...x,...invalid});
 assert.equal(t.trades.length,0);m.ingest(x);
 assert.deepEqual(read(t.trades).agg50k3s,{buyUsd:60000,sellUsd:0,n:1});
});
const tx=(id,delay,quote,sign=1)=>({id,at:now-delay,quote,sign,price:100,qty:quote/100});
function read(trades){
 const book={at:now,bid:99.9,ask:100.1};
 return brief(measure({trades,book,bookHistory:[book]},now))
}
test('R332 total bar turnover cannot stand in for a large observed aggTrade',()=>{
 const a=read([tx(1,2999,30000),tx(2,20,30000)]);
 assert.deepEqual(a.agg50k3s,{buyUsd:0,sellUsd:0,n:0});
 assert.equal(a.authority,'JEV');assert.equal(a.canExecute,false);
});
test('R332 exchange timestamps, 50k boundary, side and REST are preserved',()=>{
 const a=read([tx(80,3000,60000),tx(81,2999,50000),{...tx(82,3,75000,-1),source:'REST_AGGTRADES'},tx(83,0,49999.99),tx(84,-1,1e7)]);
 assert.deepEqual(a.agg50k3s,{buyUsd:50000,sellUsd:75000,n:2});
 assert.equal(a.tradeAgeMs,0);
});
test('R332 null for no prints, invalid side, ordering, duplicates, gaps or missing ID',()=>{
 for(const tape of [[],[tx(1,3001,55000)],[tx(1,-1,88000)],[tx(null,1,60000)],[tx(1,1,60000,0)],[tx(1,1,-1)],[tx(1,10,60000),tx(3,5,70000)],[tx(1,1,60000),tx(2,5,60000)],[tx(1,1,80000),tx(1,1,80000)]])
  assert.equal(read(tape).agg50k3s,null);
});
test('R332 classifications and safety guards independent of large-print evidence',()=>{
 const a=read([tx(1,1,50000)]),b=read([tx(1,1,49999)]);
 for(const side of ['LONG','SHORT']){assert.equal(guard(a,side),guard(b,side));assert.deepEqual(a[side],b[side])}
});
test('R332 actual commander and management serializers preserve advisory observations and decisions',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'r332-test-'));fs.mkdirSync(path.join(root,'config'));
 fs.writeFileSync(path.join(root,'config/jev.json'),'{"enabled":true}');
 let wire;
 const mm=read([tx(15,120,52000),tx(16,5,65000,-1)]);
 const client=createJevClient({root,clock:()=>now,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(u,i)=>{
 wire=JSON.parse(i.body);assert.ok(Buffer.byteLength(i.body)<48000);
 return new Response(JSON.stringify({answers:{decision:{choice:'WAIT',confidence:.8,probabilities:{WAIT:.8}},reason:{choice:'EVIDENCE'},pos_1:{choice:'HOLD_THESIS',confidence:.8,probabilities:{HOLD_THESIS:.8}}}}))}});
 const a=await client.sovereignSpartacusCommander({sym:'ABCUSDT',plans:[{side:'LONG',px:100,stopPx:99}],evidence:{agents:{mm},snapshotId:'abc1'}});
 assert.equal(a.decision,'WAIT');assert.match(wire.state.description,/agg50k3s/);
 assert.deepEqual(wire.state.record.evidence.agents.mm.agg50k3s,{buyUsd:52000,sellUsd:65000,n:2});
 const row={id:'p',sym:'ABCUSDT',priceFresh:true,curPx:101,entry:100,side:'LONG',mm,quoteEvidence:{last:{observedAt:now-200}}};
 const b=await client.sovereignSpartacusManage({openPositions:[row]});
 assert.equal(b.posActions[0].action,'HOLD');assert.match(wire.state.description,/agg50k3s/);
 assert.deepEqual(wire.state.record.openPositions[0].mm.agg50k3s,mm.agg50k3s);
});
