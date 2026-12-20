'use strict';
// R329. All windows end on the observation clock. No orders or account access.
const fs=require('node:fs'), path=require('node:path');
const r=x=>Number.isFinite(x)?Math.round(x*10000)/10000:null;
const mid=q=>(q.bid+q.ask)/2;
const ok=q=>q?.bid>0 && q.ask>q.bid && Number.isFinite(q.at);
const atOrBefore=(a,at,limit)=>a?.findLast(x=>x.at<=at && x.at>=at-limit);
function compare(perp,spot,oi){
  const p=r(perp), s=r(spot), o=r(oi);
  if(p===null || s===null)return {state:'UNAVAILABLE',perpBps:p,spotBps:s,oi5mPct:o,gapBps:null};
  const d=Math.sign(p);
  let phase='MIXED';
  if(Math.abs(p)>=5){
    if(d*s>=Math.abs(p)*.45)phase='SPOT_CONFIRMS';
    else if(d*s<=Math.abs(p)*.2)phase=o!==null&&o<0
      ?(d>0?'SHORT_UNWIND_POSSIBLE':'LONG_UNWIND_POSSIBLE'):(d>0?'PERP_ONLY_UP':'PERP_ONLY_DOWN');
  }
  return {state:'ALIGNED',phase,oiContext:o===null?'UNKNOWN':o>0?'EXPANDING':o<0?'CONTRACTING':'FLAT',perpBps:p,spotBps:s,oi5mPct:o,gapBps:r(p-s)};
}
// R332: observed futures aggregate prints, not bar turnover or trader identity.
// A gap inside this sample makes the count unknown. No inferred zero on an empty tape.
function largePrints(rows){
  if(!rows.length)return null;
  let prev=null,buyUsd=0,sellUsd=0,n=0;
  for(const x of rows){
    if(!Number.isSafeInteger(x.id)||x.id<0||!Number.isSafeInteger(x.at)||
       !Number.isFinite(x.quote)||x.quote<=0||(x.sign!==1&&x.sign!==-1)||
       (prev&&(x.id!==prev.id+1||x.at<prev.at)))return null;
    prev=x;
    if(x.quote<50000)continue;
    if(x.sign===1)buyUsd+=x.quote;else sellUsd+=x.quote;
    n++;
  }
  return {buyUsd:r(buyUsd),sellUsd:r(sellUsd),n};
}
function windowStats(t,end,ms){
  const start=end-ms;
  const q=atOrBefore(t.bookHistory,end,500), prev=atOrBefore(t.bookHistory,start,500);
  const a=t.trades.filter(v=>v.at>start&&v.at<=end);
  let total=0,delta=0;
  for(const x of a){total+=x.quote;delta+=x.quote*x.sign;}
  const depth=t.nearDepth||[];
  let bid=0,ask=0,scale=0,prevD=atOrBefore(depth,start,400),samples=0;
  const sides=[{key:'ask',d:1},{key:'bid',d:-1}].map(x=>({...x,removed:0,unmatched:0,reloads:0}));
  for(const q1 of depth){
    if(q1.at<=start||q1.at>end)continue;
    if(prevD&&q1.at-prevD.at<=400){
      samples++;
      for(const x of sides){
        const key=x.key, qk=key+'Qty', p=prevD[key], a0=prevD[qk], a1=q1[qk];
        const step=Math.sign(q1[key]-p)*x.d;
        const change=step===0?a1-a0:step>0?-a0:a1;
        if(x.d>0)ask+=change;else bid+=change;
        scale+=a0+a1;
        if(step<0)continue;
        // Only match same-side prints at the old price. Unmatched change is a proxy.
        let filled=0;
        for(const v of a)if(v.at>prevD.at&&v.at<=q1.at&&v.sign===x.d&&v.price===p)filled+=v.qty;
        if(step===0&&filled>=.15*a0&&a1>=.9*a0)x.reloads++;
        const gone=Math.max(0,-change);
        x.removed+=gone;x.unmatched+=Math.max(0,gone-filled);
      }
    }
    prevD=q1;
  }
  const validDepth=samples>=Math.max(2,Math.floor(ms/350))&&end-prevD.at<=400;
  const spread=q?1e4*(q.ask-q.bid)/mid(q):null;
  const move=q&&prev?1e4*(mid(q)/mid(prev)-1):null;
  const summarize=x=>({reloads:validDepth?x.reloads:null,retreat:validDepth&&x.removed>0?r(x.unmatched/x.removed):null,removed:r(x.removed)});
  return {ms,n:a.length,usd:r(total),flow:total>0?r(delta/total):null,move:r(move),spread:r(spread),
    ...(ms===3000?{agg50k3s:largePrints(a)}:{}),
    response:move===null?null:r(move/Math.max(spread,t.tickBps||0,1e-8)),depth:validDepth,
    ofi:validDepth&&scale>0?r(2*(bid-ask)/scale):null,ask:summarize(sides[0]),bid:summarize(sides[1])};
}
function sideState(d,w,old,trend,sweep,spot){
  const k=d===1?'ask':'bid';
  const enough=x=>x.n>=3&&x.usd>=250&&x.response!==null&&x.depth&&x.flow!==null;
  const absorbed=x=>enough(x)&&d*x.flow>=.35&&d*x.response<=.25&&x[k].reloads>=2;
  const retreat=x=>enough(x)&&d*x.response>.75&&x[k].retreat>=.8&&d*x.flow<.15;
  const follow=enough(w)&&d*w.flow>.2&&d*w.response>.5&&d*w.ofi>0&&d*trend.move>0;
  const aligned=spot.phase==='SPOT_CONFIRMS'&&d*spot.spotBps>0;
  const phase=absorbed(w)&&absorbed(old)?'ABSORPTION':retreat(w)&&retreat(old)?'VACUUM':
    follow&&sweep?'RECLAIM':follow?'CONTINUE':enough(w)?'WATCH':'INSUFFICIENT';
  return {phase,flow:w.flow===null?null:r(d*w.flow),response:w.response===null?null:r(d*w.response)||0,
    strength:follow?r(.4*Math.min(1,d*w.flow)+.3*Math.min(1,d*w.response/2)+.2*Math.min(1,d*w.ofi)+.1*Number(aligned)):null};
}
// Signed consistency uses tape only. Depth and independent markets qualify, never grant authority.
function specialist(tier,rank,w,trend,sides={},spot={},jump=null){
  const lane=tier==='ADAY'?'EARLY':tier==='TOP6'&&rank>=1&&rank<=3?'TOP3':'OTHER';
  const result={lane,rankJump:Number.isFinite(jump)?jump:null,advisoryOnly:true};
  for(const [side,d] of [['LONG',1],['SHORT',-1]]){
    if(!w||!trend||![w.flow,w.response,trend.flow,trend.response].every(Number.isFinite)||w.n<3||trend.n<5){
      result[side]={state:'INSUFFICIENT',score:null};continue;
    }
    const f=d*w.flow, e=d*w.response, slow=d*trend.flow, z=d*trend.response;
    const coherent=f>.2&&e>.5&&slow>0&&z>0;
    const trap=f>=.35&&e<=.25;
    const phase=sides[side]?.phase;
    const tag=phase==='ABSORPTION'||phase==='VACUUM'?phase:phase==='RECLAIM'?'RECLAIM':
      trap?'PRESSURE_STALLED':coherent?'FOLLOW':'MIXED';
    // Early rank momentum can strengthen coherent tape only. Leaders need persistence.
    const a=lane==='EARLY'?.65:lane==='TOP3'?.35:.5;
    const impulse=a*f*Math.tanh(e)+(1-a)*slow*Math.tanh(z);
    const boost=lane==='EARLY'&&Number.isFinite(jump)?.05*Math.tanh(jump/6):0;
    const score=coherent?r(Math.min(1,Math.max(0,impulse+boost))):null;
    result[side]={state:tag,score,confirmed:(tag==='FOLLOW'||tag==='RECLAIM')&&
      ['CONTINUE','RECLAIM'].includes(phase)&&spot.phase==='SPOT_CONFIRMS'&&d*spot.perpBps>0};
  }
  return result;
}
// Compare two real quote pairs. Exchange event timestamps and local receipt
// timestamps have distinct clocks. Never put depth samples in ticker OFI.
function pairedQuotes(t,spots,now,local){
  const maxSkew=300;
  const window=(rows,end,limit)=>{
    const out=[];
    for(let i=rows.length-1;i>=0;i--){
      const x=rows[i];if(x.at<end-limit)break;
      if(ok(x)&&Number.isFinite(x.ask)&&x.at<=end)out.push(x);
    }
    return out;
  };
  const current=window(spots,local,750),past=window(spots,local-3000,750);
  if(!current.length)return {reason:'NO_FRESH_SPOT'};
  // R342: only when the 3.0-3.75s reference is empty, allow an observed real pair
  // inside [local-4500, local-1200] (closest to 3000ms) with identical skew/age limits.
  let warmRef=null,warmBack=null;
  if(!past.length){
    let bestDist=Infinity;
    for(let i=spots.length-1;i>=0;i--){
      const x=spots[i];if(x.at<local-4500)break;
      if(!ok(x)||!Number.isFinite(x.ask)||x.at>local-1200)continue;
      const dist=Math.abs((local-x.at)-3000);
      if(dist<bestDist){bestDist=dist;warmRef=x;warmBack=local-x.at;}
    }
    if(!warmRef)return {reason:'NO_SPOT_REFERENCE'};
  }
  let best=null,reason='NO_PERP_PAIR';
  const dense=t.pairTickerHistory;
  const ticker=dense?.length&&dense.at(-1).at>=(t.bookHistory.at(-1)?.at??0)?dense:t.bookHistory;
  for(const [src,h] of [['BOOK_TICKER',ticker],['DEPTH20',t.depthBestHistory||[]]]){
    const endPoint=(back,points)=>{
      let pick=null;
      for(const q of window(h,now-back,500).slice(0,back===0?1:undefined)){
        const recv=q.receivedAt??q.at, age=local-back-recv;
        if(!Number.isFinite(age)||age<0||age>500||Math.abs(age-(now-back-q.at))>300)continue;
        // A lagging spot feed must not look current by rewinding the perpetual.
        for(const s of points){
          const skew=Math.max(Math.abs(recv-s.at),Math.abs(recv-(s.requestedAt??s.at)));
          if(s.requestedAt!=null&&(!Number.isFinite(s.requestedAt)||s.requestedAt>s.at||local-back-s.requestedAt>750))continue;
          if(skew>maxSkew)continue;
          const cost=Math.max(age,local-back-s.at)+skew;
          if(!pick||cost<pick.cost)pick={q,s,skew,cost};
        }
      }
      return pick;
    };
    const a=endPoint(0,current),b=past.length?endPoint(3000,past):endPoint(warmBack,[warmRef]);
    if(!a||!b){if(a||b)reason='MISSING_OR_SKEWED_PAIR';continue;}
    const cost=a.cost+b.cost;
    if(!best||cost<best.cost)best={a,b,src,cost};
  }
  return best||{reason};
}
function measurePaired(t,now,spots,deriv,local,match){
  const base={at:local,eventAt:now,canExecute:false,authority:'JEV',state:'STALE_OR_MISSING'};
  let b=t?.book,bookSource=b?.src==='DEPTH20'?'DEPTH20':'BOOK_TICKER';
  // Only an expired/missing ticker may use a newer independent depth BBO.
  // Never splice depth into the ticker history or give old trades a new time.
  if(!b || (ok(b)&&b.at<=now&&!(b.receivedAt>local)&&(now-b.at>1500||local-b.receivedAt>1500))){
    const d=t?.depthBestHistory?.at(-1),age=now-d?.at,lag=local-d?.receivedAt;
    if(ok(d)&&Number.isFinite(d.ask)&&age>=0&&age<=500&&lag>=0&&lag<=500&&Math.abs(age-lag)<=300&&(!b||d.at>b.at)){
      b=d;bookSource='DEPTH20';
    }
  }
  if(!ok(b)||!Number.isFinite(b.ask)||Math.abs(now-local)>3000||(b.receivedAt!=null&&(b.receivedAt>local||local-b.receivedAt>1500))||b.at>now||now-b.at>1500||!Array.isArray(t.bookHistory)||!Array.isArray(t.trades))return base;
  const short=windowStats(t,now,1000),prior=windowStats(t,now-1000,1000);
  const trend=windowStats(t,now,3000);
  const pair=match??pairedQuotes(t,spots,now,local);
  const a=pair.a?.s??atOrBefore(spots,local,750),z=pair.b?.s;
  const oiAt=deriv?.bucketTimes?.oiDelta5m;
  const oi=oiAt>0&&now>=oiAt&&now-oiAt<=650000?deriv?.oi?.delta5mPct:null;
  const skew=pair.a?Math.max(pair.a.skew,pair.b.skew):null;
  const spot=compare(pair.a?1e4*(mid(pair.a.q)/mid(pair.b.q)-1):trend.move,z?1e4*(mid(a)/mid(z)-1):null,oi);
  if(pair.reason)spot.reason=pair.reason;
  else Object.assign(spot,{perpSource:pair.src,perpAgeMs:now-pair.a.q.at,
    perpSpanMs:pair.a.q.at-pair.b.q.at,spotSpanMs:a.at-z.at});
  spot.source=a?.source??null;spot.updated=a&&z?a.seq!==z.seq:null;spot.skewMs=skew;spot.clock='PAIRED_RECEIPTS';spot.ageMs=a?local-(a.requestedAt??a.at):null;spot.oiAt=oiAt??null;
  const hs=t.bookHistory.filter(q=>q.at>now-15000&&q.at<=now&&ok(q));
  const before=hs.filter(q=>q.at<=now-3000).map(mid),last=hs.filter(q=>q.at>now-3000).map(mid);
  const swept=d=>before.length>=5&&last.length>=3&&
    (d>0?Math.min(...last)<Math.min(...before)&&mid(b)>Math.min(...before):
      Math.max(...last)>Math.max(...before)&&mid(b)<Math.max(...before));
  const liq=(t.liquidations||[]).filter(v=>v.at<=now&&v.at>now-3000);
  const px=mid(b);
  const intervals=[250,500,5000,15000,30000,60000].map(ms=>{
    const q=atOrBefore(t.bookHistory,now-ms,Math.min(1000,ms));
    return [ms,q?r(1e4*(px/mid(q)-1)):null];
  });
  const print=t.trades.findLast(x=>x.at<=now);
  return {...base,state:'OBSERVED',bookSource,bookAt:b.at,bid:b.bid,ask:b.ask,spot,
    tradeAgeMs:print?now-print.at:null,tradeSource:print?.source??(print?'WS':null),
    tradeState:!print||now-print.at>5000?'NO_RECENT_PRINT':trend.n?'RECENT':'QUIET_3S',
    LONG:sideState(1,short,prior,trend,swept(1),spot),SHORT:sideState(-1,short,prior,trend,swept(-1),spot),
    liq3s:liq.map(v=>v.side).reduce((a,k)=>{a[k]=(a[k]||0)+1;return a;},{}),
    moveBps:intervals,short,prior,trend};
}
function measure(t,now,spots=[],deriv=null,local=now){
  return measurePaired(t,now,spots,deriv,local,null);
}
function guard(p,side){
  if(p?.state!=='OBSERVED'||!p[side])return 'MM_STALE_BOOK';
  const phase=p[side].phase;
  if(phase==='ABSORPTION'||phase==='VACUUM')return 'MM_'+phase;
  if(p[side==='LONG'?'SHORT':'LONG']?.phase==='RECLAIM')return 'MM_OPPOSITE_RECLAIM';
  return null;
}

