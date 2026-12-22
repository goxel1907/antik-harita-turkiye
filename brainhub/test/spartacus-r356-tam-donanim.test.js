'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const H=require('../hilal-saldiri'),sp=require('../spartacus');
const T0=Date.parse('2026-12-22T12:00:00Z');
const mum=(n,ms,px=100,r=.4)=>Array.from({length:n},(_,i)=>({open:px,high:px+r/2,low:px-r/2,close:px,volume:1000,openTime:T0-(n-i)*ms,closeTime:T0-(n-i-1)*ms-1}));
const frames={'1m':mum(60,6e4),'5m':mum(60,3e5)},snap=(px=100,b=.5,x={})=>({available:true,symbol:'AUSDT',bid:px-.005,ask:px+.005,ageMs:20,bookAgeMs:20,orderFlow:{windows:{'5s':{buyRatio:b,trades:20},'3s':{buyRatio:b,trades:9},'30s':{buyRatio:b,trades:50,priceMoveBps:20}},tradeClock:{fast:{complete:true,buyRatio:b,trades:20}}},...x});
const ters=y=>y==='LONG'?'SHORT':'LONG',i=(y,a,b)=>y==='LONG'?a:b;
// Canlıdaki gerçek alan adlarıyla kurulmuş paket; y yönünü gösterir
const paket=y=>({evidence:{agents:{mm:{spot:{state:'ALIGNED',spotBps:i(y,9,-9)},flow3s:i(y,.6,-.6),ofi3s:i(y,.3,-.3)}},positioningMatrix:{favorableSide:y},opportunity:{longScore:i(y,80,40),shortScore:i(y,40,80)},sameModeCases:{LONG:{thisSetupSide:{n:20,avgR:i(y,.4,.1)}},SHORT:{thisSetupSide:{n:20,avgR:i(y,.1,.4)}}}},
  core:{levelMap:{above:[{d:i(y,2,.3)}],below:[{d:i(y,-.3,-2)}]}},gx:{L:{checked:true,against:i(y,1,4)},S:{checked:true,against:i(y,4,1)}},sepet:{pick:y},gelecek:{LONG:i(y,.6,.4),SHORT:i(y,.4,.6)},liderEvidence:{p1RBirlesik:{LONG:i(y,.6,.4),SHORT:i(y,.4,.6)}},
  vpinAkis:{LONG:{sinyalYon:y},SHORT:{sinyalYon:y}},uzama:{[ters(y)]:{durum:'GEC_KOVALAMA'},[y]:{durum:'NORMAL'}},institutionalFootprint:{favorableSide:y},predatorTrap:{triggered:true,side:y},volatilePulse:{longPulse:i(y,70,30),shortPulse:i(y,30,70)},
  longFlow:{preEntry:{netEvidence:i(y,.5,-.5)}},shortFlow:{preEntry:{netEvidence:i(y,-.5,.5)},possibleLiquidityPulls:[]},executionContexts:[{side:'LONG',formationEvidence:{tf1m:{available:true,sweep:i(y,'LOW_SWEEP_RECLAIM','HIGH_SWEEP_REJECT'),pattern:'NONE'}}}],
  humanChart:{formations:[1,2].map(()=>({side:y,status:'CONFIRMED'})),orderBlocks:[{side:i(y,'BULL','BEAR'),near:true,broken:false}],fvg:[],fiboOte:{inLongOte:y==='LONG',inShortOte:y==='SHORT'},trendLines:[{kind:i(y,'UP_SUPPORT','DOWN_RESISTANCE'),active:true,broken:false,distancePct:.2}],paCore:{sweeps5m:{long:i(y,1,0),short:i(y,0,1)},range15PosPct:i(y,5,95),preMove:{state:'WATCH',direction:y}}},
  chartNow:{trends:{'1m':i(y,'UP','DOWN'),'3m':i(y,'UP','DOWN'),'5m':i(y,'UP','DOWN'),'15m':i(y,'UP','DOWN'),'1h':i(y,'UP','DOWN')}},deriv:{topTraderPosLS:i(y,2,1),globalAccLS:i(y,1,2),oi:{delta5mPct:.5},funding:{ratePct:i(y,-.05,.05)},modeledLiqDensity:{available:true,density:{aboveNear:i(y,.1,0),aboveMid:0,belowNear:i(y,0,.1),belowMid:0}}},
  kartalGoz:{passiveAbsorption:{horizonComparison:{regime:i(y,'AGGRESSIVE_SELL_ABSORBED_PRICE_UP','AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN')}}}});
