'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, computeInstitutionalFootprint,
  scoreCommanderOpportunity, createShadowAndRegretStore
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const { expandMarketPacket } = require('../jev-wire-market');
const engine = require('../engine');

function makeUpCandles(now, ms, count = 64, spread = 0.90) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const base = 100 + i * 0.12;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: base, high: base + spread, low: base - spread * 0.5, close: base + 0.10,
      volume: 1500, quoteVolume: 150000
    };
  });
}

test('R2544.250 Whale/MM footprint blocks counter-whale SHORT & retail distribution trap while allowing MM stop-hunt reversal even when 5m/15m/1h are UP', async () => {
  // 1. Active whale/TWAP LONG accumulation (STRKUSDT scenario)
  const whaleLongFp = computeInstitutionalFootprint({
    takerFlow: { available: true, windows: { '30s': { buyPct: 73.6, trades: 498, deltaQuote: 136938 }, '120s': { buyQuote: 483121, sellQuote: 303251, buyPct: 61.44, trades: 1718, deltaQuote: 179870 } } },
    deriv: { oi: { delta5mPct: 0.38 }, funding: { ratePct: -0.004 }, topTraderPosLS: 1.62, globalAccLS: 0.98 },
    humanChart: { paCore: { sweeps15m: { long: 0, short: 0 }, sweeps5m: { long: 0, short: 0 } }, wicksAndTraps: { breakoutTraps: [] } },
    book: { bid: 0.04749, ask: 0.04750, bq: 5291, aq: 2965 }
  });
  assert.equal(whaleLongFp.regime, 'WHALE_ALGO_TWAP_ACCUMULATION_LONG');
  assert.equal(whaleLongFp.activeTrainSide, 'LONG');
  assert.equal(whaleLongFp.reversalConfirmed, false);

  const opp = scoreCommanderOpportunity({
    plans: [
      { side: 'LONG', stopBasis: '5M_SWING_3BAR', stopPct: 0.025, nextLiqR: 3.0, feeR: 0.04 },
      { side: 'SHORT', stopBasis: '5M_SWING_3BAR', stopPct: 0.025, nextLiqR: 5.0, feeR: 0.04 }
    ],
    ev: { bias: { m15: 'BULLISH', h1: 'BULLISH' }, humanChart: { paCore: { range15PosPct: 92 } } },
    uRow: { approach: 'TOP3_LIDER', chg24: 40.9, spreadBps: 2.1 },
    micro: { state: 'MIXED_OR_NEUTRAL', depth20Imbalance: -0.2 }, // static depth leans ask, but live taker is 73.6% BUY!
    deriv: { oi: { delta5mPct: 0.38 } },
    takerFlow: { available: true, windows: { '30s': { buyPct: 73.6, trades: 498 }, '120s': { buyPct: 61.44, trades: 1718 } } },
    institutionalFootprint: whaleLongFp
  });
  assert.equal(opp.bestSide, 'LONG');
  assert.ok(!opp.signals.includes('GAINER_EXHAUSTION_SHORT'), 'must NOT stamp GAINER_EXHAUSTION_SHORT while whales are accumulating');

  // 2. MM Stop-Hunt Reversal SHORT (allowed even when 5m/15m/1h are UP!)
  const mmRevShort = computeInstitutionalFootprint({
    takerFlow: { available: true, windows: { '30s': { buyPct: 38.0, trades: 180, deltaQuote: -24000 }, '120s': { buyQuote: 90000, sellQuote: 120000, buyPct: 42.8, trades: 520, deltaQuote: -30000 } } },
    deriv: { oi: { delta5mPct: -0.32 }, funding: { ratePct: 0.03 } },
    humanChart: { paCore: { sweeps15m: { long: 0, short: 1 }, sweeps5m: { long: 0, short: 0 } }, wicksAndTraps: { breakoutTraps: [] } },
    shortFlow: { absorption: { side: 'ASK' } },
    book: { bid: 100, ask: 100.02, bq: 100, aq: 600 }
  });
  assert.equal(mmRevShort.regime, 'MM_STOP_HUNT_REVERSAL_SHORT');
  assert.equal(mmRevShort.favorableSide, 'SHORT');
  assert.equal(mmRevShort.reversalConfirmed, true);

  // 3. Late crowded retail distribution trap (FIGHTUSDT 19:15 top)
  const lateTrap = computeInstitutionalFootprint({
    takerFlow: { available: true, windows: { '30s': { buyPct: 59, trades: 533 }, '120s': { buyQuote: 92673, sellQuote: 76662, buyPct: 54.7, trades: 2194 } } },
    deriv: { oi: { delta5mPct: -0.02 }, funding: { ratePct: 0.2028 } },
    book: { bid: 0.02255, ask: 0.022557, bq: 821, aq: 4456 } // queueImb = -0.689
  });
  assert.equal(lateTrap.regime, 'MM_LATE_RETAIL_DISTRIBUTION_TRAP');
  assert.equal(lateTrap.trapAgainstSide, 'LONG');

  // 4. End-to-end commander scan:
  //    a) Against whale LONG train -> SHORT is blocked by SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT
  //    b) Confirmed MM_STOP_HUNT_REVERSAL_SHORT on UP candles -> SHORT is ALLOWED & uses SMART_LIMIT on wide/thin book!
  const now = Date.parse('2026-12-03T14:20:00+03:00');
  const frames = {
    '5m': makeUpCandles(now, 300000),
    '15m': makeUpCandles(now, 900000),
    '1h': makeUpCandles(now, 3600000),
    '4h': makeUpCandles(now, 14400000)
  };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, bars]) => [tf, engine.structure(bars, tf)]));
  analyses['15m'].liquiditySweep = { side: 'SHORT' };
  const lastPx = frames['15m'].at(-1).close;

  // 4a: counter-whale block
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-whale-'));
  writeConfig(rootA, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 35, leverage: 10, maxStopPct: 0.04 });
  let ordersA = 0;
  const spA = createSpartacus({
    root: rootA, dataDir: path.join(rootA, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', quoteVolume: 200e6, priceChangePercent: 40 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: lastPx, ask: lastPx * 1.0002, bq: 5000, aq: 2500 }),
    derivativesOf: async () => ({ available: true, oi: { delta5mPct: 0.45 }, funding: { ratePct: -0.01 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: 'NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 120000, sellQuote: 30000, deltaQuote: 90000, buyPct: 80, trades: 300 }, '120s': { buyQuote: 350000, sellQuote: 150000, deltaQuote: 200000, buyPct: 70, trades: 900 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: lastPx, microstructure: { available: true } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.56, confidence: 0.4, reason: 'STRUCTURE' }),
    transport: { _fetchJson: async (_m, ep) => { if (ep === '/fapi/v1/order') ordersA++; return {}; } }
  });
  await spA.scanTick();
  assert.equal(ordersA, 0);
  assert.equal(spA.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);

  // 4b: confirmed MM reversal SHORT with UP trends AND thin/wide book -> fills via SMART_LIMIT IOC!
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-mmrev-'));
  writeConfig(rootB, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 35, leverage: 10, maxStopPct: 0.04 });
  let orderTypeSent = null;
  const spB = createSpartacus({
    root: rootB, dataDir: path.join(rootB, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'REVUSDT', quoteVolume: 50e6, priceChangePercent: 18 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: lastPx, ask: Number((lastPx * 1.0005).toFixed(4)), bq: 500, aq: 2500 }), // 5 bps spread >= 4.5 -> triggers SMART_LIMIT
    derivativesOf: async () => ({ available: true, oi: { delta5mPct: -0.45 }, funding: { ratePct: 0.02 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 4000, state: 'NEUTRAL', absorption: { side: 'ASK' } }),
    liquidationsOf: async () => ({ ws15m: { longUsd: 2000, shortUsd: 80000 } }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 15000, sellQuote: 35000, deltaQuote: -20000, buyPct: 30, trades: 120 }, '120s': { buyQuote: 50000, sellQuote: 80000, deltaQuote: -30000, buyPct: 38, trades: 400 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: lastPx, microstructure: { available: true } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async ({ evidence }) => {
      assert.equal(evidence.institutionalFootprint.regime, 'MM_STOP_HUNT_REVERSAL_SHORT');
      return { ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.56, confidence: 0.4, reason: 'STRUCTURE' };
    },
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'REVUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { orderTypeSent = params.type + ':' + (params.timeInForce || ''); return { orderId: 101, symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(lastPx) }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 202 }; }
    }
  });
  await spB.scanTick();
  // R2544.308 E: 5m+15m UP ve 1h DOWN degil -> SHORT istisnasiz kesilir (400 CANLI islemde ters trend n22, -0,40R, -45,70 $).
  // MM donus istisnasi yalniz kayda (golgeIstisna) yazilir; sonucu golge karnede izlenir.
  assert.equal(orderTypeSent, null, 'counter-trend SHORT must be blocked by R2544.308 E even with MM reversal');
  assert.equal(spB.status().telemetry.blocked.SPARTACUS_COUNTER_TREND_GATE, 1);
  assert.equal(spB.status().telemetry.tersTrendBlocks, 1);
  assert.equal(spB.status().universe[0].skipReason, 'TERS_TREND');

  // 4c: ayni ince/genis kitap, trend yonunde LONG -> panel MARKET olsa da IOC LIMIT korumasi kendiliginden kullanilir.
  const rootC = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-ioc-'));
  writeConfig(rootC, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 35, leverage: 10, maxStopPct: 0.04 });
  let orderTypeSentC = null;
  const spC = createSpartacus({
    root: rootC, dataDir: path.join(rootC, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'REVUSDT', quoteVolume: 50e6, priceChangePercent: 18 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: lastPx, ask: Number((lastPx * 1.0005).toFixed(4)), bq: 2500, aq: 500 }), // 5 bps spread >= 4.5 -> SMART_LIMIT
    derivativesOf: async () => ({ available: true, oi: { delta5mPct: 0.20 }, funding: { ratePct: 0.005 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 4000, state: 'NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 33000, sellQuote: 17000, deltaQuote: 16000, buyPct: 66, trades: 140 }, '120s': { buyQuote: 90000, sellQuote: 60000, deltaQuote: 30000, buyPct: 60, trades: 420 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: lastPx, microstructure: { available: true } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.60, confidence: 0.6, reason: 'STRUCTURE' }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'REVUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order' && params.timeInForce === 'GTX') throw Object.assign(new Error('post only'), { requestSent: true, body: { code: -5022 } }); // R2544.311: maker olamadı → taker korumalı gitmeli
        if (ep === '/fapi/v1/order') { orderTypeSentC = params.type + ':' + (params.timeInForce || ''); return { orderId: 102, symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(params.price || lastPx) }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 203 }; }
    }
  });
  await spC.scanTick();
  assert.equal(orderTypeSentC, 'LIMIT:IOC', 'wide/thin book MUST automatically use IOC LIMIT protection even when panel is MARKET; skip=' + spC.status().universe[0]?.skipReason);
});

