'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  createSpartacus, writeConfig, normalizeConfig, DEFAULT_CFG,
  buildCommanderPlans, scoreCommanderOpportunity, enrichCommanderGoxel
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const { expandMarketPacket } = require('../jev-wire-market');
const { buildMarketMakerEvidence } = require('../market-maker-evidence');
const marketLib = require('../market');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, spread = 0.35, tailWide = false) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const isLast = i === count - 1;
    const sp = tailWide && isLast ? 4.2 : spread;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: 100, high: 100 + sp, low: 100 - sp, close: 100,
      volume: 1200, quoteVolume: 120000
    };
  });
}

test('R2544.248 spartacusLiquidations maps liquidationHistory.clusters() count & directional above24h/below24h', () => {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvSrc.indexOf('function spartacusLiquidations(');
  const end = srvSrc.indexOf('async function spartacusDerivatives(');
  assert.ok(start > 0 && end > start);
  const fnCode = srvSrc.slice(start, end);

  const scope = {
    market: {
      liquidationHistory: {
        clusters: () => ({
          available: true, windowH: 24, count: 42, coverageH: 18.5,
          clusters: [
            { price: 103.5, side: 'SHORT_LIQUIDATED', quote: 55000, count: 12, hoursAgo: 1.2, distPct: 3.5 },
            { price: 101.2, side: 'SHORT_LIQUIDATED', quote: 25000, count: 5, hoursAgo: 0.4, distPct: 1.2 },
            { price: 98.5, side: 'LONG_LIQUIDATED', quote: 75000, count: 15, hoursAgo: 0.8, distPct: -1.5 },
            { price: 95.0, side: 'LONG_LIQUIDATED', quote: 40000, count: 10, hoursAgo: 4.1, distPct: -5.0 }
          ]
        })
      },
      marketStream: { snapshot: () => null },
      compactLiquidationContext: x => x,
      positionLiquidations: () => ({ observed: { zones: [] }, modeled: { available: false } })
    }
  };
  vm.runInNewContext(fnCode + '; this.fn = spartacusLiquidations;', scope);
  const out = scope.fn('SOLUSDT', 100);
  assert.equal(out.events24h, 42);
  assert.equal(out.above24h.length, 2);
  assert.equal(out.above24h[0].price, 101.2);
  assert.equal(out.below24h.length, 2);
  assert.equal(out.below24h[0].price, 98.5);
});

test('R2544.248 spartacusMicrostructure uses cachedRestL2Depth and seeded localL2 so l2DepthUsd is never null', () => {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvSrc.indexOf('function spartacusMicrostructure(');
  const end = srvSrc.indexOf('function spartacusLiquidations(');
  assert.ok(start > 0 && end > start);
  const fnCode = srvSrc.slice(start, end);
  const now = Date.now();

  const scope = {
    market: {
      marketStream: {
        ensureSymbol() {},
        ensureLocalL2() {},
        snapshot: () => ({ available: false, reason: 'STREAM_WARMING_OR_STALE', source: 'Binance USD-M public WebSocket', localL2: { available: false, state: 'WARMING' } })
      },
      cachedRestDepth: () => ({ at: now - 200, bidNotional: 18000, askNotional: 15000, spreadBps: 2.2, depth20Imbalance: 0.09, depthSoftContext: { bidTotalUsd: 18000, askTotalUsd: 15000 } }),
      cachedRestCvd120: () => ({ cvdQuote: 2500, trades: 18, coverageMs: 120000, complete: true, lastTradeAt: now - 100 }),
      cachedRestL2Depth: () => ({ available: true, at: now - 150, source: 'BINANCE_REST_DEPTH500_30BPS', bidNotional: 64000, askNotional: 52000, imbalance: 0.1034, bidWalls: [{ price: 99.8, quote: 14000, persistence: 0.5 }], askWalls: [] })
    },
    buildMarketMakerEvidence
  };
  vm.runInNewContext(fnCode + '; this.fn = spartacusMicrostructure;', scope);
  const res = scope.fn('PROMUSDT', 'LONG', null);
  assert.equal(res.available, true);
  assert.equal(res.depth20Usd, 15000);
  assert.equal(res.l2DepthUsd, 52000);
  assert.equal(res.localL2.source, 'BINANCE_REST_DEPTH500_30BPS');
  assert.equal(res.bidWalls.length, 1);
  assert.equal(typeof marketLib.ensureRestL2Depth, 'function');
  assert.equal(typeof marketLib.cachedRestL2Depth, 'function');
});

