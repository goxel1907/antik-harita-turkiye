'use strict';
// R2544.355: Hilal çemberi (darbe → karşı taarruz / süpürme / ricat / kıskaç) + karınca birliği. Uydurma fiyat, ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const H=require('../hilal-saldiri'),{_test}=require('../spartacus');
const T0=Date.parse('2026-12-22T01:00:10Z');
// yatay mumlar: 100 çevresinde, ATR %0,4; tepe 100,2 dip 99,8
const mum=(n,tf,g=.2)=>Array.from({length:n},(_,i)=>({openTime:T0-(n-i)*tf,closeTime:T0-(n-i-1)*tf-1,open:100,high:100+g,low:100-g,close:100,volume:1000}));
const frames={'1m':mum(60,6e4),'5m':mum(40,3e5)};
// y=-1 fiyatı ve akışı 100 çevresinde aynalar
function sahne(y=1,{fr=frames}={}){let t=T0;const C=H.createCember({clock:()=>t});let son=null;
  const snap=(px,b)=>{const p=100+y*(px-100),q=y>0?b:1-b;return{bid:p-.005,ask:p+.005,ageMs:20,_recentTrades30s:[],orderFlow:{windows:{},tradeClock:{noiseBps20:1,fast:{complete:true,buyRatio:q,trades:20}}}}};
  return{C,snap,git(px,b=.5,ms=500){t+=ms;son=C.izle({sym:'AUSDT',snap:snap(px,b),frames:fr});return son},yol(a,z,n,b){let r;for(let i=1;i<=n;i++)r=this.git(a+(z-a)*i/n,b);return r},saat:()=>t,ileri(ms){t+=ms}}}
