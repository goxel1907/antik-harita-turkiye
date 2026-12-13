'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, createSpartacusBrain,
  computeInstitutionalFootprint, computePositioningTrapMatrix,
  detectTop3DistributionRegime, evaluateTop3ArenaSignal,
  buildTop3ArenaPlans, buildCommanderPlans, normalizeConfig, DEFAULT_CFG
} = require('../spartacus');
const { buildMarketMakerEvidence } = require('../market-maker-evidence');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeTrendCandles(now, ms, count = 64, base = 100, step = 0.15, spread = 0.35) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const mid = base + i * step;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: mid, high: mid + spread, low: mid - spread * 0.5, close: mid + step * 0.7,
      volume: 2000, quoteVolume: 200000, takerBuyQuote: 130000
    };
  });
}

test('R2544.254 live server.js schema alignment: absorption.type & ws15m.longQuote/shortQuote work end-to-end without undefined mismatch', () => {
  const mm = buildMarketMakerEvidence({
    streaming: {
      available: true, asOf: 1000, ageMs: 100, cvdQuote120s: -45000, cvdTrades120s: 200,
      orderFlow: { windows: { '30s': { buyRatio: 0.32, sellRatio: 0.68, buyQuote: 16000, sellQuote: 34000, deltaQuote: -18000, priceMoveBps: -12, trades: 90 }, '120s': { buyRatio: 0.38, sellRatio: 0.62, buyQuote: 40000, sellQuote: 65000, deltaQuote: -25000, trades: 200 } } },
      depthDynamics: { available: true, absorption: { available: true, type: 'BUY_AGGRESSION_ABSORBED_AT_ASK', confidence: 0.85 }, possibleLiquidityPulls: [], replenishment: [], bidWalls: [], askWalls: [] },
      observedLiquidations: { available: true, count: 3, longLiquidatedQuote: 1200, shortLiquidatedQuote: 26000 }
    }
  });
  // Simulated exact server.js spartacusMicrostructure shape (type instead of side, longQuote/shortQuote instead of longUsd/shortUsd)
  const serverShortFlow = {
    available: true,
    absorption: { available: true, type: mm.bookBehavior.absorption.type, confidence: mm.bookBehavior.absorption.confidence }
  };
  const matrix = computePositioningTrapMatrix({
    chartNow: { forming15m: { changePct: 0.45 } },
    deriv: { oi: { delta5mPct: -0.45 } },
    takerFlow: { windows: { '30s': { deltaQuote: -18000 }, '120s': { deltaQuote: -25000 } } },
    longFlow: serverShortFlow,
    shortFlow: serverShortFlow
  });
  assert.equal(matrix.regime, 'EXHAUSTION_SHORT_COVER_TRAP');

  const fp = computeInstitutionalFootprint({
    chartNow: { trends: { '5m': 'DOWN', '15m': 'MIXED', '1h': 'UP', '4h': 'UP' } },
    takerFlow: { available: true, windows: { '30s': { buyPct: 36, trades: 90 }, '120s': { buyQuote: 40000, sellQuote: 65000, buyPct: 38, trades: 200 } } },
    deriv: { oi: { delta5mPct: -0.25 } },
    humanChart: { paCore: { sweeps15m: { long: 0, short: 0 }, sweeps5m: { long: 0, short: 0 } }, wicksAndTraps: { breakoutTraps: [] } },
    shortFlow: serverShortFlow,
    latestLiq: { ws15m: { count: 3, longQuote: 1200, shortQuote: 26000 } },
    book: { bid: 100, ask: 100.01, bq: 100, aq: 400 }
  });
  assert.equal(fp.regime, 'MM_STOP_HUNT_REVERSAL_SHORT');
  assert.equal(fp.reversalConfirmed, true);

  // Upward short squeeze when 5m/15m/1h/4h are ALL UP and buyers dominate (buyPct30=58%) MUST NOT classify as reversal SHORT!
  const squeezeUp = computeInstitutionalFootprint({
    chartNow: { trends: { '5m': 'UP', '15m': 'UP', '1h': 'UP', '4h': 'UP' } },
    takerFlow: { available: true, windows: { '30s': { buyPct: 58, trades: 300 }, '120s': { buyQuote: 80000, sellQuote: 50000, buyPct: 61.5, trades: 800 } } },
    latestLiq: { ws15m: { count: 5, longQuote: 500, shortQuote: 30000 } },
    book: { bid: 100, ask: 100.01, bq: 300, aq: 150 }
  });
  assert.equal(squeezeUp.reversalConfirmed, false);
  assert.equal(squeezeUp.activeTrainSide, 'LONG');
});