test('R2544.248 enrichCommanderGoxel fills all 9/9 screens from live market state and preserves mocks', () => {
  const mockOnly = { ok: true, against: 4, screens: [{ k: 'AKIS', a: true, t: 'alıcı/satıcı 0.5' }] };
  assert.deepEqual(enrichCommanderGoxel(mockOnly, 'LONG', {}), mockOnly);

  const preEntry = {
    ok: true, checked: true, against: 1, big: 0, needBig: 1, support: false, atLevel: false, why: null,
    screens: [
      { k: 'GRAFIK', a: null, t: 'giriş öncesi' },
      { k: 'KAR', a: null, t: 'giriş öncesi' },
      { k: 'AKIS', a: true, t: 'alıcı/satıcı 0.72' },
      { k: 'DEFTER', a: false, t: '%1 içinde denge +0.05' },
      { k: 'TUREV', a: null, t: 'giriş öncesi' },
      { k: 'TREND', a: false, t: '1sa UP • 4sa UP' },
      { k: 'SEVIYE', a: false, t: 'yakında seviye yok' },
      { k: 'FORMASYON', a: false, t: 'karşı formasyon yok' },
      { k: 'TESTERE', a: false, t: 'range kenarında değil' }
    ]
  };
  const enriched = enrichCommanderGoxel(preEntry, 'LONG', {
    humanChart: { wicksAndTraps: { m15Candle: { dir: 'BEAR', bodyPct: 30, upperWickPct: 52, lowerWickPct: 18 } } },
    chartNow: { closed15m: { break: null } },
    deriv: { oi: { delta5mPct: -1.45 }, funding: { ratePct: 0.02 } },
    plan: { stopPct: 0.008, nextLiqR: 2.3 }
  });
  assert.equal(enriched.screens.some(s => s.t === 'giriş öncesi'), false);
  assert.equal(enriched.against, 4); // AKIS (true) + GRAFIK (52% opp wick) + KAR (0.15R > 0.12) + TUREV (-1.45% OI drop)
});

test('R2544.248 two-stage commanderFit SOFT preserves 3/3 localResearch rules and advisories under 48KB while falling back to TIGHT for oversized fixtures', () => {
  const fixtures = require('./fixtures/r241-commanders.json');
  for (const fx of fixtures) {
    const body = structuredClone(fx.body);
    body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
    body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
    const out = prepareDecisionRequest(body);
    assert.equal(out.ok, true, fx.id + ' must fit <=48KB');
    assert.ok(out.diagnostics.bytes <= 48000);
    assert.equal(out.diagnostics.coreTruthProtected, true);
  }

  const normal = structuredClone(fixtures[0].body);
  normal.state.coreMarketPacket = expandMarketPacket(normal.state.coreMarketPacket);
  normal.state.record.evidence = expandMarketPacket(normal.state.record.evidence);
  normal.state.coreMarketPacket.chartOverlayLevels = Object.fromEntries(
    Object.entries(normal.state.coreMarketPacket.chartOverlayLevels || {}).slice(0, 2)
  );
  normal.state.record.evidence.githubReferences = (normal.state.record.evidence.githubReferences || []).slice(0, 8);
  normal.state.record.evidence.localResearch = [
    { topic: 'A', source: 'github', rule: 'First rule stays complete under soft budget.' },
    { topic: 'B', source: 'github', rule: 'Second local rule must also be preserved under SOFT fit inside 48KB!' },
    { topic: 'C', source: 'github', rule: 'Third local rule must also be preserved under SOFT fit inside 48KB!' }
  ];
  normal.state.record.evidence.sameModeCases.LONG.advisories = ['Son net kazanc STRKUSDT SHORT • +1.27R.'];
  const out = prepareDecisionRequest(normal);
  assert.equal(out.ok, true);
  assert.ok(out.diagnostics.bytes <= 48000, 'bytes=' + out.diagnostics.bytes);
  assert.equal(out.diagnostics.coreTruthProtected, true);
  assert.equal(out.body.state.coreMarketPacket?.wire?.values, undefined);
  assert.equal(out.body.state.record.evidence?.wire?.values, undefined);
  const ev = expandMarketPacket(out.body.state.record.evidence);
  assert.equal(typeof ev.localResearch[0].rule, 'string');
  assert.equal(typeof ev.localResearch[1].rule, 'string');
  assert.equal(typeof ev.localResearch[2].rule, 'string');
  assert.ok((ev.sameModeCases.LONG.advisories || []).length >= 1);
});