test('R2544.250 Empirical Bayes Shadow Calibration lifts underpredicted LONG p1R across EV gate and shrinks unbacked SHORT p1R', () => {
  const now = 1796480000000;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-cal-'));
  const store = createShadowAndRegretStore({ dataDir: path.join(root, 'data'), clock: () => now });
  for (let i = 0; i < 14; i++) {
    const t0 = now + i * 900000;
    store.recordForecasts({
      sym: 'TESTLONGUSDT', closedAt: t0 - 1, packedAt: t0,
      plans: [{ side: 'LONG', px: 100, stopPx: 98.5 }],
      forecasts: { LONG: 0.45 }, decision: 'WAIT', oppScore: 80
    });
    store.resolveWithBars('TESTLONGUSDT', [{
      openTime: t0, closeTime: t0 + 299999, open: 100,
      high: i < 12 ? 101.8 : 100.5, low: i < 12 ? 99.5 : 98.2, close: 100
    }]);

    store.recordForecasts({
      sym: 'TESTSHORTUSDT', closedAt: t0 - 1, packedAt: t0,
      plans: [{ side: 'SHORT', px: 100, stopPx: 101.5 }],
      forecasts: { SHORT: 0.48 }, decision: 'WAIT', oppScore: 55
    });
    store.resolveWithBars('TESTSHORTUSDT', [{
      openTime: t0, closeTime: t0 + 299999, open: 100,
      high: i < 3 ? 100.5 : 101.8, low: i < 3 ? 98.0 : 99.5, close: 100
    }]);
  }
  const calSum = store.calibrationSummary();
  assert.ok(calSum.bySide.LONG.samples >= 12);
  assert.ok(calSum.bySide.LONG.actualHit1RPct >= 80);

  const up = store.calibrateApprovedP1R(0.47, 'LONG', {
    institutionalFootprint: { favorableSide: 'LONG', activeTrainSide: 'LONG', trapAgainstSide: null, reversalConfirmed: false },
    oppScore: 84
  });
  assert.ok(up.p1R >= 0.51, 'LONG p1R should calibrate upward when empirical hit rate is >80%, got ' + up.p1R);
  assert.equal(up.reason, 'SHADOW_EMPIRICAL_UNDERPREDICTION_FIX');

  const down = store.calibrateApprovedP1R(0.51, 'SHORT', {
    institutionalFootprint: { favorableSide: null, activeTrainSide: null, trapAgainstSide: null, reversalConfirmed: false },
    oppScore: 55
  });
  assert.ok(down.p1R < 0.51, 'Unbacked SHORT p1R should shrink downward when empirical hit rate is low, got ' + down.p1R);
  assert.equal(down.reason, 'SHADOW_EMPIRICAL_OVERPREDICTION_SHRINK');
});

