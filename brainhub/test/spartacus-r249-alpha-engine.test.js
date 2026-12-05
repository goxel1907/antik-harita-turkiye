'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, scoreCommanderOpportunity,
  scoreEarlyTop3Ignition, computeMicropriceSignal, computePositioningTrapMatrix,
  computeThesisGuard, createShadowAndRegretStore
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const { expandMarketPacket } = require('../jev-wire-market');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, spread = 0.35) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    return { openTime: ot, closeTime: ot + ms - 1, open: 100, high: 100 + spread, low: 100 - spread, close: 100, volume: 1200, quoteVolume: 120000 };
  });
}

test('R2544.249 Early Top-3 Ignition detects pre-explosion coin (+4.2% chg24, rank jump) and ranks it above overextended TOP6 LONG chase', async () => {
  const ign = scoreEarlyTop3Ignition({
    ticker: { symbol: 'EARLYUSDT', priceChangePercent: '4.2', lastPrice: '10.10', highPrice: '10.18', lowPrice: '9.50', quoteVolume: '45000000' },
    histRows: [
      { at: 1000, rank: 42, px: 10.00, qv: 43000000 },
      { at: 60000, rank: 26, px: 10.10, qv: 45000000 }
    ],
    scanData: { top3Approach: [{ symbol: 'EARLYUSDT' }], nearExplosionCandidates: [{ symbol: 'EARLYUSDT', preMove: { state: 'IGNITION', direction: 'LONG' } }] }
  });
  assert.equal(ign.eligible, true);
  assert.ok(ign.score >= 70, 'score=' + ign.score);
  assert.equal(ign.approach, 'SIKISMA_PATLAMA_ADAYI');
  assert.equal(ign.rankJump, 16);

  const oppEarly = scoreCommanderOpportunity({
    plans: [{ side: 'LONG', stopBasis: '15M_CANDLE', stopPct: 0.01, nextLiqR: 2.8, feeR: 0.12 }],
    ev: { bias: { m15: 'BULLISH', h1: 'BULLISH' }, humanChart: { paCore: { range15PosPct: 55 } } },
    uRow: { approach: 'SIKISMA_PATLAMA_ADAYI', chg24: 4.2, rankJump: 16, shortGainPct: 1.0, spreadBps: 3 },
    deriv: { oi: { delta5mPct: 0.8 } }
  });
  const oppLateTop6 = scoreCommanderOpportunity({
    plans: [{ side: 'LONG', stopBasis: '15M_CANDLE', stopPct: 0.01, nextLiqR: 2.8, feeR: 0.12 }],
    ev: { bias: { m15: 'BULLISH', h1: 'BULLISH' }, humanChart: { paCore: { range15PosPct: 86 } } },
    uRow: { approach: 'TOP3_LIDER', chg24: 28.5, spreadBps: 3 },
    deriv: { oi: { delta5mPct: -0.6 } }
  });
  assert.ok(oppEarly.longScore > oppLateTop6.longScore + 25, `early=${oppEarly.longScore} vs late=${oppLateTop6.longScore}`);
  assert.ok(oppEarly.signals.includes('EARLY_TOP3_IGNITION_LONG'));
  assert.ok(oppLateTop6.signals.includes('OVEREXTENDED_GAINER_CHASE_RISK'));
});

test('R2544.249 Positioning Trap Matrix classifies all 4 quadrants and flush reversals accurately', () => {
  const trapShort = computePositioningTrapMatrix({
    chartNow: { forming15m: { changePct: 0.65 } },
    deriv: { oi: { delta5mPct: -0.7 }, funding: { ratePct: 0.02 } },
    takerFlow: { windows: { '30s': { deltaQuote: -12000 }, '120s': { deltaQuote: -5000 } } }
  });
  assert.equal(trapShort.regime, 'EXHAUSTION_SHORT_COVER_TRAP');
  assert.equal(trapShort.favorableSide, 'SHORT');

  const squeezeLong = computePositioningTrapMatrix({
    chartNow: { forming15m: { changePct: 0.1 } },
    deriv: { oi: { delta5mPct: 1.1 }, funding: { ratePct: -0.05 } },
    takerFlow: { windows: { '30s': { deltaQuote: -200 }, '120s': { deltaQuote: 4500 } } },
    longFlow: { absorption: { side: 'BID' } }
  });
  assert.equal(squeezeLong.regime, 'SQUEEZE_FUEL_ACCUMULATION_LONG');
  assert.equal(squeezeLong.favorableSide, 'LONG');

  const breakoutLong = computePositioningTrapMatrix({
    chartNow: { forming15m: { changePct: 0.4 } },
    deriv: { oi: { delta5mPct: 0.9 }, funding: { ratePct: 0.01 } },
    takerFlow: { windows: { '30s': { deltaQuote: 18000 }, '120s': { deltaQuote: 32000 } } }
  });
  assert.equal(breakoutLong.regime, 'FRESH_CAPITAL_BREAKOUT_LONG');
  assert.equal(breakoutLong.favorableSide, 'LONG');

  const flushLong = computePositioningTrapMatrix({
    deriv: { oi: { delta5mPct: -0.2 } },
    takerFlow: { windows: { '30s': { deltaQuote: 4200 } } },
    longFlow: { absorption: { side: 'BID' }, liqCascade: { longQuote: 90000, shortQuote: 10000 } }
  });
  assert.equal(flushLong.regime, 'LONG_LIQUIDATION_FLUSH_REVERSAL');
  assert.equal(flushLong.favorableSide, 'LONG');
});

