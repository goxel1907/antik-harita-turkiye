'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus,
  writeConfig,
  computeVolatilePulseKinematics,
  computeAdaptiveProfitGuard,
  SPARTACUS_VERSION
} = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');
const { createJevClient } = require('../jev-decision');
const { expandMarketPacket } = require('../jev-wire-market');
const engine = require('../engine');

function makeCandles(now, tfMs, count, startPx, step, { chop = false } = {}) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const arr = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const openTime = closeTime - tfMs + 1;
    let open, close, high, low;
    if (chop) {
      const amp = startPx * 0.004;
      const dir = i % 2 === 0 ? 1 : -1;
      open = startPx - dir * amp * 0.45;
      close = startPx + dir * amp * 0.45;
      high = startPx + amp * 0.95;
      low = startPx - amp * 0.95;
    } else {
      open = startPx + i * step;
      close = open + step * 0.92;
      const body = Math.max(Math.abs(close - open), Math.abs(open) * 0.0018);
      high = Math.max(open, close) + body * 0.35;
      low = Math.min(open, close) - body * 0.35;
    }
    arr.push({
      openTime,
      closeTime,
      open,
      high,
      low,
      close,
      volume: 2500 + (i % 6) * 200,
      quoteVolume: 220000 + (i % 6) * 15000,
      takerBuyQuote: 120000 + (i % 6) * 9000
    });
  }
  return arr;
}

function makeDirectionalAnalyses(frames, overrides = {}) {
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  for (const [tf, patch] of Object.entries(overrides)) {
    if (analyses[tf]) Object.assign(analyses[tf], patch);
  }
  return analyses;
}

