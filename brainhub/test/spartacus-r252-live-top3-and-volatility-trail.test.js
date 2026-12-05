'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, createLiveTop3Feed, computeAdaptiveProfitGuard
} = require('../spartacus');

function makeCandles(now, ms, count = 64, base = 100, spread = 0.4) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: base, high: base + spread, low: base - spread, close: base,
      volume: 2000, quoteVolume: 200000, takerBuyQuote: 120000
    };
  });
}

test('R2544.252 createLiveTop3Feed tracks 1s !ticker@arr surges (#6 -> #1) and top3ArenaTick updates universe immediately even when populated', async () => {
  let now = Date.parse('2026-12-05T18:10:00Z');
  const leaderChanges = [];
  const feed = createLiveTop3Feed({
    minQuoteVolume: 15e6,
    clock: () => now,
    onLeaderChange: list => leaderChanges.push(list.map(x => x.symbol))
  });

  // Initial REST seed with CKB #1, STRK #2, O #3
  feed.ingestArray([
    { symbol: 'CKBUSDT', priceChangePercent: '89.6', lastPrice: '0.015', highPrice: '0.016', lowPrice: '0.008', quoteVolume: '194000000' },
    { symbol: 'STRKUSDT', priceChangePercent: '44.3', lastPrice: '0.050', highPrice: '0.052', lowPrice: '0.034', quoteVolume: '398000000' },
    { symbol: 'OUSDT', priceChangePercent: '42.0', lastPrice: '0.20', highPrice: '0.21', lowPrice: '0.14', quoteVolume: '132000000' },
    { symbol: 'NEWTOPUSDT', priceChangePercent: '22.0', lastPrice: '1.20', highPrice: '1.25', lowPrice: '0.98', quoteVolume: '65000000' },
    { symbol: 'THINUSDT', priceChangePercent: '120.0', lastPrice: '0.50', highPrice: '0.60', lowPrice: '0.20', quoteVolume: '5000000' } // below 15M vol -> excluded
  ], now, false);

  let snap = feed.snapshot();
  assert.equal(snap.source, 'BINANCE_REST_24HR');
  assert.deepEqual(snap.top3.map(x => x.symbol), ['CKBUSDT', 'STRKUSDT', 'OUSDT']);

  // 1 second later: !ticker@arr WS push surges NEWTOPUSDT to +95% (#1)
  now += 1000;
  feed.ingestArray([
    { e: '24hrTicker', E: now, s: 'NEWTOPUSDT', P: '95.4', c: '1.95', h: '1.98', l: '0.98', q: '210000000' }
  ], now, true);

  snap = feed.snapshot();
  assert.equal(snap.source, 'BINANCE_WS_TICKER_ARR_1S');
  assert.deepEqual(snap.top3.map(x => x.symbol), ['NEWTOPUSDT', 'CKBUSDT', 'STRKUSDT']);
  assert.equal(leaderChanges.length, 2);

  // Wire into Spartacus where scanTick already cached old universe -> top3ArenaTick must swap NEWTOPUSDT to #1 at 0-sec lag
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r252-top3-'));
  writeConfig(root, { enabled: true, commanderScan: false, test: true, live: false });
  const warmed = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false,
    fetchUniverse: async () => [
      { symbol: 'CKBUSDT', tier: 'TOP6', rank: 1, priceChangePercent: '89.6', quoteVolume: '194000000' },
      { symbol: 'STRKUSDT', tier: 'TOP6', rank: 2, priceChangePercent: '44.3', quoteVolume: '398000000' },
      { symbol: 'OUSDT', tier: 'TOP6', rank: 3, priceChangePercent: '42.0', quoteVolume: '132000000' },
      { symbol: 'ALGOUSDT', tier: 'TOP6', rank: 4, priceChangePercent: '35.1', quoteVolume: '219000000' }
    ],
    fetchFrames: async () => ({ '5m': makeCandles(now, 300000), '15m': makeCandles(now, 900000) }),
    fetchBook: async () => ({ bid: 1.949, ask: 1.951, bq: 500, aq: 500 }),
    liveTop3Of: () => feed.snapshot(),
    warmSymbol: sym => warmed.push(sym)
  });

  await sp.scanTick();
  assert.equal(sp.status().universe[0].sym, 'CKBUSDT');

  // Now WS updates NEWTOPUSDT to #1 -> single top3ArenaTick updates universe & warms NEWTOPUSDT immediately
  await sp.top3ArenaTick();
  const st = sp.status();
  assert.equal(st.top3Arena.leaderboardSource, 'BINANCE_WS_TICKER_ARR_1S');
  assert.deepEqual(st.top3Arena.activeTop3.map(x => x.sym), ['NEWTOPUSDT', 'CKBUSDT', 'STRKUSDT']);
  assert.equal(st.universe[0].sym, 'NEWTOPUSDT');
  assert.equal(st.universe[0].rank, 1);
  assert.ok(warmed.includes('NEWTOPUSDT'));
});

