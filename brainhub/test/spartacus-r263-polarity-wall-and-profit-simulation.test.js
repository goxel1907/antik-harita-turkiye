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
  buildTop3ArenaPlans,
  evaluateTop3ArenaSignal,
  detectPredatorCounterTrap,
  computeInstitutionalFootprint,
  computeTop3MaxSafeLeverage, top3FloorLeverage,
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

function makeMixedCandles(now, tfMs, count, base, amp = 0.004) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const out = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const dir = (i % 4 < 2 ? 1 : -1);
    const open = base * (1 + dir * amp * 0.2);
    const close = base * (1 + dir * amp * 0.8);
    out.push({
      openTime: closeTime - tfMs + 1,
      open,
      high: Math.max(open, close) * (1 + amp * 0.3),
      low: Math.min(open, close) * (1 - amp * 0.3),
      close,
      volume: 150000,
      closeTime
    });
  }
  return out;
}

test('R2544.264 (1) ESPORTSUSDT profit flip: unlocks 22:20 distribution SHORT, blocks 23:08 bottom SHORT, and allows V-bounce sweep LONG', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.372-SPARTACUS');

  // Leg A: 22:20 Early Distribution Top @ 0.010185 (WHALE_ALGO_TWAP_DISTRIBUTION_SHORT, gxAgainst=3 pro-clear, p1R=0.63, conf=0.36) -> OPENS SHORT!
  const nowA = Date.parse('2026-12-06T19:20:17Z');
  const k15Dist = makeCandles(nowA, 900000, 64, 0.0112, -0.000015, () => ({ hi: 0.00008, lo: 0.00006 }));
  const k5Dist = makeCandles(nowA, 300000, 64, 0.0106, -0.000006, () => ({ hi: 0.00005, lo: 0.00005 }));
  const k1Dist = makeCandles(nowA, 60000, 30, 0.01025, -0.000002, () => ({ hi: 0.00004, lo: 0.00004 }));
  const k1hUp = makeCandles(nowA, 3600000, 64, 0.0068, 0.00005);
  const k4hMix = makeMixedCandles(nowA, 14400000, 64, 0.0101, 0.005);
  const framesA = { '1m': k1Dist, '5m': k5Dist, '15m': k15Dist, '1h': k1hUp, '4h': k4hMix };
  const analysesA = Object.fromEntries(Object.entries(framesA).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analysesA['5m'].trend = 'MIXED';
  analysesA['15m'].trend = 'MIXED';
  analysesA['1h'].trend = 'UP';
  analysesA['4h'].trend = 'MIXED';
  const pxA = 0.010185;
  const uRowA = { symbol: 'ESPORTSUSDT', tier: 'TOP6', rank: 3, quoteVolume: 52e6, priceChangePercent: 67.3, highPrice: 0.0125, lowPrice: 0.0059 };

  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r263-espA-'));
  try {
    writeConfig(rootA, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: true, marginQuote: 15, leverage: 12, entryMode: 'MARKET' });
    let ordersA = [];
    const spA = createSpartacus({
      root: rootA, dataDir: path.join(rootA, 'data'), clock: () => nowA, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ ...uRowA }],
      fetchFrames: async () => framesA,
      fetchBook: async () => ({ bid: pxA, ask: pxA + 0.000002, bq: 500000, aq: 500000, receivedAt: nowA, exchangeAt: nowA - 30 }),
      goxelCheck: async () => ({ L: { against: 1, checked: true, ok: true, big: 0 }, S: { against: 3, checked: true, ok: true, big: 1 } }),
      committeeVote: async () => ({ voters: 2, tableSize: 2, counts: { LONG: 0, SHORT: 2, WAIT: 0 }, majority: 'SHORT', votes: [], authority: 'EVIDENCE_ONLY' }),
      derivativesOf: async () => ({ available: true, asOf: nowA, oi: { delta5mPct: 0.57 }, funding: { ratePct: 0.04 } }),
      microstructureOf: async () => ({ available: true, state: 'MIXED_OR_NEUTRAL', l2DepthUsd: 45000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: {
          '30s': { buyQuote: 15188, sellQuote: 24812, deltaQuote: -9624, buyPct: 37.97, trades: 200 },
          '120s': { buyQuote: 40800, sellQuote: 59200, deltaQuote: -18400, buyPct: 40.8, trades: 600 }
        }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analysesA, timingFrames: { '1m': analysesA['1m'] }, livePrice: pxA, microstructure: { available: true, bid: pxA, ask: pxA + 0.000002, bq: 500000, aq: 500000, receivedAt: nowA, exchangeAt: nowA - 30 } });
        pkt.levelMap = { above: [{ p: pxA * 1.0051, k: '15m:LIQ_SHORTS' }], below: [{ p: pxA * 0.96, k: '1h:OB_BULL' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.63, confidence: 0.36, reason: 'FLOW' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'ESPORTSUSDT', status: 'TRADING', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.000001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (_m === 'POST' && ep === '/fapi/v1/order') { ordersA.push(params.side); return { orderId: 2631, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxA), clientOrderId: params.newClientOrderId }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 9101 }; }
      }
    });
    await spA.scanTick();
    assert.deepEqual(ordersA, ['SELL'], '22:20 ESPORTSUSDT distribution SHORT must NOT be choked; status=' + JSON.stringify(spA.status().telemetry.blocked));
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
  }

  // Leg B: 23:08 Late Bottom @ 0.009891 (-17.68 bps above 1h:FVG_BULL+1d:FIB50 + confirmed 5m LONG sweep/hammer) -> BLOCKED!
  const nowB = Date.parse('2026-12-06T20:08:54Z');
  const k15B = makeMixedCandles(nowB, 900000, 64, 0.00995, 0.004);
  const k5B = makeCandles(nowB, 300000, 64, 0.00995, -0.000002, () => ({ hi: 0.00005, lo: 0.00004 }));
  // Give latest 5m bar a clear bull stop-raid & reclaim wick
  const p6LowB = Math.min(...k5B.slice(-7, -1).map(c => c.low));
  const last5B = k5B[k5B.length - 1];
  last5B.open = p6LowB + 0.00003;
  last5B.high = p6LowB + 0.00006;
  last5B.low = p6LowB - 0.00018;
  last5B.close = p6LowB + 0.00005;
  const k1B = makeCandles(nowB, 60000, 30, 0.00989, 0.000001);
  const framesB = { '1m': k1B, '5m': k5B, '15m': k15B, '1h': makeCandles(nowB, 3600000, 64, 0.007, 0.00004), '4h': makeMixedCandles(nowB, 14400000, 64, 0.0099, 0.005) };
  const analysesB = Object.fromEntries(Object.entries(framesB).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analysesB['5m'].trend = 'MIXED';
  analysesB['15m'].trend = 'MIXED';
  analysesB['1h'].trend = 'UP';
  analysesB['4h'].trend = 'MIXED';
  analysesB['15m'].breakOfStructure = null;
  analysesB['5m'].patterns = [
    { name: 'SELL_SIDE_SWEEP_RECLAIM', side: 'LONG', status: 'CONFIRMED' },
    { name: 'HAMMER_REJECTION', side: 'LONG', status: 'CONFIRMED' },
    { name: 'BULLISH_HARAMI', side: 'LONG', status: 'CONFIRMED' }
  ];
  const pxB = 0.009891;
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r263-espB-'));
  try {
    writeConfig(rootB, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: true, marginQuote: 15, leverage: 12, maxSpreadBps: 14, entryMode: 'SMART_LIMIT' });
    let ordersB = 0;
    const spB = createSpartacus({
      root: rootB, dataDir: path.join(rootB, 'data'), clock: () => nowB, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'ESPORTSUSDT', tier: 'TOP6', rank: 3, quoteVolume: 52e6, priceChangePercent: 61.0, highPrice: 0.0125, lowPrice: 0.0059 }],
      fetchFrames: async () => framesB,
      fetchBook: async () => ({ bid: pxB, ask: pxB + 0.000009, bq: 300000, aq: 200000, receivedAt: nowB, exchangeAt: nowB - 30 }),
      goxelCheck: async () => ({ L: { against: 1 }, S: { against: 1 } }),
      committeeVote: async () => ({ voters: 3, tableSize: 3, counts: { LONG: 0, SHORT: 3, WAIT: 0 }, majority: 'SHORT', votes: [], authority: 'EVIDENCE_ONLY' }),
      derivativesOf: async () => ({ available: true, asOf: nowB, oi: { delta5mPct: 0.61 }, funding: { ratePct: 0.05 } }),
      microstructureOf: async () => ({ available: true, state: 'MIXED_OR_NEUTRAL', l2DepthUsd: 40000, absorption: { available: true, side: 'BID' } }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: {
          '30s': { buyQuote: 8289, sellQuote: 10818, deltaQuote: -2528, buyPct: 43.38, trades: 309 },
          '120s': { buyQuote: 58842, sellQuote: 64410, deltaQuote: -5568, buyPct: 47.74, trades: 1450 }
        }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analysesB, timingFrames: { '1m': analysesB['1m'] }, livePrice: pxB, microstructure: { available: true, bid: pxB, ask: pxB + 0.000009, bq: 300000, aq: 200000, receivedAt: nowB, exchangeAt: nowB - 30 } });
        pkt.levelMap = {
          above: [{ p: pxB * 1.0028, k: '15m:LIQ_LONGS' }],
          below: [{ p: pxB * (1 - 0.001768), k: '1h:FVG_BULL+1d:FIB50' }]
        };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.58, confidence: 0.54, reason: 'STRUCTURE' }),
      transport: { async _fetchJson(_m, ep) { if (ep === '/fapi/v1/order') ordersB++; return []; }, async placeRunnerStop() { return { ok: true, algoId: 1 }; } }
    });
    await spB.scanTick();
    assert.equal(ordersB, 0, '23:08 ESPORTSUSDT bottom SHORT into 1h:FVG_BULL + LONG reversal MUST BE BLOCKED');
    const stB = spB.status();
    assert.ok(['TERS_DUVAR_YAKIN', 'KURUMSAL_TERS_DONUS', 'TERS_SWEEP_DONUS_ENGELI'].includes(stB.universe[0].skipReason), 'unexpected skipReason=' + stB.universe[0].skipReason);
  } finally {
    fs.rmSync(rootB, { recursive: true, force: true });
  }

  // Leg C: 23:03 Support Sweep V-Bounce LONG -> evaluateTop3ArenaSignal fires SWEEP_REVERSAL_LONG (freshRaidReclaim=true) and buildTop3ArenaPlans builds LONG!
  const k15V = makeCandles(nowB, 900000, 64, 0.0112, -0.00002);
  const k5V = makeCandles(nowB, 300000, 64, 0.0105, -0.00001);
  const p6LowV = Math.min(...k5V.slice(-7, -1).map(c => c.low));
  const last5V = k5V[k5V.length - 1];
  last5V.open = p6LowV + 0.00005;
  last5V.high = p6LowV + 0.00009;
  last5V.low = p6LowV - 0.00022;
  last5V.close = p6LowV + 0.00006;
  const k1V = makeCandles(nowB, 60000, 30, last5V.close, 0.000002);
  const uRowV = { rank: 3, chg24: 61.0, highPrice: 0.0125, lowPrice: 0.0059 };
  const sigV = evaluateTop3ArenaSignal({
    sym: 'ESPORTSUSDT',
    uRow: uRowV,
    snap: {
      available: true, ageMs: 80, bid: last5V.close, ask: last5V.close * 1.0003, bq: 80000, aq: 20000,
      orderFlow: { windows: { '30s': { buyRatio: 0.62, sellRatio: 0.38, priceMoveBps: 8, trades: 95 } } },
      depthDynamics: { absorption: { available: true, side: 'BID', type: 'SELL_AGGRESSION_ABSORBED' } },
      localL2: { depthImbalance: 0.35 }
    },
    humanChart: { swingState: { m15: 'BEARISH' }, orderBlocks: [{ tf: '15m', side: 'BULL', near: true }] },
    frames: { '15m': k15V, '5m': k5V, '1m': k1V },
    now: nowB
  });
  assert.equal(sigV.triggered, true);
  assert.equal(sigV.side, 'LONG');
  assert.equal(sigV.agent, 'TOP3_LIQ_SWEEP_REVERSAL');
  assert.equal(sigV.freshRaidReclaim, true);
  const plansV = buildTop3ArenaPlans({
    sym: 'ESPORTSUSDT',
    frames: { '15m': k15V, '5m': k5V, '1m': k1V },
    book: { bid: last5V.close, ask: last5V.close * 1.0003, bq: 80000, aq: 20000 },
    cfg: { leverage: 12, minStopPct: 0.0055, maxStopPct: 0.035, minRR: 2, minLiqRoomR: 1.5, longEnabled: true, shortEnabled: true },
    uRow: uRowV,
    humanChart: { swingState: { m15: 'BEARISH' }, orderBlocks: [{ tf: '15m', side: 'BULL', low: last5V.low, high: last5V.close, near: true }] },
    arenaSignal: sigV,
    now: nowB
  });
  assert.deepEqual(plansV.map(p=>p.side), ['LONG','SHORT']);
  assert.equal(plansV[0].top3Agent, sigV.agent);
  assert.equal(plansV[1].top3Arena, false);
  assert.equal(plansV[1].top3Agent, null);
  assert.equal(plansV[1].top3Trigger, null);
  assert.ok(plansV[1].stopPx > plansV[1].px && plansV[1].targetPx < plansV[1].px);
});

