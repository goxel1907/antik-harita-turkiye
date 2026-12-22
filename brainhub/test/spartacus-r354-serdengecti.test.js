'use strict';
// R2544.354: ekran okumaları çekirdeği dondurmaz + Serdengeçti birliği (en taze ana bakan 12 asker). Uydurma veri, ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const H=require('../hilal-saldiri'),P=require('../office-performance');
const T0=Date.parse('2026-12-22T01:00:10Z');
const mum=(n,px,adim,tf)=>{const o=[],k=Math.floor((T0-1)/tf)*tf-1;for(let i=n-1;i>=0;i--){const c=px*(1+adim);o.push({openTime:k-i*tf-tf+1,closeTime:k-i*tf,open:px,high:Math.max(px,c)*1.0018,low:Math.min(px,c)*.9982,close:c,volume:12000+(n-i)*350});px=c}return o};
const frames={'1m':mum(55,1,.0008,6e4),'3m':mum(55,.98,.0012,18e4),'5m':mum(55,.97,.0015,3e5)},px=frames['1m'].at(-1).high*1.002;
const w=(b,trades,m,l=0,s=0)=>({buyRatio:b,trades,priceMoveBps:m,largeBuyCount:l,largeSellCount:s});
const taze=y=>{const b=x=>y>0?x:1-x,o=v=>({available:true,transitions:9,coverageMs:2900,normalizedOfi:v*y});return{bid:px*.9999,ask:px*1.0001,ageMs:40,ofi:.45,depth20Imbalance:.4*y,depthSoftContext:{micropriceBps:.9*y},
  level1Ofi:{windows:{'3s':o(.5),'15s':o(.4)}},observedLiquidations:{velocity:{'60s':y>0?{count:3,longQuote:0,shortQuote:900}:{count:3,longQuote:900,shortQuote:0}}},
  orderFlow:{windows:{'3s':w(b(.9),12,6*y),'5s':w(b(.85),14,11*y),'10s':w(b(.8),20,14*y),'15s':w(b(.8),25,15*y),'30s':{...w(b(.78),55,20*y,y>0?5:0,y>0?0:5),moveBps:20*y},'60s':w(b(.7),80,22*y)},
    tradeClock:{intensityRatio:3,noiseBps20:2,fast:{complete:true,buyRatio:b(.9),priceMoveBps:9*y,trades:20}}}}};

test('R354-1: serdengeçti oyları aynadır; veri yoksa ya da yarımsa susar',()=>{
  const L=H.serdenOylari({snap:taze(1),frames}).oy,S=H.serdenOylari({snap:taze(-1),frames}).oy;
  assert.ok(Object.keys(L).length>=9,JSON.stringify(L));assert.deepEqual(Object.keys(L).sort(),Object.keys(S).sort());
  assert.ok(Object.values(L).every(v=>v==='LONG'));assert.ok(Object.values(S).every(v=>v==='SHORT'));
  assert.deepEqual(H.serdenOylari({}).oy,{});assert.deepEqual(H.serdenOylari({snap:{bid:1,ask:1.001},frames}).oy,{});
  const eksik=taze(1);eksik.orderFlow.tradeClock.fast.complete=false;const e=H.serdenOylari({snap:eksik,frames}).oy;assert.equal(e.SON20,undefined);assert.equal(e.SAGANAK,undefined);
  const sifir={...taze(1),orderFlow:{windows:{'5s':w(null,0,null),'60s':w(null,0,null)}}};assert.equal(H.serdenOylari({snap:sifir,frames}).oy.SELALE,undefined,'boş pencere 0 sayılmaz');
});
test('R354-2: tükenen hamlede karşı taarruz, fiyatı götüremeyen baskıda tuzak görülür',()=>{
  const s=taze(1);s.orderFlow.windows['60s']=w(.6,80,25);s.orderFlow.windows['5s']=w(.2,12,-6);s.orderFlow.windows['10s']=w(.8,30,.5);
  const o=H.serdenOylari({snap:s,frames}).oy;assert.equal(o.KARSI,'SHORT');assert.equal(o.TUZAK,'SHORT');
  const t=taze(-1);t.orderFlow.windows['60s']=w(.4,80,-25);t.orderFlow.windows['5s']=w(.8,12,6);t.orderFlow.windows['10s']=w(.2,30,-.5);
  const q=H.serdenOylari({snap:t,frames}).oy;assert.equal(q.KARSI,'LONG');assert.equal(q.TUZAK,'LONG');
});
test('R354-3: kanat sayımı destekte +1, karşıda -1, kararsızda 0; tek başına veto değildir',()=>{
  const r=(nL,nS,net)=>({nL,nS,net});
  assert.deepEqual(H.serdenSayim(r(5,0,.7)),{LONG:1,SHORT:0-1});assert.deepEqual(H.serdenSayim(r(0,5,-.7)),{LONG:-1,SHORT:1});
  for(const x of [null,r(2,0,.5),r(4,3,.1),r(0,2,-.5)])assert.deepEqual(H.serdenSayim(x),{LONG:0,SHORT:0});
});
const karar=serden=>{const b=taze(1),ak={nL:3,nS:0,net:.6,longWarriors:3,shortWarriors:0,p1R:{LONG:.572,SHORT:.428},askerL:['HIZ'],askerS:[],serden};
  return H.evaluateHilalEntry({sym:'AUSDT',uRow:{rank:1},frames,snap:b,book:{bid:b.bid,ask:b.ask,receivedAt:T0},now:T0,plans:[{side:'LONG',px,stopPx:px*.98,stopPct:.02,opposingWallR:3}],akinci:ak});};
