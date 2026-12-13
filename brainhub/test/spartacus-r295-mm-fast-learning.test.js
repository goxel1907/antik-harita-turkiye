'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  executionContextEvidence,
  compute1mFormationAndSweep,
  evaluateFastManageTrigger,
  jevPositionReviewDue,
  JEV_POSITION_REVIEW,
  spartacusExitAttribution,
  createSpartacusBrain,
  commanderCaseDigest
} = require('../spartacus');

function make1mBars(n, fn) {
  return Array.from({ length: n }, (_, i) => {
    const base = { openTime: i * 60000, closeTime: (i + 1) * 60000 - 1, open: 100, high: 101, low: 99.5, close: 100.5, volume: 100 };
    return fn ? fn(base, i) : base;
  });
}

test('1m MM trap defense detects upper-wick sweep + BID wall pull + flow contradiction without veto', () => {
  const bars = make1mBars(20, (b, i) => {
    if (i === 19) return { ...b, open: 100.2, high: 103.5, low: 100.0, close: 100.4 }; // sweeps prior 101 high, closes back inside with huge upper wick
    return b;
  });
  const now = 20 * 60000 + 500;
  const frames = { '1m': bars, observations: { '1m': { observedAt: now - 100 } } };
  const micro = {
    state: 'TRAP_RISK_HIGH',
    preEntry: { trapRiskIndex: 0.78 },
    possibleLiquidityPulls: [{ side: 'BID', usd: 250000 }],
    flow: { window30s: { buyRatio: 0.36, trades:20,coverageMs:29000 }, window120s: { buyRatio: 0.62,trades:90,coverageMs:115000 }, cvd: { quote: -45000,asOf:now-100 } },
    l2: { spreadBps: 3 }
  };
  const kartal = {
    windows: { '30s': { valid: true, state: 'BUY_PRESSURE_WITHOUT_PROGRESS' } },
    structure: { '3m': { valid: true, state: 'HIGH_SWEEP_REJECT' }, '5m': { valid: true, state: 'INSIDE_PRIOR_RANGE' } },
    theses: { LONG: { support: [], oppose: ['30s:BUY_PRESSURE_WITHOUT_PROGRESS', '3m:HIGH_SWEEP_REJECT'] } },
    displayedLiquidity: { valid: true, pulls: 'BID', replenishment: null }
  };
  const ev = executionContextEvidence(
    { side: 'LONG', ownerTF: '1m', stopBasis: '1M_VURKAC_SWING' },
    frames, micro, now,
    { kartalGoz: kartal, higherTrends: { '5m': 'DOWN', '15m': 'DOWN' } }
  );
  assert.equal(ev.formationEvidence.tf1m.sweep, 'HIGH_SWEEP_REJECT');
  assert.equal(ev.formationEvidence.tf1m.pattern, 'PIN_BAR_REJECT_HIGH');
  assert.equal(ev.mmTrapRisk.level, 'HIGH');
  assert.ok(ev.mmTrapRisk.score >= 0.60);
  assert.equal(ev.mmTrapRisk.supportWallPulled, true);
  assert.equal(ev.mmTrapRisk.advisoryOnly, true);
  assert.equal(ev.mmTrapRisk.canVeto, false);
  assert.equal(ev.flowContradiction.active, true);
  assert.ok(ev.flowContradiction.reasons.includes('WINDOW_30S_120S_CONFLICT'));
  assert.equal(ev.multiAgentConsensus.alignment, 'OPPOSED');
  assert.equal(ev.multiAgentConsensus.higherTfAligned, false);
  assert.equal(ev.action, undefined);
  assert.equal(ev.block, undefined);
});