test('R2544.264 (2) 1000XECUSDT profit flip: captures 21:52 bottom @ 0.005043 and hard-blocks 22:53 ceiling @ 0.005084 even with bidAbsorb', async () => {
  const nowA = Date.parse('2026-12-06T18:52:34Z');
  const k15Up = makeCandles(nowA, 900000, 64, 0.00465, 0.000006, () => ({ hi: 0.00005, lo: 0.00005 }));
  k15Up[k15Up.length - 5].high = 0.00520;
  k15Up[k15Up.length - 4].high = 0.00518;
  const k5Up = makeCandles(nowA, 300000, 64, 0.00495, 0.0000015, () => ({ hi: 0.000022, lo: 0.000022 }));
  const p6LowA = Math.min(...k5Up.slice(-7, -1).map(c => c.low));
  const last5A = k5Up[k5Up.length - 1];
  last5A.open = p6LowA + 0.00001;
  last5A.high = p6LowA + 0.00003;
  last5A.low = p6LowA - 0.000045;
  last5A.close = p6LowA + 0.00002;
  const framesA = { '5m': k5Up, '15m': k15Up, '1h': makeCandles(nowA, 3600000, 64, 0.0044, 0.00001), '4h': makeMixedCandles(nowA, 14400000, 64, 0.0049, 0.005) };
  const analysesA = Object.fromEntries(Object.entries(framesA).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxA = 0.005043;

  // Part A: 21:52 True Bottom @ 0.005043 -> p1R=0.56, conf=0.35, oppScore>=85 -> aPlusEdgeVerified + 0.0009 SMART_LIMIT fee OPENS LONG!
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r263-xecA-'));
  try {
    writeConfig(rootA, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: true, marginQuote: 15, leverage: 12, entryMode: 'MARKET' });
    let ordersA = 0;
    const spA = createSpartacus({
      root: rootA, dataDir: path.join(rootA, 'data'), clock: () => nowA, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: '1000XECUSDT', tier: 'ADAY', rank: 8, quoteVolume: 28e6, priceChangePercent: 24.89 }],
      fetchFrames: async () => framesA,
      fetchBook: async () => ({ bid: pxA - 0.000001, ask: pxA, bq: 80000, aq: 50000, receivedAt: nowA, exchangeAt: nowA - 30 }),
      goxelCheck: async () => ({ L: { against: 1, checked: true, ok: true, big: 0 }, S: { against: 2 } }),
      committeeVote: async () => ({ voters: 2, tableSize: 2, counts: { LONG: 2, SHORT: 0, WAIT: 0 }, majority: 'LONG', votes: [], authority: 'EVIDENCE_ONLY' }),
      derivativesOf: async () => ({ available: true, asOf: nowA, oi: { delta5mPct: 0.42 }, funding: { ratePct: -0.05 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 40000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: {
          '30s': { buyQuote: 12000, sellQuote: 3000, deltaQuote: 9000, buyPct: 80.0, trades: 80 },
          '120s': { buyQuote: 32000, sellQuote: 12000, deltaQuote: 20000, buyPct: 72.7, trades: 220 }
        }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analysesA, livePrice: pxA, microstructure: { available: true, bid: pxA - 0.000001, ask: pxA, bq: 80000, aq: 50000, receivedAt: nowA, exchangeAt: nowA - 30 } });
        pkt.levelMap = { above: [{ p: pxA * 1.0095, k: '15m:LIQ_SHORTS' }], below: [{ p: pxA * 0.996, k: '15m:OB_BULL' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.56, confidence: 0.35, reason: 'FLOW' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: '1000XECUSDT', status: 'TRADING', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.000001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (_m === 'POST' && ep === '/fapi/v1/order') { ordersA++; return { orderId: 2632, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxA), clientOrderId: params.newClientOrderId }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 9102 }; }
      }
    });
    await spA.scanTick();
    assert.equal(ordersA, 1, '21:52 1000XECUSDT A+ bottom LONG (p1R=0.56, conf=0.35) must open via aPlusEdgeVerified; blocked=' + JSON.stringify(spA.status().telemetry.blocked));
  } finally {
    fs.rmSync(rootA, { recursive: true, force: true });
  }

  // Part B: 22:53 Ceiling @ 0.005084 (+6.89 bps below 5m:RANGE_H+15m:FVG_BEAR+1d:FIB50+1d:OB_BEAR) even WITH bidAbsorb sameSideReversal -> BLOCKED!
  const nowB = Date.parse('2026-12-06T19:53:21Z');
  const pxB = 0.005084;
  const k15B = makeCandles(nowB, 900000, 64, 0.00492, 0.0000025);
  const k5B = makeCandles(nowB, 300000, 64, 0.00505, -0.0000004);
  const framesB = { '5m': k5B, '15m': k15B, '1h': makeCandles(nowB, 3600000, 64, 0.0047, 0.000005), '4h': makeMixedCandles(nowB, 14400000, 64, 0.005, 0.004) };
  const analysesB = Object.fromEntries(Object.entries(framesB).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analysesB['15m'].breakOfStructure = null;
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r263-xecB-'));
  try {
    writeConfig(rootB, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 15, leverage: 12, entryMode: 'SMART_LIMIT' });
    let ordersB = 0;
    const spB = createSpartacus({
      root: rootB, dataDir: path.join(rootB, 'data'), clock: () => nowB, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: '1000XECUSDT', tier: 'ADAY', rank: 8, quoteVolume: 28e6, priceChangePercent: 24.89 }],
      fetchFrames: async () => framesB,
      fetchBook: async () => ({ bid: pxB - 0.000001, ask: pxB, bq: 80000, aq: 50000, receivedAt: nowB, exchangeAt: nowB - 30 }),
      goxelCheck: async () => ({ L: { against: 0 }, S: { against: 2 } }),
      derivativesOf: async () => ({ available: true, asOf: nowB, oi: { delta5mPct: -0.21 }, funding: { ratePct: -0.89 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 40000, absorption: { available: true, side: 'BID' } }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: {
          '30s': { buyQuote: 9755, sellQuote: 3259, deltaQuote: 6496, buyPct: 74.96, trades: 69 },
          '120s': { buyQuote: 19949, sellQuote: 8689, deltaQuote: 11259, buyPct: 69.66, trades: 179 }
        }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analysesB, livePrice: pxB, microstructure: { available: true, bid: pxB - 0.000001, ask: pxB, bq: 80000, aq: 50000, receivedAt: nowB, exchangeAt: nowB - 30 } });
        pkt.levelMap = {
          above: [{ p: pxB * (1 + 0.000689), k: '5m:RANGE_H+15m:FVG_BEAR+1d:FIB50+1d:OB_BEAR_INTERNALx1.9' }],
          below: [{ p: pxB * 0.995, k: '15m:OB_BULL_INTERNALx1.8' }]
        };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.52, confidence: 0.68, reason: 'FLOW' }),
      transport: { async _fetchJson(_m, ep) { if (ep === '/fapi/v1/order') ordersB++; return []; }, async placeRunnerStop() { return { ok: true, algoId: 1 }; } }
    });
    await spB.scanTick();
    assert.equal(ordersB, 0, '22:53 1000XECUSDT LONG +6.89 bps under 15m+1d ceiling MUST BE BLOCKED despite bidAbsorb');
    assert.equal(spB.status().universe[0].skipReason, 'TERS_DUVAR_YAKIN');
  } finally {
    fs.rmSync(rootB, { recursive: true, force: true });
  }
});

