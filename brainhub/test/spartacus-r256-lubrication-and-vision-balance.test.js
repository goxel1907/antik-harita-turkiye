'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  createSpartacus, writeConfig, normalizeConfig, DEFAULT_CFG,
  buildTop3ArenaPlans, computeTop3MaxSafeLeverage, expectedFrameClose, SPARTACUS_VERSION
} = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, start = 100, step = 0.05, wick = 0.25) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const mid = start + i * step;
    return {
      openTime: ot,
      closeTime: ot + ms - 1,
      open: mid - step * 0.3,
      high: mid + wick,
      low: mid - wick,
      close: mid,
      volume: 2000,
      quoteVolume: 200000,
      takerBuyQuote: 120000
    };
  });
}

test('R2544.256 (1) server spartacusFetchFrames refreshes at 1m candle boundary even inside 12s cache TTL', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const code = source.slice(source.indexOf('async function spartacusFetchFrames('), source.indexOf('const {buildMarketMakerEvidence}'));
  const now = Date.parse('2026-12-06T02:06:04Z'); // 4s after 02:06:00 -> new 1m boundary passed, cache age only 5s
  const calls = [];
  const old = {
    '1m': [{ closeTime: expectedFrameClose('1m', now - 60000) }], // 1m behind!
    '5m': [{ closeTime: expectedFrameClose('5m', now) }],
    '15m': [{ closeTime: expectedFrameClose('15m', now) }],
    '1h': [],
    '4h': []
  };
  const scope = {
    Date: { now: () => now },
    spFrameCache: new Map([['STRKUSDT', { at: now - 5000, frames: old }]]),
    spHtfCache: new Map([['STRKUSDT', { at: now, h1: [], h4: [], observations: {} }]]),
    expectedFrameClose,
    fetch: async url => { calls.push(url); return { ok: true, json: async () => [] }; },
    AbortSignal,
    parseSpartacusFrame: () => ({ candles: [{ closeTime: expectedFrameClose('1m', now) }], observation: { observedAt: now } })
  };
  vm.runInNewContext(code + ';this.run=spartacusFetchFrames;', scope);
  await scope.run('STRKUSDT');
  assert.equal(calls.length, 7, 'empty upper frames must also refresh, stale 1m frame inside 12s cache window must trigger refresh instead of serving stale 1m');
});

test('R2544.256 (2) top3ArenaTick prevents 2.5s REST dry-spin on no-plan symbols and wakes up on 35+ bps price move', async () => {
  let now = Date.parse('2026-12-06T02:06:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r256-cooldown-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: true, test: true, live: false, committeeEnabled: false, marginQuote: 15, leverage: 15 });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');

  const veryWide5 = makeCandles(now, 300000, 64, 100, 0, 5.5);
  const veryWide15 = makeCandles(now, 900000, 64, 100, 0, 5.0);
  const framesWide = {
    '5m': veryWide5,
    '15m': veryWide15,
    '1h': makeCandles(now, 3600000, 64, 100, 0, 1.0),
    '4h': makeCandles(now, 14400000, 64, 100, 0, 1.5)
  };
  let bookCalls = 0, jevCalls = 0, mid = 100.0;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 200e6, priceChangePercent: 90 }],
    fetchFrames: async () => framesWide,
    fetchBook: async () => { bookCalls++; return { bid: mid - 0.01, ask: mid + 0.01, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 50 }; },
    streamSnapshotOf: () => ({
      available: true, ageMs: 100, bid: mid - 0.01, ask: mid + 0.01,
      orderFlow: { windows: { '30s': { buyRatio: 0.72, sellRatio: 0.28, priceMoveBps: 25, trades: 90 } }, tradeClock: { fast: { buyRatio: 0.72, priceMoveBps: 12 }, noiseBps20: 5, intensityRatio: 2.0 } }
    }),
    jevCommander: async () => { jevCalls++; return { ok: true, decision: 'WAIT' }; }
  });

  await sp.top3ArenaTick();
  assert.equal(bookCalls, 1);
  assert.equal(sp.status().top3Arena.dryPlanSkips, 1);
  assert.equal(jevCalls, 0);

  // Next 2.5s tick at virtually same price -> MUST skip without hitting fresh REST book again!
  now += 2500;
  mid = 100.05; // +5 bps < 35 bps wake-up
  await sp.top3ArenaTick();
  assert.equal(bookCalls, 1, 'no-plan cooldown must block 2.5s dry-spin book fetches');
  assert.equal(sp.status().top3Arena.dryPlanSkips, 1);

  // Meaningful +45 bps move inside 20s -> wakes up cleanly
  now += 2500;
  mid = 100.50;
  await sp.top3ArenaTick();
  assert.equal(bookCalls, 2, '35+ bps shift must wake Top-3 check up early');
});

