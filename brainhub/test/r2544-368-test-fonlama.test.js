'use strict';
// R2544.368 TEST = CANLI: TEST kasası fonlama ödemesini borsadaki gibi işler. Uydurma anahtar, gerçek ağ yok.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {PaperExchange,writeTradingMode}=require('../binance-live-transport');
function kasa({oran=-0.02,sure=60000,ag=null}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r368-'));let now=1_000_000;writeTradingMode(root,{mode:'TEST'});const z={oran,sonraki:now+sure,okuma:0,px:{AUSDT:{bid:100,ask:100,mark:100}}};
  const kur=()=>new PaperExchange({root,clock:()=>now,priceOf:async s=>z.px[s],startBalance:1000,autoTick:false,fundingOf:async()=>{z.okuma++;if(ag?.())throw new Error('ağ yok');return{rate:z.oran,next:z.sonraki,mark:100}}});
  z.k=kur();z.yeniden=()=>{z.k=kur()};z.emir=(side,q,x={})=>z.k.handle('POST','/fapi/v1/order',{params:{symbol:'AUSDT',side,type:'MARKET',quantity:String(q),...x}});
  z.git=async ms=>{now+=ms;await z.k.tick();for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r))};z.saat=()=>now;
  z.odeme=()=>z.k.state.income.filter(x=>x.incomeType==='FUNDING_FEE');return z;
}
test('oran eksiyken LONG alır, SHORT öder; ödeme tek sefer ve kendi saatiyle yazılır',async()=>{
  for(const [yon,bek] of [['BUY',10],['SELL',-10]]){
    const z=kasa();await z.emir(yon,5);const w=z.k.state.wallet,at=z.sonraki;await z.git(1000);assert.equal(z.odeme().length,0,'saat gelmeden ödeme olmaz');
    z.sonraki+=3600e3;await z.git(60000);await z.git(1000);await z.git(1000);
    assert.deepEqual(z.odeme().map(x=>[x.symbol,Number(x.income),x.time]),[['AUSDT',bek,at]]);assert.equal(Number((z.k.state.wallet-w).toFixed(6)),bek);
  }
});
test('oran artıyken yön tersine döner',async()=>{const z=kasa({oran:0.01});await z.emir('BUY',5);await z.git(1000);z.sonraki+=3600e3;await z.git(60000);assert.equal(Number(z.odeme()[0].income),-5)});
test('ödeme saatinden önce kapanan işlem ödeme almaz; saatten hemen sonra kapanan alır',async()=>{
  const a=kasa();await a.emir('BUY',5);await a.git(1000);await a.emir('SELL',5,{reduceOnly:'true'});a.sonraki+=3600e3;await a.git(60000);assert.equal(a.odeme().length,0);
  const b=kasa();await b.emir('BUY',5);await b.git(58000);await b.git(5000-4000);b.k.clock=()=>b.sonraki+200;await b.emir('SELL',5,{reduceOnly:'true'});assert.equal(Number(b.odeme()[0].income),10,'kapanış, saniyelik tur beklenmeden önce ödemeyi yazar');
});
test('saatten sonra açılan işlem geçmiş ödemeyi almaz',async()=>{const z=kasa();await z.emir('BUY',5);await z.git(1000);await z.emir('SELL',5,{reduceOnly:'true'});const n=z.sonraki;z.sonraki+=3600e3;await z.git(n-z.saat()-500);z.k.clock=()=>n+300;await z.emir('BUY',5);assert.equal(z.odeme().length,0)});
test('oran okunamazsa ödeme uydurulmaz, işlem çalışır; yeniden açılışta bekleyen ödeme kaybolmaz',async()=>{
  const z=kasa({ag:()=>true});await z.emir('BUY',5);await z.git(1000);z.sonraki+=3600e3;await z.git(60000);assert.equal(z.odeme().length,0);assert.equal(z.k._pos('AUSDT').amt,5);
  const y=kasa();await y.emir('BUY',5);await y.git(1000);y.k._save();y.yeniden();y.sonraki+=3600e3;await y.git(60000);assert.equal(Number(y.odeme()[0].income),10);
});
test('ödemeye uzakken dakikada bir, son iki dakikada 5 saniyede bir okunur',async()=>{const z=kasa({sure:600000});await z.emir('BUY',5);for(let i=0;i<60;i++)await z.git(1000);assert.ok(z.okuma<=2,'okuma '+z.okuma);const n=z.okuma;await z.git(430000);for(let i=0;i<20;i++)await z.git(1000);assert.ok(z.okuma-n>=4&&z.okuma-n<=6,'okuma '+(z.okuma-n))});
