'use strict';
// R2544.361 BÜYÜK ORDU + MUM YAYINI
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const O=require('../hilal-ordu'),H=require('../hilal-saldiri'),{createMumYayini,ADIM}=require('../mum-yayini'),sp=require('../spartacus');
const kok=path.join(__dirname,'..'),oku=f=>fs.readFileSync(path.join(kok,f),'utf8').replace(/\r\n/g,'\n'),T0=Date.parse('2026-12-22T12:00:20Z');
const karne=(n,d)=>({n,dogru:d,sonuc:Array.from({length:Math.min(n,120)},(_,i)=>i<Math.round(Math.min(n,120)*d/n)?1:0)});
const S=(id,y)=>Object.fromEntries(id.map(k=>[k,y])),ADLAR=Array.from({length:20},(_,i)=>'A'+i);

test('R361-1: söz canlı isabetle tartılır; sık yanılan ters okunur; hüküm LONG/SHORT aynadır',()=>{
  assert.ok(O.sozu(karne(300,190))>0);assert.ok(O.sozu(karne(300,100))<0);assert.ok(Math.abs(O.sozu(karne(5000,5000)))<=O.ORDU.enCokSoz,'tek asker orduyu taşıyamaz');
  assert.ok(Math.abs(O.sozu(undefined,.5))<1e-9,'ölçülmemiş kapı susar');
  const kr=Object.fromEntries(ADLAR.map(a=>[a,karne(300,180)])),L=O.hukum([{oy:S(ADLAR,'LONG'),karne:kr}]),s=O.hukum([{oy:S(ADLAR,'SHORT'),karne:kr}]);
  assert.equal(L.side,'LONG');assert.equal(L.guclu,true);assert.equal(s.side,'SHORT');assert.equal(s.net,-L.net);
  const y=O.hukum([{oy:S(ADLAR,'LONG'),karne:Object.fromEntries(ADLAR.map(a=>[a,karne(300,90)]))}]);assert.equal(y.side,'SHORT','hep yanılanlar ters okunur');assert.match(y.destek[0],/^↺/);
  assert.equal(O.hukum([{oy:S(ADLAR.slice(0,5),'LONG'),karne:kr}]).guclu,false,'az asker güçlü hüküm veremez');assert.equal(O.hukum([]).side,null);
});
test('R361-2: hücum hakkı ölçümle düşer; eski kapıları aşma hakkı ancak 30 ölçülmüş hükümle kazanılır',()=>{
  const k=(n,d)=>O.komutanSozu(karne(n,d));assert.deepEqual([O.komutanSozu(undefined).yetki,O.komutanSozu(undefined).kapi],[true,false]);
  assert.equal(k(29,29).kapi,false);assert.equal(k(30,20).kapi,true);assert.equal(k(100,51).kapi,false);assert.equal(k(100,40).yetki,false,'yanılan komutanın hakkı düşer');assert.equal(k(100,60).yetki,true);
});
const bullu=(x={})=>{const px=100,now=T0,c=(n,ms)=>Array.from({length:n},(_,i)=>{const t=Math.floor(now/ms)*ms-(n-i)*ms;return{openTime:t,closeTime:t+ms-1,open:px,high:px+.1,low:px-.1,close:px,volume:100}});
  return{sym:'AUSDT',uRow:{rank:1},now,frames:{'1m':c(60,6e4),'5m':c(60,3e5)},snap:{bid:99.995,ask:100.005,ageMs:20,orderFlow:{windows:{'30s':{buyRatio:.5,trades:40}}}},book:{bid:99.995,ask:100.005,receivedAt:now},
    plans:[{side:'LONG',px,stopPx:98.8,stopPct:.012,opposingWallR:3},{side:'SHORT',px,stopPx:101.2,stopPct:.012,opposingWallR:3}],policy:{evMinR:.05,marginQuote:50,leverage:10},...x}};