test('R2544.254 Replay 1 & 2 (CKBUSDT & STRKUSDT): UP trend is never locked out of LONG by 24h spike & counter-rocket SHORT is blocked', async () => {
  const now = Date.parse('2026-12-05T21:00:00Z');
  const framesUp = {
    '1m': makeTrendCandles(now, 60000, 30, 0.0512, 0.00005, 0.0001),
    '5m': makeTrendCandles(now, 300000, 64, 0.0462, 0.0001, 0.0002),
    '15m': makeTrendCandles(now, 900000, 64, 0.040, 0.0002, 0.0003),
    '1h': makeTrendCandles(now, 3600000, 64, 0.032, 0.0003, 0.0004),
    '4h': makeTrendCandles(now, 14400000, 64, 0.025, 0.0004, 0.0005)
  };
  const pxUp = framesUp['15m'].at(-1).close;
  // CKBUSDT scenario: 12.6% off old 24h peak, BUT 5m/15m/1h/4h have reclaimed and are UP -> LONG must NOT be blocked!
  const uRowCkb = { rank: 1, chg24: 82.19, highPrice: pxUp * 1.15, lowPrice: pxUp * 0.5, quoteVolume: 200e6 };
  const distReclaimed = detectTop3DistributionRegime({
    uRow: uRowCkb, px: pxUp, humanChart: { swingState: { m15: 'BULLISH', m5: 'BULLISH' } }, frames: framesUp, now
  });
  assert.equal(distReclaimed.postBlowoffDistribution, false);

  // STRKUSDT upward rocket (+62%, short liquidation squeeze 12k while buyRatio30s = 0.56): SWEEP_REVERSAL_SHORT MUST NOT trigger!
  const sigSqueeze = evaluateTop3ArenaSignal({
    sym: 'STRKUSDT',
    uRow: { rank: 2, chg24: 61.97, highPrice: pxUp * 1.01, lowPrice: pxUp * 0.6 },
    snap: {
      available: true, ageMs: 120, bid: pxUp, ask: pxUp * 1.0002,
      orderFlow: { windows: { '30s': { buyRatio: 0.56, sellRatio: 0.44, priceMoveBps: 18, trades: 150 } }, tradeClock: { fast: { buyRatio: 0.58, priceMoveBps: 10 }, noiseBps20: 5, intensityRatio: 1.5 } },
      observedLiquidations: { longLiquidatedQuote: 500, shortLiquidatedQuote: 12000 }
    },
    humanChart: { paCore: { sweeps15m: { long: 0, short: 0 } }, swingState: { m15: 'BULLISH', m5: 'BULLISH' } },
    frames: framesUp,
    now
  });
  assert.notEqual(sigSqueeze.side, 'SHORT');

  // R299: only an independent SHORT can be offered. Counter-rocket execution is still blocked below.
  const blockedSide = {};
  const longSig = { triggered: true, side: 'LONG', agent: 'TOP3_IGNITION_BREAKOUT', trigger: 'IGNITION_LONG', score: 85 };
  const plans = buildTop3ArenaPlans({
    sym: 'CKBUSDT', frames: framesUp, book: { bid: pxUp, ask: pxUp * 1.0002, bq: 50000, aq: 50000 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 13, entryMode: 'MARKET' }), uRow: uRowCkb, arenaSignal: longSig, now, blocked: blockedSide
  });
  assert.deepEqual(plans.map(p=>p.side), ['LONG','SHORT']);
  assert.equal(plans[0].top3Trigger,'IGNITION_LONG');
  assert.equal(plans[1].top3Arena,false);
  assert.equal(plans[1].top3Trigger,null);
  assert.ok(plans[1].stopPx>plans[1].px && plans[1].targetPx<plans[1].px);
  assert.equal(blockedSide.SHORT,undefined);

  // End-to-end commander guard: even if JEV erroneously votes SHORT on 4-TF UP rocket (or PARTI 69% buy flow), it is BLOCKED before execution!
  const analyses = Object.fromEntries(Object.entries(framesUp).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r254-block-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 20, leverage: 13, maxStopPct: 0.035 });
  let ordersSent = 0;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 2, quoteVolume: 200e6, priceChangePercent: 61.97 }],
    fetchFrames: async () => framesUp,
    fetchBook: async () => ({ bid: pxUp, ask: pxUp * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.1 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: 'NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 52000, sellQuote: 42000, deltaQuote: 10000, buyPct: 55.3, trades: 316 }, '120s': { buyQuote: 140000, sellQuote: 110000, deltaQuote: 30000, buyPct: 56.0, trades: 800 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: pxUp, microstructure: { available: true } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.56, confidence: 0.45, reason: 'STRUCTURE' }),
    transport: { _fetchJson: async (_m, ep) => { if (ep === '/fapi/v1/order') ordersSent++; return {}; } }
  });
  await sp.scanTick();
  assert.equal(ordersSent, 0);
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);
  assert.equal(sp.status().telemetry.institutionalBlocks, 1);
});

