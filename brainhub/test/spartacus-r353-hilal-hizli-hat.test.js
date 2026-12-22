'use strict';
// R2544.354 HİLAL HIZLI HAT + AKINCI BİRLİĞİ doğrulama testleri
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const H=require('../hilal-saldiri'),sp=require('../spartacus');
const T0=Date.parse('2026-12-22T01:00:10Z');
const mum=(n,px,adim,tf,son=T0)=>{const o=[],k=Math.floor((son-1)/tf)*tf-1;for(let i=n-1;i>=0;i--){const c=px*(1+adim);o.push({openTime:k-i*tf-tf+1,closeTime:k-i*tf,open:px,high:Math.max(px,c)*1.0018,low:Math.min(px,c)*.9982,close:c,volume:12000+(n-i)*350});px=c}return o};
const boga=()=>{const c=mum(55,1,.0008,6e4),px=c.at(-1).high*1.002;return{px,frames:{'1m':c,'3m':mum(55,.98,.0012,18e4),'5m':mum(55,.97,.0015,3e5)},snap:{bid:px*.9999,ask:px*1.0001,ageMs:40,ofi:.45,orderFlow:{windows:{'30s':{buyRatio:.78,trades:55,moveBps:22},'3s':{buyRatio:.99,trades:12}}}}}};
const ayna=x=>{const f=a=>a.map(c=>({...c,open:1/c.open,high:1/c.low,low:1/c.high,close:1/c.close}));return{px:1/x.px,frames:Object.fromEntries(Object.entries(x.frames).map(([k,v])=>[k,f(v)])),snap:{bid:1/x.snap.ask,ask:1/x.snap.bid,ageMs:40,ofi:-x.snap.ofi,orderFlow:{windows:{'30s':{buyRatio:.22,trades:55,moveBps:-22},'3s':{buyRatio:.01,trades:12}}}}}};

