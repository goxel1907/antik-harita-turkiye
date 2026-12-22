'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sp=require('../spartacus'),T0=Date.parse('2026-12-22T11:00:00Z'),DK=60000; // 12:00Z: yalnız 4 saatlik coinler öder
const mum=(n,ms,son)=>Array.from({length:n},(_,i)=>({open:100,high:100.2,low:99.8,close:100,volume:1000,openTime:son-(n-i)*ms,closeTime:son-(n-i-1)*ms-1}));
function kur({side='SHORT',oran=-1.85,sonraki=T0+DK*60,isit=null,goxel=null,dolum=null}={}){
  const box={now:T0,px:100},root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-r357-')),emir=[];fs.mkdirSync(path.join(root,'data','spartacus'),{recursive:true});
  sp.writeConfig(root,{commanderScan:true,test:false,live:true,committeeEnabled:false,jevEnabled:false,hilalSaldiri:true,marginQuote:30,leverage:12,maxPositions:1});
  for(const f of fs.readdirSync(path.join(root,'config'))){const y=path.join(root,'config',f),c=JSON.parse(fs.readFileSync(y,'utf8'));if(c.liveAt){c.liveAt=new Date(T0-DK).toISOString();fs.writeFileSync(y,JSON.stringify(c));}} // sahte saat
  const kitap=()=>({bid:box.px-.01,ask:box.px+.01,bq:500,aq:500,receivedAt:box.now,exchangeAt:box.now-20});let miktar=0;
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>box.now,autoTimers:false,testMode:()=>false,armed:()=>true,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),
    fetchUniverse:async()=>[{symbol:'AUSDT',tier:'TOP6',rank:1,priceChangePercent:40,quoteVolume:9e7,lastPrice:100}],fetchFrames:async()=>({'1m':mum(60,DK,box.now),'5m':mum(60,5*DK,box.now)}),fetchBook:async()=>kitap(),
    derivativesOf:async()=>({available:true,asOf:box.now,oi:{},funding:{ratePct:oran,time:box.now,nextFundingTime:sonraki}}),derivIsit:isit,goxelCheck:goxel,
    streamSnapshotOf:()=>({available:true,symbol:'AUSDT',...kitap(),asOf:box.now-20,bookAsOf:box.now-20,ageMs:20,bookAgeMs:20,orderFlow:{windows:{}}}),
    transport:{async _fetchJson(_m,ep,{params={}}={}){
      if(ep==='/fapi/v1/exchangeInfo')return{symbols:[{symbol:'AUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'0.01',minQty:'0.01'},{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:params.symbol,brackets:[{notionalCap:50000,initialLeverage:25}]}];if(ep==='/fapi/v3/positionRisk')return miktar?[{symbol:'AUSDT',positionAmt:String(miktar),entryPrice:'100',positionSide:'BOTH'}]:[];if(ep==='/fapi/v1/leverage')return{symbol:params.symbol,leverage:Number(params.leverage)};
      if(ep==='/fapi/v1/userTrades'&&dolum)return dolum(params);
      if(ep==='/fapi/v1/order'&&params.side){emir.push(params);const q=Number(params.quantity)*(params.side==='BUY'?1:-1);miktar=Math.abs(miktar+q)<1e-9?0:miktar+q;return{symbol:params.symbol,clientOrderId:params.newClientOrderId,status:'FILLED',executedQty:params.quantity,avgPrice:String(box.px)};}return{};},async placeRunnerStop(){return{ok:true,algoId:901}},async cancelAlgoOrder(){return{ok:true}}}});
  const ac=()=>S.openLot({cand:{sym:'AUSDT',side,setup:'JEV_COMMANDER_15M',lane:'TOP3_ARENA',top3Arena:true,px:100,stopPct:.02,targetPct:.08,hilalSaldiri:true,hilalEntry:{donanim:{nL:1,nS:9}}},book:kitap()});
  const git=async at=>{box.now=at;const l=[...S._test.lots.values()][0];if(l){l.priceAt=at;l.curPx=box.px;}await S.manageTick();await new Promise(q=>setTimeout(q,15));};
  return{S,box,emir,ac,git,acik:()=>S._test.lots.size};
}
test('R357-1: borsanın verdiği ödeme saati kullanılır (4 saatlik coin); yoksa 8 saatlik varsayım',()=>{
  const e=sp.evaluateSettlementAndRolloverRegime,g=f=>e({now:T0,side:'SHORT',slPct:.02,deriv:{funding:{ratePct:-1.85,time:T0,...f}}});
  assert.equal(g({nextFundingTime:T0+60*DK}).msToFunding,60*DK);assert.equal(g({}).msToFunding,300*DK);assert.equal(g({nextFundingTime:null}).msToFunding,300*DK);assert.equal(g({nextFundingTime:T0-1}).msToFunding,300*DK);
  assert.match(fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8'),/nextFundingTime:d\.funding\?\.nextFundingTime\?\?null/);
});
test('R357-2: ödeyen işlem ödemeden önceki son 2 dakikada kapanır, daha önce kapanmaz; ordu oyları derse yazılır',async()=>{
  for(const [side,oran] of [['SHORT',-1.85],['LONG',1.85]]){const k=kur({side,oran}),r=await k.ac();assert.equal(r.ok,true,r.reason);const n=k.emir.length;
    await k.git(T0+56*DK);await k.git(T0+57.5*DK);assert.equal(k.acik(),1,'2 dk’dan önce kapanmaz');assert.equal(k.emir.length,n);
    await k.git(T0+58.1*DK);await k.git(T0+58.2*DK);assert.equal(k.acik(),0,side+' kapanmadı');const d=k.S._test.brain.all().at(-1);assert.equal(d.why,'FONLAMA_CIKISI');assert.deepEqual(d.hilalEntry,{donanim:{nL:1,nS:9}});assert.equal(d.hilalSaldiri,true);}
});
test('R357-3: fonlama alan işlem, küçük ödeme ve okunamayan oran işlemi kapatmaz',async()=>{
  for(const o of [{side:'LONG',oran:-1.85},{side:'SHORT',oran:-.4},{side:'SHORT',oran:null}]){const k=kur(o),r=await k.ac();assert.equal(r.ok,true,r.reason);await k.git(T0+58.1*DK);await k.git(T0+59*DK);assert.equal(k.acik(),1,JSON.stringify(o));}
});
test('R357-4: türev verisi Top 3 için sırayla, 18 sn’de bir ve beklemeden tazelenir; hata akışı bozmaz',async()=>{
  const ist=[];const k=kur({isit:async s=>{ist.push(s);if(s==='B')throw Error('x')}}),t=k.S._test,L=['A','B','C'];
  assert.deepEqual([1,2,3,4].map(()=>t.turevIsit(L)),['A','B','C',null]);await new Promise(q=>setTimeout(q,5));assert.deepEqual(ist,L);assert.equal(t.telemetry.turevIsitmaHata,1);
  k.box.now+=17000;assert.equal(t.turevIsit(L),null);k.box.now+=1500;assert.equal(t.turevIsit(L),'A');assert.equal(t.turevIsit(['D','B']),'D','yeni giren coin önce');
  assert.equal(kur().S._test.turevIsit(L),null);
});
test('R357-5: ısıtma önbelleği 18 sn’de yeniler, okuyan 30 sn’e kadar beklemez',async()=>{
  const market=require('../market'),eski=globalThis.fetch,sn=Date.now;let n=0,t=sn();Date.now=()=>t;globalThis.fetch=async()=>{n++;return{ok:true,status:200,headers:new Map(),json:async()=>({}),text:async()=>'{}'}};
  try{await market.derivativesContext('ISITMAUSDT');const a=n;assert.ok(a>0);t+=17000;await market.derivativesContext('ISITMAUSDT',false,18000);assert.equal(n,a);t+=2000;await market.derivativesContext('ISITMAUSDT');assert.equal(n,a,'okuyan beklemez');
    await market.derivativesContext('ISITMAUSDT',false,18000);assert.ok(n>a);const b=n;t+=20000;await market.derivativesContext('ISITMAUSDT');assert.equal(n,b,'taze önbellek kullanılır');}finally{globalThis.fetch=eski;Date.now=sn;}
});
test('R357-6: sıcak Goxel: bayat, mumu kapanmış ya da hatalı okuma kullanılmaz; aynı anda tek okuma',async()=>{
  let n=0,bozuk=false;const k=kur({goxel:async()=>{n++;if(bozuk)throw Error('x');return{L:{n},S:{n}}}}),t=k.S._test,bek=()=>new Promise(q=>setTimeout(q,5));
  assert.equal(t.goxelHazir('AUSDT'),null);t.goxelIsit(['AUSDT']);t.goxelIsit(['AUSDT']);await bek();assert.equal(n,1);assert.deepEqual(t.goxelHazir('AUSDT').L,{n:1});
  k.box.now+=5000;t.goxelIsit(['AUSDT']);await bek();assert.equal(n,1,'6 sn dolmadan yenilenmez');k.box.now+=8000;assert.equal(t.goxelHazir('AUSDT'),null,'12 sn’den eski kullanılmaz');
  bozuk=true;t.goxelIsit(['AUSDT']);await bek();assert.equal(t.goxelHazir('AUSDT'),null);bozuk=false;k.box.now+=6000;t.goxelIsit(['AUSDT']);await bek();assert.ok(t.goxelHazir('AUSDT'));
  k.box.now=T0+5*DK-1000;t.goxelIsit(['AUSDT']);await bek();assert.ok(t.goxelHazir('AUSDT'));k.box.now+=3000;assert.equal(t.goxelHazir('AUSDT'),null,'5 dk mumu kapandı');
});
test('R357-7: sonuç okuması yeniden denenir; hiç okunamazsa zarar sınırına 0 değil tahmini zarar yazılır, ölçüme girmez',async()=>{
  let n=0;const hata=()=>{n++;throw Object.assign(Error('BINANCE_HTTP_400'),{body:{code:-1021}})};let k=kur({side:'LONG',dolum:hata});let r=await k.ac();assert.equal(r.ok,true,r.reason);
  let l=[...k.S._test.lots.values()][0];const q=l.qty;k.box.now+=30000;k.box.px=99;l.curPx=99;l.priceAt=k.box.now;n=0;await k.S.closeLot(l,'ERKEN_IPTAL');let d=k.S._test.brain.all().at(-1);
  assert.equal(n>=3,true);assert.equal(d.netUsd,null);assert.ok(Math.abs(d.tahminiNetUsd-(-q-100*q*.001))<.01,d.tahminiNetUsd);assert.match(k.S.status().lastError,/kod -1021/);const z=k.S.status().zararSiniri.simdi;assert.ok(z.realized<0&&Math.abs(z.realized-d.tahminiNetUsd)<.01,JSON.stringify(z));
  let m=0;k=kur({side:'LONG',dolum:p=>{if(p.orderId)return[];if(m++===0)hata();const t=k.box.now;return[{id:1,orderId:1,side:'BUY',qty:String(l.qty),price:'100',realizedPnl:'0',commission:'0.1',time:t},{id:2,orderId:2,side:'SELL',qty:String(l.qty),price:'99',realizedPnl:'-3',commission:'0.1',time:t}]}});
  r=await k.ac();l=[...k.S._test.lots.values()][0];k.box.now+=30000;l.priceAt=k.box.now;m=0;await k.S.closeLot(l,'ERKEN_IPTAL');d=k.S._test.brain.all().at(-1);assert.equal(d.netUsd,-3.2);assert.equal(d.tahminiNetUsd,undefined);
});
