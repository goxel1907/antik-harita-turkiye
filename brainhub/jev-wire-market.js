'use strict';

// Lossless, self-describing JSON rows. This is a wire representation, not a
// market summary: values, field names, order, nulls and timestamps round-trip.
const VERSION='R2544.34_LOSSLESS_ROWS';
const INDEXED_VERSION='R2544.241_INDEXED_FIELDS';
const PREFIX='@r';
const bytes=v=>Buffer.byteLength(JSON.stringify(v),'utf8');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const safeKey=k=>!['__proto__','prototype','constructor'].includes(k);

function expandMarketPacket(packet){
  if(!packet?.wire)return packet;
  const wire=packet.wire;
  const indexed=wire.version===INDEXED_VERSION;
  if((wire.version!==VERSION&&!indexed)||!object(wire.fields))throw new Error('JEV_WIRE_SCHEMA_INVALID');
  if(indexed&&(!Array.isArray(wire.keys)||wire.keys.length>10000||new Set(wire.keys).size!==wire.keys.length||wire.keys.some(k=>typeof k!=='string'||!safeKey(k))))throw new Error('JEV_WIRE_SCHEMA_INVALID');
  const fields={};
  for(const [tag,keys] of Object.entries(wire.fields)){
    if(!tag.startsWith(PREFIX)||!Array.isArray(keys)||keys.length<2||keys.some(k=>indexed?(typeof k==='string'?!safeKey(k):(!Number.isInteger(k)||k<0||k>=wire.keys.length)):(typeof k!=='string'||!safeKey(k))))throw new Error('JEV_WIRE_SCHEMA_INVALID');
    fields[tag]=indexed?keys.map(k=>typeof k==='string'?k:wire.keys[k]):keys;
    if(new Set(fields[tag]).size!==fields[tag].length)throw new Error('JEV_WIRE_SCHEMA_INVALID');
  }
  const activeValues=new Set();let nodes=0;
  if(wire.values!==undefined&&(!Array.isArray(wire.values)||wire.values.length>10000))throw new Error('JEV_WIRE_VALUES_INVALID');
  const visit=(v,depth=0)=>{
    if(depth>128||++nodes>1000000)throw new Error('JEV_WIRE_EXPANSION_LIMIT');
    if(Array.isArray(v)){
      if(v[0]==='@v'&&wire.values!==undefined){
        const id=v[1];
        if(v.length!==2||!Number.isInteger(id)||id<0||!Array.isArray(wire.values)||id>=wire.values.length||activeValues.has(id))throw new Error('JEV_WIRE_VALUE_INVALID');
        activeValues.add(id);try{return visit(wire.values[id],depth+1);}finally{activeValues.delete(id);}
      }
      const keys=typeof v[0]==='string'&&Object.hasOwn(fields,v[0])?fields[v[0]]:null;
      if(keys){
        if(v.length!==keys.length+1)throw new Error('JEV_WIRE_ROW_INVALID');
        return Object.fromEntries(keys.map((k,i)=>[k,visit(v[i+1],depth+1)]));
      }
      if(typeof v[0]==='string'&&v[0].startsWith(PREFIX))throw new Error('JEV_WIRE_TAG_UNKNOWN');
      return v.map(x=>visit(x,depth+1));
    }
    if(object(v))return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x,depth+1)]));
    return v;
  };
  return Object.fromEntries(Object.entries(packet).filter(([k])=>k!=='wire').map(([k,v])=>[k,visit(v)]));
}

function encodeMarketPacket(packet){
  if(!object(packet)||packet.wire)return {packet,encoded:false};
  const layouts=new Map();let collision=false;
  const count=v=>{
    if(Array.isArray(v)){
      if(typeof v[0]==='string'&&v[0].startsWith(PREFIX))collision=true;
      for(const x of v)count(x);
    }else if(object(v)){
      const keys=Object.keys(v);if(keys.some(k=>!safeKey(k)))collision=true;
      const id=JSON.stringify(keys);const layout=layouts.get(id)||{keys,count:0};layout.count++;layouts.set(id,layout);
      for(const x of Object.values(v))count(x);
    }
  };
  // Keep top-level packet fields readable. Only repeated nested record shapes
  // with a positive total byte saving get a dictionary entry.
  for(const v of Object.values(packet))count(v);
  if(collision)return {packet,encoded:false,reason:'RESERVED_TAG_OR_FIELD'};
  const tags=new Map(),fields={};let i=0;
  for(const [id,l] of [...layouts.entries()].sort((a,b)=>b[1].count-a[1].count)){
    const tag=PREFIX+(i+1);
    if(l.keys.length>1&&l.count*(bytes(l.keys)-bytes(tag)-3)>bytes(l.keys)+tag.length+8){i++;tags.set(id,tag);fields[tag]=l.keys;}
  }
  const visit=v=>{
    if(Array.isArray(v))return v.map(visit);
    if(!object(v))return v;
    const keys=Object.keys(v),tag=tags.get(JSON.stringify(keys));
    return tag?[tag,...keys.map(k=>visit(v[k]))]:Object.fromEntries(keys.map(k=>[k,visit(v[k])]));
  };
  const result={...Object.fromEntries(Object.entries(packet).map(([k,v])=>[k,visit(v)])),wire:{version:VERSION,
    interpretation:'Decode every array starting with @r using wire.fields[tag]: values after the tag correspond to those field names in order. Decode nested rows recursively. These are exact records, not candles or numeric vectors. No market fact is omitted; null, false, zero, prices and timestamps retain their original meaning.',fields}};
  const beforeBytes=bytes(packet),afterBytes=bytes(result);
  if(afterBytes>=beforeBytes)return {packet,encoded:false};
  if(JSON.stringify(expandMarketPacket(result))!==JSON.stringify(packet))throw new Error('JEV_WIRE_ROUND_TRIP_FAILED');
  return {packet:result,encoded:true,beforeBytes,afterBytes,schemaCount:Object.keys(fields).length};
}