test('R2544.249 Barrier Thesis Lock holds mid-air noise inside same 15m candle while allowing new 15m invalidation and execution emergencies, and Regret Tracker scores premature cuts', async () => {
  const nowBase = Date.parse('2026-12-05T14:20:00Z');
  let now = nowBase;
  const entryClosed15 = Math.floor(nowBase / 900000) * 900000 - 1;
  const tgHold = computeThesisGuard(
    { setup: 'JEV_COMMANDER_15M', side: 'LONG', slPct: 0.01, curPct: -0.0045, bestPct: 0.001, openedAt: nowBase, entryContext: { closed15m: { at: entryClosed15 } } },
    { m15Closed: { at: entryClosed15 }, m15Trend: 'UP', m15Bos: null },
    { state: 'NEUTRAL' }
  );
  assert.equal(tgHold.barrierHoldRecommended, true);

  const tgNewClose = computeThesisGuard(
    { setup: 'JEV_COMMANDER_15M', side: 'LONG', slPct: 0.01, curPct: -0.0045, bestPct: 0.001, openedAt: nowBase, entryContext: { closed15m: { at: entryClosed15 } } },
    { m15Closed: { at: entryClosed15 + 900000 }, m15Trend: 'DOWN', m15Bos: 'BEAR_BOS' },
    { state: 'NEUTRAL' }
  );
  assert.equal(tgNewClose.barrierHoldRecommended, false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r249-lock-'));
  const dataDir = path.join(root, 'data');
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 35, leverage: 10, entryMode: 'MARKET' });
  let manageReply = 'EXIT_STRUCTURE', closedOnExchange = false;
  const sp = createSpartacus({
    root, dataDir, clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    fetchFrames: async () => ({ '5m': makeCandles(now, 300000), '15m': makeCandles(now, 900000) }),
    fetchBook: async () => ({ bid: 99.55, ask: 99.56, bq: 100, aq: 100 }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL' }),
    jevManage: async () => ({
      ok: true, called: true,
      posActions: [{ id: 'lot1', sym: 'SOLUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'STRUCTURE_INVALIDATION', decision: { choice: manageReply } }]
    }),
    transport: {
      async _fetchJson(_m, p) {
        if (p.endsWith('positionRisk')) return [{ symbol: 'SOLUSDT', positionSide: 'BOTH', positionAmt: closedOnExchange ? '0' : '3.5' }];
        if (p.endsWith('/order')) { closedOnExchange = true; return { orderId: 88, status: 'FILLED', avgPrice: '99.55', executedQty: '3.5' }; }
        if (p.endsWith('userTrades')) return [{ time: now, side: 'BUY', qty: '3.5', price: '100', realizedPnl: '0', commission: '0.1' }, { time: now, side: 'SELL', qty: '3.5', price: '99.55', realizedPnl: '-1.57', commission: '0.1' }];
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 1 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  sp._test.lots.set('lot1', {
    id: 'lot1', sym: 'SOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', qty: 3.5, origQty: 3.5,
    entryPrice: 100, curPx: 99.55, curPct: -0.0045, bestPct: 0.001, worstPct: -0.0045, slPct: 0.01, tpPct: 0.02,
    stopPx: 99, initialStopPx: 99, targetPx: 102, stopAlgoId: 1, stopPhase: 'KORUMA', stopMoves: 0, partialDone: false,
    leverage: 10, marginQuote: 35, hedge: false, openedAt: nowBase, status: 'OPEN',
    entryContext: { closed15m: { at: entryClosed15 } }
  });
  now += 61000;
  await sp.manageTick();
  assert.equal(sp.status().open.length, 1, 'EXIT_STRUCTURE inside same 15m candle at -0.45R must be held by barrier lock');
  assert.equal(sp.status().telemetry.barrierLocks, 1);

  manageReply = 'EXIT_EXECUTION';
  now += 61000;
  await sp.manageTick();
  assert.equal(sp.status().open.length, 0, 'EXIT_EXECUTION urgency bypasses thesis lock immediately');

  // Verify finalize() automatically recorded lot1 JEV_CIK and Regret Tracker resolves premature cut via 5m bars
  assert.ok(sp._test.alphaStore._rows().regrets.some(r => r.id === 'lot1'));
  sp._test.alphaStore.resolveWithBars('SOLUSDT', [
    { openTime: now + 60000, closeTime: now + 360000, open: 100, high: 101.2, low: 99.7, close: 101.1 }
  ]);
  assert.equal(sp._test.alphaStore.regretSummary().prematureCuts, 1);
});

test('R2544.249 Cont-Stoikov Microprice sets 2..8 bps IOC cap and Shadow Barrier Calibrator feeds calibration under <=48KB', async () => {
  const bullMp = computeMicropriceSignal({ bid: 100, ask: 100.02, bq: 900, aq: 100 }, 'LONG');
  assert.equal(bullMp.available, true);
  assert.equal(bullMp.recommendedIocCapBps, 8);
  const bearMp = computeMicropriceSignal({ bid: 100, ask: 100.02, bq: 100, aq: 900 }, 'LONG');
  assert.equal(bearMp.recommendedIocCapBps, 2);

  // Shadow Barrier Calibrator + WAIT forecasts from createJevClient
  const now = 1796468800000;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r249-shadow-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, marginQuote: 35, leverage: 10 });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  const client = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async () => new Response(JSON.stringify({
      answers: {
        decision: { choice: 'WAIT', confidence: 0.6 },
        p_1r_long: { noul: 0.49 }, p_1r_short: { noul: 0.35 },
        reason: { choice: 'STRUCTURE' }
      }
    }))
  });
  const waitRes = await client.sovereignSpartacusCommander({
    sym: 'SOLUSDT',
    plans: [{ side: 'LONG', px: 100, stopPx: 99, targetPx: 102, stopPct: 0.01 }],
    evidence: { binance: { book: { bid: 99.99, ask: 100 } }, evCalibration: { winR: 1.25, minEvR: 0.05, minConfidence: 0.04 } }
  });
  assert.equal(waitRes.decision, 'WAIT');
  assert.equal(waitRes.forecasts.LONG, 0.49);

  const store = createShadowAndRegretStore({ dataDir: path.join(root, 'data'), clock: () => now });
  for (let i = 0; i < 8; i++) {
    const t0 = now + i * 900000;
    store.recordForecasts({
      sym: 'SOLUSDT', closedAt: t0 - 1, packedAt: t0,
      plans: [{ side: 'LONG', px: 100, stopPx: 99 }],
      forecasts: { LONG: 0.49 }, decision: 'WAIT', oppScore: 66
    });
    store.resolveWithBars('SOLUSDT', [{ openTime: t0 + 1000, closeTime: t0 + 300000, open: 100, high: i < 5 ? 101.2 : 100.3, low: i < 5 ? 99.6 : 98.8, close: 100 }]);
  }
  const cal = store.calibrationSummary();
  assert.equal(cal.samples, 8);
  assert.equal(cal.actualHit1RPct, 63); // 5/8 = 62.5% -> 63%
  assert.equal(cal.nearEdgeHit1RPct, 63);

  // Verify <= 48KB & coreTruthProtected even with positioningMatrix, microprice, ignition, and shadowCalibration attached
  const fixtures = require('./fixtures/r241-commanders.json');
  for (const fx of fixtures) {
    const body = structuredClone(fx.body);
    body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
    body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
    body.state.record.evidence.positioningMatrix = { regime: 'FRESH_CAPITAL_BREAKOUT_LONG', favorableSide: 'LONG', oiDelta5mPct: 0.8, cvd30sUsd: 5000, fundPct: 0.01, note: 'ok' };
    body.state.record.evidence.opportunity = { bestSide: 'LONG', bestScore: 76, longScore: 76, shortScore: 20, signals: ['EARLY_TOP3_IGNITION_LONG'], microprice: { microPx: 100.01, shiftBps: 0.8, queueSupport: 0.5, capBps: 7 } };
    body.state.record.evidence.evCalibration = { winR: 1.25, minEvR: 0.05, minConfidence: 0.04, shadowCalibration: cal };
    const out = prepareDecisionRequest(body);
    assert.equal(out.ok, true, fx.id + ' must fit <=48KB');
    assert.ok(out.diagnostics.bytes <= 48000, 'bytes=' + out.diagnostics.bytes);
    assert.equal(out.diagnostics.coreTruthProtected, true);
  }
});
