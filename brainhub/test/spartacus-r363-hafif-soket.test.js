'use strict';
// R2544.363 HAFİF SOKET: gerçek ağ yok, sahte WebSocket.
const test=require('node:test'),assert=require('node:assert/strict');
const {HafifSoket,basliksiz,eskiYol}=require('../hafif-soket');const {StreamingMarket}=require('../market');
const K=Symbol.for('undici.globalDispatcher.1'),M='wss://fstream.binance.com/market/ws';
const ortam=async f=>{const w=globalThis.WebSocket,d=globalThis[K];const L=[];
  class S{constructor(u,o){Object.assign(this,{u,o,readyState:1,d:{},g:[]});L.push(this)}addEventListener(n,h){(this.d[n]??=[]).push(h)}yay(n,e={}){for(const h of this.d[n]||[])h(e)}send(x){this.g.push(JSON.parse(x))}close(){}}
  const gelen=[];globalThis.WebSocket=S;globalThis[K]={dispatch:(o,h)=>{gelen.push(o);return true}};eskiYol.clear();
  try{await f({L,gelen,S})}finally{globalThis.WebSocket=w;globalThis[K]=d;eskiYol.clear()}};
test('R363-1: sıkıştırma başlığı çıkarılır, öbür başlıklar aynen kalır',()=>{
  assert.deepEqual(basliksiz({'sec-websocket-key':'a','Sec-WebSocket-Extensions':'permessage-deflate'}),{'sec-websocket-key':'a'});
  assert.deepEqual(basliksiz(['x','1','sec-websocket-extensions','p','y','2']),['x','1','y','2']);assert.equal(basliksiz(null),null);
});
test('R363-2: Binance vadeli bağlantısı düz açılır; başka adres eskisi gibi',()=>ortam(({L,gelen})=>{
  new HafifSoket(M);L[0].o.dispatcher.dispatch({path:'/x',headers:{a:1,'sec-websocket-extensions':'p'}},{});assert.deepEqual(gelen[0],{path:'/x',headers:{a:1}});
  new HafifSoket('wss://baska.example/ws');assert.equal(L[1].o,undefined);
}));
test('R363-3: düz bağlantı açılamadan kapanırsa eski yola döner; açılıp kapanırsa dönmez',()=>ortam(({L})=>{
  new HafifSoket(M);L[0].yay('open');L[0].yay('close');new HafifSoket(M);assert.ok(L[1].o);L[1].yay('close');new HafifSoket(M);assert.equal(L[2].o,undefined);
}));
test('R363-4: yalnız işlem akışı düz okunur, defter bağlantıları değişmez; abonelik aynı',()=>ortam(({L,S})=>{
  const m=new StreamingMarket({WebSocketImpl:S,maxSymbols:28,publicShardSize:7,tradeShards:true});m.ensureSymbols(['ZECUSDT','MIRAUSDT']);
  const i=L.filter(x=>x.u===M),d=L.filter(x=>x.u!==M);assert.equal(i.length,1);assert.ok(i[0].o?.dispatcher);assert.ok(d.length>=2);assert.ok(d.every(x=>x.o===undefined));
  i[0].yay('open');assert.ok(i[0].g[0].params.includes('zecusdt@aggTrade'));m.stopped=true;
}));
// Eski formülün aynen kopyası (R2544.362); yenisi bununla birebir aynı çıktıyı vermeli.
const round=(n,p=6)=>n===null||!Number.isFinite(n)?null:Number(n.toFixed(p));
function eskiAkis(trades, now, windowMs) {
  const rows=(Array.isArray(trades)?trades:[]).filter(x=>now>=x.at&&now-x.at<=windowMs);
  const buy=rows.filter(x=>x.sign>0), sell=rows.filter(x=>x.sign<0);
  const sum=a=>a.reduce((s,x)=>s+(Number(x.quote)||0),0);
  const buyQuote=sum(buy), sellQuote=sum(sell), totalQuote=buyQuote+sellQuote;
  const first=rows[0], last=rows.at(-1);
  const priceMoveBps=first?.price>0&&last?.price>0 ? (last.price-first.price)/first.price*10000 : null;
  const quotes=rows.map(x=>Number(x.quote)||0).filter(x=>x>0).sort((a,b)=>a-b);
  const p90=quotes.length?quotes[Math.min(quotes.length-1,Math.floor(quotes.length*0.90))]:0;
  const threshold=Math.max(p90, totalQuote>0?totalQuote*0.03:0);
  const large=rows.filter(x=>(Number(x.quote)||0)>=threshold&&threshold>0);
  const largeBuy=large.filter(x=>x.sign>0), largeSell=large.filter(x=>x.sign<0);
  const regularity = sideRows => {
    if(sideRows.length<4)return null;
    const ints=[];
    for(let i=1;i<sideRows.length;i++)ints.push(sideRows[i].at-sideRows[i-1].at);
    const mean=ints.reduce((s,x)=>s+x,0)/ints.length;
    if(!(mean>0))return null;
    const variance=ints.reduce((s,x)=>s+(x-mean)**2,0)/ints.length;
    return Math.sqrt(variance)/mean;
  };
  const buyCv=regularity(largeBuy), sellCv=regularity(largeSell);
  let possibleTwapLike=null;
  if(buyCv!==null&&buyCv<=0.45)possibleTwapLike={side:'BUY',samples:largeBuy.length,intervalCv:round(buyCv,4)};
  if(sellCv!==null&&sellCv<=0.45&&(!possibleTwapLike||largeSell.length>possibleTwapLike.samples))possibleTwapLike={side:'SELL',samples:largeSell.length,intervalCv:round(sellCv,4)};
  return {
    windowMs,
    coverageMs:first&&last?Math.max(0,last.at-first.at):0,
    trades:rows.length,
    buyQuote:round(buyQuote,2),
    sellQuote:round(sellQuote,2),
    deltaQuote:round(buyQuote-sellQuote,2),
    buyRatio:totalQuote>0?round(buyQuote/totalQuote,4):null,
    sellRatio:totalQuote>0?round(sellQuote/totalQuote,4):null,
    priceMoveBps:priceMoveBps===null?null:round(priceMoveBps,3),
    largestTradeQuote:quotes.length?round(quotes.at(-1),2):null,
    largeTradeThresholdQuote:threshold>0?round(threshold,2):null,
    largeBuyCount:largeBuy.length,
    largeSellCount:largeSell.length,
    possibleTwapLike,
    semantics:'PUBLIC_AGGTRADE_FLOW_EVIDENCE_ONLY'
  };
}