const birlik=y=>({nL:y>0?6:0,nS:y>0?0:6,net:.75*y,longWarriors:y>0?6:0,shortWarriors:y>0?0:6,p1R:{LONG:.5+.09*y,SHORT:.5-.09*y},askerL:y>0?['SON20']:[],askerS:y>0?[]:['SON20']});
test('R354-4: aynı karar taze satış baskısında bir kanat ve olasılık kaybeder, taze alışta kazanır',()=>{
  const yok=karar(null),lehte=karar(birlik(1)),aleyhte=karar(birlik(-1));assert.equal(yok.decision,'APPROVE',yok.reason);
  assert.equal(yok.hilalMeta.serden,null);assert.equal(lehte.hilalMeta.wingCount,6);assert.equal(lehte.hilalMeta.alignedWings,yok.hilalMeta.alignedWings+1);assert.equal(lehte.hilalMeta.serden.sayim,1);
  assert.ok(aleyhte.forecasts.LONG<yok.forecasts.LONG);
  if(aleyhte.decision==='APPROVE'){assert.equal(aleyhte.hilalMeta.alignedWings,yok.hilalMeta.alignedWings-1);assert.deepEqual(aleyhte.hilalMeta.serden.itiraz,['SON20']);}
  assert.ok(yok.hilalMeta.alignedWings>=4&&aleyhte.decision==='APPROVE','güçlü ordu serdengeçti itirazıyla durmaz: engel değil, oydur');
});
test('R354-5: iki birlik ayrı karne tutar; karar ikisini birlikte okur, kayıtlar kalıcı',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sd-'));let t=T0;const S=H.createHilalStore({dataDir:dir,clock:()=>t});
  const r=S.akinciIzle({sym:'AUSDT',snap:taze(1),frames});assert.ok(r.serden.nL>=9);assert.ok(r.nL>=1);assert.equal(S.akinciOku('AUSDT').serden.nL,r.serden.nL);
  t+=6001;assert.equal(S.akinciOku('AUSDT'),null,'6 sn sonra oy bayattır');
  t+=10000;const y=taze(1);S.akinciIzle({sym:'AUSDT',snap:{...y,bid:y.bid*1.03,ask:y.ask*1.03},frames});
  const st=S.status();assert.equal(st.serden.askerler.length,12);assert.equal(st.akinci.askerler.length,12);assert.ok(st.serden.askerler.find(x=>x.id==='SON20').n===1);
  assert.ok(fs.existsSync(path.join(dir,'spartacus','hilal-serden.json')));assert.ok(fs.existsSync(path.join(dir,'spartacus','hilal-akinci.json')));
});
const olay=(i,ek={})=>({id:'e'+i,ts:T0-3*36e5+i*4000,kind:'R2542_OFFICE_EVENT',symbol:'AUSDT',payload:{kind:i%3?'ANALYSIS':'TICK_RESULT',stage:['APPROVED','INTENT_BUILT','HARD_BLOCK','ORDER_PLACED'][i%4],decisionId:'d'+(i%37),jevCalled:i%2===0,jevFinalAction:['LONG','SHORT','WAIT'][i%3],
  jevEntryTiming:i%5?'MARKET_NOW':'WAIT',lane:['5M_SCALP','15M_TRADE','TOP3_HUNTER'][i%3],reason:'N'+(i%6),releaseContract:'V'+Math.floor(i/900),...(i%7===0?{tradingMode:'TEST'}:{}),...ek}});
test('R354-6: gruplanmış olay özeti baştan hesapla aynı; sırası karışık ve tek tek gelen olaylarda da',()=>{
  const hepsi=Array.from({length:2700},(_,i)=>olay(i)),kapanis=[{id:'c1',ts:T0-5e5,kind:'POSITION_CLOSED',symbol:'AUSDT',payload:{side:'LONG',netPnl:2,closedAt:new Date(T0-5e5).toISOString(),openedAt:new Date(T0-6e5).toISOString(),eventId:'x1',releaseContract:'V1'}}];
  const ix=P.createEventIndex();ix.add(hepsi.slice(0,2100));const kalan=hepsi.slice(2100);[kalan[3],kalan[90]]=[kalan[90],kalan[3]];
  for(let i=0;i<kalan.length;i+=5){ix.add(kalan.slice(i,i+5));if(i%100===0)P.performanceReport(kapanis,[],T0,ix);}
  const a=P.performanceReport([...kapanis,...hepsi],[],T0),b=P.performanceReport(kapanis,[],T0,ix);assert.deepEqual(b,a);
  assert.ok(a.versions.length>=3);assert.ok(a.funnel.analyses>0);assert.ok(a.desks[0].cohorts.at(-1).version==='TEST');
});
test('R354-7: defterin küçük listesi olay taşımaz, yeni satır hemen görünür',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'st-'));fs.mkdirSync(path.join(root,'data'),{recursive:true});const s=require('../store').openStore(root);
  s.journal('R2542_OFFICE_EVENT','AUSDT',{kind:'ANALYSIS'});s.journal('POSITION_CLOSED','AUSDT',{side:'LONG',netPnl:1});
  let d=s.officeLedger();assert.equal(d.records.length,1);assert.equal(d.events.count(),1);assert.equal(s.officeRecords().length,2);
  s.journal('POSITION_CLOSED','BUSDT',{side:'SHORT',netPnl:-1});s.journal('R2542_OFFICE_EVENT','BUSDT',{kind:'ANALYSIS'});d=s.officeLedger();
  assert.equal(d.records.length,2);assert.equal(d.events.count(),2);d.records.length=0;assert.equal(s.officeLedger().records.length,2,'çağıran listeyi bozamaz');s.db.close();
});
