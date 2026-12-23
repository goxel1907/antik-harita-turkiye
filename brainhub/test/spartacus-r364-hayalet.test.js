'use strict';
// R2544.364 HAYALET BİRLİĞİ
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {HAYALET,HAYALET_TR,createHayalet}=require('../hayalet'),H=require('../hilal-saldiri'),sp=require('../spartacus'),{StreamingMarket}=require('../market');
const kok=path.join(__dirname,'..'),oku=f=>fs.readFileSync(path.join(kok,f),'utf8').replace(/\r\n/g,'\n'),T0=Date.parse('2026-12-23T00:00:20Z');
// Ortak sahne: 70 sn sakin titreşim, sonra kir yönünde çarpma; saat işlemle birlikte yürür.
const saha=(x={})=>{let t=T0;const uy=[],h=createHayalet({clock:()=>t+(x.gec||0),uyandir:s=>uy.push(s)}),v=(p,y,q=1000,ms=50)=>{t+=ms;return h.tik('AUSDT',p,t,y,q)};
  for(let i=0;i<72;i++)v(100*(1+(i%2?1:-1)*.0004),i%2?1:-1,1000,1000);v(100,1,1,1000);const s=h.durum().coin[0].dalgaBps/1e4;return{h,uy,v,s,saat:()=>t,ilerle:ms=>{t+=ms}}};
