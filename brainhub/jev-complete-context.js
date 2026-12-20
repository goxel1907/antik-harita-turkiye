'use strict';
// Full SPARTACUS context transport. This module never ranks, rounds, summarizes,
// removes or invents observations. Byte equality is not evidence of source accuracy.
const crypto=require('node:crypto');
const {VERSION,INDEXED_VERSION,encodeMarketPacket,internMarketValues,compactMarketFieldNames,expandMarketPacket}=require('./jev-wire-market');
const FULL_VERSION='JEV_FULL_STATE_V1';
// Application safety ceiling, NOT a provider byte/token limit. OpenRouter lists
// 262,144 context tokens for typesafe/jev-1.13. Keep plain, readable full JSON
// below 192k UTF-8 bytes; never equate byte counts with billed token counts.
// https://openrouter.ai/typesafe/jev-1.13 (verified 2026-12-12)
const MAX_BYTES=192000;
const LONG_CONTEXT_HEADERS=Object.freeze({'TypeSafe-Danger-Zone-Long-Context':'true'});
const jsonBytes=v=>Buffer.byteLength(JSON.stringify(v),'utf8');
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

// R300: local, labelled tables for full execution candles only. No deltas,
// external cache, shared state between requests, rounding or implicit timestamps.
const TABLE_VERSION='JEV_OHLCV_TABLES_V1';
const CANDLE_FIELDS=new Set(['openTime','open','high','low','close','volume','closeTime','quoteVolume','takerBuyQuote','takerBuyBase','trades']);
const validColumns=cols=>Array.isArray(cols)&&cols.length>=6&&cols.length<=CANDLE_FIELDS.size
  && cols.every(k=>CANDLE_FIELDS.has(k))&&new Set(cols).size===cols.length
  && ['openTime','open','high','low','close','closeTime'].every(k=>cols.includes(k));
const scalar=v=>v===null||Number.isFinite(v);
function mapCandleTables(state,decode=false){
  const record=state?.record;
  const entry=record?.contract==='SPARTACUS_COMMANDER_V1';
  const list=entry?record?.evidence?.executionContexts:
    record?.contract==='R2544.232_SPARTACUS_MANAGE'?record.openPositions:null;
  const invalid=()=>{throw Error('JEV_CANDLE_TABLE_INVALID');};
  if(!Array.isArray(list))return decode?invalid():state;
  let tables=0,collision=false;
  const frame=f=>{
    const data=f?.candles;
    if(data==null)return f;
    if(decode){
      if(Array.isArray(data))return f;
      const {columns,rows}=data;
      if(!object(data)||Object.keys(data).length!==2||!validColumns(columns)
        ||!Array.isArray(rows)||rows.length<16||rows.length>1000)return invalid();
      tables++;
      const candles=rows.map(row=>{
        if(!Array.isArray(row)||row.length!==columns.length||!row.every(scalar))return invalid();
        const c={};for(let j=0;j<columns.length;j++)c[columns[j]]=row[j];
        return c;
      });
      return {...f,candles};
    }
    if(!Array.isArray(data)){collision=true;return f;}
    if(data.length<16||data.length>1000||!object(data[0]))return f;
    const columns=Object.keys(data[0]);
    if(!validColumns(columns))return f;
    const rows=[];
    for(const c of data){
      if(!object(c))return f;
      const keys=Object.keys(c);
      if(keys.length!==columns.length||keys.some((k,i)=>k!==columns[i]||!scalar(c[k])))return f;
      rows.push(Object.values(c));
    }
    tables++;
    return {...f,candles:{columns,rows}};
  };
  const context=c=>{
    if(!object(c))return c;
    const out={...c};
    if(c.closed1m)out.closed1m=frame(c.closed1m);
    if(object(c.timeframes)){
      out.timeframes={...c.timeframes};
      for(const tf of ['3m','5m'])if(c.timeframes[tf])out.timeframes[tf]=frame(c.timeframes[tf]);
    }
    return out;
  };
  const updated=list.map(x=>entry?context(x):x?.executionContext?{...x,executionContext:context(x.executionContext)}:x);
  if(!tables||collision)return decode?invalid():state;
  const out={...state,record:entry?{...record,evidence:{...record.evidence,executionContexts:updated}}:{...record,openPositions:updated}};
  if(decode){
    if(tables!==state.wire.tables)return invalid();
    delete out.wire;
  }else out.wire={version:TABLE_VERSION,tables,
    interpretation:'For each candles table, read rows in order. Each cell belongs to the column directly above it by index. All timestamps, OHLC prices, volumes, nulls and zeros are literal. Each table has its own columns.'};
  return out;
}