test('R2544.267 (1) VPKE_V1 kinematics: distinguishes IGNITION_VACUUM_LONG, EXHAUSTION_REVERSAL_SHORT & ICNT counter-vacuum acceleration', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.358-SPARTACUS');
  const now = Date.parse('2026-12-07T08:15:00Z');
  const px = 1.0;
  const framesUp = {
    '1m': makeCandles(now, 60000, 30, 0.96, 0.0014),
    '5m': makeCandles(now, 300000, 40, 0.88, 0.0030),
    '15m': makeCandles(now, 900000, 40, 0.80, 0.0050)
  };
  const ignitionSnap = {
    available: true, ageMs: 60, bid: px, ask: px * 1.0003,
    orderFlow: {
      windows: {
        '5s': { buyQuote: 90000, sellQuote: 18000, buyRatio: 0.833, sellRatio: 0.167, priceMoveBps: 18, trades: 42 },
        '15s': { buyQuote: 210000, sellQuote: 60000, buyRatio: 0.777, sellRatio: 0.223, priceMoveBps: 29, trades: 95 },
        '30s': { buyQuote: 340000, sellQuote: 140000, buyRatio: 0.708, sellRatio: 0.292, priceMoveBps: 36, trades: 150 },
        '120s': { buyQuote: 800000, sellQuote: 520000, buyRatio: 0.606, sellRatio: 0.394, priceMoveBps: 45, trades: 380 }
      },
      tradeClock: { fast: { buyRatio: 0.84, priceMoveBps: 19 }, noiseBps20: 11, intensityRatio: 2.2 }
    },
    level1Ofi: { windows: { '5s': { imbalance: 0.64 }, '15s': { imbalance: 0.52 }, '30s': { imbalance: 0.41 } } },
    depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
    localL2: { multiLevelOfi: 0.58 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: 0.58 }
  };
  const igPulse = computeVolatilePulseKinematics({
    snap: ignitionSnap,
    book: { bid: px, ask: px * 1.0003, bq: 140000, aq: 40000, spreadBps: 3.0 },
    deriv: { available: true, oi: { delta5mPct: 1.8 } },
    frames: framesUp,
    now
  });
  assert.equal(igPulse.v, 'VPKE_V1');
  assert.equal(igPulse.hasMultiSensorStream, true);
  assert.ok(igPulse.flowVelocity > 0.2, `flowVelocity=${igPulse.flowVelocity}`);
  assert.ok(igPulse.flowAccel > 0, `flowAccel=${igPulse.flowAccel}`);
  assert.ok(igPulse.ofiPressure > 0.3, `ofiPressure=${igPulse.ofiPressure}`);
  assert.equal(igPulse.regime, 'IGNITION_VACUUM_LONG');
  assert.ok(igPulse.longPulse >= 65, `longPulse=${igPulse.longPulse}`);
  assert.ok(igPulse.wire && typeof igPulse.wire === 'object');

  // Exhaustion reversal SHORT: ask absorption + flipping negative flowAccel & negative OFI
  const framesExhaust = {
    '1m': makeCandles(now, 60000, 30, 0.99, 0.0003),
    '5m': makeCandles(now, 300000, 40, 0.92, 0.0018),
    '15m': makeCandles(now, 900000, 40, 0.84, 0.0038)
  };
  const last1mEx = framesExhaust['1m'][framesExhaust['1m'].length - 1];
  last1mEx.open = 1.000;
  last1mEx.high = 1.016;
  last1mEx.close = 0.998;
  last1mEx.low = 0.996;
  const exhaustSnap = {
    available: true, ageMs: 60, bid: 0.998, ask: 0.9983,
    orderFlow: {
      windows: {
        '5s': { buyQuote: 38000, sellQuote: 62000, buyRatio: 0.38, sellRatio: 0.62, priceMoveBps: -4, trades: 48 },
        '15s': { buyQuote: 90000, sellQuote: 124000, buyRatio: 0.42, sellRatio: 0.58, priceMoveBps: -3, trades: 110 },
        '30s': { buyQuote: 160000, sellQuote: 230000, buyRatio: 0.41, sellRatio: 0.59, priceMoveBps: -8, trades: 210 },
        '120s': { buyQuote: 550000, sellQuote: 370000, buyRatio: 0.598, sellRatio: 0.402, priceMoveBps: 18, trades: 420 }
      },
      tradeClock: { fast: { buyRatio: 0.38, priceMoveBps: -4 }, noiseBps20: 14, intensityRatio: 1.9 }
    },
    level1Ofi: { windows: { '5s': { imbalance: -0.58 }, '15s': { imbalance: -0.45 }, '30s': { imbalance: -0.25 } } },
    depthDynamics: { available: true, absorption: { available: true, type: 'ASK_ABSORPTION' } },
    localL2: { multiLevelOfi: -0.44 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: -0.44 }
  };
  const exPulse = computeVolatilePulseKinematics({
    snap: exhaustSnap,
    book: { bid: 0.998, ask: 0.9983, bq: 40000, aq: 150000, spreadBps: 3.0 },
    deriv: { available: true, oi: { delta5mPct: -0.6 } },
    frames: framesExhaust,
    now
  });
  assert.equal(exPulse.hasMultiSensorStream, true);
  assert.ok(exPulse.flowVelocity < 0, `flowVelocity=${exPulse.flowVelocity}`);
  assert.ok(exPulse.flowAccel < 0, `flowAccel=${exPulse.flowAccel}`);
  assert.equal(exPulse.askAbsorb, true);
  assert.ok(exPulse.absorptionIndex <= -0.45, `absorptionIndex=${exPulse.absorptionIndex}`);
  assert.equal(exPulse.regime, 'EXHAUSTION_REVERSAL_SHORT');
  assert.ok(exPulse.shortPulse >= 60, `shortPulse=${exPulse.shortPulse}`);

  // ICNT-style counter-vacuum rocket (1m/5m buyers still surging, flowAccel > 0, no ask absorption)
  const icntSnap = {
    available: true, ageMs: 60, bid: px, ask: px * 1.0004,
    orderFlow: {
      windows: {
        '5s': { buyQuote: 65000, sellQuote: 32000, buyRatio: 0.67, sellRatio: 0.33, priceMoveBps: 12, trades: 35 },
        '15s': { buyQuote: 140000, sellQuote: 90000, buyRatio: 0.608, sellRatio: 0.392, priceMoveBps: 18, trades: 80 },
        '30s': { buyQuote: 250000, sellQuote: 195000, buyRatio: 0.56, sellRatio: 0.44, priceMoveBps: 22, trades: 140 },
        '120s': { buyQuote: 520000, sellQuote: 490000, buyRatio: 0.515, sellRatio: 0.485, priceMoveBps: 28, trades: 320 }
      },
      tradeClock: { fast: { buyRatio: 0.68, priceMoveBps: 12 }, noiseBps20: 12, intensityRatio: 1.5 }
    },
    level1Ofi: { windows: { '5s': { imbalance: 0.42 }, '15s': { imbalance: 0.31 }, '30s': { imbalance: 0.18 } } },
    depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
    localL2: { multiLevelOfi: 0.35 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: 0.35 }
  };
  const icntPulse = computeVolatilePulseKinematics({
    snap: icntSnap,
    book: { bid: px, ask: px * 1.0004, bq: 110000, aq: 55000, spreadBps: 4.0 },
    deriv: { available: true, oi: { delta5mPct: 1.2 } },
    frames: framesUp,
    now
  });
  assert.ok(icntPulse.flowAccel > 0, `ICNT buyers still accelerating: ${icntPulse.flowAccel}`);
  assert.equal(icntPulse.askAbsorb, false);
});