test('1m clean breakout + aligned flow/HTF produces LOW mmTrapRisk and ALIGNED consensus', () => {
  const bars = make1mBars(20, (b, i) => {
    if (i === 19) return { ...b, open: 100.5, high: 102.2, low: 100.4, close: 102.0 };
    return b;
  });
  const now = 20 * 60000 + 500;
  const form = compute1mFormationAndSweep(bars, 'LONG');
  assert.equal(form.pattern, 'BREAKOUT_BAR_UP');
  assert.equal(form.sweep, 'NONE');
  const ev = executionContextEvidence(
    { side: 'LONG', ownerTF: '1m' },
    { '1m': bars, observations: { '1m': { observedAt: now - 100 } } },
    { state: 'CLEAN_SUPPORT', flow: { window30s: { buyRatio: 0.68 }, window120s: { buyRatio: 0.61 } }, l2: { spreadBps: 2 } },
    now,
    {
      kartalGoz: { windows: { '30s': { valid: true, state: 'BUY_PRICE_PROGRESS' } }, theses: { LONG: { support: ['30s:BUY_PRICE_PROGRESS'], oppose: [] } } },
      higherTrends: { '5m': 'UP', '15m': 'UP' }
    }
  );
  assert.equal(ev.mmTrapRisk.level, 'LOW');
  assert.equal(ev.flowContradiction.active, false);
  assert.equal(ev.multiAgentConsensus.alignment, 'ALIGNED');
  assert.equal(ev.multiAgentConsensus.higherTfAligned, true);
});

test('omitCandles deduplicates shared short-TF candles across dual-side plans without losing metrics', () => {
  const bars = make1mBars(79);
  const now = 79 * 60000 + 500;
  const frames = { '1m': bars, '3m': bars, '5m': bars, observations: { '1m': { observedAt: now - 100 } } };
  const full = executionContextEvidence({ side: 'LONG', ownerTF: '1m' }, frames, {}, now, { omitCandles: false });
  const compact = executionContextEvidence({ side: 'SHORT', ownerTF: '1m' }, frames, {}, now, { omitCandles: true });
  assert.equal(full.closed1m.candles.length, 79);
  assert.equal(compact.closed1m.candles, undefined);
  assert.equal(compact.closed1m.candleCount, 79);
  assert.equal(compact.closed1m.candlesSharedRef, 'executionContexts[0]');
  const fullBytes = Buffer.byteLength(JSON.stringify(full));
  const compactBytes = Buffer.byteLength(JSON.stringify(compact));
  assert.ok(fullBytes - compactBytes >= 15000, `expected >=15KB saved, got ${fullBytes - compactBytes}`);
  assert.ok(compactBytes < fullBytes * 0.55);
});

test('event-driven fast management trigger closes 40s gap while preserving 6s cooldown', () => {
  const baseLot = { status: 'OPEN', side: 'LONG', slPct: 0.01, curPct: 0.001, bestPct: 0.002, lastJev: { at: 100000 } };
  // Cooldown guard (< 6s)
  const cool = evaluateFastManageTrigger({ ...baseLot, curPct: -0.004 }, { now: 105000 });
  assert.equal(cool.due, false);
  assert.equal(cool.reason, 'COOLDOWN');
  // Calm position at 7s waits
  assert.equal(evaluateFastManageTrigger(baseLot, { now: 107000 }).due, false);
  // Stop proximity at 7s triggers immediately
  const stopProx = evaluateFastManageTrigger({ ...baseLot, curPct: -0.0038 }, { now: 107000 });
  assert.equal(stopProx.due, true);
  assert.equal(stopProx.reason, 'EVENT_STOP_PROXIMITY');
  // PREDICT-like fast giveback (+0.57R -> +0.18R) at 7s triggers immediately
  const giveback = evaluateFastManageTrigger({ ...baseLot, bestPct: 0.0057, curPct: 0.0018 }, { now: 107000 });
  assert.equal(giveback.due, true);
  assert.equal(giveback.reason, 'EVENT_FAST_GIVEBACK');
  // Flow reversal at 7s triggers immediately
  const flowRev = evaluateFastManageTrigger(baseLot, { now: 107000, snap: { cvdAsOf:106900, orderFlow: { windows: { '30s': { buyRatio: 0.37,trades:10,coverageMs:29000 }, '120s': { buyRatio: 0.56,trades:40,coverageMs:118000 } } } } });
  assert.equal(flowRev.due, true);
  assert.equal(flowRev.reason, 'EVENT_FLOW_REVERSAL');
  // Support wall pull at 7s triggers immediately
  const wallPull = evaluateFastManageTrigger(baseLot, { now: 107000, snap: { localL2: { available: true, sequenceHealthy: true, ageMs: 100, liquidityPull: { side: 'BID' } } } });
  assert.equal(wallPull.due, true);
  assert.equal(wallPull.reason, 'EVENT_WALL_PULL_OR_TRAP');
  // Closed structure break at 7s triggers immediately
  const brk = evaluateFastManageTrigger(baseLot, { now: 107000, kartal: { structure: { '1m': { valid: true, observations: ['BREAK_DOWN'] } } } });
  assert.equal(brk.due, true);
  assert.equal(brk.reason, 'EVENT_STRUCTURE_BREAK');
  // Routine at 30s
  const routine = evaluateFastManageTrigger(baseLot, { now: 100000 + JEV_POSITION_REVIEW.routineMs });
  assert.equal(routine.due, true);
  assert.equal(routine.reason, 'ROUTINE');
  assert.equal(jevPositionReviewDue(baseLot, 100000 + JEV_POSITION_REVIEW.routineMs), true);
});