// Compact wire view. Full observations and matched event windows stay on the PC.
function brief(p){
  if(p?.state!=='OBSERVED')return p||{state:'UNAVAILABLE'};
  const {prior,short,trend,...rest}=p;
  const tapeReliable=trend.n>=3&&trend.usd>=250&&trend.depth===true&&Number.isFinite(trend.flow)
    &&Number.isFinite(trend.response)&&Number.isFinite(p.tradeAgeMs)&&p.tradeAgeMs>=0&&p.tradeAgeMs<=1000;
  return {...rest,trades3s:trend.n??null,usd3s:trend.usd??null,depth3s:trend.depth??null,
    response3s:trend.response??null,tapeReliable,flow3s:trend.flow,ofi3s:trend.ofi,ofi1s:short.ofi,
    agg50k3s:trend.agg50k3s??null,
    depthValid:short.depth,trades1s:short.n,usd1s:short.usd,askDepth:short.ask,bidDepth:short.bid};
}
function createObserver({states,dir,Socket,clock=Date.now,alignedNow=at=>at,spotCatalog,spotDepth,backupSocket,secondary=false,excluded}){
  const outcomes=[],spots=new Map(),watching=new Map(),last=new Map(),queue=[];
  let ws=null,nextTry=0,io=false,timer=null,stopped=false;
  let catalogue=null,expires=0,checkAt=0,lastMessage=0;
  function refreshCatalogue(){
    if(!spotCatalog||clock()<checkAt)return;
    checkAt=clock()+300000;
    Promise.resolve().then(spotCatalog).then(data=>{
      if(!Array.isArray(data?.symbols)||data.symbols.length<100)return;
      const index=new Map(data.symbols.filter(x=>typeof x?.symbol==='string'&&typeof x.status==='string')
        .map(x=>[x.symbol,x.status==='TRADING'&&x.isSpotTradingAllowed!==false]));
      if(index.size<100)return;
      catalogue=index;expires=clock()+3600000;checkAt=clock()+1800000;
    }).catch(()=>{metrics.catalogErrors=(metrics.catalogErrors||0)+1});
  }
  const knownOff=sym=>excluded?.(sym)||(catalogue&&clock()<expires&&!catalogue.get(sym));
  // Independent subscription, ACK and sequence space. Never combine endpoints from two sockets.
  const backup=backupSocket?createObserver({states,Socket:backupSocket,clock,alignedNow,secondary:true,excluded:knownOff}):null;
  const metrics={written:0,dropped:0,errors:0,observations:0,readySpot:0,restFailures:{}};
  const output=dir&&path.join(dir,'mm-r329');
  function drain(){
    if(io||!queue.length||!output)return;
    io=true;
    const batch=queue.splice(0,20);
    const dest=path.join(output,new Date().toISOString().slice(0,13).replace('T','-')+'.jsonl');
    fs.promises.mkdir(output,{recursive:true})
      .then(()=>fs.promises.appendFile(dest,batch.join('')))
      .then(()=>{metrics.written+=batch.length;})
      .catch(()=>{metrics.errors++;metrics.dropped+=batch.length;})
      .finally(()=>{io=false;drain();});
  }
  function record(kind,sym,p,extra={}){
    if(!output)return;
    if(queue.length>=512){metrics.dropped++;return;}
    try{
      const row={v:329,kind,sym,at:clock(),p,...extra};
      if(['ENTRY','DISPATCH','FILL','MANAGE','MANAGE_SEND','EXIT','VETO'].includes(kind)){
        const t=states.get(sym), recent=(x,end=p?.eventAt??row.at)=>x?.filter(a=>end-a.at<=3500&&end>=a.at);
        row.raw={book:recent(t?.bookHistory),depth:recent(t?.nearDepth),trades:recent(t?.trades),
          depthBest:recent(t?.depthBestHistory),liquidations:recent(t?.liquidations),
          spot:(p?.spot?.feed==='REST_DEPTH5'?depthSeries.get(sym):p?.spot?.feed==='DEPTH5_BACKUP'?backup?.samples(sym):spots.get(sym))?.filter(x=>x.at<=(p?.at??row.at)&&(p?.at??row.at)-x.at<=3750)};
      }
      queue.push(JSON.stringify(row)+'\n');drain();
    }catch{metrics.errors++;}
  }
  // R338. Independent reference series. No mixing WebSocket and HTTP samples.
  const depthSeries=new Map();
  let focusKey='',focusEnd=0,priorityUntil=0,holdUntil=0,epoch=0,busy=false,nextDepth=0;
  function eligibleDepth(sym){
    return !stopped&&watching.has(sym)&&!knownOff(sym)&&(!spotCatalog||catalogue&&clock()<expires);
  }
  function focus(sym,review=false){
    if(!spotDepth||!watching.has(sym)||knownOff(sym))return;
    const now=clock();
    if(!review&&focusKey!==sym&&eligibleDepth(focusKey)&&now<Math.max(priorityUntil,holdUntil))return;
    if(focusKey!==sym||now>=holdUntil)holdUntil=now+3800;
    if(review)priorityUntil=now+11000;
    focusKey=sym;focusEnd=now+11000;sampleDepth();
  }
  // Once the entry snapshot is frozen, keep the next candidate's 3s history warm.
  // Do not change the global request schedule, rate cooldown or active ownership.
  function releaseReview(sym,next){
    if(stopped||focusKey!==sym)return;
    priorityUntil=holdUntil=0;
    if(next&&next!==sym&&eligibleDepth(next))focus(next);
  }
  async function sampleDepth(){
    const sym=focusKey,started=clock(),generation=epoch;
    if(!sym||started>=focusEnd||busy||started<nextDepth||!eligibleDepth(sym))return;
    const t=states.get(sym);
    const recent=rows=>rows?.at(-1)?.at>=started-250&&Array.isArray(t?.bookHistory)&&
      Boolean(pairedQuotes(t,rows,alignedNow(started),started).a);
    if(recent(spots.get(sym))||recent(backup?.samples(sym)))return;
    busy=true;nextDepth=started+500;
    try{
      const {data:x,requestedAt}=await spotDepth(sym);
      const at=clock(),seq=Number(x?.lastUpdateId),bid=Number(x?.bids?.[0]?.[0]),ask=Number(x?.asks?.[0]?.[0]);
      metrics.restWaitMs=Number.isFinite(requestedAt)?requestedAt-started:null;
      metrics.restRttMs=Number.isFinite(requestedAt)?at-requestedAt:null;
      const rows=depthSeries.get(sym)||[],prev=rows.at(-1);
      if(generation!==epoch||!eligibleDepth(sym)||!Number.isFinite(requestedAt)||requestedAt<started||
         at<requestedAt||at-requestedAt>500||[x?.symbol,x?.s].some(k=>k!=null&&k!==sym)||
         !Number.isSafeInteger(seq)||seq<=0||!(bid>0&&ask>bid&&Number.isFinite(ask))||
         !(Number(x.bids[0][1])>0&&Number(x.asks[0][1])>0)||
         prev&&(requestedAt<prev.at||seq<prev.seq||seq===prev.seq&&(bid!==prev.bid||ask!==prev.ask))){
        metrics.restRejected=(metrics.restRejected||0)+1;
        const k=at-requestedAt>500?'LATE':'INVALID';
        metrics.restFailures[k]=(metrics.restFailures[k]||0)+1;return;
      }
      rows.push({at,requestedAt,bid,ask,seq,source:'REST_DEPTH5'});
      if(rows.length>12)rows.shift();depthSeries.set(sym,rows);
      metrics.restAccepted=(metrics.restAccepted||0)+1;
    }catch(e){
      metrics.restErrors=(metrics.restErrors||0)+1;
      const k=[418,429].includes(e?.status)?'RATE':e?.code==='BINANCE_REST_QUEUE_TIMEOUT'?'QUEUE':
        e?.name==='TimeoutError'?'TIMEOUT':String(e?.code||'').startsWith('BINANCE_')?'GUARD':e?.status?'HTTP':'NETWORK';
      metrics.restFailures[k]=(metrics.restFailures[k]||0)+1;
      // A queue timeout never sent a request. Do not add a second 2.5s blackout.
      nextDepth=Math.max(nextDepth,clock()+(k==='RATE'?60000:k==='QUEUE'?500:2500));
    }finally{busy=false}
  }
  function read(sym,now=clock(),deriv=null){
    const ref=alignedNow(now);
    // Pick one intact endpoint history first. Compute trade, depth and sweep windows only once.
    const t=states.get(sym),off=knownOff(sym);
    let rows=off?[]:spots.get(sym)||[],feed=null;
    let match=null;
    if(!off&&Array.isArray(t?.bookHistory)){
      // Compare complete pairs only, never join samples across sockets or transports.
      match=pairedQuotes(t,rows,ref,now);
      const back=backup?.samples(sym),rest=depthSeries.get(sym);
      const prefer=(other,name)=>{
        if(!other?.length||match.cost===0)return;
        const candidate=pairedQuotes(t,other,ref,now);
        if(candidate.a&&(!match.a||candidate.cost<match.cost)){
          rows=other;match=candidate;feed=name;
        }else if(!match.a&&match.reason==='NO_FRESH_SPOT'&&candidate.reason!=='NO_FRESH_SPOT'){
          rows=other;match=candidate;
        }
      };
      prefer(back,'DEPTH5_BACKUP');
      if(rest?.length&&eligibleDepth(sym))prefer(rest,'REST_DEPTH5');
    }
    const p=measurePaired(t,ref,rows,deriv,now,match);
    if(feed&&p.spot?.state==='ALIGNED'){
      p.spot.feed=feed;const k=feed==='DEPTH5_BACKUP'?'backupAligned':'restAligned';metrics[k]=(metrics[k]||0)+1;
    }
    if(knownOff(sym)&&p.spot)p.spot.reason=catalogue.has(sym)?'SPOT_NOT_TRADING':'NO_SPOT_PAIR';
    return p;
  }
  // R334: only an exchange acknowledgement establishes a subscription.
  let commandId=0;
  Object.assign(metrics,{spotAckErrors:0,spotAckTimeouts:0,spotRepairs:0,spotAccepted:0});
  function resetSpot(s,reason){
    if(!s||ws!==s)return;
    ws=null;spots.clear();metrics.lastSpotReset=reason;
    metrics.reconnects=(metrics.reconnects||0)+1;
    try{s.close()}catch{}
  }
  function pollSpot(){
    pollMain();
    if(backup&&!stopped){backup.syncWatch([...watching.keys()]);backup.pollSpot()}
  }
  function pollMain(){
    if(stopped||!Socket||!watching.size)return;
    const now=clock();
    if(ws?.pending&&now-ws.pending.at>6000){
      metrics.spotAckTimeouts++;
      const p=ws.pending;
      if(ws.active.size&&!p.retried&&ws.readyState===1){
        p.at=now;p.id=++commandId;p.retried=true;
        try{ws.send(JSON.stringify({method:p.method,params:p.params,id:p.id}));
          metrics.spotAckRetries=(metrics.spotAckRetries||0)+1;return}catch{}
      }
      resetSpot(ws,'ACK_TIMEOUT');
    }
    if(ws&&now-lastMessage>20000)resetSpot(ws,'NO_VALID_QUOTES');
    if(!ws){
      if(now<nextTry)return;
      nextTry=now+15000;
      try{
        lastMessage=now;
        const s=ws=new Socket('wss://stream.binance.com:443/stream');
        s.active=new Map();
        s.addEventListener('open',()=>{if(ws===s)pollSpot()});
        s.addEventListener('message',ev=>{
          if(ws!==s||stopped)return;
          try{
            const packet=JSON.parse(String(ev.data)),x=packet.data;
            if(!x){
              if(packet.code!=null||packet.error){
                metrics.spotAckErrors++;resetSpot(s,'SUBSCRIPTION_ERROR');return;
              }
              const p=s.pending;
              if(!p||packet.id!==p.id||packet.result!==null)return;
              s.pending=null;
              for(const key of p.keys){
                if(p.method==='SUBSCRIBE')s.active.set(key,clock());
                else{s.active.delete(key);spots.delete(key)}
              }
              return;
            }
            const [name,type]=String(packet.stream||'').split('@'),sym=name.toUpperCase();
            if(!watching.has(sym)||knownOff(sym)||!s.active.has(sym))return;
            if(secondary&&type!=='depth5')return;
            if(type==='bookTicker'?x.s!==sym:type!=='depth5'||(x.s&&x.s!==sym))return;
            const bid=Number(x.b??x.bids?.[0]?.[0]),ask=Number(x.a??x.asks?.[0]?.[0]);
            const seq=Number(x.u??x.lastUpdateId);
            if(!(bid>0&&ask>bid&&Number.isFinite(ask)&&Number.isSafeInteger(seq)&&seq>0))return;
            const a=spots.get(sym)||[],at=clock(),last=a.at(-1);
            // Equal IDs in a ticker replay cannot refresh an old price. A periodic
            // depth snapshot can repeat its ID only if both sides still agree.
            if(last&&(at<last.at||seq<last.seq||seq===last.seq&&
              (type!=='depth5'||bid!==last.bid||ask!==last.ask)))return;
            const q={at,bid,ask,seq,source:type==='bookTicker'?'BOOK_TICKER':'DEPTH5'};
            // Preserve the first observation and the latest one per 90ms
            // span. Do not overwrite the historical reference with a later tick.
            if(!last||at-a.anchor>=90){a.anchor=at;a.hasTail=false;a.push(q)}
            else if(!a.hasTail){a.push(q);a.hasTail=true}
            else a[a.length-1]=q;
            if(a.length>130)a.shift();spots.set(sym,a);
            lastMessage=at;metrics.spotAccepted++;
          }catch{metrics.errors++}
        });
        s.addEventListener('error',()=>{if(ws===s){metrics.errors++;resetSpot(s,'SOCKET_ERROR')}});
        s.addEventListener('close',()=>{if(ws===s)resetSpot(s,'SOCKET_CLOSE')});
      }catch{metrics.errors++;ws=null;}
      return;
    }
    if(ws.readyState!==1||ws.pending)return;
    const remove=[...ws.active.keys()].filter(k=>!watching.has(k)||knownOff(k));
    const add=[...watching.keys()].filter(k=>!knownOff(k)&&!ws.active.has(k));
    const repair=[...ws.active].filter(([k,ack])=>watching.has(k)&&!knownOff(k)&&
      now-Math.max(ack,spots.get(k)?.at(-1)?.at??0)>12000).map(([k])=>k);
    const keys=remove.length?remove:add.length?add:repair;
    if(!keys.length)return;
    const method=remove.length?'UNSUBSCRIBE':'SUBSCRIBE',id=++commandId;
    if(keys===repair)metrics.spotRepairs+=keys.length;
    try{
      const params=keys.flatMap(k=>secondary?[k.toLowerCase()+'@depth5@100ms']:[k.toLowerCase()+'@bookTicker',k.toLowerCase()+'@depth5@100ms']);
      ws.pending={id,method,keys,params,at:now};
      ws.send(JSON.stringify({method,params,id}));
    }catch{metrics.errors++;resetSpot(ws,'SEND_ERROR')}
  }
  function readyCount(now){
    let n=0;
    for(const sym of watching.keys()){
      const age=now-Math.max(spots.get(sym)?.at(-1)?.at??-Infinity,backup?.samples(sym).at(-1)?.at??-Infinity);
      if(watching.has(sym)&&!knownOff(sym)&&age>=0&&age<=750)n++;
    }
    return n;
  }
  let syncAt=0,earlyPoll=false,nextEarly=0;
  function scheduleSubscriptions(){
    if(secondary||!Socket||earlyPoll)return;
    const generation=epoch;
    earlyPoll=true;
    queueMicrotask(()=>{
      if(stopped||generation!==epoch)return;
      earlyPoll=false;
      if(clock()<nextEarly){syncAt=Math.min(syncAt,nextEarly);return}
      nextEarly=clock()+500;
      try{pollSpot()}catch{metrics.errors++}
    });
  }
  function step(){
    if(focusKey)sampleDepth();
    const now=clock();
    for(let i=outcomes.length-1;i>=0;i--){
      const x=outcomes[i];
      if(now<x.due)continue;
      const q=states.get(x.sym)?.book,end=alignedNow(now);
      const valid=now-x.due<=500&&ok(q)&&q.at>x.bookAt&&q.at<=end&&end-q.at<=500;
      record('OUTCOME',x.sym,null,{...x,observedAt:valid?q.at:null,
        moveBps:valid?r(1e4*(mid(q)/x.mid-1)):null});
      outcomes.splice(i,1);
    }
    // Let socket receipts and order callbacks run between bounded shadow batches.
    if(!sampling){
      sampling=true;
      const keys=[...watching.keys()],generation=epoch;
      let cursor=0;
      const slice=()=>{
        if(stopped||generation!==epoch)return;
        const begin=performance.now();
        try{
          do{
            const sym=keys[cursor++],until=watching.get(sym);
            if(until!=null)observeOne(sym,until,clock());
          }while(cursor<keys.length&&performance.now()-begin<5);
        }catch{metrics.errors++}
        if(cursor<keys.length){metrics.shadowYields=(metrics.shadowYields||0)+1;setImmediate(slice)}
        else sampling=false;
      };
      slice();
    }
    if(!watching.size&&!outcomes.length){stop();return;}
    if(now>=syncAt){syncAt=now+2000;pollSpot();}
  }
  let sampling=false;
  function observeOne(sym,until,now){
      if(now>until){depthSeries.delete(sym);watching.delete(sym);spots.delete(sym);last.delete(sym);return;}
      const t=states.get(sym);
      if(!t?.book)return;
      const p=read(sym,now), old=last.get(sym);
      const key=[p.state,p.LONG?.phase,p.SHORT?.phase,p.spot?.phase??p.spot?.reason].join('/');
      metrics.observations++;
      if(!old||old.key!==key||now-old.at>=15000){
        record('SHADOW',sym,brief(p),{previous:old?.key||null});
        if(p.state==='OBSERVED'&&[p.LONG.phase,p.SHORT.phase].some(x=>!['INSUFFICIENT','WATCH'].includes(x))){
          for(const horizon of [1000,5000,15000,60000])
            outcomes.push({sym,key,start:now,bookAt:p.bookAt,mid:(p.bid+p.ask)/2,horizon,due:now+horizon});
        }
        last.set(sym,{key,at:now});
      }
  }
  function watch(symbols){
    stopped=false;
    refreshCatalogue();
    let added=false;
    for(const sym of symbols)if(/^[A-Z0-9]{2,26}USDT$/.test(sym)&&(watching.has(sym)||watching.size<40)){
      if(!watching.has(sym))added=true;
      watching.set(sym,clock()+100000);
    }
    if(added)scheduleSubscriptions();
    if(!secondary&&!timer&&watching.size){
      timer=setInterval(()=>{try{step();}catch{metrics.errors++;}},250);timer.unref?.();
    }
  }
  function stop(){
    stopped=true;epoch++;earlyPoll=false;nextEarly=0;syncAt=0;sampling=false;priorityUntil=0;focusKey='';depthSeries.clear();backup?.stop();clearInterval(timer);timer=null;
    for(const x of outcomes)record('OUTCOME',x.sym,null,{...x,moveBps:null,reason:'STOPPED'});
    outcomes.length=0;
    try{ws?.close();}catch{}ws=null;spots.clear();watching.clear();last.clear();drain();
  }
  return {read,record,watch,stop,pollSpot,focus,releaseReview,...(secondary?{samples:sym=>spots.get(sym)||[],syncWatch(keys){
      for(const k of watching.keys())if(!keys.includes(k)){watching.delete(k);spots.delete(k)}
      watch(keys);
    }}:{}),status:()=>({...metrics,readySpot:readyCount(clock()),backupAccepted:backup?.status().spotAccepted??0,
    spotSocket:!Socket?'UNSUPPORTED':ws?.readyState??'OFFLINE',spotConfirmed:ws?.active?.size??0,
    spotLastMs:spots.size?clock()-lastMessage:null,watching:watching.size,pending:queue.length,
    catalogCurrent:!!catalogue&&clock()<expires,spotIneligible:[...watching.keys()].filter(knownOff).length})};
}
function profile(b,n=24){
 if(!Array.isArray(b)||!b.length||!Number.isSafeInteger(n)||n<2||n>100)return null;
 const low=Math.min(...b.map(x=>x.low)),high=Math.max(...b.map(x=>x.high)),step=(high-low)/n;
 if(!(step>0))return null;
 const v=Array(n).fill(0);
 for(const x of b){
   const i=Math.min(n-1,Math.floor(((x.high+x.low+x.close)/3-low)/step));
   if(i<0||!Number.isFinite(x.quoteVolume)||x.quoteVolume<0)return null;
   v[i]+=x.quoteVolume;
 }
 const total=v.reduce((a,x)=>a+x,0);
 if(!(total>0))return null;
 const top=v.indexOf(Math.max(...v));
 let l=top,h=top,used=v[top];
 while(used<total*.7&&(l>0||h<n-1)){
   if(l===0||(h<n-1&&v[h+1]>v[l-1]))used+=v[++h];
   else used+=v[--l];
 }
 return {poc:low+(top+.5)*step,val:low+l*step,vah:low+(h+1)*step};
}
function reaction(b,d,n=24){
 const a=b.at(-1),p=b.at(-2),vp=profile(b.slice(-61,-1),n);
 const f=x=>x.quoteVolume>0&&Number.isFinite(x.takerBuyQuote)&&x.takerBuyQuote>=0&&x.takerBuyQuote<=x.quoteVolume?d*(2*x.takerBuyQuote/x.quoteVolume-1):null;
 const x=f(a),y=f(p);
 const against=d*(a.close-p.close)<0,forward=d*(a.close-p.close)>0;
 const adverse=against&&x!==null&&y!==null&&x<-.1&&y<0;
 const ride=forward&&x!==null&&y!==null&&x>.1&&y>0;
 const edge=d===1?vp?.vah:vp?.val;
 const reject=!!vp&&against&&(d===1?a.high>=edge&&a.close<edge:a.low<=edge&&a.close>edge);
 const lost=!!vp&&d*(p.close-vp.poc)>=0&&d*(a.close-vp.poc)<0;
 return {vp,adverse,ride,reject,lost};
}
function exitContext({row,bars,now}){
 if(!row||!['LONG','SHORT'].includes(row.side)||row.priceFresh!==true||
   !Number.isFinite(row.curPx)||row.curPx<=0||!Number.isSafeInteger(now))return null;
 const d=row.side==='LONG'?1:-1;
 const fresh=(v,max)=>Number.isSafeInteger(v)&&v<=now&&now-v<=max;
 const q=row.quoteEvidence?.last;
 if(!fresh(q?.freshnessAt??q?.exchangeAt??q?.observedAt,3000)||!fresh(q?.receivedAt??q?.observedAt,3000))return null;
 const givebackR=[row.mfeR,row.pnlR].every(Number.isFinite)?Math.round(1000*Math.max(0,row.mfeR-row.pnlR))/1000:null;
 const view={canExecute:false,asOf:now,givebackR,closedAt:null,closedWindowStartAt:null,ageSinceClosedMs:null,flow:null,flowSource:null,burst1m:null,vp:null,pastZone:null};
 const o=row.marketLiquidations;
 if(o?.symbol===row.sym&&fresh(o.asOf,60000)&&Array.isArray(o.observed?.zones)){
  const near=o.observed.zones.filter(x=>x&&fresh(x.lastAt,900000)&&Number.isFinite(x.quote)&&x.quote>0&&
    Number.isFinite(x.price)&&x.price>0&&d*(x.price-row.curPx)>0&&['Binance','Bybit'].includes(x.exchange))
    .sort((x,y)=>d*(x.price-y.price))[0];
  if(near)view.pastZone={price:near.price,exchange:near.exchange,at:near.lastAt,
    distanceBps:Math.round(1e5*d*(near.price/row.curPx-1))/10};
 }
 const b=Array.isArray(bars)?bars.filter(x=>x&&Number.isSafeInteger(x.closeTime)&&x.closeTime<now).slice(-61):[];
 const end=Math.floor(now/60000)*60000-1;
 if(b.length!==61||!b.every((x,i)=>x.closeTime===end-(60-i)*60000&&x.openTime===x.closeTime-59999&&
    [x.low,x.high,x.close,x.open].every(v=>Number.isFinite(v)&&v>0)&&x.low<=Math.min(x.close,x.open)&&x.high>=Math.max(x.open,x.close)))return view;
 const r=reaction(b,d);
 view.closedAt=end;
 view.closedWindowStartAt=end-119999;
 view.ageSinceClosedMs=now-end;
 if(b.slice(-2).every(x=>Number.isFinite(x.quoteVolume)&&x.quoteVolume>0&&Number.isFinite(x.takerBuyQuote)&&x.takerBuyQuote>=0&&x.takerBuyQuote<=x.quoteVolume))
  {
    view.flow=r.ride?'FOLLOW':r.adverse?'AGAINST':'MIXED';
    view.flowSource='CLOSED_2X1M_BARS';
    const last=b.at(-1),imbalance=d*(2*last.takerBuyQuote/last.quoteVolume-1);
    view.burst1m=last.quoteVolume>=50000&&Math.abs(imbalance)>.3&&d*(last.close-last.open)*imbalance>0
      ? (imbalance>0?'WITH':'AGAINST'):'NONE';
  }
 if(r.vp)view.vp={...r.vp,rejected:r.reject,lostPoc:r.lost};
 return view;
}

module.exports={profile,reaction,exitContext,specialist,measure,compare,guard,brief,createObserver};