const l2=y=>({localL2:{available:true,sequenceHealthy:true,ageMs:50,multiLevelOfi5s:i(y,.4,-.4),depthImbalance:i(y,.3,-.3)}});
test('R356-1: her donanım gerçek canlı alan adından okunur ve LONG/SHORT aynadır',()=>{
  for(const y of ['LONG','SHORT']){const r=H.donanimOku({snap:snap(100,i(y,.8,.2),l2(y)),frames,paket:paket(y)});
    assert.deepEqual(Object.keys(H.DONANIM_TR).filter(k=>!r.dolu.includes(k)),[],'boş kalan araç');
    assert.deepEqual(Object.keys(H.DONANIM_TR).filter(k=>k!=='DUVAR_KACTI'&&r.oy[k]!==y),[],y+' demeyen araç');}
});
test('R356-2: verisi olmayan araç susar; boş veri oy ya da dolu sayılmaz',()=>{
  const r=H.donanimOku({snap:snap(),frames:null,paket:{evidence:{agents:{mm:null},opportunity:{longScore:88,shortScore:0}},gx:{L:null,S:null},deriv:{oi:{delta5mPct:null},funding:{ratePct:null},topTraderPosLS:null}}});
  assert.deepEqual(r.oy,{});for(const k of ['GOXEL','SPOT','FIRSAT','FONLAMA_OI','BUYUK_OYUNCU','GELECEK','SEPET'])assert.ok(!r.dolu.includes(k),k);assert.deepEqual(H.donanimOku({}).oy,{});
  const sp1=score=>H.donanimOku({paket:{sepet:{pick:null,score}}}).oy.SEPET;assert.equal(sp1(1.4),'LONG');assert.equal(sp1(-1.4),'SHORT');assert.equal(sp1(.3),undefined);assert.equal(sp1(null),undefined);
});
test('R356-3: ağır donanım 60 sn taşınır, sonra düşer; hafif donanım her turda tazelenir',()=>{
  let t=T0;const S=H.createHilalStore({clock:()=>t}),o={sym:'AUSDT',snap:snap(),frames};const a=S.akinciIzle({...o,paket:paket('LONG')});
  assert.ok(a.donanim.nL>=20);assert.equal(H.donanimYonu(a.donanim),'LONG');assert.equal(S.status().donanim.toplam,Object.keys(H.DONANIM_TR).length);
  t+=30000;const b=S.akinciIzle({...o,chart:{paCore:{range15PosPct:95}}});assert.ok(b.donanim.askerL.includes('GOXEL'));assert.ok(b.donanim.askerS.includes('ARALIK'),'taze grafik eskisini ezer');
  t+=40000;const c=S.akinciIzle(o);assert.ok(!c.donanim.askerL.includes('GOXEL'),'70 sn eski paket taşınmaz');
});
test('R356-4: asker sözünü donanımın yönüne göre tartar ve iki durumu ayrı öğrenir; kayıt yeniden açılışta kalır',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dn-'));let t=T0;const B=H.createAkinciBirligi({dataDir:dir,clock:()=>t,takim:'SERDEN'});
  assert.ok(B.agirlik('SON20','uyum')>B.agirlik('SON20')&&B.agirlik('SON20')>B.agirlik('SON20','ters'));
  for(let n=0;n<30;n++){t+=61000;B.izle({sym:'AUSDT',snap:snap(100,.8),frames,donanimYon:'LONG'});t+=1000;B.izle({sym:'AUSDT',snap:snap(99,.5),frames});} // donanım desteklese de hep yanıldı
  const k=B._karne.SON20;assert.equal(k.n,30);assert.equal(k.uyum.length,30);assert.equal(k.ters.length,0);assert.equal(B.agirlik('SON20','uyum'),0);assert.ok(B.agirlik('SON20','uyum')<=B.agirlik('SON20'));
  t+=20000;B.izle({sym:'AUSDT',snap:snap(100,.8),frames});B.kaydet(true);const C=H.createAkinciBirligi({dataDir:dir,clock:()=>t,takim:'SERDEN'});assert.equal(C._karne.SON20.uyum.length,k.uyum.length);
});
test('R356-5: eski karne dosyası (uyum/ters yok) sorunsuz okunur',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dn2-'));fs.mkdirSync(path.join(dir,'spartacus'));fs.writeFileSync(path.join(dir,'spartacus','hilal-serden.json'),JSON.stringify({karne:{SON20:{n:3,dogru:2,sonuc:[1,1,0]}}}));
  const B=H.createAkinciBirligi({dataDir:dir,takim:'SERDEN'});assert.equal(B._karne.SON20.n,3);assert.deepEqual(B._karne.SON20.uyum,[]);assert.ok(B.agirlik('SON20','uyum')>0);
});
test('R356-6: üç taze birlik birlikte en çok ±1 kanat eder',()=>{
  const d={nL:12,nS:1,net:.7},s={nL:5,nS:0,net:.7},k={cember:{sinyal:{side:'LONG'}}};assert.deepEqual(H.taarruzSayim(s,k,d),{LONG:1,SHORT:-1});assert.deepEqual(H.taarruzSayim(null,null,d),{LONG:1,SHORT:-1});
  assert.deepEqual(H.taarruzSayim(null,k,{nL:1,nS:12,net:-.7}),{LONG:0,SHORT:0});assert.equal(H.donanimSayim({nL:4,nS:0,net:.7}),0);
});
test('R356-7: kopuk donanımlar kanatlara bağlandı: Goxel, Sepet, geç kovalama, aralık yeri, 1 dk mum, derin defter, Kartal Göz',()=>{
  const A=x=>H.evalArkaSarkmaAvciAlfa({frames:{},...x}).p1R,bos=A({});
  assert.ok(A({gx:paket('LONG').gx}).LONG>bos.LONG);assert.ok(A({gx:paket('SHORT').gx}).SHORT>bos.SHORT);assert.ok(A({sepet:{pick:'SHORT'}}).SHORT>bos.SHORT);assert.ok(A({uzama:{LONG:{durum:'GEC_KOVALAMA'}}}).LONG<bos.LONG);
  const S=x=>H.evalSolKanat7TfSmc({plans:[],...x}).p1R,sb=S({});assert.ok(S({humanChart:{paCore:{range15PosPct:95}}}).LONG<sb.LONG);assert.ok(S({humanChart:{paCore:{range15PosPct:5}}}).SHORT<sb.SHORT);
  assert.ok(S({executionContexts:[{side:'LONG',formationEvidence:{tf1m:{sweep:'LOW_SWEEP_RECLAIM'}}}]}).LONG>sb.LONG);
  const M=x=>H.evalSagKanatMikroL2(x),mb=M({snap:snap()});assert.ok(M({snap:snap(100,.5,l2('LONG'))}).p1R.LONG>mb.p1R.LONG);
  const kg=a=>({windows:{'30s':{valid:true,state:'BUY_PRICE_PROGRESS',buyRatio:.8,trades:40,ageMs:a}}});assert.equal(M({snap:snap(100,.5),kartalGoz:kg(500)}).flow30sBuyRatio,.8);assert.equal(M({snap:snap(100,.5),kartalGoz:kg(4500)}).flow30sBuyRatio,.5,'eski Kartal Göz akışı canlı akışın yerine geçmez');
  assert.equal(H.evalSolKanat7TfSmc({plans:[],humanChart:{paCore:{range15PosPct:99}}}).veto.LONG,null,'yeni veto yok');
});
const lot=y=>({sym:'AUSDT',side:y,status:'OPEN',openedAt:T0-5000}),birlik=(y,x={})=>({net:i(y,.3,-.3),serden:{net:i(y,.3,-.3)},donanim:null,karinca:{cember:{sinyal:{sym:'AUSDT',side:y,tip:'KARSI',id:7,at:T0-500}}},...x});
test('R356-8: açık işleme ters darbe + ordunun ters yönde birleşmesi çıkış verir; eksik şartta vermez',()=>{
  for(const y of ['LONG','SHORT']){const a={lot:lot(ters(y)),akinci:birlik(y),snap:snap(100,i(y,.8,.2)),now:T0};assert.equal(H.karsiDarbe(a).side,y);
    for(const [ad,x] of [['aynı yön',{lot:lot(y)}],['akış döndü',{snap:snap(100,.5)}],['ordu birleşmedi',{akinci:birlik(y,{net:0,serden:null})}],['işlemden eski darbe',{lot:{...lot(ters(y)),openedAt:T0}}],['bayat hüküm',{now:T0+9000}],['uyuyan teknik',{akinci:birlik(y,{karinca:{uyanik:false,cember:birlik(y).karinca.cember}})}],['kapanan işlem',{lot:{...lot(ters(y)),status:'CLOSING'}}],['başka coin',{lot:{...lot(ters(y)),sym:'BUSDT'}}]])assert.equal(H.karsiDarbe({...a,...x}),null,ad);}
});
test('R356-9: karşı darbe çıkışının doğruluğu 5 dk sonraki canlı fiyatla ölçülür',()=>{
  let t=T0;const S=H.createHilalStore({clock:()=>t});S.karsiKaydet({sym:'AUSDT',side:'SHORT',px:100,tip:'KARSI',eski:'LONG'});t+=200000;S.cemberIzle({sym:'AUSDT',snap:snap(98),frames});assert.equal(S.status().karsi.n,0);
  t+=101000;S.cemberIzle({sym:'AUSDT',snap:snap(99),frames});assert.deepEqual(S.status().karsi,{cikis:1,n:1,isabet:1,toplamPct:1});
});
test('R356-10: okunamayan akış %0 alış sayılmaz; sahte SHORT dönüşü ve LONG engeli üretmez (Kural H.3)',()=>{
  const src=fs.readFileSync(path.join(__dirname,'..','spartacus.js'),'utf8');
  for(const f of ['computeInstitutionalFootprint','computePositioningTrapMatrix']){const b=src.slice(src.indexOf('function '+f));assert.match(b.slice(0,900),/const finite = numOrNull;/,f);}
  assert.match(src,/const flow30BuyPct = numOrNull\(/);assert.match(src,/const flow120BuyPct = numOrNull\(/);
});
// Gerçek emir yolu, uydurma borsa ve uydurma anahtar
function kur({sonSn=60,yon='LONG',why='STOP',netUsd=-4,hilal=true}={}){
  const box={now:T0,px:100,b:.5},root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-r356-')),d=path.join(root,'data','spartacus'),emir=[];fs.mkdirSync(d,{recursive:true});
  sp.writeConfig(root,{commanderScan:true,test:false,live:true,committeeEnabled:false,jevEnabled:false,hilalSaldiri:hilal,marginQuote:30,leverage:12,maxPositions:1});
  if(sonSn!==null)fs.writeFileSync(path.join(d,'spartacus-lessons.json'),JSON.stringify([{id:'s1',mode:'LIVE',sym:'AUSDT',side:yon,setup:'JEV_COMMANDER_15M',lane:'TOP3_ARENA',top3Arena:true,why,fillsVerified:true,netUsd,rMultiple:-1,exitAt:new Date(T0-sonSn*1000).toISOString()}]));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>box.now,autoTimers:false,testMode:()=>false,armed:()=>true,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),
    fetchUniverse:async()=>[{symbol:'AUSDT',tier:'TOP6',rank:1,priceChangePercent:40,quoteVolume:9e7,lastPrice:100}],fetchFrames:async()=>frames,fetchBook:async()=>({bid:box.px-.01,ask:box.px+.01,bq:500,aq:500,receivedAt:box.now,exchangeAt:box.now-50}),
    streamSnapshotOf:s=>s==='AUSDT'?{...snap(box.px,box.b),asOf:box.now-20,bookAsOf:box.now-20,cvdAsOf:box.now-20,_recentTrades30s:[]}:null,
    transport:{async _fetchJson(_m,ep,{params={}}={}){
      if(ep==='/fapi/v1/exchangeInfo')return{symbols:[{symbol:'AUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'0.01',minQty:'0.01'},{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
      if(ep==='/fapi/v1/userTrades')return[];
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:params.symbol,brackets:[{notionalCap:50000,initialLeverage:25}]}];if(ep==='/fapi/v3/positionRisk')return[];if(ep==='/fapi/v1/leverage')return{symbol:params.symbol,leverage:Number(params.leverage)};
      if(ep==='/fapi/v1/order'){emir.push(params);return{symbol:params.symbol,clientOrderId:params.newClientOrderId,status:'FILLED',executedQty:params.quantity,avgPrice:String(box.px)};}return{};},async placeRunnerStop(){return{ok:true,algoId:901}},async cancelAlgoOrder(){return{ok:true}}}});
  return{S,box,emir,ac:side=>S.openLot({cand:{sym:'AUSDT',side,setup:'JEV_COMMANDER_15M',lane:'TOP3_ARENA',top3Arena:true,px:box.px,stopPct:.015,targetPct:.06},book:{bid:box.px-.01,ask:box.px+.01,bq:500,aq:500}}),lot:()=>[...S._test.lots.values()][0]};
}
test('R356-11: stoptan sonra savaş durmaz: ters yön hemen, aynı yön 20 sn sonra açılır; eski kural etiketi yazılır',async()=>{
  let k=kur({sonSn:2}),r=await k.ac('SHORT');assert.equal(r.ok,true,r.reason);assert.deepEqual(k.lot().eskiBekleme,{yon:'TERS',eskiDk:12,gecenSn:2});assert.equal(k.S._test.telemetry.beklemesizGiris,1);
  k=kur({sonSn:12});r=await k.ac('LONG');assert.equal(r.reason,'SPARTACUS_COOLDOWN');k=kur({sonSn:25});r=await k.ac('LONG');assert.equal(r.ok,true,r.reason);assert.equal(k.lot().eskiBekleme.yon,'AYNI');assert.equal(k.lot().eskiBekleme.eskiDk,30);
});
test('R356-12: Hilal kapalıyken eski süreler; kullanıcının elle kapattığı zararda aynı yön 3 dk bekler',async()=>{
  let k=kur({sonSn:60,hilal:false}),r=await k.ac('LONG');assert.equal(r.reason,'SPARTACUS_COOLDOWN');k=kur({sonSn:300,hilal:false});r=await k.ac('SHORT');assert.equal(r.reason,'SPARTACUS_COOLDOWN');
  for(const [y,ok] of [['LONG',false],['SHORT',true]]){k=kur({sonSn:null});r=await k.ac('LONG');assert.equal(r.ok,true,r.reason);const l=k.lot();k.box.now+=60000;k.box.px=99.8;l.priceAt=k.box.now;l.curPx=99.8;await k.S.closeLot(l,'EXTERNAL_UNKNOWN');assert.equal(k.S._test.lots.size,0);k.box.now+=60000;r=await k.ac(y);assert.equal(r.ok,ok,y+' '+r.reason);if(!ok)assert.equal(r.reason,'SPARTACUS_COOLDOWN');}
});
test('R356-13: gerçek yolda ters darbe açık LONG işlemi kapatır, sonuç kaydına yazılır ve ters yön hemen açılabilir',async()=>{
  const k=kur({sonSn:null});await k.S.top3ArenaTick();let r=await k.ac('LONG');assert.equal(r.ok,true,r.reason);const l=k.lot();l.hilalSaldiri=true;const N=k.S._test.cemberNobet,hs=k.S._test.hilalStore,once=k.emir.length;
  const git=async(px,b)=>{k.box.now+=500;k.box.px=px;k.box.b=b;l.priceAt=k.box.now;l.curPx=px;hs.akinciIzle({sym:'AUSDT',snap:snap(px,b),frames});N();await new Promise(q=>setImmediate(q));};
  for(let n=0;n<6;n++)await git(100,.5);for(let n=1;n<=8;n++)await git(100+n*.1,.85);assert.equal(k.emir.length,once,'lehte darbe işlemi kapatmaz');
  hs.akinciOku=()=>({...birlik('SHORT'),karinca:{cember:{sinyal:{sym:'AUSDT',side:'SHORT',tip:'KARSI',id:9,at:k.box.now}}}});await git(100.2,.1);for(let n=0;n<20;n++)await new Promise(q=>setTimeout(q,5));
  assert.equal(k.emir.length,once+1);assert.equal(k.emir.at(-1).side,'SELL');assert.equal(k.S._test.lots.size,0);assert.equal(hs.status().karsi.cikis,1);
  const d=k.S._test.brain.all().at(-1);assert.equal(d.why,'HILAL_KARSI_DARBE');k.box.now+=1000;r=await k.ac('SHORT');assert.equal(r.ok,true,r.reason);
});