test('learning memory separates entryQuality, managementFlow, exitOwnership and prioritizes eligible exits in win/loss', () => {
  assert.equal(spartacusExitAttribution({ why: 'JEV_CIK' }).category, 'JEV_EXIT');
  assert.equal(spartacusExitAttribution({ why: 'KAR_STOPU' }).category, 'BOT_TP');
  assert.equal(spartacusExitAttribution({ why: 'STOP' }).category, 'BOT_SL');
  assert.equal(spartacusExitAttribution({ why: 'USER_MANUAL' }).category, 'MANUAL');
  assert.equal(spartacusExitAttribution({ why: 'EXTERNAL_UNKNOWN' }).category, 'EXTERNAL_UNKNOWN');

  const b = createSpartacusBrain();
  b.record({ id: '1', sym: 'BTCUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', exitAt: 1, why: 'KAR_STOPU', netUsd: 4, rMultiple: 1.1, mfeR: 1.4, feeUsd: 0.2, fillsVerified: true, exitQuantityComplete:true, stopBasis: '1M_VURKAC_SWING', top3Agent: 'TOP3_PULLBACK_CONTINUATION', mmTrapRisk: { level: 'LOW', score: 0 } });
  b.record({ id: '2', sym: 'BTCUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', exitAt: 2, why: 'STOP', netUsd: -2, rMultiple: -0.9, mfeR: 0.6, feeUsd: 0.2, fillsVerified: true, exitQuantityComplete:true, mmTrapRisk: { level: 'HIGH', score: 0.75 } });
  // Newer manual win and external unknown loss must stay in overall money but not overwrite eligible bot exit examples
  b.record({ id: '3', sym: 'ETHUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', exitAt: 3, why: 'USER_MANUAL', netUsd: 10, rMultiple: 2.5, mfeR: 2.5, feeUsd: 0.2, fillsVerified: true, exitQuantityComplete:true });
  b.record({ id: '4', sym: 'ETHUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', exitAt: 4, why: 'EXTERNAL_UNKNOWN', netUsd: -5, rMultiple: -1.5, mfeR: 0.1, feeUsd: 0.2, fillsVerified: true, exitQuantityComplete:true });

  const ctx = b.jevContext('SOLUSDT', 'LONG', 'JEV_COMMANDER_15M', 'LIVE');
  assert.equal(ctx.overall.n, 4);
  assert.equal(ctx.overall.netUsd, 7);
  assert.equal(ctx.exitLearning.eligible.n, 2);
  assert.equal(ctx.exitLearning.excluded.n, 2);
  assert.ok(ctx.cases.every(c => c.exitAttribution.exitLearningEligible));
  assert.ok(ctx.cases.every(c => c.entryQuality && c.managementFlow));
  const wire = commanderCaseDigest(ctx);
  assert.ok(wire.cases.some(c => c.why === 'KAR_STOPU' && c.exitAttribution.category === 'BOT_TP'));
  assert.ok(wire.cases.some(c => c.why === 'STOP' && c.exitAttribution.category === 'BOT_SL' && c.managementFlow.mmTrapRisk.level === 'HIGH'));
});

