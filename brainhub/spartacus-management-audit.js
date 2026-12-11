'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {expandMarketPacket}=require('./jev-wire-market');
const CONTRACT='R2544.232_SPARTACUS_MANAGE';
const MAX_BYTES=128*1024*1024;
function redact(value){
  if(Array.isArray(value))return value.map(redact);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>!/(api.?key|api.?secret|authorization|password|credential|headers|access.?token|refresh.?token)/i.test(k)).map(([k,v])=>[k,redact(v)]));
  if(typeof value==='string')return value.replace(/Bearer\s+\S+/gi,'[REDACTED]').replace(/sk-or-v1-[a-zA-Z0-9_-]+/g,'[REDACTED]');
  return value;
}
function directory(root){
  const dir=path.join(root,'logs','management-decisions');fs.mkdirSync(dir,{recursive:true});
  let bytes=0;for(const f of fs.readdirSync(dir,{withFileTypes:true}))if(f.isFile())bytes+=fs.statSync(path.join(dir,f.name)).size;
  if(bytes>=MAX_BYTES)throw new Error('MANAGEMENT_AUDIT_CAPACITY');
  return dir;
}
function saveManagementTrace(root,prepared,{trace=null,at,reply=null,parentId,status,attempts=0}={}){
  const rawRecord=prepared?.contextRecord||prepared?.body?.state?.record;if(rawRecord?.contract!==CONTRACT)return null;
  const requestId=trace?.requestId||crypto.randomUUID();
  const meta={requestId,requestHash:crypto.createHash('sha256').update(prepared.serialized).digest('hex'),relativeFile:path.join('logs','management-decisions',requestId+'.json'),at:trace?.at||at,parentId:parentId??trace?.parentId??null};
  try{
    const record=expandMarketPacket(rawRecord);
    const dir=directory(root),completedAt=reply?.at||new Date().toISOString();
    // Only the prepared model/state/questions payload is eligible; HTTP options are never accepted.
    const source=JSON.parse(prepared.serialized);
    const doc=redact({...meta,version:'SPARTACUS_MANAGEMENT_AUDIT_V1',contract:CONTRACT,
      positions:(record.openPositions||[]).map(p=>({id:p.id,sym:p.sym,side:p.side})),
      status:status||trace?.status||(!prepared.ok?'PREFLIGHT_BLOCKED':'PREPARED'),attempts,
      bytes:prepared.diagnostics.bytes,requestSize:prepared.diagnostics,
      body:{model:source.model,state:source.state,questions:source.questions},reply,
      completedAt:reply?completedAt:null,durationMs:reply?Math.max(0,Date.parse(reply.at||completedAt)-Date.parse(meta.at)):null});
    const serialized=JSON.stringify(doc);if(Buffer.byteLength(serialized)>256000)throw new Error('MANAGEMENT_AUDIT_RECORD_TOO_LARGE');
    const file=path.join(dir,requestId+'.json');fs.writeFileSync(file+'.tmp',serialized,'utf8');fs.renameSync(file+'.tmp',file);
    return {...meta,recorded:true,status:doc.status};
  }catch(e){return {...meta,recorded:false,reason:e.message==='MANAGEMENT_AUDIT_CAPACITY'?'MANAGEMENT_AUDIT_CAPACITY':'MANAGEMENT_TRACE_WRITE_FAILED'};}
}
function recordManagementExecution(root,trace,event){
  if(!trace?.requestId||!/^[a-zA-Z0-9-]+$/.test(trace.requestId))return {recorded:false,reason:'MANAGEMENT_TRACE_UNAVAILABLE'};
  try{
    const dir=directory(root),file=path.join(dir,trace.requestId+'.execution.jsonl');
    fs.appendFileSync(file,JSON.stringify(redact({...event,requestId:trace.requestId,requestHash:trace.requestHash}))+'\n','utf8');return {recorded:true};
  }catch(e){return {recorded:false,reason:e.message==='MANAGEMENT_AUDIT_CAPACITY'?'MANAGEMENT_AUDIT_CAPACITY':'MANAGEMENT_EXECUTION_WRITE_FAILED'};}
}
module.exports={CONTRACT,saveManagementTrace,recordManagementExecution};
