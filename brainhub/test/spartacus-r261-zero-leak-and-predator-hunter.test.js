'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const engine = require('../engine');
const { marketPacket } = require('../jev-market-packet');
const {
  createSpartacus,
  writeConfig,
  detectTop3DistributionRegime,
  evaluateTop3ArenaSignal,
  detectPredatorCounterTrap,
  scoreCommanderOpportunity,
  SPARTACUS_VERSION
} = require('../spartacus');

function makeCandles(now, tfMs, count, base, step, wickFn = null) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const out = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const open = base + i * step;
    const close = open + step * 0.7;
    const w = wickFn ? wickFn(i, open, close) : { hi: Math.abs(step) * 0.6 + base * 0.002, lo: Math.abs(step) * 0.6 + base * 0.002 };
    out.push({
      openTime: closeTime - tfMs + 1,
      open,
      high: Math.max(open, close) + w.hi,
      low: Math.min(open, close) - w.lo,
      close,
      volume: 150000 + i * 2000,
      closeTime
    });
  }
  return out;
}

test('R2544.261 (1) Replay #36 STRKUSDT SHORT: blocks fake distribution SHORT on 1h+4h UP rocket + low conf + LIQ_SHORTS bait', async () => {
  const now = Date.parse('2026-12-06T13:04:38Z');
  const k15 = makeCandles(now, 900000, 64, 0.0620, 0.00003);
  const k5 = makeCandles(now, 300000, 64, 0.0630, 0.000015);
  const k1 = makeCandles(now, 60000, 30, 0.0637, 0.000004);
  const k1h = makeCandles(now, 3600000, 64, 0.0520, 0.00019);
  const k4h = makeCandles(now, 14400000, 64, 0.0420, 0.00035);
  const frames = { '1m': k1, '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));

  const pxNow = 0.06380;
  const uRow = { symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 280e6, priceChangePercent: 52.0, highPrice: 0.0702, lowPrice: 0.0410 };
  const dist = detectTop3DistributionRegime({ uRow, px: pxNow, humanChart: { swingState: { m15: 'BEARISH' } }, frames, now });
  assert.equal(dist.htfRocketUp, true);
  assert.equal(dist.postBlowoffDistribution, false, '1h+4h rising strongly must not fake postBlowoffDistribution');

  const sig = evaluateTop3ArenaSignal({
    sym: 'STRKUSDT',
    uRow,
    snap: {
      available: true, ageMs: 120, bid: pxNow, ask: pxNow + 0.00001,
      orderFlow: { windows: { '30s': { buyRatio: 0.415, sellRatio: 0.585, priceMoveBps: -12, trades: 200 } } },
      localL2: { depthImbalance: -0.2 }
    },
    humanChart: { swingState: { m15: 'BEARISH' } },
    frames,
    now
  });
  assert.notEqual(sig.trigger, 'PULLBACK_SHORT', 'PULLBACK_SHORT must stay blocked while 1h+4h rocket is up');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r261-strk36-'));
  try {
    writeConfig(root, { commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 16, leverage: 15, entryMode: 'SMART_LIMIT' });
    let orders = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ ...uRow }],
      fetchFrames: async () => frames,
      fetchBook: async () => ({ bid: pxNow, ask: pxNow + 0.00001, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 40 }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.35 }, funding: { ratePct: -0.02 } }),
      microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 80000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: { '30s': { buyQuote: 45000, sellQuote: 60000, deltaQuote: -15000, buyPct: 42.8, trades: 200 }, '120s': { buyQuote: 160000, sellQuote: 175000, deltaQuote: -15000, buyPct: 47.7, trades: 700 } }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow + 0.00001, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 40 } });
        pkt.levelMap = { above: [{ p: 0.06388, k: '15m:LIQ_SHORTS+15m:OTE_LONG' }], below: [{ p: 0.06260, k: '1h:OTE_LONG' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.62, confidence: 0.32, reason: 'STRUCTURE' }),
      transport: { async _fetchJson(_m, ep) { if (ep === '/fapi/v1/order') orders++; return []; }, async placeRunnerStop() { return { ok: true, algoId: 1 }; } }
    });
    await sp.scanTick();
    assert.equal(orders, 0, '#36 STRKUSDT SHORT replay must NEVER open an order');
    assert.ok((sp.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT || 0) + (sp.status().telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED || 0) + (sp.status().telemetry.blocked.SPARTACUS_NEGATIVE_EV || 0) >= 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.261 (2) Replay #37 USELESSUSDT & #32 ZKUSDT: blocks gxAgainst>=3 + conflictingWindows & blocks unswept LIQ_LONGS bait until swept', async () => {
  const now = Date.parse('2026-12-06T13:10:00Z');
  const k15 = makeCandles(now, 900000, 64, 0.080, 0.00005);
  const k5 = makeCandles(now, 300000, 64, 0.082, 0.000015);
  const k1h = makeCandles(now, 3600000, 64, 0.075, 0.0001);
  const k4h = makeCandles(now, 14400000, 64, 0.070, 0.0002);
  const frames = { '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxNow = k15.at(-1).close;

  // Replay #37 USELESSUSDT SHORT: 5m/1h/4h MIXED, only 15m UP, gxAgainst=3 + conflictingWindows + CONTINUATION_SUPPORT -> blocked by GOXEL_KARSI
  const mixOsc = (tfMs, cnt, base) => {
    const curB = Math.floor(now / tfMs) * tfMs;
    const arr = [];
    for (let i = 0; i < cnt; i++) {
      const ct = curB - (cnt - 1 - i) * tfMs - 1;
      const d = (i % 4 < 2 ? 1 : -1) * 0.18;
      const o = base + d * 0.2, c = o + d;
      arr.push({ openTime: ct - tfMs + 1, open: o, high: Math.max(o, c) + 0.12, low: Math.min(o, c) - 0.12, close: c, volume: 150000, closeTime: ct });
    }
    return arr;
  };
  const curB15 = Math.floor(now / 900000) * 900000;
  const k15_37 = Array.from({ length: 64 }, (_, i) => {
    const ct = curB15 - (63 - i) * 900000 - 1;
    const mid = i < 20 ? (105.0 - i * 0.50) : (95.0 + (i - 20) * 0.12);
    const o = mid - 0.05, c = mid + 0.08;
    return { openTime: ct - 900000 + 1, open: o, high: c + 0.12, low: o - 0.12, close: c, volume: 150000 + i * 1000, closeTime: ct };
  });
  const px37 = k15_37.at(-1).close;
  const frames37 = { '5m': mixOsc(300000, 64, px37), '15m': k15_37, '1h': mixOsc(3600000, 64, px37), '4h': mixOsc(14400000, 64, px37) };
  const analyses37 = Object.fromEntries(Object.entries(frames37).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const r37 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r261-useless-'));
  try {
    writeConfig(r37, { commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 16, leverage: 15, entryMode: 'MARKET' });
    let orders37 = 0;
    const sp37 = createSpartacus({
      root: r37, dataDir: path.join(r37, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'USELESSUSDT', tier: 'ADAY', rank: 10, quoteVolume: 35e6, priceChangePercent: 18 }],
      fetchFrames: async () => frames37,
      fetchBook: async () => ({ bid: px37 - 0.01, ask: px37, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.38 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 35000 }),
      goxelCheck: async () => ({ L: { against: 1 }, S: { against: 3 } }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: true,
        windows: { '30s': { buyQuote: 5753, sellQuote: 20282, deltaQuote: -14529, buyPct: 22.1, trades: 125 }, '120s': { buyQuote: 33194, sellQuote: 30759, deltaQuote: 2435, buyPct: 51.9, trades: 383 } }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses37, livePrice: px37, microstructure: { available: true, bid: px37 - 0.01, ask: px37, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 } });
        pkt.levelMap = { above: [{ p: px37 * 1.003, k: '5m:FVG_BEAR' }], below: [{ p: px37 * 0.996, k: '15m:OTE_SHORT' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.56, confidence: 0.58, reason: 'STRUCTURE' }),
      transport: { async _fetchJson(_m, ep) { if (ep === '/fapi/v1/order') orders37++; return []; }, async placeRunnerStop() { return { ok: true, algoId: 1 }; } }
    });
    await sp37.scanTick();
    assert.equal(orders37, 0, '#37 USELESSUSDT gxAgainst=3 + conflictingWindows must be blocked');
    assert.equal(sp37.status().telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED, 1);
    assert.equal(sp37.status().universe[0].skipReason, 'GOXEL_KARSI');
  } finally {
    fs.rmSync(r37, { recursive: true, force: true });
  }

  // Standalone LIKIDITE_YEMI_TUZAGI blocks unswept 15m:LIQ_LONGS (-11.6 bps) even when 5m/15m are UP & micro is SUPPORT!
  const rZk = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r261-zkbait-'));
  try {
    writeConfig(rZk, { commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 20, leverage: 15, entryMode: 'MARKET' });
    let ordersZk = 0;
    const spZk = createSpartacus({
      root: rZk, dataDir: path.join(rZk, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'ZKUSDT', tier: 'ADAY', rank: 8, quoteVolume: 45e6, priceChangePercent: 14 }],
      fetchFrames: async () => frames,
      fetchBook: async () => ({ bid: pxNow - 0.00001, ask: pxNow, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 30 }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.14 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 40000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: { '30s': { buyQuote: 9600, sellQuote: 3000, deltaQuote: 6600, buyPct: 76.1, trades: 90 }, '120s': { buyQuote: 25000, sellQuote: 13000, deltaQuote: 12000, buyPct: 65.7, trades: 300 } }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, livePrice: pxNow, microstructure: { available: true, bid: pxNow - 0.00001, ask: pxNow, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 30 } });
        pkt.levelMap = { above: [{ p: pxNow * 1.025, k: '15m:RESISTANCE' }], below: [{ p: pxNow * 0.99884, k: '15m:LIQ_LONGS' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.58, confidence: 0.58, reason: 'STRUCTURE' }),
      transport: { async _fetchJson(_m, ep) { if (ep === '/fapi/v1/order') ordersZk++; return []; }, async placeRunnerStop() { return { ok: true, algoId: 1 }; } }
    });
    await spZk.scanTick();
    assert.equal(ordersZk, 0, 'Unswept 15m:LIQ_LONGS -11.6 bps right under entry must trigger LIKIDITE_YEMI_TUZAGI');
    assert.equal(spZk.status().telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED, 1);
    assert.equal(spZk.status().universe[0].skipReason, 'LIKIDITE_YEMI_TUZAGI');
  } finally {
    fs.rmSync(rZk, { recursive: true, force: true });
  }
});

