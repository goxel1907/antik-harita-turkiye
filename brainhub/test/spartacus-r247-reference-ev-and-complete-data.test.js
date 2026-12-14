'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { createSpartacus, writeConfig, spartacusBarrierEdge } = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const { expandMarketPacket } = require('../jev-wire-market');
const { buildMarketMakerEvidence } = require('../market-maker-evidence');
const marketLib = require('../market');
const engine = require('../engine');

function makeFrames(now, spread = 0.35) {
  return Object.fromEntries([['5m', 300000], ['15m', 900000], ['1h', 3600000], ['4h', 14400000]].map(([tf, ms]) => {
    const bars = Array.from({ length: 64 }, (_, i) => {
      const ot = Math.floor(now / ms) * ms - (64 - i) * ms;
      return { openTime: ot, closeTime: ot + ms - 1, open: 100, high: 100 + spread, low: 100 - spread, close: 100, volume: 1200, quoteVolume: 120000 };
    });
    return [tf, bars];
  }));
}

function makeAnalyses(frames) {
  return Object.fromEntries(Object.entries(frames).map(([tf, bars]) => [tf, engine.structure(bars, tf)]));
}

test('R2544.247 EV_WIN_R=1.25 allows p1R=0.52 Commander trade through evGate and aligns sovereignSpartacusCommander calibration text', async () => {
  const now = 1796464805000;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r247-ev-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: true, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 35, leverage: 10, maxStopPct: 0.035 });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  const frames = makeFrames(now, 1.0);
  const analyses = makeAnalyses(frames);
  const quote = { bid: 100, ask: 100.02, bq: 50, aq: 50 };
  let capturedWire = null;
  let orderCount = 0;

  const client = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, init) => {
      capturedWire = JSON.parse(init.body);
      return new Response(JSON.stringify({
        answers: {
          decision: { choice: 'SHORT', confidence: 0.35 },
          p_1r_long: { noul: 0.40 },
          p_1r_short: { noul: 0.52 },
          reason: { choice: 'STRUCTURE' }
        }
      }));
    }
  });

  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    fetchUniverse: async () => [{ symbol: 'VVVUSDT', quoteVolume: 50e6, priceChangePercent: 12, approach: 'TOP3_CANDIDATE' }],
    fetchFrames: async () => frames,
    fetchBook: async () => quote,
    derivativesOf: async () => ({ available: true, asOf: now, funding: { basisBps: 5 } }),
    microstructureOf: async () => ({ available: true, depth20Usd: 25000, l2DepthUsd: 40000 }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 100, sellQuote: 300, deltaQuote: -200, buyPct: 25, trades: 4 }, '120s': { buyQuote: 500, sellQuote: 900, deltaQuote: -400, buyPct: 35.7, trades: 12 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: 100, microstructure: { available: true, ...quote } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: client.sovereignSpartacusCommander,
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'VVVUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { orderCount++; return { orderId: 901, symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: '100' }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 777 }; }
    }
  });

  await sp.scanTick();
  const st = sp.status();
  assert.equal(orderCount, 1, 'p1R=0.52 SHORT should pass EV_WIN_R=1.25 gate');
  assert.equal(st.evCalibration.winR, 1.25);
  assert.equal(st.telemetry.evGate.passed, 1);
  assert.equal(st.telemetry.evGate.evOnly, 0);
  assert.ok(capturedWire.state.description.includes('record.evidence.evCalibration'));
  const ev = expandMarketPacket(capturedWire.state.record.evidence);
  assert.equal(ev.evCalibration.winR, 1.25);
  assert.equal(ev.radar.approach, 'TOP3_CANDIDATE');
  assert.ok(spartacusBarrierEdge(0.52, 0.02) > 0.05);
});