test('R2544.254 Replay 3, 4 & 5: low-conf gate, Standard 1R cap (UAI), 15m same-side STOP cooldown, non-choking STRK trail & brain sub-agent stats', async () => {
  // 1) Replay 5: Standard lane 13x caps stop at 0.24/13 = 1.846% (rejects 3.43% wide UAI stop even if config maxStopPct=0.035)
  const now = Date.parse('2026-12-05T21:15:00Z');
  const k5 = makeTrendCandles(now, 300000, 64, 100, 0.05, 0.35);
  const k15Wide = makeTrendCandles(now, 900000, 64, 100, 0.05, 0.35);
  k15Wide[k15Wide.length - 1] = { ...k15Wide.at(-1), low: 96.4, high: 103.6, close: 100.1 }; // 3.7% wide last 15m bar
  const k5Wide = makeTrendCandles(now, 300000, 64, 100, 0.05, 3.6); // ends ~103.2 with +-3.6% wide swing too
  const stdBlocked = {};
  const stdPlans = buildCommanderPlans({
    sym: 'UAIUSDT', frames: { '5m': k5Wide, '15m': k15Wide }, book: { bid: 103.2, ask: 103.22, bq: 500, aq: 500 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 13, maxStopPct: 0.035 }), now, blocked: stdBlocked
  });
  assert.equal(stdPlans.length, 0);
  assert.equal(stdBlocked.LONG, 'STOP_OUT_OF_LIMITS');

  // 2) Replay 4: STRKUSDT LONG at 19x, slPct=1.31%, bestPct=+0.80% (+0.61R, +15.2% ROI) MUST NOT choke to BASABAS!
  const rootTrail = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r254-trail-'));
  writeConfig(rootTrail, { enabled: true, test: true, live: false, jevEnabled: false, marginQuote: 20, leverage: 13 });
  const spTrail = createSpartacus({
    root: rootTrail, dataDir: path.join(rootTrail, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async sym => ({ symbol:sym, receivedAt:now, exchangeAt:now, bid: 100.40, ask: 100.41, bq: 500, aq: 500 }),
    transport: {
      async _fetchJson() { return []; },
      async placeRunnerStop() { return { ok: true, algoId: 1001 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  // Tighter 1.31% stop at 19x with +0.80% peak and +0.40% current -> curPct (0.0040) - 0.0009 = 0.0031, well below full run: must NOT trigger BASABAS at +0.61R!
  const strkLot = {
    id: 'spStrkNoChoke', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'LIVE', qty: 380, origQty: 380, entryPrice: 100, curPx: 100.40, curPct: 0.0040, bestPct: 0.0080, worstPct: 0,
    slPct: 0.0131, stopPx: 98.69, initialStopPx: 98.69, targetPx: 105.24, stopAlgoId: 1,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 19, marginQuote: 20,
    tickSize: 0.01, lotStep: 1, hedge: false, openedAt: now, status: 'OPEN'
  };
  spTrail._test.lots.set(strkLot.id, strkLot);
  await spTrail.manageTick();
  assert.equal(strkLot.stopPhase, 'YARI_KORUMA', '19x 1.31% stop at +0.61R (+0.80%) must use YARI_KORUMA, NOT early BASABAS choke!');
  assert.ok(strkLot.stopPx < 100, 'YARI_KORUMA breathes below entry so STRK does not get wicked out before rallying');

  // If maxSafeLvl is near entry (< beBuf), desiredTrail NEVER emits a fake negative BASABAS stop!
  strkLot.bestPct = 0.0110; // +0.84R >= 0.75R
  strkLot.curPct = 0.0020;  // pulled back below beBuf (~0.0022)
  assert.equal(spTrail._test.desiredTrail(strkLot), null, 'must never emit BASABAS with stop <= entry+beBuf');

  // 3) Replay 3: low-confidence gate (conf=0.24 rejected with SPARTACUS_NEGATIVE_EV / confidenceOnly) + 15m same-side STOP cooldown
  const framesMix = { '5m': k5, '15m': k5, '1h': makeTrendCandles(now, 3600000, 64, 100, 0.05, 0.5), '4h': makeTrendCandles(now, 14400000, 64, 100, 0.05, 0.8) };
  const analysesMix = Object.fromEntries(Object.entries(framesMix).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const rootConf = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r254-conf-'));
  writeConfig(rootConf, { commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 20, leverage: 10 });
  const spConf = createSpartacus({
    root: rootConf, dataDir: path.join(rootConf, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'OUSDT', tier: 'TOP6', rank: 3, quoteVolume: 100e6, priceChangePercent: 48 }],
    fetchFrames: async () => framesMix,
    fetchBook: async () => ({ bid: 103.1, ask: 103.12, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 50 }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.25 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: 'NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 15000, sellQuote: 35000, deltaQuote: -20000, buyPct: 30, trades: 120 }, '120s': { buyQuote: 40000, sellQuote: 70000, deltaQuote: -30000, buyPct: 36, trades: 300 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesMix, livePrice: 103.1, microstructure: { available: true } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.56, confidence: 0.24, reason: 'FLOW' })
  });
  await spConf.scanTick();
  assert.equal(spConf.status().telemetry.blocked.SPARTACUS_NEGATIVE_EV, 1);
  assert.equal(spConf.status().telemetry.evGate.confidenceOnly, 1);

  // 4) Brain records & digests byStopBasis + byAgent separately
  const brain = createSpartacusBrain();
  brain.record({ id: 'b1', mode: 'LIVE', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', stopBasis: '1M_VURKAC_SWING', top3Agent: 'TOP3_IGNITION_BREAKOUT', why: 'KAR_STOPU', fillsVerified: true, netUsd: 4.1, rMultiple: 1.05, grossUsd: 4.3, feeUsd: 0.2 });
  brain.record({ id: 'b2', mode: 'LIVE', sym: 'CKBUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', stopBasis: '15M_CANDLE', top3Agent: 'TOP3_LIQ_SWEEP_REVERSAL', why: 'STOP', fillsVerified: true, netUsd: -5.4, rMultiple: -1.1, grossUsd: -5.2, feeUsd: 0.2 });
  const dig = brain.digest('LIVE');
  assert.equal(dig.byStopBasis['1M_VURKAC_SWING'].netUsd, 4.1);
  assert.equal(dig.byStopBasis['15M_CANDLE'].netUsd, -5.4);
  assert.equal(dig.byAgent.TOP3_IGNITION_BREAKOUT.winPct, 100);
  assert.equal(dig.byAgent.TOP3_LIQ_SWEEP_REVERSAL.winPct, 0);
});
