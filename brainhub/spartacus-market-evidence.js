'use strict';

// Descriptive exchange and candle facts. None of these observations is a gate.
function instrumentEvidence(info,symbol,asOf,now){
  const same=info?.symbol===symbol,text=v=>typeof v==='string'&&v.trim()?v:null;
  const timeOk=Number.isFinite(asOf)&&Number.isFinite(now)&&asOf<=now;
  const contractType=same?text(info.contractType):null;
  const underlyingType=same?text(info.underlyingType):null;
  const classified=!!(contractType&&underlyingType);
  return {available:same&&classified&&timeOk,source:'BINANCE_EXCHANGE_INFO',symbol,
    asOf:Number.isFinite(asOf)?asOf:null,ageMs:timeOk?now-asOf:null,
    contractType,underlyingType,underlyingSubType:same&&Array.isArray(info.underlyingSubType)?info.underlyingSubType.filter(v=>typeof v==='string'):[],
    baseAsset:same?text(info.baseAsset):null,quoteAsset:same?text(info.quoteAsset):null,marginAsset:same?text(info.marginAsset):null,
    status:same?text(info.status):null,
    ...(!same?{reason:'SYMBOL_METADATA_UNAVAILABLE'}:!classified?{reason:'INSTRUMENT_CLASS_UNKNOWN'}:!timeOk?{reason:'METADATA_TIME_INVALID'}:{})};
}

function benchmarkComparison(context,now){
  const frames={};
  for(const [tf,ms] of [['5m',300000],['15m',900000]]){
    const end=Math.floor(now/ms)*ms-1,start=end-ms+1;
    const asset=context?.coreFrames?.[tf],btc=context?.global?.btc?.frames?.[tf];
    const valid=f=>f?.available===true&&f.asOf===end&&
      f.closedCandle?.closeTime===end&&f.closedCandle?.openTime===start&&
      Number.isFinite(f.closedCandle.open)&&f.closedCandle.open>0&&Number.isFinite(f.closedCandle.close)&&f.closedCandle.close>0;
    if(!valid(asset)||!valid(btc)){
      frames[tf]={available:false,reason:'ALIGNED_CURRENT_CLOSED_CANDLES_UNAVAILABLE'};continue;
    }
    const ret=f=>(f.closedCandle.close/f.closedCandle.open-1)*100;
    const rounded=v=>Number(v.toFixed(10));
    frames[tf]={available:true,openTime:start,closeTime:end,assetReturnPct:rounded(ret(asset)),
      btcReturnPct:rounded(ret(btc)),excessReturnPp:rounded(ret(asset)-ret(btc))};
  }
  return {source:'SUPPLIED_CLOSED_CANDLES',computedAt:now,benchmark:'BTCUSDT',
    metric:'SAME_CANDLE_RETURN_DIFFERENCE_PP',frames};
}

const STUB_KNOWLEDGE_RE=/no information|do not contain(?: any)? information|does not contain(?: any)? information|cannot be verified from|no closed-candle formation data|no verifiable/i;
const normTopic=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_|_$/g,'');
const topicWords=v=>normTopic(v).split('_').filter(w=>w.length>=3&&!['THE','AND','FOR','FROM','WITH','THAT','THIS'].includes(w));

function coinEvidenceSignals({chart=null,coreMarketPacket=null,orderFlow=null,liquidations=null,derivatives=null,instrument=null}={}){
  const exact=new Set(),words=new Set(),roles=new Set(['EXECUTION','RISK']);
  const add=raw=>{
    const t=normTopic(raw);if(!t)return;
    exact.add(t);for(const w of topicWords(t))words.add(w);
  };
  for(const f of Array.isArray(chart?.formations)?chart.formations:[]){add(f?.name);add(f?.type);}
  const frames={...(coreMarketPacket?.coreFrames||{}),...(coreMarketPacket?.higherContext||{})};
  for(const f of Object.values(frames)){
    if(!f||typeof f!=='object')continue;
    for(const p of Array.isArray(f.patterns)?f.patterns:[]){add(p?.type);add(p?.name);}
    if(f.breakOfStructure){add(f.breakOfStructure);roles.add('SMC');roles.add('STRUCTURE');}
    if(f.preMove?.state){add(f.preMove.state);roles.add('MICROSTRUCTURE');}
    if(f.readout?.squeeze?.active||f.volatility?.compressed){add('VOLATILITY_COMPRESSION');add('SQUEEZE');}
    if(f.priceAction?.sweep?.type){add(f.priceAction.sweep.type);add('SWEEP');roles.add('SMC');}
    if((f.orderBlocks?.bullish?.length||0)+(f.orderBlocks?.bearish?.length||0)>0){add('ORDER_BLOCK');roles.add('SMC');roles.add('ORDER_BLOCK');}
    if((f.recentFairValueGaps?.length||0)>0){add('FVG');roles.add('SMC');}
  }
  if(exact.size>0){roles.add('INDICATOR');roles.add('TECHNICAL_ANALYSIS');}
  if(orderFlow?.LONG?.available||orderFlow?.SHORT?.available||coreMarketPacket?.microstructure?.available){
    roles.add('MICROSTRUCTURE');roles.add('ORDER_BOOK');roles.add('ORDER_FLOW');roles.add('CVD');
    for(const side of [orderFlow?.LONG,orderFlow?.SHORT]){
      if(side?.trapReason)add(side.trapReason);
      if(side?.absorption){add('ABSORPTION');roles.add('ABSORPTION');}
    }
  }
  if(derivatives?.available||liquidations?.marketOverlay){
    roles.add('OPEN_INTEREST');roles.add('LIQUIDATION_MODEL');roles.add('LIQUIDITY');
  }
  if(instrument?.underlyingType)add(instrument.underlyingType);
  return {exact,words,roles};
}

