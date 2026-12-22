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
  detectPredatorCounterTrap,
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

test('R2544.262 (1) Replay METUSDT -0.07R: blocks unbacked EXIT_EXECUTION backdoor until real spread blowout', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.351-SPARTACUS');
  let now = Date.parse('2026-12-06T17:44:00Z');
  const entryClosed15 = Math.floor(now / 900000) * 900000 - 1;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r262-met-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 16, leverage: 15, entryMode: 'MARKET' });
    let bookBid = 0.1533, bookAsk = 0.15332, closedOnExchange = false;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchFrames: async () => ({
        '5m': makeCandles(now, 300000, 64, 0.1520, 0.00002),
        '15m': makeCandles(now, 900000, 64, 0.1500, 0.00005)
      }),
      fetchBook: async symbol => ({ symbol, bid: bookBid, ask: bookAsk, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 30 }),
      microstructureOf: async () => ({ available: true, state: 'MIXED_OR_NEUTRAL', l2DepthUsd: 40000 }),
      jevManage: async () => ({
        ok: true, called: true,
        posActions: [{ id: 'spmet262', sym: 'METUSDT', side: 'LONG', action: 'EXIT_NOW', reason: 'EXECUTION_RISK', decision: { choice: 'EXIT_EXECUTION', confidence: 0.79 } }]
      }),
      transport: {
        async _fetchJson(_m, p) {
          if (p.endsWith('positionRisk')) return [{ symbol: 'METUSDT', positionSide: 'BOTH', positionAmt: closedOnExchange ? '0' : '1564' }];
          if (p.endsWith('/order')) { closedOnExchange = true; return { orderId: 902, status: 'FILLED', avgPrice: String(bookBid), executedQty: '1564' }; }
          if (p.endsWith('userTrades')) return [{ time: now, side: 'BUY', qty: '1564', price: '0.1534', realizedPnl: '0', commission: '0.12' }, { time: now, side: 'SELL', qty: '1564', price: String(bookBid), realizedPnl: '-0.16', commission: '0.12' }];
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 77 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });

    sp._test.lots.set('spmet262', {
      id: 'spmet262', sym: 'METUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', qty: 1564, origQty: 1564,
      entryPrice: 0.1534, curPx: 0.1533, curPct: -0.00065, bestPct: 0.00065, worstPct: -0.0033, slPct: 0.0097, tpPct: 0.02,
      stopPx: 0.1519, initialStopPx: 0.1519, targetPx: 0.1564, stopAlgoId: 77, stopPhase: 'KORUMA', stopMoves: 0, partialDone: false,
      leverage: 15, marginQuote: 16, hedge: false, openedAt: now - 30000, spreadBps: 1.3, status: 'OPEN',
      entryContext: { closed15m: { at: entryClosed15 } },
      quoteEvidence: { samples: 1, maxGapMs: 0, last: { bid: 0.1533, ask: 0.15332, observedAt: now } }
    });

    now += 61000;
    await sp.manageTick();
    assert.equal(sp.status().open.length, 1, '-0.07R METUSDT LONG with healthy 1.3 bps spread & 40k L2 MUST NOT exit via EXIT_EXECUTION');
    assert.equal(sp.status().telemetry.barrierLocks, 1);
    assert.equal(sp.status().telemetry.unbackedExecExitBlocks, 1);

    // Next tick: genuine spread blowout >= 12 bps allows immediate EXIT_EXECUTION
    now += 61000;
    bookBid = 0.1530;
    bookAsk = 0.1533;
    sp.onPrice('METUSDT', bookBid, bookAsk, now, { exchangeAt: now - 30, receivedAt: now });
    await sp.manageTick();
    assert.equal(sp.status().open.length, 0, 'Real spread blowout (>=12 bps) MUST let EXIT_EXECUTION close immediately');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.262 (2) Calibrated 9-screen Goxel allows trend-backed Top-3 ESPORTS LONG while blocking choppy VVVUSDT LONG', async () => {
  const now = Date.parse('2026-12-06T18:00:00Z');

  // Case A: Trend-backed Top-3 ESPORTSUSDT LONG (5m/15m/1h/4h UP, gxAgainst=3, gxProClear=true, flow30=62%, conf=0.48) -> OPEN!
  const k15Up = makeCandles(now, 900000, 64, 0.0070, 0.00003);
  const k5Up = makeCandles(now, 300000, 64, 0.0085, 0.000008);
  const k1Up = makeCandles(now, 60000, 30, 0.0088, 0.000004);
  const k1hUp = makeCandles(now, 3600000, 64, 0.0060, 0.00004);
  const k4hUp = makeCandles(now, 14400000, 64, 0.0050, 0.00005);
  const framesUp = { '1m': k1Up, '5m': k5Up, '15m': k15Up, '1h': k1hUp, '4h': k4hUp };
  const analysesUp = Object.fromEntries(Object.entries(framesUp).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxUp = analysesUp['15m'].close;

  const rA = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r262-esports-'));
  try {
    writeConfig(rA, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 16, leverage: 15, entryMode: 'SMART_LIMIT' });
    let ordersA = 0;
    const spA = createSpartacus({
      root: rA, dataDir: path.join(rA, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'ESPORTSUSDT', tier: 'TOP6', rank: 2, quoteVolume: 120e6, priceChangePercent: 73.8 }],
      fetchFrames: async () => framesUp,
      fetchBook: async symbol => ({ symbol, bid: pxUp, ask: pxUp * 1.0002, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 }),
      goxelCheck: async () => ({ L: { against: 3, checked: true, ok: true, big: 1, screens: [] }, S: { against: 0, checked: true, ok: true, big: 0, screens: [] } }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.3 } }),
      microstructureOf: async () => ({ available: true, l2DepthUsd: 60000, state: 'NEUTRAL' }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: { '30s': { buyQuote: 31000, sellQuote: 19000, deltaQuote: 12000, buyPct: 62.0, trades: 120 }, '120s': { buyQuote: 70000, sellQuote: 50000, deltaQuote: 20000, buyPct: 58.3, trades: 340 } }
      }),
      commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesUp, timingFrames: { '1m': analysesUp['1m'] }, livePrice: pxUp, microstructure: { available: true, bid: pxUp, ask: pxUp * 1.0002, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 } }),
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.62, confidence: 0.48, reason: 'FLOW' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'ESPORTSUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (ep === '/fapi/v1/order') { ordersA++; return { orderId: 262, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxUp), clientOrderId: params.newClientOrderId }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 263 }; }
      }
    });
    await spA.scanTick();
    assert.equal(ordersA, 1, 'Trend-backed Top-3 ESPORTSUSDT LONG with 9-screen PRO ok must not be choked by 3 minor screens');
  } finally {
    fs.rmSync(rA, { recursive: true, force: true });
  }

  // Case B: Replay VVVUSDT LONG (5m=DOWN, 15m=MIXED, 1h=UP, 4h=MIXED -> alignedTfs=1, micro=NEUTRAL, gxAgainst=2, conf=0.58) -> BLOCKED GOXEL_KARSI!
  const k5Down = makeCandles(now, 300000, 64, 24.5, -0.015);
  const k15Mix = makeMixedCandles(now, 900000, 64, 23.6, 0.005);
  const k4hMix = makeMixedCandles(now, 14400000, 64, 23.6, 0.006);
  const framesVvv = { '1m': makeCandles(now, 60000, 30, 23.6, -0.003), '5m': k5Down, '15m': k15Mix, '1h': makeCandles(now, 3600000, 64, 21.0, 0.045), '4h': k4hMix };
  const analysesVvv = Object.fromEntries(Object.entries(framesVvv).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analysesVvv['5m'].trend = 'DOWN';
  analysesVvv['15m'].trend = 'MIXED';
  analysesVvv['1h'].trend = 'UP';
  analysesVvv['4h'].trend = 'MIXED';
  analysesVvv['5m'].liquiditySweep = { side: 'LONG' }; // stale sweep count only, no fresh raid wick!
  const pxVvv = analysesVvv['15m'].close;

  const rB = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r262-vvv-'));
  try {
    writeConfig(rB, { geriCekilmeR: 0,  commanderScan: true, live: true, test: false, committeeEnabled: false, marginQuote: 16, leverage: 15, entryMode: 'SMART_LIMIT' });
    let ordersB = 0;
    const spB = createSpartacus({
      root: rB, dataDir: path.join(rB, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'VVVUSDT', tier: 'ADAY', rank: 9, quoteVolume: 45e6, priceChangePercent: 18.0 }],
      fetchFrames: async () => framesVvv,
      fetchBook: async symbol => ({ symbol, bid: pxVvv, ask: pxVvv * 1.0002, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 }),
      goxelCheck: async () => ({ L: { against: 2, checked: true, ok: true, big: 1, screens: [] }, S: { against: 0, checked: true, ok: true, big: 0, screens: [] } }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.01 } }),
      microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: 'NEUTRAL' }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, conflictingWindows: false,
        windows: { '30s': { buyQuote: 15000, sellQuote: 14000, deltaQuote: 1000, buyPct: 51.7, trades: 60 }, '120s': { buyQuote: 45000, sellQuote: 44000, deltaQuote: 1000, buyPct: 50.5, trades: 180 } }
      }),
      commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesVvv, livePrice: pxVvv, microstructure: { available: true, bid: pxVvv, ask: pxVvv * 1.0002, bq: 40000, aq: 40000, receivedAt: now, exchangeAt: now - 30 } }),
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.62, confidence: 0.58, reason: 'STRUCTURE' }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'VVVUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (ep === '/fapi/v1/order') ordersB++;
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 1 }; }
      }
    });
    await spB.scanTick();
    assert.equal(ordersB, 0, 'Choppy VVVUSDT LONG (alignedTfs=1, micro=NEUTRAL, gxAgainst=2, conf=0.58) must be blocked');
    assert.equal(spB.status().universe[0].skipReason, 'GOXEL_KARSI');
  } finally {
    fs.rmSync(rB, { recursive: true, force: true });
  }
});