test('R2544.261 (3) detectPredatorCounterTrap: STOP_RAID_RECLAIM, FORCED_LIQ_EXHAUSTION (R236), FAKE_BREAKOUT_CVD_TRAP & +18 score boost', () => {
  const now = Date.parse('2026-12-06T14:00:00Z');
  const k5 = makeCandles(now, 300000, 12, 100.0, 0.02, () => ({ hi: 0.05, lo: 0.05 }));
  // Make the last closed 5m bar raid below prior 6 bars' low, close back above with >=38% lower wick
  const p6Low = Math.min(...k5.slice(-7, -1).map(c => c.low));
  const raidBar = k5[k5.length - 1];
  raidBar.open = p6Low + 0.12;
  raidBar.high = p6Low + 0.25;
  raidBar.low = p6Low - 0.50;
  raidBar.close = p6Low + 0.18;

  const trapRaid = detectPredatorCounterTrap({
    frames: { '5m': k5 },
    takerFlow: { windows: { '30s': { buyPct: 61, trades: 40 }, '120s': { buyPct: 49, trades: 120 } } },
    longFlow: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    now
  });
  assert.equal(trapRaid.triggered, true);
  assert.equal(trapRaid.side, 'LONG');
  assert.equal(trapRaid.kind, 'STOP_RAID_RECLAIM');
  assert.equal(trapRaid.scoreBonus, 18);

  const opp = scoreCommanderOpportunity({
    plans: [{ side: 'LONG', stopPct: 0.015, stopBasis: '5M_SWING_3BAR', nextLiqR: 3.0 }],
    predatorTrap: trapRaid
  });
  assert.ok(opp.signals.includes('PREDATOR_COUNTER_TRAP:STOP_RAID_RECLAIM'));

  const trapLiq = detectPredatorCounterTrap({
    latestLiq: { ws15m: { longQuote: 200, shortQuote: 8500 } },
    takerFlow: { windows: { '30s': { buyPct: 39, trades: 30 } } },
    deriv: { oi: { delta5mPct: -0.22 } },
    now
  });
  assert.equal(trapLiq.triggered, true);
  assert.equal(trapLiq.side, 'SHORT');
  assert.equal(trapLiq.kind, 'FORCED_LIQ_EXHAUSTION');

  const trapCvd = detectPredatorCounterTrap({
    longFlow: { trapReason: 'RESISTANCE_WALL_PULLED' },
    takerFlow: { windows: { '30s': { buyPct: 62, trades: 35 }, '120s': { buyPct: 44, trades: 140 } } },
    now
  });
  assert.equal(trapCvd.triggered, true);
  assert.equal(trapCvd.side, 'LONG');
  assert.equal(trapCvd.kind, 'FAKE_BREAKOUT_CVD_TRAP');
});