function scoreTopic(topic,signals){
  const t=normTopic(topic);if(!t)return 0;
  let score=0;
  if(signals.exact.has(t))score+=20;
  else for(const e of signals.exact){if(e.length>=5&&(e.includes(t)||t.includes(e))){score+=10;break;}}
  for(const w of new Set(topicWords(t)))if(signals.words.has(w))score+=2;
  return score;
}

function selectCoinResearch({references=[],localEntries=[],githubRepos=[],chart=null,coreMarketPacket=null,orderFlow=null,liquidations=null,derivatives=null,instrument=null,maxVerified=3,maxLocal=3,maxGithub=8}={}){
  const signals=coinEvidenceSignals({chart,coreMarketPacket,orderFlow,liquidations,derivatives,instrument});
  const cleanRefs=(Array.isArray(references)?references:[]).filter(ref=>{
    const txt=String(ref?.summary||'')+' '+(Array.isArray(ref?.keyPoints)?ref.keyPoints.join(' '):'');
    return ref?.topic&&!STUB_KNOWLEDGE_RE.test(txt);
  });
  const rankedRefs=cleanRefs.map((ref,i)=>({ref,i,s:scoreTopic(ref.topic,signals)}))
    .sort((a,b)=>b.s-a.s||a.i-b.i)
    .slice(0,maxVerified)
    .map(({ref,s})=>({
      topic:ref.topic,family:ref.family,verifiedAt:ref.verifiedAt,
      summary:String(ref.summary||'').slice(0,180),
      keyPoints:(ref.keyPoints||[]).slice(0,2).map(x=>String(x).slice(0,130)),
      sourceUrls:(ref.sourceUrls||[]).slice(0,2),
      ...(s>0?{coinMatch:true}:{})
    }));
  const seenTopics=new Set(rankedRefs.map(r=>normTopic(r.topic)));
  const cleanLocal=(Array.isArray(localEntries)?localEntries:[]).filter(e=>{
    const txt=String(e?.rule||e?.summary||'').trim();
    return e?.topic&&txt.length>=24&&!STUB_KNOWLEDGE_RE.test(txt)&&!seenTopics.has(normTopic(e.topic));
  });
  const rankedLocal=cleanLocal.map((e,i)=>({e,i,s:scoreTopic(e.topic,signals)}))
    .sort((a,b)=>b.s-a.s||a.i-b.i);
  const matchedLocal=rankedLocal.filter(x=>x.s>0);
  const localResearch=(matchedLocal.length?matchedLocal:rankedLocal).slice(0,maxLocal).map(x=>x.e);
  const repos=Array.isArray(githubRepos)?githubRepos:[];
  const hasRoles=repos.some(r=>Array.isArray(r?.roles)&&r.roles.length>0);
  const githubReferences=hasRoles&&repos.length>maxGithub
    ? repos.map((r,i)=>({r,i,s:(Array.isArray(r?.roles)?r.roles:[]).reduce((acc,role)=>acc+(signals.roles.has(String(role).toUpperCase())?2:0),0)}))
        .sort((a,b)=>b.s-a.s||a.i-b.i).slice(0,maxGithub).map(x=>x.r)
    : repos;
  return {verifiedResearch:rankedRefs,localResearch,githubReferences};
}

// R2544.345: Unrestricted 7-timeframe chart geometry V3 + complete HTF raw candle
// matrices (15m:120, 30m:96, 1h:96, 4h:84 = 396 closed bars, paired with 1m/3m/5m
// 390 closed bars in executionContexts -> 786 complete closed bars). Supplies
// pattern-agnostic mathematical primitives (8-pivot coords, projected diagonal
// trendlines, continuous Fibo/harmonic leg ratios, EMA/VWAP/RSI/BB squeeze and
// price/RSI/takerBuy divergences) so JEV recognizes ANY formation or strategy.
const VISUAL_LOOKBACKS=Object.freeze({'1m':120,'3m':150,'5m':120,'15m':120,'30m':96,'1h':96,'4h':84});
const HTF_CANDLE_LIMITS=Object.freeze({'15m':120,'30m':96,'1h':96,'4h':84});
const VISUAL_TF_MS=Object.freeze({'1m':60000,'3m':180000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000});
const VISUAL_SCHEMA=Object.freeze({
  curve:'24 closed-bar samples left->right, base36 0=window low, Z=window high',
  qPos:'[Q1,Q2,Q3,Q4] ending close height % inside window (0..100)',
  swings:'[[type(H|L), barsAgo, price, heightPct]] (causal ZigZag, last 6)',
  pivots:'[[type(H|L), barsAgo, price, heightPct, rsi14, relVolVs20, takerBuyPct]] (last 8)',
  trendlines:'projected upper/lower diagonals at last bar, slopeAtr10, shape, breakoutState, distAtr',
  fibo:'major leg retracements (0.382..0.786), ext (1.272/1.618) + 4-leg harmonicRatios',
  auction:'rsi14, ema20/50, emaSlow/emaSlowPeriod, ema200 (only when >=200 bars; else ema200PartialSeed), emaStack, vwapPx, bbWidthAtr, squeeze, highDiv/lowDiv [dPxPct,dRsi,dBuyPct]',
  last5:'[[dir(+|-|0), bodyPct, upperWickPct, lowerWickPct, relVolVs20]] (oldest->newest)',
  volumeProfile:'12-bin POC/70% value area; zone=BELOW_VAL|IN_VALUE|ABOVE_VAH; upVolShare15=last15 bull vol share'
});
const B36='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const vr=(v,d=4)=>(v!==null&&v!==undefined&&Number.isFinite(Number(v)))?Number(Number(v).toFixed(d)):null;
const vpx=v=>{const n=Number(v);if(!Number.isFinite(n)||n<=0)return null;return n>=100?vr(n,2):n>=1?vr(n,4):n>=0.01?vr(n,6):vr(n,8);};