test('Kartal Goz computes CKS L1-OFI, Kyle Lambda absorption vs thin-book squeeze, and runner exit timing', () => {
  const { createKartalGoz } = require('../kartal-goz');
  const kg = createKartalGoz();
  const now = 600000;
  // Case A: Heavy buying ($50k net) with near-zero price progress (1 bps) -> Kyle's Lambda ABSORPTION_CONFIRMED for LONG
  const absObs = kg({
    symbol: 'TOP1USDT', now, rank: 1, tier: 'TOP3',
    stream: {
      symbol: 'TOP1USDT', available: true, asOf: now - 200, bookAsOf: now - 150, cvdAsOf: now - 100, spreadBps: 2,
      orderFlow: { windows: { '30s': { buyRatio: 0.78, priceMoveBps: 1.0, trades: 120, coverageMs: 28000, buyQuote: 70000, sellQuote: 20000 } } },
      level1Ofi: { windows: { '5s': { available: true, transitions: 4, coverageMs: 4100, normalizedOfi: -0.62 }, '15s': { available: true, transitions: 10, coverageMs: 14000, normalizedOfi: -0.45 } } }
    }
  });
  assert.equal(absObs.kyleLambda.valid, true);
  assert.equal(absObs.kyleLambda.regime, 'ABSORPTION_CONFIRMED');
  assert.equal(absObs.subMinute.l1Ofi.ofi5s, -0.62);
  assert.equal(absObs.runnerExitEvidence.LONG.state, 'TOXIC_REVERSAL_ALERT');
  assert.ok(absObs.theses.SHORT.support.includes('5s_15s:L1_OFI_SELL_PRESSURE'));
  // Fast manage trigger fires immediately at 7s on second-level toxic OFI
  const trigToxic = evaluateFastManageTrigger(
    { status: 'OPEN', side: 'LONG', slPct: 0.01, curPct: 0.004, bestPct: 0.005, lastJev: { at: now - 7000 } },
    { now, kartal: absObs }
  );
  assert.equal(trigToxic.due, true);
  assert.equal(trigToxic.reason, 'EVENT_SECOND_OFI_REVERSAL');

  // Case B: Aligned L1-OFI + 30s price progress + thin-book impulse -> STRONG_CONTINUATION (carry runner, do not cut early)
  const contObs = kg({
    symbol: 'TOP2USDT', now, rank: 2, tier: 'TOP3',
    stream: {
      symbol: 'TOP2USDT', available: true, asOf: now - 100, bookAsOf: now - 100, cvdAsOf: now - 100, spreadBps: 2,
      orderFlow: { windows: { '30s': { buyRatio: 0.72, priceMoveBps: 24, trades: 90, coverageMs: 29000, buyQuote: 20000, sellQuote: 8000 } } },
      level1Ofi: { windows: { '5s': { available: true, transitions: 4, coverageMs: 4100, normalizedOfi: 0.58 }, '15s': { available: true, transitions: 10, coverageMs: 14000, normalizedOfi: 0.44 } } }
    }
  });
  assert.equal(contObs.kyleLambda.regime, 'THIN_BOOK_IMPULSE');
  assert.equal(contObs.runnerExitEvidence.LONG.state, 'STRONG_CONTINUATION');
  assert.equal(contObs.canVeto, false);
});

