'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const engine=require('../engine'),{marketPacket}=require('../jev-market-packet');
const {createSpartacus,writeConfig,commanderEntryContext}=require('../spartacus');
const {createJevClient,protectedCoreTruth}=require('../jev-decision');
const {expandMarketPacket}=require('../jev-wire-market');
test('exchange identity reaches the actual fetch and exact archived body; R2544.284: BTC comparison never does (arena coins do not follow BTC)',async()=>{
 const now=1796425808000,root=fs.mkdtempSync(path.join(os.tmpdir(),'sp-identity-wire-'));
 writeConfig(root,{commanderScan:true,test:true,committeeEnabled:false,entryMode:'MARKET',marginQuote:35,leverage:10,maxPositions:2});
 fs.writeFileSync(path.join(root,'config','jev.json'),'{"enabled":true}');
 const frames=Object.fromEntries([['1m',60000],['3m',180000],['5m',300000],['15m',900000]].map(([tf,ms])=>[tf,Array.from({length:64},(_,i)=>({
  openTime:Math.floor(now/ms)*ms-(64-i)*ms,closeTime:Math.floor(now/ms)*ms-(63-i)*ms-1,
  open:100,high:100.6,low:99.4,close:100,volume:10000
 }))]));
 const analyses=Object.fromEntries(Object.entries(frames).map(([tf,k])=>[tf,engine.structure(k,tf)]));
 frames.requireShortFrames=true;
 frames.observations=Object.fromEntries(Object.keys(analyses).map(tf=>[tf,{requestAt:now-175,observedAt:now-60}]));
 const btc=Object.fromEntries(Object.entries(analyses).map(([tf,f])=>[tf,{...f,closedCandle:{...f.closedCandle,open:100,close:99}}]));
 const quote={bid:100,ask:100.01,bidQty:2000,askQty:2000};let sent,requests=0,mutations=0;
 const client=createJevClient({root,clock:()=>now,apiKey:'sk-or-v1-'+'x'.repeat(40),fetchImpl:async(_url,init)=>{
  sent=JSON.parse(init.body);return new Response(JSON.stringify({answers:{decision:{choice:'WAIT'},reason:{choice:'STRUCTURE'}}}));
 }});
 const scanner=createSpartacus({root,dataDir:path.join(root,'data'),clock:()=>now,autoTimers:false,armed:()=>true,testMode:()=>true,
  credentials:()=>({apiKey:'TESTKEY',apiSecret:'TESTSECRET'}),
  fetchUniverse:async()=>[{symbol:'SOXSUSDT',quoteVolume:90e6},{symbol:'ETHUSDT',quoteVolume:90e6}],fetchFrames:async()=>frames,
  fetchBook:async()=>quote,commanderMarket:async symbol=>marketPacket({symbol,frames:analyses,livePrice:100,
   microstructure:{available:true,...quote},global:{btc:{available:true,asOf:now,frames:btc}}}),
  streamSnapshotOf:symbol=>({symbol,available:true,asOf:now,bookAsOf:now,cvdAsOf:now,spreadBps:1,orderFlow:{windows:{'30s':{buyRatio:.7,priceMoveBps:12,trades:50,coverageMs:29999}}}}),
  microstructureOf:async()=>({available:true,l2DepthUsd:30000}),jevCommander:client.sovereignSpartacusCommander,
  sepetAgent:()=>({at:new Date(now-60000).toISOString(),by:'KURAL',long:'SOXSUSDT',short:'ETHUSDT',sira:[{sym:'SOXSUSDT',rank:1,score:0.31},{sym:'ETHUSDT',rank:2,score:-0.2}]}),
  transport:{async _fetchJson(method,endpoint){
   if(method!=='GET'){mutations++;throw Error('No mutations allowed in this test');}
   if(endpoint==='/fapi/v1/exchangeInfo'){requests++;return {symbols:[{symbol:'SOXSUSDT',contractType:'TRADIFI_PERPETUAL',underlyingType:'EQUITY',underlyingSubType:['TradFi'],baseAsset:'SOXS',quoteAsset:'USDT',marginAsset:'USDT',status:'TRADING',filters:[]}]};}
   return [];
  }}
 });
 assert.equal((await scanner.scanTick()).ok,true);
 assert.ok(sent,'actual JEV adapter fetch must receive the packet');
 const evidence=require('../jev-complete-context').expandDecisionState(sent.state).record.evidence;
 assert.equal(sent.state.record.evidence.executionContexts[0].closed1m.candles.rows.length,64);
 for (const tf of ['1m','3m']) {
  const timing=expandMarketPacket(sent.state.coreMarketPacket).timingFrames[tf];
  assert.equal(timing.fresh,true);
  assert.equal(timing.asOf,frames[tf].at(-1).closeTime);
  assert.equal(timing.closedCandle.closeTime,evidence.timing.frames[tf].lastClosedAt);
  assert.equal(timing.ageMs,60);
 }
 assert.equal(evidence.kartalGoz.windows['30s'].valid,true);
 assert.ok(evidence.kartalGoz.theses.LONG.support.includes('30s:BUY_PRICE_PROGRESS'));
 assert.equal(evidence.kartalGoz.canVeto,false);assert.match(sent.state.description,/record.evidence.kartalGoz/);
 assert.ok(!sent.state.description.includes('reject counter-trend knife-catch LONGs'));
 assert.equal(evidence.instrument.underlyingType,'EQUITY');assert.equal(evidence.instrument.contractType,'TRADIFI_PERPETUAL');
 assert.equal(evidence.instrument.asOf,now);assert.equal(evidence.instrument.available,true);
 assert.ok(evidence.executionContexts.length>0);assert.equal(evidence.executionContexts[0].closed1m.candles.length,64);
 for(const tf of ['3m','5m']){assert.equal(evidence.executionContexts[0].timeframes[tf].candles.length,64);assert.equal(evidence.executionContexts[0].timeframes[tf].status,'CURRENT');}
 assert.equal(evidence.executionContexts[0].closed1m.status,'CURRENT');assert.equal(evidence.executionContexts[0].advisoryOnly,true);
 assert.equal(evidence.benchmarkComparison,undefined,'R2544.284: BTC kıyası JEV paketine girmez');
 assert.ok(!expandMarketPacket(sent.state.coreMarketPacket)?.global?.btc,'R2544.284: çekirdek pakette BTC çerçevesi yok');
 // R2544.284 SEPET ajanı: göreli güç seçimi JEV'e kanıt olarak gider (emir değil)
 assert.equal(evidence.agents.sepet.pick,'LONG');assert.equal(evidence.agents.sepet.rank,1);assert.equal(evidence.agents.sepet.of,2);
 assert.match(sent.state.description,/record\.evidence\.agents\.sepet/);
 assert.ok(!/benchmarkComparison|BTC is context/.test(JSON.stringify(sent.state.description)),'R2544.284: talimatta BTC kıyası yok');
 assert.equal(protectedCoreTruth(sent).entryGate.evidence.instrument.underlyingType,'EQUITY');
 const files=fs.readdirSync(path.join(root,'logs','entry-decisions'));
 const archive=JSON.parse(fs.readFileSync(path.join(root,'logs','entry-decisions',files.find(n=>n.endsWith('.json')))));
 assert.deepEqual(archive.body,sent);assert.equal(archive.bytes,Buffer.byteLength(JSON.stringify(sent)));
 assert.equal(requests,1);assert.equal(mutations,0);
 const entry=commanderEntryContext({cand:{side:'LONG',px:100,stopPx:99,targetPx:102},jev:{},evidence});
 assert.deepEqual(entry.kartalGoz,evidence.kartalGoz);
 assert.deepEqual(entry.instrument,evidence.instrument);assert.equal(entry.benchmarkAtEntry,undefined);
 const deploy=fs.readFileSync(path.join(__dirname,'..','jev-brain','JEV-DEPLOY.ps1'),'utf8');
 assert.ok(deploy.includes("'kartal-goz.js'"));
 assert.ok(deploy.includes("'spartacus-market-evidence.js'"),'new dependency must be hash-verified by deploy');
 const manage=fs.readFileSync(path.join(__dirname,'..','manage.ps1'),'utf8');
 assert.ok(manage.includes("'kartal-goz.js'"));
 assert.ok(manage.includes("'spartacus-market-evidence.js'"),'new dependency must be copied by manage.ps1');
});