test('R2544.247 buildMarketMakerEvidence preserves L2 notionals and server spartacusMicrostructure exposes l2DepthUsd + REST fallbacks when WS warms', () => {
  const mm = buildMarketMakerEvidence({
    streaming: {
      available: true, asOf: 1000, cvdQuote120s: 1200, cvdTrades120s: 10, cvdAgeMs: 50,
      localL2: { available: true, state: 'HEALTHY', sequenceHealthy: true, ageMs: 40, confidence: 0.9, confidenceQuality: 'FULL', multiLevelOfi: 0.25, depthImbalance: 0.12, bidNotional: 34500.5, askNotional: 28900.25 }
    }
  });
  assert.equal(mm.localL2.bidNotional, 34500.5);
  assert.equal(mm.localL2.askNotional, 28900.25);
  assert.equal(typeof marketLib.cachedRestDepth, 'function');
  assert.equal(typeof marketLib.cachedRestCvd120, 'function');

  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvSrc.indexOf('function spartacusMicrostructure(');
  const end = srvSrc.indexOf('function spartacusLiquidations(');
  assert.ok(start > 0 && end > start);
  const fnCode = srvSrc.slice(start, end);

  const now = Date.now();
  const warmingMockMarket = {
    marketStream: {
      ensureSymbol() {},
      ensureLocalL2() {},
      snapshot: () => ({
        available: false, reason: 'STREAM_WARMING_OR_STALE', source: 'Binance USD-M public WebSocket',
        localL2: { available: true, multiLevelOfi: 0.15, depthImbalance: 0.08, confidence: 0.88, bidNotional: 42000, askNotional: 38000 }
      })
    },
    cachedRestDepth: () => ({
      at: now - 500, bidNotional: 11000, askNotional: 9500, spreadBps: 3.1, depth20Imbalance: 0.07,
      depthSoftContext: { bidTotalUsd: 11000, askTotalUsd: 9500, wallPressure: 0.1, bidWallShare: 0.3, askWallShare: 0.2, micropriceBps: 0.4 }
    }),
    cachedRestCvd120: () => ({ cvdQuote: -4500, trades: 42, coverageMs: 120000, complete: true, lastTradeAt: now - 100 })
  };
  const scope = { market: warmingMockMarket, buildMarketMakerEvidence };
  vm.runInNewContext(fnCode + '; this.fn = spartacusMicrostructure;', scope);
  const warmed = scope.fn('VVVUSDT', 'SHORT', null);
  assert.equal(warmed.available, true, 'must use REST depth20/CVD fallback instead of STREAM_WARMING_OR_STALE');
  assert.equal(warmed.source, 'BINANCE_REST_DEPTH20_FALLBACK');
  assert.equal(warmed.depth20Usd, 9500);
  assert.equal(warmed.l2DepthUsd, 38000);
  assert.equal(warmed.cvdQuote120s, -4500);
  assert.equal(warmed.cvdTrades120s, 42);

  const healthyScope = {
    market: {
      marketStream: {
        ensureSymbol() {},
        ensureLocalL2() {},
        snapshot: () => ({
          available: true, source: 'Binance USD-M public WebSocket', asOf: now, depthAsOf: now,
          spreadBps: 2.5, depth20Imbalance: 0.11, depth20BidNotional: 15000, depth20AskNotional: 12500,
          cvdQuote120s: 2200, cvdTrades120s: 20, cvdAsOf: now, cvdAgeMs: 10, cvdCoverageMs: 120000, cvdComplete: true,
          localL2: { available: true, state: 'HEALTHY', sequenceHealthy: true, ageMs: 20, confidence: 0.9, confidenceQuality: 'FULL', multiLevelOfi: 0.2, depthImbalance: 0.1, bidNotional: 51000, askNotional: 44000 }
        })
      },
      cachedRestDepth: () => null,
      cachedRestCvd120: () => null
    },
    buildMarketMakerEvidence
  };
  vm.runInNewContext(fnCode + '; this.fn = spartacusMicrostructure;', healthyScope);
  const healthy = healthyScope.fn('STRKUSDT', 'LONG', null);
  assert.equal(healthy.available, true);
  assert.equal(healthy.depth20Usd, 12500);
  assert.equal(healthy.l2DepthUsd, 44000);
});

