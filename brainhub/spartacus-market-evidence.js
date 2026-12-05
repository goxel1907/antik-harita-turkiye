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
    const valid=f=>f?.available===true&&f.fresh!==false&&f.asOf===end&&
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

module.exports={instrumentEvidence,benchmarkComparison,STUB_KNOWLEDGE_RE,selectCoinResearch};