test('Kartal Goz computes VPIN burst, L1-L20 divergence, OI/Funding squeeze, and quiet-quote Kyle Lambda (JOEUSDT case)', () => {
  const { createKartalGoz } = require('../kartal-goz');
  const kg = createKartalGoz();
  const now = 900000;
  // Case A: JOEUSDT-style quiet book (quote 10.3s old) + fresh trade stream (3.8s old) + 15s/30s trades >= 15s coverage
  // Plus OI +2.2%, Funding -0.04%, VPIN toxic buy burst -> SHORT_SQUEEZE_FUEL + valid kyleLambda even though windows['30s'].valid stays false
  const squeezeObs = kg({
    symbol: 'JOEUSDT', now, rank: 5, tier: 'TOP6',
    deriv: { symbol:"JOEUSDT", available:true, asOf:now, bucketTimes:{oiDelta5m:now-300000}, oiDelta5mPct: 2.2, fundingRate: -0.0004, funding: { time:now, markPrice: 0.02185, indexPrice: 0.02181 } },
    stream: {
      symbol: 'JOEUSDT', available: true, asOf: now - 3800, bookAsOf: now - 10374, cvdAsOf: now - 3800, spreadBps: 4.5,
      orderFlow: {
        windows: {
          '5s': { buyQuote: 9000, sellQuote: 1000, trades: 12, coverageMs: 4000 },
          '15s': { buyQuote: 11000, sellQuote: 1500, trades: 22, coverageMs: 14000 },
          '30s': { buyRatio: 0.805, priceMoveBps: 46, trades: 50, coverageMs: 27288, buyQuote: 11632, sellQuote: 2812 }
        }
      }
    }
  });
  assert.equal(squeezeObs.windows['30s'].valid, false); // strict 5s book contract untouched
  assert.equal(squeezeObs.kyleLambda.valid, true);
  assert.equal(squeezeObs.kyleLambda.regime, 'THIN_BOOK_IMPULSE');
  assert.equal(squeezeObs.vpinBurst.valid, true);
  assert.equal(squeezeObs.vpinBurst.toxicBurst, true);
  assert.equal(squeezeObs.derivativesRegime.regime, 'SHORT_SQUEEZE_FUEL');
  assert.ok(squeezeObs.theses.LONG.support.includes('DERIV:SHORT_SQUEEZE_FUEL'));
  assert.ok(squeezeObs.theses.LONG.support.includes('5s_15s:VPIN_TOXIC_BURST_BUY'));

  // Case B: Fresh book with L1 buy surge (+0.60) but L20 heavy ask wall (-0.40) -> L1_L20_DIVERGENCE trap warning
  const divObs = kg({
    symbol: 'TRAPUSDT', now,
    deriv: { symbol:"TRAPUSDT", available:true, asOf:now, bucketTimes:{oiDelta5m:now-300000}, funding:{time:now}, oiDelta5mPct: -1.4, fundingRate: 0.0001 },
    stream: {
      symbol: 'TRAPUSDT', available: true, asOf: now - 100, bookAsOf: now - 100, cvdAsOf: now - 100, spreadBps: 2,
      depthAsOf:now-100, depth20Imbalance: -0.40,
      observedLiquidations: { available: true, coverageMs:120000, asOf: now - 200, shortLiquidatedQuote: 12000, longLiquidatedQuote: 500 },
      level1Ofi: { windows: { '5s': { available: true, transitions: 4, coverageMs: 4100, normalizedOfi: 0.60, micropriceBps: -1.2 }, '15s': { available: true, transitions: 10, coverageMs: 14000, normalizedOfi: 0.35 } } }
    }
  });
  assert.equal(divObs.multiLevelBook.alignment, 'L1_L20_DIVERGENCE');
  assert.equal(divObs.derivativesRegime.regime, 'FORCED_SHORT_LIQ_EXHAUSTION');
  assert.equal(divObs.runnerExitEvidence.LONG.state, 'ABSORPTION_EXHAUSTION');
});

