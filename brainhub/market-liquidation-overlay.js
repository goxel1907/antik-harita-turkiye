'use strict';
// Public display/context evidence only. No private API, credentials or order methods.
const DAY=86400000,MAX_EVENTS=10000,MAX_SYMBOLS=32;
const valid=s=>/^[A-Z0-9]{1,28}USDT$/.test(s||'');
class BybitLiquidations{
  constructor({WebSocketImpl=typeof WebSocket==='function'?WebSocket:null,now=()=>Date.now()}={}){
    this.WebSocketImpl=WebSocketImpl;this.now=now;this.symbols=new Map();this.events=[];this.seen=new Set();this.ws=null;this.timer=null;this.ping=null;this.stopped=false;this.connectedAt=null;this.lastMessageAt=null;this.dropped=0;this.pending=new Map();this.seq=0;this.disconnects=0;this.watchdog=null;
  }
  ensureSymbol(s){
    if(!valid(s)||this.stopped)return false;
    if(!this.symbols.has(s)){
      if(this.symbols.size>=MAX_SYMBOLS){const old=[...this.symbols].sort((a,b)=>a[1].lastAccess-b[1].lastAccess)[0][0];this.symbols.delete(old);for(const [id,sym] of this.pending)if(sym===old)this.pending.delete(id);if(this.ws?.readyState===1)try{this.ws.send(JSON.stringify({op:'unsubscribe',args:['allLiquidation.'+old]}));}catch{}}
      this.symbols.set(s,{since:this.now(),lastAccess:this.now(),ack:false,error:null});if(this.ws?.readyState===1)this.subscribe(s);
    }else this.symbols.get(s).lastAccess=this.now();
    this.connect();return true;
  }
  subscribe(s){const id=String(++this.seq);this.pending.set(id,s);try{this.ws.send(JSON.stringify({op:'subscribe',args:['allLiquidation.'+s],req_id:id}));}catch{this.pending.delete(id);}}
  connect(){
    if(this.ws||this.timer||this.stopped||!this.WebSocketImpl||!this.symbols.size)return;
    let ws;try{ws=new this.WebSocketImpl('wss://stream.bybit.com/v5/public/linear');}catch{this.retry();return;}this.ws=ws;
    this.watchdog=setInterval(()=>{if(this.ws===ws&&this.now()-(this.lastMessageAt||this.connectedAt||createdAt)>60000){try{ws.close();}catch{}}},10000);const createdAt=this.now();this.watchdog.unref?.();
    ws.addEventListener('open',()=>{if(this.ws!==ws)return;this.connectedAt=this.now();this.lastMessageAt=null;for(const [s,v] of this.symbols){v.ack=false;this.subscribe(s);}this.ping=setInterval(()=>{try{ws.send(JSON.stringify({op:'ping'}));}catch{}},20000);this.ping.unref?.();});
    ws.addEventListener('message',e=>{if(this.ws!==ws)return;try{this.lastMessageAt=this.now();this.ingest(JSON.parse(String(e.data)));}catch{}});
    ws.addEventListener('error',()=>{try{ws.close();}catch{}});
    ws.addEventListener('close',()=>{if(this.ws!==ws)return;this.disconnects++;this.ws=null;this.pending.clear();if(this.ping)clearInterval(this.ping);if(this.watchdog)clearInterval(this.watchdog);this.watchdog=null;this.ping=null;for(const v of this.symbols.values())v.ack=false;this.retry();});
  }
  retry(){if(this.stopped||this.timer)return;this.timer=setTimeout(()=>{this.timer=null;this.connect();},5000);this.timer.unref?.();}
  ingest(m){
    if(m?.op==='subscribe'&&this.pending.has(String(m.req_id))){const s=this.pending.get(String(m.req_id)),v=this.symbols.get(s);this.pending.delete(String(m.req_id));v.ack=m.success===true;v.error=m.success===true?null:'SUBSCRIPTION_REJECTED';return;}
    const symbol=String(m?.topic||'').replace(/^allLiquidation\./,'');if(!valid(symbol)||!this.symbols.has(symbol)||!Array.isArray(m.data))return;
    const now=this.now();for(const e of m.data){const at=Number(e.T),p=Number(e.p),q=Number(e.v);if(e.s!==symbol||!['Buy','Sell'].includes(e.S)||!Number.isFinite(at)||at>now+5000||at<now-DAY||!(p>0&&Number.isFinite(p)&&q>0&&Number.isFinite(q)))continue;
      const id=[at,symbol,e.S,p,q].join(':');if(this.seen.has(id))continue;this.seen.add(id);this.events.push({id,at,symbol,price:p,quote:p*q,side:e.S==='Buy'?'LONG_LIQUIDATED':'SHORT_LIQUIDATED',priceBasis:'BANKRUPTCY_PRICE'});
    }
    this.prune();
  }
  prune(){const cut=this.now()-DAY;const keep=this.events.filter(e=>e.at>=cut).sort((a,b)=>a.at-b.at);if(keep.length>MAX_EVENTS)this.dropped+=keep.length-MAX_EVENTS;this.events=keep.slice(-MAX_EVENTS);this.seen=new Set(this.events.map(e=>e.id));}
  snapshot(symbol){
    this.prune();const state=this.symbols.get(symbol),connected=this.ws?.readyState===1&&state?.ack===true&&this.lastMessageAt!==null&&this.now()-this.lastMessageAt<=60000;
    const zones=this.events.filter(e=>e.symbol===symbol).sort((a,b)=>b.quote-a.quote).slice(0,12).map(e=>({...e,lastAt:e.at,lo:e.price,hi:e.price,kind:'OBSERVED',exchange:'Bybit'}));
    return {kind:'OBSERVED',exchange:'Bybit',connected,asOf:this.lastMessageAt,coverageSince:state?.since??null,windowMs:DAY,zones,
      reason:state?.error||(!state?'SYMBOL_NOT_SUBSCRIBED':!connected?'FEED_NOT_CONFIRMED':zones.length?'OBSERVED_EVENTS':'NO_OBSERVED_EVENTS'),dropped:this.dropped,disconnects:this.disconnects,
      priceBasis:'BANKRUPTCY_PRICE',note:'Published liquidation events at bankruptcy price; nominal value is size × bankruptcy price. Same-timestamp identical prints may be deduplicated. No history before subscription.'};
  }
  stop(){this.stopped=true;if(this.timer)clearTimeout(this.timer);if(this.ping)clearInterval(this.ping);if(this.watchdog)clearInterval(this.watchdog);this.watchdog=null;this.timer=null;this.ping=null;try{this.ws?.close();}catch{}this.ws=null;}
}