// Repeated exact values share a self-contained JSON dictionary. No fact is summarized or removed.
function internMarketValues(packet){
  if(!object(packet)||packet.wire?.values||packet.wire?.version===INDEXED_VERSION)return {packet,encoded:false};
  const counts=new Map();let collision=false;
  const count=v=>{
    if(Array.isArray(v)&&v[0]==='@v')collision=true;
    if(Array.isArray(v)&&typeof v[0]==='string'&&v[0].startsWith(PREFIX)&&!Object.hasOwn(packet.wire?.fields||{},v[0]))collision=true;
    if(object(v)&&Object.keys(v).some(k=>!safeKey(k)))collision=true;
    const key=JSON.stringify(v);if(key?.length>=10)counts.set(key,(counts.get(key)||0)+1);
    if(Array.isArray(v))v.forEach(count);else if(object(v))Object.values(v).forEach(count);
  };
  const data=Object.fromEntries(Object.entries(packet).filter(([k])=>k!=='wire'));
  Object.values(data).forEach(count);if(collision)return {packet,encoded:false,reason:'RESERVED_VALUE_TAG_OR_FIELD'};
  const profitable=new Set();
  for(const [key,n] of counts){
    if(n>1&&(n-1)*Buffer.byteLength(key,'utf8')>n*9+1)profitable.add(key);
  }
  const ids=new Map(),values=[];
  const visit=v=>{
    const key=JSON.stringify(v),share=profitable.has(key);
    if(share&&ids.has(key))return ['@v',ids.get(key)];
    const out=Array.isArray(v)?v.map(visit):object(v)?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x)])):v;
    if(!share)return out;
    const id=values.length;ids.set(key,id);values.push(out);return ['@v',id];
  };
  const result={...Object.fromEntries(Object.entries(data).map(([k,v])=>[k,visit(v)])),wire:{...(packet.wire||{version:VERSION,fields:{}}),values,
    interpretation:'Lossless JSON: ["@rN",...values] maps to wire.fields["@rN"] in field order. ["@v",i] means recursively decode wire.values[i]. Preserve null, false, zero, prices and timestamps exactly. No fact is omitted.'}};
  const beforeBytes=bytes(packet),afterBytes=bytes(result);
  if(afterBytes>=beforeBytes)return {packet,encoded:false};
  if(JSON.stringify(expandMarketPacket(result))!==JSON.stringify(expandMarketPacket(packet)))throw new Error('JEV_WIRE_VALUE_ROUND_TRIP_FAILED');
  return {packet:result,encoded:true,beforeBytes,afterBytes,valueCount:values.length};
}
// Last-resort lossless encoding: repeated schema field names share a local
// dictionary. Market records and existing value references are untouched.
function compactMarketFieldNames(packet){
  if(!object(packet)||packet.wire?.version!==VERSION||!object(packet.wire.fields))return {packet,encoded:false};
  const original=expandMarketPacket(packet),keys=[],ids=new Map(),fields={},counts=new Map();
  for(const names of Object.values(packet.wire.fields))for(const name of names)counts.set(name,(counts.get(name)||0)+1);
  for(const [name,n] of [...counts.entries()].sort((a,b)=>b[1]-a[1])){
    if((n-1)*bytes(name)>n*String(keys.length).length+1){ids.set(name,keys.length);keys.push(name);}
  }
  for(const [tag,names] of Object.entries(packet.wire.fields)){
    fields[tag]=names.map(name=>ids.has(name)?ids.get(name):name);
  }
  const result={...packet,wire:{...packet.wire,version:INDEXED_VERSION,keys,fields,
    interpretation:'Local lossless JSON: ["@rN",...v] maps v to wire.fields[tag] in order; string fields are names, integer fields index wire.keys. ["@v",i] recursively expands wire.values[i]. All JSON values and types stay exact.'}};
  const beforeBytes=bytes(packet),afterBytes=bytes(result);
  if(afterBytes>=beforeBytes)return {packet,encoded:false};
  if(JSON.stringify(expandMarketPacket(result))!==JSON.stringify(original))throw new Error('JEV_WIRE_FIELD_ROUND_TRIP_FAILED');
  return {packet:result,encoded:true,beforeBytes,afterBytes};
}
module.exports={VERSION,INDEXED_VERSION,encodeMarketPacket,expandMarketPacket,internMarketValues,compactMarketFieldNames};