const carp=(z,kir,dalga)=>{z.ilerle(300);for(let i=1;i<=12;i++)z.v(100*(1+kir*z.s*dalga*i/12),kir)};
const don=(z,kir,uc,geri)=>{z.ilerle(1600);for(let i=1;i<=8;i++)z.v(100*(1+kir*z.s*(uc-geri*i/8)),-kir)};
test('R364-1: fiyat hayalete çarpıp dönünce ters yönde saldırı çıkar ve karar turu bir kez uyanır; iki yön aynadır',()=>{
  for(const kir of [1,-1]){const z=saha();carp(z,kir,3.6);assert.equal(z.uy.length,0,'çarpma tek başına tetik değildir');assert.deepEqual(z.h.oku('AUSDT').oy,{GERI3:kir>0?'SHORT':'LONG'},'yalnız en uzaktaki hayalet konuşur');
    don(z,kir,3.6,1);const o=z.h.oku('AUSDT');assert.equal(o.sinyal.side,kir>0?'SHORT':'LONG');assert.equal(o.sinyal.asker,'GERI3');assert.deepEqual(z.uy,['AUSDT']);assert.ok(o.sinyal.geriPct>0);don(z,kir,2.6,.5);assert.equal(z.uy.length,1);
    z.ilerle(HAYALET.sinyalMs+1);assert.equal(z.h.oku('AUSDT'),null,'eski sinyal yaşamaz')}
});
test('R364-2: hayalet fiyattan önce dizilir: dizildikten sonraki 250 ms ve 2 dalgadan yakın hareket çarpma sayılmaz',()=>{
  const z=saha();carp(z,1,1.8);assert.equal(z.h.durum().temas,0);assert.equal(z.h.oku('AUSDT'),null);assert.ok(z.h.durum().dalga>0);
});
test('R364-3: arkasında para olan kırılma yalnız oy verir, tetik çekmez',()=>{
  const z=saha();carp(z,1,4.8);z.v(100*(1+z.s*5.4),1);assert.deepEqual(z.h.oku('AUSDT').oy,{KIR4:'LONG'});assert.equal(z.uy.length,0);assert.equal(z.h.oku('AUSDT').sinyal,null);
});
test('R364-4: dönüşte para dönmediyse saldırı yok; eski işlem ve kopan akış konuşmaz',()=>{
  const z=saha();carp(z,1,3.5);z.ilerle(1600);for(let i=1;i<=8;i++)z.v(100*(1+z.s*(3.5-i/8)),1);assert.equal(z.uy.length,0);
  const g=saha({gec:HAYALET.bayatMs+100});carp(g,1,3.5);don(g,1,3.5,1);assert.equal(g.uy.length,0);assert.equal(g.h.oku('AUSDT'),null);
  const k=saha();k.ilerle(HAYALET.kopukSn*1000+2000);k.v(104,1);assert.equal(k.h.durum().temas,0,'kopukluktan sonraki sıçrama çarpma değildir');
});
const hy=(side,x={})=>({hayalet:{at:T0,oy:{},uyanik:true,sinyal:{id:7,sym:'AUSDT',asker:'GERI3',dalga:3,side,at:T0,px:100,ucPct:.6,geriPct:.2},...x}});
const sn=b=>({bid:99.99,ask:100.01,ageMs:20,orderFlow:{tradeClock:{fast:{complete:true,buyRatio:b}}}});
test('R364-5: tetik yalnız Top 3 düzeninde, taze sinyalde, para o yöndeyken ve anahtar açıkken çeker',()=>{
  const a={sym:'AUSDT',uRow:{rank:1},snap:sn(.7),cfg:{},akinci:hy('LONG'),now:T0+500},r=H.hayaletTetik(a);assert.equal(r.trigger,'HILAL_HAYALET_GERI3_LONG');assert.equal(r.cemberId,'H7');assert.equal(H.hayaletTetik({...a,snap:sn(.3),akinci:hy('SHORT')}).side,'SHORT');
  for(const [n,x] of [['NOT_TOP3',{uRow:{rank:5}}],['HAYALET_AKIS_DONDU',{snap:sn(.3)}],['HAYALET_ESKI',{now:T0+HAYALET.sinyalMs+1}],['HAYALET_BEKLIYOR',{cfg:{hayaletBirligi:false}}],['YON_KAPALI',{cfg:{longEnabled:false}}],['HAYALET_BEKLIYOR',{akinci:hy('LONG',{uyanik:false})}],['STALE_BOOK',{snap:{...sn(.7),bookAgeMs:4000}}],['HAYALET_BEKLIYOR',{akinci:null}]])assert.equal(H.hayaletTetik({...a,...x}).reason,n);
});
test('R364-6: hayalet kararda öbür taarruz birlikleriyle aynı ±1 i paylaşır; tek başına işlem açtıramaz',()=>{
  const c=(n,ms)=>Array.from({length:n},(_,i)=>{const t=Math.floor(T0/ms)*ms-(n-i)*ms;return{openTime:t,closeTime:t+ms-1,open:100,high:100.1,low:99.9,close:100,volume:100}}),b={sym:'AUSDT',uRow:{rank:1},now:T0,frames:{'1m':c(60,6e4),'5m':c(60,3e5)},snap:{bid:99.995,ask:100.005,ageMs:20,orderFlow:{windows:{'30s':{buyRatio:.5,trades:40}}}},book:{bid:99.995,ask:100.005,receivedAt:T0},plans:[{side:'LONG',px:100,stopPx:98.8,stopPct:.012,opposingWallR:3},{side:'SHORT',px:100,stopPx:101.2,stopPct:.012,opposingWallR:3}],policy:{evMinR:.05}};
  const bos={at:T0,sym:'AUSDT',net:0,nL:0,nS:0,askerL:[],askerS:[],longWarriors:0,shortWarriors:0,p1R:{LONG:.5,SHORT:.5}},k=x=>H.evaluateHilalEntry({...b,akinci:{...bos,...x}}).hilalMeta.evalBySide.LONG.alignedWings,yok=k({});
  assert.equal(k(hy('LONG')),yok+1);const iki={...hy('LONG'),karinca:{nL:0,nS:0,p1R:{LONG:.5,SHORT:.5},cember:{sinyal:{side:'LONG',tip:'KARSI'}}}};assert.equal(k(iki),yok+1,'iki birlik birden iki sayılmaz');assert.equal(k(hy('LONG',{uyanik:false})),yok,'uyuyan hayalet sayılmaz');
  assert.equal(H.evaluateHilalEntry({...b,akinci:{...bos,...hy('LONG')}}).decision,'WAIT');
});
test('R364-7: hayaletin oyu ordunun hükmüne girer, canlı karnesi tutulur ve dosyada kalır',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r364-'));let t=T0;const uy=[],st=H.createHilalStore({dataDir:dir,clock:()=>t,hayaletUyandir:s=>uy.push(s)}),v=(p,y,ms=50)=>{t+=ms;st.hayaletTik('AUSDT',p,t,y,1000)};
  for(let i=0;i<72;i++)v(100*(1+(i%2?1:-1)*.0004),i%2?1:-1,1000);v(100,1,1000);const s=st.status().hayalet.coin[0].dalgaBps/1e4;t+=300;for(let i=1;i<=12;i++)v(100*(1-s*3.6*i/12),-1);t+=1600;for(let i=1;i<=8;i++)v(100*(1-s*(3.6-i/8)),1);assert.deepEqual(uy,['AUSDT']);
  const mum=ms=>Array.from({length:60},(_,i)=>{const o=Math.floor(t/ms)*ms-(60-i)*ms;return{openTime:o,closeTime:o+ms-1,open:100,high:100.4,low:99.6,close:100,volume:100}}),fr={'1m':mum(6e4),'5m':mum(3e5),'15m':mum(9e5)},g=p=>st.akinciIzle({sym:'AUSDT',snap:{bid:p-.005,ask:p+.005,ageMs:20,_recentTrades30s:[],orderFlow:{windows:{}}},frames:fr});
  const r=g(99.5);assert.equal(r.hayalet.sinyal.side,'LONG');assert.equal(r.hayalet.uyanik,true);const bos=H.createHilalStore({dataDir:null,clock:()=>t}).akinciIzle({sym:'AUSDT',snap:{bid:99.495,ask:99.505,ageMs:20,_recentTrades30s:[],orderFlow:{windows:{}}},frames:fr});assert.equal(r.ordu.n,bos.ordu.n+1,'hayalet mecliste bir oy taşır');assert.ok(Math.abs(r.ordu.L-bos.ordu.L-.08)<.001,'oyu LONG hanesine yazılır');assert.equal(st.akinciOku('AUSDT').hayalet.sinyal.id,r.hayalet.sinyal.id);
  t+=20000;g(103);t+=20000;g(103);const a=st.status().hayalet.askerler.find(x=>x.id==='GERI3');assert.equal(a.n,1);assert.equal(a.isabetPct,100);assert.ok(fs.existsSync(path.join(dir,'spartacus','hilal-hayalet.json')));assert.equal(Object.keys(HAYALET_TR).join(),'GERI2,GERI3,GERI4,GERI6,KIR4,KIR6');
});
test('R364-8: işlem akışı hayalete anında ulaşır; hayaletteki hata akışı bozmaz',()=>{
  const src=oku('market.js');assert.ok(/this\.onTradeTick\) try \{/.test(src));assert.ok(oku('server.js').includes('spRadarStream.onTradeTick=(sym,px,at,isaret,quote)=>spartacus.islemGeldi('));
  const m=new StreamingMarket({WebSocketImpl:class{constructor(){this.readyState=0}send(){}close(){}},now:()=>T0});const g=[];m.onTradeTick=(...a)=>{g.push(a);throw new Error('x')};m.ensureSymbol('AUSDT');
  m.ingest({e:'aggTrade',E:T0,s:'AUSDT',a:1,p:'100',q:'2',T:T0-10,m:true});assert.deepEqual(g,[['AUSDT',100,T0-10,-1,200]]);assert.equal(m.states.get('AUSDT').trades.length,1);
});
const mum=n=>Array.from({length:n},()=>({open:100,high:100.3,low:99.7,close:100,volume:1000,quoteVolume:1e5,takerBuyQuote:5e4,trades:50}));
const sahne=(cfg={})=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'r364s-')),defter=[];let t=T0,alis=.5;
  const tf={'1m':6e4,'3m':18e4,'5m':3e5,'15m':9e5,'30m':18e5,'1h':36e5,'4h':144e5},f=Object.fromEntries(Object.entries(tf).map(([k,v])=>{const son=Math.floor(T0/v)*v-1;return[k,mum(60).map((x,i)=>({...x,openTime:son-(60-i)*v+1,closeTime:son-(59-i)*v}))]}));
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>t,autoTimers:false,testMode:()=>true,armed:()=>true,credentials:()=>null,warmSymbol:()=>{},agYuku:()=>.2,
    liveTop3Of:()=>({source:'X',ageMs:10,top3:['AUSDT','BUSDT','CUSDT'].map((s,i)=>({symbol:s,rank:i+1,priceChangePercent:40-i,quoteVolume:9e7,lastPrice:100})),sizma:{hedefler:[]}}),fetchUniverse:async()=>[],fetchFrames:async()=>f,fetchBook:async s=>{defter.push(s);return null},derivativesOf:async()=>null,
    streamSnapshotOf:s=>{const b=s==='CUSDT'?alis:.5,w={buyRatio:.5,buyPct:50,trades:60,moveBps:0,priceMoveBps:0,signedQuote:0};return{symbol:s,available:true,bid:99.995,ask:100.005,ageMs:20,asOf:t-20,bookAsOf:t-20,cvdAsOf:t-20,cvdAgeMs:20,ofi:0,cvdTrades120s:200,_recentTrades30s:[],orderFlow:{windows:{'30s':w,'5s':w,'3s':w,'120s':w},tradeClock:{noiseBps20:1,fast:{complete:true,buyRatio:b,sellRatio:1-b,trades:20}}}}}});
  S.setConfig({test:true,commanderScan:true,jevEnabled:false,committeeEnabled:false,hilalSaldiri:true,superpozisyon:false,marginQuote:50,leverage:10,maxPositions:1,maxSpreadBps:12,...cfg});
  const v=(p,y,ms=50,s='CUSDT')=>{t+=ms;S.islemGeldi(s,p,t,y,1000)};
  return{S,defter,v,akis:b=>{alis=b},vur:()=>{for(let i=0;i<72;i++)v(100*(1+(i%2?1:-1)*.0004),i%2?1:-1,1000);v(100,1,1000);t+=300;for(let i=1;i<=12;i++)v(100*(1-.0075*i/12),-1);t+=1600;for(let i=1;i<=8;i++)v(100*(1-.0075+.002*i/8),1)}}};