function expandDecisionState(state){
  if(state?.wire?.version===TABLE_VERSION)return mapCandleTables(state,true);
  if(state?.wire?.version!==FULL_VERSION)return expandMarketPacket(state);
  const w=state.wire;
  if(!object(w.fields)||typeof w.valuePrefix!=='string'||!w.valuePrefix)throw new Error('JEV_COMPLETE_SCHEMA_INVALID');
  const tags=Object.keys(w.fields);
  if(tags.length>10000||tags.some(k=>!k||['__proto__','constructor','prototype'].includes(k)))throw new Error('JEV_COMPLETE_SCHEMA_INVALID');
  const names=new Map(tags.map((tag,i)=>[tag,'@r'+(i+1)]));
  let nodes=0;
  const visit=(v,depth=0)=>{
    if(depth>128||++nodes>1000000)throw new Error('JEV_COMPLETE_EXPANSION_LIMIT');
    if(Array.isArray(v)){
      const tag=v[0];
      if(typeof tag==='string'&&names.has(tag))return [names.get(tag),...v.slice(1).map(x=>visit(x,depth+1))];
      return v.map(x=>visit(x,depth+1));
    }
    if(typeof v==='string'&&v.startsWith(w.valuePrefix)){
      const id=v.slice(w.valuePrefix.length);
      if(!/^(0|[1-9][0-9]*)$/.test(id)||!Array.isArray(w.values)||Number(id)>=w.values.length)throw new Error('JEV_COMPLETE_VALUE_INVALID');
      return ['@v',Number(id)];
    }
    if(object(v))return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x,depth+1)]));
    return v;
  };
  const data=Object.fromEntries(Object.entries(state).filter(([k])=>k!=='wire'));
  const legacy={...visit(data),wire:{version:w.keys?INDEXED_VERSION:VERSION,
    fields:Object.fromEntries(tags.map(t=>[names.get(t),w.fields[t]])),
    ...(w.keys?{keys:w.keys}:{}),...(Array.isArray(w.values)?{values:w.values.map(v=>visit(v))}:w.values!==undefined?{values:w.values}:{})}};
  return expandMarketPacket(legacy);
}

function normalizeState(input){
  const state=expandDecisionState(input);
  if(!object(state))throw new Error('JEV_COMPLETE_STATE_INVALID');
  if(state.coreMarketPacket)state.coreMarketPacket=expandMarketPacket(state.coreMarketPacket);
  if(state.record){state.record=expandMarketPacket(state.record);
    if(state.record.evidence)state.record.evidence=expandMarketPacket(state.record.evidence);}
  return state;
}

const encodedStateMemo=new WeakMap();
function encodeDecisionState(original){
  const canMemo=object(original);
  let memoRaw=null;
  if(canMemo){
    try{memoRaw=JSON.stringify(original);const hit=encodedStateMemo.get(original);if(hit&&hit.rawJson===memoRaw)return hit.encoded;}catch{}
  }
  // Existing dictionaries remain the single source of row/value semantics.
  let packet=original;
  for(const encode of [encodeMarketPacket,internMarketValues,compactMarketFieldNames])packet=encode(packet).packet;
  if(!packet.wire)return original;
  const literalHeads=new Set(),literalStrings=[];
  const collect=v=>{if(typeof v==='string')literalStrings.push(v);if(Array.isArray(v)){if(typeof v[0]==='string')literalHeads.add(v[0]);v.forEach(collect);}else if(object(v))Object.values(v).forEach(collect);};
  collect(original);
  const alphabet='abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!#$%&()*+,-./:;<=>?@[]^_{|}~';
  let sequence=0;
  const nextTag=()=>{let tag;do{const i=sequence++;tag=i<alphabet.length?alphabet[i]:'~'+(i-alphabet.length).toString(36);}while(literalHeads.has(tag));return tag;};
  let valuePrefix='#';while(literalStrings.some(s=>s.startsWith(valuePrefix)))valuePrefix+='~';
  const rowTags=new Map(Object.keys(packet.wire.fields).map(t=>[t,nextTag()]));
  const visit=v=>{
    if(Array.isArray(v)){
      if(packet.wire.values&&v[0]==='@v')return valuePrefix+v[1];
      if(typeof v[0]==='string'&&rowTags.has(v[0]))return [rowTags.get(v[0]),...v.slice(1).map(visit)];
      return v.map(visit);
    }
    return object(v)?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,visit(x)])):v;
  };
  const data=Object.fromEntries(Object.entries(packet).filter(([k])=>k!=='wire'));
  const candidate={...visit(data),wire:{version:FULL_VERSION,valuePrefix,
    interpretation:'Exact full-state JSON. Arrays whose first string is a wire.fields key are records: remaining values map to those fields in order. Integer field names index wire.keys. A string wire.valuePrefix + decimal index references wire.values[index]. Decode recursively before evaluating ALL evidence, including contradictions. Null, false, zero, time and precision are unchanged.',
    fields:Object.fromEntries(Object.entries(packet.wire.fields).map(([tag,keys])=>[rowTags.get(tag),keys])),
    ...(packet.wire.keys?{keys:packet.wire.keys}:{}),...(packet.wire.values?{values:packet.wire.values.map(visit)}:{})}};
  if(JSON.stringify(expandDecisionState(candidate))!==JSON.stringify(original))throw new Error('JEV_COMPLETE_ROUND_TRIP_FAILED');
  const chosen=[original,packet,candidate].reduce((a,b)=>jsonBytes(a)<=jsonBytes(b)?a:b);
  if(canMemo&&memoRaw!==null)encodedStateMemo.set(original,{rawJson:memoRaw,encoded:chosen});
  return chosen;
}

