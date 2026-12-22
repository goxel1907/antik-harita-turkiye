'use strict';
// R2544.362 SIZMA BİRLİĞİ
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {SIZMA,createSizma,sizmaSatiri}=require('../sizma'),sp=require('../spartacus');
const kok=path.join(__dirname,'..'),oku=f=>fs.readFileSync(path.join(kok,f),'utf8').replace(/\r\n/g,'\n'),T0=Date.parse('2026-12-22T12:00:20Z');
const c=(symbol,p,px=1+p/100,qv=2e7)=>({symbol,priceChangePercent:p,lastPrice:px,quoteVolume:qv,highPrice:px*1.01,lowPrice:px*.9});
// dk dakika boyunca 10 sn'de bir: f(i) o andaki coin satırları
const kos=(z,f,dk,bas=T0,ates=[])=>{let t=bas;for(let i=0;i<=dk*6;i++,t+=10e3){const r=f(i);z.isle(t,r,r.filter(x=>x.quoteVolume>=15e6).sort((a,b)=>b.priceChangePercent-a.priceChangePercent).slice(0,3),typeof ates==='function'?ates(t):ates)}return t-10e3};
const lider=[c('AUSDT',40),c('BUSDT',30),c('CUSDT',20)],tir=(s,p0,hiz,qv0=2e7)=>i=>c(s,p0+hiz*i/6,1+(p0+hiz*i/6)/100,qv0+i*2e4);

