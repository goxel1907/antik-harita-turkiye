'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const engine = require('../engine');
const { marketPacket } = require('../jev-market-packet');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, detectPredatorCounterTrap, computeInstitutionalFootprint } = require('../spartacus');

function makeCandles(now, tfMs, count, base, step, wickFn = null) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const out = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const open = base + i * step;
    const close = open + step * 0.7;
    const w = wickFn
      ? wickFn(i, open, close)
      : { hi: Math.abs(step) * 0.5 + base * 0.0018, lo: Math.abs(step) * 0.5 + base * 0.0018 };
    out.push({
      openTime: closeTime - tfMs + 1,
      open,
      high: Math.max(open, close) + w.hi,
      low: Math.min(open, close) - w.lo,
      close,
      volume: 160000 + i * 2500,
      closeTime
    });
  }
  return out;
}

function makeDirectionalAnalyses(frames, overrides = {}) {
  const analyses = Object.fromEntries(
    Object.entries(frames)
      .filter(([tf, b]) => tf !== 'observations' && Array.isArray(b))
      .map(([tf, b]) => [tf, engine.structure(b, tf)])
  );
  for (const [tf, patch] of Object.entries(overrides)) {
    if (analyses[tf]) Object.assign(analyses[tf], patch);
  }
  return analyses;
}

function makePulseSnap({ bid, ask, dir = 'LONG', noiseBps20 = 6 } = {}) {
  const L = dir === 'LONG';
  const b5 = L ? 0.84 : 0.16;
  const b15 = L ? 0.80 : 0.20;
  const b30 = L ? 0.76 : 0.24;
  const b120 = L ? 0.52 : 0.48;
  const imb = L ? 0.55 : -0.55;
  const mv = L ? 14 : -14;
  return {
    available: true,
    ageMs: 50,
    bid,
    ask,
    orderFlow: {
      windows: {
        '5s': { buyQuote: b5 * 50000, sellQuote: (1 - b5) * 50000, buyRatio: b5, sellRatio: 1 - b5, priceMoveBps: mv * 0.6, trades: 25 },
        '15s': { buyQuote: b15 * 100000, sellQuote: (1 - b15) * 100000, buyRatio: b15, sellRatio: 1 - b15, priceMoveBps: mv, trades: 60 },
        '30s': { buyQuote: b30 * 150000, sellQuote: (1 - b30) * 150000, buyRatio: b30, sellRatio: 1 - b30, priceMoveBps: mv * 1.4, trades: 110 },
        '120s': { buyQuote: b120 * 300000, sellQuote: (1 - b120) * 300000, buyRatio: b120, sellRatio: 1 - b120, priceMoveBps: mv * 0.4, trades: 260 }
      },
      tradeClock: { fast: { buyRatio: b5, priceMoveBps: mv * 0.5 }, noiseBps20, intensityRatio: 1.8 }
    },
    level1Ofi: { windows: { '5s': { imbalance: imb }, '15s': { imbalance: imb * 0.85 }, '30s': { imbalance: imb * 0.7 } } },
    depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
    localL2: { multiLevelOfi: imb * 15000, bidNotional: L ? 12000 : 5000, askNotional: L ? 5000 : 12000, depthImbalance: imb }
  };
}