test('R364-9: bütün yol: sahadaki coin izlenir, çarpma turu uyandırır, saldırı o coine gider; anahtar kapalıyken ve sahada olmayan coinde sessiz',async()=>{
  const z=sahne();await z.S.top3ArenaTick();assert.deepEqual(z.defter,[],'hayaletsiz sakin piyasada saldırı yok');z.akis(.8);z.vur();assert.equal(z.S.status().telemetry.hayaletUyandi,1);await new Promise(r=>setImmediate(r));
  await z.S.top3ArenaTick();const c=z.S.status().top3Arena.activeTop3.find(x=>x.sym==='CUSDT');assert.match(String(c.trigger),/^HILAL_HAYALET_GERI\d_LONG$/,JSON.stringify([c,z.S.status().lastError]));assert.equal(z.defter[0],'CUSDT','hayaleti vurulan coin önce okunur');
  const k=sahne({hayaletBirligi:false});await k.S.top3ArenaTick();k.akis(.8);k.vur();assert.equal(k.S.status().telemetry.hayaletUyandi??0,0);await k.S.top3ArenaTick();assert.deepEqual(k.defter,[]);
  const d=sahne();await d.S.top3ArenaTick();for(let i=0;i<90;i++)d.v(100+i,1,1000,'DISUSDT');assert.ok(!d.S.status().hilal?.hayalet?.coin?.some(x=>x.sym==='DISUSDT'));
});
test('R364-10: dosya listeleri, izin listeleri, Office düğmesi ve paneli; hayalet emir yolu içermez',()=>{
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])assert.ok(oku(l).includes("'hayalet.js'"),l);assert.equal(oku('server.js').split("'hayaletBirligi'").length-1,2);assert.ok(oku('office-dashboard/office-server.js').includes("'hayaletBirligi'"));
  const h=oku('office-dashboard/public/office.html');for(const x of ['id="spBtnHayalet"',"wire('spBtnHayalet'",'id="spHayalet"'])assert.ok(h.includes(x),x);assert.doesNotMatch(oku('hayalet.js'),/fetch\(|openLot|closeLot|WebSocket|require\(/);
  assert.match(oku('spartacus.js'),/hayaletBirligi: _hyb,/,'anahtar uçuştaki girişi iptal etmez');
});