const ak=(side,o={})=>({at:T0,sym:'AUSDT',net:0,nL:0,nS:0,askerL:[],askerS:[],longWarriors:0,shortWarriors:0,p1R:{LONG:.5,SHORT:.5},ordu:{at:T0,sym:'AUSDT',net:side==='LONG'?.6:-.6,side,n:30,guclu:true,hafif:false,destek:['X'],itiraz:[],soz:{p:.6,n:50,olculen:.62,yetki:true,kapi:false},...o}});
test('R361-3: eski kurallar beklerken güçlü ordu hücumu başlatır; iki yön; anahtar kapalıyken yalnız ölçülür',()=>{
  assert.equal(H.evaluateHilalEntry(bullu()).decision,'WAIT');
  for(const y of ['LONG','SHORT']){const r=H.evaluateHilalEntry(bullu({akinci:ak(y)}));assert.equal(r.decision,'APPROVE',r.reason);assert.equal(r.side,y);assert.equal(r.hilalMeta.ordu.hucum,true);assert.ok(r.evR>=.05);}
  assert.equal(H.evaluateHilalEntry(bullu({akinci:ak('LONG',{at:T0+40})})).hilalMeta.ordu.hucum,true,'karar saatinden birkaç ms sonra verilen en taze hüküm atılmaz');assert.equal(H.evaluateHilalEntry(bullu({akinci:ak('LONG',{at:T0+5000})})).decision,'WAIT');
  const kap=H.evaluateHilalEntry(bullu({akinci:ak('LONG'),policy:{evMinR:.05,orduKomutan:false}}));assert.equal(kap.decision,'WAIT');
});
test('R361-4: yetkisiz, bayat, stopsuz ya da ücret sonrası eksideki hücum açılmaz',()=>{
  const g=(o,x={})=>H.evaluateHilalEntry(bullu({akinci:ak('LONG',o),...x})).decision;
  assert.equal(g({soz:{p:.5,n:90,yetki:false,kapi:false}}),'WAIT');assert.equal(g({at:T0-O.ORDU.tazeMs-1}),'WAIT');assert.equal(g({guclu:false}),'WAIT');
  assert.equal(g({},{plans:[]}),'WAIT');assert.equal(g({soz:{p:.52,n:90,yetki:true,kapi:false}},{policy:{evMinR:.3}}),'WAIT');
  assert.equal(g({soz:{p:.7,n:90,yetki:true,kapi:true}},{review350:{stopExecutionStress:{LONG:{stressLevel:'EXTREME'}}}}),'WAIT','aşırı stop kayması aşılmaz');
});
test('R361-5: ordu yalnız başlatır, veto etmez: karşı çıksa bile eski onay değişmez',()=>{
  const src=oku('hilal-saldiri.js');assert.doesNotMatch(src,/HILAL_ORDU_VETO|ORDU_KARSI/);
  const o=bullu({akinci:ak('SHORT',{guclu:false,net:-.3})}),a=H.evaluateHilalEntry(o),b=H.evaluateHilalEntry(bullu());assert.equal(a.decision,b.decision);assert.equal(a.p1R,b.p1R);
});
test('R361-6: kapı aşma hakkı olmayan komutan hiçbir kapıyı geçemez; geçilen kapı adıyla sayılır ve kalıcıdır',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'or-'));fs.mkdirSync(path.join(dir,'spartacus'),{recursive:true});let t=T0;const st=H.createHilalStore({dataDir:dir,clock:()=>t});
  assert.equal(st.kapiAsar({sym:'AUSDT',side:'LONG',ad:'KURUMSAL_AKIS'}),false);const d=st.status().ordu;assert.equal(d.toplam,Object.keys(O.YENICERI_TR).length);assert.equal(d.kapilar.length,8);assert.deepEqual(d.gecilen,{});
});
test('R361-7: geçmiş arkada bir kez okunur; İz askerleri bir saat beklemeden konuşacak veriyi bulur; karar anında ağ istenmez',async()=>{
  let t=T0,ist=0;const m=(n,ms)=>Array.from({length:n},(_,i)=>{const o=Math.floor(t/ms)*ms-(n-i)*ms,p=100+Math.sin(i/5);return[o,p,p+.5,p-.5,p+.1,1000,o+ms-1,1e5,10,500,5e4,0]});
  const tv=(k,f)=>Array.from({length:15},(_,i)=>({timestamp:t-(15-i)*3e5,[k]:f(i)}));
  const ordu=O.createOrdu({clock:()=>t,derinOku:async()=>{ist++;return{'5m':m(400,3e5),'15m':m(200,9e5),'1h':m(210,36e5),'1d':m(35,864e5),turev:{oi:tv('sumOpenInterest',i=>1000+i*5),bal:tv('longShortRatio',i=>1+i*.02),kal:tv('longShortRatio',()=>1.2),al:tv('buySellRatio',()=>1.1)}}}});
  const fr=Object.fromEntries(['1m','3m','5m','15m','30m','1h','4h'].map(tf=>[tf,m(80,ADIM[tf]).map(r=>({openTime:r[0],open:r[1],high:r[2],low:r[3],close:r[4],volume:r[5],closeTime:r[6]}))]));
  const o={sym:'AUSDT',snap:{bid:99.99,ask:100.01},frames:fr,deriv:{asOf:t,oi:{current:1080},topTraderPosLS:1.3,globalAccLS:1.2,takerBuySellRatio:1.1,funding:{ratePct:.01}}};
  ordu.oku({...o,karar:true});assert.equal(ist,0,'karar yolu veri indirmez');
  let y;for(let i=0;i<25;i++){y=ordu.oku(o);await new Promise(r=>setImmediate(r));t+=1000;}
  assert.equal(ist,1);for(const id of ['IZ_TASFIYE','IZ_AKIS','IZ_BALINA','T_SALINIM5','T_HACIM'])assert.ok(y.dolu.includes(id),id);assert.equal(ordu.durum().agirHata,0);
});
test('R361-8: mum yayını: kapanış yalnız borsanın işaretiyle kesinleşir; boşlukta eski yol; geç gelen kapanış kaçmaz',()=>{
  let t=Date.parse('2026-12-22T12:05:30Z');const M=createMumYayini({clock:()=>t,WebSocketImpl:class{send(){}close(){}}});M.iste('AUSDT');
  const ms=6e4,bas=t-3e4,satir=(o,c='100')=>[o,'100','101','99',c,'10',o+ms-1,'1000',5,'5','500','0'],k=(o,c,x)=>M._olay({e:'kline',s:'AUSDT',k:{t:o,T:o+ms-1,i:'1m',o:'100',h:'101',l:'99',c,v:'10',q:'1000',n:5,V:'5',Q:'500',x}});
  let el={raw:Array.from({length:10},(_,i)=>satir(bas-(9-i)*ms)),requestAt:t,observedAt:t};
  assert.equal(M.birlestir('AUSDT','1m',el),null,'yayın yokken eski yol');
  t+=1000;k(bas,'100.5',false);let r=M.birlestir('AUSDT','1m',el);assert.equal(r.raw.at(-1)[4],'100.5');assert.equal(r.raw.length,10);el={raw:r.raw,requestAt:r.at,observedAt:r.at};
  t+=30000;k(bas+ms,'100.7',false);assert.equal(M.birlestir('AUSDT','1m',el),null,'önceki mumun kapanış işareti gelmeden yeni mum eklenmez');
  t+=300;k(bas,'100.6',true);r=M.birlestir('AUSDT','1m',el);assert.equal(r.raw.at(-2)[4],'100.6','geç gelen kesin kapanış');assert.equal(r.raw.at(-1)[4],'100.7');el={raw:r.raw,requestAt:r.at,observedAt:r.at};
  t+=5*ms;k(bas+6*ms,'101',false);assert.equal(M.birlestir('AUSDT','1m',el),null,'boşluk');t+=20000;assert.equal(M.birlestir('AUSDT','1m',{...el,observedAt:0}),null,'susmuş yayın');M.dur();
});
test('R361-9: yayın tazeyken mum okuyucu ağa gitmez; yayın yoksa eskisi gibi indirir',async()=>{
  const src=oku('server.js'),a=src.indexOf('async function spartacusFetchFrames('),z=src.indexOf('async function fetchSp1d(',a);let kod=src.slice(a,z);for(const ad of ['spFrameCache','spHtfCache'])if(!new RegExp('const '+ad+'\\b').test(kod))kod='const '+ad+'=new Map();\n'+kod;
  const box={now:Date.parse('2026-12-22T14:07:30Z'),n:0};const D=class extends Date{static now(){return box.now}};const M=createMumYayini({clock:()=>box.now,WebSocketImpl:class{send(){}close(){}}});M.iste('AUSDT');
  const fetch=async u=>{box.n++;const q=new URL(String(u)).searchParams,ms=ADIM[q.get('interval')],n=Number(q.get('limit')),son=Math.floor(box.now/ms)*ms;return{ok:true,json:async()=>Array.from({length:n},(_,i)=>{const o=son-(n-1-i)*ms;return[o,'100','100.2','99.8','100','10',o+ms-1,'1000',5,'5','500','0']})}};
  const R=new Function('Date','fetch','AbortSignal','expectedFrameClose','parseSpartacusFrame','require',kod+'\nreturn spartacusFetchFrames;')(D,fetch,AbortSignal,sp.expectedFrameClose,sp.parseSpartacusFrame,m=>m==='./mum-yayini'?{createMumYayini:()=>M}:require(m.startsWith('./')?'../'+m.slice(2):m));
  const E={eksik:true,kisaYasMs:9000};await R('AUSDT',E);assert.equal(box.n,7);
  const yay=(tf,c,x,o)=>M._olay({e:'kline',s:'AUSDT',k:{t:o,T:o+ADIM[tf]-1,i:tf,o:'100',h:'103',l:'99',c,v:'12',q:'1200',n:6,V:'6',Q:'600',x}});
  const eski=Object.fromEntries(Object.keys(ADIM).map(tf=>[tf,Math.floor(box.now/ADIM[tf])*ADIM[tf]]));box.now=Date.parse('2026-12-22T14:08:01Z');
  yay('1m','102',true,eski['1m']);yay('1m','102.5',false,eski['1m']+6e4);for(const tf of Object.keys(ADIM))if(tf!=='1m')yay(tf,'102',false,eski[tf]);
  const f=await R('AUSDT',E);assert.equal(box.n,7,'dakika kapandığı an ağ beklenmedi');assert.equal(f['1m'].at(-1).close,102);assert.equal(f['1m'].at(-1).closeTime,sp.expectedFrameClose('1m',box.now));
  M.dur();box.now+=30000;await R('AUSDT',E);assert.ok(box.n>7,'yayın susunca indirme sürer');
});
test('R361-10: bağlantılar: defter yayından yarım saniye tazelikle; emir öncesi borsa denetimi duruyor; kayıt, anahtar ve kurulum listeleri tam',()=>{
  const s=oku('spartacus.js'),i=s.indexOf('function canliDefter('),f=s.slice(i,s.indexOf('\n  }',i)+4);let sn=null;const D=new Function('cfg','streamSnapshotOf','numOrNull','clock','bump',f+'\nreturn canliDefter;')({hilalSaldiri:true},()=>sn,v=>v==null||v===''||!Number.isFinite(Number(v))?null:Number(v),()=>T0,()=>{});
  assert.equal(D('A'),null);sn={available:true,bid:1,ask:1.01,bookAsOf:T0-250,bookReceivedAt:T0-200};assert.equal(D('A').receivedAt,T0-200);assert.equal(D('A').exchangeAt,T0-250);
  for(const x of [{bookReceivedAt:T0-600},{bookReceivedAt:T0+50},{bookReceivedAt:null},{bookAsOf:null},{bid:null},{ask:1},{available:false}]){const e=sn;sn={...e,...x};assert.equal(D('A'),null,JSON.stringify(x));sn=e;}
  assert.ok(s.split('await fetchBook(sym, { fresh: true })').length-1>=3,'emir yolundaki borsa okumaları kaldırılmadı');
  assert.match(s,/hilalEntry: l\.hilalEntry \|\| null, orduAsti: Array\.isArray\(l\.orduAsti\)/);assert.match(s,/mumYayini: \(\(\) =>/);
  for(const l of ['manage.ps1','jev-brain/JEV-DEPLOY.ps1'])for(const m of ['hilal-ordu.js','mum-yayini.js'])assert.ok(oku(l).includes("'"+m+"'"),l+' '+m);
  assert.ok(oku('office-dashboard/office-server.js').includes("'orduKomutan'"));assert.equal(oku('server.js').split("'orduKomutan'").length-1,2);const h=oku('office-dashboard/public/office.html');assert.match(h,/id="spBtnOrdu"/);assert.match(h,/wire\('spBtnOrdu',\(\)=>spSave\(\{orduKomutan:cfg\.orduKomutan===false\}\)\)/);assert.match(h,/id="spOrdu"/);
});
test('R361-11: karne özeti kısa hafızadan okunur ama yeni ders anında görünür',()=>{
  let t=T0;const B=sp.createSpartacusBrain({clock:()=>t}),ders=(id,net)=>B.record({id,mode:'LIVE',sym:'AUSDT',side:'LONG',netUsd:net,R:net/5,fillsVerified:true,exitAt:new Date(t).toISOString()});
  assert.equal(B.digest('LIVE').total.n,0);ders('a',5);assert.equal(B.digest('LIVE').total.n,1);assert.equal(B.digest('LIVE'),B.digest('LIVE'),'aynı anda ikinci hesap yok');ders('b',-3);assert.equal(B.digest('LIVE').total.n,2);const x=B.digest('LIVE');t+=5001;assert.notEqual(B.digest('LIVE'),x);
});
test('R361-12: borazan bir yöne çalmışken ordu öbür yöne döndüyse kendi planını alır; ilk yönün planı durur; ayrıcalık miras kalmaz',()=>{
  const s=oku('spartacus.js'),i=s.indexOf('    let orduSinyal = null;'),z=s.indexOf("    if (top3Arena && arenaSignal?.agent === 'ROI_AVCI' && plans.length === 1",i);assert.ok(i>0&&z>i);
  const kos=(ordu,cfg={},uret=true,agent='HILAL_3556')=>{const plans=[{side:'LONG',ilk:1}],un={SHORT:'YOK'},ist=[];const f=new Function('plans','unavailableSides','top3Arena','useHilalEntry','arenaSignal','hilalLib','hilalStore','cfg','clock','sym','buildTop3ArenaPlans','bump','frames','context','liveBook','policy','uRow','packedAt','ev',s.slice(i,z)+'\nreturn orduSinyal;');
    const sig=f(plans,un,true,true,{agent,side:'LONG',triggered:true,score:80,freshRaidReclaim:true,kinematicBacked:true,at:T0-9},H,{akinciOku:()=>ordu},cfg,()=>T0,'AUSDT',a=>{ist.push(a.arenaSignal);return uret?[{side:a.arenaSignal.side,ordu:1},{side:'LONG',ordu:1}]:[]},()=>{},{},{},{},{},{},T0,{});return{plans,un,sig,ist}};
  const r=kos(ak('SHORT'));assert.deepEqual(r.plans,[{side:'LONG',ilk:1},{side:'SHORT',ordu:1}]);assert.deepEqual(r.un,{});assert.equal(r.sig.trigger,'HILAL_ORDU_SHORT');assert.equal(r.sig.freshRaidReclaim,undefined);assert.equal(r.sig.kinematicBacked,undefined);
  for(const x of [kos(ak('LONG')),kos(ak('SHORT',{guclu:false})),kos(ak('SHORT',{soz:{p:.5,yetki:false}})),kos(ak('SHORT'),{orduKomutan:false}),kos(ak('SHORT'),{shortEnabled:false}),kos(ak('SHORT'),{},false),kos(ak('SHORT'),{},true,'ROI_AVCI'),kos(null)]){assert.equal(x.plans.length,1);assert.equal(x.sig,null);}
});
test('R361-13: yakın karşı duvarı yalnız ölçülmüş komutan aşar; ölçülmemiş komutan duvarda bekler',()=>{
  const d={plans:[{side:'LONG',px:100,stopPx:98.8,stopPct:.012,opposingWallR:.1}],reviewSeven:{LONG:{immediateBarrier:{cleared:false,closedTest:'REJECTED',netAfterFeeR:-.2}}}},g=kapi=>H.evaluateHilalEntry(bullu({...d,akinci:ak('LONG',{soz:{p:.6,n:50,olculen:.62,yetki:true,kapi}})}));
  const y=g(false);assert.equal(y.decision,'WAIT');assert.equal(y.reason,'HILAL_IMMEDIATE_OPPOSING_BARRIER');const v=g(true);assert.equal(v.decision,'APPROVE',v.reason);assert.equal(v.hilalMeta.ordu.hucum,true);
});