const yon=(y,s)=>y>0?s:s==='LONG'?'SHORT':'LONG';
for(const y of [1,-1]){const ad=y>0?'yukarı':'aşağı';
  test(`R355-1 ${ad} darbe: hamle sürerken kovalanmaz, karakolu delip dönünce süpürme karşı taarruzu`,()=>{
    const s=sahne(y);s.yol(100,100,6,.5);const u=s.yol(100,100.8,8,.85);assert.equal(u.faz,'DARBE_IZLENIYOR');assert.equal(u.sinyal,null);assert.equal(u.darbe.yon,y>0?'YUKARI':'ASAGI');
    assert.equal(s.git(100.6,.2).sinyal,null,'sığ dönüşte karşı saldırı yok');assert.equal(s.git(100.3,.55).sinyal,null,'akış dönmeden saldırı yok');
    const r=s.git(100.15,.2);assert.equal(r.sinyal.tip,'SUPURME');assert.equal(r.sinyal.side,yon(y,'SHORT'));assert.ok(r.sinyal.karakol);assert.equal(s.C.status().darbe,1);
  });
  test(`R355-2 ${ad} darbe: karakolun ötesinde dönerse karşı taarruz`,()=>{
    const s=sahne(y);s.yol(101,101,6,.5);s.yol(101,101.9,8,.85);const r=s.git(101.4,.2);assert.equal(r.sinyal.tip,'KARSI');assert.equal(r.sinyal.side,yon(y,'SHORT'));
  });
  test(`R355-3 ${ad} darbe: sığ geri çekilmeden sonra aynı yönde ricat saldırısı`,()=>{
    const s=sahne(y);s.yol(100,100,6,.5);s.yol(100,101,8,.85);s.yol(101,100.7,5,.4);const r=s.git(100.88,.8);assert.equal(r.sinyal.tip,'RICAT');assert.equal(r.sinyal.side,yon(y,'LONG'));
    const k=sahne(y);k.yol(100,100,6,.5);k.yol(100,101,8,.85);k.yol(101,100.85,5,.4);assert.equal(k.git(100.9,.9).sinyal,null,'%15 geri çekilme gürültüdür');
    const u=sahne(y);u.yol(100,100,6,.5);u.yol(100,101,8,.85);u.yol(101,100.7,5,.4);assert.equal(u.git(100.95,.9).sinyal,null,'uca %5 kala kovalanmaz');
  });
  test(`R355-4 ${ad} kıskaç: bir dakika sıkışan fiyat bandı akışla kırar`,()=>{
    const s=sahne(y);for(let i=0;i<130;i++)s.git(100+(i%2)*.02,.5);const r=s.git(100.08,.8);assert.equal(r.sinyal.tip,'KISKAC');assert.equal(r.sinyal.side,yon(y,'LONG'));
  });
}
test('R355-5: bütünüyle silinen darbe, kopan akış ve bayat defter saldırı üretmez',()=>{
  let s=sahne();s.yol(100,100,6,.5);s.yol(100,100.8,8,.85);assert.equal(s.git(99.95,.1).sinyal,null);assert.equal(s.C.status().acildi,1);
  s=sahne();s.yol(100,100,6,.5);s.yol(100,100.8,8,.85);s.ileri(20000);const r=s.git(100.3,.1);assert.equal(r.darbe,null);assert.equal(r.sinyal,null);
  assert.equal(s.C.izle({sym:'AUSDT',snap:{...s.snap(100,.5),ageMs:3500},frames}),null);
  s=sahne(1,{fr:null});s.yol(100,100,6,.5);const v=s.yol(100,103,8,.9);assert.equal(v.darbe,null,'ATR yoksa darbe ölçülmez');assert.equal(v.faz,'KURULUYOR');
});
test('R355-6: iki bakış arasındaki işlem ucu da görülür; hüküm bir kez verilir',()=>{
  const s=sahne();s.yol(100,100,6,.5);const x=s.snap(100.3,.2);s.ileri(500);x._recentTrades30s=[{at:s.saat()-300,price:100.9,quote:50,sign:1},{at:s.saat()-100,price:100.3,quote:50,sign:-1}];
  const r=s.C.izle({sym:'AUSDT',snap:x,frames});assert.equal(s.C.status().darbe,1);assert.ok(r.sinyal);const id=r.sinyal.id;assert.equal(s.git(100.2,.1).sinyal.id,id);assert.equal(s.C.status().KARSI+s.C.status().SUPURME,1);
  s.ileri(8000);assert.equal(s.C.oku('AUSDT'),null,'6 sn bakılmayan çember bayattır');
});
const sin=(side,ek={})=>({nL:0,nS:0,net:0,askerL:[],askerS:[],longWarriors:0,shortWarriors:0,p1R:{LONG:.5,SHORT:.5},uyanik:true,cember:{sinyal:{id:7,sym:'AUSDT',tip:'KARSI',side,at:T0}},...ek});
test('R355-7: çember ve serdengeçti birlikte en çok bir kanat eder; sözü biten teknik sayılmaz',()=>{
  const sd={nL:6,nS:0,net:.7};assert.deepEqual(H.taarruzSayim(sd,sin('LONG')),{LONG:1,SHORT:-1});assert.deepEqual(H.taarruzSayim(sd,sin('SHORT')),{LONG:0,SHORT:0});
  assert.deepEqual(H.taarruzSayim(null,sin('SHORT')),{LONG:-1,SHORT:1});assert.deepEqual(H.taarruzSayim(null,sin('SHORT',{uyanik:false})),{LONG:0,SHORT:0});assert.deepEqual(H.taarruzSayim(null,null),{LONG:0,SHORT:0});
});
test('R355-8: çember tetiği yalnız Top 3, taze hüküm, açık yön ve dönmemiş akışla çalar',()=>{
  const s=sahne(),a={sym:'AUSDT',uRow:{rank:2},snap:s.snap(100,.7),cfg:{},akinci:{karinca:sin('LONG')},now:T0+1000};const r=H.cemberTetik(a);assert.equal(r.triggered,true);assert.equal(r.trigger,'HILAL_CEMBER_KARSI_LONG');assert.equal(r.cemberId,7);
  for(const [ek,neden] of [[{uRow:{rank:4}},'NOT_TOP3'],[{now:T0+9000},'CEMBER_ESKI'],[{cfg:{longEnabled:false}},'YON_KAPALI'],[{snap:s.snap(100,.3)},'CEMBER_AKIS_DONDU'],[{sym:'BUSDT'},'CEMBER_ESKI'],[{akinci:null},'CEMBER_BEKLIYOR']])assert.equal(H.cemberTetik({...a,...ek}).reason,neden);
});
test('R355-9: karıncalar tahminini ayrı karneye yazar; mağaza çemberi her üç birlikle birlikte verir',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kr-'));let t=T0;const S=H.createHilalStore({dataDir:dir,clock:()=>t}),g=sahne();
  const adim=(px,b)=>{t+=500;return S.akinciIzle({sym:'AUSDT',snap:g.snap(px,b),frames})};for(let i=0;i<6;i++)adim(100,.5);for(let i=1;i<=8;i++)adim(100+i*.1,.85);const r=adim(100.15,.2);
  assert.equal(r.karinca.cember.sinyal.tip,'SUPURME');assert.ok(r.karinca.askerS.includes('SUPURME'));assert.ok(S.akinciOku('AUSDT').karinca.cember.sinyal);
  adim(98.5,.2);const st=S.status();assert.equal(st.karinca.askerler.length,8);assert.equal(st.karinca.askerler.find(x=>x.id==='SUPURME').n,1);assert.equal(st.karinca.askerler.find(x=>x.id==='SUPURME').isabetPct,100);
  assert.equal(st.karinca.cember.SUPURME,1);assert.ok(fs.existsSync(path.join(dir,'spartacus','hilal-karinca.json')));
});
test('R355-10: çember hükmü karar metnine ve kanat sayımına girer, tek başına giriş açmaz',()=>{
  const s=sahne(),b=s.snap(100,.5),ak={at:T0,nL:0,nS:0,net:0,longWarriors:0,shortWarriors:0,askerL:[],askerS:[],p1R:{LONG:.5,SHORT:.5},serden:null,karinca:sin('LONG',{nL:1,net:.33,longWarriors:1,askerL:['KARSI'],p1R:{LONG:.54,SHORT:.46}})};
  const r=H.evaluateHilalEntry({sym:'AUSDT',uRow:{rank:1},frames,snap:b,book:{bid:b.bid,ask:b.ask,receivedAt:T0},now:T0,plans:[{side:'LONG',px:100,stopPx:98,stopPct:.02,opposingWallR:3}],akinci:ak});
  assert.notEqual(r.decision,'APPROVE');
});
test('R355-11: nöbet 2. coindeki darbeyi görür, turda o coin öne geçer; aynı hüküm tekrar sayılmaz, yeni hüküm 8 sn beklemez',async()=>{
  const sp=require('../spartacus'),root=fs.mkdtempSync(path.join(os.tmpdir(),'r355-'));let t=T0;const fiyat={AUSDT:100,BUSDT:100},akis={AUSDT:.8,BUSDT:.5},defter=[];
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60,v).map((c,i)=>({...c,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>null,
    fetchUniverse:async()=>['AUSDT','BUSDT'].map((s,i)=>({symbol:s,tier:'TOP6',rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),fetchFrames:async()=>f,
    fetchBook:async s=>{defter.push(s);return null},derivativesOf:async()=>null,
    streamSnapshotOf:s=>{const b=akis[s],w={buyRatio:b,trades:55,moveBps:20};return{symbol:s,available:true,bid:fiyat[s]-.005,ask:fiyat[s]+.005,ageMs:20,asOf:t-20,bookAsOf:t-20,cvdAsOf:t-20,cvdAgeMs:20,ofi:.4,_recentTrades30s:[],
      orderFlow:{windows:{'30s':w,'5s':w,'3s':w},tradeClock:{noiseBps20:1,fast:{complete:true,buyRatio:b,trades:20}}}}}});
  S.setConfig({test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,marginQuote:30,leverage:12,maxPositions:1,maxSpreadBps:12});
  await S.top3ArenaTick();const N=S._test.cemberNobet,git=(px,b)=>{t+=500;fiyat.BUSDT=px;akis.BUSDT=b;return N()};
  for(let i=0;i<6;i++)assert.equal(git(100,.5),0);for(let i=1;i<=8;i++)assert.equal(git(100+i*.1,.85),0);assert.equal(git(100.15,.2),1);assert.equal(git(100.14,.2),0);
  assert.equal(S.status().telemetry.cemberSinyal,1);defter.length=0;await S.top3ArenaTick();assert.equal(defter[0],'BUSDT',JSON.stringify([defter,S.status().lastError]));
  assert.deepEqual(S.status().top3Arena.activeTop3.map(x=>x.sym),['AUSDT','BUSDT'],'ekranda sıra değişmez');
});