test('R2544.261 (4) LIVE 0.42 confidence floor & 3h/6h symbol circuit breaker + R2544.261 version identity', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.270-SPARTACUS');
  let now = Date.parse('2026-12-06T14:00:00Z');
  const k15 = makeCandles(now, 900000, 64, 100, 0.12);
  const k5 = makeCandles(now, 300000, 64, 104, 0.05);
  const frames = { '5m': k5, '15m': k15 };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxNow = k15.at(-1).close;

  const rConf = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r261-liveconf-'));
  try {
    writeConfig(rConf, { commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 16, leverage: 15, entryMode: 'MARKET' });
    let jevConf = 0.39, ordersPlaced = 0;
    const sp = createSpartacus({
      root: rConf, dataDir: path.join(rConf, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'SOLUSDT', tier: 'ADAY', rank: 7, quoteVolume: 80e6, priceChangePercent: 12 }],
      fetchFrames: async () => frames,
      fetchBook: async () => ({ bid: pxNow, ask: pxNow + 0.01, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 30 }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.25 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 60000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: { '30s': { buyQuote: 30000, sellQuote: 12000, deltaQuote: 18000, buyPct: 71.4, trades: 90 }, '120s': { buyQuote: 70000, sellQuote: 35000, deltaQuote: 35000, buyPct: 66.6, trades: 260 } }
      }),
      commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow + 0.01, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 30 } }),
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.62, confidence: jevConf, reason: 'FLOW' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (ep === '/fapi/v1/order') { ordersPlaced++; return { orderId: 777, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxNow), clientOrderId: params.newClientOrderId }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 888 }; }
      }
    });
    await sp.scanTick();
    assert.equal(ordersPlaced, 0, 'LIVE conf=0.39 must be rejected by 0.42 floor');
    assert.equal(sp.status().telemetry.evGate.confidenceOnly, 1);

    // Clear 30s re-eval and verify 3h/6h chop locks via finalize
    const makeLot = id => ({
      id, sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'LIVE',
      qty: 100, origQty: 100, entryPrice: 0.065, stopPx: 0.066, slPct: 0.015, leverage: 10, marginQuote: 16,
      openedAt: now - 120000, tickSize: 0.0001, lotStep: 1
    });
    await sp._test.finalize(makeLot('sp261lock1'), 'STOP');
    now += 20 * 60e3;
    const sameSide30m = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', px: 0.065, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 0.065, ask: 0.0651, bq: 500, aq: 500 } });
    assert.equal(sameSide30m.reason, 'SPARTACUS_COOLDOWN', '1st STOP keeps 30m same-side cooldown');

    now += 20 * 60e3;
    await sp._test.finalize(makeLot('sp261lock2'), 'STOP');
    now += 130 * 60e3; // T0+170m: both s1 (170m) and s2 (130m) within 3h -> 2 stops triggers 3h lock!
    const lock3h = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 0.065, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 0.065, ask: 0.0651, bq: 500, aq: 500 } });
    assert.equal(lock3h.reason, 'SPARTACUS_CHOP_COOLDOWN', '2 STOPs in 3h must trigger 3h chop lock');

    await sp._test.finalize(makeLot('sp261lock3'), 'STOP'); // s3 at T0+170m
    now += 185 * 60e3; // T0+355m (<6h from s1, s2, s3; >3h after s3!): 3 stops in 6h locks for 6h!
    const lock6h = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 0.065, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 0.065, ask: 0.0651, bq: 500, aq: 500 } });
    assert.equal(lock6h.reason, 'SPARTACUS_CHOP_COOLDOWN', '3 STOPs in 6h must trigger 6h chop lock');
  } finally {
    fs.rmSync(rConf, { recursive: true, force: true });
  }
});
