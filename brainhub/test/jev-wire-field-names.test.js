'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {encodeMarketPacket,internMarketValues,compactMarketFieldNames,expandMarketPacket}=require('../jev-wire-market');
const fixture=()=>({frames:Array.from({length:120},(_,i)=>({
  sourceTimestamp:1796412174506+i,observedPrice:0.031430000000000004+i,
  currentBuyQuote:0,currentSellQuote:19.8,unknownValue:null,isComplete:false,
  ['optionalMeasurement'+(i%12)]:i
}))});
test('field-name references shrink overlapping layouts without changing a single JSON fact',()=>{
  const raw=fixture(),rows=encodeMarketPacket(raw),shared=internMarketValues(rows.packet);
  const before=shared.packet,r=compactMarketFieldNames(before);
  assert.equal(r.encoded,true);assert.ok(r.afterBytes<r.beforeBytes);
  assert.deepEqual(expandMarketPacket(r.packet),raw);
  assert.deepEqual(expandMarketPacket(before),raw);
  assert.equal(compactMarketFieldNames(r.packet).encoded,false);
});
test('indexed schemas reject invalid keys and indexes instead of changing field meaning',()=>{
  const r=compactMarketFieldNames(encodeMarketPacket(fixture()).packet).packet;
  for(const bad of [-1,99999,1.5,'constructor']){
    const copy=structuredClone(r);Object.values(copy.wire.fields)[0][0]=bad;
    assert.throws(()=>expandMarketPacket(copy),/JEV_WIRE_SCHEMA_INVALID/);
  }
  const unsafe=structuredClone(r);unsafe.wire.keys[0]='__proto__';
  assert.throws(()=>expandMarketPacket(unsafe),/JEV_WIRE_SCHEMA_INVALID/);
  assert.equal(compactMarketFieldNames({price:1}).encoded,false);
});