test('R2544.248 multi-anchor buildCommanderPlans recovers tradable swing/zone stops on wide 15m candles while blocking unsafe 50x leverage, and scoreCommanderOpportunity ranks stronger plans first', async () => {
  const now = 1796464805000;
  const k5 = makeCandles(now, 300000, 64, 0.35, false);
  const k15Wide = makeCandles(now, 900000, 64, 0.45, true); // last 15m candle +-4.2% > maxStopPct 2.6%
  const cfg = normalizeConfig({ ...DEFAULT_CFG, leverage: 10, maxStopPct: 0.026, minStopPct: 0.0055, minLiqRoomR: 1.5 });
  const book = { bid: 100, ask: 100.02, bq: 50, aq: 50 };

  const blocked = {};
  const plans = buildCommanderPlans({ sym: 'ACTUSDT', frames: { '5m': k5, '15m': k15Wide }, book, cfg, now, blocked });
  assert.ok(plans.length >= 1, 'wide 15m candle should recover via 15M_ZONE_STRUCTURE or 5M_SWING_3BAR: ' + JSON.stringify(blocked));
  assert.ok(plans.every(p => p.stopPct <= cfg.maxStopPct && ['15M_ZONE_STRUCTURE', '5M_SWING_3BAR'].includes(p.stopBasis)));

  const blockedUnsafe = {};
  const unsafeCfg = normalizeConfig({ ...DEFAULT_CFG, leverage: 50, maxStopPct: 0.026 });
  const k15Safe = makeCandles(now, 900000, 64, 0.45, false);
  const plansUnsafeNormal = buildCommanderPlans({ sym: 'ACTUSDT', frames: { '5m': k5, '15m': k15Safe }, book, cfg: unsafeCfg, now, blocked: blockedUnsafe });
  assert.equal(plansUnsafeNormal.length, 0);
  assert.equal(blockedUnsafe.LONG, 'PANEL_LEVERAGE_UNSAFE_FOR_STOP');
  assert.equal(buildCommanderPlans({ sym: 'ACTUSDT', frames: { '5m': k5, '15m': k15Wide }, book, cfg: unsafeCfg, now }).length, 0);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r248-rank-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  const k5Normal = makeCandles(now, 300000, 64, 0.35);
  const k15Strong = makeCandles(now, 900000, 64, 0.45);
  const reviewed = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [
      { symbol: 'WEAKTOPUSDT', tier: 'TOP6', rank: 1, quoteVolume: 100e6 },
      { symbol: 'STRONGUSDT', tier: 'ADAY', rank: 8, quoteVolume: 80e6, approach: 'HIZLA_TIRMANIYOR' }
    ],
    fetchFrames: async () => ({ '5m': k5Normal, '15m': k15Strong, '1h': makeCandles(now, 3600000, 64, 0.8), '4h': makeCandles(now, 14400000, 64, 1.2) }),
    fetchBook: async () => book,
    derivativesOf: async sym => ({ available: true, oi: { delta5mPct: sym === 'STRONGUSDT' ? 2.5 : -1.2 }, funding: { ratePct: 0.01 } }),
    microstructureOf: async sym => ({ available: true, state: sym === 'STRONGUSDT' ? 'SUPPORTIVE' : 'TRAP_RISK_HIGH', depth20Imbalance: sym === 'STRONGUSDT' ? 0.35 : -0.3, l2DepthUsd: 40000 }),
    commanderMarket: async sym => marketPacket({
      symbol: sym,
      frames: { '5m': engine.structure(k5Normal, '5m'), '15m': engine.structure(k15Strong, '15m') },
      livePrice: 100, microstructure: { available: true, ...book }
    }),
    commanderResearch: async () => ({ references: [], githubRepos: [] }),
    jevCommander: async ({ sym }) => { reviewed.push(sym); return { ok: true, called: true, decision: 'WAIT', reason: 'STRUCTURE' }; }
  });
  await sp.scanTick();
  assert.deepEqual(reviewed, ['STRONGUSDT'], 'ranker must review higher-scoring STRONGUSDT before lower-scoring WEAKTOPUSDT');

  const opp = scoreCommanderOpportunity({
    plans: [{ side: 'LONG', stopBasis: '15M_CANDLE', stopPct: 0.01, nextLiqR: 3.0, feeR: 0.12 }],
    ev: { all: [{ side: 'LONG' }], bias: { m15: 'BULLISH', h1: 'BULLISH', h4: 'BULLISH' }, humanChart: { paCore: { sweeps15m: { long: 1 } } } },
    uRow: { spreadBps: 2 },
    micro: { state: 'SUPPORTIVE', depth20Imbalance: 0.2 },
    deriv: { oi: { delta5mPct: 1.5 } }
  });
  assert.equal(opp.bestSide, 'LONG');
  assert.ok(opp.bestScore >= 70);
});
