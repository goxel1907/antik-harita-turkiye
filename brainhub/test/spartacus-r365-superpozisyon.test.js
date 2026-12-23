'use strict';
// R2544.365 SÜPERPOZİSYON. Sahte borsa: uydurma anahtar, gerçek ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {SUPER,planla,createSuperpozisyon}=require('../superpozisyon'),sp=require('../spartacus');
const kok=path.join(__dirname,'..'),oku=f=>fs.readFileSync(path.join(kok,f),'utf8').replace(/\r\n/g,'\n'),T0=Date.parse('2026-12-23T00:00:20Z');
const mum=n=>Array.from({length:n},()=>({open:100,high:100.3,low:99.7,close:100,volume:1000,quoteVolume:1e5,takerBuyQuote:5e4,trades:50}));
// Borsa: emirler defterde bekler; fiyat() emrin fiyatından geçince dolar. Miktar, pozisyon ve durumlar gerçek borsadaki alanlarla döner.
function borsa(ayar={}){
  const b={emir:new Map(),cagri:[],stoplar:[],stopIptal:0,poz:{},px:100,sayac:null,no:1,ayar,tamponlu:[]};
  const satir=o=>({symbol:o.symbol,clientOrderId:o.clientOrderId,orderId:o.orderId,side:o.side,status:o.status,executedQty:String(o.ex),avgPrice:o.ex>0?String(o.price):'0',price:String(o.price),updateTime:T0});
  b.dol=(o,q)=>{q=q??o.qty-o.ex;o.ex=Number((o.ex+q).toFixed(6));o.status=o.ex>=o.qty-1e-9?'FILLED':'PARTIALLY_FILLED';b.poz[o.symbol]=Number(((b.poz[o.symbol]||0)+(o.side==='BUY'?1:-1)*q).toFixed(6))};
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
        if(P.timeInForce==='GTX'){if(b.ayar.red)throw hata(b.ayar.red);const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:Number(P.price),qty:Number(P.quantity),ex:0,status:'NEW'};b.emir.set(o.clientOrderId,o);return satir(o)}
        let q=Number(P.quantity);if(String(P.reduceOnly)==='true'){const poz=b.poz[P.symbol]||0;if(!poz||(P.side==='SELL')!==(poz>0))throw hata(-2022);q=Math.min(q,Math.abs(poz))}
        const o={symbol:P.symbol,clientOrderId:P.newClientOrderId,orderId:900+b.no++,side:P.side,price:b.px,qty:q,ex:0,status:'NEW'};b.emir.set(o.clientOrderId,o);b.dol(o);return satir(o)}
      if(ep==='/fapi/v1/order'){const o=b.emir.get(P.origClientOrderId);if(!o)throw hata(method==='GET'?-2013:-2011);if(method==='GET')return satir(o);if(!['NEW','PARTIALLY_FILLED'].includes(o.status))throw hata(-2011);o.status='CANCELED';return satir(o)}
      if(ep==='/fapi/v1/userTrades')return[...b.emir.values()].filter(o=>o.symbol===P.symbol&&o.ex>0).map(o=>({id:o.orderId,orderId:o.orderId,symbol:o.symbol,side:o.side,positionSide:'BOTH',price:String(o.price),qty:String(o.ex),quoteQty:String(o.ex*o.price),realizedPnl:'0',commission:String(o.ex*o.price*2e-4),commissionAsset:'USDT',time:b.saat(),maker:true}));
      if(ep==='/fapi/v1/algoOrder'&&method==='GET'){const s=b.stoplar.find(x=>x.clientAlgoId===P.clientAlgoId);if(!s)throw hata(-2013);return{symbol:s.symbol,clientAlgoId:s.clientAlgoId,algoId:71,algoStatus:'NEW',side:s.side,positionSide:'BOTH',orderType:'STOP_MARKET',quantity:String(s.quantity),triggerPrice:String(s.triggerPrice),reduceOnly:true}}
      return ep==='/fapi/v1/allAlgoOrders'?[]:{};
    },
    async cancelAlgoOrder(){b.stopIptal++;return{ok:true}},
    async placeRunnerStop(s){b.stoplar.push({...s});return{ok:true,algoId:70+b.stoplar.length}}
  };
  return b;
}
const sahne=(cfg={},ayar={},eski=null)=>{
  const root=eski?.root??fs.mkdtempSync(path.join(os.tmpdir(),'r365-')),b=eski?.b??borsa(ayar);let t=eski?eski.saat():T0,silah=true;b.saat=()=>t;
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
test('R365-1: plan aynadır; küçük ve taşkın dalgada çift dizilmez; boş veri 0 sayılmaz',()=>{
  const p=planla({px:100,dalga:.002});assert.ok(Math.abs(p.LONG-99.2)<1e-9&&Math.abs(p.SHORT-100.8)<1e-9);assert.ok(Math.abs(p.stopPct-.008)<1e-12);assert.ok(Math.abs(p.hedefPct-.004)<1e-12);assert.equal(planla({px:100,dalga:.001}).stopPct,.0055);
  assert.equal(planla({px:100,dalga:.0005}).neden,'DALGA_KUCUK');const g=planla({px:100,dalga:.004});assert.equal(g.stopPct,SUPER.enCokStopPct,'oynak coin dışarıda kalmaz, stop tavanda durur');assert.ok(Math.abs(g.SHORT-101.6)<1e-9);assert.equal(planla({px:100,dalga:.0065}).neden,'DALGA_BUYUK');for(const x of [null,undefined,NaN,'0.002'])assert.equal(planla({px:100,dalga:x}).neden,'VERI_YOK');assert.equal(planla({px:null,dalga:.002}).neden,'VERI_YOK');
});
test('R365-2: iki yön aynı anda bekler, orduyu durdurmaz; marj 50 $ × 10, önce güvenlik sayacı',async()=>{
  const z=sahne();await z.isit();await z.tik();const L=z.gtx(),q=z.q();assert.equal(L.length,2,JSON.stringify([q,z.S.status().lastError]));assert.deepEqual(L.map(o=>o.side).sort(),['BUY','SELL']);
  for(const o of L)assert.ok(Math.abs(o.qty*o.price-500)<.2,String(o.qty*o.price));const lo=L.find(o=>o.side==='BUY').price,hi=L.find(o=>o.side==='SELL').price;assert.ok(Math.abs(lo+hi-200)<.03&&lo<99.6&&hi>100.4);
  const i=z.b.cagri.findIndex(c=>c.ep==='/fapi/v1/countdownCancelAll'),j=z.b.cagri.findIndex(c=>c.P.timeInForce==='GTX');assert.ok(i>=0&&i<j);assert.equal(z.b.sayac,SUPER.olumMs);assert.equal(q.cift.sym,'CUSDT');
  assert.equal(z.S.hasOpen('CUSDT'),false);assert.deepEqual(z.S.status().commanderPending,[],'Office yanlış "girişler durduruldu" uyarısı göstermez');assert.equal(z.S.hasCommanderExposure(),true);assert.equal(JSON.parse(fs.readFileSync(path.join(z.root,'data','spartacus','commander-pending.json'),'utf8')).length??2,2);
});
for(const side of ['LONG','SHORT'])test('R365-3: '+side+' çarpınca o yön işlem olur, öbürü silinir, stop hemen konur, sayaç kapanır; hedefte kapanır',async()=>{
  const z=sahne();await z.isit();await z.tik();const L=side==='LONG',o=z.gtx().find(x=>x.side===(L?'BUY':'SELL')),oteki=z.gtx().find(x=>x!==o),d=z.q().cift;
  z.v(L?o.price-.01:o.price+.01,L?-1:1);await z.bosalt();const l=z.lot();assert.ok(l,JSON.stringify([z.q(),z.S.status().lastError]));assert.equal(l.side,side);assert.equal(l.qty,o.qty);assert.equal(oteki.status,'CANCELED');assert.equal(z.b.sayac,0);
  assert.equal(z.b.stoplar.length,1);const s=z.b.stoplar[0],uz=Math.abs(Number(s.triggerPrice)/o.price-1);assert.ok(L?Number(s.triggerPrice)<o.price:Number(s.triggerPrice)>o.price);assert.ok(Math.abs(uz-d.stopPct)<3e-4,uz+' '+d.stopPct);assert.equal(z.S._test.commanderPending.size,0);
  await z.tik();assert.equal(z.gtx().length,0,'açık işlem varken yeni çift yok');z.ilerle(2000);z.fiyatla(o.price*(1+(L?1:-1)*d.hedefPct*.8));await z.bosalt();assert.ok(z.lot());z.ilerle(500);z.fiyatla(o.price*(1+(L?1:-1)*(d.hedefPct+.0004)));await z.bosalt();
  assert.equal(z.lot(),null);assert.equal(z.b.poz.CUSDT,0);assert.equal(z.q().sonuc.n,1);const r=z.S.status().closed?.at?.(-1)??z.S.status().recentClosed?.[0];if(r)assert.match(JSON.stringify(r),/SUPER_HEDEF/);
});
test('R365-4: hedefe gitmeyen işlem 2 dakikada kapanır; daha erken kapanmaz',async()=>{
  const z=sahne();await z.isit();await z.tik();const o=z.gtx().find(x=>x.side==='BUY');z.v(o.price-.01,-1);await z.bosalt();z.ilerle(100000);z.fiyatla(o.price);await z.tik();assert.ok(z.lot());z.ilerle(21000);z.fiyatla(o.price);await z.tik();assert.equal(z.lot(),null);assert.equal(z.b.poz.CUSDT,0);
});
test('R365-5: 10 sn sonra fiyat yürüdüyse çift taşınır, yerindeyse kalır ve sayaç yenilenir',async()=>{
  const z=sahne();await z.isit();await z.tik();const ilk=z.gtx().map(o=>o.clientOrderId).join();for(let i=0;i<11;i++)z.v(100*(1+(i%2?1:-1)*.0004),1,1000);z.v(100,1,100);await z.tik();await z.tik();assert.equal(z.gtx().map(o=>o.clientOrderId).join(),ilk);
  const n=z.b.cagri.filter(c=>c.ep==='/fapi/v1/countdownCancelAll').length;assert.ok(n>=2);for(let i=0;i<11;i++)z.v(100+.03*i,1,1000);await z.tik();await z.tik();const y=z.gtx();assert.equal(y.length,2,JSON.stringify(z.q()));assert.notEqual(y.map(o=>o.clientOrderId).join(),ilk);assert.equal(z.q().tasindi,1);assert.equal(z.S._test.commanderPending.size,2);
});
test('R365-6: silah inince ve anahtar kapanınca çift çekilir; kayıt boşalır, sayaç kapanır',async()=>{
  for(const kapat of [z=>z.silah(false),z=>z.S.setConfig({superpozisyon:false})]){const z=sahne();await z.isit();await z.tik();assert.equal(z.gtx().length,2);kapat(z);await z.tik();assert.equal(z.gtx().length,0);assert.equal(z.S._test.commanderPending.size,0);assert.equal(z.S.hasCommanderExposure(),false);assert.equal(z.b.sayac,0);await z.tik();assert.equal(z.gtx().length,0)}
});
test('R365-7: ordu girerken çift önce çekilir ve ordu engellenmez; çekilirken dolduysa ikinci işlem açılmaz',async()=>{
  const mumSonu=z=>Math.floor(z.saat()/9e5)*9e5-1,cand=z=>({sym:'AUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',px:100,stopPct:.01,targetPct:.02,closedAt:mumSonu(z),top3Arena:true}),ac=z=>z.S.openLot({cand:cand(z),book:{bid:99.99,ask:100.01,bq:100,aq:100},signalClosedAt:mumSonu(z),entryStyle:'MARKET_NOW',leverageWant:10,commanderPermit:{mode:'LIVE',policy:z.S.config?.()??z.S.status().config}});
  const z=sahne({makerGiris:false,kovalamaFreni:false});await z.isit();await z.tik();assert.equal(z.gtx().length,2);const r=await ac(z);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(z.gtx().length,0);assert.equal(z.q().orduyaYol,1);assert.equal(z.lot().sym,'AUSDT');
  const y=sahne({makerGiris:false,kovalamaFreni:false},{once:(m,ep,P,b)=>{if(m==='DELETE'&&b.ayar.dolsun){b.ayar.dolsun=false;b.dol(b.acik().find(o=>o.side==='BUY'))}}});await y.isit();await y.tik();y.b.ayar.dolsun=true;const e=await ac(y);assert.equal(e.ok,false);await y.bosalt();assert.equal(y.lot().sym,'CUSDT');assert.equal(y.b.stoplar.length,1);assert.equal(y.b.poz.AUSDT||0,0);
});
test('R365-8: güvenlik sayacı kurulamazsa ya da hesap iki yönlü kipteyse emir gönderilmez',async()=>{
  const z=sahne({},{sayacYok:true});await z.isit();await z.tik();assert.equal(z.b.cagri.filter(c=>c.P.timeInForce==='GTX').length,0);assert.equal(z.q().neden,'OLU_ADAM_SAYACI_KURULAMADI');assert.equal(z.S._test.commanderPending.size,0);
  const h=sahne({},{hedge:true});await h.isit();await h.tik();assert.equal(h.b.cagri.filter(c=>c.P.timeInForce==='GTX').length,0);assert.equal(h.q().neden,'HEDGE_KIPI');
  const m=sahne({},{red:-2019});await m.isit();await m.tik();assert.equal(m.q().neden,'BAKIYE_YETMIYOR');assert.equal(m.S._test.commanderPending.size,0);const n=m.b.cagri.length;await m.tik();assert.equal(m.b.cagri.filter(c=>c.P.timeInForce==='GTX').length,2,'60 sn beklenir');assert.ok(m.b.cagri.length>=n);
});
test('R365-9: kısmi dolumda kalan emir silinir, stop dolan miktara konur',async()=>{
  const z=sahne({tamMarj:false});await z.isit();await z.tik();const o=z.gtx().find(x=>x.side==='SELL');z.b.dol(o,2);z.S.islemGeldi('CUSDT',o.price,z.saat(),1,1000);await z.bosalt();const l=z.lot();assert.ok(l,JSON.stringify([z.q(),z.S.status().lastError]));assert.equal(l.side,'SHORT');assert.equal(Number(z.b.stoplar[0].quantity),2);assert.equal(o.status,'CANCELED');
});
test('R365-10: iki yön birden dolarsa kalan artık stopsuz bırakılmaz',async()=>{
  for(const ilk of ['BUY','SELL']){const z=sahne();await z.isit();await z.tik();const [a,b]=[z.gtx().find(x=>x.side===ilk),z.gtx().find(x=>x.side!==ilk)];assert.notEqual(a.qty,b.qty);
    z.b.ayar.once=(m,ep,P,B)=>{if(m==='DELETE'&&P.origClientOrderId===b.clientOrderId&&b.status==='NEW')B.dol(b)};z.v(ilk==='BUY'?a.price-.01:a.price+.01);await z.bosalt();await z.bosalt();assert.equal(z.q().ciftDolum,1);
    for(let i=0;i<4&&z.lot();i++){z.ilerle(6000);await z.S.manageTick();await z.bosalt()}const kal=z.b.poz.CUSDT||0;assert.ok(kal===0||(z.lot()&&Math.sign(kal)===(ilk==='BUY'?1:-1)),ilk+' '+kal);assert.equal(z.S._test.commanderPending.size,0)}
});
test('R365-11: süreç ölürse: açılışta bekleyen çift iptal edilir; dolan yön stop ile işleme döner',async()=>{
  const z=sahne();await z.isit();await z.tik();assert.equal(z.gtx().length,2);const y=sahne({}, {}, z);assert.equal(y.S.hasOpen('CUSDT'),true);for(let i=0;i<3;i++){await y.S.manageTick();await y.bosalt()}assert.equal(y.gtx().length,0);assert.equal(y.S._test.commanderPending.size,0);assert.equal(y.lot(),null);
  const k=sahne();await k.isit();await k.tik();k.b.fiyat(k.gtx().find(x=>x.side==='BUY').price-.01);const w=sahne({}, {}, k);for(let i=0;i<3;i++){await w.S.manageTick();await w.bosalt()}assert.equal(w.lot()?.side,'LONG',JSON.stringify(w.S.status().lastError));assert.equal(w.b.stoplar.length,1);assert.equal(w.gtx().length,0);assert.equal(w.S._test.commanderPending.size,0);
});
test('R365-12: emrin sonucu okunamazsa sıra durur ve kurtarma netleştirir; ikinci çift dizilmez',async()=>{
  const z=sahne();await z.isit();await z.tik();z.b.ayar.once=(m,ep)=>ep==='/fapi/v1/order'?'AG_YOK':null;z.silah(false);await z.tik();assert.equal(z.q().faz,'BOS');assert.equal(z.S._test.commanderPending.size,2);z.silah(true);await z.tik();assert.equal(z.gtx().length,2);assert.equal(z.q().engel,'ORDU_GIRIYOR');
  z.b.ayar.once=null;for(let i=0;i<3;i++){await z.S.manageTick();await z.bosalt()}assert.equal(z.gtx().length,0);assert.equal(z.S._test.commanderPending.size,0);
});
test('R365-13: dosya, izin ve kapanış listeleri; Office düğmesi; çekirdek emir yolu içermez',()=>{
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(l).includes("'superpozisyon.js'"),l);assert.equal(oku('server.js').split("'superpozisyon'").length-1,2);assert.ok(oku('office-dashboard/office-server.js').includes("'superpozisyon'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnSuper"',"wire('spBtnSuper'",'id="spSuper"'])assert.ok(h.includes(x),x);assert.doesNotMatch(oku('superpozisyon.js'),/fetch\(|openLot|closeLot|WebSocket|require\(/);
  for(const why of ['SUPER_HEDEF','SUPER_SURE'])assert.equal(sp.spartacusExitAttribution({why}).authority,'SYSTEM');assert.match(oku('spartacus.js'),/superpozisyon: _spz, \.\.\.r/);
  assert.equal(require('../hilal-saldiri').hayaletTetik({sym:'AUSDT',uRow:{rank:1},cfg:{superpozisyon:true},akinci:{hayalet:{uyanik:true,oy:{},sinyal:{id:1,sym:'AUSDT',asker:'GERI3',dalga:3,side:'LONG',at:T0}}},now:T0}).triggered,false);
});