const yeniAkis=(()=>{const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','market.js'),'utf8').replace(/\r\n/g,'\n');const i=src.indexOf('function flowWindowStats(');return new Function('round',src.slice(i,src.indexOf('\n}\n',i)+2)+';return flowWindowStats')(round)})();
test('R363-5: tek geçişli akış hesabı eski formülle birebir aynı',()=>{
  let t0=12345;const r=()=>(t0=(t0*1103515245+12345)%2147483648)/2147483648;const now=1e12;
  for(let k=0;k<400;k++){const n=[0,1,3,20,300,2000][k%6],a=[];let at=now-130000;for(let i=0;i<n;i++){at+=r()*260000/n;const u=r();
      a.push({at:u<.01?undefined:Math.round(at),price:u>.99?0:100+r(),quote:u>.97?null:u>.95?-3:r()<.1?r()*1e5:Math.round(r()*50),sign:u>.98?0:r()<.5?1:-1})}
    if(k%7===0)a.reverse();for(const w of [1000,5000,30000,120000])assert.deepEqual(yeniAkis(a,now,w),eskiAkis(a,now,w),k+'/'+w)}
  for(const x of [null,undefined,{}])assert.deepEqual(yeniAkis(x,now,1000),eskiAkis(x,now,1000));
});
test('R363-6: işlem akışının gecikmesi Office görüntüsünde bağlantı başına görünür',()=>{
  const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','spartacus.js'),'utf8');assert.match(src,/islemKanallari: Object\.values\(sh\.channels \|\| \{\}\)\.filter\(c => c\.kind === 'trade'\)/);
});
