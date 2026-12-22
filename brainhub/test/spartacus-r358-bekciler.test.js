'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const Z=require('../zirve-bekcisi'),sp=require('../spartacus'),T0=Date.parse('2026-12-22T13:00:00Z'),DK=60000;
const src=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
// Sahte piyasa: r = R cinsinden fiyat, b = işlem yönünde vuran para payı. Giriş 100, 1R = %2.
function sahne(y,{dataDir=null,partialDone=false}={}){
  const st={now:T0,tr:[]},B=Z.createZirveBekcisi({dataDir,clock:()=>st.now}),lot={id:'L1',sym:'AUSDT',side:y>0?'LONG':'SHORT',status:'OPEN',entryPrice:100,slPct:.02,openedAt:T0-60000,bestPct:0,partialDone,stopPhase:'KORUMA'};
  const snap=r=>{const p=100*(1+y*r*.02);return{available:true,bid:p-.001,ask:p+.001,bookAsOf:st.now,_recentTrades30s:st.tr}};
  const git=(r,b=.5,ek={})=>{st.now+=500;const p=100*(1+y*r*.02);for(let i=0;i<4;i++)st.tr.push({at:st.now-i,price:p,quote:i<2?b*500:(1-b)*500,sign:i<2?y:-y});st.tr=st.tr.filter(t=>t.at>st.now-30000);const s=B.izle({lot,snap:{...snap(r),...ek},ordu:ek.ordu||null});lot.bestPct=Math.max(lot.bestPct,r*.02);lot.curPct=r*.02;lot.priceAt=st.now;return s;};
  return{st,B,lot,git,snap};
}
// MIRA örneği: hızlı çıkış, 1,2-1,4R rafında bekleme, sonra rafın kırılması
function mira(k){let s;for(let i=0;i<40;i++)s=k.git(i*.035,.65);for(let i=0;i<140;i++)s=k.git(1.28+.08*Math.sin(i/6),.5);return s;}
test('R358-1: raf kırılınca zirve hükmü çıkar; yarısı satılmış işlemde de, LONG ve SHORT aynı',()=>{
  const son={};for(const y of [1,-1])for(const partialDone of [false,true]){const k=sahne(y,{partialDone});assert.notEqual(mira(k).durum,'TEPE','raf sürerken satmaz');let s,adim=0;for(let r=1.2;r>.6;r-=.02){adim++;s=k.git(r,.25);if(s.durum==='TEPE')break;}
    assert.equal(s.durum,'TEPE');assert.ok(s.curR>=1,'kârın çoğu elde: '+s.curR);son[y+'/'+partialDone]=[s.neden,adim,[...s.donen].sort().join()];}
  assert.equal(new Set(Object.values(son).map(x=>JSON.stringify(x))).size,1,JSON.stringify(son));
});
test('R358-2: yükseliş sürerken satmaz, nefes hükmü en çok 60 sn stop erteler; küçük kârda zirve hükmü yok',()=>{
  const k=sahne(1);let s,nefes=0;for(let i=0;i<300;i++){s=k.git(i*.01,.7);assert.notEqual(s.durum,'TEPE',i+'');if(s.nefes)nefes++;}assert.ok(nefes>20&&nefes<=122,'nefes adımı '+nefes);assert.equal(s.nefes,false);
  const m=sahne(1);for(let i=0;i<40;i++)m.git(i*.007,.6);for(let i=0;i<60;i++){s=m.git(.28-i*.01,.2);assert.notEqual(s?.durum,'TEPE');}
});
test('R358-3: bayat fiyat, kapalı işlem ve kopan akış hüküm üretmez; verisi olmayan asker susar',()=>{
  const k=sahne(1);mira(k);k.st.now+=500;assert.equal(k.B.izle({lot:k.lot,snap:{...k.snap(1),bookAsOf:k.st.now-3001}}),null);assert.equal(k.B.izle({lot:k.lot,snap:{...k.snap(1),bookAsOf:null}}),null);
  assert.equal(k.B.izle({lot:{...k.lot,status:'CLOSING'},snap:k.snap(1)}),null);k.st.now+=11000;k.st.tr=[];const s=k.git(.9,.2);assert.equal(s.durum,'BEKLE');assert.ok(!s.donen.includes('RAF')&&!s.donen.includes('TAVAN'));
  const o=Z.bekciOylari({iz:[[T0,1]],trades:[],now:T0,y:1,slPct:.02,snap:{depth20Imbalance:null}}).oy;for(const id of ['DUVAR','DARBE','AKIS','HIZ','EMILIM','FARK','IGNE','RAF'])assert.equal(o[id],undefined,id);
  assert.ok(!Object.keys(Z.BEKCI_TR).includes('BTC'),'Top 3 BTC’ye bakmaz');
});
test('R358-4: her asker ulaşılabilir ve iki yönde ayna oy verir',()=>{
  const iz=[];for(let i=0;i<130;i++)iz.push([T0-65000+i*500,i<30?1+i*.01:i%20<10?1.0:1.24]);const t=(a,b,pay,p0,p1)=>Array.from({length:20},(_,i)=>({f:i/19,a,b,pay,p0,p1}));
  const kur=(y,d)=>{const tr=[];const ek=(bas,son,pay,g0,g1)=>{for(let i=0;i<20;i++){const f=i/19;tr.push({at:T0-bas+(bas-son)*f,price:100*(1+y*(g0+(g1-g0)*f)),quote:i%2?pay*200:(1-pay)*200,sign:i%2?y:-y});}};d(ek);return Z.bekciOylari({iz:[...iz,[T0,.6]],trades:tr,now:T0,y,slPct:.02,
    snap:{depth20Imbalance:-y*.4,level1Ofi:{windows:{'15s':{available:true,transitions:9,normalizedOfi:-y*.3}}}},ordu:{net:-y*.3,serden:{net:-y*.3},donanim:{net:0},karinca:null}}).oy;};
  const a=d=>{const L=kur(1,d),S=kur(-1,d);assert.deepEqual(L,S);return L;};
  const v=a(ek=>{ek(29900,15100,.8,0,.01);ek(14900,5100,.4,.01,.012);ek(4900,0,.3,.012,.009);});for(const id of ['TAVAN','RAF','HIZ','AKIS','DUVAR','IGNE','FARK','DARBE'])assert.equal(v[id],1,id+' '+JSON.stringify(v));
  assert.equal(a(ek=>{ek(29900,15100,.5,0,0);ek(14900,0,.7,0,0);}).EMILIM,1);void t;
});
test('R358-5: tahmin önce yazılır, 60 sn sonra notlanır; hep yanılan askerin sözü 0’a iner ve kayıt yeniden açılışta kalır',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zb-')),k=sahne(1,{dataDir:dir});
  for(let n=0;n<40;n++){for(let i=0;i<44;i++)k.git(1+n*.5,.2);k.st.now+=8000;for(let i=0;i<100;i++)k.git(1+(n+1)*.5,.5);} // akış ters, fiyat hep yükseliyor
  const a=k.B.status().askerler.find(x=>x.id==='AKIS');assert.ok(a.n>=20,a.n+'');assert.equal(a.isabetPct<=10,true,JSON.stringify(a));assert.equal(a.soz,0);
  k.B.kaydet(true);const C=Z.createZirveBekcisi({dataDir:dir,clock:()=>k.st.now});assert.equal(C._karne.AKIS.n,k.B._karne.AKIS.n);
  fs.writeFileSync(path.join(dir,'spartacus','zirve-bekcisi.json'),'{bozuk');assert.equal(Z.createZirveBekcisi({dataDir:dir})._karne.AKIS.n,0);
});
test('R358-5b: aynı anda çok işlem izlenirken hiçbirinin izi silinmez, bitenler temizlenir',()=>{
  let t=T0;const B=Z.createZirveBekcisi({clock:()=>t}),l=n=>({id:'L'+n,sym:'AUSDT',side:'LONG',status:'OPEN',entryPrice:100,slPct:.02,openedAt:T0,bestPct:0}),s=()=>({bid:99.9,ask:100.1,bookAsOf:t});
  for(let k=0;k<30;k++){t+=500;for(let n=0;n<60;n++)B.izle({lot:l(n),snap:s()});}assert.equal(B.oku('L0').tepeYasiSn>=14,true,'iz silinmiş');assert.equal(B.status().acik.length,60);
  t+=20000;B.izle({lot:l(99),snap:s()});assert.equal(B.status().acik.length,1);
});
test('R358-6: yarım hamle yalnız +0,20R görmüş, kâr kilidi olmayan işlemde −0,50R’de çalışır',()=>{
  const l=x=>({status:'OPEN',slPct:.02,bestPct:.006,curPct:-.0101,priceAt:T0,stopPhase:'KORUMA',...x}),f=x=>Z.yarimHamle(l(x),T0+100);
  assert.equal(f({}),true);assert.equal(f({curPct:-.0099}),false);assert.equal(f({bestPct:.0039}),false,'bunu erken iptal keser');assert.equal(f({partialDone:true}),false);assert.equal(f({stopPhase:'BASABAS'}),false);assert.equal(f({top6Model:{}}),false);
  assert.equal(f({priceAt:T0-6000}),false);assert.equal(f({curPct:null}),false);assert.equal(f({slPct:.008,bestPct:.002,curPct:-.0050}),false,'dar stopta en az %0,56');assert.equal(f({slPct:.008,bestPct:.002,curPct:-.0057}),true);
});
function kur(ayar={}){
  const box={now:T0,px:100,b:.5,tr:[],bekle:null,stopBekle:null},root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-r358-')),emir=[],iptal=[],stop=[];fs.mkdirSync(path.join(root,'data','spartacus'),{recursive:true});
  sp.writeConfig(root,{commanderScan:true,test:false,live:true,committeeEnabled:false,jevEnabled:false,hilalSaldiri:true,marginQuote:30,leverage:12,maxPositions:1,...ayar});
  for(const f of fs.readdirSync(path.join(root,'config'))){const y=path.join(root,'config',f),c=JSON.parse(fs.readFileSync(y,'utf8'));if(c.liveAt){c.liveAt=new Date(T0-DK).toISOString();fs.writeFileSync(y,JSON.stringify(c));}}
  const kitap=()=>({bid:box.px-.005,ask:box.px+.005,bq:500,aq:500,receivedAt:box.now,exchangeAt:box.now-20});let miktar=0,no=900;const mum=(n,ms)=>Array.from({length:n},(_,i)=>({open:100,high:100.2,low:99.8,close:100,volume:1000,openTime:box.now-(n-i)*ms,closeTime:box.now-(n-i-1)*ms-1}));
  const snap=()=>({available:true,symbol:'AUSDT',...kitap(),asOf:box.now-20,bookAsOf:box.now-20,ageMs:20,bookAgeMs:20,orderFlow:{windows:{}},_recentTrades30s:box.tr});
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>box.now,autoTimers:false,testMode:()=>false,armed:()=>true,credentials:()=>({apiKey:'UYDURMA',apiSecret:'UYDURMA'}),
    fetchUniverse:async()=>[{symbol:'AUSDT',tier:'TOP6',rank:1,priceChangePercent:40,quoteVolume:9e7,lastPrice:100}],fetchFrames:async()=>({'1m':mum(60,DK),'5m':mum(60,5*DK)}),fetchBook:async()=>kitap(),streamSnapshotOf:snap,
    transport:{async _fetchJson(_m,ep,{params={}}={}){
      if(ep==='/fapi/v1/exchangeInfo')return{symbols:[{symbol:'AUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'0.01',minQty:'0.01'},{filterType:'PRICE_FILTER',tickSize:'0.01'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:params.symbol,brackets:[{notionalCap:50000,initialLeverage:25}]}];if(ep==='/fapi/v3/positionRisk')return miktar?[{symbol:'AUSDT',positionAmt:String(miktar),entryPrice:'100',positionSide:'BOTH'}]:[];if(ep==='/fapi/v1/leverage')return{symbol:params.symbol,leverage:Number(params.leverage)};
      if(ep==='/fapi/v1/order'&&params.side){emir.push(params);if(box.bekle&&params.newClientOrderId.startsWith('SPP'))await box.bekle;const q=Number(params.quantity)*(params.side==='BUY'?1:-1);miktar=Math.abs(miktar+q)<1e-9?0:miktar+q;return{symbol:params.symbol,orderId:++no,clientOrderId:params.newClientOrderId,status:'FILLED',executedQty:params.quantity,avgPrice:String(box.px)};}return{};},
      async placeRunnerStop(p){const id=++no;stop.push(id);if(box.stopBekle)await box.stopBekle;return{ok:true,algoId:id}},async cancelAlgoOrder(p){iptal.push(p.algoId);return{ok:true}}}});
  const ac=(side='LONG')=>S.openLot({cand:{sym:'AUSDT',side,setup:'JEV_COMMANDER_15M',lane:'TOP3_ARENA',top3Arena:true,px:100,stopPct:.02,targetPct:.08,hilalSaldiri:true,hilalEntry:{}},book:kitap()});
  const lot=()=>[...S._test.lots.values()][0],dur=()=>new Promise(q=>setTimeout(q,8));
  const git=async(r,b=.5)=>{const l=lot();if(!l)return;const y=l.side==='LONG'?1:-1;box.now+=500;box.px=100*(1+y*r*l.slPct);for(let i=0;i<4;i++)box.tr.push({at:box.now-i,price:box.px,quote:i<2?b*500:(1-b)*500,sign:i<2?y:-y});box.tr=box.tr.filter(t=>t.at>box.now-30000);
    l.priceAt=box.now;l.curPx=box.px;l.curPct=r*l.slPct;l.bestPct=Math.max(l.bestPct||0,l.curPct);S._test.cemberNobet();};
  return{S,box,emir,stop,iptal,ac,lot,git,dur};
}
const bitti=async k=>{for(let i=0;i<400&&k.lot()&&k.lot().status!=='OPEN';i++)await k.dur();};
const cik=async k=>{for(let i=0;i<40;i++)await k.git(i*.035,.65);for(let i=0;i<140;i++)await k.git(1.28+.08*Math.sin(i/6),.5);for(let r=1.2;r>.4&&k.lot();r-=.02){await k.git(r,.25);await k.dur();}await bitti(k);};
test('R358-7: gerçek yolda zirve bekçisi kalan miktarı satar ve nedeni kayda yazar; anahtar kapalıysa satmaz (LONG ve SHORT)',async()=>{
  for(const side of ['LONG','SHORT'])for(const acik of [true,false]){const k=kur({zirveBekcisi:acik}),r=await k.ac(side);assert.equal(r.ok,true,r.reason);const l=k.lot();assert.equal(l.hilalSaldiri,true);l.partialDone=true;const once=k.emir.length,q=l.qty;await cik(k);
    if(!acik){assert.equal(k.emir.length,once);assert.equal(k.S._test.lots.size,1);continue;}
    assert.equal(k.S._test.lots.size,0,'kapanmadı');assert.equal(k.emir.length,once+1);assert.equal(Number(k.emir.at(-1).quantity),q);assert.equal(k.emir.at(-1).side,side==='LONG'?'SELL':'BUY');
    const d=k.S._test.brain.all().at(-1);assert.equal(d.why,'ZIRVE_BEKCISI');assert.ok(d.bekci.curR>=1&&d.bekci.donen.length>=3,JSON.stringify(d.bekci));assert.equal(k.S.status().bekci.cikis.zirve,1);}
});
test('R358-8: yarım hamle gerçek yolda −0,50R’de kapatır; anahtar kapalıysa eski davranış',async()=>{
  for(const acik of [true,false]){const k=kur({zararBekcisi:acik});await k.ac();for(let i=0;i<20;i++)await k.git(.25,.5);for(let r=.2;r>-.56&&k.lot();r-=.05){await k.git(r,.5);await k.dur();}await bitti(k);
    assert.equal(k.S._test.lots.size,acik?0:1);if(acik){const d=k.S._test.brain.all().at(-1);assert.equal(d.why,'YARIM_HAMLE');assert.ok(d.bekci.curR>-.6&&d.bekci.curR<=-.5,d.bekci.curR+'');}}
});
test('R358-8b: asker çoğunluğu zararda "çöküyor" dese de işlem kapanmaz, hüküm yalnız ölçülür',async()=>{
  const k=kur();await k.ac();const n=k.emir.length;let gordu=0;k.S._test.hilalStore.akinciOku=()=>({net:-.5,serden:{net:-.4},donanim:{net:-.3},karinca:null});
  for(let i=0;i<90;i++)await k.git(.02*Math.sin(i),.62);for(let i=0;i<40;i++){await k.git(-.22-i*.005,.15);if(k.S._test.zirveBekcisi.oku(k.lot()?.id)?.durum==='COKUS')gordu++;await k.dur();}
  assert.ok(gordu>0,'hüküm hiç çıkmadı');assert.equal(k.emir.length,n);assert.equal(k.S._test.lots.size,1);assert.equal(k.S.status().bekci.cikis.zarar,0);assert.ok(k.S._test.zirveBekcisi._bekleyen.some(x=>x.hukum==='COKUS'));
});
test('R358-9: kısmi satış yoldayken bekçi ikinci satış göndermez; bitince kalan miktarı satar',async()=>{
  const k=kur();await k.ac();for(let i=0;i<40;i++)await k.git(i*.035,.65);for(let i=0;i<140;i++)await k.git(1.28+.08*Math.sin(i/6),.5);const l=k.lot(),q=l.qty,once=k.emir.length;let birak;k.box.bekle=new Promise(r=>birak=r);
  const p=k.S._test.partialTakeProfit(l,'OTO_KISMI_KAR');await k.dur();assert.equal(k.emir.length,once+1);assert.equal((await k.S._test.partialTakeProfit(l,'OTO_KISMI_KAR')).reason,'PARTIAL_IN_FLIGHT');
  for(let r=1.2;r>1;r-=.02){await k.git(r,.25);await k.dur();}assert.equal(k.emir.length,once+1,'yoldayken satmaz');birak();assert.equal((await p).ok,true);
  for(let r=1;r>.5&&k.lot();r-=.02){await k.git(r,.25);await k.dur();}await bitti(k);assert.equal(k.S._test.lots.size,0);assert.ok(Math.abs(Number(k.emir.at(-1).quantity)+Number(k.emir.at(-2).quantity)-q)<1e-9);
});
test('R358-9b: yarı satış karnesi satış anındaki asker sözünü yazar, satış kararını değiştirmez',async()=>{
  const sonuc={};for(const [ad,b] of [['suruyor',.75],['kararsiz',.5]]){const k=kur({zirveBekcisi:true});await k.ac();for(let i=0;i<44;i++)await k.git(i*.015,b);const l=k.lot(),z=k.S._test.zirveBekcisi.oku(l.id);l.bestPct=Math.max(l.bestPct,.65*l.slPct);
    const r=await k.S._test.partialTakeProfit(l,'ERKEN_KISMI_KAR');assert.equal(r.ok,true,r.reason);sonuc[ad]=[l.erkenKismi.bekci,z.durum];assert.equal(l.partialDone,true);}
  assert.deepEqual(sonuc.suruyor,['SURUYOR','NEFES']);assert.ok(['KARARSIZ','DONUYOR','SURUYOR'].includes(sonuc.kararsiz[0]));
  const y=kur().S.status().cikisGolge.erkenKismi.bekci;assert.deepEqual(Object.keys(y),['SURUYOR','KARARSIZ','DONUYOR']);assert.equal(y.SURUYOR.n,0);assert.match(src('spartacus.js'),/farkUsd, sonuc, bekci: l\.erkenKismi\.bekci \?\? null/);
});
test('R358-10: stop taşınırken işlem kapanırsa yeni stop sahipsiz kalmaz',async()=>{
  const k=kur();await k.ac();const l=k.lot(),eski=l.stopAlgoId;for(let i=0;i<30;i++)await k.git(i*.03,.6);let birak;k.box.stopBekle=new Promise(r=>birak=r);const p=k.S._test.moveStop(l,100.5,'BASABAS','DENEME');await k.dur();const yeni=k.stop.at(-1);
  await k.S.closeLot(l,'ZIRVE_BEKCISI');birak();const r=await p;assert.equal(r.ok,false);assert.equal(r.reason,'LOT_CLOSING_DURING_STOP_MOVE');assert.ok(k.iptal.includes(yeni)&&k.iptal.includes(eski),JSON.stringify({yeni,eski,i:k.iptal}));
});
test('R358-11: anahtarlar, Office ve kurulum listeleri bağlı',()=>{
  for(const f of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.match(src(f),/'zirve-bekcisi\.js'/);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cfg-'));assert.equal(sp.readConfig(root).zirveBekcisi,true);sp.writeConfig(root,{zirveBekcisi:false,zararBekcisi:false});assert.equal(sp.readConfig(root).zirveBekcisi,false);assert.equal(sp.readConfig(root).zararBekcisi,false);
  const o=src('office-dashboard/public/office.html'),s=src('server.js'),v=src('office-dashboard/office-server.js');for(const k of ['zirveBekcisi','zararBekcisi']){assert.ok(o.includes(`spSave({${k}:cfg.${k}===false})`));assert.equal(s.split(`'${k}'`).length,3);assert.ok(v.includes(`'${k}'`));}
  for(const w of ['ZIRVE_BEKCISI','ZARAR_BEKCISI','YARIM_HAMLE'])assert.match(o,new RegExp(w+":'"));assert.match(o,/id="spBekci"/);
});