test('R2544.267 (2) End-to-end simulation: blocks ICNT & PIEVERSE KARSI_VAKUM_TUZAGI, captures ESP reversal & #5 volatile coin, and keeps JEV wire within active full-context ceiling lossless', async () => {
  const now = Date.parse('2026-12-07T08:20:10Z');

  async function runScenario({
    sym, rank, tier, chg24, highPrice = null, frames, analyses, book, tickSize = 0.0001,
    deriv = null, microState = 'NEUTRAL', microExtra = {}, buyPct30 = 50, committee = null, snap30 = null,
    jevResp, universeExtras = [], mode = 'top3'
  }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r267-sim-'));
    let seenCmdOpts = null;
    try {
      writeConfig(root, { geriCekilmeR: 0, 
        commanderScan: true, top3IgnitionEnabled: false, test: true, live: false,
        committeeEnabled: true, entryMode: 'SMART_LIMIT', marginQuote: 16, leverage: 12, maxSpreadBps: 13
      });
      let ordersSent = 0, lastSide = null, lastSym = null;
      const midPx = (book.bid + book.ask) / 2;
      const sp = createSpartacus({
        root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
        credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
        fetchUniverse: async () => [
          { symbol: sym, tier, rank, quoteVolume: 120e6, priceChangePercent: chg24, highPrice: highPrice ?? (midPx * 1.05), lowPrice: midPx * 0.45 },
          ...universeExtras
        ],
        fetchFrames: async () => frames,
        fetchBook: async () => book,
        symInfo: async () => ({ tickSize, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize } }),
        streamSnapshotOf: snap30 ? (() => snap30) : undefined,
        goxelCheck: async () => ({ L: { checked: true, ok: true, against: 0, screens: [] }, S: { checked: true, ok: true, against: 0, screens: [] } }),
        committeeVote: async () => committee,
        derivativesOf: async () => deriv || ({ available: true, asOf: now, oi: { delta5mPct: 0.4 }, funding: { ratePct: 0.01, time: now + 7200000 } }),
        microstructureOf: async () => ({ available: true, state: microState, l2DepthUsd: 80000, ...microExtra }),
        liquidationsOf: async () => ({ ws15m: { count: 1 }, semantics: 'OBSERVED_BINANCE_FORCE_ORDER_ONLY' }),
        commanderTradeFlow: async (_s, t) => ({
          available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 30,
          windows: {
            '30s': { buyQuote: buyPct30 * 400, sellQuote: (100 - buyPct30) * 400, buyPct: buyPct30, trades: 50 },
            '120s': { buyQuote: buyPct30 * 1200, sellQuote: (100 - buyPct30) * 1200, buyPct: buyPct30, trades: 160 }
          }
        }),
        commanderMarket: async s => {
          const pkt = marketPacket({ symbol: s, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: midPx, microstructure: { available: true, ...book } });
          pkt.levelMap = { above: [{ p: midPx * 1.08, k: '15m:LIQ_SHORTS' }], below: [{ p: midPx * 0.92, k: '15m:LIQ_LONGS' }] };
          return pkt;
        },
        jevCommander: async opts => { seenCmdOpts = opts; return { ok: true, called: true, decision: 'APPROVE', ...jevResp }; },
        transport: {
          async _fetchJson(_m, ep, { params = {} } = {}) {
            if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: sym, filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: String(tickSize) }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
            if (ep === '/fapi/v1/leverageBracket') return [{ symbol: sym, brackets: [{ notionalCap: 25000, initialLeverage: 12 }] }];
            if (ep === '/fapi/v3/positionRisk') return [];
            if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
            if (_m === 'POST' && ep === '/fapi/v1/order') { ordersSent++; lastSide = params.side; lastSym = params.symbol; return { symbol: params.symbol, orderId: 401, status: 'FILLED', executedQty: params.quantity, avgPrice: String(midPx), clientOrderId: params.newClientOrderId }; }
            return {};
          },
          async placeRunnerStop() { return { ok: true, algoId: 997 }; }
        }
      });
      if (mode === 'top3') await sp.top3ArenaTick();
      else await sp.scanTick();
      const st = sp.status();
      return { ordersSent, lastSide, lastSym, skipReason: st.universe[0]?.skipReason || null, blocked: st.telemetry.blocked, jevCalls: st.telemetry.jevCalls, seenCmdOpts };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  // A) ICNTUSDT SHORT (rank 2 Top-3 rocket: 5m/15m/1h/4h UP, OI rising, 5s/15s buyers accelerating, NO ask absorption) -> MUST block KARSI_VAKUM_TUZAGI
  const pxIcnt = 0.42;
  const fIcnt = {
    '1m': makeCandles(now, 60000, 30, pxIcnt * 0.97, pxIcnt * 0.001),
    '5m': makeCandles(now, 300000, 64, pxIcnt * 0.90, pxIcnt * 0.0015),
    '15m': makeCandles(now, 900000, 64, pxIcnt * 0.80, pxIcnt * 0.003),
    '1h': makeCandles(now, 3600000, 64, pxIcnt * 0.72, pxIcnt * 0.004),
    '4h': makeCandles(now, 14400000, 64, pxIcnt * 0.65, pxIcnt * 0.005)
  };
  const pIcntMax = Math.max(...fIcnt['15m'].slice(-10, -1).map(c => c.high));
  const l15Icnt = fIcnt['15m'][fIcnt['15m'].length - 1];
  l15Icnt.open = pIcntMax * 0.996;
  l15Icnt.close = pIcntMax * 0.998;
  l15Icnt.low = pIcntMax * 0.994;
  l15Icnt.high = pIcntMax * 1.014;
  fIcnt['1m'][fIcnt['1m'].length - 1].high = pxIcnt * 1.012;
  fIcnt['5m'][fIcnt['5m'].length - 1].high = pxIcnt * 1.014;
  const aIcnt = makeDirectionalAnalyses(fIcnt, {
    '5m': { trend: 'UP' },
    '15m': { trend: 'UP', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'UP' }
  });
  const resIcnt = await runScenario({
    sym: 'ICNTUSDT', rank: 2, tier: 'TOP6', chg24: 48.0, highPrice: pxIcnt * 1.003,
    frames: fIcnt, analyses: aIcnt,
    book: { bid: pxIcnt, ask: pxIcnt * 1.0004, bq: 120000, aq: 60000, receivedAt: now, exchangeAt: now - 20 },
    deriv: { available: true, asOf: now, oi: { delta5mPct: 1.6 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT',
    microExtra: { askWalls: [{ quote: 6000, persistence: 0.5 }] },
    buyPct30: 46,
    committee: { majority: 'SHORT', approve: 2, voters: 2, counts: { LONG: 0, SHORT: 2, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 60, bid: pxIcnt, ask: pxIcnt * 1.0004,
      orderFlow: {
        windows: {
          '5s': { buyQuote: 58000, sellQuote: 42000, buyRatio: 0.58, sellRatio: 0.42, priceMoveBps: 8, trades: 40 },
          '15s': { buyQuote: 112000, sellQuote: 88000, buyRatio: 0.56, sellRatio: 0.44, priceMoveBps: 6, trades: 70 },
          '30s': { buyQuote: 140000, sellQuote: 230000, buyRatio: 0.38, sellRatio: 0.62, priceMoveBps: -15, trades: 55 },
          '120s': { buyQuote: 490000, sellQuote: 480000, buyRatio: 0.505, sellRatio: 0.495, priceMoveBps: 14, trades: 280 }
        },
        tradeClock: { fast: { buyRatio: 0.58, priceMoveBps: 8 }, noiseBps20: 11, intensityRatio: 1.6 }
      },
      level1Ofi: { windows: { '5s': { imbalance: 0.35 }, '15s': { imbalance: 0.35 }, '30s': { imbalance: 0.35 } } },
      depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
      localL2: { multiLevelOfi: 0.35 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: 0.35 }
    },
    jevResp: { side: 'SHORT', p1R: 0.58, confidence: 0.55 }, mode: 'top3'
  });
  assert.equal(resIcnt.ordersSent, 0);
  assert.equal(resIcnt.skipReason, 'KARSI_VAKUM_TUZAGI');

  // B) PIEVERSEUSDT SHORT (same counter-vacuum pattern: 5m/15m/1h/4h UP, buyers accelerating, no ask absorption) -> MUST block KARSI_VAKUM_TUZAGI
  const resPie = await runScenario({
    sym: 'PIEVERSEUSDT', rank: 1, tier: 'TOP6', chg24: 62.0, highPrice: pxIcnt * 1.003,
    frames: fIcnt, analyses: aIcnt,
    book: { bid: pxIcnt, ask: pxIcnt * 1.0005, bq: 110000, aq: 55000, receivedAt: now, exchangeAt: now - 20 },
    deriv: { available: true, asOf: now, oi: { delta5mPct: 1.2 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    microState: 'NEUTRAL',
    microExtra: { askWalls: [{ quote: 6000, persistence: 0.5 }] },
    buyPct30: 46,
    committee: { majority: 'SHORT', approve: 2, voters: 3, counts: { LONG: 1, SHORT: 2, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 60, bid: pxIcnt, ask: pxIcnt * 1.0005,
      orderFlow: {
        windows: {
          '5s': { buyQuote: 57000, sellQuote: 43000, buyRatio: 0.57, sellRatio: 0.43, priceMoveBps: 7, trades: 35 },
          '15s': { buyQuote: 110000, sellQuote: 90000, buyRatio: 0.55, sellRatio: 0.45, priceMoveBps: 5, trades: 65 },
          '30s': { buyQuote: 145000, sellQuote: 225000, buyRatio: 0.39, sellRatio: 0.61, priceMoveBps: -14, trades: 50 },
          '120s': { buyQuote: 450000, sellQuote: 445000, buyRatio: 0.503, sellRatio: 0.497, priceMoveBps: 12, trades: 260 }
        },
        tradeClock: { fast: { buyRatio: 0.57, priceMoveBps: 7 }, noiseBps20: 12, intensityRatio: 1.4 }
      },
      level1Ofi: { windows: { '5s': { imbalance: 0.34 }, '15s': { imbalance: 0.25 }, '30s': { imbalance: 0.14 } } },
      depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
      localL2: { multiLevelOfi: 0.30 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: 0.30 }
    },
    jevResp: { side: 'SHORT', p1R: 0.59, confidence: 0.58 }, mode: 'top3'
  });
  assert.equal(resPie.ordersSent, 0);
  assert.equal(resPie.skipReason, 'KARSI_VAKUM_TUZAGI');

  // C) Genuine reversal SHORT (ESPUSDT with ASK_ABSORPTION + accelerating sellers + strong VPKE exhaustion against UP/UP/UP, no 15m BOS) -> MUST OPEN SHORT!
  const pxEsp = 0.088;
  const fEsp = {
    '1m': makeCandles(now, 60000, 30, pxEsp * 1.01, -pxEsp * 0.0003),
    '5m': makeCandles(now, 300000, 64, pxEsp * 0.94, pxEsp * 0.0009),
    '15m': makeCandles(now, 900000, 64, pxEsp * 0.90, pxEsp * 0.0015),
    '1h': makeCandles(now, 3600000, 64, pxEsp * 0.82, pxEsp * 0.0025),
    '4h': makeCandles(now, 14400000, 64, pxEsp * 0.78, pxEsp * 0.003)
  };
  const pEspMax = Math.max(...fEsp['15m'].slice(-10, -1).map(c => c.high));
  const l15Esp = fEsp['15m'][fEsp['15m'].length - 1];
  l15Esp.open = pEspMax * 0.996;
  l15Esp.close = pEspMax * 0.997;
  l15Esp.low = pEspMax * 0.994;
  l15Esp.high = pEspMax * 1.016;
  fEsp['1m'][fEsp['1m'].length - 1].high = pxEsp * 1.012;
  fEsp['5m'][fEsp['5m'].length - 1].high = pxEsp * 1.014;
  const aEsp = makeDirectionalAnalyses(fEsp, {
    '5m': { trend: 'UP' },
    '15m': { trend: 'UP', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'UP' }
  });
  const resEsp = await runScenario({
    sym: 'ESPUSDT', rank: 1, tier: 'TOP6', chg24: 75.0, highPrice: l15Esp.high * 1.005,
    frames: fEsp, analyses: aEsp,
    book: { bid: pxEsp, ask: pxEsp * 1.0003, bq: 40000, aq: 160000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.7 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT', buyPct30: 32,
    committee: { majority: 'SHORT', approve: 2, voters: 2, counts: { LONG: 0, SHORT: 2, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 60, bid: pxEsp, ask: pxEsp * 1.0003,
      orderFlow: {
        windows: {
          '5s': { buyQuote: 38000, sellQuote: 62000, buyRatio: 0.38, sellRatio: 0.62, priceMoveBps: -4, trades: 50 },
          '15s': { buyQuote: 90000, sellQuote: 124000, buyRatio: 0.42, sellRatio: 0.58, priceMoveBps: -3, trades: 120 },
          '30s': { buyQuote: 145000, sellQuote: 215000, buyRatio: 0.40, sellRatio: 0.60, priceMoveBps: -9, trades: 210 },
          '120s': { buyQuote: 540000, sellQuote: 360000, buyRatio: 0.60, sellRatio: 0.40, priceMoveBps: 18, trades: 400 }
        },
        tradeClock: { fast: { buyRatio: 0.38, priceMoveBps: -4 }, noiseBps20: 12, intensityRatio: 2.0 }
      },
      level1Ofi: { windows: { '5s': { imbalance: -0.60 }, '15s': { imbalance: -0.48 }, '30s': { imbalance: -0.28 } } },
      depthDynamics: { available: true, absorption: { available: true, type: 'ASK_ABSORPTION' } },
      localL2: { multiLevelOfi: -9000, bidNotional: 5000, askNotional: 15000, depthImbalance: -0.48 }
    },
    jevResp: { side: 'SHORT', p1R: 0.60, confidence: 0.62 }, mode: 'top3'
  });
  // R2544.308 E: 5m+15m+1h UP iken SHORT istisnasiz kesilir. Gercek ESP SHORT (07.12 05:19) +0,10R / +0,36 $ idi; ayni gruptaki
  // ICNT SHORT -1,25R, PIEVERSE SHORT -0,46R. JEV yine cagrilir ve tam kaniti gorur; karar yurutucuden once kesilir.
  assert.equal(resEsp.ordersSent, 0, 'counter-trend ESPUSDT SHORT must be cut by R2544.308 E; skip=' + resEsp.skipReason);
  assert.equal(resEsp.skipReason, 'TERS_TREND');
  assert.ok(resEsp.seenCmdOpts?.evidence?.volatilePulse, 'volatilePulse wire must reach JEV commander');

  // Verify real sovereignSpartacusCommander request builds <= 48000 bytes and lossless roundtrips volatilePulse
  const tmpJevRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r267-jev-'));
  let capturedWireBody = null;
  try {
    fs.mkdirSync(path.join(tmpJevRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpJevRoot, 'config', 'jev.json'), JSON.stringify({ enabled: true, model: 'typesafe/jev-1.13', dailyCapUsd: 2, maxPayloadChars: 48000 }));
    const jevClient = createJevClient({
      root: tmpJevRoot,
      apiKey: 'sk-or-v1-' + 't'.repeat(40),
      fetchImpl: async (_url, opt = {}) => {
        capturedWireBody = JSON.parse(opt.body);
        return { ok: true, status: 200, async text() { return JSON.stringify({ decision: 'APPROVE', side: 'SHORT', p1R: 0.60, confidence: 0.62 }); } };
      }
    });
    await jevClient.sovereignSpartacusCommander({
      sym: 'ESPUSDT',
      plans: resEsp.seenCmdOpts.plans,
      evidence: resEsp.seenCmdOpts.evidence,
      coreMarketPacket: resEsp.seenCmdOpts.coreMarketPacket
    }).catch(() => null);
    assert.ok(capturedWireBody, 'sovereignSpartacusCommander must send request payload');
    const wireBytes = Buffer.byteLength(JSON.stringify(capturedWireBody), 'utf8');
    assert.ok(wireBytes <= require('../jev-complete-context').MAX_BYTES, `JEV commander payload ${wireBytes} exceeded active SPARTACUS full-context ceiling`);
    const expanded = expandMarketPacket(capturedWireBody.state.record.evidence);
    assert.ok(expanded.volatilePulse, 'expanded evidence retains volatilePulse losslessly');
  } finally {
    fs.rmSync(tmpJevRoot, { recursive: true, force: true });
  }

  // D) Non-Top3 rank #5 VOLATIL coin caught immediately by top3ArenaTick intrabar pulse without waiting for 15m close/BOS
  const pxVol = 1.25;
  const fVol = {
    '1m': makeCandles(now, 60000, 30, pxVol * 0.96, pxVol * 0.0014),
    '5m': makeCandles(now, 300000, 64, pxVol * 0.88, pxVol * 0.0018),
    '15m': makeCandles(now, 900000, 64, pxVol * 0.80, pxVol * 0.003),
    '1h': makeCandles(now, 3600000, 64, pxVol * 0.72, pxVol * 0.004),
    '4h': makeCandles(now, 14400000, 64, pxVol * 0.68, pxVol * 0.0045)
  };
  const aVol = makeDirectionalAnalyses(fVol, {
    '5m': { trend: 'UP' },
    '15m': { trend: 'UP', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'UP' }
  });
  const resVol5 = await runScenario({
    sym: 'FASTVOLUSDT', rank: 5, tier: 'VOLATIL', chg24: 34.5, highPrice: pxVol * 1.03,
    frames: fVol, analyses: aVol,
    book: { bid: pxVol, ask: pxVol * 1.0002, bq: 160000, aq: 40000, receivedAt: now, exchangeAt: now - 15 },
    deriv: { available: true, asOf: now, oi: { delta5mPct: 1.9 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT', buyPct30: 76,
    committee: { majority: 'LONG', approve: 2, voters: 2, counts: { LONG: 2, SHORT: 0, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 50, bid: pxVol, ask: pxVol * 1.0002,
      orderFlow: {
        windows: {
          '5s': { buyQuote: 95000, sellQuote: 15000, buyRatio: 0.86, sellRatio: 0.14, priceMoveBps: 19, trades: 45 },
          '15s': { buyQuote: 220000, sellQuote: 50000, buyRatio: 0.81, sellRatio: 0.19, priceMoveBps: 28, trades: 105 },
          '30s': { buyQuote: 360000, sellQuote: 120000, buyRatio: 0.75, sellRatio: 0.25, priceMoveBps: 34, trades: 175 },
          '120s': { buyQuote: 720000, sellQuote: 450000, buyRatio: 0.615, sellRatio: 0.385, priceMoveBps: 42, trades: 420 }
        },
        tradeClock: { fast: { buyRatio: 0.85, priceMoveBps: 19 }, noiseBps20: 10, intensityRatio: 2.3 }
      },
      level1Ofi: { windows: { '5s': { imbalance: 0.65 }, '15s': { imbalance: 0.54 }, '30s': { imbalance: 0.42 } } },
      depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
      localL2: { multiLevelOfi: 9000, bidNotional: 12000, askNotional: 4000, depthImbalance: 0.62 }
    },
    jevResp: { side: 'LONG', p1R: 0.61, confidence: 0.64 }, mode: 'top3'
  });
  assert.equal(resVol5.ordersSent, 1, 'Rank #5 VOLATIL coin must be captured in fast top3ArenaTick loop; skip=' + resVol5.skipReason);
  assert.equal(resVol5.lastSide, 'BUY');
  assert.equal(resVol5.lastSym, 'FASTVOLUSDT');
});

test('R2544.267 (3) PROMUSDT velocityDecayStall: triggers +0.84R stall partial TP (HIZ_TUKENISI_KISMI_KAR), ratchets desiredTrail >=46% peak, and wakes jevManage at 20s', async () => {
  const now = Date.parse('2026-12-07T08:30:00Z');
  const entry = 1.000;
  const sl = 0.980; // 2% R
  const curPx = 1.0168; // +0.84R
  const peakPx = 1.0230; // +1.15R
  const promLot = {
    id: 'lot-prom-1', sym: 'PROMUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', qty: 100, origQty: 100, entryPrice: entry, curPx, curPct: 0.0168, bestPct: 0.0230, worstPct: 0,
    slPct: 0.02, stopPx: entry * 1.0022, initialStopPx: sl, targetPx: 1.06, stopAlgoId: 710,
    stopPhase: 'BASABAS', stopMoves: 2, lastMoveAt: now - 30000, partialDone: false,
    leverage: 12, marginQuote: 16, tickSize: 0.0001, lotStep: 1, hedge: false,
    openedAt: now - 300000, lastJevAttemptAt: now - 22000, status: 'OPEN'
  };
  const frames = {
    '1m': makeCandles(now, 60000, 30, 1.01, 0.0002),
    '5m': makeCandles(now, 300000, 30, 0.99, 0.0008),
    '15m': makeCandles(now, 900000, 30, 0.96, 0.0018)
  };
  const stallSnap = {
    available: true, ageMs: 50, bid: curPx, ask: curPx + 0.0003,
    orderFlow: {
      windows: {
        '5s': { buyQuote: 8000, sellQuote: 26000, buyRatio: 0.235, sellRatio: 0.765, priceMoveBps: -12, trades: 12 },
        '15s': { buyQuote: 18000, sellQuote: 48000, buyRatio: 0.272, sellRatio: 0.728, priceMoveBps: -16, trades: 24 },
        '30s': { buyQuote: 28000, sellQuote: 73000, buyRatio: 0.277, sellRatio: 0.723, priceMoveBps: -14, trades: 36 },
        '120s': { buyQuote: 140000, sellQuote: 135000, buyRatio: 0.509, sellRatio: 0.491, priceMoveBps: 4, trades: 150 }
      },
      tradeClock: { fast: { buyRatio: 0.24, priceMoveBps: -12 }, noiseBps20: 10, intensityRatio: 1.5 }
    },
    level1Ofi: { windows: { '5s': { imbalance: -0.49 }, '15s': { imbalance: -0.49 }, '30s': { imbalance: -0.49 } } },
    depthDynamics: { available: true, absorption: { available: true, type: 'ASK_ABSORPTION' } },
    localL2: { multiLevelOfi: -0.49 * 12000, bidNotional: 10000, askNotional: 10000, depthImbalance: -0.49 }
  };
  const pg = computeAdaptiveProfitGuard({
    lot: { slPct: 0.02, bestPct: 0.023, curPct: 0.0168, curPx, entryPrice: entry, leverage: 12, side: 'LONG', partialDone: false },
    runtime: { atr1mPct: 0.012 },
    snap: stallSnap,
    now
  });
  assert.equal(pg.velocityDecayStall, true, `expected velocityDecayStall=true, pg=${JSON.stringify(pg)}`);
  assert.ok(pg.adversePulse >= 0.40, `adversePulse=${pg.adversePulse} must be >= 0.40`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r267-mng-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: false, test: true, live: false, jevEnabled: true, marginQuote: 16, leverage: 12 });
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    let managePayloadSeen = null;
    const sp = createSpartacus({
      root, dataDir, clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchFrames: async () => frames,
      fetchBook: async symbol => ({ symbol, bid: curPx, ask: curPx + 0.0003, bq: 25000, aq: 95000, receivedAt: now, exchangeAt: now - 15 }),
      symInfo: async () => ({ tickSize: 0.0001, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize: 0.0001 } }),
      streamSnapshotOf: () => stallSnap,
      microstructureOf: async () => ({ available: true, state: 'TRAP_RISK_HIGH', buyPct: 27.7 }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.5 }, funding: { ratePct: 0.01 } }),
      jevManage: async ({ openPositions }) => {
        managePayloadSeen = openPositions;
        return { ok: true, called: true, actions: [] };
      },
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v3/positionRisk') return [{ symbol: 'PROMUSDT', positionAmt: '100', positionSide: 'BOTH', entryPrice: String(entry), markPrice: String(curPx), unRealizedProfit: '1.68' }];
          if (ep === '/fapi/v1/ticker/price') return { symbol: 'PROMUSDT', price: String(curPx) };
          if (_m === 'POST' && ep === '/fapi/v1/order') return { symbol: 'PROMUSDT', orderId: 702, status: 'FILLED', executedQty: params.quantity, avgPrice: String(curPx) };
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 703 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });
    sp._test.lots.set(promLot.id, promLot);
    const dPre = sp._test.desiredTrail(promLot);
    assert.ok(dPre, 'desiredTrail must return ratchet stop before partial TP');
    const peakGain = peakPx - entry;
    const retainedFrac = (dPre.wantPx - entry) / peakGain;
    assert.ok(retainedFrac >= 0.459, `retainedFrac=${retainedFrac} (wantPx=${dPre.wantPx}) must ratchet >= 46% of peak`);

    await sp.manageTick();
    assert.equal(promLot.partialDone, true, 'velocityDecayStall must execute partial TP (HIZ_TUKENISI_KISMI_KAR)');
    assert.ok(managePayloadSeen && managePayloadSeen.length === 1, 'jevManage must wake up at 22s elapsed (< 55s)');
    assert.ok(managePayloadSeen[0].volatilePulse, 'openPositions in jevManage must include compact volatilePulse');
    assert.ok(managePayloadSeen[0].profitGuard?.adversePulse >= 0.40, 'profitGuard.adversePulse must be >= 0.40');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