const strictNum=v=>(v!==null&&v!==undefined&&v!==''&&typeof v!=='boolean'&&Number.isFinite(Number(v)))?Number(v):null;
function normClosedBars(raw,now){
  const list=Array.isArray(raw)?raw:(Array.isArray(raw?.candles)?raw.candles:[]);
  const out=[];
  for(const b of list){
    const ct=strictNum(b?.closeTime),o=strictNum(b?.open),h=strictNum(b?.high),l=strictNum(b?.low),c=strictNum(b?.close);
    if(ct===null||ct>=now||!(o>0&&h>0&&l>0&&c>0)||h<l)continue;
    const v=strictNum(b?.volume),qv=strictNum(b?.quoteVolume),tbq=strictNum(b?.takerBuyQuote);
    out.push({ct,o,h,l,c,v:v!==null&&v>=0?v:0,qv:qv!==null&&qv>=0?qv:0,tbq:tbq!==null&&tbq>=0?tbq:null});
  }
  out.sort((a,b)=>a.ct-b.ct);
  return out;
}
function isContiguousBars(bars,stepMs){
  return Boolean(stepMs>0&&Array.isArray(bars)&&bars.length>=1&&bars.every((b,i)=>i===0||b.ct-bars[i-1].ct===stepMs));
}
function rsiSeries(closes,period=14){
  const n=closes.length,out=new Array(n).fill(null);
  if(n<=period)return out;
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const d=closes[i]-closes[i-1];if(d>=0)gain+=d;else loss-=d;}
  let avgG=gain/period,avgL=loss/period;
  out[period]=avgL===0?100:100-100/(1+avgG/avgL);
  for(let i=period+1;i<n;i++){
    const d=closes[i]-closes[i-1];
    avgG=(avgG*(period-1)+(d>0?d:0))/period;
    avgL=(avgL*(period-1)+(d<0?-d:0))/period;
    out[i]=avgL===0?100:100-100/(1+avgG/avgL);
  }
  return out;
}
function emaLast(values,period){
  const n=values.length;if(n<Math.min(period,10))return null;
  const k=2/(period+1);
  let e=values[0];
  for(let i=1;i<n;i++)e=values[i]*k+e*(1-k);
  return e;
}
function buildTrendlines(pivots,lastIdx,lastC,atr){
  const hs=pivots.filter(p=>p.t==='H').slice(-3);
  const ls=pivots.filter(p=>p.t==='L').slice(-3);
  const lineAt=(pts)=>{
    if(pts.length<2)return null;
    const a=pts.at(-2),b=pts.at(-1),dx=b.i-a.i;
    if(!(dx>0))return null;
    const slope=(b.px-a.px)/dx;
    return {slope,nowPx:b.px+slope*(lastIdx-b.i),slopeAtr10:atr>0?vr(slope*10/atr,2):null};
  };
  const up=lineAt(hs),dn=lineAt(ls);
  if(!up&&!dn)return null;
  const uNow=up?vpx(up.nowPx):null,lNow=dn?vpx(dn.nowPx):null;
  const uSlp=up?.slopeAtr10??null,lSlp=dn?.slopeAtr10??null;
  let shape='SINGLE_TRENDLINE';
  if(up&&dn&&uSlp!==null&&lSlp!==null){
    const flatU=Math.abs(uSlp)<=0.12,flatL=Math.abs(lSlp)<=0.12;
    if(flatU&&lSlp>0.12)shape='ASCENDING_TRIANGLE';
    else if(flatL&&uSlp<-0.12)shape='DESCENDING_TRIANGLE';
    else if(uSlp<-0.12&&lSlp>0.12)shape='CONVERGING_APEX';
    else if(uSlp>0.12&&lSlp<-0.12)shape='EXPANDING_MEGAPHONE';
    else if(uSlp>0.12&&lSlp>uSlp+0.08)shape='RISING_WEDGE';
    else if(lSlp<-0.12&&uSlp<lSlp-0.08)shape='FALLING_WEDGE';
    else if(Math.abs(uSlp-lSlp)<=0.18)shape='PARALLEL_CHANNEL';
    else shape=lSlp>uSlp?'CONVERGING_COIL':'BROADENING';
  }
  const tol=(atr||lastC*0.002)*0.25;
  let breakoutState='INSIDE';
  if(up&&lastC>up.nowPx+tol)breakoutState='BROKEN_ABOVE_UPPER';
  else if(dn&&lastC<dn.nowPx-tol)breakoutState='BROKEN_BELOW_LOWER';
  else if(up&&up.nowPx-lastC<=tol*2)breakoutState='TESTING_UPPER';
  else if(dn&&lastC-dn.nowPx<=tol*2)breakoutState='TESTING_LOWER';
  return {
    upperNowPx:uNow,lowerNowPx:lNow,
    upperSlopeAtr10:uSlp,lowerSlopeAtr10:lSlp,
    distUpperAtr:up&&atr>0?vr((up.nowPx-lastC)/atr,2):null,
    distLowerAtr:dn&&atr>0?vr((lastC-dn.nowPx)/atr,2):null,
    shape,breakoutState
  };
}
function buildFiboHarmonics(bars,pivots,lastC){
  let hi=-Infinity,hiI=0,lo=Infinity,loI=0;
  for(let i=0;i<bars.length;i++){
    if(bars[i].h>=hi){hi=bars[i].h;hiI=i;}
    if(bars[i].l<=lo){lo=bars[i].l;loI=i;}
  }
  const span=hi-lo;
  if(!(span>0))return null;
  const upLeg=loI<=hiI;
  const lvl=r=>vpx(upLeg?hi-span*r:lo+span*r);
  const ext=r=>vpx(upLeg?lo+span*r:hi-span*r);
  const curRetrace=vr(upLeg?(hi-lastC)/span:(lastC-lo)/span,3);
  let harmonicRatios=null;
  if(pivots.length>=5){
    const [X,A,B,C,D]=pivots.slice(-5);
    const xa=Math.abs(A.px-X.px),ab=Math.abs(B.px-A.px),bc=Math.abs(C.px-B.px),cd=Math.abs(D.px-C.px),ad=Math.abs(D.px-A.px);
    if(xa>0&&ab>0&&bc>0){
      harmonicRatios={ab_xa:vr(ab/xa,3),bc_ab:vr(bc/ab,3),cd_bc:vr(cd/bc,3),ad_xa:vr(ad/xa,3)};
    }
  }else if(pivots.length>=4){
    const [X,A,B,C]=pivots.slice(-4);
    const xa=Math.abs(A.px-X.px),ab=Math.abs(B.px-A.px),bc=Math.abs(C.px-B.px);
    if(xa>0&&ab>0&&bc>0){
      harmonicRatios={ab_xa:vr(ab/xa,3),bc_ab:vr(bc/ab,3),cd_bc:null,ad_xa:null};
    }
  }
  return {
    legDir:upLeg?'UP':'DOWN',curRetrace,
    p382:lvl(0.382),p500:lvl(0.5),p618:lvl(0.618),p705:lvl(0.705),p786:lvl(0.786),
    ext1272:ext(1.272),ext1618:ext(1.618),
    ...(harmonicRatios?{harmonicRatios}:{})
  };
}
function encodeHtfCandleMatrices(frames,now=Date.now(),scale=1){
  const out={};
  for(const [tf,baseLim] of Object.entries(HTF_CANDLE_LIMITS)){
    const lim=Math.max(36,Math.round(baseLim*scale));
    const bars=normClosedBars(frames?.[tf],now).slice(-lim);
    if(bars.length<16){out[tf]={available:false,bars:bars.length};continue;}
    if(!isContiguousBars(bars,VISUAL_TF_MS[tf])){out[tf]={available:false,reason:'CANDLE_SERIES_GAP',bars:bars.length};continue;}
    out[tf]={
      available:true,
      bars:bars.length,
      firstCloseAt:bars[0].ct,
      lastCloseAt:bars.at(-1).ct,
      stepMs:VISUAL_TF_MS[tf],
      columns:['open','high','low','close','quoteVolUsd','takerBuyPct'],
      rows:bars.map(b=>[
        vpx(b.o),vpx(b.h),vpx(b.l),vpx(b.c),
        Math.round(b.qv>0?b.qv:b.v*b.c),
        b.qv>0&&b.tbq!==null?vr(b.tbq/b.qv*100,1):null
      ])
    };
  }
  return {
    version:'R344_HTF_RAW_CANDLES_V1',authority:'JEV_ONLY',
    semantics:'COMPLETE_CLOSED_HTF_CANDLES_timestamp_i=firstCloseAt+i*stepMs',
    frames:out
  };
}
function computeAtr14(bars){
  if(bars.length<2)return null;
  const start=Math.max(1,bars.length-14);
  let sum=0,cnt=0;
  for(let i=start;i<bars.length;i++){
    const b=bars[i],pc=bars[i-1].c;
    sum+=Math.max(b.h-b.l,Math.abs(b.h-pc),Math.abs(b.l-pc));cnt++;
  }
  return cnt?sum/cnt:null;
}
function linReg(ys,offset=0){
  const n=ys.length;if(n<3)return null;
  let sx=0,sy=0,sxx=0,sxy=0;
  for(let i=0;i<n;i++){const x=offset+i,y=ys[i];sx+=x;sy+=y;sxx+=x*x;sxy+=x*y;}
  const den=n*sxx-sx*sx;if(!(den>0))return null;
  const slope=(n*sxy-sx*sy)/den,intercept=(sy-slope*sx)/n;
  let ssTot=0,ssRes=0,mean=sy/n;
  for(let i=0;i<n;i++){const x=offset+i,fit=intercept+slope*x;ssTot+=(ys[i]-mean)**2;ssRes+=(ys[i]-fit)**2;}
  const r2=ssTot>0?Math.max(0,Math.min(1,1-ssRes/ssTot)):0;
  const sd=Math.sqrt(ssRes/n);
  return {slope,intercept,r2,sd};
}
function buildSwings(bars,atr){
  const lastC=bars.at(-1).c;
  const thresh=Math.max((atr||0)*1.1,lastC*0.0035);
  const pivots=[];
  let dir=0,extIdx=0,extPx=bars[0].c;
  for(let i=1;i<bars.length;i++){
    const b=bars[i];
    if(dir===0){
      if(b.h-bars[0].l>=thresh){dir=1;extIdx=i;extPx=b.h;pivots.push({t:'L',i:0,px:bars[0].l});}
      else if(bars[0].h-b.l>=thresh){dir=-1;extIdx=i;extPx=b.l;pivots.push({t:'H',i:0,px:bars[0].h});}
    }else if(dir===1){
      if(b.h>=extPx){extIdx=i;extPx=b.h;}
      else if(extPx-b.l>=thresh){pivots.push({t:'H',i:extIdx,px:extPx});dir=-1;extIdx=i;extPx=b.l;}
    }else{
      if(b.l<=extPx){extIdx=i;extPx=b.l;}
      else if(b.h-extPx>=thresh){pivots.push({t:'L',i:extIdx,px:extPx});dir=1;extIdx=i;extPx=b.h;}
    }
  }
  return {pivots,dir,extIdx,extPx,thresh};
}
function classifyStructure(pivots,atr){
  const hs=pivots.filter(p=>p.t==='H'),ls=pivots.filter(p=>p.t==='L');
  if(hs.length<2||ls.length<2)return 'INSUFFICIENT_SWINGS';
  const h1=hs.at(-2).px,h2=hs.at(-1).px,l1=ls.at(-2).px,l2=ls.at(-1).px;
  const tol=Math.max((atr||0)*0.35,Math.max(h2,l2)*0.0015);
  const eqH=Math.abs(h2-h1)<=tol,eqL=Math.abs(l2-l1)<=tol;
  const hh=h2>h1+tol,lh=h2<h1-tol,hl=l2>l1+tol,ll=l2<l1-tol;
  if(eqH&&pivots.at(-1).t==='H')return 'DOUBLE_TOP';
  if(eqL&&pivots.at(-1).t==='L')return 'DOUBLE_BOTTOM';
  if(hh&&hl)return 'HH_HL';
  if(lh&&ll)return 'LH_LL';
  if(lh&&hl)return 'CONVERGING_COIL';
  if(lh&&(eqL||!ll)&&Math.max(...hs.map(p=>p.px))>h2+tol)return 'LOWER_HIGH_DOME';
  if(hl&&(eqH||!hh)&&Math.min(...ls.map(p=>p.px))<l2-tol)return 'HIGHER_LOW_BASE';
  if(lh)return 'LOWER_HIGH_DOME';
  if(hl)return 'HIGHER_LOW_BASE';
  return 'RANGE_CHOP';
}
function encodeFrameVisual(tf,raw,now,livePx){
  const maxBars=VISUAL_LOOKBACKS[tf]||96;
  const all=normClosedBars(raw,now);
  const bars=all.slice(-maxBars);
  if(bars.length<20)return {available:false,reason:'INSUFFICIENT_BARS',bars:bars.length};
  if(!isContiguousBars(bars,VISUAL_TF_MS[tf]))return {available:false,reason:'CANDLE_SERIES_GAP',bars:bars.length};
  const n=bars.length,last=bars[n-1],atr=computeAtr14(bars);
  const high=Math.max(...bars.map(b=>b.h)),low=Math.min(...bars.map(b=>b.l));
  const span=high-low;
  if(!(span>0))return {available:false,reason:'FLAT_RANGE',bars:n};
  const pos=p=>Math.max(0,Math.min(100,Math.round((p-low)/span*100)));
  const posPct=pos(last.c);
  const livePosPct=Number.isFinite(livePx)&&livePx>0?pos(livePx):null;
  const ddAtr=atr>0?vr((high-last.c)/atr,2):null;
  const rlAtr=atr>0?vr((last.c-low)/atr,2):null;
  // 24-point quantized ASCII price silhouette (0=low, Z=high) + 4 quarter positions
  let curve='';
  for(let k=0;k<24;k++){
    const idx=Math.min(n-1,Math.floor((k+0.5)*n/24));
    const q=Math.max(0,Math.min(35,Math.round((bars[idx].c-low)/span*35)));
    curve+=B36[q];
  }
  const qPos=[0,1,2,3].map(qi=>{
    const s=Math.floor(qi*n/4),e=Math.max(s+1,Math.floor((qi+1)*n/4));
    return pos(bars[e-1].c);
  });
  // Causal ZigZag skeleton & active leg
  const zz=buildSwings(bars,atr);
  const swings=zz.pivots.slice(-6).map(p=>[p.t,n-1-p.i,vpx(p.px),pos(p.px)]);
  const structure=classifyStructure(zz.pivots,atr);
  const lastPiv=zz.pivots.at(-1),prevPiv=zz.pivots.length>=2?zz.pivots.at(-2):null;
  const activeLeg=lastPiv?{
    dir:lastPiv.t==='L'?'UP':'DOWN',
    bars:n-1-lastPiv.i,
    atrMult:atr>0?vr((last.c-lastPiv.px)/atr,2):null,
    retraceRatio:prevPiv&&Math.abs(lastPiv.px-prevPiv.px)>0?vr(Math.abs(last.c-lastPiv.px)/Math.abs(lastPiv.px-prevPiv.px),2):null
  }:null;
  // Regression channel & curvature (dome / acceleration)
  const closes=bars.map(b=>b.c);
  const reg=linReg(closes);
  const split=Math.floor(n*2/3);
  const rEarly=linReg(closes.slice(0,split),0),rLate=linReg(closes.slice(split),split);
  const slopeAtrPer10=reg&&atr>0?vr(reg.slope*10/atr,2):null;
  const curvature=rEarly&&rLate&&atr>0?vr((rLate.slope-rEarly.slope)*10/atr,2):null;
  const zScore=reg&&reg.sd>0?vr((last.c-(reg.intercept+reg.slope*(n-1)))/reg.sd,2):null;
  // 12-bin volume profile (POC / 70% value area) + recent up-volume share
  const bins=12,volBins=new Float64Array(bins);
  let totVol=0;
  for(const b of bars){
    const w=b.qv>0?b.qv:b.v*((b.h+b.l+b.c)/3);
    const tp=(b.h+b.l+b.c)/3;
    const bi=Math.max(0,Math.min(bins-1,Math.floor((tp-low)/span*bins)));
    volBins[bi]+=w;totVol+=w;
  }
  let pocBin=0;for(let i=1;i<bins;i++)if(volBins[i]>volBins[pocBin])pocBin=i;
  let vaLow=pocBin,vaHigh=pocBin,vaVol=volBins[pocBin];
  while(vaVol<totVol*0.70&&(vaLow>0||vaHigh<bins-1)){
    const upV=vaHigh<bins-1?volBins[vaHigh+1]:-1,dnV=vaLow>0?volBins[vaLow-1]:-1;
    if(upV>=dnV){vaHigh++;vaVol+=volBins[vaHigh];}else{vaLow--;vaVol+=volBins[vaLow];}
  }
  const pocPx=vpx(low+(pocBin+0.5)*span/bins);
  const valPx=vpx(low+vaLow*span/bins),vahPx=vpx(low+(vaHigh+1)*span/bins);
  const zone=last.c>low+(vaHigh+1)*span/bins?'ABOVE_VAH':last.c<low+vaLow*span/bins?'BELOW_VAL':'IN_VALUE';
  const tail15=bars.slice(-15);let upV15=0,allV15=0;
  for(const b of tail15){const w=b.qv>0?b.qv:b.v;allV15+=w;if(b.c>=b.o)upV15+=w;}
  // Wick rejection & untouched equal high/low pools
  let topSupplyReject=0,bottomDemandAbsorb=0;
  const topLine=low+span*0.75,botLine=low+span*0.25;
  for(const b of bars){
    const rng=b.h-b.l;if(!(rng>0))continue;
    const uw=(b.h-Math.max(b.o,b.c))/rng,lw=(Math.min(b.o,b.c)-b.l)/rng;
    if(b.h>=topLine&&uw>=0.45)topSupplyReject++;
    if(b.l<=botLine&&lw>=0.45)bottomDemandAbsorb++;
  }
  const eqTol=Math.max((atr||0)*0.45,last.c*0.002);
  const hiPiv=zz.pivots.filter(p=>p.t==='H'&&p.px>=last.c),loPiv=zz.pivots.filter(p=>p.t==='L'&&p.px<=last.c);
  const hasEqH=hiPiv.some((a,i)=>hiPiv.slice(i+1).some(b=>Math.abs(a.px-b.px)<=eqTol));
  const hasEqL=loPiv.some((a,i)=>loPiv.slice(i+1).some(b=>Math.abs(a.px-b.px)<=eqTol));
  const untouchedEqHighAtr=hasEqH&&atr>0?vr((Math.min(...hiPiv.map(p=>p.px))-last.c)/atr,2):null;
  const untouchedEqLowAtr=hasEqL&&atr>0?vr((last.c-Math.max(...loPiv.map(p=>p.px)))/atr,2):null;
  // Last 12 closed-bar structural extreme for ownerTF stop verification
  const tail12=bars.slice(-12);
  const local12Low=vpx(Math.min(...tail12.map(b=>b.l)));
  const local12High=vpx(Math.max(...tail12.map(b=>b.h)));
  // Last 5 closed candle anatomy: [dir, bodyPct, uWickPct, lWickPct, relVol]
  const avgVol20=bars.slice(-20).reduce((s,b)=>s+(b.qv>0?b.qv:b.v),0)/Math.min(20,n);
  // R344 unrestricted primitives: RSI/EMA/VWAP/BB squeeze + 8-pivot coords + trendlines + Fibo/harmonics
  const rsiArr=rsiSeries(closes,14);
  const rsiNow=vr(rsiArr[n-1],1);
  const ema20=vpx(emaLast(closes,20)),ema50=vpx(emaLast(closes,50));
  const ema200=n>=200?vpx(emaLast(closes,200)):null;
  const emaSlowPeriod=n>=200?200:(n>=60?Math.min(100,n):null);
  const emaSlow=emaSlowPeriod?vpx(emaLast(closes,emaSlowPeriod)):null;
  const ema200PartialSeed=n>=60&&n<200?{px:vpx(emaLast(closes,200)),seedBars:n}:null;
  const slowEma=ema200??emaSlow;
  let emaStack='MIXED';
  if(ema20!==null&&ema50!==null){
    const spreadPct=Math.abs(ema20-ema50)/last.c;
    if(spreadPct<=0.0025)emaStack='COMPRESSED_COIL';
    else if(ema20>ema50&&(slowEma===null||ema50>=slowEma))emaStack='BULL_RIBBON';
    else if(ema20<ema50&&(slowEma===null||ema50<=slowEma))emaStack='BEAR_RIBBON';
  }
  let pvSum=0,vSum=0;
  for(const b of bars){const w=b.qv>0?b.qv:b.v*((b.h+b.l+b.c)/3);pvSum+=((b.h+b.l+b.c)/3)*w;vSum+=w;}
  const vwapPx=vSum>0?vpx(pvSum/vSum):null;
  const vwapDistAtr=vwapPx!==null&&atr>0?vr((last.c-vwapPx)/atr,2):null;
  const bbWidths=[];
  if(n>=20&&atr>0){
    for(let i=19;i<n;i++){
      let sm=0;for(let j=i-19;j<=i;j++)sm+=closes[j];const mu=sm/20;
      let vrS=0;for(let j=i-19;j<=i;j++)vrS+=(closes[j]-mu)**2;
      bbWidths.push((4*Math.sqrt(vrS/20))/atr);
    }
  }
  const bbNow=bbWidths.length?vr(bbWidths.at(-1),2):null;
  const bbPct=bbWidths.length>=10?bbWidths.filter(x=>x<=bbWidths.at(-1)).length/bbWidths.length:null;
  const squeeze=bbPct!==null?bbPct<=0.25:null;
  const buyPctAt=i=>bars[i]&&bars[i].qv>0&&bars[i].tbq!==null?vr(bars[i].tbq/bars[i].qv*100,1):null;
  const pivots=zz.pivots.slice(-8).map(p=>[
    p.t,n-1-p.i,vpx(p.px),pos(p.px),
    vr(rsiArr[p.i],1),
    avgVol20>0?vr((bars[p.i].qv>0?bars[p.i].qv:bars[p.i].v)/avgVol20,2):null,
    buyPctAt(p.i)
  ]);
  const divPair=list=>{
    if(list.length<2)return null;
    const a=list.at(-2),b=list.at(-1);
    const ra=rsiArr[a.i],rb=rsiArr[b.i],ba=buyPctAt(a.i),bb=buyPctAt(b.i);
    return [vr((b.px-a.px)/a.px*100,2),ra!==null&&rb!==null?vr(rb-ra,1):null,ba!==null&&bb!==null?vr(bb-ba,1):null];
  };
  const hiPivsAll=zz.pivots.filter(p=>p.t==='H'),loPivsAll=zz.pivots.filter(p=>p.t==='L');
  const trendlines=buildTrendlines(zz.pivots,n-1,last.c,atr);
  const fibo=buildFiboHarmonics(bars,zz.pivots,last.c);
  const auction={rsi14:rsiNow,ema20,ema50,emaSlow,emaSlowPeriod,ema200,...(ema200PartialSeed?{ema200PartialSeed}:{}),emaStack,vwapPx,vwapDistAtr,bbWidthAtr:bbNow,squeeze,highDiv:divPair(hiPivsAll),lowDiv:divPair(loPivsAll)};
  const last5=bars.slice(-5).map(b=>{
    const rng=b.h-b.l,dir=b.c>b.o?'+':b.c<b.o?'-':'0';
    if(!(rng>0))return [dir,0,0,0,0];
    const body=Math.round(Math.abs(b.c-b.o)/rng*100);
    const uw=Math.round((b.h-Math.max(b.o,b.c))/rng*100);
    const lw=Math.round((Math.min(b.o,b.c)-b.l)/rng*100);
    const rv=avgVol20>0?vr((b.qv>0?b.qv:b.v)/avgVol20,2):null;
    return [dir,body,uw,lw,rv];
  });
  const lb=last5.at(-1),r2v=reg?vr(reg.r2,2):null,upVSh=allV15>0?vr(upV15/allV15,2):null;
  const curvTxt=curvature===null?'':curvature>=0.25?' accel':curvature<=-0.25?' roll/dome':' flat';
  const legTxt=activeLeg?`leg:${activeLeg.dir} ${activeLeg.bars}b ${activeLeg.atrMult??0}ATR${activeLeg.retraceRatio!==null?` ret:${activeLeg.retraceRatio}`:''}`:'leg:none';
  const barTxt=lb?`last:${lb[0]} body:${lb[1]}% uw:${lb[2]}% lw:${lb[3]}% v:${lb[4]??'?'}x`:'';
  const eqTxt=`${untouchedEqHighAtr!==null?` eqH:+${untouchedEqHighAtr}ATR`:''}${untouchedEqLowAtr!==null?` eqL:-${untouchedEqLowAtr}ATR`:''}`;
  const tlTxt=trendlines?` tl:${trendlines.shape}/${trendlines.breakoutState}`:'';
  const fibTxt=fibo?` fib:${fibo.legDir}@${fibo.curRetrace}`:'';
  const narrative=`${n}b ${structure} pos:${posPct}%${livePosPct!==null?`(live:${livePosPct}%)`:''} rng:${vr(span/low*100,2)}% ${legTxt} ch:slp${slopeAtrPer10??'?'} r2:${r2v??'?'} z:${zScore??'?'}${curvTxt} vp:${zone} poc:${pocPx} upV15:${upVSh!==null?Math.round(upVSh*100)+'%':'?'} wicks:T${topSupplyReject}/B${bottomDemandAbsorb}${eqTxt}${tlTxt}${fibTxt} rsi:${rsiNow??'?'} ${emaStack}${squeeze?' SQZ':''} ${barTxt}`;
  return {
    available:true,bars:n,lookbackMin:Math.round(n*(VISUAL_TF_MS[tf]||60000)/60000),
    low:vpx(low),high:vpx(high),local12Low,local12High,rangePct:vr(span/low*100,2),posPct,livePosPct,
    drawdownFromHighAtr:ddAtr,rallyFromLowAtr:rlAtr,
    curve,qPos,structure,swings,pivots,trendlines,fibo,auction,activeLeg,
    channel:{slopeAtrPer10,r2:r2v,zScore,curvature},
    volumeProfile:{pocPx,valPx,vahPx,zone,pocDistAtr:atr>0?vr((last.c-pocPx)/atr,2):null,upVolShare15:upVSh},
    wicks:{topSupplyReject,bottomDemandAbsorb,untouchedEqHighAtr,untouchedEqLowAtr},
    last5,
    narrative
  };
}
function encodeVisualChart(frames,now=Date.now(),livePx=null,plans=[]){
  const tfs={};
  for(const tf of Object.keys(VISUAL_LOOKBACKS)){
    tfs[tf]=encodeFrameVisual(tf,frames?.[tf],now,livePx);
  }
  const bullS=new Set(['HH_HL','HIGHER_LOW_BASE','DOUBLE_BOTTOM']);
  const bearS=new Set(['LH_LL','LOWER_HIGH_DOME','DOUBLE_TOP']);
  const sideSummary=side=>{
    const long=side==='LONG',aligned=[],opposing=[],overext=[],breakoutExp=[],rejectAgainst=[],valueAlign=[];
    for(const [tf,v] of Object.entries(tfs)){
      if(!v.available)continue;
      if((long&&bullS.has(v.structure))||(!long&&bearS.has(v.structure)))aligned.push(tf);
      else if((long&&bearS.has(v.structure))||(!long&&bullS.has(v.structure)))opposing.push(tf);
      const r2=v.channel.r2??0,z=v.channel.zScore??0,curv=v.channel.curvature??0;
      const rally=v.rallyFromLowAtr??0,dd=v.drawdownFromHighAtr??0;
      const isOverext=long
        ? ((r2>=0.38&&z>=2.05&&rally>=3.2)||(v.posPct>=95&&rally>=3.5&&curv<=0))
        : ((r2>=0.38&&z<=-2.05&&dd>=3.2)||(v.posPct<=5&&dd>=3.5&&curv>=0));
      if(isOverext)overext.push(tf);
      const lastBar=v.last5.at(-1);
      const rv=lastBar?.[4]??0,upV=v.volumeProfile.upVolShare15;
      const isBreakoutExp=!isOverext&&r2<0.38&&(long
        ? (v.posPct>=75&&(rv>=1.2||(upV??0)>=0.60))
        : (v.posPct<=25&&(rv>=1.2||(upV??1)<=0.40)));
      if(isBreakoutExp)breakoutExp.push(tf);
      if(lastBar&&((long&&lastBar[2]>=55&&v.posPct>=75)||(!long&&lastBar[3]>=55&&v.posPct<=25)))rejectAgainst.push(tf);
      if((long&&v.volumeProfile.zone==='ABOVE_VAH')||(!long&&v.volumeProfile.zone==='BELOW_VAL'))valueAlign.push(tf);
    }
    const plan=(Array.isArray(plans)?plans:[]).find(p=>p?.side===side);
    const rawTf=plan?.ownerTF||(/1M_|ROI_|ATESLEME/i.test(String(plan?.stopBasis||''))?'1m':/5M_/i.test(String(plan?.stopBasis||''))?'5m':'15m');
    const refTf=tfs[rawTf]?.available?rawTf:(tfs['15m']?.available?'15m':tfs['5m']?.available?'5m':null);
    const refF=refTf?tfs[refTf]:null;
    let planGeometry=null;
    if(plan&&refF){
      const sameSwings=refF.swings.filter(s=>s[0]===(long?'L':'H')).map(s=>s[2]).filter(Number.isFinite);
      const lastSw=sameSwings.length?sameSwings.at(-1):null;
      const localExt=long?refF.local12Low:refF.local12High;
      const entry=Number(plan.px),stop=Number(plan.stopPx),tgt=Number(plan.targetPx);
      const hasSw=Number.isFinite(lastSw),hasLoc=Number.isFinite(localExt);
      const stopBehindZigZag=hasSw&&Number.isFinite(stop)?(long?stop<=lastSw:stop>=lastSw):null;
      const stopBehindLocal12=hasLoc&&Number.isFinite(stop)?(long?stop<=localExt:stop>=localExt):null;
      const stopBehindSwing=(hasSw||hasLoc)&&Number.isFinite(stop)
        ? (long?stop<=Math.max(hasSw?lastSw:-Infinity,hasLoc?localExt:-Infinity):stop>=Math.min(hasSw?lastSw:Infinity,hasLoc?localExt:Infinity))
        : null;
      const riskPx=Number.isFinite(entry)&&Number.isFinite(stop)?Math.abs(entry-stop):0;
      const pocPx=refF.volumeProfile.pocPx;
      const pocDistR=riskPx>0&&Number.isFinite(pocPx)?vr((long?pocPx-entry:entry-pocPx)/riskPx,2):null;
      const tp1R=Number.isFinite(entry)&&riskPx>0?(long?entry+riskPx:entry-riskPx):tgt;
      const pocBetweenEntryAndTarget=Number.isFinite(pocPx)&&Number.isFinite(entry)&&Number.isFinite(tp1R)
        ? (long?(pocPx>entry&&pocPx<tp1R):(pocPx<entry&&pocPx>tp1R))
        : null;
      planGeometry={
        refTf,
        stopBehindSwing,
        stopBehindZigZag,
        stopBehindLocal12,
        lastSwingPx:hasSw?lastSw:null,
        local12ExtremePx:hasLoc?localExt:null,
        pocDistR,
        pocBetweenEntryAndTarget,
        targetBeforeOppositePoc:Number.isFinite(tgt)&&Number.isFinite(pocPx)
          ?(long?(tgt<=pocPx||entry>=pocPx):(tgt>=pocPx||entry<=pocPx)):null
      };
    }
    const narrative=`aligned:[${aligned.join(',')}] opposing:[${opposing.join(',')}] expansion:[${breakoutExp.join(',')}] overext:[${overext.join(',')}] wickReject:[${rejectAgainst.join(',')}] valAlign:[${valueAlign.join(',')}]${planGeometry?` stop(${planGeometry.refTf}):${planGeometry.stopBehindSwing===true?'BEHIND_STRUCTURE':planGeometry.stopBehindSwing===false?'INSIDE_STRUCTURE':'?'}`:''}${planGeometry?.pocDistR!==null&&planGeometry?.pocDistR!==undefined?` poc:${planGeometry.pocDistR}R`:''}`;
    return {alignedStructures:aligned,opposingStructures:opposing,breakoutExpansionTfs:breakoutExp,overextendedTfs:overext,rejectionAgainstTfs:rejectAgainst,valueZoneAlignment:valueAlign,planGeometry,narrative};
  };
  return {
    version:'R344_UNRESTRICTED_CHART_V3',authority:'JEV_ONLY',advisoryOnly:true,
    lookbacks:VISUAL_LOOKBACKS,
    schema:VISUAL_SCHEMA,
    curveLegend:'24 samples left->right, 0=window low, Z=window high (base36)',
    frames:tfs,
    summary:{LONG:sideSummary('LONG'),SHORT:sideSummary('SHORT')}
  };
}

module.exports={instrumentEvidence,benchmarkComparison,STUB_KNOWLEDGE_RE,selectCoinResearch,VISUAL_LOOKBACKS,HTF_CANDLE_LIMITS,encodeVisualChart,encodeHtfCandleMatrices};
