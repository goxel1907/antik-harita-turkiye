'use strict';
// R2544.278 SEPET CANLI geçişi (08.12 19:41: SEPET kartındaki CANLI düğmesi GO_LIVE'da LANES_NONE_SELECTED aldı — R2544.277'deki benim eksiğim).
// SEPET'in CANLI anahtarı açıksa SEPET bir hattır; gereken bakiye iki bacağın marjı (1 AL + 1 SAT). Kullanıcı marjı 30 $ yaptı.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {readTradingMode,writeTradingMode}=require('../binance-live-transport');
const T3=require('../top3-hunter'),S=require('../sepet');

const FAKE={apiKey:'fake-test-key-r57',apiSecret:'fake-test-secret-r57'}; // made-up, never real
const ok=body=>({ok:true,status:200,async text(){return JSON.stringify(body);}});
function fixture({mode='TEST',lanes=undefined,top3=null,realAvail=250,scanner=null,zirve5=null}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'r57-'));fs.mkdirSync(path.join(root,'config'));
  fs.writeFileSync(path.join(root,'config','live-policy.json'),JSON.stringify({armMinutes:1440,expectedLeverage:5,maxEntryDeviationPct:1,limits:{maxRiskPctPerTrade:1,maxNotionalPctPerTrade:20,maxDailyLossPct:100,maxOpenPositions:3,maxFamilyExposurePct:40},apiPermissions:{configured:true,futuresEnabled:true,withdrawalsEnabled:false,ipRestricted:true}}));
  fs.writeFileSync(path.join(root,'config','leader-auto.json'),JSON.stringify({enabled:false,marginQuote:32,leverage:10,maxOpenPositions:1,allowLong:true,allowShort:true}));
  if(lanes!==undefined)fs.writeFileSync(path.join(root,'config','lane-selection.json'),JSON.stringify(lanes));
  if(top3)fs.writeFileSync(path.join(root,'config','top3-hunter.json'),JSON.stringify(top3));
  // R2544.67.2: ZİRVE-5 is a lane of its own (default ON); a 'no lane' fixture switches it off
  if(zirve5||(top3&&top3.enabled===false))fs.writeFileSync(path.join(root,'config','zirve5.json'),JSON.stringify(zirve5||{enabled:false}));
  writeTradingMode(root,{mode,changedAt:'2026-10-13T10:00:00.000Z',testStartedAt:null,testAutoRun:mode==='TEST'});
  const state={now:1791370000000,realAvail,realWallet:realAvail,realPositions:[],calls:[]},events=[];
  const fetchImpl=async(url,o={})=>{const u=new URL(url),p=u.pathname,m=o.method||'GET';state.calls.push(`${m} ${p}`);
    if(p==='/fapi/v1/time')return ok({serverTime:state.now});
    if(p==='/fapi/v1/ticker/bookTicker')return ok({symbol:u.searchParams.get('symbol'),bidPrice:'10',askPrice:'10.01'});
    if(p==='/fapi/v3/account')return ok({availableBalance:String(state.realAvail),totalWalletBalance:String(state.realWallet),positions:[]});
    if(p==='/fapi/v3/positionRisk')return ok(state.realPositions);
    if(p==='/fapi/v1/positionSide/dual')return ok({dualSidePosition:false});
    if(p==='/fapi/v1/income')return ok([]);
    throw new Error('UNEXPECTED '+m+' '+p);};
  const controller=require('../live-controller').createLiveController({root,clock:()=>state.now,store:{journal:(k,s,p)=>events.push({k,s,p})},
    scanner:scanner||{scan:async()=>({})},pipeline:{},committee:async()=>({}),credentials:FAKE,fetchImpl,paperAutoTick:false,defaultTradingMode:'TEST',
    market:{marketStream:{snapshot:()=>({available:false}),ensureSymbol(){}}}});
  const oto=()=>JSON.parse(fs.readFileSync(path.join(root,'config','leader-auto.json'),'utf8')).enabled;
  const t3=()=>T3.readTop3Config(root);
  const settle=async(until,n=8)=>{for(let i=0;i<n&&!until();i++){state.now+=5000;await controller.testSupervisorTick();}};
  return {root,state,events,controller,oto,t3,settle,kinds:k=>events.filter(e=>e.k===k)};
}


test('R2544.284 SEPET dosyada CANLI açık kalmış olsa da hat sayılmaz (SPARTACUS ajanı): başka hat yoksa GO_LIVE LANES_NONE_SELECTED, sistem CANLI kipe geçmez',async()=>{
  const f=fixture({lanes:{normal:false},top3:{enabled:false},realAvail:88.88});
  S.writeConfig(f.root,{exec:{test:true,live:true,marginQuote:30,leverage:10}});
  await f.controller.testSupervisorTick();
  const r=await f.controller.runControl({action:'GO_LIVE'});
  assert.equal(r.ok,false);assert.ok(JSON.stringify(r).includes('LANES_NONE_SELECTED'),JSON.stringify(r.reasons||r));
  assert.notEqual(readTradingMode(f.root).mode,'LIVE');
});
test('R2544.278 SEPET için gereken bakiye iki bacağın marjı: 30 $ marj → 60 $ (+%5 pay); yetmezse reddedilir', { skip: 'R2544.284 (kullanıcı 09.12 tek çatı): SEPET SPARTACUS ajanı oldu; kendi emri, kendi JEV çağrısı ve kendi zarar sınırı yok' }, async()=>{
  const f=fixture({lanes:{normal:false},top3:{enabled:false},realAvail:50});
  S.writeConfig(f.root,{exec:{test:true,live:true,marginQuote:30,leverage:10}});
  await f.controller.testSupervisorTick();
  const r=await f.controller.runControl({action:'GO_LIVE'});
  assert.deepEqual(r.reasons,['BINANCE_BALANCE_TOO_LOW']);assert.equal(r.detail.required,60/0.95);
});
test('R2544.278 SEPET CANLI anahtarı kapalıysa (ve başka hat yoksa) GO_LIVE yine LANES_NONE_SELECTED',async()=>{
  const f=fixture({lanes:{normal:false},top3:{enabled:false}});
  S.writeConfig(f.root,{exec:{test:true,live:false,marginQuote:30,leverage:10}});
  await f.controller.testSupervisorTick();
  assert.deepEqual((await f.controller.runControl({action:'GO_LIVE'})).reasons,['LANES_NONE_SELECTED']);
});