test('R2544.256 (3) buildTop3ArenaPlans unblinds 2.4% 1m and 2.6%-3.4% 5m/15m Top-3 setups with scaled safeLev while rejecting >=4.0%', () => {
  const now = Date.parse('2026-12-06T02:06:00Z');
  const k15Wide = makeCandles(now, 900000, 64, 100, 0, 4.1);
  const k5_3pct = makeCandles(now, 300000, 64, 100, 0, 1.0);
  k5_3pct[k5_3pct.length - 1].low = 97.25; // ~2.90% 5m swing stop with ~2.0% ATR (was blinded at 2.5%!)
  const cfg = normalizeConfig({ ...DEFAULT_CFG, leverage: 15, maxStopPct: 0.026, entryMode: 'MARKET' });
  const uRow = { rank: 2, tier: 'TOP6', chg24: 93.29, highPrice: 103, lowPrice: 50 };

  const unlocked5m = buildTop3ArenaPlans({
    sym: 'CKBUSDT', frames: { '5m': k5_3pct, '15m': k15Wide },
    book: { bid: 99.99, ask: 100.01, bq: 500, aq: 500 }, cfg, uRow, now
  });
  assert.ok(unlocked5m.length >= 1, '2.90% 5m Top-3 swing must unlock under 3.4% cap');
  assert.equal(unlocked5m[0].stopBasis, '5M_SWING_3BAR');
  // R2544.274 (kullanıcı 08.12 "10x tabanı kur"): %21 risk tavanı artık 10x altına indirmez; geniş stopta kaldıraç 10x'te kalır.
  assert.equal(unlocked5m[0].safeLev, 10, 'geniş stopta 10x taban, got ' + unlocked5m[0].safeLev);

  // 1m swing around 2.1% unlocks under 2.4% 1m cap
  const k1_21 = makeCandles(now, 60000, 30, 100, 0, 0.70);
  k1_21[k1_21.length - 1].low = 98.05; // ~2.07% 1m swing stop with ~1.4% ATR
  const unlocked1m = buildTop3ArenaPlans({
    sym: 'STRKUSDT', frames: { '1m': k1_21, '5m': k5_3pct, '15m': k15Wide },
    book: { bid: 99.99, ask: 100.01, bq: 500, aq: 500 }, cfg, uRow, now
  });
  assert.ok(unlocked1m.length >= 1 && unlocked1m[0].stopBasis === '1M_VURKAC_SWING', '2.07% 1m swing must unlock under 2.4% cap');
  assert.equal(unlocked1m[0].safeLev, computeTop3MaxSafeLeverage(unlocked1m[0].stopPct));

  // >= 4.0% stops remain blocked
  const blocked = {};
  const tooWide = buildTop3ArenaPlans({
    sym: 'CKBUSDT', frames: { '5m': makeCandles(now, 300000, 64, 100, 0, 4.1), '15m': k15Wide },
    book: { bid: 99.99, ask: 100.01, bq: 500, aq: 500 }, cfg, uRow, now, blocked
  });
  assert.equal(tooWide.length, 0);
  assert.equal(blocked.LONG, 'STOP_OUT_OF_LIMITS');
});