test('management loop forwards live 30m/1h/4h formations, OBs and trends in chartPulse.higherPulse within ~2KB', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const spLib = require('../spartacus');
  const { createJevClient } = require('../jev-decision');
  let now = Date.parse('2026-12-13T00:00:30Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-higher-pulse-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config/jev.json'), '{"enabled":true}');
  spLib.writeConfig(root, { enabled: true, test: false, live: true, marginQuote: 20, leverage: 10, entryMode: 'MARKET' });
  const mkBars = (ms, n = 64) => Array.from({ length: n }, (_, i) => {
    const at = Math.floor(now / ms) * ms - (n - i) * ms;
    const base = 100 + i * 0.2;
    return { openTime: at, closeTime: at + ms - 1, open: base, high: base + 0.4, low: base - 0.3, close: base + 0.15, volume: 1000, quoteVolume: 100000, takerBuyQuote: 60000 };
  });
  let sent = null;
  const client = createJevClient({
    root,
    apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_u, opts) => {
      sent = JSON.parse(opts.body);
      return new Response(JSON.stringify({ answers: { pos_1: { choice: 'HOLD_THESIS', confidence: 0.7 } } }));
    }
  });
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }), credentialsReady: () => true,
    fetchFrames: async () => ({
      '1m': mkBars(60000), '5m': mkBars(300000), '15m': mkBars(900000),
      '30m': mkBars(1800000), '1h': mkBars(3600000), '4h': mkBars(14400000),
      observations: { '1m': { observedAt: now } }
    }),
    fetchBook: async symbol => ({ symbol, exchangeAt:now, receivedAt:now, bid: 100, ask: 100.01, bq: 50, aq: 50 }),
    microstructureOf: async () => ({ available: true, asOf: now, state: 'CLEAN_SUPPORT' }),
    jevManage: client.sovereignSpartacusManage,
    transport: {
      async _fetchJson(_m, url, { params = {} } = {}) {
        if (url.endsWith('exchangeInfo')) return { symbols: [{ symbol: 'JOEUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '.01', minQty: '.01' }, { filterType: 'PRICE_FILTER', tickSize: '.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (url.endsWith('leverage')) return { leverage: 10 };
        if (url.endsWith('positionRisk')) return [{ symbol: 'JOEUSDT', positionAmt: '2' }];
        if (url.endsWith('order')) return { orderId: 1, status: 'FILLED', executedQty: params.quantity, avgPrice: '100' };
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 1 }; }
    }
  });
  const lot = await sp.openLot({
    cand: { sym: 'JOEUSDT', side: 'LONG', setup: 'SWEEP_RECLAIM', stopBasis: '1M_VURKAC_SWING', px: 100, stopPx: 98, targetPx: 104, stopPct: 0.02, targetPct: 0.04, rr: 2 },
    book: { bid: 99.99, ask: 100, bq: 50, aq: 50 }, entryStyle: 'MARKET', leverageWant: 10
  });
  assert.equal(lot.ok, true);
  sp._test.lots.get(lot.id).lastJev = { action: 'APPROVE', at: now - 31000 };
  await sp.manageTick();
  const pos = sent.state.record.openPositions[0];
  assert.ok(pos.chartPulse.higherPulse['30m'] && pos.chartPulse.higherPulse['1h'] && pos.chartPulse.higherPulse['4h']);
  assert.equal(pos.chartPulse.higherPulse['1h'].trend, 'UP');
  assert.ok(pos.chartPulse.higherPulse['1h'].orderBlocks);
  assert.ok(Buffer.byteLength(JSON.stringify(pos.chartPulse.higherPulse)) <= 2500);
  assert.ok(pos.executionContext.multiAgentConsensus.supportingAgents.some(x => x.includes('1h') && x.includes('4h')));
});