test('R353-1: akıncı oyları iki yönde simetrik, veri yoksa susar',()=>{
  const b=boga(),L=H.akinciOylari(b).oy,S=H.akinciOylari(ayna(b)).oy;
  assert.ok(Object.keys(L).length>=4,JSON.stringify(L));assert.ok(Object.values(L).every(v=>v==='LONG'));
  assert.deepEqual(Object.keys(S).sort(),Object.keys(L).sort());assert.ok(Object.values(S).every(v=>v==='SHORT'));
  assert.deepEqual(H.akinciOylari({}).oy,{});
});
test('R353-2: söz hakkı yalnız sonradan gelen canlı fiyatla değişir; yanılan uyur, ölçülür, geri döner; kayıt kalıcı',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ak-'));let t=T0;const A=H.createAkinciBirligi({dataDir:dir,clock:()=>t}),b=boga();
  const kay=(o,k)=>({...o.snap,bid:o.snap.bid*k,ask:o.snap.ask*k});
  A.izle({sym:'AUSDT',...b});assert.equal(A._karne.HIZ.n,0,'oy anında sonuç yazılmaz');assert.equal(A.agirlik('HIZ'),1);
  for(let i=0;i<40;i++){t+=2000;A.izle({sym:'AUSDT',snap:kay(b,.97),frames:b.frames});t+=61000;A.izle({sym:'AUSDT',...b});}
  assert.ok(A._karne.HIZ.n>=30);assert.equal(A.agirlik('HIZ'),0,'sürekli yanılan askerin sözü biter');
  const n=A._karne.HIZ.n;for(let i=0;i<150;i++){t+=2000;A.izle({sym:'AUSDT',snap:kay(b,1.04),frames:b.frames});t+=61000;A.izle({sym:'AUSDT',...b});if(A._karne.HIZ.n>n+140)break}
  assert.ok(A._karne.HIZ.n>n,'uyurken ölçüm sürer');
  A.kaydet(true);const B=H.createAkinciBirligi({dataDir:dir,clock:()=>t});assert.deepEqual(B._karne,A._karne);
  fs.writeFileSync(path.join(dir,'spartacus','hilal-akinci.json'),'{bozuk');assert.equal(H.createAkinciBirligi({dataDir:dir}).agirlik('HIZ'),1);
});
test('R353-3: listeden çıkan coinin tahmini sayılmaz, bayat defterle oy yazılmaz',()=>{
  let t=T0;const A=H.createAkinciBirligi({clock:()=>t}),b=boga();A.izle({sym:'AUSDT',...b});assert.ok(A._bekleyen.length>0);
  t+=H.AKINCI.sureMs+61000;A.izle({sym:'BUSDT',...b,snap:{...b.snap}});assert.equal(A._bekleyen.filter(x=>x.sym==='AUSDT').length,0);assert.equal(A._karne.HIZ.n,0);
  assert.equal(A.izle({sym:'CUSDT',...b,snap:{...b.snap,ageMs:9000}}),null);
});
test('R353-4: koçbaşı yalnız akış duvarı zorlarken geçer; akış ters ya da zayıfsa duvar kalır',()=>{
  const g=(side,b,s,tr=40,k=3)=>H.kocbasiGecer({side,f30:{valid:true,buyRatio:b,trades:tr},f3:{valid:true,signed:s},kanat:k});
  assert.equal(g('LONG',.62,.35),true);assert.equal(g('SHORT',.38,-.35),true);
  for(const x of [['LONG',.55,.5],['LONG',.7,.1],['LONG',.7,.5,8],['LONG',.7,.5,40,2],['SHORT',.62,.35]])assert.equal(g(...x),false,JSON.stringify(x));
  assert.equal(H.kocbasiGecer({side:'LONG',f30:null,f3:null,kanat:4}),false);
  const b=boga(),px=b.px,ortak={sym:'AUSDT',uRow:{rank:1},frames:b.frames,snap:b.snap,book:{bid:b.snap.bid,ask:b.snap.ask,receivedAt:T0},now:T0,plans:[{side:'LONG',px,stopPx:px*.98,stopPct:.02,opposingWallR:.1}]};
  const zor=H.evaluateHilalEntry(ortak);assert.equal(zor.decision,'APPROVE',zor.reason);assert.equal(zor.hilalMeta.kocbasi,true);
  const zayif=H.evaluateHilalEntry({...ortak,snap:{...b.snap,orderFlow:{windows:{'30s':{buyRatio:.78,trades:55},'3s':{buyRatio:.5,trades:9}}}}});assert.equal(zayif.reason,'HILAL_IMMEDIATE_OPPOSING_BARRIER');
  const stres=H.evaluateHilalEntry({...ortak,review350:{stopExecutionStress:{LONG:{stressLevel:'EXTREME'}}}});assert.equal(stres.decision,'WAIT','aşırı stop stresi koçbaşıyla aşılmaz');
});
test('R353-5: susan akıncı öbür kanatları seyreltmez',()=>{
  const b=boga(),px=b.px,o={sym:'AUSDT',uRow:{rank:1},frames:b.frames,snap:b.snap,book:{bid:b.snap.bid,ask:b.snap.ask,receivedAt:T0},now:T0,plans:[{side:'LONG',px,stopPx:px*.98,stopPct:.02,opposingWallR:3}]};
  const a=H.evaluateHilalEntry(o),c=H.evaluateHilalEntry({...o,akinci:{nL:1,nS:0,net:.3,p1R:{LONG:.53,SHORT:.47},askerL:['HIZ'],askerS:[]}});assert.equal(a.p1R,c.p1R);assert.equal(a.hilalMeta.wingCount,4);
  const d=H.evaluateHilalEntry({...o,akinci:{nL:5,nS:0,net:.7,longWarriors:5,shortWarriors:0,p1R:{LONG:.584,SHORT:.416},askerL:['HIZ'],askerS:[]}});assert.equal(d.hilalMeta.wingCount,5);
});
test('R353-6: 22.12 BMT zirvesi gerçek işlemlerden okunur; tek baskı, eski işlem ve karşı taraf sayılmaz',()=>{
  const l={side:'LONG',entryPrice:.0195,openedAt:1000,slPct:.02637},t=(at,price,quote,sign)=>({at,price,quote,sign});
  const z=sp.islemdenZirvePct(l,[t(2000,.01971,900,-1),t(2100,.01971,979,-1),t(2200,.01973,5000,1),t(900,.0199,9999,-1)]);
  assert.equal(z.px,.01971);assert.ok(z.pct/l.slPct>.40&&z.pct/l.slPct<.42);
  assert.equal(sp.islemdenZirvePct(l,[t(2000,.03,9000,-1)]),null);assert.equal(sp.islemdenZirvePct(l,null),null);
  const s=sp.islemdenZirvePct({...l,side:'SHORT'},[t(2000,.0190,600,1),t(2001,.0191,600,1),t(2002,.018,9000,-1)]);assert.equal(s.px,.0191);
});
function kur({karar,gecikme=0}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r353-'));const st={now:T0,karar:0,emir:[],sira:[]};
  const f={'1m':mum(55,1,.0008,6e4),'3m':mum(55,.98,.0012,18e4),'5m':mum(55,.97,.0015,3e5),'15m':mum(55,.95,.002,9e5),'30m':mum(55,.92,.0025,18e5),'1h':mum(55,.9,.003,36e5),'4h':mum(55,.85,.004,144e5)};
  const o={requestAt:T0-35,observedAt:T0-20};f.observations={'1m':o,'3m':o,'5m':o,'15m':o};const px=f['1m'].at(-1).close,h=px*.0002,bek=()=>new Promise(r=>setTimeout(r,gecikme));
  const cek=tf=>({available:true,asOf:f[tf].at(-1).closeTime,closedCandle:f[tf].at(-1),fresh:true,ageMs:20,candles:f[tf]});
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>st.now,autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>({apiKey:'TESTKEY',apiSecret:'TESTSECRET'}),
    fetchUniverse:async()=>[{symbol:'HOMEUSDT',tier:'TOP6',rank:1,priceChangePercent:48.2,quoteVolume:120e6,lastPrice:px}],
    fetchBook:async()=>({bid:px-h,ask:px+h,bq:5e4,aq:5e4,receivedAt:st.now-20,exchangeAt:st.now-30}),fetchFrames:async()=>f,
    derivativesOf:async()=>({available:true,oi:{delta5mPct:.35},funding:{ratePct:-.04}}),
    streamSnapshotOf:sym=>({symbol:sym,available:true,bid:px-h,ask:px+h,ageMs:40,asOf:st.now-40,bookAsOf:st.now-40,bookReceivedAt:st.now-30,cvdAsOf:st.now-30,cvdAgeMs:30,ofi:.45,flow3s:.72,orderFlow:{windows:{'30s':{buyRatio:.78,trades:55,moveBps:22},'3s':{buyRatio:.85,trades:12}}}}),
    commanderMarket:async sym=>{st.sira.push('piyasa+');await bek();st.sira.push('piyasa-');return{symbol:sym,coreFrames:{'5m':cek('5m'),'15m':cek('15m')},timingFrames:{'1m':cek('1m'),'3m':cek('3m')},levelMap:{levels:[]}}},
    commanderTradeFlow:async()=>{st.sira.push('akis+');await bek();st.sira.push('akis-');return{available:true,ageMs:50,windows:{'30s':{buyPct:78,trades:55,moveBps:22},'3s':{buyPct:85,trades:12}}}},
    microstructureOf:async()=>({state:'CONTINUATION_SUPPORT',l2DepthUsd:8e4}),symInfo:async()=>({tickSize:px*1e-4,instrument:{tickSize:px*1e-4}}),
    transport:{async _fetchJson(_m,ep,{params={}}={}){if(ep==='/fapi/v1/exchangeInfo')return{symbols:[{symbol:'HOMEUSDT',filters:[{filterType:'LOT_SIZE',stepSize:'1',minQty:'1'},{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'MIN_NOTIONAL',notional:'5'}]}]};
      if(ep==='/fapi/v1/leverageBracket')return[{symbol:params.symbol,brackets:[{notionalCap:5e4,initialLeverage:25}]}];if(ep==='/fapi/v1/leverage')return{symbol:params.symbol,leverage:Number(params.leverage)};
      if(ep==='/fapi/v3/positionRisk')return st.emir.length?[{symbol:'HOMEUSDT',positionSide:'BOTH',positionAmt:String(st.emir[0].quantity)}]:[];
      if(ep==='/fapi/v1/order'){st.emir.push(params);return{orderId:9001,symbol:params.symbol,clientOrderId:params.newClientOrderId,status:'FILLED',executedQty:params.quantity,avgPrice:String(px+h)}}return{}},
      async placeRunnerStop(){return{ok:true,algoId:7001}},async cancelAlgoOrder(){return{ok:true}}}});
  S.setConfig({test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,marginQuote:30,leverage:12,maxPositions:1,maxSpreadBps:12});
  const asil=H.evaluateHilalEntry;if(karar)H.evaluateHilalEntry=a=>{st.karar++;return karar(a,asil)};
  return{S,st,geri:()=>{H.evaluateHilalEntry=asil}};
}
test('R353-7: "bekle" kararı coini 45-90 sn değil 8 sn kilitler; sonra ordu yeniden saldırır ve açar',async()=>{
  let bekle=true;const k=kur({karar:(a,asil)=>bekle?{...asil({...a,plans:[]}),hilalMeta:{veto:null}}:asil(a)});
  try{
    await k.S.top3ArenaTick();assert.equal(k.st.karar,1);assert.equal(k.S.status().open.length,0);
    k.st.now+=4000;await k.S.top3ArenaTick();assert.equal(k.st.karar,1,'8 sn dolmadan tekrar yok');
    bekle=false;k.st.now+=5000;await k.S.top3ArenaTick();assert.equal(k.st.karar,2,'9. saniyede yeniden inceleme');
    const s=k.S.status();assert.equal(s.open.length,1,JSON.stringify(s.telemetry.blocked));assert.equal(s.open[0].marginQuote,30);assert.ok(s.open[0].leverage>=10);
    assert.equal(s.hilal.sonuc.acilan,1);assert.equal(s.hilal.akinci.askerler.length,12);
  }finally{k.geri()}
});
test('R353-8: işlem akışı piyasa çekirdeğini beklemeden başlar; iki okuma üst üste değil yan yana sürer',async()=>{
  const k=kur({gecikme:300});try{await k.S.top3ArenaTick();const q=k.st.sira,i=x=>{const n=q.indexOf(x);assert.ok(n>=0,x+' yok: '+q.join());return n;};
    // Saatle değil sırayla denetlenir (yoğun bilgisayarda süre uzar): ikisi de, öbürü bitmeden başlamış olmalı.
    assert.ok(i('akis+')<i('piyasa-')&&i('piyasa+')<i('akis-'),q.join());assert.equal(k.S.status().open.length,1);}finally{k.geri()}
});
test('R353-9: açılmayan onayın nedeni yazılır; Hilal kapalıyken eski 45 sn kuralı aynen durur',()=>{
  const st=H.createHilalStore({clock:()=>T0});st.recordSonuc({sym:'AUSDT',side:'LONG',acildi:false,neden:'SPARTACUS_SPREAD_TOO_WIDE'});st.recordSonuc({sym:'AUSDT',side:'LONG',acildi:true});
  const s=st.status({cfg:{}}).sonuc;assert.deepEqual([s.acilan,s.acilmayan,s.neden.SPARTACUS_SPREAD_TOO_WIDE,s.son[0].sym],[1,1,1,'AUSDT']);
  const src=fs.readFileSync(path.join(__dirname,'../spartacus.js'),'utf8');assert.match(src,/if \(prevTrig\.hilalBekle && cfg\.hilalSaldiri\)[^\n]*\n\s*if \(nowTs - prevTrig\.at < 45000\) return true;/);
  assert.match(src,/sameSideStop \? 1800e3 : \(oppSideStop \? 720e3 : \(hilalKarli \? HILAL_HIZ\.karliSogumaMs/,'stop soğuması kârlı kapanıştan önce gelir');
});
test('R353-10: defter baskısı canlı akışın gerçek alanından okunur (R351-R352 olmayan combinedBook alanını okuyordu)',()=>{
  
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname,'../kartal-goz.js'),'utf8'),/combinedBook/,'canlı KARTAL GÖZ bu alanı hiç üretmez');
  assert.equal(H.defterOfi({subMinute:{l1Ofi:{valid:true,ofi5s:.6,ofi15s:.2}}}),.6);
  assert.equal(H.defterOfi({subMinute:{l1Ofi:{valid:true,ofi5s:null,ofi15s:-.3}}}),-.3);
  assert.equal(H.defterOfi({subMinute:{l1Ofi:{valid:false,ofi5s:.6}}}),null,'geçersiz veri sayılmaz');
  const w={available:true,transitions:9,coverageMs:4000,normalizedOfi:.5};
  assert.equal(H.defterOfi(null,{ageMs:50,level1Ofi:{windows:{'5s':w}}}),.5);
  assert.equal(H.defterOfi(null,{ageMs:9000,level1Ofi:{windows:{'5s':w}}}),null,'bayat defter sayılmaz');
  assert.equal(H.defterOfi(null,{ageMs:50,level1Ofi:{windows:{'5s':{...w,normalizedOfi:7}}}}),null);
  const b=boga(),oy=H.akinciOylari({...b,snap:{...b.snap,ofi:undefined},kartalGoz:{subMinute:{l1Ofi:{valid:true,ofi5s:-.5}}}}).oy;assert.equal(oy.DEFTER,'SHORT');
});
test('R353-11: emilim ve tasfiye canlı alanlardan okunur; duvar çekilmesi yalnız gölgede işaretlenir, girişi durdurmaz',()=>{
  const kg=fs.readFileSync(path.join(__dirname,'../kartal-goz.js'),'utf8');assert.doesNotMatch(kg,/absorption350/);assert.match(kg,/horizonComparison: \{/);assert.match(kg,/AGGRESSIVE_SELL_ABSORBED_PRICE_UP/);
  assert.equal(H.emilimHali({passiveAbsorption:{horizonComparison:{regime:'AGGRESSIVE_SELL_ABSORBED_PRICE_UP'}}}),'AGGRESSIVE_SELL_ABSORBED_PRICE_UP');
  assert.equal(H.tasfiyeUsd({ws15m:{shortQuote:9000,longQuote:0}},null,'SHORT'),9000);assert.equal(H.tasfiyeUsd(null,{observedLiquidations:{longLiquidatedQuote:7000}},'LONG'),7000);assert.equal(H.tasfiyeUsd(null,null,'LONG'),0);
  const cek=[{side:'BID',peakQuote:14942,removedQuote:14942}],f3={valid:true,signed:-.4};
  assert.equal(H.duvarCekildiGolge('LONG',{possibleLiquidityPulls:cek},f3),true);assert.equal(H.duvarCekildiGolge('SHORT',{possibleLiquidityPulls:cek},f3),false);assert.equal(H.duvarCekildiGolge('LONG',null,f3),false);
  const b=boga(),px=b.px,o={sym:'AUSDT',uRow:{rank:1},frames:b.frames,book:{bid:b.snap.bid,ask:b.snap.ask,receivedAt:T0},now:T0,longFlow:{possibleLiquidityPulls:cek},plans:[{side:'LONG',px,stopPx:px*.98,stopPct:.02,opposingWallR:3}]};
  const r=H.evaluateHilalEntry({...o,snap:b.snap});assert.equal(r.decision,'APPROVE',r.reason);assert.equal(r.hilalMeta.duvarGolge,false);
});
test('R353-12: eksik mum en çok bekleme süresi kadar beklenir; yine eksikse eski yol çalışır, taze istek yolu değişmez',async()=>{
  const src=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8').replace(/\r\n/g,'\n');
  const bas=src.indexOf('async function completeFastFrameSnapshot('),kod=src.slice(bas,src.indexOf('function buildFastFrameSnapshot(',bas));assert.ok(bas>0);
  const kur=d=>new Function('spartacusFetchFrames','fastSpRawOf','fetchSp1d','buildFastFrameSnapshot',kod+';return completeFastFrameSnapshot;')(d.frames,d.raw,d.d1,d.build);
  let hazir=false,d1=0;
  const ok=await kur({frames:async()=>{hazir=true},raw:()=>null,d1:async()=>{d1++},build:()=>hazir?{tam:true}:null})('AUSDT');assert.deepEqual(ok,{tam:true});assert.equal(d1,1);
  const t=Date.now(),yok=await kur({frames:()=>new Promise(()=>{}),raw:()=>({}),d1:async()=>{d1++},build:()=>null})('AUSDT',{maxWaitMs:40});
  assert.equal(yok,null);assert.ok(Date.now()-t<1000);assert.equal(d1,1,'taze günlük mum yeniden istenmez');
  assert.equal(await kur({frames:async()=>{throw Error('ağ')},raw:()=>({}),d1:async()=>{},build:()=>null})('AUSDT'),null);
  assert.match(src,/if\(!fastSnap&&opts\?\.fresh!==true&&opts\?\.batch\?\.fastScreen===true\)fastSnap=await completeFastFrameSnapshot\(sym\)/);
});
test('R353-13: Office kartı da kararla aynı defter baskısını okur, eski boş alan tek başına kullanılmaz',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../hilal-saldiri.js'),'utf8');
  assert.match(src,/l1Ofi: defterOfi\(kartalGoz, snap\)/);assert.equal(src.split('combinedBook?.l1Ofi').length-1,1,'yalnız defterOfi içinde yedek olarak kalır');
});