test('R2544.250 commanderFit ULTRA shrinks hyper-dense >52KB Commander payloads under 48,000 bytes with coreTruthProtected=true', () => {
  const fixtures = require('./fixtures/r241-commanders.json');
  const body = structuredClone(fixtures[0].body);
  body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
  body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
  // Inflate realistic sections to >53 KB like STRKUSDT / IDOLUSDT / MEMEUSDT
  for (const tf of ['30m', '45m', '1h', '4h', '1d']) {
    if (body.state.coreMarketPacket.higherContext?.[tf]) {
      body.state.coreMarketPacket.higherContext[tf].readout = 'Dense historical higher timeframe analysis text '.repeat(22);
    }
  }
  for (const tf of ['5m', '15m']) {
    if (body.state.coreMarketPacket.coreFrames?.[tf]) {
      body.state.coreMarketPacket.coreFrames[tf].fairValueGapHistory = Array.from({ length: 16 }, (_, i) => ({
        side: 'BULL', low: 90 + i, high: 91 + i, status: 'MITIGATED', touchedAt: 1796000000000 + i * 60000
      }));
    }
  }
  body.state.record.evidence.verifiedResearch = Array.from({ length: 3 }, (_, i) => ({
    topic: 'Research ' + i, summary: 'Detailed market microstructure summary '.repeat(14),
    keyPoints: ['Observation ' + i, 'Secondary ' + i], sourceUrls: ['https://example.com/' + i]
  }));
  body.state.record.evidence.localResearch = Array.from({ length: 3 }, (_, i) => ({
    topic: 'Local ' + i, source: 'notes', rule: 'Extended rule text '.repeat(15)
  }));
  assert.ok(Buffer.byteLength(JSON.stringify(body), 'utf8') > 52000);

  const res = prepareDecisionRequest(body);
  assert.equal(res.ok, true, res.diagnostics.blockReason);
  assert.ok(res.diagnostics.bytes <= 48000, 'bytes=' + res.diagnostics.bytes);
  assert.equal(res.diagnostics.coreTruthProtected, true);
});

