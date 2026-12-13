'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {commanderEntryContext,executionContextEvidence,createSpartacusBrain,commanderCaseDigest,managementMicroContext}=require('../spartacus');
test('1m plan remains 1m in saved entry context, with its agent and stop basis',()=>{
 const x=commanderEntryContext({cand:{side:'LONG',ownerTF:'1m',stopBasis:'1M_VURKAC_SWING',top3Agent:'TOP3_PULLBACK_CONTINUATION',top3Trigger:'PULLBACK_LONG'},jev:{},evidence:{}});
 assert.equal(x.ownerTF,'1m');assert.equal(x.stopBasis,'1M_VURKAC_SWING');assert.equal(x.top3Agent,'TOP3_PULLBACK_CONTINUATION');
});
test('legacy 15m label cannot override a recorded 1m stop basis',()=>{
 const x=executionContextEvidence({side:'SHORT',stopBasis:'1M_VURKAC_SWING',entryContext:{ownerTF:'15m'}},null,{},120000);
 assert.equal(x.ownerTF,'1m');assert.equal(x.thesisTF,'15m');assert.equal(x.closed1m.available,false);assert.equal(x.ownerLabelCorrected,true);
 assert.equal(x.advisoryOnly,true);assert.equal(x.flow.windowConflict,null);
});
test('1m evidence separates forming candle, closed bars and opposing flow windows',()=>{
 const closed=Array.from({length:20},(_,i)=>({openTime:i*60000,closeTime:(i+1)*60000-1,open:100,high:102,low:99,close:101,volume:10}));
 const now=1200100,forming={openTime:1200000,closeTime:1259999,last:104};
 const frames={'1m':closed,observations:{'1m':{observedAt:1200000,forming}}};
 const micro={flow:{window30s:{buyRatio:.4},window120s:{buyRatio:.7}},l2:{available:true,spreadBps:4,depthUsd:10000}};
 const x=executionContextEvidence({side:'LONG',ownerTF:'1m'},frames,micro,now);
 assert.equal(x.closed1m.lastClosedAt,1199999);assert.equal(x.closed1m.status,'CURRENT');assert.equal(x.closed1m.candles.length,20);
 assert.equal(x.forming1m.last,104);assert.equal(x.flow.windowConflict,true);assert.ok(x.noise.atr14Pct>0);
 assert.equal(x.action,undefined);assert.equal(x.block,undefined);assert.deepEqual(frames['1m'],closed);
});
test('future observations and unclosed bars are never called current evidence',()=>{
 const x=executionContextEvidence({side:'LONG',ownerTF:'1m'},{'1m':[{open:1,high:2,low:1,close:2,closeTime:180000}],observations:{'1m':{observedAt:180001}}},{},120000);
 assert.equal(x.closed1m.available,false);assert.equal(x.observationAgeMs,null);assert.equal(x.observationState,'FUTURE');
});
function add(brain,id,why,net){brain.record({id,sym:'XUSDT',side:'LONG',setup:'JEV_COMMANDER_15M',mode:'LIVE',exitAt:id,why,netUsd:net,rMultiple:net,mfeR:1,feeUsd:.1,fillsVerified:true,exitQuantityComplete:true});}
test('manual and unknown outcomes stay in money totals but not bot exit lessons, win or loss',()=>{
 const b=createSpartacusBrain();add(b,'1','JEV_CIK',1);add(b,'2','USER_MANUAL',2);add(b,'3','EXTERNAL_UNKNOWN',-3);
 const c=b.jevContext('XUSDT','LONG','JEV_COMMANDER_15M');assert.equal(c.overall.netUsd,0);assert.equal(c.overall.n,3);
 assert.equal(c.exitLearning.eligible.n,1);assert.equal(c.exitLearning.excluded.n,2);
 assert.ok(c.cases.some(x=>x.why==='EXTERNAL_UNKNOWN'&&x.exitAttribution.authority==='UNKNOWN'&&!x.exitAttribution.exitLearningEligible));
 assert.ok(!c.advisories.some(x=>x.includes('kısmi kâr')));assert.ok(!b.all().find(x=>x.id==='2').autopsyTr.includes('Temiz kazanç'));
 assert.ok(!b.all().find(x=>x.id==='3').autopsyTr.includes('kâr kilidi'));
 const wire=commanderCaseDigest(c);assert.deepEqual(wire.exitLearning,c.exitLearning);assert.ok(wire.cases.every(x=>x.exitAttribution));
});
test('unknown closure is not relabeled as user manual; verified system exits retain attribution',()=>{
 const b=createSpartacusBrain();add(b,'1','EXTERNAL_UNKNOWN',2);add(b,'2','KAR_STOPU',-1);
 assert.equal(b.all()[0].why,'EXTERNAL_UNKNOWN');assert.equal(b.all()[0].exitAttribution.authority,'UNKNOWN');
 assert.equal(b.all()[1].exitAttribution.authority,'SYSTEM');assert.equal(b.digest('LIVE').total.netUsd,1);
});
test('existing microstructure agents retain pulls, replenishment and trap evidence in management',()=>{
 const m={available:true,asOf:10,preEntry:{trapRiskIndex:.8},possibleLiquidityPulls:[{side:'BID'}],replenishment:[{side:'ASK'}],liqCascade:{available:true},bidWalls:[1,2,3],askWalls:[4,5,6],micropriceBps:-2};
 const x=managementMicroContext(m,20);for(const k of ['preEntry','possibleLiquidityPulls','replenishment','liqCascade','micropriceBps'])assert.deepEqual(x[k],m[k]);
 assert.deepEqual(x.l2.bidWalls,m.bidWalls);assert.deepEqual(x.l2.askWalls,m.askWalls);
});

test('short frame freshness includes 1m/3m boundaries and labels missing 3m explicitly',()=>{
 const {expectedFrameClose}=require('../spartacus');
 assert.equal(expectedFrameClose('1m',360001),359999);
 assert.equal(expectedFrameClose('3m',360001),359999);
 const x=executionContextEvidence({}, {'3m':[{open:1,high:2,low:1,close:1.5,closeTime:179999}]},{},360001);
 assert.equal(x.timeframes['3m'].status,'STALE');assert.equal(x.timeframes['5m'].status,'MISSING');
});

test('5m swing geometry cannot inherit a legacy 15m owner label',()=>{
 const x=executionContextEvidence({stopBasis:'5M_SWING_3BAR',entryContext:{ownerTF:'15m'}},{},{},360001);
 assert.equal(x.ownerTF,'5m');assert.equal(x.ownerLabelCorrected,true);
});