test('R2544.264 (3) { candles } frame normalization ignores stale sweeps and MSTU waterfall guard suppresses blind counter-raid', () => {
  const now = Date.parse('2026-12-06T19:36:44Z');
  const k5Flat = makeCandles(now, 300000, 12, 5.30, 0, () => ({ hi: 0.005, lo: 0.005 }));
  const k15Flat = makeCandles(now, 900000, 12, 5.30, 0, () => ({ hi: 0.008, lo: 0.008 }));

  const fpWrapped = computeInstitutionalFootprint({
    frames: { '5m': { candles: k5Flat }, '15m': { candles: k15Flat } },
    humanChart: { paCore: { sweeps15m: { long: 3 }, sweeps5m: { long: 2 } } },
    takerFlow: { available: true, windows: { '30s': { buyPct: 65, trades: 60 }, '120s': { buyPct: 55, trades: 180, buyQuote: 25000, sellQuote: 20000 } } },
    now
  });
  assert.notEqual(fpWrapped.regime, 'MM_STOP_HUNT_REVERSAL_LONG', 'wrapped { candles } flat bars must override stale paCore.sweeps');

  const trapWrapped = detectPredatorCounterTrap({
    frames: { '5m': { candles: k5Flat }, '15m': { candles: k15Flat } },
    humanChart: { paCore: { sweeps15m: { long: 3 }, sweeps5m: { long: 2 } } },
    takerFlow: { windows: { '30s': { buyPct: 62, trades: 30 } } },
    longFlow: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    now
  });
  assert.equal(trapWrapped.triggered, false);

  // Waterfall guard on real bull raid wick when 30s sells are 81% (MSTUUSDT case)
  const k5Raid = makeCandles(now, 300000, 12, 5.30, 0.002, () => ({ hi: 0.004, lo: 0.004 }));
  const p6Low = Math.min(...k5Raid.slice(-7, -1).map(c => c.low));
  const lastBar = k5Raid[k5Raid.length - 1];
  lastBar.open = p6Low + 0.015;
  lastBar.high = p6Low + 0.025;
  lastBar.low = p6Low - 0.06;
  lastBar.close = p6Low + 0.018;

  const blockedDump = detectPredatorCounterTrap({
    frames: { '5m': { candles: k5Raid } },
    takerFlow: { windows: { '30s': { buyPct: 19.1, trades: 39 } } },
    longFlow: { trapReason: 'PRE_ENTRY_ADVERSE_ELEVATED' },
    book: { bid: 5.305, ask: 5.308, bq: 500, aq: 200 },
    now
  });
  assert.equal(blockedDump.triggered, false, '81% sell dump (buyPct30=19.1%) must not trigger STOP_RAID_RECLAIM LONG');

  const validReclaim = detectPredatorCounterTrap({
    frames: { '5m': { candles: k5Raid } },
    takerFlow: { windows: { '30s': { buyPct: 60.0, trades: 39 } } },
    now
  });
  assert.equal(validReclaim.triggered, true);
  assert.equal(validReclaim.kind, 'STOP_RAID_RECLAIM');
});