function buildLiquidationOverlay({symbol,referencePrice,now=Date.now(),binance={},bybit={},model={}}={}){
  const sources=[{exchange:'Binance',...binance},{exchange:'Bybit',...bybit}].map(s=>({exchange:s.exchange,kind:'OBSERVED',connected:s.connected===true,asOf:s.asOf??null,coverageSince:s.coverageSince??null,coverageLabel:s.exchange==='Bybit'?'FIRST_SUBSCRIPTION_REQUEST':'OLDEST_RETAINED_EVENT',continuousCoverage:false,disconnects:s.disconnects??null,reason:s.reason??null,priceBasis:s.exchange==='Bybit'?'BANKRUPTCY_PRICE':'PUBLISHED_ORDER_PRICE',windowMs:s.windowMs||DAY,dropped:s.dropped??null}));
  const observed=[...[...(binance.zones||[])].map(z=>({...z,exchange:'Binance'})),...[...(bybit.zones||[])].map(z=>({...z,exchange:'Bybit'}))].filter(z=>Number(z.price)>0&&Number(z.quote)>0).map(z=>({...z,kind:'OBSERVED',lastAt:z.lastAt??null})).sort((a,b)=>b.quote-a.quote).slice(0,12);
  const current=model.available===true&&Number.isFinite(model.asOf)&&now>=model.asOf&&now-model.asOf<=60000&&Number.isFinite(model.dataAt)&&now>=model.dataAt&&now-model.dataAt<=1800000&&referencePrice>0;
  const ref=Number(model.referencePrice)||referencePrice,bands=[];
  if(current)for(const [key,mults] of Object.entries({aboveNear:[1,1.015],aboveMid:[1.015,1.05],belowNear:[.985,1],belowMid:[.95,.985]})){
    const weight=Number(model.density?.[key]);if(weight>0&&Number.isFinite(weight))bands.push({kind:'ESTIMATED',exchange:'Binance',key,low:ref*mults[0],high:ref*mults[1],relativeWeight:weight,asOf:model.asOf,dataAt:model.dataAt,farTail:key.endsWith('Far'),priceBasis:'MODELED_DISTANCE_BANDS'});
  }
  return {version:'MARKET_LIQUIDATIONS_V1',symbol,asOf:now,scope:'Binance USDT-M + Bybit linear; limited coverage, not all exchanges',sources,
    observed:{kind:'OBSERVED',available:observed.length>0,zones:observed,note:'Published liquidation order/events, not verified full fills. Binance samples at most one order/symbol/second; quantities/prices may be submitted order values. Bybit uses bankruptcy prices with dedup. No complete or continuous coverage.'},
    modeled:{kind:'ESTIMATED',available:current,source:'BINANCE_USDM_PUBLIC_OI_MODEL',exchanges:['Binance'],asOf:model.asOf??null,dataAt:model.dataAt??null,bands,referencePrice:ref||null,
      tails:current?{above:Number(model.density?.aboveFar)||0,below:Number(model.density?.belowFar)||0,distance:'BEYOND_5_PERCENT',locationUnknown:true}:null,
      assumptions:'OI-change model; leverage assumptions 5/10/25/50/100x. Unknown true entries/leverage. Relative weight is not dollars or a probability. Beyond-5% tails are not localized or shaded.',reason:current?null:'MODEL_MISSING_OR_STALE'},
    authority:'CONTEXT_ONLY',executionAuthority:false};
}
function compactLiquidationContext(o){
  if(!o)return null;
  return {version:o.version,symbol:o.symbol,asOf:o.asOf,scope:o.scope,executionAuthority:false,
    sources:o.sources,
    observed:{kind:'OBSERVED',limitations:'Binance <=1 order/symbol/second sample, may use submitted size/price rather than filled. Bybit bankruptcy-price events, dedup may undercount. No continuous/full coverage.',zones:o.observed.zones.slice(0,4).map(({price,lo,hi,quote,side,exchange,lastAt,priceBasis})=>({price,lo,hi,quote,side,exchange,lastAt,priceBasis}))},
    modeled:{kind:'ESTIMATED',available:o.modeled.available,source:o.modeled.source,asOf:o.modeled.asOf,dataAt:o.modeled.dataAt,bands:o.modeled.bands,
      tails:o.modeled.tails,assumptions:'Unknown true entries/leverage; relative OI-model weights, not dollars or probabilities. >5% tails have unknown locations, not shaded.'}};
}
module.exports={BybitLiquidations,buildLiquidationOverlay,compactLiquidationContext};