function rejectSecrets(value){
  if(typeof value==='string'&&(/Bearer\s+\S+/i.test(value)||/sk-or-v1-[a-zA-Z0-9_-]{10,}/.test(value)))throw new Error('JEV_COMPLETE_SENSITIVE_CONTEXT');
  if(Array.isArray(value))value.forEach(rejectSecrets);
  else if(object(value))for(const [key,item] of Object.entries(value)){
    if(/^(api.?key|api.?secret|authorization|password|credentials?|headers|access.?token|refresh.?token)$/i.test(key))throw new Error('JEV_COMPLETE_SENSITIVE_CONTEXT');
    rejectSecrets(item);
  }
}

function validateSharedFrames(record){
  const list=record?.evidence?.executionContexts;
  if(!Array.isArray(list)||!list.some(x=>x?.side||x?.closed1m?.candlePath||x?.timeframes?.['3m']?.candlePath||x?.timeframes?.['5m']?.candlePath))return true;
  const sides=Object.keys(record.executablePlans||{});
  if(sides.length!==list.length||new Set(list.map(c=>c?.side)).size!==list.length)return false;
  for(const [i,ctx] of list.entries()){
    if(!ctx||!sides.includes(ctx.side)||ctx.symbol!==list[0].symbol||(record.symbol&&ctx.symbol!==record.symbol))return false;
    for(const key of ['1m','3m','5m']){
      const select=x=>key==='1m'?x.closed1m:x.timeframes?.[key];
      const base=select(list[0]),row=select(ctx);
      const path=key==='1m'?'closed1m.candles':'timeframes.'+key+'.candles';
      if(!Array.isArray(base?.candles)||!row)return false;
      if(i===0){
        if((base.candles.at(-1)?.closeTime??null)!==base.lastClosedAt)return false;
        if(base.candles.some((c,j,a)=>!Number.isFinite(c.closeTime)||(j&&c.closeTime<=a[j-1].closeTime)))return false;
      }else if(row.candles||row.candlesSharedRef!=='executionContexts[0]'||row.candlePath!==path||
        row.candleSha256!==hash(base.candles)||row.candleCount!==base.candles.length||row.lastClosedAt!==base.lastClosedAt||row.status!==base.status)return false;
    }
  }
  return true;
}
function prepareCompleteDecisionRequest(input,opts={}){
  const maxBytes=Number.isFinite(Number(opts.maxBytes))&&Number(opts.maxBytes)>0?Math.min(MAX_BYTES,Number(opts.maxBytes)):MAX_BYTES;
  const targetBytes=Number.isFinite(Number(opts.targetBytes))&&Number(opts.targetBytes)>0?Math.min(maxBytes,Number(opts.targetBytes)):maxBytes;
  const original=JSON.stringify(input), originalBytes=Buffer.byteLength(original);
  let body=JSON.parse(original);
  try{
    rejectSecrets(body);
    const encoded=body.state?.wire||body.state?.coreMarketPacket?.wire||body.state?.record?.wire||body.state?.record?.evidence?.wire;
    body.state=normalizeState(body.state);
    if(encoded)rejectSecrets(body); // check decoded keys too, including indexed field names
    const normalized=encoded?JSON.stringify(body):original;
    const sourceContextHash=crypto.createHash('sha256').update(normalized).digest('hex');let freshnessCorrections=0;
    // Preserve the existing 5m/15m freshness rule separately from byte packing.
    // A corrected derived flag retains the upstream report alongside it.
    if(opts.revalidateCoreFrames&&body.state.record?.contract==='SPARTACUS_COMMANDER_V1'){
      const packedAt=body.state.record.evidence?.timing?.packedAt;
      if(Number.isFinite(packedAt))for(const [tf,interval] of [['5m',300000],['15m',900000]]){
        const frame=body.state.coreMarketPacket?.coreFrames?.[tf];
        if(!object(frame))continue;
        const fresh=frame.available===true&&frame.asOf===Math.floor(packedAt/interval)*interval-1;
        if(frame.fresh!==fresh){
          freshnessCorrections++;
          frame.transportFreshness={reportedFresh:frame.fresh??null,packedAt,expectedClose:Math.floor(packedAt/interval)*interval-1};
          frame.fresh=fresh;
        }
      }
    }
    const fullContextHashBefore=freshnessCorrections?hash(body):sourceContextHash;
    const beforeBytes=freshnessCorrections?jsonBytes(body):Buffer.byteLength(normalized);
    const sectionBytes=Object.fromEntries(Object.entries(body.state).map(([k,v])=>[k,jsonBytes(v)]));
    if(beforeBytes>targetBytes)body.state=encodeDecisionState(body.state);
    else if(beforeBytes>=12000){
      // Existing full-state dictionary still takes priority on oversize/retry.
      const candidate=mapCandleTables(body.state);
      if(candidate!==body.state&&jsonBytes(candidate)<Object.values(sectionBytes).reduce((a,b)=>a+b,0))body.state=candidate;
    }
    const decoded={...body,state:expandDecisionState(body.state)};
    const fullContextHashAfter=hash(decoded),fullContextProtected=fullContextHashBefore===fullContextHashAfter;
    const serialized=JSON.stringify(body),bytes=Buffer.byteLength(serialized,'utf8');
    const blockReason=!validateSharedFrames(decoded.state.record)?'JEV_SHARED_FRAME_MISMATCH':!fullContextProtected?'JEV_COMPLETE_CONTEXT_CHANGED':bytes>maxBytes?'JEV_COMPLETE_CONTEXT_TOO_LARGE':null;
    const diagnostics={policy:FULL_VERSION,beforeBytes,originalBytes,bytes,maxBytes,targetBytes,sectionBytes,
      stateBytes:jsonBytes(body.state),questionsBytes:jsonBytes(body.questions??null),
      fullContextProtected,fullContextHashBefore,fullContextHashAfter,sourceContextHash,freshnessCorrections,
      coreTruthProtected:fullContextProtected,coreTruthHash:fullContextHashAfter,
      secondaryTrimApplied:false,trimStepsApplied:[],blockReason,
      encoded:Boolean(body.state.wire),encoding:body.state.wire?.version||'PLAIN_JSON',
      contextBudget:{policy:FULL_VERSION,hardMaxBytes:maxBytes,usedBytes:bytes,hardHeadroomBytes:maxBytes-bytes,
        providerContextTokens:262144,providerAcceptanceVerified:false,byteLimitKind:'LOCAL_SAFETY_CEILING',longContextRequested:true,
        coreTruthProtected:fullContextProtected,omittedFields:0}};
    return {ok:!blockReason,body,serialized,diagnostics,contextRecord:decoded.state.record,contextMarket:decoded.state.coreMarketPacket};
  }catch(error){
    if(error.message==='JEV_COMPLETE_SENSITIVE_CONTEXT'){
      const r=body.state?.record;
      body={state:{record:{contract:['SPARTACUS_COMMANDER_V1','R2544.232_SPARTACUS_MANAGE'].includes(r?.contract)?r.contract:null,
        symbol:/^[A-Z0-9]{1,28}USDT$/.test(r?.symbol||'')?r.symbol:null}},blockedPayload:'SENSITIVE_CONTEXT_NOT_RECORDED'};
    }
    const serialized=JSON.stringify(body),bytes=Buffer.byteLength(serialized,'utf8');
    return {ok:false,body,serialized,diagnostics:{policy:FULL_VERSION,originalBytes,bytes,maxBytes,targetBytes,
      fullContextProtected:false,coreTruthProtected:false,blockReason:'JEV_COMPLETE_CONTEXT_INVALID',
      validationError:/^JEV_[A-Z_]+$/.test(error.message)?error.message:'INVALID_JSON_CONTEXT'}};
  }
}
module.exports={validateSharedFrames,FULL_VERSION,MAX_BYTES,LONG_CONTEXT_HEADERS,prepareCompleteDecisionRequest,expandDecisionState,normalizeState,encodeDecisionState};