test('R2544.264 (4) Top-3 dryPlanSkips anti-choke builds bounded 1m/15m plans while rejecting >4.4% unanchored swings', () => {
  const now = Date.parse('2026-12-06T19:15:00Z');
  const k15Wide5m = makeCandles(now, 900000, 64, 0.10, 0.00002, () => ({ hi: 0.0022, lo: 0.0022 })); // ~4.4% ATR
  const k5Wide = makeCandles(now, 300000, 64, 0.10, 0.00002, () => ({ hi: 0.0023, lo: 0.0023 }));    // ~4.6% ATR
  const px = k5Wide.at(-1).close;
  const k1Tight = makeCandles(now, 60000, 30, px - 0.0006, 0.00002, () => ({ hi: 0.0011, lo: 0.0011 })); // ~2.8% bounded 1m
  const uRow = { rank: 1, tier: 'TOP6', chg24: 140.0, highPrice: px * 1.12, lowPrice: px * 0.45 };
  const cfg = { leverage: 12, minStopPct: 0.0055, maxStopPct: 0.035, minRR: 2, minLiqRoomR: 1.5, longEnabled: true, shortEnabled: true };

  // A: With bounded 1m vurkac (<= 3.3%), produces valid plan with computeTop3MaxSafeLeverage
  const plans1m = buildTop3ArenaPlans({
    sym: 'AVAAIUSDT', frames: { '15m': k15Wide5m, '5m': k5Wide, '1m': k1Tight },
    book: { bid: px - 0.0001, ask: px, bq: 50000, aq: 50000 }, cfg, uRow, now
  });
  assert.ok(plans1m.length >= 1, 'bounded 1m vurkac <=3.3% must succeed even when prior 5m ATR is 4.6%');
  assert.ok(plans1m[0].stopPct <= 0.033);
  assert.equal(plans1m[0].safeLev, top3FloorLeverage(plans1m[0].stopPct)); // R2544.274: 10x taban

  // B: Without 1m, clean 15m OB zone (~2.6% <= 3.4%) succeeds via capped 15M_ZONE_STRUCTURE atr5Floor
  const plansZone = buildTop3ArenaPlans({
    sym: 'AVAAIUSDT', frames: { '15m': k15Wide5m, '5m': k5Wide },
    book: { bid: px - 0.0001, ask: px, bq: 50000, aq: 50000 }, cfg, uRow,
    humanChart: { orderBlocks: [{ tf: '15m', side: 'BULL', broken: false, low: px * 0.976, high: px * 0.992 }] },
    now
  });
  assert.ok(plansZone.some(p => p.stopBasis === '15M_ZONE_STRUCTURE'), 'clean 15m OB zone must not be choked by 4.6% 5m ATR');

  // C: Without 1m and without clean 15m zone on >4.4% bars, still returns [] with STOP_OUT_OF_LIMITS
  const blocked = {};
  const plansNone = buildTop3ArenaPlans({
    sym: 'AVAAIUSDT', frames: { '15m': k15Wide5m, '5m': k5Wide },
    book: { bid: px - 0.0001, ask: px, bq: 50000, aq: 50000 }, cfg, uRow,
    humanChart: { orderBlocks: [] }, now, blocked
  });
  assert.equal(plansNone.length, 0);
  assert.equal(blocked.LONG, 'STOP_OUT_OF_LIMITS');
});

