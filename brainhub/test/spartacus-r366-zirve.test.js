'use strict';
// R2544.366 ZİRVE EMRİ + ZİRVE ODAĞI. Sahte borsa: uydurma anahtar, gerçek ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {ZIRVE,zirveKarar,zirvePay}=require('../zirve-emri'),sp=require('../spartacus');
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
      if(ep==='/fapi/v1/exchangeInfo')return{symbols:['AUSDT','BUSDT','CUSDT'].map(s=>({symbol:s,filters:[{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'},{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}))};
      if(ep==='/fapi/v1/positionSide/dual')return{dualSidePosition:b.ayar.hedge===true};
      if(ep==='/fapi/v1/leverage')return{symbol:P.symbol,leverage:Number(P.leverage)};
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:P.symbol,brackets:[{bracket:1,initialLeverage:b.ayar.tavan??50,notionalCap:1e6,notionalFloor:0,maintMarginRatio:.01,cum:0}]}];
      if(ep==='/fapi/v1/countdownCancelAll'){if(b.ayar.sayacYok)throw hata(-1000);b.sayac=Number(P.countdownTime);return{symbol:P.symbol,countdownTime:P.countdownTime}}
      if(ep==='/fapi/v3/positionRisk')return Object.entries(b.poz).filter(([s,a])=>a&&(!P.symbol||s===P.symbol)).map(([s,a])=>({symbol:s,positionSide:'BOTH',positionAmt:String(a),entryPrice:'100',markPrice:String(b.px)}));
      if(ep==='/fapi/v1/order'&&method==='POST'){
        if(P.timeInForce==='GTX'){if(b.ayar.red)throw hata(b.ayar.red);if(String(P.reduceOnly)==='true'){const z=b.poz[P.symbol]||0;if(!z||(P.side==='SELL')!==(z>0))throw hata(-2022)}if(P.side==='BUY'?Number(P.price)>=b.px+.005:Number(P.price)<=b.px-.005)throw hata(-5022);const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:Number(P.price),qty:Number(P.quantity),ex:0,status:'NEW',ro:String(P.reduceOnly)==='true'};b.emir.set(o.clientOrderId,o);return satir(o)}
        let q=Number(P.quantity);if(String(P.reduceOnly)==='true'){const poz=b.poz[P.symbol]||0;if(!poz||(P.side==='SELL')!==(poz>0))throw hata(-2022);q=Math.min(q,Math.abs(poz))}
        const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:b.px,qty:q,ex:0,status:'NEW'};b.emir.set(o.clientOrderId,o);b.dol(o);return satir(o)}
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
const sahne0=(cfg={},ayar={},eski=null)=>{
  const root=eski?.root??fs.mkdtempSync(path.join(os.tmpdir(),'r366-')),b=eski?.b??borsa(ayar);let t=eski?eski.saat():T0,silah=true;b.saat=()=>t;
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60).map((x,i)=>({...x,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>false,armed:()=>silah,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),transport:b.transport,warmSymbol:()=>{},agYuku:()=>.2,
    bekle:ms=>new Promise(r=>setImmediate(()=>{t+=ms;r()})),liveTop3Of:()=>({source:'X',ageMs:10,top3:['AUSDT','BUSDT','CUSDT'].map((s,i)=>({symbol:s,rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),sizma:{hedefler:[]}}),fetchUniverse:async()=>[],fetchFrames:async()=>f,fetchBook:async()=>null,derivativesOf:async()=>null,
    streamSnapshotOf:s=>{const w={buyRatio:.5,buyPct:50,trades:60,moveBps:0,priceMoveBps:0,signedQuote:0},p=s==='CUSDT'?b.px:100;return{symbol:s,available:true,bid:p-.005,ask:p+.005,bidQty:500,askQty:500,ageMs:20,bookAgeMs:20,asOf:t-20,bookAsOf:t-20,cvdAsOf:t-20,cvdAgeMs:20,ofi:0,cvdTrades120s:200,_recentTrades30s:[],orderFlow:{windows:{'30s':w,'5s':w,'120s':w,'10s':w}}}}});
  if(!eski)S.setConfig({live:true,test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,marginQuote:50,leverage:10,maxPositions:1,maxSpreadBps:12,...cfg});
  const v=(p,y=1,ms=50)=>{t+=ms;b.fiyat(p);S.islemGeldi('CUSDT',p,t,y,1000)},bosalt=async()=>{for(let i=0;i<60;i++)await new Promise(r=>setImmediate(r))};
  const z={root,S,b,v,saat:()=>t,ilerle:ms=>{t+=ms},silah:x=>{silah=x},bosalt,tik:async()=>{await S._test.superTik();await bosalt()},isit:async()=>{await S.top3ArenaTick();for(let i=0;i<72;i++)v(100*(1+(i%2?1:-1)*.0004),i%2?1:-1,1000);v(100,1,1000)},
    q:()=>S.status().superpozisyon,gtx:()=>b.acik(),lot:()=>S.status().openLots?.[0]??S.status().open?.[0]??null,fiyatla:p=>{b.px=p;S.onPrice('CUSDT',p-.005,p+.005,t,{source:'WS_BOOK',symbol:'CUSDT',exchangeAt:t-5,receivedAt:t,updateId:t})}};
  return z;
};
const sahne=async(cfg={},ayar={},side='LONG')=>{ // zirve odağı açık, bir işlem dolmuş hâlde
  const z=sahne0({zirveOdak:true,...cfg},ayar);z.soz=null;const bek=z.S._test.zirveBekcisi;bek.oku=()=>z.soz?{at:z.saat(),neden:'DENEME',curR:0,bestR:0,net:0,donen:[],suren:[],...z.soz}:null;bek.izle=()=>null;
  z.git=async(p,ms=600)=>{z.ilerle(ms);z.b.fiyat(p);z.S.islemGeldi('CUSDT',p,z.saat(),1,1000);z.fiyatla(p);await z.bosalt();await z.tik()};
  z.lot=()=>z.S._test.acikLot('CUSDT');
  z.satis=()=>z.b.acik().filter(o=>o.clientOrderId.startsWith('SPZ'));z.yarim=()=>Math.floor(z.l.origQty*500+1e-6)/1000;z.kapanan=()=>z.S.status().recentTrades?.at(-1);
  if(side){await z.isit();await z.tik();const o=z.gtx().find(x=>x.side===(side==='LONG'?'BUY':'SELL'));assert.ok(o,JSON.stringify(z.q()));z.e=o.price;z.y=side==='LONG'?1:-1;await z.git(o.price,50);z.l=z.lot();assert.ok(z.l,JSON.stringify([z.q(),z.S.status().lastError]));z.d=z.l.zirve?.dalga;z.p=k=>z.e*(1+z.y*k*z.d)}
  return z;
};
const temiz=(z,m='')=>{assert.equal(z.b.poz.CUSDT||0,0,m+' pozisyon');assert.equal(z.satis().length,0,m+' bekleyen satış');assert.equal(z.lot(),null,m+' lot')};
test('R366-1: karar tablosu; ilk zirve satılmadan emir ileri taşınmaz; söz bayatsa ya da veri yoksa emir yerinde kalır',()=>{
  const t={kat:2,dalga:.002,now:1e6,acilis:9e5,sureSonu:1.02e6},s=(durum,at=1e6)=>({durum,at}),k=(x,y)=>zirveKarar({...t,...x,...y}).is;
  assert.equal(k({curPct:.0038,soz:s('NEFES')}),'BEKLE','ilk zirve kesin satılır');const i={ilk:true,kat:3};assert.equal(k({...i,curPct:.004,soz:s('NEFES')}),'BEKLE');
  const g=zirveKarar({...t,...i,curPct:.0046,soz:s('NEFES')});assert.equal(g.is,'TASI');assert.equal(g.kat,4);assert.equal(zirveKarar({...t,...i,curPct:.0102,soz:s('NEFES')}).kat,6,'hızlı koşuda emir fiyatın önüne konur');
  assert.equal(k({...i,curPct:.0046,soz:s('NEFES',1e6-2001)}),'BEKLE','bayat söz');assert.equal(k({...i,kat:8,curPct:.0159,soz:s('NEFES')}),'BEKLE','en çok 8 dalga');assert.equal(k({...i,curPct:.0046}),'BEKLE');
  assert.equal(k({curPct:.0025,soz:s('TEPE')}),'BEKLE','ilk emre yaklaşmadan küçük kârla kaçılmaz');assert.equal(k({curPct:.0031,soz:s('TEPE')}),'AL');assert.equal(k({...i,curPct:.001,soz:s('TEPE')}),'AL');assert.equal(k({...i,curPct:-.001,soz:s('TEPE')}),'BEKLE');
  assert.equal(k({curPct:-.001,now:1.02e6}),'AL');assert.equal(k({curPct:.001,now:1.02e6,soz:s('NEFES',1.02e6)}),'UZAT');assert.equal(k({curPct:.001,now:1.21e6,soz:s('NEFES',1.21e6)}),'AL','en çok 5 dakika');for(const x of [null,undefined,NaN,'0.003'])assert.equal(zirveKarar({...t,curPct:x,now:9e9}).is,'BEKLE');
});
test('R366-1b: bekçilerin payı sonucuna göre büyür ve küçülür; tek büyük kazanç payı büyütemez',()=>{
  const n=(k,x)=>Array(k).fill(x);assert.equal(zirvePay([]),.5);assert.equal(zirvePay(null),.5);assert.equal(zirvePay(n(9,-1)),.5,'az örnek');assert.equal(zirvePay(n(10,-.1)),.25);assert.equal(zirvePay(n(10,.1)),.75);assert.equal(zirvePay([...n(9,-.1),5]),.5,'tek uç sonuç');assert.equal(zirvePay([...n(20,-1),...n(20,.2)]),.75,'yalnız son 20');assert.equal(zirvePay([...n(10,.1),null,NaN,'9']),.75);
});
for(const side of ['LONG','SHORT'])test('R366-2: '+side+' açılınca satış emri ilk zirvede bekler; yarısı orada ucuz emirle satılır, stop hiç kalkmaz, kalan bir sonraki zirvede satılır',async()=>{
  const z=await sahne({},{},side);assert.equal(z.l.top3Agent,'ZIRVE');assert.equal(z.b.stoplar.length,1);const [o,...x]=z.satis(),q=z.l.origQty,y=z.yarim();assert.ok(o);assert.equal(x.length,0);assert.equal(o.side,side==='LONG'?'SELL':'BUY');assert.equal(o.qty,y);assert.ok(Math.abs(o.price/z.p(2)-1)<2e-4,o.price+' '+z.p(2));
  const c=z.b.cagri.find(c=>c.P.newClientOrderId===o.clientOrderId).P;assert.equal(c.reduceOnly,'true');assert.equal(c.timeInForce,'GTX');await z.git(z.p(1.9));assert.ok(z.lot());assert.equal(z.b.stopIptal,0);assert.equal(z.satis()[0],o,'ilk zirveden önce emir oynamaz');
  await z.git(o.price+z.y*.01);const l=z.lot();assert.ok(l,'kalan yarı açık');assert.equal(o.status,'FILLED');assert.equal(l.qty,Number((q-y).toFixed(3)));assert.equal(l.zirve.ilk,true);await z.git(o.price+z.y*.01);const o2=z.satis()[0];assert.equal(z.satis().length,1);assert.equal(o2.qty,l.qty);assert.ok(Math.abs(o2.price/z.p(3)-1)<2e-4);
  assert.ok(z.y*(l.stopPx-z.e)>0,'kalanın stopu kârda');assert.ok(Math.abs(l.stopPx/z.p(.5)-1)<4e-4,l.stopPx+' '+z.p(.5));await z.git(o2.price+z.y*.01);temiz(z);assert.equal(z.b.cagri.filter(c=>c.P.type==='MARKET').length,0,'piyasa emri yok');const k=z.kapanan();assert.equal(k.why,'ZIRVE_EMRI');assert.equal(k.qty,q);
  assert.ok(k.zirve.tasimaFarkUsd>0,'kalan yarı 3 dalgada satıldı: '+k.zirve.tasimaFarkUsd);assert.equal(z.S.status().zirve.sonuc.n,1);assert.equal(z.S.status().superpozisyon.sonuc.n,0);assert.equal(sp.spartacusExitAttribution({why:'ZIRVE_EMRI',netUsd:1}).category,'BOT_TP');
});
for(const side of ['LONG','SHORT'])test('R366-3: '+side+' bekçiler "sürüyor" derse kalanın emri ileri taşınır, stop 1,5 dalga geriden gelir, asla genişlemez',async()=>{
  const z=await sahne({},{},side);let s=z.l.stopPx;z.soz={durum:'NEFES'};await z.git(z.p(2)+z.y*.01);await z.git(z.p(2));assert.equal(z.lot().zirve.kat,3);
  for(const k of [2.4,3.4,4.4]){await z.git(z.p(k),1700);await z.git(z.p(k),1700);const l=z.lot();assert.ok(l,'taşınan emir erken dolmaz '+k);assert.equal(l.zirve.kat,Math.floor(k)+2);assert.ok(z.y*(l.stopPx-s)>0,'stop ilerler');assert.ok(z.y*(z.p(k)-l.stopPx)>=1.4*z.d*z.e,'stop fiyatın dibine sokulmaz');s=l.stopPx;assert.equal(z.satis().length,1);assert.equal(z.b.poz.CUSDT,z.y*l.qty)}
  assert.equal(z.lot().stopPhase,'IZ_SUREN');await z.git(z.p(4.1),1700);assert.equal(z.lot().stopPx,s,'fiyat dönünce stop geri gitmez');z.soz=null;const son=z.satis()[0];await z.git(son.price+z.y*.01);temiz(z);assert.equal(z.kapanan().why,'ZIRVE_EMRI');assert.equal(z.kapanan().zirve.tasima,3);assert.equal(z.S.status().zirve.tasima.n,1);assert.ok(z.kapanan().zirve.tasimaFarkUsd>0);
});
test('R366-3b: ilk zirveden sonra stop çalışırsa ilk zirvenin kârı kalır; fark dürüstçe eksi yazılır',async()=>{
  const z=await sahne();await z.git(z.p(2)+.01);await z.git(z.p(2),1700);const l=z.lot();assert.ok(l);const st=l.stopPx,q=l.qty;z.b.fiyat(st-.01);z.b.emir.set('STOP1',{symbol:'CUSDT',clientOrderId:'STOP1',orderId:5000,side:'SELL',price:st,qty:q,ex:q,status:'FILLED',ro:true});z.b.poz.CUSDT=0;for(let i=0;i<3&&z.lot();i++){z.ilerle(6000);z.fiyatla(st+.05);await z.S.manageTick();await z.bosalt()}temiz(z);
  const k=z.kapanan();assert.ok(k.netUsd>0,'net '+k.netUsd);assert.ok(k.zirve.tasimaFarkUsd<0);assert.notEqual(k.why,'ZIRVE_EMRI');
});
for(const side of ['LONG','SHORT'])test('R366-3c: '+side+' ilk zirveden hemen sonra fiyat sert dönerse kalan eski uzak stopu beklemez, hemen kapanır',async()=>{
  const z=await sahne({},{},side),o=z.satis()[0],n=z.b.stopIptal;z.b.fiyat(o.price+z.y*.01);z.S.onPrice('CUSDT',z.b.px-.005,z.b.px+.005,z.saat(),{});z.b.px=z.p(.2);await z.git(z.p(.2),2100);await z.git(z.p(.2));temiz(z);assert.equal(z.kapanan().why,'KAR_STOPU');assert.ok(z.kapanan().netUsd>0);assert.equal(z.b.cagri.filter(c=>c.P.type==='MARKET').length,1);
});
test('R366-4: "zirve döndü" sözünde emir en iyi fiyata çekilir; dolarsa ucuz, 1,5 sn dolmazsa piyasadan kapanır',async()=>{
  const a=await sahne();await a.git(a.p(1.6));a.soz={durum:'TEPE'};await a.git(a.p(1.6));const o=a.satis()[0];assert.ok(o&&Math.abs(o.price-(a.b.px+.005))<.011,o?.price+' '+a.b.px);assert.ok(a.lot());await a.git(o.price+.01,300);temiz(a);assert.equal(a.kapanan().why,'ZIRVE_EMRI');assert.equal(a.b.cagri.filter(c=>c.P.type==='MARKET').length,0);
  const b=await sahne();await b.git(b.p(1.6));b.soz={durum:'TEPE'};await b.git(b.p(1.6));b.soz=null;await b.git(b.p(1.5),900);assert.ok(b.lot());await b.git(b.p(1.5),900);temiz(b);assert.equal(b.kapanan().why,'ZIRVE_BEKCISI');assert.equal(b.kapanan().bekci.surum,ZIRVE.surum);
});
test('R366-5: stop çalışınca bekleyen satış emri borsada kalmaz; zararda kapanış satış emrinin silinmesini beklemez',async()=>{
  const z=await sahne();z.b.px=z.l.stopPx-.01;z.b.poz.CUSDT=0;for(let i=0;i<3&&z.lot();i++){z.ilerle(6000);z.fiyatla(z.l.stopPx+.02);await z.S.manageTick();await z.bosalt()}temiz(z);
  const y=await sahne();await y.git(y.p(-1));const n=y.b.cagri.length;
  const lot=y.S._test.acikLot('CUSDT');await y.S.closeLot(lot,'USER_MANUAL');await y.bosalt();temiz(y);assert.ok(y.b.cagri.slice(n).some(c=>c.P.type==='MARKET'));
});
test('R366-6: ilk zirve emri parça parça dolarsa miktar doğru kalır; kalan taşınır ve hepsi kapanır',async()=>{
  const z=await sahne(),q=z.l.origQty,y=z.yarim(),o=z.satis()[0];z.b.dol(o,2);await z.git(z.p(1.5),2100);assert.equal(z.satis()[0],o,'dolmaya devam eden emir bozulmaz');await z.git(o.price+.01);assert.equal(z.lot().qty,Number((q-y).toFixed(3)));await z.git(o.price+.01);assert.equal(z.satis()[0].qty,z.lot().qty);await z.git(z.satis()[0].price+.01);temiz(z);assert.equal(z.kapanan().qty,q);assert.equal(z.kapanan().why,'ZIRVE_EMRI');
});
test('R366-7: borsa kapanışı reddederse (-2022) pozisyon görülmeden işlem kapandı sayılmaz; stop durur',async()=>{
  const z=await sahne();let red=true;z.b.ayar.once=(m,ep,P)=>{if(red&&P.type==='MARKET')throw Object.assign(new Error('RO'),{requestSent:true,body:{code:-2022}})};const lot=z.S._test.acikLot('CUSDT'),r=await z.S.closeLot(lot,'USER_MANUAL');assert.equal(r.ok,false);assert.ok(z.lot());assert.equal(z.b.stopIptal,0);assert.equal(z.S.status().lastError,'ZIRVE_KAPANIS_DOGRULANAMADI');
  red=false;z.ilerle(2000);await z.S.closeLot(lot,'USER_MANUAL');await z.bosalt();temiz(z);
});
test('R366-8: odak açıkken yalnız Zirve işlem açar, bekleyen çift çekilmez; odak kapanınca ordu yine girer',async()=>{
  const son=z=>Math.floor(z.saat()/9e5)*9e5-1,ac=z=>z.S.openLot({cand:{sym:'AUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',px:100,stopPct:.01,targetPct:.02,closedAt:son(z),top3Arena:true},book:{bid:99.99,ask:100.01,bidQty:500,askQty:500},signalClosedAt:son(z)});
  const z=await sahne({makerGiris:false,kovalamaFreni:false},{},null);await z.isit();await z.tik();assert.equal(z.gtx().length,2);const r=await ac(z);assert.equal(r.reason,'SPARTACUS_ZIRVE_ODAGI');assert.equal(z.gtx().length,2);assert.equal(z.q().orduyaYol,0);
  z.S.setConfig({zirveOdak:false});assert.equal((await ac(z)).ok,true);const y=await sahne({superpozisyon:false},{},null);await y.isit();await y.tik();assert.equal(y.gtx().length,2,'odak açıkken Süperpozisyon düğmesi Zirve motorunu durdurmaz');
});
test('R366-9: süreç ölürse satış emri ve stop borsada durur; açılışta aynı emirle sürer, ikinci emir konmaz',async()=>{
  const z=await sahne(),o=z.satis()[0],y=sahne0({},{},z);y.S._test.zirveBekcisi.oku=()=>null;y.lot=()=>y.S._test.acikLot('CUSDT');assert.equal(y.lot()?.sym,'CUSDT');assert.equal(y.lot().zirve.emir.cid,o.clientOrderId);y.ilerle(2500);y.fiyatla(z.p(1));await y.tik();assert.equal(z.satis().length,1);assert.equal(z.satis()[0],o);
  for(let i=0;i<4&&y.lot();i++){const h=(z.satis()[0]?.price??y.b.px)+.01;y.ilerle(700);y.b.fiyat(h);y.S.islemGeldi('CUSDT',h,y.saat(),1,1000);y.fiyatla(h);await y.bosalt();await y.tik()}assert.equal(y.lot(),null);assert.equal(y.b.poz.CUSDT,0);assert.equal(z.satis().length,0);
});
test('R366-10: satış emri silindiği doğrulanmadan aynı coinde yeni çift dizilmez',async()=>{
  const z=await sahne();z.b.ayar.once=(m,ep,P)=>ep==='/fapi/v1/order'&&String(P.origClientOrderId||'').startsWith('SPZ')?'AG_YOK':null;z.b.poz.CUSDT=0;for(let i=0;i<3&&z.lot();i++){z.ilerle(6000);z.fiyatla(z.e);await z.S.manageTick();await z.bosalt()}assert.equal(z.lot(),null);assert.equal(z.S.status().zirve.artik,1);
  z.ilerle(60000);await z.isit();await z.tik();assert.equal(z.gtx().filter(o=>o.clientOrderId.startsWith('SPK')).length,0,z.q().neden);z.b.ayar.once=null;z.ilerle(4000);await z.isit();await z.tik();await z.tik();assert.equal(z.S.status().zirve.artik,0);assert.equal(z.satis().length,0);assert.equal(z.gtx().length,2,z.q().neden);
});
test('R366-11: satış emri sürekli reddedilirse eski kural devreye girer: hedefte piyasadan kapanır',async()=>{
  const z=await sahne({},{once:(m,ep,P)=>{if(m==='POST'&&String(P.newClientOrderId||'').startsWith('SPZ'))throw Object.assign(new Error('red'),{requestSent:true,body:{code:-4061}})}});for(let i=0;i<5;i++)await z.git(z.p(1),700);assert.equal(z.lot().zirve.vazgec,true);assert.equal(z.satis().length,0);await z.git(z.p(2.1));await z.bosalt();temiz(z);assert.equal(z.kapanan().why,'SUPER_HEDEF');
});
test('R366-12: süre dolunca önce ucuz emir denenir, sonra piyasadan kapanır; bekçi "sürüyor" derse süre uzar',async()=>{
  const z=await sahne();z.ilerle(121000);z.soz={durum:'NEFES'};await z.git(z.p(.5));await z.git(z.p(.5),3000);assert.ok(z.lot());assert.equal(z.S.status().zirve.uzatildi,1);z.soz=null;z.ilerle(31000);await z.git(z.p(.5));assert.ok(z.lot());await z.git(z.p(.4),1700);temiz(z);assert.equal(z.kapanan().why,'SUPER_SURE');
});
test('R366-13: ilk açılışta odak bir kez açılır; CANLI, marj ve kaldıraç değişmez; kullanıcı kapatırsa kapalı kalır',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r366g-'));sp.writeConfig(root,{hilalSaldiri:true,live:false,marginQuote:50,leverage:10});const f=fs.readdirSync(path.join(root,'config')).map(x=>path.join(root,'config',x))[0],j=JSON.parse(fs.readFileSync(f,'utf8'));delete j.zirve366;delete j.zirveOdak;fs.writeFileSync(f,JSON.stringify(j));
  const ac=()=>sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>T0,autoTimers:false,testMode:()=>false,armed:()=>false,credentials:()=>null}).readConfig();const c=ac();assert.equal(c.zirveOdak,true);assert.equal(c.live,false);assert.equal(c.marginQuote,50);assert.equal(c.leverage,10);sp.writeConfig(root,{zirveOdak:false});assert.equal(ac().zirveOdak,false);
});
test('R366-14: dosya listeleri, izinler, Office düğmesi; Zirve dosyası ağa çıkmaz; TEST borsasında azaltan emir yeni pozisyon açmaz',()=>{
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(l).includes("'zirve-emri.js'"),l);assert.equal(oku('server.js').split("'zirveOdak'").length-1,2);assert.ok(oku('office-dashboard/office-server.js').includes("'zirveOdak'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnZirve"',"wire('spBtnZirve'",'id="spZirve"','ZIRVE_EMRI:'])assert.ok(h.includes(x),x);assert.doesNotMatch(oku('zirve-emri.js'),/fetch\(|openLot|closeLot|WebSocket|require\(/);assert.match(oku('binance-live-transport.js'),/reduceOnly:o\.reduceOnly === true/);
});
test('R366-15: borsa satış emrini kendisi silerse (güvenlik sayacı) emir aynı yere yeniden konur; stop yerinde kalır',async()=>{
  const z=await sahne(),o=z.satis()[0];o.status='CANCELED';await z.git(z.p(.5),2100);await z.git(z.p(.5));const y=z.satis();assert.equal(y.length,1);assert.notEqual(y[0].clientOrderId,o.clientOrderId);assert.equal(y[0].price,o.price);assert.equal(z.b.stopIptal,0);assert.equal(z.lot().zirve.vazgec,false);await z.git(o.price+.01);await z.git(o.price+.01);await z.git(z.satis()[0].price+.01);temiz(z);assert.equal(z.kapanan().why,'ZIRVE_EMRI');
});