test('1m/5m plans bypass 15m barrier thesis lock so JEV EXIT_NOW executes immediately', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const spLib = require('../spartacus');
  const { createJevClient } = require('../jev-decision');
  let now = Date.parse('2026-12-13T00:10:00Z');
  const entryClosed15 = Math.floor(now / 900000) * 900000 - 1;
  // Direct computeThesisGuard check: 5m and 1m plans must NEVER set barrierHoldRecommended=true; 15m still does
  const g5 = spLib.computeThesisGuard(
    { setup: 'JEV_COMMANDER_15M', stopBasis: '5M_SWING_3BAR', side: 'SHORT', slPct: 0.01, curPct: -0.0061, bestPct: 0.003, openedAt: now - 120000, priceAt: now, entryContext: { closed15m: { at: entryClosed15 } } },
    { m15Closed: { at: entryClosed15 }, m15Trend: 'DOWN' }, { state: 'NEUTRAL' }
  );
  assert.equal(g5.barrierHoldRecommended, false);
  const g1 = spLib.computeThesisGuard(
    { setup: 'JEV_COMMANDER_15M', stopBasis: '1M_VURKAC_SWING', side: 'LONG', slPct: 0.01, curPct: -0.0061, bestPct: 0.003, openedAt: now - 120000, priceAt: now, entryContext: { closed15m: { at: entryClosed15 } } },
    { m15Closed: { at: entryClosed15 }, m15Trend: 'UP' }, { state: 'NEUTRAL' }
  );
  assert.equal(g1.barrierHoldRecommended, false);

  // Full manageTick integration (EDENUSDT-like): 5M_SWING_3BAR at -0.61R with JEV EXIT_FLOW closes immediately
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-5m-exit-now-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config/jev.json'), '{"enabled":true}');
  spLib.writeConfig(root, { enabled: true, test: false, live: true, marginQuote: 20, leverage: 10, entryMode: 'MARKET' });
  const mkBars = (ms, n = 64) => Array.from({ length: n }, (_, i) => {
    const at = Math.floor(now / ms) * ms - (n - i) * ms;
    return { openTime: at, closeTime: at + ms - 1, open: 100, high: 100.3, low: 99.7, close: 100, volume: 1000 };
  });
  let closedOrderSent = false;
  const client = createJevClient({
    root, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async () => new Response(JSON.stringify({ answers: { pos_1: { choice: 'EXIT_FLOW', confidence: 0.72 } } }))
  });
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }), credentialsReady: () => true,
    fetchFrames: async () => ({ '1m': mkBars(60000), '5m': mkBars(300000), '15m': mkBars(900000), observations: { '1m': { observedAt: now } } }),
    fetchBook: async symbol => ({ symbol, exchangeAt:now, receivedAt:now, bid: 100.61, ask: 100.62, bq: 50, aq: 50 }),
    microstructureOf: async () => ({ available: true, asOf: now, state: 'ADVERSE_FLOW' }),
    jevManage: client.sovereignSpartacusManage,
    transport: {
      async _fetchJson(_m, url, { params = {} } = {}) {
        if (url.endsWith('exchangeInfo')) return { symbols: [{ symbol: 'EDENUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '.01', minQty: '.01' }, { filterType: 'PRICE_FILTER', tickSize: '.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (url.endsWith('leverage')) return { leverage: 10 };
        if (url.endsWith('positionRisk')) return [{ symbol: 'EDENUSDT', positionAmt: '-2' }];
        if (url.endsWith('order')) { if (params.reduceOnly === 'true') closedOrderSent = true; return { orderId: 2, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.61' }; }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 1 }; },
      async cancelAlgo() { return { ok: true }; }
    }
  });
  const lot = await sp.openLot({
    cand: { sym: 'EDENUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', stopBasis: '5M_SWING_3BAR', px: 100, stopPx: 101, targetPx: 98, stopPct: 0.01, targetPct: 0.02, rr: 2 },
    book: { bid: 100, ask: 100.01, bq: 50, aq: 50 }, entryStyle: 'MARKET', leverageWant: 10
  });
  sp.onPrice('EDENUSDT', 100.61, 100.62, now);
  sp._test.lots.get(lot.id).lastJev = { action: 'APPROVE', at: now - 31000 };
  await sp.manageTick();
  assert.equal(closedOrderSent, true);
  assert.equal(sp._test.telemetry.barrierLocks, 0);
});

test('scoreInstantVolatility ranks live 1m/5m/15m speed + volume burst above stale 24h range coins', () => {
  const { scoreInstantVolatility } = require('../spartacus');
  const now = 1_000_000_000;
  const staleCoin = scoreInstantVolatility({
    ticker: { symbol: 'STALE24USDT', lastPrice: 100, highPrice: 120, lowPrice: 95, quoteVolume: 144_000_000 },
    histRows: [
      { at: now - 840000, px: 100.0, qv: 143_920_000 },
      { at: now - 300000, px: 100.1, qv: 143_970_000 },
      { at: now - 60000, px: 100.05, qv: 143_990_000 }
    ],
    now
  });
  const liveBurstCoin = scoreInstantVolatility({
    volumePair:{complete:true,last:500000,previous:100000},
    ticker: { symbol: 'BURST1MUSDT', lastPrice: 104.5, highPrice: 105, lowPrice: 99, quoteVolume: 144_000_000 },
    histRows: [
      { at: now - 840000, px: 99.5, qv: 140_000_000 },
      { at: now - 300000, px: 100.5, qv: 141_500_000 },
      { at: now - 60000, px: 102.0, qv: 143_200_000 }
    ],
    now
  });
  assert.equal(liveBurstCoin.hasInstant, true);
  assert.ok(liveBurstCoin.move1mPct >= 2.4 && liveBurstCoin.move5mPct >= 3.9 && liveBurstCoin.move15mPct >= 5.0);
  assert.ok(liveBurstCoin.volAccel >= 4.0);
  assert.ok(liveBurstCoin.instantScore > staleCoin.instantScore * 5);
});