test('R241 blocked Commander fixtures stay <=48KB with R242 instrument, benchmarkComparison and prompt text',()=>{
 const fixtures=require('./fixtures/r241-commanders.json');
 const {prepareDecisionRequest}=require('../jev-decision');
 const {instrumentEvidence,benchmarkComparison}=require('../spartacus-market-evidence');
 for(const fixture of fixtures){
  const body=structuredClone(fixture.body);
  body.state.coreMarketPacket=expandMarketPacket(body.state.coreMarketPacket);
  body.state.record.evidence=expandMarketPacket(body.state.record.evidence);
  const packedAt=body.state.record.evidence.timing?.packedAt||body.state.coreMarketPacket?.global?.btc?.asOf;
  const sym=body.state.record.symbol;
  body.state.record.evidence.instrument=instrumentEvidence({symbol:sym,contractType:'PERPETUAL',underlyingType:'COIN',underlyingSubType:['DeFi'],baseAsset:sym.replace('USDT',''),quoteAsset:'USDT',marginAsset:'USDT',status:'TRADING'},sym,packedAt-5000,packedAt);
  body.state.record.evidence.benchmarkComparison=benchmarkComparison(body.state.coreMarketPacket,packedAt);
  body.state.description='Choose LONG, SHORT or WAIT. record.evidence.instrument is exchange product identity; EQUITY/TradFi is not a crypto altcoin. benchmarkComparison compares identical closed candles in percentage points, not correlation or a win probability. BTC is context, not an automatic direction veto. '+body.state.description.replace(/^Choose LONG, SHORT or WAIT\. /,'');
  const result=prepareDecisionRequest(body);
  assert.equal(result.ok,true,fixture.id+' failed: '+JSON.stringify(result.diagnostics));
  assert.ok(result.diagnostics.bytes<=48000,fixture.id+' bytes='+result.diagnostics.bytes);
  assert.equal(result.diagnostics.coreTruthProtected,true);
  const ev=expandMarketPacket(result.body.state.record.evidence);
  assert.equal(ev.instrument.underlyingType,'COIN');
  assert.equal(ev.benchmarkComparison.frames['5m'].available,true);
  assert.equal(ev.benchmarkComparison.frames['15m'].available,true);
 }
});