test('R2544.256 (4 & 5) CKBUSDT distribution SHORT avoids unfair shrink/rocket gate, and PRE_ENTRY_ADVERSE_ELEVATED uses SMART_LIMIT instead of hard-block', async () => {
  const now = Date.parse('2026-12-06T02:10:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r256-ckb-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });

  // Seed 14 resolved SHORT shadow predictions that historically overpredicted so shrink WOULD trigger without distributionAligned=true
  const spDir = path.join(root, 'data', 'spartacus');
  fs.mkdirSync(spDir, { recursive: true });
  const fakeShadows = Array.from({ length: 14 }, (_, i) => ({
    sym: 'OLDUSDT', side: 'SHORT', at: now - 3600000 - i * 60000, deadlineAt: now - 60000,
    p1R: 0.56, resolved: true, hit1R: i < 4 // 28.6% hit vs 56% pred -> diff > 0.12
  }));
  fs.writeFileSync(path.join(spDir, 'spartacus-shadow-p1r.json'), JSON.stringify(fakeShadows));

  const k15 = makeCandles(now, 900000, 64, 111.5, -0.15, 0.45);
  const pxNow = k15.at(-1).close; // 102.05
  const k5 = makeCandles(now, 300000, 64, pxNow + 63 * 0.12, -0.12, 0.35);
  const k1 = makeCandles(now, 60000, 30, pxNow + 29 * 0.05, -0.05, 0.65);
  k1[k1.length - 1].high = pxNow * 1.0174; // ~1.86% 1m stop -> feeR ~ 0.0645 (matches live CKBUSDT!)
  const k1h = makeCandles(now, 3600000, 64, 80.0, 0.45, 0.6); // 1h STILL UP after +93% pump!
  const k4h = makeCandles(now, 14400000, 64, 70.0, 0.55, 0.8);
  const framesDist = { '1m': k1, '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(framesDist).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  let placedType = null, placedSide = null;

  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'CKBUSDT', tier: 'TOP6', rank: 2, quoteVolume: 377e6, priceChangePercent: 93.29, highPrice: pxNow * 1.15, lowPrice: pxNow * 0.5 }],
    fetchFrames: async () => framesDist,
    fetchBook: async () => ({ bid: pxNow, ask: pxNow * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    streamSnapshotOf: () => ({
      available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0001,
      orderFlow: { windows: { '30s': { buyRatio: 0.36, sellRatio: 0.64, priceMoveBps: -18, trades: 80 } }, tradeClock: { fast: { buyRatio: 0.34, priceMoveBps: -12 }, noiseBps20: 5, intensityRatio: 1.9 } }
    }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.2 } }),
    // Soft timing caution (PRE_ENTRY_ADVERSE_ELEVATED, NO wall pull/absorption) must NOT hard-block, must downgrade to SMART_LIMIT!
    microstructureOf: async () => ({ available: true, state: 'TRAP_RISK_ELEVATED', trapReason: 'PRE_ENTRY_ADVERSE_ELEVATED', l2DepthUsd: 45000 }),
    commanderTradeFlow: async (_s, t) => ({
      available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50,
      windows: { '30s': { buyQuote: 12000, sellQuote: 22000, deltaQuote: -10000, buyPct: 35.3, trades: 80 }, '120s': { buyQuote: 35000, sellQuote: 60000, deltaQuote: -25000, buyPct: 36.8, trades: 210 } }
    }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 } }),
    // Exact CKB live verdict metrics: rawP1R=0.52, conf=0.38 -> previously killed to evR=0.0454 (<0.05 and <0.12)!
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.52, confidence: 0.38, reason: 'STRUCTURE' }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'CKBUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 20 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { placedType = params.type; placedSide = params.side; return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxNow), clientOrderId: params.newClientOrderId }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 888 }; }
    }
  });

  await sp.top3ArenaTick();
  assert.equal(placedSide, 'SELL', 'Confirmed POST_BLOWOFF_DISTRIBUTION CKBUSDT SHORT with rawP1R=0.52, conf=0.38 must not be double-penalized out');
  assert.equal(placedType, 'LIMIT', 'Soft PRE_ENTRY_ADVERSE_ELEVATED must downgrade MARKET mode to maker-first SMART_LIMIT instead of hard-blocking');
});