test('R362-1: hızla tırmanan coin ilk 3 e girmeden görevli takım alır; yatay, düşen ve cansız coin almaz',()=>{
  const z=createSizma(),y=tir('YUSDT',10,.6),n=kos(z,i=>[...lider,y(i),c('DURUSDT',18),tir('DUSUSDT',19,-.3)(i),tir('OLUUSDT',12,.8,5e5)(i)],6);
  const h=z.hedefler(n);assert.deepEqual(h.map(x=>x.sym),['YUSDT']);assert.equal(h[0].takim,1);assert.equal(h[0].sira,6);assert.ok(Math.abs(h[0].fark-6.4)<.05);assert.ok(Math.abs(h[0].etaDk-6.4/.6)<.6,h[0].etaDk);
  assert.deepEqual(z.hedefler(n+SIZMA.tazeMs+1),[],'akış durursa bayat hedefe asker gönderilmez');
});
test('R362-2: 15 M $ sınırını beklemez; fiyat kıpırdamadan 24 sa yüzdesi oynarsa sızma sayılmaz; geçmiş 5 dk dolmadan karar yok',()=>{
  const z=createSizma(),y=tir('KUCUKUSDT',10,.6,5e6);let n=kos(z,i=>[...lider,y(i)],3);assert.equal(z.hedefler(n).length,0);n=kos(z,i=>[...lider,y(i+18)],3,T0+18*10e3+10e3);assert.equal(z.hedefler(n)[0]?.sym,'KUCUKUSDT');
  const s=createSizma();n=kos(s,i=>[...lider,{...y(i),lastPrice:1.1}],7);assert.equal(s.hedefler(n).length,0);
});
test('R362-3: en çok 4 takım; en yakın sızanlar önce; her takımın numarası ayrıdır',()=>{
  const z=createSizma(),a=[1,2,3,4,5,6].map(k=>tir('S'+k+'USDT',10+k*.5,.5)),n=kos(z,i=>[...lider,...a.map(f=>f(i))],6),h=z.hedefler(n);
  assert.deepEqual(h.map(x=>x.sym),['S6USDT','S5USDT','S4USDT','S3USDT']);assert.deepEqual(h.map(x=>x.takim).sort(),[1,2,3,4]);
});
test('R362-4: ilk 3 e giren coin takımı boşaltır ve karneye yazılır; tırmanışı biten coin bırakılır',()=>{
  const z=createSizma(),y=tir('YUSDT',14,.8);let n=kos(z,i=>[...lider,y(i),tir('SUSDT',10,.6)(Math.min(i,40))],16);
  const d=z.durum(n),k=d.son.find(x=>x.sym==='YUSDT');assert.ok(!d.hedefler.some(x=>x.sym==='YUSDT'));assert.ok(!d.hedefler.some(x=>x.sym==='SUSDT'),'duran coin bırakılır');assert.ok(k.girdiAt>k.at);assert.ok(k.girdiPx>k.px);
  n=kos(z,i=>[...lider,y(96)],62,n+10e3);const o=z.ozet();assert.equal(o.n,2);assert.equal(o.giren,1);assert.equal(o.girenPct,50,'giremeyen de sayılır');assert.ok(o.onceDk>0&&o.girisFiyatPct>0);
  const y2=createSizma();assert.equal(y2.iceri(JSON.parse(JSON.stringify(z.disari()))),true);assert.deepEqual(y2.ozet(),o,'yeniden başlatmada karne kaybolmaz');assert.equal(y2.iceri({karne:'x'}),false);
});
test('R362-5: ATEŞLEME ajanı yukarı gördüyse daha uzaktaki sızan da takım alır; aşağı ateşleme saymaz',()=>{
  const uzak=tir('UUSDT',2,.45),f=i=>[...lider,uzak(i)],a=side=>t=>[{sym:'UUSDT',side,at:t-6e4,ajan:'ATES'}];
  for(const [ates,n] of [[[],0],[a('LONG'),1],[a('SHORT'),0]]){const z=createSizma(),t=kos(z,f,6,T0,ates);assert.equal(z.hedefler(t).length,n)}
});
test('R362-6: canlı akış hedefleri yayınlar, karne dosyası yazılır',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r362-')),dosya=path.join(dir,'x','sizma.json');let t=T0;const F=sp.createLiveTop3Feed({clock:()=>t,fetchImpl:null,WebSocketImpl:null,sizmaKayit:dosya}),y=tir('YUSDT',10,.6);
  for(let i=0;i<=40;i++,t+=10e3)F.ingestArray([...lider,y(i)],t);assert.equal(F.snapshot().sizma.hedefler[0].sym,'YUSDT');assert.equal(JSON.parse(fs.readFileSync(dosya,'utf8')).karne[0].sym,'YUSDT');F.stop();
});
// Bütün yol: 3 lider + 1 sızan; hangi coinin emir defterinin istendiği saldırının oraya gittiğini gösterir.
const mum=(n,v)=>Array.from({length:n},()=>({open:100,high:100.3,low:99.7,close:100,volume:1000,quoteVolume:1e5,takerBuyQuote:5e4,trades:50}));
const sahne=(cfg={},alis=.8,x={})=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'r362s-')),ist=[],defter=[],isit=[];let t=T0;
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60,v).map((x,i)=>({...x,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const h={sym:'SIZUSDT',sira:7,chg24:12,px:100,high:101,low:90,qv:9e6,fark:2,artis5:1.5,etaDk:6.7,takim:1,at:T0-6e4,ilkPx:99,ilkSira:12,ates:null,sicak:true,...x.h};
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>null,mumIste:s=>ist.push(s),warmSymbol:(s,o)=>isit.push([s,o]),
    liveTop3Of:()=>({source:'X',ageMs:10,top3:['AUSDT','BUSDT','CUSDT'].map((s,i)=>({symbol:s,rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),sizma:{hedefler:[h],karne:{n:4,girenPct:25}}}),
    agYuku:()=>x.yuk??.2,fetchUniverse:async()=>[],fetchFrames:async()=>f,fetchBook:async s=>{defter.push(s);return null},derivativesOf:async()=>null,
    streamSnapshotOf:s=>{const b=s==='SIZUSDT'?alis:.5,w={buyRatio:b,buyPct:b*100,trades:60,coverageMs:x.kapsam,moveBps:b>.5?25:-25,priceMoveBps:b>.5?25:-25,signedQuote:1e5*(b-.5)};return{symbol:s,available:true,bid:99.995,ask:100.005,ageMs:20,asOf:t-20,bookAsOf:t-20,cvdAsOf:t-20,cvdAgeMs:20,ofi:(b-.5)*2,cvdTrades120s:200,_recentTrades30s:[],orderFlow:{windows:{'30s':w,'5s':w,'3s':w,'120s':w},tradeClock:{noiseBps20:1,fast:{complete:true,buyRatio:b,sellRatio:1-b,trades:20}}}}}});
  S.setConfig({test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,marginQuote:50,leverage:10,maxPositions:1,maxSpreadBps:12,...cfg});return{S,ist,defter,isit}};
test('R362-7: sızan coin ilk 3 ün yanında asker, mum ve veri alır; hücum ona da gider; Top 3 ün yeri azalmaz',async()=>{
  const {S,ist,defter,isit}=sahne();await S.top3ArenaTick();assert.deepEqual(ist.slice(0,4),['AUSDT','BUSDT','CUSDT','SIZUSDT']);assert.ok(isit.some(([s,o])=>s==='SIZUSDT'&&o.top3Arena));
  const st=S.status();assert.deepEqual(st.top3Arena.activeTop3.map(x=>x.sym),['AUSDT','BUSDT','CUSDT']);assert.equal(st.sizma.hedefler[0].sym,'SIZUSDT');assert.equal(st.sizma.hedefler[0].rank,7,'gerçek sıra korunur');assert.equal(st.sizma.karne.n,4);
  assert.equal(st.sizma.hedefler[0].sinyal,'LONG',JSON.stringify(st.sizma.hedefler[0]));assert.equal(defter[0],'SIZUSDT','varışı yakın sızan önce vurulur');
});
test('R362-8: anahtar kapalıyken ya da Hilal kapalıyken sızan coine asker gitmez; düşüş yönünde hücum yok',async()=>{
  for(const x of [{sizmaBirligi:false},{hilalSaldiri:false}]){const {S,ist,defter}=sahne(x);await S.top3ArenaTick();assert.ok(!ist.includes('SIZUSDT'));assert.ok(!defter.includes('SIZUSDT'));assert.deepEqual(S.status().sizma.hedefler,[])}
  const {S,defter}=sahne({},.1);await S.top3ArenaTick();assert.equal(S.status().sizma.hedefler[0].sinyal,'SHORT');assert.ok(!defter.includes('SIZUSDT'));
});
test('R362-9: dosya listeleri, izin listeleri, kayıt ve Office düğmesi',()=>{
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(l).includes("'sizma.js'"),l);
  assert.equal(oku('server.js').split("'sizmaBirligi'").length-1,2);assert.ok(oku('office-dashboard/office-server.js').includes("'sizmaBirligi'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnSizma"',"wire('spBtnSizma'",'id="spSizma"'])assert.ok(h.includes(x),x);
  const s=oku('spartacus.js');assert.ok(s.includes('...(cand.sizma ? { sizma:'));assert.ok(s.includes('...(l.sizma ? { sizma:'));assert.ok(s.includes('SIZMA_YALNIZ_LONG'));
  const r=sizmaSatiri({sym:'X',sira:9,chg24:5,qv:4e6,etaDk:8,takim:2,sicak:true});assert.deepEqual([r.tier,r.rank,r.volM,r.sizma.takim],['SIZMA',9,4,2]);
});
test('R362-10: uzaktaki sızan önce akışını yayından toplar, sonra saldırılır; borsa yükü artınca Top 3 e yol verir; asker takibi hiç kesilmez',async()=>{
  for(const [x,beklenen] of [[{h:{sicak:false}},false],[{h:{sicak:false},kapsam:110000},true],[{h:{sicak:true}},true],[{h:{sicak:true},yuk:.8},false],[{h:{sicak:false},kapsam:110000,yuk:NaN},true]]){
    const {S,ist,defter}=sahne({},.8,x);await S.top3ArenaTick();assert.equal(defter.includes('SIZUSDT'),beklenen,JSON.stringify([x,defter]));assert.ok(ist.includes('SIZUSDT'));
  }
});
test('R362-11: tur içi görüntü önbelleği yalnız izlemede kullanılır; tetik onayı, emir ve açık işlem taze okur',()=>{
  const src=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','spartacus.js'),'utf8');
  assert.equal(src.split('izlemeSnap(').length-1,5);
  assert.match(src,/nextArenaTick\(sym,snap,streamSnapshotOf,/);assert.match(src,/\},streamSnapshotOf,clock,telemetry\)/);
  assert.match(src,/arenaTicking = true; turGoz\.clear\(\)/);
  const srv=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','server.js'),'utf8');
  assert.match(srv,/streamSnapshotOf:sym=>\{try\{\r?\n\s+const s=spRadarStream\?\.snapshot/);
});