async function runLiveScenario({
  now: nowOverride = null,
  sym,
  rank = 2,
  tier = 'TOP6',
  chg24 = 25,
  highPrice = null,
  frames,
  analyses,
  book,
  tickSize = 0.0001,
  deriv = null,
  microState = 'NEUTRAL',
  microExtra = null,
  buyPct30 = 60,
  trades30 = 90,
  buyQuote30 = null,
  sellQuote30 = null,
  buyPct120 = 55,
  trades120 = 300,
  conflictingWindows = false,
  committee = null,
  snap30 = null,
  wsLiq15m = null,
  levelMap = null,
  goxel = null,
  btcFrames = null,
  jevResp,
  top3 = true
}) {
  const now = nowOverride ?? (frames['15m'].at(-1).closeTime + 250000);
  const freshBook = { ...book, receivedAt: now, exchangeAt: now - 30 };
  const midPx = (freshBook.bid + freshBook.ask) / 2;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sp-r269-${sym.toLowerCase()}-`));
  try {
    writeConfig(root, { geriCekilmeR: 0, 
      commanderScan: true,
      top3IgnitionEnabled: false,
      live: true,
      test: false,
      committeeEnabled: Boolean(committee),
      entryMode: 'SMART_LIMIT',
      marginQuote: 50,
      leverage: 12,
      maxSpreadBps: 13
    });
    let ordersSent = 0;
    let lastSide = null;
    const sp = createSpartacus({
      root,
      dataDir: path.join(root, 'data'),
      clock: () => now,
      autoTimers: false,
      testMode: () => false,
      armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{
        symbol: sym,
        tier,
        rank,
        quoteVolume: 65e6,
        priceChangePercent: chg24,
        highPrice: highPrice ?? midPx * 1.04,
        lowPrice: midPx * 0.65
      }],
      fetchFrames: async () => frames,
      fetchBook: async () => freshBook,
      symInfo: async () => ({ tickSize, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize } }),
      streamSnapshotOf: snap30 ? (() => snap30) : undefined,
      goxelCheck: async () => goxel || ({ L: { checked: true, ok: true, against: 0, screens: [] }, S: { checked: true, ok: true, against: 0, screens: [] } }),
      committeeVote: async () => committee,
      derivativesOf: async () => deriv || ({ available: true, asOf: now, oi: { delta5mPct: 0.25 }, funding: { ratePct: -0.01, time: now + 7200000 } }),
      microstructureOf: async () => ({ available: true, state: microState, l2DepthUsd: 80000, ...(microExtra || {}) }),
      liquidationsOf: async () => ({ ws15m: wsLiq15m || { count: 0, longQuote: 0, shortQuote: 0 }, semantics: 'OBSERVED_BINANCE_FORCE_ORDER_ONLY' }),
      commanderTradeFlow: async (_s, t) => ({
        available: true,
        source: 'BINANCE_WS_AGGTRADES',
        asOf: t,
        lastTradeAt: t - 50,
        conflictingWindows,
        windows: {
          '30s': {
            buyQuote: buyQuote30 ?? buyPct30 * 250,
            sellQuote: sellQuote30 ?? (100 - buyPct30) * 250,
            buyPct: buyPct30,
            trades: trades30
          },
          '120s': {
            buyQuote: buyPct120 * 1200,
            sellQuote: (100 - buyPct120) * 1200,
            buyPct: buyPct120,
            trades: trades120
          }
        }
      }),
      commanderMarket: async s => {
        const pkt = marketPacket({
          symbol: s,
          frames: analyses,
          timingFrames: { '1m': analyses['1m'] },
          livePrice: midPx,
          microstructure: { available: true, ...freshBook }
        });
        pkt.levelMap = levelMap || {
          above: [{ p: midPx * 1.06, k: '15m:LIQ_SHORTS' }],
          below: [{ p: midPx * 0.94, k: '15m:LIQ_LONGS' }]
        };
        if (btcFrames) pkt.global = { ...(pkt.global || {}), btc: { frames: btcFrames } };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', ...jevResp }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/exchangeInfo') {
            return {
              symbols: [{
                symbol: sym,
                status: 'TRADING',
                filters: [
                  { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
                  { filterType: 'PRICE_FILTER', tickSize: String(tickSize) },
                  { filterType: 'MIN_NOTIONAL', notional: '5' }
                ]
              }]
            };
          }
          if (ep === '/fapi/v1/leverageBracket') return [{ symbol: sym, brackets: [{ notionalCap: 25000, initialLeverage: 17 }] }];
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
          if (_m === 'POST' && ep === '/fapi/v1/order') {
            ordersSent++;
            lastSide = params.side;
            return { symbol: sym, orderId: 2691, status: 'FILLED', executedQty: params.quantity, avgPrice: String(midPx), clientOrderId: params.newClientOrderId };
          }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 9269 }; }
      }
    });
    if (top3) await sp.top3ArenaTick();
    else await sp.scanTick();
    const st = sp.status();
    return {
      ordersSent,
      lastSide,
      skipReason: st.universe[0]?.skipReason || null,
      blocked: st.telemetry.blocked,
      jevCalls: st.telemetry.jevCalls
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('R2544.269 (1) RIVERUSDT Replay: blocks 13:18 dump-into-fill LONG #2 (33.78% 30s buyers) while keeping 13:03 winner LONG #1 open', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.294-SPARTACUS');
  const now = Date.parse('2026-12-07T10:18:24Z');
  const pxRiver2 = 0.5688;
  const fRiver = {
    '1m': makeCandles(now, 60000, 30, pxRiver2 * 0.96, pxRiver2 * 0.0012),
    '5m': makeCandles(now, 300000, 64, pxRiver2 * 0.90, pxRiver2 * 0.0015),
    '15m': makeCandles(now, 900000, 64, pxRiver2 * 0.85, pxRiver2 * 0.0023),
    '1h': makeCandles(now, 3600000, 64, pxRiver2 * 0.78, pxRiver2 * 0.0020),
    '4h': makeCandles(now, 14400000, 64, pxRiver2 * 0.95, -pxRiver2 * 0.0010)
  };
  const aRiver = makeDirectionalAnalyses(fRiver, {
    '5m': { trend: 'UP' },
    '15m': { trend: 'UP', breakOfStructure: 'UP' },
    '1h': { trend: 'MIXED' },
    '4h': { trend: 'DOWN' }
  });

  // 13:18 RIVERUSDT LONG #2 (-$11.78 / -1.16R): stale pulse, 30s taker flipped to 33.78% buyers (329 trades, -$11,978) -> BLOCKED!
  const resLoss = await runLiveScenario({
    now,
    sym: 'RIVERUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 13.17,
    highPrice: 0.579,
    frames: fRiver,
    analyses: aRiver,
    book: { bid: 0.5687, ask: 0.5689, bq: 62.6, aq: 905, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.76 }, funding: { ratePct: -0.0097, time: now + 7200000 } },
    microState: 'NEUTRAL',
    buyPct30: 33.78,
    trades30: 329,
    buyQuote30: 12467.5,
    sellQuote30: 24445.64,
    buyPct120: 54.09,
    trades120: 1911,
    conflictingWindows: true,
    committee: { voters: 1, tableSize: 7, counts: { LONG: 1, SHORT: 0, WAIT: 0 }, majority: 'LONG' },
    snap30: makePulseSnap({ bid: 0.5687, ask: 0.5689, dir: 'LONG', noiseBps20: 8 }),
    jevResp: { side: 'LONG', p1R: 0.54, confidence: 0.32 },
    top3: true
  });
  assert.equal(resLoss.ordersSent, 0, 'RIVERUSDT LONG #2 with 33.78% live 30s buyers must be blocked');
  assert.equal(resLoss.skipReason, 'ANLIK_AKIS_TERS_BOSALTMA');
  assert.equal(resLoss.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);

  // 13:03 RIVERUSDT LONG #1 (+$8.31 / +0.74R): strong 82.12% 30s buyers, conf=0.56 -> OPENS!
  const pxRiver1 = 0.55165;
  const fRiver1 = {
    '1m': makeCandles(now, 60000, 30, pxRiver1 * 0.97, pxRiver1 * 0.0010),
    '5m': makeCandles(now, 300000, 64, pxRiver1 * 0.91, pxRiver1 * 0.0013),
    '15m': makeCandles(now, 900000, 64, pxRiver1 * 0.86, pxRiver1 * 0.0021),
    '1h': makeCandles(now, 3600000, 64, pxRiver1 * 0.78, pxRiver1 * 0.0020),
    '4h': makeCandles(now, 14400000, 64, pxRiver1 * 0.95, -pxRiver1 * 0.0008)
  };
  const aRiver1 = makeDirectionalAnalyses(fRiver1, {
    '5m': { trend: 'UP' },
    '15m': { trend: 'UP', breakOfStructure: null },
    '1h': { trend: 'MIXED' },
    '4h': { trend: 'DOWN' }
  });
  const resWin = await runLiveScenario({
    now,
    sym: 'RIVERUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 18.0,
    highPrice: 0.562,
    frames: fRiver1,
    analyses: aRiver1,
    book: { bid: 0.5516, ask: 0.5517, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.50 }, funding: { ratePct: -0.0075, time: now + 7200000 } },
    microState: 'NEUTRAL',
    buyPct30: 82.12,
    trades30: 119,
    buyQuote30: 13734.07,
    sellQuote30: 2989.53,
    buyPct120: 68.38,
    trades120: 537,
    committee: { voters: 4, tableSize: 7, counts: { LONG: 3, SHORT: 0, WAIT: 1 }, majority: 'LONG' },
    snap30: makePulseSnap({ bid: 0.5516, ask: 0.5517, dir: 'LONG', noiseBps20: 7 }),
    jevResp: { side: 'LONG', p1R: 0.54, confidence: 0.56 },
    top3: true
  });
  assert.equal(resWin.ordersSent, 1, '13:03 RIVERUSDT LONG #1 must remain open; skip=' + resWin.skipReason);
  assert.equal(resWin.lastSide, 'BUY');
});

test('R2544.269 (2) AZTECUSDT Replay: blocks 8.94bps coarse tick even on FORCED_LIQ_EXHAUSTION (0 JEV calls) & blocks -4.71% waterfall 0.30 conf discount', async () => {
  const curBucket15 = Math.floor(Date.parse('2026-12-07T09:58:41Z') / 900000) * 900000;
  const now = curBucket15 + 250000;
  const pxAz = 0.011185;
  const fAz = {
    '1m': makeCandles(now, 60000, 30, pxAz * 1.02, -pxAz * 0.0005),
    '5m': makeCandles(now, 300000, 64, pxAz * 0.99, pxAz * 0.0001),
    '15m': makeCandles(now, 900000, 64, pxAz * 0.90, pxAz * 0.0016),
    '1h': makeCandles(now, 3600000, 64, pxAz * 0.75, pxAz * 0.0038),
    '4h': makeCandles(now, 14400000, 64, pxAz * 0.65, pxAz * 0.0040)
  };
  fAz.observations = {
    '15m': {
      observedAt: now,
      forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BEAR', changePct: -4.705, last: 0.01114 }
    }
  };
  const aAz = makeDirectionalAnalyses(fAz, {
    '5m': { trend: 'MIXED' },
    '15m': { trend: 'UP', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'MIXED' }
  });
  const commonAz = {
    now,
    sym: 'AZTECUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 57.49,
    highPrice: 0.01195,
    frames: fAz,
    analyses: aAz,
    book: { bid: 0.01118, ask: 0.01119, bq: 197050, aq: 352423, receivedAt: now, exchangeAt: now - 30 },
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.2336 }, funding: { ratePct: -0.0805, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT',
    buyPct30: 73.57,
    trades30: 170,
    buyQuote30: 52156.89,
    sellQuote30: 18733.59,
    buyPct120: 40.49,
    trades120: 890,
    conflictingWindows: true,
    committee: { voters: 4, tableSize: 7, counts: { LONG: 1, SHORT: 0, WAIT: 3 }, majority: 'WAIT' },
    wsLiq15m: { count: 19, longQuote: 18533.75, shortQuote: 2155.24 },
    snap30: makePulseSnap({ bid: 0.01118, ask: 0.01119, dir: 'LONG', noiseBps20: 9 }),
    jevResp: { side: 'LONG', p1R: 0.54, confidence: 0.30 },
    top3: true
  };

  // Case A: Real coarse tick (0.00001 = 8.94 bps) + FORCED_LIQ_EXHAUSTION -> blocked pre-JEV!
  const resCoarse = await runLiveScenario({ ...commonAz, tickSize: 0.00001 });
  assert.equal(resCoarse.ordersSent, 0);
  assert.equal(resCoarse.jevCalls, 0, 'Coarse 8.94 bps tick must block before calling JEV even with FORCED_LIQ_EXHAUSTION');
  assert.equal(resCoarse.skipReason, 'GENIS_MAKAS_TICK_ENGELI');

  // Case B: Fine tick (0.000001) + -4.705% forming15m waterfall + 120s 40.49% + Kurul WAIT (1/4) + conf=0.30 -> blocked!
  const resWaterfall = await runLiveScenario({ ...commonAz, tickSize: 0.000001 });
  assert.equal(resWaterfall.ordersSent, 0, 'Waterfall + Kurul WAIT (1/4) + conf=0.30 must NOT open even on fine tick');
  assert.ok(['NEGATIF_EV', 'LIKIDITE_YEMI_TUZAGI', 'VAKUM_SONDU_GEC_GIRIS'].includes(resWaterfall.skipReason), 'unexpected skipReason=' + resWaterfall.skipReason);
});

test('R2544.269 (3) Blocks ESPORTS SHORT against 80.13% 30s buyers, preserves ESP/SKYAI/MET winners, and keeps altin-baslangic-R2544.267 intact', async () => {
  const curBucket15 = Math.floor(Date.parse('2026-12-07T09:17:41Z') / 900000) * 900000;
  const now = curBucket15 + 250000;

  // Loser #11 ESPORTSUSDT SHORT (-$6.78): MM_STOP_HUNT_REVERSAL_SHORT (bearSweep) + Kurul 3/3 SHORT, but live 30s taker surged to 80.13% BUYERS!
  const pxEs = 0.007475;
  const fEs = {
    '1m': makeCandles(now, 60000, 30, pxEs * 1.01, -pxEs * 0.0003),
    '5m': makeCandles(now, 300000, 64, pxEs * 0.99, pxEs * 0.0001, () => ({ hi: pxEs * 0.002, lo: pxEs * 0.0002 })),
    '15m': makeCandles(now, 900000, 64, pxEs * 1.06, -pxEs * 0.0008, () => ({ hi: pxEs * 0.002, lo: pxEs * 0.0002 })),
    '1h': makeCandles(now, 3600000, 64, pxEs * 1.02, 0),
    '4h': makeCandles(now, 14400000, 64, pxEs * 1.15, -pxEs * 0.0015)
  };
  const p6HighEs = Math.max(...fEs['5m'].slice(-7, -1).map(c => c.high));
  const last5Es = fEs['5m'][fEs['5m'].length - 1];
  last5Es.open = p6HighEs - 0.00001;
  last5Es.low = p6HighEs - 0.00003;
  last5Es.high = p6HighEs + 0.00009;
  last5Es.close = p6HighEs - 0.00002;
  const aEs = makeDirectionalAnalyses(fEs, { '5m': { trend: 'UP' }, '15m': { trend: 'DOWN' }, '1h': { trend: 'MIXED' }, '4h': { trend: 'DOWN' } });
  const resEsLoss = await runLiveScenario({
    now,
    sym: 'ESPORTSUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 10.07,
    highPrice: pxEs * 1.40,
    frames: fEs,
    analyses: aEs,
    book: { bid: 0.007474, ask: 0.007478, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.000001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.055 }, funding: { ratePct: 0.05, time: now + 7200000 } },
    microState: 'MIXED_OR_NEUTRAL',
    buyPct30: 80.13,
    trades30: 77,
    buyPct120: 65.1,
    trades120: 183,
    committee: { voters: 3, tableSize: 7, counts: { LONG: 0, SHORT: 3, WAIT: 0 }, majority: 'SHORT' },
    snap30: makePulseSnap({ bid: 0.007474, ask: 0.007478, dir: 'SHORT', noiseBps20: 5 }),
    jevResp: { side: 'SHORT', p1R: 0.56, confidence: 0.56 },
    top3: true
  });
  assert.equal(resEsLoss.ordersSent, 0);
  assert.equal(resEsLoss.skipReason, 'ANLIK_AKIS_TERS_BOSALTMA');

  // Winner #9 ESPUSDT LONG (+$48.64): conf=0.40, Kurul LONG (3/3), buyPct30=74.03% -> OPENS!
  const pxEsp = 0.088;
  const cleanBullWick = (_i, o, c) => ({ hi: Math.abs(c - o) * 0.15, lo: Math.abs(c - o) * 0.30 });
  const fEsp = {
    '1m': makeCandles(now, 60000, 30, pxEsp * 0.96, pxEsp * 0.0012, cleanBullWick),
    '5m': makeCandles(now, 300000, 64, pxEsp * 0.91, pxEsp * 0.0013, cleanBullWick),
    '15m': makeCandles(now, 900000, 64, pxEsp * 0.86, pxEsp * 0.0020, cleanBullWick),
    '1h': makeCandles(now, 3600000, 64, pxEsp * 0.78, pxEsp * 0.0025, cleanBullWick),
    '4h': makeCandles(now, 14400000, 64, pxEsp * 0.72, pxEsp * 0.0030, cleanBullWick)
  };
  const aEsp = makeDirectionalAnalyses(fEsp, { '5m': { trend: 'MIXED' }, '15m': { trend: 'MIXED', breakOfStructure: null, patterns: [] }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  const resEspWin = await runLiveScenario({
    now,
    sym: 'ESPUSDT',
    rank: 1,
    tier: 'TOP6',
    chg24: 26.42,
    frames: fEsp,
    analyses: aEsp,
    book: { bid: pxEsp, ask: pxEsp * 1.0005, bq: 80000, aq: 40000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.20 }, funding: { ratePct: -0.01, time: now + 7200000 } },
    microState: 'NEUTRAL',
    microExtra: { absorption: { available: true, side: 'BID', type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
    buyPct30: 74.03,
    trades30: 62,
    buyPct120: 39.6,
    trades120: 229,
    conflictingWindows: true,
    committee: { voters: 3, tableSize: 7, counts: { LONG: 3, SHORT: 0, WAIT: 0 }, majority: 'LONG' },
    snap30: makePulseSnap({ bid: pxEsp, ask: pxEsp * 1.0005, dir: 'LONG', noiseBps20: 8 }),
    jevResp: { side: 'LONG', p1R: 0.59, confidence: 0.40 },
    top3: true
  });
  assert.equal(resEspWin.ordersSent, 1, 'ESPUSDT LONG (+$48.64, conf=0.40, Kurul 3/3) must still open; skip=' + resEspWin.skipReason);

  // Winner #10 SKYAIUSDT LONG (+$6.25): conf=0.40, Kurul SPLIT (2/4), buyPct30=81% -> OPENS!
  const fSky = { ...fEsp, observations: { '15m': { observedAt: now, forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BEAR', changePct: -2.41, last: pxEsp } } } };
  const aSky = makeDirectionalAnalyses(fEsp, { '5m': { trend: 'UP' }, '15m': { trend: 'UP', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const resSkyWin = await runLiveScenario({
    now,
    sym: 'SKYAIUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 49.77,
    frames: fSky,
    analyses: aSky,
    book: { bid: pxEsp, ask: pxEsp * 1.0005, bq: 80000, aq: 40000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.61 }, funding: { ratePct: -0.02, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT',
    buyPct30: 81.0,
    trades30: 125,
    buyPct120: 48.91,
    trades120: 863,
    conflictingWindows: true,
    committee: { voters: 4, tableSize: 7, counts: { LONG: 2, SHORT: 0, WAIT: 2 }, majority: 'SPLIT' },
    snap30: makePulseSnap({ bid: pxEsp, ask: pxEsp * 1.0005, dir: 'LONG', noiseBps20: 8 }),
    jevResp: { side: 'LONG', p1R: 0.62, confidence: 0.40 },
    top3: true
  });
  assert.equal(resSkyWin.ordersSent, 1, 'SKYAIUSDT LONG (+$6.25, conf=0.40, Kurul 2/4) must still open; skip=' + resSkyWin.skipReason);

  // Winner #18 METUSDT LONG (+$1.23): conf=0.48 >= 0.42, Kurul WAIT (0/2), buyPct30=88.18% -> OPENS!
  const pxMet = 0.16395;
  const fMet = {
    '1m': makeCandles(now, 60000, 30, pxMet * 0.96, pxMet * 0.0012),
    '5m': makeCandles(now, 300000, 64, pxMet * 0.91, pxMet * 0.0013),
    '15m': makeCandles(now, 900000, 64, pxMet * 0.86, pxMet * 0.0020),
    '1h': makeCandles(now, 3600000, 64, pxMet * 0.78, pxMet * 0.0025),
    '4h': makeCandles(now, 14400000, 64, pxMet * 0.92, pxMet * 0.0005)
  };
  const aMet = makeDirectionalAnalyses(fMet, { '5m': { trend: 'UP' }, '15m': { trend: 'UP', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const resMetWin = await runLiveScenario({
    now,
    sym: 'METUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 18.76,
    frames: fMet,
    analyses: aMet,
    book: { bid: 0.1639, ask: 0.1640, bq: 80000, aq: 40000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.1145 }, funding: { ratePct: -0.0315, time: now + 7200000 } },
    microState: 'TRAP_RISK_ELEVATED',
    microExtra: { trapReason: 'PRE_ENTRY_ADVERSE_ELEVATED' },
    buyPct30: 88.18,
    trades30: 22,
    buyPct120: 78.9,
    trades120: 58,
    committee: { voters: 2, tableSize: 7, counts: { LONG: 0, SHORT: 0, WAIT: 2 }, majority: 'WAIT' },
    snap30: makePulseSnap({ bid: 0.1639, ask: 0.1640, dir: 'LONG', noiseBps20: 2.5 }),
    jevResp: { side: 'LONG', p1R: 0.56, confidence: 0.48 },
    top3: true
  });
  assert.equal(resMetWin.ordersSent, 1, 'METUSDT LONG (+$1.23, conf=0.48, Kurul WAIT 0/2) must still open; skip=' + resMetWin.skipReason);

  // Golden baseline tag integrity check
  const goldenSha = execFileSync('git', ['-C', 'C:\\JEV-Brain\\source', 'rev-parse', 'altin-baslangic-R2544.267'], { encoding: 'utf8' }).trim();
  assert.equal(goldenSha, '722429644016712550a519699fabbcab27e3cc23', 'altin-baslangic-R2544.267 tag must stay intact');
});

test('R2544.269 (4): METUSDT SHORT (4-islem noise + 12.2 bps makas) ve MUBARAKUSDT LONG (ZIRVE_YORULMA_TUZAGI)', async () => {
  const now = 1765115340000;
  const closedAt15 = Math.floor(now / 900000) * 900000 - 1;

  // #22 METUSDT SHORT: 4-trade noise must NOT trigger FAKE_BREAKOUT_CVD_TRAP or FORCED_LIQ_EXHAUSTION
  const noiseTrap = detectPredatorCounterTrap({
    now,
    longFlow: { trapReason: 'NONE' },
    shortFlow: { trapReason: 'SUPPORT_WALL_PULLED' },
    takerFlow: {
      available: true,
      windows: {
        '30s': { buyPct: 31, trades: 4 },
        '120s': { buyPct: 58, trades: 42 }
      }
    },
    latestLiq: { ws15m: { longQuote: 0, shortQuote: 9000 } }
  });
  assert.equal(noiseTrap.triggered, false, '4-trade 30s noise must not trigger predator trap');

  const pxMetShort = 0.16396;
  const fMetShort = {
    '1m': makeCandles(now, 60000, 30, pxMetShort * 1.02, -pxMetShort * 0.0004),
    '5m': makeCandles(now, 300000, 64, pxMetShort * 1.05, -pxMetShort * 0.0005),
    '15m': makeCandles(now, 900000, 64, pxMetShort * 1.08, -pxMetShort * 0.0008),
    '1h': makeCandles(now, 3600000, 64, pxMetShort * 1.03, -pxMetShort * 0.0003),
    '4h': makeCandles(now, 14400000, 64, pxMetShort * 0.95, pxMetShort * 0.0005)
  };
  const aMetShort = makeDirectionalAnalyses(fMetShort, { '5m': { trend: 'DOWN' }, '15m': { trend: 'DOWN', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  const resMetShort = await runLiveScenario({
    now,
    sym: 'METUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 17.5,
    frames: fMetShort,
    analyses: aMetShort,
    book: { bid: 0.1639, ask: 0.1641, bq: 30000, aq: 30000, receivedAt: now, exchangeAt: now - 30 }, // 12.19 bps >= 9.0 bps
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.08 }, funding: { ratePct: -0.02, time: now + 7200000 } },
    microState: 'NEUTRAL',
    microExtra: { trapReason: 'SUPPORT_WALL_PULLED' },
    buyPct30: 31,
    trades30: 4,
    buyPct120: 58,
    trades120: 42,
    committee: { voters: 2, tableSize: 7, counts: { LONG: 0, SHORT: 2, WAIT: 0 }, majority: 'SHORT' },
    snap30: makePulseSnap({ bid: 0.1639, ask: 0.1641, dir: 'SHORT', noiseBps20: 5 }),
    jevResp: { side: 'SHORT', p1R: 0.63, confidence: 0.64 },
    top3: false
  });
  assert.equal(resMetShort.ordersSent, 0);
  assert.equal(resMetShort.jevCalls, 0);
  assert.equal(resMetShort.skipReason, 'GENIS_MAKAS_TICK_ENGELI');

  // #21 MUBARAKUSDT LONG: range15PosPct=89 + opposing 120s flow must NOT emit MM_STOP_HUNT_REVERSAL_LONG
  const mubFp = computeInstitutionalFootprint({
    now,
    chartNow: { trends: { '5m': 'UP', '15m': 'UP', '1h': 'UP', '4h': 'MIXED' } },
    humanChart: { paCore: { range15PosPct: 89, sweeps15m: { long: 1, short: 0 }, sweeps5m: { long: 0, short: 0 } } },
    deriv: { oi: { delta5mPct: -0.26 }, funding: { ratePct: -0.005 } },
    takerFlow: {
      available: true,
      windows: {
        '30s': { buyPct: 51.74, trades: 38, buyQuote: 3200, sellQuote: 3000 },
        '120s': { buyPct: 48.13, trades: 112, buyQuote: 9000, sellQuote: 9700 }
      }
    },
    book: { bid: 0.02850, ask: 0.02852, bq: 80000, aq: 16000 }, // queueImb ~= +0.67
    latestLiq: { ws15m: { longQuote: 0, shortQuote: 0 } }
  });
  assert.equal(mubFp.reversalConfirmed, false, 'Top-of-range queueImb alone must not fabricate MM_STOP_HUNT_REVERSAL_LONG');

  const pxMub = 0.02854;
  const fMub = {
    '1m': makeCandles(now, 60000, 30, pxMub * 0.97, pxMub * 0.0009),
    '5m': makeCandles(now, 300000, 64, pxMub * 0.94, pxMub * 0.0009),
    '15m': makeCandles(now, 900000, 64, pxMub * 0.88, pxMub * 0.0019),
    '1h': makeCandles(now, 3600000, 64, pxMub * 0.84, pxMub * 0.0020),
    '4h': makeCandles(now, 14400000, 64, pxMub * 0.95, pxMub * 0.0004)
  };
  const bearLast15 = { ...fMub['15m'][fMub['15m'].length - 1] };
  bearLast15.open = pxMub * 1.005;
  bearLast15.close = pxMub * 0.999;
  bearLast15.high = bearLast15.open * 1.002;
  bearLast15.low = bearLast15.close * 0.998;
  fMub['15m'][fMub['15m'].length - 1] = bearLast15;
  const aMub = makeDirectionalAnalyses(fMub, { '5m': { trend: 'UP' }, '15m': { trend: 'UP', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const fBtc15 = makeCandles(now, 900000, 64, 90000, 100);
  fBtc15[fBtc15.length - 1] = {
    openTime: closedAt15 - 900000 + 1,
    open: 95000,
    high: 96000,
    low: 94900,
    close: 95900, // +0.947% BTC gain -> asset excessReturnPp <= -0.35
    volume: 500000,
    closeTime: closedAt15
  };
  const aBtc = {
    '15m': {
      available: true,
      asOf: closedAt15,
      closedCandle: {
        openTime: fBtc15[fBtc15.length - 1].openTime,
        closeTime: closedAt15,
        open: fBtc15[fBtc15.length - 1].open,
        close: fBtc15[fBtc15.length - 1].close
      }
    }
  };
  const resMub = await runLiveScenario({
    now,
    sym: 'MUBARAKUSDT',
    rank: 2,
    tier: 'TOP6',
    chg24: 22.0,
    highPrice: pxMub * 1.015,
    frames: fMub,
    analyses: aMub,
    book: { bid: 0.02850, ask: 0.02852, bq: 80000, aq: 16000, receivedAt: now, exchangeAt: now - 30 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.26 }, funding: { ratePct: -0.005, time: now + 7200000 } },
    microState: 'MIXED_OR_NEUTRAL',
    buyPct30: 51.74,
    trades30: 38,
    buyPct120: 48.13,
    trades120: 112,
    committee: { voters: 2, tableSize: 7, counts: { LONG: 2, SHORT: 0, WAIT: 0 }, majority: 'LONG' },
    snap30: makePulseSnap({ bid: 0.02850, ask: 0.02852, dir: 'LONG', noiseBps20: 5 }),
    btcFrames: aBtc,
    jevResp: { side: 'LONG', p1R: 0.53, confidence: 0.80 },
    top3: false
  });
  assert.equal(resMub.ordersSent, 0);
  assert.equal(resMub.skipReason, 'ZIRVE_YORULMA_TUZAGI');
});
