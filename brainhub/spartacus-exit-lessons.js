'use strict';
// R336: read-only exit counterfactuals. No exchange client, decision or execution ability.
const fs=require('node:fs'),path=require('node:path');
const MIN=60000,round=x=>Math.round(x*1e8)/1e8,positive=x=>Number.isFinite(x)&&x>0;
function check(x){if(!x)throw Error('INCOMPLETE_HISTORY')}
function facts(x){
 if(!x?.id||!x.why||!['string','number'].includes(typeof x.id)||!['LIVE','TEST'].includes(x.mode)||!['LONG','SHORT'].includes(x.side)||
    !/^[A-Z0-9]{1,28}USDT$/.test(x.sym)||!positive(x.entry)||!positive(x.initialStop)||
    !Number.isFinite(x.netUsd)||!Number.isFinite(x.feeUsd)||x.fillsVerified!==true||
    x.exitQuantityComplete!==true||x.fillHistoryComplete!==true||!Array.isArray(x.exitFills)||!x.exitFills.length)return null;
 const sign=x.side==='LONG'?1:-1,risk=(x.entry-x.initialStop)*sign;
 const filled=x.exitFills,orig=x.initialQty??x.qty;
 if(!(risk>0&&positive(orig))||filled.some(f=>!positive(f?.qty)||!positive(f.price)||
    !Number.isSafeInteger(f.time)||f.time<=0||!/^\d+$/.test(String(f.orderId))||Number(f.orderId)<=0))return null;
 const last=filled.reduce((a,f)=>Math.max(a,f.time),0);
 if((x.exitTiming?.lastExitFillAt!=null&&x.exitTiming.lastExitFillAt!==last)||
    Math.abs(filled.reduce((a,f)=>a+f.qty,0)-orig)>orig*1e-7)return null;
 // A locally executed profit close may carry a stop label but has no exchange algo.
 const localClose=x.exitTiming?.detectionSource==='BOT_CLOSE_ORDER'&&x.exitAttribution?.authority==='SYSTEM'&&
   x.exitAttribution.exitLearningEligible===true&&x.closeOrder?.status==='FILLED'&&x.closeOrder.orderId!=null&&x.exitEvidence?.matched!==true&&
   String(x.closeOrder.orderId)===String(filled.find(f=>f.time===last).orderId)&&
   positive(Number(x.closeOrder.executedQty))&&Math.abs(Number(x.closeOrder.executedQty)-filled.filter(f=>String(f.orderId)===String(x.closeOrder.orderId)).reduce((a,f)=>a+f.qty,0))<=orig*1e-7;
 const isStop=!localClose&&['STOP','KAR_STOPU','STOP_LOSS','TRAILING_STOP','BASABAS','IZ_SUREN','JEV_SIKI'].includes(x.why);
 const lastIds=new Set(filled.filter(f=>f.time===last).map(f=>String(f.orderId)));
 const id=isStop?String(x.exitEvidence?.actualOrderId):[...lastIds][0];
 if(lastIds.size!==1||!lastIds.has(id)||(isStop&&(x.exitEvidence?.matched!==true||!positive(x.finalStop))))return null;
 const group=filled.filter(f=>String(f.orderId)===id);
 if(x.partialDone&&group.length===filled.length)return null;
 const start=group.reduce((t,f)=>Math.min(t,f.time),last);
 if(filled.some(f=>String(f.orderId)!==id&&f.time>start))return null;
 const qty=group.reduce((a,f)=>a+f.qty,0),price=group.reduce((a,f)=>a+f.price*f.qty,0)/qty;
 const gapUsd=isStop?round((x.finalStop-price)*sign*qty):null;
 const afterFill=(Array.isArray(x.jevManageLog)?x.jevManageLog:[]).filter(j=>Number.isFinite(j?.at)&&j.at>last).length;
 const minute=Math.floor(last/MIN)*MIN,readyAt=minute+61*MIN;
 return {id:x.id,mode:x.mode,sym:x.sym,side:x.side,why:x.why,entry:x.entry,risk,sign,qty,price,last,minute,readyAt,
   gapUsd,afterFill,net:x.netUsd,fee:x.feeUsd,stop:x.finalStop};
}
// R337: older aggTrades are only available as daily USD-M archives.
// Bounded worker keeps checksum, decompression and parsing off the order loop.
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const ZIP_CAP=64*1024*1024;
function archiveRows(lines,f,state={tail:[]}){
 for(const s of lines){
   if(!s||s.startsWith('agg_trade_id,'))continue;
   const fields=s.split(','),id=Number(fields[0]),px=Number(fields[1]),t=Number(fields[5]);
   check(Number.isSafeInteger(id)&&positive(px)&&Number.isSafeInteger(t)&&
     Math.floor(t/86400000)===Math.floor(f.last/86400000));
   if(state.id!=null)check(id===state.id+1&&t>=state.t);
   state.id=id;state.t=t;
   if(t>f.last&&t<f.minute+MIN){check(state.tail.length<150000);state.tail.push([t,px])}
 }
 return state.tail;
}
async function extractTail(zip,hash,f){
 if(require('node:crypto').createHash('sha256').update(zip).digest('hex')!==hash)throw Error('ARCHIVE_CHECKSUM');
 const end=zip.length-22;
 check(end>0&&zip.length<=ZIP_CAP&&zip.readUInt32LE(end)===0x06054b50&&zip.readUInt16LE(end+10)===1);
 const cd=zip.readUInt32LE(end+16);
 check(zip.readUInt32LE(cd)===0x02014b50&&zip.readUInt32LE(0)===0x04034b50&&zip.readUInt16LE(8)===8);
 const size=zip.readUInt32LE(cd+20),raw=zip.readUInt32LE(cd+24),from=30+zip.readUInt16LE(26)+zip.readUInt16LE(28);
 check(raw>0&&raw<=320*1024*1024&&from+size<=cd);
 const src=require('node:stream').Readable.from([zip.subarray(from,from+size)]).pipe(require('node:zlib').createInflateRaw());
 let carry='',bytes=0;
 const state={tail:[]};
 for await(const chunk of src){
   bytes+=chunk.length;check(bytes<=raw);
   const lines=(carry+chunk.toString('utf8')).split(/\r?\n/);carry=lines.pop();check(carry.length<1024);
   archiveRows(lines,f,state);
 }
 if(carry)archiveRows([carry],f,state);
 check(bytes===raw&&state.id!=null);
 return state.tail;
}
async function downloadArchive(f){
 check(/^[A-Z0-9]{1,28}USDT$/.test(f.sym));
 const date=new Date(f.last).toISOString().slice(0,10);
 const file=f.sym+'-aggTrades-'+date+'.zip';
 const url='https://data.binance.vision/data/futures/um/daily/aggTrades/'+f.sym+'/'+file;
 async function read(suffix,cap){
   const res=await fetch(url+suffix,{redirect:'error',signal:AbortSignal.timeout(35000)});
   if(!res.ok)throw Error(res.status===429?'RATE_LIMIT':res.status===418?'BLOCKED_HTTP':'ARCHIVE_HTTP');
   const chunks=[];let n=0;
   for await(const chunk of res.body){n+=chunk.length;if(n>cap)throw Error('ARCHIVE_LIMIT');chunks.push(chunk)}
   return Buffer.concat(chunks,n);
 }
 const [hash,name]=(await read('.CHECKSUM',512)).toString().trim().split(/\s+/);
 check(/^[a-f0-9]{64}$/.test(hash)&&name===file);
 return extractTail(await read('',ZIP_CAP),hash,f);
}
if(!isMainThread&&workerData?.task==='r337-archive'){
 downloadArchive(workerData.f).then(tail=>parentPort.postMessage({tail}),e=>parentPort.postMessage({error:e.message}));
}
function archiveTail({sym,minute,last}){
 return new Promise((resolve,reject)=>{
   const worker=new Worker(__filename,{workerData:{task:'r337-archive',f:{sym,minute,last}}});
   const timer=setTimeout(()=>{reject(Error('ARCHIVE_TIMEOUT'));worker.terminate()},70000);
   worker.once('message',m=>{clearTimeout(timer);if(m.error)reject(Error(m.error));else resolve(m.tail)});
   worker.once('error',()=>{clearTimeout(timer);reject(Error('ARCHIVE_WORKER'))});
   worker.once('exit',()=>{clearTimeout(timer);reject(Error('ARCHIVE_WORKER'))});
 });
}
async function history(f,request=globalThis.fetch,options={}){
 check(/^[A-Z0-9]{1,28}USDT$/.test(f.sym));
 async function get(route,query){
   const res=await request('https://fapi.binance.com/fapi/v1/'+route+'?'+new URLSearchParams({symbol:f.sym,...query}),
     {method:'GET',redirect:'error',signal:AbortSignal.timeout(6000)});
   if(!res.ok&&res.status===400&&route==='aggTrades'&&(await res.json()).code===-4166)throw Error('DATE_LIMIT');
   if(!res.ok)throw Error(res.status===418?'BLOCKED_HTTP':res.status===429?'RATE_LIMIT':'HISTORY_HTTP');
   const list=await res.json();check(Array.isArray(list));return list;
 }
 const start=f.minute+MIN,end=start-1,tail=[];
 const raw=await get('klines',{interval:'1m',startTime:start,endTime:f.readyAt-1,limit:60});
 const minutes=raw.map(c=>c.slice(0,5).map(Number));
 const archived=async()=>({minutes,tail:await (options.archive||archiveTail)(f),archive:true});
 if(f.last<end&&(options.now??(request===globalThis.fetch?Date.now():f.readyAt))-f.last>=2*86400000)return archived();
 let cursor=null;
 if(f.last<end)for(let page=0;;page++){
   if(page>=16)throw Error('INCOMPLETE_HISTORY');
   let list;
   try{list=await get('aggTrades',cursor==null?{startTime:f.last+1,endTime:end,limit:1000}:{fromId:cursor,limit:1000})}
   catch(e){if(e.message==='DATE_LIMIT')return archived();throw e}
   if(cursor!=null&&list.length)check(list[0].a===cursor);
   for(const [index,r] of list.entries()){
     if(index)check(r.a===list[index-1].a+1&&r.T>=list[index-1].T);
     check(Number.isSafeInteger(r.a)&&Number.isSafeInteger(r.T));
     if(r.T>end)break;
     tail.push([r.T,Number(r.p)]);
   }
   if(list.length<1000||list.at(-1).T>end)break;
   check(cursor==null||list.at(-1).a>=cursor);cursor=list.at(-1).a+1;
 }
 return {tail,minutes};
}
function simulate(f,{tail,minutes,archive=false},now){
 check(now>=f.readyAt&&Array.isArray(tail)&&minutes?.length===60);
 let prev=f.last;
 for(const [at,px] of tail){
   check(Number.isSafeInteger(at)&&at>f.last&&at>=prev&&at<f.minute+MIN&&positive(px));prev=at;
 }
 for(let i=0;i<60;i++){
   const [at,o,h,l,c]=minutes[i];
   check(at===f.minute+(i+1)*MIN&&[o,h,l,c].every(positive)&&l<=Math.min(o,c)&&h>=Math.max(o,c));
 }
 const pos=p=>(p-f.entry)*f.sign/f.risk;
 function trial(target){
   const unknown=status=>({status,minute:null,netUsd:null,deltaUsd:null});
   if(pos(f.price)>=target-1e-10||pos(f.price)<=-1+1e-10)return unknown('ALREADY');
   function result(status,minute,price){
     const deltaUsd=round((price-f.price)*f.sign*f.qty);
     return {status,minute,deltaUsd,netUsd:round(f.net+deltaUsd)};
   }
   function hit(lo,hi,n){
     const sl=(f.sign===1?lo:hi)*f.sign<=(f.entry-f.sign*f.risk)*f.sign;
     const tp=Number.isFinite(target)&&(f.sign===1?hi:lo)*f.sign>=(f.entry+f.sign*target*f.risk)*f.sign;
     if(sl&&tp)return unknown('UNKNOWN_ORDER');
     if(sl||tp)return result(sl?'STOP':'TARGET',n,f.entry+f.sign*(sl?-1:target)*f.risk);
   }
   for(const [,p] of tail){const r=hit(p,p,0);if(r)return r}
   for(let i=0;i<60;i++){const r=hit(minutes[i][3],minutes[i][2],i+1);if(r)return r}
   return result('TIME',60,minutes[59][4]);
 }
 return {version:1,canExecute:false,source:archive?'BINANCE_UM_DAILY_SHA256_1M':'BINANCE_PERP_AGG_1M',from:f.last,until:f.readyAt,tailTrades:tail.length,
  baseNetUsd:f.net,finalQty:f.qty,horizonClosePx:minutes[59][4],horizonCloseAt:minutes[59][0]+59999,exitVWAP:round(f.price),gapUsd:f.gapUsd,afterFill:f.afterFill,
  half:trial(.5),one:trial(1),stretch:trial(1.5),hold:trial(Infinity)};
}
function create(dir,clock,eligible){
 const file=dir&&path.join(dir,'spartacus-exit-studies-v1.json');
 const done=new Map(),retry=new Map(),cache=new WeakMap();
 let busy=false,pause=0,error=null,blocked=false;
 if(file&&fs.existsSync(file)){
   try{
     const rows=JSON.parse(fs.readFileSync(file,'utf8'));check(Array.isArray(rows));
     for(const [k,r] of rows){
       check(typeof k==='string'&&r?.version===1&&r.canExecute===false&&r.half&&r.one&&r.stretch&&r.hold);
       const f=JSON.parse(k);
       check(f.last===r.from&&f.readyAt===r.until&&r.baseNetUsd===f.net&&r.finalQty===f.qty);
       for(const v of [r.half,r.one,r.stretch,r.hold]){
         check(['ALREADY','UNKNOWN_ORDER'].includes(v.status)?v.deltaUsd===null&&v.netUsd===null:
           ['STOP','TARGET','TIME'].includes(v.status)&&Number.isFinite(v.deltaUsd)&&v.netUsd===round(f.net+v.deltaUsd));
       }
       done.set(k,r);
     }
   }catch{done.clear();blocked=true;error='STUDY_FILE_INVALID'}
 }
 function get(x){
   if(!cache.has(x)){
     const f=eligible(x)&&facts(x);
     cache.set(x,f?{f,key:JSON.stringify(f)}:null);
   }
   return cache.get(x);
 }
 function view(x){
   if(Object.hasOwn(x,'exitStudy')){const {exitStudy,...raw}=x;x=raw}
   const info=get(x);if(!info)return x;
   const {f,key}=info,r=done.get(key);
   const stopCosts=f.gapUsd==null?x.stopCosts:{...x.stopCosts,finalStop:f.stop,
     adverseFillUsd:f.gapUsd,finalFillQty:f.qty,finalFillVWAP:round(f.price),source:'MATCHED_FINAL_ORDER'};
   return {...x,stopCosts,afterFillDecisions:f.afterFill,...(r&&r.until<=clock()?{exitStudy:r}:{})};
 }
 async function review(rows,load){
   if(blocked||busy||typeof load!=='function'||clock()<pause)return;
   const now=clock();let job=null;
   for(let i=rows.length-1;i>=0;i--){
     const item=get(rows[i]);if(!item)continue;
     const {f,key}=item;
     if(!done.has(key)&&f.readyAt<=now&&now-f.last<=7*86400000&&!(retry.get(key)>now)){job=item;break}
   }
   if(!job)return;
   busy=true;
   const {key,f}=job;
   try{
     const result=simulate(f,await load(f),clock());
     const next=new Map(done);next.set(key,result);
     if(next.size>1000)for(const [old] of [...next].sort((a,b)=>a[1].from-b[1].from).slice(0,next.size-1000))next.delete(old);
     if(file){
       await fs.promises.mkdir(dir,{recursive:true});
       await fs.promises.writeFile(file+'.tmp',JSON.stringify([...next]));
       await fs.promises.rename(file+'.tmp',file);
     }
     done.clear();for(const [k,r] of next)done.set(k,r);
     retry.delete(key);error=null;pause=0;return result;
   }catch(e){
     error=['ARCHIVE_LIMIT','ARCHIVE_HTTP','ARCHIVE_CHECKSUM','ARCHIVE_TIMEOUT','ARCHIVE_WORKER','BLOCKED_HTTP','RATE_LIMIT','HISTORY_HTTP','INCOMPLETE_HISTORY'].includes(e?.message)?e.message:'READ_OR_WRITE_ERROR';
     retry.set(key,clock()+(error.startsWith('ARCHIVE_')?21600000:600000));
     pause=clock()+(error==='BLOCKED_HTTP'?86400000:error==='RATE_LIMIT'?900000:30000);
   }finally{busy=false}
 }
 function summary(rows,mode,side,sym){
   const all=rows.filter(x=>x.mode===mode&&(!side||x.side===side)&&x.exitStudy);
   const out={canExecute:false,n:all.length,wins:0,losses:0,better:0,worse:0,tied:0,unknown:0,examples:[]};
   if(!all.length)return out;
   // Never pool forced exits with a direct JEV exit. Counterfactuals are not rewards.
   const byMechanism={};
   for(const x of all){
     const m=x.managementAttribution?.finalExitMechanism??x.why;
     if(!['ERKEN_IPTAL','LEGACY_GROUP_EXIT','JEV_CIK','JEV_EXIT_NOW'].includes(m))continue;
     const k=m==='JEV_EXIT_NOW'?'JEV_CIK':m;
     const t=byMechanism[k]??={waitBetter:0,waitWorse:0,tie:0,unknown:0,holdDeltaUsd:0};
     const d=x.exitStudy.hold?.deltaUsd;
     if(!Number.isFinite(d)){t.unknown++;continue;}
     t[d>0?'waitBetter':d<0?'waitWorse':'tie']++;t.holdDeltaUsd=round(t.holdDeltaUsd+d);
   }
   if(Object.keys(byMechanism).length)out.simulatedByExit=byMechanism;
   out.assumption='Hypothetical last qty, same costs, original stop or target at level, else close after 60 full min. [status,USD vs actual], positive favors waiting. hold=no target. stopGapUsd>0 adverse. JEV decides.';
   for(const x of all){
     if(x.netUsd>0)out.wins++;if(x.netUsd<0)out.losses++;
     const d=x.exitStudy.one.deltaUsd;
     if(!Number.isFinite(d))out.unknown++;else if(d>0)out.better++;else if(d<0)out.worse++;else out.tied++;
   }
   out.countsForTargetR=1;
   out.byTarget={};
   for(const [label,k] of [['0.5','half'],['1','one'],['1.5','stretch'],['hold','hold']]){
     const tally={better:0,worse:0,tied:0,already:0,ambiguous:0,deltaUsd:0};
     for(const x of all){
       const v=x.exitStudy[k],d=v.deltaUsd;
       if(!Number.isFinite(d)){tally[v.status==='ALREADY'?'already':'ambiguous']++;continue}
       tally[d>0?'better':d<0?'worse':'tied']++;tally.deltaUsd=round(tally.deltaUsd+d);
     }
     out.byTarget[label]=tally;
   }
   for(const sign of [1,-1]){
     const ok=x=>sign*x.netUsd>0;
     const x=all.findLast(x=>x.sym===sym&&ok(x))||all.findLast(ok);
     if(!x)continue;
     const r=x.exitStudy;
     out.examples.push({sym:x.sym,side:x.side,why:x.why,at:r.from,actualUsd:x.netUsd,stopGapUsd:r.gapUsd,
       hypothetical:true,originRequestId:x.entryJevSummary?.requestId??x.entryContext?.entryRequestId??null,
       finalQty:r.finalQty,partialFlow:x.earlyEvidence347?.valid?x.earlyEvidence347.aligned:null,
       mechanism:x.managementAttribution?.finalExitMechanism??x.why,exitActor:x.managementAttribution?.finalExitActor??null,uncertainOnly:x.managementAttribution?.uncertainHoldOnly??null,
       afterFillDecisions:r.afterFill,deltaByTargetR:Object.fromEntries([[0.5,r.half],[1,r.one],[1.5,r.stretch],['hold',r.hold]].map(([k,v])=>[k,[v.status,v.deltaUsd]]))});
   }
   return out;
 }
 return {view,review,summary,status:()=>({busy,error,retryAt:pause>clock()?pause:null,failedPending:retry.size,archiveStudies:[...done.values()].filter(v=>v.source==='BINANCE_UM_DAILY_SHA256_1M').length,stored:done.size,blocked})};
}
module.exports={create,facts,history,simulate,archiveRows,extractTail};
