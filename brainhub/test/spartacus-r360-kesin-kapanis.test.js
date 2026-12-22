'use strict';
// 22.12 CANLI: kapanıştan 0,35 sn sonra okunan 5/15 dk mumu geçiciydi, saklandı ve 268 karar CLOSE_CONFLICT ile düştü.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const kok=process.env.R360_KOK||path.join(__dirname,'..'),sp=require(path.join(kok,'spartacus'));
const DK=60000,ADIM={'1m':DK,'3m':3*DK,'5m':5*DK,'15m':15*DK,'30m':30*DK,'1h':60*DK,'4h':240*DK};
function okuyucu(kesinMs=5000){
  const src=fs.readFileSync(path.join(kok,'server.js'),'utf8').replace(/\r\n/g,'\n');
  const a=src.indexOf('async function spartacusFetchFrames('),z=src.indexOf('async function fetchSp1d(',a);assert.ok(a>0&&z>a);
  let kod=src.slice(a,z);for(const ad of ['spFrameCache','spHtfCache'])if(!new RegExp('const '+ad+'\\b').test(kod))kod='const '+ad+'=new Map();\n'+kod;
  const box={now:0,ist:[],bozuk:false,sapma:{}},D=class extends Date{static now(){return box.now}};
  // Borsa: kapanan son mumun fiyatı kesinMs dolana kadar 100, sonra 101. sapma[tf]: o dilim için ayrı (geç) kesinleşme
  const fetch=async u=>{const q=new URL(String(u)).searchParams,tf=q.get('interval'),n=Number(q.get('limit')),ms=ADIM[tf];box.ist.push(tf+(n===2?'*':''));if(box.bozuk)throw Error('ag');
    const son=Math.floor(box.now/ms)*ms;return{ok:true,json:async()=>Array.from({length:n},(_,i)=>{const o=son-(n-1-i)*ms,kapanis=o+ms-1,c=box.now-kapanis<(box.sapma[tf]??kesinMs)?'100':'101';return[o,'100','102','99','' +c,'10',kapanis,'1000',5,'5','500','0']})}};
  const S=new Function('Date','fetch','AbortSignal','expectedFrameClose','parseSpartacusFrame','require',kod+'\nreturn{oku:spartacusFetchFrames};')(D,fetch,AbortSignal,sp.expectedFrameClose,sp.parseSpartacusFrame,m=>require(m.startsWith('./')?path.join(kok,m.slice(2)):m));
  return{box,oku:ms=>S.oku('AUSDT',{eksik:true,kisaYasMs:ms??9000}),al:()=>box.ist.splice(0).sort().join(',')};
}
const T=s=>Date.parse('2026-12-22T'+s+'Z');
const uyumsuz=f=>Object.keys(ADIM).filter(tf=>{const b=f[tf].at(-1),r=f['1m'].find(x=>x.closeTime===b.closeTime);return r&&r.close!==b.close});
test('R360-1: kapanıştan hemen sonra okunan 5/15 dk mumu kesinleşince yenilenir; dilimler tutar',async()=>{
  const {box,oku}=okuyucu();box.now=T('14:14:40');await oku();
  box.now=T('14:15:00.400');await oku(7000);
  for(const s of ['14:15:12','14:15:25','14:16:20','14:19:50']){box.now=T(s);const f=await oku();assert.deepEqual(uyumsuz(f),[],s);assert.equal(f['5m'].at(-1).close,101,s);assert.equal(f['15m'].at(-1).close,101,s);}
});
test('R360-2: geçici kapanış yalnız bir kez daha okunur; sonra ek istek gitmez',async()=>{
  const {box,oku,al}=okuyucu();box.now=T('14:15:00.400');await oku();al();
  box.now=T('14:15:11');await oku();const ilk=al().split(',');assert.ok(ilk.includes('5m')&&ilk.includes('15m'),ilk.join());
  box.now=T('14:15:21');await oku();assert.equal(al(),'1m,3m');box.now=T('14:15:23');await oku();assert.equal(al(),'');
});
test('R360-3: saat başında üst dilimler de (30m/1h/4h) kesinleşir',async()=>{
  const {box,oku}=okuyucu();box.now=T('16:00:00.500');await oku();box.now=T('16:00:15');const f=await oku();
  for(const tf of Object.keys(ADIM))assert.equal(f[tf].at(-1).close,101,tf);
});
test('R360-4: ilk saniyelerde tutmayan dilim hemen yeniden okunur, tutanlara dokunulmaz',async()=>{
  const {box,oku,al}=okuyucu(1000);box.now=T('14:15:00.400');await oku();al();
  box.now=T('14:15:09.600');const f=await oku();const g=al();assert.deepEqual(uyumsuz(f),[]);assert.ok(g.includes('5m')&&g.includes('15m')&&!/30m|1h|4h/.test(g),g);
});
test('R360-5: ağ hatasında yenileme eldeki güncel kapanışı gerçek saatiyle bırakır, mum kaybolmaz',async()=>{
  const {box,oku}=okuyucu();box.now=T('14:15:00.400');const at=(await oku()).observations['5m'].observedAt;box.bozuk=true;box.now=T('14:15:12');
  const f=await oku();assert.equal(f['5m'].at(-1).closeTime,sp.expectedFrameClose('5m',box.now));assert.equal(f.observations['5m'].observedAt,at);
});
test('R360-6: çakışma denetimi yerinde; ikinci deneme mumların hepsini baştan okur',()=>{
  const src=fs.readFileSync(path.join(kok,'spartacus.js'),'utf8'),a=src.indexOf('async function reviewWithCommander('),R=src.slice(a,src.indexOf('function komutanPostasiniIsle',a));
  assert.match(R,/const hizliMum=reviewArgs\._retry!=='CLOSE_CONFLICT'/);assert.equal((R.match(/kareOku\(useHilalEntry&&hizliMum/g)||[]).length,4);
  assert.match(R,/if\(evidence\.reviewSeven\.conflicts\.length\)\{\s*if\(!reviewArgs\._retry\)return restart\('CLOSE_CONFLICT'\);/);
});
