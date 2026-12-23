'use strict';
// R2544.368 EN ÇOK GİDENİN DÖNÜŞÜ. Sahte borsa: uydurma anahtar, gerçek ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {GERI,yeniCoin,mumEkle,gidis,sirala,karneOzeti,createGeriDonus}=require('../geri-donus'),sp=require('../spartacus');
const kok=path.join(__dirname,'..'),oku=f=>fs.readFileSync(path.join(kok,f),'utf8').replace(/\r\n/g,'\n'),T0=Date.parse('2026-12-23T00:00:20Z');
const mum=n=>Array.from({length:n},()=>({open:100,high:100.3,low:99.7,close:100,volume:1000,quoteVolume:1e5,takerBuyQuote:5e4,trades:50}));
// Borsa: emirler defterde bekler; fiyat() emrin fiyatından geçince dolar. Miktar, pozisyon ve durumlar gerçek borsadaki alanlarla döner.
function borsa(ayar={}){
  const b={emir:new Map(),cagri:[],stoplar:[],stopIptal:0,poz:{},px:100,sayac:null,no:1,ayar,tamponlu:[]};
  const satir=o=>({symbol:o.symbol,clientOrderId:o.clientOrderId,orderId:o.orderId,side:o.side,status:o.status,executedQty:String(o.ex),avgPrice:o.ex>0?String(o.price):'0',price:String(o.price),updateTime:T0});
  b.dol=(o,q)=>{q=q??o.qty-o.ex;const poz=b.poz[o.symbol]||0;if(o.ro&&(!poz||(o.side==='SELL')!==(poz>0))){o.status='EXPIRED';return}o.ex=Number((o.ex+q).toFixed(6));o.status=o.ex>=o.qty-1e-9?'FILLED':'PARTIALLY_FILLED';b.poz[o.symbol]=Number(((b.poz[o.symbol]||0)+(o.side==='BUY'?1:-1)*q).toFixed(6))};
  b.acik=()=>[...b.emir.values()].filter(o=>['NEW','PARTIALLY_FILLED'].includes(o.status));
  b.fiyat=p=>{b.px=p;for(const o of b.acik())if(o.side==='BUY'?p<=o.price:p>=o.price)b.dol(o)};
  const hata=(code,m='hata')=>Object.assign(new Error(m),{requestSent:true,body:{code}});
  b.transport={
    async _fetchJson(method,ep,{params:P={},validateSizing}={}){
      b.cagri.push({method,ep,P:{...P}});if(validateSizing&&!validateSizing().ok)throw Object.assign(new Error('SIZING_CHANGED_DURING_PREPARATION'),{requestSent:false});
      await new Promise(r=>setImmediate(r));if(b.ayar.once?.(method,ep,P,b)==='AG_YOK')throw new Error('ağ yok');
      if(ep==='/fapi/v1/exchangeInfo')return{symbols:['AUSDT','BUSDT','CUSDT','HUSDT'].map(s=>({symbol:s,contractType:s==='HUSDT'?'TRADIFI_PERPETUAL':'PERPETUAL',underlyingType:'COIN',status:'TRADING',filters:[{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}))};
      if(ep==='/fapi/v1/positionSide/dual')return{dualSidePosition:b.ayar.hedge===true};
      if(ep==='/fapi/v1/leverage')return{symbol:P.symbol,leverage:Number(P.leverage)};
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:P.symbol,brackets:[{bracket:1,initialLeverage:b.ayar.tavan??50,notionalCap:1e6,notionalFloor:0,maintMarginRatio:.01,cum:0}]}];
      if(ep==='/fapi/v1/countdownCancelAll'){if(b.ayar.sayacYok)throw hata(-1000);b.sayac=Number(P.countdownTime);return{symbol:P.symbol,countdownTime:P.countdownTime}}
      if(ep==='/fapi/v3/positionRisk')return Object.entries(b.poz).filter(([s,a])=>a&&(!P.symbol||s===P.symbol)).map(([s,a])=>({symbol:s,positionSide:'BOTH',positionAmt:String(a),entryPrice:'100',markPrice:String(b.px)}));
      if(ep==='/fapi/v1/order'&&method==='POST'){
        if(P.timeInForce==='GTX'){if(b.ayar.red)throw hata(b.ayar.red);if(String(P.reduceOnly)==='true'){const z=b.poz[P.symbol]||0;if(!z||(P.side==='SELL')!==(z>0))throw hata(-2022)}if(P.side==='BUY'?Number(P.price)>=b.px+.005:Number(P.price)<=b.px-.005)throw hata(-5022);const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:Number(P.price),qty:Number(P.quantity),ex:0,status:'NEW',ro:String(P.reduceOnly)==='true'};b.emir.set(o.clientOrderId,o);return satir(o)}
        if(P.timeInForce==='IOC'&&b.ayar.iocDolmaz>0){b.ayar.iocDolmaz--;const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:Number(P.price),qty:Number(P.quantity),ex:0,status:'EXPIRED'};b.emir.set(o.clientOrderId,o);return satir(o)}
        let q=Number(P.quantity);if(String(P.reduceOnly)==='true'){const poz=b.poz[P.symbol]||0;if(!poz||(P.side==='SELL')!==(poz>0))throw hata(-2022);q=Math.min(q,Math.abs(poz))}
        const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:b.px,qty:q,ex:0,status:'NEW',ro:String(P.reduceOnly)==='true'};b.emir.set(o.clientOrderId,o);b.dol(o);return satir(o)}
      if(ep==='/fapi/v1/order'){const o=b.emir.get(P.origClientOrderId);if(!o)throw hata(method==='GET'?-2013:-2011);if(method==='GET')return satir(o);if(!['NEW','PARTIALLY_FILLED'].includes(o.status))throw hata(-2011);o.status='CANCELED';return satir(o)}
      if(ep==='/fapi/v1/userTrades')return[...b.emir.values()].filter(o=>o.symbol===P.symbol&&o.ex>0).map(o=>({id:o.orderId,orderId:o.orderId,symbol:o.symbol,side:o.side,positionSide:'BOTH',price:String(o.price),qty:String(o.ex),quoteQty:String(o.ex*o.price),realizedPnl:String(o.ro?o.ex*(o.price-[...b.emir.values()].find(g=>!g.ro&&g.ex>0).price)*(o.side==='SELL'?1:-1):0),commission:String(o.ex*o.price*2e-4),commissionAsset:'USDT',time:b.saat()-(o.orderId<5000?1:0),maker:true}));
      if(ep==='/fapi/v1/algoOrder'&&method==='GET'){const s=b.stoplar.find(x=>x.clientAlgoId===P.clientAlgoId);if(!s)throw hata(-2013);return{symbol:s.symbol,clientAlgoId:s.clientAlgoId,algoId:71,algoStatus:'NEW',side:s.side,positionSide:'BOTH',orderType:'STOP_MARKET',quantity:String(s.quantity),triggerPrice:String(s.triggerPrice),reduceOnly:true}}
      return ep==='/fapi/v1/allAlgoOrders'?[]:{};
    },
    async cancelAlgoOrder(){b.stopIptal++;return{ok:true}},
    async placeRunnerStop(s){b.stoplar.push({...s});return{ok:true,algoId:70+b.stoplar.length}}
  };
  return b;
}
const sahne=(cfg={},ayar={},eski=null)=>{
  const root=eski?.root??fs.mkdtempSync(path.join(os.tmpdir(),'r368-')),b=eski?.b??borsa(ayar);let t=eski?eski.saat():T0,silah=true,secim=null,turev=null,ince=false,kip=false,turevSoran=null;b.saat=()=>t;
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60).map((x,i)=>({...x,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>kip,armed:()=>silah,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),transport:b.transport,warmSymbol:()=>{},agYuku:()=>.2,
    bekle:ms=>new Promise(r=>setImmediate(()=>{t+=ms;r()})),liveTop3Of:()=>({source:'X',ageMs:10,top3:['AUSDT','BUSDT','CUSDT'].map((s,i)=>({symbol:s,rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),sizma:{hedefler:[]},geriDonus:{surum:GERI.surum,hazir:true,coin:3,secim}}),fetchUniverse:async()=>[],fetchFrames:async()=>f,fetchBook:async()=>null,derivativesOf:async()=>(turevSoran?.(),turev)?{available:true,asOf:t,...turev(t)}:null,
    kirilim:ayar.kirilim||null,streamSnapshotOf:s=>{const w={buyRatio:.5,buyPct:50,trades:60,moveBps:0,priceMoveBps:0,signedQuote:0},p=s==='CUSDT'?b.px:100;return{symbol:s,available:true,bid:p-.005,ask:p+.005,bidQty:ince?.01:500,askQty:ince?.01:500,ageMs:20,bookAgeMs:20,asOf:t-20,bookAsOf:t-20,cvdAsOf:t-20,cvdAgeMs:20,ofi:0,cvdTrades120s:200,_recentTrades30s:[],orderFlow:{windows:{'30s':w,'5s':w,'120s':w,'10s':w}}}}});
  if(!eski)S.setConfig({live:true,test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,marginQuote:50,leverage:10,maxPositions:1,maxSpreadBps:12,zirveOdak:true,yazgi:false,geriDonus:true,...cfg});
  const bosalt=async()=>{for(let i=0;i<90;i++)await new Promise(r=>setImmediate(r))};
  const z={root,S,b,saat:()=>t,ilerle:ms=>{t+=ms},silah:x=>{silah=x},kip:x=>{kip=x},turevDinle:f=>{turevSoran=f;turev??=()=>({})},ince:x=>{ince=x},turev:x=>{turev=x},bosalt,sec:(yon='SHORT',o={})=>{secim=yon?{sym:'CUSDT',g:6.4,gitti:yon==='SHORT'?'LONG':'SHORT',yon,px:100,dk:21,at:t,mumAt:Math.floor(t/18e4)*18e4,...o}:null},
    tur:async()=>{await S.top3ArenaTick();await bosalt()},tik:async()=>{await S._test.superTik();await bosalt()},q:()=>S.status().geriDonus,lot:()=>S._test.acikLot('CUSDT'),
    piyasa:()=>b.cagri.filter(c=>c.ep==='/fapi/v1/order'&&c.method==='POST'&&c.P.timeInForce==='IOC'),fiyatla:p=>{b.px=p;S.onPrice('CUSDT',p-.005,p+.005,t,{source:'WS_BOOK',symbol:'CUSDT',exchangeAt:t-5,receivedAt:t,updateId:t})}};
  return z;
};
// Donmuş sınavın hesabı (kanal/bugun.js) olduğu gibi: kapanışlardan son işaret ve gidiş.
const sinavHesabi=c=>{let au=0,ad=0,rs=null,pr=null,s=null,g=null;for(let i=1;i<c.length;i++){const d=c[i]-c[i-1],u=Math.max(d,0),w=Math.max(-d,0);if(i<=14){au+=u/14;ad+=w/14;if(i<14)continue}else{au=(au*13+u)/14;ad=(ad*13+w)/14}
  pr=rs;rs=au+ad>0?100*au/(au+ad):50;if(pr===null||!(pr>0))continue;const rd=(rs/pr-1)*100,pd=(c[i]/c[i-1]-1)*100;if(pd!==0&&Math.abs(rd)>=20)s={y:rd>0?1:-1,p:c[i-1],t:i};if(s&&i>s.t)g=s.y*(c[i]/s.p-1)*100;else g=null}return g};
const zar=t=>()=>{t=(t*1103515245+12345)%2147483648;return t/2147483648};
test('R368-1: hesap donmuş sınavın hesabıyla birebir aynı (200 rastgele yol)',()=>{
  let dolu=0;for(let k=1;k<=200;k++){const r=zar(k*7919),c=[100];for(let i=0;i<20+k%35;i++)c.push(c.at(-1)*(1+(r()-.5)*.02*(r()>.9?4:1)));const d=yeniCoin();c.forEach((p,i)=>mumEkle(d,i,p));const a=sinavHesabi(c),b=gidis(d);if(a===null)assert.equal(b,null);else{dolu++;assert.ok(Math.abs(a-b)<1e-9,k+': '+a+' '+b)}}assert.ok(dolu>100,String(dolu));
});
test('R368-2: en çok giden birinci olur, yön terstir; ters gidenler, eski işaret ve geride kalan coin sıraya girmez',()=>{
  const c=(yon,p0,p,b=5,son=10)=>({son,p,isaret:{yon,p0,b}}),M=new Map([['A',c(1,100,104)],['B',c(-1,100,93)],['C',c(1,100,98)],['D',c(1,100,150,-60)],['E',c(1,100,150,5,9)],['F',{son:10,p:9,isaret:null}],['G',c(1,100,130,10)]]),L=sirala(M,10);
  assert.deepEqual(L.map(x=>[x.sym,x.gitti,x.yon,x.g]),[['B','SHORT','LONG',7],['A','LONG','SHORT',4]]);assert.equal(L[0].dk,15);
});
const akis=(o={})=>{let t=T0;const iste=[],P={AUSDT:100,BUSDT:100,CUSDT:100,DUSDT:100,EUSDT:100,HUSDT:100},g=createGeriDonus({clock:()=>t,bekle:async()=>{},fetchImpl:async u=>{iste.push(u);if(o.kod)return{ok:false,status:o.kod};if(u.includes('exchangeInfo'))return{ok:true,json:async()=>({symbols:Object.keys(P).map(s=>({symbol:s,status:'TRADING',quoteAsset:'USDT',contractType:s==='HUSDT'?'TRADIFI_PERPETUAL':'PERPETUAL'}))})};
    const s=/symbol=(\w+)/.exec(u)[1],b=Math.floor(t/GERI.mumMs);return{ok:true,json:async()=>Array.from({length:GERI.tohumMum},(_,i)=>{const k=b-GERI.tohumMum+1+i;return[k*GERI.mumMs,'0','0','0',String(100*(1+((k%2+2)%2?.0005:-.0005)*(s.charCodeAt(0)%3+1)))]})}}});
  const rows=()=>new Map(Object.entries(P).map(([s,p])=>[s,{symbol:s,lastPrice:p,quoteVolume:9e6,updatedAt:t}])),z={g,iste,P,saat:()=>t,git:ms=>{t+=ms},isle:async()=>{const r=g.isle(t,rows());for(let i=0;i<60;i++)await new Promise(x=>setImmediate(x));return r}};return z;};
test('R368-3: açılışta coin başına tek istek; hisse sözleşmesi alınmaz; mum kapanınca aynı pakette seçim çıkar, 60 sn sonra düşer',async()=>{
  const z=akis();await z.isle();assert.equal(z.iste.filter(u=>u.includes('klines')).length,5);assert.ok(!z.iste.some(u=>u.includes('HUSDT')));assert.equal(z.g.durum().hazir,false);const n=z.iste.length;
  z.P.CUSDT=106;z.git(16e4+500);await z.isle();assert.equal(z.g.durum().hazir,true,JSON.stringify(z.g.durum()));z.P.CUSDT=109;z.P.HUSDT=300;z.git(18e4);await z.isle();const s=z.g.secimAl();assert.equal(s?.sym,'CUSDT',JSON.stringify(z.g.durum()));assert.equal(s.yon,'SHORT');assert.equal(s.gitti,'LONG');assert.ok(s.g>8&&s.g<10);assert.equal(z.iste.length,n,'canlı akış sürerken yeni istek yok');
  z.git(GERI.secimTazeMs+1000);await z.isle();assert.equal(z.g.secimAl(),null);assert.equal(z.g.durum().secim,null);
});
test('R368-4: akış bir mumu kaçırırsa eski fiyatla seçim yapılmaz, mumlar yeniden alınır; borsa "çok istek" derse 5 dakika susulur',async()=>{
  const z=akis();await z.isle();z.P.CUSDT=106;z.git(16e4+500);await z.isle();const n=z.iste.length;z.git(36e4);await z.isle();assert.equal(z.g.secimAl(),null);assert.ok(z.iste.length>n);
  const y=akis({kod:429});await y.isle();const k=y.iste.length;y.git(18e4);await y.isle();assert.equal(y.iste.length,k);assert.equal(y.g.secimAl(),null);
});
test('R368-5: karne önce yazar, 15 dakikada ya da stopta ölçer; ortanca ve en iyi coin hariç yan yana; dosyaya gider gelir',async()=>{
  const z=akis();await z.isle();z.P.CUSDT=106;z.git(16e4+500);await z.isle();z.P.CUSDT=109;z.git(18e4);await z.isle();assert.equal(z.g.durum().karne.n,0);z.P.CUSDT=111.2;z.git(2000);await z.isle();let k=z.g.durum();assert.equal(k.karne.n,1);assert.equal(k.karne.stop,1);assert.ok(Math.abs(k.son[0].net-(-(111.2/109-1)*100-.1))<2e-3);
  const y=createGeriDonus({clock:()=>z.saat()});assert.equal(y.iceri(JSON.parse(JSON.stringify(z.g.disari()))),true);assert.equal(y.durum().karne.n,1);assert.equal(y.iceri({karne:'x'}),false);
  const o=karneOzeti([{sym:'A',net:5},{sym:'B',net:-1},{sym:'B',net:-.5},{sym:'C',net:null}]);assert.deepEqual([o.n,o.ortancaPct,o.enIyiCoin,o.enIyiCoinHaricPct],[3,-.5,'A',-.75]);
});
for(const side of ['LONG','SHORT'])test('R368-6: '+side+': 50 $ × 10x tersine girer, stop hemen %1,8 uzağa konur, 15 dakikada kapanır',async()=>{
  const z=sahne(),L=side==='LONG';z.sec(side);await z.tur();const l=z.lot();assert.ok(l,JSON.stringify([z.q(),z.S.status().lastError]));const e=z.piyasa();assert.equal(e.length,1);assert.equal(e[0].P.side,L?'BUY':'SELL');assert.ok(Math.abs(Number(e[0].P.quantity)*100-500)<.2);assert.ok(L?Number(e[0].P.price)<=100.1:Number(e[0].P.price)>=99.9);
  assert.equal(l.side,side);assert.equal(l.leverage,10);assert.equal(l.marginQuote,50);assert.equal(l.top3Agent,'GERI_DONUS');assert.equal(z.b.stoplar.length,1);assert.ok(Math.abs(Math.abs(z.b.stoplar[0].triggerPrice/l.entryPrice-1)-.018)<2e-4);assert.equal(z.S._test.commanderPending.size,0);
  z.ilerle(GERI.tutMs-30e3);z.fiyatla(L?103:97);await z.tik();assert.ok(z.lot(),'kâr da olsa süre dolmadan kapanmaz: ölçülen kural bu');z.ilerle(31e3);z.fiyatla(L?103:97);await z.tik();assert.equal(z.lot(),null);assert.equal(z.b.poz.CUSDT,0);
  const r=z.S.status(),s=r.geriDonus.sonuc;assert.equal(s.n,1);assert.ok(s.netUsd>10,JSON.stringify(s));const x=sp.spartacusExitAttribution({why:'GERI_DONUS_SURE',netUsd:5,fillsVerified:true});assert.deepEqual([x.authority,x.category],['SYSTEM','BOT_TP']);
});
test('R368-6b: 15 dakika dolmadan hiçbir başka kural karışmaz: ordu, bekçi, erken iptal, kısmi satış ve stop taşıma kapalıdır',async()=>{
  for(const side of ['LONG','SHORT']){const z=sahne(),L=side==='LONG',d=L?1:-1;z.sec(side);await z.tur();assert.ok(z.lot());const q=z.lot().qty,st=z.lot().stopPx;
    for(const g of [.3,.9,1.6,2.8,4,3,1.2,.2,-.6,-1.1,-1.5,-.9,.5,2,-.4]){z.ilerle(50e3);const p=100*(1+d*g/100);z.fiyatla(p);await z.S.manageTick();await z.bosalt();z.fiyatla(p);await z.S.top3ArenaTick();await z.bosalt();z.S._test.cemberNobet?.();await z.tik();
      const l=z.lot();assert.ok(l,side+' %'+g+' iken kapandı: '+JSON.stringify(z.S.status().closed?.at?.(-1)?.why??z.S.status().lastError));assert.equal(l.qty,q,side+' %'+g+' iken miktar değişti');assert.equal(l.stopPx,st,side+' %'+g+' iken stop oynadı');assert.equal(l.partialDone===true,false)}
    assert.equal(z.b.stoplar.length,1);z.ilerle(GERI.tutMs);z.fiyatla(100*(1+d*.01));await z.tik();assert.equal(z.lot(),null)}
});
for(const karar of ['EXIT_NOW','PARTIAL_TP','LOCK_FEE_BE','TIGHTEN'])test('R368-6c: ordu "'+karar+'" dese bile bu işleme dokunamaz',async()=>{
  const H=require('../hilal-saldiri'),eski=H.evaluateHilalPosition;let sorulan=0;H.evaluateHilalPosition=()=>{sorulan++;return{action:karar,wantStopPx:99.5,reason:'DENEME'}};
  try{const z=sahne();z.sec('SHORT');await z.tur();const l0=z.lot(),q=l0.qty,st=l0.stopPx;for(let i=0;i<4;i++){z.ilerle(40e3);z.fiyatla(98);await z.S.manageTick();await z.bosalt();await z.S.manageTick();await z.bosalt()}
    const l=z.lot();assert.ok(l,'ordu kapattı');assert.equal(l.qty,q);assert.equal(l.stopPx,st);assert.equal(sorulan,0,'ordu hiç sorulmadı')}finally{H.evaluateHilalPosition=eski}
});
test('R368-7: aynı seçim iki kez açılmaz; açık işlem varken yeni seçim beklenir, yer açılınca girer; eski seçim düşer',async()=>{
  const z=sahne();z.sec('SHORT');await z.tur();assert.ok(z.lot());z.ilerle(GERI.tutMs+1000);z.fiyatla(99);await z.tik();assert.equal(z.lot(),null);await z.tur();assert.equal(z.piyasa().length,1,'eski seçim yeniden açılmadı');
  z.sec('LONG');await z.tur();assert.equal(z.lot()?.side,'LONG');z.ilerle(18e4);z.sec('SHORT');await z.tur();assert.equal(z.q().sonDeneme.neden,'LOT_DOLU');assert.equal(z.piyasa().length,2);z.ilerle(GERI.secimTazeMs+1);z.b.poz.CUSDT=0;
});
test('R368-8: emir dolmazsa 5 sn sonra taze fiyatla yeniden denenir; kayıt boşalır, pozisyon kalmaz',async()=>{
  const z=sahne({},{iocDolmaz:1});z.sec('SHORT');await z.tur();assert.equal(z.lot(),null);assert.equal(z.q().sonDeneme.neden,'SPARTACUS_LIMIT_UNFILLED');assert.equal(z.S._test.commanderPending.size,0);z.ilerle(2000);await z.tur();assert.equal(z.piyasa().length,1);z.ilerle(4000);await z.tur();assert.ok(z.lot());assert.equal(z.piyasa().length,2);
});
test('R368-8b: en üst fiyatta o an çok az emir varsa mum yanmaz, 5 sn sonra yeniden denenir',async()=>{
  const z=sahne();z.ince(true);z.sec('LONG');await z.tur();assert.equal(z.q().sonDeneme.neden,'SPARTACUS_THIN_BOOK');assert.equal(z.lot(),null);z.ince(false);z.ilerle(6000);await z.tur();assert.equal(z.lot()?.side,'LONG');
});
test('R368-9: düğme, yön, silah ya da kip kapalıysa emir gitmez; Zirve odağı bu kuralı engellemez',async()=>{
  for(const [c,neden] of [[{geriDonus:false},null],[{shortEnabled:false},'YON_KAPALI'],[{live:false},'KIP_KAPALI']]){const z=sahne(c);z.sec('SHORT');await z.tur();assert.equal(z.piyasa().length,0);assert.equal(z.lot(),null);if(neden)assert.equal(z.q().sonDeneme?.neden,neden)}
  const z=sahne();z.silah(false);z.sec('SHORT');await z.tur();assert.equal(z.piyasa().length,0);assert.equal(z.q().engel,'KIP_KAPALI');z.silah(true);await z.tur();assert.ok(z.lot());assert.equal(z.S.status().config.zirveOdak,true);
});
test('R368-10: bekleyen Zirve çifti önce çekilir, sonra girilir; açık işlem varken yeni çift dizilmez',async()=>{
  const z=sahne();await z.S.top3ArenaTick();for(let i=0;i<72;i++){z.ilerle(1000);const p=100*(1+(i%2?1:-1)*.0004);z.b.fiyat(p);z.S.islemGeldi('CUSDT',p,z.saat(),i%2?1:-1,1000)}z.b.fiyat(100);await z.tik();assert.equal(z.b.acik().length,2,JSON.stringify(z.S.status().superpozisyon));
  z.sec('SHORT');await z.tur();assert.ok(z.lot(),JSON.stringify(z.q()));assert.equal(z.b.acik().length,0);assert.equal(z.lot().top3Agent,'GERI_DONUS');await z.tik();await z.tik();assert.equal(z.b.acik().length,0);assert.equal(z.S._test.commanderPending.size,0);
});
test('R368-11: cevap kaybolursa ikinci emir gitmez; kurtarma işlemi stopuyla kurar; yeniden açılışta süre kaldığı yerden işler',async()=>{
  let kay=true;const z=sahne({},{once:(m,ep,P,b)=>{if(kay&&m==='POST'&&ep==='/fapi/v1/order'&&P.timeInForce==='IOC'){kay=false;b.yutulan=P}return null}});const as=z.b.transport._fetchJson;z.b.transport._fetchJson=async function(m,ep,o){const r=await as.call(this,m,ep,o);if(z.b.yutulan&&m==='POST'&&ep==='/fapi/v1/order'){z.b.yutulan=null;throw new Error('ağ koptu')}return r};
  z.sec('SHORT');await z.tur();for(let i=0;i<4&&!z.lot();i++){z.ilerle(3000);await z.S.manageTick();await z.bosalt()}assert.ok(z.lot(),JSON.stringify([z.q(),z.S.status().lastError]));assert.equal(z.piyasa().length,1);assert.equal(z.b.stoplar.length,1);
  const y=sahne({},{},z);assert.equal(y.lot()?.superpoz?.geriDonus?.gitti,'LONG');y.ilerle(GERI.tutMs+1000);y.fiyatla(99.5);await y.tik();assert.equal(y.lot(),null);assert.equal(y.b.poz.CUSDT,0);
});
test('R368-12: ağır fonlama ödemesi 2 dakikadan yakınsa girilmez; ödeyen açık işlem ödemeden önce kapanır, alan taraf tutulur',async()=>{
  const fon=(dk,oran)=>{const at=T0+dk*6e4;return t=>({funding:{available:true,ratePct:oran,rate:oran/100,nextFundingAt:at,nextFundingTime:at,minutesToFunding:(at-t)/6e4}})};
  const z=sahne();z.turev(fon(1,-2));z.sec('SHORT');await z.tur();const d=sp.evaluateSettlementAndRolloverRegime?.({now:T0,side:'SHORT',deriv:fon(1,-2)(T0),slPct:.018});assert.equal(d?.paysFunding,true,JSON.stringify(d));assert.equal(z.q().sonDeneme.neden,'FONLAMA_ODEMESI_YAKIN',JSON.stringify(z.q()));assert.equal(z.lot(),null);
  const y=sahne();y.turev(fon(8,-2));y.sec('SHORT');await y.tur();assert.ok(y.lot(),JSON.stringify(y.q()));y.ilerle(5*6e4);y.fiyatla(100);await y.tik();assert.ok(y.lot());y.ilerle(65e3+16e3);y.fiyatla(100);await y.tik();y.fiyatla(100);await y.tik();assert.equal(y.lot(),null);
  const x=sahne();x.turev(fon(8,-2));x.sec('LONG');await x.tur();assert.ok(x.lot());x.ilerle(7*6e4);x.fiyatla(100);await x.tik();x.fiyatla(100);await x.tik();assert.ok(x.lot());
});
test('R368-13: dosya listeleri, izinler, kayıt yolu ve Office; kural dosyası emir vermez',()=>{
  for(const f of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(f).includes("'geri-donus.js'"),f);const s=oku('server.js');assert.equal(s.split("'geriDonus','yazgi'").length-1,2);assert.ok(s.includes("'geri-donus-karne.json'"));assert.ok(oku('office-dashboard/office-server.js').includes("'geriDonus'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnGeri"',"wire('spBtnGeri'",'id="spGeri"','GERI_DONUS_SURE:'])assert.ok(h.includes(x),x);assert.doesNotMatch(oku('geri-donus.js'),/\/fapi\/v1\/(order|leverage)|apiKey|signed/);
});
// ---- R2544.369 KIRILIM KONTROLÜ, robot tarafı (aynı sahte borsa) ----
const kr=(z,yon='LONG',o={})=>({sym:'CUSDT',yon,karar:'BIRAKTI',delindi:yon==='LONG'?'TEPE':'DIP',seviye:99.9,px:100,para:42000,beklenen:12.5,olan:18.2,at:z.saat()-50,gelis:z.saat(),...o});
const ver=async(z,s)=>{const r=z.S._test.kirilimGeldi(s);await z.bosalt();return r},kq=z=>z.S.status().kirilim;
for(const side of ['LONG','SHORT'])test('R369-1: '+side+': karar gelir gelmez 50 $ × 10x girer, stop %0,6; 5. dakikada kârda değilse kapanır',async()=>{
  const z=sahne({geriDonus:false}),L=side==='LONG';await ver(z,kr(z,side));const l=z.lot();assert.ok(l,JSON.stringify([kq(z),z.S.status().lastError]));assert.equal(z.piyasa().length,1);assert.equal(z.piyasa()[0].P.side,L?'BUY':'SELL');assert.ok(Math.abs(Number(z.piyasa()[0].P.quantity)*100-500)<.2);
  assert.equal(l.side,side);assert.equal(l.leverage,10);assert.equal(l.marginQuote,50);assert.equal(l.top3Agent,'KIRILIM');assert.equal(l.superpoz.kirilim.karar,'BIRAKTI');assert.equal(z.b.stoplar.length,1);assert.ok(Math.abs(Math.abs(z.b.stoplar[0].triggerPrice/l.entryPrice-1)-.006)<2e-4);assert.match(l.entryReasonTr||l.entryReason||JSON.stringify(l),/Kırılım kontrolü/);
  z.ilerle(280e3);z.fiyatla(100);await z.tik();assert.ok(z.lot(),'süre dolmadan kapanmaz');z.ilerle(21e3);z.fiyatla(100);await z.tik();assert.equal(z.lot(),null);assert.equal(z.b.poz.CUSDT,0);assert.equal(kq(z).sonuc.n,1);assert.equal(neden(z),'KIRILIM_SURE');
  const x=sp.spartacusExitAttribution({why:'KIRILIM_SURE',netUsd:5,fillsVerified:true});assert.deepEqual([x.authority,x.category],['SYSTEM','BOT_TP']);
});
test('R369-2: açık işlem varken girilmez ve sonradan denenmez; 3 saniyeden eski karar düşer',async()=>{
  const z=sahne({geriDonus:false});await ver(z,kr(z));assert.ok(z.lot());await ver(z,kr(z,'SHORT',{sym:'AUSDT'}));assert.equal(kq(z).sonDeneme.neden,'LOT_DOLU');assert.equal(z.piyasa().length,1);
  const y=sahne({geriDonus:false});await ver(y,kr(y,'LONG',{gelis:y.saat()-3500}));assert.equal(y.lot(),null);assert.equal(kq(y).sonDeneme.neden,'SINYAL_ESKIDI');assert.equal(y.piyasa().length,0);
});
test('R369-3: düğme, yön, silah ya da kip kapalıysa emir gitmez; Zirve odağı ve öbür kuralın düğmesi engellemez',async()=>{
  for(const c of [{kirilimKontrolu:false},{longEnabled:false},{live:false}]){const z=sahne(c);await ver(z,kr(z));assert.equal(z.piyasa().length,0,JSON.stringify(c));assert.equal(z.lot(),null)}
  const s=sahne();s.silah(false);await ver(s,kr(s));assert.equal(s.piyasa().length,0);const z=sahne({geriDonus:false});await ver(z,kr(z));assert.ok(z.lot());assert.equal(z.S.status().config.zirveOdak,true);assert.equal(z.S.status().config.geriDonus,false);
});
for(const karar of ['EXIT_NOW','PARTIAL_TP','LOCK_FEE_BE','TIGHTEN'])test('R369-4: ordu "'+karar+'" dese bile bu işleme dokunamaz',async()=>{
  const H=require('../hilal-saldiri'),eski=H.evaluateHilalPosition;H.evaluateHilalPosition=()=>({action:karar,wantStopPx:100.5,reason:'DENEME'});
  try{const z=sahne({geriDonus:false});await ver(z,kr(z));const q=z.lot().qty,st=z.lot().stopPx;for(let i=0;i<5;i++){z.ilerle(40e3);z.fiyatla(101.5);await z.S.manageTick();await z.bosalt();await z.tik()}const l=z.lot();assert.ok(l);assert.equal(l.qty,q);assert.equal(l.stopPx,st)}finally{H.evaluateHilalPosition=eski}
});
test('R369-5: bekleyen Zirve çifti önce çekilir; emir dolmazsa peşinden koşulmaz',async()=>{
  const z=sahne({geriDonus:false});await z.S.top3ArenaTick();for(let i=0;i<72;i++){z.ilerle(1000);const p=100*(1+(i%2?1:-1)*.0004);z.b.fiyat(p);z.S.islemGeldi('CUSDT',p,z.saat(),i%2?1:-1,1000)}z.b.fiyat(100);await z.tik();assert.equal(z.b.acik().length,2);await ver(z,kr(z));assert.ok(z.lot(),JSON.stringify(kq(z)));assert.equal(z.b.acik().length,0);assert.equal(z.lot().top3Agent,'KIRILIM');
  const y=sahne({geriDonus:false},{iocDolmaz:1});await ver(y,kr(y));assert.equal(y.lot(),null);assert.equal(kq(y).sonDeneme.neden,'SPARTACUS_LIMIT_UNFILLED');y.ilerle(6000);await y.tur();assert.equal(y.piyasa().length,1);assert.equal(y.S._test.commanderPending.size,0);
});
test('R369-6: listeler, izinler, Office; kural dosyası emir vermez',()=>{
  for(const f of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(f).includes("'kirilim-kontrolu.js'"),f);assert.equal(oku('server.js').split("'kirilimKontrolu',").length-1,2);assert.ok(oku('office-dashboard/office-server.js').includes("'kirilimKontrolu'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnKirilim"',"wire('spBtnKirilim'",'id="spKirilim"','KIRILIM_SURE:'])assert.ok(h.includes(x),x);assert.doesNotMatch(oku('kirilim-kontrolu.js'),/\/fapi\/v1\/(order|leverage)|apiKey|signed/);
});
test('R369-7: sınavı geçmeyen "en çok gidenin dönüşü" kapalı gelir; kırılım kontrolü açık gelir',()=>{const S=sp.createSpartacus({root:fs.mkdtempSync(path.join(os.tmpdir(),'r369-')),autoTimers:false}),c=S.status().config;assert.equal(c.geriDonus,false);assert.equal(c.kirilimKontrolu,true)});
// Sahte tartı: robotun açık işlemi için kirilim-kontrolu.js'nin cevabını taklit eder.
const tartici=()=>{const o={bozuk:null,sorulan:[],dinle(){},iceri(){},kirli:()=>false,durum:()=>({surum:'R2544.369',coin:1}),bozukMu:(s,at,d)=>{o.sorulan.push([s,at,d]);return{bozuk:o.bozuk,n:1}}};return o};
const neden=z=>{const f=path.join(z.root,'data','spartacus');return JSON.stringify(z.S.status()).match(/KIRILIM_(SURE|MALIYET|EMILDI|KARSI_ITIS)/)?.[0]??fs.readdirSync(f).map(x=>{try{return fs.readFileSync(path.join(f,x),'utf8')}catch{return ''}}).join('').match(/KIRILIM_(SURE|MALIYET|EMILDI|KARSI_ITIS)/)?.[0]};
for(const side of ['LONG','SHORT'])test('R369-8: '+side+': giden işlem tutulur; para ters iterse ya da emilirse her an, kâr maliyete erirse 5. dakikadan sonra, en geç 30 dakikada kapanır',async()=>{
  const L=side==='LONG',f=g=>100*(1+(L?1:-1)*g/100),ac=async()=>{const k=tartici(),z=sahne({geriDonus:false},{kirilim:k});await ver(z,kr(z,side,{delinmeAt:77}));assert.ok(z.lot(),JSON.stringify(kq(z)));z.k=k;return z};
  const e=await ac();e.ilerle(20e3);e.fiyatla(f(-.2));await e.tik();assert.ok(e.lot(),'tartı bozulmadan çıkılmaz');e.k.bozuk='KARSI_ITIS';e.ilerle(1e3);e.fiyatla(f(-.2));await e.tik();assert.equal(e.lot(),null,'para ters itince stop beklenmez');const a=await ac();a.ilerle(200e3);a.ilerle(101e3);a.fiyatla(f(1));await a.tik();assert.ok(a.lot(),'kârda: tutulur');a.ilerle(300e3);a.fiyatla(f(2));await a.tik();assert.ok(a.lot());assert.deepEqual(a.k.sorulan.at(-1),['CUSDT',77,L?'TEPE':'DIP']);a.ilerle(5e3);a.fiyatla(f(.05));await a.tik();assert.equal(a.lot(),null);assert.equal(neden(a),'KIRILIM_MALIYET');assert.equal(a.b.poz.CUSDT,0);
  for(const n of ['EMILDI','KARSI_ITIS']){const z=await ac();z.ilerle(301e3);z.fiyatla(f(3));await z.tik();assert.ok(z.lot());z.k.bozuk=n;z.ilerle(15e3);z.fiyatla(f(3));await z.tik();assert.equal(z.lot(),null);assert.equal(neden(z),'KIRILIM_'+n);assert.ok(kq(z).sonuc.netUsd>10)}
  const s=await ac();for(let i=0;i<29;i++){s.ilerle(60e3);s.fiyatla(f(2));await s.tik();assert.ok(s.lot(),i+'. dakika')}s.ilerle(61e3);s.fiyatla(f(2));await s.tik();assert.equal(s.lot(),null);assert.equal(neden(s),'KIRILIM_SURE');
});
test('R369-9: Yalnız Kırılım açıkken Zirve çifti dizilmez, dizilmişse çekilir; kırılım girer; kapatınca Zirve geri gelir',async()=>{
  const dol=async z=>{await z.S.top3ArenaTick();for(let i=0;i<72;i++){z.ilerle(1000);const p=100*(1+(i%2?1:-1)*.0004);z.b.fiyat(p);z.S.islemGeldi('CUSDT',p,z.saat(),i%2?1:-1,1000)}z.b.fiyat(100);await z.tik()};
  const z=sahne({geriDonus:false,yalnizKirilim:true});await dol(z);assert.equal(z.b.acik().length,0);assert.equal(z.S.status().superpozisyon.engel,'YALNIZ_KIRILIM');await ver(z,kr(z));assert.equal(z.lot()?.top3Agent,'KIRILIM');
  const y=sahne({geriDonus:false});await dol(y);assert.equal(y.b.acik().length,2);y.S.setConfig({yalnizKirilim:true});for(let i=0;i<3;i++){y.ilerle(1000);await y.tik()}assert.equal(y.b.acik().length,0,'bekleyen çift çekildi');y.S.setConfig({yalnizKirilim:false});y.ilerle(1000);await dol(y);assert.equal(y.b.acik().length,2);
});
test('R369-10: aynı anda en çok işlem sayısı kullanıcınındır: 2 ise iki ayrı coin açılır, üçüncü açılmaz; aynı coin iki kez açılmaz',async()=>{
  const z=sahne({geriDonus:false,maxPositions:2});await ver(z,kr(z));await ver(z,kr(z,'SHORT'));assert.equal(kq(z).sonDeneme.neden,'COIN_MESGUL');await ver(z,kr(z,'SHORT',{sym:'AUSDT'}));assert.equal(z.S._test.acikLot('AUSDT')?.side,'SHORT',JSON.stringify(kq(z)));assert.equal(z.S._test.acikLot('CUSDT')?.side,'LONG');await ver(z,kr(z,'LONG',{sym:'BUSDT'}));assert.equal(kq(z).sonDeneme.neden,'LOT_DOLU');assert.equal(z.piyasa().length,2);assert.equal(z.b.stoplar.length,2);
});
test('R369-11: ilk açılışta bir kez yalnız Kırılım yazılır; marj, kaldıraç, lot ve CANLI ayarı değişmez; kullanıcı kapatırsa kapalı kalır',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r369g-'));sp.writeConfig(root,{hilalSaldiri:true,live:false,test:true,marginQuote:50,leverage:10,maxPositions:1,zirveOdak:true,geriDonus:true});const dos=path.join(root,'config'),f=path.join(dos,fs.readdirSync(dos)[0]),j=JSON.parse(fs.readFileSync(f,'utf8'));for(const k of ['kirilim369','yalnizKirilim','kirilimKontrolu'])delete j[k];fs.writeFileSync(f,JSON.stringify(j));
  let c=sp.createSpartacus({root,autoTimers:false}).status().config;assert.equal(c.yalnizKirilim,true);assert.equal(c.kirilimKontrolu,true);assert.equal(c.geriDonus,false);assert.deepEqual([c.marginQuote,c.leverage,c.maxPositions,c.live,c.zirveOdak],[50,10,1,false,true]);
  const S=sp.createSpartacus({root,autoTimers:false});S.setConfig({yalnizKirilim:false});assert.equal(sp.createSpartacus({root,autoTimers:false}).status().config.yalnizKirilim,false);
});
test('R369-12: "para girdi, fiyat gitmedi" ayağı kapalı gelir ve işlem açmaz; kullanıcı açarsa ters yönde girer',async()=>{
  const z=sahne({geriDonus:false});await ver(z,kr(z,'SHORT',{karar:'EMIYOR',delindi:'TEPE'}));assert.equal(z.lot(),null);assert.equal(kq(z).sonDeneme.neden,'TERS_KAPALI');z.S.setConfig({kirilimTers:true});await ver(z,kr(z,'SHORT',{karar:'EMIYOR',delindi:'TEPE'}));assert.equal(z.lot()?.side,'SHORT');
  const h=oku('office-dashboard/public/office.html');for(const x of ['spBtnKirilimTers','spBtnYalnizKirilim'])assert.ok(h.includes('id="'+x+'"')&&h.includes("wire('"+x+"'"),x);for(const f of ['server.js','office-dashboard/office-server.js'])assert.ok(oku(f).includes("'yalnizKirilim','kirilimTers',"),f);
});
test('R369-13: uçtan uca, sahte tartı yok: delinme → 15 sn → giriş → para ters itince stop beklenmeden çıkış',async()=>{
  const K=require('../kirilim-kontrolu');let z=null;const k=K.createKirilim({clock:()=>z?z.saat():T0,WebSocketImpl:null}),dk=Math.floor(T0/6e4)*6e4;
  k.tohumla('CUSDT',Array.from({length:125},(_,i)=>{const y=i%2?1:-1,v=20000;return[dk-(124-i)*6e4,'100','100.2','99.8',String(100*(1+y*1e-3)),'200',0,String(v),10,'0',String(v/2+y*5000),'0']}));
  z=sahne({geriDonus:false},{kirilim:k});const vur=async(p,q,m)=>{z.b.px=p;k.islem('CUSDT',z.saat(),p,q,m);await z.bosalt()};
  await vur(100.25,100,false);z.ilerle(8000);await vur(100.5,100,false);assert.equal(z.lot(),null);z.ilerle(7001);await vur(100.5,1,false);const l=z.lot();assert.equal(l?.side,'LONG',JSON.stringify(kq(z)));assert.equal(l.superpoz.kirilim.karar,'BIRAKTI');
  z.ilerle(100);await vur(100.5,.01,false);for(let i=0;i<8;i++){z.ilerle(2000);await vur(100.5+i*.02,.01,i%2===0);z.fiyatla(z.b.px);await z.tik()}assert.ok(z.lot());
  for(let i=0;i<9&&z.lot();i++){z.ilerle(2000);await vur(100.5-i*.04,40,true);z.fiyatla(z.b.px);await z.tik()}assert.equal(z.lot(),null);assert.equal(neden(z),'KIRILIM_KARSI_ITIS');assert.equal(z.b.poz.CUSDT,0);assert.equal(z.piyasa().length>=1,true);
});
// ---- R2544.370: girişin hazırlığı 15 saniyelik tartı sürerken biter ----
const sayi=(z,ep,m)=>z.b.cagri.filter(c=>c.ep===ep&&(!m||c.method===m)).length,del=async(z,sym='CUSDT')=>{const p=z.S._test.kirilimDelindi(sym);await z.bosalt();return p};
test('R370-1: delinince coin bilgisi, fonlama, kaldıraç tavanı ve kaldıraç önceden sorulur; karar gelince yalnız pozisyon kontrolü ve emir gider',async()=>{
  const z=sahne({geriDonus:false});let sorulan=0;z.turevDinle(()=>sorulan++);assert.equal(await del(z),true);assert.equal(z.piyasa().length,0,'hazırlık emir göndermez');assert.equal(z.b.stoplar.length,0);
  assert.deepEqual([sayi(z,'/fapi/v1/exchangeInfo'),sayi(z,'/fapi/v1/leverageBracket'),sayi(z,'/fapi/v1/leverage','POST'),sorulan],[1,1,1,1]);assert.equal(z.b.cagri.find(c=>c.ep==='/fapi/v1/leverage').P.leverage,'10');
  z.ilerle(15e3);const once=z.b.cagri.length;await ver(z,kr(z));assert.ok(z.lot(),JSON.stringify(kq(z)));const sira=z.b.cagri.slice(once),e=sira.findIndex(c=>c.ep==='/fapi/v1/order'&&c.method==='POST');
  assert.deepEqual(sira.slice(0,e).map(c=>c.method+' '+c.ep),['GET /fapi/v3/positionRisk']);assert.equal(sorulan,1);assert.equal(z.lot().leverage,10);assert.equal(typeof kq(z).sonDeneme.emreMs,'number');
});
test('R370-2: hazırlık olmadan da girilir; coinde pozisyon varsa, robot duruyorsa, yer yoksa ya da kural kapalıysa kaldıraca dokunulmaz',async()=>{
  const z=sahne({geriDonus:false});await ver(z,kr(z));assert.ok(z.lot());assert.equal(sayi(z,'/fapi/v1/leverage','POST'),1);await del(z,'AUSDT');assert.equal(sayi(z,'/fapi/v1/leverage','POST'),1,'yer yok');assert.equal(z.piyasa().length,1);
  const p=sahne({geriDonus:false});p.b.poz.CUSDT=3;assert.equal(await del(p),false);assert.equal(sayi(p,'/fapi/v1/leverage','POST'),0,'kullanıcının elle açtığı işlem');
  const s=sahne({geriDonus:false});s.silah(false);assert.equal(await del(s),null);assert.equal(s.b.cagri.length,0);const k=sahne({geriDonus:false,kirilimKontrolu:false});assert.equal(await del(k),null);assert.equal(k.b.cagri.length,0);
});
test('R370-3: TEST kipinde onaylanan kaldıraç CANLI kipte onaylanmış sayılmaz; borsaya yeniden sorulur',async()=>{
  const z=sahne({geriDonus:false});z.kip(true);assert.equal(await del(z),true);assert.equal(sayi(z,'/fapi/v1/leverage','POST'),1);assert.equal(await del(z),true);assert.equal(sayi(z,'/fapi/v1/leverage','POST'),1,'aynı kipte 10 dakika geçerli');
  z.kip(false);z.ilerle(5e3);await ver(z,kr(z));assert.ok(z.lot(),JSON.stringify([kq(z),z.S.status().lastError]));assert.equal(sayi(z,'/fapi/v1/leverage','POST'),2);
});
test('R370-4: hazırlık hata verirse ya da borsa kaldıracı onaylamazsa hiçbir şey bozulmaz; giriş kendisi sorar, onay yoksa girmez',async()=>{
  const z=sahne({geriDonus:false},{once:(m,ep)=>ep==='/fapi/v1/leverage'&&z?.kapali?'AG_YOK':null});z.kapali=true;assert.equal(await del(z),false);z.ilerle(15e3);await ver(z,kr(z));assert.equal(z.lot(),null);assert.equal(kq(z).sonDeneme.neden,'KALDIRAC_ONAYLANMADI');assert.equal(z.piyasa().length,0);
  z.kapali=false;await ver(z,kr(z));assert.ok(z.lot());
});