test('R2544.250 YARI_KORUMA pulls stop at +0.50R, partialDone redirects duplicate PARTIAL_TP to TIGHTEN, and <75s 15m bar skips non-reversal', async () => {
  const nowBase = Date.parse('2026-12-05T14:20:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-mgmt-'));
  writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: false, marginQuote: 35, leverage: 10 });
  let stopMovedTo = null;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => nowBase, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async sym => ({ symbol:sym, receivedAt:nowBase, exchangeAt:nowBase, bid: 101.04, ask: 101.05, bq: 100, aq: 100 }),
    transport: {
      async _fetchJson() { return []; },
      async placeRunnerStop(args) { stopMovedTo = args.triggerPrice; return { ok: true, algoId: 55 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  sp._test.lots.set('lotY', {
    id: 'lotY', sym: 'FIGHTUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE',
    qty: 100, origQty: 100, entryPrice: 100, curPx: 100.8, curPct: 0.008, bestPct: 0.0104, worstPct: 0,
    slPct: 0.02, tpPct: 0.04, stopPx: 98, initialStopPx: 98, targetPx: 104, stopAlgoId: 1,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 10, marginQuote: 35,
    tickSize: 0.01, lotStep: 0.01, hedge: false, openedAt: nowBase, status: 'OPEN'
  });
  await sp.manageTick();
  const lotY = sp._test.lots.get('lotY');
  assert.equal(lotY.stopPhase, 'YARI_KORUMA', 'reaching +0.52R MUST pull initial -1R stop to -0.38R');
  assert.ok(stopMovedTo > 99.2 && stopMovedTo < 99.3, 'expected ~99.24, got ' + stopMovedTo);

  // Duplicate PARTIAL_TP when partialDone=true redirects to TIGHTEN and moves stop
  lotY.partialDone = true;
  lotY.bestPct = 0.016; // +0.80R
  lotY.curPct = 0.014;  // +0.70R
  const resTight = await sp.applyJevManage('lotY', 'PARTIAL_TP', { now: nowBase + 5000, reason: 'PROFIT_PROTECTION' });
  assert.equal(resTight.ok, true, 'duplicate PARTIAL_TP on partialDone=true MUST redirect cleanly to TIGHTEN');
  assert.ok(lotY.stopPx > 100, 'redirected TIGHTEN should lock stop above entry');

  // Manage prompt explicitly warns JEV when partialDone=true
  let manageSent = null;
  const jRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-jev-m-'));
  fs.mkdirSync(path.join(jRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(jRoot, 'config', 'jev.json'), '{"enabled":true}');
  const client = createJevClient({
    root: jRoot, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_u, init) => {
      manageSent = JSON.parse(init.body);
      return new Response(JSON.stringify({ answers: { pos_1: { choice: 'TIGHTEN_PROFIT', confidence: 0.6 } } }));
    }
  });
  await client.sovereignSpartacusManage({
    openPositions: [{ id: 'lotY', sym: 'SOXLUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', pnlR: 0.82, partialDone: true, stopPhase: 'BASABAS' }]
  });
  assert.match(manageSent.questions.pos_1.instructions, /ALREADY TAKEN.*do NOT repeat PARTIAL_PROFIT/);

  // < 75s before 15m close skips non-reversal JEV call without consuming reviewedCandles
  const endNow = Date.parse('2026-12-03T14:29:15+03:00'); // 45s left
  const endFrames = {
    '5m': makeUpCandles(endNow, 300000),
    '15m': makeUpCandles(endNow, 900000),
    '1h': makeUpCandles(endNow, 3600000),
    '4h': makeUpCandles(endNow, 14400000)
  };
  const endAnalyses = Object.fromEntries(Object.entries(endFrames).map(([tf, bars]) => [tf, engine.structure(bars, tf)]));
  let jevCallsEnd = 0;
  const endPx = endFrames['15m'].at(-1).close;
  const endRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r250-end15-'));
  writeConfig(endRoot, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', maxStopPct: 0.04 });
  const spEnd = createSpartacus({
    root: endRoot, dataDir: path.join(endRoot, 'data'), clock: () => endNow, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', quoteVolume: 50e6, priceChangePercent: 10 }],
    fetchFrames: async () => endFrames,
    fetchBook: async () => ({ bid: endPx, ask: endPx * 1.0002, bq: 500, aq: 500 }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: endAnalyses, livePrice: endPx, microstructure: { available: true } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async () => { jevCallsEnd++; return { ok: true, called: true, decision: 'WAIT', reason: 'STRUCTURE' }; }
  });
  await spEnd.scanTick();
  assert.equal(jevCallsEnd, 0, 'non-reversal coin in final 75s of 15m bar must skip JEV');
  assert.equal(spEnd.status().telemetry.candleEndSkips, 1);
});