test('R2544.262 (3) detectPredatorCounterTrap ignores stale pa.sweeps when raw bars show no fresh raid wick', () => {
  const now = Date.parse('2026-12-06T18:05:00Z');
  const k5Flat = makeCandles(now, 300000, 12, 24.0, -0.01, () => ({ hi: 0.02, lo: 0.02 }));
  const staleRes = detectPredatorCounterTrap({
    frames: { '5m': k5Flat },
    humanChart: { paCore: { sweeps5m: { long: 2 }, sweeps15m: { long: 1 } } },
    takerFlow: { windows: { '30s': { buyPct: 60, trades: 30 } } },
    longFlow: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    now
  });
  assert.equal(staleRes.triggered, false, 'Stale sweeps count must not trigger STOP_RAID_RECLAIM without a fresh closing raid+reclaim wick');

  const k5Raid = makeCandles(now, 300000, 12, 24.0, 0.01, () => ({ hi: 0.03, lo: 0.03 }));
  const p6Low = Math.min(...k5Raid.slice(-7, -1).map(c => c.low));
  const lastBar = k5Raid[k5Raid.length - 1];
  lastBar.open = p6Low + 0.08;
  lastBar.high = p6Low + 0.14;
  lastBar.low = p6Low - 0.30;
  lastBar.close = p6Low + 0.11;

  const freshRes = detectPredatorCounterTrap({
    frames: { '5m': k5Raid },
    humanChart: { paCore: { sweeps5m: { long: 0 } } },
    takerFlow: { windows: { '30s': { buyPct: 60, trades: 30 } } },
    longFlow: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    now
  });
  assert.equal(freshRes.triggered, true);
  assert.equal(freshRes.side, 'LONG');
  assert.equal(freshRes.kind, 'STOP_RAID_RECLAIM');
});
