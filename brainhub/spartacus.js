'use strict';
// R2544.217 SPARTACUS STRATEJİSİ — Tek Ana Beyin & Birleşik Strateji (kullanıcı 01.12 21:40).
// Adli otopsi bulgularını (01.12 163 CANLI işlem −47,03 $) doğrudan kökünden çözer:
//   1. Gizli piyasa kayması (119 işlemde −16,58 $; avgPrice=0 → eski fiyattan yanlış stop/kâr hesabı) -> gerçek dolum doğrulaması + SMART_LIMIT (maker) + likidite/spread kalkanı (<= 8 bps, >= 15M $ hacim).
//   2. Taker ücreti + ince 10 sn gürültüsü (−22,71 $ ücret; toplam sürtünme −0,28 $/işlem) -> 5m/15m yapısal kurulumlar (stop >= %0,55, hedef >= 2R; 10 sn gürültüsü yok).
//   3. Parçalanmış adalar -> 9TF SMC (engine.js) + Fibo (fibo-zones.js) + Grafik Okuma (chart-readout.js) + Mikroyapı + 24s Likidasyon + Goxel 9-Ekran + Ücretsiz Kurul + Temizlenmiş GitHub Bilgi + Kalıcı Birleşik Otopsi Beyni + JEV Son Karar TEK makinede birleşir.
//   4. Çift yönlü (LONG + SHORT), kullanıcının kendi marj ve kaldıracı (sabit kural 1-2; tasfiye her zaman stoptan sonra), zorunlu 60 sn kesmesi yok: başa baş + iz süren stop + JEV HOLD/TIGHTEN/PARTIAL_TP/EXIT_NOW.
//   5. TEST = CANLI (aynı kod yolu); TEST ve CANLI anahtarları varsayılan KAPALI (karar kullanıcıda).
const exitStudies=require('./spartacus-exit-lessons');
const zlib = require('node:zlib'); // R2544.314 kara kutu
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const engine = require('./engine'), chartReadoutLib = require('./chart-readout'), fiboLib = require('./fibo-zones'), paCore = require('./pa-core');
const { safeLeverage, filtersOf } = require('./anlik-yurutucu');
const top3Lib = require('./top3-hunter');
const {createKartalGoz}=require('./kartal-goz');
const preMoveLib = require('./premove');
const {recordManagementExecution}=require('./spartacus-management-audit');
const {instrumentEvidence,STUB_KNOWLEDGE_RE,selectCoinResearch,encodeVisualChart,encodeHtfCandleMatrices}=require('./spartacus-market-evidence');
const {createLider,sepetToP,fonlamaToP}=require('./spartacus-lider');
const roiAvciLib = require('./roi-avci'); // R2544.316 ROI AVCI ajanı
const mmState = require('./microstructure-state');
const ateslemeLib = require('./atesleme-ajanlari'); // R2544.325 ATEŞLEME AJANLARI (KIVILCIM / ATEŞ / İKİNCİ DALGA)
const sizmaLib = require('./sizma'); // R2544.362
const superpozLib = require('./superpozisyon'); // R2544.365
const zirveLib = require('./zirve-emri'); // R2544.366
const yazgiLib = require('./yazgi'); // R2544.367
const geriLib = require('./geri-donus'); // R2544.368
const kirilimLib = require('./kirilim-kontrolu'); // R2544.369
const hayaletLib = require('./hayalet'); // R2544.364
const { TOP6: TOP6_MODEL } = require('./top6-model'); // R2544.320 TOP6-MODEL ajanı (eğitilen model, saatlik tek seçim)
const { gelecekAjani, SIM: GELECEK_SIM } = require('./gelecek-sim'); // R2544.309 GELECEK SİMÜLASYONU ajanı // R2544.285 LİDER: doğru bilen ajana söz (Hedge + Fixed Share) // R2544.284: BTC kıyası (benchmarkComparison) SPARTACUS'tan çıktı
const bekciLib = require('./zirve-bekcisi'); // R2544.358 ZİRVE VE ZARAR BEKÇİLERİ
const hilalLib = require('./hilal-saldiri'); // R2544.351 TOP-3 HİLAL SALDIRI TİMİ (3.556 savaşçı ajan, < 5 ms yerel karar)
const BBO_YEDEK = Object.freeze({ maxAgeMs: 1000, maxRttMs: 500, cooldownMs: 1000, maxConcurrent: 2 });

const SPARTACUS_VERSION = 'R2544.370-SPARTACUS';
const numOrNull = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;
// R2544.247: R2544.232 reference +1R-before-stop barrier payoff multiplier for 2.0R target + 1.20R partial + trailing management.
const EV_WIN_R = 1.25;
function spartacusBarrierEdge(p1R,stopPct,feeRt=0.0012){
  if(!Number.isFinite(p1R)||p1R<0||p1R>1||!Number.isFinite(stopPct)||stopPct<=0||!Number.isFinite(feeRt)||feeRt<0)return null;
  return p1R * EV_WIN_R - (1-p1R) - feeRt/stopPct;
}
function committeeSupportForSide(comm, side) {
  if (!comm) return { voters: 0, forSide: null, againstSide: null, majority: null, summary: null };
  const voters = Number.isFinite(Number(comm.voters)) ? Number(comm.voters) : 0;
  const s = String(side || '').toUpperCase();
  const opp = s === 'LONG' ? 'SHORT' : 'LONG';
  const hasCounts = comm.counts && typeof comm.counts === 'object';
  const forSide = hasCounts ? (Number.isFinite(Number(comm.counts[s])) ? Number(comm.counts[s]) : 0) : (Number.isFinite(Number(comm.approve)) ? Number(comm.approve) : 0);
  const againstSide = hasCounts ? (Number.isFinite(Number(comm.counts[opp])) ? Number(comm.counts[opp]) : 0) : (Number.isFinite(Number(comm.reject)) ? Number(comm.reject) : 0);
  const majority = comm.majority || '?';
  return { voters, forSide, againstSide, majority, summary: `${majority} (${forSide}/${voters})` };
}
function executionIdentity(lot) {
  const basis=lot?.stopBasis??lot?.entryContext?.stopBasis??null;
  const supplied=lot?.ownerTF??lot?.entryContext?.ownerTF??null;
  const ownerTF=basis==='1M_VURKAC_SWING'?'1m':basis==='5M_SWING_3BAR'?'5m':(supplied||'15m');
  return {ownerTF,thesisTF:'15m',stopBasis:basis,top3Agent:lot?.top3Agent??lot?.entryContext?.top3Agent??null,
    top3Trigger:lot?.top3Trigger??lot?.entryContext?.top3Trigger??null,ownerLabelCorrected:!!supplied&&supplied!==ownerTF};
}
function shortFrameEvidence(frames,tf,now,omitCandles=false) {
  const obs=frames?.observations?.[tf],at=Number.isFinite(obs?.observedAt)?obs.observedAt:null;
  const future=at!==null&&at>now,expected=expectedFrameClose(tf,now);
  const candles=(normCandles(frames?.[tf])||[]).filter(c=>Number.isFinite(c.closeTime)&&c.closeTime<now);
  const last=candles.at(-1),forming=obs?.forming;
  return {observedAt:at,observationAgeMs:at!==null&&!future?now-at:null,
    status:future?'FUTURE':!last?'MISSING':last.closeTime===expected?'CURRENT':'STALE',
    lastClosedAt:last?.closeTime??null,expectedClosedAt:expected,
    ...(omitCandles?{candleCount:candles.length,candleSha256:crypto.createHash('sha256').update(JSON.stringify(candles)).digest('hex'),candlesSharedRef:'executionContexts[0]',candlePath:'timeframes.'+tf+'.candles'}:{candles}),
    structure:candles.length>=20&&!future?engine.structure(candles,tf):null,
    forming:!future&&forming&&forming.openTime<=now&&now<=forming.closeTime?forming:null};
}
function compute1mFormationAndSweep(candles, side) {
  if (!Array.isArray(candles) || candles.length < 2) {
    return { available: false, pattern: 'NONE', sweep: 'NONE', wickToBodyRatio: null, bodyPct: null, upperWickPct: null, lowerWickPct: null, consecutiveAgainst: 0 };
  }
  const last = candles.at(-1), prev = candles.at(-2);
  const range = Math.max(0, last.high - last.low);
  const body = Math.abs(last.close - last.open);
  const upWick = Math.max(0, last.high - Math.max(last.open, last.close));
  const loWick = Math.max(0, Math.min(last.open, last.close) - last.low);
  const bodyPct = range > 0 ? Math.round((body / range) * 1000) / 10 : 0;
  const upperWickPct = range > 0 ? Math.round((upWick / range) * 1000) / 10 : 0;
  const lowerWickPct = range > 0 ? Math.round((loWick / range) * 1000) / 10 : 0;
  const domWick = Math.max(upWick, loWick);
  const wickToBodyRatio = body > 0 ? Math.round((domWick / body) * 100) / 100 : (domWick > 0 ? 10 : 0);
  const lookback = candles.slice(-6, -1);
  const priorHigh = Math.max(...lookback.map(c => c.high));
  const priorLow = Math.min(...lookback.map(c => c.low));
  const highSweep = last.high > priorHigh && last.close < priorHigh;
  const lowSweep = last.low < priorLow && last.close > priorLow;
  const sweep = highSweep && lowSweep ? 'OUTSIDE_SWEEP' : highSweep ? 'HIGH_SWEEP_REJECT' : lowSweep ? 'LOW_SWEEP_RECLAIM' : 'NONE';
  let pattern = 'NONE';
  if (range > 0) {
    if (upperWickPct >= 55 && bodyPct <= 35) pattern = 'PIN_BAR_REJECT_HIGH';
    else if (lowerWickPct >= 55 && bodyPct <= 35) pattern = 'PIN_BAR_REJECT_LOW';
    else if (bodyPct <= 15) pattern = 'DOJI_INDECISION';
    else if (last.close > last.open && prev.close < prev.open && last.close >= prev.open && last.open <= prev.close) pattern = 'ENGULFING_BULL';
    else if (last.close < last.open && prev.close > prev.open && last.close <= prev.open && last.open >= prev.close) pattern = 'ENGULFING_BEAR';
    else if (last.high <= prev.high && last.low >= prev.low) pattern = 'INSIDE_BAR';
    else if (last.close > priorHigh && bodyPct >= 55) pattern = 'BREAKOUT_BAR_UP';
    else if (last.close < priorLow && bodyPct >= 55) pattern = 'BREAKOUT_BAR_DOWN';
  }
  const s = String(side || '').toUpperCase();
  let consecutiveAgainst = 0;
  for (let i = candles.length - 1; i >= Math.max(0, candles.length - 6); i--) {
    const c = candles[i];
    const against = s === 'LONG' ? c.close < c.open : s === 'SHORT' ? c.close > c.open : false;
    if (against) consecutiveAgainst++; else break;
  }
  return { available: true, dir: last.close >= last.open ? 'UP' : 'DOWN', pattern, sweep, wickToBodyRatio, bodyPct, upperWickPct, lowerWickPct, consecutiveAgainst };
}
function summarizeHigherFramePulse(a) {
  if (!a || a.available !== true) return null;
  const obDigest = list => (Array.isArray(list) ? list : []).slice(0, 2).map(o => ({ low: o.low, high: o.high, broken: !!o.broken }));
  return {
    asOf: a.asOf ?? null,
    trend: a.trend || null,
    bos: a.breakOfStructure || a.swingStructure?.event || null,
    swingState: a.swingStructure?.state || null,
    rsi14: a.rsi14 ?? null,
    candle: a.candle ? { dir: a.candle.direction, bodyPct: a.candle.bodyPct, upWick: a.candle.upperWickPct, loWick: a.candle.lowerWickPct } : null,
    patterns: (Array.isArray(a.patterns) ? a.patterns : []).slice(0, 4).map(p => ({ name: p.type ?? p.name ?? null, side: p.side ?? null, status: p.status ?? null })),
    orderBlocks: a.orderBlocks ? { bullish: obDigest(a.orderBlocks.bullish), bearish: obDigest(a.orderBlocks.bearish) } : null,
    liquidity: { buySide: a.buySideLiquidity ?? null, sellSide: a.sellSideLiquidity ?? null, lastSweep: a.liquidity?.lastSweep ?? null }
  };
}
function computeMmTrapAndConsensus({ side, form1m, micro, kartalGoz, higherTrends, formations, b30, b120, windowConflict }) {
  const s = String(side || '').toUpperCase();
  const isLong = s === 'LONG', isShort = s === 'SHORT';
  const signals = [];
  let score = 0;
  const adverseSweep = (isLong && (form1m?.sweep === 'HIGH_SWEEP_REJECT' || form1m?.pattern === 'PIN_BAR_REJECT_HIGH')) ||
    (isShort && (form1m?.sweep === 'LOW_SWEEP_RECLAIM' || form1m?.pattern === 'PIN_BAR_REJECT_LOW'));
  if (adverseSweep) { score += 0.30; signals.push(isLong ? '1M_UPPER_WICK_SWEEP_REJECT' : '1M_LOWER_WICK_SWEEP_RECLAIM'); }
  const pulls = Array.isArray(micro?.possibleLiquidityPulls) ? micro.possibleLiquidityPulls : [];
  const kgPull = kartalGoz?.displayedLiquidity?.valid ? kartalGoz.displayedLiquidity.pulls : null;
  const supportSide = isLong ? 'BID' : isShort ? 'ASK' : null;
  const supportWallPulled = !!supportSide && (pulls.some(p => String(p?.side || '').toUpperCase() === supportSide) || String(kgPull || '').toUpperCase() === supportSide);
  if (supportWallPulled) { score += 0.30; signals.push(`SUPPORT_${supportSide}_WALL_PULLED`); }
  const kg30State = kartalGoz?.windows?.['30s']?.valid ? kartalGoz.windows['30s'].state : null;
  const kg120State = kartalGoz?.windows?.['120s']?.valid ? kartalGoz.windows['120s'].state : null;
  const kgAbsorbAgainst = (isLong && (kg30State === 'BUY_PRESSURE_WITHOUT_PROGRESS' || kg30State === 'BUY_PRESSURE_PRICE_DOWN' || kg30State === 'SELL_PRICE_PROGRESS')) ||
    (isShort && (kg30State === 'SELL_PRESSURE_WITHOUT_PROGRESS' || kg30State === 'SELL_PRESSURE_PRICE_UP' || kg30State === 'BUY_PRICE_PROGRESS'));
  const kg120TrapAgainst = (isLong && kg120State === 'BUY_PRESSURE_PRICE_DOWN') || (isShort && kg120State === 'SELL_PRESSURE_PRICE_UP');
  const absTrapSide = kartalGoz?.passiveAbsorption?.advisoryTrap?.[s] || null;
  const flowReasons = [];
  if (windowConflict === true) flowReasons.push('WINDOW_30S_120S_CONFLICT');
  if (kgAbsorbAgainst) flowReasons.push('KARTAL_30S_' + kg30State);
  if (kg120TrapAgainst) flowReasons.push('KARTAL_120S_' + kg120State);
  if (isLong && b30 !== null && b30 <= 0.42) flowReasons.push('WEAK_30S_BUY_RATIO');
  if (isShort && b30 !== null && b30 >= 0.58) flowReasons.push('STRONG_30S_BUY_RATIO_AGAINST_SHORT');
  const preTrap = finite(micro?.preEntry?.trapRiskIndex);
  if (preTrap !== null && preTrap >= 0.60) flowReasons.push('PRE_ENTRY_TRAP_RISK_HIGH');
  const flowContradiction = {
    active: flowReasons.length > 0,
    reasons: flowReasons,
    buyRatio30s: b30, buyRatio120s: b120, windowConflict,
    absorptionState: kg30State,
    absorptionState120s: kg120State,
    adverseAbsorptionTrap: absTrapSide ? { ...absTrapSide } : null,
    cvdQuote120s: finite(micro?.flow?.cvd?.quote)
  };
  if (flowContradiction.active) { score += 0.25; signals.push('FLOW_CONTRADICTION'); }
  if (absTrapSide?.active === true && (absTrapSide.priceReboundAgainstSell || absTrapSide.priceDropAgainstBuy || absTrapSide.l2BidReplenished || absTrapSide.l2AskReplenished)) {
    score += 0.20;
    signals.push('ADVERSE_PASSIVE_ABSORPTION_TRAP');
  }
  // 3m closed structure MM defense
  const s3mObs = kartalGoz?.structure?.['3m']?.valid ? (kartalGoz.structure['3m'].observations || []) : [];
  const adverse3m = (isLong && s3mObs.some(o => o === 'HIGH_SWEEP_REJECT' || o === 'BREAK_DOWN')) ||
    (isShort && s3mObs.some(o => o === 'LOW_SWEEP_RECLAIM' || o === 'BREAK_UP'));
  if (adverse3m) { score += 0.20; signals.push('3M_ADVERSE_SWEEP_OR_BREAK'); }
  // Second-level L1-OFI & Kyle's Lambda absorption defense + runner continuation health
  const runnerSide = kartalGoz?.runnerExitEvidence?.[s] || null;
  if (runnerSide?.state === 'TOXIC_REVERSAL_ALERT' || runnerSide?.state === 'ABSORPTION_EXHAUSTION') {
    score += 0.20;
    signals.push('SECOND_LEVEL_' + runnerSide.state);
  }
  if (micro?.liqCascade?.available === true) { score += 0.15; signals.push('LIQ_CASCADE_ACTIVE'); }
  score = Math.min(1, Math.round(score * 100) / 100);
  const mmTrapRisk = {
    score,
    level: score >= 0.60 ? 'HIGH' : score >= 0.30 ? 'ELEVATED' : 'LOW',
    signals,
    supportWallPulled,
    adverseSweep,
    adverse3m,
    advisoryOnly: true,
    canVeto: false
  };
  const supportingAgents = [], opposingAgents = [];
  const dedupedObservationRefs = [
    ...(kgAbsorbAgainst&&kg30State?['kartalGoz.windows.30s']:[]),
    ...(kg120TrapAgainst&&kg120State?['kartalGoz.windows.120s']:[])
  ];
  if (kartalGoz?.theses?.[s]) {
    const filterKg = arr => arr.filter(lbl => {
      if (kgAbsorbAgainst && kg30State && lbl === '30s:' + kg30State) return false;
      if (kg120TrapAgainst && kg120State && lbl === '120s:' + kg120State) return false;
      return true;
    }).slice(0, 3);
    const sup = filterKg(kartalGoz.theses[s].support || []);
    const opp = filterKg(kartalGoz.theses[s].oppose || []);
    if (sup.length) supportingAgents.push('KARTAL_GOZ:' + sup.join(','));
    if (opp.length) opposingAgents.push('KARTAL_GOZ:' + opp.join(','));
  }
  const desiredTrend = isLong ? 'UP' : isShort ? 'DOWN' : null;
  let higherTfAligned = null;
  if (higherTrends && desiredTrend) {
    const tfs = ['5m', '15m', '30m', '1h', '4h'].filter(tf => higherTrends[tf] === 'UP' || higherTrends[tf] === 'DOWN');
    if (tfs.length) {
      const aligned = tfs.filter(tf => higherTrends[tf] === desiredTrend);
      const opposed = tfs.filter(tf => higherTrends[tf] !== desiredTrend);
      higherTfAligned = aligned.length===opposed.length?null:aligned.length>opposed.length;
      if (aligned.length) supportingAgents.push('HIGHER_TF:' + aligned.join(','));
      if (opposed.length) opposingAgents.push('HIGHER_TF:' + opposed.join(','));
    }
  }
  if (micro?.state) {
    const ms = String(micro.state).toUpperCase();
    if (ms.includes('TRAP') || ms.includes('ADVERSE') || ms.includes('REJECT')) opposingAgents.push('MICRO:' + ms);
    else if (ms.includes('SUPPORT') || ms.includes('CLEAN') || ms.includes('ALIGNED')) supportingAgents.push('MICRO:' + ms);
  }
  const sc = supportingAgents.length, oc = opposingAgents.length;
  const multiAgentConsensus = {
    side: s || null,
    supportingAgents, opposingAgents,
    supportCount: sc, opposeCount: oc,
    alignment: (sc + oc) === 0 ? 'INSUFFICIENT' : sc > oc ? 'ALIGNED' : oc > sc ? 'OPPOSED' : 'MIXED',
    higherTfAligned,
    ...(dedupedObservationRefs.length ? { dedupedObservationRefs } : {}),
    advisoryOnly: true
  };
  const formationEvidence = {
    tf1m: form1m,
    tf3m: kartalGoz?.structure?.['3m']?.valid ? kartalGoz.structure['3m'].state : null,
    tf5m: kartalGoz?.structure?.['5m']?.valid ? kartalGoz.structure['5m'].state : null,
    higherFormations: Array.isArray(formations) ? formations.slice(0, 5).map(x => ({ tf: x?.tf ?? null, name: x?.name ?? null, side: x?.side ?? null, status: x?.status ?? null })) : []
  };
  const runnerHealth = runnerSide ? {
    state: runnerSide.state,
    reasons: runnerSide.reasons,
    kyleLambda: kartalGoz?.kyleLambda?.valid ? { lambda30s: kartalGoz.kyleLambda.lambda30s, regime: kartalGoz.kyleLambda.regime } : null,
    ofi5s: kartalGoz?.subMinute?.l1Ofi?.ofi5s ?? null,
    ofi15s: kartalGoz?.subMinute?.l1Ofi?.ofi15s ?? null,
    advisoryOnly: true
  } : null;
  return { mmTrapRisk, formationEvidence, flowContradiction, multiAgentConsensus, ...(runnerHealth ? { runnerHealth } : {}) };
}
function executionContextEvidence(lot,frames,micro,now,opts={}) {
  const identity=executionIdentity(lot),observed=frames?.observations?.['1m'];
  const observedAt=Number.isFinite(observed?.observedAt)?observed.observedAt:null;
  const future=observedAt!==null&&observedAt>now;
  const candles=(normCandles(frames?.['1m'])||[]).filter(c=>Number.isFinite(c.closeTime)&&c.closeTime<now);
  const last=candles.at(-1),expected=Math.floor(now/60000)*60000-1;
  const current=!!last&&last.closeTime===expected&&!future;
  const atr=candles.length>=15?fiboLib.atrSeries(candles,14).at(-1):null;
  const atrPct=atr>0&&last?.close>0?atr/last.close*100:null;
  const spread=finite(micro?.l2?.spreadBps),ratio=w=>{
    const window=micro?.flow?.[w],raw=window?.buyRatio;
    if(window?.valid===false)return null;
    const cvd=micro?.flow?.cvd,age=Number.isFinite(cvd?.asOf)?now-cvd.asOf:null;
    if(cvd && (age===null||age<0||age>3000||!(window?.trades>=5)||!(window.coverageMs>=(w==='window30s'?24000:96000))))return null;
    const n=Number.isFinite(raw)&&micro?.available!==false?raw:null;return n!==null&&n>=0&&n<=1?n:null;
  },b30=ratio('window30s'),b120=ratio('window120s');
  const windowConflict=b30===null||b120===null?null:(b30-.5)*(b120-.5)<0;
  const forming=observed?.forming;
  const formingInBar=Boolean(forming&&forming.openTime<=now&&now<=forming.closeTime);
  const formingObsFresh=!future&&observedAt!==null&&(now-observedAt)<=5000;
  const forming1mState=future?'FUTURE':!forming?'MISSING':!formingInBar?'OUTSIDE_BAR_WINDOW':!formingObsFresh?'STALE_OBSERVATION':'CURRENT';
  const omitCandles=opts?.omitCandles===true;
  const form1m=compute1mFormationAndSweep(current?candles:[], lot?.side);
  const mmEvidence=computeMmTrapAndConsensus({
    side: lot?.side, form1m, micro, kartalGoz: opts?.kartalGoz || null,
    higherTrends: opts?.higherTrends || null, formations: opts?.formations || null,
    b30, b120, windowConflict
  });
  return {version:'SP_EXECUTION_EVIDENCE_V1',symbol:lot.sym??null,side:lot.side,advisoryOnly:true,...identity,
    source:'SUPPLIED_BINANCE_FRAMES_AND_MICROSTRUCTURE',observedAt,
    observationAgeMs:observedAt!==null&&!future?now-observedAt:null,
    observationState:future?'FUTURE':observedAt===null?'UNKNOWN':'OBSERVED',
    timeframes:{'3m':shortFrameEvidence(frames,'3m',now,omitCandles),'5m':shortFrameEvidence(frames,'5m',now,omitCandles)},
    closed1m:{available:!!last&&!future,status:future?'FUTURE':!last?'MISSING':current?'CURRENT':'STALE',
      lastClosedAt:last?.closeTime??null,expectedClosedAt:expected,
      ...(omitCandles?{candleCount:candles.length,candleSha256:crypto.createHash('sha256').update(JSON.stringify(candles)).digest('hex'),candlesSharedRef:'executionContexts[0]',candlePath:'closed1m.candles'}:{candles}),
      structure:candles.length>=20&&!future?engine.structure(candles,'1m'):null},
    forming1m:formingInBar&&formingObsFresh?forming:null,
    forming1mState,
    noise:{atr14Pct:atrPct,spreadBps:spread,spreadToAtr:atrPct>0&&spread!==null?spread/(atrPct*100):null,
      semantics:'MEASUREMENTS_NOT_STABILITY_OR_PARTICIPANT_INTENT_PROOF'},
    flow:{buyRatio30s:b30,buyRatio120s:b120,windowConflict},
    ...mmEvidence,
    semantics:'1m execution geometry and 15m thesis are distinct; forming candles are unconfirmed; no automatic action or veto.'};
}
// R2544.345 Item 1: ordered second-level sweep & reclaim sequence from real trade prints.
// Keeps closed-candle state strictly separate and refuses to infer reversals from a single tick or gapped window.
function evaluateSecondLevelTest({ side, level, levelKind = null, levelKnownAt = null, now, trades = null, tickSize = null, spreadBps = null, l2DepthUsd = null, bookMid = null } = {}) {
  const dir = side === 'LONG' ? 1 : side === 'SHORT' ? -1 : 0;
  const lvl = finite(level);
  const tick = finite(tickSize) > 0 ? finite(tickSize) : null;
  const spr = finite(spreadBps) !== null && finite(spreadBps) >= 0 ? finite(spreadBps) : null;
  const depth = finite(l2DepthUsd);
  const knownAt = finite(levelKnownAt);
  if (!dir || !(lvl > 0)) return { available: false, state: 'NO_LEVEL', level: null, levelSource: levelKind ?? null, advisoryOnly: true };
  if (knownAt !== null && Number.isFinite(now) && knownAt > now) {
    return { available: false, state: 'LEVEL_NOT_YET_KNOWN', reason: 'LEVEL_FORMED_AFTER_DECISION_TIME', level: lvl, levelSource: levelKind ?? null, levelKnownAt: knownAt, levelKnownBeforeEntry: false, evaluatedAt: now, tickSize: tick, spreadBps: spr, l2DepthUsd: depth, advisoryOnly: true };
  }
  const rows = (Array.isArray(trades) ? trades : [])
    .filter(t => Number.isFinite(t?.at) && Number.isFinite(now) && t.at <= now && t.at >= now - 30000 && Number.isFinite(t?.price) && t.price > 0)
    .sort((a, b) => a.at - b.at || (Number.isSafeInteger(a.id) && Number.isSafeInteger(b.id) ? a.id - b.id : 0));
  const hasIdGap = rows.some((t, i) => i > 0 && Number.isSafeInteger(t.id) && Number.isSafeInteger(rows[i - 1].id) && t.id > rows[i - 1].id + 1);
  const hasTimeGap = rows.some((t, i) => i > 0 && t.at - rows[i - 1].at > 12000);
  const staleTail = rows.length > 0 && now - rows.at(-1).at > 10000;
  if (hasIdGap || hasTimeGap || rows.length < 3 || staleTail) {
    return {
      available: false, state: 'UNKNOWN',
      reason: hasIdGap ? 'SEQUENCE_ID_GAP' : hasTimeGap ? 'WINDOW_TIME_GAP' : rows.length < 3 ? 'INSUFFICIENT_SAMPLES' : 'STALE_LAST_TRADE',
      level: lvl, levelSource: levelKind ?? null, levelKnownAt: knownAt, levelKnownBeforeEntry: true,
      tickSize: tick, spreadBps: spr, l2DepthUsd: depth, sampleCount: rows.length, lastTradeAt: rows.at(-1)?.at ?? null, advisoryOnly: true
    };
  }
  const halfSpreadPx = spr !== null ? lvl * (spr * 0.5 / 10000) : 0;
  const touchTol = Math.max(tick || 0, halfSpreadPx, lvl * 0.00005);
  const meaningfulBreachPx = Math.max(tick || 0, halfSpreadPx * 0.5, lvl * 0.00005);
  const sequence = [];
  const pushEvt = e => { if (sequence.at(-1) !== e) sequence.push(e); };
  let phase = 'INITIAL';
  let firstTouchAt = null, lastTouchAt = null, firstBreachAt = null, extremePx = null, extremeAt = null;
  let breachPrints = 0, reclaimAt = null, lastReclaimAt = null, reclaimCount = 0, reclaimPrints = 0;
  let reLostAt = null, lastReLostAt = null, reLossCount = 0, reLostPrints = 0;
  let currentLegAt = null, currentLegPrints = 0, totalBeyondDurationMs = 0, activeBeyondStartAt = null;
  for (const t of rows) {
    const px = t.price;
    if (Math.abs(px - lvl) <= touchTol) {
      if (firstTouchAt === null) firstTouchAt = t.at;
      lastTouchAt = t.at;
      if (firstBreachAt === null) pushEvt('TEST');
    }
    const isBeyond = dir * (px - lvl) > 0;
    const isInside = dir * (lvl - px) > 0;
    if (isBeyond) {
      if (firstBreachAt === null) firstBreachAt = t.at;
      if (phase === 'INITIAL') {
        phase = 'BEYOND'; activeBeyondStartAt = t.at; currentLegAt = t.at; currentLegPrints = 1;
        breachPrints++; pushEvt('BREACH');
      } else if (phase === 'INSIDE_AFTER_BREACH') {
        phase = 'BEYOND'; activeBeyondStartAt = t.at; currentLegAt = t.at; currentLegPrints = 1;
        reLossCount++; reLostPrints++;
        if (reLostAt === null) reLostAt = t.at;
        lastReLostAt = t.at;
        pushEvt('RE_LOSS');
      } else {
        currentLegPrints++;
        if (reLossCount === 0) breachPrints++; else reLostPrints++;
      }
      if (extremePx === null || dir * (px - extremePx) > 0) { extremePx = px; extremeAt = t.at; }
      lastTouchAt = t.at;
    } else if (isInside && firstBreachAt !== null) {
      reclaimPrints++;
      if (phase === 'BEYOND') {
        if (activeBeyondStartAt !== null && t.at >= activeBeyondStartAt) totalBeyondDurationMs += (t.at - activeBeyondStartAt);
        activeBeyondStartAt = null;
        phase = 'INSIDE_AFTER_BREACH';
        reclaimCount++;
        if (reclaimAt === null) reclaimAt = t.at;
        lastReclaimAt = t.at;
        currentLegAt = t.at;
        currentLegPrints = 1;
        pushEvt('RECLAIM');
      } else {
        currentLegPrints++;
      }
    }
  }
  if (activeBeyondStartAt !== null && rows.at(-1).at >= activeBeyondStartAt) {
    totalBeyondDurationMs += (rows.at(-1).at - activeBeyondStartAt);
  }
  const lastPx = rows.at(-1).price;
  const endBeyond = dir * (lastPx - lvl) > 0;
  const endInside = dir * (lvl - lastPx) > 0;
  const maxExcursionPx = extremePx !== null ? dir * (extremePx - lvl) : 0;
  const reclaimMarginPx = endInside ? dir * (lvl - lastPx) : 0;
  if (reLossCount > 0 && endBeyond && currentLegPrints >= 2) pushEvt('CONTINUATION');
  else if (firstBreachAt !== null && reclaimCount === 0 && endBeyond && breachPrints >= 2) pushEvt('CONTINUATION');
  const finalLegConfirmedReclaim = endInside && lastReclaimAt !== null && (
    currentLegPrints >= 2 || (reclaimMarginPx >= Math.max(tick || 0, meaningfulBreachPx) && (rows.at(-1).at - lastReclaimAt >= 250 || rows.filter(r => r.at >= lastReclaimAt).length >= 2))
  );
  let state;
  if (firstBreachAt === null) state = firstTouchAt !== null ? 'TESTED_HELD' : 'NOT_REACHED';
  else if (breachPrints === 1 && reclaimCount <= 1 && reLossCount === 0 && maxExcursionPx <= (tick || 0) * 1.0001 + 1e-12) state = 'SINGLE_TICK_POKE_UNCONFIRMED';
  else if (reclaimCount >= 1 && reLossCount >= 1 && endBeyond) state = (currentLegPrints >= 2 || maxExcursionPx >= meaningfulBreachPx) ? 'FAKE_RECLAIM_RELOST' : 'MULTI_CROSS_UNCONFIRMED';
  else if (reclaimCount >= 1 && reLossCount >= 1 && endInside) state = finalLegConfirmedReclaim ? 'MULTI_SWEEP_RECLAIMED' : 'MULTI_CROSS_UNCONFIRMED';
  else if (reclaimAt !== null && endInside) state = finalLegConfirmedReclaim ? 'SWEPT_AND_RECLAIMED' : 'TENTATIVE_RECLAIM_UNCONFIRMED';
  else if (endBeyond && breachPrints >= 2 && maxExcursionPx >= meaningfulBreachPx) state = 'SUSTAINED_BREAK_BEYOND';
  else state = 'BREACH_UNCONFIRMED';
  return {
    available: true, state, sequence, level: lvl, levelSource: levelKind ?? null,
    levelKnownAt: knownAt, levelKnownBeforeEntry: true,
    tickSize: tick, spreadBps: spr, l2DepthUsd: depth, sampleCount: rows.length,
    firstTouchAt, firstBreachAt, extremePx, extremeAt, reclaimAt, firstReclaimAt: reclaimAt, lastReclaimAt,
    reLostAt, lastReLostAt, reclaimCount, reLossCount, lastTouchAt,
    lastTradeAt: rows.at(-1).at,
    finalLegStartAt: currentLegAt,
    finalLegDurationMs: currentLegAt !== null ? (rows.at(-1).at - currentLegAt) : null,
    finalLegPrints: currentLegPrints,
    totalBeyondDurationMs: firstBreachAt !== null ? totalBeyondDurationMs : null,
    breachDurationMs: firstBreachAt !== null ? ((reclaimAt ?? rows.at(-1).at) - firstBreachAt) : null,
    holdAfterReclaimMs: endInside && lastReclaimAt !== null ? (now - lastReclaimAt) : null,
    currentMid: finite(bookMid), advisoryOnly: true
  };
}
// R2544.345 Item 4: stage-specific (PLAN | PRE_ORDER | POST_FILL) immediate barrier vs conditional distant pool
// without double-deducting spread, commission, slippage, or tick size.
function computeStageBarrierGeometry({ stage = 'PLAN', side, refPx, planPx = null, stopPx, tickSize = null, spreadBps = null, feeR = null, immediateLevel = null, immediateKind = null, closedTest = 'UNKNOWN', secondLevelTest = null, distantPoolPx = null, distantPoolKind = null, distantPoolFallbackR = null } = {}) {
  const sign = side === 'LONG' ? 1 : side === 'SHORT' ? -1 : 0;
  const rpx = finite(refPx), spx = finite(stopPx), ppx = finite(planPx);
  const riskPx = sign && rpx > 0 && spx > 0 ? sign * (rpx - spx) : null;
  if (!(riskPx > 0)) return { stage, valid: false, reason: 'INVALID_RISK_BASE' };
  const immPx = finite(immediateLevel), immKnown = immPx !== null && immPx > 0;
  const grossImmR = immKnown ? r4(sign * (immPx - rpx) / riskPx) : null;
  const barrierCleared = immKnown
    ? !['SWEPT_AND_RECLAIMED','MULTI_SWEEP_RECLAIMED','TENTATIVE_RECLAIM_UNCONFIRMED','MULTI_CROSS_UNCONFIRMED'].includes(secondLevelTest?.state) && (closedTest === 'CLOSED_BEYOND' || secondLevelTest?.state === 'SUSTAINED_BREAK_BEYOND' || (grossImmR < -0.02 && !['SWEPT_AND_RECLAIMED', 'MULTI_SWEEP_RECLAIMED', 'TENTATIVE_RECLAIM_UNCONFIRMED', 'MULTI_CROSS_UNCONFIRMED'].includes(secondLevelTest?.state)))
    : null;
  const distPx = finite(distantPoolPx), distKnown = distPx !== null && distPx > 0;
  const grossDistR = distKnown ? r4(sign * (distPx - rpx) / riskPx) : (finite(distantPoolFallbackR) !== null ? r4(distantPoolFallbackR) : null);
  const tickR = finite(tickSize) > 0 ? r4(finite(tickSize) / riskPx) : null;
  const spreadR = finite(spreadBps) !== null && finite(spreadBps) >= 0 ? r4((rpx * finite(spreadBps) / 10000) / riskPx) : null;
  const deltaVsPlanR = ppx !== null && ppx > 0 ? r4(sign * (ppx - rpx) / riskPx) : 0;
  const feeVal = finite(feeR);
  return {
    stage, valid: true, refPx: rpx, stopPx: spx, riskPx: rPx(riskPx),
    immediateBarrier: {
      price: immKnown ? immPx : null,
      kind: immediateKind ?? null,
      grossRoomR: grossImmR,
      netAfterFeeR: grossImmR !== null && feeVal !== null ? r4(grossImmR - feeVal) : grossImmR,
      closedTest: closedTest ?? 'UNKNOWN',
      secondLevelState: secondLevelTest?.state ?? 'UNKNOWN',
      cleared: barrierCleared
    },
    conditionalDistantTarget: {
      price: distKnown ? distPx : null,
      kind: distantPoolKind ?? '15M_LIQUIDITY_POOL',
      grossTargetR: grossDistR,
      conditionalOnBarrierClearance: immKnown ? barrierCleared !== true : false,
      directlyAccessibleNow: immKnown ? barrierCleared === true : (grossDistR !== null)
    },
    friction: {
      refIncludesEntrySpreadAndSlippage: true,
      roundTripFeeR: feeVal !== null ? r4(feeVal) : null,
      tickStepR: tickR,
      observedSpreadR: spreadR,
      deltaVsPlanEntryR: deltaVsPlanR,
      doubleDeducted: false
    }
  };
}
// R2544.345 Item 4: collapse multiple interpretations on the same candle (e.g. 15m doji + wick reject) into 1 confirmation.
function dedupeFormationsByCandle(formations = []) {
  const byCandle = new Map();
  for (const f of Array.isArray(formations) ? formations : []) {
    if (!f || !f.tf || !f.side) continue;
    const candleKey = String(f.tf) + ':' + String(f.candleAt ?? f.closeTime ?? f.barAt ?? 'LATEST_CLOSED') + ':' + String(f.side);
    let g = byCandle.get(candleKey);
    if (!g) {
      g = { tf: f.tf, side: f.side, status: f.status ?? null, candleKey, labels: [], independentConfirmationCount: 1, sameCandleMerged: false };
      byCandle.set(candleKey, g);
    }
    const label = String(f.name || f.type || f.pattern || 'FORMATION');
    if (!g.labels.includes(label)) g.labels.push(label);
    if (f.status === 'CONFIRMED') g.status = 'CONFIRMED';
    g.sameCandleMerged = g.labels.length > 1;
  }
  return [...byCandle.values()];
}
// R2544.345 Item 3: detect composite weak-tape opposite flip + barrier reclaim + adverse price move (pre-order only).
function detectPreOrderAmbiguousShift({ cand, firstMM, currentMM, decisionBook, freshBook, secondLevelTest, now } = {}) {
  const d = cand?.side === 'LONG' ? 1 : cand?.side === 'SHORT' ? -1 : 0;
  const weakOppositeTape = Boolean(
    d && firstMM?.tapeReliable === true && currentMM?.state === 'OBSERVED' && !currentMM?.tapeReliable
    && finite(firstMM.flow3s) !== null && finite(currentMM.flow3s) !== null
    && (finite(currentMM.trades3s) ?? 0) >= 1
    && d * firstMM.flow3s >= 0.35 && d * currentMM.flow3s <= -0.35
  );
  const decMid = decisionBook?.bid > 0 && decisionBook?.ask >= decisionBook.bid ? (decisionBook.bid + decisionBook.ask) / 2 : finite(cand?.px);
  const curMid = freshBook?.bid > 0 && freshBook?.ask >= freshBook.bid ? (freshBook.bid + freshBook.ask) / 2 : null;
  const execRef = d === 1 ? finite(freshBook?.ask) : d === -1 ? finite(freshBook?.bid) : null;
  const adversePriceMove = Boolean(
    d && ((curMid > 0 && decMid > 0 && d * (curMid - decMid) < 0) || (execRef > 0 && finite(cand?.px) > 0 && d * (execRef - finite(cand.px)) < 0))
  );
  const lvl = finite(cand?.entryContext?.localTest?.level ?? secondLevelTest?.level);
  const barrierReclaimedAgainst = Boolean(
    ['SWEPT_AND_RECLAIMED', 'MULTI_SWEEP_RECLAIMED', 'TENTATIVE_RECLAIM_UNCONFIRMED', 'MULTI_CROSS_UNCONFIRMED'].includes(secondLevelTest?.state)
    || (d && lvl > 0 && curMid > 0 && d * (curMid - lvl) < 0 && secondLevelTest?.firstBreachAt != null)
  );
  return {
    triggered: weakOppositeTape && adversePriceMove && barrierReclaimedAgainst,
    at: Number.isFinite(now) ? now : null,
    weakOppositeTape, adversePriceMove, barrierReclaimedAgainst,
    flowFrom: finite(firstMM?.flow3s), flowTo: finite(currentMM?.flow3s),
    trades3s: finite(currentMM?.trades3s), usd3s: finite(currentMM?.usd3s)
  };
}
// R2544.346 ALGO Item 1/3: keep DECISION, PRE_ORDER, POST_FILL, and MANAGEMENT provenance distinct with separate source vs delivery ages.
function buildSourceProvenanceManifest({ stage = 'DECISION', at = null, book = null, takerFlow = null, kartalGoz = null, mm = null, deriv = null, committeeSent = null, committeePending = false, committeeStatus = null, missingReasons = null } = {}) {
  const now = numOrNull(at);
  const ageOf = ts => (now !== null && ts !== null && ts > 0 && now >= ts) ? now - ts : null;
  const tw30 = takerFlow?.windows?.['30s'] || null;
  const kg30 = kartalGoz?.windows?.['30s'] || null;
  const kg120 = kartalGoz?.windows?.['120s'] || null;
  const oi = deriv?.oi || null;
  const commVoters = numOrNull(committeeSent?.voters) ?? 0;
  const commStatus = committeeSent ? (committeeSent.pending ? 'PARTIAL' : 'READY') : (committeeStatus || (committeePending ? 'PENDING' : 'NO_VALID_VOTE'));
  const bookSrcAt = numOrNull(book?.exchangeAt) ?? numOrNull(book?.freshnessAt) ?? numOrNull(book?.observedAt);
  const bookRecvAt = numOrNull(book?.receivedAt) ?? numOrNull(book?.observedAt);
  const bookValid = Boolean(book && numOrNull(book.bid) > 0 && numOrNull(book.ask) >= numOrNull(book.bid));
  const bookSrcAge = ageOf(bookSrcAt);
  const bookDelivAge = ageOf(bookRecvAt);
  const tw30SrcAt = numOrNull(takerFlow?.lastTradeAt) ?? numOrNull(takerFlow?.asOf);
  const tw30RecvAt = numOrNull(takerFlow?.fetchedAt) ?? numOrNull(takerFlow?.asOf);
  const tw30SrcAge = ageOf(tw30SrcAt);
  const tw30RawRatio = numOrNull(tw30?.rawBuyPct ?? tw30?.buyPct) !== null ? r4(numOrNull(tw30?.rawBuyPct ?? tw30?.buyPct) / 100) : numOrNull(tw30?.rawBuyRatio ?? tw30?.buyRatio);
  const tw30Cov = numOrNull(tw30?.coverageMs);
  const tw30Tr = numOrNull(tw30?.trades);
  const tw30Rel = Boolean(takerFlow?.available === true && tw30?.valid !== false && tw30Tr !== null && tw30Tr >= 5 && tw30Cov !== null && tw30Cov >= 24000 && tw30Cov <= 30000 && tw30SrcAge !== null && tw30SrcAge >= 0 && tw30SrcAge <= 3000 && tw30RawRatio !== null && tw30RawRatio >= 0 && tw30RawRatio <= 1);
  const kgWinProv = (ms, kw) => {
    const tAt = numOrNull(kw?.tradeAt) ?? numOrNull(kartalGoz?.flowAsOf);
    const qAt = numOrNull(kw?.quoteAt) ?? numOrNull(kartalGoz?.bookAsOf);
    const tAge = ageOf(tAt);
    const rawBr = numOrNull(kw?.rawBuyRatio ?? kw?.buyRatio);
    const tr = numOrNull(kw?.trades);
    const cov = numOrNull(kw?.coverageMs);
    const freshOk = tAge !== null && tAge >= 0 && tAge <= 3000;
    const covOk = cov !== null && cov >= ms * 0.8 && cov <= ms;
    const trOk = tr !== null && tr >= 5;
    const brOk = rawBr !== null && rawBr >= 0 && rawBr <= 1;
    const rel = Boolean(kw && kw.valid === true && freshOk && covOk && trOk && brOk);
    return kw ? {
      windowMs: ms,
      sourceAt: tAt,
      quoteSourceAt: qAt,
      sourceAgeMs: tAge,
      ageMs: tAge,
      coverageMs: cov,
      trades: tr,
      buyRatio: rel ? rawBr : null,
      rawBuyRatio: rawBr,
      reliable: rel,
      countsAsConfirmation: rel,
      missingReason: rel ? null : (kw.valid !== true ? (kw.reason || 'WINDOW_INVALID') : (!freshOk ? 'STALE_OR_CLOCK_INVALID' : (!trOk ? 'INSUFFICIENT_TRADES_LT_5' : (!covOk ? 'INSUFFICIENT_COVERAGE' : 'INVALID_BUY_RATIO'))))
    } : {
      windowMs: ms, sourceAt: null, quoteSourceAt: null, sourceAgeMs: null, ageMs: null,
      coverageMs: null, trades: null, buyRatio: null, rawBuyRatio: null, reliable: false, countsAsConfirmation: false,
      missingReason: missingReasons?.[ms === 30000 ? 'kartalFlow30s' : 'kartalFlow120s'] || 'KARTAL_NOT_OBSERVED_AT_STAGE'
    };
  };
  const oiSampleAt = numOrNull(oi?.sampleAt) ?? numOrNull(oi?.lastBucketAt) ?? numOrNull(deriv?.bucketTimes?.oiDelta5m);
  const oiFetchAt = numOrNull(oi?.fetchedAt) ?? numOrNull(deriv?.fetchedAt) ?? numOrNull(deriv?.asOf);
  const oiDelta = numOrNull(oi?.delta5mPct);
  const oiCurrent=oiSampleAt!==null&&oiDelta!==null&&oiSampleAt>0&&oiSampleAt<=now&&now-oiSampleAt<=600000&&
    (oiFetchAt===null||(oiSampleAt<=oiFetchAt&&oiFetchAt<=now&&now-oiFetchAt<=60000));
  const fundRatePct = numOrNull(deriv?.funding?.ratePct);
  const fundAt = numOrNull(deriv?.funding?.time) ?? numOrNull(deriv?.asOf);
  const spotAligned = mm?.spot?.state === 'ALIGNED';
  const spotReason = mm?.spot?.reason || null;
  const spotAvailabilityClass = spotAligned
    ? 'ALIGNED'
    : (spotReason === 'NO_SPOT_PAIR'
      ? 'PAIR_NOT_LISTED'
      : (spotReason === 'SPOT_NOT_TRADING'
        ? 'PAIR_NOT_TRADING'
        : (spotReason === 'MISSING_OR_SKEWED_PAIR'
          ? 'TIME_SKEW_OR_PAIRING_MISMATCH'
          : 'TRANSIENT_FEED_OR_WARMUP')));
  return {
    stage,
    at: now,
    cutAt: now,
    sentAt: null,
    book: book ? {
      sourceAt: bookSrcAt,
      receivedAt: bookRecvAt,
      sourceAgeMs: bookSrcAge,
      deliveryAgeMs: bookDelivAge,
      sourceToReceiptLagMs: (bookSrcAt !== null && bookRecvAt !== null && bookRecvAt >= bookSrcAt) ? bookRecvAt - bookSrcAt : null,
      ageMs: bookSrcAge ?? bookDelivAge,
      bid: numOrNull(book.bid), ask: numOrNull(book.ask),
      reliable: bookValid,
      missingReason: bookValid ? null : 'INVALID_OR_MISSING_BBO'
    } : { sourceAt: null, receivedAt: null, sourceAgeMs: null, deliveryAgeMs: null, sourceToReceiptLagMs: null, ageMs: null, bid: null, ask: null, reliable: false, missingReason: missingReasons?.book || 'BOOK_NOT_OBSERVED' },
    flow3s: mm ? {
      windowMs: 3000,
      sourceAt: numOrNull(mm.eventAt) ?? numOrNull(mm.at),
      receivedAt: numOrNull(mm.at),
      tradeAgeMs: numOrNull(mm.tradeAgeMs),
      trades: numOrNull(mm.trades3s),
      quoteUsd: numOrNull(mm.usd3s),
      flow: numOrNull(mm.flow3s),
      reliable: mm.tapeReliable === true,
      status: mm.state ?? 'UNKNOWN',
      missingReason: mm.tapeReliable === true ? null : (mm.state !== 'OBSERVED' ? (mm.state || 'MM_NOT_OBSERVED') : 'SPARSE_OR_STALE_3S_TAPE')
    } : { windowMs: 3000, sourceAt: null, receivedAt: null, tradeAgeMs: null, trades: null, quoteUsd: null, flow: null, reliable: false, status: 'UNAVAILABLE', missingReason: missingReasons?.flow3s || 'MM_NOT_OBSERVED' },
    takerFlow30s: takerFlow ? {
      windowMs: 30000,
      sourceAt: tw30SrcAt,
      receivedAt: tw30RecvAt,
      sourceAgeMs: tw30SrcAge,
      deliveryAgeMs: ageOf(tw30RecvAt),
      ageMs: tw30SrcAge,
      coverageMs: tw30Cov,
      trades: tw30Tr,
      buyRatio: tw30Rel ? tw30RawRatio : null,
      rawBuyRatio: tw30RawRatio,
      reliable: tw30Rel,
      countsAsConfirmation: tw30Rel,
      source: takerFlow.source ?? null,
      missingReason: tw30Rel ? null : (takerFlow.available === true ? (tw30SrcAge === null || tw30SrcAge > 3000 ? 'STALE_OR_CLOCK_INVALID' : 'SPARSE_OR_PARTIAL_TAKER_WINDOW') : (takerFlow.reason || 'TAKER_FLOW_UNAVAILABLE'))
    } : { windowMs: 30000, sourceAt: null, receivedAt: null, sourceAgeMs: null, deliveryAgeMs: null, ageMs: null, coverageMs: null, trades: null, buyRatio: null, rawBuyRatio: null, reliable: false, countsAsConfirmation: false, source: null, missingReason: missingReasons?.takerFlow30s || 'NOT_FETCHED_AT_STAGE' },
    kartalFlow30s: kgWinProv(30000, kg30),
    kartalFlow120s: kgWinProv(120000, kg120),
    spot: mm?.spot ? {
      sourceAt: numOrNull(mm.spot.asOf),
      ageMs: spotAligned ? numOrNull(mm.spot.ageMs) : null,
      skewMs: spotAligned ? numOrNull(mm.spot.skewMs) : null,
      state: mm.spot.state ?? 'UNAVAILABLE',
      availabilityClass: spotAvailabilityClass,
      phase: mm.spot.phase ?? null,
      reliable: spotAligned,
      countsAsSupport: spotAligned,
      missingReason: spotAligned ? null : (spotReason || 'SPOT_NOT_ALIGNED')
    } : { sourceAt: null, ageMs: null, skewMs: null, state: 'UNAVAILABLE', availabilityClass: 'TRANSIENT_FEED_OR_WARMUP', phase: null, reliable: false, countsAsSupport: false, missingReason: missingReasons?.spot || 'MM_NOT_OBSERVED' },
    funding: {
      sourceAt: fundAt,
      ageMs: ageOf(fundAt),
      ratePct: fundRatePct,
      markPrice: numOrNull(deriv?.funding?.markPrice),
      indexPrice: numOrNull(deriv?.funding?.indexPrice),
      nextFundingTime: numOrNull(deriv?.funding?.nextFundingTime),
      reliable: fundRatePct !== null,
      countsAsSupport: fundRatePct !== null,
      missingReason: fundRatePct !== null ? null : (deriv?.reason || 'FUNDING_RATE_UNAVAILABLE')
    },
    futuresPerp: mm?.spot ? {
      sourceAt: numOrNull(mm.bookAt),
      ageMs: numOrNull(mm.spot.perpAgeMs),
      spanMs: numOrNull(mm.spot.perpSpanMs),
      source: mm.spot.perpSource ?? mm.bookSource ?? null,
      reliable: mm.state === 'OBSERVED',
      missingReason: mm.state === 'OBSERVED' ? null : (mm.state || 'PERP_NOT_OBSERVED')
    } : { sourceAt: numOrNull(mm?.bookAt), ageMs: null, spanMs: null, source: mm?.bookSource ?? null, reliable: mm?.state === 'OBSERVED', missingReason: mm?.state === 'OBSERVED' ? null : 'MM_NOT_OBSERVED' },
    openInterest: oi ? {
      sampleAt: oiSampleAt,
      fetchedAt: oiFetchAt,
      sampleAgeMs: now !== null ? ageOf(oiSampleAt) : numOrNull(oi.sampleAgeMs),
      fetchAgeMs: now !== null ? ageOf(oiFetchAt) : numOrNull(deriv?.fetchAgeMs),
      delta5mPct: oiDelta,
      reliable: oiCurrent,
      missingReason: oiCurrent ? null : oiSampleAt!==null&&oiDelta!==null?'OI_STALE_OR_CLOCK_INVALID': (deriv?.reason || 'OI_SAMPLE_OR_DELTA_MISSING')
    } : { sampleAt: null, fetchedAt: null, sampleAgeMs: null, fetchAgeMs: null, delta5mPct: null, reliable: false, missingReason: missingReasons?.openInterest || 'OI_UNAVAILABLE' },
    l2Depth: {
      sourceAt: numOrNull(kartalGoz?.bookAsOf) ?? numOrNull(mm?.bookAt),
      ageMs: numOrNull(kartalGoz?.bookAgeMs),
      valid: kartalGoz?.displayedLiquidity?.valid === true || mm?.depthValid === true,
      reliable: Boolean(kartalGoz?.displayedLiquidity?.valid === true || mm?.depthValid === true),
      missingReason: (kartalGoz?.displayedLiquidity?.valid === true || mm?.depthValid === true) ? null : 'L2_DEPTH_STALE_OR_MISSING'
    },
    committee: {
      status: commStatus,
      voters: commVoters,
      majority: committeeSent?.majority ?? null,
      countsAsSupport: commVoters > 0,
      neutralSupport: false,
      missingReason: commVoters > 0 ? null : commStatus
    }
  };
}
// R2544.346 ALGO Item 2 & Codex #1: valid=true + non-future + fresh timestamps strictly required for reliability.
function buildManageMultiHorizonFlow({ side, exitContext = null, executionContext = null, kartalGoz = null, mm = null, microContext = null, quoteEvidence = null, now = null } = {}) {
  const isLong = side === 'LONG', isShort = side === 'SHORT';
  const refNow = numOrNull(now);
  const qLast = quoteEvidence?.last || null;
  const spreadBps = qLast?.bid > 0 && qLast?.ask >= qLast.bid ? r2(((qLast.ask - qLast.bid) / ((qLast.ask + qLast.bid) / 2)) * 10000) : numOrNull(mm?.spreadBps);
  const w30 = kartalGoz?.windows?.['30s'] || null;
  const w120 = kartalGoz?.windows?.['120s'] || null;
  const pa30 = kartalGoz?.passiveAbsorption?.windows?.['30s'] || null;
  const pa120 = kartalGoz?.passiveAbsorption?.windows?.['120s'] || null;
  const f1 = executionContext?.forming1m || null;
  const closed2x1m = {
    label: exitContext?.flow ?? null,
    source: exitContext?.flowSource ?? (exitContext?.flow ? 'CLOSED_2X1M_BARS' : null),
    windowStartAt: numOrNull(exitContext?.closedWindowStartAt),
    windowEndAt: numOrNull(exitContext?.closedAt),
    ageSinceClosedMs: numOrNull(exitContext?.ageSinceClosedMs) ?? (refNow !== null && numOrNull(exitContext?.closedAt) !== null && refNow >= exitContext.closedAt ? refNow - exitContext.closedAt : null),
    burst1m: exitContext?.burst1m ?? null
  };
  const forming1m = f1 ? {
    status: f1.status ?? null,
    openAt: numOrNull(f1.openTime) ?? numOrNull(f1.openAt),
    observedAt: numOrNull(f1.observedAt),
    open: numOrNull(f1.open), high: numOrNull(f1.high), low: numOrNull(f1.low), close: numOrNull(f1.close),
    signedMoveBps: (numOrNull(f1.open) > 0 && numOrNull(f1.close) > 0) ? r2((isLong ? 1 : isShort ? -1 : 0) * ((f1.close / f1.open) - 1) * 10000) : null,
    timingOnlyNotClosed: true
  } : null;
  const live3s = {
    windowMs: 3000,
    endAt: numOrNull(mm?.eventAt) ?? numOrNull(mm?.at),
    tradeAgeMs: numOrNull(mm?.tradeAgeMs),
    trades: numOrNull(mm?.trades3s),
    usd: numOrNull(mm?.usd3s),
    flow: numOrNull(mm?.flow3s),
    response: numOrNull(mm?.response3s),
    ofi3s: numOrNull(mm?.ofi3s),
    spreadBps,
    reliable: mm?.tapeReliable === true
  };
  const l2SupportState = microContext?.state ?? null;
  const l2DepthUsd = numOrNull(microContext?.l2?.depthUsd ?? microContext?.l2DepthUsd);
  const packWin = (ms, w, pa) => {
    const rawBuyRatio = numOrNull(w?.rawBuyRatio ?? w?.buyRatio);
    const execMove = numOrNull(w?.moveBps ?? w?.priceMoveBps ?? pa?.executedPriceMoveBps);
    const trades = numOrNull(w?.trades);
    const coverageMs = numOrNull(w?.coverageMs);
    const tradeAt = numOrNull(w?.tradeAt) ?? numOrNull(kartalGoz?.flowAsOf);
    const quoteAt = numOrNull(w?.quoteAt) ?? numOrNull(kartalGoz?.bookAsOf);
    const hasFutureTs = refNow !== null && ((tradeAt !== null && tradeAt > refNow) || (quoteAt !== null && quoteAt > refNow));
    const tradeFreshNow = refNow !== null ? (tradeAt !== null && tradeAt > 0 && tradeAt <= refNow && refNow - tradeAt <= 3000) : (tradeAt !== null && tradeAt > 0);
    const quoteFreshNow = refNow === null || quoteAt === null || (quoteAt > 0 && quoteAt <= refNow && refNow - quoteAt <= 5000);
    const covOk = trades !== null && trades >= 5 && coverageMs !== null && coverageMs >= ms * 0.8 && coverageMs <= ms;
    const valid = w?.valid === true;
    const reliable = Boolean(valid && !hasFutureTs && tradeFreshNow && quoteFreshNow && rawBuyRatio !== null && rawBuyRatio >= 0 && rawBuyRatio <= 1 && execMove !== null && covOk);
    const buyRatio = reliable ? rawBuyRatio : null;
    const invalidReason = reliable ? null
      : (w?.valid === false ? (w.reason || 'WINDOW_MARKED_INVALID')
        : (!valid ? 'WINDOW_NOT_VALIDATED'
          : (hasFutureTs ? 'FUTURE_TIMESTAMP'
            : (!tradeFreshNow ? 'MISSING_OR_STALE_TRADE_TIME'
              : (!quoteFreshNow ? 'STALE_QUOTE_TIME' : 'INSUFFICIENT_TRADES_OR_COVERAGE')))));
    const favorableTapeAdversePrice = Boolean(reliable && buyRatio !== null && (
      (isLong && buyRatio >= 0.53 && execMove <= -3) || (isShort && buyRatio <= 0.47 && execMove >= 3)
    ));
    return {
      windowMs: ms,
      valid,
      endAt: tradeAt,
      quoteAt,
      ageMs: (refNow !== null && tradeAt !== null && tradeAt <= refNow) ? refNow - tradeAt : null,
      quoteAgeMs: (refNow !== null && quoteAt !== null && quoteAt <= refNow) ? refNow - quoteAt : null,
      futureTimestamp: hasFutureTs,
      coverageMs,
      trades,
      buyRatio,
      rawBuyRatio,
      countsAsConfirmation: reliable,
      imbalanceF: reliable ? numOrNull(pa?.imbalanceF) : null,
      executedMoveBps: reliable ? execMove : null,
      deltaMidBps: numOrNull(pa?.deltaMidBps),
      responseE: side && pa?.responseE ? numOrNull(pa.responseE[side]) : null,
      state: reliable ? (w?.state ?? null) : 'UNKNOWN',
      passiveState: pa?.state ?? null,
      l2SupportState,
      l2DepthUsd,
      spreadBps,
      favorableTapeAdversePrice,
      reliable,
      invalidReason
    };
  };
  const live30s = packWin(30000, w30, pa30);
  const live120s = packWin(120000, w120, pa120);
  const live30sAdverse = Boolean(live30s.reliable && live30s.buyRatio !== null && live30s.executedMoveBps !== null && (
    (isLong && live30s.buyRatio <= 0.38 && live30s.executedMoveBps <= -4)
    || (isShort && live30s.buyRatio >= 0.62 && live30s.executedMoveBps >= 4)
  ));
  const closedFollowVsLiveAdverse = Boolean(closed2x1m.label === 'FOLLOW' && (live30sAdverse || live120s.favorableTapeAdversePrice));
  return {
    closed2x1m,
    forming1m,
    live3s,
    live30s,
    live120s,
    divergence: {
      live30sAdverse,
      favorableTapeAdversePrice120s: live120s.favorableTapeAdversePrice,
      closedFollowVsLiveAdverse,
      summary: closedFollowVsLiveAdverse
        ? 'CLOSED_2X1M_FOLLOW_CONTRADICTED_BY_LIVE_ADVERSE_FLOW'
        : (live30sAdverse ? 'LIVE_30S_ADVERSE_FLOW' : (live120s.favorableTapeAdversePrice ? 'LIVE_120S_TAPE_PRICE_DIVERGENCE' : 'NO_DETECTED_HORIZON_CONFLICT'))
    }
  };
}
// R2544.345 ALGO Item 3: +0.20R..+0.78R management zone and truthful action feasibility (no new hard veto/exit).
function computeManagementZoneAndFeasibility({ lot, quoteEvidence = null, multiHorizonFlow = null, exitContext = null, executionContext = null, kartalGoz = null, thesisGuard = null, profitGuard = null, now = Date.now() } = {}) {
  const isLong = lot?.side === 'LONG', isShort = lot?.side === 'SHORT', sign = isLong ? 1 : isShort ? -1 : 0;
  const slPct = finite(lot?.slPct) > 0 ? finite(lot.slPct) : 0.01;
  const ep = finite(lot?.entryPrice), qty = finite(lot?.qty), stopPx = finite(lot?.stopPx);
  const qLast = quoteEvidence?.last || null;
  const qFresh = Boolean(qLast && Number.isSafeInteger(qLast.freshnessAt ?? qLast.exchangeAt ?? qLast.observedAt) && now >= (qLast.freshnessAt ?? qLast.exchangeAt ?? qLast.observedAt) && now - (qLast.freshnessAt ?? qLast.exchangeAt ?? qLast.observedAt) <= 3000);
  const executableExitPx = (qFresh && qLast?.bid > 0 && qLast?.ask >= qLast.bid)
    ? (isLong ? finite(qLast.bid) : isShort ? finite(qLast.ask) : null)
    : null;
  const riskUsd = (ep > 0 && qty > 0) ? ep * qty * slPct : null;
  const curPct = executableExitPx > 0 && ep > 0 ? sign * (executableExitPx - ep) / ep : (finite(lot?.curPct) ?? 0);
  const curR = r4(curPct / slPct);
  const bestPct = finite(lot?.bestPct) ?? 0;
  const peakFavorableR = r4(bestPct / slPct);
  const givebackR = r4(Math.max(0, peakFavorableR - curR));
  const givebackRatio = peakFavorableR > 0 ? r4(Math.max(0, givebackR / peakFavorableR)) : 0;
  const makerFrac = finite(lot?.makerGiris?.oran) ?? 0;
  const entryFeeRate = 0.0005 * (1 - makerFrac) + 0.0002 * makerFrac;
  const exitFeeRate = 0.0005;
  const estimatedFeeUsd = (executableExitPx > 0 && ep > 0 && qty > 0) ? r4(ep * qty * entryFeeRate + executableExitPx * qty * exitFeeRate) : null;
  const grossExitUsd = (executableExitPx > 0 && ep > 0 && qty > 0) ? r4(sign * (executableExitPx - ep) * qty) : null;
  const netAfterFeeUsd = (grossExitUsd !== null && estimatedFeeUsd !== null) ? r4(grossExitUsd - estimatedFeeUsd) : null;
  const netAfterFeeR = (netAfterFeeUsd !== null && riskUsd > 0) ? r4(netAfterFeeUsd / riskUsd) : null;
  const remainingRiskToStopR = (executableExitPx > 0 && stopPx > 0 && ep > 0) ? r4(Math.max(0, sign * (executableExitPx - stopPx) / (ep * slPct))) : null;
  const remainingRiskToStopUsd = (remainingRiskToStopR !== null && riskUsd > 0) ? r4(remainingRiskToStopR * riskUsd + (estimatedFeeUsd ?? 0)) : null;
  const beThresholdR = lot?.top3Arena ? TOP3_TRAIL.beAtR : TRAIL.beAtR;
  const protectedPhase = ['BASABAS', 'IZ_SUREN'].includes(lot?.stopPhase);
  const zone = peakFavorableR < ERKEN_IPTAL.favR
    ? 'PRE_020R_EARLY_CUT_ARMED'
    : (peakFavorableR < beThresholdR && !protectedPhase ? 'UNPROTECTED_020R_TO_078R_GAP' : 'PROTECTED_AT_OR_ABOVE_BE');
  const adverseShortBar = ['1m', '3m', '5m'].some(tf => {
    const bar = kartalGoz?.structure?.[tf];
    return bar?.valid && (bar.observations || []).some(o => isLong ? ['BREAK_DOWN', 'HIGH_SWEEP_REJECT'].includes(o) : ['BREAK_UP', 'LOW_SWEEP_RECLAIM'].includes(o));
  });
  const confirmedStructuralBreak = Boolean(thesisGuard?.thesisBroken === true || exitContext?.vp?.lostPoc === true || adverseShortBar);
  const beBuf = Math.max(TRAIL.beFeeBuf, slPct * TRAIL.beSlFrac);
  const tightExec = !lot?.roiAvci && (curR >= TRAIL.jevTightMinR || peakFavorableR >= 0.65);
  const partialExec = !lot?.partialDone && !lot?.roiAvci && (netAfterFeeR ?? -1) > 0 && (curR >= 0.85 || peakFavorableR >= 0.95);
  return {
    midZoneManagement: {
      zone,
      peakFavorableR,
      executableGrossR: curR,
      executableExitPx,
      estimatedFeeUsd,
      netAfterFeeUsd,
      netAfterFeeR,
      givebackR,
      givebackRatio,
      remainingRiskToStopR,
      remainingRiskToStopUsd,
      earlyCutThresholdR: ERKEN_IPTAL.favR,
      breakevenThresholdR: beThresholdR,
      confirmedStructuralBreak,
      adverseFlowPersistence: {
        live30sAdverse: multiHorizonFlow?.divergence?.live30sAdverse ?? false,
        favorableTapeAdversePrice120s: multiHorizonFlow?.divergence?.favorableTapeAdversePrice120s ?? false,
        closedFollowVsLiveAdverse: multiHorizonFlow?.divergence?.closedFollowVsLiveAdverse ?? false,
        pullbackRegime: profitGuard?.regime ?? null
      }
    },
    actionFeasibility: {
      HOLD: { executable: true, exchangeStopActive: lot?.stopAlgoId != null, stopPx, earlyCutArmed: peakFavorableR < ERKEN_IPTAL.favR && !lot?.partialDone && !lot?.roiAvci },
      TIGHTEN: {
        executable: tightExec,
        canLockFeeBreakevenNow: Boolean(curPct > beBuf && (netAfterFeeR ?? -1) > 0),
        reasonIfNotExecutable: tightExec ? null : (lot?.roiAvci ? 'ROI_LADDER_MANAGED' : (curR <= 0 ? 'UNDERWATER_NO_PROFIT_TO_LOCK' : 'BELOW_055R_CUR_AND_065R_PEAK_GUARD_NOOP_TO_HOLD'))
      },
      PARTIAL_TP: {
        executable: partialExec,
        reasonIfNotExecutable: partialExec ? null : (lot?.partialDone ? 'ALREADY_TAKEN' : (lot?.roiAvci ? 'ROI_LADDER_MANAGED' : ((netAfterFeeR ?? -1) <= 0 ? 'NO_FEE_ADJUSTED_NET_GAIN' : 'BELOW_085R_CUR_AND_095R_PEAK_GUARD_NOOP_TO_HOLD')))
      },
      EXIT_NOW: {
        executable: true,
        executableExitPx,
        estimatedNetAfterFeeUsd: netAfterFeeUsd,
        estimatedNetAfterFeeR: netAfterFeeR
      }
    }
  };
}
// R2544.345 Item 5: within-quota referee budget manager (never raises user's maxCalls).
function evaluateRefereeQuotaDecision({ lot, danger, posRow = {}, revTrig = null, maxCalls = 2, baseCoolMs = 180000, now = Date.now(), confirmedAlarm = false, severeLocalWithoutCommittee = false } = {}) {
  const usedCalls = finite(lot?.jevRefereeCalls) || 0;
  const sinceRef = now - (finite(lot?.lastJevRefereeAt) || 0);
  const prevState = lot?.lastJevRefereeState || null;
  const lotAgeMs = Number.isFinite(lot?.openedAt) && now >= lot.openedAt ? now - lot.openedAt : null;
  const signalsKey = [...(Array.isArray(danger?.signals) ? danger.signals : [])].sort().join('|');
  const rDelta = prevState && Number.isFinite(prevState.curR) && Number.isFinite(danger?.curR) ? danger.curR - prevState.curR : null;
  const dtSec = prevState && prevState.at > 0 && now > prevState.at ? (now - prevState.at) / 1000 : null;
  const lossVelocityRPerMin = rDelta !== null && dtSec >= 5 ? (rDelta / dtSec) * 60 : null;
  const w30 = posRow?.kartalGoz?.windows?.['30s'];
  const isLong = lot?.side === 'LONG';
  const adverseFlow = Boolean(posRow?.executionContext?.flowContradiction?.active || posRow?.multiHorizonFlow?.divergence?.live30sAdverse || (w30?.valid && (isLong ? w30.state === 'SELL_PRICE_PROGRESS' : w30.state === 'BUY_PRICE_PROGRESS')));
  const priceProgressAgainst = Boolean((rDelta !== null && rDelta <= -0.08) || (w30?.valid && (isLong ? w30.moveBps < -(w30.spreadBps || 0) : w30.moveBps > (w30.spreadBps || 0))));
  const levelLost = Boolean(posRow?.thesisGuard?.thesisBroken || revTrig?.reason === 'EVENT_STRUCTURE_BREAK' || ['1m', '3m', '5m'].some(tf => posRow?.kartalGoz?.structure?.[tf]?.valid && (posRow.kartalGoz.structure[tf].observations || []).some(o => isLong ? o === 'BREAK_DOWN' : o === 'BREAK_UP')));
  const lossAccelerated = Boolean((rDelta !== null && rDelta <= -0.12) || (lossVelocityRPerMin !== null && lossVelocityRPerMin <= -0.15 && danger?.curR <= -0.28));
  const beThresholdR = lot?.top3Arena ? TOP3_TRAIL.beAtR : TRAIL.beAtR;
  const unprotectedZone = (danger?.bestR ?? 0) < beThresholdR && !['BASABAS', 'IZ_SUREN'].includes(lot?.stopPhase);
  const postUncertainAcceleration = Boolean(prevState?.choice === 'HOLD_UNCERTAIN' && danger?.curR < 0 && ((adverseFlow && priceProgressAgainst && (levelLost || lossAccelerated)) || (rDelta !== null && rDelta <= -0.18)));
  const postHoldConfirmedBreakdown = Boolean(unprotectedZone && ['HOLD_THESIS', 'HOLD_UNCERTAIN'].includes(prevState?.choice) && danger?.curR <= -0.15 && adverseFlow && priceProgressAgainst && (levelLost || lossAccelerated || danger?.curR <= -0.28));
  const prevR = prevState && Number.isFinite(prevState.curR) ? prevState.curR : finite(lot?.lastJevRefereeR);
  const severeDrop = prevR !== null && Number.isFinite(danger?.curR) && danger.curR <= prevR - 0.25;
  const isConfirmedLossAccel = postUncertainAcceleration || postHoldConfirmedBreakdown;
  const isEmergencyOrDrop = Boolean(danger?.execEmerg || severeDrop);
  const effCoolMs = isConfirmedLossAccel ? Math.min(baseCoolMs, 30_000) : (isEmergencyOrDrop ? Math.min(baseCoolMs, 45_000) : baseCoolMs);
  const cooldownRule = isConfirmedLossAccel ? 'CONFIRMED_LOSING_BREAKDOWN_30S' : (isEmergencyOrDrop ? 'EMERGENCY_OR_SEVERE_DROP_45S' : 'STANDARD_COOLDOWN');
  const fallbackCoolMs = isEmergencyOrDrop ? Math.min(baseCoolMs, 45_000) : baseCoolMs;
  const bypassedStandardOrEmergencyCooldown = Boolean(isConfirmedLossAccel && sinceRef < fallbackCoolMs);
  const previous=(lot?.jevManageLog||[]).filter(x=>x.actor==='JEV_MODEL').slice(-2);
  if(maxCalls===2 && usedCalls===2 && !lot?.postQuotaExtraUsed350 && confirmedAlarm && sinceRef>=60000 &&
     Number.isFinite(lot?.lastJevRefereeAt)&&lot.lastJevRefereeAt>0&&prevState?.at>0&&prevState.at<=now&&
     ['LONG','SHORT'].includes(lot.side)&&!(danger.severeLocalDanger && danger.bestR>=.65)&&
     prevState?.choice==='HOLD_UNCERTAIN' && previous.length===2 &&
     previous.every(x=>x.action==='HOLD'&&x.decision?.choice==='HOLD_UNCERTAIN') &&
     rDelta!==null && rDelta<=-.20 && danger.curR<0 && levelLost && freshWindow347(w30,now) &&
     w30.state===(isLong?'SELL_PRICE_PROGRESS':'BUY_PRICE_PROGRESS')){
    return {allow:true,recovery:true,signalsKey,maxCalls,effCoolMs:60000,
      cooldownRule:'CONFIRMED_UNCERTAIN_RECOVERY',bypassedStandardOrEmergencyCooldown:true};
  }
  // R350 Item 5: single bounded post-quota emergency review on verified new danger (shares max=1 extra ceiling with R347).
  const stressExtreme350 = posRow?.stopExecutionStress?.stressLevel === 'EXTREME';
  const freshAdverse350 = Boolean(
    (freshWindow347(w30, now) && (w30.state === (isLong ? 'SELL_PRICE_PROGRESS' : 'BUY_PRICE_PROGRESS') || w30.state === (isLong ? 'BUY_PRESSURE_PRICE_DOWN' : 'SELL_PRESSURE_PRICE_UP')))
    || (posRow?.multiHorizonFlow?.live30s?.reliable === true && posRow?.multiHorizonFlow?.divergence?.live30sAdverse === true)
  );
  const newDangerSig350 = Boolean(danger?.execEmerg || stressExtreme350 || (signalsKey && prevState?.signalsKey && signalsKey !== prevState.signalsKey && levelLost));
  const verifiedAlarm350 = Boolean(confirmedAlarm === true || (severeLocalWithoutCommittee === true && Array.isArray(danger?.signals) && danger.signals.length >= 3));
  if (usedCalls === maxCalls && !lot?.postQuotaExtraUsed350 && sinceRef >= 45000 &&
      Number.isFinite(lot?.lastJevRefereeAt) && lot.lastJevRefereeAt > 0 && prevState?.at > 0 && prevState.at <= now &&
      ['LONG', 'SHORT'].includes(lot?.side) &&
      !(danger?.severeLocalDanger && (danger?.bestR ?? 0) >= 0.65 && (danger?.curR ?? -1) >= TRAIL.jevTightMinR) &&
      verifiedAlarm350 && rDelta !== null && rDelta <= -0.20 && (danger?.curR ?? 0) <= -0.25 &&
      newDangerSig350 && freshAdverse350) {
    return { allow: true, recovery: true, postQuotaDanger350: true, signalsKey, maxCalls, effCoolMs: 45000,
      cooldownRule: 'VERIFIED_POST_QUOTA_NEW_DANGER', bypassedStandardOrEmergencyCooldown: true };
  }
  if (usedCalls >= maxCalls) return { allow: false, skipReason: 'QUOTA_EXHAUSTED', effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey };
  if (usedCalls === 0 && maxCalls <= 2 && lotAgeMs !== null && lotAgeMs < 45_000 && danger?.curR > -0.12 && (danger?.bestR ?? 0) < 0.25 && !danger?.execEmerg && !levelLost && !posRow?.thesisGuard?.thesisBroken) {
    return { allow: false, skipReason: 'EARLY_FLAT_NOISE_SLOT_PRESERVED', effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey };
  }
  if (sinceRef < effCoolMs) return { allow: false, skipReason: 'COOLDOWN_ACTIVE', effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey };
  if (usedCalls >= 1 && !danger?.execEmerg && prevState && signalsKey === prevState.signalsKey && rDelta !== null && Math.abs(rDelta) < 0.08 && !levelLost && !postUncertainAcceleration && !postHoldConfirmedBreakdown) {
    return { allow: false, skipReason: 'DUPLICATE_UNCHANGED_EVENT', effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey };
  }
  if (maxCalls >= 2 && usedCalls === maxCalls - 1 && !danger?.execEmerg && !severeDrop && !posRow?.thesisGuard?.thesisBroken && !postUncertainAcceleration && !postHoldConfirmedBreakdown) {
    const reserveUncertain = prevState?.choice === 'HOLD_UNCERTAIN' && danger?.curR < 0 && (danger?.bestR ?? 0) < 0.45;
    const reserveUnprotected = unprotectedZone && ['HOLD_THESIS', 'HOLD_UNCERTAIN'].includes(prevState?.choice) && danger?.curR > -0.15 && !levelLost;
    if (reserveUncertain || reserveUnprotected) {
      return { allow: false, skipReason: 'FINAL_SLOT_RESERVED_FOR_CRITICAL_ACCELERATION', effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey };
    }
  }
  return { allow: true, skipReason: null, effCoolMs, cooldownRule, bypassedStandardOrEmergencyCooldown, maxCalls, postUncertainAcceleration, postHoldConfirmedBreakdown, signalsKey, levelLost, adverseFlow, lossVelocityRPerMin: lossVelocityRPerMin !== null ? r2(lossVelocityRPerMin) : null };
}
// Same side convention for LONG resistance and SHORT support. A price across
// the level is not proof that a completed candle accepted the breakout.
function levelEvidence(plan,chart,x,sharedFirst,secondOpts=null){
  const long=plan.side==='LONG', sign=long?1:-1, level=long?chart?.above:chart?.below;
  const a=level?.price, px=plan.px, stop=plan.stopPx;
  const known=[a,px].every(v=>Number.isFinite(v)&&v>0);
  const risk=Number.isFinite(stop)&&stop>0?sign*(px-stop):null;
  const one=x?.closed1m;
  const ref=one?.candlesSharedRef==='executionContexts[0]'&&one.lastClosedAt===sharedFirst?.lastClosedAt?sharedFirst:null;
  const last=one?.status==='CURRENT'?(one.candles??ref?.candles)?.at(-1):null;
  const extreme=long?last?.high:last?.low;
  let closedTest='UNKNOWN';
  if(known&&[extreme,last?.close].every(v=>Number.isFinite(v)&&v>0)){
    closedTest=sign*(last.close-a)>0?'CLOSED_BEYOND':
      last.close===a?'AT_LEVEL':sign*(extreme-a)>=0?'REJECTED':'NOT_REACHED';
  }
  const secondLevelTest=secondOpts?evaluateSecondLevelTest({
    side:plan.side, level:known?a:null, levelKind:level?.kind??null,
    levelKnownAt:level?.knownAt??sharedFirst?.lastClosedAt??null,
    now:secondOpts.now, trades:secondOpts.trades, tickSize:secondOpts.tickSize,
    spreadBps:secondOpts.spreadBps, l2DepthUsd:secondOpts.l2DepthUsd, bookMid:secondOpts.bookMid
  }):null;
  return {level:known?a:null,roomR:known&&risk>0?r4(sign*(a-px)/risk):null,
    pool15mR:Number.isFinite(plan.nextLiqR)?plan.nextLiqR:null,closedTest,
    ...(secondLevelTest?{secondLevelTest}:{}),
    sweepAgainst:x?.mmTrapRisk?.adverseSweep??null,flowConflict:x?.flow?.windowConflict??null,advisoryOnly:true};
}
function buildSideComparisonEvidence({ plans = [], unavailableSides = {}, goxelLong = null, goxelShort = null, executionContexts = [], humanChart = null, kartalGoz = null, orderFlow = null, takerFlow = null } = {}) {
  const forms = Array.isArray(humanChart?.formations) ? humanChart.formations : [];
  const mergedForms = dedupeFormationsByCandle(forms);
  const mlOfi5 = numOrNull(kartalGoz?.multiLevelBook?.ofi5s);
  const w120 = takerFlow?.windows?.['120s'];
  const flow120BuyPct = w120?.valid !== false ? numOrNull(w120?.buyPct) : null;
  const flow120Trades = w120?.valid !== false ? (numOrNull(w120?.trades) ?? 0) : 0;
  const structure1m = kartalGoz?.structure?.['1m']?.valid === true ? (kartalGoz.structure['1m'].state ?? null) : null;
  const summarizeSide = side => {
    const opp = side === 'LONG' ? 'SHORT' : 'LONG';
    const plan = (Array.isArray(plans) ? plans : []).find(p => p?.side === side) || null;
    const gx = side === 'LONG' ? goxelLong : goxelShort;
    const ec = (Array.isArray(executionContexts) ? executionContexts : []).find(x => x?.side === side) || null;
    const mlD20 = numOrNull(kartalGoz?.multiLevelBook?.depth20Imbalance) ?? numOrNull(orderFlow?.[side]?.depth20Imbalance);
    const confFor = forms.filter(f => f?.side === side && f?.status === 'CONFIRMED').map(f => `${f.tf}:${f.name}`).slice(0, 4);
    const confAgainst = forms.filter(f => f?.side === opp && f?.status === 'CONFIRMED').map(f => `${f.tf}:${f.name}`).slice(0, 4);
    const indepFor = mergedForms.filter(g => g.side === side && g.status === 'CONFIRMED').length;
    const indepAgainst = mergedForms.filter(g => g.side === opp && g.status === 'CONFIRMED').length;
    const l2Support = (mlOfi5 === null && mlD20 === null) ? 'UNKNOWN' : (
      side === 'LONG'
        ? ((mlD20 !== null && mlD20 >= 0.03 && (mlOfi5 === null || mlOfi5 >= 0)) ? 'ALIGNED' : ((mlD20 !== null && mlD20 <= -0.02) || (mlOfi5 !== null && mlOfi5 <= -0.04) ? 'OPPOSED' : 'NEUTRAL'))
        : ((mlD20 !== null && mlD20 <= -0.03 && (mlOfi5 === null || mlOfi5 <= 0)) ? 'ALIGNED' : ((mlD20 !== null && mlD20 >= 0.02) || (mlOfi5 !== null && mlOfi5 >= 0.04) ? 'OPPOSED' : 'NEUTRAL'))
    );
    const flow120sSupport = (flow120BuyPct === null || flow120Trades < 40) ? 'UNKNOWN' : (
      side === 'LONG'
        ? (flow120BuyPct >= 58 ? 'ALIGNED' : flow120BuyPct <= 42 ? 'OPPOSED' : 'NEUTRAL')
        : (flow120BuyPct <= 42 ? 'ALIGNED' : flow120BuyPct >= 58 ? 'OPPOSED' : 'NEUTRAL')
    );
    return {
      offered: Boolean(plan),
      unavailableReason: plan ? null : (unavailableSides?.[side] ?? null),
      stopBasis: plan?.stopBasis ?? null,
      ownerTF: plan ? executionIdentity(plan).ownerTF : null,
      stopPct: plan?.stopPct != null ? r4(plan.stopPct) : null,
      feeR: plan?.feeR ?? null,
      pool15mR: plan?.nextLiqR ?? null,
      localRoomR: numOrNull(ec?.localTest?.roomR),
      localClosedTest: ec?.localTest?.closedTest ?? null,
      goxelAgainst: numOrNull(gx?.against),
      confirmedFormationsFor: confFor,
      confirmedFormationsAgainst: confAgainst,
      independentConfirmedCandlesFor: indepFor,
      independentConfirmedCandlesAgainst: indepAgainst,
      mmTrapLevel: ec?.mmTrapRisk?.level ?? null,
      mmTrapScore: numOrNull(ec?.mmTrapRisk?.score),
      flowContradiction: ec?.flowContradiction?.active === true,
      l2BookSupport: l2Support,
      flow120sSupport,
      flow120sBuyPct: flow120BuyPct,
      structure1m,
      ofi5s: mlOfi5,
      depth20Imbalance: mlD20
    };
  };
  return {
    LONG: summarizeSide('LONG'),
    SHORT: summarizeSide('SHORT'),
    semantics: 'SYMMETRIC_SIDE_BY_SIDE_EVIDENCE_JEV_DECIDES'
  };
}
// Same snapshot for the JEV request, fill archive and later lessons. Forecasts stay with JEV.
function recoverUpper(context,raw,now){
  const higherContext={...context.higherContext};
  for(const tf of ['30m','1h','4h']){
    const f=higherContext[tf],end=expectedFrameClose(tf,now),obs=raw?.observations?.[tf];
    if(f?.available&&!f.synthetic&&f.asOf===end&&f.closedCandle?.closeTime===end)continue;
    const bars=normCandles(raw?.[tf]),step=tf==='30m'?1800000:FRAME_MS[tf];
    if(!Number.isSafeInteger(obs?.requestAt)||!Number.isSafeInteger(obs?.observedAt)||
       obs.requestAt<=end||obs.observedAt<obs.requestAt||obs.observedAt>now||
       !Array.isArray(bars)||bars.length<52||bars.some((b,i)=>b?.closeTime!==end-(bars.length-1-i)*step||
       b.openTime!==b.closeTime-step+1||![b.open,b.low,b.high,b.close].every(v=>Number.isFinite(v)&&v>0)||
       b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close))){
      higherContext[tf]={available:false,fresh:false,reason:'NO_CURRENT_UPPER_CLOSE',asOf:f?.asOf??null};continue;
    }
    const built=engine.structure(bars,tf);
    higherContext[tf]=require('./jev-market-packet').framePacket({...built,source:'BINANCE',fresh:true,ageMs:now-obs.observedAt});
  }
  return {...context,higherContext};
}
function shiftSummary(rows){
  const group=()=>({samples:0,known:0,opposite:0,confirmed:0,new1m:0,counter:0,netUsd:0});
  const wins=group(),losses=group();
  for(const row of rows){
    if(!Number.isFinite(row.netUsd)||row.netUsd===0||row.fillsVerified===false)continue;
    const shift=entryShift(row);if(!shift)continue;
    const g=row.netUsd>0?wins:losses;
    g.samples++;g.netUsd+=row.netUsd;
    if(shift.opposite!==null)g.known++;
    if(shift.opposite)g.opposite++;
    if(shift.confirmed)g.confirmed++;
    if(shift.crossed1m)g.new1m++;
    if(shift.warnings>0)g.counter++;
  }
  wins.netUsd=r4(wins.netUsd);losses.netUsd=r4(losses.netUsd);
  return {scope:'SAME_SETUP_SIDE_ENTRY_ONLY',wins,losses};
}
function reviewSeven(context,evidence,now,raw={}){
  const SEVEN_STEP_MS={'1m':60000,'3m':180000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000};
  const frames={},conflicts=new Set(),byClose=new Map();
  for(const tf of ['1m','3m','5m','15m','30m','1h','4h']){
    const f=context?.timingFrames?.[tf]??context?.coreFrames?.[tf]??context?.higherContext?.[tf];
    const expected=expectedFrameClose(tf,now), at=f?.asOf??null, c=f?.closedCandle;
    const bars=normCandles(raw[tf]), bar=bars?.at(-1);
    const status=!f?.available?'MISSING':f.synthetic?'SYNTHETIC':
      at!==expected||c?.closeTime!==expected?'STALE':!(c?.close>0&&Number.isFinite(c.close))?'INVALID':'CURRENT';
    if(status!=='CURRENT'){frames[tf]={status,at,close:null,trend:null};continue}
    const exact=raw.candleSource==='BINANCE_USDM'&&bar?.closeTime===at?bar.close:f.exchangeClose;
    const stepMs=SEVEN_STEP_MS[tf];
    const closedSeq=Array.isArray(bars)?bars.filter(b=>Number.isFinite(b?.closeTime)&&b.closeTime<=expected):[];
    if(raw.candleSource==='BINANCE_USDM'&&stepMs>0&&closedSeq.length>=2&&closedSeq.some((b,i)=>i>0&&b.closeTime-closedSeq[i-1].closeTime!==stepMs)){
      frames[tf]={status:'GAPPED',at,close:null,trend:null};conflicts.add(tf);continue;
    }
    // Compare with the minute that actually ended each higher interval, not today's latest minute.
    if(raw.candleSource==='BINANCE_USDM'&&tf!=='1m'){
      const ref=normCandles(raw['1m'])?.find(b=>b.closeTime===at);
      if(ref&&Number.isFinite(exact)&&ref.close!==exact)conflicts.add(tf);
    }
    const precise=Number.isFinite(exact)&&exact>0;
    const close=precise?exact:c.close;
    if(precise){
      if(Number(close.toFixed(6))!==c.close&&close!==c.close)conflicts.add(tf);
      const other=byClose.get(at);
      if(other&&other.close!==close){conflicts.add(other.tf);conflicts.add(tf)}
      byClose.set(at,{tf,close});
    }
    frames[tf]={status,at,close,precise,trend:f.trend??null};
    const proof=raw.observations?.[tf]?.confirmation347;
    if(proof)frames[tf].confirmation347=proof;
  }
  const out={frames,conflicts:[...conflicts],authority:'JEV_ONLY'};
  const lm=context?.levelMap;
  const book=evidence?.binance?.book;
  const refPx=finite(lm?.price)??(finite(book?.bid)>0&&finite(book?.ask)>0?(finite(book.bid)+finite(book.ask))/2:null);
  const wallRe={
    LONG:/(?:^|\+)(?:5m|15m|30m|1h|4h|1d):(?:OB_BEAR|FVG_BEAR|BREAKER_RES)(?:x[0-9.]+|_INTERNAL)?\b|(?:^|\+)(?:15m|30m|1h|4h|1d):RANGE_H\b/i,
    SHORT:/(?:^|\+)(?:5m|15m|30m|1h|4h|1d):(?:OB_BULL|FVG_BULL|BREAKER_SUP)(?:x[0-9.]+|_INTERNAL)?\b|(?:^|\+)(?:15m|30m|1h|4h|1d):RANGE_L\b/i
  };
  const magnetRe={LONG:/(?:EQH|LIQ_SHORTS)/i,SHORT:/(?:EQL|LIQ_LONGS)/i};
  for(const side of ['LONG','SHORT']){
    const local=evidence.executionContexts?.find(x=>x.side===side)?.localTest;
    const thesis=evidence.kartalGoz?.theses?.[side];
    const sideLevels=Array.isArray(side==='LONG'?lm?.above:lm?.below)?(side==='LONG'?lm.above:lm.below).filter(l=>Number.isFinite(l?.p)&&l.p>0):[];
    const nearestKind=sideLevels[0]?.k??evidence?.chartNow?.[side==='LONG'?'above':'below']?.kind??null;
    const nearBps=finite(evidence?.chartNow?.[side==='LONG'?'above':'below']?.bps);
    const stopPct=finite(evidence?.sideComparison?.[side]?.stopPct)
      ??(finite(local?.roomR)&&Math.abs(local.roomR)>1e-6&&nearBps!==null?Math.abs(nearBps)/10000/Math.abs(local.roomR):null);
    const distR=lvl=>(refPx>0&&stopPct>0&&lvl&&Number.isFinite(lvl.p))?r4(Math.abs(lvl.p-refPx)/(refPx*stopPct)):null;
    const oppWall=sideLevels.find(l=>wallRe[side].test(String(l.k||'')))||null;
    const magLvl=sideLevels.find(l=>magnetRe[side].test(String(l.k||'')))||null;
    const localExec=evidence.executionContexts?.find(x=>x.side===side);
    const barrierGeo=refPx>0&&stopPct>0?computeStageBarrierGeometry({
      stage:'PLAN',side,refPx,planPx:refPx,stopPx:side==='LONG'?refPx*(1-stopPct):refPx*(1+stopPct),
      tickSize:evidence?.instrument?.tickSize??null,spreadBps:evidence?.binance?.spreadBps??null,
      feeR:evidence?.sideComparison?.[side]?.feeR??null,
      immediateLevel:local?.level??null,immediateKind:nearestKind,
      closedTest:local?.closedTest??'UNKNOWN',secondLevelTest:local?.secondLevelTest??null,
      distantPoolPx:magLvl?.p??null,distantPoolKind:magLvl?.k??'15M_LIQUIDITY_POOL',
      distantPoolFallbackR:evidence?.sideComparison?.[side]?.pool15mR??local?.pool15mR??null
    }):null;
    out[side]={opposingTF:Object.keys(frames).filter(tf=>frames[tf].trend===(side==='LONG'?'DOWN':'UP')),
      against:thesis?.oppose??null,support:thesis?.support??null,
      rejection:local?.closedTest!=null&&local.closedTest!=='UNKNOWN'?local.closedTest==='REJECTED':null,
      roomR:local?.roomR??null,
      nearestKind,
      opposingWallR:distR(oppWall),
      opposingWallKind:oppWall?.k??null,
      liquidityMagnetR:distR(magLvl),
      pool15mR:evidence?.sideComparison?.[side]?.pool15mR??local?.pool15mR??null,
      ...(local?.secondLevelTest?{secondLevelTest:local.secondLevelTest}:{}),
      ...(barrierGeo?.valid?{immediateBarrier:barrierGeo.immediateBarrier,conditionalDistantTarget:barrierGeo.conditionalDistantTarget,barrierFriction:barrierGeo.friction}:{}),
      independentConfirmedCandlesFor:evidence?.sideComparison?.[side]?.independentConfirmedCandlesFor??null,
      independentConfirmedCandlesAgainst:evidence?.sideComparison?.[side]?.independentConfirmedCandlesAgainst??null,
      dedupedByCandle:true,
      flowConflict:localExec?.flowContradiction?.active??null};
  }
  return out;
}
function entryChange(cand,last,now){
  const e=cand?.entryContext,first=cand?.mmDecision,d=cand?.side==='LONG'?1:-1;
  // R2544.345: 1m/3m/5m candle rollovers must NOT discard a valid JEV approval.
  // Only a rollover of the 15m thesis candle forces a fresh NEW_CANDLE recheck;
  // real adverse flow reversals and maxDriftBps slippage guards remain active.
  if(e?.reviewSeven?.frames?.['15m']?.status==='CURRENT' &&
      e.reviewSeven.frames['15m'].at!==expectedFrameClose('15m',now))return 'NEW_CANDLE';
  // Require two trustworthy samples and actual adverse price displacement, not a lone print.
  if(first?.tapeReliable&&last?.tapeReliable&&last.at>=first.at&&last.at<=now&&
     d*first.flow3s>=.35&&d*last.flow3s<=-.35&&Number.isFinite(last.response3s)&&d*last.response3s<=-.5)
    return 'FLOW_REVERSAL';
  return null;
}
function entryShift(row){
  const e=row?.entryContext,first=row?.mmDecision,last=row?.mmDispatch;
  if(!Number.isSafeInteger(e?.at)||!Number.isSafeInteger(last?.at)||last.at<e.at)return null;
  const a=first?.flow3s??null,b=last.flow3s??null,d=row.side==='LONG'?1:-1;
  const warns=e.kartalGoz?.theses?.[row.side]?.oppose;
  return {elapsedMs:last.at-e.at,from:a,to:b,opposite:Number.isFinite(a)&&Number.isFinite(b)?d*a>0&&d*b<0:null,
    confirmed:entryChange(row,last,last.at)==='FLOW_REVERSAL',
    crossed1m:expectedFrameClose('1m',last.at)!==expectedFrameClose('1m',e.at),
    warnings:Array.isArray(warns)?warns.length:null,depth:last.depthValid??null,
    phase:last[row.side]?.phase??null,roomR:e.localTest?.roomR??null};
}
function commanderEntryContext({cand,jev,evidence}){
  const c=evidence?.chartNow||{};
  return {version:'SP_ENTRY_CONTEXT_V1',source:'SUPPLIED_ENTRY_EVIDENCE',snapshotId:evidence?.snapshotId??null,
    entryRequestId:jev?.entryTrace?.requestId??null,at:evidence?.timing?.packedAt??null,
    ...executionIdentity(cand),lane:cand?.lane||'STANDARD',top3Arena:cand?.top3Arena===true,side:cand.side,plannedEntry:cand.px,plannedTarget:cand.targetPx,
    invalidation:{price:cand.stopPx,basis:'OFFERED_PLAN_RISK_STOP',structuralThesisVerified:false},
    modelForecast:{p1R:jev?.p1R??null,confidence:jev?.confidence??null},
    independentReasonFamily:jev?.reason??null,reasonIsConditionalExplanation:false,
    reviewSeven:evidence?.reviewSeven??null,
    trends:c.trends??null,trendAgainst:c.trendAgainst?.[cand.side]??[],closed15m:c.closed15m??null,
    nearestBelow:c.below??null,nearestAbove:c.above??null,
    localTest:evidence?.executionContexts?.find(x=>x.side===cand.side)?.localTest??null,
    formations:(evidence?.chart?.formations||[]).slice(0,9).map(x=>({tf:x.tf??null,name:x.name??null,side:x.side??null,status:x.status??null})),
    flow:evidence?.binance?.takerFlow??null,microState:evidence?.binance?.orderFlow?.[cand.side]?.state??null,
    kartalGoz:evidence?.kartalGoz??null,
    instrument:evidence?.instrument??null,sepetAjan:cand?.sepetAjan??null};
}
function normalizeMicroWindow(w,ms,now,cvdAsOf,identityOk,quoteOk){
  if(!w)return null;
  const rawBuy=finite(w.rawBuyRatio??w.buyRatio),rawSell=finite(w.rawSellRatio??w.sellRatio);
  const trades=finite(w.trades),cov=finite(w.coverageMs);
  const tradeAt=finite(w.tradeAt??cvdAsOf);
  const hasClock=tradeAt!==null||w.coverageMs!==undefined||w.valid!==undefined;
  if(!hasClock)return w;
  const tradeAgeMs=tradeAt!==null&&now>=tradeAt?now-tradeAt:null;
  const hasTradeClock=tradeAt!==null||w.valid!==undefined;
  const hasCoverage=w.coverageMs!==undefined||w.valid!==undefined;
  const ageOk=hasTradeClock?(tradeAgeMs!==null&&tradeAgeMs<=5000):true;
  const covOk=hasCoverage?(cov!==null&&cov>=ms*0.8&&cov<=ms):(trades!==null&&trades>0);
  const valid=Boolean(w.valid!==false&&identityOk&&quoteOk&&trades!==null&&trades>0&&rawBuy!==null&&rawBuy>=0&&rawBuy<=1&&ageOk&&covOk);
  const reason=valid?null:(!identityOk?'SYMBOL_MISMATCH':!quoteOk?'QUOTE_STALE':!(trades>0)?'NO_TRADES':!ageOk?'STALE_LAST_TRADE':'INSUFFICIENT_COVERAGE');
  return {
    ...w,
    valid,
    interpretation:valid?'VALID':'UNKNOWN',
    reason,
    tradeAt,
    tradeAgeMs,
    coverageMs:cov,
    rawBuyRatio:rawBuy,
    rawSellRatio:rawSell,
    buyRatio:valid?rawBuy:null,
    sellRatio:valid?rawSell:null
  };
}
function normalizeCommanderTakerFlow(tradeFlow,sym,packedAt,quoteOk=true,clockLeadMs=0){
  const fetchedAt=finite(tradeFlow?.fetchedAt??tradeFlow?.asOf);
  const fetchAgeMs=fetchedAt!==null&&packedAt>=fetchedAt?packedAt-fetchedAt:null;
  const identityOk=!tradeFlow?.symbol||tradeFlow.symbol===sym;
  if(!tradeFlow?.available||!identityOk||fetchAgeMs===null||fetchAgeMs>8000){
    return {
      available:false,
      rawAvailable:Boolean(tradeFlow?.available),
      interpretation:'UNKNOWN',
      symbol:tradeFlow?.symbol??sym??null,
      source:tradeFlow?.source??null,
      asOf:tradeFlow?.asOf??null,
      fetchedAt,
      fetchAgeMs,
      lastTradeAt:finite(tradeFlow?.lastTradeAt),
      lastTradeAgeMs:null,
      ageMs:fetchAgeMs,
      quoteVerified:Boolean(quoteOk),
      conflictingWindows:null,
      reason:!identityOk?'SYMBOL_MISMATCH':(tradeFlow?.reason??'NO_CURRENT_TAKER_FLOW')
    };
  }
  const lead=Number.isFinite(clockLeadMs)&&clockLeadMs>0?Math.min(5000,clockLeadMs):0;
  const refNow=packedAt-lead;
  const lastTradeAt=finite(tradeFlow.lastTradeAt);
  const hasLastTrade=tradeFlow.lastTradeAt!==undefined||tradeFlow.flowValid!==undefined;
  const lastTradeAgeMs=lastTradeAt!==null&&lastTradeAt<=packedAt+2000
    ? Math.max(0,(lastTradeAt<=refNow?refNow:packedAt)-lastTradeAt)
    : null;
  const normWin=(k,ms)=>{
    const w=tradeFlow.windows?.[k];
    if(!w)return null;
    const rawBuyPct=finite(w.rawBuyPct??w.buyPct);
    const trades=finite(w.trades);
    const cov=finite(w.coverageMs);
    const hasCoverage=w.coverageMs!==undefined||tradeFlow.flowValid!==undefined;
    if(!hasLastTrade&&!hasCoverage){
      const ok=Boolean(quoteOk&&trades>0&&rawBuyPct!==null);
      return {...w,valid:ok,interpretation:ok?'VALID':'UNKNOWN',rawBuyPct,buyPct:ok?rawBuyPct:null};
    }
    const ageOk=hasLastTrade?(lastTradeAgeMs!==null&&lastTradeAgeMs<=3000):true;
    const covOk=hasCoverage?(cov!==null&&cov>=ms*0.8&&cov<=ms):(trades!==null&&trades>=5);
    const valid=Boolean(quoteOk&&trades!==null&&trades>=5&&rawBuyPct!==null&&rawBuyPct>=0&&rawBuyPct<=100&&ageOk&&covOk);
    const reason=valid?null:(!quoteOk?'QUOTE_STALE':!(trades>=5)?'INSUFFICIENT_TRADES_LT_5':(hasCoverage&&!ageOk&&!covOk?'STALE_LAST_TRADE_AND_PARTIAL_COVERAGE':(!ageOk?'STALE_LAST_TRADE':'INSUFFICIENT_COVERAGE')));
    return {
      ...w,
      valid,
      countsAsConfirmation:valid,
      interpretation:valid?'VALID':'UNKNOWN',
      reason,
      coverageMs:cov,
      lastTradeAt,
      lastTradeAgeMs,
      rawBuyPct,
      buyPct:valid?rawBuyPct:null,
      rawBuyRatio:rawBuyPct!==null?r4(rawBuyPct/100):null,
      buyRatio:valid?(finite(w.rawBuyRatio??w.buyRatio)??r4(rawBuyPct/100)):null
    };
  };
  const windows={'30s':normWin('30s',30000),'120s':normWin('120s',120000)};
  const flowValid=Boolean(windows['30s']?.valid||windows['120s']?.valid);
  const d30=finite(windows['30s']?.deltaQuote)??(finite(windows['30s']?.buyPct)!==null?windows['30s'].buyPct-50:null);
  const d120=finite(windows['120s']?.deltaQuote)??(finite(windows['120s']?.buyPct)!==null?windows['120s'].buyPct-50:null);
  const conflictingWindows=windows['30s']?.valid&&windows['120s']?.valid
    ? (typeof tradeFlow.conflictingWindows==='boolean'?tradeFlow.conflictingWindows:(d30!==null&&d120!==null?d30*d120<0:null))
    : null;
  return {
    ...tradeFlow,
    available:flowValid,
    rawAvailable:true,
    flowValid,
    interpretation:flowValid?'VALID_FLOW':'UNKNOWN',
    symbol:sym,
    fetchedAt,
    fetchAgeMs,
    lastTradeAt,
    lastTradeAgeMs,
    ageMs:lastTradeAgeMs??fetchAgeMs,
    quoteVerified:Boolean(quoteOk),
    conflictingWindows,
    ...(flowValid?{}:{reason:tradeFlow.reason||windows['30s']?.reason||windows['120s']?.reason||'STALE_OR_PARTIAL_TRADE_WINDOW'}),
    windows
  };
}
function managementMicroContext(m,now,expectedSym=null,quoteVerified=null){
  const identityOk=!m?.symbol||!expectedSym||m.symbol===expectedSym;
  const available=m?.available===true&&identityOk,asOf=Number.isFinite(m?.asOf)?m.asOf:null;
  const bookAt=finite(m?.bookAsOf??m?.depthAsOf??asOf);
  const quoteOk=quoteVerified!==null?Boolean(quoteVerified):(bookAt===null?available:(now>=bookAt&&now-bookAt<=5000));
  const cvdAsOf=finite(m?.cvdAsOf);
  const cvdAgeMs=cvdAsOf!==null&&now>=cvdAsOf?now-cvdAsOf:(finite(m?.cvdAgeMs));
  return {available,symbol:m?.symbol??expectedSym??null,source:m?.source??null,asOf,ageMs:asOf!==null&&now>=asOf?now-asOf:null,
    reason:available?null:(!identityOk?'SYMBOL_MISMATCH':(m?.reason||m?.note||'MICRO_OBSERVATION_UNAVAILABLE')),
    state:m?.state??null,trapReason:m?.trapReason??null,
    preEntry:m?.preEntry??null,possibleLiquidityPulls:m?.possibleLiquidityPulls??null,replenishment:m?.replenishment??null,
    wallPressure:m?.wallPressure??null,micropriceBps:m?.micropriceBps??null,liqCascade:m?.liqCascade??null,
    semantics:m?.semantics??'PUBLIC_MARKET_OBSERVATIONS_NOT_PARTICIPANT_IDENTITY',
    flow:{cvd:{quote:m?.cvdQuote120s??null,trades:m?.cvdTrades120s??null,asOf:cvdAsOf,
      ageMs:cvdAgeMs,coverageMs:m?.cvdCoverageMs??null,complete:m?.cvdComplete??null},
      window30s:normalizeMicroWindow(m?.flow30s,30000,now,cvdAsOf,identityOk,quoteOk),
      window120s:normalizeMicroWindow(m?.flow120s,120000,now,cvdAsOf,identityOk,quoteOk)},
    l2:{available:!!m?.localL2&&identityOk,summary:identityOk?(m?.localL2??null):null,depthUsd:identityOk?(m?.l2DepthUsd??null):null,
      depthAsOf:m?.depthAsOf??null,spreadBps:m?.spreadBps??null,imbalance:m?.depth20Imbalance??null,
      absorption:m?.absorption??null,bidWalls:m?.bidWalls??null,askWalls:m?.askWalls??null}};
}
const JEV_EDGE_VERSION = 2;
const DEFAULT_CFG = {
  enabled: true,
  zirveBekcisi: true, zararBekcisi: true, // R2544.358
  makerGiris: true, gelecekCanli: true, kovalamaFreni: true, roiAvci: true, ilk20Kural: true, erkenKismi: true, // R2544.311 / R2544.313 / R2544.315 / R2544.321 / R2544.327
  atesleme: true, // R2544.325 ATEŞLEME AJANLARI (kullanıcı 16.12: 'hemen kodla deploy et')
  test: false,
  live: false,
  longEnabled: true,
  shortEnabled: true,
  jevEnabled: true,
  commanderScan: false,
  top3IgnitionEnabled: false,
  committeeEnabled: true,
  marginQuote: 15,
  leverage: 10,
  maxPositions: 2,
  entryMode: 'SMART_LIMIT', // SMART_LIMIT (8bps kayma korumalı limit) veya MARKET
  maxSpreadBps: 8,
  minQuoteVolume: 15e6,
  minStopPct: 0.0055,
  maxStopPct: 0.026,
  minRR: 2.0,
  minLiqRoomR: 1.5,
  evMinR: 0.05,
  jevConfMin: 0.04,
  jevEdgeVersion: JEV_EDGE_VERSION,
  maxDriftBps: 25,
  scanEverySec: 30,
  manageEverySec: 10,
  cooldownMin: 15,
  // R2544.305 ACİL HAKEM HİBRİT (kullanıcı seçimi 14.12 "Seçenek B: Acil Hakem Hibrit"):
  // Rutin 6-30sn JEV pozisyon takibi kapatılır ($0 lokal ajanlar + iz-süren stop + tehlikede Free Kurul); JEV yalnız Free Kurul + Kartal Göz çıkış/tehlike alarmında son hakem olarak çağrılır.
  jevManageMode: 'REFEREE', // 'REFEREE' | 'AGENTS_ONLY' | 'CONTINUOUS'
  jevManageMaxCalls: 2,
  jevManageCooldownSec: 180,
  jevManage305: true,
  // R2544.292 (kullanıcı onayı 09.12, Sistem Kitabı): geri çekilme girişi KAPALI → JEV onayından sonra emir hemen gider.
  // Neden: kullanıcı kuralı 3 "gecikme yok"; R273 0,25R CANLI 23 işlem −21,94 $ (−0,21R, genel −0,12R). >0 yazılırsa R273 yolu yine çalışır.
  geriCekilmeR: 0,
  geriCekilmeBeklemeSn: 300,
  geriCekilme292: true, // R2544.292 göç işareti: bu işaret olmayan (R292 öncesi) ayar dosyasındaki geriCekilmeR bir kez 0'a çekilir
  // R2544.284 (kullanıcı 09.12: tek çatı SPARTACUS): tek CANLI zarar sınırı; CANLI anahtarı açıldığı andan itibaren sayılır
  liveLossLimitUsd: 30, liveAt: null, lossHitAt: null, lossHitUsd: null,
  // R2544.351 TOP-3 HİLAL SALDIRI TİMİ: kod varsayılanı false (eski testler korunur), R350->R351 ilk açılış göçünde canlıda otomatik true olur
  hilalSaldiri: false,
  kirilimTers: false, // R2544.369: "para girdi, fiyat gitmedi → ters yönde gir" ayağı; canlı sınavda ekside, işlem açmaz, kâğıtta izlenir
  yalnizKirilim: false, kirilim369: false, // R2544.369 (kullanıcı 23.12: "bunun üzerine git, diğerleri eksi ise"): yalnız Kırılım kontrolü işlem açar; ilk açılışta bir kez true yazılır
  zirveOdak: false, zirve366: false, // R2544.366 ZİRVE ODAĞI: kod varsayılanı false (eski testler korunur), R2544.366 ilk açılış göçünde Hilal açıksa bir kez true yazılır
  kirilimKontrolu: true, // R2544.369 KIRILIM KONTROLÜ: 1 saatlik tepe/dip delinince 15 sn tartılır; para fiyatı itiyorsa yönde, itemiyorsa ters. Stop %0,6, 5 dakika
  geriDonus: false, // R2544.369: 23.12 12:00-13:30 canlı sınavını geçmedi, KAPALI gelir. R2544.368 EN ÇOK GİDENİN DÖNÜŞÜ: işaretten beri en çok giden coinin tersine girer; stop %1,8, 15 dakika
  yazgi: true, // R2544.367 YAZGI: 24 saatlik listenin önümüzdeki 90 dakikası bellidir; olay gelmeden mevzi alınır
  superpozisyon: true, // R2544.365 SÜPERPOZİSYON: iki yönde bekleyen emir; yönü fiyat seçer
  hayaletBirligi: true, // R2544.364 HAYALET BİRLİĞİ: fiyat gelmeden dizilen hayaletler; çarpıp dönen fiyat karar turunu anında uyandırır
  sizmaBirligi: true, // R2544.362 SIZMA BİRLİĞİ: ilk 3'e tırmanan coin listeye girmeden görevli takıma bağlanır
  orduKomutan: true, // R2544.361 ORDU KOMUTANI (hücum yetkisi; kapalıyken yalnız ölçer)
  hilal351: false
};
const TRAIL = { beAtR: 0.78, beFeeBuf: 0.0022, beSlFrac: 0.12, autoPartialAtR: 1.20, trailStartR: 1.50, trailGapR: 0.50, tightAtR: 2.20, tightGapR: 0.35, jevTightGapR: 0.50, jevTightMinR: 0.55, jevTightMinPct: 0.0035, minStepR: 0.15, curRoomPct: 0.0006, moveCoolMs: 3000, partialFrac: 0.40 };
const TOP3_TRAIL = { beAtR: 0.66, beFeeBuf: 0.0022, beSlFrac: 0.12, autoPartialAtR: 1.35, partialFrac: 0.35, yariKorumaBestR: 0.55, yariKorumaTightBestR: 0.60, yariKorumaCurR: 0.25, yariKorumaLvlFrac: -0.30, yariKorumaTightLvlFrac: -0.14, trailStartR: 1.60, midAtR: 3.00, climaxAtR: 6.00 };
const JEV_POSITION_REVIEW = { routineMs: 30_000, urgentMs: 15_000, eventCooldownMs: 6_000, givebackMfeR: 0.95, givebackR: 0.25, fastGivebackMfeR: 0.45, stopProximityR: -0.35, adversePulse: 0.40, flowDropDelta: 0.08, trapScoreThreshold: 0.60 };
function reviewEvent(l,signal,snap) {
  return {reason:signal.reason,r:(l.curPct||0)/l.slPct,tradeAt:snap?.cvdAsOf??null,
    bookAt:snap?.bookAsOf??null,barAt:signal.barAt??null};
}
function evaluateFastManageTrigger(l,ctx={}) {
  const sig=rawManageTrigger(l,ctx),last=l?.lastReviewEvent;
  if(!sig.urgent||!last||last.reason!==sig.reason)return sig;
  const t=reviewEvent(l,sig,ctx.snap);
  const worse=t.r<=last.r-0.1;
  const changedBar=t.barAt!==null&&t.barAt!==last.barAt;
  if(worse||changedBar)return sig;
  if(sig.elapsedMs>=JEV_POSITION_REVIEW.routineMs)return {...sig,reason:'ROUTINE',urgent:false};
  return {...sig,due:false,urgent:false,reason:'EVENT_UNCHANGED'};
}
function rawManageTrigger(l, { now = Date.now(), adversePulse = 0, snap = null, micro = null, kartal = null, executionContext = null } = {}) {
  if (!l || l.status !== 'OPEN') return { due: false, reason: 'NOT_OPEN', urgent: false, elapsedMs: null };
  const elapsed = now - Math.max(l.lastJev?.at || 0, l.lastJevAttemptAt || 0);
  const routine=elapsed>=JEV_POSITION_REVIEW.routineMs;
  if (elapsed < JEV_POSITION_REVIEW.eventCooldownMs || !(l.slPct > 0)) return { due: false, reason: 'COOLDOWN', urgent: false, elapsedMs: elapsed };
  const curR = (l.curPct || 0) / l.slPct, bestR = (l.bestPct || 0) / l.slPct;
  const s = String(l.side || '').toUpperCase();
  const isLong = s === 'LONG', isShort = s === 'SHORT';
  // 1) Stop proximity or fast profit giveback (does not wait 30-40s)
  if (curR <= JEV_POSITION_REVIEW.stopProximityR) {
    return { due: true, reason: 'EVENT_STOP_PROXIMITY', urgent: true, elapsedMs: elapsed };
  }
  if (bestR >= JEV_POSITION_REVIEW.fastGivebackMfeR && bestR - curR >= JEV_POSITION_REVIEW.givebackR) {
    return { due: true, reason: 'EVENT_FAST_GIVEBACK', urgent: true, elapsedMs: elapsed };
  }
  // 2) Sudden flow reversal against position side
  const readRatio=(k,ms)=>{
    const w=snap?.orderFlow?.windows?.[k];
    if(!(w?.trades>0&&w.coverageMs>=ms*.8&&w.coverageMs<=ms&&Number.isFinite(snap.cvdAsOf)&&
          now>=snap.cvdAsOf&&now-snap.cvdAsOf<=5000))return null;
    return Number.isFinite(w.buyRatio)&&w.buyRatio>=0&&w.buyRatio<=1?w.buyRatio:null;
  };
  const b30=readRatio('30s',30000),b120=readRatio('120s',120000);
  const kgTrans = kartal?.sequence?.transition || null;
  const flowRev = (isLong && ((b30 !== null && b120 !== null && b30 <= 0.40 && b120 - b30 >= JEV_POSITION_REVIEW.flowDropDelta) || kgTrans === 'BUY_RESISTED_THEN_SELL_PROGRESS')) ||
    (isShort && ((b30 !== null && b120 !== null && b30 >= 0.60 && b30 - b120 >= JEV_POSITION_REVIEW.flowDropDelta) || kgTrans === 'SELL_RESISTED_THEN_BUY_PROGRESS'));
  if(bestR>=0.20 && bestR<(l.top3Arena?0.55:0.50) && bestR-curR>=0.25 && flowRev)
    return {due:true,reason:'EVENT_UNPROTECTED_REVERSAL',urgent:true,elapsedMs:elapsed};
  if (flowRev) return { due: true, reason: 'EVENT_FLOW_REVERSAL', urgent: true, elapsedMs: elapsed };
  // 3) Support wall pull / MM trap / liquidation cascade
  const supportSide = isLong ? 'BID' : isShort ? 'ASK' : null;
  const snapPull = snap?.localL2?.available && snap.localL2.sequenceHealthy && Number.isFinite(snap.localL2.ageMs) && snap.localL2.ageMs>=0 && snap.localL2.ageMs<=5000 ? snap.localL2?.liquidityPull?.side : null;
  const kgPull = kartal?.displayedLiquidity?.valid ? kartal.displayedLiquidity.pulls : null;
  const microPulls = Array.isArray(micro?.possibleLiquidityPulls) ? micro.possibleLiquidityPulls : [];
  const wallPulled = !!supportSide && (String(snapPull || '').toUpperCase() === supportSide || String(kgPull || '').toUpperCase() === supportSide || microPulls.some(p => String(p?.side || '').toUpperCase() === supportSide));
  const trapScore = finite(executionContext?.mmTrapRisk?.score) ?? finite(micro?.preEntry?.trapRiskIndex);
  if (wallPulled || (trapScore !== null && trapScore >= JEV_POSITION_REVIEW.trapScoreThreshold)) {
    return { due: true, reason: 'EVENT_WALL_PULL_OR_TRAP', urgent: true, elapsedMs: elapsed };
  }
  // 4) Short-TF closed structure break / sweep reject against side
  const adverseBars=['1m','3m','5m'].filter(tf=>{
    const bar=kartal?.structure?.[tf];
    return bar?.valid && bar.observations?.some(st=>
      isLong && ['BREAK_DOWN','HIGH_SWEEP_REJECT'].includes(st) ||
      isShort && ['BREAK_UP','LOW_SWEEP_RECLAIM'].includes(st));
  });
  if(adverseBars.length)return {due:true,reason:'EVENT_STRUCTURE_BREAK',urgent:true,elapsedMs:elapsed,
    barAt:adverseBars.map(tf=>tf+'@'+kartal.structure[tf].lastClosedAt).join('|')};
  // 4b) Second-level L1-OFI toxic reversal or profit-zone Kyle's Lambda absorption exhaustion
  const runnerSig = kartal?.runnerExitEvidence?.[s]?.state || null;
  if (runnerSig === 'TOXIC_REVERSAL_ALERT' && !isUnconfirmedFlatOfiFlicker({ curR, bestR, side: s, b30, b120, kartal, executionContext })) {
    return { due: true, reason: 'EVENT_SECOND_OFI_REVERSAL', urgent: true, elapsedMs: elapsed };
  }
  if (curR >= 0.35 && runnerSig === 'ABSORPTION_EXHAUSTION') {
    return { due: true, reason: 'EVENT_PROFIT_ABSORPTION_EXHAUSTION', urgent: true, elapsedMs: elapsed };
  }
  // 5) Legacy 15s urgent thresholds
  if (elapsed < JEV_POSITION_REVIEW.urgentMs) return { due: false, reason: 'WAIT_URGENT', urgent: false, elapsedMs: elapsed };
  if (bestR >= JEV_POSITION_REVIEW.givebackMfeR && bestR - curR >= JEV_POSITION_REVIEW.givebackR) {
    return { due: true, reason: 'GIVEBACK', urgent: true, elapsedMs: elapsed };
  }
  if ((curR >= 0.75 || curR <= -0.45) && adversePulse >= JEV_POSITION_REVIEW.adversePulse) {
    return { due: true, reason: 'ADVERSE_PULSE', urgent: true, elapsedMs: elapsed };
  }
  if(routine)return {due:true,reason:'ROUTINE',urgent:false,elapsedMs:elapsed};
  return { due: false, reason: 'WAIT_ROUTINE', urgent: false, elapsedMs: elapsed };
}
function jevPositionReviewDue(l, now, adversePulse = 0, eventCtx = null) {
  return evaluateFastManageTrigger(l, { now, adversePulse, ...(eventCtx || {}) }).due;
}
function isUnconfirmedFlatOfiFlicker({ curR, bestR, side, b30 = null, b120 = null, kartal = null, executionContext = null } = {}) {
  const s = String(side || '').toUpperCase();
  const isL = s === 'LONG', isS = s === 'SHORT';
  if ((!isL && !isS) || !(curR > -0.15 && bestR < 0.25)) return false;
  if (executionContext?.flowContradiction?.active === true) return false;
  const adverseShortBar = ['1m', '3m'].some(tf => {
    const bar = kartal?.structure?.[tf];
    return bar?.valid && (bar.observations || []).some(st =>
      (isL && (st === 'BREAK_DOWN' || st === 'HIGH_SWEEP_REJECT'))
      || (isS && (st === 'BREAK_UP' || st === 'LOW_SWEEP_RECLAIM')));
  });
  if (adverseShortBar) return false;
  const wantProg = isL ? 'BUY_PRICE_PROGRESS' : 'SELL_PRICE_PROGRESS';
  const w30 = kartal?.windows?.['30s'], w120 = kartal?.windows?.['120s'];
  const r30 = numOrNull(b30 ?? executionContext?.flowContradiction?.buyRatio30s ?? (w30?.valid ? w30?.buyRatio : null));
  const r120 = numOrNull(b120 ?? executionContext?.flowContradiction?.buyRatio120s ?? (w120?.valid ? w120?.buyRatio : null));
  const flowStillFavorable = (w30?.valid === true && w30.state === wantProg)
    || (w120?.valid === true && w120.state === wantProg)
    || (r30 !== null && (isL ? r30 >= 0.56 : r30 <= 0.44))
    || (r120 !== null && (isL ? r120 >= 0.54 : r120 <= 0.46));
  return flowStillFavorable;
}
function evaluateHybridRefereeDanger(lot, posRow = {}, revTrig = null) {
  const slPct = finite(lot?.slPct) || 0.01;
  const curR = (finite(lot?.curPct) || 0) / slPct;
  const bestR = (finite(lot?.bestPct) || 0) / slPct;
  const side = String(lot?.side || posRow?.side || '').toUpperCase();
  const ec = posRow?.executionContext || {};
  const kg = posRow?.kartalGoz || {};
  const tg = posRow?.thesisGuard || {};
  const pg = posRow?.profitGuard || {};
  const mhf30 = posRow?.multiHorizonFlow?.live30s;
  const kg30Adverse = Boolean(mhf30?.reliable === true && mhf30.buyRatio !== null && (side === 'LONG' ? mhf30.buyRatio <= 0.38 : side === 'SHORT' ? mhf30.buyRatio >= 0.62 : false));
  const flowBad = ec.flowContradiction?.active === true || posRow?.multiHorizonFlow?.divergence?.live30sAdverse === true || kg30Adverse;
  const trapHigh = ec.mmTrapRisk?.level === 'HIGH' || (numOrNull(ec.mmTrapRisk?.score) ?? 0) >= 0.65;
  const structBreak = revTrig?.reason === 'EVENT_STRUCTURE_BREAK' || tg.thesisBroken === true;
  const execEmerg = tg.executionEmergency === true || lot?.stopAlgoId == null;
  const runnerState = kg.runnerExitEvidence?.[side]?.state || null;
  const unconfirmedFlicker = runnerState === 'TOXIC_REVERSAL_ALERT' && isUnconfirmedFlatOfiFlicker({ curR, bestR, side, kartal: kg, executionContext: ec });
  const runnerAlert = (!unconfirmedFlicker && runnerState === 'TOXIC_REVERSAL_ALERT') || (curR >= 0.35 && runnerState === 'ABSORPTION_EXHAUSTION');
  const giveback = (bestR >= 0.45 && (bestR - curR) >= 0.25) || (bestR >= ERKEN_IPTAL.favR && (bestR - curR) >= 0.25 && flowBad);
  const deepDrawdown = curR <= JEV_POSITION_REVIEW.stopProximityR;
  const adverseMomentum = (finite(pg.adversePulse) ?? 0) >= JEV_POSITION_REVIEW.adversePulse;
  const stressExtreme = posRow?.stopExecutionStress?.stressLevel === 'EXTREME';
  const markLagBps = numOrNull(posRow?.markLagBps ?? lot?.stopTriggerAudit350?.latestMarkLagBps);
  const stopSlipStress = Boolean(stressExtreme || (markLagBps !== null && Math.abs(markLagBps) >= 40 && deepDrawdown));
  const signals = [];
  if (flowBad) signals.push('FLOW_CONTRADICTION');
  if (trapHigh) signals.push('MM_TRAP_HIGH');
  if (structBreak) signals.push('STRUCTURE_OR_THESIS_BREAK');
  if (runnerAlert) signals.push('RUNNER_' + runnerState);
  if (giveback) signals.push('PROFIT_GIVEBACK');
  if (deepDrawdown) signals.push('STOP_PROXIMITY');
  if (adverseMomentum) signals.push('ADVERSE_PULSE');
  if (stopSlipStress) signals.push('STOP_SLIPPAGE_OR_MARK_LAG_STRESS');
  if (execEmerg) signals.push('EXECUTION_EMERGENCY');
  const dangerCount = signals.length;
  const shakeoutOnly = pg.regime === 'FAKE_SHAKEOUT' && !execEmerg && !tg.thesisBroken && curR >= 0.25 && !structBreak && dangerCount <= 1;
  const askFreeCommittee = !shakeoutOnly && (
    execEmerg
    || tg.thesisBroken === true
    || dangerCount >= 2
    || (deepDrawdown && (flowBad || structBreak || revTrig?.reason === 'EVENT_STOP_PROXIMITY'))
  );
  const severeLocalDanger = Boolean(
    execEmerg
    || tg.thesisBroken === true
    || dangerCount >= 3
    || (deepDrawdown && flowBad && (trapHigh || structBreak))
  );
  return { active: askFreeCommittee, askFreeCommittee, severeLocalDanger, shakeoutOnly, execEmerg, dangerCount, curR, bestR, signals };
}
const SETUP_TYPES = ['BREAK_RETEST_15M', 'SWEEP_RECLAIM', 'FIBO_OB_SFP_CONFLUENCE'];
const STUB_RE = STUB_KNOWLEDGE_RE;

const finite = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
// R2544.272 ERKEN İPTAL (kullanıcı 08.12 onayı: "önerin bu ise ve güveniyorsan kur"): işlem +0,2R kâr görmeden −0,5R zarara inerse
// borsadaki −1R stopu beklemeden kapanır. Ölçüm: gerçek 209 CANLI işlem (02–07.12), 1 dk mum yolu: net +95 $ (iki yarı +29 / +66 $),
// komşu eşikler −0,4R +103 $, −0,6R +64 $. Kesilen her işlemin "kesilmeseydi" sonucu 4 saate kadar izlenir (erken-iptal-karne.json).
// R2544.321 İLK 20 SN (kullanıcı 16.12: "kaybedenler artıya geçmedi ise kaybedenleri erken kapatırız"): girişten sonraki ilk 20 sn'deki
// gerçek işlem fiyatları (aggTrades) giriş fiyatının hiç lehine geçmediyse lot kapanır. Ölçüm: 403 CANLI işlem, +55,52 $, t 2,15, iki yarı artı
// (docs/raporlar/2026-12-16-TOP6-MODEL-VE-ILK20SN.md). Veri yok / eksik / hata → hiçbir şey yapılmaz. TOP6-MODEL ve ROI AVCI lotu ölçümde yoktu: muaf.
const ILK20 = { surum: 'R2544.321', pencereMs: 20000, gecikmeMs: 1500, enGecMs: 60000, sayfa: 5, limit: 1000, tickMs: 1000 };
function ilk20Karar(trades, { side, entry, from, to, minPct = 0 } = {}) {
  const e = finite(entry), sg = side === 'LONG' ? 1 : side === 'SHORT' ? -1 : 0, a = finite(from), b = finite(to);
  const esik = finite(minPct) > 0 ? finite(minPct) : 0; // R2544.327: "lehte" = en az esik (0 → eski davranış: tek tik)
  if (!(e > 0) || !sg || a === null || b === null || !Array.isArray(trades)) return { durum: 'VERI_YOK', maxPct: null, n: 0 };
  let maxPct = -Infinity, n = 0, sonPx = null, sonAt = null;
  for (const t of trades) {
    const at = finite(t?.T), px = finite(t?.p);
    if (at === null || !(px > 0) || at <= a || at > b) continue; // ölçümdeki gibi: girişten SONRAKİ işlemler, 20. sn dahil
    n++; const m = sg * (px / e - 1); if (m > maxPct) maxPct = m;
    if (sonAt === null || at >= sonAt) { sonAt = at; sonPx = px; }
  }
  if (!n) return { durum: 'VERI_YOK', maxPct: null, n: 0 };
  return { durum: maxPct > esik ? 'ARTI_GORDU' : 'ARTI_YOK', maxPct: Math.round(maxPct * 1e6) / 1e6, n, sonPx, sonAt, ...(esik > 0 ? { esikPct: Math.round(esik * 1e6) / 1e6 } : {}) };
}
// ── R2544.327 KÂR KORUMA PAKETİ (kullanıcı 17.12: "önerilerini yap; benim belirlediğim marj asla değişmez") ──
// Kanıt: 16–17.12 CANLI 33 işlem net −9,81 $ (spartacus-2026-12-16/17.jsonl). ERKEN_IPTAL 5 işlem −20,58 $ (MFE ≈0,05R: tek lehte tik İLK20'yi
// devre dışı bıraktı) • 0,5–0,8R görüp ≈0R kapanan 6 işlem • borsa stop kayması 4 işlemde planın üstüne ≈12 $ • Goxel ≥2 karşı 15 işlem −22,67 $.
// A İLK20 lehte eşiği: 20 sn'de en az +0,05R (stop mesafesinin %5'i) görülmediyse kesilir.
// B ERKEN KISMİ KÂR: zirve ≥ 0,60R ve anlık ≥ 0,40R iken lotun %50'si alınır, kalan başabaş stopla koşar (mevcut kısmi kâr yolu).
// C LİKİDİTE KALDIRACI: MARJ DEĞİŞMEZ. Yalnız Top-3 kaldıracı (10x tabanın üstü) defter derinliği (notional ≤ derinlik/6) ve makasın
//   2 katı ek kayma payıyla sınırlanır. 10x tabanı, Binance sınırı ve tasfiye kuralı aynı.
// D GOXEL + UZAMA karnesi: geçmiş doğrulanmış CANLI sonuç JEV'e kanıt olarak gider (veto değil, son karar JEV).
// E İLK20 yalnız hızlı geometride: 15M_ZONE_STRUCTURE ve 5M_SWING_3BAR yapısal stopları muaf (yapısal işleme 20 sn az).
// YENİ STRATEJİ — HAREKET YORGUNLUĞU (uzama z-skoru): son 10 adet 1 dk mumun net hareketi / (ATR14·√10). Yöne göre z ≥ 2,5 "GEÇ KOVALAMA"
//   (CAP SHORT 17.12: 10 dk −%8 sonrası dipte tetik, sonra +%7,6 döndü), z ≤ −2,0 "KARŞI UZAMA" (dönüş adayı), |z| < 1 "TAZE".
//   JEV'e her iki yön için kanıt + lota/derse etiket (byUzama karnesi). Eşik/yasak yok.
const R327 = { surum: 'R2544.327', ilk20LehteR: 0.05, ilk20Muaf: new Set(['15M_ZONE_STRUCTURE', '5M_SWING_3BAR']),
  erkenKismiAtR: 0.60, erkenKismiCurR: 0.40, erkenKismiFrac: 0.50, derinlikKat: 6, makasPayKat: 2, uzamaN: 10, uzamaAtrN: 14, uzamaGec: 2.5, uzamaKarsi: -2.0, uzamaTaze: 1.0, uzamaMaxYasMs: 180000 };
function ilk20EsikPct(slPct) { const s = finite(slPct); return s > 0 ? s * R327.ilk20LehteR : 0; }
function ilk20Muaf(l) { return R327.ilk20Muaf.has(l?.stopBasis); }
function erkenKismiGerekli(l) {
  if(l?.entryBasisVerified===false)return false;
  if (!l || l.partialDone || l.roiAvci || l.top6Model || l.status !== 'OPEN' || !(finite(l.slPct) > 0)) return false;
  const bestR = (finite(l.bestPct) || 0) / l.slPct, curR = (finite(l.curPct) || 0) / l.slPct;
  return bestR >= R327.erkenKismiAtR && curR >= R327.erkenKismiCurR;
}
// Marj (kullanıcının rakamı) girdi değil: yalnız kaldıraç tavanı döner. null → sınır yok (veri yok).
function likiditeKaldiraci({ l2DepthUsd = null, marginUsd = null, bid = null, ask = null, stopPct = null } = {}) {
  const dep = finite(l2DepthUsd), m = finite(marginUsd), b = finite(bid), a = finite(ask), sp = finite(stopPct);
  const depthCap = dep > 0 && m > 0 ? Math.floor(dep / (R327.derinlikKat * m)) : null;
  const spreadPct = b > 0 && a >= b ? (a - b) / ((a + b) / 2) : null;
  const spreadCap = spreadPct !== null && sp > 0 ? top3GirisKaldiraci(sp, KAYMA_PAYI.pay + R327.makasPayKat * spreadPct) : null;
  const caps = [depthCap, spreadCap].filter(v => Number.isFinite(v) && v > 0);
  if (!caps.length) return null;
  return { surum: R327.surum, lev: Math.max(TOP3_LEV_FLOOR, Math.min(...caps)), depthCap, spreadCap,
    depthUsd: dep > 0 ? Math.round(dep) : null, spreadBps: spreadPct !== null ? Math.round(spreadPct * 1e6) / 100 : null };
}
function hareketYorgunlugu(candles, side) {
  const c = Array.isArray(candles) ? candles.filter(k => [k?.high, k?.low, k?.close].every(v => Number.isFinite(+v) && +v > 0)) : [];
  const N = R327.uzamaN, A = R327.uzamaAtrN;
  if (c.length < Math.max(N, A) + 1) return { durum: 'VERI_YOK', z: null, n: c.length };
  const tail = c.slice(-(A + 1)); let tr = 0;
  for (let i = 1; i < tail.length; i++) { const h = +tail[i].high, l = +tail[i].low, pc = +tail[i - 1].close; tr += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }
  const atr = tr / A, last = +c.at(-1).close, base = +c.at(-1 - N).close;
  if (!(atr > 0)) return { durum: 'VERI_YOK', z: null, n: c.length };
  const z = (last - base) / (atr * Math.sqrt(N)), sz = side === 'SHORT' ? -z : z;
  const win = c.slice(-N), hi = Math.max(...win.map(k => +k.high)), lo = Math.min(...win.map(k => +k.low));
  const geriPct = hi > lo ? (side === 'SHORT' ? (last - lo) / (hi - lo) : (hi - last) / (hi - lo)) : null; // yön lehine itişin ne kadarı geri verildi
  const durum = sz >= R327.uzamaGec ? 'GEC_KOVALAMA' : sz <= R327.uzamaKarsi ? 'KARSI_UZAMA' : Math.abs(sz) < R327.uzamaTaze ? 'TAZE' : 'NORMAL';
  return { surum: R327.surum, durum, z: Math.round(sz * 100) / 100, hamZ: Math.round(z * 100) / 100, atr1mPct: Math.round(atr / last * 1e6) / 1e4,
    hareket10dkPct: Math.round((last / base - 1) * 1e4) / 100, geriVerilenPct: geriPct === null ? null : Math.round(geriPct * 100),
    semantics: 'side-relative 10x1m extension z = move/(ATR14*sqrt10); GEC_KOVALAMA=late chase risk, KARSI_UZAMA=counter-extended; evidence only, no veto' };
}
// ── R2544.328 ZEHİRLİ AKIŞ & EMİLİM (VPIN + ROLL SPREAD + KYLE EMİLİM) AJANI ──
// Dış bilimsel kaynaklar: Easley, López de Prado & O'Hara (2012, Review of Financial Studies, doi:10.1093/rfs/hhs053 — VPIN Flow Toxicity);
// Roll (1984, Journal of Finance — seri kovaryans etkin makas tahmincisi 2·√max(0, −cov(Δp_t, Δp_{t-1})));
// Easley, O'Hara, Yang & Zhang (2024/2025 SSRN 4814346 / 5337672 — kripto vadeli piyasalarında VPIN ve Roll en yüksek öngörü gücü).
// Marj ASLA değişmez; süzgeç/veto YOKTUR. Canlı 1 dk BVC (Bulk Volume Classification) + taze 30s/120s taker akışından:
//   1) VPIN ∈ [0,1]: son W hacim dengesizliği |V_buy − V_sell| / V_tot; ≥0,42 bilgili/zehirli akış.
//   2) Roll bps: ardışık fiyat farklarının negatif seri kovaryansından gizli likidite çekilmesi (2·√max(0, −cov) / P · 10⁴).
//   3) Kyle emilimi: baskın taker akışı var ama fiyat o yöne gitmiyor/ters gidiyor → pasif balina duvarı emiyor (EMILIM_TERS),
//      akış ve fiyat aynı yönde zehirli ilerliyorsa → ZEHIRLI_TREND. LİDER +1R olasılığı (p ∈ [0,36..0,64]) + JEV kanıtı + byVpin karnesi.
const R328_VPIN = Object.freeze({ surum: 'R2544.328', pencere: 20, minMum: 12, toksikVpin: 0.42, gucluAkisPay: 0.16, minAkis120Usd: 4000, emilimMaxBps: 3, trendMinBps: 6, rollYuksekBps: 18, maxYasMs: 180000, geriAlmaN: 20 });
function normCdf(x) {
  const z = finite(x); if (z === null) return 0.5;
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}
function zehirliAkisAjani({ candles1m = null, takerFlow = null, side = null } = {}) {
  const c = Array.isArray(candles1m) ? candles1m.filter(k => [k?.open, k?.high, k?.low, k?.close].every(v => Number.isFinite(+v) && +v > 0)) : [];
  const W = R328_VPIN.pencere;
  if (c.length < R328_VPIN.minMum + 1) return { surum: R328_VPIN.surum, durum: 'VERI_YOK', vpin: null, rollBps: null, p1R: null };
  const tail = c.slice(-(W + 1));
  const dp = [], vols = [];
  for (let i = 1; i < tail.length; i++) {
    dp.push(+tail[i].close - +tail[i - 1].close);
    const qv = finite(tail[i].quoteVolume) ?? (finite(tail[i].volume) > 0 ? +tail[i].volume * +tail[i].close : 0);
    vols.push(qv > 0 ? qv : 1);
  }
  const meanDp = dp.reduce((a, v) => a + v, 0) / dp.length;
  const varDp = dp.reduce((a, v) => a + (v - meanDp) ** 2, 0) / Math.max(1, dp.length - 1);
  const sdDp = Math.sqrt(varDp);
  // Bulk Volume Classification (Easley et al. 2012): V_B = V · Φ(ΔP / σ_ΔP)
  let imbSum = 0, volSum = 0;
  for (let i = 0; i < dp.length; i++) {
    const tb = finite(tail[i + 1]?.takerBuyQuote) ?? (finite(tail[i + 1]?.takerBuyBase) > 0 ? +tail[i + 1].takerBuyBase * +tail[i + 1].close : null);
    const v = vols[i];
    const vb = (tb !== null && tb >= 0 && tb <= v * 1.001) ? Math.min(v, tb) : (sdDp > 0 ? v * normCdf(dp[i] / sdDp) : 0.5 * v);
    const vs = Math.max(0, v - vb);
    imbSum += Math.abs(vb - vs); volSum += v;
  }
  const bvcVpin = volSum > 0 ? imbSum / volSum : 0;
  // Roll (1984) etkin makas tahmincisi: cov(Δp_t, Δp_{t-1}) < 0 ise 2·√(−cov) / P
  let cov = 0, cn = 0;
  for (let i = 1; i < dp.length; i++) { cov += (dp[i] - meanDp) * (dp[i - 1] - meanDp); cn++; }
  cov = cn > 0 ? cov / cn : 0;
  const lastPx = +tail.at(-1).close;
  const rollBps = lastPx > 0 && cov < 0 ? Math.round((2 * Math.sqrt(-cov) / lastPx) * 1e6) / 100 : 0;
  // Canlı 30s & 120s taker akışı varsa anlık dengesizlik ve Kyle fiyat-etkisi uyumu ile birleştir
  const w30 = takerFlow?.available ? takerFlow?.windows?.['30s'] : null;
  const w120 = takerFlow?.available ? takerFlow?.windows?.['120s'] : null;
  const q120 = ((finite(w120?.buyQuote) ?? 0) + (finite(w120?.sellQuote) ?? 0));
  const bp120 = finite(w120?.buyPct), bp30 = finite(w30?.buyPct);
  const liveImb120 = (bp120 !== null && q120 >= R328_VPIN.minAkis120Usd) ? (bp120 - 50) / 50 : null; // [-1..+1], + = alış baskın
  const liveImb30 = (bp30 !== null && (finite(w30?.trades) ?? 0) >= 10) ? (bp30 - 50) / 50 : null;
  const vpin = Math.round((liveImb120 !== null ? 0.55 * bvcVpin + 0.45 * Math.abs(liveImb120) : bvcVpin) * 1000) / 1000;
  const akisImb = liveImb120 !== null ? (liveImb30 !== null ? 0.6 * liveImb120 + 0.4 * liveImb30 : liveImb120)
    : (sdDp > 0 ? clamp((+tail.at(-1).close - +tail.at(-4).close) / (sdDp * 2), -1, 1) * bvcVpin : 0);
  const mv120Bps = finite(w120?.priceMoveBps) ?? (tail.length >= 3 && +tail.at(-3).close > 0 ? (+tail.at(-1).close / +tail.at(-3).close - 1) * 1e4 : 0);
  const akisYon = Math.abs(akisImb) >= R328_VPIN.gucluAkisPay ? (akisImb > 0 ? 1 : -1) : 0; // +1 BUY baskın, -1 SELL baskın
  const ayniYonMoveBps = akisYon !== 0 ? akisYon * mv120Bps : 0;
  // Emilim vs Zehirli Trend vs Likidite Çekilmesi ayrımı
  let rejim = 'TEMIZ_AKIS', sinyalYon = null;
  if (rollBps >= R328_VPIN.rollYuksekBps && vpin >= R328_VPIN.toksikVpin && liveImb120 === null) {
    rejim = 'LIKIDITE_CEKILMESI'; // MM likidite çekti (yüksek Roll sıçraması + yüksek VPIN), çift yönlü kayma riski
  } else if (akisYon !== 0 && ayniYonMoveBps <= R328_VPIN.emilimMaxBps && (vpin >= 0.30 || Math.abs(akisImb) >= 0.22)) {
    rejim = 'EMILIM_TERS'; // Güçlü taker saldırısı fiyatı itekleyemedi → pasif duvar emiyor, ters yön avantajlı
    sinyalYon = akisYon > 0 ? 'SHORT' : 'LONG';
  } else if (vpin >= R328_VPIN.toksikVpin && akisYon !== 0 && ayniYonMoveBps >= R328_VPIN.trendMinBps) {
    rejim = 'ZEHIRLI_TREND'; // Bilgili akış fiyatı aynı yönde sürüklüyor
    sinyalYon = akisYon > 0 ? 'LONG' : 'SHORT';
  } else if (rollBps >= R328_VPIN.rollYuksekBps && vpin >= R328_VPIN.toksikVpin) {
    rejim = 'LIKIDITE_CEKILMESI';
  }
  const sg = side === 'LONG' ? 'LONG' : side === 'SHORT' ? 'SHORT' : null;
  let durum = rejim, p1R = 0.50;
  if (sg) {
    if (rejim === 'EMILIM_TERS') {
      durum = sinyalYon === sg ? 'EMILIM_LEHTE' : 'EMILIM_KARSI';
      const guc = Math.min(0.12, 0.05 + 0.12 * Math.abs(akisImb));
      p1R = sinyalYon === sg ? 0.50 + guc : 0.50 - guc;
    } else if (rejim === 'ZEHIRLI_TREND') {
      durum = sinyalYon === sg ? 'ZEHIRLI_LEHTE' : 'ZEHIRLI_KARSI';
      const guc = Math.min(0.13, 0.04 + 0.15 * Math.max(0, vpin - 0.30));
      p1R = sinyalYon === sg ? 0.50 + guc : 0.50 - guc;
    } else if (rejim === 'LIKIDITE_CEKILMESI') {
      durum = 'LIKIDITE_CEKILMESI';
      p1R = 0.46; // yüksek gizli makas komisyon/stop bariyerini zorlaştırır
    } else {
      durum = 'TEMIZ_AKIS';
      p1R = 0.50;
    }
  }
  p1R = Math.round(clamp(p1R, 0.36, 0.64) * 10000) / 10000;
  return {
    surum: R328_VPIN.surum, durum, rejim, sinyalYon, vpin, bvcVpin: Math.round(bvcVpin * 1000) / 1000,
    rollBps, akisImb: Math.round(akisImb * 1000) / 1000, mv120Bps: Math.round(mv120Bps * 10) / 10, p1R,
    semantics: 'Easley-LopezDePrado-OHara (2012) VPIN + Roll (1984) effective spread + Kyle flow absorption; evidence & LIDER p1R only, margin untouched, no veto'
  };
}
const ERKEN_IPTAL = { cutR: 0.50, favR: 0.20, minCutPct: 0.0056, maxCutR: 0.72, maxQuoteAgeMs: 5000, karneMs: 4 * 3600e3, karneCheckMs: 300e3, karneTickMs: 60e3, karneKeep: 500 };
// ── R2544.308 CERRAHİ PAKET (kullanıcı 14.12: "sen kur"; denetim docs/raporlar/2026-12-14-R308-CLAUDE-DENETIM.md) ──
// G KÂR MERDİVENİ: zirve ≥ 0,80R olunca stop, zirve kârının en az %60'ına çekilir; yalnız sıkılaştırır, bekleme eklemez.
// Ölçüm (400 CANLI işlem, üst sınır, fiyat yolu görülmüyor): +53 $ / 12 gün (iki yarı +38 / +16 $). Her merdiven çıkışı eski kuralın
// stopuyla 4 saat izlenir (cikis-golge-karne.json); 30 çözülmüş çıkışta net eksi ise merdiven kendiliğinden kapanır.
// R2544.311 ALG-1 MAKER GİRİŞ (kullanıcı 15.12: "simülasyonda yap, direkt canlıya monte et"). 2 günlük ileri simülasyon: 16 coin canlı defter/akış
// kalibrasyonu, 6 senaryo × 3 av-dönüş olasılığı × 30 tekrar; bu ayar 18 hücrenin hepsinde zararsız, 17'sinde kazançlı (+0,06…+0,64 $/sinyal).
// Giriş önce yalnız-bekleyen (GTX) emirle denenir: makas ≥ 2 tick ise en iyi fiyatın bir tick içi, değilse en iyi fiyat. En çok bekleMs beklenir,
// kısmi dolumda beklenmez; iptal sonrası son durum SORGULANIR (iptal cevabına güvenilmez). Kalan miktar mevcut taker yolundan girer (her sinyal girer).
// Durum netleşmezse taker gönderilmez (çift pozisyon yok); kayıt kurtarma döngüsüne kalır, dolan kısım stoplu lot olur.
// R2544.313 KOVALAMA FRENİ (kullanıcı 15.12 "evet hazırla direk canlıya monte et"): 414 CANLI işlemde fiyat sinyal ile dolum arasında bizden
// kaçtıysa (kayma > 0) n216 isabet %36, ort −0,17R, −172 $; kaçmadıysa n198 isabet %49, −0,01R (iki yarıda, LONG/SHORT ve 12.07 hariç aynı).
// Kural: komutan girişinde taker kalanı P0'ın (openLot defterindeki taker fiyatı: LONG ask / SHORT bid) kötü tarafına dolmaz (IOC tavanı = P0).
// Hiç dolmazsa sinyal komutanı bekletmeden fren listesine yazılır; fiyat P0'a dönerse aynı onayla girilir (en çok bekleMs ya da sinyal mumu sonu).
// R2544.314 KARA KUTU: Binance saniyelik işlem bandını (aggTrades) zamanla aramada yalnız son 2 gün verir (-4166), emir defteri geçmişini hiç vermez.
// 15.12 gerçekçi simülasyonunda dakikalık mumun iyimser sınırı saniyelik gerçekten 45 $ saptı (aynı 28 işlem). Bu yüzden her kapanan SPARTACUS işleminin
// ve frenden kaçan her sinyalin giriş (−60 sn → +300 sn) ve çıkış (−30 sn → +10 sn) bandı imzasız, herkese açık uçtan okunur, gzip dosyaya yazılır.
// Emir yolu DEĞİŞMEZ: komutan meşgulken ya da bekleyen emir varken okumaz; 429/418'de 10 dk dinlenir; tikte en çok 6 sayfa (ağırlık 120).
const KARA_KUTU = { surum: 'R2544.314', tickMs: 30e3, girisOnceMs: 60e3, girisSonraMs: 300e3, cikisOnceMs: 30e3, cikisSonraMs: 10e3, sayfaTik: 6, sayfaPencere: 12, gecikmeMs: 20e3, sonMs: 44 * 3600e3, bekleyenKeep: 300, hataSiniri: 5, dinlenMs: 600e3, sonKeep: 20 };
// R2544.317 TAM MARJ (sabit kural 1: marj küçülmez). Giriş (maker + IOC tavanı) planlanan miktarın tamamını doldurmadıysa eksik kısım hemen MARKET ile
// tamamlanır. Tek sınır kovalama: fiyat P0'dan stop mesafesinin %25'inden fazla kaçtıysa beklenir, 5 dk içinde geri gelirse tamamlanır. Stop yeni toplam
// miktarla yeniden konur; konamazsa eklenen miktar hemen geri kapatılır (stopsuz miktar kalmaz). Yalnız ilk stop yerindeyken çalışır (kâr koruma,
// kısmi kâr ya da ROI kademesi başladıysa lot büyütülmez). 15.12 LUMIA: plan 12.033,6 adet, dolan 4.272,9 (%35,5) → +0,36 $ yerine ≈ +1,0 $.
const TAM_MARJ = { surum: 'R2544.317', kovalamaR: 0.25, pencereMs: 300e3, enCokDeneme: 3, tekrarMs: 3000 };
// R2544.318 TETİK GÖLGESİ (yalnız kayıt; işlem açmaz, JEV'e gitmez, hiçbir kapıyı değiştirmez). 15.12 CANLI 248 dk: 1.342 arena tetiği → 406 JEV
// incelemesi → 7 giriş; en büyük düşüş SPARTACUS_TRIGGER_CHANGED (813 kez; 650'si TETIK_YOK). Bu adaylar JEV'e hiç sorulmadan düşer.
// Her biri (aynı coin + yön 15 dk'da bir kez) düştüğü anın taker fiyatıyla, AYNI arena plan kurucusunun stop/hedefiyle kaydedilir; 1 dk mumla 4 sa izlenir.
// Sonuç PLAN sonucudur (canlı çıkış değil): 1R = stop mesafesi kadar lehte, plan = arena hedefi. Aynı mumda stop ve hedef → BELIRSIZ (lehte sayılmaz).
// Mum sorguları arena turunu BEKLETMEZ (arka planda, tikte en çok 4 sorgu). Karşılaştırma: kalkan karnesindeki GIRILDI (girilen onaylar) 1R isabeti.
const TETIK_GOLGE = { surum: 'R2544.318', ufukMs: 4 * 3600e3, ilkBakisMs: 6 * 60e3, bakisMs: 300e3, tikMs: 60e3, tikBasina: 4, ayniAdayMs: 15 * 60e3, keep: 400, veriYokMs: 6 * 3600e3 };
const FREN = { surum: 'R2544.313', bekleMs: 300e3, payMs: 5000, enCokTekrar: 3, sonKeep: 40, karneMs: 4 * 3600e3, karneCheckMs: 300e3, karneKeep: 200, tekrarMs: 3000 };
const MAKER_GIRIS = { bekleMs: 3000, yoklamaMs: 300, surum: 'R2544.312', payMs: 1500, enAzMs: 600, iptalSinirMs: 4000 }; // R2544.312: bekleme 15 dk sinyal mumunu geçmez (payMs iptal+sorgu+taker için), iptal döngüsü süre sınırlı
const KAR_MERDIVENI = { esikR: 0.80, k: 0.60, karneMs: 4 * 3600e3, karneCheckMs: 300e3, karneTickMs: 60e3, karneKeep: 500, geriAlmaN: 30, upR: 0.50 };
// F BÖLÜNMÜŞ ÇIK: JEV HOLD_* seçti ama ÇIK etiketlerinin olasılık toplamı TUT toplamından büyük ve lot ≤ −0,20R ise ÇIK uygulanır.
const CIK_COGUNLUK = { maxR: -0.20 };
// H HIZ: kurul oyu JEV'i en çok 300 ms bekletir; komutan meşgulken gelen en taze tetik 15 sn içinde incelenir.
// R333: local to one commander. A more recent review replaces only its own symbol.
function commanderQueue(ttl,limit=32){
  const rows=new Map();
  const peek=()=>rows.values().next().value??null;
  return {get size(){return rows.size},peek,clear:()=>rows.clear(),
    expire(now){let n=0;for(const [k,m] of rows)if(now<m.at||now-m.at>ttl){rows.delete(k);n++}return n},
    has:sym=>rows.has(sym),
    take(){const m=peek();if(m)rows.delete(m.args.sym);return m},
    put(args,at,now){
      if(!args.sym||!Number.isFinite(at)||at>now||now-at>ttl)return 'expired';
      const old=rows.get(args.sym);
      if(old&&old.at>at)return 'older';
      if(old?.args.arenaSignal?.triggered&&!args.arenaSignal?.triggered&&
          isVerifiedFreshArenaTrigger(args.sym,old.args.arenaSignal,now))return 'covered';
      if(!old&&rows.size>=limit)return 'full';
      rows.set(args.sym,{at,args:{...args,_postaAt:at}});
      return old?'merged':'added';
    }};
}
// Input already passed the identical multi-sensor pulse filter. Preserve the
// top three and also inspect both qualified VOLATIL rows. No synthetic trade.
function configuredSignalMismatch(a,b){
  return a.side!==b.side||a.agent!==b.agent||a.trigger!==b.trigger;
}
function fairRadar(pool,turn){
  const ranked=pool.slice(0,3),vol=pool.filter(x=>x.u.tier==='VOLATIL').slice(0,2);
  if(!vol.length)return ranked;
  const first=vol[Math.floor(turn/2)%vol.length];
  return [...new Set([...(turn%2?[first]:[]),...ranked,...vol])];
}
async function nextArenaTick(sym,prev,read,sleep=ms=>new Promise(r=>setTimeout(r,ms)),requireTrade=false){
  for(let n=0;n<2;n++){
    await sleep(55);
    const x=read(sym);
    if(!x||x.symbol!==sym)return null;
    const keys=['cvdAsOf','bookAsOf'];
    if(keys.some(k=>Number.isFinite(prev?.[k])&&(!Number.isFinite(x[k])||x[k]<prev[k])))return null;
    if(requireTrade&&(!Number.isFinite(x.cvdAsOf)||!Number.isFinite(prev?.cvdAsOf)||x.cvdAsOf<=prev.cvdAsOf))continue;
    if(keys.some(k=>Number.isFinite(x[k])&&x[k]>(prev?.[k]??0))&&
       (tetikAkisYasi(prev).neden!=='ISLEM_BAYAT'||x.cvdAsOf>prev.cvdAsOf))return x;
  }
  return null;
}
function evaluateCombinedTop3Signal(args) {
  // R2544.355: taze çember hükmü (darbenin dönüşü / ricat / kıskaç) önce okunur; 30 sn'lik ortalamalar dönüşte geç kalır
  if (args?.cfg?.hilalSaldiri) { const c = hilalLib.cemberTetik(args); if (c.triggered) return c; const g = hilalLib.hayaletTetik(args); if (g.triggered) return g; }
  const base = evaluateTop3ArenaSignal(args);
  if (base.triggered || !args?.cfg?.hilalSaldiri) return base;
  const h = hilalLib.quickRadarTrigger(args);
  return h.triggered ? h : base;
}
// R2544.353 HİLAL HIZLI HAT. Bekleme kuralları: "bekle" ya da açılmayan onay coini 45-90 sn değil 8 sn kilitler (eski süre JEV kotası içindi).
const HILAL_HIZ = { tekrarMs: 8000, karliSogumaMs: 20000, akisMs: 800, tasfiyeMs: 250, zirveEnAzUsd: 500, zirveEnAzIslem: 2,
  kisaYasMs: 9000, kisaSinirMs: 11000, kareIsitMs: 8000, kareKapanisMs: 350 }; // R2544.359 SICAK MUM (karar 15 sn'den eski 1/3 dk örneğini kabul etmez)
const kareOku = (hilal, kisaYasMs = HILAL_HIZ.kisaYasMs) => hilal ? { eksik: true, kisaYasMs } : { fresh: true }; // R2544.359
const sureli = async (p, ms) => { const v = await settleWithin(p, ms); return v === KURUL_BEKLENIYOR ? null : v; };
// Zirve yalnız defter örneklerinden okununca kısa tepe kaçıyordu (22.12 BMT: gerçek +0,41R, kayıt +0,37R, kilit eşiği +0,38R).
// LONG'da alıcının fiyatından (sign -1), SHORT'ta satıcının fiyatından (sign +1) yapılan gerçek işlemler zirveyi yükseltir; tek uç baskı sayılmaz.
function islemdenZirvePct(l, trades) {
  if (!l || !(l.entryPrice > 0) || !Array.isArray(trades) || !Number.isFinite(l.openedAt)) return null;
  const L = l.side === 'LONG', uygun = trades.filter(t => t && Number.isFinite(t.at) && t.at > l.openedAt && t.price > 0 && t.quote > 0 && t.sign === (L ? -1 : 1))
    .sort((a, b) => L ? b.price - a.price : a.price - b.price);
  let usd = 0;
  for (let i = 0; i < uygun.length; i++) { usd += uygun[i].quote; if (i + 1 >= HILAL_HIZ.zirveEnAzIslem && usd >= HILAL_HIZ.zirveEnAzUsd) { const px = uygun[i].price; return { px, pct: L ? (px - l.entryPrice) / l.entryPrice : (l.entryPrice - px) / l.entryPrice }; } }
  return null;
}
async function confirmRadar(input,read,clock,telemetry){
  const {sym}=input;
  const previous=read(sym);
  const evaluate=snap=>evaluateCombinedTop3Signal({...input,snap,now:clock()});
  if(!previous||(previous.symbol&&previous.symbol!==sym))return {triggered:false};
  const signal=evaluate(previous);
  if(signal.triggered)return signal;
  telemetry.radarTetikBekledi=(telemetry.radarTetikBekledi||0)+1;
  const next=await nextArenaTick(sym,previous,read);
  if(!next||!tetikAkisYasi(next).ok)return signal;
  const renewed=evaluate(next);
  if(renewed.triggered)telemetry.radarYeniTetik=(telemetry.radarYeniTetik||0)+1;
  return renewed;
}
function committeeSnapshot(r,allowed,tableSize,pending=false){
  const votes=(r?.votes||[]).filter(x=>x?.ok&&allowed.includes(x.vote?.vote)).slice(0,7)
    .map(x=>({m:String(x.member||x.id||'?').replace(/^ROUTER:|^FREE:|^OR:/,'').replace(/:free$/,'').split('/').pop().slice(0,28),
      vote:x.vote.vote,why:String(x.vote.why||'').slice(0,120)}));
  if(!votes.length)return null;
  const counts=Object.fromEntries(allowed.map(k=>[k,votes.filter(v=>v.vote===k).length]));
  const order=Object.entries(counts).sort((a,b)=>b[1]-a[1]);
  return {voters:votes.length,tableSize,asked:r.asked??tableSize,pending,counts,
    majority:order[0][1]>(order[1]?.[1]??0)?order[0][0]:'SPLIT',votes,authority:'EVIDENCE_ONLY'};
}
const KURUL_BEKLEME_MS = 300, KOMUTAN_POSTA_MS = 15000;
// A SAAT: tetik yeniden doğrulamasında akış yaşı hizalı saatle (snap.ageMs) ölçülür; kitap 3 sn'den eski olamaz.
const TETIK_AKIS = { maxAgeMs: 12000, maxBookAgeMs: 3000, maxTradeAgeMs: 5000 };
const KURUL_BEKLENIYOR = Symbol('KURUL_BEKLENIYOR');
const isNum = v => typeof v === 'number' && Number.isFinite(v);
// A: yerel saat ile Binance olay saati karşılaştırılmaz. snap.ageMs akışın kendi hizalı saatiyle hesaplanır (gelecek damga = null).
function tetikAkisYasi(snap) {
  if (!snap || snap.available === false) return { ok: false, neden: 'AKIS_YOK', ageMs: null, bookAgeMs: null, tradeAgeMs: null };
  const ageMs = isNum(snap.ageMs) ? snap.ageMs : null;
  let tradeAgeMs = isNum(snap.cvdAgeMs) ? snap.cvdAgeMs : null;
  if (ageMs === null || ageMs < 0) return { ok: false, neden: 'YAS_BILINMIYOR', ageMs, bookAgeMs: null, tradeAgeMs };
  if (ageMs > TETIK_AKIS.maxAgeMs) return { ok: false, neden: 'BAYAT', ageMs, bookAgeMs: null, tradeAgeMs };
  const alignedNow = isNum(snap.asOf) && snap.asOf > 0 ? snap.asOf + ageMs : null;
  // Some adapters only carry the exchange timestamp. Never use the wall clock
  // for this fallback, and never let conflicting ages make a stale trade fresh.
  if(alignedNow!==null&&isNum(snap.cvdAsOf)&&snap.cvdAsOf>0){
    const derived=alignedNow-snap.cvdAsOf;
    if(derived<0||tradeAgeMs<0)return {ok:false,neden:'SAAT_ANOMALI',ageMs,tradeAgeMs,bookAgeMs:null};
    tradeAgeMs=Math.max(derived,tradeAgeMs??0);
  }
  const bookAgeMs = alignedNow !== null && isNum(snap.bookAsOf) && snap.bookAsOf > 0 ? alignedNow - snap.bookAsOf : null;
  if (bookAgeMs === null) return { ok: false, neden: 'KITAP_YAS_BILINMIYOR', ageMs, bookAgeMs, tradeAgeMs };
  if (bookAgeMs < 0) return { ok: false, neden: 'SAAT_ANOMALI', ageMs, bookAgeMs, tradeAgeMs };
  if (bookAgeMs > TETIK_AKIS.maxBookAgeMs) return { ok: false, neden: 'KITAP_BAYAT', ageMs, bookAgeMs, tradeAgeMs };
  // Arena tetikleri işlem akışı pencerelerinden okunur; son işlem 5 sn'den eskiyse akış tetiği taze sayılmaz.
  if (tradeAgeMs === null || tradeAgeMs < 0) return { ok:false, neden:'ISLEM_YAS_BILINMIYOR', ageMs, bookAgeMs, tradeAgeMs };
  if (tradeAgeMs > TETIK_AKIS.maxTradeAgeMs) return { ok: false, neden: 'ISLEM_BAYAT', ageMs, bookAgeMs, tradeAgeMs };
  return { ok: true, neden: null, ageMs, bookAgeMs, tradeAgeMs };
}
// A: neden kodu; tetik yeniden doğrulaması düşerse hangi parçanın düştüğü sayılır.
function tetikDegisimNedeni({ yas, original, next, extra = false, arenaSignal = null, duplicate = false }) {
  if (yas && !yas.ok) return yas.neden;
  if (!next || !next.triggered) return 'TETIK_YOK';
  if (next.side !== original?.side) return 'YON_DEGISTI';
  if (next.agent !== original?.agent || next.trigger !== original?.trigger) return 'AJAN_DEGISTI';
  if (!arenaSignal) return 'TETIK_YOK';
  if (extra && !(arenaSignal.score >= 76)) return 'SKOR';
  if (duplicate) return 'MUKERRER';
  return 'DEGISTI';
}
// C: JEV'e sunulabilir plan var mı (jev-decision.js sovereignSpartacusCommander ile aynı geçerlilik).
function gecerliPlanVar(plans) {
  return (Array.isArray(plans) ? plans : []).some(p => (p?.side === 'LONG' || p?.side === 'SHORT')
    && isNum(p.px) && isNum(p.stopPx) && p.px > 0 && p.stopPx > 0 && (p.side === 'LONG' ? 1 : -1) * (p.px - p.stopPx) > 0);
}
// E: 5m ve 15m işlemin tersine, 1h lehte değil → giriş yok (istisnasız). Ölçüm: 400 CANLI işlemde n22, −0,40R, −45,70 $.
// Geri alma: kesilen işlemlerin son 30'unda plan 1R'ye stoptan önce %50 ve üstü ulaştıysa kapı kendiliğinden kapanır (kesilenler başabaşa yakın demektir).
const TERS_TREND = { geriAlmaN: 30, isabetEsikPct: 50, tepeBar: 20 };
// Kesilen işlemin son 20 kapanmış 5 dk mumun tepesine (SHORT) / dibine (LONG) uzaklığı, % — kapı yön dönene kadar ne kadar kaçırıyor?
function tepeUzaklikPct(side, frames, px, now = Date.now(), bars = TERS_TREND.tepeBar) {
  if (!isNum(px) || !(px > 0) || (side !== 'LONG' && side !== 'SHORT')) return null;
  const k = (normCandles(frames?.['5m']) || []).filter(c => c && isNum(c.closeTime) && c.closeTime < now && isNum(c.high) && isNum(c.low) && c.high > 0 && c.low > 0).slice(-bars);
  if (!k.length) return null;
  if (side === 'SHORT') { const hi = Math.max(...k.map(c => c.high)); return hi > 0 ? Math.round((hi - px) / hi * 10000) / 100 : null; }
  const lo = Math.min(...k.map(c => c.low)); return lo > 0 ? Math.round((px - lo) / lo * 10000) / 100 : null;
}
function tersTrendKapisi(side, trends) {
  const t = trends && typeof trends === 'object' ? trends : {};
  if (side === 'LONG') return t['5m'] === 'DOWN' && t['15m'] === 'DOWN' && t['1h'] !== 'UP';
  if (side === 'SHORT') return t['5m'] === 'UP' && t['15m'] === 'UP' && t['1h'] !== 'DOWN';
  return false;
}
// F: HOLD_* etiketi seçildiği halde ÇIK olasılıkları toplamı TUT toplamından büyük ve lot zararda (≤ −0,20R).
function cikisCogunlugu(act, lot) {
  const choice = String(act?.decision?.choice || '');
  if (act?.action !== 'HOLD' || !/^HOLD_/.test(choice)) return null;
  const p = act?.decision?.probabilities;
  if (!p || typeof p !== 'object') return null;
  const pr = k => (isNum(p[k]) && p[k] >= 0 ? p[k] : 0);
  const exitSum = pr('EXIT_STRUCTURE') + pr('EXIT_EXECUTION') + pr('EXIT_FLOW');
  const holdSum = pr('HOLD_THESIS') + pr('HOLD_UNCERTAIN');
  if (!(exitSum > holdSum)) return null;
  if (!lot || !isNum(lot.curPct) || !isNum(lot.slPct) || !(lot.slPct > 0)) return null;
  const curR = lot.curPct / lot.slPct;
  if (!(curR <= CIK_COGUNLUK.maxR)) return null;
  const labelArgmax = Object.entries(p).filter(([, v]) => isNum(v)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { exitSum: Number(exitSum.toFixed(4)), holdSum: Number(holdSum.toFixed(4)), labelArgmax, curR: Number(curR.toFixed(2)) };
}
// G: taban = k × zirve kârı; yalnız mevcut seviyeden yüksekse bağlar.
function karMerdiveniTabani(bestR, bestPct, lvlPct, cfg = KAR_MERDIVENI) {
  if (!isNum(bestR) || !isNum(bestPct) || !isNum(lvlPct) || !(cfg.k > 0) || bestR < cfg.esikR) return { binding: false, lvlPct };
  const floorPct = cfg.k * bestPct;
  return floorPct > lvlPct ? { binding: true, lvlPct: floorPct, oldLvlPct: lvlPct } : { binding: false, lvlPct };
}
// H: sözü verilen süreden fazla beklemeden sonucu al; gelmezse KURUL_BEKLENIYOR işareti döner (söz iptal edilmez, sonra okunabilir).
// Budget is optional and cancellable. Only latency, never a prior opinion, can cross reviews.
function firstVoteGrace({now,elapsed,last,budget,urgent}){
  if(urgent||elapsed<0||60000-now%60000<=budget+250)return 0;
  if(elapsed<budget)return budget-elapsed;
  if(!last||now<last.at||now-last.at>600000||last.ms>3000||last.ms>elapsed+budget)return 0;
  return Math.min(budget,Math.max(0,last.ms+50-elapsed));
}
function settleWithin(promise, ms) {
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(KURUL_BEKLENIYOR); } }, Math.max(0, ms));
    if (timer && typeof timer.unref === 'function') timer.unref();
    Promise.resolve(promise).then(
      v => { if (!done) { done = true; clearTimeout(timer); resolve(v); } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(null); } }
    );
  });
}
function erkenIptalGerekli(l, now = Date.now()) {
  if (!l || l.status !== 'OPEN' || !(finite(l.slPct) > 0) || l.partialDone === true || l.roiAvci) return false; // R2544.315: ROI AVCI lotunda erken iptal yok (merdiven yönetir)
  if (!(finite(l.priceAt) > 0) || now < l.priceAt || now - l.priceAt > ERKEN_IPTAL.maxQuoteAgeMs) return false;
  const bestR = (finite(l.bestPct) || 0) / l.slPct, curR = (finite(l.curPct) ?? 0) / l.slPct;
  const effCutR = Math.min(ERKEN_IPTAL.maxCutR, Math.max(ERKEN_IPTAL.cutR, ERKEN_IPTAL.minCutPct / l.slPct));
  return bestR < ERKEN_IPTAL.favR && curR <= -effCutR;
}
// R2544.273 GERİ ÇEKİLME GİRİŞİ (kullanıcı 08.12 onayı: "önerini kur … 4 saat TEST … her varyasyonu dene"): JEV onayından sonra hemen
// girilmez; giriş fiyatından 0,2R daha iyi fiyata (LONG aşağı, SHORT yukarı) gelinirse girilir, 5 dk'da gelmezse sinyal atlanır.
// Stop ve hedef MUTLAK fiyatlarında kalır (risk küçülür, hedef uzar). Ölçüm (210 gerçek işlem, giriş dakikası hariç 1 dk yol):
// hemen −109,7 $ → 0,15R −48,6 / 0,20R +9,8 / 0,25R +18,8 / 0,30R −18,9 $ (5 dk); her üçte birde iyileşme. Örneklem içi → her sinyalde
// bütün varyantlar gölgede yarışır (geri-cekilme-karne.json), canlıyı yalnız ayar (cfg.geriCekilmeR / geriCekilmeBeklemeSn) yürütür; 0 = hemen giriş. R2544.292'den beri varsayılan 0 (KAPALI).
const GERI_CEKILME = { kR: 0.20, waitMs: 300e3, karneMs: 4 * 3600e3, karneCheckMs: 300e3, karneKeep: 400,
  varyantlar: [[0, 0], [0.10, 300e3], [0.15, 300e3], [0.20, 300e3], [0.25, 300e3], [0.30, 300e3], [0.20, 900e3], [0.30, 900e3]] };
const GECICI_ENGEL = new Set(['SPARTACUS_SPREAD_TOO_WIDE', 'SPARTACUS_THIN_BOOK', 'SPARTACUS_FRESH_BOOK_MISSING', 'SPARTACUS_PRICE_DRIFT_STALE', 'SPARTACUS_LIMIT_UNFILLED']);
// R2544.313: fren tetiğinde geçici engel → bekleme süresi içinde yeniden denenir (komutan/kurtarma meşgul, lot yeri dolu, defter/makas geçici).
// IOC yine dolmadıysa (LIMIT_UNFILLED) karar frenKaydet'indir (aynı P0 ile tekrar ya da tekrar sınırında düşer); burada yeniden yazılmaz.
const FREN_GECICI = new Set([...[...GECICI_ENGEL].filter(r => r !== 'SPARTACUS_LIMIT_UNFILLED'), 'SPARTACUS_COMMANDER_RECOVERY_REQUIRED', 'SPARTACUS_MAX_POSITIONS', 'SPARTACUS_TOP3_SLOT_RESERVED', 'SPARTACUS_SYMBOL_BUSY', 'SPARTACUS_COMMANDER_PERSIST_FAILED']);
const gcKey = (kR, waitMs) => kR === 0 ? 'HEMEN' : `${kR.toFixed(2)}R/${Math.round(waitMs / 60000)}dk`;
function geriCekilmeFiyati(side, base, stopAbs, kR) {
  const b = finite(base), st = finite(stopAbs); if (!(b > 0 && st > 0)) return null;
  const R0 = Math.abs(b - st); return side === 'LONG' ? b - kR * R0 : b + kR * R0;
}
// Bir sinyalin bütün varyantlarını 1 dk mumlarla değerlendirir. Sinyal dakikası (sinyalden önceki fiyatları da içerir) atlanır.
// Dolum: fiyat limitin ÖTESİNE geçmeli (değmek yetmez). Dolum mumunda stop da varsa STOP sayılır (temkinli). 'HEMEN' = sinyal fiyatından giriş.
function geriCekilmeVaryantlari(it, klines, now = Date.now()) {
  const L = it.side === 'LONG', st = finite(it.stopAbs), tg = finite(it.targetAbs), base = finite(it.base), notional = finite(it.notional) || 0;
  const from = Math.floor(it.at / 60000) * 60000 + 60000, rows = (Array.isArray(klines) ? klines : []).filter(k => finite(k?.[0]) >= from);
  const lastAt = rows.length ? finite(rows[rows.length - 1][0]) : null, fee = notional * 0.001, out = {};
  for (const [kR, waitMs] of GERI_CEKILME.varyantlar) {
    const key = gcKey(kR, waitMs), lp = kR === 0 ? base : geriCekilmeFiyati(it.side, base, st, kR);
    if (!(lp > 0 && st > 0 && tg > 0 && base > 0)) { out[key] = { durum: 'VERI_YOK' }; continue; }
    let fi = kR === 0 ? 0 : -1;
    if (kR !== 0) for (let i = 0; i < rows.length; i++) { const ot = finite(rows[i][0]); if (ot - from >= waitMs) break; if (L ? finite(rows[i][3]) < lp : finite(rows[i][2]) > lp) { fi = i; break; } }
    if (fi < 0) {
      const waitSeen = lastAt !== null && lastAt + 60000 - from >= waitMs;
      out[key] = waitSeen || now - it.at >= waitMs + 120e3 ? { durum: 'DOLMADI', netUsd: 0 } : { durum: 'BEKLIYOR' }; continue;
    }
    const q = notional / lp, g = px => (L ? px - lp : lp - px) * q;
    let res = null;
    for (let i = fi; i < rows.length; i++) {
      const hi = finite(rows[i][2]), lo = finite(rows[i][3]); if (hi === null || lo === null) continue;
      const hs = L ? lo <= st : hi >= st, ht = L ? hi >= tg : lo <= tg;
      if (hs) { res = { sonuc: 'STOP', px: st }; break; }
      if (ht && i > fi) { res = { sonuc: 'HEDEF', px: tg }; break; }
      if (ht && kR === 0) { res = { sonuc: 'HEDEF', px: tg }; break; }
    }
    if (!res && now - it.at >= GERI_CEKILME.karneMs && rows.length) res = { sonuc: 'ACIK', px: finite(rows[rows.length - 1][4]) };
    out[key] = res ? { durum: 'DOLDU', sonuc: res.sonuc, dolumPx: Math.round(lp * 1e8) / 1e8, netUsd: Math.round((g(res.px) - fee) * 1e4) / 1e4 } : { durum: 'DOLDU_SURUYOR', dolumPx: Math.round(lp * 1e8) / 1e8 };
  }
  return out;
}
// R2544.313: frenin kaçırdığı sinyal "kovalasaydık" (kovalanacak fiyattan hemen giriş) plan stop / hedefinden hangisine önce değerdi?
// Aynı 1 dk mumda ikisi birden: HEDEF sayılır (frenin lehine yazmamak için). Ücret: işlem tutarının %0,1'i (iki taker). Canlı çıkış değil.
function frenPlanSonuc(it, klines, now = Date.now()) {
  const L = it.side === 'LONG', st = finite(it.stopAbs), tg = finite(it.targetAbs), base = finite(it.base), notional = finite(it.notional) || 0;
  if (!(st > 0 && tg > 0 && base > 0 && notional > 0)) return { durum: 'VERI_YOK' };
  const from = Math.floor(it.at / 60000) * 60000 + 60000, rows = (Array.isArray(klines) ? klines : []).filter(k => finite(k?.[0]) >= from);
  const q = notional / base, fee = notional * 0.001, net = px => Math.round(((L ? px - base : base - px) * q - fee) * 1e4) / 1e4;
  for (const k of rows) {
    const hi = finite(k[2]), lo = finite(k[3]); if (hi === null || lo === null) continue;
    if (L ? hi >= tg : lo <= tg) return { durum: 'DOLDU', sonuc: 'HEDEF', netUsd: net(tg) };
    if (L ? lo <= st : hi >= st) return { durum: 'DOLDU', sonuc: 'STOP', netUsd: net(st) };
  }
  if (now - it.at >= FREN.karneMs && rows.length) { const c = finite(rows[rows.length - 1][4]); if (c > 0) return { durum: 'DOLDU', sonuc: 'ACIK', netUsd: net(c) }; }
  return { durum: 'SURUYOR' };
}
// R2544.318: tetik gölgesi satırının plan sonucu (1 dk mum, temkinli). Stop vurulan mumda lehte hareket sayılmaz; aynı mumda stop + hedef → BELIRSIZ.
function tetikGolgeSonuc(row, klines, now = Date.now()) {
  const L = row?.side === 'LONG', b = isNum(row?.base) ? row.base : null, st = isNum(row?.stop) ? row.stop : null;
  const t1 = isNum(row?.tp1R) ? row.tp1R : null, tg = isNum(row?.target) ? row.target : null;
  if (!(b > 0 && st > 0 && t1 > 0) || !isNum(row?.at)) return { durum: 'VERI_YOK' };
  const R = Math.abs(b - st); if (!(R > 0)) return { durum: 'VERI_YOK' };
  const from = Math.floor(row.at / 60000) * 60000 + 60000, bitis = row.at + TETIK_GOLGE.ufukMs;
  let mfe = 0, mae = 0, ilk1R = null, plan = null, dk1R = null, sonCl = null, sonAt = null, durdu = false;
  for (const k of (Array.isArray(klines) ? klines : [])) {
    const ot = Number(k?.[0]), hi = Number(k?.[2]), lo = Number(k?.[3]), cl = Number(k?.[4]);
    if (!Number.isFinite(ot) || ot < from || !Number.isFinite(hi) || !Number.isFinite(lo)) continue;
    if (ot >= bitis) break;
    const vurS = L ? lo <= st : hi >= st, vur1 = L ? hi >= t1 : lo <= t1, vurT = tg !== null && (L ? hi >= tg : lo <= tg);
    if (vurS) {
      if (ilk1R === null) ilk1R = vur1 ? 'BELIRSIZ' : 'STOP';
      if (plan === null) plan = vurT ? 'BELIRSIZ' : 'STOP';
      mae = Math.max(mae, 1); durdu = true; break;
    }
    mfe = Math.max(mfe, (L ? hi - b : b - lo) / R); mae = Math.max(mae, (L ? b - lo : hi - b) / R);
    if (vur1 && ilk1R === null) { ilk1R = 'HEDEF_1R'; dk1R = Math.round((ot - row.at) / 60000); }
    if (vurT && plan === null) { plan = 'HEDEF'; durdu = true; break; }
    if (Number.isFinite(cl)) { sonCl = cl; sonAt = ot; }
  }
  const tgR = tg !== null ? Math.abs(tg - b) / R : null;
  const bitti = durdu || (now >= bitis && sonAt !== null && sonAt >= bitis - 5 * 60000);
  if (!bitti) return { durum: 'SURUYOR', mfeR: r2(mfe), maeR: r2(mae), ilk1R };
  if (ilk1R === null) ilk1R = 'ACIK';
  if (plan === null) plan = 'ACIK';
  const planR = plan === 'HEDEF' && tgR !== null ? tgR : plan === 'STOP' ? -1 : plan === 'ACIK' && sonCl !== null ? (L ? sonCl - b : b - sonCl) / R : null;
  return { durum: 'DOLDU', ilk1R, plan, planR: planR === null ? null : r2(planR), mfeR: r2(mfe), maeR: r2(mae), dk1R };
}
// Kesilen işlemde plan (ilk stop / hedef) hangisine önce değerdi? Aynı mumda ikisi birden: HEDEF sayılır (kuralın lehine yazmamak için).
function erkenIptalSonuc(it, klines, now = Date.now(), maxMs = ERKEN_IPTAL.karneMs) {
  if (!it || !Array.isArray(klines)) return null;
  const L = it.side === 'LONG', e = finite(it.entry), st = finite(it.stop), tg = finite(it.target), q = finite(it.qty), from = Math.floor(it.exitAt / 60000) * 60000;
  if (!(e > 0 && st > 0 && tg > 0 && q > 0)) return { sonuc: 'VERI_YOK', farkUsd: null };
  const gross = px => (L ? px - e : e - px) * q;
  let last = null, lastAt = null;
  for (const k of klines) {
    const ot = finite(k?.[0]), hi = finite(k?.[2]), lo = finite(k?.[3]), cl = finite(k?.[4]);
    if (ot === null || ot < from || hi === null || lo === null) continue;
    if (ot - it.exitAt > maxMs) break;
    const hitT = L ? hi >= tg : lo <= tg, hitS = L ? lo <= st : hi >= st;
    const dk = Math.max(0, Math.round((ot - it.exitAt) / 60000));
    if (hitT) return { sonuc: 'HEDEF', dk, planGrossUsd: Math.round(gross(tg) * 1e4) / 1e4, farkUsd: Math.round(((finite(it.grossUsd) || 0) - gross(tg)) * 1e4) / 1e4 };
    if (hitS) return { sonuc: 'STOP', dk, planGrossUsd: Math.round(gross(st) * 1e4) / 1e4, farkUsd: Math.round(((finite(it.grossUsd) || 0) - gross(st)) * 1e4) / 1e4 };
    last = cl; lastAt = ot;
  }
  if (now - it.exitAt >= maxMs && last !== null) return { sonuc: 'ACIK', dk: Math.round((lastAt - it.exitAt) / 60000), planGrossUsd: Math.round(gross(last) * 1e4) / 1e4, farkUsd: Math.round(((finite(it.grossUsd) || 0) - gross(last)) * 1e4) / 1e4 };
  return null;
}
const r4 = v => Number.isFinite(Number(v)) ? Number(Number(v).toFixed(4)) : null;
const r2 = v => Number.isFinite(Number(v)) ? Number(Number(v).toFixed(2)) : null;
const rPx = v => { const n = finite(v); if (n === null) return null; const a = Math.abs(n); return Number(n.toFixed(a > 0 && a < 0.1 ? 6 : a < 10 ? 4 : 2)); };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const floorStep = (v, s) => (v > 0 && s > 0 ? Number((Math.floor(v / s + 1e-10) * s).toPrecision(15)) : null);
const tickPx = (v, t, mode) => { if (!(v > 0 && t > 0)) return null; const q = mode === 'down' ? Math.floor(v / t + 1e-10) : Math.ceil(v / t - 1e-10); return Number((q * t).toPrecision(15)); };
const median = arr => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function commanderDerivatives(context,fallback,now){
  const d=context?.derivatives;
  const fresh=x=>Number.isFinite(x?.asOf)&&x.asOf<=now&&now-x.asOf<=60000;
  if(d?.available&&fresh(d)){
    const funding=d.funding||{},mark=numOrNull(funding.markPrice),index=numOrNull(funding.indexPrice);
    const fbFundPct=fallback?.available&&fresh(fallback)?numOrNull(fallback.funding?.ratePct):null;
    const rawFundDec=numOrNull(d.fundingRate)??numOrNull(funding.lastFundingRate);
    const fundRatePct=rawFundDec!==null?rawFundDec*100:(numOrNull(funding.ratePct)??fbFundPct);
    const oiSampleAt=numOrNull(d.openInterest?.sampleAt??d.openInterest?.lastBucketAt??d.bucketTimes?.oiDelta5m);
    const oiSampleAgeMs=oiSampleAt!==null&&now>=oiSampleAt?now-oiSampleAt:null;
    return {available:true,asOf:d.asOf,fetchedAt:d.asOf,fetchAgeMs:now-d.asOf,source:d.source||'CORE_MARKET_PACKET',ageMs:now-d.asOf,
      bucketAgeMin:d.bucketAgeMin??null,bucketTimes:d.bucketTimes??null,
      oi:{current:d.openInterest?.current??null,time:d.openInterest?.time??null,sampleAt:oiSampleAt,sampleAgeMs:oiSampleAgeMs,fetchedAt:d.asOf,delta5mPct:d.oiDelta5mPct??d.openInterest?.delta5mPct??null,valueUsd:d.openInterest?.valueLast??null},
      funding:{ratePct:fundRatePct,markPrice:mark,indexPrice:index,time:funding.time??null,nextFundingTime:numOrNull(funding.nextFundingTime),basisBps:mark>0&&index>0?(mark/index-1)*10000:null},
      takerBuySellRatio:d.takerBuySellRatio??null,topTraderPosLS:d.topTraderLongShortRatio??null,
      globalAccLS:d.globalLongShortRatio??null,modeledLiqDensity:d.modeledLiquidation??null};
  }
  if(fallback?.available&&fresh(fallback))return {...fallback,ageMs:now-fallback.asOf};
  if(fallback?.available&&!Number.isFinite(fallback.asOf)&&!d?.available)return {...fallback,ageMs:null,freshness:'UNKNOWN'};
  return {available:false,asOf:d?.asOf??fallback?.asOf??null,reason:'DERIVATIVES_STALE'};
}

function commanderDerivativePair(context,fallback,now){
  const evidence=commanderDerivatives(context,fallback,now),d=evidence;
  const core={available:d.available===true,asOf:d.asOf??null,source:d.source??null,ageMs:d.ageMs??null,
    freshness:d.freshness??(d.available?'CURRENT':'STALE'),reason:d.reason??null,
    fundingRate:d.funding?.ratePct==null?null:d.funding.ratePct/100,funding:d.funding?{
      markPrice:d.funding.markPrice??null,indexPrice:d.funding.indexPrice??null,time:d.funding.time??null}:null,
    openInterest:d.oi?{current:d.oi.current??null,time:d.oi.time??null,sampleAt:d.oi.sampleAt??null,sampleAgeMs:d.oi.sampleAgeMs??null,fetchedAt:d.oi.fetchedAt??d.fetchedAt??d.asOf??null,delta5mPct:d.oi.delta5mPct??null,valueLast:d.oi.valueUsd??null}:null,
    oiDelta5mPct:d.oi?.delta5mPct??null,takerBuySellRatio:d.takerBuySellRatio??null,
    topTraderLongShortRatio:d.topTraderPosLS??null,globalLongShortRatio:d.globalAccLS??null,
    modeledLiquidation:d.modeledLiqDensity??null,bucketAgeMin:d.bucketAgeMin??null,bucketTimes:d.bucketTimes??null};
  return {evidence,core};
}

function cfgFile(root) { return path.join(root, 'config', 'spartacus.json'); }
function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const savedConfMin = c.jevConfMin == null ? null : finite(c.jevConfMin);
  // R2544.223 persisted its old default even when the user only saved panel sizing.
  const confMin = c.jevEdgeVersion !== JEV_EDGE_VERSION && savedConfMin === 0.38 ? null : savedConfMin;
  return {
    enabled: c.enabled !== false,
    test: c.test === true,
    live: c.live === true,
    longEnabled: c.longEnabled !== false,
    shortEnabled: c.shortEnabled !== false,
    jevEnabled: c.jevEnabled !== false,
    commanderScan: c.commanderScan === true,
    makerGiris: c.makerGiris !== false, // R2544.311 ALG-1 maker-öncelikli giriş (varsayılan açık)
    kovalamaFreni: c.kovalamaFreni !== false, // R2544.313 kovalama freni (varsayılan açık)
    roiAvci: c.roiAvci !== false, // R2544.315 ROI AVCI ajanı (varsayılan açık; SPARTACUS'un TEST/CANLI moduyla çalışır)
    atesleme: c.atesleme !== false, // R2544.325 ATEŞLEME AJANLARI (varsayılan açık)
    ilk20Kural: c.ilk20Kural !== false, // R2544.321 İLK 20 SN kuralı (varsayılan açık)
    erkenKismi: c.erkenKismi !== false, // R2544.327 B erken kısmi kâr (varsayılan açık)
    zirveBekcisi: c.zirveBekcisi !== false, zararBekcisi: c.zararBekcisi !== false, // R2544.358 (varsayılan açık)
    top6Model: c.top6Model !== false, // R2544.320 TOP6-MODEL ajanı (kullanıcı 16.12 onayı; SPARTACUS'un TEST/CANLI moduyla çalışır)
    top6ModelMarj: clamp(finite(c.top6ModelMarj) ?? TOP6_MODEL.varsayilanMarj, 1, 100000), // R2544.320: kullanıcının rakamı (16.12: 50 $), küçültülmez
    gelecekCanli: c.gelecekCanli !== false, // R2544.311 GELECEK JEV kanıtı + LİDER (varsayılan açık)
    top3IgnitionEnabled: c.top3IgnitionEnabled === true,
    committeeEnabled: c.committeeEnabled !== false,
    marginQuote: clamp(finite(c.marginQuote) ?? DEFAULT_CFG.marginQuote, 1, 100000),
    leverage: Math.round(clamp(finite(c.leverage) ?? DEFAULT_CFG.leverage, 1, 50)),
    maxPositions: Math.round(clamp(finite(c.maxPositions) ?? DEFAULT_CFG.maxPositions, 1, 20)),
    entryMode: c.entryMode === 'MARKET' ? 'MARKET' : 'SMART_LIMIT',
    maxSpreadBps: clamp(finite(c.maxSpreadBps) ?? DEFAULT_CFG.maxSpreadBps, 2, 25),
    minQuoteVolume: clamp(finite(c.minQuoteVolume) ?? DEFAULT_CFG.minQuoteVolume, 1e6, 5e8),
    minStopPct: clamp(finite(c.minStopPct) ?? DEFAULT_CFG.minStopPct, 0.003, 0.02),
    maxStopPct: clamp(finite(c.maxStopPct) ?? DEFAULT_CFG.maxStopPct, 0.01, 0.04),
    minRR: clamp(finite(c.minRR) ?? DEFAULT_CFG.minRR, 1.5, 5),
    minLiqRoomR: clamp(finite(c.minLiqRoomR) ?? DEFAULT_CFG.minLiqRoomR, 1.0, 4.0),
    evMinR: clamp(finite(c.evMinR) ?? DEFAULT_CFG.evMinR, 0, 0.4),
    jevConfMin: clamp(confMin ?? DEFAULT_CFG.jevConfMin, DEFAULT_CFG.jevConfMin, 0.8),
    jevEdgeVersion: JEV_EDGE_VERSION,
    maxDriftBps: clamp(finite(c.maxDriftBps) ?? DEFAULT_CFG.maxDriftBps, 8, 80),
    scanEverySec: Math.round(clamp(finite(c.scanEverySec) ?? DEFAULT_CFG.scanEverySec, 15, 300)),
    manageEverySec: Math.round(clamp(finite(c.manageEverySec) ?? DEFAULT_CFG.manageEverySec, 5, 10)), // R2544.295: açık pozisyon taraması en çok 10 sn
    cooldownMin: Math.round(clamp(finite(c.cooldownMin) ?? DEFAULT_CFG.cooldownMin, 1, 120)),
    jevManageMode: c.jevManage305 === true && ['REFEREE', 'AGENTS_ONLY', 'CONTINUOUS'].includes(c.jevManageMode)
      ? c.jevManageMode
      : (['REFEREE', 'AGENTS_ONLY', 'CONTINUOUS'].includes(c.jevManageMode) && c.jevManage305 === undefined ? c.jevManageMode : 'REFEREE'),
    jevManageMaxCalls: Math.round(clamp(finite(c.jevManageMaxCalls) ?? DEFAULT_CFG.jevManageMaxCalls, 1, 10)),
    jevManageCooldownSec: Math.round(clamp(finite(c.jevManageCooldownSec) ?? DEFAULT_CFG.jevManageCooldownSec, 30, 900)),
    jevManageExplicit: c.jevManageExplicit === true,
    jevManage305: true,
    // R2544.292: R292 öncesi dosya (işaretsiz) → kayıtlı değer ne olursa olsun 0 (canlıda 0,25 idi); işaretli dosyada yazılan değer korunur
    geriCekilmeR: c.geriCekilme292 === true ? Math.round(clamp(finite(c.geriCekilmeR) ?? DEFAULT_CFG.geriCekilmeR, 0, 0.5) * 100) / 100 : 0,
    geriCekilmeBeklemeSn: Math.round(clamp(finite(c.geriCekilmeBeklemeSn) ?? DEFAULT_CFG.geriCekilmeBeklemeSn, 30, 1800)),
    geriCekilme292: true,
    liveLossLimitUsd: Math.round(clamp(finite(c.liveLossLimitUsd) ?? DEFAULT_CFG.liveLossLimitUsd, 5, 1000) * 100) / 100,
    liveAt: isoOrNull(c.liveAt), lossHitAt: isoOrNull(c.lossHitAt), lossHitUsd: c.lossHitUsd == null ? null : finite(c.lossHitUsd),
    hilalSaldiri: c.hilalSaldiri === true,
    sizmaBirligi: c.sizmaBirligi !== false, // R2544.362
    superpozisyon: c.superpozisyon !== false, // R2544.365
    yazgi: c.yazgi !== false, // R2544.367
    geriDonus: c.geriDonus === true, // R2544.368 (R2544.369: yalnız kullanıcı açarsa)
    kirilimKontrolu: c.kirilimKontrolu !== false, // R2544.369
    kirilimTers: c.kirilimTers === true, yalnizKirilim: c.yalnizKirilim === true, kirilim369: true, // R2544.369
    zirveOdak: c.zirveOdak === true, zirve366: true, // R2544.366
    hayaletBirligi: c.hayaletBirligi !== false, // R2544.364
    orduKomutan: c.orduKomutan !== false, // R2544.361
    hilal351: true
  };
}
function isoOrNull(v) { return typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null; }
function readConfig(root) {
  try { return normalizeConfig(JSON.parse(fs.readFileSync(cfgFile(root), 'utf8').replace(/^\uFEFF/, ''))); } catch { return { ...DEFAULT_CFG }; }
}
function writeConfig(root, patch = {}, nowMs = Date.now()) {
  const cur = readConfig(root), p = patch && typeof patch === 'object' ? { ...patch } : {};
  if (p.hilalSaldiri === true && !('jevEnabled' in p)) p.jevEnabled = false;
  if (['REFEREE', 'AGENTS_ONLY', 'CONTINUOUS'].includes(p.jevManageMode)) p.jevManageExplicit = true;
  // R2544.284: CANLI anahtarı kapalıdan açığa geçince zarar sınırı yeniden sayılmaya başlar (SEPET R2544.277 ile aynı kural)
  if (p.live === true && cur.live !== true) Object.assign(p, { liveAt: new Date(nowMs).toISOString(), lossHitAt: null, lossHitUsd: null });
  const next = normalizeConfig({ ...cur, ...p });
  const f = cfgFile(root); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
  return next;
}

// ÇARK 6 — Temizlenmiş GitHub Bilgi Süzgeci: jev-knowledge.json içindeki boş "bilgi yok" kırıntılarını eler,
// yalnız doğrulanmış gerçek kuralları beyne ve JEV paketine taşır.
function loadCleanKnowledge(dataDir) {
  if (!dataDir) return { total: 0, usable: 0, filteredStubs: 0, entries: [] };
  const f = path.join(dataDir, 'jev-knowledge.json');
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.entries) ? raw.entries : (Array.isArray(raw?.items) ? raw.items : []));
    const usable = [];
    for (const it of list) {
      const text = String(it?.summary || it?.rule || it?.content || it?.notes || '').trim();
      const title = String(it?.title || it?.topic || it?.pattern || it?.id || '').trim();
      if (!title || text.length < 24 || STUB_RE.test(text)) continue;
      usable.push({ topic: title.slice(0, 60), rule: text.slice(0, 220), source: String(it?.source || it?.repo || 'github').slice(0, 60) });
    }
    return { total: list.length, usable: usable.length, filteredStubs: list.length - usable.length, entries: usable };
  } catch { return { total: 0, usable: 0, filteredStubs: 0, entries: [] }; }
}

// ÇARK 1 — Likidite & Spread Kalkanı: ince coinleri ve yüksek spread'i girişten önce reddeder
// Önce iki taraflı L2 derinliğine bak. L2 yoksa 15M USD ve üzerindeki
// adaylara tek kademede en az 2,50 USD şartını uygula.
function liquidityCheck({ bid, ask, bq = null, aq = null, quoteVolume = null, l2DepthUsd = null, notional = 150, cfg = DEFAULT_CFG } = {}) {
  if (!(bid > 0 && ask > 0 && ask >= bid)) return { ok: false, reason: 'SPARTACUS_BOOK_MISSING', spreadBps: null };
  const spreadBps = r4(((ask - bid) / ((bid + ask) / 2)) * 1e4);
  if (spreadBps > cfg.maxSpreadBps) return { ok: false, reason: 'SPARTACUS_SPREAD_TOO_WIDE', spreadBps };
  if (quoteVolume !== null && quoteVolume < cfg.minQuoteVolume) return { ok: false, reason: 'SPARTACUS_LOW_VOLUME', spreadBps, quoteVolume };
  if (l2DepthUsd !== null && l2DepthUsd > 0) {
    if (l2DepthUsd < Math.max(1500, notional * 3)) return { ok: false, reason: 'SPARTACUS_THIN_BOOK', spreadBps, l2DepthUsd: r2(l2DepthUsd) };
    return { ok: true, spreadBps, l2DepthUsd: r2(l2DepthUsd) };
  }
  const topUsd = (bq > 0 && aq > 0) ? Math.min(bq * bid, aq * ask) : null;
  const highVol = quoteVolume !== null && quoteVolume >= DEFAULT_CFG.minQuoteVolume;
  const minTopUsd = highVol ? 2.5 : (spreadBps <= 4 ? 5 : 12);
  if (topUsd !== null && topUsd < minTopUsd) return { ok: false, reason: 'SPARTACUS_THIN_BOOK', spreadBps, topUsd: r2(topUsd) };
  return { ok: true, spreadBps, topUsd: topUsd !== null ? r2(topUsd) : null };
}

// ÇARK 2 — 9 Zaman Dilimi Yapı + SMC + Fibo + Grafik Okuma (LONG ve SHORT tam simetrik!)
function normCandles(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (!v.length) return [];
    if (Array.isArray(v[0])) { try { return engine.parseKlines(v, Date.now()); } catch { return null; } }
    return v;
  }
  if (Array.isArray(v.candles)) return v.candles;
  return null;
}
// R2544.220 İNSAN GÖZÜ GRAFİK OKUMA ÖZETİ: tüm formasyonlar, Order Bloklar ({bullish,bearish} + dizi), FVG CE50 (15m+5m),
// Fibo OTE (fibo-zones top/bottom/ote + smcContext dealingRange/oteReference/fibLevels), onaylı trend çizgileri (upSupport/downResistance) ve likidite havuzları
function extractHumanChart(analyzed, fibo, px) {
  const a15 = analyzed?.['15m'] || {}, a5 = analyzed?.['5m'] || {}, a1h = analyzed?.['1h'] || {};
  const patList = (arr, tf) => (Array.isArray(arr) ? arr : []).filter(p => p && (p.name || p.type || p.pattern)).slice(0, 4).map(p => ({
    tf,
    name: String(p.name || p.type || p.pattern),
    side: p.side || p.direction || null,
    status: p.status || p.state || null
  }));
  const formations = [...patList(a15.patterns, '15m'), ...patList(a5.patterns, '5m'), ...patList(a1h.patterns, '1h')].slice(0, 6);

  // engine.js orderBlocks = { bullish:[...], bearish:[...] } (dizi gelirse onu da destekle)
  const flattenObs = (raw, tf) => {
    const arr = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [...(Array.isArray(raw.bullish) ? raw.bullish : []), ...(Array.isArray(raw.bearish) ? raw.bearish : [])] : []);
    return arr.map(o => {
      if (!o || typeof o !== 'object') return null;
      const lo = finite(o.low ?? o.bottom), hi = finite(o.high ?? o.top);
      if (!(lo > 0 && hi > 0)) return null;
      const low = Math.min(lo, hi), high = Math.max(lo, hi);
      const broken = o.broken === true;
      const mid = (low + high) / 2;
      return {
        tf,
        side: String(o.side || o.type || '').toUpperCase().includes('BEAR') ? 'BEAR' : 'BULL',
        low: rPx(low), high: rPx(high),
        state: String(o.state || (broken ? (o.breaker ? 'BROKEN' : 'RECLAIMED') : (o.mitigated ? 'MITIGATED' : 'FRESH'))),
        broken,
        breaker: o.breaker === true,
        near: !broken && px > 0 && px >= low * 0.994 && px <= high * 1.006,
        distancePct: px > 0 ? r2(((px - mid) / px) * 100) : null
      };
    }).filter(Boolean);
  };
  const obSeen = new Set();
  const orderBlocks = [...flattenObs(a15.orderBlocks, '15m'), ...flattenObs(a5.orderBlocks, '5m')]
    .filter(o => { const k = `${o.tf}:${o.side}:${o.low}:${o.high}`; if (obSeen.has(k)) return false; obSeen.add(k); return true; })
    .sort((a, b) => Number(a.tf !== '15m') - Number(b.tf !== '15m') || Number(a.broken) - Number(b.broken) || Math.abs(a.distancePct ?? 999) - Math.abs(b.distancePct ?? 999))
    .slice(0, 6);

  // 15m + 5m açık FVG'leri birlikte oku (15m boş olsa bile 5m FVG kaybolmaz)
  const mapFvg = (arr, tf) => (Array.isArray(arr) ? arr : []).map(g => {
    if (!g || typeof g !== 'object') return null;
    const lo = finite(g.low ?? g.bottom), hi = finite(g.high ?? g.top);
    if (!(lo > 0 && hi > 0)) return null;
    const low = Math.min(lo, hi), high = Math.max(lo, hi);
    return {
      tf,
      side: String(g.side || g.direction || '').toUpperCase().includes('BEAR') ? 'BEAR' : 'BULL',
      low: rPx(low), high: rPx(high), ce50: rPx(g.ce50 ?? ((low + high) / 2)),
      near: px > 0 && px >= low * 0.994 && px <= high * 1.006
    };
  }).filter(Boolean);
  const fvg = [...mapFvg(a15.recentFairValueGaps, '15m'), ...mapFvg(a5.recentFairValueGaps, '5m')].slice(0, 4);

  // fibo-zones.js: { side, top, bottom, equilibrium, ote:{from,to}, state } + engine.js smcContext.dealingRange & oteReference
  const smc15 = a15.smcContext || {};
  const dr15 = smc15.dealingRange || {};
  const oteRef = smc15.oteReference || {};
  const fibZones = (Array.isArray(fibo?.zones) ? fibo.zones : []).slice(-4).map(z => {
    if (!z || typeof z !== 'object') return null;
    const zLo = finite(z.bottom ?? z.low), zHi = finite(z.top ?? z.high);
    if (!(zLo > 0 && zHi > 0)) return null;
    const low = Math.min(zLo, zHi), high = Math.max(zLo, zHi);
    const o1 = finite(z.ote?.from), o2 = finite(z.ote?.to);
    const oteLow = (o1 > 0 && o2 > 0) ? Math.min(o1, o2) : null;
    const oteHigh = (o1 > 0 && o2 > 0) ? Math.max(o1, o2) : null;
    const state = z.state ? String(z.state).toUpperCase() : null;
    const active = !state || state === 'WAITING' || state === 'OPEN';
    const inZone = active && px > 0 && px >= low * 0.998 && px <= high * 1.002;
    const inOteBand = active && oteLow !== null && oteHigh !== null && px > 0 && px >= oteLow * 0.998 && px <= oteHigh * 1.002;
    return {
      side: z.side || z.kind || null,
      low: rPx(low), high: rPx(high), eq: rPx(z.equilibrium),
      oteLow: rPx(oteLow), oteHigh: rPx(oteHigh),
      state, inZone, inOte: inOteBand
    };
  }).filter(Boolean);
  const lOteLo = finite(oteRef.longDiscountZone?.low), lOteHi = finite(oteRef.longDiscountZone?.high);
  const sOteLo = finite(oteRef.shortPremiumZone?.low), sOteHi = finite(oteRef.shortPremiumZone?.high);
  const inLongOte = (lOteLo > 0 && lOteHi > 0 && px >= lOteLo * 0.998 && px <= lOteHi * 1.002) || fibZones.some(z => z.side === 'LONG' && (z.inOte || z.inZone));
  const inShortOte = (sOteLo > 0 && sOteHi > 0 && px >= sOteLo * 0.998 && px <= sOteHi * 1.002) || fibZones.some(z => z.side === 'SHORT' && (z.inOte || z.inZone));
  const fibRet = smc15.fibLevels?.retracement || {};

  // engine.js swingStructure.trendLines = { upSupport, downResistance } (projected: { index, price, at }, active: boolean)
  const trendLines = [];
  const addTl = (tf, tlObj) => {
    if (!tlObj || typeof tlObj !== 'object') return;
    for (const k of ['upSupport', 'downResistance', 'support', 'resistance', 'bull', 'bear']) {
      const t = tlObj[k];
      if (!t || typeof t !== 'object') continue;
      const price = finite(t.projected?.price ?? t.currentPrice ?? t.price ?? t.projected);
      if (!(price > 0)) continue;
      const active = t.active !== undefined ? t.active === true : t.broken !== true;
      trendLines.push({
        tf,
        kind: String(t.kind || k),
        price: rPx(price),
        active,
        broken: !active,
        distancePct: px > 0 ? r2(((px - price) / px) * 100) : null
      });
    }
  };
  addTl('15m', a15.swingStructure?.trendLines);
  addTl('5m', a5.swingStructure?.trendLines);
  addTl('1h', a1h.swingStructure?.trendLines);
  trendLines.sort((a, b) => Number(b.active) - Number(a.active) || Math.abs(a.distancePct ?? 999) - Math.abs(b.distancePct ?? 999));

  const liq15 = a15.liquidity || {};
  const ro15 = a15.readout || {}, ro5 = a5.readout || {};
  const st15 = ro15.stretch || {}, st5 = ro5.stretch || {};
  const poolsOf = ro => {
    const p = ro?.pools || {};
    const fmt = arr => (Array.isArray(arr) ? arr : []).slice(0, 2).map(x => ({
      price: rPx(x.price), touches: x.touches ?? null, status: x.status || 'UNSWEPT', distAtr: r2(x.distAtr)
    }));
    return { buySide: fmt(p.buySide), sellSide: fmt(p.sellSide) };
  };
  const pools15 = poolsOf(ro15), pools5 = poolsOf(ro5);
  const candleDig = c => c && typeof c === 'object' ? {
    dir: c.direction || null, bodyPct: r2(c.bodyPct), upperWickPct: r2(c.upperWickPct), lowerWickPct: r2(c.lowerWickPct), rangeAtr: r2(c.rangeAtr)
  } : null;
  const boEvs = [
    ...(Array.isArray(a5.breakoutEvidence?.events) ? a5.breakoutEvidence.events.slice(-2).map(e => ({ tf: '5m', type: e.type || e.outcome || null, direction: e.direction || e.side || null, level: rPx(e.level), source: e.source || null, barsAgo: e.barsAgo ?? null, stillInside: e.stillInside === true })) : []),
    ...(Array.isArray(a15.breakoutEvidence?.events) ? a15.breakoutEvidence.events.slice(-2).map(e => ({ tf: '15m', type: e.type || e.outcome || null, direction: e.direction || e.side || null, level: rPx(e.level), source: e.source || null, barsAgo: e.barsAgo ?? null, stillInside: e.stillInside === true })) : [])
  ].slice(-3);

  return {
    formations,
    orderBlocks,
    fvg,
    fiboOte: {
      currentPrice: rPx(px),
      zone: dr15.zone || smc15.zone || st15.zone || null,
      bandZone: dr15.bandZone || null,
      positionPct: r2(dr15.positionPct ?? st15.rangePosPct),
      inOte: smc15.inOte === true || inLongOte || inShortOte || fibZones.some(z => z.inZone || z.inOte),
      inLongOte,
      inShortOte,
      zones: fibZones,
      dealingHigh: rPx(dr15.high),
      dealingLow: rPx(dr15.low),
      equilibrium: rPx(dr15.equilibrium),
      fib618: rPx(fibRet['0.618']),
      fib705: rPx(fibRet['0.705']),
      fib786: rPx(fibRet['0.786'])
    },
    trendLines: trendLines.slice(0, 4),
    moneyZones: {
      rangeZone: dr15.zone || st15.zone || null,
      rangePosPct: r2(dr15.positionPct ?? st15.rangePosPct),
      prior20High: rPx(a15.prior20High),
      prior20Low: rPx(a15.prior20Low),
      avwapLow: rPx(st15.avwapLow?.price ?? st5.avwapLow?.price),
      avwapHigh: rPx(st15.avwapHigh?.price ?? st5.avwapHigh?.price),
      ema20Atr: r2(st15.ema20Atr ?? st5.ema20Atr),
      effort: ro15.effort?.state || ro5.effort?.state || 'NONE',
      rsiDiv: ro15.effort?.divergence || ro5.effort?.divergence || null,
      pools: pools15.buySide.length || pools15.sellSide.length ? pools15 : pools5
    },
    wicksAndTraps: {
      m5Candle: candleDig(a5.candle),
      m15Candle: candleDig(a15.candle),
      breakoutTraps: boEvs
    },
    liquidity: {
      equalHigh: rPx(liq15.equalHigh?.price), equalLow: rPx(liq15.equalLow?.price),
      buySide: rPx(a15.buySideLiquidity), sellSide: rPx(a15.sellSideLiquidity),
      lastSweep: liq15.lastSweep || a5.liquidity?.lastSweep || null
    },
    bos: {
      m5: a5.breakOfStructure || a5.swingStructure?.event || null,
      m15: a15.breakOfStructure || a15.swingStructure?.event || null,
      h1: a1h.breakOfStructure || a1h.swingStructure?.event || null
    },
    swingState: {
      m5: a5.swingStructure?.state || null,
      m15: a15.swingStructure?.state || null,
      h1: a1h.swingStructure?.state || null
    },
    squeeze: String(ro5.squeeze?.state || ro15.squeeze?.state || 'OFF').toUpperCase(),
    stretch: String(st5.state || st15.state || 'NORMAL').toUpperCase()
  };
}

// R347: pure evidence checks. Never create an order, extend a permit or loosen a stop.
function freshWindow347(w,now,ms=30000) {
  return r350.flowContract(w,now,ms,true).valid;
}
// R350: unified freshness, fast two-sided severe backup stop, counter-book stop stress,
// advisory two-way absorption summary, and timestamped stop/mark/depth audit trail.
const r350={
  MAX_FLOW_AGE_MS:3000,
  MIN_FLOW_TRADES:5,
  flowContract(w,now,ms=30000,quoteOk=true){
    if(!w||!quoteOk)return {valid:false,reason:!quoteOk?'QUOTE_STALE':'WINDOW_MISSING',buyRatio:null,rawBuyRatio:null,ageMs:null};
    const at=numOrNull(w.sourceAt??w.tradeAt);
    const raw=numOrNull(w.rawBuyRatio??w.buyRatio);
    const tr=numOrNull(w.trades),cov=numOrNull(w.coverageMs);
    const ageMs=at!==null&&Number.isFinite(now)&&now>=at?now-at:null;
    const valid=Boolean(w.valid===true&&at!==null&&at>0&&ageMs!==null&&ageMs<=3000&&
      raw!==null&&raw>=0&&raw<=1&&tr!==null&&tr>=5&&cov!==null&&cov>=ms*0.8&&cov<=ms);
    const reason=valid?null:(w.valid!==true?(w.reason||'WINDOW_INVALID'):(ageMs===null||ageMs>3000?'STALE_OR_CLOCK_INVALID':(!(tr>=5)?'INSUFFICIENT_TRADES_LT_5':(!(cov>=ms*0.8&&cov<=ms)?'INSUFFICIENT_COVERAGE':'INVALID_BUY_RATIO'))));
    return {valid,reason,buyRatio:valid?raw:null,rawBuyRatio:raw,ageMs};
  },
  fastBreachCheck({lot,rt,bid,ask,exchangeAt,receivedAt,updateId,nowMs,clockLeadMs=0}){
    if(!lot||!rt||lot.status!=='OPEN'||nowMs-(lot.openedAt||0)<4000)return {triggered:false,mode:null,count:0,spanMs:0,severePct:null,spreadBps:null};
    const stopPx=finite(lot.stopPx);
    if(!(stopPx>0&&Number.isFinite(bid)&&Number.isFinite(ask)&&bid>0&&ask>bid))return {triggered:false,mode:null,count:0,spanMs:0,severePct:null,spreadBps:null};
    const exAt=numOrNull(exchangeAt),rcAt=numOrNull(receivedAt);
    const fresh=Boolean(exAt!==null&&rcAt!==null&&exAt<=nowMs&&rcAt<=nowMs&&nowMs-rcAt<=1500&&nowMs-exAt-clockLeadMs<=1500);
    const mid=(bid+ask)/2;
    const spreadBps=((ask-bid)/mid)*10000;
    const maxSpreadBps=Math.max(35,(finite(lot.spreadBps)||8)*3.5);
    const severePct=Math.max(0.0050,(finite(lot.slPct)||0.01)*0.45);
    const oppConfirmPct=Math.max(0.0005,severePct*0.50);
    const L=lot.side==='LONG';
    const twoSided=L
      ?(bid<=stopPx*(1-severePct)&&ask<=stopPx*(1-oppConfirmPct))
      :(ask>=stopPx*(1+severePct)&&bid>=stopPx*(1+oppConfirmPct));
    const reset=()=>{rt.fastBreachCount=0;rt.fastBreachFirstAt=null;rt.fastBreachFirstExchangeAt=null;rt.fastBreachLastExchangeAt=null;rt.fastBreachLastUpdateId=null;};
    if(!fresh||spreadBps>maxSpreadBps||!twoSided){
      reset();
      return {triggered:false,mode:null,count:0,spanMs:0,severePct:r4(severePct),spreadBps:r2(spreadBps),reason:!fresh?'STALE_QUOTE':(spreadBps>maxSpreadBps?'SPREAD_BLOWOUT':'NOT_TWO_SIDED_SEVERE')};
    }
    const uid=Number.isSafeInteger(updateId)?updateId:null;
    const prevUid=Number.isSafeInteger(rt.fastBreachLastUpdateId)?rt.fastBreachLastUpdateId:null;
    const prevEx=Number.isSafeInteger(rt.fastBreachLastExchangeAt)?rt.fastBreachLastExchangeAt:null;
    const distinct=rt.fastBreachCount>0
      ?((uid!==null&&prevUid!==null)?uid>prevUid:(prevEx!==null&&exAt>prevEx))
      :true;
    if(!distinct)return {triggered:false,mode:null,count:rt.fastBreachCount||0,spanMs:prevEx&&rt.fastBreachFirstExchangeAt?Math.max(0,prevEx-rt.fastBreachFirstExchangeAt):0,severePct:r4(severePct),spreadBps:r2(spreadBps),reason:'DUPLICATE_BOOK_EVENT'};
    if(!rt.fastBreachCount||exAt-(rt.fastBreachFirstExchangeAt||exAt)>3000){
      rt.fastBreachCount=1;rt.fastBreachFirstAt=nowMs;rt.fastBreachFirstExchangeAt=exAt;
    }else{
      rt.fastBreachCount=(rt.fastBreachCount||0)+1;
    }
    rt.fastBreachLastExchangeAt=exAt;
    if(uid!==null)rt.fastBreachLastUpdateId=uid;
    const spanMs=Math.max(0,exAt-(rt.fastBreachFirstExchangeAt||exAt));
    const triggered=Boolean(rt.fastBreachCount>=3&&spanMs>=120&&spanMs<=3000);
    return {triggered,mode:triggered?'FAST_SEVERE_TWO_SIDED_BREACH':null,count:rt.fastBreachCount,spanMs,severePct:r4(severePct),spreadBps:r2(spreadBps)};
  },
  stopStress({side,entryPx,stopPx,notionalUsd,qty,book=null,bookLevels=null,recentTrades30s=null,spreadBps=null,now=Date.now()}={}){
    const L=side==='LONG',S=side==='SHORT';
    const ep=finite(entryPx),st=finite(stopPx),notional=finite(notionalUsd)||(ep>0&&finite(qty)>0?ep*finite(qty):null);
    const out={version:'R350_STOP_STRESS_V1',advisoryOnly:true,canVeto:false,canSize:false,marginImmutable:true,
      side:L||S?side:null,notionalUsd:notional!==null?r2(notional):null,
      depthSource:'UNAVAILABLE',counterTopUsd:null,counterVisibleDepthUsd:null,depthToNotionalRatio:null,
      levelsConsumed:null,unfilledNotionalUsd:null,vwapSweepSlippageBps:null,
      nearStopCounterDepthUsd:null,nearStopVisibility:'BOOK_LEVELS_UNAVAILABLE',
      maxAdverseJump200msBps:null,maxAdverseJump1sBps:null,peakBurst1sUsd:null,
      estimatedAdverseStopOverrunUsd:null,estimatedStopSlippageR:null,stressLevel:'UNKNOWN',missingReason:null};
    if(!(L||S)||!(notional>0)){out.missingReason='MISSING_SIDE_OR_NOTIONAL';return out;}
    const lvlFresh=Boolean(bookLevels&&Number.isSafeInteger(bookLevels.at)&&now>=bookLevels.at&&now-bookLevels.at<=3000);
    const rawSide=lvlFresh?(L?bookLevels.bids:bookLevels.asks):null;
    const levels=Array.isArray(rawSide)?rawSide.map(x=>[finite(x?.[0]),finite(x?.[1])]).filter(([p,q])=>p>0&&q>0):[];
    if(levels.length){
      levels.sort((a,b)=>L?b[0]-a[0]:a[0]-b[0]);
      out.depthSource=bookLevels.source||'BOOK_LEVELS';
      const topPx=levels[0][0];
      let visUsd=0,rem=notional,fillVal=0,fillQty=0,consumed=0,nearStopUsd=0;
      const stopBandHit=st>0&&levels.some(([p])=>L?p<=st:p>=st);
      for(const [p,q] of levels){
        const usd=p*q;visUsd+=usd;
        if(st>0&&(L?(p>=st*0.998&&p<=st*1.002):(p<=st*1.002&&p>=st*0.998)))nearStopUsd+=usd;
        if(rem>0){
          const takeUsd=Math.min(rem,usd),takeQty=takeUsd/p;
          fillVal+=takeUsd;fillQty+=takeQty;rem-=takeUsd;consumed++;
        }
      }
      out.counterTopUsd=r2(levels[0][0]*levels[0][1]);
      out.counterVisibleDepthUsd=r2(visUsd);
      out.depthToNotionalRatio=notional>0?r2(visUsd/notional):null;
      out.levelsConsumed=consumed;
      out.unfilledNotionalUsd=r2(Math.max(0,rem));
      if(fillQty>0){
        const vwap=fillVal/fillQty;
        out.vwapSweepSlippageBps=r2((L?(topPx-vwap)/topPx:(vwap-topPx)/topPx)*10000);
      }
      out.nearStopVisibility=st>0?(stopBandHit?'VISIBLE_AROUND_STOP':'OUTSIDE_VISIBLE_BOOK_WINDOW'):'NO_STOP_PRICE';
      out.nearStopCounterDepthUsd=stopBandHit?r2(nearStopUsd):null;
    }else if(book&&finite(book.bid)>0&&finite(book.ask)>=finite(book.bid)){
      const topPx=L?finite(book.bid):finite(book.ask),topQ=L?finite(book.bq??book.bidQty):finite(book.aq??book.askQty);
      if(topQ>0){
        out.depthSource='L1_BOOK_ONLY';
        out.counterTopUsd=r2(topPx*topQ);
        out.counterVisibleDepthUsd=out.counterTopUsd;
        out.depthToNotionalRatio=r2(out.counterTopUsd/notional);
        out.unfilledNotionalUsd=r2(Math.max(0,notional-out.counterTopUsd));
      }else out.missingReason='DEPTH_QUANTITIES_MISSING';
    }else out.missingReason='BOOK_UNAVAILABLE';
    const tr=(Array.isArray(recentTrades30s)?recentTrades30s:[]).filter(t=>finite(t?.at)>0&&finite(t?.price)>0&&now>=t.at&&now-t.at<=30000).sort((a,b)=>a.at-b.at);
    if(tr.length>=2){
      let max200=0,max1s=0,peak1s=0,j200=0,j1s=0,rollUsd=0;
      for(let i=0;i<tr.length;i++){
        const ti=tr[i];rollUsd+=finite(ti.quote)||(ti.price*(finite(ti.qty)||0));
        while(j1s<i&&ti.at-tr[j1s].at>1000){rollUsd-=finite(tr[j1s].quote)||(tr[j1s].price*(finite(tr[j1s].qty)||0));j1s++;}
        if(rollUsd>peak1s)peak1s=rollUsd;
        while(j200<i&&ti.at-tr[j200].at>200)j200++;
        for(let k=j200;k<i;k++){
          const adv=L?(tr[k].price-ti.price)/tr[k].price*10000:(ti.price-tr[k].price)/tr[k].price*10000;
          if(adv>max200)max200=adv;
        }
        for(let k=j1s;k<i;k++){
          const adv=L?(tr[k].price-ti.price)/tr[k].price*10000:(ti.price-tr[k].price)/tr[k].price*10000;
          if(adv>max1s)max1s=adv;
        }
      }
      out.maxAdverseJump200msBps=r2(max200);
      out.maxAdverseJump1sBps=r2(max1s);
      out.peakBurst1sUsd=r2(peak1s);
    }
    const stressBps=Math.max(out.vwapSweepSlippageBps??0,out.maxAdverseJump200msBps??0,(finite(spreadBps)??0)*0.5);
    const hasCoreMetric=out.vwapSweepSlippageBps!==null||out.maxAdverseJump200msBps!==null||out.depthToNotionalRatio!==null;
    if(hasCoreMetric&&ep>0&&st>0){
      const stopDistBps=Math.abs(ep-st)/ep*10000;
      const overrunUsd=notional*(stressBps/10000);
      out.estimatedAdverseStopOverrunUsd=r4(overrunUsd);
      out.estimatedStopSlippageR=stopDistBps>0?r4(stressBps/stopDistBps):null;
    }
    if(!hasCoreMetric)out.stressLevel='UNKNOWN';
    else if((levels.length>=20&&(out.unfilledNotionalUsd??0)>0)||(out.vwapSweepSlippageBps??0)>=45||(out.maxAdverseJump200msBps??0)>=60||(out.depthToNotionalRatio!==null&&out.depthToNotionalRatio<1.2))out.stressLevel='EXTREME';
    else if((out.vwapSweepSlippageBps??0)>=20||(out.maxAdverseJump200msBps??0)>=30||(out.depthToNotionalRatio!==null&&out.depthToNotionalRatio<3.0))out.stressLevel='ELEVATED';
    else out.stressLevel='NORMAL';
    return out;
  },
  recordStopAuditEvent(lot,kind,p={}){
    if(!lot||!kind)return;
    const audit=lot.stopTriggerAudit350??={version:'R350_STOP_AUDIT_V1',stopAlgoParams:null,milestones:{},fastPathTriggered:null,latestMarkLagBps:null,orderTrace:null};
    const markPx=numOrNull(p.markPrice),markAt=numOrNull(p.markAt),now=numOrNull(p.now)??Date.now();
    const bid=numOrNull(p.bid),ask=numOrNull(p.ask),stopPx=numOrNull(p.stopPx??lot.stopPx);
    const execPx=lot.side==='LONG'?bid:ask;
    const markFresh=markPx>0&&markAt>0&&now>=markAt&&now-markAt<=5000;
    const markLagBps=markFresh&&execPx>0?r2(((execPx-markPx)/markPx)*10000*(lot.side==='SHORT'?1:-1)):null;
    if(markLagBps!==null)audit.latestMarkLagBps=markLagBps;
    if(kind==='stopAlgoParams'){
      audit.stopAlgoParams={algoId:p.algoId??null,clientAlgoId:p.clientAlgoId??null,triggerPrice:numOrNull(p.triggerPrice??lot.stopPx),
        quantity:numOrNull(p.quantity??lot.qty),workingType:p.workingType||'MARK_PRICE',priceProtect:p.priceProtect!==false,recordedAt:now};
      return;
    }
    const snap={localAt:now,exchangeAt:numOrNull(p.exchangeAt),receivedAt:numOrNull(p.receivedAt),updateId:numOrNull(p.updateId),
      stopPx,bid,ask,spreadBps:bid>0&&ask>=bid?r2(((ask-bid)/((ask+bid)/2))*10000):null,
      markPx:markFresh?markPx:null,markAt:markFresh?markAt:null,markAgeMs:markFresh?now-markAt:null,markLagBps,
      markMissingReason:markFresh?null:(markPx>0?'MARK_SAMPLE_STALE':'MARK_PRICE_UNAVAILABLE'),
      lastTradePx:numOrNull(p.lastTradePx),lastTradeAt:numOrNull(p.lastTradeAt),
      counterDepthUsd:numOrNull(p.counterDepthUsd),depthSource:p.depthSource||null,
      depthMissingReason:numOrNull(p.counterDepthUsd)!==null?null:(p.depthMissingReason||'COUNTER_DEPTH_UNAVAILABLE'),
      ...(p.extra||{})};
    if(kind==='fastPathTriggered')audit.fastPathTriggered=snap;
    else if(!audit.milestones[kind])audit.milestones[kind]=snap;
  },
  finalizeStopAudit(lot,rec,meta={}){
    const audit=lot?.stopTriggerAudit350?JSON.parse(JSON.stringify(lot.stopTriggerAudit350)):{version:'R350_STOP_AUDIT_V1',stopAlgoParams:null,milestones:{},fastPathTriggered:null,latestMarkLagBps:null,orderTrace:null};
    const firstTouch=audit.milestones?.firstLastTradeTouch?.exchangeAt??audit.milestones?.firstLastTradeTouch?.lastTradeAt??audit.milestones?.firstExecutableBookTouch?.exchangeAt??null;
    const trigAt=numOrNull(rec?.exitEvidence?.triggerAt);
    const firstFillAt=numOrNull(rec?.exitTiming?.firstExitFillAt);
    const lastFillAt=numOrNull(rec?.exitTiming?.lastExitFillAt);
    audit.orderTrace={
      closeMechanism:meta.closeMechanism||(lot?.fastStopTriggered350?'FAST_BACKUP_STOP':(rec?.why||'UNKNOWN')),
      requestedQty:numOrNull(meta.requestedQty??lot?.closeOrder?.requestedQty??lot?.qty),
      remainingVerifiedQty:numOrNull(lot?.qty),
      reduceOnly:lot?.hedge?false:true,
      localSubmitAt:numOrNull(meta.localSubmitAt??lot?.localCloseSubmitAt),
      localAckAt:numOrNull(meta.localAckAt??lot?.localCloseAckAt),
      exchangeOrderUpdateTime:numOrNull(lot?.closeOrder?.updateTime),
      closeOrderId:lot?.closeOrder?.orderId??null,
      closeClientOrderId:lot?.closeOrder?.clientOrderId??null,
      exchangeAlgoId:rec?.exitEvidence?.algoId??lot?.stopAlgoId??null,
      exchangeAlgoTriggerAt:trigAt,
      exchangeAlgoTriggerMissingReason:trigAt!==null?null:'EXCHANGE_ALGO_TRIGGER_TIME_UNAVAILABLE',
      firstExitFillAt:firstFillAt,
      lastExitFillAt:lastFillAt,
      exitFillCount:Array.isArray(rec?.exitFills)?rec.exitFills.length:0,
      touchToExchangeTriggerMs:(firstTouch!==null&&trigAt!==null&&trigAt>=firstTouch)?trigAt-firstTouch:null,
      touchToFirstFillMs:(firstTouch!==null&&firstFillAt!==null&&firstFillAt>=firstTouch)?firstFillAt-firstTouch:null
    };
    return audit;
  },
  buildReview350({plans=[],policy={},liveBook=null,streamSnap=null,kartalGoz=null,sourceProvenance=null,spreadBps=null,now=Date.now()}={}){
    const stopExecutionStress={};
    for(const p of plans){
      if(!['LONG','SHORT'].includes(p?.side))continue;
      const m=finite(policy?.marginQuote),lev=finite(p?.safeLev??p?.leverage??policy?.leverage);
      const notional=m>0&&lev>0?m*lev:null;
      stopExecutionStress[p.side]=this.stopStress({side:p.side,entryPx:p.px,stopPx:p.stopPx,notionalUsd:notional,
        book:liveBook,bookLevels:streamSnap?._orderBookLevels||null,recentTrades30s:streamSnap?._recentTrades30s||null,spreadBps,now});
    }
    const trap=kartalGoz?.passiveAbsorption?.advisoryTrap||null;
    const committeeConfirmed=(numOrNull(sourceProvenance?.committee?.voters)??0)>0;
    const spotConfirmed=sourceProvenance?.spot?.state==='ALIGNED'&&sourceProvenance?.spot?.reliable===true;
    return {
      version:'R350_REVIEW_V1',
      flowContract:{maxTradeAgeMs:3000,minTrades:5,minCoverageRatio:0.8,invalidRatioIsNull:true},
      stopExecutionStress,
      absorptionAdvisory:trap?{advisoryOnly:true,canVeto:false,regime:kartalGoz?.passiveAbsorption?.horizonComparison?.regime??null,LONG:trap.LONG,SHORT:trap.SHORT}:null,
      confirmationAudit:{
        flow30sConfirmed:sourceProvenance?.kartalFlow30s?.reliable===true,
        flow120sConfirmed:sourceProvenance?.kartalFlow120s?.reliable===true,
        takerFlow30sConfirmed:sourceProvenance?.takerFlow30s?.reliable===true,
        committeeConfirmed,
        spotConfirmed,
        invalidOrMissingNeverConfirmed:true
      }
    };
  }
};
// R348: observations only. No authority to open, close, resize or extend a trigger.
// R349. FILLED quantity alone does not establish the price. Never substitute a quote.
const r349={
  shift(side,was,current,plan,pre,now){
    const then=r348.bias(side,was,was?.at??now),latest=r348.bias(side,current,now);
    if(then.aligned30!=null&&latest.aligned30==null)return 'FLOW_LOST_30S';
    if(then.aligned120!=null&&latest.aligned120==null)return 'FLOW_LOST_120S';
    return r348.shift(side,was,current,plan,pre,now);
  },
  quote(row,p){
    const exactOrder=/^\d+$/.test(String(p.orderId))&&String(row?.orderId)===String(p.orderId);
    const exactClient=!p.orderId&&row?.orderId==null&&p.cid&&row?.clientOrderId===p.cid;
    if(!row||(p.cid&&row.clientOrderId!=null&&row.clientOrderId!==p.cid)||(!exactOrder&&!exactClient)||
      (row.symbol!=null&&row.symbol!==p.sym)||(row.side!=null&&row.side!==(p.side==='LONG'?'BUY':'SELL'))||
      !(p.qty>0)||Number(row.executedQty)!==p.qty)return null;
    const cost=Number(row.cumQuote),avg=Number(row.avgPrice);
    if(cost>0&&Number.isFinite(cost)){
      if(avg>0&&Math.abs(avg-cost/p.qty)>Math.max(1e-8,avg*1e-6))return null;
      return cost;
    }
    return avg>0&&Number.isFinite(avg*p.qty)?avg*p.qty:null;
  },
  fills(rows,p){
    if(!Array.isArray(rows)||!/^\d+$/.test(String(p.orderId)))return null;
    const ids=new Set();let qty=0,cost=0;
    for(const x of rows){
      if(x?.symbol!==p.sym||String(x.orderId)!==String(p.orderId)||x.side!==(p.side==='LONG'?'BUY':'SELL')||
        !/^\d+$/.test(String(x.id))||ids.has(String(x.id))||!(+x.qty>0&&+x.price>0))return null;
      ids.add(String(x.id));qty+=+x.qty;cost+=x.qty*x.price;
    }
    return qty>0&&Math.abs(qty-p.qty)<=Math.max(1e-10,p.qty*1e-10)&&Number.isFinite(cost)?cost:null;
  },
  rebase(l,cost,at){
    const L=l.side==='LONG',ep=cost/l.origQty,stop=l.initialStopPx??l.initialStop??l.stopPx;
    if(!Number.isFinite(ep)||!(ep>0&&stop>0&&(L?ep>stop:ep<stop)))return false;
    const old=l.entryPrice;
    l.entryPrice=ep;l.slPct=Math.abs(stop-ep)/ep;
    l.riskUsd=Math.abs(stop-ep)*l.origQty;
    if(l.targetPx>0)l.tpPct=Math.abs(l.targetPx-ep)/ep;
    if(l.signalPx>0)l.slippageBps=r2((L?1:-1)*(ep-l.signalPx)/l.signalPx*10000);
    if(l.marginQuote>0)l.leverageAudit={...l.leverageAudit,notionalImpliedLeverage:r2(cost/l.marginQuote)};
    l.bestPx=ep;l.bestPct=0;l.curPct=0;l.worstPct=0;l.curPx=ep;l.priceAt=null;
    if(l.quoteEvidence)l.beforeTopUpQuote349=l.quoteEvidence;
    l.quoteEvidence=null;
    const geo=computeStageBarrierGeometry({stage:'POST_FILL',side:l.side,refPx:ep,planPx:l.scanPx,stopPx:stop,
      tickSize:l.tickSize,spreadBps:l.spreadBps,feeR:l.postFillGeometry?.feeR!=null?l.postFillGeometry.feeR*ep/(Math.abs(stop-ep))*(Math.abs(stop-old)/old):null,
      immediateLevel:l.entryContext?.localTest?.level??null,closedTest:l.entryContext?.localTest?.closedTest??'UNKNOWN',
      secondLevelTest:l.entryContext?.localTest?.secondLevelTest??null,distantPoolPx:l.nextLiqPx??null,distantPoolFallbackR:null});
    l.postFillGeometry=geo;
    if(l.nextLiqPx>0)l.nextLiqR=r4((L?1:-1)*(l.nextLiqPx-ep)/Math.abs(stop-ep));
    if(l.stageSnapshots)l.stageSnapshots.fullFill349={at,entryPrice:ep,executedQty:l.origQty,slippageBps:l.slippageBps,geometry:geo};
    l.entryBasisVerified=true;return true;
  },
  lesson(x){
    if(x?.mode!=='LIVE'||x.entryPriceAudit349||(!(x.tamMarj?.dolan>0)&&x.entryBasisVerified!==false))return x;
    const audit={recordedEntry:x.entry,recordedMfeR:x.mfeR,recordedMaeR:x.maeR,recordedRMultiple:x.rMultiple,recordedRisk:x.riskUsd};
    const bad=()=>({...x,entryPriceAudit349:audit,rBasisUncertain:true,rMultiple:null,mfeR:null,maeR:null,riskUsd:null,riskVersion:1});
    if(!x.fillsVerified||!x.exitQuantityComplete||!x.fillHistoryComplete||!(x.qty>0&&x.exitExact>0&&x.initialStop>0)||
      !['LONG','SHORT'].includes(x.side)||![x.grossUsd,x.netUsd,x.feeUsd].every(Number.isFinite)||
      Math.abs(x.grossUsd-x.feeUsd-x.netUsd)>.00021)return bad();
    const d=x.side==='LONG'?1:-1,ep=x.exitExact-d*x.grossUsd/x.qty,dist=(ep-x.initialStop)*d;
    if(!(ep>0&&dist>0&&Number.isFinite(dist)))return bad();
    if(x.entryBasisVerified!==false&&Math.abs(ep-x.entry)*x.qty<.00011)return x;
    const risk=dist*x.qty,px=d>0?x.quoteEvidence?.maxBid:x.quoteEvidence?.minAsk;
    const mae=x.quoteEvidence?.[d>0?'minBid':'maxAsk'];
    return {...x,entryPriceAudit349:{...audit,source:'VERIFIED_GROSS_AND_EXIT_VWAP',historicalReadCorrection:true},
      entry:ep,riskUsd:risk,riskVersion:1,slPct:dist/ep,rMultiple:r4(x.netUsd/risk),mfeR:px>0?r4(Math.max(0,d*(px-ep)/dist)):null,
      maeR:mae>0?r4(Math.min(0,d*(mae-ep)/dist)):null,slippageBps:null,stopCosts:{...x.stopCosts,stopRiskUsd:risk},
      leverageAudit:{...x.leverageAudit,notionalImpliedLeverage:x.marginQuote>0?r2(ep*x.qty/x.marginQuote):null}};
  }
};
const r348={
  ready(triggers,seen,now){
    const ids=new Set();
    return triggers.filter(t=>{
      if(!t?.id||!t.sym||ids.has(t.id)||!['ATES','IKINCI_DALGA'].includes(t.ajan)||
         !ateslemeLib.tetikTaze({sym:t.sym,side:t.side,atesleme:t},now,t.px))return false;
      ids.add(t.id);
      const h=seen.get(t.id);
      return !h||(!['JEV_ONAY','JEV_BEKLE','JEV_GONDERILDI','GIRILDI'].includes(h.durum)&&
        (['KOMUTAN_SIRADA','KOMUTAN_MESGUL'].includes(h.neden)||now-h.at>=10000));
    }).sort((a,b)=>{
      const tried=t=>{const h=seen.get(t.id);return h?.triedAt349??(h?.durum==='ATLANDI'?h.at:0)};
      return tried(a)-tried(b)||a.at-b.at;
    }).slice(0,2);
  },
  validIgnition(cand,now,book){
    const t=cand.atesleme;
    if(!t)return cand.top3Agent!=='ATESLEME';
    if(!book||!(book.bid>0&&book.ask>=book.bid)||!t.id||t.side!==cand.side||t.sym!==cand.sym)return false;
    return !!ateslemeLib.tetikTaze({side:cand.side,sym:cand.sym,
      atesleme:{...t,px:t.tespitPx,at:t.tespitAt}},now,(book.bid+book.ask)/2);
  },
  bias(side,p,now){
    const ratio=(w,ms)=>w?.reliable===true&&freshWindow347({...w,valid:true},now,ms)
      ?r4(side==='LONG'?w.buyRatio:1-w.buyRatio):null;
    const a=ratio(p?.kartalFlow30s,30000),b=ratio(p?.kartalFlow120s,120000);
    return {aligned30:a,aligned120:b,dualAgainst:a==null||b==null?null:a<=.18&&b<=.38};
  },
  shift(side,was,current,plan,pre,now){

    if(plan?.price>0&&plan.price===pre?.price&&pre.cleared===false&&
       plan.netAfterFeeR>0&&Number.isFinite(pre.netAfterFeeR)&&pre.netAfterFeeR<=0)return 'NET_ROOM_LOST';
    if(this.bias(side,current,now).dualAgainst&&
       !this.bias(side,was,was?.at??now).dualAgainst)return 'DUAL_AGAINST';
    return null;
  },
  early(l,now){
    if(!(l?.slPct>0)||l.partialDone||l.roiAvci||!(l.priceAt>0)||l.priceAt>now||now-l.priceAt>ERKEN_IPTAL.maxQuoteAgeMs)return null;
    return {cutR:r4(Math.min(ERKEN_IPTAL.maxCutR,Math.max(ERKEN_IPTAL.cutR,ERKEN_IPTAL.minCutPct/l.slPct))),
      onlyIfMfeBelowR:ERKEN_IPTAL.favR,mfeR:r4((finite(l.bestPct)||0)/l.slPct),at:l.priceAt};
  },
  advice(act,lot,group,at){
    if(lot&&group)lot.groupReview348={...group,at,choice:act.decision?.choice??null,effective:act.action,applied:false};
    return act;
  },
  clean(l,cut,why,verified){
    const exit=l.exitDecision348;
    return (Array.isArray(l.jevManageLog)?l.jevManageLog:[]).filter(x=>x&&(
      x.at<=cut||!!(verified&&why==='JEV_CIK'&&exit?.requestId&&x.requestId===exit.requestId&&
        x.at===exit.at&&x.isModelDecision===true&&x.action==='EXIT_NOW'))).slice(-5);
  },
  enrich(pair,sym,fallback,sample,now){
    const read=d=>d?.symbol&&d.symbol!==sym?null:this.oi(sym,{symbol:sym,
      sampleAt:d?.oi?.sampleAt??d?.bucketTimes?.oiDelta5m,fetchedAt:d?.oi?.fetchedAt??d?.asOf,
      delta5mPct:d?.oi?.delta5mPct,source:d?.oi?.source??d?.source??'ARCHIVE'},now);
    const a=read(pair.evidence),b=fallback?.symbol===sym?read(fallback):null;
    const best=[a,b,this.oi(sym,sample,now)].filter(Boolean).sort((x,y)=>y.sampleAt-x.sampleAt)[0];
    if(!best||best===a)return;
    const {sampleAt,fetchedAt,sampleAgeMs,delta5mPct,source}=best;
    const change={sampleAt,fetchedAt,sampleAgeMs,delta5mPct,source,valueLast:null,valueUsd:null};
    pair.evidence={...pair.evidence,oi:{...pair.evidence.oi,...change},bucketTimes:{...pair.evidence.bucketTimes,oiDelta5m:sampleAt}};
    pair.core={...pair.core,openInterest:{...pair.core.openInterest,...change},oiDelta5mPct:delta5mPct,bucketTimes:pair.evidence.bucketTimes};
  },
  depth(sym,book,live,at){
    return book?.symbol===sym&&book.at<=book.fetchedAt&&book.fetchedAt<=at&&at-book.at<=1000&&
      live?.bid===book.bid&&live.ask===book.ask?{...book,ageMs:at-book.at,scope:'SNAPSHOT_ONLY_NO_REFILL_PROOF'}:null;
  },
  view(evidence,kg,sym,book,live,at,plans){
    const p=evidence.sourceProvenance;
    const state=kg?.displayedLiquidity;
    const refill=state?.valid&&state.sequenceHealthy&&state.ageMs>=0&&state.ageMs<=1000?state.replenishment:null;
    const result={at,plans:plans.map(x=>x.side),depth5:this.depth(sym,book,live,at),
      oi:p.openInterest?.reliable===true,committee:p.committee?.status??null};
    for(const side of ['LONG','SHORT']){
      const bias=this.bias(side,p,at),b=evidence.reviewSeven?.[side]?.immediateBarrier;
      const matches=refill===(side==='LONG'?'BID':'ASK');
      result[side]={...bias,refillObserved:matches,netBlocked:b?.cleared===false&&Number.isFinite(b.netAfterFeeR)?b.netAfterFeeR<=0:null};
    }
    return result;
  },
  oi(sym,o,now){
    if(o?.symbol!==sym||![o.sampleAt,o.fetchedAt,o.delta5mPct].every(Number.isFinite)||
       o.sampleAt<=0||o.sampleAt>o.fetchedAt||o.fetchedAt>now||now-o.fetchedAt>60000||now-o.sampleAt>600000)return null;
    return {...o,sampleAgeMs:now-o.sampleAt};
  }
};
const r347={
  exchangeTime(row){
    return [row?.updateTime,row?.transactTime].map(Number).find(n=>Number.isSafeInteger(n)&&n>0)??null;
  },
  clockBounds(s,now,mono){
    if(!s||![s.sent,s.received,s.server,now].every(Number.isSafeInteger)||s.server<=0||
       !Number.isFinite(mono)||!Number.isFinite(s.mono)||mono<s.mono||
       s.received<s.sent||s.received-s.sent>800||now<s.received||now-s.received>60000||
       Math.abs(now-s.received-(mono-s.mono))>100||Math.abs(s.server-s.sent)>5000)return null;
    return {sampleAt:s.received,serverMinusLocalMinMs:s.server-s.received,serverMinusLocalMaxMs:s.server-s.sent};
  },
  quotaEvent(lot,danger,now){
    const key=JSON.stringify([lot.jevRefereeCalls,lot.stopPhase,lot.lastJevRefereeState?.choice,
      [...new Set(danger?.signals||[])].sort(),Number.isFinite(danger?.curR)?Math.floor(danger.curR*5):null]);
    const prev=lot.quota347;
    const same=prev?.key===key&&now>=prev.lastAt&&now-prev.lastAt<60000;
    const seq=(prev?.seq||0)+(same?0:1);
    lot.quota347={key,seq,firstAt:same?prev.firstAt:now,lastAt:now,hits:(same?prev.hits:0)+1};
    return {event:seq,hits:lot.quota347.hits,firstAt:lot.quota347.firstAt,
      phase:lot.stopPhase??null,stop:lot.stopPx??lot.stop??null,stopIdPresent:lot.stopAlgoId!=null,
      previous:lot.lastJevRefereeState?.choice??null};
  },
  confirmed(raw,tf,at){
    const span=tf==='1m'?60000:tf==='3m'?180000:0;
    if(!span||!Array.isArray(raw)||raw.length<2)return false;
    const end=expectedFrameClose(tf,at),last=raw.at(-2),next=raw.at(-1);
    return Number(last?.[6])===end&&Number(last?.[0])===end+1-span&&
      Number(next?.[0])===end+1&&Number(next?.[6])===end+span&&
      [last,next].every(row=>{
        const [o,h,l,c]=row.slice(1,5).map(Number);
        return [o,h,l,c].every(n=>Number.isFinite(n)&&n>0)&&h>=Math.max(o,c)&&l<=Math.min(o,c);
      });
  },
  shift(side,prior,w,now){
    if(!freshWindow347(w,now)||prior?.reliable!==true||!(prior.trades>=5)||
      !Number.isFinite(prior.buyRatio)||!Number.isFinite(prior.sourceAt)||prior.sourceAt>=(w.sourceAt??w.tradeAt)||
      now-prior.sourceAt>30000||!Number.isFinite(w.moveBps))return false;
    const d=side==='LONG'?1:side==='SHORT'?-1:0;
    return (w.buyRatio-prior.buyRatio)*d<=-.22 && (w.buyRatio-.5)*d<0 &&
      w.moveBps*d < -Math.max(.5,Number(w.spreadBps)||0);
  },
  repeat(old,next){
    return !!old&&!next.retry&&old.key===next.key&&next.at>=old.at&&next.at-old.at<30000&&
      old.px>0&&next.px>0&&Math.abs(next.px/old.px-1)<.0005;
  },
  continuation(side,kg,now){
    const a=kg?.windows?.['30s'],b=kg?.windows?.['120s'];
    const expected=side==='LONG'?'BUY_PRICE_PROGRESS':'SELL_PRICE_PROGRESS';
    const valid=['LONG','SHORT'].includes(side)&&freshWindow347(a,now)&&freshWindow347(b,now,120000);
    return {at:now,canExecute:false,valid,aligned:valid&&a.state===expected&&b.state===expected,
      oldestAt:valid?Math.min(a.sourceAt??a.tradeAt,b.sourceAt??b.tradeAt):null,flow30:valid?a.state:null,flow120:valid?b.state:null};
  }
};
function parseSpartacusFrame(raw, observedAt, requestAt = observedAt) {
  const last = raw?.at(-1);
  const [open, high, low, close] = (last || []).slice(1, 5).map(Number);
  const validPrices = [open, high, low, close].every(v => Number.isFinite(v) && v > 0)
    && high >= Math.max(open, close) && low <= Math.min(open, close);
  return {
    // A row sampled before its close may arrive after it. Only trust closes before the request.
    candles: engine.parseKlines(raw, requestAt),
    observation: { observedAt, requestAt, forming: validPrices ? engine.formingCandle(raw, observedAt) : null }
  };
}

function parseSpartacusBookTicker(row, sym, receivedAt) {
  if (row?.symbol !== sym) return null;
  const bid = Number(row.bidPrice), ask = Number(row.askPrice);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask < bid) return null;
  const exchangeAt = Number(row.time);
  return {
    bid, ask, bq: Number(row.bidQty) || null, aq: Number(row.askQty) || null,
    exchangeAt: Number.isSafeInteger(exchangeAt) && exchangeAt > 0 ? exchangeAt : null, receivedAt
  };
}

const FRAME_MS = { '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };

function expectedFrameClose(tf, now) {
  const interval = ({'1m':60000,'3m':180000,'30m':1800000})[tf] || FRAME_MS[tf];
  return Math.floor(now / interval) * interval - 1;
}

// Use the last, post-committee Binance sample for both the plan and the JEV wire.
function shortFramePacket(frames, tf, now) {
  const missing = reason => ({ available:false, fresh:false, reason });
  const obs = frames?.observations?.[tf];
  const bars = normCandles(frames?.[tf]);
  const interval = tf === '1m' ? 60000 : tf === '3m' ? 180000 : 0;
  if (!interval || !Number.isSafeInteger(now) || !Array.isArray(bars) || bars.length < 52)
    return missing('SHORT_FRAME_MISSING');
  const end = expectedFrameClose(tf, now);
  if (!Number.isSafeInteger(obs?.requestAt) || !Number.isSafeInteger(obs?.observedAt)
      || obs.requestAt <= end || obs.observedAt < obs.requestAt || obs.observedAt > now
      || now - obs.observedAt > MAX_ARENA_TRIGGER_AGE_MS) return missing('SHORT_FRAME_SAMPLE_STALE');
  if (bars.some((b,i) => b?.closeTime !== end-(bars.length-1-i)*interval
    || b.openTime !== b.closeTime-interval+1
    || ![b.open,b.high,b.low,b.close].every(n=>Number.isFinite(n)&&n>0)
    || b.high < Math.max(b.close,b.open) || b.low > Math.min(b.close,b.open)))
    return missing('SHORT_FRAME_INVALID_OR_GAPPED');
  const frame = engine.structure(bars, tf);
  if (!frame.available || frame.asOf !== end || frame.closedCandle?.closeTime !== end)
    return missing('SHORT_FRAME_STRUCTURE');
  const forming = obs.forming?.openTime === end+1 && obs.forming.closeTime >= now ? obs.forming : null;
  return require('./jev-market-packet').framePacket({...frame, forming, source:'BINANCE',
    fresh:true, ageMs:now-obs.observedAt});
}

function arenaReviewSignal(original, current, now) {
  if (!original?.triggered || !isVerifiedFreshArenaTrigger(original.sym,current,now)
      || current.side !== original.side || current.agent !== original.agent
      || current.trigger !== original.trigger) return null;
  return current;
}

function spartacusFrameContext(frames, now) {
  return Object.fromEntries(Object.keys(FRAME_MS).map(tf => {
    const observed = frames?.observations?.[tf];
    const observedAt = observed?.observedAt ?? null;
    const lastClosedAt = normCandles(frames?.[tf])?.at(-1)?.closeTime ?? null;
    const expectedClosedAt = expectedFrameClose(tf, now);
    const forming = observed?.forming;
    return [tf, {
      observedAt,
      observationAgeMs: observedAt === null ? null : Math.max(0, now - observedAt),
      lastClosedAt,
      expectedClosedAt,
      closedStatus: lastClosedAt === null ? 'MISSING' : lastClosedAt === expectedClosedAt ? 'CURRENT' : 'STALE',
      forming: forming && forming.openTime <= now && now <= forming.closeTime ? forming : null
    }];
  }));
}

function evaluateCandidate({ sym, frames, ticker = null, cfg = DEFAULT_CFG, now = Date.now() } = {}) {
  const closed = tf => (normCandles(frames?.[tf]) || []).filter(c => c && Number.isFinite(c.closeTime) && c.closeTime < now);
  const k5 = closed('5m'), k15 = closed('15m'), k1h = closed('1h'), k4h = closed('4h');
  if (!sym || k15.length < 25) {
    return { ok: false, reason: 'SPARTACUS_FRAMES_INSUFFICIENT' };
  }
  const analyzed = {};
  for (const [tf, arr] of [['5m', k5], ['15m', k15], ['1h', k1h], ['4h', k4h]]) {
    if (Array.isArray(arr) && arr.length >= 20) { try { analyzed[tf] = engine.structure(arr, tf); } catch {} }
  }
  const last5 = k5.at(-1), last15 = k15.at(-1);
  const px = finite(ticker?.lastPrice) || finite(last15.close);
  if (!(px > 0)) return { ok: false, reason: 'SPARTACUS_PRICE_INVALID' };

  const trendOf = (tf, arr) => {
    const a = analyzed?.[tf];
    const b = String(a?.trend || a?.smcContext?.bias || a?.structure?.bias || '').toUpperCase();
    if (b.includes('BULL') || b.includes('UP')) return 'BULLISH';
    if (b.includes('BEAR') || b.includes('DOWN')) return 'BEARISH';
    // R2544.222 FIX: engine.structure() geri çekilmede fiyat EMA20 altına 1 tik sarktığında 'MIXED' döner;
    // EMA20/EMA50 ana yön rejimini koruyarak sağlıklı geri çekilme/SFP girişlerini kaçırma!
    const e20 = finite(a?.ema20), e50 = finite(a?.ema50), cl = finite(a?.close) ?? finite(arr?.[arr.length - 1]?.close);
    if (e20 > 0 && e50 > 0 && cl > 0) {
      if (e20 > e50 * 1.0005 && cl >= e50) return 'BULLISH';
      if (e20 < e50 * 0.9995 && cl <= e50) return 'BEARISH';
    }
    if (Array.isArray(arr) && arr.length >= 10) {
      const a0 = arr[arr.length - 10].close, a1 = arr[arr.length - 1].close;
      if (a1 > a0 * 1.004) return 'BULLISH'; if (a1 < a0 * 0.996) return 'BEARISH';
    }
    return 'NEUTRAL';
  };
  const bias = { m5: trendOf('5m', k5), m15: trendOf('15m', k15), h1: trendOf('1h', k1h), h4: trendOf('4h', k4h) };
  const fibo = (() => { try { return fiboLib.fiboZones(k15); } catch { return null; } })();
  const rsi15 = (() => { try { const r = engine.rsi(k15.map(c => c.close), 14); return finite(Array.isArray(r) ? r[r.length - 1] : r); } catch { return null; } })();
  const atr15 = (() => { try { const a = fiboLib.atrSeries(k15, 14); return finite(a[a.length - 1]); } catch { return null; } })();
  const atr15Pct = atr15 > 0 ? atr15 / px : 0.0056;
  const ro15 = analyzed?.['15m']?.readout;
  const humanChart = extractHumanChart(analyzed, fibo, px);

  // R2544.221 PA-CORE: gerçek alınmamış fraktal SFP + dealingRange konumu + önündeki ilk karşı likidite duvarı + preMove
  const sfpN = k5.length >= 60 ? 3 : 2;
  const sfpN15 = k15.length >= 60 ? 3 : 2;
  const dr5 = (() => { try { return paCore.dealingRange(k5, k5.length - 1, Math.min(96, k5.length), px); } catch { return { pos: 0.5 }; } })();
  const dr15 = (() => { try { return paCore.dealingRange(k15, k15.length - 1, Math.min(96, k15.length), px); } catch { return { pos: 0.5 }; } })();
  const sw5L = (() => { try { return paCore.sweeps(k5, k5.length - 1, 'LONG', { n: sfpN, within: 2 }); } catch { return []; } })();
  const sw5S = (() => { try { return paCore.sweeps(k5, k5.length - 1, 'SHORT', { n: sfpN, within: 2 }); } catch { return []; } })();
  const sw15L = (() => { try { return paCore.sweeps(k15, k15.length - 1, 'LONG', { n: sfpN15, within: 2 }); } catch { return []; } })();
  const sw15S = (() => { try { return paCore.sweeps(k15, k15.length - 1, 'SHORT', { n: sfpN15, within: 2 }); } catch { return []; } })();
  const nxtLiqL = (() => { try { return paCore.nextLiquidity(k15, k15.length - 1, 'LONG', px); } catch { return null; } })();
  const nxtLiqS = (() => { try { return paCore.nextLiquidity(k15, k15.length - 1, 'SHORT', px); } catch { return null; } })();
  const pm5 = analyzed?.['5m']?.preMove || null;
  humanChart.paCore = {
    range5PosPct: k5.length ? Math.round((dr5?.pos ?? 0.5) * 100) : null,
    range15PosPct: Math.round((dr15.pos ?? 0.5) * 100),
    sweeps5m: { long: sw5L.length, short: sw5S.length },
    sweeps15m: { long: sw15L.length, short: sw15S.length },
    nextLiqLong: nxtLiqL ? { price: rPx(nxtLiqL.price), touches: nxtLiqL.touches } : null,
    nextLiqShort: nxtLiqS ? { price: rPx(nxtLiqS.price), touches: nxtLiqS.touches } : null,
    preMove: pm5?.available ? { state: pm5.state, direction: pm5.direction, score: pm5.score, reasons: pm5.reasons?.slice(0, 4) || [] } : null
  };

  // 5m hacim/kurulum bağlamı, 15m kapalı mum kararın yapısal zemini.
  const avgVol5 = k5.slice(-21, -1).reduce((a, c) => a + (finite(c.volume) || 0), 0) / Math.max(1, k5.slice(-21, -1).length);
  const volRel5 = avgVol5 > 0 ? (finite(last5?.volume) || 0) / avgVol5 : null;

  const rng15 = Math.max(1e-12, last15.high - last15.low);
  const body15 = Math.abs(last15.close - last15.open) / rng15;
  const loWick15 = (Math.min(last15.open, last15.close) - last15.low) / rng15;
  const hiWick15 = (last15.high - Math.max(last15.open, last15.close)) / rng15;
  const avgVol15 = k15.slice(-21, -1).reduce((a, c) => a + (finite(c.volume) || 0), 0) / Math.max(1, k15.slice(-21, -1).length);
  const volRel15 = avgVol15 > 0 ? (finite(last15.volume) || 0) / avgVol15 : 1;

  // R2544.222: 1-2 mumluk kırılım + geri test kontrolü (dr5.pos çelişkisi kaldırıldı; yerine kırılan seviyeye yakınlık + trend + yönlü anti-chase!)
  const findBreakRetest = (arr, L, maxBarsAgo, retestTol, maxDistFromLvl) => {
    const end = arr.length - 1, last = arr[end];
    for (let k = 1; k <= maxBarsAgo; k++) {
      const bi = end - k;
      if (bi < 22) continue;
      const prior = arr.slice(bi - 20, bi);
      const lvl = L ? Math.max(...prior.map(c => c.high)) : Math.min(...prior.map(c => c.low));
      const brk = arr[bi];
      if (!(lvl > 0)) continue;
      const ok = L
        ? (brk.close > lvl && last.low <= lvl * (1 + retestTol) && last.close > lvl && px >= lvl && (px - lvl) / px <= maxDistFromLvl)
        : (brk.close < lvl && last.high >= lvl * (1 - retestTol) && last.close < lvl && px <= lvl && (lvl - px) / px <= maxDistFromLvl);
      if (ok) return { lvl, barsAgo: k };
    }
    return null;
  };

  // Her iki yönü bağımsız değerlendir (LONG + SHORT tam simetrik; kovalama ve duvar dibi girişi YASAK!)
  const candidates = [];
  const skipNotes = [];
  for (const side of ['LONG', 'SHORT']) {
    if (side === 'LONG' && !cfg.longEnabled) continue;
    if (side === 'SHORT' && !cfg.shortEnabled) continue;
    const L = side === 'LONG';
    const ro = ro15;
    const cg = (() => { try { return chartReadoutLib.locationChaseGate({ side, ownerTF: '15m', frames: analyzed, price: px }); } catch { return null; } })();
    const chase = cg?.ok === false ? 'HIGH' : String(ro?.stretch?.chaseRisk?.[side] || '').toUpperCase();
    const stretchState = String(ro?.stretch?.state || '').toUpperCase();
    const tr15Ok = L ? (bias.m15 === 'BULLISH') : (bias.m15 === 'BEARISH');
    const confirm15 = L ? (last15.close > last15.open) : (last15.close < last15.open);

    // KURULUM 1 (5.2 gün 20-coin kanıtı: +1.38R, %57 win, SHORT +14.3R): BREAK_RETEST_15M
    // 1-2 mum önce 15m Prior20 kırıldı → son 15m mum kırılan seviyeye geri test edip yakın mesafeden (<=%1.2) hacimle tuttu; 15m zirve/dip aşımı (dr15 > %88 / < %12) yasak!
    const br15LocOk = L ? (dr15.pos <= 0.88) : (dr15.pos >= 0.12);
    const br15Hit = (tr15Ok && br15LocOk && confirm15 && body15 >= 0.30 && volRel15 >= 1.00)
      ? findBreakRetest(k15, L, 2, 0.004, 0.012) : null;
    const breakRetest15 = !!br15Hit;

    const sfpHits15 = L ? sw15L : sw15S;
    const hasTrueSfp = sfpHits15.length > 0;
    const rejWick15 = L ? loWick15 : hiWick15;
    const strongRej15 = confirm15 && (rejWick15 >= 0.25 || (body15 >= 0.35 && volRel15 >= 1.05));
    const sfpLocOk = L ? dr15.pos <= 0.56 : dr15.pos >= 0.44;
    const sfpHit = tr15Ok && hasTrueSfp && strongRej15 && sfpLocOk;

    // KURULUM 4 (R2544.225 FIX): FIBO_OB_SFP_CONFLUENCE — 15m bölge disiplini (L<=%62, S>=%38) + gerçek red fitili (>=%22; USAR fitil %0 / 15m:%80 girişini engeller!)
    const obNear = humanChart.orderBlocks.some(o => o.tf === '15m' && o.near && !o.broken && (L ? o.side === 'BULL' : o.side === 'BEAR'));
    const fvgNear = humanChart.fvg.some(g => g.tf === '15m' && g.near && (L ? g.side === 'BULL' : g.side === 'BEAR'));
    const tlNear = humanChart.trendLines.some(t => t.tf === '15m' && t.active && Math.abs(t.distancePct ?? 99) <= 0.7 && (L ? /SUPPORT|BULL/i.test(t.kind) : /RESIST|BEAR/i.test(t.kind)));
    const inOte = L ? (humanChart.fiboOte.inLongOte === true) : (humanChart.fiboOte.inShortOte === true);
    const zoneConfluence = obNear || fvgNear || inOte || tlNear;
    const zoneLocOk = L ? dr15.pos <= 0.62 : dr15.pos >= 0.38;
    const zoneTrigger = rejWick15 >= 0.22 && (hasTrueSfp || (rejWick15 >= 0.35 && body15 >= 0.25 && volRel15 >= 1.15));
    const confluenceHit = zoneConfluence && zoneLocOk && zoneTrigger && confirm15 && tr15Ok;
    const setup = breakRetest15 ? 'BREAK_RETEST_15M' : (sfpHit ? 'SWEEP_RECLAIM' : (confluenceHit ? 'FIBO_OB_SFP_CONFLUENCE' : null));
    if (!setup) continue;

    // Yapısal stop (kırılım/süpürme fitilinin arkası; max %2.6 ile marj koruması)
    let rawStopPx;
    if (setup === 'BREAK_RETEST_15M') {
      rawStopPx = L ? Math.min(last15.low, br15Hit.lvl) * 0.998 : Math.max(last15.high, br15Hit.lvl) * 1.002;
    } else if (setup === 'SWEEP_RECLAIM') {
      const swExt = sfpHits15.at(-1).extreme;
      rawStopPx = L ? Math.min(swExt, last15.low) * 0.9985 : Math.max(swExt, last15.high) * 1.0015;
    } else {
      rawStopPx = L ? last15.low * 0.9985 : last15.high * 1.0015;
    }
    const rawStopPct = (L ? px - rawStopPx : rawStopPx - px) / px;
    const stopPct = Math.max(rawStopPct, atr15Pct * 1.1, cfg.minStopPct);
    if (!(rawStopPct > 0) || stopPct > cfg.maxStopPct) { skipNotes.push('YAPISAL_STOP_SINIR'); continue; }
    const stopPx = L ? px * (1 - stopPct) : px * (1 + stopPct);

    // 2) ÖNÜNDEKİ LİKİDİTE DUVARI MESAFE KALKANI (pa-core.js nextLiquidity >= 1.5R — duvar dibinde giriş YASAK!)
    const nxtPool = L ? nxtLiqL : nxtLiqS;
    const nextLiqPx = nxtPool ? rPx(nxtPool.price) : null;
    const nextLiqR = nxtPool ? r2(Math.abs(nxtPool.price - px) / (px * stopPct)) : null;
    const minRoom = finite(cfg.minLiqRoomR) ?? DEFAULT_CFG.minLiqRoomR;
    if (nextLiqR !== null && nextLiqR < minRoom) { skipNotes.push(`DUVAR_YAKIN (${nextLiqR}R)`); continue; }

    // Hedef: bir sonraki likidite havuzunun hemen önü (veya en az minRR)
    const poolTargetPct = nxtPool ? Math.abs(paCore.targetBeforePool(nxtPool, side, 0.001) - px) / px : null;
    const targetPct = poolTargetPct && poolTargetPct >= stopPct * 1.6 && poolTargetPct <= stopPct * 4 ? poolTargetPct : stopPct * cfg.minRR;
    const targetPx = L ? px * (1 + targetPct) : px * (1 - targetPct);

    // Kaldıraç güvenlik kontrolü: tasfiye her zaman stoptan sonra
    const levSafe = safeLeverage(cfg.leverage, stopPct, Math.max(25, cfg.leverage));
    if (!levSafe) { skipNotes.push('KALDIRAC_SINIR'); continue; }

    let score = 55;
    if (setup === 'SWEEP_RECLAIM') score += 19;
    if (setup === 'BREAK_RETEST_15M') score += 17;
    if (setup === 'FIBO_OB_SFP_CONFLUENCE') score += 13;
    if (hasTrueSfp) score += 8;
    if (obNear || fvgNear) score += 7;
    if (inOte) score += 7;
    if (tlNear) score += 5;
    if (nextLiqR === null || nextLiqR >= 2.5) score += 6;
    if (pm5?.available && pm5.direction === side && pm5.score >= 45) score += 5;

    const tags = [];
    if (setup === 'BREAK_RETEST_15M') tags.push(`15m S/R kırılım-geri test (seviye ${rPx(br15Hit.lvl)}, hacim ${r2(volRel15)}x)`);
    else if (setup === 'SWEEP_RECLAIM') tags.push(`15m fraktal SFP (${sfpHits15.length} süpürme, fitil %${Math.round(rejWick15 * 100)})`);
    else tags.push(`15m bölge birleşimi (${[obNear ? 'OB' : '', fvgNear ? 'FVG' : '', inOte ? 'Fibo OTE' : '', tlNear ? 'Trend' : ''].filter(Boolean).join('+')} + fitil %${Math.round(rejWick15 * 100)})`);
    tags.push(`15m aralık %${Math.round(dr15.pos * 100)}`);
    tags.push(nextLiqR !== null ? `önündeki likidite ${nextLiqR}R (${nextLiqPx})` : 'önü açık (yakın duvar yok)');
    const entryReasonTr = tags.join(' • ');

    candidates.push({
      sym, side, setup, score, px: rPx(px), stopPx: rPx(stopPx), targetPx: rPx(targetPx),
      stopPct: r4(stopPct), targetPct: r4(targetPct), rr: r2(targetPct / stopPct),
      nextLiqPx, nextLiqR, entryReasonTr,
      ownerTF: '15m', closedAt: last15.closeTime,
      closed15m: { open: last15.open, high: last15.high, low: last15.low, close: last15.close, volume: last15.volume },
      structure15m: {
        breakRetest: br15Hit ? { level: rPx(br15Hit.lvl), breakoutAt: k15.at(-1 - br15Hit.barsAgo).closeTime } : null,
        sweeps: sfpHits15.slice(-2).map(hit => ({
          level: rPx(hit.level), wick: rPx(hit.extreme),
          pivotAt: k15[hit.swingI].closeTime, sweptAt: k15[hit.at].closeTime
        })),
        zones: { obNear, fvgNear, inOte, trendLineNear: tlNear }
      },
      safeLev: levSafe, bias, rsi15: r2(rsi15), atrPct: r4(atr15Pct),
      tier: ticker?.tier || null, rank: ticker?.rank ?? null,
      radar: {
        change24Pct: finite(ticker?.priceChangePercent ?? undefined),
        quoteVolume24h: finite(ticker?.quoteVolume ?? undefined),
        range24Pct: finite(ticker?.rngPct ?? undefined),
        velocity: finite(ticker?.velocity ?? undefined), approach: ticker?.approach ?? null
      },
      relativeVolume: { m5: volRel5 === null ? null : r2(volRel5), m15: r2(volRel15) },
      humanChart,
      readout: { chase: chase || 'LOW', stretch: stretchState || 'NORMAL', squeeze: String(ro?.squeeze?.state || 'OFF').toUpperCase(), liquidity: hasTrueSfp ? 'TRUE_SFP_RECLAIMED' : (humanChart.liquidity?.lastSweep || 'NONE') }
    });
  }
  if (!candidates.length) {
    const skipReason = skipNotes[0] || (bias.m15 === 'NEUTRAL' ? 'TREND_YATAY' : 'KURULUM_BEKLENIYOR');
    return { ok: false, reason: 'SPARTACUS_NO_SETUP', skipReason, bias, rsi15: r2(rsi15), humanChart };
  }
  candidates.sort((a, b) => b.score - a.score);
  return { ok: true, best: candidates[0], all: candidates, humanChart };
}

function buildCommanderPlans({ sym, frames, book, cfg, uRow = null, now, blocked = {}, humanChart = null }) {
  const bars = (normCandles(frames?.['15m']) || []).filter(c => c.closeTime < now);
  const last = bars.at(-1);
  if (bars.length < 25 || last?.closeTime !== expectedFrameClose('15m', now)) return [];
  const atr = fiboLib.atrSeries(bars, 14).at(-1);
  const k5 = (normCandles(frames?.['5m']) || []).filter(c => c.closeTime < now);
  const k5Fresh = k5.length >= 20 && k5.at(-1)?.closeTime === expectedFrameClose('5m', now);
  const atr5 = k5.length >= 15 ? fiboLib.atrSeries(k5, 14).at(-1) : null;
  let lazyChart = humanChart;
  const getHumanChart = () => {
    if (lazyChart) return lazyChart;
    try {
      const a15 = engine.structure(bars, '15m');
      lazyChart = extractHumanChart({ '15m': a15 }, fiboLib.fiboZones(bars), book?.bid > 0 ? (book.bid + book.ask) / 2 : last.close);
    } catch { lazyChart = null; }
    return lazyChart;
  };
  const evaluateAnchor = (side, px, stopBasis, boundary, atrFloor) => {
    const long = side === 'LONG', direction = long ? 1 : -1;
    const rawRisk = direction * (px - boundary);
    if (!(px > 0 && rawRisk > 0)) return { ok: false, reason: 'INVALID_STOP_SIDE' };
    const stopPct = Math.max(rawRisk / px, atrFloor, cfg.minStopPct);
    const effectiveMaxStopPct = cfg.leverage >= 12 ? Math.min(cfg.maxStopPct, 0.24 / cfg.leverage) : cfg.maxStopPct;
    const safeLev = safeLeverage(cfg.leverage, stopPct, cfg.leverage);
    if (!(stopPct <= cfg.maxStopPct)) return { ok: false, reason: 'STOP_OUT_OF_LIMITS' };
    if (safeLev !== cfg.leverage) return { ok: false, reason: 'PANEL_LEVERAGE_UNSAFE_FOR_STOP' };
    if (!(stopPct <= effectiveMaxStopPct)) return { ok: false, reason: 'STOP_OUT_OF_LIMITS' };
    const pool = paCore.nextLiquidity(bars, bars.length - 1, side, px);
    const nextLiqR = pool ? Math.abs(pool.price - px) / (px * stopPct) : null;
    if (nextLiqR !== null && nextLiqR < cfg.minLiqRoomR) return { ok: false, reason: 'INSUFFICIENT_LIQUIDITY_ROOM' };
    const targetPct = stopPct * cfg.minRR;
    const feeRt = cfg.entryMode === 'SMART_LIMIT' ? 0.0006 : 0.0012;
    return {
      ok: true,
      plan: {
        sym, side, setup: 'JEV_COMMANDER_15M', ownerTF: '15m', stopBasis, closedAt: last.closeTime, safeLev,
        px, stopPct, stopPx: px * (1 - direction * stopPct), targetPct, targetPx: px * (1 + direction * targetPct),
        feeR: r4(feeRt / stopPct),
        nextLiqPx: pool?.price ?? null, nextLiqR: nextLiqR === null ? null : r2(nextLiqR),
        entryReasonTr: 'JEV Komutan • ' + (stopBasis === '15M_CANDLE' ? 'kapanmış 15 dk yapısına dayalı emir geometrisi'
          : stopBasis === '15M_ZONE_STRUCTURE' ? '15 dk OB/FVG yapısal bölge stop geometrisi' : '5 dk 3-mum swing yapısal stop geometrisi')
      }
    };
  };
  const plans = [];
  for (const side of ['LONG', 'SHORT']) {
    const long = side === 'LONG';
    if (long ? !cfg.longEnabled : !cfg.shortEnabled) { blocked[side] = 'OFFICE_DIRECTION_DISABLED'; continue; }
    if (!long && (uRow?.approach === 'ERKEN_TOP3_ATESLEME' || uRow?.approach === 'SIKISMA_PATLAMA_ADAYI')) {
      blocked.SHORT = 'EARLY_IGNITION_LONG_ONLY';
      continue;
    }
    const px = long ? book?.ask : book?.bid;
    const primaryBoundary = long ? last.low * 0.9985 : last.high * 1.0015;
    const primaryAtrFloor = atr > 0 && px > 0 ? atr * 1.1 / px : 0;
    const primary = evaluateAnchor(side, px, '15M_CANDLE', primaryBoundary, primaryAtrFloor);
    if (primary.reason === 'PANEL_LEVERAGE_UNSAFE_FOR_STOP') { blocked[side] = primary.reason; continue; }

    let selected = null, lastReason = primary.reason || null;
    const atr5Floor = atr5 > 0 && px > 0 ? (atr5 * 1.15) / px : cfg.minStopPct;
    const hc = getHumanChart();
    if (hc && px > 0) {
      const zoneEdges = [];
      for (const o of Array.isArray(hc.orderBlocks) ? hc.orderBlocks : []) {
        if (o?.tf !== '15m' || o.broken) continue;
        if (long && o.side === 'BULL' && o.low > 0 && o.low < px) zoneEdges.push(o.low * 0.9988);
        if (!long && o.side === 'BEAR' && o.high > px) zoneEdges.push(o.high * 1.0012);
      }
      for (const g of Array.isArray(hc.fvg) ? hc.fvg : []) {
        if (g?.tf !== '15m') continue;
        if (long && g.side === 'BULL' && g.low > 0 && g.low < px) zoneEdges.push(g.low * 0.9988);
        if (!long && g.side === 'BEAR' && g.high > px) zoneEdges.push(g.high * 1.0012);
      }
      zoneEdges.sort((a, b) => Math.abs(px - a) - Math.abs(px - b));
      for (const edge of zoneEdges) {
        const res = evaluateAnchor(side, px, '15M_ZONE_STRUCTURE', edge, atr5Floor);
        if (res.ok) { selected = res.plan; break; }
        lastReason = res.reason;
      }
    }
    if (!selected && k5Fresh && px > 0) {
      const tail3 = k5.slice(-3);
      let swingBoundary = long ? Math.min(...tail3.map(c => c.low)) * 0.9985 : Math.max(...tail3.map(c => c.high)) * 1.0015;
      let usedRaidAnchor = false;
      if (k5.length >= 7) {
        const last5 = k5.at(-1), p6 = k5.slice(-7, -1);
        const p6Low = Math.min(...p6.map(c => c.low)), p6High = Math.max(...p6.map(c => c.high));
        const rng5 = Math.max(1e-12, last5.high - last5.low);
        const lowerWick = (Math.min(last5.open, last5.close) - last5.low) / rng5;
        const upperWick = (last5.high - Math.max(last5.open, last5.close)) / rng5;
        if (long && last5.low < p6Low * 0.9995 && last5.close > p6Low && lowerWick >= 0.38) {
          const raidStop = last5.low * 0.9988;
          if (raidStop > swingBoundary && raidStop < px) { swingBoundary = raidStop; usedRaidAnchor = true; }
        } else if (!long && last5.high > p6High * 1.0005 && last5.close < p6High && upperWick >= 0.38) {
          const raidStop = last5.high * 1.0012;
          if (raidStop < swingBoundary && raidStop > px) { swingBoundary = raidStop; usedRaidAnchor = true; }
        }
      }
      const swingRes = evaluateAnchor(side, px, '5M_SWING_3BAR', swingBoundary, atr5 > 0 ? (atr5 * 1.20) / px : cfg.minStopPct);
      if (swingRes.ok) {
        selected = swingRes.plan;
        if (usedRaidAnchor) selected.entryReasonTr += ' • 🎯 Avcı Avcısı Likidite Avı Dönüşü';
      }
      else lastReason = swingRes.reason;
    }
    if (!selected && !k5Fresh && primary.ok) selected = primary.plan;
    if (selected) plans.push(selected);
    else blocked[side] = (lastReason === 'PANEL_LEVERAGE_UNSAFE_FOR_STOP' ? lastReason : (lastReason || primary.reason));
  }
  return plans;
}

function computeTop3MaxSafeLeverage(stopPct, bracketMaxLev = null, { maxRiskFrac = 0.21, liqBufferPct = 0.018 } = {}) {
  const sp = finite(stopPct);
  if (!(sp > 0)) return null;
  const liqSafeCap = Math.min(75, Math.floor(1 / (sp + (finite(liqBufferPct) ?? 0.018))));
  const riskFrac = finite(maxRiskFrac);
  const riskSafeCap = riskFrac !== null && riskFrac > 0 ? Math.min(75, Math.floor(riskFrac / sp)) : 75;
  const cap = Math.min(liqSafeCap, riskSafeCap);
  if (cap < 5) return null;
  const bMax = finite(bracketMaxLev);
  if (bMax !== null && bMax > 0) return Math.max(5, Math.min(cap, Math.floor(bMax)));
  return cap;
}
// R2544.274 — kullanıcı kuralı (CLAUDE.md 0.2): Top-3 kaldıracı EN AZ 10x. R2544.253'ün "1R ≤ marjın %21'i" tavanı yalnız 10x'in ÜSTÜNÜ sınırlar;
// stop %2,1'den genişken kaldıracı 10x altına indirmez (08.12 ZETA 9x). 10x'te tasfiye stopa yakınsa (likidasyon tamponu %1,8 dahil) null → işlem açılmaz.
const TOP3_LEV_FLOOR = 10;
function top3FloorLeverage(stopPct) {
  const sp = finite(stopPct);
  if (!(sp > 0)) return null;
  const liqOnly = computeTop3MaxSafeLeverage(sp, null, { maxRiskFrac: 0 });
  if (!(liqOnly >= TOP3_LEV_FLOOR)) return null;
  return Math.min(liqOnly, Math.max(TOP3_LEV_FLOOR, computeTop3MaxSafeLeverage(sp) || 0));
}
// R2544.324 KAYMA PAYI (16.12 BASED LONG: aday 17x, giriş anında fiyat stopa yaklaşınca stop %0,89'a daraldı ve %21 risk tavanı 23x verdi;
// 11:55:05'te tek satış emri defteri 1 ms'de stopun %1 altına süpürdü, dolum −2,25R / −15,23 $). Giriş anında Top-3 kaldıracının
// risk tavanı stop mesafesine %0,3 kayma payı eklenerek hesaplanır: tavan = 0,21 / (stop + 0,003). 10x taban, tasfiye sınırı ve marj
// (kullanıcının rakamı) değişmez; yalnız dar stoplarda 10x üstü küçülür (stop ≥ %1,92'de eski formül zaten 10x: etkisiz). ROI AVCI kendi kaldıracıyla girer.
const KAYMA_PAYI = { surum: 'R2544.324', pay: 0.003 };
function top3GirisKaldiraci(stopPct, pay = KAYMA_PAYI.pay) {
  const sp = finite(stopPct);
  if (!(sp > 0)) return null;
  const liqOnly = computeTop3MaxSafeLeverage(sp, null, { maxRiskFrac: 0 });
  if (!(liqOnly >= TOP3_LEV_FLOOR)) return null;
  const p = finite(pay) > 0 ? finite(pay) : 0;
  const riskCap = computeTop3MaxSafeLeverage(sp + p, null, { liqBufferPct: 0 }) || 0; // yalnız %21 risk tavanı (tasfiye sınırı liqOnly'de)
  return Math.min(liqOnly, Math.max(TOP3_LEV_FLOOR, riskCap));
}

function detectTop3DistributionRegime({ uRow = null, px = null, humanChart = null, frames = null, now = Date.now() } = {}) {
  const high24 = finite(uRow?.high24 ?? uRow?.highPrice);
  const chg24 = finite(uRow?.chg24 ?? uRow?.priceChangePercent);
  const refPx = finite(px);
  const drawdownFromHigh24 = (high24 !== null && high24 > 0 && refPx !== null && refPx > 0 && refPx < high24)
    ? (high24 - refPx) / high24
    : 0;
  const swText = `${humanChart?.swingState?.m15 || ''} ${humanChart?.swingState?.m5 || ''} ${humanChart?.bos?.m15 || ''}`;
  const ema20Atr = finite(humanChart?.moneyZones?.ema20Atr);
  const chartBear = /BEAR|DOWN|LOWER_HIGH|LH|LL/i.test(swText) || (ema20Atr !== null && ema20Atr <= -0.25);
  const chartBull = /BULL|UP|HIGHER_LOW|HH|HL/i.test(swText) && (ema20Atr === null || ema20Atr >= 0);

  const k15 = (normCandles(frames?.['15m']) || []).filter(c => c.closeTime < now);
  let m15LowerHighs = false, m15ConfirmedDown = false, m15Reclaimed = false;
  if (k15.length >= 6) {
    const recent2Hi = Math.max(...k15.slice(-2).map(c => c.high));
    const prior4Hi = Math.max(...k15.slice(-6, -2).map(c => c.high));
    const avg12 = k15.slice(-12).reduce((s, c) => s + c.close, 0) / Math.min(12, k15.length);
    m15LowerHighs = recent2Hi < prior4Hi * 0.992 && (refPx ?? k15.at(-1).close) < avg12;
    m15ConfirmedDown = recent2Hi < prior4Hi && (refPx ?? k15.at(-1).close) < avg12 && k15.at(-1).close < k15.at(-4).close;
    m15Reclaimed = (refPx ?? k15.at(-1).close) > avg12 * 1.003 && k15.at(-1).close > k15.at(-4).close;
  }
  const k5 = (normCandles(frames?.['5m']) || []).filter(c => c.closeTime < now);
  let m5LowerHighs = false, m5ConfirmedDown = false;
  if (k5.length >= 8) {
    const recent3Hi = Math.max(...k5.slice(-3).map(c => c.high));
    const prior5Hi = Math.max(...k5.slice(-8, -3).map(c => c.high));
    const avg15 = k5.slice(-15).reduce((s, c) => s + c.close, 0) / Math.min(15, k5.length);
    m5LowerHighs = recent3Hi < prior5Hi * 0.994 && (refPx ?? k5.at(-1).close) < avg15;
    m5ConfirmedDown = recent3Hi < prior5Hi && (refPx ?? k5.at(-1).close) < avg15 && k5.at(-1).close < k5.at(-5).close;
  }
  const k1h = (normCandles(frames?.['1h']) || []).filter(c => c.closeTime < now);
  const k4h = (normCandles(frames?.['4h']) || []).filter(c => c.closeTime < now);
  const htfRocketUp = k1h.length >= 5 && k4h.length >= 3
    && k1h.at(-1).close > k1h.at(-5).close * 1.01
    && k4h.at(-1).close > k4h.at(-3).close * 1.01;
  const bearStructure = !chartBull && !m15Reclaimed && Boolean(chartBear || m15LowerHighs || m5LowerHighs || (m15ConfirmedDown && m5ConfirmedDown));
  const postBlowoffDistribution = drawdownFromHigh24 >= 0.08 && bearStructure && (!htfRocketUp || (m15ConfirmedDown && m5ConfirmedDown));
  return {
    postBlowoffDistribution,
    bearStructure,
    htfRocketUp,
    drawdownFromHigh24: r4(drawdownFromHigh24),
    high24,
    chg24
  };
}

function computeVolatilePulseKinematics({ snap = null, takerFlow = null, longFlow = null, shortFlow = null, deriv = null, latestLiq = null, frames = null, humanChart = null, book = null, uRow = null, now = Date.now() } = {}) {
  const ws = snap?.orderFlow?.windows || {};
  const tcFast = snap?.orderFlow?.tradeClock?.fast || null;
  const tf30 = takerFlow?.windows?.['30s'] || longFlow?.flow30s || shortFlow?.flow30s || null;
  const tf120 = takerFlow?.windows?.['120s'] || longFlow?.flow120s || shortFlow?.flow120s || null;

  const winImb = w => {
    if (!w || typeof w !== 'object') return null;
    const br = finite(w.buyRatio), sr = finite(w.sellRatio);
    if (br !== null && sr !== null) return clamp(br - sr, -1, 1);
    const bp = finite(w.buyPct);
    if (bp !== null) return clamp((2 * bp - 100) / 100, -1, 1);
    if (br !== null) return clamp(2 * br - 1, -1, 1);
    const bq = finite(w.buyQuote), sq = finite(w.sellQuote);
    if (bq !== null && sq !== null && bq + sq > 0) return clamp((bq - sq) / (bq + sq), -1, 1);
    return null;
  };
  const winBuyPct = w => {
    const imb = winImb(w);
    return imb === null ? null : r2((imb + 1) * 50);
  };
  const weightedMean = pairs => {
    let num = 0, den = 0;
    for (const [w, weight, targetTrades] of pairs) {
      const v = winImb(w);
      if (v === null) continue;
      const tr = finite(w?.trades);
      const sufficiency = tr === null ? 0.65 : clamp(Math.max(1, tr) / targetTrades, 0.15, 1);
      const effW = weight * sufficiency;
      num += v * effW;
      den += effW;
    }
    return den > 0 ? clamp(num / den, -1, 1) : null;
  };

  const w5 = ws['5s'] || null;
  const w15 = ws['15s'] || null;
  const w30 = ws['30s'] || tf30 || null;
  const w60 = ws['60s'] || null;
  const w120 = ws['120s'] || tf120 || null;
  const w3 = ws['3s'] || null;

  const fastVel = weightedMean([[w3, 0.16, 6], [w5, 0.28, 8], [w15, 0.36, 16], [tcFast, 0.20, 16]]);
  const flowVelocity = fastVel !== null ? r4(fastVel) : (winImb(w30) !== null ? r4(winImb(w30)) : null);
  const flowBaseline = weightedMean([[w30, 0.35, 24], [w60, 0.30, 36], [w120, 0.35, 60]]);
  const accelRefVel = (fastVel !== null && flowBaseline !== null)
    ? (fastVel - flowBaseline)
    : ((winImb(w30) !== null && winImb(w120) !== null) ? (winImb(w30) - winImb(w120)) : 0);
  const flowAccel = r4(clamp(accelRefVel, -2, 2));

  const l2 = snap?.localL2 || longFlow?.localL2 || shortFlow?.localL2 || null;
  const rawL2Ofi = finite(l2?.multiLevelOfi ?? l2?.ofi);
  const l2Bid = finite(l2?.bidNotional), l2Ask = finite(l2?.askNotional);
  const l2Scale = (l2Bid > 0 && l2Ask > 0)
    ? Math.max(4000, (l2Bid + l2Ask) * 0.18)
    : Math.max(4000, ((finite(longFlow?.l2DepthUsd ?? shortFlow?.l2DepthUsd) ?? 12500) * 2) * 0.18);
  const normL2Ofi = rawL2Ofi !== null ? Math.tanh(rawL2Ofi / l2Scale) : null;

  const l1w = snap?.level1Ofi?.windows?.['15s'] || snap?.level1Ofi?.windows?.['30s'] || snap?.level1Ofi?.windows?.['5s'] || null;
  const l1Net = finite(l1w?.netOfi), l1Abs = finite(l1w?.absOfi);
  const normL1Ofi = finite(l1w?.imbalance) !== null
    ? clamp(finite(l1w.imbalance), -1, 1)
    : (l1Net !== null && l1Abs > 0 ? clamp(l1Net / l1Abs, -1, 1) : null);

  const depthImb = finite(l2?.depthImbalance ?? l2?.depth ?? snap?.depth20Imbalance ?? longFlow?.depth20Imbalance ?? shortFlow?.depth20Imbalance);
  const mpBook = (book?.bid > 0 && book?.ask >= book.bid)
    ? computeMicropriceSignal(book, 'LONG')
    : (snap?.bid > 0 && snap?.ask >= snap.bid
      ? computeMicropriceSignal({ bid: snap.bid, ask: snap.ask, bq: snap?.bidQty ?? snap?.depthSoftContext?.bidTotalUsd, aq: snap?.askQty ?? snap?.depthSoftContext?.askTotalUsd }, 'LONG')
      : null);
  const microBps = finite(snap?.depthSoftContext?.micropriceBps ?? longFlow?.micropriceBps ?? shortFlow?.micropriceBps ?? mpBook?.shiftBps);
  const normMicro = microBps !== null ? Math.tanh(microBps / 2.5) : (finite(mpBook?.queueImb) !== null ? mpBook.queueImb : null);

  let ofiNum = 0, ofiDen = 0;
  for (const [val, wgt] of [[normL2Ofi, 0.35], [normL1Ofi, 0.30], [depthImb, 0.20], [normMicro, 0.15]]) {
    if (val === null) continue;
    ofiNum += val * wgt;
    ofiDen += wgt;
  }
  const ofiPressure = ofiDen > 0 ? r4(clamp(ofiNum / ofiDen, -1, 1)) : null;
  const hasMultiSensorStream = Boolean((w5 || w15) && (normL1Ofi !== null || normL2Ofi !== null || snap?.depthDynamics?.available));

  const noiseBps = Math.max(2.5, finite(snap?.orderFlow?.tradeClock?.noiseBps20) ?? 6.0);
  const fastMoveBps = finite(w15?.priceMoveBps ?? tcFast?.priceMoveBps ?? w30?.priceMoveBps) ?? 0;
  const vSign = Math.sign(flowVelocity || 0);
  const impactEfficiency = (flowVelocity !== null && Math.abs(flowVelocity) >= 0.08)
    ? r4(clamp((fastMoveBps / noiseBps) / (vSign * Math.max(Math.abs(flowVelocity), 0.10)), -3, 3))
    : null;

  const dynAbs = snap?.depthDynamics?.absorption?.available ? String(snap.depthDynamics.absorption.type || snap.depthDynamics.absorption.side || '').toUpperCase() : '';
  const bidAbsorb = dynAbs.includes('BID') || dynAbs.includes('SELL_AGGRESSION_ABSORBED') || hasSideAbsorption(longFlow?.absorption, 'BID') || hasSideAbsorption(shortFlow?.absorption, 'BID');
  const askAbsorb = dynAbs.includes('ASK') || dynAbs.includes('BUY_AGGRESSION_ABSORBED') || hasSideAbsorption(longFlow?.absorption, 'ASK') || hasSideAbsorption(shortFlow?.absorption, 'ASK');
  let absScore = 0;
  if (bidAbsorb) absScore += 0.55;
  if (askAbsorb) absScore -= 0.55;
  if ((flowVelocity ?? 0) <= -0.20 && fastMoveBps >= -1.5 && (ofiPressure ?? 0) >= 0.10) absScore += 0.35;
  if ((flowVelocity ?? 0) >= 0.20 && fastMoveBps <= 1.5 && (ofiPressure ?? 0) <= -0.10) absScore -= 0.35;
  const absorptionIndex = r4(clamp(absScore, -1, 1));

  const trades30 = finite(w30?.trades) ?? 0;
  const trades120 = finite(w120?.trades) ?? 0;
  const intensity = r2(clamp(finite(snap?.orderFlow?.tradeClock?.intensityRatio) ?? (trades120 >= 20 ? trades30 / Math.max(1, trades120 / 4) : 1.0), 0.4, 4.5));
  const zVelocity = r2((fastMoveBps / noiseBps) * Math.sqrt(intensity));

  let pmCombined = null;
  try {
    const k1Closed = (normCandles(frames?.['1m']) || []).filter(c => c && Number.isFinite(c.closeTime) && c.closeTime < now);
    const k5Closed = (normCandles(frames?.['5m']) || []).filter(c => c && Number.isFinite(c.closeTime) && c.closeTime < now);
    const pm1 = k1Closed.length >= 34 ? preMoveLib.preMoveSignal(k1Closed, { frame: '1m' }) : null;
    const pm5 = k5Closed.length >= 34 ? preMoveLib.preMoveSignal(k5Closed, { frame: '5m' }) : null;
    pmCombined = (pm1?.available || pm5?.available) ? preMoveLib.combinePreMove({ '1m': pm1, '5m': pm5 }) : null;
  } catch {}
  if (!pmCombined?.available && humanChart?.paCore?.preMove?.available) pmCombined = humanChart.paCore.preMove;

  const wsLongLiq = finite(snap?.observedLiquidations?.longLiquidatedQuote ?? latestLiq?.ws15m?.longQuote ?? latestLiq?.ws15m?.longUsd) ?? 0;
  const wsShortLiq = finite(snap?.observedLiquidations?.shortLiquidatedQuote ?? latestLiq?.ws15m?.shortQuote ?? latestLiq?.ws15m?.shortUsd) ?? 0;
  const liqBoostL = (wsLongLiq >= 4000 && bidAbsorb) ? 10 : 0;
  const liqBoostS = (wsShortLiq >= 4000 && askAbsorb) ? 10 : 0;

  const pmDirL = pmCombined?.available && pmCombined.direction === 'LONG' ? Math.round((pmCombined.score || 0) * 0.14) : 0;
  const pmDirS = pmCombined?.available && pmCombined.direction === 'SHORT' ? Math.round((pmCombined.score || 0) * 0.14) : 0;

  const rawLong = 50
    + (flowVelocity ?? 0) * 24
    + flowAccel * 16
    + (ofiPressure ?? 0) * 20
    + absorptionIndex * 18
    + clamp(zVelocity, -2, 2) * 5
    + pmDirL + liqBoostL;
  const rawShort = 50
    - (flowVelocity ?? 0) * 24
    - flowAccel * 16
    - (ofiPressure ?? 0) * 20
    - absorptionIndex * 18
    - clamp(zVelocity, -2, 2) * 5
    + pmDirS + liqBoostS;
  const longPulse = Math.round(clamp(rawLong, 0, 100));
  const shortPulse = Math.round(clamp(rawShort, 0, 100));

  let regime = 'BALANCED_FLOW';
  if ((flowVelocity ?? 0) >= 0.22 && flowAccel >= 0.06 && (ofiPressure ?? 0) >= 0.15 && (impactEfficiency ?? 0.8) >= 0.55 && !askAbsorb) {
    regime = 'IGNITION_VACUUM_LONG';
  } else if ((flowVelocity ?? 0) <= -0.22 && flowAccel <= -0.06 && (ofiPressure ?? 0) <= -0.15 && (impactEfficiency ?? 0.8) >= 0.55 && !bidAbsorb) {
    regime = 'IGNITION_VACUUM_SHORT';
  } else if ((absorptionIndex <= -0.45 || askAbsorb) && ((flowVelocity ?? 0) <= -0.16 || flowAccel <= -0.10 || (ofiPressure ?? 0) <= -0.16)) {
    regime = 'EXHAUSTION_REVERSAL_SHORT';
  } else if ((absorptionIndex >= 0.45 || bidAbsorb) && ((flowVelocity ?? 0) >= 0.16 || flowAccel >= 0.10 || (ofiPressure ?? 0) >= 0.16)) {
    regime = 'EXHAUSTION_REVERSAL_LONG';
  } else if (pmCombined?.available && (pmCombined.state === 'IGNITION' || (pmCombined.state === 'PRE_MOVE' && (pmCombined.score || 0) >= 62)) && pmCombined.direction !== 'BOTH') {
    regime = `PREMOVE_COIL_${pmCombined.direction}`;
  }

  const compactWindows = {};
  for (const [k, w] of [['5s', w5], ['15s', w15], ['30s', w30], ['120s', w120]]) {
    const bp = winBuyPct(w);
    const tr = finite(w?.trades);
    if (bp === null && !(tr > 0)) continue;
    compactWindows[k] = { buyPct: bp, moveBps: r2(finite(w?.priceMoveBps)), trades: tr ?? 0 };
  }
  const preMoveWire = pmCombined?.available ? { state: pmCombined.state, dir: pmCombined.direction, score: pmCombined.score, tfAgree: Boolean(pmCombined.tfAgreement) } : null;

  return {
    v: 'VPKE_V1',
    regime,
    hasMultiSensorStream,
    flowVelocity,
    flowAccel,
    ofiPressure,
    impactEfficiency,
    absorptionIndex,
    bidAbsorb,
    askAbsorb,
    zVelocity,
    intensity,
    noiseBps: r2(noiseBps),
    fastMoveBps: r2(fastMoveBps),
    longPulse,
    shortPulse,
    preMove: preMoveWire,
    windows: compactWindows,
    wire: {
      v: 'VPKE_V1',
      regime,
      flowVel: flowVelocity,
      flowAccel,
      ofiPressure,
      impactEta: impactEfficiency,
      absorbIdx: absorptionIndex,
      zVel: zVelocity,
      intensity,
      noiseBps: r2(noiseBps),
      longPulse,
      shortPulse,
      windows: compactWindows,
      ...(preMoveWire ? { preMove: preMoveWire } : {})
    }
  };
}

const MAX_ARENA_TRIGGER_AGE_MS = 15_000;
function isVerifiedFreshArenaTrigger(sym, arenaSignal, now = Date.now()) {
  if (!arenaSignal || arenaSignal.triggered !== true) return false;
  if (arenaSignal.side !== 'LONG' && arenaSignal.side !== 'SHORT') return false;
  if (typeof arenaSignal.agent !== 'string' || !arenaSignal.agent) return false;
  if (typeof arenaSignal.trigger !== 'string' || !arenaSignal.trigger) return false;
  const s = typeof sym === 'string' ? sym.trim().toUpperCase() : '';
  if (!s || arenaSignal.sym !== s) return false;
  if(arenaSignal.agent==='ATESLEME'&&!ateslemeLib.tetikTaze(arenaSignal,now,arenaSignal.atesleme?.px))return false;
  if (!Number.isFinite(arenaSignal.at) || !Number.isFinite(now)) return false;
  return arenaSignal.at <= now && (now - arenaSignal.at) <= MAX_ARENA_TRIGGER_AGE_MS;
}
function evaluateTop3ArenaSignal({ sym, uRow = null, snap = null, deriv = null, humanChart = null, frames = null, cfg = null, now = Date.now() } = {}) {
  const symNorm = typeof sym === 'string' && sym.trim() ? sym.trim().toUpperCase() : null;
  const evalAt = Number.isFinite(now) ? now : null;
  const rank = finite(uRow?.rank), chg24 = finite(uRow?.chg24 ?? uRow?.priceChangePercent);
  const empty = why => ({ sym: symNorm, at: evalAt, triggered: false, score: 0, side: null, agent: null, trigger: null, metrics: { rank, chg24 }, summaryTr: why });
  if (!sym || !(rank !== null && rank <= 3 && chg24 !== null && chg24 > 0)) return empty('Top-3 yükselen listesi dışında');
  if (!snap || (snap.available === false && !snap.orderFlow && !snap.bid)) return empty('Canlı akış ısınması bekleniyor');

  const ageMs = finite(snap.ageMs);
  if (ageMs !== null && ageMs > 12000) return empty('Canlı WebSocket verisi eski');

  const w30 = snap?.orderFlow?.windows?.['30s'] || null;
  const w3 = snap?.orderFlow?.windows?.['3s'] || null;
  const tc = snap?.orderFlow?.tradeClock || null;
  const buyRatio30s = finite(w30?.buyRatio ?? (finite(w30?.buyPct) !== null ? w30.buyPct / 100 : null));
  const sellRatio30s = finite(w30?.sellRatio ?? (buyRatio30s !== null ? 1 - buyRatio30s : null));
  const buyRatioFast = finite(tc?.fast?.buyRatio ?? w3?.buyRatio);
  const sellRatioFast = finite(tc?.fast?.sellRatio ?? w3?.sellRatio ?? (buyRatioFast !== null ? 1 - buyRatioFast : null));
  const priceMove30sBps = finite(w30?.priceMoveBps);
  const noise20 = finite(tc?.noiseBps20), fastMoveBps = finite(tc?.fast?.priceMoveBps);
  const zFast = noise20 > 0 && fastMoveBps !== null ? r2(fastMoveBps / noise20) : null;
  const intensity = finite(tc?.intensityRatio);
  const trades30s = finite(w30?.trades) ?? 0;

  const l2 = snap?.localL2 || null;
  const dyn = snap?.depthDynamics || null;
  const soft = snap?.depthSoftContext || null;
  const micropriceBps = finite(soft?.micropriceBps);
  const mp = snap?.bid > 0 && snap?.ask >= snap?.bid
    ? computeMicropriceSignal({ bid: snap.bid, ask: snap.ask, bq: snap?.bidQty ?? soft?.bidTotalUsd, aq: snap?.askQty ?? soft?.askTotalUsd }, 'LONG')
    : null;
  const queueImb = finite(l2?.depthImbalance) ?? finite(snap?.depth20Imbalance) ?? finite(mp?.queueImb);
  const absSide = dyn?.absorption?.available ? String(dyn.absorption.type || dyn.absorption.side || '').toUpperCase() : '';
  const bidAbsorb = absSide.includes('BID') || absSide.includes('SELL_AGGRESSION_ABSORBED');
  const askAbsorb = absSide.includes('ASK') || absSide.includes('BUY_AGGRESSION_ABSORBED');
  const wsLongLiq = finite(snap?.observedLiquidations?.longLiquidatedQuote) ?? 0;
  const wsShortLiq = finite(snap?.observedLiquidations?.shortLiquidatedQuote) ?? 0;
  const oiDelta = finite(deriv?.oi?.delta5mPct);
  const pa = humanChart?.paCore || {};
  const r5Top = scanRecentStopRaid(frames?.['5m'], now, { lookbackBars: 1, minWickFrac: 0.38 });
  const r15Top = scanRecentStopRaid(frames?.['15m'], now, { lookbackBars: 1, minWickFrac: 0.38 });
  const freshBullRaid = r5Top.bullRaid || r15Top.bullRaid;
  const freshBearRaid = r5Top.bearRaid || r15Top.bearRaid;
  const bullSweep = (pa.sweeps15m?.long || 0) > 0 || (pa.sweeps5m?.long || 0) > 0 || freshBullRaid;
  const bearSweep = (pa.sweeps15m?.short || 0) > 0 || (pa.sweeps5m?.short || 0) > 0 || freshBearRaid;
  const m15UpWick = finite(humanChart?.wicksAndTraps?.m15Candle?.upperWickPct) ?? 0;
  const nearBullZone = Boolean(humanChart?.fiboOte?.inLongOte || (humanChart?.orderBlocks || []).some(o => o.side === 'BULL' && o.near) || (humanChart?.fvg || []).some(g => g.side === 'BULL' && g.near));
  const nearBearZone = Boolean(humanChart?.fiboOte?.inShortOte || (humanChart?.orderBlocks || []).some(o => o.side === 'BEAR' && o.near) || (humanChart?.fvg || []).some(g => g.side === 'BEAR' && g.near));

  const liveMid = snap?.bid > 0 && snap?.ask >= snap.bid ? (snap.bid + snap.ask) / 2 : finite(snap?.bid ?? snap?.lastPrice);
  const dist = detectTop3DistributionRegime({ uRow, px: liveMid, humanChart, frames, now });
  const pulse = computeVolatilePulseKinematics({ snap, deriv, frames, humanChart, uRow, now });
  const distShortBonus = dist.postBlowoffDistribution ? 6 : 0;
  const allowIgnition = cfg ? cfg.top3IgnitionEnabled === true : true;
  let suppressedLongInDistribution = false;
  let suppressedIgnitionChase = false;

  const candidates = [];
  if (pulse.hasMultiSensorStream) {
    if (pulse.regime === 'IGNITION_VACUUM_LONG' && !dist.postBlowoffDistribution && (dist.high24 === null || !(dist.high24 > 0) || liveMid <= dist.high24 * 0.994)) {
      candidates.push({
        side: 'LONG', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'PULSE_VACUUM_LONG', priority: 2,
        kinematicBacked: true,
        score: Math.min(96, Math.round(74 + pulse.longPulse * 0.22)),
        summaryTr: `Top-#${rank} kinematik ivme vakumu (hız ${pulse.flowVelocity}, OFI ${pulse.ofiPressure ?? 0})`
      });
    }
    if (pulse.regime === 'IGNITION_VACUUM_SHORT' && (dist.bearStructure || dist.drawdownFromHigh24 >= 0.035)) {
      candidates.push({
        side: 'SHORT', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'PULSE_VACUUM_SHORT', priority: 2,
        kinematicBacked: true,
        score: Math.min(96, Math.round(74 + pulse.shortPulse * 0.22)),
        summaryTr: `Top-#${rank} aşağı kinematik vakum kırılımı (hız ${pulse.flowVelocity}, OFI ${pulse.ofiPressure ?? 0})`
      });
    }
    if (chg24 >= 18 && pulse.regime === 'EXHAUSTION_REVERSAL_SHORT' && (sellRatio30s ?? 0) >= 0.56 && (pulse.flowAccel <= -0.08 || (pulse.ofiPressure ?? 0) <= -0.18)) {
      candidates.push({
        side: 'SHORT', agent: 'TOP3_LIQ_SWEEP_REVERSAL', trigger: 'CLIMAX_EXHAUSTION_SHORT', priority: 3,
        kinematicBacked: true,
        score: Math.min(98, Math.round(76 + pulse.shortPulse * 0.20)),
        summaryTr: `Top-#${rank} anlık alıcı tükenişi + emilim dönüşü (ivme ${pulse.flowAccel}, OFI ${pulse.ofiPressure ?? 0})`
      });
    }
    if (pulse.regime === 'EXHAUSTION_REVERSAL_LONG' && (buyRatio30s ?? 0) >= 0.56 && (pulse.flowAccel >= 0.08 || (pulse.ofiPressure ?? 0) >= 0.18)) {
      candidates.push({
        side: 'LONG', agent: 'TOP3_LIQ_SWEEP_REVERSAL', trigger: 'CLIMAX_EXHAUSTION_LONG', priority: 3,
        kinematicBacked: true,
        score: Math.min(98, Math.round(76 + pulse.longPulse * 0.20)),
        summaryTr: `Top-#${rank} anlık satıcı tükenişi + dip emilimi (ivme +${pulse.flowAccel}, OFI +${pulse.ofiPressure ?? 0})`
      });
    }
  }
  if ((buyRatio30s ?? 0) >= 0.59 && (buyRatioFast ?? buyRatio30s ?? 0) >= 0.57 && ((priceMove30sBps ?? 0) >= 16 || (zFast ?? 0) >= 1.5) && ((intensity ?? 0) >= 1.25 || trades30s >= 25)) {
    if (!allowIgnition) {
      suppressedIgnitionChase = true;
    } else if (dist.postBlowoffDistribution && (dist.bearStructure || (oiDelta ?? 0) < 0.30 || (buyRatio30s ?? 0) < 0.66 || (priceMove30sBps ?? 0) < 28)) {
      suppressedLongInDistribution = true;
    } else {
      const bonus = ((buyRatio30s - 0.59) * 80) + Math.min(12, Math.max(0, ((priceMove30sBps ?? 16) - 16) * 0.4)) + ((oiDelta ?? 0) >= 0.2 ? 6 : 0) + (bidAbsorb ? 5 : 0);
      candidates.push({ side: 'LONG', agent: 'TOP3_IGNITION_BREAKOUT', trigger: 'IGNITION_LONG', priority: 2, score: Math.min(98, Math.round(70 + bonus)), summaryTr: `Top-#${rank} canlı alıcı ateşlemesi (%${Math.round(buyRatio30s * 100)} alım, ${priceMove30sBps ?? 0} bps)` });
    }
  }
  if ((sellRatio30s ?? 0) >= 0.59 && (sellRatioFast ?? sellRatio30s ?? 0) >= 0.57 && ((priceMove30sBps ?? 0) <= -16 || (zFast ?? 0) <= -1.5) && ((intensity ?? 0) >= 1.25 || trades30s >= 25)) {
    if (!allowIgnition) {
      suppressedIgnitionChase = true;
    } else {
      const bonus = ((sellRatio30s - 0.59) * 80) + Math.min(12, Math.max(0, (Math.abs(priceMove30sBps ?? -16) - 16) * 0.4)) + (askAbsorb ? 5 : 0) + distShortBonus;
      candidates.push({ side: 'SHORT', agent: 'TOP3_IGNITION_BREAKOUT', trigger: 'IGNITION_SHORT', priority: 2, score: Math.min(98, Math.round(70 + bonus)), summaryTr: `Top-#${rank} canlı satıcı kırılımı (%${Math.round(sellRatio30s * 100)} satış, ${priceMove30sBps ?? 0} bps)` });
    }
  }
  if ((wsLongLiq >= 4000 || bullSweep) && (buyRatio30s ?? 0) >= 0.56 && (priceMove30sBps === null || priceMove30sBps >= 4) && (bidAbsorb || (queueImb ?? 0) >= 0.24)) {
    const allowDistSweepLong = freshBullRaid && nearBullZone && (bidAbsorb || wsLongLiq >= 4000) && (buyRatio30s ?? 0) >= 0.58;
    if (dist.postBlowoffDistribution && !allowDistSweepLong) {
      suppressedLongInDistribution = true;
    } else {
      const bonus = (wsLongLiq >= 4000 ? 8 : 0) + (bidAbsorb ? 8 : 0) + ((buyRatio30s ?? 0) >= 0.60 ? 6 : 0);
      candidates.push({ side: 'LONG', agent: 'TOP3_LIQ_SWEEP_REVERSAL', trigger: 'SWEEP_REVERSAL_LONG', priority: 3, freshRaidReclaim: Boolean(freshBullRaid && nearBullZone), score: Math.min(98, Math.round(74 + bonus)), summaryTr: `Top-#${rank} likidite süpürme dönüşü + alış emilimi` });
    }
  }
  if (((wsShortLiq >= 4000 || bearSweep || (chg24 >= 25 && m15UpWick >= 42))
      && (sellRatio30s ?? 0) >= 0.58
      && (priceMove30sBps === null || priceMove30sBps <= -6)
      && (askAbsorb || ((oiDelta ?? 0) <= -0.18 && (bearSweep || m15UpWick >= 45))))
      || (freshBearRaid && (sellRatio30s ?? 0) >= 0.56 && (priceMove30sBps === null || priceMove30sBps <= -4))) {
    const bonus = (wsShortLiq >= 4000 ? 8 : 0) + (askAbsorb ? 8 : 0) + ((oiDelta ?? 0) <= -0.25 ? 6 : 0) + distShortBonus;
    candidates.push({ side: 'SHORT', agent: 'TOP3_LIQ_SWEEP_REVERSAL', trigger: 'SWEEP_REVERSAL_SHORT', priority: 3, score: Math.min(98, Math.round(74 + bonus)), summaryTr: `Top-#${rank} tepe likidite tuzağı / fitil reddi dönüşü` });
  }
  if (nearBullZone && (buyRatio30s ?? 0) >= 0.57 && (micropriceBps === null || micropriceBps >= 0) && !(sellRatioFast !== null && sellRatioFast >= 0.62)) {
    if (dist.postBlowoffDistribution) {
      suppressedLongInDistribution = true;
    } else {
      const bonus = ((buyRatio30s - 0.57) * 60) + (bidAbsorb ? 6 : 0);
      candidates.push({ side: 'LONG', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'PULLBACK_LONG', priority: 1, score: Math.min(94, Math.round(70 + bonus)), summaryTr: `Top-#${rank} yapısal talep bölgesinden devam ateşlemesi` });
    }
  } else {
    const k5Closed = (normCandles(frames?.['5m']) || []).filter(c => c && Number.isFinite(c.closeTime) && c.closeTime < now);
    const k15Closed = (normCandles(frames?.['15m']) || []).filter(c => c && Number.isFinite(c.closeTime) && c.closeTime < now);
    const avg5Close8 = k5Closed.length >= 8 ? (k5Closed.slice(-8).reduce((s, c) => s + c.close, 0) / 8) : null;
    const staircaseBullContinuation = !nearBullZone
      && !nearBearZone
      && !dist.postBlowoffDistribution
      && !dist.bearStructure
      && m15UpWick < 42
      && k5Closed.length >= 6 && k15Closed.length >= 4
      && k15Closed.at(-1).close > k15Closed.at(-3).close * 1.004
      && Math.min(...k5Closed.slice(-2).map(c => c.low)) > Math.min(...k5Closed.slice(-5, -2).map(c => c.low)) * 1.001
      && liveMid > 0 && avg5Close8 !== null && liveMid >= avg5Close8 * 0.996
      && (dist.high24 === null || !(dist.high24 > 0) || liveMid <= dist.high24 * 0.9965);
    if (staircaseBullContinuation && (buyRatio30s ?? 0) >= 0.57 && (micropriceBps === null || micropriceBps >= 0) && !(sellRatioFast !== null && sellRatioFast >= 0.62)) {
      const bonus = ((buyRatio30s - 0.57) * 60) + (bidAbsorb ? 6 : 0);
      candidates.push({ side: 'LONG', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'STAIRCASE_PULLBACK_LONG', priority: 1, score: Math.min(94, Math.round(71 + bonus)), summaryTr: `Top-#${rank} 5dk yükselen dip (merdiven) devam teyidi` });
    }
  }
  const allowPullbackShort = dist.postBlowoffDistribution && dist.bearStructure;
  if (allowPullbackShort && !r5Top.bullRaid && (nearBearZone || (dist.postBlowoffDistribution && ((priceMove30sBps ?? 0) <= -10 || (queueImb ?? 0) <= -0.15 || askAbsorb))) && (sellRatio30s ?? 0) >= 0.56 && (micropriceBps === null || micropriceBps <= 0)) {
    const bonus = ((sellRatio30s - 0.56) * 60) + (askAbsorb ? 6 : 0) + distShortBonus;
    const msg = nearBearZone
      ? `Top-#${rank} arz bölgesinden satış devamı`
      : `Top-#${rank} zirveden -%${Math.round(dist.drawdownFromHigh24 * 100)} dağıtım kırılımı / satış devamı`;
    candidates.push({ side: 'SHORT', agent: 'TOP3_PULLBACK_CONTINUATION', trigger: 'PULLBACK_SHORT', priority: 1, score: Math.min(98, Math.round(70 + bonus)), summaryTr: msg });
  }

  candidates.sort((a, b) => (b.score - a.score) || (b.priority - a.priority));
  const best = candidates[0] || null;
  const metrics = { rank, chg24, buyRatio30s: r4(buyRatio30s), sellRatio30s: r4(sellRatio30s), priceMove30sBps: r2(priceMove30sBps), zFast, intensity: r2(intensity), trades30s, queueImb: r4(queueImb), wsLongLiq: r2(wsLongLiq), wsShortLiq: r2(wsShortLiq), oiDelta, drawdownFromHigh24: dist.drawdownFromHigh24, postBlowoffDistribution: dist.postBlowoffDistribution };
  if (!best || best.score < 68) {
    const watchSummary = suppressedLongInDistribution
      ? `Top-#${rank} zirveden -%${Math.round(dist.drawdownFromHigh24 * 100)} dağıtım trendinde (bıçak-tutma LONG engellendi, SHORT izleniyor)`
      : (suppressedIgnitionChase
        ? `Top-#${rank} tepe/dip kırılım kovalaması kapalı — geri çekilme (Pullback) veya likidite süpürmesi bekleniyor`
        : `Top-#${rank} izleniyor (anlık eşik bekleniyor)`);
    return { sym: symNorm, at: evalAt, triggered: false, score: best?.score ?? 0, side: best?.side ?? null, agent: best?.agent ?? null, trigger: null, metrics, summaryTr: watchSummary };
  }
  return { sym: symNorm, at: evalAt, triggered: true, score: best.score, side: best.side, agent: best.agent, trigger: best.trigger, freshRaidReclaim: Boolean(best.freshRaidReclaim), kinematicBacked: Boolean(best.kinematicBacked), pulseRegime: pulse.regime, metrics, summaryTr: best.summaryTr };
}

// R2544.315 ROI AVCI planı: stop iğnenin ötesinde (mutlak yapı), kaldıraç ROI motorundan, çıkış 3 kademeli merdiven. Yalnız sinyalin yönü.
function buildRoiAvciPlan({ sym, book, cfg, arenaSignal, closedAt, blocked = {} } = {}) {
  const side = arenaSignal?.side, long = side === 'LONG', roi = arenaSignal?.roi;
  if (!roi || (side !== 'LONG' && side !== 'SHORT')) return [];
  if (long ? !cfg?.longEnabled : !cfg?.shortEnabled) { blocked[side] = 'OFFICE_DIRECTION_DISABLED'; return []; }
  const px = long ? finite(book?.ask) : finite(book?.bid);
  const rp = roiAvciLib.planHesapla({ side, px, ignePx: roi.ignePx, a60: roi.a60, sigma5: roi.sigma5, atr1: roi.atr1, cift: roi.cift });
  if (!rp.ok) { blocked[side] = 'ROI_' + rp.neden; return []; }
  const k3 = rp.kademeler[2];
  return [{
    sym, side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, top3Agent: 'ROI_AVCI', top3Trigger: arenaSignal.trigger,
    ownerTF: '1m', stopBasis: 'ROI_IGNE_YAPISAL', closedAt, safeLev: rp.L,
    px, stopPct: rp.ds, stopPx: rp.stopPx, targetPct: k3.m, targetPx: k3.px,
    feeR: r4(0.0012 / rp.ds), nextLiqPx: null, nextLiqR: null,
    roiAvci: { surum: rp.surum, sweepId: roi.sweepId || null, L: rp.L, ds: rp.ds, Rs: rp.Rs, Rt: rp.Rt, cift: rp.cift, ignePx: roi.ignePx, seviye: roi.seviye, a60: roi.a60,
      supurmeSuresiSn: roi.supurmeSuresiSn ?? null, akisIslemSayisi: roi.akisIslemSayisi ?? null, golge: rp.golge || null, reaksiyon: roi.reaksiyon || null,
      kademeler: rp.kademeler.map(k => ({ adim: k.adim, roi: k.roi, m: k.m, pay: k.pay, px: k.px })), enUzunMs: rp.enUzunMs },
    entryReasonTr: 'ROI AVCI • ' + rp.ozetTr
  }];
}

// R2544.325 ATEŞLEME planı: yalnız tespitin yönü; stop 1 dk yapı + 1 dk ATR tabanı (%1,2–%3,3; yapı daha uzaksa tavan), hedef 4R,
// kaldıraç Top-3 ile aynı (10x taban + R2544.324 kayma payı openLot'ta). Gerekçe JEV paketine plan içinde gider (executablePlans).
function buildAteslemePlan({ sym, frames, timing1m = null, book, cfg, arenaSignal, closedAt, now, blocked = {} } = {}) {
  const side = arenaSignal?.side, long = side === 'LONG', t = arenaSignal?.atesleme;
  if (!t || (side !== 'LONG' && side !== 'SHORT')||arenaSignal.sym!==sym||
      !ateslemeLib.tetikTaze(arenaSignal,now,(book?.ask+book?.bid)/2)) return [];
  if (long ? !cfg?.longEnabled : !cfg?.shortEnabled) { blocked[side] = 'OFFICE_DIRECTION_DISABLED'; return []; }
  const px = long ? finite(book?.ask) : finite(book?.bid);
  if (!(px > 0)) { blocked[side] = 'SPARTACUS_BOOK_MISSING'; return []; }
  const k1 = (normCandles(timing1m ?? frames?.['1m']) || []).filter(c => c.closeTime < now);
  const p = ateslemeLib.planHesapla({ side, px, k1 });
  if (!p.ok) { blocked[side] = 'ATESLEME_' + p.neden; return []; }
  const safeLev = top3FloorLeverage(p.stopPct);
  if (!safeLev) { blocked[side] = 'TOP3_LEVERAGE_UNSAFE_FOR_STOP'; return []; }
  const ad = ateslemeLib.AJAN_AD[t.ajan] || t.ajan;
  return [{
    sym, side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, top3Agent: 'ATESLEME', top3Trigger: arenaSignal.trigger,
    ownerTF: '1m', stopBasis: p.stopBasis, closedAt, safeLev,
    px, stopPct: p.stopPct, stopPx: p.stopPx, targetPct: p.targetPct, targetPx: p.targetPx,
    feeR: r4(0.0012 / p.stopPct), nextLiqPx: null, nextLiqR: null,
    atesleme: { surum: ateslemeLib.ATESLEME.surum, id: t.id, sym, side, ajan: t.ajan, tespitAt: t.at, tespitPx: t.px, chg5: t.chg5, chg10: t.chg10, v5: t.v5, v10: t.v10,
      hacimKat: t.hacimKat, qv24: t.qv24, geriCekilme: t.geriCekilme ?? null, stopTavan: p.tavan, yapiPct: p.yapiPct, gerekceTr: t.gerekceTr },
    entryReasonTr: 'ATEŞLEME • ' + ad + ' • ' + t.gerekceTr + (p.tavan ? ' • stop tavanda %' + (p.stopPct * 100).toFixed(1) + ' (yapı daha uzak)' : '')
  }];
}

function buildTop3ArenaPlans({ sym, frames, timing1m = null, book, cfg, uRow = null, humanChart = null, arenaSignal = null, now, blocked = {} } = {}) {
  const k15 = (normCandles(frames?.['15m']) || []).filter(c => c.closeTime < now);
  const last = k15.at(-1);
  if (k15.length < 25 || last?.closeTime !== expectedFrameClose('15m', now)) return [];
  if (arenaSignal?.agent === 'ROI_AVCI') return buildRoiAvciPlan({ sym, book, cfg, arenaSignal, closedAt: last.closeTime, blocked }); // R2544.315
  if (arenaSignal?.agent === 'ATESLEME') return buildAteslemePlan({ sym, frames, timing1m, book, cfg, arenaSignal, closedAt: last.closeTime, now, blocked }); // R2544.325
  const atr15 = fiboLib.atrSeries(k15, 14).at(-1);
  const k5 = (normCandles(frames?.['5m']) || []).filter(c => c.closeTime < now);
  const atr5 = k5.length >= 15 ? fiboLib.atrSeries(k5, 14).at(-1) : null;
  const k1 = (normCandles(timing1m ?? frames?.['1m']) || []).filter(c => c.closeTime < now);
  const atr1 = k1.length >= 14 ? fiboLib.atrSeries(k1, 14).at(-1) : null;
  const top3MaxStopPct = Math.min(0.034, Math.max(finite(cfg?.maxStopPct) ?? 0.026, 0.032));
  const top3MinStopPct = 0.0120;
  const high24 = finite(uRow?.highPrice) ?? finite(uRow?.high24);
  const low24 = finite(uRow?.lowPrice) ?? finite(uRow?.low24);
  const chg24 = finite(uRow?.chg24 ?? uRow?.priceChangePercent);

  let lazyChart = humanChart;
  const getHumanChart = () => {
    if (lazyChart) return lazyChart;
    try {
      const a15 = engine.structure(k15, '15m');
      lazyChart = extractHumanChart({ '15m': a15 }, fiboLib.fiboZones(k15), book?.bid > 0 ? (book.bid + book.ask) / 2 : last.close);
    } catch { lazyChart = null; }
    return lazyChart;
  };

  const evaluateTop3Anchor = (side, px, stopBasis, boundary, atrFloor, minStopFloor, maxStopCap = top3MaxStopPct) => {
    const long = side === 'LONG', direction = long ? 1 : -1;
    const rawRisk = direction * (px - boundary);
    if (!(px > 0 && rawRisk > 0)) return { ok: false, reason: 'INVALID_STOP_SIDE' };
    const stopPct = Math.max(rawRisk / px, atrFloor || 0, minStopFloor || top3MinStopPct);
    if (!(stopPct <= maxStopCap)) return { ok: false, reason: 'STOP_OUT_OF_LIMITS' };
    const safeLev = top3FloorLeverage(stopPct); // R2544.274: 10x taban
    if (!safeLev) return { ok: false, reason: 'TOP3_LEVERAGE_UNSAFE_FOR_STOP' };

    const pool = paCore.nextLiquidity(k15, k15.length - 1, side, px);
    const nextLiqR = pool ? Math.abs(pool.price - px) / (px * stopPct) : null;
    let effectiveLiqR = nextLiqR;
    const minLiqRoom = finite(cfg?.minLiqRoomR) ?? 1.5;
    if (long && ((high24 > 0 && px >= high24 * 0.982) || nextLiqR === null)) {
      effectiveLiqR = Math.max(nextLiqR ?? 0, 4.0);
    } else if (!long && chg24 !== null && chg24 >= 20 && (low24 === null || (px - low24) >= px * stopPct * 3)) {
      if (nextLiqR === null || nextLiqR < minLiqRoom) effectiveLiqR = Math.max(nextLiqR ?? 0, 2.5);
    } else if (nextLiqR !== null && nextLiqR < minLiqRoom) {
      return { ok: false, reason: 'INSUFFICIENT_LIQUIDITY_ROOM' };
    }

    const rrMult = Math.max(finite(cfg?.minRR) ?? 2.0, 4.0);
    const targetPct = stopPct * rrMult;
    const feeRt = cfg?.entryMode === 'SMART_LIMIT' ? 0.0006 : 0.0012;
    return {
      ok: true,
      plan: {
        sym, side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
        top3Agent: arenaSignal?.agent || null, top3Trigger: arenaSignal?.trigger || null,
        ownerTF: stopBasis === '1M_VURKAC_SWING' ? '1m' : '15m',
        stopBasis, closedAt: last.closeTime, safeLev,
        px, stopPct, stopPx: px * (1 - direction * stopPct),
        targetPct, targetPx: px * (1 + direction * targetPct),
        feeR: r4(feeRt / stopPct),
        nextLiqPx: pool?.price ?? null,
        nextLiqR: effectiveLiqR === null ? null : r2(effectiveLiqR),
        entryReasonTr: 'Top-3 Arena • ' + (
          stopBasis === '1M_VURKAC_SWING' ? `1 dk anlık vurkaç stop geometrisi (${safeLev}x)`
            : stopBasis === '5M_SWING_3BAR' ? `5 dk swing yapısal stop geometrisi (${safeLev}x)`
              : stopBasis === '15M_ZONE_STRUCTURE' ? `15 dk OB/FVG yapısal bölge stop geometrisi (${safeLev}x)`
                : `15 dk trend taşıyıcı stop geometrisi (${safeLev}x)`
        )
      }
    };
  };

  const plans = [];
  for (const side of ['LONG', 'SHORT']) {
    const long = side === 'LONG';
    if (long ? !cfg?.longEnabled : !cfg?.shortEnabled) { blocked[side] = 'OFFICE_DIRECTION_DISABLED'; continue; }
    const px = long ? book?.ask : book?.bid;
    if (!(px > 0)) { blocked[side] = 'SPARTACUS_BOOK_MISSING'; continue; }
    const dist = detectTop3DistributionRegime({ uRow, px, humanChart: getHumanChart(), frames, now });
    if (long && dist.postBlowoffDistribution && !(arenaSignal?.triggered && arenaSignal.side === 'LONG' && ((arenaSignal.agent === 'TOP3_IGNITION_BREAKOUT' && !dist.bearStructure) || (arenaSignal.agent === 'HILAL_3556' && !dist.bearStructure) || (arenaSignal.agent === 'TOP3_LIQ_SWEEP_REVERSAL' && arenaSignal.freshRaidReclaim === true)))) {
      blocked.LONG = 'TOP3_POST_BLOWOFF_DISTRIBUTION_NO_KNIFE_LONG';
      continue;
    }
    if (arenaSignal?.triggered === true && (arenaSignal.side === 'LONG' || arenaSignal.side === 'SHORT') && side !== arenaSignal.side) {
      // An opposite plan must stand on its own, with normal position size, stop and room.
      // It never inherits the triggering side's leverage, agent or sweep privileges.
      const reasons = {};
      const independent = buildCommanderPlans({sym,frames,book,cfg,uRow,now,
        humanChart:getHumanChart(),blocked:reasons}).find(p=>p.side===side);
      if (independent) plans.push({...independent,top3Arena:false,top3Agent:null,top3Trigger:null});
      else blocked[side] = reasons[side] || 'NO_INDEPENDENT_PLAN';
      continue;
    }
    let selected = null, lastErr = 'TOP3_NO_VALID_ANCHOR';

    if (k1.length >= 6 || (k5.length >= 2 && arenaSignal?.triggered && arenaSignal.side === side)) {
      const microBars = k1.length >= 6 ? k1.slice(-5) : k5.slice(-2);
      const b1 = long ? Math.min(...microBars.map(c => c.low)) * 0.9988 : Math.max(...microBars.map(c => c.high)) * 1.0012;
      const atr1Floor = atr1 > 0 && px > 0 ? Math.min(0.031, Math.max(0.0120, (atr1 * 1.25) / px)) : 0.0120;
      const res1m = evaluateTop3Anchor(side, px, '1M_VURKAC_SWING', b1, atr1Floor, 0.0120, 0.033);
      if (res1m.ok) selected = res1m.plan;
      else lastErr = res1m.reason;
    }
    if (!selected && k5.length >= 3) {
      const tail3 = k5.slice(-3);
      const b5 = long ? Math.min(...tail3.map(c => c.low)) * 0.9985 : Math.max(...tail3.map(c => c.high)) * 1.0015;
      const atr5Floor = atr5 > 0 && px > 0 ? (atr5 * 1.15) / px : top3MinStopPct;
      const res5m = evaluateTop3Anchor(side, px, '5M_SWING_3BAR', b5, atr5Floor, top3MinStopPct, top3MaxStopPct);
      if (res5m.ok) selected = res5m.plan;
      else lastErr = res5m.reason;
    }
    if (!selected) {
      const hc = getHumanChart();
      if (hc) {
        const zoneEdges = [];
        for (const o of Array.isArray(hc.orderBlocks) ? hc.orderBlocks : []) {
          if (o?.tf !== '15m' || o.broken) continue;
          if (long && o.side === 'BULL' && o.low > 0 && o.low < px) zoneEdges.push(o.low * 0.9988);
          if (!long && o.side === 'BEAR' && o.high > px) zoneEdges.push(o.high * 1.0012);
        }
        for (const g of Array.isArray(hc.fvg) ? hc.fvg : []) {
          if (g?.tf !== '15m') continue;
          if (long && g.side === 'BULL' && g.low > 0 && g.low < px) zoneEdges.push(g.low * 0.9988);
          if (!long && g.side === 'BEAR' && g.high > px) zoneEdges.push(g.high * 1.0012);
        }
        zoneEdges.sort((a, b) => Math.abs(px - a) - Math.abs(px - b));
        const atr5Floor = atr5 > 0 && px > 0 ? Math.min((atr5 * 1.0) / px, top3MaxStopPct * 0.90) : top3MinStopPct;
        for (const edge of zoneEdges) {
          const resZ = evaluateTop3Anchor(side, px, '15M_ZONE_STRUCTURE', edge, atr5Floor, top3MinStopPct, top3MaxStopPct);
          if (resZ.ok) { selected = resZ.plan; break; }
          lastErr = resZ.reason;
        }
      }
    }
    if (!selected && cfg?.hilalSaldiri === true && px > 0) {
      const atrPct = atr1 > 0 ? atr1 / px : (atr5 > 0 ? (atr5 * 0.65) / px : 0.012);
      const stopPctH = Math.min(0.026, Math.max(top3MinStopPct, atrPct * 1.45));
      const bH = long ? px * (1 - stopPctH) : px * (1 + stopPctH);
      const resH = evaluateTop3Anchor(side, px, '1M_VURKAC_SWING', bH, stopPctH, top3MinStopPct, 0.033);
      if (resH.ok) selected = resH.plan;
      else lastErr = resH.reason;
    }
    if (selected) plans.push(selected);
    else blocked[side] = lastErr;
  }
  return plans;
}

function scoreInstantVolatility({ ticker, volumePair = null, histRows = [], now = Date.now() } = {}) {
  const pxNow = finite(ticker?.lastPrice);
  // Rolling 24h turnover deltas include trades leaving the window.
  const rngPct = finite(ticker?.rngPct) ?? (() => {
    const h = finite(ticker?.highPrice), l = finite(ticker?.lowPrice);
    return h > 0 && l > 0 && h >= l ? ((h - l) / l) * 100 : null;
  })();
  const validRows = (Array.isArray(histRows) ? histRows : [])
    .filter(r => r && finite(r.at) !== null && r.at <= now && now - r.at <= 900000 && finite(r.px) > 0)
    .sort((a, b) => a.at - b.at);
  const pickRef = (targetAgeMs, minAgeMs, maxAgeMs) => {
    let best = null, bestDist = Infinity;
    for (const r of validRows) {
      const age = now - r.at;
      if (age < minAgeMs || age > maxAgeMs) continue;
      const dist = Math.abs(age - targetAgeMs);
      if (dist < bestDist) { best = r; bestDist = dist; }
    }
    return best;
  };
  const pctMove = (ref) => (ref && ref.px > 0 && pxNow > 0) ? ((pxNow - ref.px) / ref.px) * 100 : null;
  const r1m = pickRef(60000, 30000, 90000);
  const r5m = pickRef(300000, 240000, 360000);
  const r15m = pickRef(900000, 840000, 900000);
  const signedMove1mPct = pctMove(r1m) !== null ? r2(pctMove(r1m)) : null;
  const signedMove5mPct = pctMove(r5m) !== null ? r2(pctMove(r5m)) : null;
  const signedMove15mPct = pctMove(r15m) !== null ? r2(pctMove(r15m)) : null;
  const move1mPct = signedMove1mPct !== null ? Math.abs(signedMove1mPct) : null;
  const move5mPct = signedMove5mPct !== null ? Math.abs(signedMove5mPct) : null;
  const move15mPct = signedMove15mPct !== null ? Math.abs(signedMove15mPct) : null;
  const volAccel=volumePair?.complete===true&&Number.isFinite(volumePair.last)&&volumePair.last>=0&&
    Number.isFinite(volumePair.previous)&&volumePair.previous>0?r2(volumePair.last/volumePair.previous):null;
  const actualAgeSec=[r1m,r5m,r15m].map(r=>r?Math.round((now-r.at)/1000):null);
  const hasInstant = move1mPct !== null || move5mPct !== null || move15mPct !== null;
  const instantScore = hasInstant
    ? r2((move1mPct || 0) * 3.0 + (move5mPct || 0) * 2.0 + (move15mPct || 0) * 1.0 + Math.min(volAccel || 0, 10) * 1.2 + Math.min(rngPct || 0, 30) * 0.10)
    : r2(Math.min(rngPct || 0,30)*0.10);
  return { hasInstant, actualAgeSec, instantScore, move1mPct, move5mPct, move15mPct, signedMove5mPct, volAccel, rngPct: rngPct !== null ? r2(rngPct) : null };
}

function isEligibleSpartacusUniverseRow(uRow) {
  if (!uRow || typeof uRow !== 'object') return false;
  if (uRow.sizma && uRow.tier === 'SIZMA') return true; // R2544.362: sızan coin sıradan değil tırmanış hızından gelir
  if (uRow.atesleme === true && (uRow.tier === 'ATESLEME')) return true; // R2544.325: ATEŞLEME tespiti sıralamadan değil canlı hareketten gelir (düşüş ateşlemesi dahil)
  const chg = finite(uRow.chg24 ?? uRow.priceChangePercent);
  if (chg !== null && chg <= 0) return false;
  const rk = finite(uRow.rank);
  const rJump = finite(uRow.rankJump) ?? 0;
  if (rk !== null && rk > 38 && rJump < 8) return false;
  return true;
}

function scoreEarlyTop3Ignition({ ticker, histRows = [], scanData = null, preMoveHit = null } = {}) {
  const sym = String(ticker?.symbol || '').toUpperCase();
  const chg24 = finite(ticker?.priceChangePercent);
  const lastPx = finite(ticker?.lastPrice);
  const high = finite(ticker?.highPrice);
  const low = finite(ticker?.lowPrice);
  if (!sym || chg24 === null || !(lastPx > 0)) return { eligible: false, score: 0, approach: null, shortGainPct: null, rankJump: 0 };
  if (chg24 < 3.2 || chg24 > 14.5) return { eligible: false, score: 0, approach: null, shortGainPct: null, rankJump: 0 };
  let score = 0, preMoveHits = 0;
  const hasSym = arr => Array.isArray(arr) && arr.some(x => String(x?.symbol || '').toUpperCase() === sym);
  if (hasSym(scanData?.top3Approach)) score += 35;
  const nearRow = Array.isArray(scanData?.nearExplosionCandidates)
    ? scanData.nearExplosionCandidates.find(x => String(x?.symbol || '').toUpperCase() === sym)
    : (Array.isArray(scanData?.nearExplosion) ? scanData.nearExplosion.find(x => String(x?.symbol || '').toUpperCase() === sym) : null);
  const pmState = String(nearRow?.preMove?.state || nearRow?.state || preMoveHit?.state || '').toUpperCase();
  const pmDir = String(nearRow?.preMove?.direction || preMoveHit?.direction || '').toUpperCase();
  if (pmState === 'IGNITION' && pmDir !== 'SHORT') { score += 32; preMoveHits++; }
  else if (pmState === 'PRE_MOVE' && pmDir !== 'SHORT') { score += 24; preMoveHits++; }
  if (hasSym(scanData?.accumulationCandidates)) { score += 22; preMoveHits++; }
  const longExpRow = Array.isArray(scanData?.longExpansion) ? scanData.longExpansion.find(x => String(x?.symbol || '').toUpperCase() === sym) : null;
  if (longExpRow) score += 18;
  if (hasSym(scanData?.earlyTop5) || hasSym(scanData?.top10Approach) || hasSym(scanData?.earlyExpansion)) score += 16;

  let shortGainPct = null, rankJump = 0;
  if (Array.isArray(histRows) && histRows.length >= 2) {
    const oldest = histRows[0], newest = histRows[histRows.length - 1];
    if (oldest?.px > 0 && newest?.px > 0) {
      shortGainPct = r2(((newest.px - oldest.px) / oldest.px) * 100);
      if (shortGainPct >= 0.45 && shortGainPct <= 3.5) score += 22;
      else if (shortGainPct >= 0.25 && shortGainPct < 0.45) score += 10;
    }
    if (finite(oldest?.rank) && finite(newest?.rank)) {
      rankJump = Math.round(oldest.rank - newest.rank);
      if (rankJump >= 12) score += 24;
      else if (rankJump >= 6) score += 14;
      else if (rankJump >= 3) score += 8;
    }
    const latestRank = finite(newest?.rank);
    if (latestRank !== null && latestRank > 38 && rankJump < 8) {
      return { eligible: false, score: 0, approach: null, shortGainPct, rankJump };
    }
    if (finite(newest?.qv) && finite(oldest?.qv) && newest.qv > oldest.qv && high > low && (high - lastPx) / lastPx <= 0.018 && chg24 >= 1.0) {
      score += 16;
    }
  } else if (chg24 >= 2.0 && high > low && (high - lastPx) / lastPx <= 0.015) {
    score += 12;
  }
  const finalScore = Math.min(100, Math.round(score));
  const approach = preMoveHits > 0 && finalScore >= 20 ? 'SIKISMA_PATLAMA_ADAYI' : 'ERKEN_TOP3_ATESLEME';
  return { eligible: finalScore >= 18, score: finalScore, approach, shortGainPct, rankJump };
}

function computeMicropriceSignal(book, side = 'LONG') {
  const bid = finite(book?.bid), ask = finite(book?.ask), bq = finite(book?.bq ?? book?.bidQty), aq = finite(book?.aq ?? book?.askQty);
  if (!(bid > 0) || !(ask >= bid)) return { available: false, microPx: null, shiftBps: null, queueImb: null, queueSupport: null, recommendedIocCapBps: 8 };
  const mid = (bid + ask) / 2;
  if (!(bq > 0) || !(aq > 0)) return { available: false, microPx: null, shiftBps: null, queueImb: null, queueSupport: null, recommendedIocCapBps: 8 };
  const microPx = (bid * aq + ask * bq) / (bq + aq);
  const queueImb = r4((bq - aq) / (bq + aq));
  const shiftBps = mid > 0 ? r2(((microPx - mid) / mid) * 1e4) : 0;
  const dir = String(side).toUpperCase() === 'SHORT' ? -1 : 1;
  const queueSupport = r4(dir * queueImb);
  const recommendedIocCapBps = Math.round(clamp(5 + queueSupport * 4, 2, 8));
  return { available: true, microPx: rPx(microPx), shiftBps, queueImb, queueSupport, recommendedIocCapBps };
}

function hasSideAbsorption(abs, targetSide) {
  if (!abs || abs.available === false) return false;
  const s = String(abs.side || '').toUpperCase();
  const t = String(abs.type || '').toUpperCase();
  return targetSide === 'BID'
    ? (s === 'BID' || t.includes('AT_BID') || t.includes('SELL_AGGRESSION_ABSORBED'))
    : (s === 'ASK' || t.includes('AT_ASK') || t.includes('BUY_AGGRESSION_ABSORBED'));
}

function computePositioningTrapMatrix({ chartNow = null, deriv = null, takerFlow = null, longFlow = null, shortFlow = null } = {}) {
  const finite = numOrNull; // R2544.356: null 0 sayılmaz (Kural H.3)
  const p15 = finite(chartNow?.forming15m?.changePct) ?? null;
  const oiDelta = finite(deriv?.oi?.delta5mPct);
  const fundPct = finite(deriv?.funding?.ratePct);
  const cvd30 = finite(takerFlow?.windows?.['30s']?.deltaQuote);
  const cvd120 = finite(takerFlow?.windows?.['120s']?.deltaQuote);
  const hasBidAbsorb = hasSideAbsorption(longFlow?.absorption, 'BID') || hasSideAbsorption(shortFlow?.absorption, 'BID');
  const hasAskAbsorb = hasSideAbsorption(longFlow?.absorption, 'ASK') || hasSideAbsorption(shortFlow?.absorption, 'ASK');
  const liqLongDom = (finite(longFlow?.liqCascade?.longQuote) ?? 0) > (finite(longFlow?.liqCascade?.shortQuote) ?? 0) * 1.5;

  let regime = 'NEUTRAL_BALANCED', favorableSide = null, note = 'Dengeli vadeli akış';
  if (liqLongDom && (cvd30 ?? 0) > 0 && hasBidAbsorb) {
    regime = 'LONG_LIQUIDATION_FLUSH_REVERSAL'; favorableSide = 'LONG'; note = 'Long tasfiye kusması sonrası pasif alış emilimi';
  } else if (oiDelta !== null && oiDelta >= 0.35 && (cvd30 ?? 0) > 0 && (p15 === null || p15 >= -0.2)) {
    regime = 'FRESH_CAPITAL_BREAKOUT_LONG'; favorableSide = 'LONG'; note = 'Taze OI + pozitif 30s CVD kırılım yakıtı';
  } else if (oiDelta !== null && oiDelta >= 0.45 && (fundPct === null || fundPct < 0) && (hasBidAbsorb || (cvd120 ?? 0) >= 0)) {
    regime = 'SQUEEZE_FUEL_ACCUMULATION_LONG'; favorableSide = 'LONG'; note = 'Negatif fonlama + artan OI short squeeze yakıtı';
  } else if (oiDelta !== null && oiDelta <= -0.35 && (p15 ?? 0) > 0.25 && ((cvd30 ?? 0) < 0 || hasAskAbsorb)) {
    regime = 'EXHAUSTION_SHORT_COVER_TRAP'; favorableSide = 'SHORT'; note = 'OI düşerken yükseliş + satıcı emilimi (sahte kırılım tuzağı)';
  } else if (oiDelta !== null && oiDelta >= 0.35 && (cvd30 ?? 0) < 0 && (p15 ?? 0) < -0.15) {
    regime = 'FRESH_SHORT_BUILDUP_BEARISH'; favorableSide = 'SHORT'; note = 'Taze OI + negatif CVD aşağı baskı';
  }
  return { regime, favorableSide, oiDelta5mPct: oiDelta, cvd30sUsd: cvd30, fundPct, note };
}

function evaluateSettlementAndRolloverRegime({ now = Date.now(), side = null, deriv = null, slPct = 0.015, reversalBacked = false } = {}) {
  const realClock = Number.isFinite(now) && now >= 1_577_836_800_000;
  const utcDayMs = realClock ? (((now % 86_400_000) + 86_400_000) % 86_400_000) : null;
  const inDailyCloseTransition = realClock && (utcDayMs >= 86_400_000 - 90_000 || utcDayMs < 90_000);
  const postDailyOpenStabilizing = realClock && utcDayMs >= 90_000 && utcDayMs < 300_000;
  const fundPct = finite(deriv?.funding?.ratePct);
  const rawFundTime = finite(deriv?.funding?.time);
  const borsaFundAt = numOrNull(deriv?.funding?.nextFundingTime); // R2544.357: borsanın verdiği saat; yoksa 8 saatlik varsayım
  const nextFundAt = (borsaFundAt !== null && borsaFundAt > now && borsaFundAt - now <= 28_800_000) ? borsaFundAt
    : (rawFundTime !== null && rawFundTime > now && rawFundTime - now <= 28_800_000)
    ? rawFundTime
    : (realClock ? Math.ceil(now / 28_800_000) * 28_800_000 : null);
  const msToFunding = (nextFundAt !== null && nextFundAt > now) ? (nextFundAt - now) : null;
  const s = String(side || '').toUpperCase();
  const paysFunding = (s === 'LONG' && fundPct !== null && fundPct > 0) || (s === 'SHORT' && fundPct !== null && fundPct < 0);
  const adverseFundingPct = paysFunding ? Math.abs(fundPct) : 0;
  const receivesFunding = (s === 'LONG' && fundPct !== null && fundPct < 0) || (s === 'SHORT' && fundPct !== null && fundPct > 0);
  const receivedFundingPct = receivesFunding ? Math.abs(fundPct) : 0;
  const lastSettleAt = realClock ? Math.floor(now / 14_400_000) * 14_400_000 : null;
  const msSinceSettlement = (lastSettleAt !== null && now >= lastSettleAt) ? (now - lastSettleAt) : null;
  const safeSl = finite(slPct) > 0 ? finite(slPct) : 0.015;
  const fundingCostR = r4((adverseFundingPct / 100) / safeSl);

  let blockEntry = false, reason = null;
  if (inDailyCloseTransition) {
    blockEntry = true;
    reason = 'GUN_KAPANISI_GECIS_KALKANI';
  } else if (paysFunding && !reversalBacked && adverseFundingPct >= 0.35) {
    blockEntry = true;
    reason = 'ASIRI_FONLAMA_SIKISMA_TUZAGI';
  } else if (paysFunding && msToFunding !== null && ((msToFunding <= 15 * 60_000 && (adverseFundingPct >= 0.15 || fundingCostR >= 0.12)) || (msToFunding <= 5 * 60_000 && adverseFundingPct >= 0.08))) {
    blockEntry = true;
    reason = 'FONLAMA_KESINTI_KALKANI';
  } else if (receivesFunding && !reversalBacked && (
    (msSinceSettlement !== null && msSinceSettlement <= 20 * 60_000 && receivedFundingPct >= 0.30)
    || (msToFunding !== null && msToFunding <= 35 * 60_000 && receivedFundingPct >= 0.45)
  )) {
    blockEntry = true;
    reason = 'FONLAMA_SONRASI_BOSALTMA_TUZAGI';
  }
  const forceSmartLimit = postDailyOpenStabilizing || (msToFunding !== null && msToFunding <= 10 * 60_000 && Math.abs(fundPct ?? 0) >= 0.05);
  return {
    inDailyCloseTransition, postDailyOpenStabilizing, msToFunding, msSinceSettlement, fundPct, paysFunding, receivesFunding,
    adverseFundingPct: r4(adverseFundingPct), receivedFundingPct: r4(receivedFundingPct), fundingCostR, blockEntry, reason, forceSmartLimit
  };
}

// R2544.357 FONLAMA ÇIKIŞI: ödeme 0,25R ya da daha büyükse işlem, ödemeden önceki son 2 dakikada kapanır (R farkı gözetmez).
const FONLAMA_CIKIS = { msOnce: 120_000, enAzR: 0.25 };
function fonlamaCikisi(s) {
  return Boolean(s?.paysFunding && s.msToFunding !== null && s.msToFunding > 0 && s.msToFunding <= FONLAMA_CIKIS.msOnce && s.fundingCostR >= FONLAMA_CIKIS.enAzR);
}

function computeAdaptiveProfitGuard({ lot = null, runtime = null, snap = null, now = Date.now() } = {}) {
  const slPct = finite(lot?.slPct) || 0.01;
  const bestPct = finite(lot?.bestPct) || 0;
  const curPct = finite(lot?.curPct) || 0;
  const bestR = bestPct / slPct;
  const curR = curPct / slPct;
  const lev = finite(lot?.leverage) || 1;
  const bestRoi = bestPct * lev;
  const curRoi = curPct * lev;
  const pullbackFromPeakPct = Math.max(0, bestPct - curPct);

  const volSources = [];
  const samples = Array.isArray(runtime?.samples) ? runtime.samples.filter(s => s && Number.isFinite(s.px) && s.px > 0 && now - s.at <= 65000) : [];
  const curRefPx = finite(lot?.curPx) || samples.at(-1)?.px || finite(lot?.entryPrice);
  if (samples.length >= 4 && curRefPx > 0) {
    let hi = -Infinity, lo = Infinity;
    for (const s of samples) { if (s.px > hi) hi = s.px; if (s.px < lo) lo = s.px; }
    if (hi > lo) volSources.push((hi - lo) / curRefPx);
  }
  const noiseBps20 = finite(snap?.orderFlow?.tradeClock?.noiseBps20);
  if (noiseBps20 > 0) volSources.push((noiseBps20 / 10000) * 2.2);
  const atrPct = finite(runtime?.atr1mPct) ?? (finite(runtime?.atr5mPct) ? finite(runtime.atr5mPct) * 0.55 : null);
  if (atrPct > 0) volSources.push(atrPct);
  const volUnitPct = volSources.length ? clamp(median(volSources), 0.0020, slPct * 0.85) : null;

  const isLong = String(lot?.side || 'LONG').toUpperCase() !== 'SHORT';
  const w30 = snap?.orderFlow?.windows?.['30s'] || null;
  const tcFast = snap?.orderFlow?.tradeClock?.fast || snap?.orderFlow?.windows?.['3s'] || null;
  const buy30 = finite(w30?.buyRatio ?? (finite(w30?.buyPct) !== null ? w30.buyPct / 100 : null));
  const oppRatio30s = buy30 === null ? null : (isLong ? 1 - buy30 : buy30);
  const buyFast = finite(tcFast?.buyRatio ?? (finite(tcFast?.buyPct) !== null ? tcFast.buyPct / 100 : null));
  const sameFastRatio = buyFast === null ? null : (isLong ? buyFast : 1 - buyFast);
  const oppFastRatio = sameFastRatio === null ? null : 1 - sameFastRatio;
  const fastMoveBps = finite(tcFast?.priceMoveBps);
  const adverseFastMoveBps = fastMoveBps === null ? 0 : (isLong ? Math.max(0, -fastMoveBps) : Math.max(0, fastMoveBps));
  const trades30s = finite(w30?.trades) ?? 0;

  const dyn = snap?.depthDynamics || null;
  const absSide = dyn?.absorption?.available ? String(dyn.absorption.type || dyn.absorption.side || '').toUpperCase() : '';
  const bidAbsorb = absSide.includes('BID') || absSide.includes('SELL_AGGRESSION_ABSORBED');
  const askAbsorb = absSide.includes('ASK') || absSide.includes('BUY_AGGRESSION_ABSORBED');
  const sameAbsorb = isLong ? bidAbsorb : askAbsorb;
  const oppAbsorb = isLong ? askAbsorb : bidAbsorb;
  const pulls = Array.isArray(dyn?.possibleLiquidityPulls) ? dyn.possibleLiquidityPulls : [];
  const wallPulledAgainst = pulls.some(p => isLong ? p?.side === 'BID' : p?.side === 'ASK');
  const rawQueueImb = finite(snap?.localL2?.depthImbalance) ?? finite(snap?.depth20Imbalance);
  const sameQueueImb = rawQueueImb === null ? null : (isLong ? rawQueueImb : -rawQueueImb);

  const pulse = snap ? computeVolatilePulseKinematics({ snap, now }) : null;
  const pulseDir = isLong ? 1 : -1;
  const advVel = pulse && pulse.flowVelocity !== null ? Math.max(0, -pulseDir * pulse.flowVelocity) : 0;
  const advOfi = pulse && pulse.ofiPressure !== null ? Math.max(0, -pulseDir * pulse.ofiPressure) : 0;
  const advAcc = pulse ? Math.max(0, -pulseDir * pulse.flowAccel) : 0;
  const adversePulse = snap
    ? r4(clamp(0.45 * advVel + 0.30 * advOfi + 0.25 * advAcc + (oppAbsorb ? 0.18 : 0) + (wallPulledAgainst ? 0.14 : 0), 0, 1))
    : 0;
  const velocityDecayStall = Boolean(
    !lot?.partialDone
    && bestR >= 0.95
    && trades30s >= 25
    && ((oppRatio30s ?? 0) >= 0.66 || (adversePulse >= 0.38 && (pulse?.hasMultiSensorStream || (oppRatio30s ?? 0) >= 0.62)))
  );

  let pullbackRegime = 'NORMAL_TREND';
  const top3PostPartialRunner = lot?.top3Arena === true && lot?.partialDone === true && bestR < 3.0;
  const revSlowReqOpp = top3PostPartialRunner ? 0.68 : 0.63;
  const revSlowReqTrades = top3PostPartialRunner ? 35 : 25;
  const revSlow = (oppRatio30s ?? 0) >= revSlowReqOpp && trades30s >= revSlowReqTrades && (oppAbsorb || wallPulledAgainst || (sameQueueImb !== null && sameQueueImb <= -0.35));
  const revFast = bestR >= 2.20 && (oppFastRatio ?? 0) >= 0.68 && adverseFastMoveBps >= 18;
  if (bestR >= 0.90 && (revSlow || revFast)) {
    pullbackRegime = 'GENUINE_REVERSAL';
  } else if (bestR >= 0.65 && pullbackFromPeakPct > 0 && (((oppRatio30s !== null && oppRatio30s < 0.56) || (sameFastRatio !== null && sameFastRatio >= 0.53)) && (sameAbsorb || (sameQueueImb !== null && sameQueueImb >= 0.18) || trades30s < 20))) {
    pullbackRegime = 'FAKE_SHAKEOUT';
  }

  let minRetainFrac = 0;
  if (bestR >= 6.00) minRetainFrac = 0.76;
  else if (bestR >= 3.50) minRetainFrac = 0.64;
  else if (bestR >= 2.00) minRetainFrac = 0.52;
  else if (bestR >= 1.25 && (lot?.top3Arena || lot?.partialDone || volUnitPct !== null || pullbackRegime === 'GENUINE_REVERSAL')) minRetainFrac = 0.38;
  if (lev > 1) {
    if (bestRoi >= 0.35 && bestPct >= 0.0065) minRetainFrac = Math.max(minRetainFrac, 0.55);
    else if (bestRoi >= 0.22 && bestPct >= 0.0055) minRetainFrac = Math.max(minRetainFrac, 0.45);
    if (minRetainFrac === 0 && bestR >= 1.05) minRetainFrac = 0.32;
  }

  const effectiveGapPct = volUnitPct === null ? null
    : (pullbackRegime === 'FAKE_SHAKEOUT' ? 1.35 * volUnitPct
      : pullbackRegime === 'GENUINE_REVERSAL' ? 0.62 * volUnitPct
        : 1.10 * volUnitPct);

  return { volUnitPct, pullbackRegime, minRetainFrac, effectiveGapPct, pullbackFromPeakPct, bestR: r2(bestR), curR: r2(curR), bestRoi: r4(bestRoi), curRoi: r4(curRoi), adversePulse, velocityDecayStall, pulseRegime: pulse?.regime ?? null };
}

function createLiveTop3Feed({ WebSocketImpl = (typeof WebSocket === 'function' ? WebSocket : null), wsUrl = 'wss://fstream.binance.com/market/ws/!ticker@arr', fetchImpl = (typeof fetch === 'function' ? fetch : null), minQuoteVolume = DEFAULT_CFG.minQuoteVolume, clock = () => Date.now(), onLeaderChange = null, ateslemeKayit = null, sizmaKayit = null, yazgiKayit = null, geriKayit = null } = {}) {
  const rows = new Map();
  const ates = ateslemeLib.createAteslemeDedektoru({ clock }); // R2544.325 ATEŞLEME AJANLARI: 15 M hacim sınırı olmadan bütün coinler
  // R2544.326 TOP 10 karnesi: canlı sıralama (24 sa yükselen, hacim ≥ minQuoteVolume) 10 sn'de bir dedektöre; istatistik dosyada kalıcı
  let lastSiraAt = 0, lastKayitAt = 0, lastSizmaKayitAt = 0;
  const sizma = sizmaLib.createSizma({ clock }); // R2544.362
  if (sizmaKayit) { try { sizma.iceri(JSON.parse(fs.readFileSync(sizmaKayit, 'utf8'))); } catch {} }
  const yazgi = yazgiKayit ? yazgiLib.createYazgi({ clock, fetchImpl }) : null; let lastYazgiKayitAt = 0; // R2544.367
  if (yazgi) { try { yazgi.iceri(JSON.parse(fs.readFileSync(yazgiKayit, 'utf8'))); } catch {} }
  const geri = geriKayit ? geriLib.createGeriDonus({ clock, fetchImpl }) : null; let lastGeriKayitAt = 0; // R2544.368
  if (geri) { try { geri.iceri(JSON.parse(fs.readFileSync(geriKayit, 'utf8'))); } catch {} }
  function geriKaydet(now, zorla = false) {
    if (!geri || !geri.kirli() || (!zorla && now - lastGeriKayitAt < 60e3)) return false; lastGeriKayitAt = now;
    try { fs.mkdirSync(path.dirname(geriKayit), { recursive: true }); fs.writeFileSync(geriKayit + '.tmp', JSON.stringify(geri.disari())); fs.renameSync(geriKayit + '.tmp', geriKayit); return true; } catch { return false; }
  }
  function yazgiKaydet(now, zorla = false) {
    if (!yazgi || !yazgi.kirli() || (!zorla && now - lastYazgiKayitAt < 60e3)) return false; lastYazgiKayitAt = now;
    try { fs.mkdirSync(path.dirname(yazgiKayit), { recursive: true }); fs.writeFileSync(yazgiKayit + '.tmp', JSON.stringify(yazgi.disari())); fs.renameSync(yazgiKayit + '.tmp', yazgiKayit); return true; } catch { return false; }
  }
  function sizmaKaydet(now, zorla = false) {
    if (!sizmaKayit || !sizma.kirli() || (!zorla && now - lastSizmaKayitAt < 60e3)) return false;
    lastSizmaKayitAt = now;
    try { fs.mkdirSync(path.dirname(sizmaKayit), { recursive: true }); fs.writeFileSync(sizmaKayit + '.tmp', JSON.stringify(sizma.disari())); fs.renameSync(sizmaKayit + '.tmp', sizmaKayit); return true; } catch { return false; }
  }
  if (ateslemeKayit) { try { ates.top10Iceri(JSON.parse(fs.readFileSync(ateslemeKayit, 'utf8'))); } catch {} }
  function ateslemeKaydet(now, zorla = false) {
    if (!ateslemeKayit || !ates.top10Kirli() || (!zorla && now - lastKayitAt < 60e3)) return false;
    lastKayitAt = now;
    try {
      fs.mkdirSync(path.dirname(ateslemeKayit), { recursive: true });
      const tmp = ateslemeKayit + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(ates.top10Disari()));
      fs.renameSync(tmp, ateslemeKayit);
      return true;
    } catch { return false; }
  }
  function ateslemeSira(now) {
    if (now - lastSiraAt < ateslemeLib.ATESLEME.top10.siraMs) return;
    lastSiraAt = now;
    const liste = [...rows.values()].filter(x => x.quoteVolume >= minQuoteVolume && x.priceChangePercent > 0)
      .sort((a, b) => b.priceChangePercent - a.priceChangePercent || (a.symbol < b.symbol ? -1 : 1))
      .map(x => ({ sym: x.symbol, px: x.lastPrice }));
    try { ates.siraIsle(now, liste); } catch {}
    try { sizma.isle(now, [...rows.values()], computeTop3(minQuoteVolume), ates.durum(now).aktif); sizmaKaydet(now); } catch {} // R2544.362
    if (yazgi) try { yazgi.isle(now, [...rows.values()].filter(x => now - x.updatedAt <= 300e3)); yazgiKaydet(now); } catch {} // R2544.367: 5 dk'dır yayında olmayan coin listede sayılmaz
    ateslemeKaydet(now);
  }
  let ws = null, stopped = false, running = false, connecting = false, retryMs = 1000;
  let lastWsAt = 0, lastRestAt = 0, reconnectTimer = null, fallbackTimer = null, prevTopSyms = [];

  const toEntry = (item, now, existing = null) => {
    const sym = String(item?.symbol ?? item?.s ?? '').toUpperCase();
    if (!/^[A-Z0-9]{1,28}USDT$/.test(sym)) return null;
    const chg24 = finite(item?.priceChangePercent ?? item?.P);
    const lastPx = finite(item?.lastPrice ?? item?.c);
    const highPx = finite(item?.highPrice ?? item?.h);
    const lowPx = finite(item?.lowPrice ?? item?.l);
    const qv = finite(item?.quoteVolume ?? item?.q);
    if (chg24 === null || !(lastPx > 0)) return null;
    return {
      symbol: sym,
      priceChangePercent: chg24,
      lastPrice: lastPx,
      highPrice: highPx ?? existing?.highPrice ?? null,
      lowPrice: lowPx ?? existing?.lowPrice ?? null,
      quoteVolume: qv ?? existing?.quoteVolume ?? 0,
      updatedAt: now,
      enteredTop3At: existing?.enteredTop3At ?? null
    };
  };

  function computeTop3(minVol = minQuoteVolume) {
    const floor = finite(minVol) ?? minQuoteVolume;
    return [...rows.values()]
      .filter(x => x.quoteVolume >= floor && x.priceChangePercent > 0)
      .sort((a, b) => b.priceChangePercent - a.priceChangePercent)
      .slice(0, 3)
      .map((x, idx) => ({
        symbol: x.symbol,
        tier: 'TOP6',
        rank: idx + 1,
        priceChangePercent: x.priceChangePercent,
        lastPrice: x.lastPrice,
        highPrice: x.highPrice,
        lowPrice: x.lowPrice,
        quoteVolume: x.quoteVolume,
        enteredTop3At: x.enteredTop3At
      }));
  }

  function ingestArray(arr, now = clock(), fromWs = true) {
    const list = Array.isArray(arr) ? arr : (Array.isArray(arr?.data) ? arr.data : []);
    if (!list.length) return [];
    let updated = 0;
    for (const item of list) {
      const sym = String(item?.symbol ?? item?.s ?? '').toUpperCase();
      const entry = toEntry(item, now, rows.get(sym));
      if (!entry) continue;
      rows.set(entry.symbol, entry);
      try { ates.besle(entry.symbol, now, entry.lastPrice, entry.quoteVolume, entry.priceChangePercent); } catch {} // R2544.325
      updated++;
    }
    if (!updated) return [];
    if (fromWs) lastWsAt = now; else lastRestAt = now;
    if (geri) try { geri.isle(now, rows); geriKaydet(now); } catch {} // R2544.368: mum kapanınca seçim aynı pakette yapılır
    ateslemeSira(now); // R2544.326
    const prevSet = new Set(prevTopSyms);
    const top3 = computeTop3(minQuoteVolume);
    for (const t of top3) {
      const r = rows.get(t.symbol);
      if (r && (!prevSet.has(t.symbol) || !r.enteredTop3At)) {
        r.enteredTop3At = now;
        t.enteredTop3At = now;
      }
    }
    const nextSyms = top3.map(x => x.symbol);
    if (nextSyms.join(',') !== prevTopSyms.join(',')) {
      prevTopSyms = nextSyms;
      if (typeof onLeaderChange === 'function') { try { onLeaderChange(top3); } catch {} }
    }
    return top3;
  }

  async function seedRest() {
    if (typeof fetchImpl !== 'function') return [];
    const now = clock();
    lastRestAt = now;
    try {
      const res = await fetchImpl('https://fapi.binance.com/fapi/v1/ticker/24hr', { signal: AbortSignal.timeout(8000) });
      if (!res?.ok) return [];
      const arr = await res.json();
      return ingestArray(arr, clock(), false);
    } catch { return []; }
  }

  function connectWs() {
    if (stopped || !WebSocketImpl || ws || connecting) return;
    connecting = true;
    let sock;
    try { sock = new WebSocketImpl(wsUrl); }
    catch { connecting = false; scheduleReconnect(); return; }
    ws = sock;
    const on = (name, fn) => {
      if (typeof sock.addEventListener === 'function') sock.addEventListener(name, fn);
      else sock['on' + name] = fn;
    };
    on('open', () => {
      if (stopped || ws !== sock) return;
      connecting = false;
      retryMs = 1000;
    });
    on('message', async ev => {
      try {
        if (stopped || ws !== sock) return;
        let raw = ev?.data;
        if (raw && typeof raw.text === 'function') raw = await raw.text();
        else if (raw instanceof ArrayBuffer) raw = Buffer.from(raw).toString('utf8');
        else if (ArrayBuffer.isView(raw)) raw = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
        if (stopped || ws !== sock) return;
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed) ingestArray(parsed, clock(), true);
      } catch {}
    });
    on('error', () => {});
    on('close', () => {
      if (ws !== sock) return;
      ws = null;
      connecting = false;
      scheduleReconnect();
    });
  }

  function scheduleReconnect() {
    if (stopped || !running || !WebSocketImpl || reconnectTimer) return;
    const delay = retryMs;
    retryMs = Math.min(15000, retryMs * 2);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWs(); }, delay);
    reconnectTimer.unref?.();
  }

  function snapshot(minVol = minQuoteVolume) {
    const now = clock();
    const wsFresh = lastWsAt > 0 && now - lastWsAt <= 10000;
    const asOf = Math.max(lastWsAt, lastRestAt) || null;
    return {
      available: rows.size > 0,
      source: wsFresh ? 'BINANCE_WS_TICKER_ARR_1S' : 'BINANCE_REST_24HR',
      asOf,
      ageMs: asOf !== null && now >= asOf ? now - asOf : null,
      trackedCount: rows.size,
      top3: computeTop3(minVol),
      atesleme: ates.durum(now), // R2544.325
      sizma: sizma.durum(now), // R2544.362
      yazgi: yazgi ? yazgi.durum(now) : null, // R2544.367
      geriDonus: geri ? geri.durum(now) : null // R2544.368
    };
  }

  async function start() {
    if (running) return snapshot();
    stopped = false; running = true;
    await seedRest();
    connectWs();
    if (!fallbackTimer) {
      fallbackTimer = setInterval(() => {
        if (stopped) return;
        const now = clock();
        if (now - lastWsAt > 15000 && now - lastRestAt >= 20000) seedRest().catch(() => {});
      }, 10000);
      fallbackTimer.unref?.();
    }
    return snapshot();
  }

  function stop() {
    stopped = true; running = false; connecting = false;
    ateslemeKaydet(clock(), true); sizmaKaydet(clock(), true); yazgiKaydet(clock(), true); yazgi?.dur(); geriKaydet(clock(), true); geri?.dur(); // R2544.368 // R2544.326 // R2544.362 // R2544.367
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (fallbackTimer) { clearInterval(fallbackTimer); fallbackTimer = null; }
    if (ws) { try { ws.onclose = null; ws.close(); } catch {} ws = null; }
  }

  return { start, stop, seedRest, ingestArray, snapshot, tumu: () => [...rows.values()], ateslemeKaydet }; // R2544.320 TOP6-MODEL sıralaması (tüm semboller); R2544.326 kayıt
}

function computeThesisGuard(lot, chartPulse, microContext = null) {
  const slPct = finite(lot?.slPct) || 0.01;
  const curR = r2((finite(lot?.curPct) || 0) / slPct) ?? 0;
  const bestR = r2((finite(lot?.bestPct) || 0) / slPct) ?? 0;
  const entry15mCloseAt = finite(lot?.entryContext?.closed15m?.at) ?? (Number.isFinite(lot?.openedAt) ? Math.floor(lot.openedAt / 900000) * 900000 - 1 : null);
  const latest15mCloseAt = finite(chartPulse?.m15Closed?.at);
  const newClosed15mSinceEntry = entry15mCloseAt !== null && latest15mCloseAt !== null ? latest15mCloseAt > entry15mCloseAt : false;
  const oppTrend = lot?.side === 'LONG' ? 'DOWN' : 'UP';
  const oppBos = lot?.side === 'LONG' ? 'BEAR' : 'BULL';
  const tr15 = String(chartPulse?.m15Trend || '').toUpperCase();
  const bos15 = String(chartPulse?.m15Bos || '').toUpperCase();
  const swEv = String(chartPulse?.levels?.swingStructure?.event || '').toUpperCase();
  // engine.structure uses BOS_UP/DOWN and CHOCH_UP/DOWN, not only BULL/BEAR.
  const breakAgainst = event => event.includes(oppBos) || event === 'BOS_' + oppTrend || event === 'CHOCH_' + oppTrend;
  const structuralBreakAgainst = breakAgainst(bos15) || breakAgainst(swEv);
  const entryTrend15 = lot?.entryContext?.trends?.['15m'] ? String(lot.entryContext.trends['15m']).toUpperCase() : null;
  const trendFlippedAgainst = tr15.includes(oppTrend) && (entryTrend15 === null ? true : entryTrend15 !== oppTrend);
  const ageSec = Number.isFinite(lot?.openedAt) && Number.isFinite(lot?.priceAt) && lot.priceAt >= lot.openedAt ? (lot.priceAt - lot.openedAt) / 1000 : null;
  const freshEntryGrace = ageSec !== null && ageSec < 180 && curR > -0.60 && !structuralBreakAgainst;
  const closed15mBrokeAgainst = Boolean(newClosed15mSinceEntry && !freshEntryGrace && (structuralBreakAgainst || trendFlippedAgainst));
  const inNormalPullbackBand = curR > -0.78 && bestR < 0.85;
  const mSpr = finite(microContext?.l2?.spreadBps);
  const mDepth = finite(microContext?.l2?.depthUsd);
  const w30Buy = finite(microContext?.flow?.window30s?.buyPct ?? (finite(microContext?.flow?.window30s?.buyRatio) !== null ? microContext.flow.window30s.buyRatio * 100 : null));
  const w30Trades = finite(microContext?.flow?.window30s?.trades) ?? 0;
  const severeAdverseFlow30 = w30Trades >= 20 && w30Buy !== null && (lot?.side === 'SHORT' ? w30Buy >= 66 : w30Buy <= 34);
  const profitFlickerProtected = !newClosed15mSinceEntry && curR >= 0.05 && bestR < 0.85
    && (mSpr === null || mSpr < 10) && (mDepth === null || mDepth >= 4000) && !severeAdverseFlow30;
  const executionEmergency = String(microContext?.state || '').toUpperCase() === 'TRAP_RISK_HIGH' && !profitFlickerProtected;
  const ownerTF = executionIdentity(lot).ownerTF;
  const barrierHoldRecommended = ownerTF === '15m' && lot?.setup === 'JEV_COMMANDER_15M' && inNormalPullbackBand && !closed15mBrokeAgainst && !executionEmergency;
  return { entry15mCloseAt, latest15mCloseAt, newClosed15mSinceEntry, closed15mBrokeAgainst, inNormalPullbackBand, executionEmergency, barrierHoldRecommended };
}

function scanRecentStopRaid(barsRaw, now = Date.now(), { lookbackBars = 1, minWickFrac = 0.38 } = {}) {
  const bars = (normCandles(barsRaw) || []).filter(c => c.closeTime < now);
  if (bars.length < 7) return { hasBars: false, bullRaid: false, bearRaid: false, bullExtreme: null, bearExtreme: null };
  const steps = Math.max(1, Math.min(lookbackBars, 2, bars.length - 6));
  const latestClose = bars.at(-1).close;
  let bullRaid = false, bearRaid = false, bullExtreme = null, bearExtreme = null;
  for (let off = 0; off < steps; off++) {
    const idx = bars.length - 1 - off;
    const bar = bars[idx], prior6 = bars.slice(idx - 6, idx);
    const pLow = Math.min(...prior6.map(c => c.low)), pHigh = Math.max(...prior6.map(c => c.high));
    const rng = Math.max(1e-12, bar.high - bar.low);
    const lowerWick = (Math.min(bar.open, bar.close) - bar.low) / rng;
    const upperWick = (bar.high - Math.max(bar.open, bar.close)) / rng;
    const bullDom = lowerWick >= minWickFrac && lowerWick >= upperWick * 1.35 && ((bar.close - bar.low) / rng) >= 0.55;
    const bearDom = upperWick >= minWickFrac && upperWick >= lowerWick * 1.35 && ((bar.high - bar.close) / rng) >= 0.55;
    if (!bullRaid && bar.low < pLow * 0.9995 && bar.close > pLow && bullDom && latestClose >= pLow) {
      bullRaid = true; bullExtreme = bar.low;
    }
    if (!bearRaid && bar.high > pHigh * 1.0005 && bar.close < pHigh && bearDom && latestClose <= pHigh) {
      bearRaid = true; bearExtreme = bar.high;
    }
  }
  return { hasBars: true, bullRaid, bearRaid, bullExtreme, bearExtreme };
}

// R2544.261: "Ava çıkan avcıları avlama" — deterministik stop-avı geri alımı, zorunlu likidasyon tükenişi ve sahte kırılım CVD tuzağı dedektörü.
function detectPredatorCounterTrap({ frames = null, humanChart = null, chartNow = null, takerFlow = null, longFlow = null, shortFlow = null, latestLiq = null, deriv = null, book = null, px = null, now = Date.now() } = {}) {
  const w30 = takerFlow?.windows?.['30s'], w120 = takerFlow?.windows?.['120s'];
  const buyPct30 = finite(w30?.buyPct), buyPct120 = finite(w120?.buyPct);
  const trades30 = finite(w30?.trades) ?? 0;
  const bidAbsorb = hasSideAbsorption(longFlow?.absorption, 'BID') || hasSideAbsorption(shortFlow?.absorption, 'BID');
  const askAbsorb = hasSideAbsorption(longFlow?.absorption, 'ASK') || hasSideAbsorption(shortFlow?.absorption, 'ASK');
  const wsLongLiq = finite(latestLiq?.ws15m?.longQuote ?? latestLiq?.ws15m?.longUsd) ?? 0;
  const wsShortLiq = finite(latestLiq?.ws15m?.shortQuote ?? latestLiq?.ws15m?.shortUsd) ?? 0;
  const oiDelta = finite(deriv?.oi?.delta5mPct);
  const mp = book?.bid > 0 && book?.ask >= book.bid ? computeMicropriceSignal(book, 'LONG') : { available: false, queueImb: null };
  const queueImb = mp.available ? mp.queueImb : null;
  const pa = humanChart?.paCore || {};
  const traps = Array.isArray(humanChart?.wicksAndTraps?.breakoutTraps) ? humanChart.wicksAndTraps.breakoutTraps : [];

  const r5 = scanRecentStopRaid(frames?.['5m'], now, { lookbackBars: 1, minWickFrac: 0.38 });
  const r15 = scanRecentStopRaid(frames?.['15m'], now, { lookbackBars: 1, minWickFrac: 0.38 });
  const hasRawRaidFrames = r5.hasBars || r15.hasBars;
  const bullRaid = hasRawRaidFrames
    ? (r5.bullRaid || r15.bullRaid)
    : ((pa.sweeps15m?.long || 0) > 0 || (pa.sweeps5m?.long || 0) > 0);
  const bearRaid = hasRawRaidFrames
    ? (r5.bearRaid || r15.bearRaid)
    : ((pa.sweeps15m?.short || 0) > 0 || (pa.sweeps5m?.short || 0) > 0);

  if (bullRaid && !(trades30 >= 15 && buyPct30 !== null && buyPct30 < 42) && (bidAbsorb || (trades30 >= 10 && buyPct30 !== null && buyPct30 >= 55) || (queueImb !== null && queueImb >= 0.18))) {
    return { triggered: true, side: 'LONG', kind: 'STOP_RAID_RECLAIM', scoreBonus: 18, raidExtremePx: r5.bullExtreme ?? r15.bullExtreme ?? null, summaryTr: 'Alt stop-avı fitili geri alındı + alıcı emilimi' };
  }
  if (bearRaid && !(trades30 >= 15 && buyPct30 !== null && buyPct30 > 58) && (askAbsorb || (trades30 >= 10 && buyPct30 !== null && buyPct30 <= 45) || (queueImb !== null && queueImb <= -0.18))) {
    return { triggered: true, side: 'SHORT', kind: 'STOP_RAID_RECLAIM', scoreBonus: 18, raidExtremePx: r5.bearExtreme ?? r15.bearExtreme ?? null, summaryTr: 'Üst stop-avı fitili geri alındı + satıcı emilimi' };
  }
  if (wsLongLiq >= 4500 && wsLongLiq > wsShortLiq * 1.6 && (bidAbsorb || (trades30 >= 15 && buyPct30 !== null && buyPct30 >= 57)) && (oiDelta === null || oiDelta <= 0.08)) {
    return { triggered: true, side: 'LONG', kind: 'FORCED_LIQ_EXHAUSTION', scoreBonus: 18, raidExtremePx: null, summaryTr: 'Zorunlu LONG likidasyon süpürmesi sonrası dönüş akışı' };
  }
  if (wsShortLiq >= 4500 && wsShortLiq > wsLongLiq * 1.6 && (askAbsorb || (trades30 >= 15 && buyPct30 !== null && buyPct30 <= 43)) && (oiDelta === null || oiDelta <= 0.08)) {
    return { triggered: true, side: 'SHORT', kind: 'FORCED_LIQ_EXHAUSTION', scoreBonus: 18, raidExtremePx: null, summaryTr: 'Zorunlu SHORT likidasyon sıkıştırması sonrası satıcı dönüşü' };
  }
  const trades120 = finite(w120?.trades) ?? 0;
  const hasTrapDir = dir => traps.some(t => String(t?.direction ?? t?.[3] ?? '').toUpperCase() === dir && (finite(t?.barsAgo ?? t?.[6]) ?? 0) <= 2);
  if ((String(longFlow?.trapReason || '').includes('RESISTANCE_WALL_PULLED') || hasTrapDir('DOWN')) && trades30 >= 20 && trades120 >= 60 && buyPct120 !== null && buyPct120 <= 47 && buyPct30 !== null && buyPct30 >= 58) {
    return { triggered: true, side: 'LONG', kind: 'FAKE_BREAKOUT_CVD_TRAP', scoreBonus: 18, raidExtremePx: null, summaryTr: 'Sahte aşağı kırılım CVD tuzağı (satıcı tükendi, 30s alıcı üstün)' };
  }
  if ((String(shortFlow?.trapReason || '').includes('SUPPORT_WALL_PULLED') || hasTrapDir('UP')) && trades30 >= 20 && trades120 >= 60 && buyPct120 !== null && buyPct120 >= 53 && buyPct30 !== null && buyPct30 <= 42) {
    return { triggered: true, side: 'SHORT', kind: 'FAKE_BREAKOUT_CVD_TRAP', scoreBonus: 18, raidExtremePx: null, summaryTr: 'Sahte yukarı kırılım CVD tuzağı (alıcı tükendi, 30s satıcı üstün)' };
  }
  return { triggered: false, side: null, kind: null, scoreBonus: 0, raidExtremePx: null, summaryTr: null };
}

function computeInstitutionalFootprint({ chartNow = null, humanChart = null, deriv = null, takerFlow = null, longFlow = null, shortFlow = null, latestLiq = null, book = null, frames = null, now = Date.now() } = {}) {
  const finite = numOrNull; // R2544.356: okunamayan akış %0 alış sayılıyor, SHORT lehine sahte dönüş üretiyordu (Kural H.3)
  const w30 = takerFlow?.windows?.['30s'], w120 = takerFlow?.windows?.['120s'];
  const buyPct30 = finite(w30?.buyPct), buyPct120 = finite(w120?.buyPct);
  const delta120 = finite(w120?.deltaQuote);
  const trades120 = finite(w120?.trades) ?? 0;
  const quote120 = (finite(w120?.buyQuote) ?? 0) + (finite(w120?.sellQuote) ?? 0);
  const meaningfulFlow = takerFlow?.available === true && trades120 >= 40 && quote120 >= 20000;
  const oiDelta = finite(deriv?.oi?.delta5mPct), fundPct = finite(deriv?.funding?.ratePct);
  const topLS = finite(deriv?.topTraderPosLS), globLS = finite(deriv?.globalAccLS);
  const mp = computeMicropriceSignal(book, 'LONG');
  const queueImb = mp.available ? mp.queueImb : null;
  const pa = humanChart?.paCore || {};
  const traps = Array.isArray(humanChart?.wicksAndTraps?.breakoutTraps) ? humanChart.wicksAndTraps.breakoutTraps : [];
  const isRecentSweepTrap = (t, dir) => {
    const typ = String(t?.type ?? t?.[2] ?? '').toUpperCase();
    const d = String(t?.direction ?? t?.[3] ?? '').toUpperCase();
    const ago = finite(t?.barsAgo ?? t?.[6]) ?? 0;
    const inside = (t?.stillInside ?? t?.[7]) !== false;
    return d === dir && ago <= 2 && inside && (typ.includes('SWEEP') || typ.includes('REJECT') || typ.includes('TRAP') || typ.includes('FAIL'));
  };
  const rf5 = scanRecentStopRaid(frames?.['5m'], now, { lookbackBars: 2, minWickFrac: 0.35 });
  const rf15 = scanRecentStopRaid(frames?.['15m'], now, { lookbackBars: 2, minWickFrac: 0.35 });
  const hasRawSweepFrames = rf5.hasBars || rf15.hasBars;
  const bullSweep = (hasRawSweepFrames ? (rf5.bullRaid || rf15.bullRaid) : ((pa.sweeps15m?.long || 0) > 0 || (pa.sweeps5m?.long || 0) > 0)) || traps.some(t => isRecentSweepTrap(t, 'DOWN'));
  const bearSweep = (hasRawSweepFrames ? (rf5.bearRaid || rf15.bearRaid) : ((pa.sweeps15m?.short || 0) > 0 || (pa.sweeps5m?.short || 0) > 0)) || traps.some(t => isRecentSweepTrap(t, 'UP'));
  const bidAbsorb = hasSideAbsorption(longFlow?.absorption, 'BID') || hasSideAbsorption(shortFlow?.absorption, 'BID');
  const askAbsorb = hasSideAbsorption(longFlow?.absorption, 'ASK') || hasSideAbsorption(shortFlow?.absorption, 'ASK');
  const sumWalls = arr => (Array.isArray(arr) ? arr : []).reduce((a, w) => a + (finite(w?.quote) || 0), 0);
  const maxPersist = arr => (Array.isArray(arr) ? arr : []).reduce((m, w) => Math.max(m, finite(w?.persistence) || 0), 0);
  const bidWallsArr = longFlow?.bidWalls || shortFlow?.bidWalls || [], askWallsArr = longFlow?.askWalls || shortFlow?.askWalls || [];
  const bidWallUsd = sumWalls(bidWallsArr), askWallUsd = sumWalls(askWallsArr);
  const wsLongLiq = finite(latestLiq?.ws15m?.longQuote ?? latestLiq?.ws15m?.longUsd) ?? 0;
  const wsShortLiq = finite(latestLiq?.ws15m?.shortQuote ?? latestLiq?.ws15m?.shortUsd) ?? 0;
  const trapLongReason = String(longFlow?.trapReason || ''), trapShortReason = String(shortFlow?.trapReason || '');
  const supportPulled = trapLongReason.includes('SUPPORT_WALL_PULLED');
  const resistPulled = trapShortReason.includes('RESISTANCE_WALL_PULLED') || trapLongReason.includes('RESISTANCE_WALL_PULLED');
  const tr = chartNow?.trends || {};
  const upTfCount = ['5m', '15m', '1h', '4h'].filter(tf => tr[tf] === 'UP').length;
  const downTfCount = ['5m', '15m', '1h', '4h'].filter(tf => tr[tf] === 'DOWN').length;

  let regime = 'NEUTRAL_FOOTPRINT', favorableSide = null, activeTrainSide = null, trapAgainstSide = null, reversalConfirmed = false;
  const upBias = upTfCount >= 3 || (tr['5m'] === 'UP' && tr['15m'] === 'UP');
  const downBias = downTfCount >= 3 || (tr['5m'] === 'DOWN' && tr['15m'] === 'DOWN');
  const pos15Fp = finite(pa.range15PosPct);
  const allowQueueBullRev = queueImb !== null && queueImb >= 0.25 && (pos15Fp === null || pos15Fp < 80) && (buyPct120 === null || buyPct120 >= 50);
  const allowBullRev = downBias
    ? ((bidAbsorb || resistPulled) && buyPct30 !== null && buyPct30 >= 57)
    : (bidAbsorb || resistPulled || (buyPct30 !== null && buyPct30 >= 56) || allowQueueBullRev);
  const allowBearRev = upBias
    ? ((askAbsorb || supportPulled) && buyPct30 !== null && buyPct30 <= 43 && (oiDelta === null || oiDelta <= -0.15))
    : (askAbsorb || supportPulled || (buyPct30 !== null && buyPct30 <= 44) || (oiDelta !== null && oiDelta <= -0.18 && (buyPct30 === null || buyPct30 <= 50)));

  if ((bullSweep || wsLongLiq > wsShortLiq * 1.5 + 5000) && allowBullRev) {
    regime = 'MM_STOP_HUNT_REVERSAL_LONG'; favorableSide = 'LONG'; reversalConfirmed = true;
  } else if ((bearSweep || wsShortLiq > wsLongLiq * 1.5 + 5000) && allowBearRev) {
    regime = 'MM_STOP_HUNT_REVERSAL_SHORT'; favorableSide = 'SHORT'; reversalConfirmed = true;
  } else if ((bidAbsorb && (buyPct30 === null || buyPct30 >= 48) && !supportPulled) || (bidWallUsd >= Math.max(1500, askWallUsd * 2.2) && maxPersist(bidWallsArr) >= 0.35 && (buyPct30 ?? 50) >= 52)) {
    regime = 'MM_ICEBERG_ABSORPTION_LONG'; favorableSide = 'LONG'; reversalConfirmed = true;
  } else if ((askAbsorb && (buyPct30 === null || buyPct30 <= 52) && !resistPulled) || (askWallUsd >= Math.max(1500, bidWallUsd * 2.2) && maxPersist(askWallsArr) >= 0.35 && (buyPct30 ?? 50) <= 48)) {
    regime = 'MM_ICEBERG_ABSORPTION_SHORT'; favorableSide = 'SHORT'; reversalConfirmed = true;
  } else if (fundPct !== null && fundPct >= 0.12 && (oiDelta ?? 0) <= 0 && ((queueImb !== null && queueImb <= -0.42) || askAbsorb || (buyPct30 !== null && buyPct30 <= 48))) {
    regime = 'MM_LATE_RETAIL_DISTRIBUTION_TRAP'; favorableSide = 'SHORT'; trapAgainstSide = 'LONG'; reversalConfirmed = true;
  } else if (fundPct !== null && fundPct <= -0.12 && (oiDelta ?? 0) >= 0.12 && ((queueImb !== null && queueImb >= 0.42) || bidAbsorb || (buyPct30 !== null && buyPct30 >= 54))) {
    regime = 'MM_LATE_SHORT_CROWD_SQUEEZE_TRAP'; favorableSide = 'LONG'; trapAgainstSide = 'SHORT'; reversalConfirmed = true;
  } else if (meaningfulFlow && buyPct120 !== null && buyPct120 >= 58 && buyPct30 !== null && buyPct30 >= 58 && ((oiDelta ?? 0) >= 0.12 || (delta120 ?? 0) >= 35000 || (topLS !== null && globLS !== null && topLS > globLS * 1.25)) && !askAbsorb) {
    regime = 'WHALE_ALGO_TWAP_ACCUMULATION_LONG'; favorableSide = 'LONG'; activeTrainSide = 'LONG';
  } else if (meaningfulFlow && buyPct120 !== null && buyPct120 <= 42 && buyPct30 !== null && buyPct30 <= 42 && ((oiDelta ?? 0) >= 0.12 || (delta120 ?? 0) <= -35000) && !bidAbsorb) {
    regime = 'WHALE_ALGO_TWAP_DISTRIBUTION_SHORT'; favorableSide = 'SHORT'; activeTrainSide = 'SHORT';
  }
  if (!reversalConfirmed && !activeTrainSide) {
    if (upTfCount >= 3 && tr['15m'] === 'UP' && (!meaningfulFlow || (buyPct30 ?? 50) >= 48)) {
      if (regime === 'NEUTRAL_FOOTPRINT') regime = 'MULTI_TF_MOMENTUM_TRAIN_LONG';
      favorableSide = 'LONG'; activeTrainSide = 'LONG';
    } else if (downTfCount >= 3 && tr['15m'] === 'DOWN' && (!meaningfulFlow || (buyPct30 ?? 50) <= 52)) {
      if (regime === 'NEUTRAL_FOOTPRINT') regime = 'MULTI_TF_MOMENTUM_TRAIN_SHORT';
      favorableSide = 'SHORT'; activeTrainSide = 'SHORT';
    }
  }
  return {
    regime, favorableSide, activeTrainSide, trapAgainstSide, reversalConfirmed,
    buyPct30, buyPct120, oiDelta5mPct: oiDelta, queueImb,
    basis: 'PROBABILISTIC_PUBLIC_FOOTPRINT_NOT_MM_IDENTITY'
  };
}

function createShadowAndRegretStore({ dataDir = null, clock = () => Date.now(), onResolve = null } = {}) {
  const dir = dataDir ? path.join(dataDir, 'spartacus') : null;
  const shadowFile = dir ? path.join(dir, 'spartacus-shadow-p1r.json') : null;
  const regretFile = dir ? path.join(dir, 'spartacus-regret.json') : null;
  const readList = file => {
    if (!file) return [];
    try { const a = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; }
  };
  const writeList = (file, rows) => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(rows)); fs.renameSync(file + '.tmp', file); } catch {}
  };
  let shadows = readList(shadowFile).slice(-240);
  let regrets = readList(regretFile).slice(-120);

  function recordForecasts({ sym, closedAt, packedAt, plans = [], forecasts = null, decision = 'WAIT', oppScore = null, agents = null, chosenSide = null } = {}) {
    if (!sym || !forecasts || typeof forecasts !== 'object') return 0;
    let added = 0;
    for (const side of ['LONG', 'SHORT']) {
      // R2544.308: finite(null) === 0 tuzağı; JEV'in vermediği olasılık 0 diye karneye yazılmaz
      const p1R = isNum(forecasts[side]) ? forecasts[side] : null;
      const plan = plans.find(p => p?.side === side);
      if (p1R === null || !plan || !(plan.px > 0) || !(plan.stopPx > 0)) continue;
      const id = `${sym}:${side}:${closedAt}`;
      if (shadows.some(x => x.id === id)) continue;
      const tp1R = Number((2 * plan.px - plan.stopPx).toPrecision(10));
      shadows.push({
        id, sym, side, closedAt, at: packedAt, px: plan.px, stopPx: plan.stopPx, tp1R,
        p1R: r4(p1R), decision, oppScore, deadlineAt: packedAt + 4 * 3600e3, resolved: false, hit1R: null,
        labelVersion: 2, labelStatus: 'PENDING',
        ...(chosenSide === 'LONG' || chosenSide === 'SHORT' ? { secilen: chosenSide === side } : {}), // R2544.308 D: JEV'in onayladığı yön mü
        ...(agents && agents[side] && typeof agents[side] === 'object' ? { agentP: agents[side] } : {}), // R2544.285 LİDER: her ajanın bu yön için tahmini
        ...(plan.stopBasis ? { stopBasis: plan.stopBasis } : {}) // R2544.289 STOP ajanı: planın stop türü
      });
      added++;
    }
    if (added) {
      if (shadows.length > 240) shadows = shadows.slice(-240);
      writeList(shadowFile, shadows);
    }
    return added;
  }

  // R2544.308 D: JEV onayından sonra girişi kesen kalkanın adı (ya da GIRILDI) aynı incelemenin satırına yazılır.
  // Böylece kalkan karnesi (kestiği onayların +1R isabeti) gölge sonuçlarından doğrudan okunur.
  function setGate(sym, side, closedAt, gate, at = null) {
    if (!sym || !gate || (side !== 'LONG' && side !== 'SHORT')) return false;
    const row = shadows.find(x => x.id === `${sym}:${side}:${closedAt}`);
    if (!row || (at !== null && row.at !== at)) return false;
    row.gate = String(gate).slice(0, 48);
    writeList(shadowFile, shadows);
    return true;
  }
  function gateSummary() {
    const out = {};
    for (const x of shadows) {
      if (!x.gate) continue;
      const g = out[x.gate] || (out[x.gate] = { n: 0, cozulen: 0, hedef: 0 });
      g.n++;
      if (x.labelVersion === 2 && ['STOP', 'TARGET', 'HORIZON'].includes(x.labelStatus)) { g.cozulen++; if (x.hit1R === true) g.hedef++; }
    }
    for (const g of Object.values(out)) g.isabetPct = g.cozulen ? Math.round((g.hedef / g.cozulen) * 100) : null;
    return out;
  }

  // R2544.287: tahmini JEV'den sonra gelen ajan (KRONOS) satıra sonuç gelmeden eklenir; sonuçlanmış satıra eklenmez (geleceği görmez)
  // R2544.288: yalnız aynı incelemede (at = packedAt) yazılan satıra; o ajanın ilk tahmini kalır (aynı 15 dk mumda ikinci inceleme üstüne yazmaz)
  function addAgentP(sym, closedAt, agentId, pBySide, at = null) {
    if (!sym || !agentId || !pBySide || typeof pBySide !== 'object') return 0;
    let n = 0;
    for (const side of ['LONG', 'SHORT']) {
      const p = finite(pBySide[side]);
      const row = shadows.find(x => x.id === `${sym}:${side}:${closedAt}`);
      if (p === null || !row || row.resolved || !row.agentP) continue;
      if ((at !== null && row.at !== at) || row.agentP[agentId] != null) continue;
      row.agentP = { ...row.agentP, [agentId]: r4(Math.min(0.99, Math.max(0.01, p))) }; n++;
    }
    if (n) writeList(shadowFile, shadows);
    return n;
  }

  function recordEarlyExit(rec) {
    if (!rec || !rec.id || !spartacusExitAttribution(rec).exitLearningEligible) return false;
    if (regrets.some(x => x.id === rec.id)) return false;
    const closedAt = Date.parse(rec.exitAt || '') || clock();
    if (!(rec.entry > 0) || !(rec.initialStop > 0)) return false;
    regrets.push({
      id: rec.id, sym: rec.sym, side: rec.side, closedAt, entry: rec.entry, stopPx: rec.initialStop,
      slPct: rec.slPct || 0.01, realizedR: finite(rec.rMultiple) ?? 0,
      deadlineAt: closedAt + 3600e3, resolved: false, prematureCut: null, maxFavR: null
    });
    if (regrets.length > 120) regrets = regrets.slice(-120);
    writeList(regretFile, regrets);
    return true;
  }

  function resolveWithBars(sym, bars5m) {
    const s = String(sym || '').toUpperCase();
    const bars = Array.isArray(bars5m) ? bars5m : [];
    if (!s || !bars.length) return 0;
    const latestClose = finite(bars.at(-1)?.closeTime) || 0;
    let sChanged = 0, rChanged = 0;
    for (const row of shadows) {
      if (row.resolved || row.sym !== s || row.labelVersion !== 2) continue;
      const long = row.side === 'LONG';
      let status = null, hit1R = null, previousOpen = null;
      const first = bars.findIndex(c => Number.isFinite(c?.openTime) && Number.isFinite(c?.closeTime)
        && c.openTime <= row.at && c.closeTime >= row.at);
      if (first < 0) continue;
      for (let i = first; i < bars.length; i++) {
        const c = bars[i];
        if (!Number.isFinite(c?.openTime) || !Number.isFinite(c?.closeTime)) { status = 'UNKNOWN_BAD_BAR'; break; }
        if (c.openTime > row.deadlineAt) break;
        if (previousOpen !== null && c.openTime !== previousOpen + 300000) { status = 'UNKNOWN_DATA_GAP'; break; }
        previousOpen = c.openTime;
        if (i === first && c.openTime < row.at) {
          const partialStop = long ? c.low <= row.stopPx : c.high >= row.stopPx;
          const partialTarget = long ? c.high >= row.tp1R : c.low <= row.tp1R;
          if (partialStop || partialTarget) { status = 'UNKNOWN_PARTIAL_CANDLE'; break; }
          continue;
        }
        if (c.closeTime <= row.at || c.openTime >= row.deadlineAt) continue;
        // The 4h boundary may cut through a 5m bar. If that bar touches either
        // barrier, OHLC cannot prove whether it happened before the horizon.
        if (c.openTime < row.deadlineAt && c.closeTime > row.deadlineAt) {
          const horizonStop = long ? c.low <= row.stopPx : c.high >= row.stopPx;
          const horizonTarget = long ? c.high >= row.tp1R : c.low <= row.tp1R;
          if (horizonStop || horizonTarget) { status = 'UNKNOWN_PARTIAL_HORIZON'; break; }
          continue;
        }
        const hitStop = long ? c.low <= row.stopPx : c.high >= row.stopPx;
        const hitTarget = long ? c.high >= row.tp1R : c.low <= row.tp1R;
        if (hitStop && hitTarget) { status = 'UNKNOWN_INTRABAR_ORDER'; break; }
        if (hitStop) { status = 'STOP'; hit1R = false; break; }
        if (hitTarget) { status = 'TARGET'; hit1R = true; break; }
      }
      if (!status && latestClose >= row.deadlineAt && bars.at(-1)?.closeTime >= row.deadlineAt) { status = 'HORIZON'; hit1R = false; }
      if (status) {
        row.resolved = true; row.labelStatus = status; row.hit1R = hit1R; sChanged++;
        if (['STOP', 'TARGET', 'HORIZON'].includes(status) && typeof onResolve === 'function') { try { onResolve(row); } catch {} }
      }
    }
    for (const row of regrets) {
      if (row.resolved || row.sym !== s) continue;
      const long = row.side === 'LONG', risk = row.entry * row.slPct;
      let done = false, hitStop = false, maxFavR = 0;
      for (const c of bars) {
        if (!(c?.closeTime > row.closedAt && c.closeTime <= row.deadlineAt)) continue;
        const fav = risk > 0 ? (long ? c.high - row.entry : row.entry - c.low) / risk : 0;
        if (fav > maxFavR) maxFavR = fav;
        const stopped = long ? c.low <= row.stopPx : c.high >= row.stopPx;
        if (stopped) { done = true; hitStop = true; break; }
        if (maxFavR >= 1.0) { done = true; hitStop = false; break; }
      }
      if (!done && latestClose >= row.deadlineAt) done = true;
      if (done) {
        row.resolved = true;
        row.maxFavR = r2(maxFavR);
        row.prematureCut = !hitStop && maxFavR >= 1.0 && row.realizedR < 0.25;
        row.savedExit = hitStop && row.realizedR > -0.9;
        rChanged++;
      }
    }
    if (sChanged) writeList(shadowFile, shadows);
    if (rChanged) writeList(regretFile, regrets);
    return sChanged + rChanged;
  }

  // R2544.285 TABAN ajanı: bu yönün son 120 sonuçlanmış tahminindeki +1R oranı (Laplace düzeltmeli); en az 8 sonuç
  function baseRate(side) {
    const arr = shadows.filter(x => x.labelVersion === 2 && ['STOP', 'TARGET', 'HORIZON'].includes(x.labelStatus) && x.side === side).slice(-120);
    if (arr.length < 8) return null;
    return r4((arr.filter(x => x.hit1R === true).length + 1) / (arr.length + 2));
  }
  // R2544.289 STOP ajanı: aynı stop türündeki son 120 sonuçlanmış gölge tahminde +1R oranı (Laplace); 8'den azsa susar
  function baseRateByStop(stopBasis) {
    if (!stopBasis) return null;
    const arr = shadows.filter(x => x.labelVersion === 2 && ['STOP', 'TARGET', 'HORIZON'].includes(x.labelStatus) && x.stopBasis === stopBasis).slice(-120);
    if (arr.length < 8) return null;
    return r4((arr.filter(x => x.hit1R === true).length + 1) / (arr.length + 2));
  }
  function calibrationSummary() {
    const done = shadows.filter(x => x.labelVersion === 2 && ['STOP', 'TARGET', 'HORIZON'].includes(x.labelStatus));
    if (done.length < 8) return null;
    const meanPred = done.reduce((a, x) => a + (x.p1R || 0), 0) / done.length;
    const hits = done.filter(x => x.hit1R === true).length;
    const nearEdge = done.filter(x => x.p1R >= 0.44 && x.p1R <= 0.54);
    const nearHits = nearEdge.filter(x => x.hit1R === true).length;
    const sideStat = side => {
      const arr = done.filter(x => x.side === side);
      if (arr.length < 4) return null;
      return {
        samples: arr.length,
        meanPredP1R: r4(arr.reduce((a, x) => a + (x.p1R || 0), 0) / arr.length),
        actualHit1RPct: Math.round((arr.filter(x => x.hit1R === true).length / arr.length) * 100)
      };
    };
    return {
      samples: done.length,
      meanPredP1R: r4(meanPred),
      actualHit1RPct: Math.round((hits / done.length) * 100),
      nearEdgeSamples: nearEdge.length,
      nearEdgeHit1RPct: nearEdge.length ? Math.round((nearHits / nearEdge.length) * 100) : null,
      bySide: { LONG: sideStat('LONG'), SHORT: sideStat('SHORT') }
    };
  }

  function calibrateApprovedP1R(rawP1R, side, { institutionalFootprint = null, oppScore = 0, distributionAligned = false } = {}) {
    if (!Number.isFinite(rawP1R)) return { p1R: rawP1R, rawP1R, delta: 0, reason: null };
    const sideDone = shadows.filter(x => x.resolved === true && x.side === side);
    if (sideDone.length < 12) return { p1R: r4(rawP1R), rawP1R: r4(rawP1R), delta: 0, reason: 'INSUFFICIENT_SHADOW_SAMPLES' };
    const meanPred = sideDone.reduce((a, x) => a + (x.p1R || 0), 0) / sideDone.length;
    const actualRate = sideDone.filter(x => x.hit1R === true).length / sideDone.length;
    const oppSide = side === 'LONG' ? 'SHORT' : 'LONG';
    if (actualRate - meanPred >= 0.12 && rawP1R >= 0.42 && rawP1R < 0.54
        && institutionalFootprint?.trapAgainstSide !== side
        && institutionalFootprint?.activeTrainSide !== oppSide
        && (institutionalFootprint?.favorableSide === side || oppScore >= 75)) {
      const delta = r4(clamp((actualRate - rawP1R) * 0.18, 0, 0.055));
      return { p1R: r4(clamp(rawP1R + delta, 0, 0.95)), rawP1R: r4(rawP1R), delta, reason: 'SHADOW_EMPIRICAL_UNDERPREDICTION_FIX' };
    }
    if (meanPred - actualRate >= 0.12 && !distributionAligned && institutionalFootprint?.favorableSide !== side && !institutionalFootprint?.reversalConfirmed) {
      const delta = -r4(clamp((rawP1R - actualRate) * 0.18, 0, 0.045));
      return { p1R: r4(clamp(rawP1R + delta, 0.05, 0.95)), rawP1R: r4(rawP1R), delta, reason: 'SHADOW_EMPIRICAL_OVERPREDICTION_SHRINK' };
    }
    return { p1R: r4(rawP1R), rawP1R: r4(rawP1R), delta: 0, reason: null };
  }

  function regretSummary() {
    const done = regrets.filter(x => x.resolved === true);
    if (!done.length) return { n: 0, prematureCuts: 0, savedExits: 0, netRegretR: 0 };
    const prematureCuts = done.filter(x => x.prematureCut).length;
    const savedExits = done.filter(x => x.savedExit).length;
    const netRegretR = r2(done.reduce((a, x) => a + (x.prematureCut ? (1.0 - x.realizedR) : x.savedExit ? (-1.0 - x.realizedR) : 0), 0));
    return { n: done.length, prematureCuts, savedExits, netRegretR };
  }

  return { recordForecasts, setGate, gateSummary, addAgentP, recordEarlyExit, resolveWithBars, calibrationSummary, baseRate, baseRateByStop, calibrateApprovedP1R, regretSummary, _rows: () => ({ shadows, regrets }) };
}

function scoreCommanderOpportunity({ plans = [], ev = null, uRow = null, micro = null, deriv = null, positioningMatrix = null, institutionalFootprint = null, predatorTrap = null, takerFlow = null, book = null, volatilePulse = null } = {}) {
  const planList = Array.isArray(plans) ? plans : [];
  const hc = ev?.humanChart || {};
  const pa = hc.paCore || {};
  const bias = ev?.bias || {};
  const forms = Array.isArray(hc.formations) ? hc.formations : [];
  const obs = Array.isArray(hc.orderBlocks) ? hc.orderBlocks : [];
  const fvgs = Array.isArray(hc.fvg) ? hc.fvg : [];
  const setups = Array.isArray(ev?.all) ? ev.all : [];
  const app = String(uRow?.approach || '');
  const chg24 = finite(uRow?.chg24);
  const oiDelta = finite(deriv?.oi?.delta5mPct);
  const buyPct30 = finite(takerFlow?.windows?.['30s']?.buyPct);
  const trades30 = finite(takerFlow?.windows?.['30s']?.trades) ?? 0;
  const isEarlyIgnition = ['ERKEN_TOP3_ATESLEME', 'SIKISMA_PATLAMA_ADAYI', 'TOP3_CANDIDATE', 'HIZLA_TIRMANIYOR'].includes(app) && (chg24 === null || chg24 <= 12);
  const isOverextendedGainer = chg24 !== null && chg24 >= 20;
  const hasShortExhaustion = Boolean((institutionalFootprint?.reversalConfirmed && institutionalFootprint?.favorableSide === 'SHORT') || (oiDelta !== null && oiDelta <= -0.12) || (trades30 >= 20 && buyPct30 !== null && buyPct30 <= 45));
  const scoreSide = side => {
    const plan = planList.find(p => p?.side === side);
    if (!plan) return { score: 0, signals: [] };
    const long = side === 'LONG', signals = [plan.stopBasis || '15M_CANDLE'];
    let sc = 25;
    if (plan.stopBasis === '15M_ZONE_STRUCTURE') sc += 8;
    else if (plan.stopBasis === '1M_VURKAC_SWING') sc += 6;
    if (plan.nextLiqR === null || plan.nextLiqR >= 2.5) { sc += 8; signals.push('WIDE_ROOM'); }
    else if (plan.nextLiqR >= 1.8) { sc += 4; }
    const feeR = finite(plan.feeR) ?? (plan.stopPct > 0 ? 0.0012 / plan.stopPct : 0.2);
    if (feeR <= 0.09) { sc += 5; signals.push('LOW_FEE_R'); }
    if (setups.some(s => s?.side === side)) { sc += 22; signals.push('CLASSICAL_SETUP'); }
    const sweep15 = long ? (pa.sweeps15m?.long || 0) : (pa.sweeps15m?.short || 0);
    const sweep5 = long ? (pa.sweeps5m?.long || 0) : (pa.sweeps5m?.short || 0);
    if (sweep15 > 0 || sweep5 > 0) { sc += 12; signals.push(sweep15 > 0 ? 'SFP_15M' : 'SFP_5M'); }
    if (predatorTrap?.triggered && predatorTrap.side === side) { sc += predatorTrap.scoreBonus || 18; signals.push('PREDATOR_COUNTER_TRAP:' + predatorTrap.kind); }
    if (forms.some(f => f?.side === side)) { sc += 8; signals.push('FORMATION'); }
    const obFvgNear = obs.some(o => o?.near && !o.broken && (long ? o.side === 'BULL' : o.side === 'BEAR'))
      || fvgs.some(g => g?.near && (long ? g.side === 'BULL' : g.side === 'BEAR'))
      || (long ? hc.fiboOte?.inLongOte === true : hc.fiboOte?.inShortOte === true);
    if (obFvgNear) { sc += 8; signals.push('ZONE_CONFLUENCE'); }
    const wantTrend = long ? 'BULLISH' : 'BEARISH', oppTrend = long ? 'BEARISH' : 'BULLISH';
    if (bias.m15 === wantTrend) sc += 8;
    if (bias.h1 === wantTrend) sc += 6;
    if (bias.h1 === oppTrend && bias.h4 === oppTrend) sc -= 8;
    const pos15 = finite(pa.range15PosPct);
    if (pos15 !== null && (long ? pos15 >= 90 : pos15 <= 10)) sc -= 10;
    if (pa.preMove?.direction === side && finite(pa.preMove?.score) >= 45) { sc += 5; signals.push('PREMOVE'); }
    if (long && isEarlyIgnition) {
      sc += 16; signals.push('EARLY_TOP3_IGNITION_LONG');
      if ((finite(uRow?.shortGainPct) ?? 0) >= 0.45 || (finite(uRow?.rankJump) ?? 0) >= 6) sc += 6;
    }
    if (isOverextendedGainer) {
      if (long && ((oiDelta ?? 0) <= 0 || (pos15 ?? 50) >= 85) && institutionalFootprint?.favorableSide !== 'LONG') { sc -= 18; signals.push('OVEREXTENDED_GAINER_CHASE_RISK'); }
      if (!long && hasShortExhaustion) { sc += 12; signals.push('GAINER_EXHAUSTION_SHORT'); }
    }
    if (positioningMatrix?.favorableSide) {
      if (positioningMatrix.favorableSide === side) { sc += 10; signals.push(positioningMatrix.regime); }
      else sc -= 8;
    }
    if (institutionalFootprint?.favorableSide === side) {
      sc += institutionalFootprint.reversalConfirmed ? 14 : 10;
      signals.push(institutionalFootprint.regime);
    } else if (institutionalFootprint?.activeTrainSide && institutionalFootprint.activeTrainSide !== side && !institutionalFootprint.reversalConfirmed) {
      sc -= 16; signals.push('AGAINST_WHALE_FLOW');
    }
    if (institutionalFootprint?.trapAgainstSide === side) {
      sc -= 16; signals.push('MM_DISTRIBUTION_TRAP');
    }
    const microState = String(micro?.state || '').toUpperCase();
    const imb = finite(micro?.depth20Imbalance);
    const takerContradicts = trades30 >= 20 && buyPct30 !== null && (long ? buyPct30 <= 42 : buyPct30 >= 58);
    if (!takerContradicts && (microState.includes('SUPPORT') || (imb !== null && (long ? imb >= 0.12 : imb <= -0.12)))) { sc += 6; signals.push('FLOW_SUPPORT'); }
    else if (microState.includes('TRAP_RISK')) { sc -= 12; signals.push('TRAP_RISK'); }
    if (volatilePulse) {
      const vpAligned = (long && (volatilePulse.regime === 'IGNITION_VACUUM_LONG' || volatilePulse.regime === 'EXHAUSTION_REVERSAL_LONG'))
        || (!long && (volatilePulse.regime === 'IGNITION_VACUUM_SHORT' || volatilePulse.regime === 'EXHAUSTION_REVERSAL_SHORT'));
      const vpOpposed = (long && (volatilePulse.regime === 'IGNITION_VACUUM_SHORT' || volatilePulse.regime === 'EXHAUSTION_REVERSAL_SHORT'))
        || (!long && (volatilePulse.regime === 'IGNITION_VACUUM_LONG' || volatilePulse.regime === 'EXHAUSTION_REVERSAL_LONG'));
      if (vpAligned) { sc += 10; signals.push('VPKE_' + volatilePulse.regime); }
      else if (vpOpposed) { sc -= 14; signals.push('VPKE_OPPOSED'); }
    }
    if ((oiDelta ?? 0) > 0.2) sc += 4;
    if ((finite(uRow?.spreadBps) ?? 99) <= 5) sc += 4;
    return { score: Math.max(0, Math.min(100, Math.round(sc))), signals };
  };
  const l = scoreSide('LONG'), s = scoreSide('SHORT');
  const best = s.score > l.score ? { side: 'SHORT', ...s } : { side: 'LONG', ...l };
  const mp = best.side ? computeMicropriceSignal(book, best.side) : { available: false };
  return {
    bestSide: best.score > 0 ? best.side : null, bestScore: best.score, longScore: l.score, shortScore: s.score, signals: best.signals,
    microprice: mp.available ? { microPx: mp.microPx, shiftBps: mp.shiftBps, queueSupport: mp.queueSupport, capBps: mp.recommendedIocCapBps } : null,
    ignition: isEarlyIgnition ? { app, chg24, rankJump: uRow?.rankJump ?? null, shortGainPct: uRow?.shortGainPct ?? null } : null
  };
}

// R2544.285 LİDER: Goxel ekranlarından olasılık — lehte/aleyhte farkı; 0,5 ± 0,2 × (lehte − aleyhte) / ekran (0,30…0,70)
function goxelToP(gxSide) {
  const sc = Array.isArray(gxSide?.screens) ? gxSide.screens : [];
  const v = sc.map(x => (typeof x?.against === 'boolean' ? x.against : (typeof x?.a === 'boolean' ? x.a : null))).filter(x => x !== null);
  if (v.length < 2) return null;
  const ag = v.filter(Boolean).length, fo = v.length - ag;
  return Math.round((0.5 + 0.2 * (fo - ag) / v.length) * 1e4) / 1e4;
}
function enrichCommanderGoxel(gxSide, side, { humanChart = null, chartNow = null, deriv = null, plan = null, unavailReason = null } = {}) {
  if (!gxSide || !Array.isArray(gxSide.screens) || !gxSide.screens.some(sc => sc?.t === 'giriş öncesi')) return gxSide;
  const long = side === 'LONG';
  const m15c = humanChart?.wicksAndTraps?.m15Candle || null;
  const brk = String(chartNow?.closed15m?.break || '').toUpperCase();
  const oppBreak = brk && (long ? (brk.includes('BEAR') || brk.includes('DOWN')) : (brk.includes('BULL') || brk.includes('UP')));
  const oppWick = m15c ? (finite(long ? m15c.upperWickPct : m15c.lowerWickPct) ?? 0) : 0;
  const grafAgainst = Boolean(oppBreak || oppWick >= 45);
  const grafTxt = m15c
    ? `15dk ${m15c.dir || 'MUM'} gövde %${Math.round(m15c.bodyPct ?? 0)} • ters fitil %${Math.round(oppWick)}`
    : (brk ? `15dk kırılım: ${brk}` : '15dk yapı dengeli');
  const feeR = plan?.stopPct > 0 ? r2(0.0012 / plan.stopPct) : null;
  const karAgainst = feeR !== null ? feeR > 0.12 : false;
  const karTxt = plan
    ? `ücret ${feeR}R • alan ${plan.nextLiqR != null ? plan.nextLiqR + 'R' : 'açık'}`
    : `plan dışı (${unavailReason || 'YOK'})`;
  const oiDelta = finite(deriv?.oi?.delta5mPct), fundPct = finite(deriv?.funding?.ratePct);
  const turevAgainst = (oiDelta !== null && oiDelta <= -1.0) || (fundPct !== null && (long ? fundPct >= 0.08 : fundPct <= -0.08));
  const turevTxt = `OI 5dk ${oiDelta !== null ? (oiDelta > 0 ? '+' : '') + r2(oiDelta) + '%' : 'yok'} • fon ${fundPct !== null ? r4(fundPct) + '%' : 'yok'}`;
  const screens = gxSide.screens.map(sc => {
    if (sc?.t !== 'giriş öncesi') return sc;
    if (sc.k === 'GRAFIK') return { ...sc, a: grafAgainst, t: grafTxt };
    if (sc.k === 'KAR') return { ...sc, a: karAgainst, t: karTxt };
    if (sc.k === 'TUREV') return { ...sc, a: turevAgainst, t: turevTxt };
    return sc;
  });
  return { ...gxSide, screens, against: screens.filter(sc => sc?.a === true).length };
}

function commanderCaseDigest(memory) {
  const metrics = ({ n, winPct, avgR, netUsd }) => ({ n, winPct, avgR, netUsd });
  const cases = memory.cases;
  const eligible = cases.filter(c => c.exitAttribution?.exitLearningEligible === true);
  const pool = eligible;
  const examples = [...new Set([
    pool.find(c=>c.netR>0), pool.find(c=>c.netR<0), pool.find(c=>c.hypothesis),
    ...eligible.slice(0, 2)
  ].filter(Boolean))].slice(0, 4);
  return {
    mode:memory.mode, overall:metrics(memory.overall), thisSetupSide:metrics(memory.thisSetupSide),
    thisCoin:metrics(memory.thisCoin),exitLearning:memory.exitLearning,
    decisionToOrder:memory.decisionToOrder,
    entryOnly:cases.filter(c=>c.exitAttribution?.exitLearningEligible!==true).slice(0,2).map(({sym,side,entryQuality,exitAttribution})=>({sym,side,entryQuality,exitAttribution})),
    cases:examples.map(({sym,side,setup,stopBasis,top3Agent,at,why,netR,mfeR,maeR,feeUsd,entryReason,hypothesis,exitAttribution,entryQuality,managementFlow})=>({
      sym,side,setup,at,why,netR,mfeR,maeR,feeUsd,exitAttribution,entryReason:entryReason?.slice(0,140)??null,
      ...(stopBasis?{stopBasis}:{}), ...(top3Agent?{top3Agent}:{}),
      ...(entryQuality?{entryQuality}:{}), ...(managementFlow?{managementFlow}:{}),
      ...(hypothesis?{hypothesis}: {})
    })),
    advisories:memory.advisories.slice(0,2),
    relatedArchive:memory.archive.coinLessons.slice(0,2)
  };
}

function commanderChartNow(context, book, timing) {
  const {coreFrames={},higherContext={},levelMap={}}=context;
  const price=(book.bid+book.ask)/2;
  const trends={'5m':coreFrames['5m']?.trend??null,'15m':coreFrames['15m']?.trend??null,
    '1h':higherContext['1h']?.trend??null,'4h':higherContext['4h']?.trend??null};
  const levels=[...(levelMap?.above??[]),...(levelMap?.below??[])].filter(l=>Number.isFinite(l?.p)&&l.p>0);
  const nearest=(direction)=>levels.filter(l=>direction*(l.p-price)>=0).sort((a,b)=>direction*(a.p-b.p))[0];
  const briefLevel=l=>l?{price:l.p,kind:l.k??null,bps:r2((l.p-price)/price*10000)}:null;
  const core=coreFrames['15m'],scan15=timing.frames?.['15m'],forming=scan15?.forming;
  const against=trend=>Object.keys(trends).filter(tf=>trends[tf]===trend);
  const latestPatterns=(tf,side,at)=>coreFrames[tf]?.patterns?.filter(p=>p.side===side&&p.status==='CONFIRMED'&&p.at===at)
    .slice(0,2).map(p=>p.type??p.name);
  return {trends,closed15m:{at:core?.asOf??null,close:core?.closedCandle?.close??null,break:core?.breakOfStructure??null},
    forming15m:forming?{observedAt:scan15.observedAt,direction:forming.direction,changePct:forming.changePct,last:forming.last}:null,
    below:briefLevel(nearest(-1)),above:briefLevel(nearest(1)),
    trendAgainst:{LONG:against('DOWN'),SHORT:against('UP')},
    closed5mPatterns:{LONG:latestPatterns('5m','LONG',coreFrames['5m']?.asOf)??[],
      SHORT:latestPatterns('5m','SHORT',coreFrames['5m']?.asOf)??[]}};
}

// ÇARK 4 — Birleşik Kalıcı Otopsi Beyni: tüm gerçek/TEST Spartacus derslerini diske yazar,
// yeniden başlatmada asla silinmez; kurulum/yön/coin/kayma karnesi çıkarır ve her kapanışta otopsi yazar.
// A server timestamp is sampled after send and before receipt. Use only the
// lower bound on local clock lead; never subtract the network round trip.
function provenClockLead(s,now,mono){
  if(!s||![s.sent,s.received,s.server,now].every(Number.isSafeInteger)||s.server<=0||
     !Number.isFinite(mono)||!Number.isFinite(s.mono)||mono<s.mono||
     s.received<s.sent||s.received-s.sent>800||now<s.received||now-s.received>60000||
     Math.abs(now-s.received-(mono-s.mono))>100)return 0;
  return s.sent>s.server&&s.sent-s.server<=5000?s.sent-s.server:0;
}
function acceptPositionQuote(sym,bid,ask,now,m,last,lead=0){
  if(!Number.isFinite(bid)||!Number.isFinite(ask)||bid<=0||ask<bid||m.symbol&&m.symbol!==sym)return false;
  const t=m.exchangeAt;
  if(![t,m.receivedAt].every(v=>Number.isSafeInteger(v)&&v>0&&v<=now)||
     !Number.isSafeInteger(lead)||lead<0||lead>5000||now-m.receivedAt>3000||now-t-lead>3000)return false;
  if(!Number.isSafeInteger(last?.exchangeAt))return true;
  if(t<last.exchangeAt)return false;
  const sequenced=Number.isSafeInteger(m.updateId)&&Number.isSafeInteger(last.updateId);
  return sequenced?m.updateId>last.updateId:t>last.exchangeAt;
}
function stopCostEvidence(l,exit,qty){
  const ep=l.entryPrice,first=l.initialStopPx??l.initialStop,initial=l.origQty??l.qty;
  if(!(ep>0&&first>0&&initial>0))return null;
  const stop=l.stopPx??first,sign=l.side==='LONG'?1:-1;
  const n=x=>Math.round(x*1e8)/1e8;
  return {version:1,stopRiskUsd:n(Math.abs(ep-first)*initial),plannedRiskUsd:n(ep*initial*(l.plannedSlPct??l.slPct)),
    finalStop:stop,adverseFillUsd:exit>0&&qty>0?n((stop-exit)*qty*sign):null};
}
function filledEntryRisk(lot) {
  const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0?v:null;
  const initialQty=positive(lot.origQty) ?? (lot.partialDone ? null : positive(lot.qty));
  const entry=positive(lot.entryPrice ?? lot.entry), slPct=positive(lot.slPct);
  const riskUsd=initialQty&&entry&&slPct ? initialQty*entry*slPct : null;
  return {riskUsd: Number.isFinite(riskUsd)&&riskUsd>0?riskUsd:null,initialQty,
    riskBasis:'INITIAL_FILLED_QTY_ENTRY_PRICE_SL_PCT',riskVersion:1};
}

function correctLessonRisk(rec) {
  rec=r349.lesson(rec);
  if(rec.riskVersion===1 || rec.fillsVerified!==true || rec.exitQuantityComplete!==true || !Number.isFinite(rec.netUsd))return rec;
  // Closed records store the ORIGINAL executed size in qty, including partial exits.
  const risk = filledEntryRisk({...rec,origQty:rec.qty,entryPrice:rec.entry});
  if(!(risk.riskUsd>0))return rec;
  return {...rec,...risk,rMultiple:r4(rec.netUsd/risk.riskUsd),
    riskAudit:{previousR:rec.rMultiple??null,previousRiskUsd:rec.riskUsd??null,source:'VERIFIED_CLOSED_ORIGINAL_QUANTITY',historicalReadCorrection:true}};
}

function historicalGroup348(x){
  const last=x?.hybridRefereeSummary?.lastState;
  return x?.why==='JEV_CIK'&&(x.jevManageLog?.some?.(m=>m.reason==='EXIT_GROUP_MAJORITY'&&m.action==='EXIT_NOW')||
    (last?.action==='EXIT_NOW'&&/^HOLD_/.test(last.choice)));
}
function spartacusExitAttribution(rec) {
  const why=String(rec?.why??rec?.exitType??'').toUpperCase();
  const authority=historicalGroup348(rec)?'SYSTEM':['USER_MANUAL','MANUAL','MANUAL_CLOSE'].includes(why)?'USER':
    why==='JEV_PARTIAL_THEN_EXTERNAL_CLOSE'?'PARTIAL_JEV_FINAL_UNKNOWN':
    why==='EXTERNAL_ACTOR_CLOSE'?'EXTERNAL':
    !why||why.includes('EXTERNAL')||['BORSA','OTHER_CLOSE','UNKNOWN_CLOSE'].includes(why)?'UNKNOWN':
    ['JEV_CIK','JEV_EXIT_NOW'].includes(why)?'JEV':
    ['STOP','KAR_STOPU','BASABAS','IZ_SUREN','JEV_SIKI','NO_STOP_CLOSE','ERKEN_IPTAL','ILK20_ARTI_YOK','SUPER_HEDEF','SUPER_SURE','GERI_DONUS_SURE','KIRILIM_SURE','KIRILIM_MALIYET','KIRILIM_EMILDI','KIRILIM_KARSI_ITIS','ZIRVE_EMRI','TOP6_HEDEF','TOP6_SURE','STOP_LOSS','TAKE_PROFIT','TRAILING_STOP','GUARD_CLOSE','ZARAR_SINIRI','HILAL_CIKIS','HILAL_KARSI_DARBE','ZIRVE_BEKCISI','ZARAR_BEKCISI','YARIM_HAMLE','FONLAMA_CIKISI','HILAL_KAR_KALKANI_BE','HILAL_ZIRVE_HASAT','HILAL_DALGA_SIKILASTIR'].includes(why)?'SYSTEM':'UNKNOWN';
  const category=historicalGroup348(rec)?'LEGACY_GROUP_EXIT':authority==='JEV'?'JEV_EXIT':
    authority==='USER'?'MANUAL':
    authority==='SYSTEM'?((rec.netUsd==null||rec.netUsd>0)&&['KAR_STOPU','SUPER_HEDEF','GERI_DONUS_SURE','KIRILIM_SURE','KIRILIM_MALIYET','KIRILIM_EMILDI','KIRILIM_KARSI_ITIS','ZIRVE_EMRI','TOP6_HEDEF','TAKE_PROFIT','IZ_SUREN','BASABAS','JEV_SIKI','TRAILING_STOP','HILAL_KAR_KALKANI_BE','HILAL_ZIRVE_HASAT','HILAL_DALGA_SIKILASTIR','HILAL_CIKIS','HILAL_KARSI_DARBE','ZIRVE_BEKCISI'].includes(why)?'BOT_TP':'BOT_SL'):
    'EXTERNAL_UNKNOWN';
  return {authority,category,authorityBasis:rec?.exitEvidence?.matched===true?'MATCHED_EXCHANGE_EXIT':'RECORDED_EXIT_REASON',
    exitLearningEligible:!rec.rBasisUncertain&&['JEV','SYSTEM'].includes(authority)&&rec?.fillsVerified!==false&&
      (rec.mode!=='LIVE'||(rec.fillsVerified===true&&rec.exitQuantityComplete===true)),
    semantics:'All verified PnL remains in account results. User/external/unknown final exits do not establish bot exit skill.'};
}
function createSpartacusBrain({ dataDir = null, clock = () => Date.now() } = {}) {
  const dir = dataDir ? path.join(dataDir, 'spartacus') : null;
  const studies=exitStudies.create(dir,clock,x=>spartacusExitAttribution(x).exitLearningEligible);
  const lessonsFile = dir ? path.join(dir, 'spartacus-lessons.json') : null;
  let lessons = [];
  if (lessonsFile) {
    try { const a = JSON.parse(fs.readFileSync(lessonsFile, 'utf8')); if (Array.isArray(a)) lessons = a.slice(-1000); } catch {}
  }
  let digestHafiza = new Map(); // R2544.361: karne özeti yalnız ders değişince ya da 5 sn'de bir baştan hesaplanır (her durum isteği 50-80 ms karar durduruyordu)
  function save() {
    digestHafiza.clear();
    if (!lessonsFile) return;
    try { fs.mkdirSync(path.dirname(lessonsFile), { recursive: true }); fs.writeFileSync(lessonsFile + '.tmp', JSON.stringify(lessons)); fs.renameSync(lessonsFile + '.tmp', lessonsFile); } catch {}
  }
  let archiveCache = { at: 0, counts: { top3: 0, zirve5: 0, anlik: 0, total: 0, live: 0 }, rows: [] };
  function loadArchive() {
    const now = clock();
    if (archiveCache.at && now - archiveCache.at < 300e3) return archiveCache;
    if (!dataDir) return archiveCache;
    const rows = [];
    const pushRows = (arr, src) => {
      for (const x of Array.isArray(arr) ? arr : []) {
        if (!x || typeof x !== 'object') continue;
        const sym = String(x.symbol || x.sym || '').toUpperCase();
        const side = String(x.side || '').toUpperCase();
        if (!sym || !['LONG', 'SHORT'].includes(side)) continue;
        const r = finite(x.rMultiple ?? x.r ?? x.netR);
        const net = finite(x.netPnl ?? x.netUsd ?? x.pnlUsd);
        const win = x.verdict ? String(x.verdict).toUpperCase() === 'WIN' : (r !== null ? r > 0 : (net !== null ? net > 0 : null));
        if (win === null && r === null && net === null) continue;
        rows.push({
          src, sym, side,
          mode: String(x.mode || 'TEST').toUpperCase(),
          r, net, win: win === true,
          mfeR: finite(x.mfeR),
          lessonTr: typeof x.lessonTr === 'string' && x.lessonTr.trim() ? x.lessonTr.trim() : null
        });
      }
    };
    let top3 = 0, zirve5 = 0, anlik = 0;
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dataDir, 'top3-hunter-state.json'), 'utf8'));
      const lt = Array.isArray(t?.lessons) ? t.lessons : [];
      const lz = Array.isArray(t?.z5?.lessons) ? t.z5.lessons : [];
      top3 = lt.length; zirve5 = lz.length;
      pushRows(lt, 'TOP3'); pushRows(lz, 'ZIRVE5');
    } catch {}
    try {
      const a = JSON.parse(fs.readFileSync(path.join(dataDir, 'anlik', 'anlik-dersler.json'), 'utf8'));
      if (Array.isArray(a)) { anlik = a.length; pushRows(a, 'ANLIK'); }
    } catch {}
    const live = rows.filter(x => x.mode === 'LIVE').length;
    archiveCache = { at: now, counts: { top3, zirve5, anlik, total: top3 + zirve5 + anlik, live }, rows };
    return archiveCache;
  }
  function legacyCounts() {
    const c = loadArchive().counts;
    return { top3: c.top3, zirve5: c.zirve5, anlik: c.anlik };
  }
  function archiveStats(arr) {
    const n = arr.length;
    if (!n) return { n: 0, liveN: 0, winPct: null, avgR: null, netUsd: 0 };
    const wins = arr.filter(x => x.win).length;
    const liveN = arr.filter(x => x.mode === 'LIVE').length;
    const rs = arr.map(x => x.r).filter(v => v !== null);
    const nets = arr.map(x => x.net).filter(v => v !== null);
    return {
      n, liveN,
      winPct: Math.round(100 * wins / n),
      avgR: rs.length ? r4(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
      netUsd: r2(nets.reduce((a, b) => a + b, 0))
    };
  }
  function caseEvidence(x) {
    const exitAttribution = spartacusExitAttribution(x);
    const shift=entryShift(x);
    const observed = {
      sym: x.sym, side: x.side, setup: x.setup, mode: x.mode, at: x.exitAt, why: x.why, exitAttribution,
      netR: x.rMultiple ?? null, netUsd: x.netUsd ?? null, feeUsd: x.feeUsd ?? null,
      mfeR: x.mfeR ?? null, maeR: x.maeR ?? null, slippageBps: x.slippageBps ?? null,
      entryReason: x.entryReasonTr ?? null, microState: x.microState ?? null, p1R: x.p1R ?? null,
      ...(x.stopBasis ? { stopBasis: x.stopBasis } : {}), ...(x.top3Agent ? { top3Agent: x.top3Agent } : {}),
      stopMoves: x.stopMoves ?? null, partialDone: x.partialDone ?? null,
      entryQuality: {
        setup: x.setup ?? null, stopBasis: x.stopBasis ?? null, top3Agent: x.top3Agent ?? null,
        ...(shift?{decisionToOrder:shift}:{}),
        ...(x.leverageAudit?{leverageAudit:x.leverageAudit}:{}),
        ...(x.selectionProvenance?{selectionProvenance:x.selectionProvenance}:{}),
        p1R: x.p1R ?? null, goxelAgainst: x.goxelAgainst ?? null
      },
      managementFlow: {
        ...(x.stopCosts?.source==='MATCHED_FINAL_ORDER'?{stopGapUsd:x.stopCosts.adverseFillUsd,finalQty:x.stopCosts.finalFillQty,finalVWAP:x.stopCosts.finalFillVWAP}:{}),
        ...(x.afterFillDecisions?{afterFillDecisions:x.afterFillDecisions}:{}),
        ...(x.exitStudy?{hold1R:{hypothetical:true,status:x.exitStudy.one.status,deltaUsd:x.exitStudy.one.deltaUsd}}:{}),
        ...(x.managementAttribution?{attribution:x.managementAttribution}:{}),
        microState: x.microState ?? null, mfeR: x.mfeR ?? null, maeR: x.maeR ?? null,
        stopMoves: x.stopMoves ?? null, partialDone: x.partialDone ?? null,
        ...(numOrNull(x.jevAppliedStopMoves) !== null ? { jevAppliedStopMoves: x.jevAppliedStopMoves } : {}),
        ...(numOrNull(x.failedOrNoopStopRequests) !== null ? { failedOrNoopStopRequests: x.failedOrNoopStopRequests } : {}),
        mmTrapRisk: x.mmTrapRisk ?? null, flowContradiction: x.flowContradiction ?? null
      }
    };
    const riskUsd = x.riskVersion===1 ? x.riskUsd : filledEntryRisk({...x,origQty:x.qty,entryPrice:x.entry}).riskUsd;
    if (!x.partialDone && observed.exitAttribution.exitLearningEligible && x.netUsd < 0 && x.mfeR >= 0.5 && riskUsd > 0 && Number.isFinite(x.feeUsd)) {
      observed.hypothesis = {
        observedThresholdR: 0.5,
        estimatedNetRAtThreshold: r4(0.5 - x.feeUsd / riskUsd),
        premise: 'Price was observed at +0.5R before close. A full exit there assumes a fill and the same fee. Test it against the 15m structure; timing and execution are unverified.'
      };
    }
    return observed;
  }
  function learningRows(mode) {
    return lessonViews().filter(x => !x.rBasisUncertain && x.mode === mode && x.fillsVerified !== false && Number.isFinite(x.netUsd));
  }
  function buildAdvisories({ mode = 'LIVE', rows = learningRows(mode) } = {}) {
    const adv = [];
    const exitRows=rows.filter(x=>spartacusExitAttribution(x).exitLearningEligible);
    const slipFlip=exitRows.filter(x=>x.stopCosts?.source==='MATCHED_FINAL_ORDER'&&x.netUsd<0&&x.netUsd+x.stopCosts.adverseFillUsd>=0);
    if(slipFlip.length)adv.push(String(slipFlip.length)+' stopta dolum farkı zararı açıklayabiliyor. Stop fiyatından gerçekleşme ve erken çıkış avantajı garanti değildir.');
    const gaveBack = exitRows.filter(x => x.netUsd < 0 && x.mfeR >= 0.5 && !slipFlip.includes(x));
    const wins = exitRows.filter(x => x.netUsd > 0);
    const slipped = rows.filter(x => x.netUsd < 0 && x.slippageBps >= 12);
    if (gaveBack.length) {
      adv.push(`${gaveBack.length} SPARTACUS ${mode} işlemi +0,5R veya üzerini gördükten sonra zararla kapandı. 15m karşı seviye, zayıflama ve ücret sonrası kısmi kâr seçeneğini tart.`);
    }
    if (wins.length) {
      const last = wins.at(-1);
      adv.push(`Son net kazanç ${last.sym} ${last.side} • ${last.setup} • ${r2(last.rMultiple)}R. Aynı yapının ve çıkışın bugünkü grafikte karşılığı olup olmadığına bak.`);
    }
    if (slipped.length) {
      adv.push(`${slipped.length} zararlı SPARTACUS ${mode} işleminde 12 bps veya daha fazla giriş kayması vardı. Taze fiyatı ve emir defterini kontrol et.`);
    }
    return adv;
  }
  function buildAutopsy(rec) {
    const r = finite(rec.rMultiple) ?? 0, mfe = finite(rec.mfeR) ?? 0, slip = finite(rec.slippageBps) ?? 0;
    const verdict = rec.fillsVerified === false ? 'UNVERIFIED' : rec.netUsd > 0 ? 'WIN' : rec.netUsd < 0 ? 'LOSS' : 'FLAT';
    let diagnosis = 'Normal sonuç';
    if (verdict === 'UNVERIFIED') diagnosis = rec.fillHistoryComplete===false?'İşlem geçmişi eksik; net sonuç doğrulanamadı':'Borsa dolumu doğrulanamadı';
    else if(rec.rBasisUncertain)return {verdict,diagnosis:'R_BASIS_UNVERIFIED',lineTr:rec.sym+' '+rec.side+' | R hesaplanamadi. Dolum fiyati dogrulanmadi.'};
    else if (historicalGroup348(rec)&&spartacusExitAttribution(rec).exitLearningEligible) diagnosis =
      'Eski sistem toplam oyla kapattı. JEV doğrudan çıkış seçmedi.';
    else if (!spartacusExitAttribution(rec).exitLearningEligible) diagnosis =
      spartacusExitAttribution(rec).authority==='USER'?'Kullanıcı kapanışı; net sonuç kaydedildi, bot çıkış dersi değildir':
      'Son kapanış yetkisi doğrulanmadı; net sonuç kaydedildi, bot çıkış dersi değildir';
    else if (verdict === 'FLAT') diagnosis = 'Net sıfır kapanış';
    else if (verdict==='LOSS' && rec.grossUsd>0 && rec.feeUsd>=rec.grossUsd) diagnosis='Brüt artı, komisyon sonrası net zarar. Kâr koruması maliyeti karşılamadı.';
    else if (verdict==='LOSS' && rec.stopCosts?.source==='MATCHED_FINAL_ORDER' && rec.stopCosts.adverseFillUsd>0 && rec.netUsd+rec.stopCosts.adverseFillUsd>=0)
      diagnosis='Son stop emrinde aleyhte dolum farkı '+rec.stopCosts.adverseFillUsd.toFixed(4)+' USD. Stop seviyesinde aynı ücretle zarar oluşmazdı. Dolum garantisi yok.';
    else if (verdict === 'LOSS' && mfe >= 0.5) diagnosis = `Kârdan zarara döndü (en iyi +${mfe.toFixed(2)}R). Tek başına geç çıkış kanıtı yok.`;
    else if (verdict === 'LOSS' && slip >= 12) diagnosis = `Giriş kayması yüksek (${slip.toFixed(1)} bps) — likidite/limit eşiği sıkılaştırılmalı`;
    else if (verdict === 'LOSS' && (rec.goxelAgainst || 0) >= 2) diagnosis = `Goxel aleyhteyken girildi (${rec.goxelAgainst} ekran karşı)`;
    else if (verdict === 'LOSS') diagnosis = `Zararlı kapanış (${rec.why || 'STOP'}) — çıkış nedeni, yapısal bozulmayı tek başına kanıtlamaz.`;
    else if (verdict === 'WIN' && rec.why === 'KAR_STOPU') diagnosis = `Kâr takibi kazandırdı (+${r.toFixed(2)}R, en iyi +${mfe.toFixed(2)}R)`;
    else if (verdict === 'WIN' && rec.why === 'JEV_CIK') diagnosis = `JEV kârda çıkardı (+${r.toFixed(2)}R)`;
    else diagnosis = `Temiz kazanç (${rec.why || 'HEDEF'}, +${r.toFixed(2)}R)`;
    return { verdict, diagnosis, lineTr: verdict==='UNVERIFIED'?`${rec.sym} ${rec.side} (${rec.setup}) ${rec.mode}: tutar doğrulanmadı • ${diagnosis}`:`${rec.sym} ${rec.side} (${rec.setup}) ${rec.mode}: ${verdict === 'WIN' ? '+' : ''}${Number(rec.netUsd || 0).toFixed(2)} $ (${r > 0 ? '+' : ''}${r.toFixed(2)}R) • ${diagnosis}` };
  }
  function record(rec) {
    if (!rec || !rec.id || lessons.some(x => x.id === rec.id)) return null;
    rec=studies.view(r349.lesson(rec));
    const auto = buildAutopsy(rec);
    const row = { ...rec, exitAttribution:spartacusExitAttribution(rec),verdict: auto.verdict, diagnosis: auto.diagnosis, autopsyTr: auto.lineTr, recordedAt: clock() };
    lessons.push(row);
    if (lessons.length > 1000) lessons.splice(0, lessons.length - 1000);
    save();
    return row;
  }
  function statsOf(arr) {
    const total=arr.length;arr=arr.map(correctLessonRisk).filter(x=>x.fillsVerified!==false&&Number.isFinite(x.netUsd));
    const n = arr.length; if (!n) return { n: 0,unverified:total, winPct: null, grossUsd: 0, feeUsd: 0, netUsd: 0, sumR: 0, avgR: null, medR: null, exBestUsd: 0, h1Usd: 0, h2Usd: 0, avgSlipBps: null };
    const nets = arr.map(x => x.netUsd), rs = arr.map(x => x.rMultiple==null?null:finite(x.rMultiple)).filter(v => v !== null);
    const slips = arr.map(x => finite(x.slippageBps)).filter(v => v !== null);
    const sum = a => a.reduce((p, q) => p + q, 0), h = Math.floor(n / 2), best = Math.max(...nets);
    return {
      n,unverified:total-n, winPct: Math.round(100 * nets.filter(v => v > 0).length / n),
      grossUsd: r2(sum(arr.map(x => Number(x.grossUsd) || 0))), feeUsd: r2(sum(arr.map(x => Number(x.feeUsd) || 0))),
      netUsd: r2(sum(nets)), sumR: r2(sum(rs)), avgR: rs.length ? r4(sum(rs) / rs.length) : null, medR: rs.length ? r4(median(rs)) : null,
      exBestUsd: r2(sum(nets) - Math.max(0, best)), h1Usd: r2(sum(nets.slice(0, h))), h2Usd: r2(sum(nets.slice(h))),
      avgSlipBps: slips.length ? r2(sum(slips) / slips.length) : null
    };
  }
  function digest(mode = null) {
    const h = digestHafiza.get(mode), now = clock(); if (h && h.n === lessons.length && h.son === lessons[lessons.length - 1] && now >= h.at && now - h.at < 5000) return h.v;
    const v = digestHesapla(mode); digestHafiza.set(mode, { at: now, n: lessons.length, son: lessons[lessons.length - 1], v }); return v;
  }
  function digestHesapla(mode = null) {
    const views=lessonViews();
    const arr = mode ? views.filter(x => x.mode === mode) : views;
    const groupBy = fn => {
      const m = {}; for (const x of arr) { const k = fn(x) || 'DIGER'; (m[k] || (m[k] = [])).push(x); }
      return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, statsOf(v)]));
    };
    return {
      total: statsOf(arr),
      bySide: groupBy(x => x.side),
      bySetup: groupBy(x => x.setup),
      byStopBasis: groupBy(x => x.stopBasis || 'KLASIK'),
      byAgent: groupBy(x => x.top3Agent || (x.top3Arena ? 'TOP3_SCAN' : 'COMMANDER_15M')),
      // R2544.284 SEPET ajanının karnesi: SEPET bu coini aynı yönde mi seçmişti (CANLI çıkışla gerçek dolar)
      byLider: groupBy(x => { const p = x.lider?.secilenYon; return p == null ? 'LIDER_YOKTU' : (p >= 0.5 ? 'LIDER_ONAY' : 'LIDER_KARSI'); }),
      // R2544.310 GELECEK karnesi gerçek dolarla: simülasyon seçilen yön için başabaşın üstünde mi (lehte) altında mı (karşı) dedi
      // R2544.311 maker girişinin gerçek sonucu (canlı giriş + canlı çıkış): tam / kısmi / dolmadı / maker'sız
      byMaker: groupBy(x => !x.makerGiris || !isNum(x.makerGiris.oran) ? 'MAKER_YOK' : x.makerGiris.oran >= 0.999 ? 'MAKER_TAM' : x.makerGiris.oran > 0 ? 'MAKER_KISMI' : 'MAKER_DOLMADI'),
      byRoi: groupBy(x => !x.roiAvci ? 'ROI_YOK' : 'ROI_K' + (x.roiAvci.adim || 0)), // R2544.315 ROI AVCI: kaçıncı kademeye ulaştı (gerçek dolar)
      byFren: groupBy(x => !x.kovalamaFreni ? 'FREN_YOK' : x.kovalamaFreni.bekledi ? 'FREN_BEKLEDI' : (isNum(x.kovalamaFreni.oran) && x.kovalamaFreni.oran < 0.999 ? 'FREN_KISMI' : 'FREN_TAVAN')), // R2544.313
      byKayma: groupBy(x => !x.kaymaPayi ? 'PAY_YOK' : (isNum(x.kaymaPayi.eskiLev) && isNum(x.leverage) && x.kaymaPayi.eskiLev > x.leverage ? 'PAY_KUCULTTU' : 'PAY_ETKISIZ')), // R2544.324
      byAtesleme: groupBy(x => x.atesleme ? 'ATESLEME_' + (x.atesleme.ajan || '?') : 'YOK'), // R2544.325 ATEŞLEME ajanları (gerçek dolar)
      byGoxel: groupBy(x => !isNum(x.goxelAgainst) ? 'GOXEL_YOK' : x.goxelAgainst >= 2 ? 'GOXEL_KARSI_2PLUS' : 'GOXEL_KARSI_0_1'), // R2544.327 D
      byUzama: groupBy(x => x.uzama?.durum ? 'UZAMA_' + x.uzama.durum : 'UZAMA_YOK'), // R2544.327 yeni strateji
      byErkenKismi: groupBy(x => x.erkenKismi ? 'ERKEN_KISMI_ALINDI' : 'ERKEN_KISMI_YOK'), // R2544.327 B
      byLikidite: groupBy(x => !x.likiditeKaldirac ? 'LIK_YOK' : x.likiditeKaldirac.kucultti ? 'LIK_KUCULTTU' : 'LIK_ETKISIZ'), // R2544.327 C
      byVpin: groupBy(x => x.vpinAkis?.durum ? 'VPIN_' + x.vpinAkis.durum : 'VPIN_YOK'), // R2544.328 VPIN + Roll + Emilim
      byGelecek: groupBy(x => (!x.gelecek || !isNum(x.gelecek.p)) ? 'GELECEK_YOKTU' : (x.gelecek.lehte ? 'GELECEK_LEHTE' : 'GELECEK_KARSI')),
      bySepet: groupBy(x => !x.sepetAjan ? 'SEPET_YOKTU' : (x.sepetAjan.pick === x.side ? 'SEPET_AYNI_YON' : (x.sepetAjan.pick ? 'SEPET_TERS_YON' : 'SEPET_SECMEDI'))),
      byExit: groupBy(x => x.why),
      recentAutopsies: arr.slice(-10).reverse().map(x => ({ id: x.id, at: x.exitAt, mode: x.mode, sym: x.sym, side: x.side, setup: x.setup, why: x.why, netUsd: x.netUsd, rMultiple: x.rMultiple, slippageBps: x.slippageBps, autopsyTr: x.autopsyTr })),
      legacy: legacyCounts()
    };
  }
  function jevContext(sym, side, setup, mode = 'LIVE') {
    const rows = learningRows(mode);
    const eligibleRows = rows.filter(x => spartacusExitAttribution(x).exitLearningEligible);
    const coinRows = rows.filter(x => x.sym === sym && x.side === side);
    const setupRows = rows.filter(x => x.setup === setup && x.side === side);
    const latest = (arr, test) => arr.findLast(test);
    const related = x => x.sym === sym || x.setup === setup;
    const bestCase = latest(eligibleRows, x => related(x) && x.netUsd > 0) || latest(eligibleRows, x => x.netUsd > 0);
    const lossCase = latest(eligibleRows, x => related(x) && x.netUsd < 0) || latest(eligibleRows, x => x.netUsd < 0);
    const giveback = latest(eligibleRows, x => x.netUsd < 0 && x.mfeR >= 0.5);
    const cases = [...new Set([bestCase, lossCase, giveback, ...coinRows.slice(-2)].filter(Boolean))].slice(0, 5);
    const arch = loadArchive();
    const coinLessons = arch.rows.filter(x => x.sym === sym && x.side === side && x.mode === mode && x.lessonTr)
      .slice(-2).map(x => ({ source: x.src, mode: x.mode, note: x.lessonTr.slice(0, 160) }));
    return {
      decisionToOrder:shiftSummary(setupRows),
      mode, overall: statsOf(rows), thisSetupSide: statsOf(setupRows), thisCoin: statsOf(coinRows.slice(-10)),
      exitLearning:{alternatives:studies.summary(eligibleRows,mode,side,sym),eligible:statsOf(rows.filter(x=>spartacusExitAttribution(x).exitLearningEligible)),
        excluded:statsOf(rows.filter(x=>!spartacusExitAttribution(x).exitLearningEligible)),
        semantics:'Overall includes all verified outcomes; evaluate bot exit skill only on eligible exits. Never infer user intent from unknown exits.'},
      cases: cases.map(caseEvidence),
      archive: { counts: arch.counts, coinLessons },
      advisories: buildAdvisories({ mode, rows })
    };
  }
  function archiveSummary() {
    const arch = loadArchive();
    return { counts: arch.counts, liveOverall: archiveStats(arch.rows.filter(x => x.mode === 'LIVE')) };
  }
  // R2544.354: ders görünümü tek durum isteğinde 4-6 kez baştan kuruluyordu (~120 ms donma). Yeni ders gelince hemen, yoksa saniyede bir kurulur.
  let gorunum354=null;
  function lessonViews(){const son=lessons.at(-1),t=Date.now();
    if(!gorunum354||gorunum354.son!==son||gorunum354.n!==lessons.length||t-gorunum354.t>=1000||t<gorunum354.t)gorunum354={son,n:lessons.length,t,rows:lessonViewsHam()};
    return gorunum354.rows.slice();}
  function lessonViewsHam(){return lessons.map(raw=>{const row=historicalGroup348(raw)?{...raw,managementAttribution:{...raw.managementAttribution,finalExitActor:'SYSTEM',
      finalExitMechanism:'LEGACY_GROUP_EXIT'},exitAttribution:spartacusExitAttribution(raw)}:raw;
    const x=studies.view(correctLessonRisk(row));
    const auto=buildAutopsy(x);return {...x,exitAttribution:spartacusExitAttribution(x),verdict:auto.verdict,diagnosis:auto.diagnosis,autopsyTr:auto.lineTr};});}
  function goxelKarne(mode = 'LIVE') { // R2544.327 D: girişte Goxel karşı ekran sayısına göre geçmiş doğrulanmış sonuç (kısa)
    const rows = learningRows(mode).filter(x => isNum(x.goxelAgainst));
    if (!rows.length) return null;
    const k = s => ({ n: s.n, winPct: s.winPct, netUsd: s.netUsd, avgR: s.avgR, medR: s.medR });
    return { karsi0_1: k(statsOf(rows.filter(x => x.goxelAgainst <= 1))), karsi2plus: k(statsOf(rows.filter(x => x.goxelAgainst >= 2))),
      semantics: 'Past verified outcomes by Goxel screens against at entry (current value is in sideComparison.goxelAgainst). Evidence only; JEV decides.' };
  }
  return { reviewExits:loader=>studies.review(lessons.map(r349.lesson).filter(x=>!x.rBasisUncertain),loader), studyStatus:studies.status,
    exitSummary:mode=>studies.summary(lessons.map(r349.lesson).filter(x=>!x.rBasisUncertain).map(studies.view),mode),
    record, digest, jevContext, goxelKarne, buildAdvisories, archiveSummary, all: lessonViews, rows: () => lessons.map(r349.lesson), statsOf }; // R2544.324 rows: ham kayıt (otopsi kurmadan, ucuz)
}

// R235: display evidence only; never changes order direction, quantity or risk policy.
function spartacusRiskEvidence(lot, rows, observedAt) {
  const n=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
  const bad=reason=>({available:false,reason,observedAt,source:lot.mode==='LIVE'?'BINANCE_POSITION_RISK_V3':'PAPER_POSITION_RISK'});
  if(!Array.isArray(rows))return bad('INVALID_RISK_RESPONSE');
  const matches=rows.filter(r=>r.symbol===lot.sym&&r.positionSide===(lot.hedge?lot.side:'BOTH')&&n(r.positionAmt)!==null&&(lot.side==='LONG'?n(r.positionAmt)>0:n(r.positionAmt)<0));
  if(matches.length!==1)return bad('POSITION_NOT_UNIQUE_OR_MISSING');
  const r=matches[0],tol=Math.max(1e-9,(n(lot.lotStep)||1e-6)*1e-6);
  if(Math.abs(Math.abs(n(r.positionAmt))-lot.qty)>tol)return bad('POSITION_QUANTITY_MISMATCH');
  const priceTolerance=Math.max((n(lot.tickSize)||0)*.51,Math.abs(lot.entryPrice)*1e-7,1e-10);
  if(!(n(r.entryPrice)>0)||Math.abs(n(r.entryPrice)-lot.entryPrice)>priceTolerance)return bad('POSITION_ENTRY_PRICE_MISMATCH');
  return {available:true,source:lot.mode==='LIVE'?'BINANCE_POSITION_RISK_V3':'PAPER_POSITION_RISK',observedAt,
    exchangeUpdatedAt:n(r.updateTime),liquidationPrice:n(r.liquidationPrice)>0?n(r.liquidationPrice):null,
    markPrice:n(r.markPrice)>0?n(r.markPrice):null,unrealizedUsd:n(r.unRealizedProfit),positionAmt:n(r.positionAmt),
    reason:n(r.liquidationPrice)>0?null:'LIQUIDATION_PRICE_NOT_PROVIDED'};
}

function spartacusPartialEvidence(lot, entryRows, exitRows, observedAt) {
  const bad=reason=>({verified:false,reason,observedAt,source:'BINANCE_ORDER_FILLS',fundingIncluded:false});
  const n=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
  const partial=lot.partialOrder;
  if(!/^\d+$/.test(String(lot.entryOrderId??''))||!/^\d+$/.test(String(partial?.orderId??'')))return bad('ORDER_ID_MISSING');
  if(!Array.isArray(entryRows)||!Array.isArray(exitRows))return bad('FILLS_UNAVAILABLE');
  if(entryRows.length>=1000||exitRows.length>=1000)return bad('FILL_PAGE_POSSIBLY_TRUNCATED');
  const sum=(rows,id,side,qty)=>{
    const idSet=new Set((Array.isArray(id)?id:[id]).map(String)),fills=rows.filter(t=>t.symbol===lot.sym&&idSet.has(String(t.orderId)));
    if(!fills.length)return null;
    const ids=new Set();let size=0,fee=0,gross=0;
    for(const t of fills){
      if(t.side!==side||t.positionSide!==(lot.hedge?lot.side:'BOTH')||!/^\d+$/.test(String(t.id??''))||ids.has(String(t.id))
        ||!(n(t.qty)>0)||!(n(t.price)>0)||n(t.realizedPnl)===null||n(t.commission)===null||n(t.commission)<0
        ||(n(t.commission)>0&&t.commissionAsset!=='USDT'))return null;
      ids.add(String(t.id));size+=n(t.qty);fee+=n(t.commission);gross+=n(t.realizedPnl);
    }
    const tol=Math.max(1e-9,(n(lot.lotStep)||1e-6)*1e-6);
    return Math.abs(size-qty)<=tol?{size,fee,gross,fillIds:[...ids]}:null;
  };
  const expected=n(partial.requestedQty),original=n(lot.origQty);
  if(!(expected>0&&original>0&&expected<original))return bad('EXPECTED_QUANTITY_MISSING');
  const en=sum(entryRows,Array.isArray(lot.entryOrderIds)&&lot.entryOrderIds.length?lot.entryOrderIds:lot.entryOrderId,lot.side==='LONG'?'BUY':'SELL',original);
  const ex=sum(exitRows,partial.orderId,lot.side==='LONG'?'SELL':'BUY',expected);
  if(!en||!ex)return bad('FILL_QUANTITY_SIDE_OR_COMMISSION_UNVERIFIED');
  const allocated=en.fee*ex.size/original;
  return {verified:true,source:'BINANCE_ORDER_FILLS',observedAt,orderId:String(partial.orderId),entryOrderId:String(lot.entryOrderId),
    closedQty:ex.size,grossUsd:ex.gross,exitFeeUsd:ex.fee,entryFeeAllocatedUsd:allocated,netUsd:ex.gross-ex.fee-allocated,
    fillIds:ex.fillIds,entryFillIds:en.fillIds,commissionAsset:'USDT',fundingIncluded:false};
}

// ANA MAKİNE — createSpartacus(): tüm çarkları (Evren + 9TF SMC/Fibo + Mikroyapı/Likidasyon + Goxel + Kurul + GitHub Bilgi + Beyin + JEV + Akıllı Yürütücü) birbirine bağlar.
function createSpartacus({
  root, dataDir = null, transport = null, credentials = () => null, credentialsReady = c => !!c,
  armed = () => false, testMode = () => true, topUp = async () => {}, symbolBusy = () => false,
  fetchFrames = null, fetchBook = null, radarStreamHealth = null, fetchServerTime = null, fetchUniverse = null, liveTop3Of = null, goxelCheck = null, derivIsit = null, agYuku = null,
  microstructureOf = null, liquidationsOf = null, derivativesOf = null, recoverEvidence348 = null, warmSymbol = null, streamSnapshotOf = null, syncWatchedPositions = null, committeeVote = null, committeeManageVote = null, committeeStatus = null,
  jevEntry = null, jevCommander = null, commanderMarket = null, commanderResearch = null, commanderTradeFlow = null,
  commanderEntryAllowed = () => true, mmObserver = null, exitHistory = null,
  jevManage = null, jevStatus = null, balance = () => null,
  licenseGuard = null, sepetAgent = null, sepetAlfa = null, mumIste = null, mumDurum = null, kronosAjan = null, // R2544.287 KRONOS ajanı (yerel yan servis; yoksa susar)
  kirilim = null, // R2544.369 kırılım kontrolü (kirilim-kontrolu.js; yoksa susar)
  top6Model = null, // R2544.320 TOP6-MODEL ajanı (top6-model.js; yoksa susar)
  journal = () => {}, recordLearning = () => {}, log = () => {}, clock = () => Date.now(), autoTimers = true,
  bekle = ms => new Promise(r => setTimeout(r, ms)) // R2544.311 maker bekleme (testlerde saat ilerletilir)
} = {}) {
  function entryLicenseBlock() {
    if (!licenseGuard || typeof licenseGuard.canOpenNewTrades !== 'function') return null;
    const g = licenseGuard.canOpenNewTrades();
    return g && g.ok === false ? (g.reason || 'SPARTACUS_LICENSE_REQUIRED') : null;
  }
  const dir = dataDir ? path.join(dataDir, 'spartacus') : null;
  if (dir) try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  function observeMM(sym,deriv=null){
    if(!mmObserver)return null;
    try{return mmObserver.read(sym,clock(),deriv);}
    catch{return {state:'UNAVAILABLE',at:clock(),canExecute:false};}
  }
  function auditMM(kind,sym,p,extra){
    try{mmObserver?.record(kind,sym,p,extra);}catch{telemetry.mmRecordError=(telemetry.mmRecordError||0)+1;}
  }
  const openFile = dir ? path.join(dir, 'spartacus-open.json') : null;
  const pendingFile = dir ? path.join(dir, 'commander-pending.json') : null;
  let cfg = readConfig(root);
  // R2544.292: kurulumdan sonraki ilk açılışta R292 öncesi ayar dosyası (geriCekilmeR 0,25, işaretsiz) diske 0 + işaret olarak bir kez yazılır.
  // Yalnız normalleştirilmiş mevcut ayar yazılır: CANLI/TEST anahtarı, marj, kaldıraç ve liveAt aynen kalır. Dosya yoksa oluşturulmaz.
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(root), 'utf8').replace(/^﻿/, ''));
    if (raw && typeof raw === 'object') {
      if (raw.geriCekilme292 !== true) cfg = writeConfig(root, {});
      else if (raw.jevManage305 !== true) {
        const next = normalizeConfig({ ...cfg, jevManageMode: 'REFEREE', jevManage305: true });
        const f = cfgFile(root); fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
        cfg = next;
      } else if (raw.hilal351 !== true) {
        const next = normalizeConfig({ ...cfg, hilalSaldiri: true, jevEnabled: false, committeeEnabled: false, top6Model: false, roiAvci: false, atesleme: false, commanderScan: true, hilal351: true });
        const f = cfgFile(root); fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
        cfg = next;
      } else if (raw.zirve366 !== true) { // R2544.366 (kullanıcı 23.12: "tüm sistemi buna odakla, diğerlerini kapat"): bir kez yazılır; CANLI, marj, kaldıraç aynen kalır
        const next = normalizeConfig({ ...cfg, zirveOdak: cfg.hilalSaldiri === true });
        const f = cfgFile(root); fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
        cfg = next;
      }
      if (raw.kirilim369 !== true) { // R2544.369: bir kez yazılır; CANLI, marj, kaldıraç, lot sayısı aynen kalır
        const next = normalizeConfig({ ...cfg, yalnizKirilim: cfg.hilalSaldiri === true, kirilimKontrolu: true, geriDonus: false });
        const f = cfgFile(root); fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f); cfg = next;
      }
    }
  } catch {}
  const resolveManageMode = (c) => (typeof committeeManageVote === 'function' || c?.jevManageExplicit === true)
    ? (c?.jevManageMode || 'REFEREE')
    : 'CONTINUOUS';
  const brain = createSpartacusBrain({ dataDir, clock });
  const kartalGoz = createKartalGoz();
  const lider = createLider({ dataDir, clock }); // R2544.285
  const zirveBekcisi = bekciLib.createZirveBekcisi({ dataDir, clock }), kismiYolda = new Set(); // R2544.358
  // R2544.361: ordunun arka plan verisi. Uzun geçmiş coin başına bir kez okunur (4 istek); sepet, ateşleme ve TOP 6 sonuçları hafızadan gelir.
  const orduDerin = async sym => { const al = (interval, limit) => call('GET', '/fapi/v1/klines', { symbol: sym, interval, limit }, false).then(r => Array.isArray(r) ? r : r?.data ?? null).catch(() => null);
    const tv = ep => call('GET', '/futures/data/' + ep, { symbol: sym, period: '5m', limit: 15 }, false).then(r => Array.isArray(r) ? r : r?.data ?? null).catch(() => null);
    const [a, b, c, d, oi, bal, kal, alici] = await Promise.all([al('5m', 400), al('15m', 200), al('1h', 210), al('1d', 35), tv('openInterestHist'), tv('topLongShortPositionRatio'), tv('globalLongShortAccountRatio'), tv('takerlongshortRatio')]); return Array.isArray(a) ? { '5m': a, '15m': b, '1h': c, '1d': d, turev: { oi, bal, kal, al: alici } } : null; };
  const orduSistem = sym => { const now = clock(), o = {}, at = top3ArenaState.atesleme, t = at?.aktif?.find(x => x.sym === sym && now - x.at <= 600000); if (typeof sepetAlfa === 'function') o.alfa = sepetAlfa(sym);
    if (at) o.atesleme = t ? t.side : null; const s = top6Durum(now)?.son; if (s?.durum === 'HAZIR' && now - s.at <= 4500000) o.top6 = s.adaylar?.find(x => x.sym === sym)?.side ?? null; return o; };
  let top6Son = { at: 0, v: null }; const top6Durum = now => { if (now - top6Son.at > 30000) { let v = null; try { v = typeof top6Model?.durum === 'function' ? top6Model.durum(now) : null; } catch {} top6Son = { at: now, v }; } return top6Son.v; };
  let hayaletSaha = new Set(), hayaletUyanAt = -Infinity; // R2544.364
  let yazgiOlay = new Map(); // R2544.367 sym → yazılı olay (en çok 20 dk ileride)
  const hilalStore = hilalLib.createHilalStore({ dataDir, clock, derinOku: orduDerin, sistemOku: orduSistem, hayaletUyandir: s => hayaletUyan(s) }); // R2544.351 TOP-3 HİLAL SALDIRI TİMİ
  // R2544.289 STOP karnesi (kullanıcı onayı 09.12): planın stop türüyle açılmış GERÇEK CANLI işlemler, canlı çıkışla (kural 00). Kanıttır, süzgeç değildir.
  let stopKarneCache = null;
  const stopKarnesiOf = sb => {
    if (!sb) return null;
    const now = clock();
    if (!stopKarneCache || now - stopKarneCache.at > 60e3) { try { stopKarneCache = { at: now, by: brain.digest('LIVE').byStopBasis || {} }; } catch { stopKarneCache = { at: now, by: {} }; } }
    const v = stopKarneCache.by[sb];
    return v && v.n ? { stopBasis: sb, n: v.n, winPct: v.winPct, netUsd: v.netUsd, medR: v.medR, exBestUsd: v.exBestUsd, h1Usd: v.h1Usd, h2Usd: v.h2Usd } : { stopBasis: sb, n: 0 };
  };
  const alphaStore = createShadowAndRegretStore({ dataDir, clock, onResolve: row => { if (row && row.agentP) lider.update(row.agentP, row.hit1R === true ? 1 : 0, { sym: row.sym, side: row.side }); try { gelecekKarneIsle(row); } catch {} } });
  // R2544.309 GELECEK karnesi: simülasyonun yazdığı olasılık ↔ gerçek sonuç (gölge satırı STOP/TARGET/HORIZON). Kalıcı, satır penceresinden bağımsız.
  const GELECEK_TERFI = Object.freeze({ minN: 30, guclu: 0.55, zayif: 0.40 });
  const gelecekFile = dataDir ? path.join(dataDir, 'spartacus', 'gelecek-sim-karne.json') : null;
  const bosYon = () => ({ n: 0, hedef: 0, toplamP: 0, brier: 0, guclu: { n: 0, hedef: 0, toplamP: 0 }, zayif: { n: 0, hedef: 0, toplamP: 0 } });
  let gelecekKarne = { LONG: bosYon(), SHORT: bosYon(), son: [] }, gelecekSon = null;
  if (gelecekFile) try { const j = JSON.parse(fs.readFileSync(gelecekFile, 'utf8')); if (j && j.LONG && j.SHORT) gelecekKarne = { LONG: { ...bosYon(), ...j.LONG }, SHORT: { ...bosYon(), ...j.SHORT }, son: Array.isArray(j.son) ? j.son.slice(0, 20) : [] }; } catch {}
  function gelecekKarneIsle(row) {
    const p = row?.agentP?.GELECEK; if (!isNum(p) || (row.side !== 'LONG' && row.side !== 'SHORT') || (row.hit1R !== true && row.hit1R !== false)) return false;
    const y = row.hit1R ? 1 : 0, k = gelecekKarne[row.side];
    k.n++; k.hedef += y; k.toplamP += p; k.brier += (p - y) ** 2;
    if (p >= GELECEK_TERFI.guclu) { k.guclu.n++; k.guclu.hedef += y; k.guclu.toplamP += p; }
    if (p <= GELECEK_TERFI.zayif) { k.zayif.n++; k.zayif.hedef += y; k.zayif.toplamP += p; }
    gelecekKarne.son.unshift({ at: row.at, sym: row.sym, side: row.side, p: Math.round(p * 1000) / 1000, y, durum: row.labelStatus }); if (gelecekKarne.son.length > 20) gelecekKarne.son.length = 20;
    if (gelecekFile) try { fs.mkdirSync(path.dirname(gelecekFile), { recursive: true }); fs.writeFileSync(gelecekFile + '.tmp', JSON.stringify({ version: 'R2544.309', ...gelecekKarne })); fs.renameSync(gelecekFile + '.tmp', gelecekFile); } catch {}
    return true;
  }
  // Otomatik terfi (önceden sabit): LİDER karnesinde GELECEK ≥ 30 sonuçta Brier'i JEV'den ve TABAN'dan düşükse JEV öncesi kanıta girer.
  // Terfiden önce karar yolunu hiç etkilemez (JEV'den sonra hesaplanır, yalnız puanlanır). Karnesi bozulursa kendiliğinden düşer.
  let gelecekTerfiCache = { at: -Infinity, v: null };
  // R2544.311: kullanıcı 15.12 "canlıya monte et" → GELECEK karne beklemeden JEV'e kanıt + LİDER birleşiğine girer (karar JEV'in; süzgeç değil).
  // LİDER ağırlığı gerçek sonuçlarla kendiliğinden ayarlanır. gelecekCanli:false ile eski 30 sonuç kuralına dönülür (önbelleksiz, hemen).
  const gelecekCanliUygula = v => (!v.terfi && cfg?.gelecekCanli !== false ? { ...v, terfi: true, canli: true } : v);
  function gelecekTerfi() {
    const now = clock(); if (now - gelecekTerfiCache.at < 60e3) return gelecekCanliUygula(gelecekTerfiCache.v);
    const a = Object.fromEntries((lider.status().ajanlar || []).map(x => [x.id, x]));
    const g = a.GELECEK, ok = x => x && x.n >= GELECEK_TERFI.minN && isNum(x.brier);
    const v = ok(g) && (!ok(a.JEV) || g.brier < a.JEV.brier) && (!ok(a.TABAN) || g.brier < a.TABAN.brier)
      ? { terfi: true, kazanildi: true, n: g.n, brier: g.brier, jevBrier: a.JEV?.brier ?? null, tabanBrier: a.TABAN?.brier ?? null } : { terfi: false, n: g?.n ?? 0, brier: g?.brier ?? null, jevBrier: a.JEV?.brier ?? null, tabanBrier: a.TABAN?.brier ?? null };
    gelecekTerfiCache = { at: now, v }; return gelecekCanliUygula(v);
  }
  // R2544.310: simülasyonun bu incelemedeki yön başına tahmini (p, başabaş p*, EV) gerçek işleme bağlanır; defter GELECEK lehte/karşı diye ayrılır.
  const gelecekSonuc = new Map();
  function gelecekOzet(pl, side) {
    const x = pl && pl[side]; if (!x || !isNum(x.p) || !isNum(x.basabas)) return null;
    return { p: x.p, basabas: x.basabas, evR: isNum(x.evR) ? x.evR : null, lehte: x.p >= x.basabas, surum: 'R2544.310' };
  }
  function gelecekSonucYaz(key, pl, at) {
    gelecekSonuc.set(key, { at, pl }); if (gelecekSonuc.size > 200) gelecekSonuc.delete(gelecekSonuc.keys().next().value);
    let degisti = false;
    for (const l of lots.values()) if (l.gelecekKey === key && !l.gelecek) { const o = gelecekOzet(pl, l.side); if (o) { l.gelecek = o; degisti = true; } }
    if (degisti) saveOpen();
  }
  function gelecekStatus() {
    const ozet = k => ({ n: k.n, isabetPct: k.n ? Math.round(1000 * k.hedef / k.n) / 10 : null, ortP: k.n ? Math.round(1000 * k.toplamP / k.n) / 1000 : null, brier: k.n ? Math.round(10000 * k.brier / k.n) / 10000 : null,
      guclu: { n: k.guclu.n, isabetPct: k.guclu.n ? Math.round(1000 * k.guclu.hedef / k.guclu.n) / 10 : null, ortP: k.guclu.n ? Math.round(1000 * k.guclu.toplamP / k.guclu.n) / 1000 : null },
      zayif: { n: k.zayif.n, isabetPct: k.zayif.n ? Math.round(1000 * k.zayif.hedef / k.zayif.n) / 10 : null, ortP: k.zayif.n ? Math.round(1000 * k.zayif.toplamP / k.zayif.n) / 1000 : null } });
    return { surum: 'R2544.309-GELECEK', model: 'sönen akış itişi + Parkinson oynaklığı + 15 dk likidite avı sıçramaları, 4 saat, ' + GELECEK_SIM.n + ' yol', sabitler: GELECEK_SIM,
      terfi: gelecekTerfi(), terfiKurali: 'R2544.311: kullanıcı onayıyla CANLI — JEV öncesi kanıta ve LİDER birleşiğine girer (süzgeç değil; LİDER ağırlığı gerçek sonuçla ayarlanır). gelecekCanli:false → eski kural: ≥ 30 sonuçta Brier < JEV ve < TABAN',
      LONG: ozet(gelecekKarne.LONG), SHORT: ozet(gelecekKarne.SHORT), tepeShort: 'SHORT.guclu = simülasyonun SHORT için p ≥ 0,55 dediği sanal işlemler (gerçekleşen isabet ortP ile karşılaştırılır)',
      sonTahmin: gelecekSon, sonSonuc: gelecekKarne.son.slice(0, 8) };
  }
  // R2544.272 erken iptal karnesi (kalıcı): bekleyen = sonucu henüz belli olmayan kesimler, biten = kesilmeseydi ne olacağı belli olanlar
  const erkenKarne = { pending: [], done: [], lastTickAt: -Infinity };
  const erkenKarneFile = dataDir ? path.join(dataDir, 'spartacus', 'erken-iptal-karne.json') : null;
  if (erkenKarneFile) try { const j = JSON.parse(fs.readFileSync(erkenKarneFile, 'utf8')); if (Array.isArray(j.pending)) erkenKarne.pending = j.pending.slice(-50); if (Array.isArray(j.done)) erkenKarne.done = j.done.slice(-ERKEN_IPTAL.karneKeep); } catch {}
  // R2544.273 geri çekilme: bekleyen girişler (bellek; yeniden başlatmada düşer = sinyal atlanmış sayılır) + varyant karnesi (kalıcı)
  const geriCekilme = { pending: new Map(), sayac: { kayit: 0, dolan: 0, dolmadi: 0, stopOnce: 0, engel: 0, teyitsiz: 0 }, karne: [], lastTickAt: -Infinity };
  // R2544.313 KOVALAMA FRENİ: bekleyen girişler bellekte (yeniden başlatmada düşer); sayaçlar + kaçan sinyallerin plan sonucu kalıcı, TEST/CANLI ayrı.
  const frenBos = () => ({ tavan: 0, tavanKismi: 0, kayit: 0, tekrar: 0, dolan: 0, dolmadi: 0, stopOnce: 0, engel: 0, son: [], kacan: [] });
  const frenTemiz = o => { const b = frenBos(); if (o && typeof o === 'object') for (const k of Object.keys(b)) { if (k === 'son' || k === 'kacan') b[k] = Array.isArray(o[k]) ? o[k].filter(x => x && typeof x === 'object').slice(-FREN.karneKeep) : []; else if (typeof o[k] === 'number' && Number.isFinite(o[k])) b[k] = o[k]; } return b; };
  const fren = { pending: new Map(), TEST: frenBos(), LIVE: frenBos(), lastTickAt: -Infinity };
  const frenFile = dataDir ? path.join(dataDir, 'spartacus', 'kovalama-freni-karne.json') : null;
  try { if (frenFile && fs.existsSync(frenFile)) { const j = JSON.parse(fs.readFileSync(frenFile, 'utf8')); fren.TEST = frenTemiz(j?.TEST); fren.LIVE = frenTemiz(j?.LIVE); } } catch {}
  const frenMod = m => fren[m === 'LIVE' ? 'LIVE' : 'TEST'];
  // R2544.314 KARA KUTU durumu: bekleyenler kalıcı (bant satırları değil; yeniden başlatmada pencere baştan okunur), kayıtlar gün klasörüne gzip.
  const karaKutu = { pending: [], sayac: { kayit: 0, eksik: 0, hata: 0, veriYok: 0, satir: 0, bayt: 0 }, son: [], lastTickAt: -Infinity, dinlenUntil: 0 };
  const karaKutuDir = dataDir ? path.join(dataDir, 'spartacus', 'kara-kutu') : null;
  const karaKutuFile = karaKutuDir ? path.join(karaKutuDir, 'kara-kutu-bekleyen.json') : null;
  try { if (karaKutuFile && fs.existsSync(karaKutuFile)) { const j = JSON.parse(fs.readFileSync(karaKutuFile, 'utf8'));
    if (Array.isArray(j.pending)) karaKutu.pending = j.pending.filter(x => x && typeof x === 'object' && x.id && x.sym).slice(-KARA_KUTU.bekleyenKeep).map(x => ({ ...x, pencereler: (x.pencereler || []).map(w => ({ ad: w.ad, from: w.from, to: w.to, fromId: null, sayfa: 0, rows: [], bitti: false, tam: false })) }));
    if (j.sayac && typeof j.sayac === 'object') for (const k of Object.keys(karaKutu.sayac)) if (typeof j.sayac[k] === 'number') karaKutu.sayac[k] = j.sayac[k];
    if (Array.isArray(j.son)) karaKutu.son = j.son.slice(-KARA_KUTU.sonKeep); } } catch {}
  const karaKutuYaz = () => { if (!karaKutuFile) return; try { fs.mkdirSync(karaKutuDir, { recursive: true });
    fs.writeFileSync(karaKutuFile + '.tmp', JSON.stringify({ surum: KARA_KUTU.surum, sayac: karaKutu.sayac, son: karaKutu.son, pending: karaKutu.pending.map(x => ({ ...x, pencereler: x.pencereler.map(w => ({ ad: w.ad, from: w.from, to: w.to })) })) }));
    fs.renameSync(karaKutuFile + '.tmp', karaKutuFile); } catch {} };
  const frenDosyaYaz = () => { if (!frenFile) return; try { fs.mkdirSync(path.dirname(frenFile), { recursive: true }); fs.writeFileSync(frenFile + '.tmp', JSON.stringify({ surum: FREN.surum, TEST: fren.TEST, LIVE: fren.LIVE })); fs.renameSync(frenFile + '.tmp', frenFile); } catch {} };
  const frenSay = (k, m, olay = null) => { try { const K = frenMod(m); K[k] = (K[k] || 0) + 1; if (olay) { K.son.push({ at: clock(), olay: k, ...olay }); if (K.son.length > FREN.sonKeep) K.son.splice(0, K.son.length - FREN.sonKeep); } frenDosyaYaz(); } catch {} };
  // R2544.318 TETİK GÖLGESİ durumu (dosya: spartacus/tetik-golge-karne.json)
  const tetikGolgeFile = dataDir ? path.join(dataDir, 'spartacus', 'tetik-golge-karne.json') : null;
  const tetikGolge = { rows: [], calisiyor: false, lastTickAt: -Infinity };
  try { if (tetikGolgeFile && fs.existsSync(tetikGolgeFile)) { const j = JSON.parse(fs.readFileSync(tetikGolgeFile, 'utf8')); if (Array.isArray(j?.rows)) tetikGolge.rows = j.rows.slice(-TETIK_GOLGE.keep); } } catch {}
  const tetikGolgeYaz = () => { if (!tetikGolgeFile) return; try { fs.mkdirSync(path.dirname(tetikGolgeFile), { recursive: true });
    fs.writeFileSync(tetikGolgeFile + '.tmp', JSON.stringify({ surum: TETIK_GOLGE.surum, rows: tetikGolge.rows })); fs.renameSync(tetikGolgeFile + '.tmp', tetikGolgeFile); } catch {} };
  const gcKarneFile = dataDir ? path.join(dataDir, 'spartacus', 'geri-cekilme-karne.json') : null;
  if (gcKarneFile) try { const j = JSON.parse(fs.readFileSync(gcKarneFile, 'utf8')); if (Array.isArray(j.karne)) geriCekilme.karne = j.karne.slice(-GERI_CEKILME.karneKeep); if (j.sayac) Object.assign(geriCekilme.sayac, j.sayac); } catch {}
  function saveGcKarne() {
    if (!gcKarneFile) return;
    try { fs.mkdirSync(path.dirname(gcKarneFile), { recursive: true }); fs.writeFileSync(gcKarneFile + '.tmp', JSON.stringify({ version: 'R2544.273', ayar: { kR: finite(cfg.geriCekilmeR), beklemeSn: finite(cfg.geriCekilmeBeklemeSn) }, sayac: geriCekilme.sayac, karne: geriCekilme.karne.slice(-GERI_CEKILME.karneKeep) })); fs.renameSync(gcKarneFile + '.tmp', gcKarneFile); } catch {}
  }
  function saveErkenKarne() {
    if (!erkenKarneFile) return;
    try { fs.mkdirSync(path.dirname(erkenKarneFile), { recursive: true }); fs.writeFileSync(erkenKarneFile + '.tmp', JSON.stringify({ version: 'R2544.272', kural: ERKEN_IPTAL, pending: erkenKarne.pending, done: erkenKarne.done.slice(-ERKEN_IPTAL.karneKeep) })); fs.renameSync(erkenKarneFile + '.tmp', erkenKarneFile); } catch {}
  }
  const top6Inflight = new Set(); // R2544.320: TOP6-MODEL girişleri kendi 2 lot bütçesinde sayılır (diğer ajanların yerini almaz)
  const ateslemeInflight = new Set(); // R2544.325: ATEŞLEME girişleri kendi 1 lot bütçesinde (normal lot sınırına sayılmaz; boşta bakiye şartı)
  const ateslemeIslenen = new Map(); // R2544.325: tespit id → { durum, neden, at } (Office kartı + JEV sonucu)
  const lots = new Map(), inflight = new Set(), inflightNonTop3 = new Set(), cooldown = new Map(), lastCloseOutcome = new Map(), lastProfitCloseByMode = new Map(), stopHistoryBySym = new Map(), rejectedSignals = new Map(), recentDecisions = [];
  let filters = { at: 0, map: null }, hedge = { at: 0, mode: null, v: false };
  // R2544.308 G/F çıkış gölge karnesi: Kâr Merdiveni çıkışı eski kuralın stopuna karşı, bölünmüş ÇIK "tutsaydı" sonucuna karşı izlenir.
  const cikisGolge = { pending: [], done: [], lastTickAt: -Infinity, merdivenKapali: null, tersTrendKapali: null, erkenKismiKapali: null };
  const cikisGolgeFile = dataDir ? path.join(dataDir, 'spartacus', 'cikis-golge-karne.json') : null;
  if (cikisGolgeFile) try {
    const j = JSON.parse(fs.readFileSync(cikisGolgeFile, 'utf8'));
    if (Array.isArray(j.pending)) cikisGolge.pending = j.pending.slice(-100);
    if (Array.isArray(j.done)) cikisGolge.done = j.done.slice(-KAR_MERDIVENI.karneKeep);
    if (j.merdivenKapali && typeof j.merdivenKapali === 'object') cikisGolge.merdivenKapali = j.merdivenKapali;
    if (j.tersTrendKapali && typeof j.tersTrendKapali === 'object') cikisGolge.tersTrendKapali = j.tersTrendKapali;
    if (j.erkenKismiKapali && typeof j.erkenKismiKapali === 'object') cikisGolge.erkenKismiKapali = j.erkenKismiKapali;
  } catch {}
  function saveCikisGolge() {
    if (!cikisGolgeFile) return;
    try { fs.mkdirSync(path.dirname(cikisGolgeFile), { recursive: true }); fs.writeFileSync(cikisGolgeFile + '.tmp', JSON.stringify({ version: 'R2544.328', merdiven: KAR_MERDIVENI, cikisCogunluk: CIK_COGUNLUK, merdivenKapali: cikisGolge.merdivenKapali, tersTrendKapali: cikisGolge.tersTrendKapali, erkenKismiKapali: cikisGolge.erkenKismiKapali, pending: cikisGolge.pending, done: cikisGolge.done.slice(-KAR_MERDIVENI.karneKeep) })); fs.renameSync(cikisGolgeFile + '.tmp', cikisGolgeFile); } catch {}
  }
  const merdivenAcik = () => !cikisGolge.merdivenKapali && KAR_MERDIVENI.k > 0;
  const erkenKismiAcik = () => !cikisGolge.erkenKismiKapali && cfg?.erkenKismi !== false; // R2544.328: son 20 çözülen çıkışta net eksiyse oto-kapanır
  const commanderMailbox=commanderQueue(KOMUTAN_POSTA_MS);
  let drainScheduled=false,commanderEpoch=0,lastVoteTiming=null,wakeVote=null,activeSeatWindow=null;
  function expireMailbox(){
    const n=commanderMailbox.expire(clock());
    if(n)telemetry.komutanMesgulDusen=(telemetry.komutanMesgulDusen||0)+n;
  }
  let timers = [], scanning = false, managing = false, arenaTicking = false, commanderBusy = false, lastPosCheck = 0, lastTop3UniAt = -Infinity, lastError = null;
  let lastUniverse = [], lastChart = null, lastCommittee = null, lastJevVerdict = null, lastBrain = null;
  const recheckedApprovals = new Set();
  const markRechecked = k => { recheckedApprovals.add(k); if (recheckedApprovals.size > 256) recheckedApprovals.delete(recheckedApprovals.values().next().value); };
  const finalizedLotIds = new Set();
  const waitEvidence347=new Map();
  const recentJevEntrySummaries = [];
  const recentJevManageSummaries = [];
  const cloneSafe = v => { try { return v == null ? v : JSON.parse(JSON.stringify(v)); } catch { return v; } };
  const recordJevDigest = (stage, row) => {
    const arr = stage === 'ENTRY' ? recentJevEntrySummaries : recentJevManageSummaries;
    arr.push(row);
    if (arr.length > 24) arr.splice(0, arr.length - 24);
    if (dir) {
      try {
        const f = path.join(dir, 'spartacus-request-digests.jsonl');
        fs.appendFileSync(f, JSON.stringify({ stage, ...row }) + '\n', 'utf8');
        if (Math.random() < 0.05) {
          const lines = fs.readFileSync(f, 'utf8').trim().split('\n');
          if (lines.length > 240) fs.writeFileSync(f, lines.slice(-200).join('\n') + '\n', 'utf8');
        }
      } catch {}
    }
  };
  const recordStopReq = (l, { actor, reason, phase, previousStopPx, requestedRawPx, calculatedStopPx, applied, outcomeReason, exchangeConfirmed, algoId = null }) => {
    if (!l) return;
    if (!Array.isArray(l.stopRequestLog)) l.stopRequestLog = [];
    const at = clock();
    const last = l.stopRequestLog.at(-1);
    if (last && last.actor === actor && last.reason === reason && last.calculatedStopPx === calculatedStopPx && last.outcomeReason === outcomeReason && !applied && at - last.at <= 30_000) {
      last.repeatCount = (last.repeatCount || 1) + 1;
      last.lastAt = at;
      return;
    }
    l.stopRequestLog.push({ at, lastAt: at, repeatCount: 1, actor, reason: reason || null, phase: phase || null, previousStopPx: numOrNull(previousStopPx), requestedRawPx: numOrNull(requestedRawPx), calculatedStopPx: numOrNull(calculatedStopPx), applied: Boolean(applied), exchangeConfirmed: Boolean(exchangeConfirmed), outcomeReason: outcomeReason || null, algoId: algoId ?? null });
    if (l.stopRequestLog.length > 16) l.stopRequestLog.splice(0, l.stopRequestLog.length - 16);
  };
  const skipCategoryOf = r => {
    if (r === 'QUOTA_EXHAUSTED' || r === 'FINAL_SLOT_RESERVED_FOR_CRITICAL_ACCELERATION') return 'QUOTA';
    if (r === 'COOLDOWN_ACTIVE' || r === 'COMMITTEE_COOLDOWN_20S') return 'COOLDOWN';
    if (r === 'DUPLICATE_UNCHANGED_EVENT' || r === 'DUPLICATE_TRIGGER_UNCHANGED') return 'DUPLICATE';
    if (r === 'STALE_OR_MISSING_POSITION_QUOTE' || r === 'JEV_UNSENT_RETRYABLE') return 'DATA_ISSUE';
    if (r === 'JEV_PROVIDER_ERROR_LOCAL_GUARD_ACTIVE' || r === 'COMMITTEE_POLL_ERROR') return 'SERVICE_ERROR';
    return 'LOCAL_HOLD';
  };
  const recordHybridSkip = (reason, lot = null, danger = null) => {
    const category = skipCategoryOf(reason);
    if (!telemetry.hybridSkipReasons) telemetry.hybridSkipReasons = {};
    if (!telemetry.hybridSkipCategories) telemetry.hybridSkipCategories = {};
    telemetry.hybridSkipReasons[reason] = (telemetry.hybridSkipReasons[reason] || 0) + 1;
    telemetry.hybridSkipCategories[category] = (telemetry.hybridSkipCategories[category] || 0) + 1;
    if (lot) {
      const entry = { at: clock(), reason, category, curR: danger ? r2(danger.curR) : (lot.slPct > 0 ? r2((lot.curPct || 0) / lot.slPct) : null), bestR: danger ? r2(danger.bestR) : (lot.slPct > 0 ? r2((lot.bestPct || 0) / lot.slPct) : null), usedCalls: lot.jevRefereeCalls || 0, maxCalls: cfg.jevManageMaxCalls };
      if(reason==='QUOTA_EXHAUSTED'){
        entry.quota347=r347.quotaEvent(lot,danger,entry.at);
        if(entry.quota347.hits===1)telemetry.quotaEvents347=(telemetry.quotaEvents347||0)+1;
      }
      lot.lastHybridSkip = entry;
      if (!Array.isArray(lot.hybridSkipLog)) lot.hybridSkipLog = [];
      if(entry.quota347&&lot.hybridSkipLog.at(-1)?.quota347?.event===entry.quota347.event)
        lot.hybridSkipLog[lot.hybridSkipLog.length-1]=entry;
      else lot.hybridSkipLog.push(entry);
      if (lot.hybridSkipLog.length > 16) lot.hybridSkipLog.splice(0, lot.hybridSkipLog.length - 16);
    }
  };
  const chartsBySym = new Map(), derivCache = new Map(), leverageBracketCache = new Map(), appliedLevBySym = new Map(), lotRuntime = new Map();
  const reviewedCandles = new Map();
  const commanderInflight = new Set();
  const commanderPending = new Map();
  let pendingUnreadable = false;
  let commanderCursor = 0;
  let knowledge = loadCleanKnowledge(dataDir);
  const roiAvciState = new Map(); // R2544.316 ROI AVCI sembol başına süpürme durumu
  const roiKareOnbellek = new Map(); // R2544.315 ROI mum önbelleği (sembol → { at, frames })
  const roiCalisan = new Set(); // R2544.316 lot başına kademe yürütme kilidi (yarış önleme)
  const roiHuni = { benzersizAday: 0, veriReddi: 0, bboKurtarilan: 0, jevGiden: 0, acilanLot: 0 };
  const bboInflight = new Map(), bboLastAt = new Map();
  let lastArenaLoopProbeAt = 0;
  const top3ArenaState = { roiAvci: [], activeTop3: [], lastTriggerBySym: new Map(), triggersFired: 0, jevDispatches: 0, dryPlanSkips: 0, lastTickAt: null, leaderboardSource: null, leaderboardAgeMs: null };
  const telemetry = {
    startedAt: clock(), scans: 0, lastScanAt: null, lastUniverseCount: 0, setupsFound: 0,
    blocked: {}, jevCalls: 0, jevOk: 0, jevRejects: 0, committeeCalls: 0, goxelChecks: 0,
    stopMoves: 0, partialTps: 0, entriesOpened: 0, makerFills: 0, marketFills: 0,
    evGate: { evOnly: 0, confidenceOnly: 0, both: 0, passed: 0 },
    jevEntryCalls: 0, jevManageCalls: 0, commanderPreflightBlocks: 0, noSetup15m: 0, barrierLocks: 0, candleEndSkips: 0, institutionalBlocks: 0,
    top3Triggers: 0, top3Entries: 0, top3SlotReserves: 0, runnerCarries: 0, fakeMoveShields: 0, markLagShields: 0,
    chopCooldownSkips: 0, top3EskiKilitGirisleri: 0, erkenIptal: 0, stopMoveMarkClamps: 0, stopImmediateCloses: 0, weakTightenSkips: 0, entryShieldBlocks: 0, unbackedExecExitBlocks: 0,
    bboFallbackSavedCount: 0, bboFallbackTries: 0, bboFallbackRejects: 0, eventLoopLagMs: 0, eventLoopLagMaxMs: 0
  };
  // R2544.316: BBO yedek doğrulaması — yalnız taze (<=1 sn), RTT<=500 ms, bid<ask ve pozitif derinlikli @bookTicker kabul edilir; lastPrice ASLA kullanılmaz.
  function bboDogrula(q, now, eventLagMs = null) {
    if (!q || !isNum(q.bid) || !isNum(q.ask) || !(q.bid > 0 && q.ask > q.bid)) return null;
    const bq = finite(q.bq ?? q.bidQty), aq = finite(q.aq ?? q.askQty);
    if (!(bq > 0 && aq > 0)) return null;
    if (isNum(q.rttMs) && q.rttMs > BBO_YEDEK.maxRttMs) return null;
    const hasRecv = isNum(q.receivedAt), hasEx = isNum(q.exchangeAt);
    if (!hasRecv && !hasEx) return null;
    let ageMs = null;
    if (hasRecv) {
      const recvAge = now - q.receivedAt;
      if (recvAge < -50 || recvAge > BBO_YEDEK.maxAgeMs) return null;
      ageMs = Math.max(0, recvAge);
    }
    if (hasEx) {
      if (isNum(eventLagMs)) {
        const exAge = (now - eventLagMs) - q.exchangeAt;
        if (exAge < -250 || exAge > BBO_YEDEK.maxAgeMs) return null;
        ageMs = ageMs === null ? Math.max(0, exAge) : Math.max(ageMs, Math.max(0, exAge));
      } else if (hasRecv) {
        if (q.receivedAt - q.exchangeAt > 3000 || q.exchangeAt - q.receivedAt > 2000) return null;
      } else {
        const rawExAge = now - q.exchangeAt;
        if (rawExAge < -250 || rawExAge > BBO_YEDEK.maxAgeMs) return null;
        ageMs = Math.max(0, rawExAge);
      }
    }
    return { quote: { ...q, bq, aq, receivedAt: hasRecv ? q.receivedAt : now }, ageMs: ageMs ?? 0 };
  }
  async function bboKurtar(sym, now, eventLagMs = null, hazirQuote = null) {
    const hazir = bboDogrula(hazirQuote, now, eventLagMs);
    if (hazir) return { ok: true, ...hazir, source: 'BBO_LIVE_FRESH' };
    if (typeof fetchBook !== 'function' || !sym) return null;
    let task = bboInflight.get(sym);
    if (!task) {
      if (bboInflight.size >= BBO_YEDEK.maxConcurrent || now - (bboLastAt.get(sym) || -Infinity) < BBO_YEDEK.cooldownMs) return null;
      bboLastAt.set(sym, now);
      telemetry.bboFallbackTries = (telemetry.bboFallbackTries || 0) + 1;
      const reqAt = clock();
      task = Promise.resolve().then(() => fetchBook(sym, { fresh: true, bboFallback: true })).then(q => {
        const recvAt = clock();
        if (!q || typeof q !== 'object') return null;
        return { ...q, rttMs: isNum(q.rttMs) ? q.rttMs : Math.max(0, recvAt - reqAt), receivedAt: isNum(q.receivedAt) ? q.receivedAt : recvAt };
      }).catch(() => null).finally(() => bboInflight.delete(sym));
      bboInflight.set(sym, task);
    }
    const raw = await task;
    const v = bboDogrula(raw, clock(), eventLagMs);
    if (!v) { telemetry.bboFallbackRejects = (telemetry.bboFallbackRejects || 0) + 1; return null; }
    return { ok: true, ...v, source: 'BBO_REST_FALLBACK' };
  }
  function sonStopAtOf(sym, side = null) {
    const m = modeNow(), nowMs = clock();
    const arr = (stopHistoryBySym.get(sym) || []).filter(x => (!x.mode || x.mode === m) && (!side || x.side === side) && nowMs >= x.at);
    return arr.length ? arr[arr.length - 1].at : null;
  }
  // Each awaited dependency owns its correlation id. Parallel symbols cannot overwrite a shared stage.
  const operationActive=new Map(),operationFailures=new Map(),tracedErrors=new WeakMap();
  let lastOperationFailure=null,operationAuditErrors=0;
  const partialEvidenceJobs=new Map();
  const emitOperation=(kind,sym,event)=>{try{journal(kind,sym,{...event});}catch{operationAuditErrors++;}};
  function operationFailed(stage,sym,startedAt,error,id){
    const code=String(error?.cause?.code||error?.code||'');
    const safeCode=/^[A-Z][A-Z0-9_]{0,39}$/.test(code)?code:null;
    const timeout=/timeout|timed?out|aborted/i.test(String(error?.message||''))||/TIMEOUT|TIMEDOUT/.test(code);
    const event={id,stage,symbol:sym||null,startedAt,at:clock(),durationMs:Math.max(0,clock()-startedAt),
      errorType:timeout?'TIMEOUT':'REQUEST_ERROR',code:safeCode,httpStatus:Number.isInteger(error?.status)?error.status:null,
      exchangeCode:Number.isFinite(Number(error?.body?.code))?Number(error.body.code):null,recoveredAt:null};
    const key=stage+':'+(sym||'');operationFailures.delete(key);operationFailures.set(key,event);
    while(operationFailures.size>64)operationFailures.delete(operationFailures.keys().next().value);
    lastOperationFailure=event;if(error&&typeof error==='object')tracedErrors.set(error,event);
    emitOperation('SPARTACUS_OPERATION_ERROR',sym,event);return event;
  }
  async function observeOperation(stage,sym,fn){
    const startedAt=clock(),id=crypto.randomUUID(),key=stage+':'+(sym||'');
    operationActive.set(id,{id,stage,symbol:sym||null,startedAt});
    try{
      const result=await fn(),previous=operationFailures.get(key);
      if(previous&&!previous.recoveredAt&&startedAt>=previous.at){previous.recoveredAt=clock();emitOperation('SPARTACUS_OPERATION_RECOVERED',sym,previous);}
      return result;
    }catch(error){operationFailed(stage,sym,startedAt,error,id);throw error;}
    finally{operationActive.delete(id);}
  }
  const traced=(stage,fn)=>typeof fn!=='function'?fn:(...args)=>{
    const first=args[0],sym=typeof first==='string'?first:first?.sym;
    return observeOperation(stage,/^[A-Z0-9]{1,28}USDT$/.test(sym||'')?sym:null,()=>fn(...args));
  };
  fetchUniverse=traced('fetchUniverse',fetchUniverse);fetchFrames=traced('fetchFrames',fetchFrames);fetchBook=traced('fetchBook',fetchBook);
  derivativesOf=traced('derivativesOf',derivativesOf);goxelCheck=traced('goxelCheck',goxelCheck);
  commanderMarket=traced('commanderMarket',commanderMarket);commanderResearch=traced('commanderResearch',commanderResearch);
  commanderTradeFlow=traced('commanderTradeFlow',commanderTradeFlow);committeeVote=traced('committeeVote',committeeVote);
  microstructureOf=traced('microstructureOf',microstructureOf);liquidationsOf=traced('liquidationsOf',liquidationsOf);topUp=traced('topUp',topUp);
  jevCommander=traced('jevCommander',jevCommander);jevEntry=traced('jevEntry',jevEntry);jevManage=traced('jevManage',jevManage);
  const diagnostics=()=>({lastFailure:lastOperationFailure?{...lastOperationFailure}:null,
    activeFailures:[...operationFailures.values()].filter(e=>!e.recoveredAt).map(e=>({...e})),
    inFlight:[...operationActive.values()].map(e=>({...e,elapsedMs:Math.max(0,clock()-e.startedAt)})),auditErrors:operationAuditErrors});
  function loopFailure(error,stage){
    const failure=error&&typeof error==='object'?tracedErrors.get(error):null;
    const event=failure||operationFailed(stage,null,clock(),error,crypto.randomUUID());
    return event.stage+': '+event.errorType;
  }

  if (openFile) try { const a = JSON.parse(fs.readFileSync(openFile, 'utf8')); if (Array.isArray(a)) for (const l of a) if (l && l.id && l.sym) lots.set(l.id, { ...l, status: 'OPEN' }); } catch {}
  const saveOpen = () => !openFile || writeOrders(openFile, lots);
  if (pendingFile) {
    try {
      const rows = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
      if (!Array.isArray(rows) || rows.length > 32 || !rows.every(validPendingOrder)) throw new Error('INVALID_PENDING_FILE');
      for (const row of rows) commanderPending.set(row.id, row);
      if (commanderPending.size !== rows.length) pendingUnreadable = true;
    } catch (error) { pendingUnreadable = error?.code !== 'ENOENT'; }
  }
  const modeNow = () => (testMode() ? 'TEST' : 'LIVE');
  // R2544.370: kaldıraç onayı kipiyle birlikte saklanır. TEST'te onaylanan kaldıraç CANLI'da onaylanmış sayılmaz (önce kip yazılmıyordu; TEST'ten CANLI'ya hemen geçişte borsaya sorulmadan girilebilirdi).
  const levYaz = (sym, lev) => { appliedLevBySym.set(sym, { lev, at: clock(), mode: modeNow() }); if (appliedLevBySym.size > 300) appliedLevBySym.delete(appliedLevBySym.keys().next().value); };
  async function kaldiracOnay(sym, lev) {
    const k = appliedLevBySym.get(sym), mode = modeNow(); if (k && k.lev === lev && k.mode === mode && clock() - k.at < 600e3) return true;
    const ack = await call('POST', '/fapi/v1/leverage', { symbol: sym, leverage: String(lev) }).catch(() => null); if (finite(ack?.leverage) !== lev || mode !== modeNow()) return false;
    levYaz(sym, lev); return true;
  }
  const enabledNow = c => (modeNow() === 'TEST' ? c.test : c.live);
  function recordStopHistory(sym, mode, side, at) {
    if (!sym || !(at > 0)) return;
    const arr = (stopHistoryBySym.get(sym) || []).filter(x => at - x.at <= 21600e3);
    arr.push({ at, mode, side });
    stopHistoryBySym.set(sym, arr.slice(-20));
  }
  for (const rec of brain.all()) {
    if (!rec?.sym) continue;
    const t = Date.parse(rec.exitAt || '') || 0;
    if (!(t > 0 && clock() - t <= 21600e3)) continue;
    const recMode = rec.mode || null;
    const recR = finite(rec.rMultiple);
    const recNet = finite(rec.netUsd);
    const recMfe = finite(rec.mfeR);
    const prevSym = lastCloseOutcome.get(rec.sym);
    if (!prevSym || t >= prevSym.at) {
      lastCloseOutcome.set(rec.sym, { at: t, why: rec.why || null, rMult: recR, mfeR: recMfe, netUsd: recNet, side: rec.side || null, mode: recMode });
    }
    if ((recR !== null && recR >= 0.35) || (recNet !== null && recNet >= 2.0)) {
      const mKey = recMode || 'LIVE';
      const prevWin = lastProfitCloseByMode.get(mKey);
      if (!prevWin || t >= prevWin.at) lastProfitCloseByMode.set(mKey, { at: t, sym: rec.sym, netUsd: recNet, rMult: recR });
    }
    if (rec.why === 'STOP') {
      recordStopHistory(rec.sym, recMode, rec.side || null, t);
      if (t > (cooldown.get(rec.sym) || 0)) cooldown.set(rec.sym, t);
    }
  }
  function symbolCooldownInfo(sym, wantSide = null, isTop3Cand = false, nowMs = clock()) {
    const mode = modeNow();
    const recentStops = (stopHistoryBySym.get(sym) || []).filter(x => (!x.mode || x.mode === mode) && nowMs >= x.at && nowMs - x.at <= 21600e3);
    const stops6h = recentStops.length;
    const stops3h = recentStops.filter(x => nowMs - x.at <= 10800e3).length;
    const latestStopAt = recentStops.length ? recentStops[recentStops.length - 1].at : 0;
    const lastAt = Math.max(cooldown.get(sym) || 0, latestStopAt);
    // R2544.271 (kullanıcı 07.12: "top 3'e genel işlem açıyoruz, engellemek saçma; kaldır komple"): 3 sa / 6 sa testere kilidi
    // Top-3 hattında UYGULANMAZ. Yerine yeni süzgeç yok; kilit olsaydı engellenecek giriş kayda işaretlenir (eskiKilit) ki sonuç ileriye ölçülsün.
    const oldChop = stops6h >= 3 ? { cdMs: 21600e3, stops: stops6h } : (stops3h >= 2 ? { cdMs: 10800e3, stops: stops3h } : null);
    const oldChopActive = Boolean(oldChop && lastAt > 0 && nowMs - lastAt < oldChop.cdMs);
    if (oldChop && !isTop3Cand) return { lastAt, cdMs: oldChop.cdMs, chop: true, stops: oldChop.stops };
    const eskiKilit = oldChopActive ? { stops3h, stops6h, kilitDk: Math.round(oldChop.cdMs / 60000), sonStopOnceDk: Math.round((nowMs - latestStopAt) / 60000) } : null;
    const prevOut = lastCloseOutcome.get(sym);
    const sameModePrev = !prevOut?.mode || prevOut.mode === mode;
    const sameSideStop = sameModePrev && prevOut?.why === 'STOP' && (!wantSide || !prevOut?.side || prevOut.side === wantSide);
    const oppSideStop = sameModePrev && prevOut?.why === 'STOP' && Boolean(wantSide && prevOut?.side && prevOut.side !== wantSide);
    // R2544.353: kârlı kapanıştan sonra ordu 3 dk değil 20 sn sonra yeniden saldırabilir. Stop sonrası bekleme aynı kalır.
    const hilalKarli = cfg.hilalSaldiri && isTop3Cand && sameModePrev && finite(prevOut?.netUsd) > 0;
    const eskiCdMs = sameSideStop ? 1800e3 : (oppSideStop ? 720e3 : (hilalKarli ? HILAL_HIZ.karliSogumaMs : (isTop3Cand ? 180e3 : (cfg.cooldownMin * 60e3))));
    // R2544.356 (kullanıcı 22.12: "bu sürelerde karşı saldırı yersek ne olacak, savaşta durmak olmaz"): Hilal Top-3'te ters yön hiç beklemez,
    // aynı yön yalnız 20 sn bekler. Kullanıcının elle kapattığı zararlı işlemde aynı yön eskisi gibi 3 dk bekler. Eski kural olsaydı bekleyecek giriş işaretlenir.
    const ordu = cfg.hilalSaldiri && isTop3Cand, tersYon = Boolean(sameModePrev && wantSide && prevOut?.side && prevOut.side !== wantSide);
    const elleKapandi = sameModePrev && !hilalKarli && /EXTERNAL|USER|BORSA/.test(String(prevOut?.why || ''));
    const cdMs = ordu ? (tersYon ? 0 : (elleKapandi ? eskiCdMs : HILAL_HIZ.karliSogumaMs)) : eskiCdMs;
    const eskiBekleme = ordu && lastAt > 0 && nowMs - lastAt >= cdMs && nowMs - lastAt < eskiCdMs ? { yon: tersYon ? 'TERS' : 'AYNI', eskiDk: eskiCdMs / 60000, gecenSn: Math.round((nowMs - lastAt) / 1000) } : null;
    return { lastAt, cdMs, chop: false, stops: stops3h, eskiKilit, eskiBekleme };
  }
  const lastBlockBySym = new Map(); // R2544.273 düzeltme 3: geri çekilme tetiğinin neden düştüğünü okumak için
  const block = (reason, sym = null, detail = null) => {
    if (sym) lastBlockBySym.set(sym, { reason, at: clock() });
    telemetry.blocked[reason] = (telemetry.blocked[reason] || 0) + 1;
    if (sym) pushDecision({ at: clock(), sym, action: 'SKIP', reason, detail });
    return { ok: false, reason };
  };
  const pushDecision = d => { recentDecisions.push(d); while (recentDecisions.length > 30) recentDecisions.shift(); };
  // R2544.284 SEPET ajanı (kullanıcı 09.12: "spartacus sepet veya başka bir strateji tek strateji altında birleşecek"): SEPET kendi emrini
  // açmaz; 15 dk'lık göreli güç seçimi SPARTACUS'a aday ve JEV'e kanıt olarak gelir. Süzgeç değildir: JEV her coinde LONG / SHORT / BEKLE seçer.
  function sepetView() { if (typeof sepetAgent !== 'function') return null; try { const v = sepetAgent(); return v && typeof v === 'object' ? v : null; } catch { return null; } }
  function sepetOpinion(sym, v = sepetView()) {
    if (!v) return null;
    const s = String(sym || '').toUpperCase(), sira = Array.isArray(v.sira) ? v.sira : [];
    const row = sira.find(x => x && x.sym === s) || null, pick = v.long === s ? 'LONG' : (v.short === s ? 'SHORT' : null);
    if (!pick && !row) return null;
    return { pick, rank: row?.rank ?? null, of: sira.length || null, score: row?.score ?? null, at: v.at ?? null,
      note: 'SEPET relative-strength agent: rank 1 = strongest in the arena over the last 15m model; pick = its own 1 LONG + 1 SHORT choice. Evidence only.' };
  }
  // R2544.284 tek CANLI zarar sınırı (SEPET R2544.277 ile aynı kural): CANLI anahtarı açıldığından beri kapanan CANLI işlemler + açık CANLI
  // lotların anlık sonucu sınırın altına inerse yeni giriş durur (CANLI anahtarı kapanır) ve açık CANLI lotlar kapatılır. TEST'e geçilmez.
  let lossBusy = false, lastLoss = null;
  // R2544.357: borsa dolumu okunamayan kapanışın temkinli tahmini (son fiyat − 2 × %0,05 ücret). Eskiden sınıra 0 $ yazılıyordu.
  function tahminiNet(l) {
    const q = numOrNull(l?.origQty) ?? numOrNull(l?.qty), e = numOrNull(l?.entryPrice), p = numOrNull(l?.curPx);
    return q > 0 && e > 0 && p > 0 ? r4((l.side === 'LONG' ? p - e : e - p) * q - e * q * 0.001) : null;
  }
  function liveLoss() {
    const c = readConfig(root), since = Date.parse(c.liveAt || '');
    if (!c.live || !Number.isFinite(since)) return null;
    let realized = 0, n = 0, unreal = 0, open = 0;
    for (const x of brain.all()) {
      if (x.mode !== 'LIVE' || !(Date.parse(x.exitAt) >= since)) continue;
      const v = numOrNull(x.netUsd) ?? numOrNull(x.tahminiNetUsd) ?? numOrNull(x.observedPartialResult?.netUsd); if (v === null) continue; realized += v; n++;
    }
    for (const l of lots.values()) {
      if (l.mode !== 'LIVE') continue;
      const notional = (finite(l.qty) || 0) * (finite(l.entryPrice) || 0); if (!(notional > 0)) continue;
      unreal += (finite(l.curPct) || 0) * notional - notional * 0.001; open++; // giriş + çıkış ücreti tahmini (2 × %0,05); kısmi kâr kapanışta sayılır (temkinli)
    }
    return { since: c.liveAt, limit: c.liveLossLimitUsd, realized: r4(realized), closed: n, unrealized: r4(unreal), openLots: open, total: r4(realized + unreal) };
  }
  async function lossCheck() {
    const c = readConfig(root);
    if (c.lossHitAt) { for (const l of [...lots.values()]) if (l.mode === 'LIVE' && l.status === 'OPEN') await closeLot(l, 'ZARAR_SINIRI'); } // kapatma başarısızsa her turda yeniden
    const L = liveLoss(); lastLoss = L; if (!L || lossBusy || !(L.total <= -c.liveLossLimitUsd)) return L;
    lossBusy = true;
    try {
      cfg = writeConfig(root, { live: false, lossHitAt: new Date(clock()).toISOString(), lossHitUsd: L.total }, clock());
      for (const [k, p] of [...geriCekilme.pending.entries()]) if (p.mode === 'LIVE') { geriCekilme.pending.delete(k); gcKarneCanli(p.id, { durum: 'IPTAL_ZARAR_SINIRI', at: clock() }); }
      for (const [k, p] of [...fren.pending.entries()]) if (p.mode === 'LIVE') { fren.pending.delete(k); frenSay('engel', 'LIVE', { sym: p.sym, side: p.side, p0: p.p0, neden: 'ZARAR_SINIRI' }); } // R2544.313
      const closed = [];
      for (const l of [...lots.values()]) if (l.mode === 'LIVE' && l.status === 'OPEN') { const r = await closeLot(l, 'ZARAR_SINIRI'); closed.push({ sym: l.sym, side: l.side, ok: !!r.ok, netUsd: r.netUsd ?? null }); }
      journal('SPARTACUS_ZARAR_SINIRI', null, { ...L, closed, action: 'CANLI_ANAHTARI_KAPANDI' });
      log('SPARTACUS ZARAR SINIRI ' + L.total + ' $ (sınır -' + c.liveLossLimitUsd + ') CANLI anahtarı kapandı');
      lastLoss = { ...L, hit: true, closed }; return lastLoss;
    } finally { lossBusy = false; }
  }
  async function exchangeResponse(m,ep,options){
    const result=await transport._fetchJson(m,ep,options);
    if(m==='GET'&&['/fapi/v3/positionRisk','/fapi/v1/userTrades'].includes(ep)&&!Array.isArray(result))throw Object.assign(new Error('EXCHANGE_SCHEMA_INVALID'),{code:'SCHEMA_INVALID'});
    return result;
  }
  const call = (m, ep, params, signed = true) => observeOperation(m+' '+ep,params?.symbol||null,()=>exchangeResponse(m, ep, { params, credentials: credentials(), signed }));
  if (top6Model && typeof top6Model.bagla === 'function') top6Model.bagla({ restGet: (ep, params) => call('GET', ep, params, false) }); // R2544.320: imzasız veri çekirdeğin hız sınırlı kanalından
  // R2544.365: bekleyen süperpozisyon çifti orduyu durdurmaz (ordu girerken çift çekilir). Çökerken ve kurtarmada normal bekleyen emir sayılır.
  const superSahip = new Set();
  const hasCommanderPending = () => pendingUnreadable || [...commanderPending.keys()].some(id => !superSahip.has(id)) || commanderInflight.size > 0;
  // R2544.314 KARA KUTU: kayıt kuyruğa girer; tik pencereleri sayfa sayfa (fromId ile) okur. Zaman araması yalnız İLK sayfada (2 gün sınırı).
  function karaKutuEkle(o) {
    try {
      if (!karaKutuDir || !o || !o.id || !o.sym) return false;
      const entryAt = typeof o.entryAt === 'number' ? o.entryAt : Date.parse(o.entryAt), exitAt = o.exitAt == null ? null : (typeof o.exitAt === 'number' ? o.exitAt : Date.parse(o.exitAt));
      if (!(entryAt > 0)) return false;
      if (karaKutu.pending.some(x => x.id === o.id && x.tur === o.tur)) return false;
      const pencereler = [{ ad: 'giris', from: entryAt - KARA_KUTU.girisOnceMs, to: entryAt + KARA_KUTU.girisSonraMs }];
      if (exitAt > 0) pencereler.push({ ad: 'cikis', from: exitAt - KARA_KUTU.cikisOnceMs, to: exitAt + KARA_KUTU.cikisSonraMs });
      const hazirAt = Math.max(...pencereler.map(w => w.to)) + KARA_KUTU.gecikmeMs;
      karaKutu.pending.push({ ...o, entryAt, exitAt: exitAt > 0 ? exitAt : null, hazirAt, hata: 0, pencereler: pencereler.map(w => ({ ...w, fromId: null, sayfa: 0, rows: [], bitti: false, tam: false })) });
      if (karaKutu.pending.length > KARA_KUTU.bekleyenKeep) { const at = karaKutu.pending.splice(0, karaKutu.pending.length - KARA_KUTU.bekleyenKeep); karaKutu.sayac.veriYok += at.length; }
      karaKutuYaz(); return true;
    } catch { return false; }
  }
  function karaKutuBitir(it, now) {
    const tam = it.pencereler.every(w => w.tam), gun = new Date(it.entryAt).toISOString().slice(0, 10);
    const kayit = { surum: KARA_KUTU.surum, yazildi: now, ...Object.fromEntries(Object.entries(it).filter(([k]) => !['pencereler', 'hazirAt', 'hata'].includes(k))),
      bicim: ['T', 'p', 'q', 'saticiSaldirdi'], pencereler: Object.fromEntries(it.pencereler.map(w => [w.ad, { from: w.from, to: w.to, tam: w.tam, n: w.rows.length, rows: w.rows }])) };
    const dosya = path.join(karaKutuDir, gun, String(it.tur || 'ISLEM') + '-' + String(it.id).replace(/[^A-Za-z0-9_-]/g, '_') + '.json.gz');
    fs.mkdirSync(path.dirname(dosya), { recursive: true });
    const buf = zlib.gzipSync(Buffer.from(JSON.stringify(kayit)));
    fs.writeFileSync(dosya + '.tmp', buf); fs.renameSync(dosya + '.tmp', dosya);
    const satir = it.pencereler.reduce((a, w) => a + w.rows.length, 0);
    karaKutu.sayac.kayit++; if (!tam) karaKutu.sayac.eksik++; karaKutu.sayac.satir += satir; karaKutu.sayac.bayt += buf.length;
    karaKutu.son.push({ at: now, id: it.id, tur: it.tur, mode: it.mode, sym: it.sym, satir, tam, kB: Math.round(buf.length / 102.4) / 10 });
    if (karaKutu.son.length > KARA_KUTU.sonKeep) karaKutu.son.splice(0, karaKutu.son.length - KARA_KUTU.sonKeep);
  }
  async function karaKutuTick(now = clock()) {
    if (!karaKutuDir || !karaKutu.pending.length || now - karaKutu.lastTickAt < KARA_KUTU.tickMs || now < karaKutu.dinlenUntil) return false;
    if (commanderBusy || hasCommanderPending()) return false; // emir yolu önce
    karaKutu.lastTickAt = now; let changed = false, sayfa = 0;
    for (const it of [...karaKutu.pending]) if (now - it.entryAt > KARA_KUTU.sonMs) { karaKutu.pending = karaKutu.pending.filter(x => x !== it); karaKutu.sayac.veriYok++; changed = true; }
    const it = karaKutu.pending.find(x => now >= x.hazirAt);
    if (!it) { if (changed) karaKutuYaz(); return changed; }
    for (const w of it.pencereler) {
      while (!w.bitti && sayfa < KARA_KUTU.sayfaTik) {
        const params = w.fromId != null ? { symbol: it.sym, fromId: String(w.fromId), limit: '1000' } : { symbol: it.sym, startTime: String(w.from), endTime: String(w.to), limit: '1000' };
        let j;
        try { j = await call('GET', '/fapi/v1/aggTrades', params, false); }
        catch (e) {
          const m = String(e?.message || e) + ' ' + String(e?.body?.code ?? '') + ' ' + String(e?.status ?? '');
          if (/\b(429|418)\b|-1003|RATE_LIMIT|too many/i.test(m)) karaKutu.dinlenUntil = now + KARA_KUTU.dinlenMs;
          karaKutu.sayac.hata++; it.hata++;
          if (/-4166/.test(m) || it.hata >= KARA_KUTU.hataSiniri) { karaKutu.pending = karaKutu.pending.filter(x => x !== it); karaKutu.sayac.veriYok++; }
          karaKutuYaz(); return true;
        }
        sayfa++; w.sayfa++;
        const arr = Array.isArray(j) ? j : [];
        for (const a of arr) { const T = typeof a?.T === 'number' ? a.T : null, p = Number(a?.p), q = Number(a?.q);
          if (T !== null && T >= w.from && T <= w.to && p > 0 && q > 0) w.rows.push([T, p, q, a.m ? 1 : 0]); }
        const last = arr.length ? arr[arr.length - 1] : null;
        if (arr.length < 1000 || !last || typeof last.T !== 'number' || last.T > w.to || typeof last.a !== 'number') { w.bitti = true; w.tam = true; }
        else { w.fromId = last.a + 1; if (w.sayfa >= KARA_KUTU.sayfaPencere) { w.bitti = true; w.tam = false; } }
      }
      if (!w.bitti) break;
    }
    if (it.pencereler.every(w => w.bitti)) { try { karaKutuBitir(it, now); } catch { karaKutu.sayac.hata++; } karaKutu.pending = karaKutu.pending.filter(x => x !== it); }
    karaKutuYaz(); return true;
  }
  function karaKutuStatus() {
    return { surum: KARA_KUTU.surum, bekleyen: karaKutu.pending.length, ...karaKutu.sayac, mB: Math.round(karaKutu.sayac.bayt / 104857.6) / 10,
      dinleniyor: karaKutu.dinlenUntil > clock(), son: karaKutu.son.slice(-5), klasor: karaKutuDir ? 'data/spartacus/kara-kutu' : null,
      not: 'Yalnız kayıt: emir yolunu değiştirmez. Binance saniyelik bandı 2 günde siler; simülasyon bu kayıtla saniyesi saniyesine yapılır.' };
  }
  // R2544.272 erken iptal karnesi: kesilen işlemin sonrası Binance 1 dk mumlarıyla (imzasız, herkese açık) dakikada en çok bir kez, kesim başına 5 dk'da bir okunur.
  async function erkenKarneTick(now = clock()) {
    if (!erkenKarne.pending.length || now - erkenKarne.lastTickAt < ERKEN_IPTAL.karneTickMs) return false;
    erkenKarne.lastTickAt = now; let changed = false;
    for (const it of [...erkenKarne.pending]) {
      const age = now - it.exitAt;
      if (age < ERKEN_IPTAL.karneMs && now - (it.lastCheckAt || it.exitAt) < ERKEN_IPTAL.karneCheckMs) continue;
      it.lastCheckAt = now; changed = true;
      let k = null;
      try { k = await call('GET', '/fapi/v1/klines', { symbol: it.sym, interval: '1m', startTime: String(Math.floor(it.exitAt / 60000) * 60000), limit: '250' }, false); } catch {}
      const res = Array.isArray(k) ? erkenIptalSonuc(it, k, now) : (age > ERKEN_IPTAL.karneMs + 3600e3 ? { sonuc: 'VERI_YOK', farkUsd: null } : null);
      if (!res) continue;
      erkenKarne.pending = erkenKarne.pending.filter(x => x.id !== it.id);
      const { lastCheckAt, ...rest } = it; erkenKarne.done.push({ ...rest, ...res, cozuldu: now });
      while (erkenKarne.done.length > ERKEN_IPTAL.karneKeep) erkenKarne.done.shift();
    }
    if (changed) saveErkenKarne();
    return changed;
  }
  // R2544.308: çıkış gölgesi Binance 1 dk mumlarıyla (imzasız, herkese açık) erken iptal karnesiyle aynı yöntemle çözülür.
  // fark = gerçek çıkış − alternatif (merdivende eski kuralın stopu / yeni zirve; bölünmüş ÇIK'ta tutulsaydı stop / hedef). Artı: yeni kural kazandırdı.
  async function cikisGolgeTick(now = clock()) {
    if (!cikisGolge.pending.length || now - cikisGolge.lastTickAt < KAR_MERDIVENI.karneTickMs) return false;
    cikisGolge.lastTickAt = now; let changed = false;
    for (const it of [...cikisGolge.pending]) {
      const age = now - it.exitAt;
      if (age < KAR_MERDIVENI.karneMs && now - (it.lastCheckAt || it.exitAt) < KAR_MERDIVENI.karneCheckMs) continue;
      it.lastCheckAt = now; changed = true;
      let k = null;
      try { k = await call('GET', '/fapi/v1/klines', { symbol: it.sym, interval: '1m', startTime: String(Math.floor(it.exitAt / 60000) * 60000), limit: '250' }, false); } catch {}
      const res = Array.isArray(k) ? erkenIptalSonuc(it, k, now, KAR_MERDIVENI.karneMs) : (age > KAR_MERDIVENI.karneMs + 3600e3 ? { sonuc: 'VERI_YOK', farkUsd: null } : null);
      if (!res) continue;
      cikisGolge.pending = cikisGolge.pending.filter(x => x.id !== it.id);
      const { lastCheckAt, ...rest } = it; cikisGolge.done.push({ ...rest, ...res, cozuldu: now });
      while (cikisGolge.done.length > KAR_MERDIVENI.karneKeep) cikisGolge.done.shift();
    }
    if (changed) { merdivenGeriAlmaDenetimi(now); tersTrendGeriAlmaDenetimi(now); erkenKismiGeriAlmaDenetimi(now); saveCikisGolge(); }
    return changed;
  }
  function erkenKismiGeriAlmaDenetimi(now = clock()) {
    if (cikisGolge.erkenKismiKapali) return false;
    const d = cikisGolge.done.filter(x => x.tur === 'ERKEN_KISMI' && ['STOP', 'HEDEF', 'ACIK'].includes(x.sonuc));
    if (d.length < R328_VPIN.geriAlmaN) return false;
    const net = d.slice(-R328_VPIN.geriAlmaN).reduce((a, x) => a + (finite(x.farkUsd) || 0), 0);
    if (net >= 0) return false;
    cikisGolge.erkenKismiKapali = { at: now, n: R328_VPIN.geriAlmaN, netUsd: Math.round(net * 100) / 100, neden: 'SON_20_KISMI_NET_EKSI' };
    telemetry.erkenKismiKapandi = (telemetry.erkenKismiKapandi || 0) + 1;
    journal('SPARTACUS_ERKEN_KISMI_KAPANDI', null, cikisGolge.erkenKismiKapali);
    log('SPARTACUS ERKEN KISMİ KÂR kendiliğinden kapandı: son ' + R328_VPIN.geriAlmaN + ' çıkışta net ' + cikisGolge.erkenKismiKapali.netUsd + ' $');
    return true;
  }
  function tersTrendGeriAlmaDenetimi(now = clock()) {
    if (cikisGolge.tersTrendKapali) return false;
    const d = cikisGolge.done.filter(x => x.tur === 'TERS_TREND' && (x.sonuc === 'STOP' || x.sonuc === 'HEDEF'));
    if (d.length < TERS_TREND.geriAlmaN) return false;
    const son = d.slice(-TERS_TREND.geriAlmaN), hedef = son.filter(x => x.sonuc === 'HEDEF').length;
    const isabetPct = Math.round(hedef / son.length * 1000) / 10;
    if (isabetPct < TERS_TREND.isabetEsikPct) return false;
    cikisGolge.tersTrendKapali = { at: now, n: son.length, hedef, isabetPct, neden: 'SON_30_KESIMDE_1R_ISABETI_YUKSEK' };
    telemetry.tersTrendKapandi = (telemetry.tersTrendKapandi || 0) + 1;
    journal('SPARTACUS_TERS_TREND_KAPANDI', null, cikisGolge.tersTrendKapali);
    log('SPARTACUS TERS TREND KAPISI kendiliğinden kapandı: son ' + son.length + ' kesimde 1R isabeti %' + isabetPct);
    return true;
  }
  function merdivenGeriAlmaDenetimi(now = clock()) {
    if (cikisGolge.merdivenKapali) return false;
    const d = cikisGolge.done.filter(x => x.tur === 'MERDIVEN' && ['STOP', 'HEDEF', 'ACIK'].includes(x.sonuc));
    if (d.length < KAR_MERDIVENI.geriAlmaN) return false;
    const net = d.slice(-KAR_MERDIVENI.geriAlmaN).reduce((a, x) => a + (finite(x.farkUsd) || 0), 0);
    if (net >= 0) return false;
    cikisGolge.merdivenKapali = { at: now, n: KAR_MERDIVENI.geriAlmaN, netUsd: Math.round(net * 100) / 100, neden: 'SON_30_CIKISTA_NET_EKSI' };
    telemetry.karMerdiveniKapandi = (telemetry.karMerdiveniKapandi || 0) + 1;
    journal('SPARTACUS_KAR_MERDIVENI_KAPANDI', null, cikisGolge.merdivenKapali);
    log('SPARTACUS KÂR MERDİVENİ kendiliğinden kapandı: son ' + KAR_MERDIVENI.geriAlmaN + ' çıkışta net ' + cikisGolge.merdivenKapali.netUsd + ' $');
    return true;
  }
  function cikisGolgeEkle(it) {
    if (!it?.id || cikisGolge.pending.some(x => x.id === it.id && x.tur === it.tur)) return false;
    cikisGolge.pending.push(it);
    while (cikisGolge.pending.length > 100) cikisGolge.pending.shift();
    saveCikisGolge();
    return true;
  }
  function cikisGolgeStatus() {
    const ozet = tur => {
      const all = cikisGolge.done.filter(x => x.tur === tur);
      const d = all.filter(x => ['STOP', 'HEDEF', 'ACIK'].includes(x.sonuc));
      const sum = d.reduce((a, x) => a + (finite(x.farkUsd) || 0), 0);
      return { cikis: all.length + cikisGolge.pending.filter(x => x.tur === tur).length, bekleyen: cikisGolge.pending.filter(x => x.tur === tur).length, cozulen: d.length,
        alternatifStop: d.filter(x => x.sonuc === 'STOP').length, alternatifHedef: d.filter(x => x.sonuc === 'HEDEF').length, acikKaldi: d.filter(x => x.sonuc === 'ACIK').length,
        netEtkiUsd: Math.round(sum * 100) / 100,
        son: all.slice(-5).reverse().map(x => ({ sym: x.sym, side: x.side, at: x.exitAt, sonuc: x.sonuc, dk: x.dk ?? null, farkUsd: x.farkUsd ?? null })) };
    };
    return {
      merdiven: { kural: `zirve ≥ ${KAR_MERDIVENI.esikR}R ise stop zirve kârının %${Math.round(KAR_MERDIVENI.k * 100)}'i`, acik: merdivenAcik(), kapanis: cikisGolge.merdivenKapali, geriAlmaN: KAR_MERDIVENI.geriAlmaN, ...ozet('MERDIVEN'),
        not: 'Fark = merdiven çıkışı − eski kural (eski stop ya da zirve+0,5R; 4 saat). Artı ise merdiven kazandırdı. Belirsiz mumda alternatif lehine sayılır.' },
      tersTrend: (() => { const all = cikisGolge.done.filter(x => x.tur === 'TERS_TREND'), r = all.filter(x => x.sonuc === 'STOP' || x.sonuc === 'HEDEF'), son = r.slice(-TERS_TREND.geriAlmaN);
        const uz = all.map(x => x.tepeUzaklikPct).filter(isNum);
        return { kural: '5m ve 15m işlemin tersine, 1h lehte değilse giriş yok', acik: !cikisGolge.tersTrendKapali, kapanis: cikisGolge.tersTrendKapali,
          kesilen: all.length + cikisGolge.pending.filter(x => x.tur === 'TERS_TREND').length, bekleyen: cikisGolge.pending.filter(x => x.tur === 'TERS_TREND').length, cozulen: r.length,
          son30Isabet: son.length ? Math.round(son.filter(x => x.sonuc === 'HEDEF').length / son.length * 1000) / 10 : null, geriAlma: `son ${TERS_TREND.geriAlmaN} kesimde 1R isabeti ≥ %${TERS_TREND.isabetEsikPct} ise kapı kapanır`,
          ortTepeUzaklikPct: uz.length ? Math.round(uz.reduce((a, v) => a + v, 0) / uz.length * 100) / 100 : null,
          son: all.slice(-5).reverse().map(x => ({ sym: x.sym, side: x.side, at: x.exitAt, sonuc: x.sonuc, dk: x.dk ?? null, tepeUzaklikPct: x.tepeUzaklikPct ?? null })),
          not: 'İsabet = kesilen işlemin planı 1R hedefe stoptan önce ulaştı mı (1 dk mum, 4 saat). Tepe uzaklığı = son 20 kapanmış 5 dk mumun tepesinden (SHORT) / dibinden (LONG) yüzde uzaklık.' }; })(),
      cikisCogunluk: { kural: `HOLD_* seçildi, ÇIK toplamı > TUT toplamı ve lot ≤ ${CIK_COGUNLUK.maxR}R ise çık`, ...ozet('CIK_COGUNLUK'),
        not: 'Fark = gerçek çıkış − tutulsaydı (borsadaki stop ya da plan hedefi; 4 saat). Artı ise çıkmak kazandırdı.' },
      ilk20: { kural: 'girişten sonraki ilk 20 sn işlem fiyatı hiç lehe geçmediyse kapat', ...ozet('ILK20'), // R2544.321
        not: 'Fark = İLK 20 çıkışı − plana bırakılsaydı (ilk stop / plan hedefi; 1 dk mum, 4 saat; açık kalırsa son fiyat). Artı ise kural kazandırdı. Plan, canlı yönetimin (başabaş, erken iptal, JEV) yerine geçmez.' },
      erkenBasabas: { kural: `zirve 1R'ye varmadan stop başabaşa çekildi (Top-3 ${TOP3_TRAIL.beAtR}R / akış durgun ${0.58}R) ve o stopla kapandı`, ...ozet('ERKEN_BASABAS'), // R2544.319
        not: 'Fark = gerçek çıkış − stop ilk yerinde kalsaydı (ilk stop ya da plan hedefi; 4 saat; açık kalırsa son fiyat). Artı ise erken başabaş kazandırdı. Belirsiz mumda alternatif lehine sayılır. Yalnız ölçüm: kural kendiliğinden değişmez.' },
      zirveBekcisi: { kural: 'askerler "zirve döndü" deyince kalan kâr alınır', ...ozet('ZIRVE_BEKCISI'), not: 'Fark = bekçi çıkışı − (o anki stop ya da zirve + 0,5R; 1 dk mum, 4 saat). Artı ise bekçi kazandırdı.' }, // R2544.358
      zararBekcisi: { kural: 'zararda askerlerin çoğu karşı: yalnız ölçüm, kapatmaz', ...ozet('ZARAR_BEKCISI'), not: 'Fark = bekçi çıkışı − plana bırakılsaydı (ilk stop / plan hedefi; 4 saat).' },
      yarimHamle: { kural: 'bir kez +0,20R görüp −0,50R\'ye dönen işlem kapanır', ...ozet('YARIM_HAMLE'), not: 'Fark = çıkış − plana bırakılsaydı (ilk stop / plan hedefi; 4 saat).' },
      erkenKismi: { kural: `zirve ≥ ${R327.erkenKismiAtR}R ve anlık ≥ ${R327.erkenKismiCurR}R iken lotun %${Math.round(R327.erkenKismiFrac * 100)}'i kârla alınır`, acik: erkenKismiAcik(), kapanis: cikisGolge.erkenKismiKapali, geriAlmaN: R328_VPIN.geriAlmaN, ...ozet('ERKEN_KISMI'), // R2544.328
        // R2544.358 YARI SATIŞ karnesi: satış anında bekçiler ne diyordu? "sürüyor" derken fark eksiyse beklemek daha iyiydi. Yalnız ölçüm.
        bekci: Object.fromEntries(['SURUYOR', 'KARARSIZ', 'DONUYOR'].map(k => { const v = cikisGolge.done.filter(x => x.tur === 'ERKEN_KISMI' && x.bekci === k).map(x => finite(x.farkUsd)).filter(isNum).sort((a, b) => a - b);
          return [k, { n: v.length, farkUsd: r2(v.reduce((a, b) => a + b, 0)), ortancaUsd: v.length ? r2(v[v.length >> 1]) : null }]; })),
        not: `Fark = erken kısmi dolum − yarı pozisyon kalanla birlikte kapanışa taşınmış olsaydı (canlı kapanış fiyatı; son ${R328_VPIN.geriAlmaN} çıkışta net eksi ise kendiliğinden kapanır).` }
    };
  }
  function erkenIptalStatus() {
    const d = erkenKarne.done.filter(x => x.sonuc === 'STOP' || x.sonuc === 'HEDEF' || x.sonuc === 'ACIK');
    const sum = d.reduce((a, x) => a + (finite(x.farkUsd) || 0), 0);
    return { kural: `+${ERKEN_IPTAL.favR}R görmeden −${ERKEN_IPTAL.cutR}R olursa kapat`, cutR: ERKEN_IPTAL.cutR, favR: ERKEN_IPTAL.favR,
      kesilen: erkenKarne.done.length + erkenKarne.pending.length, bekleyen: erkenKarne.pending.length, cozulen: d.length,
      stopOlacakti: d.filter(x => x.sonuc === 'STOP').length, hedefeGidecekti: d.filter(x => x.sonuc === 'HEDEF').length, acikKaldi: d.filter(x => x.sonuc === 'ACIK').length,
      netEtkiUsd: Math.round(sum * 100) / 100,
      son: erkenKarne.done.slice(-5).reverse().map(x => ({ sym: x.sym, side: x.side, at: x.exitAt, gercekUsd: x.grossUsd, sonuc: x.sonuc, dk: x.dk ?? null, farkUsd: x.farkUsd })),
      not: 'Fark = gerçek kesim sonucu − kesilmeseydi plan sonucu (ilk stop ya da hedef, 4 saate kadar). Artı ise erken iptal kazandırdı. Komisyon iki durumda da aynı sayıldı.' };
  }

  function writeOrders(file, collection) {
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify([...collection.values()]), { flush: true });
      fs.renameSync(file + '.tmp', file);
      return true;
    } catch { return false; }
  }

  function validPendingOrder(p) {
    return p && /^sp[a-f0-9]{12}$/.test(p.id) && ['TEST', 'LIVE'].includes(p.mode)
      && ['LIMIT', 'MARKET'].includes(p.fillType) && p.clientOrderId === (p.fillType === 'LIMIT' ? 'SPL' : 'SPM') + p.id
      && /^[A-Z0-9]{1,28}USDT$/.test(p.cand?.sym) && p.cand?.setup === 'JEV_COMMANDER_15M'
      && ['LONG', 'SHORT'].includes(p.cand.side) && typeof p.hm === 'boolean' && p.liqOk?.ok === true
      && [p.qty, p.refPx, p.t0, p.dispatchAt, p.lev, p.marginQuote, p.f?.tickSize, p.f?.lotStep, p.cand.stopPct, p.cand.targetPct]
        .every(v => Number.isFinite(v) && v > 0)
      && (!p.stop || (p.stop.triggerPrice > 0 && p.stop.quantity > 0 && ['SENT', 'REJECTED'].includes(p.stop.state)
        && p.stop.at > 0 && [1, 2].includes(p.stop.attempts)))
      && (!p.exit || (p.exit.at > 0 && [1, 2].includes(p.exit.attempts)))
      && (!p.maker || (p.maker.clientOrderId === 'SPK' + p.id && ['SENT', 'DONE'].includes(p.maker.state) && p.maker.at > 0 && p.maker.price > 0
        && (p.maker.state === 'SENT' || (Number.isFinite(p.maker.executedQty) && p.maker.executedQty >= 0))));
  }

  function persistPending(row) {
    if (!pendingFile || pendingUnreadable || !validPendingOrder(row)) return false;
    const previous = commanderPending.get(row.id);
    commanderPending.set(row.id, row);
    if (writeOrders(pendingFile, commanderPending)) return true;
    if (previous) commanderPending.set(row.id, previous);
    else commanderPending.delete(row.id);
    return false;
  }

  function releasePending(row) {
    commanderPending.delete(row.id);
    if (writeOrders(pendingFile, commanderPending)) return true;
    commanderPending.set(row.id, row);
    return false;
  }

  async function checkedOrderQuery(path, params, credentials) {
    try { return { row: await observeOperation('GET '+path,params?.symbol||null,()=>exchangeResponse('GET', path, { params, credentials, signed: true })) }; }
    catch (error) { return { row: null, absent: [-2011, -2013].includes(Number(error?.body?.code)) }; }
  }
  const signedOrderQuery = async (path, params, creds) => (await checkedOrderQuery(path, params, creds)).row;
  // Allow the request timeout and signed recvWindow to elapse before acting on a negative lookup.
  const orderWindowElapsed = at => clock() - at >= 45000;

  async function commanderPosition(p, creds) {
    const rows = await signedOrderQuery('/fapi/v3/positionRisk', { symbol: p.cand.sym }, creds);
    if (!Array.isArray(rows)) return null;
    const row = rows.find(r => r.symbol === p.cand.sym && r.positionSide === (p.hm ? p.cand.side : 'BOTH'));
    if (!row) return rows.length === 0 ? 0 : null;
    if (row.positionAmt == null || row.positionAmt === '' || !Number.isFinite(Number(row.positionAmt))) return null;
    return (p.cand.side === 'LONG' ? 1 : -1) * Number(row.positionAmt);
  }

  async function findCommanderStop(p, args) {
    const { row, absent } = await checkedOrderQuery('/fapi/v1/algoOrder', { clientAlgoId: args.clientAlgoId }, args.credentials);
    if (absent) return { absent: true };
    if (row?.clientAlgoId !== args.clientAlgoId || row.symbol !== args.symbol) return { pending: true };
    if (['CANCELED', 'EXPIRED', 'REJECTED', 'FINISHED'].includes(row.algoStatus)) return { inactive: true };
    if (row.algoStatus !== 'NEW') return { pending: true };
    if (row.algoId == null || row.orderType !== 'STOP_MARKET' || row.side !== (args.side === 'LONG' ? 'SELL' : 'BUY')
        || row.positionSide !== (p.hm ? args.side : 'BOTH') || (!p.hm && ![true, 'true'].includes(row.reduceOnly))
        || Number(row.quantity) !== args.quantity || Number(row.triggerPrice) !== args.triggerPrice) return { pending: true };
    return { ok: true, algoId: row.algoId };
  }

  async function settleCommanderStop(p, args) {
    if (p.stop && (p.stop.quantity !== args.quantity || p.stop.triggerPrice !== args.triggerPrice)) return { pending: true };
    if (p.stop?.state === 'REJECTED') return { rejected: true };
    if (p.stop?.state === 'SENT') {
      const found = await findCommanderStop(p, args);
      if (found.ok) return found;
      if (!found.inactive && !(found.absent && orderWindowElapsed(p.stop.at))) return { pending: true };
      const position = await commanderPosition(p, args.credentials);
      if (position === 0) return { flat: true };
      if (found.inactive || p.stop.attempts === 2) {
        return persistPending({ ...p, stop: { ...p.stop, state: 'REJECTED' } }) ? { rejected: true } : { pending: true };
      }
      if (position !== args.quantity) return { pending: true };
    }
    const next = { ...p, stop: { quantity: args.quantity, triggerPrice: args.triggerPrice, state: 'SENT',
      at: clock(), attempts: (p.stop?.attempts ?? 0) + 1 } };
    if (!persistPending(next)) return { pending: true };
    const result = await Promise.resolve().then(() => transport.placeRunnerStop(args)).catch(() => null);
    if (result?.ok && result.algoId != null) return result;
    const code = Number(result?.exchangeError?.code);
    const definiteRejection = [-1013, -1100, -1102, -1111, -1116, -1121, -2021, -4164].includes(code);
    if (definiteRejection && persistPending({ ...next, stop: { ...next.stop, state: 'REJECTED' } })) {
      return { rejected: true };
    }
    const found = await findCommanderStop(next, args);
    return found.ok ? found : { pending: true };
  }

  async function flattenCommanderWithoutStop(p, creds) {
    const position = await commanderPosition(p, creds);
    if (position === 0) return { flat: true };
    if (!(position > 0 && position <= p.stop.quantity) || typeof transport.reducePositionMarket !== 'function') return { pending: true };
    const clientOrderId = 'JX' + crypto.createHash('sha256').update(p.clientOrderId).digest('hex').slice(0, 30);
    if (p.exit) {
      if (p.exit.attempts === 2 || !orderWindowElapsed(p.exit.at)) return { pending: true };
      const lookup = await checkedOrderQuery('/fapi/v1/order', { symbol: p.cand.sym, origClientOrderId: clientOrderId }, creds);
      if (!lookup.absent) return { pending: true };
    }
    if (!persistPending({ ...p, exit: { at: clock(), attempts: (p.exit?.attempts ?? 0) + 1 } })) return { pending: true };
    await transport.reducePositionMarket({
      symbol: p.cand.sym, side: p.cand.side, maxQuantity: position, clientOrderId,
      credentials: creds, reason: 'SPARTACUS_STOP_KONAMADI'
    }).catch(() => null);
    return await commanderPosition(p, creds) === 0 ? { flat: true } : { pending: true };
  }

  async function settleCommanderOrder(p, ack, creds, recovering) {
    if (p.maker?.state === 'SENT') return makerKurtar(p, creds); // R2544.311
    const mkQty = finite(p.maker?.executedQty) || 0;
    const existing = lots.get(p.id);
    if (existing?.stopAlgoId != null && saveOpen()) {
      releasePending(p);
      return { ok: true, id: p.id };
    }
    // R2544.311: taker yok ya da hiç dolmadı → lot yalnız maker dolumundan; stop/stopsuz-kapat aşamaları recordEntryFill içinde sürer (takılı kalmaz).
    if (p.makerOnly) return makerTekKayit(p, creds, recovering);
    const terminal = row => row?.symbol === p.cand.sym && row.clientOrderId === p.clientOrderId
      && ['FILLED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'CANCELED', 'REJECTED'].includes(row.status)
      && row.executedQty != null && row.executedQty !== '' && Number(row.executedQty) >= 0 && Number(row.executedQty) <= p.qty
      && (row.status !== 'FILLED' || Number(row.executedQty) > 0);
    const lookup = !recovering && terminal(ack) ? { row: ack }
      : await checkedOrderQuery('/fapi/v1/order', { symbol: p.cand.sym, origClientOrderId: p.clientOrderId }, creds);
    const entry = lookup.row;
    if (lookup.absent && !p.stop && orderWindowElapsed(p.dispatchAt)) {
      const pos = await commanderPosition(p, creds);
      if (pos === 0) {
        releasePending(p);
        return block('SPARTACUS_COMMANDER_ORDER_CONFIRMED_ABSENT', p.cand.sym, { clientOrderId: p.clientOrderId });
      }
      // R2544.311: taker hiç gitmedi ama maker dolmuştu → stoplu lot (yetim pozisyon yok)
      if (mkQty > 0 && pos !== null && Math.abs(pos - mkQty) <= p.f.lotStep / 2) return makerTekKayit(p, creds);
    }
    if (!terminal(entry)) return block('SPARTACUS_COMMANDER_ENTRY_PENDING', p.cand.sym, { clientOrderId: p.clientOrderId });
    if (Number(entry.executedQty) === 0) {
      if (mkQty > 0) return makerTekKayit(p, creds, recovering || entry !== ack); // R2544.311: taker dolmadı, maker doldu → stoplu lot (kurtarmada pozisyon doğrulanır)
      releasePending(p);
      return block(p.fillType === 'LIMIT' ? 'SPARTACUS_LIMIT_UNFILLED' : 'SPARTACUS_ENTRY_REJECTED', p.cand.sym);
    }
    if (recovering || entry !== ack) {
      const position = await commanderPosition(p, creds);
      if (position === 0 && p.stop) {
        journal('SPARTACUS_COMMANDER_RECOVERY_FLAT', p.cand.sym, { id: p.id, mode: p.mode, clientOrderId: p.clientOrderId });
        releasePending(p);
        return { ok: true, closed: true, id: p.id };
      }
      if ((mkQty > 0 ? !(position !== null && Math.abs(position - Number(entry.executedQty) - mkQty) <= p.f.lotStep / 2) : position !== Number(entry.executedQty)) && !p.stop) {
        return block('SPARTACUS_COMMANDER_POSITION_UNCONFIRMED', p.cand.sym, { clientOrderId: p.clientOrderId });
      }
    }
    const result = await recordEntryFill({ ...p, entry, creds, pending: p });
    if (result.saved || result.closed) releasePending(commanderPending.get(p.id) ?? p);
    return result;
  }

  // ---------- R2544.311 ALG-1 MAKER GİRİŞ ----------
  const makerFile = dataDir ? path.join(dataDir, 'spartacus', 'maker-giris-karne.json') : null;
  // Karne TEST ve CANLI için ayrı tutulur; dosya doğrulanarak okunur, bozuk alan sıfırlanır (lot kurulmasını asla bozmaz).
  const makerBos = () => ({ deneme: 0, tam: 0, kismi: 0, bos: 0, red: 0, belirsiz: 0, atlandi: 0, kurtarilan: 0, girisN: 0, makerNotional: 0, toplamNotional: 0, tasarrufUsd: 0, fiyatFarkUsd: 0, slipToplamBps: 0, son: [] });
  const makerTemiz = o => { const b = makerBos(); if (o && typeof o === 'object') for (const k of Object.keys(b)) { if (k === 'son') b.son = Array.isArray(o.son) ? o.son.filter(x => x && typeof x === 'object').slice(-50) : []; else if (typeof o[k] === 'number' && Number.isFinite(o[k])) b[k] = o[k]; } return b; };
  const makerKarne = { surum: MAKER_GIRIS.surum, TEST: makerBos(), LIVE: makerBos() };
  try { if (makerFile && fs.existsSync(makerFile)) { const j = JSON.parse(fs.readFileSync(makerFile, 'utf8')); makerKarne.TEST = makerTemiz(j?.TEST); makerKarne.LIVE = makerTemiz(j?.LIVE); } } catch {}
  const makerMod = m => makerKarne[m === 'LIVE' ? 'LIVE' : 'TEST'];
  const makerKaydet = () => { if (!makerFile) return; try { fs.mkdirSync(path.dirname(makerFile), { recursive: true }); fs.writeFileSync(makerFile + '.tmp', JSON.stringify(makerKarne)); fs.renameSync(makerFile + '.tmp', makerFile); } catch {} };
  const makerSay = (k, m) => { try { const K = makerMod(m); K[k] = (K[k] || 0) + 1; makerKaydet(); } catch {} };
  const MAKER_SON = ['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED'];
  const makerSonMu = r => !!r && MAKER_SON.includes(r.status) && r.executedQty != null && r.executedQty !== '' && Number.isFinite(Number(r.executedQty)) && Number(r.executedQty) >= 0;
  // R2544.312: emrin borsada OLUŞMADIĞI kesin hatalar. Binance: 4XX = isteği gönderen tarafın hatası (emir yok); 408, 5XX, zaman aşımı ve
  // -1000/-1001/-1006/-1007 belirsizdir (emir oluşmuş olabilir). Maker ve taker aynı ölçütü kullanır.
  function kesinRed(e) {
    const code = Number(e?.body?.code), http = Number(e?.status);
    if (e?.requestSent === false || code === -5022) return true;
    if ([-1013, -1100, -1102, -1111, -1116, -1121, -2019, -2027, -4061, -4164].includes(code)) return true;
    return http >= 400 && http < 500 && http !== 408 && Number.isFinite(code) && code < 0 && ![-1000, -1001, -1006, -1007].includes(code);
  }
  let makerRttMs = 300; // R2544.312: imzalı emir isteğinin ölçülen gidiş-dönüş süresi (üstel ortalama); mum sonu payı buna göre büyür
  const makerRttGuncelle = ms => { if (Number.isFinite(ms) && ms >= 0 && ms < 10000) makerRttMs = Math.round(0.7 * makerRttMs + 0.3 * ms); };
  // İptal her zaman gider: giriş izni/tazelik denetimi (validateSizing) iptali engellemez.
  const makerIptal = async (p, creds) => { try { await transport._fetchJson('DELETE', '/fapi/v1/order', { params: { symbol: p.cand.sym, origClientOrderId: p.maker.clientOrderId }, credentials: creds, signed: true }); } catch {} };
  const makerSorgu = (p, creds) => checkedOrderQuery('/fapi/v1/order', { symbol: p.cand.sym, origClientOrderId: p.maker.clientOrderId }, creds);
  const makerOrt = row => {const n=Number(row?.executedQty),v=Number(row?.cumQuote),a=Number(row?.avgPrice);return n>0&&v>0?v/n:a>0?a:null;};
  function makerStatus() {
    const mod = modeNow(), k = makerMod(mod), n = k.girisN || 0;
    return { surum: MAKER_GIRIS.surum, mod, acik: cfg?.makerGiris !== false, bekleMs: MAKER_GIRIS.bekleMs, deneme: k.deneme, tam: k.tam, kismi: k.kismi, bos: k.bos, red: k.red,
      belirsiz: k.belirsiz, atlandi: k.atlandi, kurtarilan: k.kurtarilan, girisN: n,
      makerPayPct: k.toplamNotional > 0 ? r2(100 * k.makerNotional / k.toplamNotional) : null, ortKaymaBps: n ? r2(k.slipToplamBps / n) : null,
      tasarrufUsd: r2(k.tasarrufUsd), fiyatFarkUsd: r2(k.fiyatFarkUsd), netUsd: r2(k.tasarrufUsd + k.fiyatFarkUsd), son: k.son.slice(-8).reverse(),
      not: 'Kayma ve fiyat farkı = giriş fiyatının sinyal anındaki taker fiyatına (LONG ask / SHORT bid) göre farkı (gecikmeli taker kalanı dahil); eksi kayma = daha iyi fiyat. Tasarruf = maker dolumunda komisyon farkı (%0,03). Net = tasarruf + fiyat farkı. İşlemin giriş→çıkış gerçek sonucu defterde byMaker.' };
  }
  // Son durumu netleştirir: bekle/yokla (kısmi dolumda beklemez), sonra iptal + sorgu. Netleşmezse null.
  async function makerNetlestir(p, ack, creds, dispatchBlock = () => null) {
    let row = ack && ack.clientOrderId === p.maker.clientOrderId ? ack : null;
    const sure = finite(p.maker.sure) > 0 ? Math.min(MAKER_GIRIS.bekleMs, p.maker.sure) : MAKER_GIRIS.bekleMs; // R2544.312
    const bitis = Math.min(p.maker.at + sure, finite(p.maker.yoklamaSonu) > 0 ? p.maker.yoklamaSonu : Infinity);
    const tur = Math.max(1, Math.ceil(MAKER_GIRIS.bekleMs / MAKER_GIRIS.yoklamaMs));
    for (let i = 0; i < tur && !makerSonMu(row) && !(row?.status === 'PARTIALLY_FILLED' && Number(row.executedQty) > 0); i++) {
      if (clock() >= bitis || dispatchBlock()) break; // CANLI/arm kapandı, mum yenilendi → hemen iptal
      await bekle(MAKER_GIRIS.yoklamaMs);
      const q = await makerSorgu(p, creds); if (q.row) row = q.row;
    }
    if (makerSonMu(row)) return row;
    const iptalBas = clock();
    for (let i = 0; i < 3; i++) {
      if (i > 0 && clock() - iptalBas > MAKER_GIRIS.iptalSinirMs) break; // R2544.312: yavaş borsada döngü uzamaz; netleşmezse kurtarma sürer (taker gitmez)
      await makerIptal(p, creds);
      const q = await makerSorgu(p, creds);
      if (makerSonMu(q.row)) return q.row;
      if (i < 2) await bekle(200);
    }
    return null;
  }
  // Yalnız maker dolumuyla stoplu lot (kalan toz, taker dolmadı/gitmedi ya da kurtarma).
  async function makerTekKayit(p, creds, dogrula = false) {
    const ex = finite(p.maker?.executedQty);
    if (!(ex > 0)) { releasePending(p); return block('SPARTACUS_LIMIT_UNFILLED', p.cand.sym); }
    if (!p.makerOnly) { p.makerOnly = true; persistPending(p); }
    // Kurtarmada, stop henüz gönderilmemişken kullanıcı pozisyonu elle kapattıysa hayalet lot açılmaz. Stop kaydı VARSA lot kurulur:
    // pozisyon kapalıysa sonraki tur dış kapanış olarak kapatır, borsadaki stopu iptal eder ve işlemi deftere yazar (R2544.312 tur-3: yetim stop kalmaz).
    if (dogrula && !p.stop && !p.exit) {
      const pos = await commanderPosition(p, creds);
      if (pos === 0) { journal('SPARTACUS_COMMANDER_RECOVERY_FLAT', p.cand.sym, { id: p.id, mode: p.mode, clientOrderId: p.maker.clientOrderId }); releasePending(p); return { ok: true, closed: true, id: p.id }; }
      if (pos === null || Math.abs(pos - ex) > p.f.lotStep / 2) return block('SPARTACUS_COMMANDER_POSITION_UNCONFIRMED', p.cand.sym, { clientOrderId: p.maker.clientOrderId });
    }
    const px = finite(p.maker.avgPrice) > 0 ? finite(p.maker.avgPrice) : 0;
    const entry = { executedQty: String(ex), avgPrice: String(px), cumQuote: String(ex * px), orderId: p.maker.orderId ?? null, updateTime:p.maker.exchangeUpdate347??null };
    const result = await recordEntryFill({ ...p, entry, creds, pending: p });
    if (result.saved || result.closed) releasePending(commanderPending.get(p.id) ?? p);
    return result;
  }
  // Kurtarma: maker emri gönderilmiş, sonucu bilinmiyor (süreç kesildi ya da netleşmedi).
  async function makerKurtar(p, creds) {
    const q = await makerSorgu(p, creds);
    let row = q.row;
    if (!row) {
      if (q.absent && orderWindowElapsed(p.maker.at) && await commanderPosition(p, creds) === 0) { releasePending(p); return block('SPARTACUS_MAKER_ABSENT', p.cand.sym, { clientOrderId: p.maker.clientOrderId }); }
      if (!q.absent) await makerIptal(p, creds); // okuma yoksa da kör iptal: emir defterde dolmayı beklemesin (yoksa -2011 zararsız)
      return block('SPARTACUS_COMMANDER_ENTRY_PENDING', p.cand.sym, { clientOrderId: p.maker.clientOrderId });
    }
    if (!makerSonMu(row)) { await makerIptal(p, creds); const q2 = await makerSorgu(p, creds); if (q2.row) row = q2.row; }
    if (!makerSonMu(row)) return block('SPARTACUS_COMMANDER_ENTRY_PENDING', p.cand.sym, { clientOrderId: p.maker.clientOrderId });
    const ex = Math.min(p.maker.qty || p.qty, finite(row.executedQty) || 0);
    p.maker = { ...p.maker, state: 'DONE', executedQty: ex, avgPrice: ex > 0 ? makerOrt(row, p.maker.price) : null, exchangeUpdate347:r347.exchangeTime(row), orderId: row.orderId == null ? null : String(row.orderId), status: row.status };
    persistPending(p);
    if (!(ex > 0)) { releasePending(p); return block('SPARTACUS_LIMIT_UNFILLED', p.cand.sym); }
    const pos = await commanderPosition(p, creds);
    if (p.super && pos !== null && pos <= 0) { journal('SPARTACUS_COMMANDER_RECOVERY_FLAT', p.cand.sym, { id: p.id, mode: p.mode, clientOrderId: p.maker.clientOrderId }); releasePending(p); return { ok: true, closed: true, id: p.id }; } // R2544.365: iki yön birden dolup birbirini kapattı
    if (p.super && pos !== null && pos < ex) { p.maker.executedQty = pos; persistPending(p); } // karşı yön bir kısmını kapatmış: elde ne kaldıysa stopu o miktara konur
    else if (pos === null || Math.abs(pos - ex) > p.f.lotStep / 2) return block('SPARTACUS_COMMANDER_POSITION_UNCONFIRMED', p.cand.sym, { clientOrderId: p.maker.clientOrderId });
    makerSay('kurtarilan', p.mode);
    return makerTekKayit(p, creds);
  }
  // Maker aşaması. Dönüş: { sonuc } (bitti: lot ya da blok) | { book } (kalan taker'a; taze defter) | {} (atlandı).
  async function makerGirisi(p, book, dispatchBlock, creds, sonAn = null) {
    const { cand, f } = p, L = cand.side === 'LONG', tick = f.tickSize, bid = finite(book?.bid), ask = finite(book?.ask);
    if (!(bid > 0 && ask > bid && tick > 0)) { makerSay('atlandi', p.mode); return {}; }
    const spreadTicks = Math.round((ask - bid) / tick);
    const P = tickPx(spreadTicks >= 2 ? (L ? bid + tick : ask - tick) : (L ? bid : ask), tick, L ? 'down' : 'up');
    if (!(P > 0) || (L ? P >= ask : P <= bid)) { makerSay('atlandi', p.mode); return {}; }
    // Kalan, borsanın en küçük emrinin altında kalırsa gönderilemez → lot küçülür. Bu pay %5'i aşabilecekse maker denenmez (marj kuralı).
    if ((finite(f.minNotional) || 0) > 0.05 * p.qty * P || (finite(f.minQty) || 0) > 0.05 * p.qty) { makerSay('atlandi', p.mode); return {}; }
    // R2544.312: bekleme sinyal mumunun kapanışını geçmez; yeterli süre yoksa maker denenmez, taker hemen gider (sinyal CLOSED_15M_STALE ile kaybolmaz).
    const sure = Number.isFinite(sonAn) ? Math.min(MAKER_GIRIS.bekleMs, sonAn - clock() - Math.max(MAKER_GIRIS.payMs, 5 * makerRttMs + 600)) : MAKER_GIRIS.bekleMs;
    if (!(sure >= MAKER_GIRIS.enAzMs)) { makerSay('atlandi', p.mode); return {}; }
    p.maker = { clientOrderId: 'SPK' + p.id, state: 'SENT', at: clock(), price: P, qty: p.qty, spreadTicks, sure };
    if (!persistPending(p)) { delete p.maker; return { sonuc: block('SPARTACUS_COMMANDER_PERSIST_FAILED', cand.sym) }; }
    const pre = dispatchBlock();
    if (pre) { releasePending(p); delete p.maker; return { sonuc: block(pre, cand.sym) }; }
    makerSay('deneme', p.mode);
    let ack = null, red = false;
    const tPost = clock();
    try {
      ack = await transport._fetchJson('POST', '/fapi/v1/order', { params: { symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: p.hm ? cand.side : 'BOTH',
        type: 'LIMIT', timeInForce: 'GTX', price: String(P), quantity: String(p.qty), newClientOrderId: p.maker.clientOrderId, newOrderRespType: 'RESULT' },
        credentials: creds, signed: true, validateSizing: () => ({ ok: !dispatchBlock() }) });
    } catch (e) {
      // -5022: emir taker olacaktı (yalnız-bekleyen reddedildi) → beklemeden taker. Gönderilmediği kesin diğer hatalar da öyle (kesinRed).
      if (kesinRed(e)) red = true;
    }
    if (ack || red) makerRttGuncelle(clock() - tPost);
    // Yoklama en geç: iptal + sorgu + taker (≈3 RTT) ve bir yoklama aralığı mum kapanmadan sığacak an (bellekte; kurtarma bunu kullanmaz).
    if (Number.isFinite(sonAn)) p.maker.yoklamaSonu = sonAn - (4 * makerRttMs + 600);
    const row = red ? { status: 'REJECTED', executedQty: '0', orderId: null } : await makerNetlestir(p, ack, creds, dispatchBlock);
    if (!row) { makerSay('belirsiz', p.mode); return { sonuc: block('SPARTACUS_MAKER_STATE_UNKNOWN', cand.sym, { clientOrderId: p.maker.clientOrderId }) }; }
    const ex = Math.min(p.qty, finite(row.executedQty) || 0);
    p.maker = { ...p.maker, state: 'DONE', executedQty: ex, avgPrice: ex > 0 ? makerOrt(row, P) : null, exchangeUpdate347:r347.exchangeTime(row), orderId: row.orderId == null ? null : String(row.orderId), status: row.status };
    makerSay(red ? 'red' : ex <= 0 ? 'bos' : ex >= p.qty - f.lotStep / 2 ? 'tam' : 'kismi', p.mode);
    const kalan = floorStep(p.qty - ex + f.lotStep * 1e-6, f.lotStep); // kayan nokta artığı bir adım yutmasın; asla hedefin üstüne çıkmaz
    if (ex > 0 && (!(kalan >= f.minQty) || kalan * P < f.minNotional)) return { sonuc: await makerTekKayit(p, creds) };
    if (ex > 0) p.qty = kalan;
    if (!persistPending(p) && ex > 0) return { sonuc: await makerTekKayit(p, creds) };
    const blk = dispatchBlock();
    if (blk && blk !== 'SPARTACUS_FRESH_BOOK_MISSING') return { book: null }; // izin kalktı / mum yenilendi → taker zaten gitmez
    if (red && !blk && clock() - p.maker.at < 1000) return { book: null }; // hızlı red: defter taze, kayma kapısı taramada uygulandı
    // R2544.312: yavaş red ya da eski defter → taze defter alınır, kayma kapısı onunla yeniden uygulanır (kovalama yok).
    // Taze defter en çok 0,8 sn beklenir; gelmezse eski defterle devam (gecikme yok kuralı).
    const tazeSinir = Math.min(800, Number.isFinite(sonAn) ? sonAn - clock() - (2 * makerRttMs + 300) : 800); // taker'a mum kapanmadan yer kalsın
    const taze = typeof fetchBook === 'function' && tazeSinir >= 100
      ? await Promise.race([Promise.resolve().then(() => fetchBook(cand.sym, { fresh: true, position: true })).catch(() => null), bekle(tazeSinir).then(() => null)]) : null;
    return { book: taze && taze.bid > 0 && taze.ask >= taze.bid ? taze : null, taze: !!(taze && taze.bid > 0 && taze.ask >= taze.bid) };
  }

  // Tarama öncesi kayma kapısının aynısı (R2544.311: maker beklemesinden sonra taze defterle tekrar). Dönüş: engel ayrıntısı ya da null.
  function kaymaKapisi(cand, b) {
    if (!(cand?.px > 0) || !(b?.bid > 0 && b?.ask >= b?.bid)) return null;
    const L = cand.side === 'LONG', freshPx = L ? b.ask : b.bid;
    const driftBps = r2((L ? (freshPx - cand.px) / cand.px : (cand.px - freshPx) / cand.px) * 1e4);
    const maxChase = finite(cfg.maxDriftBps) ?? DEFAULT_CFG.maxDriftBps;
    const adversePct = L ? (cand.px - freshPx) / cand.px : (freshPx - cand.px) / cand.px;
    const mp = computeMicropriceSignal(b, cand.side);
    const toxicQueueDrift = mp.queueSupport !== null && driftBps > maxChase * 0.70 && mp.queueSupport <= -0.60;
    return driftBps > maxChase || adversePct > cand.stopPct * 0.40 || toxicQueueDrift ? { freshPx, driftBps, adversePct: r4(adversePct), toxicQueueDrift } : null;
  }

  async function sendCommanderOrder(p, params, entryRequest, dispatchBlock, creds) {
    if (!persistPending(p)) return block('SPARTACUS_COMMANDER_PERSIST_FAILED', p.cand.sym);
    let ack;
    try { ack = await entryRequest('POST', '/fapi/v1/order', params); }
    catch (error) {
      const code = Number(error?.body?.code);
      if (kesinRed(error)) { // R2544.312: 4xx + Binance kodu da kesin red (önce yalnız sabit liste vardı → maker dolumu 45 sn stopsuz kalıyordu)
        if (finite(p.maker?.executedQty) > 0) return makerTekKayit(p, creds); // R2544.311
        releasePending(p);
        return block(dispatchBlock() || 'SPARTACUS_ENTRY_REJECTED', p.cand.sym, { code: Number.isFinite(code) ? code : null });
      }
    }
    return settleCommanderOrder(p, ack, creds, false);
  }

  async function symInfo(sym) {
    const now = clock();
    if (!filters.map || now - filters.at > 600e3) {
      const info = await transport._fetchJson('GET', '/fapi/v1/exchangeInfo');
      const m = new Map(); for (const si of Array.isArray(info?.symbols) ? info.symbols : []) m.set(si.symbol, {
        ...filtersOf(si),instrument:instrumentEvidence(si,si.symbol,now,now)
      });
      if (m.size > 0) filters = { at: now, map: m };
    }
    return filters.map?.get(sym) || null;
  }
  async function hedgeMode() {
    const now = clock(), mode = modeNow();
    if (hedge.mode !== mode || now - hedge.at > 600e3) {
      const r = await call('GET', '/fapi/v1/positionSide/dual', {});
      hedge = { at: now, mode, v: r?.dualSidePosition === true };
    }
    return hedge.v;
  }
  const isSizmaRow = uRow => Boolean(cfg.hilalSaldiri && cfg.sizmaBirligi !== false && uRow?.tier === 'SIZMA' && uRow.sizma && finite(uRow.chg24) > 0); // R2544.362
  const isTop3Row = uRow => Boolean(uRow && uRow.tier === 'TOP6' && finite(uRow.rank) !== null && uRow.rank <= 3 && finite(uRow.chg24) !== null && uRow.chg24 > 0);
  const hasLiveTop3Pool = () => lastUniverse.some(isTop3Row);
  // R2544.320: TOP6-MODEL lotları SPARTACUS'un lot sınırına (maxPositions) sayılmaz; kendi sınırı TOP6_MODEL.maxLot (top6SlotGate).
  const normalLotSayisi = () => [...lots.values()].filter(l => !l.top6Model && !l.atesleme).length + [...inflight].filter(s => !ateslemeInflight.has(s)).length;
  // R2544.325 ATEŞLEME: kendi en çok 1 lotu; başka işlem açıkken de açılır ama yalnız boşta bakiye marjın %105'ini karşılıyorsa (CANLI; TEST'te bakiye
  // freni yok — TEST = CANLI kuralı: TEST'te marj yüzünden frenlenmez). Bakiye okunamıyorsa ya da 3 dk'dan eskiyse giriş yok (kapalı-güvenli).
  const ateslemeLotSayisi = () => [...lots.values()].filter(l => l.atesleme && stillOpen(l)).length + ateslemeInflight.size;
  const ateslemeSlotGate = () => {
    if (ateslemeLotSayisi() >= ateslemeLib.ATESLEME.maxLot) return { ok: false, reason: 'ATESLEME_LOT_DOLU' };
    if (modeNow() === 'LIVE') {
      let h = null; try { h = balance(); } catch {}
      const marj = finite(cfg.marginQuote) || 0;
      if (!h || h.ok !== true || !(finite(h.available) >= marj * ateslemeLib.ATESLEME.bakiyePay) || (finite(h.yasSn) ?? 999) > 180) return { ok: false, reason: 'ATESLEME_BAKIYE_YETERSIZ', available: finite(h?.available) };
    }
    return { ok: true };
  };
  const top6LotSayisi = () => [...lots.values()].filter(l => l.top6Model || l.top6Pick).length + top6Inflight.size;
  const canUsePositionSlot = (isTop3Cand = false) => {
    if (normalLotSayisi() >= cfg.maxPositions) return { ok: false, reason: 'SPARTACUS_MAX_POSITIONS' };
    if (!isTop3Cand && cfg.maxPositions >= 2 && hasLiveTop3Pool()) {
      const nonTop3Active = [...lots.values()].filter(l => !l.top3Arena && !l.top6Model).length + inflightNonTop3.size;
      if (nonTop3Active >= cfg.maxPositions - 1) return { ok: false, reason: 'SPARTACUS_TOP3_SLOT_RESERVED' };
    }
    return { ok: true };
  };
  // R2544.320: kaldıraç kademesinin bakım marjı oranı (fetchSymbolMaxLeverage önbelleğinden; yoksa null)
  function kademeMmr(sym, notional) {
    const br = leverageBracketCache.get(sym)?.brackets; if (!Array.isArray(br) || !br.length) return null;
    const b = br.find(x => notional <= (finite(x?.notionalCap) ?? Infinity)) || br[br.length - 1];
    return finite(b?.maintMarginRatio);
  }
  async function fetchSymbolMaxLeverage(sym, notionalHint, creds) {
    const now = clock();
    const cached = leverageBracketCache.get(sym);
    let brackets = cached && now - cached.at < 600e3 ? cached.brackets : null;
    if (!brackets && transport && credentialsReady(creds)) {
      try {
        const res = await transport._fetchJson('GET', '/fapi/v1/leverageBracket', { params: { symbol: sym }, credentials: creds, signed: true });
        const row = Array.isArray(res) ? res.find(x => x?.symbol === sym) || res[0] : (res?.symbol === sym ? res : null);
        if (Array.isArray(row?.brackets) && row.brackets.length) {
          brackets = row.brackets;
          leverageBracketCache.set(sym, { at: now, brackets });
          if (leverageBracketCache.size > 60) leverageBracketCache.delete(leverageBracketCache.keys().next().value);
        }
      } catch {}
    }
    if (!Array.isArray(brackets) || !brackets.length) return null;
    const hint = finite(notionalHint) ?? 0;
    const match = brackets.find(b => hint > 0 && hint <= (finite(b?.notionalCap) ?? Infinity)) || brackets[0];
    const maxLev = finite(match?.initialLeverage);
    return maxLev > 0 ? Math.floor(maxLev) : null;
  }
  async function setLeverageSafe(sym, wantLev) {
    for (const lev of [...new Set([wantLev, ...[35, 25, 20, 15, 12, 10, 5, 3, 1].filter(x => x < wantLev)])]) {
      try { const a = await call('POST', '/fapi/v1/leverage', { symbol: sym, leverage: String(lev) }); if (finite(a?.leverage) === lev) return lev; } catch {}
    }
    return null;
  }
  // BUG #1 FIX: Gerçek dolum fiyatını borsadan doğrula (avgPrice=0 iken eski sinyal fiyatına düşme!)
  // Giriş yürütmesi: SMART_LIMIT (8bps kayma korumalı limit) veya MARKET (gerçek dolum doğrulamalı + ayrıntılı giriş/çıkış kaydı)
  async function recordEntryFill({ cand, entry, refPx, t0, hm, id, mode, lev, f, liqOk, committee, driftBps, evInfo, jev, micro, derivatives, goxel, fillType, creds, marginQuote, pending = null, planQty = null, levMeta = null }) {
    const L = cand.side === 'LONG';
    let executed = finite(entry?.executedQty);
    if (!(executed > 0)) return block('SPARTACUS_FILL_UNCLEAR', cand.sym);

    // BUG #1 FIX: Gerçek dolum fiyatını borsadan doğrula ve kaymayı (bps) kaydet!
    // Missing prices are provisional for stop sizing only. No price I/O before protection.
    const mkGir = pending?.maker?.state === 'DONE' ? pending.maker : null;
    const mkEk = mkGir && !pending.makerOnly && finite(mkGir.executedQty) > 0 ? mkGir : null;
    const unresolved349=[];
    let knownCost349=0;
    const leg349=(row,qty,cid,bound)=>{
      const p={sym:cand.sym,side:cand.side,orderId:String(row.orderId??''),qty,cid,tries:0,nextAt:0};
      const cost=r349.quote(row,p);
      if(cost){knownCost349+=cost;return cost;}
      if(mode==='LIVE'){
        unresolved349.push(p);
      }
      return qty*(mode==='LIVE'?bound:makerOrt(row)??bound);
    };
    const makerOnly349=pending?.makerOnly;
    let notional349=leg349(entry,executed,makerOnly349?mkGir?.clientOrderId:pending?.clientOrderId??(fillType==='MARKET'?'SPM'+id:entry.clientOrderId),
      makerOnly349?mkGir.price:refPx);
    if(mkEk){
      const mq=Number(mkEk.executedQty);
      notional349+=leg349(mkEk,mq,mkEk.clientOrderId,mkEk.price);
      executed=Number((executed+mq).toPrecision(12));
    }
    let ep=notional349/executed;
    // The simulator also emits legacy fills without IDs. Never apply that fallback to LIVE.
    if(mode==='TEST'&&!pending&&!(makerOrt(entry)>0)){
      const rows=await call('GET','/fapi/v1/userTrades',{symbol:cand.sym,startTime:String(Math.floor(t0-2000)),limit:'20'}).catch(()=>null);
      const exact=(Array.isArray(rows)?rows:[]).filter(x=>x.side===(L?'BUY':'SELL')&&+x.time>=t0-2000&&
        (x.orderId==null||String(x.orderId)===String(entry.orderId))&&(!x.symbol||x.symbol===cand.sym)&&+x.qty>0&&+x.price>0);
      if(Math.abs(exact.reduce((s,x)=>s+Number(x.qty),0)-executed)<1e-9)ep=exact.reduce((s,x)=>s+x.qty*x.price,0)/executed;
    }
    let slippageBps = r2((L ? (ep - refPx) / refPx : (refPx - ep) / refPx) * 1e4);

    // Stopu GERÇEK dolum fiyatından hesapla ve borsaya koy (stopsuz lot asla yaşamaz)
    // R2544.273: geri çekilme girişinde stop/hedef yapının MUTLAK fiyatında kalır (dolum kayması stopu kaydırmaz). Mutlak stop dolumun
    // doğru tarafında ve en az minStopPct×0,9 uzakta değilse eski yüzde hesabına düşülür.
    const absStop = cand.geriCekilme && finite(cand.stopPx) > 0 ? finite(cand.stopPx) : null;
    const absStopOk = absStop !== null && (L ? (ep - absStop) / ep : (absStop - ep) / ep) >= (finite(cfg.minStopPct) || 0.0055) * 0.9;
    const stopPx = absStopOk ? tickPx(absStop, f.tickSize, L ? 'down' : 'up') : tickPx(L ? ep * (1 - cand.stopPct) : ep * (1 + cand.stopPct), f.tickSize, L ? 'down' : 'up');
    const slPctEff = absStopOk ? Math.abs(ep - stopPx) / ep : cand.stopPct;
    const absTarget = absStopOk && finite(cand.targetPx) > 0 && (L ? cand.targetPx > ep : cand.targetPx < ep) ? finite(cand.targetPx) : null;
    const stopArgs = { symbol:cand.sym,side:cand.side,hedgeMode:hm,quantity:executed,triggerPrice:stopPx,clientAlgoId:'SPS'+id,credentials:creds };
    let stop = pending ? await settleCommanderStop(pending, stopArgs) : await transport.placeRunnerStop(stopArgs);
    if (stop.rejected) {
      stop = await flattenCommanderWithoutStop(commanderPending.get(id), creds);
      if (stop.flat) journal('SPARTACUS_COMMANDER_RECOVERY_FLAT', cand.sym, { id, mode, clientOrderId: pending.clientOrderId });
    }
    if (stop.flat) return { ok: true, closed: true, id };
    if (stop.pending) return block('SPARTACUS_COMMANDER_STOP_PENDING', cand.sym, { clientOrderId: pending.clientOrderId, stopClientAlgoId: stopArgs.clientAlgoId });
    if (mkGir&&!unresolved349.length) try { // R2544.311 maker karnesi (gerçek dolum fiyatıyla; hata lot kaydını asla durdurmaz)
      const K = makerMod(mode), mq = pending.makerOnly ? executed : (finite(mkGir.executedQty) || 0), mp = finite(mkGir.avgPrice) > 0 ? finite(mkGir.avgPrice) : finite(mkGir.price);
      K.girisN += 1; K.toplamNotional += executed * ep; K.makerNotional += mq * mp;
      K.tasarrufUsd += mq * mp * 0.0003; K.slipToplamBps += slippageBps; K.fiyatFarkUsd += (L ? refPx - ep : ep - refPx) * executed;
      K.son.push({ at: clock(), sym: cand.sym, side: cand.side, oran: r4(mq / executed), kaymaBps: slippageBps, makasTick: mkGir.spreadTicks ?? null });
      if (K.son.length > 50) K.son.splice(0, K.son.length - 50);
      makerKaydet();
    } catch {}
    const commSum = committee ? committeeSupportForSide(committee, cand.side).summary : null;
    // R2544.316: gerçek dolum fiyatı (ep) ve gerçekleşen kaldıraç (lev) ile ROI merdivenini yeniden ölçekle + iki fazlı tetik mührünü kapat.
    const roiDolum = cand.roiAvci && Array.isArray(cand.roiAvci.kademeler)
      ? { ...roiAvciLib.dolumdanYenidenHesapla(cand.roiAvci, { side: cand.side, entryPx: ep, lev, stopPx }), adim: 0, kilitStopPct: null, kademeDolum: {}, log: [] }
      : null;
    if (roiDolum) {
      roiAvciLib.tetikMuhurle(roiAvciState.get(cand.sym), 'LOT_ACILDI', clock());
      roiHuni.acilanLot = (roiHuni.acilanLot || 0) + 1;
    }
    const stopPlacedAt = clock();
    const roiTargetPx = roiDolum?.kademeler?.[2]?.px > 0 ? tickPx(roiDolum.kademeler[2].px, f.tickSize, L ? 'up' : 'down') : null;
    const finalTargetPx = roiTargetPx !== null ? roiTargetPx : (absTarget !== null ? tickPx(absTarget, f.tickSize, L ? 'up' : 'down') : tickPx(L ? ep * (1 + cand.targetPct) : ep * (1 - cand.targetPct), f.tickSize, L ? 'up' : 'down'));
    const planLevVal = numOrNull(levMeta?.planLeverage) ?? numOrNull(cand.kaymaPayi?.eskiLev) ?? numOrNull(cand.safeLev) ?? numOrNull(cand.appliedGate?.plannedLeverage) ?? numOrNull(lev);
    const reqLevVal = numOrNull(levMeta?.requestedLeverage) ?? numOrNull(cand.kaymaPayi?.istenenLev) ?? numOrNull(lev);
    const exAckConfirmed = Boolean(mode === 'LIVE' && levMeta?.ackConfirmed === true && numOrNull(levMeta?.ackLev) === numOrNull(lev));
    const levAdjustments = [];
    if (planLevVal !== null && reqLevVal !== null && reqLevVal < planLevVal) levAdjustments.push('SLIPPAGE_OR_LIQUIDITY_OR_EXCHANGE_CAP');
    if (reqLevVal !== null && numOrNull(lev) !== null && numOrNull(lev) < reqLevVal) levAdjustments.push('EXCHANGE_LEVERAGE_STEP_DOWN');
    const leverageAudit = {
      planLeverage: planLevVal,
      riskAdjustedRequestedLeverage: reqLevVal,
      appliedLeverage: numOrNull(lev),
      notionalImpliedLeverage: marginQuote > 0 ? r2((executed * ep) / marginQuote) : null,
      adjustments: levAdjustments,
      exchangeAckLeverage: exAckConfirmed ? numOrNull(levMeta?.ackLev) : null,
      exchangeConfirmed: exAckConfirmed,
      confirmationSource: exAckConfirmed ? 'BINANCE_LEVERAGE_ENDPOINT_ACK' : (mode === 'TEST' ? 'TEST_SIMULATION_NOT_EXCHANGE' : 'UNVERIFIED')
    };
    const planEntryReasonTr = cand.entryReasonTr || null;
    const execEntryReasonTr = (planEntryReasonTr && planLevVal !== null && numOrNull(lev) !== null && planLevVal !== numOrNull(lev) && planEntryReasonTr.includes(`(${planLevVal}x)`))
      ? planEntryReasonTr.replace(`(${planLevVal}x)`, `(${lev}x yürütülen, plan ${planLevVal}x)`)
      : planEntryReasonTr;
    const fillLocalRecordedAt = clock();
    const fillExchAt = r347.exchangeTime(entry);
    const clock347=r347.clockBounds(timeSample,fillLocalRecordedAt,performance.now());
    const entryTiming = {
      dispatchAt: numOrNull(pending?.dispatchAt) ?? t0,
      exchangeFillAt: fillExchAt,
      exchangeTimeSource347:fillExchAt===null?'UNKNOWN':pending?.maker?.orderId!=null&&String(pending.maker.orderId)===String(entry?.orderId)?'MAKER_ORDER_UPDATE':'ORDER_UPDATE_OR_TRANSACTION',
      clock347, lastSizingCheck347:cand.preOrderProvenance?.dispatch347?.at??null,
      stopPlacedAt,
      localRecordedAt: fillLocalRecordedAt,
      exchangeFillToLocalRecordLagMs: (fillExchAt !== null && fillLocalRecordedAt >= fillExchAt) ? fillLocalRecordedAt - fillExchAt : null,
      lagClassification: 'POST_FILL_STOP_PLACEMENT_AND_VERIFY_NOT_ENTRY_ORDER_DELAY'
    };
    const selectionProvenance = cand.selectionProvenance ? cloneSafe(cand.selectionProvenance) : {
      executionLane: cand.lane || 'STANDARD',
      laneSemantics: (cand.lane === 'TOP3_ARENA' || cand.top3Arena === true) ? 'FAST_ARENA_EXECUTION_LANE_NOT_24H_TOP3_RANK' : 'STANDARD_15M_SCAN_LANE',
      triggerAgent: cand.top3Agent || null,
      triggerKind: cand.top3Trigger || null,
      triggerObservedAt: null,
      universeAtSelection: null,
      kartalAtDecision: null
    };
    const lot = {
      id, sym: cand.sym, side: cand.side, setup: cand.setup, lane: cand.lane || 'STANDARD', top3Arena: cand.lane === 'TOP3_ARENA' || cand.top3Arena === true, mode, qty: executed, origQty: executed,
      planQty: isNum(pending?.planQty) && pending.planQty > 0 ? pending.planQty : (isNum(planQty) && planQty > 0 ? planQty : null), minNotional: isNum(f.minNotional) ? f.minNotional : null, // R2544.317 TAM MARJ
      stopBasis: cand.stopBasis || null, top3Agent: cand.top3Agent || null, top3Trigger: cand.top3Trigger || null, eskiKilit: cand.eskiKilit || null, eskiBekleme: cand.eskiBekleme || null, geriCekilme: cand.geriCekilme || null,
      ...(roiDolum ? { roiAvci: roiDolum } : {}),
      ...(cand.top6Model ? { top6Model: { ...cand.top6Model } } : {}), // R2544.320
      ...(cand.sizma ? { sizma: { ...cand.sizma } } : {}), // R2544.362
      ...(cand.superpoz ? { superpoz: { ...cand.superpoz } } : {}), // R2544.365
      ...(cand.atesleme ? { atesleme: { ...cand.atesleme } } : {}), // R2544.325 ATEŞLEME ajanı tespiti (karne)
      ...(cand.hilalSaldiri ? { hilalSaldiri: true, hilalEntry: cand.hilalEntry || null, orduAsti: Array.isArray(cand.orduAsti) ? cand.orduAsti.map(x => x.ad) : [] } : {}), // R2544.351 TOP-3 HİLAL SALDIRI TİMİ
      entryOrderId:entry?.orderId==null?null:String(entry.orderId),
      entryOrderIds: mkEk && mkEk.orderId != null ? [String(mkEk.orderId), ...(entry?.orderId == null ? [] : [String(entry.orderId)])] : null, // R2544.311
      makerGiris: mkGir ? { surum: MAKER_GIRIS.surum, oran: r4((pending.makerOnly ? executed : (finite(mkGir.executedQty) || 0)) / executed), fiyat: mkGir.price,
        makasTick: mkGir.spreadTicks ?? null, durum: mkGir.status ?? null, tek: pending.makerOnly === true } : null,
      kovalamaFreni: pending?.fren ? { surum: FREN.surum, p0: pending.fren.p0, tavan: pending.fren.tavan, planQty: pending.fren.planQty, oran: r4(executed / pending.fren.planQty), // R2544.313
        bekledi: cand.fren && typeof cand.fren === 'object' ? { ilkP0: finite(cand.fren.p0), beklemeSn: Math.max(0, Math.round((clock() - (finite(cand.fren.at) ?? clock())) / 1000)), tekrar: finite(cand.fren.tekrar) ?? 0 } : null } : null,
      kaymaPayi: cand.kaymaPayi ? { ...cand.kaymaPayi, lev } : null, // R2544.324: eski formülün kaldıracı (eskiLev) ile gerçek kaldıraç yan yana
      likiditeKaldirac: cand.likiditeKaldirac ? { ...cand.likiditeKaldirac, lev } : null, // R2544.327 C
      uzama: (() => { const u = uzamaBySym.get(cand.sym); return u && clock() - u.at <= R327.uzamaMaxYasMs ? (u[cand.side] || null) : null; })(), // R2544.327 yeni strateji etiketi
      vpinAkis: (() => { const v = vpinBySym.get(cand.sym); return v && clock() - v.at <= R328_VPIN.maxYasMs ? (v[cand.side] || null) : null; })(), // R2544.328 VPIN + Roll + Emilim etiketi
      entryPrice: ep, signalPx: refPx, scanPx: cand.px, driftBps: driftBps ?? null, slippageBps, spreadBps: liqOk.spreadBps,
      stopPx, initialStopPx: stopPx, targetPx: finalTargetPx,
      nextLiqPx: cand.nextLiqPx ?? null, nextLiqR: cand.nextLiqR ?? null,
      ...(cand.preOrderGeometry ? { preOrderGeometry: cand.preOrderGeometry } : {}),
      postFillGeometry: computeStageBarrierGeometry({
        stage: 'POST_FILL', side: cand.side, refPx: ep, planPx: cand.px, stopPx,
        tickSize: f.tickSize, spreadBps: liqOk.spreadBps, feeR: cand.feeR ?? null,
        immediateLevel: cand.entryContext?.localTest?.level ?? null,
        closedTest: cand.entryContext?.localTest?.closedTest ?? 'UNKNOWN',
        secondLevelTest: cand.entryContext?.localTest?.secondLevelTest ?? null,
        distantPoolPx: cand.nextLiqPx ?? null, distantPoolFallbackR: cand.nextLiqR ?? null
      }),
      appliedGate: cand.appliedGate ? { ...cand.appliedGate, appliedLeverage: lev, marginQuote } : { appliedLeverage: lev, marginQuote },
      leverageAudit,
      selectionProvenance,
      entryTiming,
      planEntryReasonTr,
      entryReasonTr: execEntryReasonTr, entryContext:cand.entryContext??null,
      top6Pick:cand.top6Pick??null,mmDecision:cand.mmDecision??null,mmDispatch:cand.mmDispatch??null,
      mmFill:mmState.brief(observeMM(cand.sym,derivatives)),
      stageSnapshots: (() => {
        const fillAt = clock();
        const fillSnap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(cand.sym) : null;
        const fillKg = kartalGoz({ symbol: cand.sym, now: fillAt, stream: fillSnap, verifiedBook: { symbol: cand.sym, bid: ep, ask: ep, exchangeAt: fillAt, receivedAt: fillAt }, tickSize: f.tickSize });
        const mmFillObj = mmState.brief(observeMM(cand.sym, derivatives));
        const postGeo = computeStageBarrierGeometry({
          stage: 'POST_FILL', side: cand.side, refPx: ep, planPx: cand.px, stopPx,
          tickSize: f.tickSize, spreadBps: liqOk.spreadBps, feeR: cand.feeR ?? null,
          immediateLevel: cand.entryContext?.localTest?.level ?? null,
          closedTest: cand.entryContext?.localTest?.closedTest ?? 'UNKNOWN',
          secondLevelTest: cand.entryContext?.localTest?.secondLevelTest ?? null,
          distantPoolPx: cand.nextLiqPx ?? null, distantPoolFallbackR: cand.nextLiqR ?? null
        });
        return {
          decision: cloneSafe(cand.decisionProvenance ?? null),
          preOrder: { provenance: cloneSafe(cand.preOrderProvenance ?? null), geometry: cloneSafe(cand.preOrderGeometry ?? null) },
          fill: {
            at: fillAt, entryPrice: ep, executedQty: executed,
            entryOrderId: entry?.orderId == null ? null : String(entry.orderId),
            slippageBps, spreadBps: liqOk.spreadBps, fillType,
            geometry: cloneSafe(postGeo),
            provenance: buildSourceProvenanceManifest({
              stage: 'POST_FILL', at: fillAt,
              book: { bid: ep, ask: ep, exchangeAt: fillAt, receivedAt: fillAt },
              kartalGoz: fillKg, mm: mmFillObj, deriv: derivatives,
              missingReasons: { takerFlow30s: 'NOT_REFETCHED_AT_POST_FILL_USE_KARTAL_WS' }
            })
          }
        };
      })(),
      p1R: evInfo?.p1R ?? finite(jev?.p1R), evR: evInfo?.evR ?? null, jevConf: evInfo?.confidence ?? finite(jev?.confidence),
      committeeSummary: commSum, microState: micro?.state || null,
      oiDelta5m: derivatives?.oi?.delta5mPct ?? null, fundingPct: derivatives?.funding?.ratePct ?? null,
      ...(pending ? {entryClientOrderId:pending.clientOrderId,jevTraceId:jev?.entryTrace?.requestId??null} : {}),
      entryJevTraceId: jev?.entryTrace?.requestId ?? cand.entryJevTraceId ?? null,
      entryDigest347: cloneSafe(recentJevEntrySummaries.find(s=>s.requestId && s.requestId===(jev?.entryTrace?.requestId??cand.entryJevTraceId))??null),
      stopAlgoId: stop.ok ? stop.algoId : null, tickSize: f.tickSize, lotStep: f.lotStep, minQty: f.minQty,
      hedge: hm, leverage: lev, marginQuote: marginQuote, plannedSlPct:cand.stopPct, slPct: slPctEff, tpPct: finalTargetPx > 0 ? Math.abs(finalTargetPx - ep) / ep : cand.targetPct,
      fillType, openedAt: clock(), bestPx: ep, bestPct: 0, worstPct: 0, curPx: ep, curPct: 0,
      stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, lastMoveAt: 0,
      stopHistory: [], jevManageLog: [],
      lastJev: jev ? { action: 'APPROVE', at: clock(), p1R: evInfo?.p1R ?? finite(jev?.p1R), evR: evInfo?.evR ?? null } : null,
      goxelAgainst: goxel?.against ?? null, bias: cand.bias, sepetAjan: cand.sepetAjan || null, lider: cand.lider || null,
      gelecekKey: cand.gelecekKey || null, gelecek: cand.gelecekKey ? gelecekOzet(gelecekSonuc.get(cand.gelecekKey)?.pl, cand.side) : null, status: 'OPEN'
    };
    if(unresolved349.length){
      lot.entryBasisVerified=false;
      lot.pendingBasis349={...unresolved349[0],next:unresolved349[1]??null,baseCost:knownCost349,totalQty:executed};
      lot.slippageBps=null;
      if(lot.stageSnapshots?.fill)Object.assign(lot.stageSnapshots.fill,{provisionalStopBasis349:ep,entryPrice:null,slippageBps:null});
    }
    if (!stop.ok) {
      lots.set(id, lot); if (pending) saveOpen();
      const cr = await closeLot(lot, 'STOP_KONAMADI');
      journal('SPARTACUS_STOP_IPTAL', cand.sym, { id, mode, side: cand.side, stop: stop.reason || null, close: cr });
      return { ok: false, reason: 'SPARTACUS_STOP_FAILED', orderPlaced: true };
    }
    if (lot.stopAlgoId != null) r350.recordStopAuditEvent(lot, 'stopAlgoParams', { algoId: lot.stopAlgoId, clientAlgoId: stopArgs.clientAlgoId, triggerPrice: stopPx, quantity: executed, workingType: 'MARK_PRICE', priceProtect: true, now: stopPlacedAt });
    lots.set(id, lot); const saved = saveOpen();
    if (typeof syncWatchedPositions === 'function') try { syncWatchedPositions([...lots.values()].filter(x => x.status === 'OPEN').map(x => x.sym)); } catch {}
    if(lot.pendingBasis349)await recoverBasis349(lot).catch(()=>bump('basisReadError349'));
    ep=lot.entryBasisVerified===false?null:lot.entryPrice;
    slippageBps=lot.slippageBps;
    auditMM('FILL',lot.sym,lot.mmFill,{id,side:lot.side,request:lot.entryContext?.entryRequestId,entry:ep,qty:executed});
    if(timers.length)refreshQuote(lot);
    telemetry.entriesOpened++; if (lot.top3Arena) telemetry.top3Entries++; if (lot.eskiKilit) telemetry.top3EskiKilitGirisleri++; if (lot.eskiBekleme) telemetry.beklemesizGiris = (telemetry.beklemesizGiris || 0) + 1; if (fillType === 'LIMIT') telemetry.makerFills++; else telemetry.marketFills++;
    pushDecision({ at: clock(), sym: cand.sym, side: cand.side, setup: cand.setup, lane: lot.lane, action: 'OPEN', fillType, ep, stopPx, leverage: lev, slippageBps, driftBps, p1R: lot.p1R, evR: lot.evR, reason: cand.entryReasonTr || null });
    journal('SPARTACUS_ACILDI', cand.sym, { id, mode, side: cand.side, setup: cand.setup, lane: lot.lane, top3Arena: lot.top3Arena, fillType, qty: executed, entry: ep, stop: stopPx, target: lot.targetPx, nextLiqR: lot.nextLiqR, p1R: lot.p1R, evR: lot.evR, jevConf: lot.jevConf, committee: commSum, microState: lot.microState, oiDelta5m: lot.oiDelta5m, fundingPct: lot.fundingPct, entryReasonTr: lot.entryReasonTr, leverage: lev, marginQuote: marginQuote, slippageBps, driftBps, spreadBps: liqOk.spreadBps, latencyMs: clock() - t0 });
    return { ok: true, id, entryPrice: ep, slippageBps, fillType, ...(pending?{saved}:{}) };
  }

  // R2544.312: makerGiris / gelecekCanli anahtarını açıp kapamak uçuştaki girişi (JEV kararı, maker beklemesi) iptal etmez.
  const izinOzu = c => { const { kirilimTers: _krt, yalnizKirilim: _ykr, kirilimKontrolu: _krk, geriDonus: _grd, yazgi: _yzg, makerGiris, gelecekCanli, kovalamaFreni, roiAvci, atesleme: _ates, top6Model: _t6, top6ModelMarj: _t6m, ilk20Kural: _i20, erkenKismi: _ek, zirveBekcisi: _zb, zararBekcisi: _zrb, sizmaBirligi: _szb, hayaletBirligi: _hyb, superpozisyon: _spz, ...r } = c || {}; return JSON.stringify(r); }; // R2544.315 roiAvci // R2544.313: fren anahtarı da
  // R341: the review, maker and IOC all own the SAME trigger deadline.
  // A fresh bid after a pullback does not grant a fresh JEV authorization.
  function arenaExpired(permit,now=clock()){
    if(!permit||!Object.hasOwn(permit,'arenaAt'))return false;
    const at=permit.arenaAt;
    return !Number.isFinite(at)||!Number.isFinite(now)||now<at||now-at>MAX_ARENA_TRIGGER_AGE_MS;
  }
  function hasCommanderPermission(permit) {
    if (!permit) return true;
    const current = readConfig(root);
    if(permit.top6Pick && (!current.top6Model || current.top6ModelMarj!==permit.policy.top6ModelMarj ||
      clock()>=permit.top6Pick.validUntil))return false;
    const brainOk = current.hilalSaldiri === true ? true : (current.commanderScan && current.jevEnabled);
    return permit.mode === modeNow() && commanderEntryAllowed() && enabledNow(current) && brainOk
      && izinOzu(current) === izinOzu(permit.policy);
  }

  function commanderQuoteCurrent(book, now) {
    if (!(book?.bid > 0 && book.ask >= book.bid)) return false;
    if (book.receivedAt == null) return true; // Injected feeds may provide only the observed prices.
    return Number.isFinite(book.receivedAt) && now >= book.receivedAt && now - book.receivedAt <= 15000
      && Number.isFinite(book.exchangeAt) && now - book.exchangeAt <= 30000 && book.exchangeAt <= now + 2000;
  }

  async function openLot({ cand, book, l2DepthUsd = null, goxel = null, micro = null, liq = null, derivatives = null, committee = null, jev = null, evInfo = null, driftBps = null, entryStyle = null, leverageWant = null, signalClosedAt = null, commanderPermit = null, marginOverride = null } = {}) {
    cfg = readConfig(root);
    const mode = modeNow();
    if (cfg.yalnizKirilim) return block('SPARTACUS_YALNIZ_KIRILIM', cand?.sym); // R2544.369
    if (cfg.zirveOdak) return block('SPARTACUS_ZIRVE_ODAGI', cand?.sym); // R2544.366 (kullanıcı 23.12): yalnız Zirve işlem açar; bekleyen Zirve çifti çekilmez
    if (zirveArtik.size && cand?.sym && !(await zirveSupur(cand.sym))) return block('SPARTACUS_ZIRVE_ARTIGI', cand.sym);
    // R329 TOP6 önerisi de JEV iznine, ortak kotaya ve bekleme süresine bağlı.
    // No R320 standalone path. Legacy positions keep their original protection.
    if(cand?.top6Model || (cand?.top6Pick && !commanderPermit?.top6Pick))return block('TOP6_JEV_REQUIRED',cand.sym);
    const isTop6 = !!cand?.top6Pick && !!commanderPermit;
    const marjQ = isTop6 ? commanderPermit.policy.top6ModelMarj : cfg.marginQuote;
    const licBlock = entryLicenseBlock();
    if (licBlock) return block(licBlock, cand?.sym);
    if(arenaExpired(commanderPermit))return block('SPARTACUS_ARENA_APPROVAL_EXPIRED',cand?.sym);
    if (!hasCommanderPermission(commanderPermit)) return block('SPARTACUS_COMMANDER_POLICY_CHANGED', cand?.sym);
    if (hasCommanderPending()) return block('SPARTACUS_COMMANDER_RECOVERY_REQUIRED', cand?.sym);
    if (!enabledNow(cfg)) return block(mode === 'TEST' ? 'SPARTACUS_TEST_OFF' : 'SPARTACUS_LIVE_OFF', cand?.sym);
    if (!armed()) return block('LIVE_NOT_ARMED', cand?.sym);
    const creds = credentials(); if (!credentialsReady(creds)) return block('BINANCE_CREDENTIALS_REQUIRED', cand?.sym);
    if (!cand || !['LONG', 'SHORT'].includes(cand.side) || !(cand.px > 0) || !(cand.stopPct > 0)) return block('SPARTACUS_INPUT_INVALID', cand?.sym);
    const signalExpired = () => signalClosedAt !== null && signalClosedAt !== expectedFrameClose('15m', clock());
    if (signalExpired()) return block('SPARTACUS_CLOSED_15M_STALE', cand.sym, { side: cand.side, setup: cand.setup, signalClosedAt });
    let lastMMCheck=null,mmVeto=null;
    const dispatchBlock = () => {
      if(arenaExpired(commanderPermit))return 'SPARTACUS_ARENA_APPROVAL_EXPIRED';
      if(mmVeto)return mmVeto;
      if(commanderPermit&&!r348.validIgnition(cand,clock(),book))return mmVeto='SPARTACUS_TRIGGER_CHANGED';
      if(commanderPermit && cand.preOrderProvenance && typeof streamSnapshotOf==='function'){
        const at=clock(), snap=streamSnapshotOf(cand.sym);
        const kg=kartalGoz({symbol:cand.sym,now:at,stream:snap,verifiedBook:{symbol:cand.sym,...book},tickSize:cand.tickSize??null});
        const w=kg?.windows?.['30s'],pre=cand.preOrderProvenance.kartalFlow30s;
        const shift=r347.shift(cand.side,cand.decisionProvenance?.kartalFlow30s,w,at)||r347.shift(cand.side,pre,w,at);
        cand.preOrderProvenance.dispatch347={at,sourceAt:w?.sourceAt??null,buyRatio:w?.buyRatio??null,
          clock:r347.clockBounds(timeSample,at,performance.now()),trades:w?.trades??null,coverageMs:w?.coverageMs??null,
          deltaBuyRatio:pre?.reliable&&Number.isFinite(pre.buyRatio)&&freshWindow347(w,at)?w.buyRatio-pre.buyRatio:null,
          moveBps:w?.moveBps??null,valid:freshWindow347(w,at),shift};
        const latest={kartalFlow30s:{...w,reliable:w?.valid},kartalFlow120s:{...kg?.windows?.['120s'],reliable:kg?.windows?.['120s']?.valid}};
        const dual=r349.shift(cand.side,cand.decisionProvenance,latest,null,null,at)||r349.shift(cand.side,cand.preOrderProvenance,latest,null,null,at);
        if(!shift&&dual&&!orduSonSoz(cand,'KANIT_KAYDI')){
          cand.recheck348={reason:dual,at,side:cand.side,...r348.bias(cand.side,latest,at),dispatch:true};
          bump('recheck348_'+dual);
          auditMM('RECHECK',cand.sym,null,cand.recheck348);
          return mmVeto='SPARTACUS_REVIEW_EVIDENCE_SHIFT';
        }
        if(shift&&!orduSonSoz(cand,'AKIS_DONDU')){
          telemetry.flowRefresh347=(telemetry.flowRefresh347||0)+1;
          auditMM('RECHECK',cand.sym,null,{reason:'FLOW_REVERSAL',side:cand.side,request:cand.entryContext?.entryRequestId,...cand.preOrderProvenance.dispatch347});
          return mmVeto='SPARTACUS_REVIEW_FLOW_REVERSAL';
        }
      }
      if(commanderPermit && mmObserver){
        const p=observeMM(cand.sym,derivatives), guard361=mmState.guard(p,cand.side), reason=guard361&&!orduSonSoz(cand,'PIYASA_YAPICI')?guard361:null;
        const sample=mmState.brief(p);
        cand.mmDispatch=sample;
        const changed=!reason&&entryChange(cand,sample,clock());
        if(changed){
          auditMM('RECHECK',cand.sym,p,{reason:changed,side:cand.side,request:cand.entryContext?.entryRequestId});
          return mmVeto='SPARTACUS_REVIEW_'+changed;
        }
        const key=[p?.bookAt,p?.LONG?.phase,p?.SHORT?.phase,reason].join('/');
        if(key!==lastMMCheck){
          lastMMCheck=key;
          auditMM(reason?'VETO':'DISPATCH',cand.sym,p,{reason,side:cand.side,request:cand.entryContext?.entryRequestId});
        }
        if(reason)return mmVeto=reason;
      }
      if(commanderPermit&&!mmObserver&&entryChange(cand,null,clock()))return mmVeto='SPARTACUS_REVIEW_NEW_CANDLE';
      if (!hasCommanderPermission(commanderPermit) || !armed()) return 'SPARTACUS_COMMANDER_POLICY_CHANGED';
      if (signalExpired()) return 'SPARTACUS_CLOSED_15M_STALE';
      return commanderQuoteCurrent(book, clock()) ? null : 'SPARTACUS_FRESH_BOOK_MISSING';
    };
    const entryRequest = commanderPermit
      ? (method,endpoint,params)=>transport._fetchJson(method,endpoint,{
        params, credentials:creds, signed:true, validateSizing:()=>({ok:!dispatchBlock()})
      })
      : call;
    const isTop3Cand = commanderPermit?.top3Arena === true || cand.lane === 'TOP3_ARENA' || cand.top3Arena === true;
    const isAtes = !isTop6 && isTop3Cand && (cand.top3Agent === 'ATESLEME' || !!cand.atesleme); // R2544.325
    const slotGate = isAtes ? ateslemeSlotGate() : canUsePositionSlot(isTop3Cand);
    if (!slotGate.ok) {
      if (slotGate.reason === 'SPARTACUS_TOP3_SLOT_RESERVED') telemetry.top3SlotReserves++;
      return block(slotGate.reason, cand.sym);
    }
    if (inflight.has(cand.sym) || [...lots.values()].some(l => l.sym === cand.sym) || symbolBusy(cand.sym)) return block('SPARTACUS_SYMBOL_BUSY', cand.sym);
    const cdInfo = symbolCooldownInfo(cand.sym, cand.side, isTop3Cand, clock());
    if (cdInfo.lastAt > 0 && clock() - cdInfo.lastAt < cdInfo.cdMs) {
      if (cdInfo.chop) telemetry.chopCooldownSkips++;
      return block(cdInfo.chop ? 'SPARTACUS_CHOP_COOLDOWN' : 'SPARTACUS_COOLDOWN', cand.sym, cdInfo.chop ? { stops: cdInfo.stops, cooldownMin: Math.round(cdInfo.cdMs / 60000) } : null);
    }
    if (cdInfo.eskiKilit) cand = { ...cand, eskiKilit: cdInfo.eskiKilit }; // R2544.271 ölçüm etiketi (karar değil)
    if (cdInfo.eskiBekleme) cand = { ...cand, eskiBekleme: cdInfo.eskiBekleme }; // R2544.356 ölçüm etiketi (karar değil)

    inflight.add(cand.sym); if (isTop6) top6Inflight.add(cand.sym); if (isAtes) ateslemeInflight.add(cand.sym);
    if (!isTop3Cand) inflightNonTop3.add(cand.sym);
    if (commanderPermit) commanderInflight.add(cand.sym);
    const t0 = clock(), superYol = superpoz.cek('ORDUYA_YOL'); // R2544.365: bekleyen çift ordunun önünden çekilir; aşağıdaki okumalarla aynı anda
    try {
      let wantLev, levFloor = TOP3_LEV_FLOOR;
      if (isTop6) {
        // Kaldıraç 10x; coinin Binance üst sınırı 10x altındaysa o sınır (kural 2). Tasfiye stoptan sonra olmalı: kademe bakım marjı oranı (MMR)
        // ile tasfiye mesafesi ≈ 1/kaldıraç − MMR ≥ stop + %0,3. Kademe okunamazsa giriş yok (kapalı-güvenli).
        const brMax = await fetchSymbolMaxLeverage(cand.sym, marjQ * TOP6_MODEL.kaldirac, creds);
        if (!brMax) return block('TOP6_KADEME_OKUNAMADI', cand.sym);
        if(brMax<TOP6_MODEL.kaldirac)return block('TOP6_LEVERAGE_MISMATCH',cand.sym);
        wantLev = TOP6_MODEL.kaldirac; levFloor = wantLev;
        const mmr = kademeMmr(cand.sym, marjQ * wantLev);
        if (!(mmr >= 0) || 1 / wantLev - mmr < cand.stopPct + 0.003) return block('SPARTACUS_STOP_LIQ_TOO_CLOSE', cand.sym, { lev: wantLev, mmr, stopPct: cand.stopPct });
      } else if (isTop3Cand) {
        // R2544.273 düzeltme 2 (TEST 04:23/04:53 BB): geri çekilme stopu kısaltınca bu formül kaldıracı 10x→17-20x yükseltip pozisyonu ikiye
        // katlıyordu (komisyon 2x). Geri çekilme girişinde kaldıraç PLANDAKİ (bekleme öncesi) stop mesafesiyle hesaplanır: pozisyon plandaki gibi kalır.
        // Düzeltme 2b (TEST 05:15 BB): plan stopu geniş olunca formül 9x verdi (< kullanıcının 10x tabanı). Kaldıraç = min(gerçek stopa göre güvenli üst,
        // max(10, plan stopuna göre)) → pozisyon planı aşmaz, gerçek stop izin verdikçe 10x tabanı korunur.
        // R2544.274: 2b de 10x'i garanti etmedi (08.12 08:04 ZETA 9x: gerçek stop %2,2'de %21 risk tavanı 9x verdi). Artık iki üst sınır da
        // top3FloorLeverage ile 10x tabanlı; 10x'te tasfiye stopa yakınsa işlem açılmaz. 10x altını biz SEÇMEYİZ; yalnız coinin Binance üst sınırı
        // 10x altındaysa (ör. AVAAI 4x) "Binance'in izni aşılmaz" kuralıyla o sınır uygulanır (sinyal düşmez).
        let realCap = top3GirisKaldiraci(cand.stopPct); // R2544.324 kayma payı (önce top3FloorLeverage)
        const eskiCap = top3FloorLeverage(cand.stopPct); // R2544.324 karne: payısız (eski) formülün vereceği tavan
        // R2544.315 ROI AVCI: kaldıraç ROI motorundan (stop ROI'si ≤ %45, 10x taban, 20x tavan, tasfiye stoptan sonra); burada yalnız tasfiye sınırı yeniden uygulanır.
        if (realCap && cand.roiAvci && finite(cand.roiAvci.L) >= TOP3_LEV_FLOOR) {
          const liqOnly = computeTop3MaxSafeLeverage(cand.stopPct, null, { maxRiskFrac: 0 });
          realCap = liqOnly >= TOP3_LEV_FLOOR ? Math.min(liqOnly, Math.floor(cand.roiAvci.L)) : null;
        }
        if (!realCap) return block('SPARTACUS_STOP_LIQ_TOO_CLOSE', cand.sym);
        const planStop = finite(cand.geriCekilme?.planStopPct) > 0 ? cand.geriCekilme.planStopPct : null;
        const planCap = planStop !== null ? top3GirisKaldiraci(planStop) : null; // R2544.324 kayma payı
        const liqSafeCap0 = planCap !== null ? Math.min(realCap, planCap) : realCap;
        // R2544.327 C: marj sabit; yalnız kaldıraç tavanı defter derinliği + makas kayma payıyla (10x taban korunur). ROI AVCI kendi kaldıracıyla.
        const likK = cand.roiAvci ? null : likiditeKaldiraci({ l2DepthUsd, marginUsd: cfg.marginQuote, bid: book?.bid, ask: book?.ask, stopPct: cand.stopPct });
        const liqSafeCap = likK ? Math.max(Math.min(TOP3_LEV_FLOOR, liqSafeCap0), Math.min(liqSafeCap0, likK.lev)) : liqSafeCap0;
        if (likK) cand = { ...cand, likiditeKaldirac: { ...likK, oncekiLev: liqSafeCap0, sonLev: liqSafeCap, kucultti: liqSafeCap < liqSafeCap0 } };
        let brMax = await fetchSymbolMaxLeverage(cand.sym, cfg.marginQuote * liqSafeCap, creds);
        if (brMax && brMax < TOP3_LEV_FLOOR) brMax = (await fetchSymbolMaxLeverage(cand.sym, cfg.marginQuote * TOP3_LEV_FLOOR, creds)) || brMax;
        if (brMax && brMax < TOP3_LEV_FLOOR) levFloor = brMax;
        wantLev = brMax ? Math.min(liqSafeCap, brMax) : Math.min(liqSafeCap, Math.max(TOP3_LEV_FLOOR, finite(leverageWant) ?? liqSafeCap));
        if (!(cand.roiAvci && finite(cand.roiAvci.L) >= TOP3_LEV_FLOOR) && eskiCap) { // R2544.324 karne: aynı girişte eski formülün kaldıracı
          const eskiPlan = planStop !== null ? top3FloorLeverage(planStop) : null;
          const eskiSafe = eskiPlan ? Math.min(eskiCap, eskiPlan) : eskiCap;
          const eskiLev = brMax ? Math.min(eskiSafe, brMax) : Math.min(eskiSafe, Math.max(TOP3_LEV_FLOOR, finite(leverageWant) ?? eskiSafe));
          cand = { ...cand, kaymaPayi: { surum: KAYMA_PAYI.surum, payPct: r2(KAYMA_PAYI.pay * 100), stopPct: r4(cand.stopPct), eskiLev, istenenLev: wantLev } };
        }
      } else {
        wantLev = safeLeverage(finite(leverageWant) ?? cfg.leverage, cand.stopPct, cfg.leverage);
        if (!wantLev || (commanderPermit && wantLev !== commanderPermit.policy.leverage)) {
          return block('SPARTACUS_STOP_LIQ_TOO_CLOSE', cand.sym);
        }
      }
      const [f, hmPre, posPre] = await Promise.all([
        symInfo(cand.sym),
        hedgeMode(),
        commanderPermit ? signedOrderQuery('/fapi/v3/positionRisk', { symbol: cand.sym }, creds) : Promise.resolve(null)
      ]);
      if (superYol) { const s = await superYol.catch(() => ({ coktu: true })); if (s?.coktu || s?.belirsiz) return block('SPARTACUS_MAX_POSITIONS', cand.sym, { superpozisyon: true }); }
      if (!f || !(f.lotStep > 0 && f.tickSize > 0)) return block('SPARTACUS_SYMBOL_INFO_MISSING', cand.sym);
      let lev, levAckConfirmed = false, levAckVal = null;
      if (commanderPermit && isTop3Cand) {
        const positions = posPre;
        if (!Array.isArray(positions) || positions.some(r => r?.symbol !== cand.sym || r.positionAmt == null
          || r.positionAmt === '' || Number(r.positionAmt) !== 0)) return block('SPARTACUS_COMMANDER_POSITION_UNCONFIRMED', cand.sym);
        const trySteps = [...new Set([wantLev, 50, 35, 25, 20, 16, 15, 13, 12, 10])].filter(x => x <= wantLev && x >= levFloor); // R2544.274: 10x altı denenmez (borsa sınırı hariç)
        for (const tryLev of trySteps) {
          const beforeLeverage = dispatchBlock();
          if (beforeLeverage) return block(beforeLeverage, cand.sym);
          const ack = await entryRequest('POST', '/fapi/v1/leverage', { symbol: cand.sym, leverage: String(tryLev) }).catch(() => null);
          const afterLeverage = dispatchBlock();
          if (afterLeverage) return block(afterLeverage, cand.sym);
          const ackLev = finite(ack?.leverage);
          if (ackLev !== null && ackLev === tryLev && ackLev >= levFloor && ackLev <= wantLev) {
            lev = ackLev; levAckVal = ackLev; levAckConfirmed = true; levYaz(cand.sym, lev); break;
          }
        }
      } else if (commanderPermit) {
        const positions = posPre;
        if (!Array.isArray(positions) || positions.some(r => r?.symbol !== cand.sym || r.positionAmt == null
          || r.positionAmt === '' || Number(r.positionAmt) !== 0)) return block('SPARTACUS_COMMANDER_POSITION_UNCONFIRMED', cand.sym);
        const beforeLeverage = dispatchBlock();
        if (beforeLeverage) return block(beforeLeverage,cand.sym);
        const exact = await entryRequest('POST','/fapi/v1/leverage',{symbol:cand.sym,leverage:String(wantLev)}).catch(()=>null);
        const afterLeverage = dispatchBlock();
        if (afterLeverage) return block(afterLeverage,cand.sym);
        if (finite(exact?.leverage) === wantLev) { lev = wantLev; levAckVal = wantLev; levAckConfirmed = true; levYaz(cand.sym, lev); }
      } else { lev = await setLeverageSafe(cand.sym, wantLev); if (lev) { levAckVal = lev; levAckConfirmed = true; } }
      if (isTop3Cand && lev && lev < levFloor) lev = null; // R2544.274: 10x (ya da coinin Binance sınırı) altına düşülmez
      if (isTop6 && lev !== wantLev) lev = null; // R2544.320: TOP6-MODEL yalnız planlanan kaldıraçla girer
      if (!lev) return block('SPARTACUS_LEVERAGE_REJECTED', cand.sym);
      const notional = marjQ * lev;
      const liqOk = liquidityCheck({ bid: book?.bid, ask: book?.ask, bq: book?.bq, aq: book?.aq, l2DepthUsd, notional, cfg });
      if (!liqOk.ok) return block(liqOk.reason, cand.sym, liqOk);

      const L = cand.side === 'LONG', refPx = L ? book.ask : book.bid;
      const qty = floorStep(notional / refPx, f.lotStep);
      if (!(qty > 0) || qty < f.minQty || (f.maxQty && qty > f.maxQty) || qty * refPx < f.minNotional) return block('SPARTACUS_QTY_INVALID', cand.sym);
      if (mode === 'TEST') { try { await topUp(marjQ); } catch {} }

      const hm = hmPre, id = 'sp' + crypto.randomBytes(6).toString('hex');
      const beforeOrder = commanderPermit ? dispatchBlock() : null;
      if (beforeOrder) return block(beforeOrder,cand.sym);
      if (signalExpired()) {
        return block('SPARTACUS_CLOSED_15M_STALE', cand.sym, { side: cand.side, setup: cand.setup, signalClosedAt });
      }
      const useLimit = (entryStyle || cfg.entryMode) === 'SMART_LIMIT';
      const capBps = useLimit ? computeMicropriceSignal(book, cand.side).recommendedIocCapBps : 8;
      const limitPx = useLimit ? tickPx(L ? book.ask * (1 + capBps / 1e4) : book.bid * (1 - capBps / 1e4), f.tickSize, L ? 'up' : 'down') : null;
      if (commanderPermit) {
        // R2544.313 KOVALAMA FRENİ: taker kalanı P0'ın (bu defterdeki taker fiyatı) kötü tarafına dolmaz. IOC tavanı = P0; hiç dolmazsa fren listesi.
        const frenAcik = cfg.kovalamaFreni !== false;
        const ilkP0 = finite(cand.fren?.p0); // fren yeniden girişi: tavan ilk P0'ı hiçbir zaman aşmaz
        const frenTavan = frenAcik ? tickPx(ilkP0 > 0 ? (L ? Math.min(refPx, ilkP0) : Math.max(refPx, ilkP0)) : refPx, f.tickSize, L ? 'down' : 'up') : null;
        const fillType = useLimit || frenAcik ? 'LIMIT' : 'MARKET';
        const clientOrderId = (useLimit || frenAcik ? 'SPL' : 'SPM') + id;
        const pending = { cand, refPx, t0, dispatchAt: clock(), hm, id, mode, lev, f, liqOk, committee, driftBps, evInfo, jev,
          micro, derivatives, goxel, fillType, qty, planQty: qty, clientOrderId, marginQuote: marjQ, // R2544.317 planQty: maker p.qty'yi küçültür, plan ayrı saklanır
          levMeta: { planLeverage: cand.kaymaPayi?.eskiLev ?? cand.safeLev ?? cand.appliedGate?.plannedLeverage ?? wantLev, requestedLeverage: wantLev, ackLev: levAckVal, ackConfirmed: levAckConfirmed },
          ...(frenAcik ? { fren: { p0: refPx, tavan: frenTavan, planQty: qty } } : {}) };
        // R2544.311 ALG-1: önce yalnız-bekleyen emir; ancak canlı arena onayının
        // kalan ömrü < 11,5 sn ise 3 sn pasif maker beklemesi atlanıp P0 IOC anında gider.
        const arenaRemMs = Number.isFinite(commanderPermit?.arenaAt)
          ? (commanderPermit.arenaAt + MAX_ARENA_TRIGGER_AGE_MS) - clock()
          : Infinity;
        if (cfg.makerGiris !== false && arenaRemMs >= 11500) {
          const mk = await makerGirisi(pending, book, dispatchBlock, creds, signalClosedAt !== null ? signalClosedAt + 1 + FRAME_MS['15m'] : null);
          if (mk.sonuc) return mk.sonuc;
          if (mk.book) book = mk.book;
          // Maker beklerken fiyat kaçtıysa taker kovalamaz: tarama öncesindeki kayma kapısı taze defterle yeniden uygulanır.
          const kayma = mk.taze ? kaymaKapisi(cand, book) : null;
          if (kayma) {
            if (finite(pending.maker?.executedQty) > 0) return await makerTekKayit(pending, creds);
            releasePending(pending); return block('SPARTACUS_PRICE_DRIFT_STALE', cand.sym, { side: cand.side, setup: cand.setup, scanPx: cand.px, sonra: 'MAKER', ...kayma });
          }
        }
        if (pending.maker) {
          const takerBlock = dispatchBlock();
          if (takerBlock) {
            if (finite(pending.maker.executedQty) > 0) return await makerTekKayit(pending, creds);
            releasePending(pending); return block(takerBlock, cand.sym);
          }
        }
        if (pending.maker) pending.dispatchAt = clock(); // taker gönderim zamanı: 'emir yok' penceresi (45 sn) bundan sayılır
        const capT = pending.maker && useLimit ? computeMicropriceSignal(book, cand.side).recommendedIocCapBps : capBps;
        const limitPxT = pending.maker && useLimit ? tickPx(L ? book.ask * (1 + capT / 1e4) : book.bid * (1 - capT / 1e4), f.tickSize, L ? 'up' : 'down') : limitPx;
        // R2544.313: fren açıkken tavan P0 (akıllı limit tavanı daha sıkıysa o) → defterde P0'ın ötesine yürünmez.
        const tavanPx = frenAcik ? (useLimit ? (L ? Math.min(limitPxT, frenTavan) : Math.max(limitPxT, frenTavan)) : frenTavan) : limitPxT;
        const params = {
          symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? cand.side : 'BOTH',
          type: fillType, quantity: String(pending.qty), newClientOrderId: clientOrderId, newOrderRespType: 'RESULT',
          ...(useLimit || frenAcik ? { timeInForce: 'IOC', price: String(tavanPx) } : {})
        };
        const emirSonucu = await sendCommanderOrder(pending, params, entryRequest, dispatchBlock, creds);
        if (frenAcik) frenSonuc(pending, emirSonucu, book);
        if (emirSonucu?.ok && emirSonucu.id) { // R2544.317 TAM MARJ: kısmi dolumda eksik kısım beklemeden tamamlanır
          const lt = lots.get(emirSonucu.id);
          if (lt && tamMarjGerekli(lt)) await tamMarjTamamla(lt, 'GIRIS').catch(e => { lastError = 'spTamMarj: ' + String(e?.message || e).slice(0, 80); });
        }
        return emirSonucu;
      }
      let entry = null, fillType = 'MARKET';

      if (useLimit) {
        // R2544.219 FIX: IOC limit at bid/ask never fills; cap slippage at +8 bps across the spread so it fills immediately WITHOUT runaway market slippage!
        try {
          entry = await entryRequest('POST', '/fapi/v1/order', {
            symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? cand.side : 'BOTH',
            type: 'LIMIT', timeInForce: 'IOC', price: String(limitPx), quantity: String(qty),
            newClientOrderId: 'SPL' + id, newOrderRespType: 'RESULT'
          });
          if (finite(entry?.executedQty) > 0) fillType = 'LIMIT';
        } catch {}
      }
      if (!(finite(entry?.executedQty) > 0)) {
        // Akıllı limit dolmadıysa ve piyasa seçildiyse (veya fallback izni varsa)
        if (useLimit && entryStyle !== 'MARKET_NOW') return block('SPARTACUS_LIMIT_UNFILLED', cand.sym);
        try {
          entry = await entryRequest('POST', '/fapi/v1/order', {
            symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? cand.side : 'BOTH',
            type: 'MARKET', quantity: String(qty), newClientOrderId: 'SPM' + id, newOrderRespType: 'RESULT'
          });
          fillType = 'MARKET';
        } catch (e) {
          lastError = String(e?.message || e).slice(0, 120);
          return block('SPARTACUS_ENTRY_REJECTED', cand.sym, lastError);
        }
      }

      return await recordEntryFill({ cand, entry, refPx, t0, hm, id, mode, lev, f, liqOk, committee, driftBps, evInfo, jev, micro, derivatives, goxel, fillType, creds, marginQuote: marjQ, planQty: qty, levMeta: { planLeverage: cand.kaymaPayi?.eskiLev ?? cand.safeLev ?? cand.appliedGate?.plannedLeverage ?? wantLev, requestedLeverage: wantLev, ackLev: levAckVal, ackConfirmed: levAckConfirmed } });
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); return block('SPARTACUS_OPEN_ERROR', cand.sym, lastError); }
    finally { inflight.delete(cand.sym); inflightNonTop3.delete(cand.sym); commanderInflight.delete(cand.sym); if (isTop6) top6Inflight.delete(cand.sym); ateslemeInflight.delete(cand.sym); }
  }

  // Güvenli stop taşıma: ÖNCE yeni stop, onaylanırsa eski stop iptal; asla genişlemez!
  async function moveStop(l, wantPx, phase, reason) {
    const actor = reason === 'JEV_TIGHTEN' ? 'JEV_MODEL' : 'LOCAL_PROTECTION';
    const prevStop = numOrNull(l?.stopPx);
    const reqRaw = numOrNull(wantPx);
    const finishSkip = (skipReason, calcPx = null, extra = {}) => {
      recordStopReq(l, { actor, reason, phase, previousStopPx: prevStop, requestedRawPx: reqRaw, calculatedStopPx: calcPx, applied: false, exchangeConfirmed: false, outcomeReason: skipReason });
      return { ok: false, applied: false, exchangeConfirmed: false, reason: skipReason, previousStopPx: prevStop, requestedRawPx: reqRaw, calculatedStopPx: calcPx, algoId: null, ...extra };
    };
    if (!l || l.status !== 'OPEN' || !(wantPx > 0)) return finishSkip('STOP_MOVE_INVALID');
    const L = l.side === 'LONG', tick = finite(l.tickSize) || (await symInfo(l.sym))?.tickSize;
    let px = tick > 0 ? tickPx(wantPx, tick, L ? 'down' : 'up') : r4(wantPx);
    if (!(px > 0)) return finishSkip('STOP_MOVE_TICK_INVALID');
    if (L ? px <= l.stopPx : px >= l.stopPx) return finishSkip('STOP_NOT_TIGHTER', px);
    const refPx = finite(l.curPx) > 0 ? finite(l.curPx) : l.entryPrice;
    if (L ? px >= refPx * (1 - TRAIL.curRoomPct) : px <= refPx * (1 + TRAIL.curRoomPct)) return finishSkip('STOP_TOO_CLOSE_TO_PRICE', px);
    const nowMs = clock();
    const obsMarkPx = (l.liquidation?.available === true && finite(l.liquidation?.markPrice) > 0
      && finite(l.liquidation?.observedAt) > 0 && nowMs >= l.liquidation.observedAt && nowMs - l.liquidation.observedAt <= 3500)
      ? finite(l.liquidation.markPrice) : null;
    if (obsMarkPx !== null) {
      const markBound = L ? obsMarkPx * (1 - TRAIL.curRoomPct * 1.2) : obsMarkPx * (1 + TRAIL.curRoomPct * 1.2);
      if (L ? px >= markBound : px <= markBound) {
        const clamped = tick > 0 ? tickPx(markBound, tick, L ? 'down' : 'up') : r4(markBound);
        const beFloor = Math.max(TRAIL.beFeeBuf, (l.slPct || 0.01) * TRAIL.beSlFrac);
        const minPhasePx = (phase === 'BASABAS' || phase === 'IZ_SUREN')
          ? (L ? l.entryPrice * (1 + beFloor) : l.entryPrice * (1 - beFloor))
          : null;
        if (!(clamped > 0) || (L ? clamped <= l.stopPx : clamped >= l.stopPx) || (minPhasePx !== null && (L ? clamped < minPhasePx : clamped > minPhasePx))) {
          return finishSkip('STOP_WAIT_MARK_SYNC', clamped > 0 ? clamped : px);
        }
        px = clamped;
        telemetry.stopMoveMarkClamps++;
      }
    }
    const creds = credentials(); if (!credentialsReady(creds)) return finishSkip('BINANCE_CREDENTIALS_REQUIRED', px);
    const nextIdx = (l.stopMoves || 0) + 1, oldAlgo = l.stopAlgoId;
    const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.qty, triggerPrice: px, clientAlgoId: 'SPS' + l.id + 'm' + nextIdx, credentials: creds });
    if (!ns || !ns.ok) {
      const exCode = Number(ns?.exchangeError?.code);
      if (exCode === -2021) {
        const inProfitStop = L ? px >= l.entryPrice * (1 + TRAIL.beFeeBuf * 0.5) : px <= l.entryPrice * (1 - TRAIL.beFeeBuf * 0.5);
        if (inProfitStop && typeof transport?._fetchJson === 'function') {
          const closed = await closeLot(l, 'KAR_STOPU').catch(() => null);
          if (closed?.ok) {
            telemetry.stopImmediateCloses++;
            recordStopReq(l, { actor, reason, phase: 'KAR_STOPU', previousStopPx: prevStop, requestedRawPx: reqRaw, calculatedStopPx: px, applied: true, exchangeConfirmed: true, outcomeReason: 'CLOSED_IMMEDIATE_KAR_STOPU' });
            return { ok: true, applied: true, exchangeConfirmed: true, closedImmediate: true, phase: 'KAR_STOPU', previousStopPx: prevStop, requestedRawPx: reqRaw, calculatedStopPx: px };
          }
        }
        if (l.stopAlgoId !== null && l.stopAlgoId !== undefined) {
          return finishSkip('STOP_IMMEDIATE_TRIGGER_SKIPPED', px, { exchangeCode: -2021 });
        }
      }
      lastError = 'spStopMove: ' + String(ns?.reason || 'FAILED').slice(0, 80);
      return finishSkip(ns?.reason || 'STOP_MOVE_FAILED', px);
    }
    // R2544.358: yeni stop borsaya giderken işlem kapanmaya başladıysa yeni stop geri alınır (yoksa sahipsiz kalıp sonraki işlemi vurabilir).
    if (l.status !== 'OPEN') {
      if (ns.algoId != null && ns.algoId !== oldAlgo) await transport.cancelAlgoOrder({ algoId: ns.algoId, credentials: creds }).catch(() => null);
      bump('stopSahipsizKalmadi'); return finishSkip('LOT_CLOSING_DURING_STOP_MOVE', px);
    }
    l.stopAlgoId = ns.algoId; // eski stop iptal edilirken kapanış başlarsa yeni stopun kimliği bilinsin
    if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
    const oldPx = l.stopPx; l.stopPx = px; l.stopPhase = phase || l.stopPhase; l.stopMoves = nextIdx; l.lastMoveAt = clock(); telemetry.stopMoves++;
    r350.recordStopAuditEvent(l, 'stopAlgoParams', { algoId: ns.algoId, clientAlgoId: 'SPS' + l.id + 'm' + nextIdx, triggerPrice: px, quantity: l.qty, workingType: 'MARK_PRICE', priceProtect: true, now: l.lastMoveAt });
    if (!Array.isArray(l.stopHistory)) l.stopHistory = [];
    l.stopHistory.push({ at: l.lastMoveAt, actor, from: oldPx, to: px, phase: l.stopPhase, reason: reason || null, bestR: r2((l.bestPct || 0) / (l.slPct || 0.01)) });
    if (l.stopHistory.length > 8) l.stopHistory = l.stopHistory.slice(-8);
    recordStopReq(l, { actor, reason, phase: l.stopPhase, previousStopPx: oldPx, requestedRawPx: reqRaw, calculatedStopPx: px, applied: true, exchangeConfirmed: ns.ok === true, outcomeReason: 'MOVED', algoId: ns.algoId ?? null });
    saveOpen();
    journal('SPARTACUS_STOP_TASINDI', l.sym, { id: l.id, mode: l.mode, side: l.side, from: oldPx, to: px, phase: l.stopPhase, reason, bestR: r2((l.bestPct || 0) / l.slPct) });
    return { ok: true, applied: true, exchangeConfirmed: ns.ok === true, stopPx: px, previousStopPx: oldPx, requestedRawPx: reqRaw, calculatedStopPx: px, phase: l.stopPhase, algoId: ns.algoId, previousAlgoId: oldAlgo, acknowledged: ns.ok === true };
  }

  // Kısmi kâr alma (kalan lot yeni miktarda stopla korunmaya devam eder)
  // ---------- R2544.317 TAM MARJ ----------
    // Stop is already acknowledged at full quantity before any slow price query.
  function resolveBasis349(l,cost,source){
    const p=l.pendingBasis349;
    if(!p||l.status!=='OPEN'||!(cost>0)||l.origQty!==p.totalQty)return false;
    if(p.next){
      l.pendingBasis349={...p.next,baseCost:p.baseCost+cost,totalQty:p.totalQty};
      saveOpen();return false;
    }
    if(!r349.rebase(l,p.baseCost+cost,clock()))return false;
    const line=l.tamMarj?.log?.find(v=>String(v.orderId)===p.orderId);
    if(line){line.px=cost/p.qty;line.priceSource349=source;}
    l.basis349={source,at:clock(),orderId:p.orderId,cost,qty:p.qty};
    delete l.pendingBasis349;
    if(l.roiAvci&&Array.isArray(l.roiAvci.kademeler))l.roiAvci=roiAvciLib.dolumdanYenidenHesapla(l.roiAvci,{side:l.side,entryPx:l.entryPrice,lev:l.leverage,stopPx:l.stopPx});
    return true;
  }
  function bump(k){telemetry[k]=(telemetry[k]||0)+1}
  const basisReads349=new Set();
  async function recoverBasis349(l){
    const p=l.pendingBasis349;
    if(!p||l.status!=='OPEN'||basisReads349.has(l.id)||clock()<p.nextAt)return;
    const creds=credentials();if(!credentialsReady(creds))return;
    basisReads349.add(l.id);
    try{
      p.nextAt=clock()+Math.min(30000,1000*2**Math.min(5,p.tries++));
      const params={symbol:l.sym,orderId:p.orderId};
      let cost=null,src='ORDER_TRADES';
      if(/^\d+$/.test(p.orderId)){
        const rows=await signedOrderQuery('/fapi/v1/userTrades',params,creds).catch(()=>null);
        cost=r349.fills(rows,p);
      }
      if(!cost&&p.cid&&l.pendingBasis349===p&&l.status==='OPEN'){
        const q=await tamMarjSorgu(l,p.cid,creds);
        if(!p.orderId&&q?.row?.orderId!=null&&q.row.clientOrderId===p.cid){
          p.orderId=String(q.row.orderId);
          l.entryOrderIds=[...new Set([...(l.entryOrderIds||[l.entryOrderId]).filter(Boolean),p.orderId])];
        }
        cost=r349.quote(q?.row,p);src='ORDER_RECHECK';
      }
      if(l.pendingBasis349===p&&resolveBasis349(l,cost,src)){
        saveOpen();bump('basisRecovered349');
      }
    }finally{basisReads349.delete(l.id)}
    if(p.next&&l.pendingBasis349&&l.pendingBasis349!==p)return recoverBasis349(l);
  }
  const tamMarjCalisan = new Set(); // lot başına tek yürütme (giriş sonrası çağrı ile yönetim döngüsü yarışmaz)
  function tamMarjEksik(l) {
    const step = isNum(l?.lotStep) && l.lotStep > 0 ? l.lotStep : 0.001;
    if (!(isNum(l?.planQty) && l.planQty > 0 && isNum(l?.qty) && l.qty > 0)) return 0;
    return floorStep(l.planQty - l.qty + step * 1e-6, step) || 0;
  }
  function tamMarjGerekli(l, now = clock()) {
    if(l?.entryBasisVerified===false)return false;
    if (!l || l.status !== 'OPEN' || !(isNum(l.planQty) && l.planQty > 0)) return false;
    const t = l.tamMarj && typeof l.tamMarj === 'object' ? l.tamMarj : null;
    if (t && (t.bitti || t.belirsiz)) return false;
    if (t?.bekleyenCid) return true; // gönderilmiş emrin sonucu netleşmeli (pencere/aşama ne olursa olsun)
    if ((l.stopMoves || 0) > 0 || l.partialDone || (l.roiAvci && (l.roiAvci.adim || 0) > 0)) return false;
    if (!(isNum(l.openedAt) && now - l.openedAt <= TAM_MARJ.pencereMs)) return false;
    const e = tamMarjEksik(l);
    return e > 0 && e >= (isNum(l.minQty) ? l.minQty : 0);
  }
  async function tamMarjSorgu(l, cid, creds) {
    const q = await checkedOrderQuery('/fapi/v1/order', { symbol: l.sym, origClientOrderId: cid }, creds).catch(() => ({ row: null }));
    if (q?.absent) return { absent: true };
    const row = q?.row;
    const ex = row && row.executedQty != null && row.executedQty !== '' ? Number(row.executedQty) : NaN;
    if (row && ['FILLED', 'PARTIALLY_FILLED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'CANCELED', 'REJECTED'].includes(row.status) && Number.isFinite(ex) && ex >= 0) return { row };
    return { unknown: true };
  }
  async function tamMarjPozisyon(l, creds) { // borsadaki pozisyon (yön işaretli; LONG +, SHORT +). Okunamazsa null.
    const rows = await signedOrderQuery('/fapi/v3/positionRisk', { symbol: l.sym }, creds).catch(() => null);
    if (!Array.isArray(rows)) return null;
    const row = rows.find(r => r.symbol === l.sym && r.positionSide === (l.hedge ? l.side : 'BOTH'));
    if (!row) return rows.length === 0 ? 0 : null;
    const amt = row.positionAmt == null || row.positionAmt === '' ? NaN : Number(row.positionAmt);
    return Number.isFinite(amt) ? (l.side === 'LONG' ? 1 : -1) * amt : null;
  }
  async function tamMarjTamamla(l, kaynak = 'YONETIM') {
    if (!l || tamMarjCalisan.has(l.id)) return null;
    tamMarjCalisan.add(l.id);
    try {
      const now = clock(), L = l.side === 'LONG';
      if (!l.tamMarj || typeof l.tamMarj !== 'object') l.tamMarj = { surum: TAM_MARJ.surum, planQty: l.planQty, ilkQty: l.qty, ilkOran: r4(l.qty / l.planQty), deneme: 0, dolan: 0, log: [] };
      const t = l.tamMarj;
      if (t.bitti || t.belirsiz) return null;
      const creds = credentials(); if (!credentialsReady(creds)) return { ok: false, reason: 'BINANCE_CREDENTIALS_REQUIRED' };
      let row = null, istenen = isNum(t.bekleyenQty) ? t.bekleyenQty : null;
      if (t.bekleyenCid) {
        // Önceki gönderimin cevabı kayboldu (zaman aşımı / yeniden başlatma): aynı kimlikle sorgulanır, körlemesine yeniden gönderilmez.
        const q = await tamMarjSorgu(l, t.bekleyenCid, creds);
        if (q.absent) { t.bekleyenCid = null; t.bekleyenQty = null; saveOpen(); return { ok: false, reason: 'TAM_MARJ_EMIR_YOK' }; }
        if (!q.row) return { ok: false, reason: 'TAM_MARJ_BELIRSIZ_BEKLE' };
        row = q.row;
      } else {
        if (isNum(t.sonDenemeAt) && now - t.sonDenemeAt < TAM_MARJ.tekrarMs) return null;
        if ((t.deneme || 0) >= TAM_MARJ.enCokDeneme) { t.bitti = true; t.neden = 'DENEME_SINIRI'; saveOpen(); return null; }
        const eksik = tamMarjEksik(l);
        if (!(eksik > 0) || eksik < (isNum(l.minQty) ? l.minQty : 0)) { t.bitti = true; t.neden = 'TAMAM'; saveOpen(); return null; }
        let b = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
        if (!(isNum(b?.bid) && b.bid > 0 && isNum(b?.ask) && b.ask >= b.bid) || !(isNum(b?.ageMs) && b.ageMs <= 1500)) {
          b = typeof fetchBook === 'function' ? await fetchBook(l.sym, { fresh: true, position: true }).catch(() => null) : null;
        }
        const bid = isNum(b?.bid) ? b.bid : null, ask = isNum(b?.ask) ? b.ask : null;
        if (!(bid > 0 && ask >= bid)) return { ok: false, reason: 'TAM_MARJ_DEFTER_YOK' };
        const px = L ? ask : bid;
        const p0 = isNum(l.signalPx) && l.signalPx > 0 ? l.signalPx : l.entryPrice;
        const stop0 = isNum(l.initialStopPx) && l.initialStopPx > 0 ? l.initialStopPx : l.stopPx;
        const R1 = Math.abs(p0 - stop0);
        t.sonDenemeAt = now;
        if (!(R1 > 0)) { t.bitti = true; t.neden = 'PLAN_YOK'; saveOpen(); return null; }
        if (L ? px <= stop0 : px >= stop0) return { ok: false, reason: 'TAM_MARJ_STOP_BOLGESI' };
        if (eksik * px < (isNum(l.minNotional) && l.minNotional > 0 ? l.minNotional : 5)) { t.bitti = true; t.neden = 'MIN_NOTIONAL'; saveOpen(); return null; }
        const kovR = r4((L ? px - p0 : p0 - px) / R1);
        if (kovR > TAM_MARJ.kovalamaR) {
          t.bekliyor = { kovR, px, at: now }; telemetry.tamMarjBekleme = (telemetry.tamMarjBekleme || 0) + 1; saveOpen();
          return { ok: false, reason: 'TAM_MARJ_KOVALAMA_BEKLE', kovR };
        }
        // Borsadaki pozisyon lotla aynı olmalı: stop az önce çalıştıysa ya da başka bir emir pozisyonu değiştirdiyse stopsuz miktar açılmaz.
        const posNow = await tamMarjPozisyon(l, creds);
        if (posNow === null) return { ok: false, reason: 'TAM_MARJ_POZISYON_OKUNAMADI' };
        if (Math.abs(posNow - l.qty) > (isNum(l.lotStep) ? l.lotStep : 0.001) / 2) {
          t.bitti = true; t.neden = 'POZISYON_UYUSMUYOR'; t.pozisyon = posNow; saveOpen();
          journal('SPARTACUS_TAM_MARJ_POZISYON', l.sym, { id: l.id, mode: l.mode, lotQty: l.qty, pozisyon: posNow });
          return { ok: false, reason: 'TAM_MARJ_POZISYON_UYUSMUYOR' };
        }
        if (l.status !== 'OPEN') return { ok: false, reason: 'TAM_MARJ_LOT_KAPANDI' };
        t.deneme = (t.deneme || 0) + 1;
        const cid = 'SPT' + l.id + 'n' + t.deneme;
        t.bekleyenCid = cid; t.bekleyenQty = eksik; t.sonKovR = kovR; istenen = eksik;
        if (!saveOpen()) { t.bekleyenCid = null; t.bekleyenQty = null; return { ok: false, reason: 'TAM_MARJ_KAYIT_YOK' }; } // kurtarma kimliği diske yazılmadan emir gitmez
        try {
          row = await call('POST', '/fapi/v1/order', { symbol: l.sym, side: L ? 'BUY' : 'SELL', positionSide: l.hedge ? l.side : 'BOTH',
            type: 'MARKET', quantity: String(eksik), newClientOrderId: cid, newOrderRespType: 'RESULT' });
        } catch (e) {
          if (kesinRed(e)) {
            t.bekleyenCid = null; t.bekleyenQty = null; t.hata = String(e?.message || e).slice(0, 100); saveOpen();
            journal('SPARTACUS_TAM_MARJ_RED', l.sym, { id: l.id, mode: l.mode, eksik, hata: t.hata });
            return { ok: false, reason: 'TAM_MARJ_RED' };
          }
          return { ok: false, reason: 'TAM_MARJ_BELIRSIZ_BEKLE' }; // sonraki tik kimlikle sorgular
        }
        const ex0 = row && row.executedQty != null && row.executedQty !== '' ? Number(row.executedQty) : NaN;
        if (!(Number.isFinite(ex0) && ex0 >= 0)) { // cevapta dolum yoksa varsayılmaz: kimlikle sorgulanır
          const q = await tamMarjSorgu(l, cid, creds);
          if (!q.row) return { ok: false, reason: 'TAM_MARJ_BELIRSIZ_BEKLE' };
          row = q.row;
        }
      }
      const topUpId349=t.bekleyenCid;
      const exHam = Number(row.executedQty);
      const ex = Math.min(isNum(istenen) && istenen > 0 ? istenen : exHam, exHam);
      t.bekleyenCid = null; t.bekleyenQty = null;
      if (!(ex > 0)) { saveOpen(); journal('SPARTACUS_TAM_MARJ_DOLMADI', l.sym, { id: l.id, mode: l.mode, status: row.status ?? null }); return { ok: false, reason: 'TAM_MARJ_DOLMADI' }; }
      if (l.status !== 'OPEN') { // tamamlama sürerken lot başka yoldan kapandı (ör. JEV ÇIK): eklenen miktar sahipsiz kalmaz
        let geri = null;
        try { geri = await call('POST', '/fapi/v1/order', { symbol: l.sym, side: L ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH', type: 'MARKET', quantity: String(ex),
          ...(l.hedge ? {} : { reduceOnly: 'true' }), newClientOrderId: 'SPU' + l.id + 'k' + (t.deneme || 0), newOrderRespType: 'RESULT' }); } catch (e) { geri = { hata: String(e?.message || e).slice(0, 100) }; }
        t.bitti = true; t.neden = 'LOT_KAPANDI_GERI_ALINDI'; saveOpen();
        journal('SPARTACUS_TAM_MARJ_GERI', l.sym, { id: l.id, mode: l.mode, eklenen: ex, geri, neden: 'LOT_KAPANDI' });
        return { ok: false, reason: 'TAM_MARJ_LOT_KAPANDI' };
      }
      const yeniQty = Number((l.qty + ex).toPrecision(12));
      const details349={qty:ex,orderId:String(row.orderId??''),cid:topUpId349,sym:l.sym,side:l.side,
        baseCost:l.entryPrice*l.qty,totalQty:yeniQty,tries:0,nextAt:0};
      const cost349=r349.quote(row,details349);
      const avg=cost349?cost349/ex:null;
      // Stop önce yeni toplam miktarla aynı tetikte konur; onaylanınca eski iptal. Konamazsa eklenen miktar geri kapatılır (stopsuz miktar kalmaz).
      t.stopNo = (t.stopNo || 0) + 1;
      const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: yeniQty, triggerPrice: l.stopPx, clientAlgoId: 'SPS' + l.id + 't' + t.stopNo, credentials: creds }).catch(() => null);
      if (!ns?.ok) {
        let geri = null;
        try {
          geri = await call('POST', '/fapi/v1/order', { symbol: l.sym, side: L ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH', type: 'MARKET', quantity: String(ex),
            ...(l.hedge ? {} : { reduceOnly: 'true' }), newClientOrderId: 'SPU' + l.id + 'n' + t.stopNo, newOrderRespType: 'RESULT' });
        } catch (e) { geri = { hata: String(e?.message || e).slice(0, 100) }; }
        const geriEx = geri && geri.executedQty != null && geri.executedQty !== '' ? Number(geri.executedQty) : NaN;
        t.bitti = true; t.neden = 'STOP_KONAMADI_GERI_ALINDI'; t.log.push({ at: now, kaynak, qty: ex, px: avg, geri: Number.isFinite(geriEx) ? geriEx : null });
        if (!(Number.isFinite(geriEx) && geriEx >= ex - (l.lotStep || 0) / 2)) {
          // Geri alma doğrulanamadı: pozisyon eski stop miktarından büyük olabilir → giriş kuralıyla aynı: stopsuz lot yaşamaz, tamamı kapatılır.
          t.neden = 'STOP_KONAMADI_KAPATILDI'; l.qty = yeniQty; l.origQty = yeniQty; saveOpen();
          journal('SPARTACUS_TAM_MARJ_STOPSUZ', l.sym, { id: l.id, mode: l.mode, eklenen: ex, geri, stop: ns?.reason || null });
          await closeLot(l, 'STOP_KONAMADI').catch(() => null);
          return { ok: false, reason: 'TAM_MARJ_STOP_KONAMADI_KAPATILDI' };
        }
        saveOpen(); journal('SPARTACUS_TAM_MARJ_GERI', l.sym, { id: l.id, mode: l.mode, eklenen: ex, geri: geriEx, stop: ns?.reason || null });
        return { ok: false, reason: 'TAM_MARJ_STOP_KONAMADI' };
      }
      const oldAlgo = l.stopAlgoId;
      l.stopAlgoId = ns.algoId;
      r350.recordStopAuditEvent(l, 'stopAlgoParams', { algoId: ns.algoId, clientAlgoId: 'SPS' + l.id + 't' + t.stopNo, triggerPrice: l.stopPx, quantity: yeniQty, workingType: 'MARK_PRICE', priceProtect: true, now: clock() });
      l.qty=yeniQty;l.origQty=yeniQty;l.entryBasisVerified=false;l.pendingBasis349=details349;
      if (row.orderId != null) {
        const ids = Array.isArray(l.entryOrderIds) && l.entryOrderIds.length ? l.entryOrderIds.map(String) : (l.entryOrderId != null ? [String(l.entryOrderId)] : []);
        l.entryOrderIds = [...new Set([...ids, String(row.orderId)])]; // kapanış ve kısmi kâr doğrulaması tamamlama dolumunun komisyonunu da sayar
      }
      // ROI geometry follows confirmed price only.
      t.dolan = Number(((t.dolan || 0) + ex).toPrecision(12)); t.oran = r4(yeniQty / l.planQty); t.bekliyor = null;
      t.log.push({ at: now, kaynak, qty: ex, px: avg, kovR: t.sonKovR ?? null, orderId: row.orderId == null ? null : String(row.orderId) });
      resolveBasis349(l,cost349,Number(row.cumQuote)>0?'CUM_QUOTE':'ORDER_AVERAGE');
      const kalan = tamMarjEksik(l);
      if (!(kalan > 0) || kalan < (isNum(l.minQty) ? l.minQty : 0)) { t.bitti = true; t.neden = 'TAMAM'; }
      telemetry.tamMarjDolan = (telemetry.tamMarjDolan || 0) + 1;
      saveOpen();
      if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
      if(l.pendingBasis349)await recoverBasis349(l).catch(()=>bump('basisReadError349'));
      pushDecision({ at: clock(), sym: l.sym, side: l.side, setup: l.setup, lane: l.lane, action: 'TAM_MARJ', reason: `tam marj: +${ex} adet (${kaynak}), oran %${Math.round((t.oran || 0) * 100)}` });
      journal('SPARTACUS_TAM_MARJ', l.sym, { id: l.id, mode: l.mode, side: l.side, kaynak, eklenen: ex, px: avg, qty: yeniQty, planQty: l.planQty, oran: t.oran, entry:l.entryBasisVerified?l.entryPrice:null, kovR: t.sonKovR ?? null });
      return { ok: true, eklenen: ex, qty: yeniQty, entryPrice:l.entryBasisVerified?l.entryPrice:null, oran: t.oran };
    } finally { tamMarjCalisan.delete(l.id); }
  }
  // R2544.358: kısmi satış borsaya yoldayken ikinci bir satış ya da bekçi kapanışı gönderilmez (miktar eski kalır, emir reddedilir).
  async function partialTakeProfit(l, reason = 'JEV_PARTIAL') {
    if (l && kismiYolda.has(l.id)) return { ok: false, reason: 'PARTIAL_IN_FLIGHT' };
    if (l) kismiYolda.add(l.id);
    try { return await kismiSat(l, reason); } finally { if (l) kismiYolda.delete(l.id); }
  }
  async function kismiSat(l, reason) {
    if(l.entryBasisVerified===false||tamMarjCalisan.has(l.id))return {ok:false,reason:'BASIS_PENDING'};
    if (!l || l.status !== 'OPEN' || l.partialDone) return { ok: false, reason: 'PARTIAL_NOT_ELIGIBLE' };
    const baseFrac = l.top3Arena ? TOP3_TRAIL.partialFrac : TRAIL.partialFrac;
    let frac = baseFrac;
    // R2544.358: yarı satış karnesi için bekçilerin satış ANINDAKİ sözü (emir cevabından önce) yazılır; satışı değiştirmez.
    const yariSoz = reason === 'ERKEN_KISMI_KAR' ? zirveBekcisi.oku(l.id) : null, yariBekci = !yariSoz ? null : yariSoz.durum === 'NEFES' ? 'SURUYOR' : yariSoz.net >= 0.2 ? 'DONUYOR' : 'KARARSIZ';
    if (reason === 'HIZ_TUKENISI_KISMI_KAR') {
      frac = 0.45;
    } else if (reason === 'ERKEN_KISMI_KAR') { // R2544.327 B
      // Snapshot the evidence before reduction. No blocking network wait in a protection path.
      try {
        const at=clock(),snap=typeof streamSnapshotOf==='function'?streamSnapshotOf(l.sym):null;
        const kg=kartalGoz({symbol:l.sym,now:at,stream:snap,verifiedBook:currentPositionPrice(l,at)?{symbol:l.sym,...l.quoteEvidence?.last}:null});
        l.earlyEvidence347=r347.continuation(l.side,kg,at);
      } catch { l.earlyEvidence347=r347.continuation(l.side,null,clock()); }
      frac = R327.erkenKismiFrac;
    } else if (reason === 'OTO_KISMI_KAR') {
      const snapNow = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
      const w30 = snapNow?.orderFlow?.windows?.['30s'];
      const br30 = (w30?.trades >= 20 && w30?.coverageMs >= 24000 && Number.isFinite(snapNow?.cvdAsOf) && clock() - snapNow.cvdAsOf <= 5000)
        ? numOrNull(w30.buyRatio)
        : null;
      const strongAlignedFlow = br30 !== null && (l.side === 'LONG' ? br30 >= 0.58 : br30 <= 0.42);
      if (strongAlignedFlow) frac = 0.28;
    }
    const partQty = floorStep(l.qty * frac, l.lotStep || 0.001);
    const remQty = floorStep(l.qty - (partQty || 0), l.lotStep || 0.001);
    if (!(partQty > 0) || !(remQty > 0) || remQty < (l.minQty || 0)) return { ok: false, reason: 'PARTIAL_QTY_TOO_SMALL' };
    let partialOrder=null;
    try {
      const ack=await call('POST', '/fapi/v1/order', {
        symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH',
        type: 'MARKET', quantity: String(partQty), ...(l.hedge ? {} : { reduceOnly: 'true' }),
        newClientOrderId: 'SPP' + l.id, newOrderRespType: 'RESULT'
      });
      partialOrder={orderId:ack?.orderId??null,clientOrderId:ack?.clientOrderId||'SPP'+l.id,status:ack?.status??null,executedQty:ack?.executedQty??null,avgPrice:ack?.avgPrice??null,updateTime:ack?.updateTime??null};
    } catch (e) { return { ok: false, reason: String(e?.message || e).slice(0, 100) }; }
    l.partialOrder={...partialOrder,reason,requestedQty:partQty,recordedAt:clock()};
    if (reason === 'ERKEN_KISMI_KAR') l.erkenKismi = { surum: R327.surum, frac: R327.erkenKismiFrac, bestR: r2((l.bestPct || 0) / (l.slPct || 1)), curR: r2((l.curPct || 0) / (l.slPct || 1)), at: clock(), bekci: yariBekci };
    l.qty = remQty; l.partialDone = true; telemetry.partialTps++;
    saveOpen(); // Preserve the exact partial order before any stop update/restart.
    // Kalan miktar için güvenli başa baş stop güncelle (volatilite tamponlu)
    const L = l.side === 'LONG', beBuf = Math.max(TRAIL.beFeeBuf, (l.slPct || 0.01) * TRAIL.beSlFrac);
    const bePx = L ? l.entryPrice * (1 + beBuf) : l.entryPrice * (1 - beBuf);
    const stopUpdate=await moveStop(l, bePx, 'BASABAS', reason).catch(() => ({ok:false,reason:'STOP_UPDATE_EXCEPTION'}));
    let qtySyncOk = Boolean(stopUpdate?.ok), qtySyncReason = stopUpdate?.ok ? 'MOVED_TO_BE_WITH_NEW_QTY' : null;
    if (!stopUpdate?.ok && l.stopAlgoId != null && isNum(l.stopPx) && l.stopPx > 0 && transport && typeof transport.placeRunnerStop === 'function') {
      const creds = credentials();
      if (credentialsReady(creds)) {
        const nextIdx = (l.stopMoves || 0) + 1, oldAlgo = l.stopAlgoId;
        const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.qty, triggerPrice: l.stopPx, clientAlgoId: 'SPS' + l.id + 'p' + nextIdx, credentials: creds }).catch(() => null);
        if (ns?.ok) {
          if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
          l.stopAlgoId = ns.algoId; l.stopMoves = nextIdx;
          r350.recordStopAuditEvent(l, 'stopAlgoParams', { algoId: ns.algoId, clientAlgoId: 'SPS' + l.id + 'p' + nextIdx, triggerPrice: l.stopPx, quantity: l.qty, workingType: 'MARK_PRICE', priceProtect: true, now: clock() });
          qtySyncOk = true; qtySyncReason = 'EXISTING_STOP_QTY_SYNCED_TO_REM_QTY';
        } else {
          qtySyncReason = ns?.reason || 'STOP_QTY_SYNC_FAILED_OLD_STOP_KEPT';
        }
      } else {
        qtySyncReason = 'NO_CREDENTIALS_OLD_STOP_KEPT';
      }
      l.pendingPostPartialBe = { at: clock(), wantPx: bePx, reason, lastFailReason: stopUpdate?.reason || null };
    } else if (stopUpdate?.ok) {
      delete l.pendingPostPartialBe;
    }
    l.partialProtectionAudit = {
      partialAt: clock(), closedQty: partQty, remQty,
      beMoveApplied: Boolean(stopUpdate?.ok), beMoveReason: stopUpdate?.reason || null,
      stopQtySyncedToRemQty: qtySyncOk, stopQtySyncReason: qtySyncReason,
      activeStopAlgoId: l.stopAlgoId ?? null, activeStopPx: numOrNull(l.stopPx),
      reduceOnlyExchangeProtected: l.stopAlgoId != null
    };
    saveOpen();
    journal('SPARTACUS_KISMI_KAR', l.sym, { id: l.id, mode: l.mode, side: l.side, closedQty: partQty, remQty, reason, order: l.partialOrder, protection: l.partialProtectionAudit });
    return { ok: true, closedQty: partQty, requestedQty:partQty,executedQty:partialOrder.executedQty==null?null:finite(partialOrder.executedQty),
      quantityVerified:partialOrder.status==='FILLED'&&finite(partialOrder.executedQty)===partQty,remQty,order:partialOrder,stopUpdate,partialProtectionAudit:l.partialProtectionAudit };
  }

  // R2544.316 ROI AVCI merdiveni: lot başına yürütme kilidi, kilitStopPct kalıcı stop tekrarı, belirsiz executedQty=0 koruması ve kademeDolum kısmi tamamlama.
  async function roiYonet(l) {
    if (!l || l.status !== 'OPEN' || !l.roiAvci || !currentPositionPrice(l, clock())) return null;
    if (roiCalisan.has(l.id)) return null;
    roiCalisan.add(l.id);
    try {
      const now = clock(), r = l.roiAvci;
      const L = l.side === 'LONG', d = L ? 1 : -1, step = l.lotStep || 0.001, minQ = l.minQty || step, ep = l.entryPrice;
      // 1) Önceki kademede dolum olup stop taşıması başarısız kaldıysa, yeni kademe beklemeden kilitli stopu yeniden dene.
      if (isNum(r.kilitStopPct)) {
        const kilitWant = ep * (1 + d * r.kilitStopPct), tol = Math.max(1e-8, (l.tickSize || 1e-6) * 1.1);
        const kilitEksik = L ? !(isNum(l.stopPx) && l.stopPx >= kilitWant - tol) : !(isNum(l.stopPx) && l.stopPx <= kilitWant + tol);
        if (kilitEksik && now - (r.kilitRetryAt || 0) >= 1500) {
          r.kilitRetryAt = now;
          await moveStop(l, kilitWant, r.kilitFaz || 'BASABAS', 'ROI_KILIT_TEKRAR').catch(() => null);
        }
      }
      const karar = roiAvciLib.yonetimKarari(l, now);
      if (!karar) return null;
      if (karar.tip === 'KAPAT') { const cr = await closeLot(l, karar.neden); return { ...karar, sonuc: cr }; }
      if (karar.tip === 'KADEME') {
        if (r.bekleyenAdim === karar.adim && now - (r.bekleyenAt || 0) < 3000) return null;
        const parca = roiAvciLib.merdivenMiktarlari(finite(l.origQty) || l.qty, step, minQ);
        if (karar.adim === 2 && parca.length < 3) { const cr = await closeLot(l, 'ROI_HEDEF'); return { ...karar, tamKapandi: true, sonuc: cr }; }
        const hedefQ = karar.adim === 1 ? (parca.length >= 2 ? parca[0] : 0) : parca[1];
        if (!r.kademeDolum || typeof r.kademeDolum !== 'object') r.kademeDolum = {};
        const kd = r.kademeDolum[karar.adim] || { targetQty: hedefQ, filledQty: 0, remainingQty: hedefQ, parcaSay: 0 };
        const q = hedefQ > 0 ? floorStep(Math.max(0, kd.targetQty - (finite(kd.filledQty) || 0)), step) : 0;
        const kalanTahmini = floorStep(l.qty - (q || 0), step);
        if (hedefQ > 0 && (!(kalanTahmini > 0) || kalanTahmini < (l.minQty || 0))) {
          const cr = await closeLot(l, 'ROI_HEDEF'); return { ...karar, tamKapandi: true, sonuc: cr };
        }
        let emir = null, dolan = 0;
        if (q > 0 && q >= (l.minQty || 0)) {
          if (!r.deneme || typeof r.deneme !== 'object') r.deneme = {};
          const dn = r.deneme[karar.adim] || 0;
          if (dn >= 3) return null;
          const ps = kd.parcaSay || 0;
          r.bekleyenAdim = karar.adim; r.bekleyenAt = now;
          const ek = (dn ? 'r' + dn : '') + (ps ? 'p' + ps : '');
          const cid = 'SPR' + karar.adim + ek + l.id;
          try {
            const ack = await call('POST', '/fapi/v1/order', {
              symbol: l.sym, side: L ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH',
              type: 'MARKET', quantity: String(q), ...(l.hedge ? {} : { reduceOnly: 'true' }),
              newClientOrderId: cid, newOrderRespType: 'RESULT'
            });
            emir = { orderId: ack?.orderId ?? null, status: ack?.status ?? null, executedQty: finite(ack?.executedQty), avgPrice: finite(ack?.avgPrice) };
          } catch (e) {
            const qr = await checkedOrderQuery('/fapi/v1/order', { symbol: l.sym, origClientOrderId: cid }, credentials()).catch(() => ({ row: null }));
            const row = qr?.row, ex = finite(row?.executedQty);
            if (!(row && ex !== null && ex >= 0 && ['FILLED', 'PARTIALLY_FILLED', 'EXPIRED', 'CANCELED'].includes(row.status))) {
              r.hata = String(e?.message || e).slice(0, 100); saveOpen(); return { ok: false, reason: r.hata };
            }
            emir = { orderId: row.orderId ?? null, status: row.status, executedQty: ex, avgPrice: finite(row.avgPrice), kurtarildi: true };
          }
          // R2544.316: executedQty tanımsız/NaN gelirse ASLA q varsayma; önce kimlikle sorgula, hâlâ belirsizse 0 say (hayalet bakiye düşümü yasak!).
          if (emir && !isNum(emir.executedQty)) {
            const qr2 = await checkedOrderQuery('/fapi/v1/order', { symbol: l.sym, origClientOrderId: cid }, credentials()).catch(() => ({ row: null }));
            const ex2 = finite(qr2?.row?.executedQty);
            if (ex2 !== null && ex2 >= 0) emir = { ...emir, status: qr2.row.status ?? emir.status, executedQty: ex2, avgPrice: finite(qr2.row.avgPrice) ?? emir.avgPrice, kurtarildi: true };
          }
          if (!emir || !isNum(emir.executedQty) || emir.executedQty < 0) {
            r.hata = 'ROI_KADEME_BELIRSIZ'; saveOpen();
            journal('SPARTACUS_ROI_KADEME_BELIRSIZ', l.sym, { id: l.id, adim: karar.adim, emir });
            return { ok: false, reason: 'ROI_KADEME_BELIRSIZ', emir };
          }
          dolan = floorStep(Math.min(emir.executedQty, q), step);
          if (!(dolan > 0)) {
            r.deneme[karar.adim] = dn + 1; r.hata = 'ROI_KADEME_DOLMADI'; saveOpen();
            journal('SPARTACUS_ROI_KADEME_DOLMADI', l.sym, { id: l.id, adim: karar.adim, deneme: dn + 1, emir });
            return { ok: false, reason: 'ROI_KADEME_DOLMADI', emir };
          }
          l.qty = floorStep(l.qty - dolan, step);
          kd.filledQty = floorStep((finite(kd.filledQty) || 0) + dolan, step);
          kd.remainingQty = floorStep(Math.max(0, kd.targetQty - kd.filledQty), step);
          kd.parcaSay = ps + 1;
          r.kademeDolum[karar.adim] = kd;
        }
        const tamam = hedefQ <= 0 || !(kd.remainingQty >= minQ);
        const roiAn = r2((l.curPct || 0) * (l.leverage || 10) * 100);
        if (!Array.isArray(r.log)) r.log = [];
        r.log.push({ adim: karar.adim, at: now, qty: dolan, ...(dolan > 0 && dolan < q ? { planQty: q, kismi: !tamam } : {}), px: l.curPx ?? null, roiPct: roiAn, emir });
        if (tamam) {
          r.adim = karar.adim; r.bekleyenAdim = null;
          r.kilitStopPct = isNum(r.kilitStopPct) ? Math.max(r.kilitStopPct, karar.stopPct) : karar.stopPct;
          r.kilitFaz = karar.faz; r.kilitRetryAt = now;
          saveOpen();
          const stopSonuc = await moveStop(l, ep * (1 + d * karar.stopPct), karar.faz, 'ROI_KADEME_' + karar.adim).catch(() => ({ ok: false, reason: 'STOP_UPDATE_EXCEPTION' }));
          telemetry.roiAvciKademe = (telemetry.roiAvciKademe || 0) + 1;
          journal('SPARTACUS_ROI_KADEME', l.sym, { id: l.id, mode: l.mode, side: l.side, adim: karar.adim, kapanan: dolan, kalan: l.qty, roiPct: roiAn, stop: stopSonuc?.stopPx ?? null, emir });
          return { ...karar, kismi: false, kapanan: dolan, kalan: l.qty, stopSonuc };
        }
        // Kısmi kademe dolumu: r.adim ilerlemez (kalan dilim 3 sn sonra tamamlanır), ancak borsadaki stop miktarı yeni l.qty ile (aynı stopPx'te) senkronlanır.
        saveOpen();
        let stopSync = { ok: false, reason: 'STOP_SYNC_SKIPPED' };
        const creds = credentials();
        if (credentialsReady(creds) && isNum(l.stopPx) && l.stopPx > 0 && transport && typeof transport.placeRunnerStop === 'function') {
          const nextIdx = (l.stopMoves || 0) + 1, oldAlgo = l.stopAlgoId;
          const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.qty, triggerPrice: l.stopPx, clientAlgoId: 'SPS' + l.id + 'q' + nextIdx, credentials: creds }).catch(() => null);
          if (ns?.ok) {
            if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
            l.stopAlgoId = ns.algoId; l.stopMoves = nextIdx;
          r350.recordStopAuditEvent(l, 'stopAlgoParams', { algoId: ns.algoId, clientAlgoId: 'SPS' + l.id + 'p' + nextIdx, triggerPrice: l.stopPx, quantity: l.qty, workingType: 'MARK_PRICE', priceProtect: true, now: clock() }); saveOpen();
            stopSync = { ok: true, stopPx: l.stopPx, algoId: ns.algoId, quantity: l.qty };
          }
        }
        journal('SPARTACUS_ROI_KADEME_KISMI', l.sym, { id: l.id, mode: l.mode, side: l.side, adim: karar.adim, kapanan: dolan, kalanKademe: kd.remainingQty, kalanLot: l.qty, roiPct: roiAn, emir, stopSync });
        return { ...karar, kismi: true, kapanan: dolan, kalanKademe: kd.remainingQty, kalan: l.qty, stopSonuc: stopSync };
      }
      if (karar.tip === 'IZ' && now - (l.lastMoveAt || 0) >= TRAIL.moveCoolMs) {
        const want = ep * (1 + d * karar.stopPct), minAdim = ep * Math.max(0.0015, (l.slPct || 0.02) * 0.10);
        if (L ? want - l.stopPx >= minAdim : l.stopPx - want >= minAdim) {
          r.kilitStopPct = isNum(r.kilitStopPct) ? Math.max(r.kilitStopPct, karar.stopPct) : karar.stopPct;
          r.kilitFaz = 'IZ_SUREN'; r.kilitRetryAt = now; saveOpen();
          return moveStop(l, want, 'IZ_SUREN', 'ROI_IZ').catch(() => null);
        }
      }
      return null;
    } finally {
      roiCalisan.delete(l.id);
    }
  }

  async function closeLot(l, why) {
    if (!l || l.status !== 'OPEN' || l._closingInFlight) return { ok: false, reason: 'SPARTACUS_ALREADY_CLOSING' };
    // Consume a local stop signal once, even if the transport throws. New book data re-arms it.
    if(why==='STOP'||why==='ERKEN_IPTAL'){
      if(!currentPositionPrice(l,clock()))return {ok:false,reason:'LOCAL_EXIT_STALE_QUOTE'};
      const quote=l.quoteEvidence?.last;
      const key=(quote?.exchangeAt??l.priceAt)+'@'+(quote?.updateId??'');
      if(l.localExitQuoteKey===key)return {ok:false,reason:'LOCAL_EXIT_ALREADY_ATTEMPTED'};
      l.localExitQuoteKey=key;
    }
    let qtyToClose = finite(l.qty);
    if (!(qtyToClose > 0)) return { ok: false, reason: 'INVALID_REMAINING_QTY' };
    l._closingInFlight = true;
    l.status = 'CLOSING'; l.lastTry = clock(); l.localCloseSubmitAt = l.lastTry;
    let gone = false, err = null, zirveSilme = null;
    // R2544.366: zirvede bekleyen satış emri önce silinir. Zararda hiç beklenmez, iki emir aynı anda gider (tamamını kapatan piyasa emri borsada önceliklidir).
    if (l.zirve?.emir) {
      zirveSilme = zirveEmri.sil(l).catch(() => null);
      if (numOrNull(l.curPct) !== null && l.curPct >= 0) { if (await zirveSilme === 'DOLDU') return finalize(l, 'ZIRVE_EMRI'); qtyToClose = finite(l.qty); }
    }
    try {
      const closeOrder = await call('POST', '/fapi/v1/order', {
        symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH',
        type: 'MARKET', quantity: String(qtyToClose), ...(l.hedge ? {} : { reduceOnly: 'true' }),
        newClientOrderId: 'SPX' + l.id, newOrderRespType: 'RESULT'
      });
      l.localCloseAckAt = clock();
      l.closeOrder={orderId:closeOrder?.orderId??null,clientOrderId:closeOrder?.clientOrderId||'SPX'+l.id,
        requestedQty:qtyToClose,status:closeOrder?.status??null,executedQty:closeOrder?.executedQty??null,avgPrice:closeOrder?.avgPrice??null,updateTime:closeOrder?.updateTime??null};
    } catch (e) { l.localCloseAckAt = clock(); const code = Number(e?.body?.code ?? e?.code); if (code === -2022) gone = true; else err = String(e?.message || e).slice(0, 120); }
    // R2544.366: -2022 bekleyen zirve emriyle çakışmadan da gelebilir. Pozisyonun gerçekten kapandığı görülmeden işlem kapandı sayılmaz (yoksa stopsuz pozisyon kalırdı).
    if (zirveSilme) await zirveSilme;
    if (gone && l.zirve && await lotPozisyonu(l) !== 0) { gone = false; err = 'ZIRVE_KAPANIS_DOGRULANAMADI'; }
    if (err) { l._closingInFlight = false; l.status = 'OPEN'; l.closeError = err; lastError = err; saveOpen(); return { ok: false, reason: err }; }
    if (l.stopAlgoId !== null && l.stopAlgoId !== undefined && transport && typeof transport.cancelAlgoOrder === 'function') {
      await transport.cancelAlgoOrder({ algoId: l.stopAlgoId, credentials: credentials() }).catch(() => null);
    }
    return finalize(l, gone ? 'BORSA' : why);
  }

  async function finalize(l, why, detectMeta = null) {
    if (!l || l._finalized || finalizedLotIds.has(l.id)) return { ok: false, reason: 'ALREADY_FINALIZED', id: l?.id ?? null };
    l._finalized = true;
    finalizedLotIds.add(l.id);
    if (finalizedLotIds.size > 512) finalizedLotIds.delete(finalizedLotIds.values().next().value);
    const reconcileStartedAt = clock();
    let gross = 0, fee = 0, exitQty = 0, exitVal = 0, tradesFetchedAt = null, algoFetchedAt = null;
    const exitFills=[];let exitEvidence=null,fillHistoryComplete=false;
    try {
      // R2544.357 (22.12 MIRA): tek 400 cevabı işlemin sonucunu boş bırakıyordu; okuma 2 kez daha denenir ve borsanın hata kodu yazılır.
      let tr = null;
      for (let deneme = 0; ; deneme++) {
        try { tr = await call('GET', '/fapi/v1/userTrades', { symbol: l.sym, startTime: String(Math.floor(l.openedAt - 2000)), limit: '100' }); break; }
        catch (e) { const kod = e?.body?.code ?? null; bump('sonucOkumaHatasi'); if (deneme >= 2) throw Object.assign(new Error(String(e?.message || e) + (kod !== null ? ' kod ' + kod : '')), { body: e?.body }); await new Promise(r => setTimeout(r, 300 * (deneme + 1))); }
      }
      tradesFetchedAt = clock();
      fillHistoryComplete=Array.isArray(tr)&&tr.length<100;
      const exitSide = l.side === 'LONG' ? 'SELL' : 'BUY';
      const sayilan = new Set();
      for (const t of Array.isArray(tr) ? tr : []) {
        if (finite(t.time) < l.openedAt - 2000) continue;
        if (t.id != null) sayilan.add(String(t.id));
        gross += finite(t.realizedPnl) || 0; fee += finite(t.commission) || 0;
        if (String(t.side).toUpperCase() === exitSide) { exitQty += finite(t.qty) || 0; exitVal += (finite(t.qty) || 0) * (finite(t.price) || 0); exitFills.push({orderId:t.orderId??null,time:finite(t.time),qty:finite(t.qty),price:finite(t.price)}); }
      }
      // R2544.291: giriş dolumu açılış saatinden (emir cevabından sonra yazılır) 2 sn'den önceyse komisyonu sayılmıyordu.
      // 09.12 ölçümü: 232 CANLI işlemin 56'sında giriş komisyonu eksikti (~10,6 $; kayıtlı net gerçeğinden iyi görünüyordu).
      // Giriş emrinin dolumları emir kimliğiyle ayrıca çekilir; aynı dolum (id) iki kez sayılmaz. Çıkış dolumu sayımı değişmez.
      // R2544.311: maker + taker girişinde iki giriş emri var; ikisinin dolumları da sayılır (aynı dolum iki kez sayılmaz).
      const girisIds = [...new Set([l.entryOrderId, ...(Array.isArray(l.entryOrderIds) ? l.entryOrderIds : [])].filter(x => /^\d+$/.test(String(x ?? ''))).map(String))];
      for (const oid of girisIds) {
        try {
          const en = await call('GET', '/fapi/v1/userTrades', { symbol: l.sym, orderId: oid, limit: '1000' });
          const entrySide = l.side === 'LONG' ? 'BUY' : 'SELL';
          for (const t of Array.isArray(en) ? en : []) {
            if (t.id == null || sayilan.has(String(t.id)) || String(t.orderId) !== oid || String(t.side).toUpperCase() !== entrySide) continue;
            sayilan.add(String(t.id)); gross += finite(t.realizedPnl) || 0; fee += finite(t.commission) || 0;
          }
        } catch (e) { lastError = 'spEntryTrades: ' + String(e?.message || e).slice(0, 80); }
      }
    } catch (e) { lastError = 'spUserTrades: ' + String(e?.message || e).slice(0, 80); }
    const exit = exitQty > 0 ? exitVal / exitQty : null, L = l.side === 'LONG';
    const expectedExitQty=finite(l.origQty||l.qty),quantityTolerance=Math.max(1e-9,(finite(l.lotStep)||0.000001)*0.000001);
    const exitQuantityComplete=expectedExitQty>0&&Math.abs(exitQty-expectedExitQty)<=quantityTolerance;
    if (why === 'BORSA') {
      let algo=null;
      if(l.stopAlgoId!=null)try {algo=await call('GET','/fapi/v1/algoOrder',{algoId:l.stopAlgoId});algoFetchedAt=clock();}catch{}
      const latestAt=exitFills.length?Math.max(...exitFills.map(f=>f.time||0)):null;
      const matched=fillHistoryComplete&&exitQuantityComplete&&algo?.algoStatus==='FINISHED'&&String(algo.algoId)===String(l.stopAlgoId)
        &&(!algo.symbol||algo.symbol===l.sym)&&Number(algo.actualOrderId)>0
        &&exitFills.some(f=>f.orderId!=null&&String(f.orderId)===String(algo.actualOrderId)&&f.time===latestAt);
      exitEvidence={source:matched?'EXCHANGE_ALGO_AND_EXIT_FILL':'EXTERNAL_CAUSE_UNCONFIRMED',algoId:l.stopAlgoId??null,
        algoStatus:algo?.algoStatus??null,actualOrderId:algo?.actualOrderId??null,matched:!!matched,fillHistoryComplete,
        triggerAt:matched&&Number.isSafeInteger(Number(algo.triggerTime))&&Number(algo.triggerTime)>0?Number(algo.triggerTime):null};
      if(matched&&exit){
        if ((l.stopMoves || 0) > 0 && (l.stopPhase === 'BASABAS' || l.stopPhase === 'IZ_SUREN') && (L ? exit >= l.entryPrice * 0.999 : exit <= l.entryPrice * 1.001)) why = 'KAR_STOPU';
        else why = 'STOP';
      }else why='EXTERNAL_UNKNOWN';
      // R2544.366: son satış dolumu zirvede bekleyen emrimizinse kapanışın nedeni odur.
      if(!matched&&l.zirve?.ids?.length&&exitFills.some(f=>f.orderId!=null&&l.zirve.ids.includes(String(f.orderId))&&f.time===latestAt)){why='ZIRVE_EMRI';exitEvidence.source='ZIRVE_EMRI_DOLUMU';}
    }
    if (l.zirve?.emir) await zirveTemizle(l); // R2544.366: stop ya da dış kapanıştan sonra bekleyen satış emri borsada kalmaz
    if (l.stopAlgoId !== null && l.stopAlgoId !== undefined) await transport.cancelAlgoOrder({ algoId: l.stopAlgoId, credentials: credentials() }).catch(() => null);
    const fillsVerified=fillHistoryComplete&&exitQuantityComplete&&exitQty>0;
    const exitTimes=exitFills.map(x=>x.time).filter(x=>Number.isSafeInteger(x)&&x>0);
    const risk=filledEntryRisk(l);if(l.entryBasisVerified===false)risk.riskUsd=null;
    const net = gross - fee, riskUsd = risk.riskUsd;
    const rMult = riskUsd > 0 ? r4(net / riskUsd) : null;
    const now = clock();
    const firstExitFillAt = exitTimes.length ? Math.min(...exitTimes) : null;
    const lastExitFillAt = exitTimes.length ? Math.max(...exitTimes) : null;
    const cutoffAt = lastExitFillAt ?? now;
    const sigHist = Array.isArray(l.manageSignalHistory) ? l.manageSignalHistory : [];
    const preCutoffSig = sigHist.filter(x => Number.isFinite(x?.at) && x.at <= cutoffAt).at(-1)
      || (Number.isFinite(l.lastManageSignals?.at) && l.lastManageSignals.at <= cutoffAt ? l.lastManageSignals : (!Number.isFinite(l.lastManageSignals?.at) ? l.lastManageSignals : null));
    const postFillDiscardedSignals = Number.isFinite(l.lastManageSignals?.at) && l.lastManageSignals.at > cutoffAt
      ? { cutoffAt, discardedAt: l.lastManageSignals.at, reason: 'POST_FILL_SIGNAL_EXCLUDED_FROM_LEARNING' }
      : null;
    const cleanExitCtx = preCutoffSig?.exitContext !== undefined
      ? preCutoffSig.exitContext
      : (Number.isFinite(l.lastExitContext?.asOf) && l.lastExitContext.asOf > cutoffAt ? null : (l.lastExitContext ?? null));
    const cleanManageLog = r348.clean(l,cutoffAt,why,fillsVerified);
    const rec = {
      id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, lane: l.lane || 'STANDARD', top3Arena: l.top3Arena === true, fillType: l.fillType,
      stopBasis: l.stopBasis || null, top3Agent: l.top3Agent || null, top3Trigger: l.top3Trigger || null, eskiKilit: l.eskiKilit || null, eskiBekleme: l.eskiBekleme || null, ...(l.hilalSaldiri ? { hilalSaldiri: true, hilalEntry: l.hilalEntry || null, orduAsti: Array.isArray(l.orduAsti) ? l.orduAsti : [] } : {}), geriCekilme: l.geriCekilme || null, sepetAjan: l.sepetAjan || null, lider: l.lider || null, gelecek: l.gelecek || null, makerGiris: l.makerGiris || null, kovalamaFreni: l.kovalamaFreni || null,
      entryAt: new Date(l.openedAt).toISOString(), exitAt: new Date(now).toISOString(), planQty: isNum(l.planQty) ? l.planQty : null, tamMarj: l.tamMarj || null, // R2544.317 TAM MARJ
      ...(l.top6Model ? { top6Model: l.top6Model } : {}), // R2544.320
      ...(l.ilk20 ? { ilk20: l.ilk20 } : {}), // R2544.321
      ...(l.bekci ? { bekci: l.bekci } : {}), // R2544.358: kapatan bekçi kararı (zirve, anlık, askerler)
      ...(l.kaymaPayi ? { kaymaPayi: l.kaymaPayi } : {}), // R2544.324 kayma payı: eski formülün kaldıracı ile gerçek kaldıraç
      ...(l.likiditeKaldirac ? { likiditeKaldirac: l.likiditeKaldirac } : {}), ...(l.uzama ? { uzama: l.uzama } : {}), ...(l.vpinAkis ? { vpinAkis: l.vpinAkis } : {}), ...(l.erkenKismi ? { erkenKismi: l.erkenKismi } : {}), // R2544.327 / R2544.328
      ...(l.sizma ? { sizma: { ...l.sizma } } : {}), // R2544.362
      ...(l.zirve ? { zirve: zirveOzeti(l, net, fillsVerified) } : {}), // R2544.366
      ...(l.superpoz?.geriDonus ? { geriDonus: { ...l.superpoz.geriDonus } } : {}), // R2544.368
      ...(l.superpoz?.kirilim ? { kirilim: { ...l.superpoz.kirilim } } : {}), // R2544.369
      ...(l.superpoz?.yazgi ? { yazgi: { ...l.superpoz.yazgi } } : {}), // R2544.367: hangi yazılı olaydan açıldı
      ...(l.atesleme ? { atesleme: { surum: l.atesleme.surum ?? null, id: l.atesleme.id ?? null, ajan: l.atesleme.ajan ?? null, tespitAt: l.atesleme.tespitAt ?? null, tespitPx: l.atesleme.tespitPx ?? null, chg10: l.atesleme.chg10 ?? null, v10: l.atesleme.v10 ?? null, qv24: l.atesleme.qv24 ?? null, stopTavan: l.atesleme.stopTavan === true } } : {}), // R2544.325
      ...(l.roiAvci ? { roiAvci: { surum: l.roiAvci.surum ?? null, sweepId: l.roiAvci.sweepId ?? null, L: l.roiAvci.L ?? null, ds: l.roiAvci.ds ?? null, Rs: l.roiAvci.Rs ?? null, Rt: l.roiAvci.Rt ?? null, cift: l.roiAvci.cift === true,
        adim: l.roiAvci.adim ?? 0, netRoi: fillsVerified ? roiAvciLib.netRoi(net, l.marginQuote) : null, golge: l.roiAvci.golge ?? null, reaksiyon: l.roiAvci.reaksiyon ?? null,
        log: Array.isArray(l.roiAvci.log) ? l.roiAvci.log.slice(0, 4) : [], kalkan: Array.isArray(l.roiAvci.kalkan) ? l.roiAvci.kalkan.map(k => typeof k === 'string' ? k : k?.ad).filter(Boolean) : [] } } : {}), // R2544.316
      sec: Math.round((now - l.openedAt) / 100) / 10, entry: l.entryPrice,exitExact:fillsVerified?exit:null, exit: fillsVerified?rPx(exit):null,
      exitTiming:{exchangeStopTriggerAt:exitEvidence?.triggerAt??null,localCloseAttemptAt:l.closeOrder?l.lastTry??null:null,
        firstExitFillAt,lastExitFillAt,localRecordedAt:now,
        closeDetectedAt:numOrNull(detectMeta?.detectedAt)??reconcileStartedAt,
        detectionSource:detectMeta?.source??(l.closeOrder?'BOT_CLOSE_ORDER':'POSITION_RISK_POLL'),
        reconcileStartedAt,tradesFetchedAt,algoFetchedAt,
        detectionLagMs:(lastExitFillAt!==null&&(numOrNull(detectMeta?.detectedAt)??reconcileStartedAt)>=lastExitFillAt)?(numOrNull(detectMeta?.detectedAt)??reconcileStartedAt)-lastExitFillAt:null,
        reconcileDurationMs:Math.max(0,now-reconcileStartedAt),
        exchangeFillToLocalRecordLagMs:lastExitFillAt!==null&&now>=lastExitFillAt?now-lastExitFillAt:null,
        lagClassification:l.closeOrder?'BOT_CLOSE_ORDER_TO_RECORD':(lastExitFillAt!==null?'EXCHANGE_FILL_DETECTION_LAG_NOT_ORDER_LATENCY':'UNKNOWN'),
        orderSubmitToFillLatencyMs:l.closeOrder&&Number.isFinite(l.lastTry)&&firstExitFillAt!==null&&firstExitFillAt>=l.lastTry?firstExitFillAt-l.lastTry:null,
        exchangeHoldSec:lastExitFillAt!==null&&lastExitFillAt>=l.openedAt?Math.round((lastExitFillAt-l.openedAt)/100)/10:null},
      ...(l.entryTiming ? { entryTiming: l.entryTiming } : {}),
      ...(l.leverageAudit ? { leverageAudit: l.leverageAudit } : {}),
      ...(l.selectionProvenance ? { selectionProvenance: l.selectionProvenance } : {}),
      ...(l.partialProtectionAudit ? { partialProtectionAudit: l.partialProtectionAudit } : {}),
      stopCosts:stopCostEvidence(l, fillsVerified&&!l.partialDone&&!(Array.isArray(l.roiAvci?.log)&&l.roiAvci.log.some(x=>x?.qty>0))&&['STOP','KAR_STOPU'].includes(why)?exit:null,exitQty),
      initialStop: l.initialStopPx ?? l.stopPx, finalStop: l.stopPx, target: l.targetPx ?? null,
      stopPhase: l.stopPhase || 'KORUMA', stopMoves: l.stopMoves || 0, partialDone: l.partialDone === true,
      partialExecution: l.partialDone ? {
        reason: l.partialOrder?.reason ?? null, orderId: l.partialOrder?.orderId ?? null,
        clientOrderId: l.partialOrder?.clientOrderId ?? null, requestedQty: finite(l.partialOrder?.requestedQty),
        executedQty: finite(l.partialOrder?.executedQty), status: l.partialOrder?.status ?? null,
        avgPrice: finite(l.partialOrder?.avgPrice), updateTime: finite(l.partialOrder?.updateTime),
        recordedAt: finite(l.partialOrder?.recordedAt), realized: l.partialRealized ?? null
      } : null,
      qty: l.origQty || l.qty, leverage: l.leverage, marginQuote: l.marginQuote, slPct: l.slPct,...risk,
      slippageBps: l.slippageBps, driftBps: l.driftBps ?? null, spreadBps: l.spreadBps, goxelAgainst: l.goxelAgainst,
      nextLiqR: l.nextLiqR ?? null, p1R: l.p1R ?? null, evR: l.evR ?? null, jevConf: l.jevConf ?? null,
      committeeSummary: l.committeeSummary || null, microState: l.microState || null,
      oiDelta5m: l.oiDelta5m ?? null, fundingPct: l.fundingPct ?? null,
      ...(l.planEntryReasonTr ? { planEntryReasonTr: l.planEntryReasonTr } : {}),
      entryReasonTr: l.entryReasonTr || null, entryContext:l.entryContext??null,
      top6Pick:l.top6Pick??null,mmDecision:l.mmDecision??null,mmDispatch:l.mmDispatch??null,
      lastExitContext:cleanExitCtx,mmFill:l.mmFill??null,mmLastManage:preCutoffSig?.mmLastManage??(l.mmLastManage&&(!Number.isFinite(l.mmLastManage.at)||l.mmLastManage.at<=cutoffAt)?l.mmLastManage:null),mmExit:mmState.brief(observeMM(l.sym,recentDeriv(l.sym,clock()))),
      mmTrapRisk: preCutoffSig?.mmTrapRisk ?? null,
      flowContradiction: preCutoffSig?.flowContradiction ?? null,
      ...(postFillDiscardedSignals ? { postFillDiscardedSignals } : {}),
      entryBasisVerified:l.entryBasisVerified,basis349:l.basis349,stageSnapshots: l.stageSnapshots ?? null,
      hybridRefereeSummary: { quotaEvents347:l.quota347?.seq??0, usedCalls: l.jevRefereeCalls || 0, lastState: l.lastJevRefereeState || null, lastSkip: l.lastHybridSkip || null, skipLog: Array.isArray(l.hybridSkipLog) ? l.hybridSkipLog : [] },
      stopRequestLog: Array.isArray(l.stopRequestLog) ? l.stopRequestLog.slice(-12) : [],
      jevModelDecisionCount: cleanManageLog.filter(x => x.isModelDecision !== false).length,
      jevAppliedStopMoves: (Array.isArray(l.stopHistory) ? l.stopHistory : []).filter(s => s.reason === 'JEV_TIGHTEN').length,
      failedOrNoopStopRequests: (Array.isArray(l.stopRequestLog) ? l.stopRequestLog : []).filter(s => !s.applied).length,
      managementAttribution: (() => {
        const modelRows = cleanManageLog.filter(x => x.isModelDecision !== false);
        const choices = modelRows.map(x => x.decision?.choice || x.action).filter(Boolean);
        const uncertainHoldOnly = modelRows.length > 0 && choices.every(c => c === 'HOLD_UNCERTAIN');
        const countsAsDirectionalForecast = modelRows.some(x => x.decision?.choice && x.decision.choice !== 'HOLD_UNCERTAIN');
        const partialActor = !l.partialDone ? null : (l.partialOrder?.reason === 'JEV_PARTIAL' ? 'JEV_MODEL' : 'SYSTEM_AUTO_PARTIAL');
        const finalExitAuthority = (['JEV_CIK', 'JEV_EXIT_NOW'].includes(String(why || '').toUpperCase()) ? 'JEV' : (['USER_MANUAL', 'MANUAL', 'MANUAL_CLOSE'].includes(String(why || '').toUpperCase()) ? 'USER' : (['STOP', 'KAR_STOPU', 'BASABAS', 'IZ_SUREN', 'JEV_SIKI', 'NO_STOP_CLOSE', 'ERKEN_IPTAL', 'ILK20_ARTI_YOK', 'SUPER_HEDEF', 'SUPER_SURE', 'GERI_DONUS_SURE', 'KIRILIM_SURE','KIRILIM_MALIYET','KIRILIM_EMILDI','KIRILIM_KARSI_ITIS', 'ZIRVE_EMRI', 'TOP6_HEDEF', 'TOP6_SURE', 'STOP_LOSS', 'TAKE_PROFIT', 'TRAILING_STOP', 'GUARD_CLOSE', 'ZARAR_SINIRI', 'HILAL_CIKIS', 'HILAL_KARSI_DARBE', 'FONLAMA_CIKISI', 'ZIRVE_BEKCISI', 'ZARAR_BEKCISI', 'YARIM_HAMLE'].includes(String(why || '').toUpperCase()) ? 'SYSTEM' : 'UNKNOWN')));
        return {
          jevCallsUsed: l.jevRefereeCalls || modelRows.length,
          maxCalls: cfg.jevManageMaxCalls,
          choices,
          uncertainHoldOnly,
          countsAsDirectionalForecast,
          partialActor,
          partialReason: l.partialOrder?.reason ?? null,
          finalExitActor: finalExitAuthority,
          finalExitMechanism: l.merdiven && why === 'KAR_STOPU' ? 'KAR_MERDIVENI_STOP' : why
        };
      })(),
      entryJevSummary: l.entryDigest347 || ((l.entryJevTraceId || l.jevTraceId) ? recentJevEntrySummaries.find(s => s.requestId === (l.entryJevTraceId || l.jevTraceId)) || null : null),
      manageJevSummaries: recentJevManageSummaries.filter(s => Array.isArray(s.positions) && s.positions.some(p => p.id === l.id)).slice(-6),
      stopHistory: Array.isArray(l.stopHistory) ? l.stopHistory.slice(-5) : [],
      jevManageLog: cleanManageLog,
      mfeR: r2((l.bestPct || 0) / (l.slPct || 0.01)), maeR: r2((l.worstPct || 0) / (l.slPct || 0.01)),
      earlyEvidence347:l.earlyEvidence347??null,
      groupReview348:l.groupReview348??null,
      exitDecision348:why==='JEV_CIK'&&fillsVerified?l.exitDecision348??null:null,
      quoteEvidence: l.quoteEvidence || null, quoteRejects:l.quoteRejects??null, quoteDiagnostics: l.quoteDiagnostics || null, closeOrder: l.closeOrder || null, exitEvidence, exitFills,
      why, fillsVerified,fillHistoryComplete,exitQuantityComplete,grossUsd:fillsVerified?r4(gross):null,feeUsd:fillsVerified?r4(fee):null,netUsd:fillsVerified?r4(net):null,rMultiple:fillsVerified?rMult:null,
      ...(fillsVerified || exitQty > 0 ? {} : { tahminiNetUsd: tahminiNet(l) }), // R2544.357: yalnız zarar sınırı sayacı için; ders ve kârlılık ölçümüne girmez
      observedPartialResult:fillsVerified?null:{grossUsd:r4(gross),feeUsd:r4(fee),netUsd:r4(net),exitQty,exitPx:rPx(exit)}
    };
    // No slow market reads in close handling. Derive final stop cost using its own fills.
    const finalProof=exitStudies.facts(rec);
    if(finalProof?.gapUsd!=null)rec.stopCosts={...rec.stopCosts,finalStop:rec.finalStop,adverseFillUsd:finalProof.gapUsd,
      finalFillQty:finalProof.qty,finalFillVWAP:rPx(finalProof.price),source:'MATCHED_FINAL_ORDER'};
    rec.stopTriggerAudit350=r350.finalizeStopAudit(l,rec,{requestedQty:l.closeOrder?.requestedQty??l.qty,localSubmitAt:l.localCloseSubmitAt,localAckAt:l.localCloseAckAt});
    auditMM('EXIT',l.sym,rec.mmExit,{id:l.id,why,netUsd:rec.netUsd,side:l.side,external:why==='EXTERNAL_UNKNOWN'});
    lots.delete(l.id); lotRuntime.delete(l.id); cooldown.set(l.sym, now);
    if (typeof syncWatchedPositions === 'function') try { syncWatchedPositions([...lots.values()].filter(x => x.status === 'OPEN').map(x => x.sym)); } catch {}
    if (l.top6Pick && top6Model && typeof top6Model.lotKapandi==='function' && spartacusExitAttribution(rec).exitLearningEligible) {
      try{top6Model.lotKapandi({...rec,saat:l.top6Pick.saat,puan:l.top6Pick.puan,modelFiyat:l.top6Pick.modelFiyat});}catch{telemetry.mmRecordError=(telemetry.mmRecordError||0)+1;}
    }
    if (l.top6Model && top6Model && typeof top6Model.lotKapandi === 'function' && spartacusExitAttribution(rec).exitLearningEligible) { // R2544.320 karne (canlı sonuç + simülasyon karşılığı)
      try { top6Model.lotKapandi({ ...rec, saat: l.top6Model.saat, puan: l.top6Model.puan, modelFiyat: l.top6Model.modelFiyat }); } catch {}
    }
    if (l.hilalSaldiri && spartacusExitAttribution(rec).exitLearningEligible) {
      try { hilalStore.recordClose(rec); } catch {}
    }
    lastCloseOutcome.set(l.sym, { at: now, why, rMult, mfeR: rec.mfeR, netUsd: rec.netUsd, side: l.side, mode: l.mode });
    if ((finite(rMult) ?? 0) >= 0.35 || (finite(rec.netUsd) ?? 0) >= Math.max(1.5, (finite(l.marginQuote) || 20) * 0.05)) {
      lastProfitCloseByMode.set(l.mode || modeNow(), { at: now, sym: l.sym, netUsd: rec.netUsd, rMult });
    }
    if (why === 'STOP') recordStopHistory(l.sym, l.mode, l.side, now);
    if (why === 'ERKEN_IPTAL') { // R2544.272: kesilmeseydi ne olacaktı? karnesi
      telemetry.erkenIptal = (telemetry.erkenIptal || 0) + 1;
      erkenKarne.pending.push({ id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: rec.initialStop, target: rec.target, qty: rec.qty,
        exitAt: now, exitPx: rPx(exit), grossUsd: r4(gross), netUsd: r4(net), riskUsd: r4(riskUsd), mfeR: rec.mfeR, maeR: rec.maeR, dogrulandi: fillsVerified });
      while (erkenKarne.pending.length > 50) erkenKarne.pending.shift();
      saveErkenKarne();
    }
    // R2544.308 G/F çıkış gölgesi: merdiven stopuyla kapanan kalan lot eski kuralın stopuna, bölünmüş ÇIK tutulsaydı sonucuna karşı izlenir
    try {
      // Kısmi kâr dolumu ayrılır: karşılaştırma yalnız son kapanan kalan miktar ve onun ortalama fiyatıyla yapılır.
      const partialId = l.partialDone ? (l.partialOrder?.orderId ?? null) : null;
      const ayrilabilir = !l.partialDone || partialId !== null;
      const kalanFills = exitFills.filter(f => partialId === null || String(f.orderId) !== String(partialId));
      const qx = kalanFills.reduce((a, f) => a + (finite(f.qty) || 0), 0);
      const kalanExit = qx > 0 ? kalanFills.reduce((a, f) => a + (finite(f.qty) || 0) * (finite(f.price) || 0), 0) / qx : null;
      const Lx = l.side === 'LONG';
      const grossAt = px => (Lx ? px - l.entryPrice : l.entryPrice - px) * qx;
      const mAttr = l.merdivenBekleyen || (l.merdiven && isNum(l.merdiven.stopPx) && l.merdiven.stopPx === l.stopPx ? l.merdiven : null);
      const exit = kalanExit;
      if (!ayrilabilir || !(exit > 0)) throw new Error('KALAN_AYRILAMADI');
      if (mAttr && ['KAR_STOPU', 'STOP'].includes(why) && fillsVerified && qx > 0 && l.slPct > 0 && isNum(mAttr.eskiStopPx)) {
        const bestPx = Lx ? l.entryPrice * (1 + (l.bestPct || 0)) : l.entryPrice * (1 - (l.bestPct || 0));
        const upPx = Lx ? bestPx + l.entryPrice * l.slPct * KAR_MERDIVENI.upR : bestPx - l.entryPrice * l.slPct * KAR_MERDIVENI.upR;
        cikisGolgeEkle({ tur: 'MERDIVEN', id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: mAttr.eskiStopPx, target: upPx, qty: qx,
          exitAt: now, exitPx: rPx(exit), grossUsd: r4(grossAt(exit)), bestR: rec.mfeR, merdivenStopPx: l.stopPx });
        telemetry.karMerdiveniCikis = (telemetry.karMerdiveniCikis || 0) + 1;
      }
      // R2544.319 ERKEN BAŞABAŞ karnesi (yalnız ölçüm, kural değişmez): stop zirve 1R'ye varmadan başabaşa çekildi ve o stopla kapandıysa
      // alternatif = stop ilk yerinde kalsaydı (ilk stop ya da plan hedefi, 4 sa). Fark = gerçek çıkış − alternatif; artı ise erken başabaş kazandırdı.
      if (!mAttr && ['KAR_STOPU', 'STOP'].includes(why) && l.stopPhase === 'BASABAS' && isNum(rec.mfeR) && rec.mfeR < 1 && fillsVerified && qx > 0
          && isNum(rec.initialStop) && rec.initialStop > 0 && isNum(rec.target) && rec.target > 0) {
        cikisGolgeEkle({ tur: 'ERKEN_BASABAS', id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: rec.initialStop, target: rec.target, qty: qx,
          exitAt: now, exitPx: rPx(exit), grossUsd: r4(grossAt(exit)), bestR: rec.mfeR, rMultiple: rec.rMultiple });
        telemetry.erkenBasabasCikis = (telemetry.erkenBasabasCikis || 0) + 1;
      }
      // R2544.321 İLK 20 SN karnesi: kesilen lotta alternatif = plana bırakılsaydı (ilk stop / plan hedefi, 1 dk mum, 4 sa). Canlı yönetim değil, plan.
      if (why === 'ILK20_ARTI_YOK' && fillsVerified && qx > 0 && isNum(rec.initialStop) && rec.initialStop > 0 && isNum(rec.target) && rec.target > 0) {
        cikisGolgeEkle({ tur: 'ILK20', id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: rec.initialStop, target: rec.target, qty: qx,
          exitAt: now, exitPx: rPx(exit), grossUsd: r4(grossAt(exit)), maxPct: l.ilk20?.maxPct ?? null });
      }
      // R2544.358 BEKÇİ karnesi. Zirve: alternatif = o anki stop ya da zirve + 0,5R. Zarar / yarım hamle: alternatif = planın stopu ya da hedefi. (1 dk mum, 4 saat)
      if (['ZIRVE_BEKCISI', 'ZARAR_BEKCISI', 'YARIM_HAMLE'].includes(why) && fillsVerified && qx > 0 && l.slPct > 0) {
        const z = why === 'ZIRVE_BEKCISI', st = z ? numOrNull(l.stopPx) : numOrNull(rec.initialStop);
        const tg = z ? l.entryPrice * (1 + (Lx ? 1 : -1) * ((l.bestPct || 0) + KAR_MERDIVENI.upR * l.slPct)) : numOrNull(rec.target);
        if (st > 0 && tg > 0) cikisGolgeEkle({ tur: why, id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: st, target: tg, qty: qx,
          exitAt: now, exitPx: rPx(exit), grossUsd: r4(grossAt(exit)), bestR: rec.mfeR, rMultiple: rec.rMultiple });
      }
      if (why === 'JEV_CIK' && l.lastJev?.reason === 'EXIT_GROUP_MAJORITY' && fillsVerified && qx > 0) {
        const tg = finite(l.targetPx) > 0 ? finite(l.targetPx) : (Lx ? l.entryPrice * (1 + l.slPct) : l.entryPrice * (1 - l.slPct));
        cikisGolgeEkle({ tur: 'CIK_COGUNLUK', id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice, stop: l.stopPx, target: tg, qty: qx,
          exitAt: now, exitPx: rPx(exit), grossUsd: r4(grossAt(exit)), rMultiple: rec.rMultiple });
      }
      // R2544.328 ERKEN KISMİ KÂR canlı karşı-olgu (counterfactual) karnesi: yarı pozisyon erken alındığında kalan yarı kapanana kadar
      // taşınmış olsaydı gerçek canlı kapanış fiyatıyla ne edecekti? farkUsd = (pPx − kalanExit) × pQty (LONG) → doğrudan done'a yazılır.
      if (l.erkenKismi && l.partialDone && partialId !== null && fillsVerified && exit > 0) {
        const pFills = exitFills.filter(f => String(f.orderId) === String(partialId));
        const pQty = pFills.reduce((a, f) => a + (finite(f.qty) || 0), 0) || finite(l.partialOrder?.executedQty) || 0;
        const pPx = pFills.length && pQty > 0 ? pFills.reduce((a, f) => a + (finite(f.qty) || 0) * (finite(f.price) || 0), 0) / pQty : finite(l.partialOrder?.avgPrice);
        if (pQty > 0 && isNum(pPx) && pPx > 0 && !cikisGolge.done.some(x => x.id === l.id && x.tur === 'ERKEN_KISMI')) {
          const pGross = (Lx ? pPx - l.entryPrice : l.entryPrice - pPx) * pQty;
          const altGross = (Lx ? exit - l.entryPrice : l.entryPrice - exit) * pQty;
          const farkUsd = Math.round((pGross - altGross) * 1e4) / 1e4;
          const sonuc = Lx ? (exit > pPx ? 'HEDEF' : 'STOP') : (exit < pPx ? 'HEDEF' : 'STOP');
          cikisGolge.done.push({ tur: 'ERKEN_KISMI', id: l.id, mode: l.mode, sym: l.sym, side: l.side, entry: l.entryPrice,
            partialPx: rPx(pPx), exitPx: rPx(exit), qty: pQty, exitAt: now, cozuldu: now, dk: Math.max(0, Math.round((now - (finite(l.erkenKismi.at) || l.openedAt)) / 60000)),
            grossUsd: r4(pGross), planGrossUsd: r4(altGross), farkUsd, sonuc, bekci: l.erkenKismi.bekci ?? null });
          while (cikisGolge.done.length > KAR_MERDIVENI.karneKeep) cikisGolge.done.shift();
          telemetry.erkenKismiCozuldu = (telemetry.erkenKismiCozuldu || 0) + 1;
          erkenKismiGeriAlmaDenetimi(now);
          saveCikisGolge();
        }
      }
    } catch {}
    saveOpen();
    if (dir) try { fs.appendFileSync(path.join(dir, 'spartacus-' + new Date(now).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify(rec) + '\n'); } catch {}
    const lesson = brain.record(rec);
    karaKutuEkle({ tur: 'ISLEM', id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, entryAt: l.openedAt, exitAt: now, entry: l.entryPrice, exit: rec.exit, initialStop: rec.initialStop, finalStop: rec.finalStop, target: rec.target, why, netUsd: rec.netUsd ?? null, slippageBps: l.slippageBps ?? null, fillType: l.fillType || null }); // R2544.314
    if(!exitHistory)alphaStore.recordEarlyExit(rec); // compatibility for offline legacy harnesses only
    journal('SPARTACUS_KAPANDI', l.sym, { ...rec, autopsyTr: lesson?.autopsyTr || null });
    if (rec.fillsVerified) {
      try { recordLearning('SPARTACUS_LESSON', l.sym, { ...rec, setup: 'SPARTACUS_' + l.setup, outcomePct: exit && l.entryPrice ? ((L ? exit - l.entryPrice : l.entryPrice - exit) / l.entryPrice) * 100 : null, authority: 'SPARTACUS_BRAIN' }); } catch {}
    }
    return { ok: true, ...rec, autopsyTr: lesson?.autopsyTr || null };
  }

  let queuedReview=false,pendingReview=false;
  function scheduleReview(){
    if(!timers.length)return;
    if(managing){pendingReview=true;return;}
    if(queuedReview)return;
    queuedReview=true;
    setImmediate(()=>{
      queuedReview=false;
      if(!timers.length)return;
      if(managing){pendingReview=true;return;}
      manageTick().catch(e=>{lastError=loopFailure(e,'manageTick');});
    });
  }
  function releaseReview(){
    managing=false;
    if(pendingReview){pendingReview=false;scheduleReview();}
  }
  const pendingDeriv=new Map();
  function getDerivCached(sym){
    if(typeof derivativesOf!=='function')return Promise.resolve(null);
    const t=clock(),hit=derivCache.get(sym);
    if(hit&&t>=hit.at&&t-hit.at<60000&&hit.val?.available)return Promise.resolve(hit.val);
    if(pendingDeriv.has(sym))return pendingDeriv.get(sym);
    const task=Promise.resolve().then(()=>derivativesOf(sym)).then(d=>{
      if(d)derivCache.set(sym,{at:t,val:d});
      if(derivCache.size>40)derivCache.delete(derivCache.keys().next().value);
      return d;
    }).catch(()=>null).finally(()=>pendingDeriv.delete(sym));
    pendingDeriv.set(sym,task);
    return task;
  }
  function recentDeriv(sym,t){
    const hit=derivCache.get(sym);
    return hit?.val?.available&&t>=hit.at&&t-hit.at<=60000&&Number.isFinite(hit.val.asOf)&&t>=hit.val.asOf&&t-hit.val.asOf<=60000?hit.val:null;
  }
  function previewReview(l){
    const snap=typeof streamSnapshotOf==='function'?streamSnapshotOf(l.sym):null;
    const t=clock(),frames=reviewFrames.get(l),deriv=recentDeriv(l.sym,t);
    const kartal=kartalGoz({symbol:l.sym,now:t,stream:snap,frames,deriv});
    const w=snap?.orderFlow?.windows,hot=snap&&Number.isFinite(snap.cvdAsOf)&&t>=snap.cvdAsOf&&t-snap.cvdAsOf<=5000;
    const usable=(key,min)=>hot&&w?.[key]?.coverageMs>=min&&w[key].trades>0&&Number.isFinite(w[key].buyRatio)?w[key].buyRatio:null;
    const b30=usable('30s',24000),b120=usable('120s',96000);
    const form1m=kartal.structure['1m']?.valid?compute1mFormationAndSweep(frames['1m'],l.side):null;
    const executionContext=computeMmTrapAndConsensus({side:l.side,kartalGoz:kartal,form1m,
      b30,b120,windowConflict:b30!==null&&b120!==null&&(b30-.5)*(b120-.5)<0});
    const adversePulse=b30!==null&&b120!==null&&kartal.displayedLiquidity?.valid
      ?computeAdaptiveProfitGuard({lot:l,runtime:lotRuntime.get(l.id)||null,snap,now:t}).adversePulse:0;
    const trig=evaluateFastManageTrigger(l,{now:t,snap,kartal,executionContext,adversePulse});
    if(!trig.due&&['WAIT_URGENT','WAIT_ROUTINE'].includes(trig.reason))l.lastReviewEvent=null;
    return {trig,snap};
  }
  // Refresh at the 1m boundary without blocking the price/stop loop. Never persist candles in a lot.
  const reviewFrames=new WeakMap(),frameRefresh=new WeakMap();
  function refreshReview(l,now){
    if(!cfg.jevEnabled||typeof fetchFrames!=='function'||!timers.length)return;
    const minute=Math.floor(now/60000);
    if(frameRefresh.get(l)===minute)return;
    frameRefresh.set(l,minute);
    void getDerivCached(l.sym);
    Promise.resolve().then(()=>fetchFrames(l.sym)).then(fr=>{
      if(!fr||l.status!=='OPEN'||frameRefresh.get(l)!==minute)return;
      reviewFrames.set(l,fr);
      if(previewReview(l).trig.urgent)scheduleReview();
    }).catch(()=>{telemetry.frameRefreshErrors=(telemetry.frameRefreshErrors||0)+1;});
  }
  // Per-position feed independent of model / scan locks. Never relabel a cached
  // receipt as a new exchange event, or let an old request update a reopened lot.
  let timeSample=null,timeJob=null,nextSync=0;
  function syncPositionClock(){
    const sent=clock(),m=performance.now();
    if(!fetchServerTime||timeJob||m<nextSync)return;
    nextSync=m+15000;
    timeJob=Promise.resolve().then(fetchServerTime).then(server=>{
      const received=clock(),mono=performance.now();
      if(Number.isSafeInteger(server)&&server>0&&received>=sent&&received-sent<=800&&Math.abs(received-sent-(mono-m))<=100){
        timeSample={sent,received,mono,server};
        nextSync=mono+30000;
      }
    }).catch(()=>{}).finally(()=>{timeJob=null;});
  }
  const quoteJobsBySym=new Map(),quoteRetryAtBySym=new Map();
  const stillOpen=l=>lots.get(l.id)===l&&l.status==='OPEN';
  function ensureQuoteDiag(l){
    if(!l.quoteDiagnostics)l.quoteDiagnostics={bySource:{},byRejectReason:{},rejectDetail:{},errorsByReason:{},samePriceNewTimeAccepted:0,alreadySeenSkips:0,recoveries:0,lastRecoveryGapMs:null};
    return l.quoteDiagnostics;
  }
  function rejectQuote(l,reason,meta=null){
    const rejects=l.quoteRejects??={};
    rejects[reason]=(rejects[reason]||0)+1;
    const d=ensureQuoteDiag(l);
    d.byRejectReason[reason]=(d.byRejectReason[reason]||0)+1;
    if(meta?.detail)d.rejectDetail[meta.detail]=(d.rejectDetail[meta.detail]||0)+1;
    if(meta?.errorReason)d.errorsByReason[meta.errorReason]=(d.errorsByReason[meta.errorReason]||0)+1;
    l.lastQuoteReject={at:clock(),reason,detail:meta?.detail??null,errorReason:meta?.errorReason??null,source:meta?.source??null};
    telemetry.rejectedQuotes=(telemetry.rejectedQuotes||0)+1;
  }
  function refreshQuote(l){
    if(!stillOpen(l))return;
    syncPositionClock();
    let snap;
    try{snap=streamSnapshotOf?.(l.sym);}catch{rejectQuote(l,'STREAM_ERROR',{source:'WS_STREAM'});}
    if(snap?.symbol===l.sym){
      const dq=snap.depthQuote;
      const l2q=snap.localL2?.available===true&&snap.localL2?.sequenceHealthy===true?snap.localL2?.topQuote:null;
      const quotes=[{symbol:l.sym,bid:snap.bid,ask:snap.ask,exchangeAt:snap.bookAsOf,
        receivedAt:snap.bookReceivedAt,updateId:snap.bookUpdateId,source:'WS_BOOK'}];
      if(dq?.source==='WS_DEPTH20'&&dq.at===snap.depthAsOf)
        quotes.push({symbol:l.sym,...dq,exchangeAt:dq.at});
      if(l2q?.source==='WS_LOCAL_L2'&&l2q.symbol===l.sym&&Number.isSafeInteger(l2q.exchangeAt))
        quotes.push({symbol:l.sym,...l2q});
      for(const m of quotes.sort((a,b)=>(b.exchangeAt-a.exchangeAt)||((b.updateId??-1)-(a.updateId??-1)))){
        const lastEx=l.quoteEvidence?.last?.exchangeAt??0;
        if(!Number.isSafeInteger(m.exchangeAt)||m.exchangeAt<lastEx)continue;
        if(m.exchangeAt===lastEx&&(!Number.isSafeInteger(m.updateId)||!Number.isSafeInteger(l.quoteEvidence?.last?.updateId)||m.updateId<=l.quoteEvidence.last.updateId))continue;
        if(!(m.bid>0&&m.ask>m.bid))continue;
        onPrice(l.sym,m.bid,m.ask,clock(),{...m,origin:'manage'},l);
        if(l.quoteEvidence?.last?.exchangeAt===m.exchangeAt&&(m.updateId==null||l.quoteEvidence?.last?.updateId===m.updateId))break;
      }
    }
    if(currentPositionPrice(l,clock())&&clock()-l.priceAt<2200)return;
    const sym=l.sym;
    if(quoteJobsBySym.has(sym))return quoteJobsBySym.get(sym);
    if(typeof fetchBook!=='function'||clock()<(quoteRetryAtBySym.get(sym)??0))return;
    quoteRetryAtBySym.set(sym,clock()+1500);
    const job=Promise.resolve().then(()=>fetchBook(sym,{fresh:true,position:true})).then(b=>{
      const targets=[...lots.values()].filter(x=>stillOpen(x)&&x.sym===sym);
      if(!targets.length)return;
      if(!b){for(const t of targets)rejectQuote(t,'NO_BOOK',{source:'REST_SYMBOL'});return;}
      if(b.ok===false&&b.errorReason){
        for(const t of targets)rejectQuote(t,'BOOK_ERROR',{source:'REST_SYMBOL',errorReason:b.errorReason});
        return;
      }
      if(b.symbol!==sym){for(const t of targets)rejectQuote(t,'SYMBOL',{source:b.source||'REST_SYMBOL'});return;}
      if(!Number.isFinite(b.bid)||b.bid<=0||!Number.isFinite(b.ask)||b.ask<=b.bid){for(const t of targets)rejectQuote(t,'BAD_SPREAD',{source:b.source||'REST_SYMBOL'});return;}
      const src=b.source||'REST_SYMBOL';
      for(const t of targets){
        onPrice(sym,b.bid,b.ask,clock(),{...b,exchangeAt:b.exchangeAt,receivedAt:b.receivedAt,source:src,origin:'manage'},t);
      }
    }).catch(e=>{
      const isTimeout=e?.name==='TimeoutError'||e?.name==='AbortError'||/timeout|abort/i.test(String(e?.message||''));
      for(const t of [...lots.values()].filter(x=>stillOpen(x)&&x.sym===sym)){
        rejectQuote(t,'BOOK_ERROR',{source:'REST_SYMBOL',errorReason:isTimeout?'BOOK_TIMEOUT':'BOOK_HTTP_OR_NET_ERROR'});
      }
    }).finally(()=>quoteJobsBySym.delete(sym));
    quoteJobsBySym.set(sym,job);
    return job;
  }
  function positionPriceFields(l,t){
    const fresh=currentPositionPrice(l,t),q=l.quoteEvidence;
    return {priceFresh:fresh,curPx:fresh?l.curPx:null,
      pnlPct:fresh?r2(l.curPct*100):null,pnlR:fresh&&l.slPct>0?r2(l.curPct/l.slPct):null,
      mfeR:q&&l.slPct>0?r2((l.bestPct||0)/l.slPct):null,maeR:q&&l.slPct>0?r2((l.worstPct||0)/l.slPct):null,
      quoteEvidence:q?{...q,ageMs:Math.max(0,t-(q.last.freshnessAt??q.last.exchangeAt??q.last.observedAt))}:null,
      quoteRejects:l.quoteRejects?{...l.quoteRejects}:null};
  }
  function onPrice(sym, bid, ask, now = clock(), quoteMeta = {}, onlyLot=null) {
    const s = String(sym || '').toUpperCase();
    for (const l of lots.values()) {
      if ((onlyLot&&onlyLot!==l)||l.status !== 'OPEN' || l.sym !== s) continue;
      const L = l.side === 'LONG', px = L ? finite(bid) : finite(ask); if (!(px > 0) || !(l.entryPrice > 0)) continue;
      // Production feeds supply timestamps. Direct local observations have no provider clock.
      const stamped = 'exchangeAt' in quoteMeta || 'receivedAt' in quoteMeta;
      const lead=stamped?provenClockLead(timeSample,now,performance.now()):0;
      if(stamped&&!acceptPositionQuote(s,bid,ask,now,quoteMeta,l.quoteEvidence?.last,lead)){
        const times=[quoteMeta.exchangeAt,quoteMeta.receivedAt];
        const prevLast=l.quoteEvidence?.last;
        const rCode=!times.every(v=>Number.isSafeInteger(v)&&v>0)?'MISSING_TIME':
          times.some(v=>v>now)?'FUTURE':(now-times[0]-lead>3000||now-times[1]>3000)?'STALE':'INVALID_OR_REPEAT';
        const detail=rCode==='INVALID_OR_REPEAT'
          ?((quoteMeta.symbol&&quoteMeta.symbol!==s)?'WRONG_SYMBOL':(ask<bid?'CROSSED_BOOK':(prevLast&&Number.isSafeInteger(quoteMeta.exchangeAt)&&quoteMeta.exchangeAt<prevLast.exchangeAt?'OUT_OF_ORDER':'REPEAT_SAME_EVENT')))
          :null;
        rejectQuote(l,rCode,{detail,source:quoteMeta.source??null});continue;
      }
      const pct = L ? (px - l.entryPrice) / l.entryPrice : (l.entryPrice - px) / l.entryPrice;
      const prior=l.quoteEvidence,lastAt=prior?.last?.observedAt;
      const samePriceNewTime=Boolean(prior?.last&&prior.last.bid===finite(bid)&&prior.last.ask===finite(ask)&&((Number.isSafeInteger(quoteMeta.exchangeAt)&&quoteMeta.exchangeAt>(prior.last.exchangeAt??0))||(Number.isSafeInteger(quoteMeta.updateId)&&Number.isSafeInteger(prior.last.updateId)&&quoteMeta.updateId>prior.last.updateId)));
      const qDiag=ensureQuoteDiag(l);
      const qSrc=quoteMeta.source||'DIRECT';
      qDiag.bySource[qSrc]=(qDiag.bySource[qSrc]||0)+1;
      if(samePriceNewTime)qDiag.samePriceNewTimeAccepted=(qDiag.samePriceNewTimeAccepted||0)+1;
      const freshnessAt=stamped?Math.min(quoteMeta.exchangeAt+lead,quoteMeta.receivedAt):now;
      l.quoteEvidence={basis:L?'BID':'ASK',samples:(prior?.samples||0)+1,
        samePriceNewTimeAccepted:qDiag.samePriceNewTimeAccepted,
        firstAt:prior?.firstAt??now,firstDelayMs:Math.max(0,(prior?.firstAt??now)-l.openedAt),maxGapMs:Math.max(prior?.maxGapMs||0,lastAt==null?0:Math.max(0,now-lastAt)),
        last:{source:quoteMeta.source??null,freshnessAt,clockLeadLowerMs:lead,bid:finite(bid),ask:finite(ask),observedAt:now,exchangeAt:quoteMeta.exchangeAt??now,receivedAt:quoteMeta.receivedAt??now,updateId:quoteMeta.updateId??null},
        minBid:Math.min(prior?.minBid??Infinity,finite(bid)>0?finite(bid):Infinity),maxAsk:Math.max(prior?.maxAsk||0,finite(ask)||0),
        minAsk:Math.min(prior?.minAsk??Infinity,finite(ask)>0?finite(ask):Infinity),
        maxBid:Math.max(prior?.maxBid||0,finite(bid)||0),
        timingSemantics:'EXCHANGE_AND_RECEIPT_TIMES_ONLY_WHEN_SUPPLIED'};
      l.curPx = px; l.curPct = pct; l.priceAt = freshnessAt;
      if (pct > (l.bestPct || 0)) { l.bestPct = pct; l.bestPx = px; }
      if (pct < (l.worstPct || 0)) { l.worstPct = pct; }
      if (l.zirve?.emir && zirveEmri.islem(l, L ? finite(bid) : finite(ask))) setImmediate(() => { superYonet(l).catch(e => { lastError = loopFailure(e, 'zirveDokundu'); }); }); // R2544.366
      if (l.superpoz && !l.superpoz.geriDonus && !l.superpoz.kirilim && !zirveEmri.yonetiyor(l) && l.tpPct > 0 && pct >= l.tpPct && l.entryBasisVerified !== false && !l._closingInFlight && !tamMarjCalisan.has(l.id) && !(l.closeError && clock() - (l.lastTry || 0) < 1500)) void closeLot(l, 'SUPER_HEDEF').catch(() => null); // R2544.365: hedef her fiyatta bakılır
      if(l.awaitingFreshQuoteRecovery&&currentPositionPrice(l,now)){
        qDiag.recoveries=(qDiag.recoveries||0)+1;
        qDiag.lastRecoveryGapMs=Math.max(0,now-(l.awaitingFreshQuoteRecovery.sinceAt??now));
        delete l.awaitingFreshQuoteRecovery;
        if(timers.length)scheduleReview();
      }
      if(l.stopAlgoId!=null&&isNum(l.stopPx)&&l.stopPx>0&&(L?px<=l.stopPx:px>=l.stopPx)&&(!l.stopTouchFastPollAt||now-l.stopTouchFastPollAt>=1500)){
        l.stopTouchFastPollAt=now;
        if(timers.length)scheduleReview();
      }
      let rt = lotRuntime.get(l.id);
      if (!rt) { rt = { samples: [], atr1mPct: null, atr5mPct: null, stopBreachSince: null, stopBreachCount: 0, fastBreachCount: 0, fastBreachFirstAt: null, fastBreachFirstExchangeAt: null, fastBreachLastExchangeAt: null, fastBreachLastUpdateId: null, lastMarkSample: null, lastTradeSample: null }; lotRuntime.set(l.id, rt); }
      const snapForAudit = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
      const markPxA = numOrNull(quoteMeta.markPrice ?? rt.lastMarkSample?.price ?? snapForAudit?._markSample?.price);
      const markAtA = numOrNull(quoteMeta.markAt ?? rt.lastMarkSample?.at ?? snapForAudit?._markSample?.at);
      const lastTrPxA = numOrNull(quoteMeta.lastTradePx ?? rt.lastTradeSample?.price ?? snapForAudit?._lastTradeSample?.price);
      const lastTrAtA = numOrNull(quoteMeta.lastTradeAt ?? rt.lastTradeSample?.at ?? snapForAudit?._lastTradeSample?.at);
      if (markPxA > 0 && markAtA > 0) rt.lastMarkSample = { price: markPxA, at: markAtA };
      if (lastTrPxA > 0 && lastTrAtA > 0) rt.lastTradeSample = { price: lastTrPxA, at: lastTrAtA };
      const depthLevelsA = snapForAudit?._orderBookLevels || null;
      const counterRowsA = depthLevelsA ? (L ? depthLevelsA.bids : depthLevelsA.asks) : null;
      const counterDepthUsdA = Array.isArray(counterRowsA) && counterRowsA.length ? r2(counterRowsA.reduce((acc, row) => acc + ((finite(row?.[0]) || 0) * (finite(row?.[1]) || 0)), 0)) : null;
      const auditBase = { now, exchangeAt: quoteMeta.exchangeAt ?? now, receivedAt: quoteMeta.receivedAt ?? now, updateId: quoteMeta.updateId ?? null,
        bid: finite(bid), ask: finite(ask), stopPx: finite(l.stopPx), markPrice: markPxA, markAt: markAtA,
        lastTradePx: lastTrPxA, lastTradeAt: lastTrAtA, counterDepthUsd: counterDepthUsdA, depthSource: depthLevelsA?.source || null };
      const stopRef = finite(l.stopPx);
      if (stopRef !== null && stopRef > 0) {
        if (lastTrPxA > 0 && (L ? lastTrPxA <= stopRef : lastTrPxA >= stopRef)) r350.recordStopAuditEvent(l, 'firstLastTradeTouch', auditBase);
        if (L ? px <= stopRef : px >= stopRef) r350.recordStopAuditEvent(l, 'firstExecutableBookTouch', auditBase);
      }
      const breachPct = (stopRef !== null && stopRef > 0)
        ? (L ? (stopRef - px) / l.entryPrice : (px - stopRef) / l.entryPrice)
        : 0;
      if (breachPct >= Math.max(0.0035, (finite(l.slPct) || 0.01) * 0.30)) {
        if (!rt.stopBreachSince) { rt.stopBreachSince = now; r350.recordStopAuditEvent(l, 'firstSustainedOvershootTouch', auditBase); }
        rt.stopBreachCount = (rt.stopBreachCount || 0) + 1;
      } else {
        rt.stopBreachSince = null;
        rt.stopBreachCount = 0;
      }
      const fastRes = r350.fastBreachCheck({ lot: l, rt, bid: finite(bid), ask: finite(ask), exchangeAt: quoteMeta.exchangeAt ?? now, receivedAt: quoteMeta.receivedAt ?? now, updateId: quoteMeta.updateId ?? null, nowMs: now, clockLeadMs: lead });
      if (fastRes.count === 1) r350.recordStopAuditEvent(l, 'firstFastTwoSidedTouch', { ...auditBase, extra: fastRes });
      if (fastRes.triggered) {
        rt.fastBreachTriggered = true;
        r350.recordStopAuditEvent(l, 'fastPathTriggered', { ...auditBase, extra: fastRes });
        if (quoteMeta.origin === 'ws_push' && !l._closingInFlight && shouldEmergencyBreachStop(l, now)) {
          l.fastStopTriggered350 = true;
          telemetry.markLagShields++;
          telemetry.fastStopShields350 = (telemetry.fastStopShields350 || 0) + 1;
          void closeLot(l, 'STOP').catch(() => null);
        }
      } else {
        rt.fastBreachTriggered = false;
      }
      const lastSample = rt.samples.at(-1);
      if (!lastSample || now - lastSample.at >= 1000) {
        rt.samples.push({ at: now, px });
        while (rt.samples.length > 75 || (rt.samples.length && now - rt.samples[0].at > 75000)) rt.samples.shift();
      }
      if(timers.length&&cfg.jevEnabled&&typeof jevManage==='function'&&l.slPct>0&&!['manage','arena'].includes(quoteMeta.origin)){
        if(previewReview(l).trig.urgent)scheduleReview();
      }
    }
  }
  function onPositionStreamEvent(ev) {
    if (!ev || !ev.symbol) return;
    const s = String(ev.symbol).toUpperCase();
    const now = numOrNull(ev.now) ?? clock();
    let any = false;
    for (const l of lots.values()) {
      if (l.status !== 'OPEN' || l.sym !== s) continue;
      any = true;
      let rt = lotRuntime.get(l.id);
      if (!rt) { rt = { samples: [], atr1mPct: null, atr5mPct: null, stopBreachSince: null, stopBreachCount: 0, fastBreachCount: 0, fastBreachFirstAt: null, fastBreachFirstExchangeAt: null, fastBreachLastExchangeAt: null, fastBreachLastUpdateId: null, lastMarkSample: null, lastTradeSample: null }; lotRuntime.set(l.id, rt); }
      if (ev.markPrice > 0 && ev.markAt > 0) rt.lastMarkSample = { price: ev.markPrice, at: ev.markAt };
      if (ev.lastTradePx > 0 && ev.lastTradeAt > 0) {
        rt.lastTradeSample = { price: ev.lastTradePx, at: ev.lastTradeAt };
        const L = l.side === 'LONG';
        if (l.stopPx > 0 && (L ? ev.lastTradePx <= l.stopPx : ev.lastTradePx >= l.stopPx)) {
          r350.recordStopAuditEvent(l, 'firstLastTradeTouch', { now, exchangeAt: ev.exchangeAt, receivedAt: ev.receivedAt, updateId: ev.updateId, bid: ev.bid, ask: ev.ask, markPrice: ev.markPrice, markAt: ev.markAt, lastTradePx: ev.lastTradePx, lastTradeAt: ev.lastTradeAt });
        }
      }
      if (!(ev.bid > 0 && ev.ask > ev.bid)) continue;
      const prev = l.quoteEvidence?.last;
      if (prev && Number.isSafeInteger(ev.exchangeAt) && prev.exchangeAt === ev.exchangeAt && (ev.updateId ?? null) === (prev.updateId ?? null)) continue;
      onPrice(s, ev.bid, ev.ask, now, {
        symbol: s, exchangeAt: ev.exchangeAt, receivedAt: ev.receivedAt, updateId: ev.updateId,
        source: ev.source || 'WS_BOOK', origin: 'ws_push',
        markPrice: ev.markPrice, markAt: ev.markAt, lastTradePx: ev.lastTradePx, lastTradeAt: ev.lastTradeAt
      }, l);
    }
    return any;
  }
  function currentPositionPrice(l,t){
    return Number.isFinite(l.priceAt)&&l.priceAt<=t&&t-l.priceAt<=3000;
  }
  function shouldEmergencyBreachStop(l, nowMs) {
    if (!l || l.status !== 'OPEN' || l._closingInFlight || nowMs - (l.openedAt || 0) < 4000) return false;
    if (!transport || typeof transport._fetchJson !== 'function') return false;
    const rt = lotRuntime.get(l.id);
    if (!rt) return false;
    if (l.priceAt && nowMs - l.priceAt > 5000) return false;
    if (rt.fastBreachTriggered === true && currentPositionPrice(l, nowMs)) return true;
    if (!rt.stopBreachSince || (rt.stopBreachCount || 0) < 2 || nowMs - rt.stopBreachSince < 2500) return false;
    return true;
  }
  function desiredTrail(l) {
    if(l?.quoteEvidence&&!currentPositionPrice(l,clock()))return null;
    if (!l || !(l.slPct > 0) || !(l.entryPrice > 0)) return null;
    const bestPct = l.bestPct || 0;
    const bestR = bestPct / l.slPct;
    const curR = (l.curPct || 0) / l.slPct;
    const lev = finite(l.leverage) || 1;
    const bestRoi = bestPct * lev;
    const spreadPct = Math.max(0, (finite(l.spreadBps) ?? 0) / 10000);
    const tickPct = (finite(l.tickSize) > 0 && l.entryPrice > 0) ? (finite(l.tickSize) / l.entryPrice) : 0;
    const frictionExtra = (spreadPct >= 0.0004 || tickPct >= 0.0004) ? (spreadPct * 1.25 + tickPct * 1.50) : 0;
    const beBuf = Math.max(TRAIL.beFeeBuf + frictionExtra, l.slPct * TRAIL.beSlFrac);
    const snap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
    const pg = computeAdaptiveProfitGuard({ lot: l, runtime: lotRuntime.get(l.id) || null, snap, now: clock() });
    let lvlPct = null, phase = null;
    const autoPartialR = l.top3Arena ? TOP3_TRAIL.autoPartialAtR : TRAIL.autoPartialAtR;
    const prePartialWindow = !l.partialDone && bestR < autoPartialR && pg.pullbackRegime !== 'GENUINE_REVERSAL';
    const postPartialRunnerBand = Boolean(l.partialDone) && bestR < (l.top3Arena ? 3.00 : 2.20) && pg.pullbackRegime !== 'GENUINE_REVERSAL';
    const w30Trail = snap?.orderFlow?.windows?.['30s'];
    const buy30Trail = (w30Trail?.trades >= 25 && (w30Trail?.coverageMs ?? 30000) >= 24000) ? numOrNull(w30Trail.buyRatio) : null;
    const opp30Trail = buy30Trail === null ? null : (l.side === 'SHORT' ? buy30Trail : 1 - buy30Trail);
    const deadZoneFlowStall = (opp30Trail !== null && opp30Trail >= 0.60) || (numOrNull(pg.adversePulse) ?? 0) >= 0.36;
    const roiTrailActive = lev > 1 && bestRoi >= 0.24 && bestPct >= Math.max(0.0125, beBuf + 0.0040);
    const stallOrReversal = pg.velocityDecayStall === true || pg.pullbackRegime === 'GENUINE_REVERSAL' || deadZoneFlowStall;
    const stallDeadZoneRatchet = lev > 1 && !l.partialDone && stallOrReversal && bestR >= 0.75 && bestR < 0.98 && bestPct >= beBuf + 0.0012;
    const midRatchetActive = (lev > 1 && bestR >= 0.98 && bestPct >= beBuf + 0.0015) || stallDeadZoneRatchet;
    const roiBeActive = lev > 1 && l.slPct >= 0.018 && bestRoi >= 0.145 && bestPct >= 0.0110;
    const stallEarlyBeActive = stallOrReversal && bestR >= (l.top3Arena ? 0.58 : 0.62) && (l.curPct || 0) >= beBuf + TRAIL.curRoomPct * 1.6;
    const useAdaptiveTrail = roiTrailActive || midRatchetActive || (l.top3Arena
      ? (bestR >= TOP3_TRAIL.trailStartR || (pg.minRetainFrac > 0 && bestR >= 1.25))
      : (bestR >= TRAIL.trailStartR || (pg.minRetainFrac > 0 && bestR >= 1.25 && (l.partialDone || pg.pullbackRegime === 'GENUINE_REVERSAL' || pg.volUnitPct !== null))));
    if (useAdaptiveTrail) {
      if (prePartialWindow) {
        // Pre-partial (+0.75R..+1.20R/+1.35R): preserve runner breathing while ratcheting up cleanly
        // when real-time multi-horizon tape velocity decays sharply (EDEN +0.78R & PROM +1.15R giveback fix).
        const decayRetain = pg.velocityDecayStall
          ? clamp(0.46 + Math.max(0, pg.adversePulse - 0.32) * 0.45, 0.46, 0.62)
          : (stallDeadZoneRatchet ? 0.38 : 0.32);
        const preRetain = Math.max(
          roiTrailActive ? (bestRoi >= 0.35 && bestPct >= 0.0065 ? 0.55 : 0.45) : 0.32,
          decayRetain
        );
        lvlPct = Math.max(beBuf, bestPct * preRetain);
        phase = 'IZ_SUREN';
      } else {
        let structGapPct;
        if (l.top3Arena) {
          if (bestR >= TOP3_TRAIL.climaxAtR) structGapPct = Math.max(0.38 * l.slPct, 0.0038);
          else if (bestR >= TOP3_TRAIL.midAtR) structGapPct = Math.max(0.62 * l.slPct, 0.0055);
          else if (postPartialRunnerBand) structGapPct = Math.max(0.92 * l.slPct, 0.0065);
          else structGapPct = Math.max(0.65 * l.slPct, 0.0050);
        } else {
          const gapMult = bestR >= TRAIL.tightAtR ? TRAIL.tightGapR : (postPartialRunnerBand ? 0.65 : TRAIL.trailGapR);
          structGapPct = gapMult * l.slPct;
        }
        const revRunnerFloor = (l.partialDone && bestR < (l.top3Arena ? 3.00 : 2.20))
          ? (l.top3Arena ? Math.max(0.45 * l.slPct, 0.0075) : Math.max(0.40 * l.slPct, 0.0045))
          : 0;
        const gapPct = pg.effectiveGapPct !== null
          ? (pg.pullbackRegime === 'GENUINE_REVERSAL' ? Math.max(pg.effectiveGapPct, revRunnerFloor) : Math.max(pg.effectiveGapPct, structGapPct))
          : structGapPct;
        const rawRetain = Math.max(
          pg.minRetainFrac,
          roiTrailActive ? (bestRoi >= 0.35 && bestPct >= 0.0065 ? 0.55 : 0.45) : 0,
          midRatchetActive ? 0.32 : 0
        );
        const retainFrac = postPartialRunnerBand ? Math.min(rawRetain, l.top3Arena ? 0.25 : 0.34) : rawRetain;
        lvlPct = Math.max(beBuf, bestPct * retainFrac, bestPct - gapPct);
        phase = 'IZ_SUREN';
      }
    } else if (bestR >= (l.top3Arena ? TOP3_TRAIL.beAtR : TRAIL.beAtR) || roiBeActive || stallEarlyBeActive) {
      lvlPct = beBuf; phase = 'BASABAS';
    } else if ((l.stopPhase === 'KORUMA' || l.stopPhase === 'YARI_KORUMA') && bestR >= TOP3_TRAIL.yariKorumaTightBestR && curR >= 0.15) {
      lvlPct = TOP3_TRAIL.yariKorumaTightLvlFrac * l.slPct; phase = 'YARI_KORUMA';
    } else if (l.stopPhase === 'KORUMA' && bestR >= (l.top3Arena ? TOP3_TRAIL.yariKorumaBestR : 0.50) && curR >= (l.top3Arena ? TOP3_TRAIL.yariKorumaCurR : 0.25)) {
      lvlPct = (l.top3Arena ? TOP3_TRAIL.yariKorumaLvlFrac : -0.38) * l.slPct; phase = 'YARI_KORUMA';
    }
    // R2544.308 G KÂR MERDİVENİ: zirve ≥ 0,80R ise stop zirve kârının en az %60'ı (eski kural daha sıkıysa eski kural kalır)
    let merdiven = null;
    if (lvlPct !== null && merdivenAcik()) {
      const m = karMerdiveniTabani(bestR, bestPct, lvlPct);
      if (m.binding) { merdiven = { oldLvlPct: m.oldLvlPct, floorPct: m.lvlPct, bestR: r2(bestR) }; lvlPct = m.lvlPct; phase = 'IZ_SUREN'; }
    }
    if (lvlPct === null) return null;
    const L = l.side === 'LONG', curStopPct = L ? (l.stopPx - l.entryPrice) / l.entryPrice : (l.entryPrice - l.stopPx) / l.entryPrice;
    const maxSafeLvl = (l.curPct || 0) - TRAIL.curRoomPct * 1.5;
    if (lvlPct > maxSafeLvl) {
      if (phase === 'BASABAS' || phase === 'IZ_SUREN') {
        if (maxSafeLvl < beBuf) {
          if ((l.stopPhase === 'KORUMA' || l.stopPhase === 'YARI_KORUMA') && bestR >= (l.top3Arena ? TOP3_TRAIL.yariKorumaBestR : 0.50) && curR >= 0.10) {
            const ykFrac = bestR >= TOP3_TRAIL.yariKorumaTightBestR ? TOP3_TRAIL.yariKorumaTightLvlFrac : (l.top3Arena ? TOP3_TRAIL.yariKorumaLvlFrac : -0.38);
            lvlPct = ykFrac * l.slPct;
            phase = 'YARI_KORUMA';
            if (lvlPct > maxSafeLvl) return null;
          } else {
            return null;
          }
        } else {
          lvlPct = maxSafeLvl;
        }
      } else if (maxSafeLvl > curStopPct) {
        lvlPct = maxSafeLvl;
      } else {
        return null;
      }
    }
    const step = lvlPct - curStopPct;
    if (step <= 1e-9 || (phase === l.stopPhase && step < TRAIL.minStepR * l.slPct)) return null;
    if (merdiven && !(lvlPct > merdiven.oldLvlPct + 1e-12)) merdiven = null;
    return { wantPx: L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct), phase, ...(merdiven ? { merdiven } : {}) };
  }
  // R2544.308 G: iz süren stop taşıması. Merdiven bağlıysa eski kuralın stop seviyesi lotta saklanır; çıkışta karşılaştırma için.
  async function trailMove(l, d, reason = 'KAR_TAKIP') {
    if (!l || !d) return null;
    if (!d.merdiven) {
      const r = await moveStop(l, d.wantPx, d.phase, reason);
      if (r?.ok && !r.closedImmediate && l.merdiven) l.merdiven = null;
      return r;
    }
    const L = l.side === 'LONG';
    const eskiNow = L ? l.entryPrice * (1 + d.merdiven.oldLvlPct) : l.entryPrice * (1 - d.merdiven.oldLvlPct);
    const onceki = isNum(l.merdiven?.eskiStopPx) ? l.merdiven.eskiStopPx : l.stopPx;
    const eskiStopPx = isNum(onceki) ? (L ? Math.max(onceki, eskiNow) : Math.min(onceki, eskiNow)) : eskiNow;
    l.merdivenBekleyen = { eskiStopPx, bestR: d.merdiven.bestR, at: clock() };
    try {
      const r = await moveStop(l, d.wantPx, d.phase, 'KAR_MERDIVENI');
      if (r?.ok && !r.closedImmediate) {
        l.merdiven = { eskiStopPx, stopPx: r.stopPx, bestR: d.merdiven.bestR, at: clock() };
        telemetry.karMerdiveniTasima = (telemetry.karMerdiveniTasima || 0) + 1;
        saveOpen();
      }
      return r;
    } finally { delete l.merdivenBekleyen; }
  }

  async function applyJevManage(id, action, options = {}) {
    const startedAt=clock(),position=lots.get(id);
    const event={id,sym:position?.sym??null,side:position?.side??null,action,reason:options.reason??null,decision:options.decision??null,
      evidenceRef:options.evidenceRef??null,startedAt,quoteEvidence:position?.quoteEvidence||null};
    let result;
    try { result=await applyJevManageAction(id,action,options); }
    catch(error){
      const audit=recordManagementExecution(root,options.managementTrace,{...event,completedAt:clock(),result:{ok:false,reason:'EXECUTION_EXCEPTION'}});
      if(!audit.recorded){telemetry.managementAuditFailures=(telemetry.managementAuditFailures||0)+1;telemetry.lastAuditError=audit.reason;}
      throw error;
    }
    if(options.managementTrace){
      const audit=recordManagementExecution(root,options.managementTrace,{...event,completedAt:clock(),durationMs:clock()-startedAt,result});
      if(!audit.recorded){telemetry.managementAuditFailures=(telemetry.managementAuditFailures||0)+1;telemetry.lastAuditError=audit.reason;}
    }
    return result;
  }

  async function applyJevManageAction(id, action, { now = clock(), reason = null, evidenceRef = null, managementTrace = null, decision = null } = {}) {
    const l = lots.get(id); if (!l || l.status !== 'OPEN') return { ok: false, applied: false, reason: 'LOT_NOT_OPEN' };
    const act = String(action || '').toUpperCase();
    if (!['HOLD', 'TIGHTEN', 'PARTIAL_TP', 'EXIT_NOW'].includes(act)) return { ok: false, applied: false, reason: 'JEV_ACTION_INVALID' };
    const isLocal = reason === 'HYBRID_REFEREE_CAP_TIGHTEN' || reason === 'PRE_FUNDING_TAX_PROFIT_LOCK' || (!decision && evidenceRef === 'FREE_COMMITTEE');
    const actor = isLocal ? 'LOCAL_PROTECTION' : 'JEV_MODEL';
    const isModelDecision = !isLocal;
    const prevStopPx = numOrNull(l.stopPx);
    const logRow = {
      at: now, actor, isModelDecision, action: act, effectiveAction: act,
      applied: null, exchangeConfirmed: null, outcomeReason: 'PENDING',
      previousStopPx: prevStopPx, requestedStopPx: null,
      calculatedStopPx: null, finalStopPx: prevStopPx,
      pnlR: currentPositionPrice(l, now) ? r2(l.curPct / l.slPct) : null,
      reason: reason || null, evidenceRef, decision, requestId: managementTrace?.requestId || null
    };
    if (isModelDecision) {
      l.lastJev = { action: act, at: now, reason: reason || null, evidenceRef, decision, requestId: managementTrace?.requestId || null, applied: null, outcomeReason: 'PENDING', calculatedStopPx: null };
    } else {
      l.lastLocalProtection = { action: act, at: now, reason: reason || null, applied: null, outcomeReason: 'PENDING', calculatedStopPx: null };
    }
    if (!Array.isArray(l.jevManageLog)) l.jevManageLog = [];
    l.jevManageLog.push(logRow);
    if (l.jevManageLog.length > 8) l.jevManageLog = l.jevManageLog.slice(-8);
    saveOpen();
    let execRes = { ok: true, applied: false, exchangeConfirmed: false, reason: 'HOLD' };
    let effectiveAction = act, reqStopPx = null, calcStopPx = null;
    if (act === 'EXIT_NOW') {
      l.exitDecision348={at:now,requestId:logRow.requestId,actor,choice:decision?.choice??null,reason};
      try{execRes = await closeLot(l, 'JEV_CIK');}
      finally{if(!execRes?.ok||l.status==='OPEN')delete l.exitDecision348;}
      execRes = { ...execRes, applied: execRes?.ok === true, exchangeConfirmed: execRes?.ok === true };
    } else if (act === 'PARTIAL_TP' && !l.partialDone) {
      execRes = await partialTakeProfit(l, 'JEV_PARTIAL');
      execRes = { ...execRes, applied: execRes?.ok === true, exchangeConfirmed: execRes?.ok === true };
    } else if (act === 'TIGHTEN' || (act === 'PARTIAL_TP' && l.partialDone)) {
      const L = l.side === 'LONG', curPct = l.curPct || 0, slPct = l.slPct || 0.01;
      const curR = curPct / slPct, bestR = (l.bestPct || 0) / slPct;
      if (curR < TRAIL.jevTightMinR && bestR < 0.65) {
        execRes = { ok: false, applied: false, exchangeConfirmed: false, reason: 'TIGHTEN_TOO_EARLY' };
        recordStopReq(l, { actor, reason, phase: l.stopPhase, previousStopPx: prevStopPx, requestedRawPx: null, calculatedStopPx: null, applied: false, exchangeConfirmed: false, outcomeReason: 'TIGHTEN_TOO_EARLY' });
      } else {
        const autoPartR = l.top3Arena ? TOP3_TRAIL.autoPartialAtR : TRAIL.autoPartialAtR;
        const probs = decision?.probabilities && typeof decision.probabilities === 'object' ? decision.probabilities : null;
        const holdProbSum = probs ? (finite(probs.HOLD_THESIS) || 0) + (finite(probs.HOLD_UNCERTAIN) || 0) : null;
        const tightProb = probs ? (finite(probs.TIGHTEN_PROFIT) || 0) : null;
        const decConf = finite(decision?.confidence);
        if (act === 'TIGHTEN' && reason !== 'TOP3_RUNNER_TRAIL_CARRY' && !l.partialDone && bestR < autoPartR && ((decConf !== null && decConf < 0.45) || (holdProbSum !== null && tightProb !== null && holdProbSum > tightProb + 0.03))) {
          telemetry.weakTightenSkips = (telemetry.weakTightenSkips || 0) + 1;
          effectiveAction = 'HOLD';
          execRes = { ok: true, applied: false, exchangeConfirmed: false, action: 'HOLD', skippedWeakTighten: true, reason: 'WEAK_JEV_TIGHTEN_HELD_FOR_PARTIAL' };
          recordStopReq(l, { actor, reason, phase: l.stopPhase, previousStopPx: prevStopPx, requestedRawPx: null, calculatedStopPx: null, applied: false, exchangeConfirmed: false, outcomeReason: 'WEAK_JEV_TIGHTEN_HELD_FOR_PARTIAL' });
        } else {
          const runnerMinGap = (l.partialDone && bestR < (l.top3Arena ? 3.00 : 2.20))
            ? (l.top3Arena ? Math.max(0.48 * slPct, 0.0090) : Math.max(0.42 * slPct, 0.0050))
            : 0;
          const gap = Math.max(TRAIL.jevTightMinPct, TRAIL.jevTightGapR * slPct, runnerMinGap);
          const beBuf = Math.max(TRAIL.beFeeBuf, slPct * TRAIL.beSlFrac);
          const lvlPct = curPct > beBuf ? Math.max(beBuf, curPct - gap) : (curPct - gap);
          reqStopPx = L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct);
          execRes = await moveStop(l, reqStopPx, lvlPct >= beBuf ? 'IZ_SUREN' : 'JEV_SIKI', isLocal ? (reason || 'LOCAL_TIGHTEN') : 'JEV_TIGHTEN');
          calcStopPx = numOrNull(execRes?.calculatedStopPx) ?? numOrNull(execRes?.stopPx);
        }
      }
    }
    const outcomeReason = execRes?.reason ?? (execRes?.applied ? 'APPLIED' : (act === 'HOLD' ? 'HOLD' : 'NOT_APPLIED'));
    Object.assign(logRow, {
      effectiveAction,
      applied: Boolean(execRes?.applied),
      exchangeConfirmed: Boolean(execRes?.exchangeConfirmed),
      outcomeReason,
      requestedStopPx: numOrNull(reqStopPx),
      calculatedStopPx: calcStopPx,
      finalStopPx: numOrNull(l.stopPx)
    });
    if (isModelDecision && l.lastJev && l.lastJev.at === now && l.lastJev.requestId === logRow.requestId) {
      Object.assign(l.lastJev, { applied: logRow.applied, outcomeReason, calculatedStopPx: calcStopPx });
    } else if (!isModelDecision && l.lastLocalProtection && l.lastLocalProtection.at === now && l.lastLocalProtection.reason === logRow.reason) {
      Object.assign(l.lastLocalProtection, { applied: logRow.applied, outcomeReason, calculatedStopPx: calcStopPx });
    }
    if (managementTrace?.requestId) {
      const mSum = recentJevManageSummaries.find(s => s.requestId === managementTrace.requestId);
      const mp = mSum?.positions?.find(p => p.id === l.id);
      if (mp) mp.executionOutcome = { applied: logRow.applied, reason: outcomeReason, calculatedStopPx: calcStopPx, finalStopPx: logRow.finalStopPx, exchangeConfirmed: logRow.exchangeConfirmed };
    }
    saveOpen();
    return execRes;
  }

  // Display reconciliation runs outside the order-management lock. One worker bounds API pressure.
  function schedulePartialEvidence(){
    if(partialEvidenceJobs.size)return;
    const l=[...lots.values()].filter(l=>l.status==='OPEN'&&l.mode===modeNow()&&l.partialDone&&!l.partialRealized?.verified&&clock()-(l.partialEvidenceAttemptAt||0)>=30000)
      .sort((a,b)=>(a.partialEvidenceAttemptAt||0)-(b.partialEvidenceAttemptAt||0))[0];
    if(!l)return;l.partialEvidenceAttemptAt=clock();
    if(!l.partialOrder?.orderId||!l.entryOrderId){l.partialRealized={verified:false,reason:'ORDER_ID_MISSING',observedAt:clock()};return;}
    const snapshot={...l,partialOrder:{...l.partialOrder}},current=()=>lots.get(l.id)===l&&l.status==='OPEN'&&l.mode===modeNow()&&String(l.partialOrder?.orderId)===String(snapshot.partialOrder.orderId);
    const job=Promise.resolve().then(async()=>{
      try{
        const girisIdleri=Array.isArray(snapshot.entryOrderIds)&&snapshot.entryOrderIds.length?snapshot.entryOrderIds.map(String):[String(snapshot.entryOrderId)];
        const entries=[];for(const oid of girisIdleri){const r=await call('GET','/fapi/v1/userTrades',{symbol:snapshot.sym,orderId:oid,limit:'1000'});if(!Array.isArray(r)){entries.length=0;entries.push(null);break;}entries.push(...r);} // R2544.311 maker+taker
        if(entries[0]===null){if(current())l.partialRealized={verified:false,reason:'FILLS_UNAVAILABLE',observedAt:clock()};return;}
        if(!current())return;
        const exits=await call('GET','/fapi/v1/userTrades',{symbol:snapshot.sym,orderId:String(snapshot.partialOrder.orderId),limit:'1000'});
        if(!current())return;
        l.partialRealized=spartacusPartialEvidence(snapshot,entries,exits,clock());
        if(l.partialRealized.verified){saveOpen();journal('SPARTACUS_PARTIAL_RECONCILED',l.sym,{id:l.id,...l.partialRealized});}
      }catch{if(current())l.partialRealized={verified:false,reason:'FILL_LOOKUP_FAILED',observedAt:clock()};}
    }).finally(()=>partialEvidenceJobs.delete(l.id));
    partialEvidenceJobs.set(l.id,job);
  }

  // R2544.321 İLK 20 SN: lot başına bir kez, açılıştan 20 + 1,5 sn sonra. İşlem fiyatları çekirdeğin hız sınırlı imzasız kanalından (ağırlık 20).
  const ilk20Mesgul = new Set(); let ilk20TickMesgul = false;
  const uzamaBySym = new Map(); // R2544.327 HAREKET YORGUNLUĞU: JEV isteğinde hesaplanan son değer (sym → {at, LONG, SHORT}), lot etiketi için
  const vpinBySym = new Map(); // R2544.328 ZEHİRLİ AKIŞ & EMİLİM (VPIN + Roll): son hesaplanan değer (sym → {at, LONG, SHORT})
  async function ilk20Islemler(l, from, to) {
    const rows = new Map(); let start = from + 1, tam = false;
    for (let i = 0; i < ILK20.sayfa; i++) {
      const j = await call('GET', '/fapi/v1/aggTrades', { symbol: l.sym, startTime: String(start), endTime: String(to), limit: String(ILK20.limit) }, false);
      if (!Array.isArray(j)) return { rows: null, tam: false };
      for (const t of j) if (t && t.a != null) rows.set(String(t.a), t);
      if (ilk20Karar([...rows.values()], { side: l.side, entry: l.entryPrice, from, to, minPct: ilk20EsikPct(l.slPct) }).durum === 'ARTI_GORDU') return { rows: [...rows.values()], tam: true };
      if (j.length < ILK20.limit) { tam = true; break; }
      const sonT = Math.max(...j.map(t => finite(t?.T) || 0));
      if (!(sonT > start)) break; // aynı milisaniyede 1000+ işlem: ilerleme yok → eksik say (hiçbir şey yapılmaz)
      start = sonT; // aynı ms'nin kalanı yeniden gelir; kimlikle ayıklanır
    }
    return { rows: [...rows.values()], tam };
  }
  async function ilk20Degerlendir(l) {
    const from = finite(l.openedAt), to = from + ILK20.pencereMs;
    let res;
    try {
      const r = await ilk20Islemler(l, from, to);
      res = r.rows ? ilk20Karar(r.rows, { side: l.side, entry: l.entryPrice, from, to, minPct: ilk20EsikPct(l.slPct) }) : { durum: 'VERI_YOK', maxPct: null, n: 0 }; // R2544.327 A: +0,05R eşiği
      if (res.durum === 'ARTI_YOK' && !r.tam) res = { ...res, durum: 'EKSIK' };
    } catch (e) { res = { durum: 'HATA', maxPct: null, n: 0, hata: String(e?.message || e).slice(0, 80) }; }
    const kuralAcik = readConfig(root).ilk20Kural !== false;
    l.ilk20 = { surum: ILK20.surum, ...res, kuralAcik, bakildi: clock() };
    telemetry.ilk20 = telemetry.ilk20 || {}; telemetry.ilk20[res.durum] = (telemetry.ilk20[res.durum] || 0) + 1;
    if (res.durum === 'ARTI_YOK' && kuralAcik && stillOpen(l)) {
      const c = await closeLot(l, 'ILK20_ARTI_YOK').catch(e => ({ ok: false, reason: String(e?.message || e).slice(0, 80) }));
      l.ilk20.kapatma = c?.ok === false ? (c.reason || 'HATA') : 'KAPANDI';
      if (c?.ok === false) { telemetry.ilk20KapatmaHata = (telemetry.ilk20KapatmaHata || 0) + 1; saveOpen(); }
      return c;
    }
    saveOpen(); return null;
  }
  async function ilk20Tick(now = clock()) {
    if (ilk20TickMesgul) return null;
    ilk20TickMesgul = true;
    try {
      for (const l of [...lots.values()]) {
        if (l.ilk20 || l.top6Model || l.superpoz || l.roiAvci || l.status !== 'OPEN' || ilk20Mesgul.has(l.id)) continue;
        if (ilk20Muaf(l)) { l.ilk20 = { surum: R327.surum, durum: 'MUAF_YAPISAL', stopBasis: l.stopBasis, bakildi: now }; saveOpen(); continue; } // R2544.327 E
        const at = finite(l.openedAt); if (at === null) continue;
        const yas = now - at;
        if (yas < ILK20.pencereMs + ILK20.gecikmeMs) continue;
        if (yas > ILK20.enGecMs) { l.ilk20 = { surum: ILK20.surum, durum: 'GEC_KALDI', bakildi: now }; saveOpen(); continue; } // ör. çekirdek yeniden açıldı: eski lota dokunulmaz
        ilk20Mesgul.add(l.id);
        try { await ilk20Degerlendir(l); } finally { ilk20Mesgul.delete(l.id); }
      }
    } finally { ilk20TickMesgul = false; }
    return true;
  }
  function ilk20Status() { // gerçek sonuç: kesilen / tutulan lotların canlı net doları (ders kaydı)
    const grup = {};
    for (const x of brain.all()) {
      if (!x?.ilk20?.durum) continue;
      const k = x.why === 'ILK20_ARTI_YOK' ? 'KESILDI' : x.ilk20.durum === 'ARTI_YOK' ? 'KESILECEKTI_KURAL_KAPALI' : x.ilk20.durum;
      const g = grup[k] || (grup[k] = { n: 0, netUsd: 0 }); g.n++; g.netUsd = Math.round((g.netUsd + (finite(x.netUsd) || 0)) * 100) / 100;
    }
    return { surum: ILK20.surum, acik: cfg.ilk20Kural !== false, pencereSn: ILK20.pencereMs / 1000, sayac: telemetry.ilk20 || {}, kapatmaHata: telemetry.ilk20KapatmaHata || 0, grup };
  }
  // R329 Yeni TOP6 önerileri JEV ve standart yönetime gider. Yalnız eski lotlar sabit süreli planını korur.
  const TOP6_GECICI = new Set([...GECICI_ENGEL,'MM_STALE_BOOK', 'SPARTACUS_COMMANDER_RECOVERY_REQUIRED', 'SPARTACUS_SYMBOL_BUSY', 'BINANCE_CREDENTIALS_REQUIRED',
    'TOP6_JEV_BUSY', 'TOP6_KADEME_OKUNAMADI', 'SPARTACUS_OPEN_ERROR', 'SPARTACUS_SYMBOL_INFO_MISSING', 'SPARTACUS_LEVERAGE_REJECTED', 'TOP6_KAPALI']);
  let top6Mesgul = false, top6SonDeneme = { saat: null, at: 0 };
  function top6SureDoldu(l, now = clock()) { const t = finite(l?.top6Model?.sureSonuAt); return t !== null && now >= t; }
  async function top6Yonet(l) {
    if (!stillOpen(l)) return null;
    if (top6SureDoldu(l, clock())) return closeLot(l, 'TOP6_SURE');
    if (finite(l.tpPct) > 0 && finite(l.curPct) !== null && l.curPct >= l.tpPct) return closeLot(l, 'TOP6_HEDEF');
    return null;
  }
  async function top6ModelTick() {
    if (!top6Model || top6Mesgul || typeof top6Model.secimAl !== 'function') return null;
    cfg = readConfig(root);
    if (cfg.hilalSaldiri) return null; // R2544.351: Hilal modunda tüm odak Top-3 coinlerde
    if (cfg.top6Model === false) { try { top6Model.kapaliGordu?.(); } catch {} return null; }
    const now = clock(), s = top6Model.secimAl(now);
    if (!s || (top6SonDeneme.saat === s.saat && now - top6SonDeneme.at < 15e3)) return null;
    top6Mesgul = true;
    try {
      let r;
      if (!enabledNow(cfg) || !armed()) r = { ok: false, reason: 'TOP6_KAPALI' }; // SPARTACUS kapalı / CANLI arm değil: pencere içinde yeniden denenir (kayıt kirletmez)
      else if (top6LotSayisi() >= TOP6_MODEL.maxLot) r = block('TOP6_LOT_DOLU', s.sym); // simülasyon: 2 lot doluysa o saat atlanır
      else if ([...lots.values()].some(l => l.top6Model && l.sym === s.sym)) r = block('TOP6_AYNI_COIN_ACIK', s.sym);
      else if (!cfg.commanderScan || !cfg.jevEnabled || typeof jevCommander!=='function' || !fetchFrames)
        r=block('TOP6_JEV_REQUIRED',s.sym);
      else if (commanderBusy || !canUsePositionSlot(false).ok) r={ok:false,reason:'TOP6_JEV_BUSY'};
      else {
        warmSymbol?.(s.sym,{activeCandidate:true});
        const [frames,book,deriv]=await Promise.all([
          fetchFrames(s.sym,{fresh:true}).catch(()=>null),
          fetchBook?.(s.sym,{fresh:true}).catch(()=>null),getDerivCached(s.sym)
        ]);
        if(!frames||!(book?.bid>0&&book.ask>=book.bid)) r=block('SPARTACUS_FRESH_BOOK_MISSING',s.sym);
        else if(commanderBusy)r={ok:false,reason:'TOP6_JEV_BUSY'};
        else {
          const sym=s.sym,candidateAt=clock(),px=(book.bid+book.ask)/2;
          const uRow={...(lastUniverse.find(u=>u.sym===sym)||{sym,tier:s.sira<=6?'TOP6':'ADAY',rank:s.sira}),approach:'TOP6_MODEL'};
          const ev=evaluateCandidate({sym,frames,ticker:{symbol:sym,lastPrice:px},cfg,now:candidateAt});
          const top6Pick={sym,saat:s.saat,sira:s.sira,side:s.side,puan:s.puan,modelFiyat:s.modelFiyat??null,
            validUntil:s.sonAt??candidateAt+15000,advisoryOnly:true};
          const liq=typeof liquidationsOf==='function'?await Promise.resolve(liquidationsOf(sym,px)).catch(()=>null):null;
          if(commanderBusy)r={ok:false,reason:'TOP6_JEV_BUSY'};
          else {
            await reviewWithCommander({sym,uRow,ev,frames,book,candidateAt,deriv,liq,top6Pick});
            const lot=[...lots.values()].find(l=>l.sym===sym&&l.top6Pick?.saat===s.saat);
            r=lot?{ok:true,id:lot.id,side:lot.side}:{ok:false,reason:uRow.skipReason||'TOP6_JEV_NO_ENTRY'};
          }
        }
      }
      top6SonDeneme = { saat: s.saat, at: clock() };
      if (r?.ok || !TOP6_GECICI.has(r?.reason)) top6Model.isle(s.saat, r || { ok: false, reason: 'BILINMIYOR' });
      else { telemetry.top6GeciciEngel = (telemetry.top6GeciciEngel || 0) + 1; try { top6Model.deneme?.(s.saat, r?.reason); } catch {} }
      if (r?.ok) journal('TOP6_MODEL_ACILDI', s.sym, { saat: s.saat, side: r.side, modelSide:s.side, puan: s.puan, id: r.id ?? null, marj: cfg.top6ModelMarj });
      return r;
    } finally { top6Mesgul = false; }
  }
  async function manageTick() {
    if (managing || (!lots.size && !commanderPending.size)) return; managing = true;
    try {
      for (const p of [...commanderPending.values()]) {
        if (superSahip.has(p.id) || p.mode !== modeNow() || commanderInflight.has(p.cand.sym) || pendingUnreadable) continue;
        const creds = credentials();
        if (!credentialsReady(creds)) continue;
        commanderInflight.add(p.cand.sym);
        try { await settleCommanderOrder(p, null, creds, true); }
        catch (error) { lastError = 'spCommanderRecovery: ' + String(error?.message || error).slice(0, 80); }
        finally { commanderInflight.delete(p.cand.sym); }
      }
      const now = clock();
      const openLots=[...lots.values()].filter(stillOpen);
      if (openLots.length && typeof syncWatchedPositions === 'function') {
        try { syncWatchedPositions(openLots.map(x => x.sym)); } catch {}
      }
      if (openLots.length && typeof warmSymbol === 'function') {
        const openSyms = openLots.map(x => x.sym);
        const protSyms = [...new Set([...openSyms, ...lastUniverse.slice(0, 16).map(u => u.sym)])];
        openLots.forEach((l, i) => {
          try { warmSymbol(l.sym, i === 0 ? { localL2: true, position: true, batchSymbols: openSyms, l2Symbols: openSyms, protectedSymbols: protSyms } : { localL2: true, position: true }); } catch {}
        });
      }
      await Promise.all(openLots.map(refreshQuote));
      for (const l of openLots) {
        if (l.top6Model && stillOpen(l) && top6SureDoldu(l, clock())) { await closeLot(l, 'TOP6_SURE').catch(() => null); continue; } // R2544.320: 48 saat (fiyat tazeliğinden bağımsız)
        if (stillOpen(l) && !currentPositionPrice(l, clock()) && quoteJobsBySym.has(l.sym)) {
          await quoteJobsBySym.get(l.sym).catch(() => null);
        }
        if(!stillOpen(l)||!currentPositionPrice(l,clock())){
          if(stillOpen(l)){
            if(!l.awaitingFreshQuoteRecovery){
              l.awaitingFreshQuoteRecovery={sinceAt:clock(),lastReject:l.lastQuoteReject||null,exchangeStopProtected:l.stopAlgoId!=null};
            }else{
              l.awaitingFreshQuoteRecovery.lastReject=l.lastQuoteReject||l.awaitingFreshQuoteRecovery.lastReject||null;
              l.awaitingFreshQuoteRecovery.exchangeStopProtected=l.stopAlgoId!=null;
            }
            recordHybridSkip('STALE_OR_MISSING_POSITION_QUOTE',l,null);
          }
          continue;
        }
        if (l.pendingPostPartialBe && l.stopPhase === 'KORUMA') {
          const beRes = await moveStop(l, l.pendingPostPartialBe.wantPx, 'BASABAS', l.pendingPostPartialBe.reason).catch(() => null);
          if (beRes?.ok) {
            delete l.pendingPostPartialBe;
            if (l.partialProtectionAudit) {
              l.partialProtectionAudit.beMoveApplied = true;
              l.partialProtectionAudit.activeStopAlgoId = l.stopAlgoId ?? null;
              l.partialProtectionAudit.activeStopPx = numOrNull(l.stopPx);
            }
          } else if (beRes?.reason) {
            l.pendingPostPartialBe.lastFailReason = beRes.reason;
          }
        }
        if (shouldEmergencyBreachStop(l, clock())) {
          telemetry.markLagShields++;
          await closeLot(l, 'STOP').catch(() => null);
          continue;
        }
        if(l.entryBasisVerified===false){recoverBasis349(l).catch(()=>bump('basisReadError349'));continue;}
        if(tamMarjCalisan.has(l.id))continue;
        if (l.top6Model) { await top6Yonet(l).catch(e => { lastError = 'spTop6: ' + String(e?.message || e).slice(0, 80); }); continue; } // R2544.320: yalnız stop / hedef / süre
        if (l.superpoz) { await superYonet(l).catch(e => { lastError = 'spSuper: ' + String(e?.message || e).slice(0, 80); }); if (stillOpen(l) && tamMarjGerekli(l)) await tamMarjTamamla(l, 'YONETIM').catch(e => { lastError = 'spTamMarj: ' + String(e?.message || e).slice(0, 80); }); continue; } // R2544.365: stop / hedef / süre
        if (erkenIptalGerekli(l, clock())) { await closeLot(l, 'ERKEN_IPTAL').catch(() => null); continue; } // R2544.272
        if (tamMarjGerekli(l)) { await tamMarjTamamla(l, 'YONETIM').catch(e => { lastError = 'spTamMarj: ' + String(e?.message || e).slice(0, 80); }); if (!stillOpen(l)||l.entryBasisVerified===false||l.priceAt===null) continue; } // R2544.317
        // R2544.221/R2544.267: +1.20R (Top-3 +1.35R) veya >=+0.95R tepe sonrası belirgin kinematik hız tükenişinde otomatik kısmi kâr al!
        const bestRNow = l.slPct > 0 ? (l.bestPct || 0) / l.slPct : 0;
        const curRNow = l.slPct > 0 ? (l.curPct || 0) / l.slPct : 0;
        const autoPartialTargetR = l.top3Arena ? TOP3_TRAIL.autoPartialAtR : TRAIL.autoPartialAtR;
        const pgManageLoop = !l.partialDone && bestRNow >= 0.95
          ? computeAdaptiveProfitGuard({ lot: l, runtime: lotRuntime.get(l.id) || null, snap: typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null, now })
          : null;
        if (l.roiAvci) { await roiYonet(l).catch(e => { lastError = 'spRoiAvci: ' + String(e?.message || e).slice(0, 80); }); if (!stillOpen(l)) continue; } // R2544.315: ROI merdiveni otomatik kısmi kârın ve R iz süren stopun yerine geçer
        else {
        if (erkenKismiAcik() && erkenKismiGerekli(l)) await partialTakeProfit(l, 'ERKEN_KISMI_KAR').catch(() => null); // R2544.327/328 B: 0,60R'de %50 (20 çıkışta net eksiyse oto-kapanır)
        if (!l.partialDone && (bestRNow >= autoPartialTargetR || (pgManageLoop?.velocityDecayStall === true && curRNow >= 0.55))) {
          await partialTakeProfit(l, pgManageLoop?.velocityDecayStall ? 'HIZ_TUKENISI_KISMI_KAR' : 'OTO_KISMI_KAR').catch(() => null);
        }
        if (now - (l.lastMoveAt || 0) >= TRAIL.moveCoolMs) { const d = desiredTrail(l); if (d) await trailMove(l, d, 'KAR_TAKIP'); }
        }
        getDerivCached(l.sym).catch(() => null); // R2544.357: açık işlemin fonlama saati en çok 1 dk eski kalsın (beklemez)
        const lotFundSettle = evaluateSettlementAndRolloverRegime({
          now: clock(), side: l.side,
          deriv: recentDeriv(l.sym,clock()),
          slPct: l.slPct
        });
        if (fonlamaCikisi(lotFundSettle)) {
          bump('fonlamaCikisi');
          await closeLot(l, 'FONLAMA_CIKISI').catch(e => { lastError = 'spFonlama: ' + String(e?.message || e).slice(0, 80); });
          if (!stillOpen(l)) continue;
        }
        const curRLotLoop = (l.slPct > 0) ? ((l.curPct || 0) / l.slPct) : 0;
        if (lotFundSettle.paysFunding && lotFundSettle.msToFunding !== null && lotFundSettle.msToFunding <= 120_000
          && lotFundSettle.adverseFundingPct >= 0.30 && lotFundSettle.fundingCostR >= 0.25
          && curRLotLoop >= 0.55 && !l.fundingTightenedAt) {
          l.fundingTightenedAt = clock();
          await applyJevManageAction(l.id, 'TIGHTEN', { now: clock(), reason: 'PRE_FUNDING_TAX_PROFIT_LOCK' }).catch(() => null);
        }
      }
      const hasStopTouchFastPoll = [...lots.values()].some(l => stillOpen(l) && l.stopTouchFastPollAt && now - l.stopTouchFastPollAt <= 5000 && (!l.lastFastPosRiskAt || now - l.lastFastPosRiskAt >= 1500));
      const posCheckMinMs = hasStopTouchFastPoll ? 1000 : 3000;
      if (lots.size && transport && now - lastPosCheck >= posCheckMinMs) {
        lastPosCheck = now;
        if (hasStopTouchFastPoll) {
          for (const l of lots.values()) if (stillOpen(l) && l.stopTouchFastPollAt && now - l.stopTouchFastPollAt <= 5000) l.lastFastPosRiskAt = now;
        }
        telemetry.positionRisk={...telemetry.positionRisk,lastCheckAt:clock()};
        try {
          const rows = await call('GET', '/fapi/v3/positionRisk', {});
          if(!Array.isArray(rows))throw new Error('POSITION_RISK_SCHEMA_INVALID');
          telemetry.positionRisk={...telemetry.positionRisk,lastOkAt:clock(),consecutiveErrors:0,lastExchangeCode:null,lastHttpStatus:null};
          if(lastError?.startsWith('spPosRisk:'))lastError=null;
          if (Array.isArray(rows)) for (const l of [...lots.values()]) {
            if (l.status !== 'OPEN' || clock() - l.openedAt < 3000) continue;
            l.liquidation=spartacusRiskEvidence(l,rows,clock());
            const amt = rows.filter(r => r.symbol === l.sym && (!l.hedge || r.positionSide === l.side)).reduce((a, r) => a + (finite(r.positionAmt) || 0), 0);
            if (!(l.side === 'LONG' ? amt > 0 : amt < 0)) {
              const detSource = hasStopTouchFastPoll && l.stopTouchFastPollAt && now - l.stopTouchFastPollAt <= 5000 ? 'STOP_TOUCH_FAST_POLL' : 'POSITION_RISK_POLL';
              l.status = 'CLOSING';
              await finalize(l, 'BORSA', { detectedAt: clock(), source: detSource });
            }
          }
        } catch (e) {
          lastError = 'spPosRisk: ' + String(e?.message || e).slice(0, 80);
          telemetry.positionRisk={...telemetry.positionRisk,lastErrorAt:clock(),consecutiveErrors:(telemetry.positionRisk?.consecutiveErrors||0)+1,
            lastExchangeCode:e?.body?.code==null?null:Number(e.body.code),lastHttpStatus:e?.status??null};
        }
      }
      schedulePartialEvidence();
      // R2544.297+: normal inceleme 30 sn; olay tetiklemeli hızlı değerlendirme (akış dönüşü, duvar çekilmesi, stop yaklaşma, yapı kırılımı) en erken 6 sn.
      cfg = readConfig(root);
      const anyHilalManage = lots.size > 0 && (cfg.hilalSaldiri || [...lots.values()].some(l => l.status === 'OPEN' && l.hilalSaldiri));
      if ((anyHilalManage || (cfg.jevEnabled && typeof jevManage === 'function')) && lots.size) {
        const manageMode = resolveManageMode(cfg);
        const hybridMode = manageMode === 'REFEREE' || manageMode === 'AGENTS_ONLY';
        const triggerByLot = new Map();
        const due = [...lots.values()].filter(l => {
          if(l.entryBasisVerified===false||tamMarjCalisan.has(l.id))return false;
          if (l.status !== 'OPEN' || l.top6Model) return false; // R2544.320: TOP6-MODEL lotu JEV/kurul yönetimine girmez (plan: stop/hedef/süre)
          if (l.superpoz) return false; // R2544.368: Zirve ve dönüş işlemlerinin çıkışı kendi kuralında; ordu kısmi satamaz, stop taşıyamaz, kapatamaz
          if (hybridMode && !currentPositionPrice(l, clock())) return false; // R2544.346 USELESS: keep STALE_OR_MISSING_POSITION_QUOTE intact and avoid polluting lastJevAttemptAt
          const {trig,snap}=previewReview(l);
          if (hybridMode) {
            const rawSig = rawManageTrigger(l, { now: clock(), snap });
            const persistentUrgent = rawSig.urgent === true && rawSig.elapsedMs >= 25_000;
            if (!trig.urgent && !persistentUrgent) {
              if (trig.due) {
                l.lastJevAttemptAt = clock();
                telemetry.hybridLocalHolds = (telemetry.hybridLocalHolds || 0) + 1;
                recordHybridSkip(trig.reason === 'EVENT_UNCHANGED' ? 'DUPLICATE_TRIGGER_UNCHANGED' : 'ROUTINE_NO_URGENT_EVENT', l, null);
              }
              return false;
            }
            const effTrig = trig.urgent ? trig : rawSig;
            triggerByLot.set(l.id, effTrig);
            l.lastReviewEvent = reviewEvent(l, effTrig, snap);
            return true;
          }
          if(trig.due){triggerByLot.set(l.id,trig);l.lastReviewEvent=reviewEvent(l,trig,snap);return true;}
          return false;
        });
        if (due.length) {
          const framesByLot = new Map();
          for (const l of due) l.lastJevAttemptAt = clock();
          let openList = await Promise.all(due.map(async l => {
            let chartPulse = null, mLiveRaw = null, microContext=managementMicroContext(null,clock(),l.sym,false);
            if (typeof fetchFrames === 'function') {
              try {
                const fr = await fetchFrames(l.sym, { fresh: true });
                const k1 = normCandles(fr?.['1m']), k5 = normCandles(fr?.['5m']), k15 = normCandles(fr?.['15m']);
                const k30 = normCandles(fr?.['30m']), k1h = normCandles(fr?.['1h']), k4h = normCandles(fr?.['4h']);
                let rt = lotRuntime.get(l.id);
                if (!rt) { rt = { samples: [], atr1mPct: null, atr5mPct: null }; lotRuntime.set(l.id, rt); }
                const pxRef = finite(l.curPx) || finite(l.entryPrice);
                if (pxRef > 0 && Array.isArray(k5) && k5.length >= 15) {
                  const atr5 = fiboLib.atrSeries(k5, 14).at(-1);
                  if (atr5 > 0) rt.atr5mPct = atr5 / pxRef;
                }
                if (pxRef > 0 && Array.isArray(k1) && k1.length >= 15) {
                  const atr1 = fiboLib.atrSeries(k1, 14).at(-1);
                  if (atr1 > 0) rt.atr1mPct = atr1 / pxRef;
                }
                const safeStruct = (arr, tf) => { try { return Array.isArray(arr) && arr.length >= 20 ? engine.structure(arr, tf) : null; } catch { return null; } };
                const a5 = safeStruct(k5, '5m'), a15 = safeStruct(k15, '15m');
                const a30 = safeStruct(k30, '30m'), a1h = safeStruct(k1h, '1h'), a4h = safeStruct(k4h, '4h');
                const higherPulse = {};
                for (const [tf, st] of [['30m', a30], ['1h', a1h], ['4h', a4h]]) {
                  const s = summarizeHigherFramePulse(st);
                  if (s) higherPulse[tf] = s;
                }
                mLiveRaw = typeof microstructureOf === 'function' ? await Promise.resolve(microstructureOf(l.sym, l.side, recentDeriv(l.sym,clock()))).catch(() => ({available:false,reason:'MICRO_OBSERVATION_FAILED'})) : {available:false,reason:'MICRO_PROVIDER_UNAVAILABLE'};
                microContext=managementMicroContext(mLiveRaw,clock(),l.sym,true);
                framesByLot.set(l.id, fr);reviewFrames.set(l,fr);
                const mapPat = (st, tf) => (Array.isArray(st?.patterns) ? st.patterns : []).slice(0, 4).map(p => ({ tf, name: p.type ?? p.name ?? null, side: p.side ?? null, status: p.status ?? null }));
                chartPulse = {
                  m5Trend: a5?.trend || null, m15Trend: a15?.trend || null,
                  m5Bos: a5?.breakOfStructure || a5?.swingStructure?.event || null,
                  m15Bos: a15?.breakOfStructure || a15?.swingStructure?.event || null,
                  m15Closed: k15?.length ? { at: k15.at(-1).closeTime, open: k15.at(-1).open, high: k15.at(-1).high, low: k15.at(-1).low, close: k15.at(-1).close } : null,
                  m5Candle: a5?.candle ? { dir: a5.candle.direction, bodyPct: a5.candle.bodyPct, upWick: a5.candle.upperWickPct, loWick: a5.candle.lowerWickPct } : null,
                  m5Patterns: mapPat(a5, '5m'),
                  m15Patterns: mapPat(a15, '15m'),
                  ...(Object.keys(higherPulse).length ? { higherPulse } : {}),
                  rsi15: a15?.rsi14 ?? null,
                  levels:{buySideLiquidity:a15?.buySideLiquidity??null,sellSideLiquidity:a15?.sellSideLiquidity??null,
                    fvg:(a15?.recentFairValueGaps||[]).slice(-3),swingStructure:a15?.swingStructure??null},
                  microState: mLiveRaw?.state || null, cvd120s: mLiveRaw?.cvdQuote120s ?? null
                };
              } catch {}
            }
            await refreshQuote(l);
            if (mLiveRaw) microContext = managementMicroContext(mLiveRaw, clock(), l.sym, Boolean(currentPositionPrice(l, clock())));
            const lotSnapNow = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
            const pgPos = computeAdaptiveProfitGuard({
              lot: l,
              runtime: lotRuntime.get(l.id) || null,
              snap: lotSnapNow,
              now: clock()
            });
            const pgPulse = lotSnapNow ? computeVolatilePulseKinematics({ snap: lotSnapNow, frames: framesByLot.get(l.id) || null, deriv: recentDeriv(l.sym,clock()), now: clock() }) : null;
            const kgLot = kartalGoz({symbol:l.sym,now:clock(),stream:lotSnapNow,verifiedBook:currentPositionPrice(l,clock())?{symbol:l.sym,...l.quoteEvidence?.last}:null,frames:framesByLot.get(l.id),deriv:recentDeriv(l.sym,clock()),tickSize:finite(l.tickSize)});
            const higherFormations = chartPulse ? [
              ...(chartPulse.m5Patterns || []),
              ...(chartPulse.m15Patterns || []),
              ...Object.entries(chartPulse.higherPulse || {}).flatMap(([tf, v]) => (v?.patterns || []).map(p => ({ tf, ...p })))
            ] : null;
            const execCtx = executionContextEvidence(l,framesByLot.get(l.id),microContext,clock(),{
              kartalGoz: kgLot,
              higherTrends: chartPulse ? {
                '5m': chartPulse.m5Trend, '15m': chartPulse.m15Trend,
                '30m': chartPulse.higherPulse?.['30m']?.trend ?? null,
                '1h': chartPulse.higherPulse?.['1h']?.trend ?? null,
                '4h': chartPulse.higherPulse?.['4h']?.trend ?? null
              } : null,
              formations: higherFormations
            });
            const sigAt = clock();
            l.lastManageSignals = { at: sigAt, mmTrapRisk: execCtx.mmTrapRisk, flowContradiction: execCtx.flowContradiction };
            const pMM=observeMM(l.sym,recentDeriv(l.sym,clock()));
            l.mmLastManage=mmState.brief(pMM);
            if (!Array.isArray(l.manageSignalHistory)) l.manageSignalHistory = [];
            l.manageSignalHistory.push({ at: sigAt, mmTrapRisk: execCtx.mmTrapRisk, flowContradiction: execCtx.flowContradiction, mmLastManage: l.mmLastManage });
            if (l.manageSignalHistory.length > 4) l.manageSignalHistory.splice(0, l.manageSignalHistory.length - 4);
            auditMM('MANAGE',l.sym,pMM,{id:l.id,side:l.side});
            const revTrig = triggerByLot.get(l.id) || null;
            return {
              id: l.id, sym: l.sym, side: l.side, setup: l.setup, ...executionIdentity(l), lane: l.lane || 'STANDARD', top3Arena: l.top3Arena === true, entryContext:l.entryContext?{...l.entryContext,...executionIdentity(l)}:{available:false,reason:'ENTRY_CONTEXT_NOT_RECORDED'},microContext,
              kartalGoz:kgLot, ...(l.mmLastManage?{mm:l.mmLastManage}:{}),
              executionContext:execCtx,
              ...(revTrig ? { reviewTrigger: { reason: revTrig.reason, urgent: revTrig.urgent, elapsedMs: revTrig.elapsedMs } } : {}),
              ageSec: Math.round((now - l.openedAt) / 1000),
              stopCosts:stopCostEvidence(l,null,null),
              strategyAuthority: ['1m','5m'].includes(executionIdentity(l).ownerTF)?'JEV_EXIT_FINAL':'15M_THESIS_GUARD',
              entry: l.entryPrice, stopPx: l.stopPx, targetPx: l.targetPx ?? null,
              stopPhase: l.stopPhase, partialDone: l.partialDone,

              marketLiquidations:typeof liquidationsOf==='function'?await Promise.resolve(liquidationsOf(l.sym,l.curPx)).then(x=>x?.marketOverlay||null).catch(()=>null):null,
              slippageBps: l.slippageBps, chartPulse,

              thesisGuard: computeThesisGuard(l, chartPulse, microContext),
              profitGuard: { volPct: pgPos.volUnitPct !== null ? r4(pgPos.volUnitPct * 100) : null, regime: pgPos.pullbackRegime, minRetainPct: Math.round(pgPos.minRetainFrac * 100), adversePulse: pgPos.adversePulse, velocityDecayStall: pgPos.velocityDecayStall },
              ...(pgPulse ? { volatilePulse: pgPulse.wire } : {}),
              lessons: brain.jevContext(l.sym, l.side, l.setup, l.mode)
            };
          }));
          // A slow second position or liquidation request can age the first quote.
          await Promise.all(due.map(refreshQuote));
          const packedAt = clock();
          for (const position of openList) {
            const current=lots.get(position.id);
            if(!current||!stillOpen(current))continue;
            Object.assign(position,positionPriceFields(current,packedAt));
            const frCur = framesByLot.get(position.id);
            if (position.chartPulse && frCur) {
              position.chartPulse.packedAt = packedAt;
              position.chartPulse.frames = spartacusFrameContext(frCur, packedAt);
            }
            let barsCur = null;
            try { barsCur = normCandles(frCur?.['1m']); } catch {}
            position.exitContext = current.lastExitContext = mmState.exitContext({ row: position, bars: barsCur, now: packedAt });
            position.multiHorizonFlow = current.lastMultiHorizonFlow = buildManageMultiHorizonFlow({
              side: position.side, exitContext: position.exitContext, executionContext: position.executionContext,
              kartalGoz: position.kartalGoz, mm: position.mm, microContext: position.microContext,
              quoteEvidence: current.quoteEvidence, now: packedAt
            });
            const zfPre = computeManagementZoneAndFeasibility({
              lot: current, quoteEvidence: current.quoteEvidence, multiHorizonFlow: position.multiHorizonFlow,
              exitContext: position.exitContext, executionContext: position.executionContext,
              kartalGoz: position.kartalGoz, thesisGuard: position.thesisGuard, profitGuard: position.profitGuard, now: packedAt
            });
            position.midZoneManagement = zfPre.midZoneManagement;
            position.actionFeasibility = zfPre.actionFeasibility;
            position.sourceProvenance = buildSourceProvenanceManifest({
              stage: 'MANAGEMENT', at: packedAt, book: current.quoteEvidence?.last,
              kartalGoz: position.kartalGoz, mm: position.mm, deriv: recentDeriv(position.sym, packedAt)
            });
          }
          for(let i=openList.length-1;i>=0;i--)if(!stillOpen(due[i]))openList.splice(i,1);
          if(!openList.length)return;
          // R2544.351: Hilal modunda açık pozisyonlar 0 ms uzak JEV/Kurul beklemesiyle %100 otonom 3.556 savaşçı tarafından yönetilir.
          const hilalManagedRows = [];
          for (let i = openList.length - 1; i >= 0; i--) {
            const posRow = openList[i];
            const lotH = lots.get(posRow.id);
            if (lotH && stillOpen(lotH) && (cfg.hilalSaldiri || lotH.hilalSaldiri)) {
              hilalManagedRows.push({ posRow, lot: lotH });
              openList.splice(i, 1);
            }
          }
          for (const { posRow, lot: lotH } of hilalManagedRows) {
            if (!stillOpen(lotH)) continue;
            const snapH = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(lotH.sym) : null;
            const hDec = hilalLib.evaluateHilalPosition({
              lot: lotH, snap: snapH, kartalGoz: posRow.kartalGoz, chartPulse: posRow.chartPulse,
              executionContext: posRow.executionContext, multiHorizonFlow: posRow.multiHorizonFlow,
              thesisGuard: posRow.thesisGuard, profitGuard: posRow.profitGuard,
              beFeeBuf: TRAIL.beFeeBuf, beSlFrac: TRAIL.beSlFrac, curRoomPct: TRAIL.curRoomPct, now: clock()
            });
            telemetry.hilalManageTicks = (telemetry.hilalManageTicks || 0) + 1;
            lotH.lastHilalManage = { at: clock(), ...hDec };
            if (hDec.action === 'LOCK_FEE_BE' && numOrNull(hDec.wantStopPx) !== null && !nefesVar(lotH)) {
              const mv = await moveStop(lotH, hDec.wantStopPx, 'BASABAS', 'HILAL_KAR_KALKANI_BE').catch(() => null);
              if (mv?.ok) hilalStore.recordManage('LOCK_FEE_BE', { sym: lotH.sym, side: lotH.side });
            } else if (hDec.action === 'PARTIAL_TP') {
              const pt = await partialTakeProfit(lotH, 'HILAL_ZIRVE_HASAT').catch(() => null);
              if (pt?.ok) hilalStore.recordManage('PARTIAL_TP', { sym: lotH.sym, side: lotH.side });
            } else if (hDec.action === 'TIGHTEN') {
              const tg = await applyJevManage(lotH.id, 'TIGHTEN', { now: clock(), reason: 'HILAL_DALGA_SIKILASTIR', evidenceRef: 'HILAL_SWARM_3556' }).catch(() => null);
              if (tg?.applied) hilalStore.recordManage('TIGHTEN', { sym: lotH.sym, side: lotH.side });
            } else if (hDec.action === 'EXIT_NOW') {
              hilalStore.recordManage('EXIT_NOW', { sym: lotH.sym, side: lotH.side });
              await closeLot(lotH, 'HILAL_CIKIS').catch(() => null);
            }
          }
          if (!openList.length || !cfg.jevEnabled || typeof jevManage !== 'function') return;
          if (hybridMode) {
            const escalated = [];
            for (const posRow of openList) {
              const lot = lots.get(posRow.id);
              if (!lot || !stillOpen(lot)) continue;
              const revTrig = triggerByLot.get(lot.id) || null;
              const danger = evaluateHybridRefereeDanger(lot, posRow, revTrig);
              const nowCheck = clock();
              const commElapsed = nowCheck - (lot.lastCommitteeManageAt || 0);
              const worseForComm = Number.isFinite(lot.lastCommitteeManageR) && danger.curR <= lot.lastCommitteeManageR - 0.20;
              if (!danger.askFreeCommittee) {
                telemetry.hybridLocalHolds = (telemetry.hybridLocalHolds || 0) + 1;
                recordHybridSkip('LOCAL_NO_DANGER', lot, danger);
                lot.lastHybridManage = { at: nowCheck, stage: 'LOCAL_AGENTS', action: 'HOLD', signals: danger.signals };
                continue;
              }
              if (commElapsed < 20_000 && !danger.execEmerg && !worseForComm) {
                telemetry.hybridLocalHolds = (telemetry.hybridLocalHolds || 0) + 1;
                recordHybridSkip('COMMITTEE_COOLDOWN_20S', lot, danger);
                lot.lastHybridManage = { at: nowCheck, stage: 'LOCAL_AGENTS', action: 'HOLD', signals: danger.signals };
                continue;
              }
              const commRes = (cfg.committeeEnabled && typeof committeeManageVote === 'function')
                ? await Promise.resolve().then(() => committeeManageVote(posRow)).catch(() => { recordHybridSkip('COMMITTEE_POLL_ERROR', lot, danger); return null; })
                : null;
              telemetry.hybridCommitteePolls = (telemetry.hybridCommitteePolls || 0) + 1;
              if (commRes) telemetry.committeeCalls++;
              lot.lastCommitteeManageAt = clock();
              lot.lastCommitteeManageR = danger.curR;
              const voters = commRes?.voters || 0;
              const exitV = commRes?.counts?.EXIT_NOW || 0;
              const partV = commRes?.counts?.PARTIAL_TP || 0;
              const tightV = commRes?.counts?.TIGHTEN_STOP || 0;
              const freeAlarm = voters > 0
                ? (commRes.majority === 'EXIT_NOW' || commRes.majority === 'PARTIAL_TP' || exitV >= 2 || (exitV + partV >= Math.ceil(voters / 2) && exitV >= 1))
                : danger.severeLocalDanger;
              // R329 Free votes provide context only. AGENTS_ONLY has no authority to pay or close.
              if (!freeAlarm || manageMode==='AGENTS_ONLY') {
                telemetry.hybridCommitteeHolds=(telemetry.hybridCommitteeHolds||0)+1;
                recordHybridSkip(manageMode==='AGENTS_ONLY'?'AGENTS_ONLY_MODE':'COMMITTEE_NO_ALARM', lot, danger);
                lot.lastHybridManage={at:clock(),stage:'FREE_COMMITTEE',action:'HOLD',majority:commRes?.majority||null,voters};
                auditMM('ADVISORY',lot.sym,null,{id:lot.id,mode:manageMode,majority:commRes?.majority||null,voters,exitV,partV,tightV});
                continue;
              }
              const maxCalls = danger.bestR >= 2.0 ? Math.max(3, cfg.jevManageMaxCalls) : cfg.jevManageMaxCalls;
              const baseCoolMs = cfg.jevManageCooldownSec * 1000;
              const qDec = evaluateRefereeQuotaDecision({ lot, danger, posRow, revTrig, maxCalls, baseCoolMs, now: clock(), confirmedAlarm: freeAlarm && voters > 0, severeLocalWithoutCommittee: voters === 0 && danger.severeLocalDanger });
              const usedCalls = lot.jevRefereeCalls || 0;
              if (!qDec.allow) {
                telemetry.hybridCooldownSkips = (telemetry.hybridCooldownSkips || 0) + 1;
                recordHybridSkip(qDec.skipReason, lot, danger);
                const lastCapBestR = numOrNull(lot.lastHybridCapTightenBestR);
                const sinceCapTighten = clock() - (lot.lastHybridCapTightenAt || 0);
                const canCapTighten = qDec.skipReason === 'QUOTA_EXHAUSTED'
                  && danger.severeLocalDanger
                  && (danger.curR >= TRAIL.jevTightMinR || danger.bestR >= 0.65)
                  && sinceCapTighten >= 90_000
                  && (lastCapBestR === null || danger.bestR >= lastCapBestR + 0.60);
                if (canCapTighten) {
                  lot.lastHybridCapTightenAt = clock();
                  lot.lastHybridCapTightenBestR = danger.bestR;
                  const capRes = await applyJevManage(lot.id, 'TIGHTEN', {
                    now: clock(), reason: 'HYBRID_REFEREE_CAP_TIGHTEN', evidenceRef: 'FREE_COMMITTEE'
                  }).catch(() => null);
                  if (capRes?.applied) telemetry.hybridLocalTightens = (telemetry.hybridLocalTightens || 0) + 1;
                  else telemetry.hybridLocalTightenNoops = (telemetry.hybridLocalTightenNoops || 0) + 1;
                }
                continue;
              }
              lot.prevJevRefereeAt = lot.lastJevRefereeAt ?? 0;
              lot.prevJevRefereeR = lot.lastJevRefereeR ?? null;
              lot.jevRefereeCalls = usedCalls + 1;
              if (qDec.recovery || qDec.postQuotaDanger350) lot.postQuotaExtraUsed350 = true;
              lot.lastJevRefereeAt = clock();
              lot.lastJevRefereeR = danger.curR;
              lot.lastJevRefereePendingSignalsKey = qDec.signalsKey;
              telemetry.hybridRefereeEscalations = (telemetry.hybridRefereeEscalations || 0) + 1;
              posRow.freeCommitteeAlarm = commRes
                ? { ...commRes, localDangerSignals: danger.signals, postUncertainAcceleration: qDec.postUncertainAcceleration, postHoldConfirmedBreakdown: qDec.postHoldConfirmedBreakdown, cooldownRule: qDec.cooldownRule }
                : { voters: 0, majority: null, fallbackReason: 'FREE_COMMITTEE_UNAVAILABLE_SEVERE_LOCAL_DANGER', localDangerSignals: danger.signals, postUncertainAcceleration: qDec.postUncertainAcceleration, postHoldConfirmedBreakdown: qDec.postHoldConfirmedBreakdown, cooldownRule: qDec.cooldownRule };
              Object.defineProperty(posRow, '_quotaDecision', { value: qDec, enumerable: false, configurable: true });
              lot.lastHybridManage = { at: clock(), stage: 'JEV_REFEREE', callIndex: lot.jevRefereeCalls, maxCalls, signals: danger.signals, postUncertainAcceleration: qDec.postUncertainAcceleration, postHoldConfirmedBreakdown: qDec.postHoldConfirmedBreakdown, cooldownRule: qDec.cooldownRule };
              escalated.push(posRow);
            }
            openList = escalated;
            if (!openList.length) return;
          }
          // R330: a committee wait may span a minute boundary or even a position close.
          if(hybridMode)await Promise.all(openList.map(row=>{
            const l=lots.get(row.id);
            return l&&stillOpen(l)?refreshQuote(l):undefined;
          }));
          openList=openList.filter(row=>{const l=lots.get(row.id);return l&&stillOpen(l)});
          if(!openList.length)return;
          try {
            const manageBrain = { ...brain.digest(modeNow()).total, exitAlternatives: brain.exitSummary(modeNow()) };
            for(const row of openList){
              const l=lots.get(row.id);
              const sendAt=clock(),fr=framesByLot.get(row.id);
              Object.assign(row,positionPriceFields(l,sendAt),{stopPx:l.stopPx,stopPhase:l.stopPhase,partialDone:l.partialDone});
              if(row.chartPulse&&fr){
                row.chartPulse.packedAt=sendAt;
                row.chartPulse.frames=spartacusFrameContext(fr,sendAt);
              }
              if(fr)row.visualChart=encodeVisualChart(fr,sendAt,row.curPx??l.curPx,[{side:l.side,px:l.entryPrice,stopPx:l.stopPx,targetPx:l.targetPx,ownerTF:executionIdentity(l).ownerTF,stopBasis:l.stopBasis}]);
              let bars=null;
              try{bars=normCandles(fr?.['1m']);}catch{}
              row.exitContext=l.lastExitContext=mmState.exitContext({row,bars,now:sendAt});
              const snapNow = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
              row.kartalGoz = kartalGoz({ symbol: l.sym, now: sendAt, stream: snapNow, verifiedBook: currentPositionPrice(l, sendAt) ? { symbol: l.sym, ...l.quoteEvidence?.last } : null, frames: fr, deriv: recentDeriv(l.sym, sendAt), tickSize: numOrNull(l.tickSize) });
              const higherFormsSend = row.chartPulse ? [
                ...(row.chartPulse.m5Patterns || []),
                ...(row.chartPulse.m15Patterns || []),
                ...Object.entries(row.chartPulse.higherPulse || {}).flatMap(([tf, v]) => (v?.patterns || []).map(p => ({ tf, ...p })))
              ] : null;
              row.executionContext = executionContextEvidence(l, fr, row.microContext, sendAt, {
                kartalGoz: row.kartalGoz,
                higherTrends: row.chartPulse ? {
                  '5m': row.chartPulse.m5Trend, '15m': row.chartPulse.m15Trend,
                  '30m': row.chartPulse.higherPulse?.['30m']?.trend ?? null,
                  '1h': row.chartPulse.higherPulse?.['1h']?.trend ?? null,
                  '4h': row.chartPulse.higherPulse?.['4h']?.trend ?? null
                } : null,
                formations: higherFormsSend
              });
              if(mmObserver){
                const snap=observeMM(l.sym,recentDeriv(l.sym,sendAt));
                row.mm=l.mmLastManage=mmState.brief(snap);
                auditMM('MANAGE_SEND',l.sym,snap,{id:l.id,side:l.side,exitContext:row.exitContext});
              }
              row.multiHorizonFlow=l.lastMultiHorizonFlow=buildManageMultiHorizonFlow({side:l.side,exitContext:row.exitContext,executionContext:row.executionContext,kartalGoz:row.kartalGoz,mm:row.mm,microContext:row.microContext,quoteEvidence:l.quoteEvidence,now:sendAt});
              const zoneFeas=computeManagementZoneAndFeasibility({lot:l,quoteEvidence:l.quoteEvidence,multiHorizonFlow:row.multiHorizonFlow,exitContext:row.exitContext,executionContext:row.executionContext,kartalGoz:row.kartalGoz,thesisGuard:row.thesisGuard,profitGuard:row.profitGuard,now:sendAt});
              row.midZoneManagement=zoneFeas.midZoneManagement;
              row.actionFeasibility=zoneFeas.actionFeasibility;
              row.sourceProvenance=buildSourceProvenanceManifest({stage:'MANAGEMENT',at:sendAt,book:l.quoteEvidence?.last,kartalGoz:row.kartalGoz,mm:row.mm,deriv:recentDeriv(l.sym,sendAt)});
              row.sourceProvenance.sentAt=sendAt;
              row.stopExecutionStress=r350.stopStress({side:l.side,entryPx:l.entryPrice,stopPx:l.stopPx,qty:l.qty,
                notionalUsd:l.qty>0&&(row.curPx??l.curPx??l.entryPrice)>0?l.qty*(row.curPx??l.curPx??l.entryPrice):null,
                book:l.quoteEvidence?.last||null,bookLevels:snapNow?._orderBookLevels||null,
                recentTrades30s:snapNow?._recentTrades30s||null,spreadBps:row.multiHorizonFlow?.live3s?.spreadBps??l.spreadBps,now:sendAt});
              row.markLagBps=l.stopTriggerAudit350?.latestMarkLagBps??null;
              row.continuation347=r347.continuation(l.side,row.kartalGoz,sendAt);
              row.continuation347.earlyProtection=r348.early(l,sendAt);
              if(l.groupReview348)row.continuation347.priorAdvisory=l.groupReview348;
              if(l.earlyEvidence347)row.continuation347.atEarlyPartial=l.earlyEvidence347;
              if(row._quotaDecision?.recovery)row.continuation347.review='TWO_UNCERTAIN_THEN_CONFIRMED_BREAK';
              if(Array.isArray(l.manageSignalHistory)&&l.manageSignalHistory.length){
                const lastH=l.manageSignalHistory.at(-1);
                if(lastH&&sendAt>=lastH.at){lastH.exitContext=row.exitContext;lastH.mmLastManage=row.mm??lastH.mmLastManage;}
              }
            }
            if (hybridMode) {
              for (let i = openList.length - 1; i >= 0; i--) {
                const row = openList[i];
                const l = lots.get(row.id);
                const qPre = row._quotaDecision;
                if (qPre?.bypassedStandardOrEmergencyCooldown && l && stillOpen(l)) {
                  const reTrig = triggerByLot.get(l.id) || null;
                  const reDanger = evaluateHybridRefereeDanger(l, row, reTrig);
                  const reCheck = evaluateRefereeQuotaDecision({
                    lot: { ...l, jevRefereeCalls: Math.max(0, (l.jevRefereeCalls || 1) - 1), lastJevRefereeAt: l.prevJevRefereeAt ?? 0, lastJevRefereeR: l.prevJevRefereeR ?? null },
                    danger: reDanger, posRow: row, revTrig: reTrig, confirmedAlarm: qPre.recovery === true, maxCalls: qPre.maxCalls, baseCoolMs: cfg.jevManageCooldownSec * 1000, now: clock()
                  });
                  if (!reCheck.allow || (qPre.recovery && !reCheck.recovery)) {
                    l.jevRefereeCalls = Math.max(0, (l.jevRefereeCalls || 1) - 1);
                    if (qPre.recovery || qPre.postQuotaDanger350) delete l.postQuotaExtraUsed350;
                    l.lastJevRefereeAt = l.prevJevRefereeAt ?? 0;
                    l.lastJevRefereeR = l.prevJevRefereeR ?? null;
                    delete l.lastJevRefereePendingSignalsKey;
                    recordHybridSkip('STALE_FLOW_AT_SEND_COOLDOWN_RESTORED', l, reDanger);
                    openList.splice(i, 1);
                  }
                }
              }
              if (!openList.length) return;
            }
            telemetry.jevCalls++;
            telemetry.jevManageCalls++;
            for(const l of due)l.lastJevAttemptAt=clock();
            const res = await jevManage({ openPositions: openList, brain: manageBrain });
            const mgReplyAt = clock();
            const mgReqId = res?.managementTrace?.requestId ?? res?.posActions?.[0]?.managementTrace?.requestId ?? null;
            if (mgReqId) {
              recordJevDigest('MANAGE', {
                requestId: mgReqId, at: mgReplyAt,
                preSerializeBytes: res?.preSerializeBytes ?? null,
                wireBytes: res?.requestBytes ?? null,
                positions: openList.map(r => {
                  const a = res?.posActions?.find(x => x.id === r.id);
                  const rSnap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(r.sym) : null;
                  const rW30 = rSnap?.orderFlow?.windows?.['30s'];
                  const postResponseRecheck = rW30 ? {
                    at: mgReplyAt,
                    flow30sBuyRatio: numOrNull(rW30.buyRatio),
                    flow30sTradeAt: numOrNull(rSnap?.cvdAsOf),
                    distinctFromCutContext: Boolean(numOrNull(r.sourceProvenance?.cutAt) !== null && mgReplyAt > r.sourceProvenance.cutAt)
                  } : null;
                  return {
                    id: r.id, sym: r.sym, side: r.side, pnlR: r.pnlR ?? null, mfeR: r.mfeR ?? null,
                    multiHorizonDivergence: r.multiHorizonFlow?.divergence?.summary ?? null,
                    midZone: r.midZoneManagement?.zone ?? null,
                    actionFeasibility: r.actionFeasibility ? { TIGHTEN: r.actionFeasibility.TIGHTEN?.executable ?? null, PARTIAL_TP: r.actionFeasibility.PARTIAL_TP?.executable ?? null } : null,
                    sourceProvenance: cloneSafe(r.sourceProvenance ?? null),
                    postResponseRecheck,
                    choice: a?.decision?.choice ?? null, requestedAction: a?.action ?? null, executionOutcome: null
                  };
                })
              });
            }
            for(const row of openList){
              const a=res?.posActions?.find(x=>x.id===row.id);
              auditMM('MANAGE_ANSWER',row.sym,null,{id:row.id,observedAt:row.mm?.at,action:a?.action??null,choice:a?.decision?.choice??null,ok:res?.ok===true});
            }
            if(res?.managementTrace?.recorded===false){
              telemetry.managementAuditFailures=(telemetry.managementAuditFailures||0)+1;
              telemetry.lastAuditError=res.managementTrace.reason;
            }else if(res?.managementTrace?.recorded){telemetry.lastAuditSuccessAt=clock();telemetry.lastAuditError=null;}
            if(!res?.ok){
              telemetry.lastManageError={at:clock(),reason:res?.reason||'NO_RESPONSE'};
              if(hybridMode){
                for(const row of openList){
                  const l=lots.get(row.id);
                  if(!l||!stillOpen(l))continue;
                  if(res?.called===false&&(l.jevRefereeCalls||0)>0)l.jevRefereeCalls--;
                  recordHybridSkip(res?.called===false?'JEV_UNSENT_RETRYABLE':'JEV_PROVIDER_ERROR_LOCAL_GUARD_ACTIVE',l,null);
                }
              }
            }
            if (res && res.ok) {
              telemetry.jevOk++;
              for (const actJev of res.posActions || []) {
                const posRow = openList.find(p => p.id === actJev.id);
                const lot = lots.get(actJev.id);
                if (!lot || !stillOpen(lot) || lot._finalized || finalizedLotIds.has(lot.id)) {
                  telemetry.concurrentManageAfterCloseIgnored = (telemetry.concurrentManageAfterCloseIgnored || 0) + 1;
                  continue;
                }
                // R348: grouped probability is diagnostic only. Keep the actual JEV action.
                const cogunluk = lot && currentPositionPrice(lot, clock()) ? cikisCogunlugu(actJev, lot) : null;
                const act = r348.advice(actJev,lot,cogunluk,clock());
                if (lot && hybridMode) {
                  const sPct = finite(lot.slPct) || 0.01;
                  lot.lastJevRefereeState = {
                    at: clock(), curR: (finite(lot.curPct) || 0) / sPct,
                    choice: actJev.decision?.choice ?? null, action: act.action,
                    signalsKey: lot.lastJevRefereePendingSignalsKey ?? (lot.lastHybridManage?.signals || []).slice().sort().join('|')
                  };
                  delete lot.lastJevRefereePendingSignalsKey;
                }
                if (cogunluk) {
                  telemetry.cikisCogunlugu = (telemetry.cikisCogunlugu || 0) + 1;
                  journal('SPARTACUS_CIKIS_COGUNLUGU', lot.sym, { applied:false, id: lot.id, side: lot.side, choice: actJev.decision?.choice ?? null, ...cogunluk });
                }
                const slPctLot = finite(lot?.slPct) || 0.01;
                const curRLot = (finite(lot?.curPct) || 0) / slPctLot;
                const bestRLot = (finite(lot?.bestPct) || 0) / slPctLot;
                const pgAct = lot ? computeAdaptiveProfitGuard({ lot, runtime: lotRuntime.get(lot.id) || null, snap: typeof streamSnapshotOf === 'function' ? streamSnapshotOf(lot.sym) : null, now: clock() }) : null;
                const qLast = posRow?.quoteEvidence?.last || null;
                const liveSpreadBps = qLast?.bid > 0 && qLast?.ask >= qLast.bid
                  ? ((qLast.ask - qLast.bid) / ((qLast.ask + qLast.bid) / 2)) * 10000
                  : finite(lot?.spreadBps);
                const quoteAgeMs = finite(posRow?.quoteEvidence?.ageMs);
                const liveL2Usd = finite(posRow?.microContext?.l2?.depthUsd ?? posRow?.microContext?.l2DepthUsd);
                const realExecutionEmergency = Boolean(
                  posRow?.thesisGuard?.executionEmergency
                  || lot?.stopAlgoId == null
                  || (liveSpreadBps !== null && liveSpreadBps >= 12)
                  || (quoteAgeMs !== null && quoteAgeMs >= 25000)
                  || (liveL2Usd !== null && liveL2Usd > 0 && liveL2Usd < 4000)
                );
                const allowExecExitBypass = act.decision?.choice === 'EXIT_EXECUTION'
                  && (realExecutionEmergency || curRLot <= -0.32);
                const ownerTF = lot ? executionIdentity(lot).ownerTF : null;
                const lockHold = act.action === 'EXIT_NOW'
                  && ownerTF === '15m'
                  && lot?.setup === 'JEV_COMMANDER_15M'
                  && posRow?.thesisGuard?.barrierHoldRecommended === true
                  && !allowExecExitBypass;
                const fakeShakeoutShield = ownerTF === '15m' && act.action === 'EXIT_NOW'
                  && lot
                  && !allowExecExitBypass
                  && pgAct?.pullbackRegime === 'FAKE_SHAKEOUT'
                  && curRLot >= 0.30
                  && (finite(act.decision?.confidence) ?? 0) < 0.75
                  && !posRow?.thesisGuard?.executionEmergency;
                const lotRollover = lot ? evaluateSettlementAndRolloverRegime({
                  now: clock(), side: lot.side,
                  deriv: recentDeriv(lot.sym,clock()),
                  slPct: slPctLot
                }) : null;
                const dailyCloseWickShield = ownerTF === '15m' && act.action === 'EXIT_NOW'
                  && lot
                  && !allowExecExitBypass
                  && !realExecutionEmergency
                  && lotRollover?.inDailyCloseTransition === true
                  && (finite(act.decision?.confidence) ?? 0) < 0.72;
                const runnerProtectedCarry = ownerTF === '15m' && act.action === 'EXIT_NOW'
                  && lot
                  && !allowExecExitBypass
                  && (lot.top3Arena === true
                    ? ((lot.stopPhase === 'BASABAS' || lot.stopPhase === 'IZ_SUREN') && curRLot >= 0.60 && (finite(act.decision?.confidence) ?? 0) < 0.68)
                    : ((lot.stopPhase === 'IZ_SUREN' || lot.partialDone === true) && curRLot >= 0.55 && (finite(act.decision?.confidence) ?? 0) < 0.58))
                  && !posRow?.thesisGuard?.executionEmergency;
                const prematurePartial = act.action === 'PARTIAL_TP' && lot && !lot.partialDone && curRLot < 0.85 && bestRLot < 0.95;
                if ((lockHold || fakeShakeoutShield || runnerProtectedCarry || dailyCloseWickShield) && act.decision?.choice === 'EXIT_EXECUTION') {
                  telemetry.unbackedExecExitBlocks = (telemetry.unbackedExecExitBlocks || 0) + 1;
                }
                if (lockHold) {
                  telemetry.barrierLocks++;
                  await applyJevManage(act.id, 'HOLD', {
                    now: clock(), reason: 'BARRIER_THESIS_LOCK_NO_15M_CLOSE',
                    evidenceRef: act.evidenceRef ?? null, managementTrace: act.managementTrace || res.managementTrace || null,
                    decision: act.decision ?? null
                  });
                } else if (dailyCloseWickShield) {
                  telemetry.dailyCloseWickShields = (telemetry.dailyCloseWickShields || 0) + 1;
                  const rolloverAct = curRLot >= TRAIL.jevTightMinR ? 'TIGHTEN' : 'HOLD';
                  await applyJevManage(act.id, rolloverAct, {
                    now: clock(), reason: 'DAILY_CLOSE_ROLLOVER_WICK_SHIELD',
                    evidenceRef: act.evidenceRef ?? null, managementTrace: act.managementTrace || res.managementTrace || null,
                    decision: act.decision ?? null
                  });
                } else if (fakeShakeoutShield) {
                  telemetry.fakeMoveShields++;
                  await applyJevManage(act.id, 'HOLD', {
                    now: clock(), reason: 'FAKE_SHAKEOUT_VOLATILITY_SHIELD',
                    evidenceRef: act.evidenceRef ?? null, managementTrace: act.managementTrace || res.managementTrace || null,
                    decision: act.decision ?? null
                  });
                } else if (runnerProtectedCarry) {
                  telemetry.runnerCarries++;
                  await applyJevManage(act.id, 'TIGHTEN', {
                    now: clock(), reason: 'TOP3_RUNNER_TRAIL_CARRY',
                    evidenceRef: act.evidenceRef ?? null, managementTrace: act.managementTrace || res.managementTrace || null,
                    decision: act.decision ?? null
                  });
                } else if (prematurePartial) {
                  const redirAct = (curRLot >= TRAIL.jevTightMinR || bestRLot >= 0.65) ? 'TIGHTEN' : 'HOLD';
                  await applyJevManage(act.id, redirAct, {
                    now: clock(), reason: redirAct === 'TIGHTEN' ? 'TIGHTEN_BEFORE_1R' : 'HOLD_RUNNER_BEFORE_1R',
                    evidenceRef: act.evidenceRef ?? null, managementTrace: act.managementTrace || res.managementTrace || null,
                    decision: act.decision ?? null
                  });
                } else {
                  await applyJevManage(act.id, act.action, {
                    now: clock(), reason: act.reason ?? null, evidenceRef: act.evidenceRef ?? null,
                    managementTrace: act.managementTrace || res.managementTrace || null, decision: act.decision ?? null
                  });
                }
                if (lot && lot.status === 'OPEN' && pgAct?.pullbackRegime === 'GENUINE_REVERSAL' && bestRLot >= 1.15) {
                  const dTight = desiredTrail(lot);
                  if (dTight) await trailMove(lot, dTight, 'GERCEK_DONUS_KAR_KILIDI').catch(() => null);
                }
                if (lot && lot.status === 'OPEN' && lot.stopPhase === 'KORUMA'
                    && posRow?.freeCommitteeAlarm?.majority === 'EXIT_NOW'
                    && act.action === 'HOLD' && act.decision?.choice === 'HOLD_UNCERTAIN'
                    && (numOrNull(act.decision?.confidence) ?? 1) < 0.38
                    && bestRLot >= 0.45 && curRLot > -0.35) {
                  const isL = lot.side === 'LONG';
                  const beBufGuard = Math.max(TRAIL.beFeeBuf, slPctLot * TRAIL.beSlFrac);
                  const canBe = (lot.curPct || 0) >= beBufGuard + TRAIL.curRoomPct * 1.6;
                  const guardPct = canBe ? beBufGuard : (-0.22 * slPctLot);
                  const guardPhase = canBe ? 'BASABAS' : 'YARI_KORUMA';
                  const wantGuardPx = isL ? lot.entryPrice * (1 + guardPct) : lot.entryPrice * (1 - guardPct);
                  await moveStop(lot, wantGuardPx, guardPhase, 'KURUL_ALARM_KORUMA').catch(() => null);
                }
              }
            }
          } catch (e) { telemetry.lastManageError=loopFailure(e,'manageTick'); }
        }
      }
      if (lastError && /^manageTick\b/i.test(lastError)) lastError = null;
    } catch (e) { lastError = loopFailure(e,'manageTick'); }
    finally { releaseReview(); }
  }

  async function geriCekilmeKaydet(args) {
    const { sym, uRow, cand } = args, now = clock(), L = cand.side === 'LONG';
    if (geriCekilme.pending.has(sym)) { uRow.skipReason = 'GERI_CEKILME_BEKLIYOR'; return false; }
    const book = typeof fetchBook === 'function' ? await fetchBook(sym, { fresh: true }).catch(() => null) : null;
    if (!(book?.bid > 0 && book.ask >= book.bid)) { uRow.skipReason = 'FIYAT_YOK'; block('SPARTACUS_FRESH_BOOK_MISSING', sym, { side: cand.side, setup: cand.setup }); return false; }
    const base = L ? book.ask : book.bid;
    const stopAbs = finite(cand.stopPx) > 0 ? finite(cand.stopPx) : (L ? cand.px * (1 - cand.stopPct) : cand.px * (1 + cand.stopPct));
    const targetAbs = finite(cand.targetPx) > 0 ? finite(cand.targetPx) : (L ? cand.px * (1 + cand.targetPct) : cand.px * (1 - cand.targetPct));
    if (L ? !(base > stopAbs && targetAbs > base) : !(base < stopAbs && targetAbs < base)) { uRow.skipReason = 'PLAN_GECERSIZ'; block('SPARTACUS_PULLBACK_PLAN_INVALID', sym, { side: cand.side, base, stopAbs, targetAbs }); return false; }
    const kR = finite(cfg.geriCekilmeR) || GERI_CEKILME.kR, waitMs = (finite(cfg.geriCekilmeBeklemeSn) || 300) * 1000;
    const lp = geriCekilmeFiyati(cand.side, base, stopAbs, kR);
    const lev = finite(args.levWant) || finite(cfg.leverage) || 10, notional = (finite(cfg.marginQuote) || 20) * lev;
    const id = 'gc' + now.toString(36) + sym.slice(0, 6);
    geriCekilme.pending.set(sym, { id, sym, side: cand.side, base, lp, kR, stopAbs, targetAbs, at: now, expiresAt: now + waitMs, mode: modeNow(), args });
    geriCekilme.sayac.kayit++;
    geriCekilme.karne.push({ id, sym, side: cand.side, mode: modeNow(), lane: cand.lane || 'STANDARD', at: now, base, stopAbs, targetAbs, notional, jevConf: finite(args.evInfo?.confidence ?? args.jev?.confidence), canli: null, varyant: null, cozuldu: null });
    while (geriCekilme.karne.length > GERI_CEKILME.karneKeep) geriCekilme.karne.shift();
    saveGcKarne();
    uRow.skipReason = 'GERI_CEKILME_BEKLIYOR';
    pushDecision({ at: now, sym, side: cand.side, setup: cand.setup, action: 'PULLBACK_WAIT', reason: `geri çekilme ${kR}R bekleniyor: ${rPx(lp)} (${Math.round(waitMs / 60000)} dk)` });
    journal('SPARTACUS_GERI_CEKILME_BEKLIYOR', sym, { id, side: cand.side, base, lp, kR, waitMs, stopAbs, targetAbs, mode: modeNow() });
    return true;
  }
  function gcKarneCanli(id, canli) { const k = geriCekilme.karne.find(x => x.id === id); if (k) { k.canli = canli; saveGcKarne(); } }
  async function geriCekilmeTick(now = clock()) {
    for (const p of [...geriCekilme.pending.values()]) {
      if (p.nextTryAt && now < p.nextTryAt && now < p.expiresAt) continue;
      if (p.mode !== modeNow() || !enabledNow(cfg) || !armed()) { geriCekilme.pending.delete(p.sym); geriCekilme.sayac.engel++; gcKarneCanli(p.id, { durum: 'IPTAL_ANAHTAR', at: now }); continue; }
      const L = p.side === 'LONG';
      let snap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(p.sym) : null;
      if (!(snap?.bid > 0 && snap.ask >= snap.bid) || finite(snap.ageMs) > 3000) snap = typeof fetchBook === 'function' ? await fetchBook(p.sym).catch(() => null) : null;
      const bid = finite(snap?.bid), ask = finite(snap?.ask);
      if (bid > 0 && ask >= bid) {
        if (L ? bid <= p.stopAbs : ask >= p.stopAbs) { geriCekilme.pending.delete(p.sym); geriCekilme.sayac.stopOnce++; gcKarneCanli(p.id, { durum: 'STOP_ONCE', at: now }); continue; }
        let px = L ? ask : bid;
        if (L ? px <= p.lp : px >= p.lp) {
          // R2544.273 düzeltme (TEST 04:23 BLESS): akış fiyatı tetik verdi ama taze defter 44 bps yukarıdaydı → kayma kalkanı girişi kesti, sinyal
          // boşa gitti. Tetik artık taze emir defteriyle teyit edilir; teyit yoksa bekleme sürer.
          const fb = typeof fetchBook === 'function' ? await fetchBook(p.sym, { fresh: true }).catch(() => null) : null;
          const fbid = finite(fb?.bid), fask = finite(fb?.ask);
          if (!(fbid > 0 && fask >= fbid)) continue;
          px = L ? fask : fbid;
          if (!(L ? px <= p.lp : px >= p.lp)) { geriCekilme.sayac.teyitsiz = (geriCekilme.sayac.teyitsiz || 0) + 1; continue; }
          geriCekilme.pending.delete(p.sym);
          const stopPct = Math.max(finite(cfg.minStopPct) || 0.0055, L ? (px - p.stopAbs) / px : (p.stopAbs - px) / px);
          const targetPct = L ? (p.targetAbs - px) / px : (px - p.targetAbs) / px;
          const cand = { ...p.args.cand, px, stopPct, targetPct, stopPx: p.stopAbs, targetPx: p.targetAbs,
            entryReasonTr: `${p.args.cand.entryReasonTr || 'JEV Komutan'} • geri çekilme ${p.kR}R (${Math.round((now - p.at) / 1000)} sn)`,
            geriCekilme: { kR: p.kR, base: p.base, lp: p.lp, tetikPx: px, beklemeSn: Math.round((now - p.at) / 1000), planStopPct: Math.abs(p.base - p.stopAbs) / p.base } };
          const before = lots.size, tAt = clock();
          await executeApprovedEntry({ ...p.args, sym: p.sym, cand, signalClosedAt: null, geriCekilmeTetik: true });
          const opened = [...lots.values()].find(l => l.sym === p.sym);
          if (opened && lots.size >= before) { geriCekilme.sayac.dolan++; gcKarneCanli(p.id, { durum: 'DOLDU', at: now, px, lotId: opened.id, tekrar: p.tekrar || 0 }); continue; }
          // R2544.273 düzeltme 3 (TEST 05:11 HANA): tetik anında geçici engel (geniş makas, ince defter, taze fiyat yok, kayma) → sinyal düşmez,
          // bekleme süresi içinde 5 sn sonra yeniden denenir. Kalıcı engelde (kalkan, slot, kaldıraç…) sinyal düşer.
          const lb = lastBlockBySym.get(p.sym), neden = lb && lb.at >= tAt ? lb.reason : (p.args.uRow?.skipReason || null);
          if (GECICI_ENGEL.has(neden) && clock() < p.expiresAt && !hasOpen(p.sym)) {
            p.tekrar = (p.tekrar || 0) + 1; p.nextTryAt = clock() + 5000; p.sonEngel = neden;
            geriCekilme.pending.set(p.sym, p); geriCekilme.sayac.gecici = (geriCekilme.sayac.gecici || 0) + 1; continue;
          }
          geriCekilme.sayac.engel++; gcKarneCanli(p.id, { durum: 'TETIK_ENGEL', at: now, px, neden, tekrar: p.tekrar || 0 });
          continue;
        }
      }
      if (now >= p.expiresAt) { geriCekilme.pending.delete(p.sym); geriCekilme.sayac.dolmadi++; gcKarneCanli(p.id, { durum: 'DOLMADI', at: now }); }
    }
  }
  async function gcKarneTick(now = clock()) {
    if (now - geriCekilme.lastTickAt < 60e3) return false;
    geriCekilme.lastTickAt = now; let changed = false;
    for (const it of geriCekilme.karne) {
      if (it.cozuldu || now - it.at < 6 * 60e3) continue;
      if (now - (it.lastCheckAt || it.at) < GERI_CEKILME.karneCheckMs && now - it.at < GERI_CEKILME.karneMs) continue;
      it.lastCheckAt = now; changed = true;
      let k = null; try { k = await call('GET', '/fapi/v1/klines', { symbol: it.sym, interval: '1m', startTime: String(Math.floor(it.at / 60000) * 60000), limit: '260' }, false); } catch {}
      if (!Array.isArray(k)) continue;
      it.varyant = geriCekilmeVaryantlari(it, k, now);
      if (Object.values(it.varyant).every(v => v.durum === 'DOLMADI' || v.durum === 'DOLDU' || v.durum === 'VERI_YOK')) it.cozuldu = now;
    }
    if (changed) saveGcKarne();
    return changed;
  }
  function geriCekilmeStatus() {
    const agg = {};
    for (const [kR, waitMs] of GERI_CEKILME.varyantlar) agg[gcKey(kR, waitMs)] = { sinyal: 0, dolan: 0, dolmadi: 0, sonuclanan: 0, kazanan: 0, netUsd: 0 };
    for (const it of geriCekilme.karne) for (const [key, v] of Object.entries(it.varyant || {})) {
      const a = agg[key]; if (!a) continue; a.sinyal++;
      if (v.durum === 'DOLMADI') a.dolmadi++;
      if (v.durum === 'DOLDU' || v.durum === 'DOLDU_SURUYOR') a.dolan++;
      if (v.durum === 'DOLDU') { a.sonuclanan++; a.netUsd = Math.round((a.netUsd + (finite(v.netUsd) || 0)) * 100) / 100; if ((finite(v.netUsd) || 0) > 0) a.kazanan++; }
    }
    const ranked = Object.entries(agg).filter(([, a]) => a.sonuclanan > 0).sort((x, y) => y[1].netUsd - x[1].netUsd);
    return { ayar: { kR: finite(cfg.geriCekilmeR) ?? GERI_CEKILME.kR, beklemeDk: Math.round((finite(cfg.geriCekilmeBeklemeSn) || 300) / 60) }, sayac: { ...geriCekilme.sayac }, bekleyen: [...geriCekilme.pending.values()].map(p => ({ sym: p.sym, side: p.side, base: p.base, lp: p.lp, kalanSn: Math.max(0, Math.round((p.expiresAt - clock()) / 1000)) })),
      varyantlar: agg, enIyi: ranked.length ? { varyant: ranked[0][0], netUsd: ranked[0][1].netUsd } : null, sinyal: geriCekilme.karne.length,
      not: 'Her onaylı sinyalde bütün varyantlar gerçek 1 dk fiyat yolunda gölgede ölçülür (sinyal dakikası hariç, dolum için fiyat limitin ötesine geçmeli). Canlı/TEST emri yalnız ayar varyantı.' };
  }
  // ---------- R2544.313 KOVALAMA FRENİ ----------
  // IOC tavanla verilen sonucu sayar; hiç dolmadıysa yeniden giriş için P0 ve kovalanacak fiyatı sonuca ekler (kaydı executeApprovedEntry yapar).
  function frenSonuc(p, sonuc, book) {
    try {
      const K = frenMod(p.mode); K.tavan = (K.tavan || 0) + 1;
      if (sonuc?.ok && sonuc.id) { const lot = lots.get(sonuc.id); if (lot && finite(lot.qty) < finite(p.fren?.planQty) - p.f.lotStep / 2) K.tavanKismi = (K.tavanKismi || 0) + 1; }
      if (sonuc && sonuc.ok === false && sonuc.reason === 'SPARTACUS_LIMIT_UNFILLED') {
        const L = p.cand.side === 'LONG'; sonuc.fren = { p0: p.fren.p0, kovalaPx: finite(L ? book?.ask : book?.bid) };
      }
      frenDosyaYaz();
    } catch {}
  }
  function frenNotional(args) { return (finite(args?.cand?.top6Pick?args.commanderPermit?.policy?.top6ModelMarj:cfg.marginQuote) || 20) * (finite(args?.levWant) || finite(cfg.leverage) || 10); }
  // Kaçan (dolmayan / önce stopa giden) sinyal: "kovalasaydık" plan sonucu sonradan 1 dk mumlarla yazılır (canlı çıkış değil, plan stop/hedef).
  function frenKacanEkle(p, neden) {
    try {
      const K = frenMod(p.mode), base = finite(p.kovalaPx) ?? finite(p.p0);
      K.kacan.push({ id: p.id, sym: p.sym, side: p.side, at: p.at, p0: p.p0, base, stopAbs: p.stopAbs, targetAbs: p.targetAbs, notional: frenNotional(p.args), neden, plan: null, cozuldu: null });
      if (K.kacan.length > FREN.karneKeep) K.kacan.splice(0, K.kacan.length - FREN.karneKeep);
      frenDosyaYaz();
      karaKutuEkle({ tur: 'KACAN', id: p.id, mode: p.mode, sym: p.sym, side: p.side, entryAt: p.at, exitAt: null, p0: p.p0, base, stopAbs: p.stopAbs, targetAbs: p.targetAbs, neden }); // R2544.314
    } catch {}
  }
  function frenKaydet(a) {
    const { sym, uRow, cand } = a, now = clock(), L = cand.side === 'LONG', mod = modeNow();
    const once = cand.fren && typeof cand.fren === 'object' ? cand.fren : null;
    const p0 = finite(once?.p0) ?? finite(a.p0);
    if (!(p0 > 0)) return false;
    const tekrar = once ? (finite(once.tekrar) ?? 0) + 1 : 0;
    const stopAbs = finite(once?.stopAbs) ?? (finite(cand.stopPx) > 0 ? finite(cand.stopPx) : (L ? cand.px * (1 - cand.stopPct) : cand.px * (1 + cand.stopPct)));
    const targetAbs = finite(once?.targetAbs) ?? (finite(cand.targetPx) > 0 ? finite(cand.targetPx) : (L ? cand.px * (1 + cand.targetPct) : cand.px * (1 - cand.targetPct)));
    const sinyalSonu = Number.isFinite(a.signalClosedAt) ? a.signalClosedAt + 1 + FRAME_MS['15m'] - FREN.payMs : Infinity;
    const triggerEnd=Number.isFinite(a.commanderPermit?.arenaAt)?a.commanderPermit.arenaAt+MAX_ARENA_TRIGGER_AGE_MS:Infinity;
    const expiresAt = Math.min(triggerEnd,finite(once?.expiresAt) ?? Math.min(now + FREN.bekleMs, sinyalSonu));
    const kovalaPx = finite(once?.kovalaPx) ?? finite(a.kovalaPx);
    const kayit = { id: once?.id || ('fr' + now.toString(36) + sym.slice(0, 6)), sym, side: cand.side, p0, kovalaPx, stopAbs, targetAbs, at: finite(once?.at) ?? now, expiresAt, tekrar, mode: mod,
      args: { sym, uRow, cand, jev: a.jev, evInfo: a.evInfo, gx: a.gx, micro: a.micro, liq: a.liq, deriv: a.deriv, comm: a.comm, entryStyle: a.entryStyle, levWant: a.levWant, commanderPermit: a.commanderPermit } };
    if (tekrar > FREN.enCokTekrar || !(expiresAt > now + 1000) || !(stopAbs > 0 && targetAbs > 0)) {
      const neden = tekrar > FREN.enCokTekrar ? 'TEKRAR_SINIRI' : !(stopAbs > 0 && targetAbs > 0) ? 'PLAN_YOK' : 'SURE_YOK';
      frenSay('dolmadi', mod, { sym, side: cand.side, p0, kovalaPx, neden }); frenKacanEkle(kayit, neden);
      if (uRow) uRow.skipReason = 'KOVALAMA_FRENI_KACTI';
      return false;
    }
    fren.pending.set(sym, kayit);
    frenSay(once ? 'tekrar' : 'kayit', mod, once ? null : { sym, side: cand.side, p0, kovalaPx, kalanSn: Math.round((expiresAt - now) / 1000) });
    if (uRow) uRow.skipReason = 'KOVALAMA_FRENI_BEKLIYOR';
    pushDecision({ at: now, sym, side: cand.side, setup: cand.setup, action: 'CHASE_BRAKE_WAIT', reason: `kovalama freni: fiyat ${rPx(p0)} seviyesine dönerse girilecek (en çok ${Math.max(1, Math.round((expiresAt - now) / 60000))} dk)` });
    journal('SPARTACUS_KOVALAMA_FRENI_BEKLIYOR', sym, { side: cand.side, p0, kovalaPx, expiresAt, tekrar, mode: mod });
    return true;
  }
  async function frenTick(now = clock()) {
    for (const p of [...fren.pending.values()]) {
      if(arenaExpired(p.args.commanderPermit,now)){
        fren.pending.delete(p.sym);
        frenSay('dolmadi',p.mode,{sym:p.sym,side:p.side,p0:p.p0,neden:'SPARTACUS_ARENA_APPROVAL_EXPIRED'});
        frenKacanEkle(p,'SPARTACUS_ARENA_APPROVAL_EXPIRED');
        telemetry.arenaOnayBayat=(telemetry.arenaOnayBayat||0)+1;
        continue;
      }
      if (p.nextTryAt && now < p.nextTryAt && now < p.expiresAt) continue;
      if (p.mode !== modeNow() || !enabledNow(cfg) || !armed() || cfg.kovalamaFreni === false) {
        fren.pending.delete(p.sym); frenSay('engel', p.mode, { sym: p.sym, side: p.side, p0: p.p0, neden: 'ANAHTAR' }); continue;
      }
      if (hasOpen(p.sym)) { fren.pending.delete(p.sym); frenSay('engel', p.mode, { sym: p.sym, side: p.side, p0: p.p0, neden: 'LOT_VAR' }); continue; }
      const L = p.side === 'LONG';
      let snap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(p.sym) : null;
      if (!(snap?.bid > 0 && snap.ask >= snap.bid) || finite(snap.ageMs) > 3000) snap = typeof fetchBook === 'function' ? await fetchBook(p.sym).catch(() => null) : null;
      const bid = finite(snap?.bid), ask = finite(snap?.ask);
      if (bid > 0 && ask >= bid) {
        if (L ? bid <= p.stopAbs : ask >= p.stopAbs) { fren.pending.delete(p.sym); frenSay('stopOnce', p.mode, { sym: p.sym, side: p.side, p0: p.p0 }); frenKacanEkle(p, 'STOP_ONCE'); continue; }
        if (L ? ask <= p.p0 : bid >= p.p0) {
          if (commanderBusy || hasCommanderPending()) { p.nextTryAt = clock() + FREN.tekrarMs; continue; } // komutan meşgul: sıradaki tikte
          const fb = typeof fetchBook === 'function' ? await fetchBook(p.sym, { fresh: true }).catch(() => null) : null;
          const fbid = finite(fb?.bid), fask = finite(fb?.ask);
          if (!(fbid > 0 && fask >= fbid)) continue;
          const px = L ? fask : fbid;
          if (!(L ? px <= p.p0 : px >= p.p0)) continue; // taze defter teyit etmedi: bekleme sürer
          fren.pending.delete(p.sym);
          const stopPct = Math.max(finite(cfg.minStopPct) || 0.0055, L ? (px - p.stopAbs) / px : (p.stopAbs - px) / px);
          const targetPct = L ? (p.targetAbs - px) / px : (px - p.targetAbs) / px;
          if (!(stopPct > 0 && targetPct > 0)) { frenSay('engel', p.mode, { sym: p.sym, side: p.side, p0: p.p0, neden: 'PLAN_GECERSIZ' }); continue; }
          const c0 = p.args.cand;
          const cand = { ...c0, px, stopPct, targetPct, stopPx: p.stopAbs, targetPx: p.targetAbs,
            entryReasonTr: `${String(c0.entryReasonTr || 'JEV Komutan').replace(/ • kovalama freni.*$/, '')} • kovalama freni (${Math.round((now - p.at) / 1000)} sn)`,
            fren: { id: p.id, p0: p.p0, kovalaPx: p.kovalaPx, at: p.at, expiresAt: p.expiresAt, tekrar: p.tekrar, stopAbs: p.stopAbs, targetAbs: p.targetAbs } };
          const tAt = clock();
          commanderBusy = true; // R2544.313: yeniden giriş sırasında gelen komutan tetiği posta kutusunda bekler (kaybolmaz)
          try { await executeApprovedEntry({ ...p.args, sym: p.sym, cand, signalClosedAt: null, geriCekilmeTetik: true }); }
          finally { commanderBusy = false; komutanPostasiniIsle(); }
          if (hasOpen(p.sym)) { frenSay('dolan', p.mode, { sym: p.sym, side: p.side, p0: p.p0, beklemeSn: Math.round((now - p.at) / 1000), tekrar: p.tekrar }); continue; }
          if (fren.pending.has(p.sym)) continue; // IOC yine dolmadı → aynı P0 ile yeniden yazıldı (tekrar sayacı)
          const lb = lastBlockBySym.get(p.sym), neden = lb && lb.at >= tAt ? lb.reason : (p.args.uRow?.skipReason || null);
          if (neden === 'SPARTACUS_LIMIT_UNFILLED') continue; // frenKaydet saydı (tekrar sınırı / süre yok)
          if (FREN_GECICI.has(neden) && clock() < p.expiresAt) { p.nextTryAt = clock() + FREN.tekrarMs; p.sonEngel = neden; fren.pending.set(p.sym, p); continue; }
          frenSay('engel', p.mode, { sym: p.sym, side: p.side, p0: p.p0, neden: neden || 'BILINMIYOR' });
          continue;
        }
      }
      if (now >= p.expiresAt) { fren.pending.delete(p.sym); frenSay('dolmadi', p.mode, { sym: p.sym, side: p.side, p0: p.p0, kovalaPx: p.kovalaPx, neden: 'SURE_DOLDU' }); frenKacanEkle(p, 'DOLMADI'); }
    }
  }
  async function frenKarneTick(now = clock()) {
    if (now - fren.lastTickAt < 60e3) return false;
    fren.lastTickAt = now; let changed = false;
    for (const K of [fren.TEST, fren.LIVE]) for (const it of K.kacan) {
      if (it.cozuldu || now - it.at < 6 * 60e3) continue;
      if (it.lastCheckAt && now - it.lastCheckAt < FREN.karneCheckMs) continue; // kaçan başına en çok 5 dk'da bir sorgu
      it.lastCheckAt = now; changed = true;
      let k = null; try { k = await call('GET', '/fapi/v1/klines', { symbol: it.sym, interval: '1m', startTime: String(Math.floor(it.at / 60000) * 60000), limit: '260' }, false); } catch {}
      const v = Array.isArray(k) ? frenPlanSonuc(it, k, now) : null;
      if (v && v.durum === 'DOLDU') { it.plan = { sonuc: v.sonuc, netUsd: v.netUsd }; it.cozuldu = now; }
      else if ((v && v.durum === 'VERI_YOK') || now - it.at > FREN.karneMs + 2 * 3600e3) { it.plan = { sonuc: 'VERI_YOK', netUsd: 0 }; it.cozuldu = now; } // 6 sa sonra hâlâ yoksa kapanır
    }
    if (changed) frenDosyaYaz();
    return changed;
  }
  // R2544.318 TETİK GÖLGESİ: düşen arena adayını AYNI plan kurucusuyla kaydet (işlem/JEV/kapı yok). plansFn yalnız yeni adayda çağrılır.
  function tetikGolgeEkle({ sym, original, neden, at, book, plansFn }) {
    const side = original?.side;
    if (!sym || (side !== 'LONG' && side !== 'SHORT') || !isNum(at)) return null;
    const mod = modeNow();
    const eski = tetikGolge.rows.find(x => x.sym === sym && x.side === side && x.mode === mod && Math.abs(at - x.at) < TETIK_GOLGE.ayniAdayMs);
    if (eski) { eski.tekrar = (eski.tekrar || 0) + 1; eski.nedenler = { ...(eski.nedenler || {}), [neden]: ((eski.nedenler || {})[neden] || 0) + 1 }; return eski; }
    const L = side === 'LONG';
    let plans = []; try { plans = typeof plansFn === 'function' ? (plansFn() || []) : []; } catch { plans = []; }
    const plan = plans.find(p => p?.side === side && isNum(p.px) && isNum(p.stopPx) && p.px > 0 && p.stopPx > 0 && (L ? 1 : -1) * (p.px - p.stopPx) > 0) || null;
    const taker = L ? book?.ask : book?.bid;
    const base = isNum(taker) && taker > 0 ? taker : (plan ? plan.px : null);
    const R = plan && isNum(base) ? (L ? base - plan.stopPx : plan.stopPx - base) : null;
    const gecerli = Boolean(plan) && isNum(R) && R > 0;
    const row = { id: `${sym}:${side}:${at}`, mode: mod, sym, side, agent: original?.agent || null, trigger: original?.trigger || null,
      neden: neden || null, nedenler: { [neden || 'BILINMIYOR']: 1 }, trigAt: isNum(original?.at) ? original.at : null, at,
      gecikmeSn: isNum(original?.at) ? Math.round((at - original.at) / 100) / 10 : null, base: isNum(base) ? base : null,
      stop: gecerli ? plan.stopPx : null, target: gecerli && isNum(plan.targetPx) ? plan.targetPx : null,
      tp1R: gecerli ? (L ? base + R : base - R) : null, stopPct: gecerli ? r4(R / base) : null,
      targetR: gecerli && isNum(plan.targetPx) ? r2(Math.abs(plan.targetPx - base) / R) : null, stopBasis: plan?.stopBasis || null,
      plan: gecerli, tekrar: 0, durum: gecerli ? 'BEKLIYOR' : 'PLAN_YOK' };
    tetikGolge.rows.push(row);
    if (tetikGolge.rows.length > TETIK_GOLGE.keep) tetikGolge.rows.splice(0, tetikGolge.rows.length - TETIK_GOLGE.keep);
    telemetry.tetikGolgeEklenen = (telemetry.tetikGolgeEklenen || 0) + 1;
    tetikGolgeYaz();
    return row;
  }
  async function tetikGolgeTick(now = clock()) {
    if (now - tetikGolge.lastTickAt < TETIK_GOLGE.tikMs) return false;
    tetikGolge.lastTickAt = now;
    const sira = tetikGolge.rows.filter(x => x.durum === 'BEKLIYOR' && now - x.at >= TETIK_GOLGE.ilkBakisMs
      && (!x.lastCheckAt || now - x.lastCheckAt >= TETIK_GOLGE.bakisMs)).sort((a, b) => (a.lastCheckAt || 0) - (b.lastCheckAt || 0)).slice(0, TETIK_GOLGE.tikBasina);
    let changed = false;
    for (const row of sira) {
      row.lastCheckAt = now; changed = true;
      let k = null; try { k = await call('GET', '/fapi/v1/klines', { symbol: row.sym, interval: '1m', startTime: String(Math.floor(row.at / 60000) * 60000), limit: '260' }, false); } catch {}
      const v = Array.isArray(k) ? tetikGolgeSonuc(row, k, now) : null;
      if (v && v.durum === 'DOLDU') Object.assign(row, { durum: 'COZULDU', cozulduAt: now, ilk1R: v.ilk1R, planSonuc: v.plan, planR: v.planR, mfeR: v.mfeR, maeR: v.maeR, dk1R: v.dk1R });
      else if (v && v.durum === 'SURUYOR') Object.assign(row, { mfeR: v.mfeR, maeR: v.maeR });
      else if ((v && v.durum === 'VERI_YOK') || now - row.at > TETIK_GOLGE.veriYokMs) Object.assign(row, { durum: 'VERI_YOK', cozulduAt: now });
    }
    if (changed) tetikGolgeYaz();
    return changed;
  }
  function tetikGolgeStatus() {
    const mod = modeNow(), rows = tetikGolge.rows.filter(x => x.mode === mod);
    const med = a => { const v = a.filter(isNum).sort((x, y) => x - y); return v.length ? r2(v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
    const ozet = list => {
      const coz = list.filter(x => x.durum === 'COZULDU'), say = k => coz.filter(x => x.ilk1R === k).length;
      const h = say('HEDEF_1R'), pr = coz.map(x => x.planR).filter(isNum);
      return { n: list.length, tekrar: list.reduce((t, x) => t + (x.tekrar || 0), 0), cozulen: coz.length, hedef1R: h, stop: say('STOP'), belirsiz: say('BELIRSIZ'), acik: say('ACIK'),
        isabetPct: coz.length ? Math.round((h / coz.length) * 100) : null, planHedef: coz.filter(x => x.planSonuc === 'HEDEF').length,
        ortPlanR: pr.length ? r2(pr.reduce((t, v) => t + v, 0) / pr.length) : null, medPlanR: med(pr), medMfeR: med(coz.map(x => x.mfeR)) };
    };
    const planli = rows.filter(x => x.plan), byNeden = {};
    for (const n of [...new Set(planli.map(x => x.neden || 'BILINMIYOR'))]) byNeden[n] = ozet(planli.filter(x => (x.neden || 'BILINMIYOR') === n));
    const girildi = alphaStore.gateSummary().GIRILDI || null;
    return { surum: TETIK_GOLGE.surum, mod, toplam: ozet(planli), planYok: rows.length - planli.length, byNeden, gecikmeMedyanSn: med(rows.map(x => x.gecikmeSn)),
      karsilastirma: { girildi1R: girildi },
      son: rows.slice(-8).reverse().map(x => ({ sym: x.sym, side: x.side, agent: x.agent, neden: x.neden, at: x.at, gecikmeSn: x.gecikmeSn, tekrar: x.tekrar || 0, durum: x.durum, ilk1R: x.ilk1R || null, planR: isNum(x.planR) ? x.planR : null, mfeR: isNum(x.mfeR) ? x.mfeR : null })),
      not: 'Yalnız kayıt: işlem açmaz, JEV\'e gitmez. PLAN sonucu (canlı çıkış değil): 1R = stop mesafesi kadar lehte; plan = arena hedefi; 1 dk mum, 4 sa; aynı mumda stop+hedef BELIRSIZ (lehte sayılmaz). Karşılaştırma GIRILDI: girilen onayların 1R isabeti (5 dk mum).' };
  }
  let akisSaglikHafiza = null;
  function roiAvciStatus() { // R2544.316
    const mod = modeNow();
    const acik = [...lots.values()].filter(l => l.status === 'OPEN' && l.roiAvci).map(l => ({ sym: l.sym, side: l.side, L: l.leverage, adim: l.roiAvci.adim || 0,
      kilitStopPct: l.roiAvci.kilitStopPct ?? null, kademeler: (l.roiAvci.kademeler || []).map(k => k.roi),
      roiSimdi: isNum(l.curPct) ? r2(l.curPct * (l.leverage || 10) * 100) : null, kalkan: (l.roiAvci.kalkan || []).map(k => typeof k === 'string' ? k : k?.ad).filter(Boolean) }));
    const kapananRoi = brain.all().filter(x => x && x.roiAvci && (!x.mode || x.mode === mod));
    const karne = roiAvciLib.karneHesapla(kapananRoi);
    if (!akisSaglikHafiza || clock() - akisSaglikHafiza.at >= 3000 || clock() < akisSaglikHafiza.at) akisSaglikHafiza = { at: clock(), v: typeof radarStreamHealth === 'function' ? radarStreamHealth() : null }; // R2544.361: yalnız gösterim
    const sh = akisSaglikHafiza.v;
    const akisSaglik = sh ? {
      islemKanallari: Object.values(sh.channels || {}).filter(c => c.kind === 'trade').map(c => ({ coin: c.symbols, acilis: c.opens, p50Ms: c.lagP50Ms, p90Ms: c.lagP90Ms, enCokMs: c.lagMaxMs })), // R2544.363: işlem akışı geriden geliyor mu
      publicShardSize: sh.publicShardSize ?? 0, freshSymbols: sh.freshSymbols ?? null, subscribedSymbols: sh.subscribedSymbols ?? null,
      lastBookTickerAt: sh.lastBookTickerAt ?? null, lastDepthMsgAt: sh.lastDepthMsgAt ?? null,
      puGapCount: sh.localL2?.puGapCount ?? 0, snapshotResyncCount: sh.localL2?.snapshotResyncCount ?? 0, resyncWaitMs: sh.localL2?.resyncWaitMs ?? null,
      puMismatchCount: sh.localL2?.puMismatchCount ?? null, bridgeFailCount: sh.localL2?.bridgeFailCount ?? null, fastReseedCount: sh.localL2?.fastReseedCount ?? null, resyncWaitMaxMs: sh.localL2?.resyncWaitMaxMs ?? null, // R2544.319
      eventLoopLagMs: telemetry.eventLoopLagMs ?? 0, eventLoopLagMaxMs: telemetry.eventLoopLagMaxMs ?? 0
    } : { eventLoopLagMs: telemetry.eventLoopLagMs ?? 0, eventLoopLagMaxMs: telemetry.eventLoopLagMaxMs ?? 0 };
    return {
      surum: roiAvciLib.ROI_AVCI.surum, acik: cfg?.roiAvci !== false, top6: top3ArenaState.roiAvci || [],
      tetik: telemetry.roiAvciTetik || 0, kademe: telemetry.roiAvciKademe || 0, kalkanAtlandi: telemetry.roiKalkanAtlandi || 0,
      bboKurtarilan: telemetry.bboFallbackSavedCount || 0, huni: { ...roiHuni }, karne, kalkanKarne: karne.kalkanKarne, akisSaglik, acikLot: acik,
      kural: 'Top 6 • |60 dk| ≥ %7,5 (ya da 15 dk ≥ %4,5 ve 60 dk ≥ %6,5) • 15 dk tepe/dip süpürmesi + tasfiye patlaması ya da hacim doruğu (açık 1 dk dahil) • %38 geri yutma + 60 sn akış dönüşü → iki fazlı mühürle JEV. Stop iğnenin ötesi (1m ATR+sigma), kaldıraç 10–20x (stop ROI ≤ %45), çıkış K1 %25 / K2 %45 / K3 %30.'
    };
  }
  // R2544.324 KAYMA PAYI karnesi: payın kaldıracı küçülttüğü kapanmış işlemlerde gerçek net ile "eski kaldıraçla" tahmini net yan yana.
  // Aynı giriş ve CANLI çıkış; marj sabit olduğundan pozisyon kaldıraçla orantılı: eski ≈ net × eskiLev / lev (ücret ve kayma da orantılı).
  // enKotuMarjPct: en kötü kapanışın marja oranı (%); R ölçüsü boyuttan bağımsız olduğu için payın etkisi dolar/marj ile ölçülür.
  // R2544.325 ATEŞLEME AJANLARI durumu: Office kartı (yanıp sönen TESPİT EDİLDİ), JEV sonucu, gölge karne (tespit → 4 sa lehte/aleyhte), gerçek karne
  function ateslemeStatus() {
    const d = top3ArenaState.atesleme || null, now = clock(), AT = ateslemeLib.ATESLEME;
    const acikLot = [...lots.values()].filter(l => l.atesleme && l.status === 'OPEN');
    const kart = (Array.isArray(d?.aktif) ? d.aktif : []).map(t => {
      const isl = ateslemeIslenen.get(t.id), lot = acikLot.find(l => l.atesleme?.id === t.id);
      const jevDurum = lot ? 'GIRILDI' : (isl?.durum || (t.ajan === 'KIVILCIM' ? 'TAKIP' : (now - t.at > AT.tetikOmurMs ? 'SURE_DOLDU' : 'BEKLIYOR')));
      return { id: t.id, ajan: t.ajan, ajanTr: ateslemeLib.AJAN_AD[t.ajan] || t.ajan, sym: t.sym, side: t.side, at: t.at, px: t.px, chg5: t.chg5, chg10: t.chg10, v5: t.v5, v10: t.v10,
        hacimKat: t.hacimKat, qv24: t.qv24, chg24: t.chg24, gerekceTr: t.gerekceTr, jevDurum, neden: isl?.neden || null, yasSn: Math.max(0, Math.round((now - t.at) / 1000)) };
    });
    let all = []; try { all = typeof brain.rows === 'function' ? brain.rows() : brain.all(); } catch { all = []; }
    const gercek = {};
    for (const mod of ['LIVE', 'TEST']) {
      const a = all.filter(x => x && x.mode === mod && x.atesleme && Number.isFinite(x.netUsd));
      gercek[mod] = { n: a.length, kazanan: a.filter(x => x.netUsd > 0).length, netUsd: r2(a.reduce((p, x) => p + x.netUsd, 0)),
        son: a.slice(-5).reverse().map(x => ({ sym: x.sym, side: x.side, ajan: x.atesleme.ajan, why: x.why || null, netUsd: r2(x.netUsd) })) };
    }
    return { surum: AT.surum, acik: cfg?.atesleme !== false, izlenen: d?.izlenen ?? null, tespitVar: kart.length > 0, kart, jevGiden: telemetry.ateslemeJev || 0,
      acikLot: acikLot.map(l => ({ sym: l.sym, side: l.side, ajan: l.atesleme.ajan, pnlR: isNum(l.pnlR) ? r2(l.pnlR) : null })),
      golgeKarne: d?.karne || null, gercek, top10: d?.top10 || null, // R2544.326 TOP 10 karnesi
      esik: { kivilcim: AT.kivilcim, ates: AT.ates, dalga: AT.dalga, lot: AT.maxLot, bakiyePay: AT.bakiyePay, stop: [AT.stopMin, AT.stopMax] },
      not: 'ATEŞ ve İKİNCİ DALGA JEV\'e gerekçeli aday olarak gider (tespit başına tek karar); KIVILCIM yalnız takip. Kendi 1 lotu normal lot sınırına sayılmaz; CANLI\'da boşta bakiye marjın %105\'i değilse girilmez. Eşikler kanıt değil; gölge karne tespit fiyatından 4 sa lehte/aleyhte en uç hareketi yazar (canlı çıkış değil), gerçek karne kapanan lotların dolarıdır.' };
  }
  function kaymaPayiStatus() {
    const out = { surum: KAYMA_PAYI.surum, payPct: r2(KAYMA_PAYI.pay * 100), formul: 'kaldıraç tavanı = 0,21 / (stop + 0,003); 10x taban, tasfiye sınırı ve marj değişmez' };
    let all = []; try { all = typeof brain.rows === 'function' ? brain.rows() : brain.all(); } catch { all = []; } // ham kayıt: her durum isteğinde otopsi kurulmaz
    for (const mod of ['LIVE', 'TEST']) {
      const a = all.filter(x => x && x.mode === mod && x.kaymaPayi && x.fillsVerified !== false && Number.isFinite(x.netUsd)
        && isNum(x.leverage) && x.leverage > 0 && isNum(x.kaymaPayi.eskiLev));
      const k = a.filter(x => x.kaymaPayi.eskiLev > x.leverage);
      const eskiNet = x => x.netUsd * x.kaymaPayi.eskiLev / x.leverage;
      const marjPct = (v, x) => isNum(x.marginQuote) && x.marginQuote > 0 ? 100 * v / x.marginQuote : null;
      const enKotu = (arr, f) => { const v = arr.map(x => marjPct(f(x), x)).filter(isNum); return v.length ? r2(Math.min(...v)) : null; };
      out[mod] = { n: a.length, kucultulen: k.length, gercekUsd: r2(k.reduce((p, x) => p + x.netUsd, 0)), eskiKaldiracUsd: r2(k.reduce((p, x) => p + eskiNet(x), 0)),
        farkUsd: r2(k.reduce((p, x) => p + x.netUsd - eskiNet(x), 0)), enKotuMarjPct: enKotu(k, x => x.netUsd), eskiEnKotuMarjPct: enKotu(k, eskiNet),
        son: k.slice(-5).reverse().map(x => ({ sym: x.sym, side: x.side, why: x.why || null, lev: x.leverage, eskiLev: x.kaymaPayi.eskiLev, netUsd: r2(x.netUsd), eskiUsd: r2(eskiNet(x)) })) };
    }
    return out;
  }
  function frenStatus() {
    const mod = modeNow(), K = frenMod(mod), coz = K.kacan.filter(x => x.plan && x.plan.sonuc !== 'VERI_YOK');
    return { surum: FREN.surum, mod, acik: cfg?.kovalamaFreni !== false, bekleDk: FREN.bekleMs / 60000,
      tavan: K.tavan, tavanKismi: K.tavanKismi, kayit: K.kayit, tekrar: K.tekrar, dolan: K.dolan, dolmadi: K.dolmadi, stopOnce: K.stopOnce, engel: K.engel,
      bekleyen: [...fren.pending.values()].filter(p => p.mode === mod).map(p => ({ sym: p.sym, side: p.side, p0: p.p0, kalanSn: Math.max(0, Math.round((p.expiresAt - clock()) / 1000)) })),
      kacan: { n: K.kacan.length, cozulen: coz.length, stop: coz.filter(x => x.plan.sonuc === 'STOP').length, hedef: coz.filter(x => x.plan.sonuc === 'HEDEF').length, acik: coz.filter(x => x.plan.sonuc === 'ACIK').length,
        planUsd: r2(coz.reduce((s, x) => s + (finite(x.plan.netUsd) || 0), 0)) },
      son: K.son.slice(-8).reverse(),
      not: 'Taker kalanı sinyal anındaki taker fiyatının (P0) kötü tarafına dolmaz (IOC tavanı). Hiç dolmazsa en çok 5 dk (ya da sinyal mumu sonu) P0 beklenir. Kaçan sinyallerin "kovalasaydık" sonucu PLAN stop/hedefiyle (canlı çıkış değil) yazılır; gerçek sonuç defterde byFren.' };
  }
  async function executeApprovedEntry({ sym, uRow, cand, signalClosedAt, jev, evInfo, gx, micro, liq, deriv, comm, entryStyle, levWant, commanderPermit = null, geriCekilmeTetik = false }) {
    // Giriş yürütmesi (TEST = CANLI; anahtar kapalıysa yalnız karar kaydedilir, emir gitmez)
    if (!enabledNow(cfg) || !armed()) {
      pushDecision({ at: clock(), sym, side: cand.side, setup: cand.setup, action: 'SHADOW_SIGNAL', score: cand.score, p1R: evInfo?.p1R ?? null, evR: evInfo?.evR ?? null, jev: jev?.decision || 'NO_JEV', reason: (!enabledNow(cfg) ? 'ANAHTAR_KAPALI' : 'IZIN_YOK') + (cand.entryReasonTr ? ' • ' + cand.entryReasonTr : '') });
      return;
    }
    if(arenaExpired(commanderPermit)){
      telemetry.arenaOnayBayat=(telemetry.arenaOnayBayat||0)+1;
      if(uRow)uRow.skipReason='SPARTACUS_ARENA_APPROVAL_EXPIRED';
      return block('SPARTACUS_ARENA_APPROVAL_EXPIRED',sym,{side:cand.side});
    }
    // R2544.273: JEV onayından sonra hemen girme; geri çekilme bekle (tetiklenince aynı yol geriCekilmeTetik=true ile tekrar çağrılır)
    if (!geriCekilmeTetik && (finite(cfg.geriCekilmeR) || 0) > 0) {
      if (signalClosedAt !== null && signalClosedAt !== expectedFrameClose('15m', clock())) {
        uRow.skipReason = '15M_MUM_YENILENDI';
        block('SPARTACUS_CLOSED_15M_STALE', sym, { side: cand.side, setup: cand.setup, signalClosedAt });
        return;
      }
      await geriCekilmeKaydet({ sym, uRow, cand, jev, evInfo, gx, micro, liq, deriv, comm, entryStyle, levWant, commanderPermit });
      return;
    }
    // R2544.221 EMİR ÖNCESİ TAZE FİYAT & 30 SN KAYMA KALKANI: Kurul+JEV beklerken fiyat kaçtıysa veya yapı bozulduysa İPTAL!
    if (signalClosedAt !== null && signalClosedAt !== expectedFrameClose('15m', clock())) {
      uRow.skipReason = '15M_MUM_YENILENDI';
      block('SPARTACUS_CLOSED_15M_STALE', sym, { side: cand.side, setup: cand.setup, signalClosedAt });
      return;
    }
    const freshBook = typeof fetchBook === 'function' ? await fetchBook(sym, { fresh: true }).catch(() => null) : null;
    const bookFresh = freshBook && freshBook.bid > 0 && freshBook.ask >= freshBook.bid;
    if (!bookFresh) {
      uRow.skipReason = 'FIYAT_YOK';
      block('SPARTACUS_FRESH_BOOK_MISSING', sym, { side: cand.side, setup: cand.setup });
      return;
    }
    let bNow = freshBook;
    if (cand.entryContext && (hasOpen(sym) || symbolBusy(sym) || hasCommanderPending())) {
      uRow.skipReason = 'SPARTACUS_SYMBOL_BUSY';
      return block('SPARTACUS_SYMBOL_BUSY', sym, { side: cand.side, stage: 'PRE_ORDER_RECONCILE' });
    }
    const nowPre = clock();
    const preSnap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
    const preTrades = preSnap?._recentTrades30s || cand._recentTrades30s || null;
    const preLocalLvl = finite(cand.entryContext?.localTest?.level);
    const preSecondLevel = preTrades && preLocalLvl > 0
      ? evaluateSecondLevelTest({ side: cand.side, level: preLocalLvl, levelKind: cand.entryContext?.localTest?.kind ?? null, levelKnownAt: cand.entryContext?.at ?? null, now: nowPre, trades: preTrades, tickSize: cand.tickSize ?? null, spreadBps: bNow.bid > 0 && bNow.ask >= bNow.bid ? ((bNow.ask - bNow.bid) / ((bNow.ask + bNow.bid) / 2)) * 10000 : null, bookMid: (bNow.bid + bNow.ask) / 2 })
      : null;
    if (commanderPermit && mmObserver) {
      const preSample = mmState.brief(observeMM(sym, deriv));
      const directChange = entryChange(cand, preSample, nowPre);
      if (directChange) {
        if (uRow) uRow.skipReason = 'SPARTACUS_REVIEW_' + directChange;
        return 'SPARTACUS_REVIEW_' + directChange;
      }
      const ambig = detectPreOrderAmbiguousShift({ cand, firstMM: cand.mmDecision, currentMM: preSample, decisionBook: cand.decisionBook, freshBook: bNow, secondLevelTest: preSecondLevel, now: nowPre });
      if (ambig.triggered) {
        const eventKey = sym + ':' + signalClosedAt + ':' + (cand.entryContext?.at ?? 0);
        if (cand._probedOnce || recheckedApprovals.has(eventKey)) {
          uRow.skipReason = 'SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN';
          return block('SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN', sym, { side: cand.side, reason: 'RECHECK_ALREADY_ATTEMPTED' });
        }
        const remPermitMs = Number.isFinite(commanderPermit?.arenaAt)
          ? (commanderPermit.arenaAt + MAX_ARENA_TRIGGER_AGE_MS) - clock()
          : ((signalClosedAt + 900001) - clock());
        if (remPermitMs <= 300 || arenaExpired(commanderPermit) || !hasCommanderPermission(commanderPermit) || !armed()) {
          uRow.skipReason = 'SPARTACUS_ARENA_APPROVAL_EXPIRED';
          return block('SPARTACUS_ARENA_APPROVAL_EXPIRED', sym, { side: cand.side, stage: 'AMBIGUOUS_PROBE_BUDGET' });
        }
        cand._probedOnce = true;
        telemetry.preOrderAmbiguousProbes = (telemetry.preOrderAmbiguousProbes || 0) + 1;
        await bekle(Math.min(250, Math.max(50, remPermitMs - 250)));
        if (hasOpen(sym) || symbolBusy(sym) || hasCommanderPending() || arenaExpired(commanderPermit) || (signalClosedAt !== null && signalClosedAt !== expectedFrameClose('15m', clock())) || !hasCommanderPermission(commanderPermit) || !armed()) {
          uRow.skipReason = 'SPARTACUS_ARENA_APPROVAL_EXPIRED';
          return block('SPARTACUS_ARENA_APPROVAL_EXPIRED', sym, { side: cand.side, stage: 'AMBIGUOUS_PROBE_POST_WAIT' });
        }
        const freshBook2 = typeof fetchBook === 'function' ? await fetchBook(sym, { fresh: true }).catch(() => null) : null;
        const postSample = mmState.brief(observeMM(sym, deriv));
        const nowPost = clock();
        if (!freshBook2 || !(freshBook2.bid > 0 && freshBook2.ask >= freshBook2.bid) || postSample?.state !== 'OBSERVED' || (Number.isFinite(postSample.at) && Number.isFinite(preSample?.at) && postSample.at < preSample.at)) {
          uRow.skipReason = 'SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN';
          return block('SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN', sym, { side: cand.side, reason: 'PROBE_MISSING_OR_OUT_OF_ORDER' });
        }
        const postSnap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
        const postTrades = postSnap?._recentTrades30s || preTrades;
        const postSecondLevel = postTrades && preLocalLvl > 0
          ? evaluateSecondLevelTest({ side: cand.side, level: preLocalLvl, levelKind: cand.entryContext?.localTest?.kind ?? null, levelKnownAt: cand.entryContext?.at ?? null, now: nowPost, trades: postTrades, tickSize: cand.tickSize ?? null, bookMid: (freshBook2.bid + freshBook2.ask) / 2 })
          : preSecondLevel;
        const dSign = cand.side === 'LONG' ? 1 : -1;
        const decMid = cand.decisionBook?.bid > 0 && cand.decisionBook?.ask >= cand.decisionBook.bid ? (cand.decisionBook.bid + cand.decisionBook.ask) / 2 : cand.px;
        const postMid = (freshBook2.bid + freshBook2.ask) / 2;
        const postReclaimOrAdverse = ['SWEPT_AND_RECLAIMED', 'TENTATIVE_RECLAIM_UNCONFIRMED'].includes(postSecondLevel?.state) || (decMid > 0 && dSign * (postMid - decMid) < 0);
        if (entryChange(cand, postSample, nowPost) || (Number.isFinite(postSample.flow3s) && dSign * postSample.flow3s <= 0 && postReclaimOrAdverse)) {
          markRechecked(eventKey);
          telemetry.preOrderEvidenceShiftRechecks = (telemetry.preOrderEvidenceShiftRechecks || 0) + 1;
          if (uRow) uRow.skipReason = 'SPARTACUS_REVIEW_EVIDENCE_SHIFT';
          return 'SPARTACUS_REVIEW_EVIDENCE_SHIFT';
        }
        if (!(Number.isFinite(postSample.flow3s) && dSign * postSample.flow3s >= 0.20) || postReclaimOrAdverse) {
          uRow.skipReason = 'SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN';
          return block('SPARTACUS_PRE_ORDER_EVIDENCE_UNCERTAIN', sym, { side: cand.side, reason: 'PROBE_INDECISIVE' });
        }
        bNow = freshBook2;
      }
    }
    const LPreGeo = cand.side === 'LONG';
    const refPrePx = LPreGeo ? bNow.ask : bNow.bid;
    const preStopAbs = finite(cand.stopPx) > 0 ? finite(cand.stopPx) : (LPreGeo ? cand.px * (1 - cand.stopPct) : cand.px * (1 + cand.stopPct));
    cand.preOrderGeometry = computeStageBarrierGeometry({
      stage: 'PRE_ORDER', side: cand.side, refPx: refPrePx, planPx: cand.px, stopPx: preStopAbs,
      tickSize: cand.tickSize ?? null,
      spreadBps: bNow.bid > 0 && bNow.ask >= bNow.bid ? ((bNow.ask - bNow.bid) / ((bNow.ask + bNow.bid) / 2)) * 10000 : null,
      feeR: cand.feeR ?? null,
      immediateLevel: cand.entryContext?.localTest?.level ?? null,
      closedTest: cand.entryContext?.localTest?.closedTest ?? 'UNKNOWN',
      secondLevelTest: preSecondLevel,
      distantPoolFallbackR: cand.nextLiqR ?? null
    });
    const preAt = clock();
    const preSnapNow = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
    const preKg = kartalGoz({ symbol: sym, now: preAt, stream: preSnapNow, verifiedBook: { symbol: sym, ...bNow }, tickSize: cand.tickSize ?? null });
    cand.preOrderProvenance = buildSourceProvenanceManifest({
      stage: 'PRE_ORDER', at: preAt, book: bNow, kartalGoz: preKg,
      mm: mmObserver ? mmState.brief(observeMM(sym, deriv)) : null, deriv,
      missingReasons: { takerFlow30s: 'NOT_REFETCHED_AT_PRE_ORDER_USE_KARTAL_WS' }
    });
    const shift348=r349.shift(cand.side,cand.decisionProvenance,cand.preOrderProvenance,
      cand.barrier348,cand.preOrderGeometry?.immediateBarrier,preAt);
    if(shift348&&!orduSonSoz(cand,'KANIT_KAYDI')){
      cand.recheck348={reason:shift348,at:preAt,side:cand.side,
        ...r348.bias(cand.side,cand.preOrderProvenance,preAt),
        netR:cand.preOrderGeometry?.immediateBarrier?.netAfterFeeR??null};
      bump('recheck348_'+shift348);
      auditMM('RECHECK',sym,null,cand.recheck348);
      if(uRow)uRow.skipReason='SPARTACUS_REVIEW_EVIDENCE_SHIFT';
      return 'SPARTACUS_REVIEW_EVIDENCE_SHIFT';
    }
    let driftBps = null;
    if (bookFresh && cand.px > 0) {
      const L = cand.side === 'LONG';
      const freshPx = L ? freshBook.ask : freshBook.bid;
      driftBps = r2((L ? (freshPx - cand.px) / cand.px : (cand.px - freshPx) / cand.px) * 1e4);
      const maxChase = finite(cfg.maxDriftBps) ?? DEFAULT_CFG.maxDriftBps;
      const adversePct = L ? (cand.px - freshPx) / cand.px : (freshPx - cand.px) / cand.px;
      const mp = computeMicropriceSignal(freshBook, cand.side);
      const toxicQueueDrift = mp.queueSupport !== null && driftBps > maxChase * 0.70 && mp.queueSupport <= -0.60;
      if (driftBps > maxChase || adversePct > cand.stopPct * 0.40 || toxicQueueDrift) {
        uRow.skipReason = 'FIYAT_KAYDI';
        block('SPARTACUS_PRICE_DRIFT_STALE', sym, { side: cand.side, setup: cand.setup, scanPx: cand.px, freshPx, driftBps, adversePct: r4(adversePct), toxicQueueDrift });
        return;
      }
    }
    const orderMicro = bookFresh && typeof microstructureOf === 'function'
      ? await Promise.resolve().then(() => microstructureOf(sym, cand.side, deriv)).catch(() => null)
      : null;
    const order = await openLot({ cand, book: bNow, l2DepthUsd: orderMicro?.l2DepthUsd, goxel: gx, micro, liq, derivatives: deriv, committee: comm, jev, evInfo, driftBps, entryStyle, leverageWant: levWant, signalClosedAt, commanderPermit });
    if(order.ok&&cand.atesleme?.id&&lots.has(order.id)){
      bump('ateslemeDolum349');const x=telemetry.sonAtesleme349;
      if(x?.id===cand.atesleme.id){x.openedAt=lots.get(order.id).openedAt;x.replyToOpenMs=x.openedAt-x.replyAt;}
    }
    if(!order.ok&&['SPARTACUS_REVIEW_NEW_CANDLE','SPARTACUS_REVIEW_FLOW_REVERSAL','SPARTACUS_REVIEW_EVIDENCE_SHIFT'].includes(order.reason)){
      if(uRow)uRow.skipReason=order.reason;
      return order.reason;
    }
    if(order.reason==='SPARTACUS_ARENA_APPROVAL_EXPIRED'||order.reason?.startsWith('MM_')||cand.top6Pick&&order.reason)uRow.skipReason=order.reason;
    if (order.reason === 'SPARTACUS_LIMIT_UNFILLED' && order.fren) { frenKaydet({ sym, uRow, cand, signalClosedAt, jev, evInfo, gx, micro, liq, deriv, comm, entryStyle, levWant, commanderPermit, p0: order.fren.p0, kovalaPx: order.fren.kovalaPx }); return; } // R2544.313
    if (order.reason === 'SPARTACUS_CLOSED_15M_STALE') uRow.skipReason = '15M_MUM_YENILENDI';
    if (order.reason === 'SPARTACUS_COMMANDER_POLICY_CHANGED') uRow.skipReason = 'JEV_AYAR_DEGISTI';
  }

  const isDuplicateArenaTrigger = (sym, sig, curMid, nowTs) => {
    const prevTrig = top3ArenaState.lastTriggerBySym.get(sym);
    if (!prevTrig || !Number.isFinite(prevTrig.at) || nowTs < prevTrig.at) return false;
    if (prevTrig.noPlan) {
      return nowTs - prevTrig.at < 20000 && prevTrig.side === sig?.side
        && (!curMid || !(prevTrig.px > 0) || Math.abs((curMid - prevTrig.px) / prevTrig.px) < 0.0035);
    }
    if (prevTrig.hilalBekle && cfg.hilalSaldiri && sig?.cemberId && sig.cemberId !== prevTrig.cemberId) return false; // R2544.355: yeni darbeye karşılık 8 sn beklemez
    if (prevTrig.hilalBekle && cfg.hilalSaldiri) return nowTs - prevTrig.at < HILAL_HIZ.tekrarMs; // R2544.353
    if (nowTs - prevTrig.at < 45000) return true;
    if (nowTs - prevTrig.at < 90000 && prevTrig.side === sig?.side && prevTrig.agent === sig?.agent
      && curMid > 0 && prevTrig.px > 0 && Math.abs((curMid - prevTrig.px) / prevTrig.px) < 0.008) {
      return true;
    }
    return false;
  };
  // R2544.315: ROI AVCI bir dönüş (süpürme + geri yutma) ajanıdır; trend/akış sezgisel kalkanları (ters trend, kurumsal akış, giriş kalkanı,
  // mikro tuzak) bu girişi tanım gereği keser. ROI adayında bu dört kalkan UYGULANMAZ; "keserdi" kaydı adaya ve lota yazılır ki karnede
  // kalkanın haklı olup olmadığı gerçek sonuçla ölçülsün. Güvenlik kapıları (bayat veri, makas, fonlama/gün kapanışı, izin, JEV kararı, negatif EV) aynen kalır.
  // R2544.361: karar anında defter ağdan istenmez; canlı yayının en çok yarım saniyelik fiyatı kullanılır. Emirden hemen önceki fiyat denetimi borsadan ayrıca okunur (aynen durur).
  function canliDefter(sym) {
    if (cfg.hilalSaldiri !== true || typeof streamSnapshotOf !== 'function') return null; const s = streamSnapshotOf(sym), now = clock(), alindi = numOrNull(s?.bookReceivedAt), yas = alindi === null ? null : now - alindi, at = numOrNull(s?.bookAsOf);
    if (!s || s.available === false || !(s.bid > 0 && s.ask > s.bid) || yas === null || yas < 0 || yas > 500 || at === null) return null;
    bump('defterYayindan'); return { bid: s.bid, ask: s.ask, bq: null, aq: null, exchangeAt: at, receivedAt: now - yas, source: 'WS_BOOKTICKER' };
  }
  // R2544.361: eski kapı da askerdir. Kesmek istediği yön karnesine yazılır; ölçülmüş komutan aynı yönde güçlü kalıyorsa son söz ordunundur.
  const KAPI_ASKER = { KURUMSAL_AKIS: 'G_AKIS', GIRIS_KALKANI: 'G_DUVAR', MIKRO_TUZAK: 'G_TUZAK', TERS_TREND: 'G_TREND', FONLAMA: 'G_FONLAMA' };
  function orduAsar(cand, ad, detay = null) {
    if (!cand?.sym || cfg.hilalSaldiri !== true || cand.top6Pick || cand.atesleme) return false;
    if (KAPI_ASKER[ad]) hilalStore.kapiYaz(cand.sym, KAPI_ASKER[ad], cand.side);
    const l = Array.isArray(cand.orduAsti) ? cand.orduAsti : (cand.orduAsti = []), eski = l.some(x => x.ad === ad);
    if (cfg.orduKomutan === false || !hilalStore.kapiAsar({ sym: cand.sym, side: cand.side, ad, say: !eski })) return false;
    if (!eski && l.length < 10) l.push({ ad, detay }); if (!eski) bump('orduKapiAsti'); return true;
  }
  // Gönderim anında ordu son akışla yeniden dinlenir (ağ beklemez), sonra söz verilir.
  function orduSonSoz(cand, ad) {
    if (cfg.hilalSaldiri !== true || cfg.orduKomutan === false || !cand?.sym || cand.top6Pick || cand.atesleme) return false;
    try { const sn = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(cand.sym) : null, c = chartsBySym.get(cand.sym); if (!sn) return false; if (!(clock() - (hilalStore.orduOku(cand.sym)?.at ?? 0) < 250)) hilalStore.akinciIzle({ sym: cand.sym, snap: sn, frames: c?.frames || null, chart: c?.humanChart || null, deriv: derivCache.get(cand.sym)?.val || null, kartalGoz: kartalGoz({ symbol: cand.sym, now: clock(), stream: sn }), karar: true }); } catch { return false; }
    return orduAsar(cand, ad);
  }
  function roiKalkanAtla(cand, ad, detay = null) {
    if (cand?.top3Agent !== 'ROI_AVCI' || !cand.roiAvci) return typeof orduAsar === 'function' && orduAsar(cand, ad, detay); // R2544.361
    if (!Array.isArray(cand.roiAvci.kalkan)) cand.roiAvci.kalkan = [];
    if (cand.roiAvci.kalkan.length < 8) cand.roiAvci.kalkan.push({ ad, detay });
    telemetry.roiKalkanAtlandi = (telemetry.roiKalkanAtlandi || 0) + 1;
    return true;
  }

  async function reviewWithCommander(reviewArgs = {}) {
    let { sym, uRow, ev, frames, book, candidateAt, deriv, liq, stageTiming = null, top3Arena = false, arenaSignal = null } = reviewArgs;
    const reviewStartedAt = clock();
    const epoch=commanderEpoch;

    if (commanderBusy || (!reviewArgs._drain && commanderMailbox.size)) {
      if(reviewArgs._scanTicket&&reviewedCandles.get(sym)===expectedFrameClose('15m',reviewStartedAt)&&!arenaSignal?.triggered){
        uRow.skipReason='JEV_INCELENDI';return false;
      }
      expireMailbox();
      const at=reviewArgs._postaAt??(arenaSignal?.triggered&&Number.isFinite(arenaSignal.at)?arenaSignal.at:reviewStartedAt);
      const result=commanderMailbox.put({...reviewArgs,_drain:false,_mode:modeNow()},at,reviewStartedAt);
      bump('komutanMesgulBekletilen');bump('posta_'+result);
      if(commanderMailbox.size){
        wakeVote?.();
        try{mmObserver?.focus?.(commanderMailbox.peek().args.sym)}catch{bump('spotWarmError')}
      }
      if(reviewArgs._scanTicket&&['added','merged'].includes(result)){
        reviewArgs._scanTicket.accepted=true;
        bump('postaTaramaSirada');
      }
      if(uRow)uRow.skipReason=result==='full'?'KOMUTAN_KUYRUK_DOLU':'KOMUTAN_MESGUL';
      komutanPostasiniIsle();
      return false;
    }
    const expired=()=>epoch!==commanderEpoch||(reviewArgs._drain&&
      (reviewArgs._mode!==modeNow()||clock()<reviewArgs._postaAt||clock()-reviewArgs._postaAt>KOMUTAN_POSTA_MS));
    if(expired()){bump('komutanMesgulDusen');return false}
    if (hasOpen(sym) || symbolBusy(sym)) {
      if (hasOpen(sym)) uRow.skipReason = 'ACIK_POZ';
      return false;
    }
    if(reviewArgs._drain&&!uRow?.atesleme&&!reviewArgs.top6Pick&&lastUniverse.length){
      uRow=lastUniverse.find(x=>x.sym===sym);
      if(!uRow){bump('postaEvrenDisi');return false}
    }
    const ateslemeAday = top3Arena && arenaSignal?.agent === 'ATESLEME'; // R2544.325
    const slotGate = ateslemeAday ? ateslemeSlotGate() : canUsePositionSlot(top3Arena);
    if (!slotGate.ok) {
      uRow.skipReason = ateslemeAday ? slotGate.reason : (slotGate.reason === 'SPARTACUS_TOP3_SLOT_RESERVED' ? 'TOP3_SLOT_AYRILDI' : 'MAX_POZ_DOLU');
      return false;
    }
    if (hasCommanderPending() || !commanderEntryAllowed()) {
      uRow.skipReason = hasCommanderPending() ? 'SPARTACUS_COMMANDER_RECOVERY_REQUIRED' : 'IZIN_YOK';
      return false;
    }
    const useHilalEntry = Boolean(cfg.hilalSaldiri && !reviewArgs.top6Pick);
    if (useHilalEntry && !isTop3Row(uRow) && !isSizmaRow(uRow)) {
      uRow.skipReason = 'HILAL_TOP3_ODAK';
      return false;
    }
    if (!isEligibleSpartacusUniverseRow(uRow)) {
      uRow.skipReason = 'SIRALAMA_DISI_ADAY';
      return false;
    }
    if (!useHilalEntry && (!cfg.jevEnabled || typeof jevCommander !== 'function')) {
      uRow.skipReason = 'JEV_YOK';
      return false;
    }
    const sourcePolicy=cfg, mode=modeNow();
    const policy=reviewArgs.top6Pick?{...sourcePolicy,marginQuote:sourcePolicy.top6ModelMarj,leverage:TOP6_MODEL.kaldirac}:sourcePolicy;
    if (!enabledNow(policy) || !armed()) {
      uRow.skipReason = !enabledNow(policy) ? 'ANAHTAR_KAPALI' : 'IZIN_YOK';
      return false;
    }
    if (!useHilalEntry && typeof jevStatus === 'function' && jevStatus()?.budgetBlocked === true) {
      uRow.skipReason = 'JEV_BUTCE';
      return false;
    }
    const closedAt = expectedFrameClose('15m', clock());
    const bookMid0 = book?.bid > 0 && book?.ask >= book.bid ? (book.bid + book.ask) / 2 : null;
    const realTimeTop3Override = Boolean(
      top3Arena
      && isVerifiedFreshArenaTrigger(sym, arenaSignal, reviewStartedAt)
      && !isDuplicateArenaTrigger(sym, arenaSignal, bookMid0, reviewStartedAt)
    );
    // One bounded re-evaluation of THIS unfilled approval. No reuse of a direction or permit.
    // R2544.360: mum kapanışları tutmadıysa ikinci deneme hepsini baştan okur (R2544.358 yolu); hız kestirmesi yalnız ilk denemede
    const hizliMum=reviewArgs._retry!=='CLOSE_CONFLICT';
    const recheck=reviewArgs._drain&&reviewArgs._retry==='ENTRY_CHANGED'&&
      reviewArgs._approval?.sym===sym&&reviewArgs._approval.closedAt===closedAt&&
      reviewedCandles.get(sym)===closedAt&&(!top3Arena||
        top3ArenaState.lastTriggerBySym.get(sym)?.at===reviewArgs._approval.packedAt);
    if (!recheck && !realTimeTop3Override && reviewedCandles.get(sym) === closedAt) {
      uRow.skipReason = 'JEV_INCELENDI';
      return false;
    }
    commanderBusy = true;
    let hilalOnay353=null;
    let handedOff=false;
    const seatWindow=activeSeatWindow=new AbortController();
    const reviewWindow349=new AbortController();let submitted349=false;
    const handoff=()=>{
      if(handedOff||epoch!==commanderEpoch)return;
      handedOff=true;
      try{mmObserver?.releaseReview?.(sym,commanderMailbox.peek()?.args?.sym??reviewArgs._scanTicket?.remaining?.[0]?.sym)}
      catch{bump('spotWarmError')}
    };
    try {
    const refresh=reviewArgs._drain||spartacusFrameContext(frames,clock())['15m'].closedStatus!=='CURRENT';
    // Rebuild only before a JEV dispatch. No recycled decision or stale plan on rollover.
    const restart=(reason,approval=null)=>{
      if(reviewArgs._retry||expired()||mode!==modeNow()||!armed())return false;
      expireMailbox();
      const result=commanderMailbox.put({...reviewArgs,_drain:false,_mode:mode,_retry:reason,_approval:approval},
        reviewArgs._postaAt??reviewStartedAt,clock());
      if(['added','merged'].includes(result))reviewArgs._retryScheduled=true;
      bump('yenile_'+reason+'_'+result);return false;
    };
    // Overlap independent market reads only. The final post-vote evidence
    // still comes from a new observation, never from a queued quote.
    let refreshCore=null,refreshGoxel=null,refreshBatch=null,framesFetchedAt=null,recheckTriggerStatus=null;
    if(refresh){
      if(top3Arena&&arenaSignal?.triggered&&!isVerifiedFreshArenaTrigger(sym,arenaSignal,clock())){
        if(!recheck){bump('postaTetikBayat');return false}
        if(!canUsePositionSlot(false).ok){
          bump('postaTetikBayat');
          uRow.skipReason = 'SPARTACUS_TRIGGER_CHANGED';
          block('SPARTACUS_TRIGGER_CHANGED',sym,{recheck:true,status:'TRIGGER_EXPIRED'});
          return false;
        }
        recheckTriggerStatus={previousTrigger:originalTrigger?.trigger??null,previousSide:originalTrigger?.side??null,previousAgent:originalTrigger?.agent??null,currentTriggered:false,currentSide:null,currentTrigger:null,status:'TRIGGER_EXPIRED'};
        top3Arena=false;arenaSignal=null;
      }
      if(typeof warmSymbol==='function')try{warmSymbol(sym,{localL2:true,activeCandidate:true,top3Arena,commanderReview:true})}catch{}
      const safe=(fn,...args)=>Promise.resolve().then(()=>fn?.(...args)).catch(()=>null);
      // R2544.359: Hilal'de sıradan alınan karar da yalnız eksik mumu okur (her şeyi baştan okumak 2-3 sn sürüyordu)
      refreshBatch=useHilalEntry&&hizliMum?{at:clock(),reads:new Map(),fastScreen:true}:{at:clock(),reads:new Map(),freshFor:sym};
      refreshCore=safe(commanderMarket,sym,useHilalEntry&&hizliMum?{batch:refreshBatch}:{fresh:true,batch:refreshBatch});
      if(typeof goxelCheck==='function')telemetry.goxelChecks++;
      refreshGoxel=(useHilalEntry?goxelHazir(sym):null)??safe(goxelCheck,sym,refreshBatch);
      const [f,earlyBook,d]=await Promise.all([safe(fetchFrames,sym,kareOku(useHilalEntry&&hizliMum)),safe(fetchBook,sym,{fresh:true}),safe(derivativesOf,sym)]);
      let b=earlyBook;
      if(!expired()&&f&&closedAt===expectedFrameClose('15m',clock())&&!commanderQuoteCurrent(b,clock())){
        bump('postaDefterTekrar');b=await safe(fetchBook,sym,{fresh:true});
      }
      if(expired()||!commanderQuoteCurrent(b,clock())||f==null||spartacusFrameContext(f,clock())['15m'].closedStatus!=='CURRENT'){
        uRow.skipReason='SPARTACUS_REFRESH_UNAVAILABLE';bump('postaTazeVeriYok');return false;
      }
      if(closedAt!==expectedFrameClose('15m',clock()))return restart('MUM');
      frames=f;framesFetchedAt=(useHilalEntry?finite(f.observations?.['1m']?.observedAt):null)??clock();book=b;deriv=d;liq=null;
      ev=evaluateCandidate({sym,frames,ticker:{symbol:sym,priceChangePercent:uRow.chg24,lastPrice:(b.bid+b.ask)/2},cfg:policy,now:clock()});
      if(!ev?.humanChart){uRow.skipReason='SPARTACUS_CHART_NOT_CURRENT';return false}
      bump('postaTazelendi');
    }
    const preBlocked = {};
    const originalTrigger = arenaSignal;
    const initialFrame = expectedFrameClose('5m', reviewStartedAt);
    const provisional = top3Arena
      ? buildTop3ArenaPlans({ sym, frames, timing1m: frames?.['1m'] || null, book, cfg: policy, uRow, humanChart: ev?.humanChart, arenaSignal, now: clock(), blocked: preBlocked })
      : buildCommanderPlans({ sym, frames, book, cfg: policy, uRow, now: clock(), blocked:preBlocked, humanChart: ev?.humanChart });
    if (!top3Arena && !gecerliPlanVar(provisional)) {
      // R2544.308 C: sunulabilir plan yoksa JEV'e yalnız WAIT seçeneğiyle gidilmez (14.12: 269 çağrının 17'si boştu)
      uRow.skipReason = Object.values(preBlocked)[0] || 'PLAN_YOK';
      telemetry.planYokAtlanan = (telemetry.planYokAtlanan || 0) + 1;
      return false;
    }
    if (top3Arena && provisional.length === 0) {
      uRow.skipReason = preBlocked[arenaSignal?.side] || Object.values(preBlocked)[0] || 'STOP_OUT_OF_LIMITS';
      top3ArenaState.dryPlanSkips = (top3ArenaState.dryPlanSkips || 0) + 1;
      top3ArenaState.lastTriggerBySym.set(sym, {
        at: clock(),
        side: arenaSignal?.side || null,
        agent: arenaSignal?.agent || 'NO_PLAN',
        trigger: 'NO_VALID_PLAN',
        px: book?.bid > 0 && book?.ask >= book.bid ? (book.bid + book.ask) / 2 : 0,
        noPlan: true
      });
      return false;
    }
    const available = async (fn, ...args) => typeof fn === 'function'
      ? Promise.resolve().then(() => fn(...args)).catch(() => null)
      : null;
    if (typeof warmSymbol === 'function') { try { warmSymbol(sym, { localL2: true, activeCandidate: true, top3Arena, commanderReview:true }); } catch {} }
    if (!refreshGoxel&&typeof goxelCheck === 'function') telemetry.goxelChecks++;
    const shouldAskCommittee = Boolean(!useHilalEntry && policy.committeeEnabled && typeof commanderMarket === 'function' && (!top3Arena || provisional.length > 0) && typeof committeeVote === 'function');
    const committeeStartAt = clock();
    let committeeMs = 0;
    const earlyMicroForComm = shouldAskCommittee && typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
    let firstVoteMs=null,partial=null,completed=null,finished=!shouldAskCommittee,absence=shouldAskCommittee?'NO_VALID_VOTE':'OFF',firstReady;
    const firstVote=new Promise(resolve=>{firstReady=resolve});
    let sealed349=false;
    const noteVote=ms=>{
      if(firstVoteMs!=null||epoch!==commanderEpoch)return;
      if(sealed349)bump('kurulIlkOyGec349');
      firstVoteMs=ms;
      if(ms>0&&ms<=3000)lastVoteTiming={at:clock(),ms};
    };
    const committeePromise = shouldAskCommittee
      ? (telemetry.committeeCalls++, available(committeeVote, {
          sym, cand: { side:'BOTH', setup:'JEV_COMMANDER_15M', tier:uRow?.tier??null, rank:uRow?.rank??null, humanChart:ev.humanChart },
          reviewPlans:provisional, gx:null, micro:earlyMicroForComm, liq, derivatives:deriv,
          waitSignal:seatWindow.signal,reviewSignal:reviewWindow349.signal,
          onPartial:v=>{if(v?.voters>0){partial=v;noteVote(Math.max(0,clock()-committeeStartAt));firstReady(v)}},
          onUnavailable:why=>{if(['TIMEOUT','QUICK_COOLING','NO_ELIGIBLE_MEMBER','NO_VALID_VOTE'].includes(why))absence=why}
         }).then(res => {
          finished=true;completed=res;committeeMs=Math.max(0,clock()-committeeStartAt);if(res?.voters>0)noteVote(committeeMs);
          bump('kurul_'+(res?'VALID':absence));return res;
        }))
      : Promise.resolve(null);
    // A single review owns this frame set. A forced refresh cannot reuse it.
    const batch=refreshBatch??{at:clock(),reads:new Map(),fastScreen:true};
    const stages={};
    const timed=async(key,p)=>{const at=clock();try{return await p}finally{stages[key]=Math.max(0,clock()-at)}};
    // R2544.353: Hilal'de yavaş canlı okumalar piyasa çekirdeğiyle AYNI ANDA başlar (22.12: 1,75 sn + 1,90 sn arka arkaya bekleniyordu)
    const erken353 = useHilalEntry ? {
      akis: timed('hilalAkis', sureli(available(commanderTradeFlow, sym, clock()), HILAL_HIZ.akisMs + 1500)),
      liq: timed('hilalTasfiye', sureli(available(liquidationsOf, sym, book?.bid > 0 && book?.ask >= book.bid ? (book.bid + book.ask) / 2 : null), HILAL_HIZ.akisMs + 1500))
    } : null;
    let [gx, context, research, symbolInfo] = await Promise.all([
      timed('goxel',refreshGoxel??(useHilalEntry?goxelHazir(sym):null)??available(goxelCheck, sym,batch)),timed('marketCore',refreshCore??available(commanderMarket, sym, {batch})),
      timed('research',useHilalEntry?Promise.resolve(null):available(commanderResearch, sym)),timed('symbol',available(symInfo, sym))
    ]);
    // Market acquisition overlaps voting. Never delay an arena trigger or a queued review.
    if(expired()){bump('komutanMesgulDusen');bump('postaHazirlikGecikti');return false}
    const core15 = context?.coreFrames?.['15m'];
    if (context?.symbol !== sym || core15?.available !== true || core15.asOf !== closedAt || core15.closedCandle?.closeTime !== closedAt) {
      if(context?.symbol===sym&&core15?.asOf!==closedAt&&!reviewArgs._retry)return restart('CORE');
      uRow.skipReason = 'SPARTACUS_COMMANDER_CORE_NOT_CURRENT';
      block(uRow.skipReason, sym, { expected: closedAt, received: core15?.asOf ?? null, receivedSymbol: context?.symbol ?? null });
      return false;
    }
    const derivativeFallback=deriv;
    deriv=commanderDerivatives(context,derivativeFallback,clock());
    const fallbackLiqPx = book?.bid > 0 && book?.ask >= book.bid
      ? (book.bid + book.ask) / 2
      : (finite(core15?.close) ?? finite(ev?.humanChart?.fiboOte?.equilibrium));
    seatWindow.abort(); // close unused seat requests before the final market refresh
    const voteAt=clock(),elapsed=voteAt-committeeStartAt;
    const grace=!finished&&!partial?firstVoteGrace({now:voteAt,elapsed,last:lastVoteTiming,budget:KURUL_BEKLEME_MS,
      urgent:top3Arena||arenaSignal?.triggered||reviewArgs._drain||commanderMailbox.size||refresh}):0;
    if(grace>0&&elapsed>=KURUL_BEKLEME_MS){
      const incoming=new Promise(done=>{wakeVote=done});
      try{await settleWithin(Promise.race([committeePromise,firstVote,incoming]),grace)}
      finally{wakeVote=null}
      if(expired())return false;
    }
    stages.voteGrace=Math.max(0,clock()-voteAt);
    const freshEvidenceStartedAt = clock();
    const obs1mAt = finite(frames?.observations?.['1m']?.observedAt);
    const lastFrameAt = framesFetchedAt ?? obs1mAt;
    const canSkipSecondFrames = !reviewArgs._retry
      && lastFrameAt !== null && freshEvidenceStartedAt >= lastFrameAt
      && lastFrameAt > expectedFrameClose('1m', freshEvidenceStartedAt)
      && ['1m','3m','5m','15m','30m','1h','4h'].every(tf => frames?.[tf]?.at(-1)?.closeTime === expectedFrameClose(tf, freshEvidenceStartedAt))
      // R2544.359: 1/3 dk örneği karar sonunda 15 sn'yi aşacaksa şimdi, defterle AYNI ANDA okunur (eskiden en sonda yedi dilim baştan isteniyordu)
      && (!useHilalEntry || ['1m','3m'].every(tf => { const o = finite(frames?.observations?.[tf]?.observedAt); return o === null || freshEvidenceStartedAt - o <= HILAL_HIZ.kisaSinirMs; }));
    const snap348=typeof streamSnapshotOf==='function'?streamSnapshotOf(sym):null;
    const need348={depth:!(snap348?.localL2?.available&&snap348.localL2.sequenceHealthy&&Number.isFinite(snap348.localL2.ageMs)&&snap348.localL2.ageMs>=0&&snap348.localL2.ageMs<=1000),
      oi:!r348.oi(sym,{...deriv?.oi,symbol:sym,sampleAt:deriv?.oi?.sampleAt??deriv?.bucketTimes?.oiDelta5m,fetchedAt:deriv?.oi?.fetchedAt??deriv?.asOf},clock())};
    const [liveBook0, longFlow, shortFlow, latestLiq, tradeFlow, refreshedTimingFrames,,recovery348] = await Promise.all([
      timed('defter',Promise.resolve(useHilalEntry?canliDefter(sym):null).then(b=>b??available(fetchBook, sym, { fresh:true }))),
      available(microstructureOf, sym, 'LONG', deriv),
      available(microstructureOf, sym, 'SHORT', deriv),
      erken353 ? sureli(erken353.liq, HILAL_HIZ.tasfiyeMs) : available(liquidationsOf, sym, fallbackLiqPx),
      erken353 ? sureli(erken353.akis, HILAL_HIZ.akisMs) : available(commanderTradeFlow, sym, clock()),
      canSkipSecondFrames ? Promise.resolve(null) : timed('timingFrames',available(fetchFrames, sym, kareOku(useHilalEntry&&hizliMum))),
      !finished&&!partial&&elapsed<KURUL_BEKLEME_MS&&grace>0 ? settleWithin(Promise.race([committeePromise,firstVote]),grace) : null,
      recoverEvidence348&&(need348.depth||need348.oi)?settleWithin(available(recoverEvidence348,sym,need348),200):null
    ]);
    if(canSkipSecondFrames){stages.timingFrames=0;bump('ciftMumAtlandi');}
    let liveBook = liveBook0;
    if(refreshedTimingFrames) frames=refreshedTimingFrames;
    const freshEvidenceReadyAt = clock();
    let packedAt = clock();
    if (closedAt !== expectedFrameClose('15m', packedAt)) {
      uRow.skipReason = '15M_MUM_YENILENDI';
      if(!reviewArgs._retry)return restart('MUM');
      block('SPARTACUS_CLOSED_15M_STALE', sym, { signalClosedAt:closedAt, stage:'BEFORE_JEV' });
      return false;
    }
    if (spartacusFrameContext(frames, packedAt)['5m'].closedStatus !== 'CURRENT' || context?.coreFrames?.['5m']?.asOf !== expectedFrameClose('5m', packedAt)) {
      const [freshFrames, freshContext] = await Promise.all([
        available(fetchFrames, sym, kareOku(useHilalEntry&&hizliMum)),
        available(commanderMarket, sym, useHilalEntry&&hizliMum ? { batch: { at: clock(), reads: new Map(), fastScreen: true } } : { fresh: true })
      ]);
      if (freshFrames) frames = freshFrames;
      if (freshContext) context = freshContext;
      packedAt = clock();
      const refreshedCore15 = context?.coreFrames?.['15m'];
      if (closedAt !== expectedFrameClose('15m', packedAt)) {
        uRow.skipReason = '15M_MUM_YENILENDI';
        if(!reviewArgs._retry)return restart('MUM');
        block('SPARTACUS_CLOSED_15M_STALE', sym, { signalClosedAt:closedAt, stage:'BEFORE_JEV' });
        return false;
      }
      if (context?.symbol !== sym || refreshedCore15?.available !== true || refreshedCore15.asOf !== closedAt || refreshedCore15.closedCandle?.closeTime !== closedAt) {
        uRow.skipReason = 'SPARTACUS_COMMANDER_CORE_NOT_CURRENT';
        block(uRow.skipReason, sym, { expected: closedAt, received: refreshedCore15?.asOf ?? null, receivedSymbol: context?.symbol ?? null });
        return false;
      }
    }
    if(spartacusFrameContext(frames,packedAt)['5m'].closedStatus!=='CURRENT'||context?.coreFrames?.['5m']?.asOf!==expectedFrameClose('5m',packedAt)){
      uRow.skipReason='SPARTACUS_CLOSED_5M_STALE';block(uRow.skipReason,sym,{stage:'BEFORE_JEV'});return false;
    }
    // Short frames are rebuilt from the same post-vote closed candles used by the stop.
    // Never promote an old market cache entry merely by resetting its freshness flag.
    const requireTiming = frames?.requireShortFrames === true || context?.timingFrames?.['1m']?.available === true
      || context?.timingFrames?.['3m']?.available === true;
    if (requireTiming) {
      const shortFrames = () => Object.fromEntries(['1m','3m'].map(tf => [tf,shortFramePacket(frames,tf,packedAt)]));
      let short = shortFrames();
      if (!short['1m'].fresh || !short['3m'].fresh) {
        const retry = await timed('ikinciMum',available(fetchFrames, sym, kareOku(useHilalEntry&&hizliMum, 0)));
        if (retry) frames=retry;
        packedAt=clock();
        short=shortFrames();
      }
      const allowHilalRolloverGrace = useHilalEntry
        && ['1m','3m'].every(tf => {
          const iv = tf === '1m' ? 60000 : 180000;
          const prevEnd = expectedFrameClose(tf, packedAt) - iv;
          const bars = normCandles(frames?.[tf]);
          return (packedAt - expectedFrameClose(tf, packedAt)) <= 5000 && bars && bars.at(-1)?.closeTime >= prevEnd;
        });
      if ((!allowHilalRolloverGrace && (!short['1m'].fresh || !short['3m'].fresh))
          || context.coreFrames['5m'].asOf !== expectedFrameClose('5m',packedAt)
          || closedAt !== expectedFrameClose('15m',packedAt)
          || !['5m','15m'].every(tf=>spartacusFrameContext(frames,packedAt)[tf].closedStatus==='CURRENT')) {
        if(closedAt!==expectedFrameClose('15m',packedAt)&&!reviewArgs._retry)return restart('MUM');
        uRow.skipReason='SPARTACUS_TIMING_NOT_CURRENT';
        block(uRow.skipReason,sym,{one:short['1m'].reason,three:short['3m'].reason});
        return false;
      }
      const mergedShort = Object.fromEntries(['1m','3m'].map(tf => [tf, short[tf].fresh ? short[tf] : context?.timingFrames?.[tf]]));
      context=recoverUpper({...context,timingFrames:{...context.timingFrames,...mergedShort}},frames,packedAt);
    }
    const marketGate = liquidityCheck({
      ...liveBook, l2DepthUsd:longFlow?.l2DepthUsd ?? shortFlow?.l2DepthUsd ?? null,
      notional:policy.marginQuote * policy.leverage, cfg:policy
    });
    if (!marketGate.ok || !commanderQuoteCurrent(liveBook, packedAt)) {
      if(!reviewArgs._retry&&!commanderQuoteCurrent(liveBook,packedAt))return restart('BOOK');
      uRow.skipReason = marketGate.reason || 'SPARTACUS_FRESH_BOOK_MISSING';
      block(uRow.skipReason, null, marketGate);
      return false;
    }
    if (requireTiming || initialFrame !== expectedFrameClose('5m',packedAt)) {
      const freshEv = evaluateCandidate({sym,frames,ticker:{symbol:sym,priceChangePercent:uRow.chg24,
        lastPrice:(liveBook.bid+liveBook.ask)/2},cfg:policy,now:packedAt});
      if (!freshEv?.humanChart) { uRow.skipReason='SPARTACUS_CHART_NOT_CURRENT'; return false; }
      ev=freshEv;
    }
    if (top3Arena && originalTrigger?.triggered && (refresh || requireTiming || !isVerifiedFreshArenaTrigger(sym,originalTrigger,packedAt))) {
      // Match the existing discovery policy. Synthetic rank is never written to evidence.
      const extra=!isTop3Row(uRow)&&!isSizmaRow(uRow); // R2544.362: sızan coin Top 3 ile aynı ölçüye tabidir
      const row=isTop3Row(uRow) ? uRow : extraRadarRow(uRow);
      let snap=typeof streamSnapshotOf==='function' ? streamSnapshotOf(sym) : null;
      let verifiedAt = clock();
      // R2544.308 A: yerel saat (clock) Binance olay saatiyle (snap.asOf) çıkarılmaz; yaş akışın hizalı saatinden (snap.ageMs) okunur.
      let yas = tetikAkisYasi(snap);
      // R2544.316: işlem akışı taze (ageMs<=12s, tradeAgeMs<=5s) olup yalnız WS defteri >3s geciktiyse (KITAP_BAYAT), <=1s BBO (@bookTicker) yedeğiyle kurtar!
      if (yas.neden === 'KITAP_BAYAT') {
        const bbo = await bboKurtar(sym, verifiedAt, snap?.eventLagMs, liveBook);
        if (bbo?.ok) {
          const q = bbo.quote;
          const bboGate = liquidityCheck({ ...q, l2DepthUsd: longFlow?.l2DepthUsd ?? shortFlow?.l2DepthUsd ?? null, notional: policy.marginQuote * policy.leverage, cfg: policy });
          if (bboGate.ok) {
            liveBook = q;
            const alignedNow = isNum(snap?.asOf) && isNum(snap?.ageMs) ? snap.asOf + snap.ageMs : verifiedAt;
            snap = { ...snap, bid: q.bid, ask: q.ask, bookAsOf: alignedNow - bbo.ageMs, bookReceivedAt: q.receivedAt, bookSource: bbo.source };
            // A new quote cannot refresh a stale trade.
            yas = { ...tetikAkisYasi(snap), bookSource:bbo.source };
            telemetry.bboFallbackSavedCount = (telemetry.bboFallbackSavedCount || 0) + 1;
            if (originalTrigger.agent === 'ROI_AVCI') roiHuni.bboKurtarilan = (roiHuni.bboKurtarilan || 0) + 1;
          }
        }
      }
      const evalMid = liveBook?.bid > 0 && liveBook?.ask >= liveBook.bid ? (liveBook.bid + liveBook.ask) / 2 : null;
      let next = yas.ok && (!snap?.symbol || snap.symbol===sym)
        ? (originalTrigger.agent === 'ROI_AVCI' ? roiAvciLib.tetikTaze(roiAvciState.get(sym), verifiedAt, evalMid) // R2544.316: ROI tetiği fiyat ve 45 sn sabit ömürle doğrulanır (henüz mühürlenmez)
          : originalTrigger.agent === 'ATESLEME' ? ateslemeLib.tetikTaze(originalTrigger, verifiedAt, evalMid) // R2544.325: tespit ömrü (2 dk) + fiyat ters yönde stop tavanının %35'inden fazla kaçmadı
          : evaluateCombinedTop3Signal({sym,uRow:row,snap,deriv,humanChart:ev.humanChart,frames,cfg:policy,now:verifiedAt,akinci:policy.hilalSaldiri?hilalStore.akinciOku(sym):null})) : null;
      // One new event only. Never retry a changed direction, changed agent or duplicate.
      if((yas.ok||yas.neden==='ISLEM_BAYAT')&&(!snap.symbol||snap.symbol===sym)&&!next?.triggered&&
         !['ROI_AVCI','ATESLEME'].includes(originalTrigger.agent)&&typeof streamSnapshotOf==='function'&&
         isVerifiedFreshArenaTrigger(sym,originalTrigger,verifiedAt)){
        bump('tetikYeniOlayBekledi');
        const tick=await nextArenaTick(sym,snap,streamSnapshotOf,undefined,true);
        if(tick){
          snap=tick;verifiedAt=clock();yas=tetikAkisYasi(tick);
          if(expired()||!isVerifiedFreshArenaTrigger(sym,originalTrigger,verifiedAt))return false;
          if(expectedFrameClose('1m',packedAt)!==expectedFrameClose('1m',verifiedAt))return restart('MUM');
          next=yas.ok?evaluateCombinedTop3Signal({sym,uRow:row,snap,deriv,humanChart:ev.humanChart,frames,cfg:policy,now:verifiedAt,akinci:policy.hilalSaldiri?hilalStore.akinciOku(sym):null}):null;
          if(useHilalEntry ? (next?.triggered && next.side === originalTrigger.side) : arenaReviewSignal(originalTrigger,next,verifiedAt))bump('tetikYeniOlayDogrulandi');
        }
      }
      arenaSignal = useHilalEntry
        ? ((next?.triggered && next.side === originalTrigger.side && isVerifiedFreshArenaTrigger(sym, next, verifiedAt))
            ? next
            : (yas.ok && !(next?.triggered && next.side !== originalTrigger.side) ? { ...originalTrigger, at: verifiedAt } : null)) // R2544.353: ters yön doğduysa eski tetik tazelenmez
        : arenaReviewSignal(originalTrigger,next,verifiedAt);
      const duplicate = !recheck && Boolean(arenaSignal) && isDuplicateArenaTrigger(sym,arenaSignal,(liveBook.bid+liveBook.ask)/2,packedAt);
      if (recheck && (!arenaSignal || (extra && !(arenaSignal.score>=76)))) {
        const status=next?.triggered&&next?.side&&next.side!==originalTrigger?.side?'OPPOSITE_DIRECTION':'TRIGGER_VANISHED';
        recheckTriggerStatus={previousTrigger:originalTrigger?.trigger??null,previousSide:originalTrigger?.side??null,previousAgent:originalTrigger?.agent??null,currentTriggered:Boolean(next?.triggered),currentSide:next?.side??null,currentTrigger:next?.trigger??null,status};
        top3Arena=false;
        arenaSignal=null;
        if(!canUsePositionSlot(false).ok){
          uRow.skipReason = 'SPARTACUS_TRIGGER_CHANGED';
          block(uRow.skipReason,sym,{recheck:true,...recheckTriggerStatus});
          return false;
        }
      } else if (!recheck && (!arenaSignal || (extra && !(arenaSignal.score>=76)) || duplicate)) {
        const neden = tetikDegisimNedeni({ yas, original:originalTrigger, next, extra, arenaSignal, duplicate });
        if (!telemetry.tetikDegisimNeden) telemetry.tetikDegisimNeden = {};
        telemetry.tetikDegisimNeden[neden] = (telemetry.tetikDegisimNeden[neden] || 0) + 1;
        if (originalTrigger.agent === 'ROI_AVCI') roiHuni.veriReddi = (roiHuni.veriReddi || 0) + 1;
        uRow.skipReason='SPARTACUS_TRIGGER_CHANGED';
        block(uRow.skipReason,sym,{previous:originalTrigger.trigger,current:next?.trigger??null,neden,
          streamAgeMs:yas.ageMs,bookAgeMs:yas.bookAgeMs,tradeAgeMs:yas.tradeAgeMs,eventLagMs:isNum(snap?.eventLagMs)?snap.eventLagMs:null});
        try { // R2544.318 TETİK GÖLGESİ: yalnız kayıt (aynı plan kurucusu, düştüğü anın taker fiyatı)
          tetikGolgeEkle({ sym, original: { ...originalTrigger, sym }, neden, at: verifiedAt, book: liveBook,
            plansFn: () => buildTop3ArenaPlans({ sym, frames, timing1m: context?.timingFrames?.['1m']?.candles || frames?.['1m'] || null, book: liveBook, cfg: policy, uRow, now: packedAt, blocked: {}, humanChart: ev?.humanChart, arenaSignal: originalTrigger }) });
        } catch {}
        return false;
      }
    }
    const unavailableSides = {};
    const plans = top3Arena
      ? buildTop3ArenaPlans({ sym, frames, timing1m: context?.timingFrames?.['1m']?.candles || frames?.['1m'] || null, book: liveBook, cfg: policy, uRow, now: packedAt, blocked: unavailableSides, humanChart: ev?.humanChart, arenaSignal })
      : buildCommanderPlans({ sym, frames, book:liveBook, cfg:policy, uRow, now:packedAt, blocked:unavailableSides, humanChart: ev?.humanChart });
    // R2544.361: borazan bir yöne çalmışken güçlü ordu öbür yöne döndüyse, ordunun yönüne de aynı kurallarla (stop, kaldıraç, uzaklık) plan kurulur. İlk yönün planı durur.
    let orduSinyal = null;
    if (top3Arena && useHilalEntry && arenaSignal?.agent === 'HILAL_3556') {
      const o = hilalLib.orduYetkili(hilalStore.akinciOku(sym), cfg, clock());
      if (o && o.side !== arenaSignal.side && cfg[o.side === 'LONG' ? 'longEnabled' : 'shortEnabled'] !== false) {
        const s = { sym, triggered: true, side: o.side, score: arenaSignal.score ?? null, agent: 'HILAL_3556', trigger: 'HILAL_ORDU_' + o.side, at: o.at, summaryTr: `⚔️ Ordu ${o.side} yönüne döndü (${o.n} asker, mutabakat %${Math.round(Math.abs(o.net) * 100)})` }; // eski yönün süpürme/kinematik ayrıcalığı miras kalmaz
        const p = buildTop3ArenaPlans({ sym, frames, timing1m: context?.timingFrames?.['1m']?.candles || frames?.['1m'] || null, book: liveBook, cfg: policy, uRow, now: packedAt, blocked: {}, humanChart: ev?.humanChart, arenaSignal: s }).find(x => x?.side === o.side);
        if (p) { const i = plans.findIndex(x => x?.side === o.side); if (i >= 0) plans.splice(i, 1); plans.push(p); delete unavailableSides[o.side]; orduSinyal = s; bump('orduKarsiPlan'); }
      }
    }
    if (top3Arena && arenaSignal?.agent === 'ROI_AVCI' && plans.length === 1 && canUsePositionSlot(false).ok) {
      const oppSide = plans[0].side === 'LONG' ? 'SHORT' : 'LONG';
      const stdOpp = buildCommanderPlans({ sym, frames, book: liveBook, cfg: policy, uRow, now: packedAt, blocked: unavailableSides, humanChart: ev?.humanChart })
        .find(p => p?.side === oppSide);
      if (stdOpp) { plans.push(stdOpp); delete unavailableSides[oppSide]; }
    }
    if (isSizmaRow(uRow)) for (let i = plans.length - 1; i >= 0; i--) if (plans[i]?.side !== 'LONG') { plans.splice(i, 1); unavailableSides.SHORT = 'SIZMA_YALNIZ_LONG'; } // R2544.362: tırmanan coinde takım yalnız tırmanış yönünde vurur
    if (top3Arena && plans.length === 0) {
      uRow.skipReason = unavailableSides[arenaSignal?.side] || Object.values(unavailableSides)[0] || 'STOP_OUT_OF_LIMITS';
      top3ArenaState.dryPlanSkips = (top3ArenaState.dryPlanSkips || 0) + 1;
      top3ArenaState.lastTriggerBySym.set(sym, {
        at: packedAt,
        side: arenaSignal?.side || null,
        agent: arenaSignal?.agent || 'NO_PLAN',
        trigger: 'NO_VALID_PLAN',
        px: liveBook?.bid > 0 && liveBook?.ask >= liveBook.bid ? (liveBook.bid + liveBook.ask) / 2 : 0,
        noPlan: true
      });
      return false;
    }
    if (!gecerliPlanVar(plans)) {
      // R2544.308 C: taze kitapla kurulan planlar da sunulamıyorsa JEV çağrılmaz
      uRow.skipReason = Object.values(unavailableSides)[0] || 'PLAN_YOK';
      telemetry.planYokAtlanan = (telemetry.planYokAtlanan || 0) + 1;
      return false;
    }
    const sameModeCases = Object.fromEntries(['LONG','SHORT'].map(side => [
      side, commanderCaseDigest(brain.jevContext(sym, side, 'JEV_COMMANDER_15M', mode))
    ]));
    const office = {
      mode, allowLong:policy.longEnabled, allowShort:policy.shortEnabled, marginQuote:policy.marginQuote,
      leverage:policy.leverage, maxPositions:policy.maxPositions, openPositions:lots.size,
      entryMode:policy.entryMode, maxSpreadBps:policy.maxSpreadBps, armed:armed()
    };
    if(mode==='LIVE')syncPositionClock(); // nonblocking, bounded public exchange-time sample
    const derivativePair=commanderDerivativePair(context,derivativeFallback,packedAt);
    r348.enrich(derivativePair,sym,derivativeFallback,recovery348?.oi,packedAt);
    deriv=derivativePair.evidence;
    const coreMarketPacket = {...context,derivatives:derivativePair.core,global:null}; // R2544.284: BTC/ETH/hakimiyet bağlamı JEV'e gitmez
    const timing={packedAt,candidateAt,frames:spartacusFrameContext(frames,packedAt)};
    if (requireTiming) for (const tf of ['1m','3m']) {
      const frame=context.timingFrames[tf];
      timing.frames[tf]={observedAt:frames.observations[tf].observedAt,observationAgeMs:frame.ageMs,
        lastClosedAt:frame.asOf,expectedClosedAt:expectedFrameClose(tf,packedAt),closedStatus:'CURRENT',
        confirmation347:frames.observations[tf].confirmation347};
    }
    const quoteVerifiedForFlow = commanderQuoteCurrent(liveBook, packedAt);
    const takerFlow = normalizeCommanderTakerFlow(tradeFlow, sym, packedAt, quoteVerifiedForFlow, provenClockLead(timeSample, packedAt, performance.now()));
    const instrument=instrumentEvidence(symbolInfo?.instrument,sym,symbolInfo?.instrument?.asOf,packedAt);
    // R2544.284 (kullanıcı 09.12: "Top 3, Top 6 ve adaylar BTC'nin durumuna bakmaz"): BTC kıyası pakete girmez, hiçbir kapıda kullanılmaz
    const sepetAjan = sepetOpinion(sym);
    // R2544.285 LİDER: JEV'den önce bilinen ajanların tahmini (TABAN, SEPET, GOXEL); JEV'e yalnız kanıt olarak gider
    let preGelecek = null;
    const preC1m = normCandles(frames?.['1m']);
    const preVpin = (() => {
      const vl = zehirliAkisAjani({ candles1m: preC1m, takerFlow, side: 'LONG' });
      if (!vl || vl.durum === 'VERI_YOK') return null;
      const vs = zehirliAkisAjani({ candles1m: preC1m, takerFlow, side: 'SHORT' });
      const pair = { LONG: vl, SHORT: vs };
      if (vpinBySym.size > 400) vpinBySym.clear();
      vpinBySym.set(sym, { at: clock(), ...pair });
      return pair;
    })();
    const liderPrior = (() => {
      const sp = sepetToP(sepetAjan), fonP = fonlamaToP({ now: clock(), deriv }), out = {};
      for (const side of ['LONG', 'SHORT']) {
        const a = {}, tb = alphaStore.baseRate(side); if (tb !== null) a.TABAN = tb;
        if (sp) a.SEPET = sp[side];
        const gp = goxelToP(side === 'LONG' ? gx?.L : gx?.S); if (gp !== null) a.GOXEL = gp;
        if (fonP) a.FONLAMA = fonP[side]; // R2544.286 FONLAMA SAATİ ajanı (pencere dışında susar)
        const stP = alphaStore.baseRateByStop(plans.find(p => p?.side === side)?.stopBasis); if (stP !== null) a.STOP = stP; // R2544.289 STOP ajanı
        if (preVpin && isNum(preVpin[side]?.p1R) && preVpin[side].durum !== 'TEMIZ_AKIS') a.VPIN = preVpin[side].p1R; // R2544.328 uyuyan uzman (yalnız aktif emilim/zehirli akışta söz alır)
        out[side] = a;
      }
      // R2544.309/311 GELECEK: CANLI veya terfi ettiyse karar öncesi JEV kanıtına ve LİDER birleşiğine girer (400 yol, ~10-25 ms).
      if (gelecekTerfi()?.terfi) { try { const g = gelecekAjani({ sym, px: (liveBook.bid + liveBook.ask) / 2, plans, frames: { '1m': normCandles(frames?.['1m']), '5m': normCandles(frames?.['5m']) }, flow: takerFlow, levelMap: context?.levelMap, now: packedAt, n: 400 });
        if (g) {
          preGelecek = g;
          for (const side of ['LONG', 'SHORT']) if (isNum(g[side])) out[side].GELECEK = g[side];
          gelecekSonucYaz(sym + ':' + closedAt, Object.fromEntries((g.detay?.planlar || []).map(p => [p.side, { p: p.pHedef, basabas: p.basabasP, evR: p.evR }])), packedAt);
        } } catch {} }
      return out;
    })();
    const liderEvidence = { ...lider.forJev(), p1RBirlesik: { LONG: lider.forecast(liderPrior.LONG), SHORT: lider.forecast(liderPrior.SHORT) },
      note: 'LİDER: ajanların +1R olasılığının karne ağırlıklı ortalaması (Hedge + Fixed Share, Brier). Kanıttır, emir değildir; ısınmadan (30 sonuç) önce ağırlıklar eşittir.' };
    const coinResearch=selectCoinResearch({
      references:research?.references??[],localEntries:knowledge.entries,githubRepos:research?.githubRepos??[],
      chart:ev.humanChart,coreMarketPacket,orderFlow:{LONG:longFlow,SHORT:shortFlow},
      liquidations:latestLiq,derivatives:deriv,instrument
    });
    const chartNow = commanderChartNow(context, liveBook, timing);
    const positioningMatrix = computePositioningTrapMatrix({ chartNow, deriv, takerFlow, longFlow, shortFlow });
    const institutionalFootprint = computeInstitutionalFootprint({ chartNow, humanChart: ev.humanChart, deriv, takerFlow, longFlow, shortFlow, latestLiq, book: liveBook, frames, now: packedAt });
    const predatorTrap = detectPredatorCounterTrap({ frames, humanChart: ev.humanChart, chartNow, takerFlow, longFlow, shortFlow, latestLiq, deriv, book: liveBook, px: (liveBook.bid + liveBook.ask) / 2, now: packedAt });
    const preRollover = evaluateSettlementAndRolloverRegime({ now: packedAt });
    if (preRollover.inDailyCloseTransition && !predatorTrap.triggered) {
      uRow.skipReason = 'GUN_KAPANISI_GECIS_KALKANI';
      telemetry.dailyCloseBlocks = (telemetry.dailyCloseBlocks || 0) + 1;
      block('SPARTACUS_DAILY_CLOSE_ROLLOVER_SHIELD', null, { packedAt });
      return false;
    }
    const midPxPre = (liveBook?.bid > 0 && liveBook?.ask >= liveBook.bid) ? ((liveBook.bid + liveBook.ask) / 2) : 0;
    const tickSizePre = finite(symbolInfo?.tickSize) ?? finite(symbolInfo?.instrument?.tickSize);
    const minTickBps = (tickSizePre !== null && tickSizePre > 0 && midPxPre > 0) ? ((tickSizePre / midPxPre) * 10000) : 0;
    const allIntrabarScalpPlans = plans.length > 0 && plans.every(p => p.stopBasis === '1M_VURKAC_SWING' || p.stopBasis === '5M_SWING_3BAR');
    const maxCommanderSpreadBps = useHilalEntry ? Math.min(11.5, Math.max(allIntrabarScalpPlans ? 9.5 : 10.0, finite(policy.maxSpreadBps) ?? 8)) : (allIntrabarScalpPlans ? 9.5 : 10.0);
    const maxCommanderTickBps = allIntrabarScalpPlans ? 7.5 : 8.5;
    if ((finite(marketGate?.spreadBps) !== null && marketGate.spreadBps > maxCommanderSpreadBps) || (minTickBps > maxCommanderTickBps && (finite(marketGate?.spreadBps) ?? 0) >= 6.0)) {
      uRow.skipReason = 'GENIS_MAKAS_TICK_ENGELI';
      telemetry.wideSpreadTickBlocks = (telemetry.wideSpreadTickBlocks || 0) + 1;
      block('SPARTACUS_SPREAD_TOO_WIDE', sym, {
        spreadBps: marketGate?.spreadBps ?? null,
        minTickBps: r2(minTickBps),
        maxCommanderSpreadBps,
        maxCommanderTickBps
      });
      return false;
    }
    const msLeft15m = (closedAt + 900000) - packedAt;
    if (msLeft15m > 0 && msLeft15m < 75000 && !institutionalFootprint.reversalConfirmed && !predatorTrap.triggered && !realTimeTop3Override) {
      uRow.skipReason = '15M_KAPANIS_BEKLENIYOR';
      telemetry.candleEndSkips++;
      return false;
    }
    const liveSnapForPulse = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
    const volatilePulse = computeVolatilePulseKinematics({ snap: liveSnapForPulse, takerFlow, longFlow, shortFlow, deriv, latestLiq, frames, humanChart: ev?.humanChart, book: liveBook, uRow, now: packedAt });
    const goxelLong = enrichCommanderGoxel(gx?.L ?? null, 'LONG', { humanChart: ev.humanChart, chartNow, deriv, plan: plans.find(p => p.side === 'LONG') || null, unavailReason: unavailableSides.LONG });
    const goxelShort = enrichCommanderGoxel(gx?.S ?? null, 'SHORT', { humanChart: ev.humanChart, chartNow, deriv, plan: plans.find(p => p.side === 'SHORT') || null, unavailReason: unavailableSides.SHORT });
    const opportunity = scoreCommanderOpportunity({ plans, ev, uRow: { ...uRow, spreadBps: marketGate.spreadBps }, micro: plans[0]?.side === 'SHORT' ? shortFlow : longFlow, deriv, positioningMatrix, institutionalFootprint, predatorTrap, takerFlow, book: liveBook, volatilePulse });
    const shadowCalibration = alphaStore.calibrationSummary();
    const arenaDist = top3Arena
      ? detectTop3DistributionRegime({ uRow, px: (liveBook.bid + liveBook.ask) / 2, humanChart: ev?.humanChart, frames, now: packedAt })
      : null;
    const top3ArenaEvidence = top3Arena ? {
      active: true, triggerAt:arenaSignal?.at??null, originalAt:originalTrigger?.at??null, rank: uRow.rank ?? null, change24Pct: uRow.chg24 ?? null,
      trigger: arenaSignal?.trigger || 'TOP3_SCAN_PRIORITY', agent: arenaSignal?.agent || 'TOP3_LEADER_WATCH',
      suggestedSide: arenaSignal?.side || null, score: arenaSignal?.score ?? null,
      maxSafeLev: plans.find(p=>p.side===arenaSignal?.side)?.safeLev ?? null,
      distributionRegime: arenaDist?.postBlowoffDistribution ? 'POST_BLOWOFF_DISTRIBUTION' : 'ACTIVE_MOMENTUM',
      drawdownFromHigh24Pct: arenaDist ? r2((arenaDist.drawdownFromHigh24 || 0) * 100) : null
    } : null;
    const evidenceKartalGoz = kartalGoz({symbol:sym,now:packedAt,rank:uRow.rank,tier:uRow.tier,stream:liveSnapForPulse,frames,deriv,verifiedBook:{symbol:sym,...liveBook},tickSize:tickSizePre});
    const recentTradesForTest = liveSnapForPulse?._recentTrades30s || takerFlow?._recentTrades30s || null;
    let firstClosed1m;
    const builtExecutionContexts = plans.map((plan,idx)=>{
      const x=executionContextEvidence({...plan,sym},frames,managementMicroContext(plan.side==='LONG'?longFlow:shortFlow,packedAt,sym,quoteVerifiedForFlow),packedAt,{omitCandles:idx>0,kartalGoz:evidenceKartalGoz,higherTrends:chartNow?.trends,formations:ev?.humanChart?.formations});
      if(idx===0)firstClosed1m=x.closed1m;
      return {...x,localTest:levelEvidence(plan,chartNow,x,firstClosed1m,{
        now:packedAt, trades:recentTradesForTest, tickSize:tickSizePre,
        spreadBps:marketGate.spreadBps, l2DepthUsd:plan.side==='LONG'?longFlow?.l2DepthUsd:shortFlow?.l2DepthUsd,
        bookMid:(liveBook.bid+liveBook.ask)/2
      })};
    });
    const sideComparison = buildSideComparisonEvidence({
      plans, unavailableSides, goxelLong, goxelShort,
      executionContexts: builtExecutionContexts, humanChart: ev?.humanChart, kartalGoz: evidenceKartalGoz,
      orderFlow: { LONG: longFlow, SHORT: shortFlow }, takerFlow
    });
    const mmBefore=observeMM(sym,deriv);
    if(mmBefore?.state==='OBSERVED')mmBefore.specialist=mmState.specialist(uRow.tier,uRow.rank,mmBefore.short,mmBefore.trend,mmBefore,mmBefore.spot,uRow.rankJump);
    if(mmBefore && mmBefore.state!=='OBSERVED'){
      uRow.skipReason='MM_STALE_BOOK';
      auditMM('VETO',sym,mmBefore,{reason:uRow.skipReason});
      if(mmBefore.state==='STALE_OR_MISSING'&&!reviewArgs._retry)return restart('BOOK');
      return false;
    }
    // Freeze exactly what is sent. Pending partial votes are evidence, never a quorum for local guards.
    let committee=completed,committeePending=!finished;
    const committeeSent=completed||partial;sealed349=true;
    const committeeStatus=committeeSent?(committeeSent.pending?'PARTIAL':'READY'):(committeePending?'PENDING':absence);
    if(committeePending)bump('kurulBeklenmedi');
    if(committeeSent)lastCommittee={at:clock(),sym,side:'BOTH',setup:'JEV_COMMANDER_15M',...committeeSent};
    const evidence = {
      snapshotId:sym+':'+closedAt+':'+packedAt, source:'SPARTACUS_WINDOWS_PC',
      instrument,
      kartalGoz:evidenceKartalGoz,
      sideComparison,
      unavailableSides,
      timing,
      chart:ev.humanChart,
      chartNow,
      strategies:(ev.all || []).map(({ side,setup,readout,structure15m,relativeVolume })=>({
        side,setup,readout,structure15m,relativeVolume
      })),
      executionContexts:builtExecutionContexts,
      positioningMatrix,
      institutionalFootprint,
      volatilePulse: volatilePulse.wire,
      opportunity,
      ...(top3ArenaEvidence ? { top3Arena: top3ArenaEvidence } : {}),
      ...(recheckTriggerStatus ? { recheckTriggerStatus } : {}),
      radar:{ tier:uRow.tier, rank:uRow.rank, approach:uRow.approach??null, change24Pct:uRow.chg24, volumeM:uRow.volM, velocity:uRow.velocity },
      binance:{book:liveBook, takerFlow, spreadBps:marketGate.spreadBps, derivatives:deriv,
        orderFlow:{LONG:longFlow,SHORT:shortFlow}, liquidations:latestLiq},
      agents:{goxel:{LONG:goxelLong,SHORT:goxelShort},committee:committeeSent||(committeePending?{pending:true,note:'No vote yet; neutral'}:null),committeeStatus,
        ...(!committeeSent?{liveChecks:{at:packedAt,authority:'OBSERVATIONS_ONLY_JEV_DECIDES',modelVotes:0,committeeOptional:true,
          spot:mmBefore?.spot?.state==='ALIGNED'?'ALIGNED':mmBefore?.spot?.reason||'UNAVAILABLE',
          spotOptionalForPerpOnly:mmBefore?.spot?.reason==='NO_SPOT_PAIR',
          tapeState:mmBefore?.tapeReliable===true?'ACTIVE_3S':(takerFlow?.available===true?'QUIET_3S_USE_30S_120S':'UNAVAILABLE'),
          takerAvailable:takerFlow?.available===true,derivativesAvailable:deriv?.available===true,
          longPlan:plans.some(x=>x.side==='LONG'),shortPlan:plans.some(x=>x.side==='SHORT')}}:{}),
        ...(sepetAjan?{sepet:sepetAjan}:{}),lider:liderEvidence, // R2544.308 H
        ...(preGelecek?{gelecek:{LONG:preGelecek.LONG,SHORT:preGelecek.SHORT,ilkAvUstPct:preGelecek.detay?.ilkAvUstPct??null,ilkAvAltPct:preGelecek.detay?.ilkAvAltPct??null,sigmaBpsDk:preGelecek.detay?.sigmaBpsDk??null,itisBpsDk:preGelecek.detay?.itisBpsDk??null,planlar:preGelecek.detay?.planlar??[]}}:{}), // R2544.311 GELECEK doğrudan JEV kanıtında
        ...(()=>{const st={};for(const p of plans){if(p&&p.side&&!st[p.side]){const k=stopKarnesiOf(p.stopBasis);if(k)st[p.side]=k;}}return Object.keys(st).length?{stop:st}:{};})(), // R2544.289 STOP karnesi
        ...(()=>{const c1=preC1m||normCandles(frames?.['1m']);const u={LONG:hareketYorgunlugu(c1,'LONG'),SHORT:hareketYorgunlugu(c1,'SHORT')};if(u.LONG.durum==='VERI_YOK')return {};if(uzamaBySym.size>400)uzamaBySym.clear();uzamaBySym.set(sym,{at:clock(),...u});return {uzama:u};})(), // R2544.327 HAREKET YORGUNLUĞU (kanıt)
        ...(mmBefore?{mm:mmState.brief(mmBefore)}:{}),
        ...(reviewArgs.top6Pick?{top6Pick:reviewArgs.top6Pick}:{}),
        ...(preVpin?{vpinAkis:preVpin}:{}), // R2544.328 VPIN + Roll + Kyle emilim (kanıt, veto değil)
        ...(()=>{const g=brain.goxelKarne?brain.goxelKarne(policy.mode||modeNow()):null;return g?{goxelKarne:g}:{};})()}, // R2544.327 D GOXEL karnesi (kanıt, veto değil)
      verifiedResearch:coinResearch.verifiedResearch,
      githubReferences:coinResearch.githubReferences,
      localResearch:coinResearch.localResearch,
      sameModeCases, office,
      sourceProvenance: buildSourceProvenanceManifest({
        stage: 'DECISION', at: packedAt, book: liveBook, takerFlow, kartalGoz: evidenceKartalGoz,
        mm: mmBefore ? mmState.brief(mmBefore) : null, deriv, committeeSent, committeePending, committeeStatus
      }),
      evCalibration:{ winR:EV_WIN_R, minEvR:policy.evMinR, minConfidence:policy.jevConfMin, ...(shadowCalibration?{shadowCalibration}:{}) }
    };
    evidence.reviewSeven=reviewSeven(context,evidence,packedAt,frames);
    evidence.review348=r348.view(evidence,evidenceKartalGoz,sym,recovery348?.book,liveBook,packedAt,plans);
    if(recheck&&reviewArgs._approval.review348)evidence.review348.previousOnly=reviewArgs._approval.review348;
    if(evidence.reviewSeven.conflicts.length){
      if(!reviewArgs._retry)return restart('CLOSE_CONFLICT');
      uRow.skipReason='SPARTACUS_CLOSE_CONFLICT';
      block(uRow.skipReason,sym,{frames:evidence.reviewSeven.conflicts});return false;
    }
    evidence.visualChart=encodeVisualChart(frames,packedAt,(liveBook.bid+liveBook.ask)/2,plans);
    evidence.htfCandles=useHilalEntry?null:encodeHtfCandleMatrices(frames,packedAt,1);
    const sendAt=clock();
    if(ateslemeAday&&!ateslemeLib.tetikTaze(originalTrigger,sendAt,(liveBook.bid+liveBook.ask)/2)){
      uRow.skipReason='ATESLEME_EXPIRED_OR_INVALID';bump('ateslemeBayat349');return false;
    }
    if(sendAt>packedAt){
      evidence.sourceProvenance=buildSourceProvenanceManifest({
        stage:'DECISION',at:sendAt,book:liveBook,takerFlow,kartalGoz:evidenceKartalGoz,
        mm:mmBefore?mmState.brief(mmBefore):null,deriv,committeeSent,committeePending,committeeStatus
      });
      evidence.sourceProvenance.cutAt=packedAt;
    }
    if(evidence.sourceProvenance)evidence.sourceProvenance.sentAt=sendAt;
    evidence.review350=r350.buildReview350({plans,policy,liveBook,streamSnap:liveSnapForPulse,kartalGoz:evidenceKartalGoz,sourceProvenance:evidence.sourceProvenance,spreadBps:marketGate.spreadBps,now:sendAt});
    if(expired()){bump('komutanMesgulDusen');return false}
    if(!commanderQuoteCurrent(liveBook,sendAt))return restart('BOOK');
    if(top3Arena&&originalTrigger?.triggered&&!isVerifiedFreshArenaTrigger(sym,originalTrigger,sendAt)){bump('postaTetikBayat');return false}
    if(closedAt!==expectedFrameClose('15m',sendAt)||entryChange({entryContext:{reviewSeven:evidence.reviewSeven}},null,sendAt))return restart('MUM');
    if(recheck)evidence.reviewSeven.refreshAfter=reviewArgs._approval.reason;
    if ((requireTiming && ['1m','3m','5m','15m'].some(tf=>expectedFrameClose(tf,packedAt)!==expectedFrameClose(tf,sendAt)))
        || (top3Arena && arenaSignal?.triggered && !isVerifiedFreshArenaTrigger(sym,arenaSignal,sendAt))) {
      if(!reviewArgs._retry)return restart('MUM');
      uRow.skipReason='SPARTACUS_EVIDENCE_ROLLOVER';block(uRow.skipReason,sym,{});return false;
    }
    const commanderPermit = { mode,policy:sourcePolicy,top6Pick:reviewArgs.top6Pick, ...(top3Arena ? { top3Arena: true, arenaAt:arenaSignal?.triggered?arenaSignal.at:packedAt } : {}) };
    if (!hasCommanderPermission(commanderPermit) || !enabledNow(policy) || !armed()) return false;
    const flow347=evidenceKartalGoz?.windows?.['30s'];
    const waitKey347=mode+':'+sym;
    const stamp347={at:sendAt,px:(liveBook.bid+liveBook.ask)/2,retry:!!reviewArgs._retry,
      key:JSON.stringify([commanderEpoch,top3Arena,arenaSignal?.agent,arenaSignal?.trigger,arenaSignal?.side,
        ...['1m','3m','5m','15m'].map(tf=>evidence.reviewSeven.frames?.[tf]?.at),
        plans.map(q=>q.side),builtExecutionContexts?.map(q=>[q.side,q.localTest?.secondLevelTest?.state]),
        flow347?.state,Math.floor(flow347?.buyRatio*20),mmBefore?.spot?.state,
        evidenceKartalGoz?.windows?.['120s']?.state,Math.round(flow347?.moveBps),Math.round(flow347?.spreadBps),
        committeeStatus,committeeSent?.majority,committeeSent?.voters,
        mmBefore?.LONG?.phase,mmBefore?.SHORT?.phase,mmBefore?.tapeReliable,policy.marginQuote,policy.leverage])};
    if(!useHilalEntry&&freshWindow347(flow347,sendAt)&&r347.repeat(waitEvidence347.get(waitKey347),stamp347)){
      uRow.skipReason='JEV_WAIT_UNCHANGED';bump('waitEvidenceSaved347');return false;
    }
    waitEvidence347.delete(waitKey347);
    if (top3Arena) {
      top3ArenaState.jevDispatches++;
      top3ArenaState.lastTriggerBySym.set(sym, { at: packedAt, side: arenaSignal?.side || null, agent: arenaSignal?.agent || 'SCAN', trigger: arenaSignal?.trigger || 'TOP3_SCAN', ...(arenaSignal?.cemberId ? { cemberId: arenaSignal.cemberId } : {}), px: (liveBook.bid + liveBook.ask) / 2 });
    }
    // R2544.287 KRONOS: JEV ile aynı anda başlar, JEV'i ve girişi beklemez; sonucu gelince gölge satıra LİDER ajanı olarak eklenir
    const kronosIs = kronosAjan && !useHilalEntry && typeof kronosAjan.tahmin === 'function'
      ? Promise.resolve().then(() => kronosAjan.tahmin({ sym, plans: Object.fromEntries(plans.filter(p => p && p.px > 0 && p.stopPx > 0).map(p => [p.side, { px: p.px, stopPx: p.stopPx }])) })).catch(() => null)
      : null;
    const evidencePackedAt = clock();
    telemetry.lastReviewTimingMs={stages,committeeStatus,firstVoteMs,committeeElapsedMs:Math.max(0,sendAt-committeeStartAt),pre:committeeStartAt-reviewStartedAt,market:freshEvidenceStartedAt-committeeStartAt,
      refresh:freshEvidenceReadyAt-freshEvidenceStartedAt,pack:sendAt-freshEvidenceReadyAt,total:sendAt-reviewStartedAt};
    bump('kurulGonderim_'+committeeStatus);
    const spotState=mmBefore?.spot;
    bump('spotPaket_'+(spotState?.state==='ALIGNED'?'ALIGNED':spotState?.reason||'UNAVAILABLE'));
    if(uRow.tier==='VOLATIL')bump('volatilPaket');
    if(top3Arena&&Number.isFinite(originalTrigger?.at)){
      telemetry.sonTetikGonderimMs=sendAt-originalTrigger.at;
      telemetry.enUzunTetikGonderimMs=Math.max(telemetry.enUzunTetikGonderimMs||0,telemetry.sonTetikGonderimMs);
    }
    if(reviewArgs._retry)bump('yenidenGonderim_'+reviewArgs._retry);
    if(refresh)bump('tazeIncelemeJev');
    handoff();
    auditMM('ENTRY',sym,mmBefore,{packedAt,tier:uRow.tier,rank:uRow.rank,top6Pick:reviewArgs.top6Pick,committeeStatus,voters:committeeSent?.voters??0,hilalSaldiri:useHilalEntry});
    const jev = await (async () => {
      if (useHilalEntry) {
        const hRes = hilalLib.evaluateHilalEntry({
          sym, uRow, plans, snap: liveSnapForPulse, book: liveBook, frames, takerFlow, longFlow, shortFlow,
          humanChart: ev.humanChart, chartNow, visualChart: evidence.visualChart, reviewSeven: evidence.reviewSeven,
          review350: evidence.review350, executionContexts: builtExecutionContexts, kartalGoz: evidenceKartalGoz,
          volatilePulse, institutionalFootprint, predatorTrap, deriv, latestLiq, gx, sepet: sepetAjan,
          gelecek: preGelecek, vpinAkis: preVpin, uzama: evidence.agents?.uzama || null, liderEvidence, policy, now: sendAt,
          // R2544.354: askerler karar anındaki akışa bakar (eskiden 6 sn'ye kadar eski oy okunuyordu)
          akinci: hilalStore.akinciIzle({ sym, snap: typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : liveSnapForPulse, frames, kartalGoz: evidenceKartalGoz, chart: ev.humanChart, deriv,
            paket: { evidence, core: coreMarketPacket, gx, sepet: sepetAjan, gelecek: preGelecek, liderEvidence, vpinAkis: preVpin, uzama: evidence.agents?.uzama || null, institutionalFootprint, predatorTrap, volatilePulse, longFlow, shortFlow, takerFlow, humanChart: ev.humanChart, chartNow, deriv, kartalGoz: evidenceKartalGoz, executionContexts: builtExecutionContexts } }) || hilalStore.akinciOku(sym)
        });
        telemetry.hilalEvaluations = (telemetry.hilalEvaluations || 0) + 1;
        if (hRes.decision === 'APPROVE') telemetry.hilalApprovals = (telemetry.hilalApprovals || 0) + 1;
        try { hilalStore.recordDecision(hRes, { sym, rank: uRow.rank, mode }); } catch {}
        if (hRes.decision === 'APPROVE') hilalOnay353 = { side: hRes.side, at: clock(), hucum: hRes.hilalMeta?.ordu?.hucum === true };
        return hRes;
      }
      const jev = await available(jevCommander, {sym,plans,evidence,coreMarketPacket,auditTiming:{
        committeeMs, candidateToSendMs:Math.max(0,sendAt-candidateAt),
        marketFetchMs:stageTiming?.marketFetchMs,
        candidateBuildMs:stageTiming?.candidateBuildMs,
        optionalEvidenceMs:stageTiming?.optionalEvidenceMs,
        queueToJevMs:Math.max(0,reviewStartedAt-(stageTiming?.candidateReadyAt??reviewStartedAt)),
        freshEvidenceMs:Math.max(0,freshEvidenceReadyAt-freshEvidenceStartedAt),
        packMs:Math.max(0,evidencePackedAt-freshEvidenceReadyAt),
        committeePending
      }});
      return jev;
    })();
    const replyAt349=clock();submitted349=jev?.called===true;
    auditMM('ANSWER',sym,null,{observedAt:mmBefore?.at,request:jev?.requestId??null,decision:jev?.decision??null,packedAt,tier:uRow.tier,rank:uRow.rank});
    if(epoch!==commanderEpoch||mode!==modeNow()){bump('jevYanitOturumDegisti');return false}
    if (committeePending) {
      // R2544.308 H: JEV cevabına kadar gelen kurul oyu giriş kalkanlarında kullanılır; hâlâ yoksa beklenmez.
      const late = await settleWithin(committeePromise, 0);
      if (late && late !== KURUL_BEKLENIYOR) {
        committee = late; committeePending = false; telemetry.kurulGecGeldi = (telemetry.kurulGecGeldi || 0) + 1;
        if (committee) lastCommittee = { at:clock(), sym, side:'BOTH', setup:'JEV_COMMANDER_15M', ...committee };
      }
    }
    let liderSnap = null;
    if (jev?.ok && jev.forecasts) {
      // R2544.285 LİDER: her ajanın bu yön için "+1R stoptan önce" olasılığı; sonuç gerçek mumla kapanınca ağırlıklar güncellenir
      const liderAgents = {};
      for (const side of ['LONG', 'SHORT']) {
        const a = { ...(liderPrior[side] || {}) };
        if (jev.wingP1R?.[side]) Object.assign(a, jev.wingP1R[side]);
        const pj = isNum(jev.forecasts[side]) ? jev.forecasts[side] : null; if (pj !== null && !jev.hilalAutonomous) a.JEV = pj; // R2544.308: finite(null)=0 tuzağı
        liderAgents[side] = a;
      }
      alphaStore.recordForecasts({ sym, closedAt, packedAt, plans, forecasts: jev.forecasts, decision: jev.decision || 'WAIT', oppScore: opportunity.bestScore, agents: liderAgents, chosenSide: jev.decision === 'APPROVE' ? (jev.side ?? null) : null });
      if (kronosIs) { const rowAt = packedAt; kronosIs.then(r => { if (r) alphaStore.addAgentP(sym, closedAt, 'KRONOS', r, rowAt); }).catch(() => {}); }
      // R2544.309 GELECEK SİMÜLASYONU: girdi karar anında dondurulur, hesap JEV'den sonra (setImmediate) yapılır; sonuç gelmeden satıra yazılır.
      { const rowAt = packedAt, hadPreGelecek = Object.values(liderAgents).some(a => isNum(a?.GELECEK)), simIn = { sym, px: (liveBook.bid + liveBook.ask) / 2, plans: plans.map(p => ({ side: p?.side, px: p?.px, stopPx: p?.stopPx })), frames: { '1m': normCandles(frames?.['1m']), '5m': normCandles(frames?.['5m']) }, flow: takerFlow, levelMap: context?.levelMap, now: packedAt };
        const tm = setImmediate(() => { try { const g = gelecekAjani(simIn); if (!g) { if (!hadPreGelecek) telemetry.gelecekVeriYok = (telemetry.gelecekVeriYok || 0) + 1; return; }
          const pb = {}; if (isNum(g.LONG)) pb.LONG = g.LONG; if (isNum(g.SHORT)) pb.SHORT = g.SHORT;
          if (Object.keys(pb).length && (alphaStore.addAgentP(sym, closedAt, 'GELECEK', pb, rowAt) || hadPreGelecek)) telemetry.gelecekTahmin = (telemetry.gelecekTahmin || 0) + 1;
          gelecekSon = { at: rowAt, sym, LONG: g.LONG, SHORT: g.SHORT, ...g.detay };
          gelecekSonucYaz(sym + ':' + closedAt, Object.fromEntries((g.detay?.planlar || []).map(p => [p.side, { p: p.pHedef, basabas: p.basabasP, evR: p.evR }])), rowAt);
        } catch (e) { telemetry.gelecekHata = (telemetry.gelecekHata || 0) + 1; } });
        if (tm && typeof tm.unref === 'function') tm.unref(); }
      liderSnap = { LONG: lider.forecast(liderAgents.LONG), SHORT: lider.forecast(liderAgents.SHORT), jev: { LONG: finite(jev.forecasts.LONG), SHORT: finite(jev.forecasts.SHORT) }, tur: lider.status().tur };
    }
    if(jev?.reason==='JEV_CREDIT_COOLDOWN')bump('jevKrediBekleme');
    const preflightBlocked = jev?.entryTrace?.status === 'PREFLIGHT_BLOCKED';
    if (preflightBlocked) telemetry.commanderPreflightBlocks++;
    if (jev?.called === true) {
      telemetry.jevCalls++; telemetry.jevEntryCalls++;
      telemetry.kurulSon349={sym,snapshotId:evidence.snapshotId,requestId:jev.requestId??null,status:committeeStatus,
        voters:committeeSent?.voters||0,firstVoteMs,sentAt:sendAt};
      if(ateslemeAday){
        const t=originalTrigger.atesleme;
        bump('ateslemeJev');reviewArgs.called349=true;
        if(jev.ok){bump('ateslemeYanit349');reviewArgs.verdict349=jev.decision;}
        telemetry.sonAtesleme349={sym,id:t.id,side:t.side,triggerAt:t.at,sendAt,replyAt:replyAt349,
          toReviewMs:reviewStartedAt-t.at,queueMs:reviewArgs._postaAt!=null?reviewStartedAt-reviewArgs._postaAt:0,
          prepareMs:sendAt-reviewStartedAt,replyMs:replyAt349-sendAt,requestId:jev.requestId??null,decision:reviewArgs.verdict349??null};
        ateslemeIslenen.set(t.id,{durum:jev.ok&&jev.decision==='WAIT'?'JEV_BEKLE':jev.ok&&jev.decision==='APPROVE'?'JEV_ONAY':'JEV_GONDERILDI',
          neden:jev.reason??null,at:replyAt349,sym,ajan:t.ajan});
      }
      if(uRow.tier==='VOLATIL')bump('volatilJev');
      bump('spotJev_'+(spotState?.state==='ALIGNED'?'ALIGNED':spotState?.reason||'UNAVAILABLE'));
      if (arenaSignal?.agent === 'ROI_AVCI') roiHuni.jevGiden = (roiHuni.jevGiden || 0) + 1;
    }
    if (jev?.called !== false) reviewedCandles.set(sym, closedAt);
    // R2544.316 iki fazlı mühür: ROI AVCI sinyali JEV'e gerçekten ulaşıp geçerli hüküm (WAIT veya APPROVE) aldığında mühürlenir;
    // JEV öncesi veri/bütçe/preflight düşüşlerinde mühürlenmez (45 sn içinde yeniden denenir).
    if (jev?.ok && arenaSignal?.agent === 'ROI_AVCI') {
      roiAvciLib.tetikMuhurle(roiAvciState.get(sym), 'JEV_' + (jev.decision || 'KARAR'), clock());
    }
    lastJevVerdict = { at:clock(), sym, decision:jev?.ok?jev.decision:'UNAVAILABLE',
      side:jev?.side??null, reason:jev?.reason??null, preSerializeBytes:jev?.preSerializeBytes??null, requestBytes:jev?.requestBytes??null,
      snapshotId:evidence.snapshotId, traceId:jev?.entryTrace?.requestId??null, preflightBlocked,
      offeredSides:plans.map(p=>p.side), unavailableSides,
      sources:{spot:spotState?.state==='ALIGNED'?'ALIGNED':spotState?.reason||'UNAVAILABLE',spotAgeMs:spotState?.ageMs??null,spotSkewMs:spotState?.skewMs??null,spotFeed:spotState?.feed??spotState?.source??null,firstVoteAtSendMs:telemetry.lastReviewTimingMs?.firstVoteMs??null,
        fullChart:!!coreMarketPacket,research:evidence.verifiedResearch.length,github:evidence.githubReferences.length,
        goxel:!!gx,committee:!!committeeSent,committeeStatus,derivatives:deriv?.available===true,takerFlow:takerFlow.available,
        takerFlowSource:takerFlow.source} };
    if (jev?.entryTrace?.requestId) {
      recordJevDigest('ENTRY', {
        requestId: jev.entryTrace.requestId, at: clock(), sym,
        preSerializeBytes: jev?.preSerializeBytes ?? null, wireBytes: jev?.requestBytes ?? null,
        offeredSides: plans.map(p => p.side), decision: jev?.ok ? jev.decision : 'UNAVAILABLE', side: jev?.side ?? null,
        p1R: jev?.p1R ?? null, confidence: jev?.confidence ?? null,
        sourceProvenance: cloneSafe(evidence.sourceProvenance ?? null),
        review348:evidence.review348,
        lessonRefs347:Object.fromEntries(['LONG','SHORT'].map(side=>[side,(sameModeCases[side]?.exitLearning?.alternatives?.examples||[]).map(v=>v.originRequestId).filter(Boolean)])),
        immediateBarrier: Object.fromEntries(plans.map(p => [p.side, evidence.reviewSeven?.[p.side]?.immediateBarrier ?? null])),
        secondLevelState: Object.fromEntries((builtExecutionContexts || []).map(x => [x.side, x.localTest?.secondLevelTest?.state ?? null]))
      });
    }
    if (jev?.ok) telemetry.jevOk++;
    if (jev?.ok && jev.decision === 'WAIT') {
      if(freshWindow347(flow347,sendAt)&&epoch===commanderEpoch){
        waitEvidence347.set(waitKey347,stamp347);
        if(waitEvidence347.size>128)waitEvidence347.delete(waitEvidence347.keys().next().value);
      }
      uRow.skipReason = 'JEV_BEKLE';
      pushDecision({at:clock(),sym,action:'WAIT',reason:jev.reason??null});
      return true;
    }
    const cand = jev?.ok && jev.decision === 'APPROVE' ? plans.find(p => p.side === jev.side) : null;
    if (!cand) {
      uRow.skipReason = 'JEV_YOK';
      block('SPARTACUS_JEV_UNAVAILABLE',sym,{jevErr:jev?.reason||'COMMANDER_NO_VALID_PLAN'});
      return true;
    }
    const radarReview = top3Arena;
    if (isSizmaRow(uRow)) { cand.sizma = { ...uRow.sizma }; bump('sizmaOnay'); } // R2544.362
    if (orduSinyal && cand.side === orduSinyal.side) arenaSignal = orduSinyal; // R2544.361
    if (top3Arena && arenaSignal?.side && cand.side !== arenaSignal.side) {
      top3Arena = false;
      arenaSignal = null;
      commanderPermit.top3Arena = false;
      const normalSlot = canUsePositionSlot(false);
      if (!normalSlot.ok) {
        uRow.skipReason = normalSlot.reason;
        alphaStore.setGate(sym, cand.side, closedAt, normalSlot.reason, packedAt); // R2544.308 D
        block(normalSlot.reason,sym,{stage:'OPPOSITE_PLAN'});
        return true;
      }
    }
    const trNow = chartNow?.trends || {};
    const upTfs = ['5m', '15m', '1h', '4h'].filter(tf => trNow[tf] === 'UP').length;
    const downTfs = ['5m', '15m', '1h', '4h'].filter(tf => trNow[tf] === 'DOWN').length;
    const w30Now = takerFlow?.available ? takerFlow?.windows?.['30s'] : null;
    const w120Now = takerFlow?.available ? takerFlow?.windows?.['120s'] : null;
    const flow30Trades = finite(w30Now?.trades) ?? 0;
    const flow30Quote = (finite(w30Now?.buyQuote) ?? 0) + (finite(w30Now?.sellQuote) ?? 0);
    const flow30BuyPct = numOrNull(w30Now?.buyPct); // R2544.356: okunamayan akış %0 alış değildir; LONG boşuna engelleniyordu (Kural H.3)
    const flow120Trades = finite(w120Now?.trades) ?? 0;
    const flow120BuyPct = numOrNull(w120Now?.buyPct);
    const meaningful30 = flow30Trades >= 25 && flow30Quote >= 2500 && flow30BuyPct !== null;
    const confVal = finite(jev.confidence) ?? 0;
    const oppTrain = cand.side === 'LONG' ? 'SHORT' : 'LONG';
    const sameSideReversal = institutionalFootprint.reversalConfirmed === true && institutionalFootprint.favorableSide === cand.side;
    const oppSideReversal = institutionalFootprint.reversalConfirmed === true && institutionalFootprint.favorableSide === oppTrain;
    const freshShortFlow = meaningful30 && flow30BuyPct <= 42 && (flow120BuyPct === null || flow120BuyPct <= 45) && !(trNow['1h'] === 'UP' && trNow['4h'] === 'UP');
    const againstWhaleTrain = institutionalFootprint.activeTrainSide === oppTrain && !sameSideReversal;
    const intoMmTrap = institutionalFootprint.trapAgainstSide === cand.side;
    const againstConfirmedReversal = oppSideReversal && confVal < 0.72 && !(meaningful30 && (cand.side === 'LONG' ? flow30BuyPct >= 62 : flow30BuyPct <= 38));
    const oi5mNow = finite(deriv?.oi?.delta5mPct);
    const fundNow = finite(deriv?.funding?.ratePct);
    const askAbsorbNow = hasSideAbsorption(shortFlow?.absorption, 'ASK') || hasSideAbsorption(longFlow?.absorption, 'ASK') || volatilePulse.askAbsorb;
    const bidAbsorbNow = hasSideAbsorption(longFlow?.absorption, 'BID') || hasSideAbsorption(shortFlow?.absorption, 'BID') || volatilePulse.bidAbsorb;
    const kinematicBearFlip = askAbsorbNow
      || (volatilePulse.ofiPressure !== null && volatilePulse.ofiPressure <= -0.16)
      || (meaningful30 && flow30BuyPct <= 41.5 && volatilePulse.flowAccel <= -0.04)
      || volatilePulse.regime === 'EXHAUSTION_REVERSAL_SHORT'
      || volatilePulse.regime === 'IGNITION_VACUUM_SHORT';
    const kinematicBullFlip = bidAbsorbNow
      || (volatilePulse.ofiPressure !== null && volatilePulse.ofiPressure >= 0.16)
      || (meaningful30 && flow30BuyPct >= 58.5 && volatilePulse.flowAccel >= 0.04)
      || volatilePulse.regime === 'EXHAUSTION_REVERSAL_LONG'
      || volatilePulse.regime === 'IGNITION_VACUUM_LONG';
    const kinematicSideConfirmed = cand.side === 'SHORT' ? kinematicBearFlip : kinematicBullFlip;
    const shortIntoRocket = cand.side === 'SHORT'
      && !sameSideReversal
      && !(arenaSignal?.kinematicBacked === true && kinematicBearFlip)
      && institutionalFootprint.activeTrainSide !== 'SHORT'
      && !(arenaDist?.postBlowoffDistribution && (downTfs >= 1 || freshShortFlow))
      && (
        upTfs >= 3
        || (trNow['5m'] === 'UP' && trNow['15m'] === 'UP')
        || (trNow['15m'] === 'UP' && trNow['1h'] === 'UP')
        || (trNow['1h'] === 'UP' && trNow['4h'] === 'UP' && downTfs === 0)
        || (top3Arena && downTfs === 0 && !freshShortFlow && ((oi5mNow !== null && oi5mNow >= 0.25) || (fundNow !== null && fundNow <= -0.015 && (trNow['1h'] === 'UP' || trNow['4h'] === 'UP'))))
        || (meaningful30 && flow30BuyPct >= 53)
      );
    const longIntoWaterfall = cand.side === 'LONG' && !sameSideReversal && !(arenaSignal?.kinematicBacked === true && kinematicBullFlip) && (
      downTfs >= 3 || (trNow['5m'] === 'DOWN' && trNow['15m'] === 'DOWN') || (trNow['15m'] === 'DOWN' && trNow['1h'] === 'DOWN') || (meaningful30 && flow30BuyPct <= 45 && (trNow['5m'] === 'DOWN' || trNow['15m'] === 'DOWN'))
    );
    const aboveBps = finite(chartNow?.above?.bps);
    const belowBps = finite(chartNow?.below?.bps);
    const aboveKind = String(chartNow?.above?.kind || '');
    const belowKind = String(chartNow?.below?.kind || '');
    const commInfo = committeeSupportForSide(committee, cand.side);
    const commApprove = commInfo.forSide;
    const commVoters = commInfo.voters;
    const markGateBlock = why => {
      if (lastJevVerdict && lastJevVerdict.sym === sym) Object.assign(lastJevVerdict, { gateBlocked: true, gateReason: why });
      alphaStore.setGate(sym, cand.side, closedAt, why, packedAt); // R2544.308 D: kalkan karnesi
    };
    const settlementRegime = evaluateSettlementAndRolloverRegime({
      now: packedAt, side: cand.side, deriv, slPct: cand.stopPct,
      reversalBacked: Boolean((sameSideReversal || (predatorTrap?.triggered && predatorTrap.side === cand.side)) && confVal >= 0.62)
    });
    // R2544.361: fonlama sezgisi (sıkışma / ödeme sonrası boşaltma) ordunun sözüyle aşılabilir; gün kapanışı ve ödemeye 15 dk kala ödeyen taraf aşılamaz.
    const fonlamaSezgi = ['ASIRI_FONLAMA_SIKISMA_TUZAGI', 'FONLAMA_SONRASI_BOSALTMA_TUZAGI'].includes(settlementRegime.reason) && !(settlementRegime.paysFunding && settlementRegime.msToFunding !== null && settlementRegime.msToFunding <= 900_000);
    if (settlementRegime.blockEntry && !(fonlamaSezgi && orduAsar(cand, 'FONLAMA', settlementRegime.reason))) {
      telemetry.fundingSettlementBlocks = (telemetry.fundingSettlementBlocks || 0) + 1;
      uRow.skipReason = settlementRegime.reason;
      markGateBlock(uRow.skipReason);
      block('SPARTACUS_SETTLEMENT_OR_FUNDING_SHIELD', sym, { side: cand.side, ...settlementRegime });
      return true;
    }
    const realBlowoffCeilingLevel = !/^(?:[0-9a-z]+:(?:LIQ_SHORTS|OTE_LONG|OB_BULL|FVG_BULL)\+?)+$/i.test(aboveKind);
    const pullbackResumptionBacked = top3Arena && arenaSignal?.agent === 'TOP3_PULLBACK_CONTINUATION'
      && commApprove > 0 && meaningful30 && flow30BuyPct >= 58 && trNow['15m'] === 'UP' && trNow['1h'] === 'UP';
    const longIntoBlowoffCeiling = cand.side === 'LONG' && !sameSideReversal && !pullbackResumptionBacked && realBlowoffCeilingLevel
      && (finite(uRow?.chg24) ?? 0) >= 65
      && aboveBps !== null && aboveBps > 0 && (aboveBps / 10000) < cand.stopPct * 1.10
      && ((flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct < 53.5) || (commVoters >= 3 && commApprove === 0 && (flow30BuyPct ?? 50) < 66));
    const range15PosNow = finite(ev?.humanChart?.paCore?.range15PosPct);
    const range5PosNow = finite(ev?.humanChart?.paCore?.range5PosPct);
    const m15DirNow = String(ev?.humanChart?.wicksAndTraps?.m15Candle?.dir || '').toUpperCase();
    const m5DirNow = String(ev?.humanChart?.wicksAndTraps?.m5Candle?.dir || '').toUpperCase();
    const forming15Chg = finite(chartNow?.forming15m?.changePct);
    const brk15Now = String(chartNow?.closed15m?.break || '').toUpperCase();
    const vpRegNow = String(volatilePulse?.regime || '');
    const ofiNow = finite(volatilePulse?.ofiPressure);
    const icebergAligned = (cand.side === 'LONG' && institutionalFootprint.regime === 'MM_ICEBERG_ABSORPTION_LONG')
      || (cand.side === 'SHORT' && institutionalFootprint.regime === 'MM_ICEBERG_ABSORPTION_SHORT');
    const isPulseVacuumTrig = top3Arena && (arenaSignal?.trigger === 'PULSE_VACUUM_LONG' || arenaSignal?.trigger === 'PULSE_VACUUM_SHORT');
    const pulseVacuumDecayed = isPulseVacuumTrig && takerFlow?.available === true && (
      flow30Trades < 18
      || (cand.side === 'LONG'
        ? ((flow30BuyPct !== null && flow30BuyPct < 66)
          || (flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct < 50
            && !((flow30BuyPct ?? 0) >= 74 && ((range5PosNow !== null && range5PosNow < 50) || bidAbsorbNow))
            && !((flow30BuyPct ?? 0) >= 78 && vpRegNow === 'IGNITION_VACUUM_LONG' && m15DirNow !== 'BEAR' && trNow['5m'] === 'UP' && trNow['15m'] === 'UP'))
          || (ofiNow !== null && ofiNow < 0.05 && !((flow30BuyPct ?? 0) >= 85 && trNow['1h'] === 'UP')))
        : ((flow30BuyPct !== null && flow30BuyPct > 34)
          || (flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct > 50
            && !((flow30BuyPct ?? 100) <= 26 && ((range5PosNow !== null && range5PosNow > 50) || askAbsorbNow))
            && !((flow30BuyPct ?? 100) <= 30 && vpRegNow === 'IGNITION_VACUUM_SHORT' && m15DirNow !== 'BULL'))
          || (ofiNow !== null && ofiNow > -0.05 && !((flow30BuyPct ?? 100) <= 15 && trNow['1h'] === 'DOWN'))))
    );
    const pulseVacuumBlowoffChase = isPulseVacuumTrig && takerFlow?.available === true && (
      (cand.side === 'LONG' && vpRegNow !== 'IGNITION_VACUUM_LONG' && (
        (forming15Chg !== null && forming15Chg >= 1.50 && (range5PosNow === null || range5PosNow >= 75))
        || (range15PosNow !== null && range15PosNow >= 75 && (range5PosNow === null || range5PosNow >= 70)
          && (m15DirNow === 'BEAR' || (oi5mNow !== null && oi5mNow <= -0.35 && (forming15Chg === null || forming15Chg >= 0)) || (aboveBps !== null && aboveBps >= 0 && aboveBps < 10)))
      ))
      || (cand.side === 'SHORT' && vpRegNow !== 'IGNITION_VACUUM_SHORT' && (
        (range5PosNow !== null && range5PosNow <= 15)
        || (forming15Chg !== null && forming15Chg <= -1.50 && (range5PosNow === null || range5PosNow <= 25))
        || (range15PosNow !== null && range15PosNow <= 25 && (range5PosNow === null || range5PosNow <= 30)
          && (m15DirNow === 'BULL' || (belowBps !== null && belowBps <= 0 && Math.abs(belowBps) < 10)))
      ))
    );
    const dualWindowFlowAgainst = meaningful30 && confVal >= 0.30 && flow120Trades >= 80 && flow120BuyPct !== null && !icebergAligned && !sameSideReversal && (
      (cand.side === 'LONG' && flow30BuyPct < 48.5 && flow120BuyPct < 49.5 && !bidAbsorbNow)
      || (cand.side === 'SHORT' && flow30BuyPct > 51.5 && flow120BuyPct > 50.5 && !askAbsorbNow)
    );
    const fakeHighRangePullback = top3Arena && arenaSignal?.trigger === 'PULLBACK_LONG' && cand.side === 'LONG'
      && !pullbackResumptionBacked
      && range15PosNow !== null && range15PosNow >= 78 && range5PosNow !== null && range5PosNow >= 72 && brk15Now !== 'UP'
      && ((volatilePulse?.hasMultiSensorStream === true && ofiNow !== null && ofiNow < 0) || (aboveBps !== null && aboveBps >= 0 && aboveBps < 10) || (meaningful30 && flow30BuyPct < 60));
    const upperRangeBear15mChop = !icebergAligned && cand.side === 'LONG'
      && range15PosNow !== null && range15PosNow >= 74 && m15DirNow === 'BEAR' && brk15Now !== 'UP'
      && ((trNow['5m'] === 'MIXED' && trNow['15m'] === 'MIXED' && (commApprove === 0 || (ofiNow !== null && ofiNow < 0)))
        || (flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct < 50 && oi5mNow !== null && oi5mNow < 0));
    // R2544.284: menzil ucu çatışmasının BTC'ye bağlı iki kolu çıktı (BTC aleyhte şartı olmadan hiç tetiklenmiyordu)
    const exhaustedRangeExtremeConflict = upperRangeBear15mChop;
    const opposingLiveTakerSurge = meaningful30 && confVal >= 0.30 && confVal < 0.72 && (
      (cand.side === 'LONG' && flow30BuyPct <= 42 && !bidAbsorbNow)
      || (cand.side === 'SHORT' && flow30BuyPct >= 58 && !askAbsorbNow)
    );
    const prevSymOutNow = lastCloseOutcome.get(sym);
    const postClimaxRechase = Boolean(prevSymOutNow && (!prevSymOutNow.mode || prevSymOutNow.mode === mode)
      && prevSymOutNow.side === cand.side && (finite(prevSymOutNow.mfeR) ?? 0) >= 2.0
      && packedAt >= prevSymOutNow.at && packedAt - prevSymOutNow.at < 1800e3
      && ((cand.side === 'LONG' && range15PosNow !== null && range15PosNow >= 78)
        || (cand.side === 'SHORT' && range15PosNow !== null && range15PosNow <= 22)));
    const lastWinNow = lastProfitCloseByMode.get(mode);
    const postWinProfitLockBlock = !useHilalEntry && Boolean(lastWinNow && packedAt >= lastWinNow.at && packedAt - lastWinNow.at < 720e3 && !icebergAligned
      && ((commVoters > 0 && commApprove === 0) || (commVoters === 0 && confVal < 0.62))
      && ((meaningful30 && (cand.side === 'LONG' ? flow30BuyPct < 56 : flow30BuyPct > 44))
        || (flow120Trades >= 80 && flow120BuyPct !== null && (cand.side === 'LONG' ? flow120BuyPct < 50 : flow120BuyPct > 50))
        || (cand.side === 'LONG' && range15PosNow !== null && range15PosNow >= 75 && brk15Now !== 'UP')
        || (cand.side === 'SHORT' && range15PosNow !== null && range15PosNow <= 25 && brk15Now !== 'DOWN')));
    if ((againstWhaleTrain || intoMmTrap || againstConfirmedReversal || shortIntoRocket || longIntoWaterfall || longIntoBlowoffCeiling || exhaustedRangeExtremeConflict || opposingLiveTakerSurge || pulseVacuumDecayed || pulseVacuumBlowoffChase || dualWindowFlowAgainst || fakeHighRangePullback || postClimaxRechase || postWinProfitLockBlock) && !roiKalkanAtla(cand, 'KURUMSAL_AKIS', { againstWhaleTrain, intoMmTrap, againstConfirmedReversal, shortIntoRocket, longIntoWaterfall, opposingLiveTakerSurge })) {
      telemetry.institutionalBlocks++;
      uRow.skipReason = intoMmTrap ? 'MM_DAGITIM_TUZAGI'
        : (againstConfirmedReversal ? 'KURUMSAL_TERS_DONUS'
          : ((longIntoBlowoffCeiling || exhaustedRangeExtremeConflict) ? 'ZIRVE_YORULMA_TUZAGI'
            : (opposingLiveTakerSurge ? 'ANLIK_AKIS_TERS_BOSALTMA'
              : (pulseVacuumDecayed ? 'VAKUM_SONDU_GEC_GIRIS'
                : (pulseVacuumBlowoffChase ? 'TEPE_DIP_KOVALAMA_ENGELI'
                  : (dualWindowFlowAgainst ? 'CIFT_PENCERE_TERS_AKIS'
                    : (fakeHighRangePullback ? 'SAHTE_GERI_CEKILME_TEPE'
                      : (postClimaxRechase ? 'ZIRVE_SONRASI_TEKRAR_KOVALAMA'
                        : (postWinProfitLockBlock ? 'KAR_KORUMA_KALITE_BARAJI' : 'BALINA_AKISINA_KARSI')))))))));
      markGateBlock(uRow.skipReason);
      block('SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT', sym, {
        side: cand.side, regime: institutionalFootprint.regime, buyPct30: flow30BuyPct ?? institutionalFootprint.buyPct30,
        buyPct120: institutionalFootprint.buyPct120, oiDelta5mPct: institutionalFootprint.oiDelta5mPct, upTfs, downTfs,
        aboveBps, commApprove, commVoters, longIntoBlowoffCeiling, exhaustedRangeExtremeConflict, range15PosNow, range5PosNow, m15DirNow,
        againstConfirmedReversal, opposingLiveTakerSurge, pulseVacuumDecayed, pulseVacuumBlowoffChase, dualWindowFlowAgainst,
        fakeHighRangePullback, postClimaxRechase, postWinProfitLockBlock
      });
      return true;
    }
    const sideMicro = cand.side === 'LONG' ? longFlow : shortFlow;
    const hasContinuationMicro = String(sideMicro?.state || '').startsWith('CONTINUATION_SUPPORT');
    const strongContinuationMicro = sideMicro?.state === 'CONTINUATION_SUPPORT_STRONG';
    const alignedTfsEarly = cand.side === 'LONG' ? upTfs : downTfs;
    const oppTfsEarly = cand.side === 'LONG' ? downTfs : upTfs;
    const htfBearWall = /\b(?:15m|30m|45m|1h|4h|1d):(?:OB_BEAR|FVG_BEAR|BREAKER_RES)/i.test(aboveKind)
      || (/\b(?:4h|1d):FIB(?:50|618)\b/i.test(aboveKind) && /\b(?:5m|15m|30m|1h):RANGE_H\b/i.test(aboveKind));
    const htfBullWall = /\b(?:15m|30m|45m|1h|4h|1d):(?:OB_BULL|FVG_BULL|BREAKER_SUP)/i.test(belowKind)
      || (/\b(?:4h|1d):FIB(?:50|618)\b/i.test(belowKind) && /\b(?:5m|15m|30m|1h):RANGE_L\b/i.test(belowKind));
    const m5BearWall = /\b5m:(?:OB_BEAR|FVG_BEAR|BREAKER_RES)/i.test(aboveKind);
    const m5BullWall = /\b5m:(?:OB_BULL|FVG_BULL|BREAKER_SUP)/i.test(belowKind);
    const bypassHtfWall = strongContinuationMicro && alignedTfsEarly >= 3;
    const noseToOppositeWall = confVal < 0.75 && (
      (!bypassHtfWall && cand.side === 'LONG' && chartNow?.closed15m?.break !== 'UP' && aboveBps !== null && aboveBps >= 0
        && (aboveBps / 10000) < cand.stopPct * 0.35 && htfBearWall)
      || (!bypassHtfWall && cand.side === 'SHORT' && chartNow?.closed15m?.break !== 'DOWN' && belowBps !== null && belowBps <= 0
        && (Math.abs(belowBps) / 10000) < cand.stopPct * 0.35 && htfBullWall)
      || (!sameSideReversal && !strongContinuationMicro && cand.side === 'LONG' && chartNow?.closed15m?.break !== 'UP'
        && aboveBps !== null && aboveBps >= 0 && aboveBps <= 22 && (aboveBps / 10000) < cand.stopPct * 0.25 && m5BearWall)
      || (!sameSideReversal && !strongContinuationMicro && cand.side === 'SHORT' && chartNow?.closed15m?.break !== 'DOWN'
        && belowBps !== null && belowBps <= 0 && Math.abs(belowBps) <= 22 && (Math.abs(belowBps) / 10000) < cand.stopPct * 0.25 && m5BullWall)
    );
    const sideGx = cand.side === 'LONG' ? (goxelLong ?? gx?.L) : (goxelShort ?? gx?.S);
    const gxAgainst = finite(sideGx?.against) ?? 0;
    const gxBig = finite(sideGx?.big);
    const gxProClear = sideGx?.checked === true && sideGx.ok !== false && (gxBig === null || gxBig <= 1);
    const waterfallAgainstCand = (cand.side === 'LONG' && forming15Chg !== null && forming15Chg <= -2.5 && flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct < 45)
      || (cand.side === 'SHORT' && forming15Chg !== null && forming15Chg >= 2.5 && flow120Trades >= 80 && flow120BuyPct !== null && flow120BuyPct > 55);
    const predatorAligned = predatorTrap?.triggered === true && predatorTrap.side === cand.side
      && !(waterfallAgainstCand && predatorTrap.kind === 'FORCED_LIQ_EXHAUSTION');
    const chartForms = Array.isArray(ev?.humanChart?.formations) ? ev.humanChart.formations : [];
    const hasConfForm = (sideWanted, re) => chartForms.some(f => (f?.tf === '5m' || f?.tf === '15m') && f?.side === sideWanted && f?.status === 'CONFIRMED' && re.test(String(f?.name || '')));
    const confirmedOppositeSweep = confVal < 0.72 && !sameSideReversal && !predatorAligned && !strongContinuationMicro && (
      (cand.side === 'SHORT' && downTfs === 0 && !(meaningful30 && flow30BuyPct <= 36) && hasConfForm('LONG', /SELL_SIDE_SWEEP_RECLAIM/i) && hasConfForm('LONG', /HAMMER|ENGULFING|MORNING_STAR|HARAMI/i))
      || (cand.side === 'LONG' && upTfs === 0 && !(meaningful30 && flow30BuyPct >= 64) && hasConfForm('SHORT', /BUY_SIDE_SWEEP_REJECT/i) && hasConfForm('SHORT', /SHOOTING_STAR|ENGULFING|EVENING_STAR|HARAMI/i))
    );
    const distShortConfirmedEarly = cand.side === 'SHORT' && ((arenaDist?.postBlowoffDistribution === true && (downTfs >= 1 || freshShortFlow)) || (trNow['5m'] === 'DOWN' && trNow['15m'] === 'DOWN'));
    const liveFlowAligned = meaningful30 && (cand.side === 'LONG' ? flow30BuyPct >= 55 : flow30BuyPct <= 45);
    const trendBackedEntry = alignedTfsEarly >= 2 && oppTfsEarly <= 1 && !takerFlow?.conflictingWindows;
    const candExecCtx = builtExecutionContexts.find(x => x?.side === cand.side) || null;
    const oppPlanOffered = plans.some(p => p?.side === oppTrain);
    const oppGx = cand.side === 'LONG' ? (goxelShort ?? gx?.S) : (goxelLong ?? gx?.L);
    const oppGxAgainst = numOrNull(oppGx?.against);
    const mlOfi5Now = numOrNull(evidenceKartalGoz?.multiLevelBook?.ofi5s);
    const mlD20Now = numOrNull(evidenceKartalGoz?.multiLevelBook?.depth20Imbalance) ?? numOrNull(sideMicro?.depth20Imbalance);
    const l2BookOpposesCand = cand.side === 'LONG'
      ? ((mlD20Now !== null && mlD20Now <= -0.02) || (mlOfi5Now !== null && mlOfi5Now <= -0.04))
      : ((mlD20Now !== null && mlD20Now >= 0.02) || (mlOfi5Now !== null && mlOfi5Now >= 0.04));
    const structure1mNow = evidenceKartalGoz?.structure?.['1m']?.valid === true ? evidenceKartalGoz.structure['1m'].state : null;
    const dominant120sFlowOpposesCand = takerFlow?.conflictingWindows === true
      && flow120Trades >= 80
      && flow120BuyPct !== null
      && (cand.side === 'LONG'
        ? (flow120BuyPct <= 38 && structure1mNow === 'BREAK_DOWN')
        : (flow120BuyPct >= 62 && structure1mNow === 'BREAK_UP'));
    const top3LeaderTrendBacked = top3Arena === true
      && alignedTfsEarly >= 2 && oppTfsEarly === 0
      && !l2BookOpposesCand && !dominant120sFlowOpposesCand
      && (hasContinuationMicro || (meaningful30 && (cand.side === 'LONG' ? flow30BuyPct >= 53 : flow30BuyPct <= 47)))
      && (commVoters === 0 || commApprove > 0)
      && !(cand.side === 'LONG' && arenaDist?.postBlowoffDistribution)
      && (((finite(jev.p1R) ?? 0) >= 0.54 && confVal >= 0.16) || ((finite(jev.p1R) ?? 0) >= 0.52 && confVal >= 0.30));
    const htfReversalPatternAgainstCand = chartForms.some(f =>
      (f?.tf === '15m' || f?.tf === '1h')
      && f?.side === oppTrain
      && f?.status === 'CONFIRMED'
      && (cand.side === 'LONG'
        ? /SHOOTING_STAR|EVENING_STAR|BUY_SIDE_SWEEP_REJECT|BEARISH_ENGULFING|BEARISH_HARAMI|DARK_CLOUD|BREAKDOWN_CLOSE|RESISTANCE_REJECT/i.test(String(f?.name || ''))
        : /HAMMER|MORNING_STAR|SELL_SIDE_SWEEP_RECLAIM|BULLISH_ENGULFING|BULLISH_HARAMI|PIERCING|BREAKOUT_CLOSE|SUPPORT_RECLAIM/i.test(String(f?.name || '')))
    );
    const candLocalRoomR = numOrNull(candExecCtx?.localTest?.roomR);
    const rsi15EntryNow = numOrNull(coreMarketPacket?.coreFrames?.['15m']?.rsi14 ?? ev?.humanChart?.rsi15);
    const severeGoxel4Conflict = gxAgainst >= 4 && confVal < 0.72 && (
      candExecCtx?.flowContradiction?.active === true
      || (cand.side === 'LONG' ? (ofiNow !== null && ofiNow < 0) : (ofiNow !== null && ofiNow > 0))
      || (oppPlanOffered && oppGxAgainst === 0)
    );
    const confirmedHtfReversalBookConflict = gxAgainst >= 2 && confVal < 0.70
      && htfReversalPatternAgainstCand
      && (l2BookOpposesCand || dominant120sFlowOpposesCand)
      && (
        (candLocalRoomR !== null && candLocalRoomR < 0.04)
        || (oppPlanOffered && oppGxAgainst === 0)
        || candExecCtx?.mmTrapRisk?.adverse3m === true
        || (rsi15EntryNow !== null && (cand.side === 'LONG' ? rsi15EntryNow >= 66 : rsi15EntryNow <= 35))
      );
    const goxelConflict = !useHilalEntry && (severeGoxel4Conflict || confirmedHtfReversalBookConflict || (confVal < 0.72 && !sameSideReversal && !predatorAligned && (
      gxAgainst >= 4
      || (gxAgainst === 3 && !top3LeaderTrendBacked && !((trendBackedEntry || gxProClear || distShortConfirmedEarly) && (top3Arena || hasContinuationMicro || liveFlowAligned) && (confVal >= 0.46 || (confVal >= 0.33 && (finite(jev.p1R) ?? 0) >= 0.56))))
      || (gxAgainst === 2 && !top3LeaderTrendBacked && (
        (!hasContinuationMicro && confVal < (alignedTfsEarly >= 2 ? (gxProClear ? 0.42 : 0.48) : 0.65))
        || (takerFlow?.conflictingWindows === true && !strongContinuationMicro && !trendBackedEntry)
      ))
    )));
    const committeeOpposed = !useHilalEntry && commVoters >= 2 && commInfo.majority === oppTrain && commApprove === 0
      && !strongContinuationMicro && (finite(jev.confidence) ?? 0) < 0.65;
    const hasOpposing15mFormation = Array.isArray(ev?.humanChart?.formations)
      && ev.humanChart.formations.some(f => f?.tf === '15m' && f?.side === oppTrain);
    const unsweptSameSideLiqMagnet = (cand.side === 'LONG' && belowBps !== null && belowBps < 0 && (Math.abs(belowBps) / 10000) < cand.stopPct * 0.85 && /LIQ_LONGS/i.test(belowKind))
      || (cand.side === 'SHORT' && aboveBps !== null && aboveBps > 0 && (aboveBps / 10000) < cand.stopPct * 0.85 && /LIQ_SHORTS/i.test(aboveKind));
    const unsweptLiqBait = confVal < 0.75 && !predatorAligned && (
      (cand.side === 'LONG' && belowBps !== null && belowBps < 0 && Math.abs(belowBps) <= 35 && (Math.abs(belowBps) / 10000) < cand.stopPct * 0.55 && /\b(?:15m|30m|1h|4h):LIQ_LONGS\b/i.test(belowKind))
      || (cand.side === 'SHORT' && aboveBps !== null && aboveBps > 0 && aboveBps <= 35 && (aboveBps / 10000) < cand.stopPct * 0.55 && /\b(?:15m|30m|1h|4h):LIQ_SHORTS\b/i.test(aboveKind))
    );
    const hasRichStreamContext = takerFlow?.available === true || deriv?.available === true || committee != null;
    const unbackedMixedMicroChop = !useHilalEntry && Boolean(sideMicro?.state)
      && hasRichStreamContext
      && institutionalFootprint.activeTrainSide !== cand.side
      && !(commApprove > 0 && commVoters > 0 && commInfo.majority === cand.side && liveFlowAligned)
      && confVal < 0.68;
    const structurelessNeutralChop = !sameSideReversal && !predatorAligned
      && institutionalFootprint.activeTrainSide !== cand.side
      && !(arenaSignal?.freshRaidReclaim === true)
      && trNow['5m'] === 'MIXED' && trNow['15m'] === 'MIXED' && !chartNow?.closed15m?.break
      && !hasContinuationMicro
      && (hasOpposing15mFormation || (!top3Arena && unsweptSameSideLiqMagnet) || unbackedMixedMicroChop);
    const htfAgainstCand = cand.side === 'SHORT'
      ? ((trNow['1h'] === 'UP' || trNow['4h'] === 'UP') && !(arenaDist?.postBlowoffDistribution && arenaDist?.bearStructure))
      : (trNow['1h'] === 'DOWN' || trNow['4h'] === 'DOWN');
    const rawJevP1R = finite(jev.p1R) ?? 0;
    const tripleUpRocket = trNow['5m'] === 'UP' && trNow['15m'] === 'UP' && trNow['1h'] === 'UP';
    const tripleDownWaterfall = trNow['5m'] === 'DOWN' && trNow['15m'] === 'DOWN' && trNow['1h'] === 'DOWN';
    const counterVacuumTrap = (
      (cand.side === 'SHORT' && tripleUpRocket && !(arenaDist?.postBlowoffDistribution && arenaDist?.bearStructure)
        && !kinematicBearFlip
        && (meaningful30 || deriv?.available === true)
        && ((flow30BuyPct !== null && flow30BuyPct > 42.5 && volatilePulse.flowAccel >= -0.03) || (!top3Arena && cand.stopBasis === '5M_SWING_3BAR' && !hasContinuationMicro && (commApprove ?? 0) === 0)))
      || (cand.side === 'LONG' && tripleDownWaterfall
        && !kinematicBullFlip
        && (meaningful30 || deriv?.available === true)
        && ((flow30BuyPct !== null && flow30BuyPct < 57.5 && volatilePulse.flowAccel <= 0.03) || (!top3Arena && cand.stopBasis === '5M_SWING_3BAR' && !hasContinuationMicro && (commApprove ?? 0) === 0)))
    );
    const kinematicSweepExempt = Boolean(arenaSignal?.kinematicBacked === true && kinematicSideConfirmed && rawJevP1R >= 0.53 && confVal >= 0.38);
    const unabsorbedCounterHtfSweep = top3Arena && arenaSignal?.agent === 'TOP3_LIQ_SWEEP_REVERSAL' && htfAgainstCand && (
      (cand.side === 'SHORT' && !askAbsorbNow && ((m15DirNow === 'BULL' && m5DirNow === 'BULL') || (flow120Trades >= 120 && flow120BuyPct !== null && flow120BuyPct > 51.5) || (ofiNow !== null && ofiNow > 0.03)))
      || (cand.side === 'LONG' && !bidAbsorbNow && ((m15DirNow === 'BEAR' && m5DirNow === 'BEAR') || (flow120Trades >= 120 && flow120BuyPct !== null && flow120BuyPct < 48.5) || (ofiNow !== null && ofiNow < -0.03)))
    );
    const unbackedTop3SweepReversal = unabsorbedCounterHtfSweep || (top3Arena && arenaSignal?.agent === 'TOP3_LIQ_SWEEP_REVERSAL'
      && !predatorAligned && !kinematicSweepExempt
      && (
        (htfAgainstCand && (!hasContinuationMicro || rawJevP1R < 0.56 || confVal < 0.58))
        || (cand.stopBasis === '1M_VURKAC_SWING' && !hasContinuationMicro && !(arenaSignal?.freshRaidReclaim === true) && (rawJevP1R < 0.54 || confVal < 0.50))
      ));
    const unbackedCounter5mSwing = !top3Arena && cand.stopBasis === '5M_SWING_3BAR'
      && !sameSideReversal && !predatorAligned && !hasContinuationMicro
      && htfAgainstCand && commVoters > 0 && commApprove === 0 && confVal < 0.65;
    const unbackedCounterReversal = unbackedTop3SweepReversal || unbackedCounter5mSwing;
    if ((noseToOppositeWall || goxelConflict || committeeOpposed || structurelessNeutralChop || counterVacuumTrap || unbackedCounterReversal || unsweptLiqBait || confirmedOppositeSweep)
      && !roiKalkanAtla(cand, 'GIRIS_KALKANI', { noseToOppositeWall, goxelConflict, committeeOpposed, structurelessNeutralChop, counterVacuumTrap, unbackedCounterReversal, unsweptLiqBait, confirmedOppositeSweep })) {
      telemetry.entryShieldBlocks++;
      uRow.skipReason = noseToOppositeWall
        ? 'TERS_DUVAR_YAKIN'
        : (goxelConflict
          ? 'GOXEL_KARSI'
          : (committeeOpposed
            ? 'KURUL_KARSI'
            : (structurelessNeutralChop
              ? 'YAPISIZ_YATAY_TUZAK'
              : (counterVacuumTrap
                ? 'KARSI_VAKUM_TUZAGI'
                : (unbackedCounterReversal
                  ? 'TERS_TREND_ZAYIF_DONUS'
                  : (confirmedOppositeSweep ? 'TERS_SWEEP_DONUS_ENGELI' : 'LIKIDITE_YEMI_TUZAGI'))))));
      markGateBlock(uRow.skipReason);
      block('SPARTACUS_ENTRY_SHIELD_BLOCKED', sym, {
        side: cand.side, noseToOppositeWall, goxelConflict, committeeOpposed, structurelessNeutralChop, counterVacuumTrap, unbackedCounterReversal, unsweptLiqBait, confirmedOppositeSweep,
        aboveBps, belowBps, gxAgainst
      });
      return true;
    }
    const hardMicroTrap = sideMicro?.state === 'TRAP_RISK_HIGH'
      || (sideMicro?.state === 'TRAP_RISK_ELEVATED' && Boolean(sideMicro.trapReason) && sideMicro.trapReason !== 'PRE_ENTRY_ADVERSE_ELEVATED');
    if (hardMicroTrap && !sameSideReversal && !roiKalkanAtla(cand, 'MIKRO_TUZAK', { state: sideMicro?.state ?? null, trapReason: sideMicro?.trapReason ?? null })) {
      telemetry.institutionalBlocks++;
      uRow.skipReason = 'MIKRO_TUZAK_RISKI';
      markGateBlock(uRow.skipReason);
      block('SPARTACUS_MICRO_TRAP_RISK', sym, { side: cand.side, microState: sideMicro.state, trapReason: sideMicro.trapReason || null });
      return true;
    }
    const softMicroCaution = sideMicro?.state === 'TRAP_RISK_ELEVATED' && !hardMicroTrap;
    uRow.setup = cand.setup;
    uRow.side = cand.side;
    uRow.skipReason = null;
    lastBrain = { at:clock(), sym, side:cand.side, advisories:sameModeCases[cand.side].advisories };
    const currentChart = chartsBySym.get(sym);
    if (currentChart) {
      lastChart = { ...currentChart, side:cand.side, setup:cand.setup, skipReason:null, derivatives:deriv,
        micro:cand.side==='LONG'?longFlow:shortFlow, liq:latestLiq };
      chartsBySym.set(sym,lastChart);
    }
    telemetry.setupsFound++;
    const rawP1R = jev.p1R, confidence = jev.confidence;
    if (!(Number.isFinite(rawP1R)&&rawP1R>=0&&rawP1R<=1&&Number.isFinite(confidence)&&confidence>=0&&confidence<=1)) {
      uRow.skipReason = 'JEV_YOK';
      alphaStore.setGate(sym, cand.side, closedAt, 'JEV_KANIT_EKSIK', packedAt); // R2544.308 D
      block('SPARTACUS_JEV_UNAVAILABLE',sym,{jevErr:'JEV_ENTRY_EVIDENCE_MISSING'});
      return true;
    }
    const distShortConfirmed = distShortConfirmedEarly;
    const sideOppScore = cand.side === 'LONG' ? opportunity.longScore : opportunity.shortScore;
    const cal = alphaStore.calibrateApprovedP1R(rawP1R, cand.side, { institutionalFootprint, oppScore: sideOppScore, distributionAligned: distShortConfirmed });
    const p1R = cal.p1R;
    const mpSide = computeMicropriceSignal(liveBook, cand.side);
    const sideDepth = cand.side === 'LONG' ? longFlow?.l2DepthUsd : shortFlow?.l2DepthUsd;
    const hasRichLiveStreams = takerFlow?.available === true || deriv?.available === true || committee != null;
    const slippageRiskBook = (marketGate.spreadBps ?? 0) >= 4.5
      || (finite(sideDepth) !== null && sideDepth < 6000)
      || (mpSide.queueSupport !== null && mpSide.queueSupport <= -0.45);
    const preferSmartLimit = radarReview
      || settlementRegime.forceSmartLimit
      || cand.stopBasis === '15M_ZONE_STRUCTURE'
      || cand.stopPct < (hasRichLiveStreams ? 0.015 : 0.013)
      || takerFlow?.conflictingWindows === true
      || gxAgainst >= 2;
    const entryStyle = (policy.entryMode === 'MARKET' && !slippageRiskBook && !preferSmartLimit && !softMicroCaution) ? 'MARKET_NOW' : 'SMART_LIMIT';
    const effectiveFeeRt = entryStyle === 'SMART_LIMIT' ? 0.0009 : 0.0012;
    const feeR = effectiveFeeRt / cand.stopPct;
    const evR = r4(spartacusBarrierEdge(p1R, cand.stopPct, effectiveFeeRt));
    const evInfo = { p1R:r4(p1R), rawP1R:r4(rawP1R), calibrationDelta:cal.delta, calibrationReason:cal.reason, confidence:r4(confidence), feeR:r4(feeR), evR };
    Object.assign(lastJevVerdict,{setup:cand.setup,entryStyle,...evInfo});
    const strictShortGate = cand.side === 'SHORT' && !distShortConfirmed && ((radarReview && (finite(uRow?.chg24) ?? 0) >= 25) || trNow['15m'] === 'UP' || trNow['1h'] === 'UP');
    const effectiveEvMinR = strictShortGate ? Math.max(policy.evMinR, 0.12) : policy.evMinR;
    const alignedTfs = cand.side === 'LONG' ? upTfs : downTfs;
    const oppTfs = cand.side === 'LONG' ? downTfs : upTfs;
    const live30OpposesCand = meaningful30 && (cand.side === 'LONG' ? flow30BuyPct <= 45 : flow30BuyPct >= 55);
    const commSupportsAPlus = commVoters === 0 || (commVoters === 1 ? commApprove > 0 : commApprove * 2 >= commVoters);
    const aPlusEdgeVerified = !strictShortGate
      && !waterfallAgainstCand
      && !live30OpposesCand
      && (alignedTfs >= 1 || sameSideReversal || predatorAligned || distShortConfirmed)
      && p1R >= 0.52 && evR >= 0.10
      && (sideOppScore >= 82 || top3Arena || predatorAligned || distShortConfirmed)
      && commSupportsAPlus;
    const highEdgeMultiTf = aPlusEdgeVerified && p1R >= 0.55 && evR >= 0.12 && alignedTfs >= 2 && oppTfs <= 1;
    const liveConfFloor = (alignedTfs === 0 && oppTfs >= 1 && !sameSideReversal && !predatorAligned && !distShortConfirmed)
      ? 0.45
      : (hasRichLiveStreams ? (modeNow() === 'LIVE' ? (strictShortGate ? 0.46 : (aPlusEdgeVerified ? (highEdgeMultiTf ? 0.18 : 0.30) : 0.42)) : (strictShortGate ? 0.38 : 0.30)) : 0.04);
    const effectiveConfMin = Math.max(policy.jevConfMin, liveConfFloor);
    const evFail = evR < effectiveEvMinR, confFail = confidence < effectiveConfMin;
    if (evFail || confFail) {
      telemetry.evGate[evFail && confFail ? 'both' : evFail ? 'evOnly' : 'confidenceOnly']++;
      uRow.skipReason = 'NEGATIF_EV';
      alphaStore.setGate(sym, cand.side, closedAt, 'NEGATIF_EV', packedAt); // R2544.308 D
      if (lastJevVerdict && lastJevVerdict.sym === sym) {
        Object.assign(lastJevVerdict, { evFail, confFail, minConfidence:effectiveConfMin,minEv:effectiveEvMinR,gateBlocked: true, gateReason: 'NEGATIF_EV' });
      }
      if (useHilalEntry) hilalStore.kapiYaz(sym, 'G_DEGER', cand.side); // R2544.361
      block('SPARTACUS_NEGATIVE_EV',sym,{side:cand.side,...evInfo,evFail,confFail,minConfidence:effectiveConfMin,minEv:effectiveEvMinR,confidenceRaw:confidence});
      return true;
    }
    telemetry.evGate.passed++;
    const appliedGate = {
      effectiveConfMin, basePolicyConfMin: policy.jevConfMin, liveConfFloor,
      exceptionApplied: highEdgeMultiTf ? 'HIGH_EDGE_MULTI_TF_0.18' : (aPlusEdgeVerified ? 'A_PLUS_EDGE_0.30' : (strictShortGate ? 'STRICT_SHORT_FLOOR' : null)),
      effectiveEvMinR, evR, p1R, confidence,
      lane: cand.lane || (top3Arena ? 'TOP3_ARENA' : 'STANDARD'),
      modelLine: cand.top6Pick ? 'TOP6_MODEL' : (cand.top3Agent || null),
      plannedLeverage: top3Arena ? (cand.safeLev ?? policy.leverage) : policy.leverage
    };
    cand.appliedGate = appliedGate;
    cand.decisionBook = { bid: liveBook.bid, ask: liveBook.ask };
    cand.barrier348=evidence.reviewSeven?.[cand.side]?.immediateBarrier;
    cand.decisionProvenance = cloneSafe(evidence.sourceProvenance ?? null);
    cand.selectionProvenance = {
      executionLane: cand.lane || (top3Arena ? 'TOP3_ARENA' : 'STANDARD'),
      laneSemantics: (cand.lane === 'TOP3_ARENA' || top3Arena) ? 'FAST_ARENA_EXECUTION_LANE_NOT_24H_TOP3_RANK' : 'STANDARD_15M_SCAN_LANE',
      triggerAgent: cand.top3Agent || arenaSignal?.agent || null,
      triggerKind: cand.top3Trigger || arenaSignal?.trigger || null,
      triggerObservedAt: numOrNull(arenaSignal?.at) ?? numOrNull(originalTrigger?.at) ?? null,
      universeAtSelection: {
        tier: uRow?.tier ?? null,
        rank: numOrNull(uRow?.rank),
        approach: uRow?.approach ?? null,
        chg24: numOrNull(uRow?.chg24),
        source: top3ArenaState.leaderboardSource ?? null,
        leaderboardAgeMs: numOrNull(top3ArenaState.leaderboardAgeMs),
        capturedAt: candidateAt ?? null
      },
      kartalAtDecision: {
        tier: evidenceKartalGoz?.universe?.tier ?? null,
        rank: numOrNull(evidenceKartalGoz?.universe?.rank),
        observedAt: numOrNull(evidenceKartalGoz?.at) ?? packedAt
      }
    };
    cand.entryJevTraceId = jev?.entryTrace?.requestId ?? null;
    cand.tickSize = tickSizePre ?? null;
    if (recentTradesForTest) Object.defineProperty(cand, '_recentTrades30s', { value: recentTradesForTest, enumerable: false });
    if (lastJevVerdict && lastJevVerdict.sym === sym) {
      lastJevVerdict.appliedGate = appliedGate;
    }
    // R2544.308 E TERS TREND KAPISI (istisnasız): 5m ve 15m işlemin tersine, 1h lehte değilse JEV onayı uygulanmaz.
    // Bütün eski kalkanlardan SONRA çalışır: yalnız onların istisnayla geçirdiği işlemleri keser (ölçülen 22 işlem tam bunlardı;
    // 400 CANLI işlemde n22, −0,40R, −45,70 $). Eski istisnalar (aynı yön dönüş, kinematik, avcı tuzağı) kayda yazılır, gölgede ölçülür.
    if (!cikisGolge.tersTrendKapali && tersTrendKapisi(cand.side, trNow) && !roiKalkanAtla(cand, 'TERS_TREND', { '5m': trNow['5m'] ?? null, '15m': trNow['15m'] ?? null, '1h': trNow['1h'] ?? null })) {
      telemetry.tersTrendBlocks = (telemetry.tersTrendBlocks || 0) + 1;
      uRow.skipReason = 'TERS_TREND';
      markGateBlock(uRow.skipReason);
      const ttUzak = tepeUzaklikPct(cand.side, frames, cand.px, packedAt);
      // Kesilen işlem gölgede izlenir: plan 1R'ye mi stopa mı önce gitti (1 dk mum, 4 saat). Son 30'da %50+ isabet → kapı kendini kapatır.
      if (isNum(cand.px) && isNum(cand.stopPx) && cand.px > 0 && cand.stopPx > 0 && cand.px !== cand.stopPx) {
        const r1 = Math.abs(cand.px - cand.stopPx);
        cikisGolgeEkle({ tur: 'TERS_TREND', id: 'tt:' + sym + ':' + cand.side + ':' + closedAt, mode, sym, side: cand.side, entry: cand.px, stop: cand.stopPx,
          target: cand.side === 'LONG' ? cand.px + r1 : cand.px - r1, qty: 1, exitAt: packedAt, exitPx: cand.px, grossUsd: 0, tepeUzaklikPct: ttUzak,
          trends: { '5m': trNow['5m'] ?? null, '15m': trNow['15m'] ?? null, '1h': trNow['1h'] ?? null } });
      }
      block('SPARTACUS_COUNTER_TREND_GATE', sym, {
        side: cand.side, tepeUzaklikPct: ttUzak, trends: { '5m': trNow['5m'] ?? null, '15m': trNow['15m'] ?? null, '1h': trNow['1h'] ?? null, '4h': trNow['4h'] ?? null },
        golgeIstisna: { predatorTrapSide: predatorTrap?.triggered ? (predatorTrap.side ?? null) : null, sameSideReversal, kinematicBacked: arenaSignal?.kinematicBacked === true }
      });
      return true;
    }
    if (!hasCommanderPermission(commanderPermit)) {
      uRow.skipReason = 'JEV_AYAR_DEGISTI';
      markGateBlock(uRow.skipReason);
      block('SPARTACUS_COMMANDER_POLICY_CHANGED',sym);
      return true;
    }
    if (predatorAligned && cand.entryReasonTr && !String(cand.entryReasonTr).includes('Avcı Avcısı')) {
      cand.entryReasonTr += ` • 🎯 Avcı Avcısı (${predatorTrap.kind})`;
    }
    if (sepetAjan) cand.sepetAjan = { ...sepetAjan, ayniYon: sepetAjan.pick === cand.side };
    if (liderSnap) cand.lider = { ...liderSnap, secilenYon: liderSnap[cand.side] ?? null }; // R2544.285
    if (jev?.hilalAutonomous) {
      cand.hilalSaldiri = true;
      cand.hilalEntry = jev.hilalMeta || null;
      cand.entryReasonTr = `🌙 Hilal 3556 (${jev.hilalMeta?.alignedWings || 4}/${jev.hilalMeta?.wingCount || 4} kanat • ${jev.hilalMeta?.warriorsFor || 0}/3556 savaşçı • ${jev.decisionMs ?? 0}ms)` + (jev.hilalMeta?.ordu?.hucum ? ' • ⚔️ ordu hücumu' : '') + (jev.hilalMeta?.kocbasi ? ' • 🐏 koçbaşı (akış duvarı zorluyor)' : '') + (jev.hilalMeta?.serden?.sayim > 0 ? ' • ⚔ serdengeçti destekli' : '') + (jev.hilalMeta?.cember ? ` • 🐜 çember ${jev.hilalMeta.cember.tip} ${jev.hilalMeta.cember.side}` : '') + (cand.entryReasonTr ? ' • ' + cand.entryReasonTr : '');
    }
    cand.gelecekKey = sym + ':' + closedAt; // R2544.310: simülasyon sonucu hazırsa lot açılırken, değilse gelince lot'a yazılır
    cand.entryContext=commanderEntryContext({cand,jev,evidence});
    if(reviewArgs.top6Pick)cand.top6Pick=reviewArgs.top6Pick;
    if(mmBefore)cand.mmDecision=mmState.brief(mmBefore);
    alphaStore.setGate(sym, cand.side, closedAt, 'GIRILDI', packedAt); // R2544.308 D: kalkanlardan geçti, yürütücüye verildi
    const revisit=await executeApprovedEntry({sym,uRow,cand,signalClosedAt:closedAt,jev,evInfo,
      gx:sideGx,micro:cand.side==='LONG'?longFlow:shortFlow,
      liq:latestLiq,deriv,comm:committee,entryStyle,levWant:top3Arena?(cand.safeLev??policy.leverage):policy.leverage,commanderPermit});
    if(revisit&&!hasOpen(sym)&&!symbolBusy(sym)&&!hasCommanderPending()&&hasCommanderPermission(commanderPermit)){
      return restart('ENTRY_CHANGED',{sym,packedAt,closedAt,reason:revisit,review348:cand.recheck348});
    }
    return true;
    } finally {
      if (useHilalEntry) try { // R2544.353: onayın akıbeti yazılır; açılmayan deneme coini uzun süre kilitlemez
        const acik = hasOpen(sym), b = lastBlockBySym.get(sym), neden = b && hilalOnay353 && b.at >= hilalOnay353.at ? b.reason : (uRow?.skipReason || 'BILINMIYOR');
        if (hilalOnay353) hilalStore.recordSonuc({ sym, side: hilalOnay353.side, acildi: acik, neden, hucum: hilalOnay353.hucum });
        const son = top3ArenaState.lastTriggerBySym.get(sym);
        if (!acik && son && son.at >= reviewStartedAt && !son.noPlan && neden !== 'SPARTACUS_LIMIT_UNFILLED' && !symbolBusy(sym) && !hasCommanderPending()) son.hilalBekle = true;
      } catch {}
      if(!submitted349)reviewWindow349.abort();seatWindow.abort();handoff();commanderBusy = false; komutanPostasiniIsle(); }
  }
  // R2544.308 H: komutan boşalınca posta kutusundaki en taze tetik (≤ 15 sn) yeniden incelenir; saat/tazelik denetimleri aynen uygulanır.
  function komutanPostasiniIsle() {
    expireMailbox();
    if(commanderBusy||drainScheduled||!commanderMailbox.size)return false;
    drainScheduled=true;
    const epoch=commanderEpoch;
    const t=setImmediate(async()=>{
      drainScheduled=false;
      if(epoch!==commanderEpoch){komutanPostasiniIsle();return}
      expireMailbox();
      if(commanderBusy||!commanderMailbox.size)return;
      const m=commanderMailbox.take();
      telemetry.komutanPostaIslenen=(telemetry.komutanPostaIslenen||0)+1;
      const args={...m.args,_drain:true};
      const wait=clock()-m.at;
      telemetry.postaSonBeklemeMs=wait;
      telemetry.postaEnUzunBeklemeMs=Math.max(telemetry.postaEnUzunBeklemeMs||0,wait);
      try{
        const consumed=await reviewWithCommander(args);
        const ticket=args._scanTicket;
        if(ticket&&!args._retryScheduled&&epoch===commanderEpoch&&modeNow()===args._mode){
          if(consumed)commanderCursor=ticket.cursor;
          else if(ticket.remaining.length&&clock()-m.at<=KOMUTAN_POSTA_MS){
            // Retain the original deadline for all alternatives. Just one
            // regular scan at a time, leaving the FIFO free for live triggers.
            const [c,...tail]=ticket.remaining.filter(row=>!commanderMailbox.has(row.sym));
            if(!c)return;
            const next=scanReview(c,c.deriv0,tail,ticket.size);
            const result=commanderMailbox.put({...next,_mode:args._mode},m.at,clock());
            telemetry['postaAlternatif_'+result]=(telemetry['postaAlternatif_'+result]||0)+1;
          }
        }
      }
      catch(e){lastError=loopFailure(e,'commanderMailbox')}
      finally{komutanPostasiniIsle()}
    });
    t.unref?.();
    return true;
  }

  // Ana Tarama Çarkı: Evren -> Likidite -> 9TF SMC/Fibo/Grafik -> Mikroyapı/Likidasyon/Goxel -> Kurul -> GitHub Bilgi + Beyin -> JEV -> Yürütücü
  function scanReview(c,deriv,remaining,size){
    return {sym:c.sym,uRow:c.uRow,ev:c.ev,frames:c.frames,book:c.book,
      candidateAt:c.candidateAt,deriv,liq:c.liq0,stageTiming:c.stageTiming,
      top3Arena:c.top3Arena,arenaSignal:c.arenaSignal||null,
      _scanTicket:{accepted:false,remaining,cursor:(c.idx+1)%size,size}};
  }
  async function scanTick() {
    cfg = readConfig(root);
    if (!cfg.enabled || scanning) return { ok: true, skipped: true };
    const licBlock = entryLicenseBlock();
    if (licBlock) { telemetry.lastSkipReason = licBlock; return { ok: true, skipped: true, reason: licBlock }; }
    if (typeof fetchUniverse !== 'function' || typeof fetchFrames !== 'function') return { ok: true, skipped: true, reason: 'NO_FEED' };
    scanning = true; telemetry.scans++; telemetry.lastScanAt = clock();
    try {
      knowledge = loadCleanKnowledge(dataDir);
      const uni = await fetchUniverse(cfg);
      const list = (Array.isArray(uni) ? uni : []).slice(0, 16);
      if (list.length && lastError && /^(?:fetchUniverse|scanTick|top3ArenaTick)\b/i.test(lastError)) lastError = null;
      lastTop3UniAt = clock();
      telemetry.lastUniverseCount = list.length;
      if (!list.length) return { ok: true, scanned: 0 };
      const uniRows = list.map((it, idx) => {
        const tier = it?.tier || (idx < 6 ? 'TOP6' : (idx < 12 ? 'ADAY' : 'VOLATIL'));
        const rank = finite(it?.rank) ?? (idx + 1);
        return {
          sym: String(it?.symbol || it || '').toUpperCase(),
          tier,
          rank,
          chg24: finite(it?.priceChangePercent) !== null ? r2(Number(it.priceChangePercent)) : null,
          high24: finite(it?.highPrice),
          low24: finite(it?.lowPrice),
          volM: finite(it?.quoteVolume) !== null ? r2(Number(it.quoteVolume) / 1e6) : null,
          velocity: finite(it?.velocity) ?? (tier === 'TOP6' ? 0 : null),
          approach: it?.approach || (tier === 'TOP6' ? (rank <= 3 ? 'TOP3_LIDER' : 'TOP6_LIDER') : null),
          shortGainPct: finite(it?.shortGainPct),
          rankJump: finite(it?.rankJump),
          ignitionScore: finite(it?.ignitionScore),
          spreadBps: null, setup: null, side: null, formations: 0, skipReason: null
        };
      });
      lastUniverse = uniRows;
      // R2544.220 / R303: tüm aday evreni tek toplu SUBSCRIBE ile izole radar akışına abone et; açık pozisyon ve radar sembollerini koru
      if (typeof warmSymbol === 'function') {
        const validUniSyms = uniRows.map(u => u.sym).filter(s => /^[A-Z0-9]{1,28}USDT$/.test(s));
        const openSyms = [...lots.values()].filter(stillOpen).map(l => l.sym);
        const protSyms = [...new Set([...openSyms, ...validUniSyms])];
        let batchSent = false;
        uniRows.forEach((u, idx) => {
          if (/^[A-Z0-9]{1,28}USDT$/.test(u.sym)) {
            const extraBatch = !batchSent ? (batchSent = true, { batchSymbols: validUniSyms, l2Symbols: validUniSyms.slice(0, 6), protectedSymbols: protSyms }) : {};
            try { warmSymbol(u.sym, { localL2: idx < 6, top3Arena: isTop3Row(u), ...extraBatch }); } catch {}
          }
        });
      }
      const keepSyms = new Set(uniRows.map(u => u.sym));
      for (const l of lots.values()) keepSyms.add(l.sym);
      for (const k of [...chartsBySym.keys()]) if (!keepSyms.has(k)) chartsBySym.delete(k);
      for (const [k, v] of rejectedSignals) if (clock() - v.at > 30 * 60e3) rejectedSignals.delete(k);
      const useCommander = cfg.commanderScan || cfg.hilalSaldiri;
      const closeNow = expectedFrameClose('15m', clock());
      for (const [sym, seen] of reviewedCandles) if (seen !== closeNow) reviewedCandles.delete(sym);
      let reviewedThisScan = false;
      const commanderCandidates = [];

      const firstIndex = useCommander ? commanderCursor % list.length : 0;
      // R301: overlap only the public market reads in pairs. Consume in cursor
      // order; ranking, committee, JEV and the order path remain single-file.
      const eligible = (idx,report) => {
        const uRow=uniRows[idx], sym=uRow.sym;
        if(!/^[A-Z0-9]{1,28}USDT$/.test(sym))return false;
        if(!isEligibleSpartacusUniverseRow(uRow)){
          if(report)uRow.skipReason='SIRALAMA_DISI_ADAY';
          return false;
        }
        if(cfg.hilalSaldiri&&!isTop3Row(uRow)){
          if(report)uRow.skipReason='HILAL_TOP3_ODAK';
          return false;
        }
        const cd=symbolCooldownInfo(sym,null,isTop3Row(uRow),clock());
        if(hasOpen(sym)||symbolBusy(sym)||(cd.lastAt>0&&clock()-cd.lastAt<(cd.chop||(cfg.hilalSaldiri&&isTop3Row(uRow))?cd.cdMs:cfg.cooldownMin*60e3))){
          if(report){
            if(!hasOpen(sym)&&!symbolBusy(sym)&&cd.chop)telemetry.chopCooldownSkips++;
            uRow.skipReason=hasOpen(sym)?'ACIK_POZ':(cd.chop?'TESTERE_SOGUMA':'BEKLEME_SURESI');
          }
          return false;
        }
        return true;
      };
      const readCandidate = async idx => {
        const sym=uniRows[idx].sym, symbolStartedAt=clock();
        // R342: use fresh stream snapshot to skip wide spreads immediately or overlap book+frames+deriv;
        // without a fresh stream quote, check REST book first to preserve R301 (no wasted candles on wide spreads).
        const snap0=typeof streamSnapshotOf==='function'?streamSnapshotOf(sym):null;
        const streamFresh=snap0?.bid>0&&snap0?.ask>=snap0.bid&&(tetikAkisYasi(snap0).ok||(finite(snap0?.bookAgeMs)!==null&&snap0.bookAgeMs<=2000));
        const lc0=streamFresh?liquidityCheck({bid:snap0.bid,ask:snap0.ask,bq:snap0.bidQty??null,aq:snap0.askQty??null,
          quoteVolume:finite(list[idx]?.quoteVolume),l2DepthUsd:finite(snap0?.l2DepthUsd),
          notional:cfg.marginQuote*cfg.leverage,cfg}):null;
        if(lc0&&!lc0.ok)return {idx,lc:lc0};
        const alreadyReviewed15m=useCommander&&!isTop3Row(uniRows[idx])&&reviewedCandles.get(sym)===closeNow;
        const cachedChart=alreadyReviewed15m?chartsBySym.get(sym):null;
        const canReuseReviewedFrames=Boolean(cachedChart?.frames&&cachedChart.closed5mAt===expectedFrameClose('5m',symbolStartedAt));
        let book,snapMicro0,lc,frames,derivEarly;
        if(streamFresh){
          [book,snapMicro0,frames,derivEarly]=await Promise.all([
            typeof fetchBook==='function'?fetchBook(sym).catch(()=>null):null,
            typeof microstructureOf==='function'?Promise.resolve().then(()=>microstructureOf(sym,'LONG',null)).catch(()=>null):null,
            canReuseReviewedFrames?Promise.resolve(cachedChart.frames):fetchFrames(sym).catch(()=>null),
            (!alreadyReviewed15m&&(cfg.commanderScan||idx<6))?getDerivCached(sym):Promise.resolve(derivCache.get(sym)?.val||null)
          ]);
          lc=book?liquidityCheck({bid:book.bid,ask:book.ask,bq:book.bq,aq:book.aq,
            quoteVolume:finite(list[idx]?.quoteVolume),l2DepthUsd:finite(snapMicro0?.l2DepthUsd),
            notional:cfg.marginQuote*cfg.leverage,cfg}):null;
          if(lc&&!lc.ok)return {idx,lc};
        }else{
          [book,snapMicro0]=await Promise.all([
            typeof fetchBook==='function'?fetchBook(sym).catch(()=>null):null,
            typeof microstructureOf==='function'?Promise.resolve().then(()=>microstructureOf(sym,'LONG',null)).catch(()=>null):null
          ]);
          lc=book?liquidityCheck({bid:book.bid,ask:book.ask,bq:book.bq,aq:book.aq,
            quoteVolume:finite(list[idx]?.quoteVolume),l2DepthUsd:finite(snapMicro0?.l2DepthUsd),
            notional:cfg.marginQuote*cfg.leverage,cfg}):null;
          if(lc&&!lc.ok)return {idx,lc};
          [frames,derivEarly]=await Promise.all([
            canReuseReviewedFrames?Promise.resolve(cachedChart.frames):fetchFrames(sym).catch(()=>null),
            (!alreadyReviewed15m&&(cfg.commanderScan||idx<6))?getDerivCached(sym):Promise.resolve(derivCache.get(sym)?.val||null)
          ]);
        }
        return {idx,symbolStartedAt,book,snapMicro0,lc,frames,derivEarly,framesReadyAt:clock()};
      };
      let batch=[];
      for (let offset = 0; offset < list.length; offset++) {
        if (normalLotSayisi() >= cfg.maxPositions) break;
        const idx = (firstIndex + offset) % list.length;
        const item = list[idx], uRow = uniRows[idx], sym=uRow.sym;
        if(!eligible(idx,true))continue;
        if(!batch.some(x=>x.idx===idx)){
          const next=(idx+1)%list.length;
          const pair=useCommander && offset+1<list.length && eligible(next,false);
          batch=await Promise.all(pair?[readCandidate(idx),readCandidate(next)]:[readCandidate(idx)]);
        }
        if(lots.size+inflight.size>=cfg.maxPositions)break;
        if(!eligible(idx,true))continue;
        const {symbolStartedAt,book,snapMicro0,lc,frames,derivEarly,framesReadyAt}=batch.find(x=>x.idx===idx);
        if(lc){
          uRow.spreadBps=lc.spreadBps;
          if(!lc.ok){
            uRow.skipReason=lc.reason;
            const quietPre=lc.reason==='SPARTACUS_SPREAD_TOO_WIDE'||lc.reason==='SPARTACUS_THIN_BOOK';
            block(lc.reason,quietPre?null:sym,lc);
            continue;
          }
        }
        if (frames) alphaStore.resolveWithBars(sym, normCandles(frames['5m']));
        const livePx = book?.bid > 0 && book?.ask >= book.bid ? (book.bid + book.ask) / 2 : item?.lastPrice;
        const candidateAt = clock();
        const ev = evaluateCandidate({ sym, frames, ticker: { ...item, lastPrice: livePx }, cfg, now: candidateAt });
        const candidateEvaluatedAt = clock();
        const pxNow = finite(ev?.best?.px) || finite(item?.lastPrice) || finite(book?.bid);
        const liq0 = typeof liquidationsOf === 'function' ? await Promise.resolve().then(() => liquidationsOf(sym, pxNow)).catch(() => null) : null;
        // R2544.222 FIX: ilk 6 coin + kurulum çıkan her coin için 60sn önbellekli Binance Türev (OI/Funding/Taker/TopL/S)
        // + anlık in-memory L2 & 24s Likidasyon her taramada canlı beslenir; lastChart asla türevsiz ezilmez!
        const deriv0 = (derivEarly || ev.ok) ? (derivEarly || await getDerivCached(sym)) : null;
        const micro0 = ev.ok ? null : snapMicro0;
        const candidateReadyAt = clock();
        const stageTiming = {
          marketFetchMs: Math.max(0, framesReadyAt - symbolStartedAt),
          candidateBuildMs: Math.max(0, candidateEvaluatedAt - framesReadyAt),
          optionalEvidenceMs: Math.max(0, candidateReadyAt - candidateEvaluatedAt),
          candidateReadyAt
        };
        if (ev?.humanChart) {
          uRow.formations = (ev.humanChart.formations || []).length;
          const chartRec = {
            sym, at: clock(), closed5mAt: expectedFrameClose('5m', clock()), tier: uRow.tier, rank: uRow.rank,
            side: ev.ok ? ev.best.side : null, setup: ev.ok ? ev.best.setup : null,
            skipReason: ev.ok ? null : (ev.skipReason || 'KURULUM_BEKLENIYOR'),
            humanChart: ev.humanChart, frames, derivatives: deriv0, micro: micro0, liq: liq0
          };
          chartsBySym.set(sym, chartRec);
          if (!lastChart || ev.ok || (idx === 0 && !lastChart.setup)) lastChart = chartRec;
        }
        if (useCommander) {
          if (!ev.ok && ev.reason === 'SPARTACUS_NO_SETUP') telemetry.noSetup15m++;
          uRow.skipReason = ev.skipReason || ev.reason || null;
          if (ev?.humanChart) {
            const top3Cand = isTop3Row(uRow);
            if (!top3Cand && reviewedCandles.get(sym) === closeNow) {
              uRow.skipReason = 'JEV_INCELENDI';
              continue;
            }
            let arenaSigForCand = null;
            if (top3Cand && top3ArenaState.lastTickAt !== null) {
              const liveSnap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
              arenaSigForCand = evaluateTop3ArenaSignal({ sym, uRow, snap: liveSnap, deriv: deriv0, humanChart: ev.humanChart, frames, cfg, now: candidateAt });
              if (!arenaSigForCand.triggered && cfg.hilalSaldiri) {
                const hSigScan = hilalLib.quickRadarTrigger({ sym, uRow, snap: liveSnap, deriv: deriv0, humanChart: ev.humanChart, frames, cfg, now: candidateAt });
                if (hSigScan.triggered) arenaSigForCand = hSigScan;
              }
              if (!arenaSigForCand.triggered) {
                uRow.skipReason = 'TOP3_AJAN_BEKLENIYOR';
                continue;
              }
              if (isDuplicateArenaTrigger(sym, arenaSigForCand, finite(livePx), candidateAt)) {
                uRow.skipReason = reviewedCandles.get(sym) === closeNow ? 'JEV_INCELENDI' : 'BEKLEME_SURESI';
                continue;
              }
            }
            const candidatePlans = top3Cand
              ? buildTop3ArenaPlans({ sym, frames, timing1m: frames?.['1m'] || null, book, cfg, uRow, now: candidateAt, humanChart: ev.humanChart, arenaSignal: arenaSigForCand })
              : buildCommanderPlans({ sym, frames, book, cfg, uRow, now: candidateAt, humanChart: ev.humanChart });
            if (top3Cand && !candidatePlans.length) {
              uRow.skipReason = 'STOP_OUT_OF_LIMITS';
              continue;
            }
            const hasExecutablePlan = candidatePlans.length > 0;
            const scanPosMatrix = deriv0 ? computePositioningTrapMatrix({ deriv: deriv0, longFlow: snapMicro0, shortFlow: snapMicro0 }) : null;
            const opportunity = scoreCommanderOpportunity({ plans: candidatePlans, ev, uRow, micro: snapMicro0, deriv: deriv0, positioningMatrix: scanPosMatrix, book });
            commanderCandidates.push({ idx, sym, uRow, ev, frames, book, candidateAt, deriv0, liq0, hasExecutablePlan, top3Arena: top3Cand, arenaSignal: arenaSigForCand, opportunity, stageTiming });
          }
          continue;
        }
        if (cfg.hilalSaldiri) continue;
        if (!ev.ok) {
          if (ev.reason === 'SPARTACUS_NO_SETUP') telemetry.noSetup15m++;
          uRow.skipReason = ev?.skipReason || ev?.reason || 'KURULUM_BEKLENIYOR';
          continue;
        }
        telemetry.setupsFound++;
        const cand = ev.best;
        const signalClosedAt = frames?.observations?.['15m'] ? cand.closedAt : null;
        const rejKey = sym + ':' + cand.side;
        const previousRejection = rejectedSignals.get(rejKey);
        if (previousRejection?.closedAt === cand.closedAt && previousRejection.setup === cand.setup) {
          uRow.skipReason = 'RET_SOGUMA';
          block('SPARTACUS_REJECT_COOLDOWN', null, { sym, side: cand.side, setup: cand.setup });
          continue;
        }
        uRow.setup = cand.setup; uRow.side = cand.side; uRow.skipReason = null;

        // Çark 3: Goxel ve mikroyapı bulguları JEV'in karar kanıtıdır.
        let gx = null;
        if (typeof goxelCheck === 'function') {
          try { const g = await goxelCheck(sym); telemetry.goxelChecks++; gx = cand.side === 'LONG' ? g?.L : g?.S; } catch {}
        }
        const deriv = deriv0 || await getDerivCached(sym);
        const micro = typeof microstructureOf === 'function' ? await Promise.resolve().then(() => microstructureOf(sym, cand.side, deriv)).catch(() => null) : null;
        const liq = liq0;
        const fullChartRec = { sym, at: clock(), tier: uRow.tier, rank: uRow.rank, side: cand.side, setup: cand.setup, skipReason: null, humanChart: cand.humanChart, derivatives: deriv, micro, liq };
        chartsBySym.set(sym, fullChartRec);
        lastChart = fullChartRec;

        // Çark 5: Ücretsiz kurul oyu — tüm sağlıklı & tutarlı modeller masada!
        let comm = null;
        if (cfg.committeeEnabled && typeof committeeVote === 'function') {
          try {
            telemetry.committeeCalls++;
            comm = await committeeVote({ sym, cand, gx, micro, liq, derivatives: deriv });
            if (comm) lastCommittee = { at: clock(), sym, side: cand.side, setup: cand.setup, ...comm };
          } catch {}
        }
        if (!cfg.jevEnabled || typeof jevEntry !== 'function') {
          uRow.skipReason = 'JEV_YOK';
          block('SPARTACUS_JEV_UNAVAILABLE', sym, { side: cand.side, setup: cand.setup, jevErr: 'JEV_NOT_ENABLED' });
          continue;
        }

        // Çark 7: JEV Ana Beyin Son Kararı + TypeSafe p(+1R) Beklenen Değer Kapısı!
        let jev = null, evInfo = null, entryStyle = cfg.entryMode, levWant = cfg.leverage;
        {
          const brainCtx = brain.jevContext(sym, cand.side, cand.setup, modeNow());
          const kbSlice = knowledge.entries.slice(0, 6);
          try {
          const freshEvidenceStartedAt = clock();
          const [latestBook, latestMicro, latestLiq] = await Promise.all([
              typeof fetchBook === 'function' ? Promise.resolve().then(() => fetchBook(sym, { fresh: true })).catch(() => null) : null,
              typeof microstructureOf === 'function' ? Promise.resolve().then(() => microstructureOf(sym, cand.side, deriv)).catch(() => null) : null,
              typeof liquidationsOf === 'function' ? Promise.resolve().then(() => liquidationsOf(sym, cand.px)).catch(() => null) : null
            ]);
          const freshEvidenceReadyAt = clock();
            const packedAt = clock();
            if (signalClosedAt !== null && signalClosedAt !== expectedFrameClose('15m', packedAt)) {
              uRow.skipReason = '15M_MUM_YENILENDI';
              block('SPARTACUS_CLOSED_15M_STALE', sym, { side: cand.side, setup: cand.setup, signalClosedAt });
              continue;
            }
            if (!(Number.isFinite(latestBook?.bid) && Number.isFinite(latestBook?.ask)
              && latestBook.bid > 0 && latestBook.ask >= latestBook.bid)) {
              uRow.skipReason = 'FIYAT_YOK';
              block('SPARTACUS_FRESH_BOOK_MISSING', sym, { side: cand.side, setup: cand.setup, stage: 'BEFORE_JEV' });
              continue;
            }
            telemetry.jevCalls++;
            telemetry.jevEntryCalls++;
            jev = await jevEntry({
              sym, candidate: cand, book: latestBook, goxel: gx, microstructure: latestMicro, liquidations: latestLiq, derivatives: deriv,
              committee: comm, brain: brainCtx, knowledge: kbSlice,
              kartalGoz:kartalGoz({symbol:sym,now:clock(),rank:uRow.rank,tier:uRow.tier,frames,deriv,stream:typeof streamSnapshotOf==='function'?streamSnapshotOf(sym):null}),
              evidenceTiming: {
                packedAt, candidateAt,
                frames: spartacusFrameContext(frames, packedAt),
                derivativesAt: derivCache.get(sym)?.at ?? null,
                auditTiming: {
                  marketFetchMs:stageTiming.marketFetchMs,
                  candidateBuildMs:stageTiming.candidateBuildMs,
                  optionalEvidenceMs:stageTiming.optionalEvidenceMs,
                  queueToJevMs:Math.max(0,freshEvidenceStartedAt-candidateReadyAt),
                  freshEvidenceMs:Math.max(0,freshEvidenceReadyAt-freshEvidenceStartedAt)
                }
              },
              userSettings: { marginQuote: cfg.marginQuote, leverage: cfg.leverage, entryMode: cfg.entryMode },
              evCalibration: { winR: EV_WIN_R, minEvR: cfg.evMinR, minConfidence: cfg.jevConfMin }
            });
          } catch (e) { jev = { ok: false, reason: String(e?.message || e).slice(0, 100) }; }
          if (jev?.ok && ['APPROVE', 'REJECT'].includes(jev.decision)) {
            telemetry.jevOk++;
            lastBrain = { at: clock(), sym, side: cand.side, advisories: brainCtx.advisories };
            const p1R = Number.isFinite(jev.p1R) && jev.p1R >= 0 && jev.p1R <= 1 ? jev.p1R : null;
            const jevConf = Number.isFinite(jev.confidence) && jev.confidence >= 0 && jev.confidence <= 1 ? jev.confidence : null;
            if (jev.entryStyle === 'MARKET_NOW' || jev.entryStyle === 'SMART_LIMIT') entryStyle = jev.entryStyle;
            if (finite(jev.leverage) >= 1 && finite(jev.leverage) <= cfg.leverage) levWant = finite(jev.leverage);
            const feeRt = entryStyle === 'SMART_LIMIT' ? 0.0006 : 0.0012;
            const feeR = cand.stopPct > 0 ? feeRt / cand.stopPct : 0.1;
            const evR = p1R !== null ? r4(spartacusBarrierEdge(p1R,cand.stopPct,feeRt)) : null;
            evInfo = { p1R: p1R !== null ? r4(p1R) : null, confidence: jevConf !== null ? r4(jevConf) : null, feeR: r4(feeR), evR };
            lastJevVerdict = { at: clock(), sym, side: cand.side, setup: cand.setup, decision: jev.decision, entryStyle: jev.entryStyle, p1R: evInfo.p1R, evR: evInfo.evR, confidence: evInfo.confidence, requestBytes: jev.requestBytes ?? null, reason: jev.reason || null };
            if (jev.decision === 'REJECT') {
              telemetry.jevRejects++; uRow.skipReason = 'JEV_RET';
              rejectedSignals.set(rejKey, { at: clock(), closedAt: cand.closedAt, setup: cand.setup });
              block('SPARTACUS_JEV_REJECTED', sym, { side: cand.side, setup: cand.setup, p1R: evInfo.p1R, evR: evInfo.evR, why: jev.reason || null });
              continue;
            }
            if (p1R === null || jevConf === null) {
              lastJevVerdict = { ...lastJevVerdict, decision: 'UNAVAILABLE', reason: 'JEV_ENTRY_EVIDENCE_MISSING' };
              uRow.skipReason = 'JEV_YOK';
              block('SPARTACUS_JEV_UNAVAILABLE', sym, { side: cand.side, setup: cand.setup, jevErr: lastJevVerdict.reason });
              continue;
            }
            const evFail = evR < cfg.evMinR;
            const confFail = jevConf < cfg.jevConfMin;
            if (evFail || confFail) {
              uRow.skipReason = 'NEGATIF_EV';
              telemetry.evGate[evFail && confFail ? 'both' : evFail ? 'evOnly' : 'confidenceOnly']++;
              Object.assign(lastJevVerdict, { evFail, confFail });
              block('SPARTACUS_NEGATIVE_EV', sym, {
                side: cand.side, setup: cand.setup, ...evInfo, evFail, confFail,
                minEv: cfg.evMinR, minConfidence: cfg.jevConfMin
              });
              continue;
            }
            telemetry.evGate.passed++;
            cand.appliedGate = { effectiveConfMin: cfg.jevConfMin, basePolicyConfMin: cfg.jevConfMin, liveConfFloor: null, exceptionApplied: null, effectiveEvMinR: cfg.evMinR, evR: evInfo?.evR ?? null, p1R: evInfo?.p1R ?? null, confidence: evInfo?.confidence ?? null, lane: cand.lane || 'STANDARD', modelLine: cand.top3Agent || null, plannedLeverage: levWant };
          } else {
            lastJevVerdict = { at: clock(), sym, side: cand.side, setup: cand.setup, decision: 'UNAVAILABLE', requestBytes: jev?.requestBytes ?? null, reason: jev?.reason || 'NO_RESPONSE' };
            uRow.skipReason = 'JEV_YOK';
            block('SPARTACUS_JEV_UNAVAILABLE', sym, { side: cand.side, setup: cand.setup, jevErr: lastJevVerdict.reason });
            continue;
          }
        }

        await executeApprovedEntry({ sym, uRow, cand, signalClosedAt, jev, evInfo, gx, micro, liq, deriv, comm, entryStyle, levWant });
      }
      if (useCommander && !cfg.zirveOdak && !cfg.yalnizKirilim && commanderCandidates.length && normalLotSayisi() < cfg.maxPositions) {
        const needTop3First = cfg.maxPositions >= 2 && hasLiveTop3Pool() && ![...lots.values()].some(l => l.top3Arena && !l.top6Model);
        // R2544.284 SEPET ajanı: göreli güç seçiminin coinleri, aynı öncelikteki coinlerden önce JEV'in önüne gelir (aday üretir; süzmez)
        const sv = sepetView(), sepetSyms = new Set([sv?.long, sv?.short].filter(Boolean));
        const ordered = [...commanderCandidates].sort((a, b) => {
          if (needTop3First && a.top3Arena !== b.top3Arena) return a.top3Arena ? -1 : 1;
          if (a.hasExecutablePlan !== b.hasExecutablePlan) return a.hasExecutablePlan ? -1 : 1;
          const sa = sepetSyms.has(a.sym), sb = sepetSyms.has(b.sym);
          if (sa !== sb) return sa ? -1 : 1;
          return (b.opportunity?.bestScore ?? 0) - (a.opportunity?.bestScore ?? 0);
        });
        for (const [index,c] of ordered.entries()) {
          if (!canUsePositionSlot(c.top3Arena).ok) {
            c.uRow.skipReason = 'TOP3_SLOT_AYRILDI';
            continue;
          }
          const deriv = c.deriv0 || await getDerivCached(c.sym);
          const review=scanReview(c,deriv,ordered.slice(index+1),list.length);
          reviewedThisScan = await reviewWithCommander(review);
          if(review._scanTicket.accepted)break;
          if (reviewedThisScan) {
            if (sepetSyms.has(c.sym)) telemetry.sepetAdayIncelendi = (telemetry.sepetAdayIncelendi || 0) + 1;
            commanderCursor = (c.idx + 1) % list.length;
            break;
          }
        }
      }
      return { ok: true, scanned: list.length };
    } catch (e) { lastError = loopFailure(e,'scanTick'); return { ok: false, error: lastError }; }
    finally { scanning = false; }
  }

  function extraRadarRow(u) {
    return {...u,rank:Math.min(finite(u.rank)??3,3),chg24:Math.max(Math.abs(finite(u.chg24)??0),18)};
  }
  let radarTurn=0;
  const roiWarming=new Map();
  // A periodic radar need not wait for a model response. reviewWithCommander
  // synchronously claims the same single lock or enqueues and revalidates.
  async function radarSubmit(args,background){
    if(!background)return reviewWithCommander(args);
    const start=clock();
    const job=reviewWithCommander(args).catch(e=>{lastError=loopFailure(e,'radarSubmit');return false})
      .finally(()=>{telemetry.sonRadarIncelemeMs=Math.max(0,clock()-start)});
    // Let an immediately rejected head yield its place in this same tick.
    return Promise.race([job,new Promise(resolve=>setImmediate(()=>resolve(true)))]);
  }
  let karneCalisiyor353 = false;
  // R2544.355 ÇEMBER NÖBETİ: yarım saniyede bir yalnız Top 3'ün canlı akışına bakar (ağ isteği yok). Yeni hüküm çıkınca karar turu beklenmeden başlar.
  const cemberGorulen = new Map();
  // R2544.356: açık işleme ters darbe gelir ve ordu ters yönde birleşirse işlem hemen kapanır, tur beklenmeden ters taarruz aranır (giriş yine tam karardan geçer).
  function karsiTaarruz(l, snap) {
    const now = clock(); if (now - (l.karsiDarbeAt || 0) < 3000 || kismiYolda.has(l.id) || !currentPositionPrice(l, now)) return false;
    const k = hilalLib.karsiDarbe({ lot: l, akinci: hilalStore.akinciOku(l.sym), snap, now }); if (!k) return false; l.karsiDarbeAt = now;
    const px = (snap.bid + snap.ask) / 2; telemetry.karsiDarbe = (telemetry.karsiDarbe || 0) + 1;
    closeLot(l, 'HILAL_KARSI_DARBE').then(r => { if (l.status === 'OPEN' || r?.ok === false) return; hilalStore.karsiKaydet({ sym: l.sym, side: k.side, px, tip: k.tip, eski: l.side }); if (!arenaTicking && timers.length) return top3ArenaTick(); }).catch(e => { lastError = loopFailure(e, 'karsiTaarruz'); });
    return true;
  }
  // R2544.358 BEKÇİ NÖBETİ: açık işlemde yarım saniyede bir "zirve döndü mü / zarar çöküyor mu" kararı. Yalnız kapatır; giriş, marj, kaldıraç değişmez.
  const nefesVar = l => cfg.zirveBekcisi !== false && zirveBekcisi.oku(l.id)?.nefes === true; // askerler "sürüyor" derken stop girişin dibine çekilmez (en çok 60 sn)
  function bekciNobeti(l, snap) {
    const now = clock(), s = zirveBekcisi.izle({ lot: l, snap, ordu: hilalStore.akinciOku(l.sym) });
    if (now - (l.bekciDenemeAt || 0) < 1500 || kismiYolda.has(l.id) || tamMarjCalisan.has(l.id) || l.entryBasisVerified === false || l.roiAvci || l.top6Model || !currentPositionPrice(l, now)) return false;
    const why = s?.durum === 'TEPE' && cfg.zirveBekcisi !== false ? 'ZIRVE_BEKCISI' : cfg.zararBekcisi === false ? null : bekciLib.yarimHamle(l, now) ? 'YARIM_HAMLE' : bekciLib.BEKCI.cokusKapatir === true && s?.durum === 'COKUS' ? 'ZARAR_BEKCISI' : null;
    if (!why) return false;
    l.bekciDenemeAt = now; l.bekci = { surum: bekciLib.BEKCI.surum, why, at: now, neden: s?.neden ?? null, curR: s?.curR ?? r2(l.curPct / l.slPct), bestR: s?.bestR ?? r2((l.bestPct || 0) / l.slPct), net: s?.net ?? null, donen: s?.donen ?? [], suren: s?.suren ?? [] };
    bump(why === 'ZIRVE_BEKCISI' ? 'zirveBekcisi' : why === 'YARIM_HAMLE' ? 'yarimHamle' : 'zararBekcisi');
    // Kapanınca karar turu beklenmeden yeni av aranır (savaş durmaz).
    closeLot(l, why).then(r => { if (l.status === 'OPEN') { l.bekci = null; return; } if (r?.ok !== false && !arenaTicking && timers.length) return top3ArenaTick(); }).catch(e => { lastError = loopFailure(e, 'bekciNobeti'); });
    return true;
  }
  // R2544.364 HAYALET UYANIŞI: işlem akışı buraya doğrudan gelir (ağ isteği yok). Fiyat hayalete çarpıp dönünce yarım saniyelik nöbet de 2,5 saniyelik tur da beklenmez.
  // Açık işlem varsa bekçiler hemen bakar; yer varsa karar turu hemen başlar. Giriş yine tam karardan geçer.
  function islemGeldi(sym, px, at, isaret, quote) {
    for (const l of lots.values()) if (l.sym === sym && l.zirve?.emir && stillOpen(l) && zirveEmri.islem(l, px)) setImmediate(() => { superYonet(l).catch(e => { lastError = loopFailure(e, 'zirveDokundu'); }); }); // R2544.366: emre değen her işlemde dolum hemen sorulur
    if (!hayaletSaha.has(sym)) return; superpoz.islem(sym, px); hilalStore.hayaletTik(sym, px, at, isaret, quote); }
  // R2544.365 SÜPERPOZİSYON: yön tahmini yok. İki yönde bekleyen (GTX) emir; fiyat hangisine çarparsa o işlem olur, öbürü silinir. Durum makinesi superpozisyon.js.
  // Emirler var olan kurtarma dosyasına yazılır: süreç ölürse açılışta iptal edilir, dolmuşsa stopu konur. Marj kullanıcının, kaldıraç 10x taban.
  const superYon = sym => ['LONG', 'SHORT'].filter(y => cfg[y === 'LONG' ? 'longEnabled' : 'shortEnabled'] !== false && !evaluateSettlementAndRolloverRegime({ now: clock(), side: y, deriv: recentDeriv(sym, clock()), slPct: superpozLib.SUPER.enCokStopPct }).blockEntry);
  const superBekler = sym => ['LONG', 'SHORT'].some(y => { const c = symbolCooldownInfo(sym, y, true, clock()); return c.lastAt > 0 && clock() - c.lastAt < c.cdMs; });
  const yazgiSoz = o => { const s = new Date(o.at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }), y = `(%${o.simdi} → %${o.olacak})`; return o.tur === 'YANKI' ? `coin dün ${s} dakikasına kadarki 10 dakikada piyasadan %${o.dun} ayrıldı.` : o.tur === 'GIRER' ? `coin ${s} dakikasında ilk 6'ya girecek ${y}.` : o.tur === 'PARLAR' ? `coinin listedeki yüzdesi ${s} dakikasında kendiliğinden büyüyecek ${y}.` : o.tur === 'CIKAR' ? `coin ${s} dakikasında ilk 6'dan düşecek ${y}.` : `coinin listedeki yüzdesi ${s} dakikasında kendiliğinden eriyecek ${y}.`; };
  function superDefter(sym) { const s = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null, yas = finite(s?.bookAgeMs) ?? finite(s?.ageMs); return s && s.available !== false && isNum(s.bid) && isNum(s.ask) && s.bid > 0 && s.ask >= s.bid && (yas === null || yas <= 3000) ? s : null; }
  function superEngel() {
    if (cfg.yalnizKirilim) return 'YALNIZ_KIRILIM'; if (cfg.superpozisyon === false && !cfg.zirveOdak && !(cfg.yazgi !== false && yazgiOlay.size)) return 'KAPALI'; if (!cfg.hilalSaldiri || !cfg.commanderScan) return 'HILAL_KAPALI'; if (cfg.hayaletBirligi === false) return 'HAYALET_KAPALI';
    if (!enabledNow(cfg) || !armed()) return 'KIP_KAPALI'; if (!commanderEntryAllowed() || entryLicenseBlock()) return 'IZIN_YOK'; if (!credentialsReady(credentials())) return 'ANAHTAR_YOK';
    if (hasCommanderPending() || inflight.size > 0) return 'ORDU_GIRIYOR'; return canUsePositionSlot(true).ok ? null : 'LOT_DOLU';
  }
  // R2544.367: olaya 12 dakikadan az kaldıysa mevzi. Yön yalnız ölçümden gelir; ölçülemediyse (yon null) Zirve iki yönde bekler.
  function yazgiMevzi(sym) { const o = cfg.yazgi !== false ? yazgiOlay.get(sym) : null, dk = o ? (o.at - clock()) / 60e3 : null; return o && dk > 0 && dk <= yazgiLib.YAZGI.mevziDk && (o.yon === 'LONG' || o.yon === 'SHORT') ? { tur: o.tur, yon: o.yon, at: o.at, simdi: o.simdi, olacak: o.olacak, dun: o.dun ?? null } : null; }
  function superAdaylar() {
    const L = [];
    for (const sym of hayaletSaha) {
      if (hasOpen(sym) || symbolBusy(sym)) continue; const d = hilalStore.hayaletDalga(sym), b = superDefter(sym); if (!d || !b) continue; const px = (b.bid + b.ask) / 2, yz = yazgiMevzi(sym); if (!yz && cfg.superpozisyon === false && !cfg.zirveOdak) continue; const plan = superpozLib.planla({ px, dalga: d.dalga, minStopPct: cfg.minStopPct, ...(yz ? { kat: yazgiLib.YAZGI.giris } : {}) }); if (plan.neden) continue;
      const liq = liquidityCheck({ bid: b.bid, ask: b.ask, bq: b.bidQty ?? null, aq: b.askQty ?? null, notional: cfg.marginQuote * TOP3_LEV_FLOOR, cfg }); if (!liq.ok || liq.spreadBps > d.dalga * 5e3) continue; // makas yarım dalgadan genişse dalga yalnız alış-satış zıplamasıdır
      const yon = superYon(sym).filter(y => !yz || y === yz.yon); if (!yon.length || superBekler(sym)) continue; L.push({ sym, px, dalga: d.dalga, plan, yon, liq, ...(yz ? { yazgi: yz, oncelik: 1 } : {}) });
    }
    return L.sort((a, b) => (b.oncelik || 0) - (a.oncelik || 0) || (a.yazgi && b.yazgi ? a.yazgi.at - b.yazgi.at : b.dalga - a.dalga)); // R2544.367: önce olayı en yakın olan
  }
  async function superHazirla(a) {
    const creds = credentials(), mode = modeNow(), marj = cfg.marginQuote, { sym } = a;
    const [f, hm, pos] = await Promise.all([symInfo(sym), hedgeMode(), signedOrderQuery('/fapi/v3/positionRisk', { symbol: sym }, creds)]);
    if (!(await zirveSupur(sym))) return { neden: 'ZIRVE_ARTIGI' }; // R2544.366: önceki işlemin satış emri kesin silinmeden yeni çift dizilmez
    if (hm) return { neden: 'HEDGE_KIPI', bekle: true }; if (!f || !(f.lotStep > 0 && f.tickSize > 0)) return { neden: 'COIN_BILGISI_YOK', bekle: true };
    if (!Array.isArray(pos) || pos.some(r => r?.symbol !== sym || r.positionAmt == null || r.positionAmt === '' || Number(r.positionAmt) !== 0)) return { neden: 'POZISYON_DOGRULANAMADI', bekle: true };
    const br = await fetchSymbolMaxLeverage(sym, marj * TOP3_LEV_FLOOR, creds), lev = br ? Math.min(TOP3_LEV_FLOOR, br) : TOP3_LEV_FLOOR, mmr = kademeMmr(sym, marj * lev);
    if (1 / lev - (mmr ?? 0.02) < a.plan.stopPct + 0.003) return { neden: 'TASFIYE_STOPA_YAKIN', bekle: true }; // tasfiye her zaman stoptan sonra
    if (!(await kaldiracOnay(sym, lev))) return { neden: 'KALDIRAC_ONAYLANMADI', bekle: true };
    if (mode === 'TEST') { try { await topUp(marj); } catch {} }
    // Hazırlık sürerken fiyat oynadıysa çift taze fiyatın çevresine kurulur.
    const b = superDefter(sym), plan = b ? superpozLib.planla({ px: (b.bid + b.ask) / 2, dalga: a.dalga, minStopPct: cfg.minStopPct, ...(a.yazgi ? { kat: yazgiLib.YAZGI.giris } : {}) }) : { neden: 'DEFTER_ESKI' }; if (plan.neden) return { neden: plan.neden };
    const emir = {}, now = clock(), row = lastUniverse.find(u => u.sym === sym) || null, yz = a.yazgi || null, zirveMi = cfg.zirveOdak === true || !!yz, ajan = yz ? 'YAZGI' : zirveMi ? 'ZIRVE' : 'SUPERPOZISYON'; // R2544.367
    for (const side of a.yon) {
      const L = side === 'LONG', P = tickPx(plan[side], f.tickSize, L ? 'down' : 'up'), qty = floorStep(marj * lev / P, f.lotStep), id = 'sp' + crypto.randomBytes(6).toString('hex'); plan[side] = P;
      if (!(P > 0) || !(qty > 0) || qty < f.minQty || (f.maxQty && qty > f.maxQty) || qty * P < f.minNotional) return { neden: 'MIKTAR_UYGUN_DEGIL', bekle: true };
      const cand = { sym, side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: P, stopPct: plan.stopPct, targetPct: plan.hedefPct, stopPx: P * (1 - (L ? 1 : -1) * plan.stopPct), targetPx: P * (1 + (L ? 1 : -1) * plan.hedefPct), stopBasis: 'SUPER_DALGA', top3Agent: ajan, top3Trigger: ajan + '_' + side, safeLev: lev,
        superpoz: { surum: superpozLib.SUPER.surum, ref: plan.ref, dalgaBps: r2(plan.dalga * 1e4), kat: yz ? yazgiLib.YAZGI.giris : superpozLib.SUPER.kat, sureSonu: null, tekYon: a.yon.length < 2, ...(zirveMi ? { zirve: true } : {}), ...(yz ? { yazgi: { ...yz } } : {}) }, ...(row?.sizma ? { sizma: { ...row.sizma } } : {}),
        entryReasonTr: yz ? `📜 Yazgı: ${yazgiSoz(yz)} Dün belli, bugünkü yön son ölçümlerden: ${side}. Fiyatın tepkisi kesin değildir.` : zirveMi ? `🏔 Zirve: ${side === 'SHORT' ? 'tepede bekleyen satış' : 'dipte bekleyen alış'} emri doldu (${superpozLib.SUPER.kat} dalga = %${r2(plan.uzak * 100)} uzakta bekliyordu). Satış emri zirvede bekler, bekçiler taşır.` : `⚛️ Süperpozisyon: iki yönde bekleyen emirden ${side} doldu (${superpozLib.SUPER.kat} dalga = %${r2(plan.uzak * 100)} uzakta bekliyordu; yön tahmini yok, fiyat seçti)` };
      emir[side] = { cand, refPx: P, t0: now, dispatchAt: now, hm: false, id, mode, lev, f, liqOk: a.liq, committee: null, driftBps: null, evInfo: null, jev: null, micro: null, derivatives: null, goxel: null, fillType: 'LIMIT', qty, planQty: qty, clientOrderId: 'SPL' + id, marginQuote: marj, super: true,
        levMeta: { planLeverage: lev, requestedLeverage: lev, ackLev: lev, ackConfirmed: true }, maker: { clientOrderId: 'SPK' + id, state: 'SENT', at: now, price: P, qty } };
    }
    const E = Object.values(emir); if (!E.every(validPendingOrder) || pendingUnreadable || !pendingFile) return { neden: 'KAYIT_YAZILAMADI', bekle: true };
    for (const p of E) { superSahip.add(p.id); commanderPending.set(p.id, p); } if (!writeOrders(pendingFile, commanderPending)) { superBirak(E); return { neden: 'KAYIT_YAZILAMADI', bekle: true }; }
    return { emir, plan };
  }
  function superBirak(E) { for (const p of E) { commanderPending.delete(p.id); superSahip.delete(p.id); } if (!writeOrders(pendingFile, commanderPending)) { for (const p of E) commanderPending.set(p.id, p); return false; } return true; } // yazılamazsa kayıt kurtarmada kalır
  // İki yön birden dolduysa miktarlar birkaç küsur farklıdır: karşı yönde kalan artık stopsuz bırakılmaz, piyasadan kapatılır (yalnız azaltan emir, en çok o emrin dolan miktarı).
  async function superKalan(q, tavan) {
    for (let i = 0; i < 4; i++) {
      await bekle(400); const pos = await commanderPosition(q, credentials()).catch(() => null); if (pos === null) continue; if (!(pos > 0)) return true;
      const qty = floorStep(Math.min(pos, tavan) + q.f.lotStep / 2, q.f.lotStep); if (!(qty > 0)) return true; bump('superKalanKapandi');
      await call('POST', '/fapi/v1/order', { symbol: q.cand.sym, side: q.cand.side === 'LONG' ? 'SELL' : 'BUY', positionSide: 'BOTH', type: 'MARKET', quantity: String(qty), reduceOnly: 'true', newClientOrderId: 'SPR' + q.id + i, newOrderRespType: 'RESULT' }).catch(e => { lastError = 'spSuperKalan: ' + String(e?.message || e).slice(0, 80); });
    }
    return false;
  }
  const superSorgu = async p => (await makerSorgu(p, credentials())).row;
  async function superIptal(p) { // son durumu kesin satır ya da null (belirsiz → kurtarma döngüsü iptal edip netleştirir)
    const creds = credentials();
    for (let i = 0; i < 3; i++) {
      try { const r = await transport._fetchJson('DELETE', '/fapi/v1/order', { params: { symbol: p.cand.sym, origClientOrderId: p.maker.clientOrderId }, credentials: creds, signed: true }); if (r?.clientOrderId === p.maker.clientOrderId && makerSonMu(r)) return r; } catch {}
      const q = await makerSorgu(p, creds); if (makerSonMu(q.row)) return q.row; if (q.absent && p.maker.red) return { status: 'REJECTED', executedQty: '0' }; if (i < 2) await bekle(150);
    }
    return null;
  }
  async function superGonder(p) {
    if (superEngel() || p.mode !== modeNow()) { p.maker.red = true; return { red: true, neden: superEngel() || 'KIP_DEGISTI', hemen: true }; }
    try { const r = await transport._fetchJson('POST', '/fapi/v1/order', { params: { symbol: p.cand.sym, side: p.cand.side === 'LONG' ? 'BUY' : 'SELL', positionSide: 'BOTH', type: 'LIMIT', timeInForce: 'GTX', price: String(p.maker.price), quantity: String(p.qty), newClientOrderId: p.maker.clientOrderId, newOrderRespType: 'RESULT' }, credentials: credentials(), signed: true, validateSizing: () => ({ ok: !superEngel() && p.mode === modeNow() }) });
      return makerSonMu(r) && !(Number(r.executedQty) > 0) ? { red: true, neden: 'EMIR_REDDEDILDI', hemen: true } : r; }
    catch (e) { const kod = Number(e?.body?.code); return kesinRed(e) ? { red: true, neden: kod === -2019 ? 'BAKIYE_YETMIYOR' : 'EMIR_REDDEDILDI' + (Number.isFinite(kod) ? ' ' + kod : ''), hemen: kod === -5022 } : null; }
  }
  const superpoz = superpozLib.createSuperpozisyon({ clock, io: {
    engel: superEngel, adaylar: superAdaylar, hazirla: superHazirla, gonder: superGonder, iptal: superIptal, sorgu: superSorgu, uyu: bekle, birak: superBirak,
    sayac: async (sym, ms) => { if (modeNow() !== 'LIVE') return true; const r = await call('POST', '/fapi/v1/countdownCancelAll', { symbol: sym, countdownTime: String(ms) }); return r?.symbol === sym && Number(r.countdownTime) === ms; },
    basla: p => { commanderInflight.add(p.cand.sym); inflight.add(p.cand.sym); bump('superDolum'); },
    bitir: p => { superSahip.delete(p.id); commanderInflight.delete(p.cand.sym); inflight.delete(p.cand.sym); },
    kurtar: p => { superSahip.delete(p.id); bump('superKurtarma'); },
    ciftDolum: (q, r, p) => { journal('SPARTACUS_SUPER_CIFT_DOLUM', q.cand.sym, { id: q.id, kazanan: p.id, qty: r.executedQty }); superBirak([q]); superKalan(q, Number(r.executedQty)).catch(e => { lastError = 'spSuperKalan: ' + String(e?.message || e).slice(0, 80); }); }, // karşı emir pozisyonu kapattı: borsa okuması lotu dış kapanış olarak bitirir
    coktu: async (p, r) => {
      const ex = Math.min(p.qty, finite(r.executedQty) || 0); superSahip.delete(p.id); if (!(ex > 0)) { superBirak([p]); return null; }
      p.maker = { ...p.maker, state: 'DONE', executedQty: ex, avgPrice: makerOrt(r) ?? p.maker.price, exchangeUpdate347: r347.exchangeTime(r), orderId: r.orderId == null ? null : String(r.orderId), status: r.status };
      p.cand.superpoz.sureSonu = clock() + superpozLib.SUPER.sureMs; { const o = p.cand.superpoz.yazgi; if (o) p.cand.superpoz.sureSonu = Math.max(p.cand.superpoz.sureSonu, Math.min(o.at + yazgiLib.YAZGI.gecDk * 60e3, clock() + yazgiLib.YAZGI.enCokTutMs)); } // R2544.367: işlem olay dakikasını görür
      persistPending(p); const s = await makerTekKayit(p, credentials()); if (!s?.ok && timers.length) setImmediate(() => { manageTick().catch(() => {}); }); return s;
    }
  } });
  // R2544.366 ZİRVE EMRİ: satış emri zirvede bekler, bekçiler ileri taşır, stop arkadan kârı kilitler. Durum makinesi zirve-emri.js.
  const zirveArtik = new Map(); // kapanmış işlemin silindiği doğrulanamayan satış emirleri
  const zirveKayit = (l, e) => ({ cand: { sym: l.sym }, maker: { clientOrderId: e.cid } });
  async function zirveIptal(l, e) {
    const p = zirveKayit(l, e), r = await superIptal(p); if (r) return r;
    const q = await makerSorgu(p, credentials()).catch(() => null); return q?.absent && clock() - e.at >= 5000 ? { status: 'REJECTED', executedQty: '0' } : null; // 5 sn sonra borsada hiç yoksa ulaşmamıştır
  }
  async function zirveTemizle(l) { const e = l.zirve.emir, r = await zirveIptal(l, e).catch(() => null); if (r?.orderId != null && !l.zirve.ids.includes(String(r.orderId))) l.zirve.ids.push(String(r.orderId)); l.zirve.emir = null; if (!r) { zirveArtik.set(e.cid, { l: { sym: l.sym }, e }); bump('zirveArtik'); } }
  async function zirveSupur(sym) { for (const [cid, x] of zirveArtik) if (x.l.sym === sym && await zirveIptal(x.l, x.e).catch(() => null)) zirveArtik.delete(cid); return ![...zirveArtik.values()].some(x => x.l.sym === sym); }
  async function lotPozisyonu(l) { // işlem yönündeki gerçek miktar; okunamazsa null
    try { const r = await signedOrderQuery('/fapi/v3/positionRisk', { symbol: l.sym }, credentials()); if (!Array.isArray(r) || r.some(x => x?.symbol !== l.sym || x.positionAmt == null || x.positionAmt === '' || !Number.isFinite(Number(x.positionAmt)))) return null;
      const n = r.reduce((a, x) => a + Number(x.positionAmt), 0); return l.side === 'LONG' ? Math.max(0, n) : Math.max(0, -n); } catch { return null; }
  }
  const zirveEmri = zirveLib.createZirveEmri({ clock, io: {
    acik: l => stillOpen(l) && !l._closingInFlight, mesgul: l => tamMarjCalisan.has(l.id), kaydet: saveOpen, enIyiKar: l => numOrNull(l.bestPct), pay: () => zirveLib.zirvePay(zirveFarklar()), kar: l => currentPositionPrice(l, clock()) ? numOrNull(l.curPct) : null,
    soz: l => cfg.zirveBekcisi !== false ? zirveBekcisi.oku(l.id) : null, iptal: zirveIptal, sorgu: async (l, e) => (await makerSorgu(zirveKayit(l, e), credentials())).row,
    yuvarla: (l, q) => floorStep(q, l.lotStep || 0.001), fiyat: (l, px) => l.tickSize > 0 ? tickPx(px, l.tickSize, l.side === 'LONG' ? 'up' : 'down') : r4(px),
    enIyi: l => { const b = superDefter(l.sym); return b ? (l.side === 'LONG' ? b.ask : b.bid) : null; },
    gonder: async (l, e) => {
      try { const r = await call('POST', '/fapi/v1/order', { symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH', type: 'LIMIT', timeInForce: 'GTX', price: String(e.fiyat), quantity: String(e.qty), ...(l.hedge ? {} : { reduceOnly: 'true' }), newClientOrderId: e.cid, newOrderRespType: 'RESULT' });
        return makerSonMu(r) && !(Number(r.executedQty) > 0) ? { red: true, kod: r.status === 'EXPIRED' ? -5022 : null } : r; }
      catch (x) { const kod = Number(x?.body?.code); return kesinRed(x) ? { red: true, kod: Number.isFinite(kod) ? kod : null } : null; }
    },
    bitir: async (l, why) => { if (!stillOpen(l) || l._closingInFlight) return null; l._closingInFlight = true; l.status = 'CLOSING'; return finalize(l, why, { detectedAt: clock(), source: 'ZIRVE_EMRI_SORGUSU' }); },
    kapat: (l, why) => { if (why === 'ZIRVE_BEKCISI') { const s = zirveBekcisi.oku(l.id); l.bekci = { surum: zirveLib.ZIRVE.surum, why, at: clock(), neden: s?.neden ?? null, curR: s?.curR ?? null, bestR: s?.bestR ?? null, net: s?.net ?? null, donen: s?.donen ?? [], suren: s?.suren ?? [] }; bump('zirveBekcisi'); } return closeLot(l, why); },
    kilit: async (l, px) => { const r = await moveStop(l, px, 'IZ_SUREN', 'ZIRVE_KILIDI').catch(() => null); return r?.ok === true || r?.reason === 'STOP_NOT_TIGHTER'; }
  } });
  // Defterdeki iz. tasimaFarkUsd: ilk zirve satıldıysa, gerçek sonuç − hepsi ilk zirvede satılsaydı (ikisi de ücret sonrası). Bekçilerin payını bu fark belirler.
  function zirveOzeti(l, net, tamam) {
    const z = l.zirve, ilk = zirveLib.ZIRVE.ilkKat * z.dalga, hacim = (finite(l.origQty) || finite(l.qty) || 0) * l.entryPrice;
    return { surum: z.surum, dalgaBps: r2(z.dalga * 1e4), kat: z.kat, pay: z.pay, ilk: z.ilk, tasima: z.tasima, emir: z.no, alNeden: z.alNeden, vazgec: z.vazgec, tasimaFarkUsd: tamam && z.ilk ? r2(net - hacim * (ilk - 0.0004)) : null };
  }
  // Açık süperpozisyon işlemi yalnız üç yolla kapanır: borsadaki stop, yarı yol hedefi, 2 dakikalık süre. Zirve işleminde (R2544.368) çıkışı Zirve Emri yönetir.
  async function superYonet(l) {
    if (!stillOpen(l) || l._closingInFlight || tamMarjCalisan.has(l.id) || l.entryBasisVerified === false || (l.closeError && clock() - (l.lastTry || 0) < 1500)) return null;
    if (l.superpoz?.geriDonus || l.superpoz?.kirilim) return geriYonet(l); // R2544.368 / R2544.369
    if (zirveEmri.yonetiyor(l)) return zirveEmri.yonet(l); // R2544.366
    if (l.tpPct > 0 && isNum(l.curPct) && currentPositionPrice(l, clock()) && l.curPct >= l.tpPct) return closeLot(l, 'SUPER_HEDEF');
    if (clock() >= (finite(l.superpoz?.sureSonu) ?? l.openedAt + superpozLib.SUPER.sureMs)) return closeLot(l, 'SUPER_SURE');
    return null;
  }
  // R2544.368 EN ÇOK GİDENİN DÖNÜŞÜ. Coini geri-donus.js seçer; burası yalnız emri açar ve kapatır. Marj kullanıcının, kaldıraç 10x taban, lot sınırı ortak.
  // Emir çökmeye dayanıklı kayıtla gider (ordu ile aynı yol). Çıkış yalnız stop, 15 dakika ya da ağır fonlama ödemesi: ölçülen kural neyse o.
  let geriSecim = null, geriCalisiyor = false, geriBekle = 0, geriIslenen = null, geriSon = null, geriTurevAt = 0; const GERI = geriLib.GERI;
  const GERI_GECICI = new Set([...GECICI_ENGEL, 'LOT_DOLU', 'BASKA_GIRIS_SURUYOR', 'COIN_MESGUL', 'DEFTER_ESKI', 'HATA']); // 60 sn içinde yeniden denenir
  const kipIzni = side => !enabledNow(cfg) || !armed() ? 'KIP_KAPALI' : !commanderEntryAllowed() || entryLicenseBlock() ? 'IZIN_YOK' : side && cfg[side === 'LONG' ? 'longEnabled' : 'shortEnabled'] === false ? 'YON_KAPALI' : null;
  const geriIzin = side => cfg.geriDonus !== true || cfg.yalnizKirilim ? 'KAPALI' : kipIzni(side);
  function geriEngel(s = null) {
    const k = geriIzin(s?.yon); if (k) return k; if (!credentialsReady(credentials())) return 'ANAHTAR_YOK'; if (hasCommanderPending() || inflight.size > 0) return 'BASKA_GIRIS_SURUYOR';
    return !canUsePositionSlot(true).ok ? 'LOT_DOLU' : s && (hasOpen(s.sym) || symbolBusy(s.sym)) ? 'COIN_MESGUL' : null;
  }
  const geriFonlama = (sym, side, deriv = recentDeriv(sym, clock()), slPct = GERI.stopPct) => evaluateSettlementAndRolloverRegime({ now: clock(), side, deriv, slPct });
  const geriAc = s => piyasadanAc(s, { ajan: 'GERI_DONUS', stopPct: GERI.stopPct, uzakHedefPct: GERI.uzakHedefPct, kaymaBps: GERI.kaymaBps, izin: geriIzin, superpoz: { surum: GERI.surum, geriDonus: { g: s.g, gitti: s.gitti, dk: s.dk, secimAt: s.at } },
    neden: `↩️ En çok gidenin dönüşü: son işaretten beri ${yuvDk(s.dk)} dakikada %${r2(s.g)} ${s.gitti === 'LONG' ? 'yükseldi' : 'düştü'}, bütün coinlerin birincisi. Tersine girildi. Stop %1,8; hedef yok, 15 dakika sonra kapanır.` });
  // R2544.369: iki kuralın ortak emir yolu. T = { ajan, stopPct, uzakHedefPct, kaymaBps, izin(yön), superpoz, neden, sonAn? }
  async function piyasadanAc(s, T) {
    const { sym, yon: side } = s, L = side === 'LONG', creds = credentials(), mode = modeNow(), marj = cfg.marginQuote, t0 = clock(), red = (reason, detay = null) => ({ ok: false, reason, detay });
    inflight.add(sym); commanderInflight.add(sym);
    try {
      const cek = superpoz.cek('ORDUYA_YOL'); // bekleyen Zirve çifti çekilir; aynı anda okumalar yapılır
      const [cekildi, f, hm, pos, kitap, turev, br0] = await Promise.all([cek ? cek.catch(() => ({ coktu: true })) : null, symInfo(sym), hedgeMode(), signedOrderQuery('/fapi/v3/positionRisk', { symbol: sym }, creds),
        superDefter(sym) || typeof fetchBook !== 'function' ? null : fetchBook(sym, { fresh: true }).catch(() => null), sureli(getDerivCached(sym).catch(() => null), 1500), fetchSymbolMaxLeverage(sym, marj * TOP3_LEV_FLOOR, creds)]);
      if (cekildi?.coktu || cekildi?.belirsiz) return red('LOT_DOLU');
      if (!f || !(f.lotStep > 0 && f.tickSize > 0) || (f.instrument?.contractType && f.instrument.contractType !== 'PERPETUAL')) return red('COIN_BILGISI_YOK');
      if (!Array.isArray(pos) || pos.some(r => r?.symbol !== sym || r.positionAmt == null || r.positionAmt === '' || Number(r.positionAmt) !== 0)) return red('POZISYON_DOGRULANAMADI');
      if (!(await zirveSupur(sym))) return red('COIN_MESGUL'); // önceki işlemin satış emri kesin silinmeden girilmez
      if (fonlamaCikisi(geriFonlama(sym, side, turev?.available ? turev : undefined, T.stopPct))) return red('FONLAMA_ODEMESI_YAKIN');
      const lev = br0 ? Math.min(TOP3_LEV_FLOOR, br0) : TOP3_LEV_FLOOR, mmr = kademeMmr(sym, marj * lev); if (1 / lev - (mmr ?? 0.02) < T.stopPct + 0.003) return red('TASFIYE_STOPA_YAKIN'); // tasfiye her zaman stoptan sonra
      if (!(await kaldiracOnay(sym, lev))) return red('KALDIRAC_ONAYLANMADI');
      if (mode === 'TEST') { try { await topUp(marj); } catch {} }
      const c = superDefter(sym), b = c ? { bid: c.bid, ask: c.ask, bq: c.bidQty ?? null, aq: c.askQty ?? null } : commanderQuoteCurrent(kitap, clock()) ? kitap : null; if (!b) return red('DEFTER_ESKI');
      const liqOk = liquidityCheck({ bid: b.bid, ask: b.ask, bq: b.bq ?? null, aq: b.aq ?? null, notional: marj * lev, cfg }); if (!liqOk.ok) return red(liqOk.reason);
      const refPx = L ? b.ask : b.bid, qty = floorStep(marj * lev / refPx, f.lotStep), id = 'sp' + crypto.randomBytes(6).toString('hex'); if (!(qty > 0) || qty < f.minQty || (f.maxQty && qty > f.maxQty) || qty * refPx < f.minNotional) return red('MIKTAR_UYGUN_DEGIL');
      const cand = { sym, side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: s.px, stopPct: T.stopPct, targetPct: T.uzakHedefPct, stopPx: refPx * (1 - (L ? 1 : -1) * T.stopPct), targetPx: refPx * (1 + (L ? 1 : -1) * T.uzakHedefPct), stopBasis: T.ajan + '_SABIT', top3Agent: T.ajan, top3Trigger: T.ajan + '_' + side, safeLev: lev,
        superpoz: T.superpoz, entryReasonTr: T.neden };
      if (T.sonAn && clock() > T.sonAn) return red('SINYAL_ESKIDI'); // geç kalan kırılımın peşinden koşulmaz
      const p = { cand, refPx, t0, dispatchAt: clock(), hm, id, mode, lev, f, liqOk, committee: null, driftBps: r2((L ? refPx / s.px - 1 : 1 - refPx / s.px) * 1e4), evInfo: null, jev: null, micro: null, derivatives: null, goxel: null, fillType: 'LIMIT', qty, planQty: qty, clientOrderId: 'SPL' + id, marginQuote: marj, levMeta: { planLeverage: lev, requestedLeverage: lev, ackLev: lev, ackConfirmed: true } };
      if (!validPendingOrder(p)) return red('KAYIT_YAZILAMADI'); const kapi = () => { cfg = readConfig(root); return p.mode !== modeNow() ? 'KIP_DEGISTI' : T.izin(side); };
      const params = { symbol: sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? side : 'BOTH', type: 'LIMIT', timeInForce: 'IOC', price: String(tickPx(refPx * (1 + (L ? 1 : -1) * T.kaymaBps / 1e4), f.tickSize, L ? 'up' : 'down')), quantity: String(qty), newClientOrderId: p.clientOrderId, newOrderRespType: 'RESULT' };
      const kapali = kapi(); if (kapali) return red(kapali); if (T.sure) T.sure.emreMs = clock() - t0;
      return await sendCommanderOrder(p, params, (m, e, q) => transport._fetchJson(m, e, { params: q, credentials: creds, signed: true, validateSizing: () => ({ ok: !kapi() }) }), kapi, creds);
    } catch (e) { lastError = 'sp' + T.ajan + ': ' + String(e?.message || e).slice(0, 90); return red('HATA', String(e?.message || e).slice(0, 80)); }
    finally { inflight.delete(sym); commanderInflight.delete(sym); }
  }
  const yuvDk = v => Math.round(finite(v) || 0);
  function geriTik() {
    const s = geriSecim, now = clock(); if (!s || geriCalisiyor || geriIslenen === s.mumAt || now < geriBekle || now - s.at > GERI.secimTazeMs) return null;
    const engel = geriEngel(s); if (engel) { geriSon = { at: now, sym: s.sym, yon: s.yon, ok: false, neden: engel }; return null; }
    geriCalisiyor = true;
    return geriAc(s).then(r => {
      const ok = r?.ok === true, neden = ok ? null : r?.reason || 'BILINMIYOR'; geriSon = { at: clock(), sym: s.sym, yon: s.yon, ok, neden, detay: r?.detay ?? null }; bump(ok ? 'geriDonusGiris' : 'geriDonusRed');
      if (ok || !GERI_GECICI.has(neden)) geriIslenen = s.mumAt; else geriBekle = clock() + GERI.tekrarMs; if (!ok) journal('GERI_DONUS_ACILMADI', s.sym, { side: s.yon, g: s.g, reason: neden, detay: r?.detay ?? null }); return r;
    }).catch(e => { lastError = loopFailure(e, 'geriDonus'); return null; }).finally(() => { geriCalisiyor = false; });
  }
  function geriYonet(l) {
    const now = clock(), kr = !!l.superpoz.kirilim, sl = kr ? KIRILIM.stopPct : GERI.stopPct; if (!kr && now - l.openedAt >= GERI.tutMs) return closeLot(l, 'GERI_DONUS_SURE');
    // R2544.369: girişteki tartı işlem açıkken de sürer (kirilim-kontrolu.js, cikisNedeni). Fiyat bilinmiyorsa kârda sayılmaz: 5 dakikada kapanır.
    if (kr) { const o = l.superpoz.kirilim, tarti = kirilim?.bozukMu?.(l.sym, o.delinmeAt, o.delindi), netPct = isNum(l.curPct) && currentPositionPrice(l, now) ? l.curPct * 100 - KIRILIM.ucretPct : null, sureMs = now - l.openedAt, n = kirilimLib.cikisNedeni(KIRILIM.cikis, { sureMs, netPct, bozuk: tarti?.bozuk ?? null, uzadi: o.uzadi === true }); if (n) return closeLot(l, 'KIRILIM_' + n); if (sureMs > KIRILIM.tutMs) o.uzadi = true; }
    if (now - geriTurevAt >= 15000) { geriTurevAt = now; getDerivCached(l.sym).catch(() => null); } // fonlama saati taze kalsın; beklemez
    if (fonlamaCikisi(geriFonlama(l.sym, l.side, undefined, sl))) { bump('fonlamaCikisi'); return closeLot(l, 'FONLAMA_CIKISI'); }
    return null;
  }
  // R2544.369 KIRILIM KONTROLÜ. Karar kirilim-kontrolu.js'den gelir (delinmeden 15 sn sonra); burası hemen girer. Sinyal 3 saniyede eskir, sonradan denenmez.
  let kirilimCalisiyor = false, kirilimSon = null; const KIRILIM = kirilimLib.KIRILIM;
  const kirilimIzin = side => cfg.kirilimKontrolu === false ? 'KAPALI' : kipIzni(side);
  const kirilimEngel = (s = null) => { const k = kirilimIzin(s?.yon); if (k) return k; if (s?.karar === 'EMIYOR' && !cfg.kirilimTers) return 'TERS_KAPALI'; if (!credentialsReady(credentials())) return 'ANAHTAR_YOK'; if (hasCommanderPending() || inflight.size > 0) return 'BASKA_GIRIS_SURUYOR'; return !canUsePositionSlot(true).ok ? 'LOT_DOLU' : s && (hasOpen(s.sym) || symbolBusy(s.sym)) ? 'COIN_MESGUL' : null; };
  // R2544.370: 15 sn'lik tartı sürerken girişin bütün soruları sorulur (defter, coin bilgisi, fonlama saati, kaldıraç tavanı ve kaldıraç); karar gelince yalnız son pozisyon kontrolü ve emir kalır.
  // Emir göndermez. Kaldıraç yalnız robot giriş yapabilecek durumdaysa ve coinde açık pozisyon yoksa ayarlanır. Hazırlık yetişmezse giriş eskisi gibi kendisi sorar.
  function kirilimDelindi(sym) {
    if (cfg.kirilimKontrolu === false || !enabledNow(cfg) || !armed()) return null; if (typeof warmSymbol === 'function') try { warmSymbol(sym, { localL2: false }); } catch {}
    return kirilimHazirla(sym).catch(() => null);
  }
  async function kirilimHazirla(sym) {
    const creds = credentials(), hint = cfg.marginQuote * TOP3_LEV_FLOOR, [f, , pos, , br] = await Promise.all([symInfo(sym), hedgeMode(), signedOrderQuery('/fapi/v3/positionRisk', { symbol: sym }, creds), getDerivCached(sym).catch(() => null), fetchSymbolMaxLeverage(sym, hint, creds)]);
    if (!f || !Array.isArray(pos) || pos.some(r => r?.symbol !== sym || r.positionAmt == null || r.positionAmt === '' || Number(r.positionAmt) !== 0) || kirilimEngel({ sym })) return false;
    const ok = await kaldiracOnay(sym, br ? Math.min(TOP3_LEV_FLOOR, br) : TOP3_LEV_FLOOR); if (ok) bump('kirilimHazir'); return ok;
  }
  function kirilimGeldi(s) {
    const engel = kirilimCalisiyor ? 'BASKA_GIRIS_SURUYOR' : kirilimEngel(s); if (engel) { if (engel !== 'KAPALI' && engel !== 'KIP_KAPALI') kirilimSon = { at: clock(), sym: s.sym, yon: s.yon, karar: s.karar, ok: false, neden: engel }; return null; }
    kirilimCalisiyor = true; const sure = {}, L = s.yon === 'LONG', nere = s.delindi === 'TEPE' ? 'tepesi' : 'dibi';
    return piyasadanAc(s, { ajan: 'KIRILIM', stopPct: KIRILIM.stopPct, uzakHedefPct: 0.5, kaymaBps: 8, izin: kirilimIzin, sure, sonAn: s.gelis + KIRILIM.sinyalTazeMs, superpoz: { surum: KIRILIM.surum, kirilim: { karar: s.karar, delindi: s.delindi, seviye: s.seviye, para: s.para, beklenen: s.beklenen, olan: s.olan, at: s.at, delinmeAt: s.delinmeAt } },
      neden: `⚖️ Kırılım kontrolü: son 1 saatin ${nere} delindi, 15 saniyede ${Math.round(s.para / 1000)} bin $ girdi. Beklenen itiş %${r2(s.beklenen / 100)}, olan %${r2(s.olan / 100)}: ${s.karar === 'BIRAKTI' ? 'karşıda duran yok, kırılım yönünde' : 'karşıdan veriliyor, ters yönde'} ${L ? 'LONG' : 'SHORT'}. Stop %0,6; para ters yöne iterse ya da girip de fiyatı götüremezse hemen kapanır; giden işlem en çok 30 dakika tutulur.` })
      .then(r => { const ok = r?.ok === true; kirilimSon = { at: clock(), sym: s.sym, yon: s.yon, karar: s.karar, ok, neden: ok ? null : r?.reason || 'BILINMIYOR', detay: r?.detay ?? null, emreMs: sure.emreMs ?? null, gecikmeMs: clock() - s.gelis }; bump(ok ? 'kirilimGiris' : 'kirilimRed'); if (!ok) journal('KIRILIM_ACILMADI', s.sym, { side: s.yon, karar: s.karar, reason: kirilimSon.neden, detay: r?.detay ?? null }); return r; })
      .catch(e => { lastError = loopFailure(e, 'kirilim'); return null; }).finally(() => { kirilimCalisiyor = false; });
  }
  const kirilimDosya = dir ? path.join(dir, 'kirilim-karne.json') : null; if (kirilim) { try { kirilim.iceri(JSON.parse(fs.readFileSync(kirilimDosya, 'utf8'))); } catch {} kirilim.dinle(kirilimGeldi, kirilimDelindi); }
  function kirilimKaydet() { if (!kirilim || !kirilimDosya || !kirilim.kirli()) return false; try { fs.writeFileSync(kirilimDosya + '.tmp', JSON.stringify(kirilim.disari())); fs.renameSync(kirilimDosya + '.tmp', kirilimDosya); return true; } catch { return false; } }
  function superSonuc(ajan = 'SUPERPOZISYON') { // canlı net dolar: ortanca ve en iyi hariç toplam yan yana
    const a = (typeof brain.rows === 'function' ? brain.rows() : brain.all()).filter(x => x?.top3Agent === ajan && isNum(x.netUsd) && (!x.mode || x.mode === modeNow())).map(x => x.netUsd).sort((x, y) => x - y), t = a.reduce((x, y) => x + y, 0);
    return { n: a.length, kazanc: a.filter(x => x > 0).length, netUsd: r2(t), ortancaUsd: a.length ? r2(a[a.length >> 1]) : null, enIyiHaricUsd: a.length > 1 ? r2(t - a.at(-1)) : null };
  }
  let zirveSupurAt = 0;
  function superTik() {
    for (const l of lots.values()) if (l.superpoz) {
      if (l.superpoz.zirve && stillOpen(l) && typeof streamSnapshotOf === 'function') try { zirveBekcisi.izle({ lot: l, snap: streamSnapshotOf(l.sym), ordu: hilalStore.akinciOku(l.sym) }); } catch (e) { lastError = loopFailure(e, 'zirveIzle'); } // R2544.366: dokuz bekçi ilk saniyeden bakar
      superYonet(l).catch(e => { lastError = loopFailure(e, 'superYonet'); });
    }
    if (zirveArtik.size && clock() - zirveSupurAt >= 3000) { zirveSupurAt = clock(); for (const s of new Set([...zirveArtik.values()].map(x => x.l.sym))) zirveSupur(s).catch(() => null); }
    return superpoz.tik();
  }
  function zirveFarklar() { return (typeof brain.rows === 'function' ? brain.rows() : brain.all()).filter(x => isNum(x?.zirve?.tasimaFarkUsd) && (!x.mode || x.mode === modeNow())).map(x => x.zirve.tasimaFarkUsd); } // eskiden yeniye
  function zirveTasimaSonuc() { const h = zirveFarklar(), pay = zirveLib.zirvePay(h), a = [...h].sort((x, y) => x - y); return { n: a.length, pay, farkUsd: r2(a.reduce((x, y) => x + y, 0)), ortancaUsd: a.length ? r2(a[a.length >> 1]) : null }; }
  function hayaletUyan(sym) {
    const now = clock(); if (!cfg.hilalSaldiri || cfg.hayaletBirligi === false || now - hayaletUyanAt < hayaletLib.HAYALET.uyanMs) return false; hayaletUyanAt = now; bump('hayaletUyandi');
    setImmediate(() => {
      try { if ([...lots.values()].some(l => l.sym === sym && l.status === 'OPEN' && l.hilalSaldiri && stillOpen(l))) cemberNobet(); } catch (e) { lastError = loopFailure(e, 'hayaletNobet'); }
      if (!arenaTicking && timers.length && normalLotSayisi() < cfg.maxPositions) top3ArenaTick().catch(() => {});
    });
    return true;
  }
  function cemberNobet() {
    if (!cfg.hilalSaldiri || typeof streamSnapshotOf !== 'function') return 0; let yeni = 0;
    const acik = [...lots.values()].filter(l => l.status === 'OPEN' && l.hilalSaldiri && stillOpen(l)), ilk3 = lastUniverse.filter(isTop3Row).slice(0, 3);
    for (const u of [...ilk3, ...acik.filter(l => !ilk3.some(x => x.sym === l.sym)).map(l => ({ sym: l.sym }))]) {
      const snap = streamSnapshotOf(u.sym); if (!snap || snap.available === false) continue;
      const c = hilalStore.cemberIzle({ sym: u.sym, snap, frames: chartsBySym.get(u.sym)?.frames || null }), id = c?.sinyal?.id;
      if (id && cemberGorulen.get(u.sym) !== id) { cemberGorulen.set(u.sym, id); if (cemberGorulen.size > 30) cemberGorulen.delete(cemberGorulen.keys().next().value); yeni++; }
      zirveBekcisi.olc(u.sym, snap);
      for (const l of acik) if (l.sym === u.sym && !karsiTaarruz(l, snap)) bekciNobeti(l, snap);
    }
    if (yeni) { telemetry.cemberSinyal = (telemetry.cemberSinyal || 0) + yeni; if (!arenaTicking && timers.length) top3ArenaTick().catch(() => {}); }
    return yeni;
  }
  // R2544.357 SICAK TÜREV: karar anında hem piyasa çekirdeği hem Goxel aynı türev verisini bekliyordu (30 sn'de bayatlar, 7 istek, ~0,8 sn).
  // Top 3 için veri bayatlamadan (18 sn) arka planda tazelenir; tur başına en çok 1 coin, hiçbir kararı bekletmez.
  const turevDeneme = new Map();
  function turevIsit(syms) {
    if (typeof derivIsit !== 'function') return null;
    const t = clock();
    for (const k of turevDeneme.keys()) if (!syms.includes(k)) turevDeneme.delete(k);
    const sym = syms.filter(q => !(t - (turevDeneme.get(q) ?? -Infinity) < 18000)).sort((a, b) => (turevDeneme.get(a) || 0) - (turevDeneme.get(b) || 0))[0];
    if (!sym) return null;
    turevDeneme.set(sym, t); bump('turevIsitma');
    Promise.resolve().then(() => derivIsit(sym)).catch(() => bump('turevIsitmaHata'));
    return sym;
  }
  // R2544.357 SICAK GOXEL: defter + türev okuması (0,3-0,6 sn) karar anında beklenmesin. Aynı 5 dk kapanışına ait ve en çok 12 sn'lik
  // okuma kullanılır; yoksa eskisi gibi o anda okunur. Tur başına en çok 1 yeni okuma, coin başına 6 sn'de bir.
  const goxelSicak = new Map();
  function goxelIsit(syms) {
    if (typeof goxelCheck !== 'function') return;
    const t = clock(), kapanis = expectedFrameClose('5m', t);
    for (const k of [...goxelSicak.keys()]) if (!syms.includes(k) && !goxelSicak.get(k).bekliyor) goxelSicak.delete(k);
    const sira = syms.map(sym => ({ sym, h: goxelSicak.get(sym) })).filter(x => !x.h?.bekliyor && !(x.h && t - x.h.dene < 6000 && x.h.kapanis === kapanis))
      .sort((a, b) => (a.h?.dene || 0) - (b.h?.dene || 0))[0];
    if (!sira) return;
    const h = sira.h || {}; h.bekliyor = true; h.dene = t; goxelSicak.set(sira.sym, h);
    bump('goxelIsitma');
    Promise.resolve().then(() => goxelCheck(sira.sym, { at: t, reads: new Map(), fastScreen: true }))
      .then(v => { if (v) { h.val = v; h.at = t; h.okunan = kapanis; } h.kapanis = kapanis; }).catch(() => {}).finally(() => { h.bekliyor = false; });
  }
  // R2544.359 SICAK MUM: dakika kapanınca Top 3'ün yeni mumu, 8 sn'yi aşınca 1/3 dk örneği arka planda okunur; karar anında beklenmez.
  // Yalnız CANLI/TEST çalışırken ve işlem yeri boşken; coin başına tek istek, okunamazsa aralık uzar. Hiçbir kararı bekletmez, tazelik kuralını gevşetmez.
  const kareIsi = new Map();
  function kareIsit(syms) {
    if (typeof fetchFrames !== 'function') return 0;
    const t = clock(), kapanis = expectedFrameClose('1m', t); let n = 0;
    for (const k of [...kareIsi.keys()]) if (!syms.includes(k) && !kareIsi.get(k).bekliyor) kareIsi.delete(k);
    if (t - kapanis < HILAL_HIZ.kareKapanisMs) return 0;
    for (const sym of syms) {
      const h = kareIsi.get(sym) || { hata: 0 };
      if (h.bekliyor || t - (h.dene ?? -Infinity) < Math.min(8000, 1000 * (1 + h.hata))) continue;
      if (h.kapanis === kapanis && t - h.okunan < HILAL_HIZ.kareIsitMs) continue;
      h.bekliyor = true; h.dene = t; kareIsi.set(sym, h); n++; bump('kareIsitma');
      Promise.resolve().then(() => fetchFrames(sym, { eksik: true, kisaYasMs: HILAL_HIZ.kareIsitMs - 1000 })).then(f => {
        const bir = f?.['1m']?.at(-1)?.closeTime, o1 = f?.observations?.['1m']?.observedAt, o3 = f?.observations?.['3m']?.observedAt;
        if (isNum(bir) && bir >= kapanis && isNum(o1) && isNum(o3)) { h.kapanis = bir; h.okunan = Math.min(o1, o3); h.hata = 0; } else h.hata++;
      }).catch(() => { h.hata++; bump('kareIsitmaHata'); }).finally(() => { h.bekliyor = false; });
    }
    return n;
  }
  function kareNobet() {
    if (cfg.zirveOdak || cfg.yalnizKirilim || !cfg.hilalSaldiri || !enabledNow(cfg) || !armed() || normalLotSayisi() >= cfg.maxPositions) return 0;
    return kareIsit(lastUniverse.filter(isTop3Row).slice(0, 3).map(u => u.sym));
  }
  function goxelHazir(sym) {
    const h = goxelSicak.get(sym), t = clock();
    if (!h?.val || !(t >= h.at) || t - h.at > 12000 || h.okunan !== expectedFrameClose('5m', t)) return null;
    bump('goxelHazirKullanim'); return h.val;
  }
  // R2544.362: arena turunun İZLEME kısmı aynı coinin görüntüsünü 3-5 kez baştan hesaplıyordu. Yalnız izleme, yalnız aynı tur, en çok 100 ms.
  // Tetik onayı, emir ve açık işlem yolu bunu KULLANMAZ; onlar her seferinde streamSnapshotOf ile taze okur.
  const turGoz = new Map();
  function izlemeSnap(sym) {
    if (typeof streamSnapshotOf !== 'function') return null;
    const t = Date.now(), h = turGoz.get(sym); if (h && t >= h.t && t - h.t < 100) return h.s;
    const s = streamSnapshotOf(sym); turGoz.set(sym, { t: Date.now(), s }); return s;
  }
  async function top3ArenaTick() {
    const background = timers.length > 0; // Otomatik döngü JEV yanıtını beklemez.
    const radarEpoch=commanderEpoch,radarMode=modeNow();
    const submit=(args,bg)=>radarEpoch===commanderEpoch&&radarMode===modeNow()?radarSubmit(args,bg):false;
    if (arenaTicking) return { ok: true, skipped: true };
    arenaTicking = true; turGoz.clear();
    // R2544.319 TUR ÖLÇÜMÜ (yalnız ölçüm): 15.12 arena turu bir kez 21,2 sn gecikti; hangi bölümün sürdüğü bilinmiyordu.
    // Bölümler: karne (ölçüm tikleri), giris (geri çekilme + fren girişleri), arena (Top 3 inceleme; komutan ayrıca), roi (ROI AVCI + sonrası).
    const tur = { bas: clock(), son: clock(), parca: {}, komutan: 0 };
    const turNokta = ad => { const t = clock(); tur.parca[ad] = (tur.parca[ad] || 0) + Math.max(0, t - tur.son); tur.son = t; };
    try {
      cfg = readConfig(root);
      const now = clock();
      top3ArenaState.lastTickAt = now;
      // R296: bounded local observations for EVERY radar coin, not only a winning candidate.
      // No REST/model call, no new timer, no entry condition. Existing arena tick supplies cadence.
      if (typeof streamSnapshotOf === 'function') for (const u of lastUniverse.slice(0,64)) {
        try { kartalGoz({symbol:u.sym,now:clock(),rank:u.rank,tier:u.tier,stream:streamSnapshotOf(u.sym)}); } catch {}
      }
      // R2544.353: Hilal'de karne ölçümleri (yalnız kayıt) saldırı döngüsünü bekletmez; 22.12'de bir tur 11,2 sn kilitlendi. Tek uçuş korunur.
      const karneArkada = background && cfg.hilalSaldiri;
      const karneIsi = async () => {
        try { await erkenKarneTick(now); } catch {} // R2544.272
        try { await cikisGolgeTick(now); } catch {} // R2544.308 G/F
        if (karneArkada) { try { await frenKarneTick(now); } catch {} try { await karaKutuTick(now); } catch {} try { await gcKarneTick(now); } catch {} }
      };
      if (!karneArkada) await karneIsi();
      else if (!karneCalisiyor353) { karneCalisiyor353 = true; karneIsi().finally(() => { karneCalisiyor353 = false; }); }
      turNokta('karne');
      try { await geriCekilmeTick(now); } catch (e) { lastError = 'spGeriCekilme: ' + String(e?.message || e).slice(0, 80); } // R2544.273
      try { await frenTick(now); } catch (e) { lastError = 'spFren: ' + String(e?.message || e).slice(0, 80); } // R2544.313
      turNokta('giris');
      if (!karneArkada) {
      try { await frenKarneTick(now); } catch {} // R2544.313
      try { await karaKutuTick(now); } catch {} // R2544.314
      try { await gcKarneTick(now); } catch {} // R2544.273
      }
      if (!tetikGolge.calisiyor) { tetikGolge.calisiyor = true; tetikGolgeTick(now).catch(() => {}).finally(() => { tetikGolge.calisiyor = false; }); } // R2544.318: arena turunu bekletmez
      turNokta('karne');

      if (lots.size && typeof streamSnapshotOf === 'function') {
        for (const l of [...lots.values()]) {
          if (l.status !== 'OPEN') continue;
          refreshReview(l,clock());
          const lSnap = streamSnapshotOf(l.sym);
          if (lSnap?.bid>0 && lSnap.ask>=lSnap.bid) {
            const prevLast = l.quoteEvidence?.last;
            const sameSeenWs = Boolean(prevLast && Number.isSafeInteger(lSnap.bookAsOf) && prevLast.exchangeAt === lSnap.bookAsOf && (lSnap.bookUpdateId ?? null) === (prevLast.updateId ?? null));
            if (sameSeenWs) {
              ensureQuoteDiag(l).alreadySeenSkips = (ensureQuoteDiag(l).alreadySeenSkips || 0) + 1;
            } else {
              onPrice(l.sym,lSnap.bid,lSnap.ask,clock(),{symbol:lSnap.symbol,exchangeAt:lSnap.bookAsOf,
                receivedAt:lSnap.bookReceivedAt,updateId:lSnap.bookUpdateId,source:'WS_BOOK',origin:'arena'});
            }
          }
          if(!cfg.hilalSaldiri&&cfg.jevEnabled&&timers.length&&typeof jevManage==='function'&&previewReview(l).trig.urgent)scheduleReview();
        }
        if (!managing && typeof transport?.placeRunnerStop === 'function') {
          managing = true;
          try {
            for (const l of [...lots.values()]) {
              if (l.status !== 'OPEN') continue;
              if (l.top6Model && top6SureDoldu(l, clock())) { await closeLot(l, 'TOP6_SURE').catch(() => null); continue; } // R2544.320
              if (!currentPositionPrice(l,clock())) continue;
              if (shouldEmergencyBreachStop(l, clock())) {
                telemetry.markLagShields++;
                await closeLot(l, 'STOP').catch(() => null);
                continue;
              }
              if(l.entryBasisVerified===false||tamMarjCalisan.has(l.id))continue;
              if (l.top6Model) { await top6Yonet(l).catch(e => { lastError = 'spTop6: ' + String(e?.message || e).slice(0, 80); }); continue; } // R2544.320
              if (l.superpoz) { await superYonet(l).catch(e => { lastError = 'spSuper: ' + String(e?.message || e).slice(0, 80); }); continue; } // R2544.365
              const zirve353 = (cfg.hilalSaldiri || l.hilalSaldiri) && typeof streamSnapshotOf === 'function' ? islemdenZirvePct(l, streamSnapshotOf(l.sym)?._recentTrades30s) : null; // R2544.353
              if (zirve353 && zirve353.pct > (l.bestPct || 0)) { l.bestPct = zirve353.pct; l.bestPx = zirve353.px; telemetry.islemdenZirve = (telemetry.islemdenZirve || 0) + 1; }
              if (erkenIptalGerekli(l, clock())) { await closeLot(l, 'ERKEN_IPTAL').catch(() => null); continue; } // R2544.272
              const bestRNow = l.slPct > 0 ? (l.bestPct || 0) / l.slPct : 0;
              const curRNow = l.slPct > 0 ? (l.curPct || 0) / l.slPct : 0;
              const autoTargetR = l.top3Arena ? TOP3_TRAIL.autoPartialAtR : TRAIL.autoPartialAtR;
              const pgArenaLoop = !l.partialDone && bestRNow >= 0.95
                ? computeAdaptiveProfitGuard({ lot: l, runtime: lotRuntime.get(l.id) || null, snap: typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null, now })
                : null;
              if (l.roiAvci) { await roiYonet(l).catch(e => { lastError = 'spRoiAvci: ' + String(e?.message || e).slice(0, 80); }); continue; } // R2544.315
              if (erkenKismiAcik() && erkenKismiGerekli(l)) await partialTakeProfit(l, 'ERKEN_KISMI_KAR').catch(() => null); // R2544.327/328 B
              if ((cfg.hilalSaldiri || l.hilalSaldiri) && !nefesVar(l) && !l.partialDone && l.stopPhase === 'KORUMA' && bestRNow >= 0.38 && (bestRNow - curRNow) >= 0.13) {
                const hSnapLoop = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(l.sym) : null;
                const hQuick = hilalLib.evaluateHilalPosition({
                  lot: l, snap: hSnapLoop, profitGuard: pgArenaLoop,
                  beFeeBuf: TRAIL.beFeeBuf, beSlFrac: TRAIL.beSlFrac, curRoomPct: TRAIL.curRoomPct, now
                });
                if (hQuick.action === 'LOCK_FEE_BE' && numOrNull(hQuick.wantStopPx) !== null) {
                  const mvH = await moveStop(l, hQuick.wantStopPx, 'BASABAS', 'HILAL_KAR_KALKANI_BE').catch(() => null);
                  if (mvH?.ok) hilalStore.recordManage('LOCK_FEE_BE', { sym: l.sym, side: l.side });
                }
              }
              if (!l.partialDone && (bestRNow >= autoTargetR || (pgArenaLoop?.velocityDecayStall === true && curRNow >= 0.55))) {
                await partialTakeProfit(l, pgArenaLoop?.velocityDecayStall ? 'HIZ_TUKENISI_KISMI_KAR' : 'OTO_KISMI_KAR').catch(() => null);
              }
              if (now - (l.lastMoveAt || 0) >= TRAIL.moveCoolMs) {
                const d = desiredTrail(l);
                if (d) await trailMove(l, d, 'KAR_TAKIP').catch(() => null);
              }
            }
          } finally { releaseReview(); }
        }
      }

      const licBlock = entryLicenseBlock();
      if (licBlock) return { ok: true, skipped: true, reason: licBlock };
      if (!cfg.enabled) return { ok: true, skipped: true };
      const liveSnap = typeof liveTop3Of === 'function' ? liveTop3Of(cfg) : null;
      top3ArenaState.geriDonus = liveSnap?.geriDonus ?? null; geriSecim = cfg.geriDonus === true ? liveSnap?.geriDonus?.secim ?? null : null; // R2544.368
      if (geriSecim) { if (typeof warmSymbol === 'function') try { warmSymbol(geriSecim.sym, { localL2: false }); } catch {} geriTik(); } // beklemez
      if (Array.isArray(liveSnap?.top3) && liveSnap.top3.length) {
        top3ArenaState.leaderboardSource = liveSnap.source || 'BINANCE_WS_TICKER_ARR_1S';
        top3ArenaState.leaderboardAgeMs = finite(liveSnap.ageMs);
        const existingBySym = new Map(lastUniverse.map(x => [x.sym, x]));
        const liveSyms = new Set();
        const syncedTop3 = liveSnap.top3
          .filter(it => /^[A-Z0-9]{1,28}USDT$/.test(String(it?.symbol || '').toUpperCase()))
          .map((it, idx) => {
          const sym = String(it?.symbol || '').toUpperCase();
          liveSyms.add(sym);
          const prev = existingBySym.get(sym) || {};
          return {
            ...prev,
            sym,
            tier: 'TOP6',
            rank: finite(it?.rank) ?? (idx + 1),
            chg24: finite(it?.priceChangePercent) !== null ? r2(Number(it.priceChangePercent)) : (prev.chg24 ?? null),
            high24: finite(it?.highPrice) ?? prev.high24 ?? null,
            low24: finite(it?.lowPrice) ?? prev.low24 ?? null,
            volM: finite(it?.quoteVolume) !== null ? r2(Number(it.quoteVolume) / 1e6) : (prev.volM ?? null),
            velocity: prev.velocity ?? 0,
            approach: 'TOP3_LIDER',
            spreadBps: prev.spreadBps ?? null,
            setup: prev.setup ?? null,
            side: prev.side ?? null,
            formations: prev.formations ?? 0,
            skipReason: (prev.skipReason === 'HILAL_TOP3_ODAK' || prev.skipReason === 'SPARTACUS_TRIGGER_CHANGED') ? null : (prev.skipReason ?? null)
          };
        });
        let demoteRank = 4;
        const rest = lastUniverse
          .filter(x => !liveSyms.has(x.sym))
          .map(x => (x.tier === 'TOP6' && (finite(x.rank) ?? 99) <= 3)
            ? { ...x, rank: demoteRank++, approach: 'TOP6_LIDER' }
            : x);
        lastUniverse = [...syncedTop3, ...rest].slice(0, 16);
      } else if ((!lastUniverse.length || (now - lastTop3UniAt >= 15000 && !scanning)) && typeof fetchUniverse === 'function') {
        lastTop3UniAt = now;
        try {
          const uni = await fetchUniverse(cfg);
          const list = (Array.isArray(uni) ? uni : []).slice(0, 16);
          if (list.length) {
            if (lastError && /^(?:fetchUniverse|top3ArenaTick)\b/i.test(lastError)) lastError = null;
            lastUniverse = list.map((it, idx) => {
              const tier = it?.tier || (idx < 6 ? 'TOP6' : (idx < 12 ? 'ADAY' : 'VOLATIL'));
              const rank = finite(it?.rank) ?? (idx + 1);
              return {
                sym: String(it?.symbol || it || '').toUpperCase(),
                tier,
                rank,
                chg24: finite(it?.priceChangePercent) !== null ? r2(Number(it.priceChangePercent)) : null,
                high24: finite(it?.highPrice), low24: finite(it?.lowPrice),
                volM: finite(it?.quoteVolume) !== null ? r2(Number(it.quoteVolume) / 1e6) : null,
                velocity: finite(it?.velocity) ?? 0,
                approach: it?.approach || (tier === 'TOP6' ? (rank <= 3 ? 'TOP3_LIDER' : 'TOP6_LIDER') : null),
                spreadBps: null, setup: null, side: null, formations: 0, skipReason: null
              };
            });
          }
        } catch {}
      }

      const top3Rows = lastUniverse.filter(isTop3Row).slice(0, 3);
      // R2544.362: her sızan coine bir takım bağlı. Takımlar Top 3 ordusunun yanında savaşır; Top 3'ün yeri azalmaz.
      const top3Set = new Set(top3Rows.map(u => u.sym));
      const sizmaRows = cfg.hilalSaldiri && cfg.sizmaBirligi !== false ? (Array.isArray(liveSnap?.sizma?.hedefler) ? liveSnap.sizma.hedefler : []).filter(h => !top3Set.has(h.sym)).slice(0, sizmaLib.SIZMA.takim).map(sizmaLib.sizmaSatiri).filter(isSizmaRow) : [];
      const savasRows = [...top3Rows, ...sizmaRows];
      // R2544.367 YAZGI: önümüzdeki 20 dakikanın yazılı olayları. Coinin akışı önceden açılır; ordu bu satırları okumaz, yalnız mevzi ve bekçiler kullanır.
      yazgiOlay = new Map((cfg.hilalSaldiri && cfg.yazgi !== false && Array.isArray(liveSnap?.yazgi?.olaylar) ? liveSnap.yazgi.olaylar : []).filter(o => o.yon && o.dk <= yazgiLib.YAZGI.isinmaDk && /^[A-Z0-9]{1,28}USDT$/.test(o.sym)).reverse().map(o => [o.sym, o])); // ters sıra: coinin en yakın olayı kalır
      const yazgiRows = [...yazgiOlay.values()].reverse().filter(o => !savasRows.some(u => u.sym === o.sym)).slice(0, yazgiLib.YAZGI.takim);
      hayaletSaha = new Set(cfg.hilalSaldiri && cfg.hayaletBirligi !== false ? [...savasRows.map(u => u.sym), ...yazgiRows.map(o => o.sym), ...[...lots.values()].filter(stillOpen).map(l => l.sym)] : []); // R2544.364
      // Varışı yakın sızana hemen vurulur; uzaktaki takım önce 2 dk'lık akışı yayından toplar (borsaya ek istek yok). Borsa istek payı %70'i geçerse Top 3'e yol verilir.
      const agDolu = (() => { try { const y = typeof agYuku === 'function' ? agYuku() : null; return isNum(y) && y > 0.7; } catch { return false; } })();
      const akisHazir = s => { const w = izlemeSnap(s)?.orderFlow?.windows?.['120s']; return isNum(w?.coverageMs) && w.coverageMs >= 96000 && w.trades >= 5; };
      const hazirSet = new Set(agDolu ? [] : sizmaRows.filter(u => u.sizma.sicak || akisHazir(u.sym)).map(u => u.sym)), sizmaHazir = u => hazirSet.has(u.sym);
      const okunanRows = [...top3Rows, ...sizmaRows.filter(sizmaHazir)];
      if (typeof warmSymbol === 'function') {
        const atesWarmSyms = (Array.isArray(liveSnap?.atesleme?.aktif) ? liveSnap.atesleme.aktif : [])
          .slice(0, 10).map(x => String(x?.sym || '').toUpperCase()).filter(s => /^[A-Z0-9]{1,28}USDT$/.test(s));
        const allRadarSyms = [...new Set([...(geriSecim ? [geriSecim.sym] : []), ...yazgiRows.map(o => o.sym), ...sizmaRows.map(u => u.sym), ...lastUniverse.map(u => u.sym).filter(s => /^[A-Z0-9]{1,28}USDT$/.test(s)), ...atesWarmSyms])];
        const openSyms = [...lots.values()].filter(stillOpen).map(l => l.sym);
        const protSyms = [...new Set([...openSyms, ...allRadarSyms])];
        if (top3Rows.length) {
          top3Rows.forEach((u, i) => {
            try { warmSymbol(u.sym, i === 0 ? { localL2: true, activeCandidate: true, top3Arena: true, batchSymbols: allRadarSyms, protectedSymbols: protSyms } : { localL2: true, activeCandidate: true, top3Arena: true }); } catch {}
          });
        }
        sizmaRows.forEach((u, i) => { try { warmSymbol(u.sym, i === 0 ? { localL2: true, activeCandidate: true, top3Arena: true } : { localL2: false }); } catch {} }); // R2544.362: derin defter en yakın sızana
        yazgiRows.forEach(o => { try { warmSymbol(o.sym, { localL2: false }); } catch {} }); // R2544.367
        if (!top3Rows.length && allRadarSyms.length) {
          try { warmSymbol(allRadarSyms[0], { localL2: false, batchSymbols: allRadarSyms, protectedSymbols: protSyms }); } catch {}
        }
      }

      const arenaSummaries = [];
      let dispatched = null;
      const canDispatch = !cfg.zirveOdak && !cfg.yalnizKirilim && (cfg.commanderScan || cfg.hilalSaldiri) && (cfg.jevEnabled || cfg.hilalSaldiri) && enabledNow(cfg) && armed()
        && !commanderBusy && !scanning && !hasCommanderPending() && normalLotSayisi() < cfg.maxPositions;
      let hilalWarmedBg = false;
      if (cfg.hilalSaldiri && enabledNow(cfg) && armed()) { turevIsit(okunanRows.map(u => u.sym)); if (canDispatch) goxelIsit([...top3Rows, ...sizmaRows.filter(u => u.sizma.sicak && !agDolu)].map(u => u.sym)); } // R2544.357: beklemez

      if (cfg.hilalSaldiri && typeof streamSnapshotOf === 'function') for (const u of [...savasRows, ...yazgiRows]) { // R2544.367 bekçiler yazgı coinini de tanır // R2544.353 akıncılar her turda oy yazar, eski oyları canlı fiyatla sonuçlanır
        if (typeof mumIste === 'function') try { mumIste(u.sym); } catch {} // R2544.361: Top 3'ün mumu canlı yayından akar
        try { const sn = izlemeSnap(u.sym); if (sn) hilalStore.akinciIzle({ sym: u.sym, snap: sn, frames: chartsBySym.get(u.sym)?.frames || null, chart: chartsBySym.get(u.sym)?.humanChart || null, deriv: derivCache.get(u.sym)?.val || null, kartalGoz: kartalGoz({ symbol: u.sym, now: clock(), stream: sn }) }); } catch {}
      }
      // R2544.353: üç coinin mumları sırayla değil BİRLİKTE ısınır; en çok 2,5 sn beklenir, gecikirse eldeki mumla devam edilir (tazelik kapıları incelemede aynen çalışır)
      if (cfg.hilalSaldiri && canDispatch && typeof fetchFrames === 'function') await Promise.all(okunanRows.map(u => {
        const c = chartsBySym.get(u.sym), kapanis = expectedFrameClose('5m', now), sn = izlemeSnap(u.sym);
        if (!sn || sn.available === false || (c?.frames && now - (c.at || 0) <= 25000 && c.closed5mAt === kapanis)) return null;
        return sureli((async () => {
          const f = await fetchFrames(u.sym).catch(() => null); if (!f) return;
          const mid = sn.bid > 0 && sn.ask >= sn.bid ? (sn.bid + sn.ask) / 2 : finite(sn.bid ?? sn.lastPrice);
          const e = evaluateCandidate({ sym: u.sym, frames: f, ticker: { symbol: u.sym, priceChangePercent: u.chg24, lastPrice: mid }, cfg, now });
          if (e?.humanChart) chartsBySym.set(u.sym, { sym: u.sym, at: now, closed5mAt: kapanis, tier: u.tier, rank: u.rank, side: null, setup: null, skipReason: null, humanChart: e.humanChart, frames: f, derivatives: derivCache.get(u.sym)?.val || null, micro: null, liq: null });
        })(), 2500);
      }));
      // R2544.355: tur başına tek saldırı çıkar; taze çember hükmü olan coin önce okunur ki darbenin karşılığı sırada beklemesin
      // R2544.362: sonra varışına ≤10 dk kalan sızan, sonra Top 3, sonra diğer sızanlar
      const cemberTaze = u => cfg.hilalSaldiri && (hilalStore.akinciOku(u.sym)?.karinca?.cember?.sinyal || hilalStore.hayaletOku(u.sym)?.sinyal) ? 0 : u.sizma ? (u.sizma.sicak ? 1 : 3) : 2;
      for (const uRow of [...savasRows].sort((a, b) => cemberTaze(a) - cemberTaze(b))) {
        const sym = uRow.sym, tRow = uRow.sizma ? extraRadarRow(uRow) : uRow;
        let snap = typeof streamSnapshotOf === 'function' ? streamSnapshotOf(sym) : null;
        const close5mNow = expectedFrameClose('5m', now);
        let cachedChart = chartsBySym.get(sym);
        if ((!cachedChart || !cachedChart.frames || (!(cfg.hilalSaldiri && canDispatch && now - (cachedChart.at || 0) <= 90000) && (now - (cachedChart.at || 0) > 25000 || cachedChart.closed5mAt !== close5mNow)))
          && (canDispatch || (cfg.hilalSaldiri && !hilalWarmedBg)) && !dispatched && snap && snap.available !== false && typeof fetchFrames === 'function') {
          if (cfg.hilalSaldiri && !canDispatch) hilalWarmedBg = true;
          const warmFrames = await fetchFrames(sym).catch(() => null);
          if (warmFrames) {
            const warmMid = snap.bid > 0 && snap.ask >= snap.bid ? (snap.bid + snap.ask) / 2 : finite(snap.bid ?? snap.lastPrice);
            const warmEv = evaluateCandidate({ sym, frames: warmFrames, ticker: { symbol: sym, priceChangePercent: uRow.chg24, lastPrice: warmMid }, cfg, now });
            if (warmEv?.humanChart) {
              cachedChart = {
                sym, at: now, closed5mAt: close5mNow, tier: uRow.tier, rank: uRow.rank, side: null, setup: null, skipReason: null,
                humanChart: warmEv.humanChart, frames: warmFrames, derivatives: derivCache.get(sym)?.val || null, micro: null, liq: null
              };
              chartsBySym.set(sym, cachedChart);
            }
          }
        }
        const deriv = derivCache.get(sym)?.val || null;
        if(typeof streamSnapshotOf==='function')snap=streamSnapshotOf(sym);
        let sig = cfg.hilalSaldiri ? hilalLib.cemberTetik({ sym, uRow: tRow, snap, cfg, akinci: hilalStore.akinciOku(sym), now: clock() }) : null; // R2544.355
        if (cfg.hilalSaldiri && !sig?.triggered) sig = hilalLib.hayaletTetik({ sym, uRow: tRow, snap, cfg, akinci: hilalStore.akinciOku(sym), now: clock() }); // R2544.364
        if (!sig?.triggered) sig = evaluateTop3ArenaSignal({sym,uRow:tRow,snap,deriv,humanChart:cachedChart?.humanChart||null,frames:cachedChart?.frames||null,cfg,now:clock()});
        if (!sig.triggered && cfg.hilalSaldiri) {
          const hSig = hilalLib.quickRadarTrigger({ sym, uRow: tRow, snap, deriv, humanChart: cachedChart?.humanChart || null, frames: cachedChart?.frames || null, cfg, akinci: hilalStore.akinciOku(sym), now: clock() });
          if (hSig.triggered) sig = hSig;
        }
        arenaSummaries.push({
          sym, rank: uRow.rank, chg24: uRow.chg24, triggered: sig.triggered, score: sig.score,
          side: sig.side, agent: sig.agent, trigger: sig.trigger, summaryTr: sig.summaryTr
        });
        if (!canDispatch || dispatched || !sig.triggered) continue;
        if (uRow.sizma && (sig.side !== 'LONG' || !sizmaHazir(uRow))) { bump(sig.side !== 'LONG' ? 'sizmaTersYon' : agDolu ? 'sizmaAgYolVerdi' : 'sizmaMevzi'); continue; } // R2544.362
        if (hasOpen(sym) || symbolBusy(sym)) continue;
        const cdArena = symbolCooldownInfo(sym, sig.side, true, now);
        if (cdArena.lastAt > 0 && now - cdArena.lastAt < cdArena.cdMs) {
          if (cdArena.chop) { uRow.skipReason = 'TESTERE_SOGUMA'; telemetry.chopCooldownSkips++; }
          continue;
        }
        const curMid = snap?.bid > 0 && snap?.ask >= snap.bid ? (snap.bid + snap.ask) / 2 : null;
        if (isDuplicateArenaTrigger(sym, sig, curMid, now)) continue;

        const [book, frames] = await Promise.all([
          canliDefter(sym) ?? (typeof fetchBook === 'function' ? fetchBook(sym, { fresh: true }).catch(() => null) : curMid ? { bid: snap.bid, ask: snap.ask, receivedAt: now, exchangeAt: snap.asOf ?? now } : null),
          (cachedChart?.frames && now - (cachedChart.at || 0) <= 5000)
          ? cachedChart.frames
          : (typeof fetchFrames === 'function' ? fetchFrames(sym).catch(() => null) : null)
        ]);
        if (!book || !frames) continue;
        const livePx = book.bid > 0 && book.ask >= book.bid ? (book.bid + book.ask) / 2 : curMid;
        const ev = evaluateCandidate({ sym, frames, ticker: { symbol: sym, priceChangePercent: uRow.chg24, lastPrice: livePx }, cfg, now });
        if (!ev?.humanChart) continue;
        const freshDeriv = deriv || (typeof derivativesOf === 'function' ? await derivativesOf(sym).catch(() => null) : null);
        const confirmedSig=await confirmRadar({sym,uRow:tRow,deriv:freshDeriv,humanChart:ev.humanChart,frames,cfg,akinci:cfg.hilalSaldiri?hilalStore.akinciOku(sym):null},streamSnapshotOf,clock,telemetry);
        const mismatch = cfg.hilalSaldiri
          ? (confirmedSig.triggered && confirmedSig.side !== sig.side)
          : (confirmedSig.triggered && configuredSignalMismatch(sig,confirmedSig));
        if(mismatch){
          const k=confirmedSig.side!==sig.side?'radarYonDegisti':'radarAjanDegisti';
          telemetry[k]=(telemetry[k]||0)+1;continue;
        }
        arenaSummaries[arenaSummaries.length - 1] = {
          sym, rank: uRow.rank, chg24: uRow.chg24, triggered: confirmedSig.triggered, score: confirmedSig.score,
          side: confirmedSig.side, agent: confirmedSig.agent, trigger: confirmedSig.trigger, summaryTr: confirmedSig.summaryTr
        };
        if (!confirmedSig.triggered) continue;
        const liq = !cfg.hilalSaldiri && typeof liquidationsOf === 'function' ? await liquidationsOf(sym, livePx).catch(() => null) : null; // R2544.353: Hilal incelemesi tasfiyeyi kendisi okur
        telemetry.top3Triggers++;
        top3ArenaState.triggersFired++;
        const tKom = clock();
        const ok = await submit({ sym, uRow, ev, frames, book, candidateAt: now, deriv: freshDeriv, liq, top3Arena: true, arenaSignal: confirmedSig },background);
        tur.komutan += Math.max(0, clock() - tKom); // R2544.319
        if (ok) dispatched = sym;
        if (ok && uRow.sizma) bump('sizmaInceleme'); // R2544.362
      }
      top3ArenaState.sizma = sizmaRows.map(u => { const o = hilalStore.orduOku(u.sym); return { sym: u.sym, rank: u.rank, chg24: u.chg24, ...u.sizma, ordu: o ? { side: o.side ?? null, net: o.net ?? null, n: o.n ?? 0, guclu: o.guclu === true } : null, sinyal: arenaSummaries.find(x => x.sym === u.sym && x.triggered)?.side ?? null, neden: u.skipReason }; }); // R2544.362
      top3ArenaState.sizmaKarne = liveSnap?.sizma?.karne ?? null;
      top3ArenaState.yazgi = liveSnap?.yazgi ?? null; // R2544.367
      top3ArenaState.activeTop3 = arenaSummaries.filter(x => !sizmaRows.some(u => u.sym === x.sym)).sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
      try {
        hilalStore.updateTop3Battle({
          top3Rows,
          snapOf: s => izlemeSnap(s),
          chartOf: s => chartsBySym.get(s) || null,
          derivOf: s => derivCache.get(s)?.val || null,
          kartalOf: (s, sn, fr, dv) => { try { return kartalGoz({ symbol: s, now: clock(), stream: sn, frames: fr, deriv: dv }); } catch { return null; } },
          openLots: [...lots.values()],
          cfg,
          now: clock()
        });
      } catch {}

      turNokta('arena');
      // R2544.316: hafif event-loop gecikme ölçümü (ek zamanlayıcı yok; mevcut 2,5 sn arena turu üzerinden)
      if (lastArenaLoopProbeAt > 0 && now >= lastArenaLoopProbeAt) {
        const drift = Math.max(0, now - lastArenaLoopProbeAt - 2500);
        if (drift < 60000) {
          telemetry.eventLoopLagMs = drift;
          telemetry.eventLoopLagMaxMs = Math.max(telemetry.eventLoopLagMaxMs || 0, drift);
        }
      }
      lastArenaLoopProbeAt = now;
      // R2544.316 ROI AVCI — Top 6'da aşırı gerilme → 15 dk tepe/dip süpürmesi → geri yutma + akış dönüşü. Durum makinesi her turda
      // çalışır (süpürme kaçmasın); iki fazlı mühür sayesinde JEV öncesi veri/meşguliyet düşüşleri sinyali 20 dk kilitlemez.
      if (!cfg.hilalSaldiri && cfg.roiAvci && typeof streamSnapshotOf === 'function' && typeof fetchFrames === 'function') {
        const roiRows = lastUniverse.filter(u => u && u.tier === 'TOP6' && (finite(u.rank) ?? 99) <= (cfg.hilalSaldiri ? 3 : 6) && /^[A-Z0-9]{1,28}USDT$/.test(u.sym)).slice(0, cfg.hilalSaldiri ? 3 : 6);
        const roiGuncel = f => Array.isArray(f?.['1m']) && f['1m'].at(-1)?.closeTime === expectedFrameClose('1m', now);
        const roiFrames = await Promise.all(roiRows.map(async u => {
          const c = chartsBySym.get(u.sym)?.frames, r = roiKareOnbellek.get(u.sym);
          if (roiGuncel(c)) return c;
          if(r&&roiGuncel(r.frames))return r.frames;
          if(!roiWarming.has(u.sym)){
            const epoch=commanderEpoch;
            const job=Promise.resolve().then(()=>fetchFrames(u.sym)).then(fr=>{
              if(fr&&epoch===commanderEpoch){
                roiKareOnbellek.set(u.sym,{at:clock(),frames:fr});
                if(roiKareOnbellek.size>24)roiKareOnbellek.delete(roiKareOnbellek.keys().next().value);
              }
              return fr;
            }).catch(()=>null).finally(()=>roiWarming.delete(u.sym));
            roiWarming.set(u.sym,job);
          }
          // Do not pause the entire periodic radar for the slowest of six feeds.
          if(background){telemetry.roiKareBekledi=(telemetry.roiKareBekledi||0)+1;return null}
          return await roiWarming.get(u.sym);
        }));
        const roiOzet = [];
        for (let i = 0; i < roiRows.length; i++) {
          const u = roiRows[i], fr = roiFrames[i], snapR = streamSnapshotOf(u.sym);
          if(background&&!fr){roiOzet.push({sym:u.sym,rank:u.rank,durum:'KARE_BEKLENIYOR'});continue}
          let midR = snapR?.bid > 0 && snapR?.ask >= snapR.bid ? (snapR.bid + snapR.ask) / 2 : null;
          if (midR === null && snapR && (finite(snapR.cvdTrades120s) > 0 || snapR.orderFlow)) {
            const bboMid = await bboKurtar(u.sym, now, snapR?.eventLagMs, null);
            if (bboMid?.ok) midR = (bboMid.quote.bid + bboMid.quote.ask) / 2;
          }
          let st = roiAvciState.get(u.sym);
          if (!st) { st = {}; roiAvciState.set(u.sym, st); }
          const k1Base = Array.isArray(fr?.['1m']) ? fr['1m'] : null;
          const forming1 = fr?.observations?.['1m']?.forming;
          const k1WithForming = k1Base && forming1 && isNum(forming1.closeTime) && forming1.closeTime >= now && k1Base.at(-1)?.openTime !== forming1.openTime
            ? [...k1Base, forming1] : k1Base;
          const tahminiYon = st.supurme?.yon || (midR > 0 && k1Base && k1Base.length >= 60 ? (midR >= k1Base[k1Base.length - 60].open ? 'SHORT' : 'LONG') : null);
          let sigR = roiAvciLib.tetikDegerlendir(st, { sym: u.sym, now, mid: midR, k1: k1WithForming, k5: fr?.['5m'], snap: snapR, stopAt: sonStopAtOf(u.sym, tahminiYon) });
          if (sigR.triggered) {
            telemetry.roiAvciTetik = (telemetry.roiAvciTetik || 0) + 1;
            roiHuni.benzersizAday = (roiHuni.benzersizAday || 0) + 1;
            journal('SPARTACUS_ROI_TETIK', u.sym, { side: sigR.side, sweepId: sigR.sweepId, roi: sigR.roi, canDispatch, mode: modeNow() });
          } else if (st.sonSinyal && !st.supurme?.atildi) {
            const taze = roiAvciLib.tetikTaze(st, now, midR); // mühürlenmemiş tetik 45 sn sabit ömür içinde, fiyat bozulmadıysa her turda yeniden denenir
            if (taze) sigR = taze;
          }
          roiOzet.push({ sym: u.sym, rank: u.rank, durum: sigR.triggered ? 'TETIK' : sigR.durum, side: sigR.side || st.supurme?.yon || null,
            a60: st.supurme ? r4(st.supurme.a60) : null, summaryTr: sigR.summaryTr || null });
          if (!sigR.triggered || !canDispatch || dispatched || hasOpen(u.sym) || symbolBusy(u.sym)) continue;
          const cdR = symbolCooldownInfo(u.sym, sigR.side, true, now);
          if (cdR.lastAt > 0 && now - cdR.lastAt < cdR.cdMs) { u.skipReason = 'ROI_SOGUMA'; continue; }
          if (isDuplicateArenaTrigger(u.sym, sigR, midR, now)) continue;
          const bookR = typeof fetchBook === 'function' ? await fetchBook(u.sym, { fresh: true }).catch(() => null)
            : (midR ? { bid: snapR.bid, ask: snapR.ask, bq: 1, aq: 1, receivedAt: now, exchangeAt: snapR.asOf ?? now } : null);
          if (!bookR || !fr) { roiHuni.veriReddi = (roiHuni.veriReddi || 0) + 1; continue; }
          const livePxR = bookR.bid > 0 && bookR.ask >= bookR.bid ? (bookR.bid + bookR.ask) / 2 : midR;
          const evR = evaluateCandidate({ sym: u.sym, frames: fr, ticker: { symbol: u.sym, priceChangePercent: u.chg24, lastPrice: livePxR }, cfg, now });
          if (!evR?.humanChart) { u.skipReason = 'SPARTACUS_CHART_NOT_CURRENT'; roiHuni.veriReddi = (roiHuni.veriReddi || 0) + 1; continue; }
          const derivR = derivCache.get(u.sym)?.val || (typeof derivativesOf === 'function' ? await derivativesOf(u.sym).catch(() => null) : null);
          const liqR = typeof liquidationsOf === 'function' ? await liquidationsOf(u.sym, livePxR).catch(() => null) : null;
          telemetry.top3Triggers++;
          top3ArenaState.triggersFired++;
          const okR = await submit({ sym: u.sym, uRow: u, ev: evR, frames: fr, book: bookR, candidateAt: now, deriv: derivR, liq: liqR, top3Arena: true, arenaSignal: sigR },background);
          if (okR) dispatched = u.sym;
        }
        top3ArenaState.roiAvci = roiOzet;
      }
      // R2544.325 ATEŞLEME AJANLARI: canlı tüm-coin akışından gelen ATEŞ / İKİNCİ DALGA tespitleri JEV'e gerekçeli aday olarak gider (tespit başına
      // bir JEV kararı). Normal lot sınırı yerine kendi kapısı: en çok 1 ATEŞLEME lotu + boşta bakiye. KIVILCIM yalnız takip: akışı ısıtılır.
      const atesDurum = liveSnap?.atesleme || null;
      top3ArenaState.atesleme = atesDurum;
      if (!cfg.hilalSaldiri && cfg.atesleme !== false && atesDurum && Array.isArray(atesDurum.aktif) && typeof streamSnapshotOf === 'function' && typeof fetchFrames === 'function') {
        if (typeof warmSymbol === 'function') {
          for (const t of atesDurum.aktif.slice(0, 4)) { try { warmSymbol(t.sym, { localL2: true, activeCandidate: true, top3Arena: true }); } catch {} }
        }
        const atesCanDispatch = cfg.commanderScan && (cfg.jevEnabled || cfg.hilalSaldiri) && enabledNow(cfg) && armed() && !commanderBusy && !scanning && !hasCommanderPending();
        const activeTop3Set = cfg.hilalSaldiri ? new Set(top3Rows.map(x => x.sym)) : null;
        for (const t of r348.ready(atesDurum.aktif,ateslemeIslenen,now)) {
          if (activeTop3Set && !activeTop3Set.has(String(t?.sym || '').toUpperCase())) continue;
          const kaydet = (durum, neden = null) => {
            const prior=ateslemeIslenen.get(t.id);
            ateslemeIslenen.set(t.id, { durum, neden, at: clock(), sym: t.sym, ajan: t.ajan,
              triedAt349:['KOMUTAN_SIRADA','KOMUTAN_MESGUL'].includes(neden)?prior?.triedAt349:clock() });
            while (ateslemeIslenen.size > 60) ateslemeIslenen.delete(ateslemeIslenen.keys().next().value);
          };
          if (!atesCanDispatch) { kaydet('BEKLIYOR', !enabledNow(cfg) ? 'ANAHTAR_KAPALI' : (!armed() ? 'IZIN_YOK' : (!cfg.jevEnabled || !cfg.commanderScan ? 'JEV_YOK' : (commanderBusy ? 'KOMUTAN_MESGUL' : 'KOMUTAN_SIRADA')))); continue; }
          if (dispatched) { kaydet('BEKLIYOR', 'KOMUTAN_SIRADA'); continue; }
          if (hasOpen(t.sym) || symbolBusy(t.sym)) { kaydet('ATLANDI', 'ACIK_POZ'); continue; }
          const gate = ateslemeSlotGate();
          if (!gate.ok) { kaydet('ATLANDI', gate.reason); continue; }
          const snapA = streamSnapshotOf(t.sym);
          if (!snapA || snapA.available === false || !(snapA.bid > 0 && snapA.ask >= snapA.bid)) { kaydet('BEKLIYOR', 'AKIS_ISINIYOR'); continue; }
          const cdA = symbolCooldownInfo(t.sym, t.side, true, now);
          if (cdA.lastAt > 0 && now - cdA.lastAt < cdA.cdMs) { kaydet('ATLANDI', 'SOGUMA'); continue; }
          const [bookA, framesA] = await Promise.all([
            typeof fetchBook === 'function' ? fetchBook(t.sym, { fresh: true }).catch(() => null) : { bid: snapA.bid, ask: snapA.ask, receivedAt: now, exchangeAt: snapA.asOf ?? now },
            fetchFrames(t.sym).catch(() => null)
          ]);
          if (!bookA || !framesA) { kaydet('BEKLIYOR', 'VERI_YOK'); continue; }
          const livePxA = bookA.bid > 0 && bookA.ask >= bookA.bid ? (bookA.bid + bookA.ask) / 2 : snapA.bid;
          const uA = { sym: t.sym, tier: 'ATESLEME', rank: null, chg24: t.chg24, high24: null, low24: null, volM: r2((t.qv24 || 0) / 1e6), velocity: 0,
            approach: 'ATESLEME_' + t.ajan, spreadBps: null, setup: null, side: null, formations: 0, skipReason: null, atesleme: true };
          const evA = evaluateCandidate({ sym: t.sym, frames: framesA, ticker: { symbol: t.sym, priceChangePercent: t.chg24 ?? 0, lastPrice: livePxA }, cfg, now });
          if (!evA?.humanChart) { kaydet('BEKLIYOR', 'GRAFIK_YOK'); continue; }
          const sigA = { sym: t.sym, at: now, triggered: true, score: 80, side: t.side, agent: 'ATESLEME', trigger: 'ATESLEME_' + t.ajan, atesleme: t, summaryTr: t.gerekceTr };
          const derivA = derivCache.get(t.sym)?.val || (typeof derivativesOf === 'function' ? await derivativesOf(t.sym).catch(() => null) : null);
          const liqA = typeof liquidationsOf === 'function' ? await liquidationsOf(t.sym, livePxA).catch(() => null) : null;
          if(!ateslemeLib.tetikTaze(sigA,clock(),livePxA)){kaydet('ATLANDI','ATESLEME_EXPIRED_OR_INVALID');continue;}
          bump('ateslemeHazirlik349');
          top3ArenaState.triggersFired++;
          journal('SPARTACUS_ATESLEME_TETIK', t.sym, { ajan: t.ajan, side: t.side, id: t.id, chg10: t.chg10, v10: t.v10, mode: modeNow() });
          const tKomA = clock();
          const req349={ sym: t.sym, uRow: uA, ev: evA, frames: framesA, book: bookA, candidateAt: now, deriv: derivA, liq: liqA, top3Arena: true, arenaSignal: sigA };
          const okA=await reviewWithCommander(req349);
          tur.komutan += Math.max(0, clock() - tKomA);
          const v=req349.verdict349;
          if (v === 'APPROVE') kaydet(hasOpen(t.sym) ? 'GIRILDI' : 'JEV_ONAY', uA.skipReason || null);
          else if (v === 'WAIT') kaydet('JEV_BEKLE', 'JEV takip ediyor');
          else kaydet(req349.called349 ? 'JEV_GONDERILDI' : 'ATLANDI', uA.skipReason || (req349.called349 ? 'YANIT_YOK' : 'KOMUTAN_REDDI'));
          if (okA) dispatched = t.sym;
        }
      }
      const volSlot=background&&cfg.commanderScan&&cfg.jevEnabled&&enabledNow(cfg)&&armed()&&
        !scanning&&!hasCommanderPending()&&normalLotSayisi()<cfg.maxPositions;
      if (!cfg.hilalSaldiri && ((canDispatch && !dispatched)||volSlot) && typeof streamSnapshotOf === 'function' && typeof fetchFrames === 'function') {
        const seenExtraSyms = new Set(top3Rows.map(r => r.sym));
        const FAST_RADAR_APPROACHES = new Set([
          'ERKEN_TOP3_ATESLEME', 'SIKISMA_PATLAMA_ADAYI', 'HIZLA_TIRMANIYOR',
          'TOP3_CANDIDATE', 'TOP10_CANDIDATE', 'SHORT_WINDOW_SURGE', 'POTANSIYEL_TOP6'
        ]);
        const extraPool = lastUniverse
          .filter(u => {
            if (!u || typeof u.sym !== 'string' || !/^[A-Z0-9]{1,28}USDT$/.test(u.sym)) return false;
            if (seenExtraSyms.has(u.sym) || isTop3Row(u)) return false;
            if (!isEligibleSpartacusUniverseRow(u)) {
              if (!u.skipReason) u.skipReason = 'SIRALAMA_DISI_ADAY';
              return false;
            }
            const eligible = u.tier === 'ADAY' || u.tier === 'TOP6' || u.tier === 'VOLATIL' || FAST_RADAR_APPROACHES.has(u.approach);
            if (!eligible) return false;
            seenExtraSyms.add(u.sym);
            return true;
          })
          .map(u => {
            const snapE = streamSnapshotOf(u.sym);
            const pE = snapE ? computeVolatilePulseKinematics({ snap: snapE, uRow: u, now:clock() }) : null;
            return { u, snapE, pE, peakScore: pE ? Math.max(pE.longPulse, pE.shortPulse) : 0 };
          })
          .filter(x => x.pE?.hasMultiSensorStream && (Math.abs(x.pE.zVelocity) >= 1.5 || Math.abs(x.pE.flowVelocity || 0) >= 0.24 || x.pE.regime !== 'BALANCED_FLOW'))
          .sort((a, b) => b.peakScore - a.peakScore);
        const shortlist=fairRadar(extraPool,radarTurn++);
        for (const { u } of shortlist) {
          const snapE=streamSnapshotOf(u.sym);
          if ((dispatched||!canDispatch)&&!(volSlot&&u.tier==='VOLATIL'))continue;
          if(hasOpen(u.sym)||symbolBusy(u.sym)||commanderMailbox.has(u.sym))continue;
          if(u.tier==='VOLATIL')telemetry.volatilNabiz=(telemetry.volatilNabiz||0)+1;
          if (typeof warmSymbol === 'function') { try { warmSymbol(u.sym, { localL2: true, activeCandidate: true, top3Arena: true }); } catch {} }
          const pulseRow = extraRadarRow(u);
          const preSig = evaluateTop3ArenaSignal({ sym: u.sym, uRow: pulseRow, snap: snapE, deriv: derivCache.get(u.sym)?.val || null, frames: chartsBySym.get(u.sym)?.frames || null, cfg, now:clock() });
          if (!preSig.triggered || preSig.score < 76) continue;
          const cdV = symbolCooldownInfo(u.sym, preSig.side, true, now);
          if (cdV.lastAt > 0 && now - cdV.lastAt < cdV.cdMs) continue;
          const curMidV = snapE?.bid > 0 && snapE?.ask >= snapE.bid ? (snapE.bid + snapE.ask) / 2 : null;
          if (isDuplicateArenaTrigger(u.sym, preSig, curMidV, now)) continue;
          const [bookV, framesV] = await Promise.all([
            typeof fetchBook === 'function' ? fetchBook(u.sym, { fresh: true }).catch(() => null) : (snapE?.bid > 0 ? { bid: snapE.bid, ask: snapE.ask, receivedAt: now, exchangeAt: snapE.asOf ?? now } : null),
            fetchFrames(u.sym).catch(() => null)
          ]);
          if (!bookV || !framesV) continue;
          const livePxV = bookV.bid > 0 && bookV.ask >= bookV.bid ? (bookV.bid + bookV.ask) / 2 : snapE?.bid;
          const evV = evaluateCandidate({ sym: u.sym, frames: framesV, ticker: { symbol: u.sym, priceChangePercent: u.chg24, lastPrice: livePxV }, cfg, now });
          if (!evV?.humanChart) continue;
          const derivV = derivCache.get(u.sym)?.val || (typeof derivativesOf === 'function' ? await derivativesOf(u.sym).catch(() => null) : null);
          const confSig=await confirmRadar({sym:u.sym,uRow:pulseRow,deriv:derivV,humanChart:evV.humanChart,frames:framesV,cfg},streamSnapshotOf,clock,telemetry);
          if(confSig.triggered&&configuredSignalMismatch(preSig,confSig)){
            const k=confSig.side!==preSig.side?'radarYonDegisti':'radarAjanDegisti';
            telemetry[k]=(telemetry[k]||0)+1;continue;
          }
          if (!confSig.triggered || confSig.score < 76) continue;
          const liqV = typeof liquidationsOf === 'function' ? await liquidationsOf(u.sym, livePxV).catch(() => null) : null;
          telemetry.top3Triggers++;
          top3ArenaState.triggersFired++;
          const tKomV = clock();
          const okV = await submit({ sym: u.sym, uRow: u, ev: evV, frames: framesV, book: bookV, candidateAt: now, deriv: derivV, liq: liqV, top3Arena: true, arenaSignal: confSig },background);
          tur.komutan += Math.max(0, clock() - tKomV); // R2544.319
          if(okV){dispatched=u.sym;break}
        }
      }
      return { ok: true, top3Count: top3Rows.length, dispatched };
    } catch (e) { lastError = loopFailure(e, 'top3ArenaTick'); return { ok: false, error: lastError }; }
    finally {
      arenaTicking = false;
      try { // R2544.319 TUR ÖLÇÜMÜ
        turNokta('roi');
        const toplam = Math.max(0, clock() - tur.bas), A = telemetry.arenaTur || (telemetry.arenaTur = { surum: 'R2544.319', n: 0, sonMs: 0, enCokMs: 0, uzun5sn: 0, parcaEnCok: {}, sonUzun: null });
        A.n++; A.sonMs = toplam; A.enCokMs = Math.max(A.enCokMs || 0, toplam);
        const parca = { ...tur.parca, komutan: tur.komutan };
        for (const [k, v] of Object.entries(parca)) A.parcaEnCok[k] = Math.max(A.parcaEnCok[k] || 0, Math.round(v));
        if (toplam > 5000) { A.uzun5sn++; A.sonUzun = { at: tur.bas, toplamMs: Math.round(toplam), parca: Object.fromEntries(Object.entries(parca).map(([k, v]) => [k, Math.round(v)])) }; }
      } catch {}
    }
  }

  function hasOpen(sym) {
    const s = String(sym || '').toUpperCase();
    return pendingUnreadable || inflight.has(s) || [...lots.values()].some(l => l.sym === s)
      || [...commanderPending.values()].some(p => p.cand.sym === s && !superSahip.has(p.id)) || geriCekilme.pending.has(s);
  }
  function start() {
    if (!autoTimers || timers.length) return;
    timers = [
      setInterval(() => {
        for(const l of lots.values()){
          try { refreshQuote(l); } catch(e) { lastError=loopFailure(e,'positionQuote'); }
        }
        if (cfg.hilalSaldiri && !arenaTicking && clock() - (top3ArenaState.lastTickAt || 0) >= 1000) {
          top3ArenaTick().catch(() => {});
        }
      },1000),
      setInterval(() => { try { cemberNobet(); } catch (e) { lastError = loopFailure(e, 'cemberNobet'); } try { kareNobet(); } catch (e) { lastError = loopFailure(e, 'kareNobet'); } }, 500), // R2544.355 / R2544.359
      setInterval(() => { superTik(); }, 500), // R2544.365
      ...(kirilim ? [setInterval(() => { kirilim.bakim().catch(() => {}); kirilimKaydet(); }, 10000), setInterval(() => { kirilim.tik(); }, 100)] : []), // R2544.369
      setInterval(() => { manageTick().catch(() => {}); }, Math.max(5000, cfg.manageEverySec * 1000)),
      setInterval(() => { scanTick().catch(() => {}); }, Math.max(15000, cfg.scanEverySec * 1000)),
      setInterval(() => { top3ArenaTick().catch(() => {}); }, 2500),
      ...(typeof exitHistory==='function'?[setInterval(()=>{brain.reviewExits(exitHistory).catch(()=>{});},20000)]:[]),
      setInterval(() => { lossCheck().catch(() => {}); }, 5000), // R2544.284 tek CANLI zarar sınırı
      setInterval(() => { top6ModelTick().catch(e => { lastError = 'spTop6Tick: ' + String(e?.message || e).slice(0, 80); }); }, 3000), // R2544.320
      setInterval(() => { ilk20Tick().catch(e => { lastError = 'spIlk20: ' + String(e?.message || e).slice(0, 80); }); }, ILK20.tickMs) // R2544.321
    ];
    try { top6Model?.start?.(); } catch {}
    for (const t of timers) t.unref?.();
    setTimeout(() => { scanTick().catch(() => {}); }, 8000).unref?.();
  }
  function stop() { commanderEpoch++;activeSeatWindow?.abort();wakeVote?.();lastVoteTiming=null;commanderMailbox.clear();mmObserver?.stop(); for (const t of timers) clearInterval(t); timers = []; try { top6Model?.stop?.(); } catch {} try { superpoz.cek('DURDU'); } catch {} try { kirilimKaydet(); kirilim?.kapatHepsi(); } catch {} }

  function top6ModelStatus() { // R2544.320 Office kartı
    if (!top6Model || typeof top6Model.durum !== 'function') return null;
    let d = null; try { d = top6Model.durum(clock()); } catch { return null; }
    const acik = [...lots.values()].filter(l => l.top6Model || l.top6Pick).map(l => ({ id: l.id, sym: l.sym, side: l.side, mode: l.mode, giris: l.entryPrice, stop: l.stopPx, hedef: l.targetPx,
      kaldirac: l.leverage, marj: l.marginQuote, curPct: r4(l.curPct), sureSonuAt: l.top6Model?.sureSonuAt??null, puan: (l.top6Model||l.top6Pick).puan, acilis: l.openedAt }));
    return { ...d, acikMi: cfg.top6Model !== false, marj: cfg.top6ModelMarj, acik, geciciEngel: telemetry.top6GeciciEngel || 0 };
  }
  function status() {
    cfg = readConfig(root);
    const now = clock(), mode = modeNow();
    let hesap = null; try { hesap = balance(); } catch {}
    const testDig = brain.digest('TEST'), liveDig = brain.digest('LIVE'), allDig = brain.digest();
    let commTable = null; try { commTable = typeof committeeStatus === 'function' ? committeeStatus() : null; } catch {}
    let jevSt = null; try { jevSt = typeof jevStatus === 'function' ? jevStatus() : null; } catch {}
    const top6Cnt = lastUniverse.filter(x => x.tier === 'TOP6').length;
    const adayCnt = lastUniverse.filter(x => x.tier === 'ADAY').length;
    const volCnt = lastUniverse.filter(x => x.tier === 'VOLATIL').length;
    const healthyModels = commTable?.healthy ?? 0;
    const totalModels = commTable?.total ?? 0;
    const gears = [
      { id: 'EVREN', ad: 'Top 6 + Aday + Volatil & Likidite', ok: telemetry.scans > 0 || cfg.enabled, ozet: `Top 6 (${top6Cnt}) + Aday (${adayCnt}) + Volatil (${volCnt}) • tarama ${telemetry.scans} • spread ≤ ${cfg.maxSpreadBps} bps` },
      { id: 'SMC', ad: 'Kırılım-Test • Gerçek SFP • OB/FVG/Fibo', ok: true, ozet: `LONG ${cfg.longEnabled ? 'AÇIK' : 'KAPALI'} • SHORT ${cfg.shortEnabled ? 'AÇIK' : 'KAPALI'} • duvar ≥ ${cfg.minLiqRoomR ?? 1.5}R • kurulum ${telemetry.setupsFound}` },
      { id: 'MIKRO', ad: 'Goxel 9-Ekran • L2 Tuzak • OI/Funding', ok: true, ozet: `Goxel ${telemetry.goxelChecks} okuma • JEV'e kanıt` },
      { id: 'KURUL', ad: 'Ücretsiz Model Masası', ok: cfg.committeeEnabled && (healthyModels > 0 || totalModels === 0), ozet: cfg.committeeEnabled ? `masada ${healthyModels}/${totalModels} sağlıklı • oy turu ${telemetry.committeeCalls} • tavsiye` : 'kapalı' },
      { id: 'GITHUB', ad: 'GitHub Bilgi Süzgeci', ok: knowledge.usable > 0, ozet: `${knowledge.usable} aktif kural (${knowledge.filteredStubs} boş kırıntı elendi)` },
      { id: 'JEV', ad: 'JEV Komutanı & EV Olasılık Kapısı', ok: cfg.jevEnabled && (jevSt?.ok !== false) && (telemetry.jevCalls === 0 || telemetry.jevOk > 0), ozet: cfg.jevEnabled ? `çağrı ${telemetry.jevCalls} • ret ${telemetry.jevRejects} • EV engel ${telemetry.blocked.SPARTACUS_NEGATIVE_EV || 0}` : 'kapalı' },
      { id: 'KAR', ad: 'Taze Fiyat • Oto Kısmi Kâr • Stop', ok: true, ozet: `${cfg.entryMode === 'SMART_LIMIT' ? 'Akıllı Limit' : 'Piyasa'} • kayma iptal ${telemetry.blocked.SPARTACUS_PRICE_DRIFT_STALE || 0} • stop ${telemetry.stopMoves} • kısmi ${telemetry.partialTps}` },
      { id: 'BEYIN', ad: 'Kalıcı Otopsi Beyni', ok: true, ozet: `${allDig.total.n} Spartacus dersi • geçmiş arşiv ${allDig.legacy.top3 + allDig.legacy.zirve5 + allDig.legacy.anlik} ders` }
    ];
    const jevQuote = cfg.hilalSaldiri
      ? `🌙 HİLAL SALDIRI TİMİ AKTİF (3.556 savaşçı • 5 kanat • Top-3 tam odak • 0 ms JEV beklemesiz • ${hilalStore.status({ cfg }).lastDecisionMs ?? '—'} ms yerel karar)`
      : !cfg.jevEnabled ? 'JEV kapalı • yeni işlem izni yok.'
      : lots.size > 0 ? (cfg.jevManageMode === 'REFEREE'
          ? `Savaş alanında ${lots.size} açık pozisyon var — rutin takip $0 Ajanlar + İz-Süren Stop + Free Kurul'da; yalnız tehlike alarmında Acil Hakem olarak devreye giriyorum.`
          : `Savaş alanında ${lots.size} açık pozisyon var — her 60 sn izliyorum, kârı koruyorum, bozulanı keserim.`)
      : (lastJevVerdict?.gateBlocked || lastJevVerdict?.evFail || lastJevVerdict?.confFail) ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} JEV onayından sonra kalkan kapısında elendi (${lastJevVerdict.gateReason || 'NEGATIF_EV'}).`
      : lastJevVerdict?.decision === 'APPROVE' ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} JEV onayı giriş kapısını geçti (${lastJevVerdict.entryStyle || cfg.entryMode}).`
      : lastJevVerdict?.decision === 'WAIT' ? `Son hüküm: ${lastJevVerdict.sym} JEV BEKLE dedi (${lastJevVerdict.reason || 'teyit bekleniyor'}).`
      : lastJevVerdict?.decision === 'REJECT' ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} REDDEDİLDİ — sermayeyi korudum.`
      : lastJevVerdict?.preflightBlocked ? `Karar paketi gönderim öncesi engellendi (${lastJevVerdict.reason}, ${lastJevVerdict.requestBytes} bayt).`
      : lastJevVerdict?.decision === 'UNAVAILABLE' ? `JEV bağlantısı kesintide (${lastJevVerdict.reason}) • yeni işlem izni yok.`
      : (enabledNow(cfg) && armed()) ? `Top 6 + Top 1-2-3 adayları taranıyor — OB, FVG, Fibo ve formasyon teyidi olmadan tek kuruş riske atmam.`
      : `Komuta hazır bekliyor — yetki verildiğinde Top 6 + Aday avı başlar.`;
    const agents = [
      { id: 'TARAYICI', rol: 'Top 6 + Aday Keşif Ajanı', durum: scanning ? 'TARIYOR' : (cfg.enabled ? 'AKTIF' : 'KAPALI'), not: `${top6Cnt} Top-6 + ${adayCnt} yükselen aday • ${telemetry.scans} tur` },
      { id: 'ATESLEME', rol: 'Ateşleme Ajanları (KIVILCIM • ATEŞ • İKİNCİ DALGA)', durum: cfg.atesleme === false ? 'KAPALI' : ((top3ArenaState.atesleme?.aktif || []).length ? 'TESPIT' : 'AKTIF'), not: `izlenen ${top3ArenaState.atesleme?.izlenen ?? 0} coin (15 M sınırı yok) • aktif tespit ${(top3ArenaState.atesleme?.aktif || []).length} • JEV'e giden ${telemetry.ateslemeJev || 0}` },
      { id: 'TOP3_ARENA', rol: 'Top-3 Anlık İzleme & Vurkaç-Taşıyıcı Ajanlar', durum: top3ArenaState.activeTop3.some(x => x.triggered) ? 'ATESLENDI' : (cfg.enabled ? 'AKTIF' : 'KAPALI'), not: top3ArenaState.activeTop3.length ? `${top3ArenaState.activeTop3.map(x => '#' + x.rank + ' ' + x.sym + (x.chg24 != null ? '(' + x.chg24 + '%)' : '')).join(', ')} • tetik ${telemetry.top3Triggers} • feyk kalkan ${telemetry.fakeMoveShields} • slot ${lots.size}/${cfg.maxPositions}` : 'Top-3 canlı akış bekleniyor' },
      { id: 'GRAFIK', rol: 'İnsan Gözü Grafik Okuyucu', durum: lastChart ? 'AKTIF' : 'HAZIR', not: lastChart ? `${lastChart.sym}: ${(lastChart.humanChart?.formations || []).length} formasyon • ${(lastChart.humanChart?.orderBlocks || []).length} OB • ${(lastChart.humanChart?.fvg || []).length} FVG • ${(lastChart.humanChart?.trendLines || []).length} trend` : 'ilk tarama bekleniyor' },
      { id: 'GOXEL', rol: 'Goxel 9-Ekran Gözcüsü', durum: 'AKTIF', not: `${telemetry.goxelChecks} okuma • JEV'e kanıt` },
      { id: 'MIKRO', rol: 'Mikroyapı & Tasfiye Bekçisi', durum: 'AKTIF', not: `L2 ve akış JEV'e kanıt` },
      { id: 'KURUL', rol: 'Ücretsiz Model Masası', durum: cfg.committeeEnabled ? (healthyModels > 0 ? 'AKTIF' : 'UYARI') : 'KAPALI', not: `${healthyModels}/${totalModels} sağlıklı & tutarlı model masada` },
      { id: 'GITHUB', rol: 'GitHub Strateji Arşivcisi', durum: knowledge.usable > 0 ? 'AKTIF' : 'UYARI', not: `${knowledge.usable} doğrulanmış kural aktif` },
      { id: 'JEV', rol: 'JEV — SPARTACUS Komutanı', durum: cfg.hilalSaldiri ? 'HILAL_OTONOM' : (cfg.jevEnabled ? (jevSt?.budgetBlocked ? 'BUTCE' : jevSt?.configured === false ? 'ANAHTAR_YOK' : 'AKTIF') : 'KAPALI'), not: cfg.hilalSaldiri ? `Hilal 3556 otonom (0 ms JEV beklemesiz) • ${telemetry.hilalEvaluations || 0} değerlendirme` : (jevSt?.remainingUsd != null ? `kalan bütçe ${Number(jevSt.remainingUsd).toFixed(3)} $ • ${telemetry.jevOk}/${telemetry.jevCalls} karar` : `${telemetry.jevOk}/${telemetry.jevCalls} karar`) },
      { id: 'HILAL_3556', rol: 'Top-3 Hilal Saldırı Timi (3.556 Savaşçı • 5 Kanat)', durum: cfg.hilalSaldiri ? 'SAVASTA' : 'HAZIR', not: `Top-3 tam odak • ${telemetry.hilalEvaluations || 0} tarama • ${telemetry.hilalApprovals || 0} onay • yönetim ${telemetry.hilalManageTicks || 0}` },
      { id: 'YURUTUCU', rol: 'Akıllı Emir & Kâr Takip Ajanı', durum: lots.size > 0 ? 'POZ_YONETIYOR' : (enabledNow(cfg) && armed() ? 'HAZIR' : 'BEKLEMEDE'), not: `açık ${lots.size}/${cfg.maxPositions} • ${cfg.marginQuote} $ × ${cfg.leverage}x • ${cfg.entryMode}` },
      { id: 'BEYIN', rol: 'Birleşik Otopsi & Öğrenme Beyni', durum: 'AKTIF', not: `${allDig.total.n} Spartacus otopsisi • ${allDig.legacy.top3 + allDig.legacy.zirve5 + allDig.legacy.anlik} arşiv dersi` },
      (() => { const v = sepetView(); return { id: 'SEPET', rol: 'SEPET Göreli Güç Ajanı (aday + JEV kanıtı)', durum: v ? (v.long || v.short ? 'AKTIF' : 'ISINIYOR') : 'BAGLI_DEGIL',
        not: v ? `AL ${v.long || '—'} • SAT ${v.short || '—'} • JEV incelemesi ${telemetry.sepetAdayIncelendi || 0}` : 'SEPET ajanı bağlı değil' }; })()
    ];
    const publicChartRec = rec => {
      if (!rec || typeof rec !== 'object') return rec;
      const { frames: _ignoredFrames, ...rest } = rec;
      return rest;
    };
    return {
      ok: true, version: SPARTACUS_VERSION, mode, armed: armed() === true,
      activeNow: enabledNow(cfg) && armed() === true, config: cfg, hesap,
      evCalibration: { winR: EV_WIN_R, minEvR: cfg.evMinR, minConfidence: cfg.jevConfMin, shadowCalibration: alphaStore.calibrationSummary(), exitAlternatives:brain.exitSummary(modeNow()),studyStatus:brain.studyStatus() },
      superpozisyon: { ...superpoz.durum(), acik: cfg.superpozisyon !== false, engel: superEngel(), sonuc: superSonuc() }, // R2544.365
      zirve: { ...zirveEmri.durum(), acik: cfg.zirveOdak === true, engel: superEngel(), artik: zirveArtik.size, sonuc: superSonuc('ZIRVE'), tasima: zirveTasimaSonuc(), islemler: [...lots.values()].filter(l => l.zirve && l.status === 'OPEN').map(l => ({ sym: l.sym, side: l.side, kat: l.zirve.kat, ilk: l.zirve.ilk, pay: l.zirve.pay, tasima: l.zirve.tasima, emirFiyat: l.zirve.emir?.fiyat ?? null, stop: l.stopPx, stopPhase: l.stopPhase, soz: zirveBekcisi.oku(l.id)?.durum ?? null })) }, // R2544.366
      kirilim: { ...(kirilim ? kirilim.durum(cfg.kirilimTers === true) : { surum: KIRILIM.surum, coin: 0 }), acik: cfg.kirilimKontrolu !== false, engel: kirilimEngel(), sonDeneme: kirilimSon, sonuc: superSonuc('KIRILIM') }, // R2544.369
      geriDonus: { ...(top3ArenaState.geriDonus ?? {}), surum: GERI.surum, acik: cfg.geriDonus === true, engel: geriEngel(), sonDeneme: geriSon, sonuc: superSonuc('GERI_DONUS') }, // R2544.368
      yazgi: { surum: yazgiLib.YAZGI.surum, acik: cfg.yazgi !== false, takvim: top3ArenaState.yazgi ?? null, mevziDk: yazgiLib.YAZGI.mevziDk, sonuc: superSonuc('YAZGI') }, // R2544.367
      hilal: hilalStore.status({ cfg, activeTop3: top3ArenaState.activeTop3, openLots: [...lots.values()] }),
      sizma: { surum: sizmaLib.SIZMA.surum, acik: cfg.sizmaBirligi !== false, takim: sizmaLib.SIZMA.takim, hedefler: cfg.hilalSaldiri && cfg.sizmaBirligi !== false ? (top3ArenaState.sizma || []) : [], karne: top3ArenaState.sizmaKarne ?? null, inceleme: telemetry.sizmaInceleme || 0, mevzi: telemetry.sizmaMevzi || 0, yolVerdi: telemetry.sizmaAgYolVerdi || 0, onay: telemetry.sizmaOnay || 0 }, // R2544.362
      mumYayini: (() => { try { return typeof mumDurum === 'function' ? mumDurum() : null; } catch { return null; } })(), // R2544.361
      bekci: { ...zirveBekcisi.status(), acikZirve: cfg.zirveBekcisi !== false, acikZarar: cfg.zararBekcisi !== false, cikis: { zirve: telemetry.zirveBekcisi || 0, zarar: telemetry.zararBekcisi || 0, yarim: telemetry.yarimHamle || 0 } }, // R2544.358
      top3Arena: { activeTop3: top3ArenaState.activeTop3, leaderboardSource: top3ArenaState.leaderboardSource, leaderboardAgeMs: top3ArenaState.leaderboardAgeMs, triggersFired: top3ArenaState.triggersFired, jevDispatches: top3ArenaState.jevDispatches, dryPlanSkips: top3ArenaState.dryPlanSkips || 0, lastTickAt: top3ArenaState.lastTickAt, slotReservedForTop3: cfg.maxPositions >= 2 && hasLiveTop3Pool() && ![...lots.values()].some(l => l.top3Arena) },
      gears, agents,
      universe: lastUniverse,
      lastChart: publicChartRec(lastChart),
      chartsBySym: Object.fromEntries([...chartsBySym.entries()].slice(0, 18).map(([k, v]) => [k, publicChartRec(v)])),
      committeeTable: { ...(commTable || { healthy: 0, total: 0, models: [] }), lastVote: lastCommittee },
      jevLive: { ...(jevSt || {}), quote: jevQuote, lastVerdict: lastJevVerdict, calls: telemetry.jevCalls, okCalls: telemetry.jevOk, rejects: telemetry.jevRejects },
      knowledge: { total: knowledge.total, usable: knowledge.usable, filteredStubs: knowledge.filteredStubs },
      commanderRecoveryBlocked: pendingUnreadable,
      commanderInflight: commanderInflight.size,
      commanderPending: [...commanderPending.values()].filter(p => !superSahip.has(p.id)).map(p => ({ // R2544.365: bekleyen çift arıza değildir; kendi panelinde görünür
        id: p.id, symbol: p.cand.sym, mode: p.mode, clientOrderId: p.clientOrderId,
        phase: p.exit ? 'EXIT' : p.stop ? 'STOP' : p.maker?.state === 'SENT' ? 'MAKER' : 'ENTRY',
        maker: p.maker ? { clientOrderId: p.maker.clientOrderId, state: p.maker.state, price: p.maker.price, executedQty: p.maker.executedQty ?? null, makerOnly: p.makerOnly === true } : null
      })),
      diagnostics: diagnostics(),
      telemetry: { ...telemetry, minutes: r2((now - telemetry.startedAt) / 60000) },
      open: [...lots.values()].map(l => ({
        id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, lane: l.lane || 'STANDARD', top3Arena: l.top3Arena === true, fillType: l.fillType,
      stopBasis: l.stopBasis || null, top3Agent: l.top3Agent || null, top3Trigger: l.top3Trigger || null,
        openedAt: l.openedAt, entry: l.entryBasisVerified===false?null:l.entryPrice, curPx: l.curPx,
        initialStop: l.initialStopPx ?? l.stopPx, stop: l.stopPx, target: l.targetPx,
        liquidation:l.liquidation?{...l.liquidation,current:l.liquidation.available===true&&Math.abs(Math.abs(Number(l.liquidation.positionAmt))-l.qty)<=Math.max(1e-9,(finite(l.lotStep)||1e-6)*1e-6)&&now>=l.liquidation.observedAt&&now-l.liquidation.observedAt<=15000,ageMs:Math.max(0,now-l.liquidation.observedAt)}:null,
        partialRealized:l.partialRealized||null,
        nextLiqPx: l.nextLiqPx ?? null, nextLiqR: l.nextLiqR ?? null,
        qty: l.qty, origQty: l.origQty || l.qty, leverage: l.leverage, marginQuote: l.marginQuote, slPct: l.slPct,
        sec: Math.round((now - l.openedAt) / 100) / 10, pnlPct: l.entryBasisVerified===false?null:r2((l.curPct || 0) * 100),
        entryBasisVerified:l.entryBasisVerified??null,
        pnlR: l.entryBasisVerified===false?null:r2((l.curPct || 0) / (l.slPct || 0.01)), mfeR: l.entryBasisVerified===false?null:r2((l.bestPct || 0) / (l.slPct || 0.01)),
        maeR: l.entryBasisVerified===false?null:r2((l.worstPct || 0) / (l.slPct || 0.01)),
        slippageBps: l.slippageBps, driftBps: l.driftBps ?? null, spreadBps: l.spreadBps ?? null,
        p1R: l.p1R ?? null, evR: l.evR ?? null, jevConf: l.jevConf ?? null,
        committeeSummary: l.committeeSummary || null, microState: l.microState || null,
        oiDelta5m: l.oiDelta5m ?? null, fundingPct: l.fundingPct ?? null,
        ...(l.planEntryReasonTr ? { planEntryReasonTr: l.planEntryReasonTr } : {}),
      entryReasonTr: l.entryReasonTr || null, entryContext:l.entryContext??null,
        leverageAudit: l.leverageAudit || null,
        selectionProvenance: l.selectionProvenance || null,
        awaitingFreshQuoteRecovery: l.awaitingFreshQuoteRecovery || null,
        quoteDiagnostics: l.quoteDiagnostics || null,
        partialProtectionAudit: l.partialProtectionAudit || null,
        stopPhase: l.stopPhase, stopMoves: l.stopMoves, partialDone: l.partialDone,
        stopHistory: Array.isArray(l.stopHistory) ? l.stopHistory.slice(-4) : [],
        jevManageLog: Array.isArray(l.jevManageLog) ? l.jevManageLog.slice(-4) : [],
        hilalSaldiri: l.hilalSaldiri === true,
        lastHilalManage: l.lastHilalManage || null,
        lastJev: l.lastJev, stopOnExchange: l.stopAlgoId !== null, sepetAjan: l.sepetAjan || null, lider: l.lider || null, gelecek: l.gelecek || null
      })),
      recentTrades: brain.all().slice(-15).reverse(),
      stats: { TEST: testDig.total, LIVE: liveDig.total, ALL: allDig.total },
      legacy: allDig.legacy,
      bySide: allDig.bySide, bySetup: allDig.bySetup, byStopBasis: allDig.byStopBasis, byAgent: allDig.byAgent, byExit: allDig.byExit, bySepet: allDig.bySepet, byLider: allDig.byLider, byGelecek: allDig.byGelecek, byMaker: allDig.byMaker, byFren: allDig.byFren, byKayma: allDig.byKayma, byGoxel: allDig.byGoxel, byUzama: allDig.byUzama, byErkenKismi: allDig.byErkenKismi, byLikidite: allDig.byLikidite, byVpin: allDig.byVpin, mmStatus:mmObserver?.status?.()??null, goxelKarne: brain.goxelKarne ? brain.goxelKarne(mode) : null, vpinSon: (() => { const e = [...vpinBySym.entries()].at(-1); return e ? { sym: e[0], at: e[1].at, LONG: e[1].LONG, SHORT: e[1].SHORT } : null; })(), uzamaSon: (() => { const e = [...uzamaBySym.entries()].at(-1); return e ? { sym: e[0], at: e[1].at, LONG: e[1].LONG, SHORT: e[1].SHORT } : null; })(), kaymaPayi: kaymaPayiStatus(), atesleme: ateslemeStatus(), byAtesleme: allDig.byAtesleme, byRoi: allDig.byRoi, roiAvci: roiAvciStatus(), top6Model: top6ModelStatus(), ilk20: ilk20Status(), lider: lider.status(), gelecek: gelecekStatus(), makerGiris: makerStatus(), kovalamaFreni: frenStatus(), karaKutu: karaKutuStatus(), kronos: kronosAjan && typeof kronosAjan.durum === 'function' ? kronosAjan.durum() : null,
      sepetAjan: (() => { const v = sepetView(); return v ? { at: v.at ?? null, long: v.long ?? null, short: v.short ?? null, by: v.by ?? null, sira: (v.sira || []).slice(0, 12), incelenen: telemetry.sepetAdayIncelendi || 0, karneCanli: liveDig.bySepet } : null; })(),
      zararSiniri: { limitUsd: cfg.liveLossLimitUsd, canliAcildi: cfg.liveAt, tetiklendi: cfg.lossHitAt, tetikUsd: cfg.lossHitUsd, simdi: lastLoss || liveLoss() },
      recentAutopsies: allDig.recentAutopsies, recentDecisions: recentDecisions.slice(-15).reverse(),
      brainAdvisories: lastBrain?.advisories ?? brain.buildAdvisories({ mode }),
      lastBrain,
      archiveSummary: brain.archiveSummary(),
      erkenIptal: erkenIptalStatus(), // R2544.272
      cikisGolge: cikisGolgeStatus(), // R2544.308 G/F
      kalkanKarnesi: alphaStore.gateSummary(), // R2544.308 D
      tetikGolge: tetikGolgeStatus(), // R2544.318
      komutanHiz: { kurulBeklemeMs: KURUL_BEKLEME_MS, postaMs: KOMUTAN_POSTA_MS, postaSayisi:commanderMailbox.size, postaBekleyen: commanderMailbox.size ? { sym: commanderMailbox.peek().args.sym, at: commanderMailbox.peek().at } : null }, // R2544.308 H
      geriCekilme: geriCekilmeStatus(), // R2544.273
      license: licenseGuard && typeof licenseGuard.status === 'function' ? licenseGuard.status() : null,
      lastError: lastError || telemetry.lastAuditError || null,
      recentJevSummaries: { entries: recentJevEntrySummaries.slice(-10), management: recentJevManageSummaries.slice(-10) }
    };
  }

  return {
    start, stop, status, scanTick, manageTick, top3ArenaTick, islemGeldi, openLot, closeLot, onPrice, onPositionStreamEvent, applyJevManage, hasOpen,
    hasCommanderPending,
    hasCommanderExposure: () => hasCommanderPending() || superSahip.size > 0 || [...lots.values()].some(l=>l.setup==='JEV_COMMANDER_15M'),
    readConfig: () => readConfig(root), setConfig: patch => { appliedLevBySym.clear(); cfg = writeConfig(root, patch, clock()); return cfg; }, lossCheck, liveLoss,
    _test: { kirilimGeldi, kirilimDelindi, geriTik, geriYonet, acikLot: sym => [...lots.values()].find(l => l.sym === sym && l.status === 'OPEN') || null, superpoz, zirveEmri, zirveArtik, superYonet, superTik, superAdaylar, superEngel, commanderPending, hayaletUyan, hilalStore, zirveBekcisi, bekciNobeti, nefesVar, kismiYolda, cemberNobet, kareIsit, kareNobet, kareOku, kareIsi, turevIsit, goxelIsit, goxelHazir, isDuplicateArenaTrigger, radarSubmit, ateslemeStatus, ateslemeSlotGate, ateslemeIslenen, ateslemeLotSayisi, ilk20Tick, ilk20Degerlendir, ilk20Status, top6ModelTick, top6Yonet, top6SureDoldu, top6LotSayisi, normalLotSayisi, tetikGolgeEkle, tetikGolgeTick, tetikGolgeStatus, tetikGolgeRows: () => tetikGolge.rows, tamMarjTamamla, tamMarjGerekli, lotlar: () => [...lots.values()], bboDogrula, bboKurtar, roiHuni, roiYonet, roiAvciState, roiAvciStatus, karaKutu, karaKutuEkle, karaKutuTick, karaKutuStatus, frenTick, frenKarneTick, frenStatus, fren, frenKaydet, frenPlanSonuc, makerStatus, makerGirisi, commanderPending, gelecekSonucYaz, gelecekOzet, gelecekSonuc, gelecekKarneIsle, gelecekStatus, gelecekTerfi, lider, cikisGolge, cikisGolgeTick, cikisGolgeStatus, merdivenGeriAlmaDenetimi, tersTrendGeriAlmaDenetimi, erkenKismiGeriAlmaDenetimi, cikisGolgeEkle, trailMove, komutanPostasiniIsle, reviewWithCommander, mailbox: () => commanderMailbox.peek(), setCommanderBusy: v => { commanderBusy = Boolean(v); }, refreshQuote, positionPriceFields, geriCekilme, geriCekilmeTick, gcKarneTick, geriCekilmeStatus, executeApprovedEntry, erkenKarne, erkenKarneTick, erkenIptalStatus, waitEvidence:()=>Promise.allSettled([...partialEvidenceJobs.values()]), lots, brain, alphaStore, stopHistoryBySym, lastCloseOutcome, lastProfitCloseByMode, desiredTrail, moveStop, partialTakeProfit, finalize, telemetry, top3ArenaTick, top3ArenaState, loadCleanKnowledge: () => loadCleanKnowledge(dataDir) }
  };
}

module.exports = {
  r350, r349, r348, r347,
  encodeVisualChart, encodeHtfCandleMatrices, // R2544.342 / R2544.345
  evaluateSecondLevelTest, computeStageBarrierGeometry, dedupeFormationsByCandle, detectPreOrderAmbiguousShift, evaluateRefereeQuotaDecision, // R2544.345 CYS
  buildSourceProvenanceManifest, buildManageMultiHorizonFlow, computeManagementZoneAndFeasibility, // R2544.345 ALGO
  reviewSeven,entryChange,entryShift,recoverUpper,shiftSummary,commanderQueue,nextArenaTick,committeeSnapshot,confirmRadar,fairRadar,
  buildAteslemePlan, // R2544.325
  R327, ilk20EsikPct, ilk20Muaf, erkenKismiGerekli, likiditeKaldiraci, hareketYorgunlugu, // R2544.327
  R328_VPIN, normCdf, zehirliAkisAjani, // R2544.328
  KAYMA_PAYI, top3GirisKaldiraci, ILK20, ilk20Karar, TETIK_GOLGE, tetikGolgeSonuc, BBO_YEDEK, buildRoiAvciPlan, TERS_TREND, tepeUzaklikPct, KAR_MERDIVENI, CIK_COGUNLUK, KURUL_BEKLEME_MS, KOMUTAN_POSTA_MS, TETIK_AKIS, KURUL_BEKLENIYOR, tetikAkisYasi, tetikDegisimNedeni, gecerliPlanVar, tersTrendKapisi, cikisCogunlugu, karMerdiveniTabani, settleWithin, numOrNull, isUnconfirmedFlatOfiFlicker, buildSideComparisonEvidence, provenClockLead, levelEvidence, normalizeCommanderTakerFlow, reviewEvent, acceptPositionQuote, stopCostEvidence, filledEntryRisk, correctLessonRisk, createShadowAndRegretStore, GERI_CEKILME, geriCekilmeFiyati, geriCekilmeVaryantlari, ERKEN_IPTAL, erkenIptalGerekli, erkenIptalSonuc, JEV_POSITION_REVIEW, evaluateFastManageTrigger, jevPositionReviewDue, evaluateHybridRefereeDanger, compute1mFormationAndSweep, computeMmTrapAndConsensus, spartacusRiskEvidence, spartacusPartialEvidence, commanderDerivatives, commanderDerivativePair,
  HILAL_HIZ, islemdenZirvePct, parseSpartacusFrame, parseSpartacusBookTicker, expectedFrameClose, spartacusFrameContext, shortFramePacket, arenaReviewSignal,
  commanderChartNow, buildCommanderPlans, buildTop3ArenaPlans, computeTop3MaxSafeLeverage, top3FloorLeverage, TOP3_LEV_FLOOR, detectTop3DistributionRegime, evaluateTop3ArenaSignal, isVerifiedFreshArenaTrigger, scoreCommanderOpportunity, enrichCommanderGoxel,
  isEligibleSpartacusUniverseRow, scoreEarlyTop3Ignition, scoreInstantVolatility, detectPredatorCounterTrap, computeVolatilePulseKinematics, computeMicropriceSignal, computePositioningTrapMatrix, computeInstitutionalFootprint, computeThesisGuard, computeAdaptiveProfitGuard, evaluateSettlementAndRolloverRegime, createLiveTop3Feed, createShadowAndRegretStore,
  commanderEntryContext, executionContextEvidence, commanderCaseDigest, spartacusExitAttribution, managementMicroContext, spartacusBarrierEdge, committeeSupportForSide, createSpartacus, createSpartacusBrain, evaluateCandidate, extractHumanChart, liquidityCheck, loadCleanKnowledge,
  readConfig, writeConfig, normalizeConfig, DEFAULT_CFG, TRAIL, TOP3_TRAIL, SETUP_TYPES, SPARTACUS_VERSION
};
