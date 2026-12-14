'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus,
  writeConfig,
  evaluateTop3ArenaSignal,
  computeAdaptiveProfitGuard,
  evaluateSettlementAndRolloverRegime,
  SPARTACUS_VERSION
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, tfMs, count, startPx, step, wickFn = null) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const arr = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const openTime = closeTime - tfMs + 1;
    const prev = startPx + i * step;
    const open = prev;
    const close = prev + step * 0.92;
    const body = Math.max(Math.abs(close - open), prev * 0.0015);
    const wick = wickFn ? wickFn(i, { open, close, prev }) : { up: body * 0.35, lo: body * 0.35 };
    const high = Math.max(open, close) + (wick.up ?? body * 0.35);
    const low = Math.min(open, close) - (wick.lo ?? body * 0.35);
    arr.push({
      openTime, closeTime, open, high, low, close,
      volume: 2000 + (i % 5) * 200,
      quoteVolume: 200000 + (i % 5) * 15000,
      takerBuyQuote: 120000 + (i % 5) * 8000
    });
  }
  return arr;
}

test('R2544.264 (1) AVAAIUSDT staircase continuation + conf=0.34/p1R=0.53 live approval + 4x Top-3 leverage cap', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.306-SPARTACUS');
  const now = Date.parse('2026-12-06T22:45:10Z'); // well away from 00:00 UTC transition

  // Build 15m/1h uptrend where old 15m OB is far below (~25% lower), while 5m forms crisp higher lows!
  const k15 = makeCandles(now, 900000, 64, 0.0110, 0.000065);
  const k1h = makeCandles(now, 3600000, 64, 0.0085, 0.000105);
  const k4h = makeCandles(now, 14400000, 64, 0.0065, 0.000135);
  const pxRef = k15.at(-1).close;
  const k5 = makeCandles(now, 300000, 64, pxRef - 63 * 0.00003, 0.00003);
  // Carve higher low in last 2 closed 5m bars above prior 3 closed 5m bars
  k5[k5.length - 4].low = pxRef * 0.986;
  k5[k5.length - 3].low = pxRef * 0.988;
  k5[k5.length - 2].low = pxRef * 0.992;
  k5[k5.length - 1].low = pxRef * 0.9935;
  k5[k5.length - 1].close = pxRef * 0.999;
  const k1 = makeCandles(now, 60000, 30, pxRef - 0.00015, 0.000005);
  k1[k1.length - 1].low = pxRef * 0.989; // clean ~1.2% 1m stop

  const frames = { '1m': k1, '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['15m'].breakOfStructure = null;
  const pxNow = pxRef * 0.999;

  // Verify evaluateTop3ArenaSignal fires STAIRCASE_PULLBACK_LONG even when top3IgnitionEnabled=false and nearBullZone=false
  const hcNoBullZone = { ...analyses['15m'], orderBlocks: [], fvg: [], fiboOte: { inLongOte: false, inShortOte: false } };
  const sig = evaluateTop3ArenaSignal({
    sym: 'AVAAIUSDT',
    uRow: { rank: 1, tier: 'TOP6', chg24: 208.11, highPrice: pxNow * 1.045, lowPrice: pxNow * 0.35 },
    snap: {
      available: true, ageMs: 120, bid: pxNow, ask: pxNow * 1.0002,
      orderFlow: { windows: { '30s': { buyRatio: 0.61, sellRatio: 0.39, priceMoveBps: 7, trades: 45 } }, tradeClock: { fast: { buyRatio: 0.59, priceMoveBps: 4 }, noiseBps20: 12, intensityRatio: 1.1 } },
      depthSoftContext: { micropriceBps: 0.8 }
    },
    humanChart: hcNoBullZone,
    frames,
    cfg: { top3IgnitionEnabled: false },
    now
  });
  assert.equal(sig.triggered, true, 'must trigger staircase continuation without old 15m OB');
  assert.equal(sig.side, 'LONG');
  assert.equal(sig.agent, 'TOP3_PULLBACK_CONTINUATION');
  assert.equal(sig.trigger, 'STAIRCASE_PULLBACK_LONG');

  // End-to-end LIVE simulation with p1R=0.53, conf=0.34 and 4x exchange bracket cap!
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-avaai-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: false, test: false, live: true, committeeEnabled: true, entryMode: 'MARKET', marginQuote: 16, leverage: 12 });
    let placedOrder = null, ackedLev = null;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
      fetchUniverse: async () => [{ symbol: 'AVAAIUSDT', tier: 'TOP6', rank: 1, quoteVolume: 180e6, priceChangePercent: 208.11, highPrice: pxNow * 1.045, lowPrice: pxNow * 0.35 }],
      fetchFrames: async () => frames,
      fetchBook: async symbol => ({ symbol, bid: pxNow, ask: pxNow * 1.0002, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 30 }),
      streamSnapshotOf: () => ({
        available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0002,
        orderFlow: { windows: { '30s': { buyRatio: 0.61, sellRatio: 0.39, priceMoveBps: 7, trades: 45 } }, tradeClock: { fast: { buyRatio: 0.59, priceMoveBps: 4 }, noiseBps20: 12, intensityRatio: 1.1 } },
        depthSoftContext: { micropriceBps: 0.8 }
      }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.55 }, funding: { ratePct: 0.03, time: now + 3600000 } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 80000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 40,
        windows: {
          '30s': { buyQuote: 24000, sellQuote: 15000, deltaQuote: 9000, buyPct: 61.5, trades: 55 },
          '120s': { buyQuote: 72000, sellQuote: 52000, deltaQuote: 20000, buyPct: 58.1, trades: 190 }
        }
      }),
      committeeVote: async () => ({ majority: 'LONG', approve: 2, voters: 3, counts: { LONG: 2, SHORT: 0, WAIT: 1 } }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow * 1.0002, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 30 } });
        pkt.levelMap = { above: [{ p: pxNow * 1.045, k: '15m:LIQ_SHORTS' }], below: [{ p: pxNow * 0.992, k: '5m:OB_BULL' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.53, confidence: 0.34, reason: 'STRUCTURE' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'AVAAIUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 25000, initialLeverage: 4 }] }];
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') { ackedLev = Number(params.leverage); return { leverage: ackedLev }; }
          if (ep === '/fapi/v1/order') { placedOrder = params; return { symbol: params.symbol, orderId: 101, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxNow), clientOrderId: params.newClientOrderId }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 991 }; }
      }
    });

    await sp.top3ArenaTick();
    assert.ok(placedOrder, 'AVAAI staircase LONG (p1R=0.53, conf=0.34, 4x bracket) must execute');
    assert.equal(placedOrder.side, 'BUY');
    assert.equal(placedOrder.type, 'LIMIT');
    assert.equal(ackedLev, 4);
    assert.equal(sp.status().jevLive.lastVerdict.entryStyle, 'SMART_LIMIT');
    assert.match(sp.status().jevLive.quote, /1 açık pozisyon var/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.264 (2) AVAAI post-partial runner breathing floor survives 30s dip to ride +20% AND standard IZ_SUREN carries low-conf EXIT_NOW', async () => {
  let now = Date.parse('2026-12-06T21:44:50Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-runner-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, jevEnabled: true, marginQuote: 15, leverage: 10 });

    // Light 30s sell burst (66% sell, 30 trades) then moderate reversal pressure
    let snapState = {
      available: true, ageMs: 100, bid: 0.015055, ask: 0.015058,
      orderFlow: { windows: { '30s': { buyRatio: 0.34, sellRatio: 0.66, priceMoveBps: -11, trades: 30 } }, tradeClock: { fast: { buyRatio: 0.36, priceMoveBps: -8 }, noiseBps20: 7 } },
      depthDynamics: { absorption: { available: true, type: 'BUY_AGGRESSION_ABSORBED_AT_ASK' } },
      localL2: { depthImbalance: -0.40 }
    };
    let closedCount = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchBook: async sym => ({ symbol:sym, receivedAt:now, exchangeAt:now, bid: snapState.bid, ask: snapState.ask, bq: 50000, aq: 50000 }),
      streamSnapshotOf: () => snapState,
      jevManage: async () => ({
        ok: true, called: true,
        posActions: [
          { id: 'spAvaai', sym: 'AVAAIUSDT', side: 'LONG', action: 'TIGHTEN', reason: 'PROFIT_PROTECT' },
          { id: 'spPepe', sym: '1000PEPEUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'FLOW_DIP', decision: { choice: 'EXIT_FLOW', confidence: 0.45 } }
        ]
      }),
      transport: {
        async _fetchJson(_m, ep) {
          if (ep.endsWith('positionRisk')) return [
            { symbol: 'AVAAIUSDT', positionSide: 'BOTH', positionAmt: '5000' },
            { symbol: '1000PEPEUSDT', positionSide: 'BOTH', positionAmt: '2000' }
          ];
          if (ep.endsWith('/order')) { closedCount++; return { orderId: 77, status: 'FILLED', executedQty: '1000', avgPrice: '0.015' }; }
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 8001 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });

    // Replay exact live AVAAI post-partial lot (entry=0.01443, slPct=0.0316, bestR=+1.64R, curPx=0.015055)
    const avaaiLot = {
      id: 'spAvaai', sym: 'AVAAIUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
      mode: 'TEST', qty: 5000, origQty: 8000, entryPrice: 0.01443, curPx: 0.015055, curPct: 0.0433, bestPct: 0.05177, worstPct: 0,
      slPct: 0.0316, stopPx: 0.014758, initialStopPx: 0.01397, targetPx: 0.01625, stopAlgoId: 901,
      stopPhase: 'IZ_SUREN', stopMoves: 2, partialDone: true, leverage: 7, marginQuote: 15, tickSize: 0.00001, lotStep: 1, hedge: false,
      openedAt: now - 300000, status: 'OPEN'
    };
    const pepeLot = {
      id: 'spPepe', sym: '1000PEPEUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
      mode: 'TEST', qty: 2000, origQty: 3500, entryPrice: 0.00400, curPx: 0.00406, curPct: 0.0150, bestPct: 0.0220, worstPct: 0,
      slPct: 0.0150, stopPx: 0.00402, initialStopPx: 0.00394, targetPx: 0.00420, stopAlgoId: 902,
      stopPhase: 'IZ_SUREN', stopMoves: 2, partialDone: true, leverage: 12, marginQuote: 15, tickSize: 0.00001, lotStep: 1, hedge: false,
      openedAt: now - 600000, status: 'OPEN'
    };
    sp._test.lots.set(avaaiLot.id, avaaiLot);
    sp._test.lots.set(pepeLot.id, pepeLot);

    for (let i = 0; i < 6; i++) sp.onPrice('AVAAIUSDT', 0.015050 + (i % 2) * 0.00001, 0.015055 + (i % 2) * 0.00001, now - (5 - i) * 1000);
    avaaiLot.bestPct = 0.05177;

    // 1) Normal Top-3 post-partial 30s noise (66% sell, 30 trades) does NOT even flip to GENUINE_REVERSAL
    const pgLight = computeAdaptiveProfitGuard({ lot: avaaiLot, runtime: null, snap: snapState, now });
    assert.equal(pgLight.pullbackRegime, 'NORMAL_TREND');

    // 2) Even if heavier 73% sell / 50 trades flips GENUINE_REVERSAL, desiredTrail & JEV_TIGHTEN keep >=0.45R..0.48R breathing room (below 0.01499 dip!)
    snapState.orderFlow.windows['30s'] = { buyRatio: 0.27, sellRatio: 0.73, priceMoveBps: -18, trades: 50 };
    const tr = sp._test.desiredTrail(avaaiLot);
    assert.ok(tr);
    assert.ok(tr.wantPx <= 0.01498, 'stop must NOT collapse 7 bps under 0.015055; got ' + tr.wantPx);

    await sp.manageTick();
    assert.equal(closedCount, 0, 'standard IZ_SUREN lot with conf=0.45 EXIT_NOW must convert to TIGHTEN via runnerCarries, not close early');
    assert.ok(avaaiLot.stopPx <= 0.01498, 'JEV TIGHTEN on AVAAI post-partial runner must preserve wave breathing room: ' + avaaiLot.stopPx);
    assert.ok(sp.status().telemetry.runnerCarries >= 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.264 (3) POWERUSDT Top-3 trend leader clears Goxel overbought + window divergence while keeping non-Top3/blowoff leaks blocked', async () => {
  const now = Date.parse('2026-12-06T22:30:10Z');
  const k15 = makeCandles(now, 900000, 64, 0.145, 0.00060);
  const pxNow = k15.at(-1).close;
  const k5 = makeCandles(now, 300000, 64, pxNow - 63 * 0.00025, 0.00025);
  const k1 = makeCandles(now, 60000, 30, pxNow - 0.001, 0.00003);
  k1[k1.length - 1].low = pxNow * 0.989;
  const k1h = makeCandles(now, 3600000, 64, 0.120, 0.0010);
  const k4h = makeCandles(now, 14400000, 64, 0.095, 0.0013);
  const btc15 = makeCandles(now, 900000, 64, 90000, 5); // flat BTC -> bench15Pp strongly positive!
  const frames = { '1m': k1, '5m': k5, '15m': k15, '1h': k1h, '4h': k4h };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['15m'].breakOfStructure = null;
  analyses['5m'].trend = 'UP';
  analyses['15m'].trend = 'UP';
  analyses['1h'].trend = 'UP';

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-power-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: false, test: true, live: false, committeeEnabled: true, entryMode: 'SMART_LIMIT', marginQuote: 16, leverage: 12 });
    let ordersSent = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'POWERUSDT', tier: 'TOP6', rank: 2, quoteVolume: 210e6, priceChangePercent: 182.0, highPrice: pxNow * 1.06, lowPrice: pxNow * 0.38 }],
      fetchFrames: async () => frames,
      fetchBook: async symbol => ({ symbol, bid: pxNow, ask: pxNow * 1.0002, bq: 8000, aq: 8000, receivedAt: now, exchangeAt: now - 30 }),
      streamSnapshotOf: () => ({
        available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0002,
        orderFlow: { windows: { '30s': { buyRatio: 0.61, sellRatio: 0.39, priceMoveBps: 9, trades: 42 } }, tradeClock: { fast: { buyRatio: 0.60, priceMoveBps: 5 }, noiseBps20: 10, intensityRatio: 1.2 } }
      }),
      goxelCheck: async () => ({ L: { checked: true, ok: false, against: 3, big: 2, screens: [] }, S: { against: 0, screens: [] } }),
      committeeVote: async () => ({ majority: 'LONG', approve: 2, voters: 3, counts: { LONG: 2, SHORT: 1, WAIT: 0 } }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.45 }, funding: { ratePct: 0.04, time: now + 5400000 } }),
      microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 65000 }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, conflictingWindows: true,
        windows: {
          '30s': { buyQuote: 18000, sellQuote: 11000, deltaQuote: 7000, buyPct: 62.0, trades: 52 },
          '120s': { buyQuote: 51000, sellQuote: 49000, deltaQuote: 2000, buyPct: 51.0, trades: 180 }
        }
      }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, benchmarkCandles15m: btc15, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow * 1.0002, bq: 8000, aq: 8000, receivedAt: now, exchangeAt: now - 30 } });
        pkt.levelMap = { above: [{ p: pxNow * 1.004, k: '15m:LIQ_SHORTS+15m:OTE_LONG' }], below: [{ p: pxNow * 0.99, k: '15m:OB_BULL' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.58, confidence: 0.38, reason: 'STRUCTURE' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'POWERUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 25000, initialLeverage: 12 }] }];
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (_m === 'POST' && ep === '/fapi/v1/order') { ordersSent++; return { symbol: params.symbol, orderId: 202, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxNow) }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 992 }; }
      }
    });

    await sp.top3ArenaTick();
    assert.equal(ordersSent, 1, 'POWERUSDT #2 leader pullback with 15m+1h UP + 2/3 comm + 62% 30s flow must NOT be blocked by gxAgainst=3 / LIQ_SHORTS above');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.264 (4) 03:00 TSI (00:00 UTC) daily rollover transition, funding settlement cutoff & crowded adverse funding shields', async () => {
  // A) Unit checks on evaluateSettlementAndRolloverRegime across all 03:00 TSI phases
  const preRollover = evaluateSettlementAndRolloverRegime({ now: Date.parse('2026-12-06T23:59:10Z'), side: 'LONG', deriv: { funding: { ratePct: 0.02 } }, slPct: 0.015 });
  assert.equal(preRollover.inDailyCloseTransition, true);
  assert.equal(preRollover.blockEntry, true);
  assert.equal(preRollover.reason, 'GUN_KAPANISI_GECIS_KALKANI');

  const postRollover = evaluateSettlementAndRolloverRegime({ now: Date.parse('2026-12-07T00:00:45Z'), side: 'SHORT', deriv: { funding: { ratePct: 0.01 } }, slPct: 0.015 });
  assert.equal(postRollover.inDailyCloseTransition, true);
  assert.equal(postRollover.blockEntry, true);

  const postOpenStab = evaluateSettlementAndRolloverRegime({ now: Date.parse('2026-12-07T00:02:30Z'), side: 'LONG', deriv: { funding: { ratePct: 0.01 } }, slPct: 0.015 });
  assert.equal(postOpenStab.inDailyCloseTransition, false);
  assert.equal(postOpenStab.postDailyOpenStabilizing, true);
  assert.equal(postOpenStab.forceSmartLimit, true);
  assert.equal(postOpenStab.blockEntry, false);

  // Pre-settlement heavy adverse funding (-0.22% SHORT vs +0.22% LONG vs receiving side)
  const settlePayShort = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T23:50:00Z'), side: 'SHORT',
    deriv: { funding: { ratePct: -0.22, time: Date.parse('2026-12-07T00:00:00Z') } }, slPct: 0.012
  });
  assert.equal(settlePayShort.blockEntry, true);
  assert.equal(settlePayShort.reason, 'FONLAMA_KESINTI_KALKANI');

  const settleRecvLong = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T23:50:00Z'), side: 'LONG',
    deriv: { funding: { ratePct: -0.22, time: Date.parse('2026-12-07T00:00:00Z') } }, slPct: 0.012
  });
  assert.equal(settleRecvLong.blockEntry, false, 'receiving funding side should not be blocked');

  // Extreme crowded adverse funding even 54m before settlement (1000XECUSDT SHORT at -0.614%!)
  const crowdedShort = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T23:06:00Z'), side: 'SHORT',
    deriv: { funding: { ratePct: -0.614, time: Date.parse('2026-12-07T00:00:00Z') } }, slPct: 0.017
  });
  assert.equal(crowdedShort.blockEntry, true);
  assert.equal(crowdedShort.reason, 'ASIRI_FONLAMA_SIKISMA_TUZAGI');

  // Synthetic low-epoch clocks in old tests must NEVER false-trigger daily-close rollover
  const synthLowClock = evaluateSettlementAndRolloverRegime({ now: 54_060_000, side: 'LONG', deriv: null, slPct: 0.015 });
  assert.equal(synthLowClock.inDailyCloseTransition, false);
  assert.equal(synthLowClock.blockEntry, false);

  // B) End-to-end daily-close integration: blocks new entries at 23:59:10Z (without calling JEV!) & shields open position from rollover wick EXIT_NOW
  const nowRoll = Date.parse('2026-12-06T23:59:10Z');
  const k15 = makeCandles(nowRoll, 900000, 64, 100, 0.25);
  const pxR = k15.at(-1).close;
  const frames = { '1m': makeCandles(nowRoll, 60000, 30, pxR, 0.02), '5m': makeCandles(nowRoll, 300000, 64, pxR - 5, 0.08), '15m': k15, '1h': makeCandles(nowRoll, 3600000, 64, 90, 0.2), '4h': makeCandles(nowRoll, 14400000, 64, 80, 0.3) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['15m'].breakOfStructure = null;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-roll-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 16, leverage: 10 });
    let jevEntryCalls = 0, closedRollLots = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => nowRoll, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'SOLUSDT', tier: 'ADAY', rank: 8, quoteVolume: 500e6, priceChangePercent: 6.5 }],
      fetchFrames: async () => frames,
      fetchBook: async symbol => ({ symbol, bid: pxR, ask: pxR * 1.0001, bq: 5000, aq: 5000, receivedAt: nowRoll, exchangeAt: nowRoll - 20 }),
      derivativesOf: async () => ({ available: true, asOf: nowRoll, oi: { delta5mPct: 0.2 }, funding: { ratePct: 0.01, time: Date.parse('2026-12-07T00:00:00Z') } }),
      microstructureOf: async () => ({ available: true, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 90000 }),
      commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: pxR, microstructure: { available: true, bid: pxR, ask: pxR * 1.0001, bq: 5000, aq: 5000, receivedAt: nowRoll, exchangeAt: nowRoll - 20 } }),
      jevCommander: async () => { jevEntryCalls++; return { ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.65, confidence: 0.65 }; },
      jevManage: async () => ({
        ok: true, called: true,
        posActions: [{ id: 'spOpenRoll', sym: 'BTCUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'ROLLOVER_WICK', decision: { choice: 'EXIT_FLOW', confidence: 0.56 } }]
      }),
      transport: {
        async _fetchJson(_m, ep) {
          if (ep.endsWith('positionRisk')) return [{ symbol: 'BTCUSDT', positionSide: 'BOTH', positionAmt: '0.01' }];
          if (ep.endsWith('/order')) { closedRollLots++; return { orderId: 91, status: 'FILLED', executedQty: '0.01', avgPrice: '90200' }; }
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 601 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });

    await sp.scanTick();
    assert.equal(jevEntryCalls, 0, '02:59:10 TSI rollover window must block new entries BEFORE calling JEV');
    assert.equal(sp.status().universe[0].skipReason, 'GUN_KAPANISI_GECIS_KALKANI');
    assert.equal(sp.status().telemetry.dailyCloseBlocks, 1);

    // Open position during rollover window must shield conf=0.56 EXIT_NOW instead of panic closing!
    sp._test.lots.set('spOpenRoll', {
      id: 'spOpenRoll', sym: 'BTCUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD',
      mode: 'TEST', qty: 0.01, origQty: 0.01, entryPrice: 90000, curPx: 90200, curPct: 0.0022, bestPct: 0.005, worstPct: 0,
      slPct: 0.01, stopPx: 89100, initialStopPx: 89100, targetPx: 92000, stopAlgoId: 600,
      stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 10, marginQuote: 16, tickSize: 0.1, lotStep: 0.001, hedge: false,
      openedAt: nowRoll - 300000, status: 'OPEN'
    });
    await sp.manageTick();
    assert.equal(closedRollLots, 0, 'open lot across 00:00 UTC must NOT panic exit on conf < 0.72 EXIT_NOW');
    assert.equal(sp.status().telemetry.dailyCloseWickShields, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.264 (5) jevQuote never prints (undefined) when shield blocks APPROVE & top3ArenaTick refreshes immediately on 5m close', async () => {
  let now = Date.parse('2026-12-06T22:50:10Z');
  const k15 = makeCandles(now, 900000, 64, 0.10, -0.0002);
  const px = k15.at(-1).close;
  const frames = { '1m': makeCandles(now, 60000, 30, px, -0.00001), '5m': makeCandles(now, 300000, 64, px + 0.002, -0.00003), '15m': k15, '1h': makeCandles(now, 3600000, 64, 0.11, -0.0001), '4h': makeCandles(now, 14400000, 64, 0.12, -0.0001) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['15m'].breakOfStructure = null;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-quote-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false });
    let frameFetchCount = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'JELLYJELLYUSDT', tier: 'ADAY', rank: 4, quoteVolume: 90e6, priceChangePercent: 35.0 }],
      fetchFrames: async () => { frameFetchCount++; return makeFramesFor(now); },
      fetchBook: async symbol => ({ symbol, bid: px, ask: px * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 20 }),
      streamSnapshotOf: () => ({ available: true, ageMs: 100, bid: px, ask: px * 1.0002, orderFlow: { windows: { '30s': { buyRatio: 0.45, sellRatio: 0.55, priceMoveBps: -2, trades: 20 } } } }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.1 }, funding: { ratePct: 0.01 } }),
      microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 40000 }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, livePrice: px, microstructure: { available: true, bid: px, ask: px * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 20 } });
        // Opposing 15m bull OB just 2 bps below SHORT entry -> TERS_DUVAR_YAKIN
        pkt.levelMap = { above: [{ p: px * 1.02, k: '15m:OB_BEAR' }], below: [{ p: px * 0.9998, k: '15m:OB_BULL' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.59, confidence: 0.48, reason: 'STRUCTURE' }),
      transport: { async _fetchJson() { return {}; } }
    });

    function makeFramesFor(t) {
      return {
        '1m': makeCandles(t, 60000, 30, px, -0.00001),
        '5m': makeCandles(t, 300000, 64, px + 0.002, -0.00003),
        '15m': makeCandles(t, 900000, 64, 0.10, -0.0002),
        '1h': frames['1h'],
        '4h': frames['4h']
      };
    }

    await sp.scanTick();
    const st = sp.status();
    assert.equal(st.universe[0].skipReason, 'TERS_DUVAR_YAKIN');
    assert.ok(!st.jevLive.quote.includes('undefined'), 'jevQuote must NEVER contain (undefined): ' + st.jevLive.quote);
    assert.match(st.jevLive.quote, /kalkan kapısında elendi \(TERS_DUVAR_YAKIN\)/);

    // Check R240 payload <= 48KB
    const reqBytes = Buffer.byteLength(JSON.stringify(prepareDecisionRequest(createJevClient({ root, apiKey: 'T', fetchImpl: async () => ({}) }), { sym: 'JELLYJELLYUSDT', plans: [], evidence: { snapshotId: 'x' }, coreMarketPacket: marketPacket({ symbol: 'JELLYJELLYUSDT', frames: analyses, livePrice: px, microstructure: { available: true } }) })), 'utf8');
    assert.ok(reqBytes <= 48000);

    // Check top3ArenaTick immediately refreshes cachedChart across a 5m boundary even 4s after last scan!
    sp._test.top3ArenaState.activeTop3 = [];
    await sp.top3ArenaTick();
    now = Date.parse('2026-12-06T22:55:02Z'); // crossed 22:55:00Z 5m boundary just 4m52s? Actually make it 4s across boundary:
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r264-sync-'));
    try {
      let fetches = 0;
      let clk = Date.parse('2026-12-06T22:54:58Z');
      writeConfig(root2, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false });
      const sp2 = createSpartacus({
        root: root2, dataDir: path.join(root2, 'data'), clock: () => clk, autoTimers: false, testMode: () => true, armed: () => true,
        fetchUniverse: async () => [{ symbol: 'AVAAIUSDT', tier: 'TOP6', rank: 1, quoteVolume: 100e6, priceChangePercent: 180 }],
        fetchFrames: async () => { fetches++; return makeFramesFor(clk); },
        streamSnapshotOf: () => ({ available: true, ageMs: 100, bid: px, ask: px * 1.0002, orderFlow: { windows: { '30s': { buyRatio: 0.50, sellRatio: 0.50, priceMoveBps: 0, trades: 5 } } } })
      });
      await sp2.top3ArenaTick();
      const firstFetches = fetches;
      assert.ok(firstFetches >= 1);
      clk += 4000; // 22:55:02Z (4 seconds later, crossed 5m candle boundary!)
      await sp2.top3ArenaTick();
      assert.ok(fetches > firstFetches, 'top3ArenaTick must refresh cachedChart immediately after 5m rollover even within 25s');
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
