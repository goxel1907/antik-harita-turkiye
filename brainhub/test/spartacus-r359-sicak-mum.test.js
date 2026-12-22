'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const sp=require('../spartacus'),DK=60000,ADIM={'1m':DK,'3m':3*DK,'5m':5*DK,'15m':15*DK,'30m':30*DK,'1h':60*DK,'4h':240*DK};
// server.js'in gerçek mum okuyucusu, uydurma borsa ile
function okuyucu(){
  const src=fs.readFileSync(path.join(__dirname,'..','server.js'),'utf8').replace(/\r\n/g,'\n');
  const a=src.indexOf('async function spartacusFetchFrames('),z=src.indexOf('async function fetchSp1d(',a);assert.ok(a>0&&z>a);
  let kod=src.slice(a,z);for(const ad of ['spFrameCache','spHtfCache'])if(!new RegExp('const '+ad+'\\b').test(kod))kod='const '+ad+'=new Map();\n'+kod;
  const box={now:Date.parse('2026-12-22T14:07:20Z'),ist:[],bozuk:false};
  const D=class extends Date{static now(){return box.now}};
  const fetch=async u=>{const q=new URL(String(u)).searchParams,tf=q.get('interval'),n=Number(q.get('limit')),ms=ADIM[tf];box.ist.push(tf+(n===2?'*':''));if(box.bozuk)throw Error('ag');
    const son=Math.floor(box.now/ms)*ms;return{ok:true,json:async()=>Array.from({length:n},(_,i)=>{const o=son-(n-1-i)*ms;return[o,'100','100.2','99.8','100','10',o+ms-1,'1000',5,'5','500','0']})}};
  const S=new Function('Date','fetch','AbortSignal','expectedFrameClose','parseSpartacusFrame','require',kod+'\nreturn{oku:spartacusFetchFrames,hizli:fastSpRawOf};')(D,fetch,AbortSignal,sp.expectedFrameClose,sp.parseSpartacusFrame,m=>require(m.startsWith('./')?'../'+m.slice(2):m));
  return{box,S,al:()=>box.ist.splice(0).sort().join(',')};
}
const E=ms=>({eksik:true,kisaYasMs:ms});
test('R359-1: yalnız eksik ya da eskimiş mum okunur; taze örnek varken hiç istek gitmez',async()=>{
  const {box,S,al}=okuyucu();const f=await S.oku('AUSDT',E(9000));assert.equal(al().split(',').length,7);assert.equal(f['1m'].at(-1).closeTime,sp.expectedFrameClose('1m',box.now));
  box.now+=5000;await S.oku('AUSDT',E(9000));assert.equal(al(),'');
  box.now+=5000;const g=await S.oku('AUSDT',E(9000));assert.equal(al(),'1m,3m','yalnız eskiyen kısa dilimler');assert.equal(g.observations['1m'].observedAt,box.now);assert.equal(g['4h'].at(-1).closeTime,sp.expectedFrameClose('4h',box.now));
  await S.oku('AUSDT',{fresh:true});assert.equal(al().split(',').length,7,'eski yol (JEV) aynen baştan okur');
  await S.oku('AUSDT',E(0));box.now+=1;al();await S.oku('AUSDT',E(0));assert.equal(al(),'1m,3m');
});
test('R359-2: dakika ve 5 dakika kapanınca kapanan dilimler yeniden okunur; bayat kapanış asla dönmez',async()=>{
  const {box,S,al}=okuyucu();await S.oku('AUSDT',E(9000));al();
  box.now=Date.parse('2026-12-22T14:08:06Z');let f=await S.oku('AUSDT',E(9000));assert.equal(al(),'1m,3m');assert.equal(f['1m'].at(-1).closeTime,sp.expectedFrameClose('1m',box.now));
  box.now=Date.parse('2026-12-22T14:10:06Z');f=await S.oku('AUSDT',E(9000));assert.equal(al(),'1m,3m,5m');for(const tf of Object.keys(ADIM))assert.equal(f[tf].at(-1).closeTime,sp.expectedFrameClose(tf,box.now),tf);
  box.now=Date.parse('2026-12-22T14:11:00.400Z');f=await S.oku('AUSDT',E(9000));assert.match(al(),/1m,1m\*/,'kapanışın ilk 4,5 sn’sinde ikinci doğrulama sürer');
});
test('R359-3: ağ hatasında eldeki güncel kapanış gerçek okunma saatiyle kalır; kapanış eskiyse mum verilmez',async()=>{
  const {box,S,al}=okuyucu();const f=await S.oku('AUSDT',E(9000)),at=f.observations['1m'].observedAt;box.bozuk=true;box.now+=12000;
  let g=await S.oku('AUSDT',E(9000));assert.equal(g['1m'].at(-1).closeTime,f['1m'].at(-1).closeTime);assert.equal(g.observations['1m'].observedAt,at,'yaş gizlenmez');
  box.now=Date.parse('2026-12-22T14:08:06Z');g=await S.oku('AUSDT',E(9000));assert.equal(g['1m'],undefined);
});
function kur(oku,{arm=true,hilal=true}={}){
  const box={now:Date.parse('2026-12-22T14:07:20Z'),arm},root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-r359-'));fs.mkdirSync(path.join(root,'data','spartacus'),{recursive:true});
  sp.writeConfig(root,{commanderScan:true,test:true,live:false,committeeEnabled:false,jevEnabled:false,hilalSaldiri:hilal,marginQuote:30,leverage:12,maxPositions:1});
  const S=sp.createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>box.now,autoTimers:false,testMode:()=>true,armed:()=>box.arm,credentials:()=>null,fetchFrames:(s,o)=>oku(s,o,box),fetchUniverse:async()=>[]});
  return{box,t:S._test,bek:()=>new Promise(q=>setTimeout(q,5))};
}
const kare=n=>({'1m':[{closeTime:sp.expectedFrameClose('1m',n)}],observations:{'1m':{observedAt:n},'3m':{observedAt:n}}});
test('R359-4: ısıtma: coin başına tek istek, 8 sn’de bir ve dakika kapanınca hemen; hata aralığı uzatır, akışı bozmaz',async()=>{
  const ist=[];let bozuk=false;const {box,t,bek}=kur(async(s,o,b)=>{ist.push([s,o]);if(bozuk)throw Error('x');return kare(b.now)}),L=['A','B','C'];
  assert.equal(t.kareIsit(L),3);assert.equal(t.kareIsit(L),0,'bekleyen varken ikinci istek yok');await bek();assert.deepEqual(ist.map(x=>x[0]),L);assert.equal(ist[0][1].eksik,true);
  box.now+=7000;assert.equal(t.kareIsit(L),0);box.now+=1500;assert.equal(t.kareIsit(L),3);await bek();
  box.now=Date.parse('2026-12-22T14:08:00.200Z');assert.equal(t.kareIsit(L),0,'yeni mum henüz oluşmadı');box.now+=300;assert.equal(t.kareIsit(L),3);await bek();
  bozuk=true;box.now+=9000;let n=0;for(let i=0;i<60;i++){n+=t.kareIsit(['A']);await bek();box.now+=500;}assert.ok(n>=3&&n<=9,'30 sn’de '+n);assert.ok(t.telemetry.kareIsitmaHata>=3);
  bozuk=false;box.now+=9000;t.kareIsit(['D']);await bek();assert.deepEqual([...t.kareIsi.keys()],['D']);
});
test('R359-5: ısıtma yalnız sistem çalışırken ve Hilal açıkken; karar yolu Hilal’de eksik mumu, JEV’de eskisi gibi hepsini okur',async()=>{
  assert.equal(kur(async()=>null,{arm:false}).t.kareNobet(),0);assert.equal(kur(async()=>null,{hilal:false}).t.kareNobet(),0);
  const {t}=kur(async()=>null);assert.deepEqual(t.kareOku(false),{fresh:true});assert.deepEqual(t.kareOku(true),{eksik:true,kisaYasMs:9000});assert.deepEqual(t.kareOku(true,0),{eksik:true,kisaYasMs:0});
  const src=fs.readFileSync(path.join(__dirname,'..','spartacus.js'),'utf8'),a=src.indexOf('async function reviewWithCommander('),z=src.indexOf('function komutanPostasiniIsle',a);assert.ok(a>0&&z>a);
  assert.equal((src.slice(a,z).match(/fetchFrames, ?sym, ?kareOku\(useHilalEntry&&hizliMum/g)||[]).length,4);assert.doesNotMatch(src.slice(a,z),/fetchFrames, ?sym, ?\{ ?fresh: ?true/);
  assert.match(src,/now - obs\.observedAt > MAX_ARENA_TRIGGER_AGE_MS/,'15 sn tazelik kuralı yerinde');assert.match(src,/const MAX_ARENA_TRIGGER_AGE_MS = 15_000;/);
});