test('R2544.256 (6) blocks STRK-like blowoff ceiling chase AND triggers markLagShields emergency exit on deep stop breach', async () => {
  let now = Date.parse('2026-12-06T02:15:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r256-strk-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: true, test: true, live: false, committeeEnabled: true, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });

  const k15 = makeCandles(now, 900000, 64, 90.55, 0.15, 0.45);
  const pxUp = k15.at(-1).close;
  const k5 = makeCandles(now, 300000, 64, pxUp - 63 * 0.10, 0.10, 0.35);
  const k1 = makeCandles(now, 60000, 30, pxUp - 29 * 0.05, 0.05, 0.40);
  k1[k1.length - 1].low = pxUp * 0.9901; // ~1.11% 1m stop (matches live STRKUSDT 1.11% -> 1.22% > 0.82% ceiling!)
  const k1h = makeCandles(now, 3600000, 64, 84.25, 0.25, 0.65);
  const k4h = makeCandles(now, 14400000, 64, 78.0, 0.35, 0.90);
  const framesUp = { '1m': k1, '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(framesUp).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  let orderCalls = 0, closedClientOrderId = null, liveBidOverride = null;

  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 625e6, priceChangePercent: 99.97, highPrice: pxUp * 1.01, lowPrice: pxUp * 0.5 }],
    fetchFrames: async () => framesUp,
    fetchBook: async () => {
      const b = liveBidOverride ?? pxUp;
      return { bid: b, ask: b * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 };
    },
    streamSnapshotOf: () => ({
      available: true, ageMs: 100, bid: pxUp, ask: pxUp * 1.0001,
      orderFlow: { windows: { '30s': { buyRatio: 0.6377, sellRatio: 0.3623, priceMoveBps: 24, trades: 753 } }, tradeClock: { fast: { buyRatio: 0.64, priceMoveBps: 14 }, noiseBps20: 5, intensityRatio: 2.1 } }
    }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.81 } }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 60000 }),
    commanderTradeFlow: async (_s, t) => ({
      available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50,
      windows: {
        '30s': { buyQuote: 248000, sellQuote: 141000, deltaQuote: 107000, buyPct: 63.77, trades: 753 },
        '120s': { buyQuote: 877000, sellQuote: 844000, deltaQuote: 33000, buyPct: 50.96, trades: 2882 } // pure churn!
      }
    }),
    committeeVote: async () => ({ majority: 'LONG', approve: 0, voters: 3 }), // 0/3!
    commanderMarket: async sym => {
      const pkt = marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: pxUp, microstructure: { available: true, bid: pxUp, ask: pxUp * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 } });
      pkt.levelMap = { above: [{ p: pxUp * 1.0082, k: '15m:P20H+30m:P20H' }], below: [] }; // +82 bps ceiling!
      return pkt;
    },
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.57, confidence: 0.40, reason: 'FLOW' }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/order') {
          orderCalls++;
          closedClientOrderId = params.newClientOrderId;
          return { orderId: 9001, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: '98.5' };
        }
        if (ep === '/fapi/v1/userTrades') return [{ time: now, side: 'SELL', qty: '10', price: '98.5', realizedPnl: '-15', commission: '0.2' }];
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 777 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  await sp.top3ArenaTick();
  assert.equal(orderCalls, 0, 'STRK-like blowoff ceiling chase with 50.96% 120s churn & 0/3 committee must be blocked');
  assert.equal(sp.status().universe[0].skipReason, 'ZIRVE_YORULMA_TUZAGI');
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);

  // Part B: Mark-price lag breach shield
  sp._test.lots.set('spmarklag0001', {
    id: 'spmarklag0001', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', qty: 10, origQty: 10, entryPrice: 100.0, curPx: 100.0, stopPx: 98.9, initialStopPx: 98.9,
    slPct: 0.011, marginQuote: 15, leverage: 18, status: 'OPEN', openedAt: now - 10000, stopAlgoId: 777, tickSize: 0.01, lotStep: 1
  });
  now += 5000;
  liveBidOverride = 98.35;
  sp.onPrice('STRKUSDT', 98.35, 98.36, now); // 0.55% below 98.9 stop (~0.50R breach) -> count 1
  now += 3000;
  liveBidOverride = 98.30;
  sp.onPrice('STRKUSDT', 98.30, 98.31, now); // sustained >= 2.5s & count >= 2
  await sp.manageTick();
  assert.equal(sp.status().telemetry.markLagShields, 1, 'sustained deep stop breach must fire markLagShields market close');
  assert.ok(String(closedClientOrderId || '').startsWith('SPX'), 'must send SPX market exit order');
  assert.equal(sp.status().open.length, 0);
});

test('R2544.256 version identity across core, Office, mobile and deploy scripts', () => {
  assert.match(SPARTACUS_VERSION, /^R2544\.2[5-9]\d+-SPARTACUS$/);
  const rootDir = path.join(__dirname, '..');
  assert.match(fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8'), /const RUNTIME_RELEASE='R2544\.299';/);
  assert.match(fs.readFileSync(path.join(rootDir, 'office-dashboard', 'office-server.js'), 'utf8'), /2\.5\.249-R2544\.299-JEV-Brain/);
  assert.match(fs.readFileSync(path.join(rootDir, 'office-dashboard', 'public', 'office.html'), 'utf8'), /ZIRVE_YORULMA_TUZAGI/);
  assert.match(fs.readFileSync(path.join(rootDir, 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8'), /\$EXPECTED_RELEASE = 'R2544\.299'/);
  assert.match(fs.readFileSync(path.join(rootDir, 'jev-brain', 'JEV-TEST-DEPLOY.ps1'), 'utf8'), /R2544.299-SPARTACUS/);
});