test('R2544.247 scanTick prioritizes coins with executable LONG/SHORT plans before WAIT-only coins, and still evaluates plans=[] when none exist', async () => {
  const now = 1796464805000;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r247-prio-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, maxStopPct: 0.025, minStopPct: 0.0055, minLiqRoomR: 1.5 });
  const emptyFrames = makeFrames(now, 4.0);
  const tradableFrames = makeFrames(now, 0.35);
  const reviewed = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [{ symbol: 'NOPLANUSDT', quoteVolume: 90e6 }, { symbol: 'HASPLANUSDT', quoteVolume: 80e6 }],
    fetchFrames: async sym => sym === 'NOPLANUSDT' ? emptyFrames : tradableFrames,
    fetchBook: async () => ({ bid: 100, ask: 100.01, bq: 50, aq: 50 }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: makeAnalyses(sym === 'NOPLANUSDT' ? emptyFrames : tradableFrames), livePrice: 100, microstructure: { available: true, bid: 100, ask: 100.01 } }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async ({ sym }) => { reviewed.push(sym); return { ok: true, called: true, decision: 'WAIT', reason: 'STRUCTURE' }; }
  });
  await sp.scanTick();
  assert.deepEqual(reviewed, ['HASPLANUSDT'], 'scan 1 must review executable-plan coin first');
  await sp.scanTick();
  // R2544.308 C: sunulabilir plani olmayan aday JEV'e yalniz WAIT menusuyle gitmez (14.12 olcumu: 269 cagrinin 17'si bostu).
  assert.deepEqual(reviewed, ['HASPLANUSDT'], 'scan 2 must NOT spend a JEV call on a plans=[] coin');
  assert.ok(sp.status().telemetry.planYokAtlanan >= 1);
  const noPlanRow = sp.status().universe.find(u => u.sym === 'NOPLANUSDT');
  assert.ok(noPlanRow, 'NOPLANUSDT evren satiri olmali');
  assert.ok(noPlanRow.skipReason && noPlanRow.skipReason !== 'JEV_INCELENDI', 'plansiz aday nedenle atlanir: ' + noPlanRow.skipReason);
});

test('R2544.247 <=48KB wireRank=0 packets keep full research & advisories, while oversized fixtures fit <=48KB', () => {
  const fixtures = require('./fixtures/r241-commanders.json');
  for (const fx of fixtures) {
    const body = structuredClone(fx.body);
    body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
    body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
    if (body.state.record.evidence?.sameModeCases?.LONG) {
      body.state.record.evidence.sameModeCases.LONG.advisories = ['Son net kazanc STRK SHORT'];
    }
    const out = prepareDecisionRequest(body);
    assert.equal(out.ok, true, fx.id + ' must fit <=48KB');
    assert.ok(out.diagnostics.bytes <= 48000);
    assert.equal(out.diagnostics.coreTruthProtected, true);
  }

  const unFitted = structuredClone(fixtures[0].body);
  unFitted.state.coreMarketPacket = expandMarketPacket(unFitted.state.coreMarketPacket);
  unFitted.state.record.evidence = expandMarketPacket(unFitted.state.record.evidence);
  unFitted.state.coreMarketPacket.chartOverlayLevels = null;
  unFitted.state.coreMarketPacket.timingFrames = {};
  unFitted.state.coreMarketPacket.higherContext = {};
  unFitted.state.record.evidence.githubReferences = (unFitted.state.record.evidence.githubReferences || []).slice(0, 8);
  unFitted.state.record.evidence.verifiedResearch = [{ topic: 'SFP', verifiedAt: '2026-12-04', summary: 'Complete unclipped summary inside 48KB.', keyPoints: ['kp1'], sourceUrls: ['https://example.com'] }];
  unFitted.state.record.evidence.localResearch = [
    { topic: 'A', source: 'book', rule: 'Rule one' },
    { topic: 'B', source: 'book', rule: 'Rule two preserved in full under 48KB' }
  ];
  unFitted.state.record.evidence.sameModeCases.LONG.advisories = ['Keep full advisory under 48KB'];
  const cleanOut = prepareDecisionRequest(unFitted);
  assert.equal(cleanOut.ok, true);
  assert.ok(cleanOut.diagnostics.bytes <= 48000);
  assert.equal(cleanOut.body.state.record.evidence.wire, undefined);
  assert.equal(cleanOut.body.state.coreMarketPacket?.wire?.values, undefined);
  assert.ok(!cleanOut.diagnostics.trimStepsApplied.includes('COMMANDER_OPTIONAL_CONTEXT_FIT'), 'must not run commanderFit when <=48KB with wireRank=0');
  assert.equal(cleanOut.body.state.record.evidence.verifiedResearch[0].summary, 'Complete unclipped summary inside 48KB.');
  assert.equal(cleanOut.body.state.record.evidence.localResearch[1].rule, 'Rule two preserved in full under 48KB');
  assert.deepEqual(cleanOut.body.state.record.evidence.sameModeCases.LONG.advisories, ['Keep full advisory under 48KB']);
});