test('R2544.264 (5) MSTUUSDT profit-flicker shield holds +0.16R lot on healthy L2 ($40k), then exits on real L2 collapse (<$4k)', async () => {
  let now = Date.parse('2026-12-06T19:37:00Z');
  const entryClosed15 = Math.floor(now / 900000) * 900000 - 1;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r263-mstu-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 15, leverage: 12, entryMode: 'MARKET' });
    let l2Usd = 40000, closedOnExchange = false;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchFrames: async () => ({
        '5m': makeCandles(now, 300000, 64, 5.28, 0.001),
        '15m': makeCandles(now, 900000, 64, 5.25, 0.002)
      }),
      fetchBook: async symbol => ({ symbol, bid: 5.316, ask: 5.317, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 30 }),
      microstructureOf: async () => ({
        available: true, state: 'TRAP_RISK_HIGH', l2DepthUsd: l2Usd, spreadBps: 1.88,
        localL2: { available: true, sequenceHealthy: true },
        flow30s: { buyPct: 52, trades: 25 }
      }),
      jevManage: async () => ({
        ok: true, called: true,
        posActions: [{ id: 'spmstu263', sym: 'MSTUUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'EXECUTION_RISK', decision: { choice: 'EXIT_EXECUTION', confidence: 0.55 } }]
      }),
      transport: {
        async _fetchJson(_m, p) {
          if (p.endsWith('positionRisk')) return [{ symbol: 'MSTUUSDT', positionSide: 'BOTH', positionAmt: closedOnExchange ? '0' : '33.94' }];
          if (p.endsWith('/order')) { closedOnExchange = true; return { orderId: 903, status: 'FILLED', avgPrice: '5.316', executedQty: '33.94' }; }
          if (p.endsWith('userTrades')) return [{ time: now, side: 'BUY', qty: '33.94', price: '5.3065', realizedPnl: '0', commission: '0.036' }, { time: now, side: 'SELL', qty: '33.94', price: '5.316', realizedPnl: '0.32', commission: '0.036' }];
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 88 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });

    sp._test.lots.set('spmstu263', {
      id: 'spmstu263', sym: 'MSTUUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', qty: 33.94, origQty: 33.94,
      entryPrice: 5.3065, curPx: 5.316, curPct: 0.00179, bestPct: 0.0020, worstPct: -0.0006, slPct: 0.0111, tpPct: 0.0222,
      stopPx: 5.247, initialStopPx: 5.247, targetPx: 5.425, stopAlgoId: 88, stopPhase: 'KORUMA', stopMoves: 0, partialDone: false,
      leverage: 12, marginQuote: 15, hedge: false, openedAt: now - 30000, spreadBps: 1.88, status: 'OPEN',
      entryContext: { closed15m: { at: entryClosed15 } },
      quoteEvidence: { samples: 1, maxGapMs: 0, last: { bid: 5.316, ask: 5.317, observedAt: now } }
    });

    now += 61000;
    await sp.manageTick();
    assert.equal(sp.status().open.length, 1, '+0.16R MSTUUSDT with healthy $40k L2 & 1.88 bps spread MUST be held by profitFlickerProtected');
    assert.equal(sp.status().telemetry.barrierLocks, 1);

    // Next tick: genuine L2 liquidity collapse (< $4000) allows EXIT_EXECUTION via fixed liveL2Usd path
    l2Usd = 2500;
    now += 61000;
    await sp.manageTick();
    assert.equal(sp.status().open.length, 0, 'Real L2 collapse (<$4000) must exit immediately via fixed microContext.l2.depthUsd path');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
