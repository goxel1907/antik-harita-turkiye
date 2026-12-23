'use strict';
// R2544.367 YAZGI: 24 saatlik listenin önümüzdeki 90 dakikası. Sahte borsa: uydurma anahtar, gerçek ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {YAZGI,takvim,turKarnesi,yankiKarnesi,createYazgi}=require('../yazgi'),{SUPER,planla}=require('../superpozisyon'),sp=require('../spartacus');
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
  const root=eski?.root??fs.mkdtempSync(path.join(os.tmpdir(),'r367-')),b=eski?.b??borsa(ayar);let t=eski?eski.saat():T0,silah=true;b.saat=()=>t;
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60).map((x,i)=>({...x,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>false,armed:()=>silah,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),transport:b.transport,warmSymbol:()=>{},agYuku:()=>.2,
    bekle:ms=>new Promise(r=>setImmediate(()=>{t+=ms;r()})),liveTop3Of:()=>({source:'X',ageMs:10,top3:['AUSDT','BUSDT','CUSDT'].map((s,i)=>({symbol:s,rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),sizma:{hedefler:[]},yazgi:{olaylar:ayar.olaylar?ayar.olaylar(t):[]}}),fetchUniverse:async()=>[],fetchFrames:async()=>f,fetchBook:async()=>null,derivativesOf:async()=>null,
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

const DK=6e4,GUN=1440,m0=Math.floor(T0/DK);
// Dünkü fiyat eğrisi: f(d) = şimdiden d dakika sonra paydaya gelecek fiyat.
const dun=(f,ek=70)=>{const m=new Map();for(let d=-1;d<=YAZGI.ufukDk+ek;d++)m.set(m0+d-GUN,f(Math.max(0,d)));return m};
const satir=(s,f,o={})=>({symbol:s,lastPrice:100,priceChangePercent:(100/f(0)-1)*100,quoteVolume:9e7,updatedAt:T0,...o});
const alan=ek=>{const F={AUSDT:()=>60,BUSDT:()=>70,CUSDT:()=>75,DUSDT:()=>80,EUSDT:()=>82,FUSDT:()=>85,GUSDT:()=>90,HUSDT:()=>95,...ek};return{F,L:Object.entries(F).map(([s,f])=>satir(s,f)),T:new Map(Object.entries(F).map(([s,f])=>[s,dun(f)]))}};
test('R367-1: takvim yalnız paydadan hesaplanır; giren, düşen, büyüyen ve eriyen coin doğru dakikada yazılır; fiyat düzse olay yok',()=>{
  assert.deepEqual(takvim(T0,alan().L,alan().T).olaylar,[]);
  const g=alan({HUSDT:d=>d>=20?78:95}),r=takvim(T0,g.L,g.T),h=r.olaylar.find(o=>o.sym==='HUSDT'),f=r.olaylar.find(o=>o.sym==='FUSDT');assert.equal(h.tur,'GIRER');assert.equal(h.dk,20);assert.equal(h.at,(m0+20)*DK);assert.equal(h.sira,4);assert.equal(h.olacak,28.21);assert.equal(f.tur,'CIKAR');assert.equal(f.dk,20);assert.equal(r.olaylar.length,2);
  const p=alan({CUSDT:d=>d<10?75:d<16?75-(d-9):69}),o=takvim(T0,p.L,p.T).olaylar;assert.equal(o.length,1);assert.equal(o[0].tur,'PARLAR');assert.equal(o[0].dk,15,'en büyük yüzdenin dakikası');const q=alan({CUSDT:d=>d<10?75:79.5}),s=takvim(T0,q.L,q.T).olaylar;assert.equal(s[0].tur,'SONER');assert.equal(s[0].dk,10);
});
test('R367-1b: aynı coinin art arda olayları sırayla yazılır; mevzi hep en yakın olaya göre alınır',async()=>{
  const p=alan({CUSDT:d=>d<10?75:d<16?69:80.5}),o=takvim(T0,p.L,p.T).olaylar;assert.deepEqual(o.map(x=>[x.tur,x.dk]),[['PARLAR',10],['SONER',16]]);const g=alan({HUSDT:d=>d>=20&&d<40?70:95}),r=takvim(T0,g.L,g.T).olaylar.filter(x=>x.sym==='HUSDT');assert.deepEqual(r.map(x=>[x.tur,x.dk]),[['GIRER',20],['CIKAR',40]]);
  const z=await sahne({},{olaylar:t=>[...olay(5,'LONG','PARLAR')(t),...olay(11,'SHORT','SONER')(t)]},null);await z.isit();await z.tik();assert.equal(z.gtx().length,1);assert.equal(z.gtx()[0].side,'BUY');
});
test('R367-2: bir dakikalık zıplama olay sayılmaz; hacmi az, dünü eksik ya da fiyatı bozuk coin sıraya giremez',()=>{
  const g=alan({HUSDT:d=>d>=20&&d<22?70:95});assert.deepEqual(takvim(T0,g.L,g.T).olaylar,[]);const h=alan({HUSDT:d=>d>=20?70:95});h.L.at(-1).quoteVolume=14e6;assert.deepEqual(takvim(T0,h.L,h.T).olaylar,[]);
  const e=alan({HUSDT:d=>d>=20?70:95});e.T.get('HUSDT').delete(m0+40-GUN);assert.equal(takvim(T0,e.L,e.T).coin,7);assert.deepEqual(takvim(T0,e.L,e.T).olaylar.filter(o=>o.sym==='HUSDT'),[]);for(const x of [0,null,NaN,'100']){const b=alan({HUSDT:d=>d>=20?70:95});b.L.at(-1).lastPrice=x;assert.doesNotThrow(()=>takvim(T0,b.L,b.T))}assert.deepEqual(takvim(T0,[],new Map()).olaylar,[]);
});
test('R367-3: yön varsayılmaz; ancak toplam, ortanca ve en iyi hariç toplam birlikte aynı şeyi gösterirse vardır',()=>{
  const k=(tur,...f)=>f.map(fark=>({tur,fark})),n=(c,x)=>Array(c).fill(x),y=a=>turKarnesi(k('GIRER',...a),'GIRER').yon;assert.equal(y([]),null);assert.equal(y(n(9,-1)),null,'az örnek');assert.equal(y(n(10,-.2)),'SHORT');assert.equal(y(n(10,.2)),'LONG');assert.equal(y([...n(9,.1),-9]),null,'tek uç sonuç yön vermez');assert.equal(y([...n(9,-.1),9]),null);
  assert.equal(turKarnesi([...k('GIRER',...n(10,-.2)),...k('GIRER',null,undefined,NaN)],'GIRER').n,10);
});
test('R367-3b: yankı karnesi en az 6 dilim ve t≥2 ister; tek uç dilim, az dilim ve gürültü yön vermez',()=>{
  const d=(...a)=>a.map((e,i)=>({at:T0-i*6e5,e})),y=(...a)=>yankiKarnesi(d(...a)).yon;assert.equal(yankiKarnesi([]).yon,0);assert.equal(y(.3,.2,.4,.3,.2),0);assert.equal(y(.3,.2,.4,.3,.2,.1),1);assert.equal(y(-.3,-.2,-.4,-.3,-.2,-.1),-1);assert.equal(y(.3,-.2,.4,-.3,.2,.1),0);assert.equal(y(9,-.1,-.1,-.1,-.1,-.1),0);assert.equal(y(.1,.1,.1,.1,.1,null,NaN),0);assert.equal(yankiKarnesi(d(...Array(100).fill(.1))).n,YAZGI.yankiPencere);
});
const kur=(F,o={})=>{let t=T0,px={};const iste=[],y=createYazgi({clock:()=>t,bekle:async()=>{},fetchImpl:async u=>{iste.push(u);if(o.kod)return{ok:false,status:o.kod};const s=/symbol=(\w+)/.exec(u)[1],b=Number(/startTime=(\d+)/.exec(u)[1]);return{ok:true,json:async()=>Array.from({length:YAZGI.tabanMum},(_,i)=>[b+i*DK,String(F[s](Math.max(0,b/DK+i+GUN-m0)))])}}});
  const L=()=>Object.entries(F).map(([s,f])=>{const p=px[s]??100,d=Math.max(0,Math.floor(t/DK)-m0);return{symbol:s,lastPrice:p,priceChangePercent:(p/f(d)-1)*100,quoteVolume:9e7}});
  return{y,iste,px,git:async ms=>{t+=ms;y.isle(t,L());for(let i=0;i<80;i++)await new Promise(r=>setImmediate(r))},saat:()=>t}};
test('R367-4: dünün fiyatı toplanmadan takvim yayınlanmaz; coin başına tek istek; bitmeden tazelenir; akış durursa takvim boşalır',async()=>{
  const z=kur(alan({HUSDT:d=>d>=20?78:95}).F);await z.git(0);assert.equal(z.y.durum().hazir,false);assert.deepEqual(z.y.olaylar(),[]);assert.equal(z.iste.length,8);await z.git(10e3);assert.equal(z.y.durum().hazir,true);assert.equal(z.y.olaylar()[0].tur,'CIKAR');assert.equal(z.iste.length,8);assert.ok(Number(/startTime=(\d+)/.exec(z.iste[0])[1])<=T0-864e5-10*DK,'yakın olayın dünkü hareketi okunabilir');
  for(let i=0;i<54;i++)await z.git(DK);assert.equal(z.iste.length,8,'55 dakika yeni istek yok');await z.git(3*DK);assert.equal(z.iste.length,16);assert.equal(z.y.durum().hazir,true,'tazelenirken takvim sürer');const d=z.y.durum(z.saat()+31e3);assert.equal(d.hazir,false);assert.deepEqual(d.olaylar,[]);
});
test('R367-5: borsa "çok istek" derse 5 dakika hiç istek gitmez',async()=>{
  const z=kur(alan().F,{kod:429});await z.git(0);assert.equal(z.iste.length,1);for(let i=0;i<4;i++)await z.git(DK);assert.equal(z.iste.length,1);await z.git(2*DK);assert.equal(z.iste.length,2);const y=kur(alan().F,{kod:500});await y.git(0);assert.equal(y.iste.length,3,'üç hata üst üste: 1 dk ara');
});
test('R367-6: karne olaydan 10 dk önce yazılır, 3 dk sonra ölçülür, piyasanın genel hareketi düşülür; dosyaya gider gelir',async()=>{
  const z=kur(alan({HUSDT:d=>d>=20?78:95}).F);await z.git(0);await z.git(10e3);assert.equal(z.y.disari().karne.length,0);for(let i=0;i<10;i++)await z.git(DK);const k=z.y.disari().karne;assert.equal(k.length,2);const h=k.find(x=>x.sym==='HUSDT');assert.equal(h.tur,'GIRER');assert.equal(h.fark,null);
  for(const s of Object.keys(alan().F))z.px[s]=101;z.px.HUSDT=102;for(let i=0;i<14;i++)await z.git(DK);const q=z.y.disari().karne.find(x=>x.id===h.id);assert.equal(q.bitti,true);assert.equal(q.fark,1,'%2 yükseldi, piyasa %1');assert.equal(z.y.ozet().GIRER.n,1);
  const y=createYazgi({});assert.equal(y.iceri(JSON.parse(JSON.stringify(z.y.disari()))),true);assert.equal(y.ozet().GIRER.ortPct,1);assert.equal(y.iceri({}),false);assert.equal(y.iceri(null),false);
});
test('R367-6b: dilimin sıralaması dilim başlarken yazılır, bitince ölçülür; ölçüm tutarlıysa yön ve YANKI hedefi çıkar, belirsizse çıkmaz',async()=>{
  // 24 coin; her 10 dakikada ilk 12'si dün %1 yükselmiş, kalanı %1 düşmüş görünür
  const F=Object.fromEntries(Array.from({length:24},(_,i)=>['C'+String(i).padStart(2,'0')+'USDT',d=>(60+i)*(1+(i<12?1:-1)*(.01+i*1e-4)*Math.floor(d/10))])),z=kur(F);await z.git(0);await z.git(10e3);assert.equal(z.y.durum().yanki.n,0);assert.deepEqual(z.y.olaylar().filter(o=>o.tur==='YANKI'),[]);assert.ok(z.y.olaylar().every(o=>o.yon===null),'ölçüm yokken yön yok');
  const ad=Object.keys(F);let tur=0;for(let i=0;i<75;i++){await z.git(DK);if(Math.floor(z.saat()/DK)%10===5){tur++;ad.forEach((s,k)=>{z.px[s]=(z.px[s]??100)*(1+(k<12?1:-1)*(.002+tur*1e-4))})}}
  const y=z.y.durum().yanki;assert.ok(y.n>=6,JSON.stringify(y));assert.equal(y.yon,1);assert.ok(y.ortPct>.1);assert.equal(y.arti,y.n);const h=z.y.olaylar().filter(o=>o.tur==='YANKI');assert.equal(h.length,YAZGI.yankiHedef);for(const o of h){assert.equal(o.yon,o.dun>0?'LONG':'SHORT');assert.ok(o.dk>=7&&o.dk<=20,o.dk);assert.equal(o.at%6e5,0)}
  const w=createYazgi({});w.iceri(JSON.parse(JSON.stringify(z.y.disari())));assert.equal(w.durum().yanki.yon,1);
});
test('R367-7: Yazgı emri 1 dalga uzakta bekler; stop ve hedef Zirve ile aynıdır',()=>{
  const a=planla({px:100,dalga:.002}),b=planla({px:100,dalga:.002,kat:YAZGI.giris});assert.equal(b.stopPct,a.stopPct);assert.equal(b.hedefPct,a.hedefPct);assert.ok(Math.abs(b.LONG-99.8)<1e-9);assert.ok(Math.abs(a.LONG-99.2)<1e-9);
});
const olay=(dk,yon='LONG',tur='GIRER',sym='CUSDT')=>t=>[{sym,tur,yon,at:T0+dk*DK,dk:(T0+dk*DK-t)/DK,simdi:20,olacak:31}].filter(o=>o.dk>0);
for(const side of ['LONG','SHORT'])test('R367-8: yazılı olay yaklaşınca tek yönlü '+side+' mevzi alınır; dolunca stop konur, satışı Zirve yönetir, işlem olay dakikasını görür',async()=>{
  const z=await sahne({},{olaylar:olay(11,side,side==='LONG'?'GIRER':'CIKAR')},null);await z.isit();await z.tik();const g=z.gtx();assert.equal(g.length,1,JSON.stringify(z.q()));assert.equal(g[0].side,side==='LONG'?'BUY':'SELL');const c=z.q().cift;assert.ok(Math.abs(Math.abs(g[0].price/c.ref-1)*1e4-c.dalgaBps)<2,g[0].price+' '+JSON.stringify(c));
  await z.git(g[0].price,50);const l=z.lot();assert.ok(l,JSON.stringify(z.q()));assert.equal(l.side,side);assert.equal(l.top3Agent,'YAZGI');assert.equal(l.superpoz.zirve,true);assert.equal(l.superpoz.yazgi.at,T0+11*DK);assert.equal(l.superpoz.sureSonu,T0+14*DK);assert.equal(z.b.stoplar.length,1);assert.equal(l.leverage,10);assert.equal(z.satis().length,1,'satış emri ilk zirvede');assert.match(JSON.stringify(l),/Yazgı/);
  await z.git(l.entryPrice,125e3);assert.ok(z.lot(),'2 dakikada kapanmaz, olayı bekler');for(let i=0;i<8&&z.lot();i++)await z.git((z.satis()[0]?.price??z.b.px)*(side==='LONG'?1.0002:.9998),700);assert.equal(z.lot(),null);const k=z.S.status().recentTrades.at(-1);assert.equal(k.top3Agent,'YAZGI');assert.equal(k.yazgi.at,T0+11*DK);assert.equal(k.yazgi.tur,side==='LONG'?'GIRER':'CIKAR');
});
test('R367-9: olay uzaksa, geçmişse, yönü ölçülmemişse ya da düğme kapalıysa Zirve iki yönde bekler; olay gelince çift tek yöne döner',async()=>{
  for(const [c,o] of [[{},olay(19)],[{},olay(.2)],[{},olay(11,null)],[{yazgi:false},olay(11)]]){const z=await sahne(c,{olaylar:o},null);await z.isit();await z.tik();assert.equal(z.gtx().length,2,JSON.stringify(c))}
  let ac=false;const z=await sahne({},{olaylar:t=>ac?olay(11)(t):[]},null);await z.isit();await z.tik();assert.equal(z.gtx().length,2);ac=true;z.ilerle(11e3);await z.isit();await z.tik();await z.tik();const g=z.gtx();assert.equal(g.length,1,JSON.stringify(z.q()));assert.equal(g[0].side,'BUY');
});
test('R367-10: Zirve odağı ve Süperpozisyon kapalıyken yalnız yazılı olay işlem açabilir; LONG kapalıysa LONG mevzi alınmaz',async()=>{
  const z=await sahne({zirveOdak:false,superpozisyon:false},{olaylar:olay(11)},null);await z.isit();await z.tik();assert.equal(z.gtx().length,1,JSON.stringify(z.q()));const y=await sahne({zirveOdak:false,superpozisyon:false},{olaylar:()=>[]},null);await y.isit();await y.tik();assert.equal(y.gtx().length,0);assert.equal(y.q().neden,'KAPALI');
  const x=await sahne({longEnabled:false},{olaylar:olay(11)},null);await x.isit();await x.tik();assert.equal(x.gtx().length,0);
});
test('R367-11: dosya listeleri, izinler, kayıt yolu ve Office düğmesi; Yazgı dosyası emir vermez',()=>{
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(l).includes("'yazgi.js'"),l);const s=oku('server.js');assert.equal(s.split("'yazgi'").length-1,2);assert.ok(s.includes('yazgi-karne.json'));assert.ok(oku('office-dashboard/office-server.js').includes("'yazgi'"));const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnYazgi"',"wire('spBtnYazgi'",'id="spYazgi"'])assert.ok(h.includes(x),x);
  assert.doesNotMatch(oku('yazgi.js'),/openLot|closeLot|WebSocket|require\(|\/order|credentials/);assert.equal(sp.DEFAULT_CFG?.yazgi??true,true);assert.equal(sp.SPARTACUS_VERSION,'R2544.369-SPARTACUS');
});