test('R2544.252 computeAdaptiveProfitGuard shields FAKE_SHAKEOUT, snaps tight on GENUINE_REVERSAL, and never gives back peak profit', async () => {
  const nowBase = Date.parse('2026-12-05T18:15:00Z');
  const lotBase = {
    id: 'spVol1', sym: 'CKBUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    entryPrice: 100, curPx: 101.8, curPct: 0.018, bestPct: 0.025, slPct: 0.01, stopPx: 100.22, stopPhase: 'BASABAS'
  };
  const runtime = {
    samples: [
      { at: nowBase - 40000, px: 101.5 },
      { at: nowBase - 30000, px: 102.5 },
      { at: nowBase - 20000, px: 101.6 },
      { at: nowBase - 10000, px: 101.9 },
      { at: nowBase - 1000, px: 101.8 }
    ],
    atr1mPct: 0.0082
  };

  // 1) FAKE_SHAKEOUT: bid absorption + mild selling (<56%) -> widens volatility trail & prevents panic close
  const fakeSnap = {
    available: true, ageMs: 100, bid: 101.8, ask: 101.82,
    orderFlow: { windows: { '30s': { buyRatio: 0.54, sellRatio: 0.46, trades: 18 } }, tradeClock: { fast: { buyRatio: 0.56 }, noiseBps20: 36 } },
    depthDynamics: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    localL2: { depthImbalance: 0.24 }
  };
  const pgFake = computeAdaptiveProfitGuard({ lot: lotBase, runtime, snap: fakeSnap, now: nowBase });
  assert.equal(pgFake.pullbackRegime, 'FAKE_SHAKEOUT');
  assert.equal(pgFake.minRetainFrac, 0.52); // +2.5R retains >=52% of peak!
  assert.ok(pgFake.volUnitPct >= 0.0075 && pgFake.volUnitPct <= 0.0085);

  // 2) GENUINE_REVERSAL: heavy seller aggression + ask absorption -> snaps trailing gap tight (0.62 * volUnitPct)
  const realSnap = {
    available: true, ageMs: 100, bid: 101.8, ask: 101.82,
    orderFlow: { windows: { '30s': { buyRatio: 0.28, sellRatio: 0.72, trades: 55 } }, tradeClock: { fast: { buyRatio: 0.24, priceMoveBps: -22 }, noiseBps20: 36 } },
    depthDynamics: { absorption: { available: true, type: 'BUY_AGGRESSION_ABSORBED_AT_ASK' } },
    localL2: { depthImbalance: -0.45 }
  };
  const pgReal = computeAdaptiveProfitGuard({ lot: lotBase, runtime, snap: realSnap, now: nowBase });
  assert.equal(pgReal.pullbackRegime, 'GENUINE_REVERSAL');
  assert.ok(pgReal.effectiveGapPct < pgFake.effectiveGapPct * 0.55);

  // 3) Integration: manageTick shields FAKE_SHAKEOUT from JEV EXIT_FLOW, and progressive retention floors hold at +1.35R / +2.5R / +4.0R / +6.5R
  let now = nowBase;
  let currentSnap = fakeSnap;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r252-guard-'));
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 25, leverage: 25 });
  let closed = 0;
  const stopMoves = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    fetchFrames: async () => ({ '1m': makeCandles(now, 60000, 30, 101.8, 0.4), '5m': makeCandles(now, 300000, 64, 101.8, 0.7), '15m': makeCandles(now, 900000, 64, 101.8, 1.0) }),
    fetchBook: async () => ({ bid: currentSnap.bid, ask: currentSnap.ask, bq: 500, aq: 500 }),
    streamSnapshotOf: () => currentSnap,
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL' }),
    jevManage: async () => ({
      ok: true, called: true,
      posActions: [{ id: 'spVol1', sym: 'CKBUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'FLOW_REVERSAL', decision: { choice: 'EXIT_FLOW', confidence: 0.58 } }]
    }),
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.endsWith('positionRisk')) return [{ symbol: 'CKBUSDT', positionSide: 'BOTH', positionAmt: '10' }];
        if (ep.endsWith('/order')) { closed++; return { orderId: 99, status: 'FILLED', executedQty: '10', avgPrice: '101.8' }; }
        return [];
      },
      async placeRunnerStop(s) { stopMoves.push(s.triggerPrice); return { ok: true, algoId: 800 + stopMoves.length }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  const liveLot = {
    ...lotBase, qty: 10, origQty: 10, initialStopPx: 99, targetPx: 104, stopAlgoId: 1,
    stopMoves: 1, partialDone: true, leverage: 25, marginQuote: 25, hedge: false, openedAt: now - 300000, priceAt: now, status: 'OPEN'
  };
  sp._test.lots.set('spVol1', liveLot);

  // Build 4 price samples so onPrice feeds live range volatility
  for (let i = 0; i < 4; i++) {
    now += 1500;
    sp.onPrice('CKBUSDT', 101.6 + (i % 2) * 0.4, 101.62 + (i % 2) * 0.4, now);
  }
  liveLot.curPx = 101.8; liveLot.curPct = 0.018; liveLot.bestPct = 0.025;
  await sp.manageTick();

  assert.equal(closed, 0, 'FAKE_SHAKEOUT shield must stop JEV from closing a profitable absorbed dip');
  assert.equal(sp.status().telemetry.fakeMoveShields, 1);
  assert.ok(liveLot.stopPx >= 101.30, 'high-water-mark retention floor (+2.5R -> >=52% => >=101.30) must be locked: ' + liveLot.stopPx);

  // Verify progressive retention floors never give back profit across +1.35R / +4.0R / +6.5R
  const floor135 = computeAdaptiveProfitGuard({ lot: { ...lotBase, bestPct: 0.0135, curPct: 0.0135 }, runtime: null, snap: null });
  const floor400 = computeAdaptiveProfitGuard({ lot: { ...lotBase, bestPct: 0.040, curPct: 0.040 }, runtime: null, snap: null });
  const floor650 = computeAdaptiveProfitGuard({ lot: { ...lotBase, bestPct: 0.065, curPct: 0.065 }, runtime: null, snap: null });
  assert.equal(floor135.minRetainFrac, 0.38);
  assert.equal(floor400.minRetainFrac, 0.64);
  assert.equal(floor650.minRetainFrac, 0.76);
});
