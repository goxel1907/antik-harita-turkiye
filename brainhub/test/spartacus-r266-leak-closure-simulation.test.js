'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus,
  writeConfig,
  evaluateSettlementAndRolloverRegime,
  SPARTACUS_VERSION
} = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');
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

test('R2544.266 (1) Shield 2: blocks post-settlement funding unwind (ERA LONG 00:03:58Z -1.036%) & extreme pre-settlement receiving crowding (WOO LONG -0.457%) while keeping healthy funding passable', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.346-SPARTACUS');

  // ERAUSDT LONG at 00:03:58 UTC (3m 58s after 00:00Z settlement, receiving -1.036%)
  const eraPostSettle = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-07T00:03:58Z'),
    side: 'LONG',
    deriv: { funding: { ratePct: -1.036, time: Date.parse('2026-12-07T04:00:00Z') } },
    slPct: 0.0171
  });
  assert.equal(eraPostSettle.receivesFunding, true);
  assert.equal(eraPostSettle.blockEntry, true);
  assert.equal(eraPostSettle.reason, 'FONLAMA_SONRASI_BOSALTMA_TUZAGI');

  // 4h funding boundary (04:05:00Z SHORT receiving +0.52% funding) also blocked during 20m unwind window
  const h4PostSettleShort = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-07T04:05:00Z'),
    side: 'SHORT',
    deriv: { funding: { ratePct: 0.52, time: Date.parse('2026-12-07T08:00:00Z') } },
    slPct: 0.015
  });
  assert.equal(h4PostSettleShort.blockEntry, true);
  assert.equal(h4PostSettleShort.reason, 'FONLAMA_SONRASI_BOSALTMA_TUZAGI');

  // WOOUSDT LONG at 23:27:34 UTC (32m 26s before 00:00Z settlement, extreme -0.457% crowding)
  const wooPreSettle = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T23:27:34Z'),
    side: 'LONG',
    deriv: { funding: { ratePct: -0.457, time: Date.parse('2026-12-07T00:00:00Z') } },
    slPct: 0.0119
  });
  assert.equal(wooPreSettle.blockEntry, true);
  assert.equal(wooPreSettle.reason, 'FONLAMA_SONRASI_BOSALTMA_TUZAGI');

  // Existing moderate receiving side (-0.22% @ 23:50Z) & AVAAI healthy funding (+0.069%) pass freely
  const modRecv = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T23:50:00Z'),
    side: 'LONG',
    deriv: { funding: { ratePct: -0.22, time: Date.parse('2026-12-07T00:00:00Z') } },
    slPct: 0.012
  });
  assert.equal(modRecv.blockEntry, false);

  const avaaiHealthy = evaluateSettlementAndRolloverRegime({
    now: Date.parse('2026-12-06T21:32:00Z'),
    side: 'LONG',
    deriv: { funding: { ratePct: 0.069, time: Date.parse('2026-12-07T00:00:00Z') } },
    slPct: 0.0316
  });
  assert.equal(avaaiHealthy.blockEntry, false);
});

test('R2544.266 (2) Shield 3: pre-JEV GENIS_MAKAS_TICK_ENGELI blocks JCT sub-penny tick (11.55 bps) & WOO wide spread (11.6 bps) at 0 JEV calls, AND desiredTrail adds spread/tick friction cushion to BASABAS', async () => {
  const now = Date.parse('2026-12-06T22:15:10Z');
  // Case A: JCTUSDT ($0.000866, tickSize=0.000001 -> 11.55 bps per tick!), even with legacy maxSpreadBps=13 in config
  const pxJct = 0.000866;
  const k15Jct = makeCandles(now, 900000, 64, 0.000720, 0.0000022);
  const k5Jct = makeCandles(now, 300000, 64, pxJct - 63 * 0.000001, 0.000001);
  k5Jct[k5Jct.length - 1].low = pxJct * 0.985;
  k5Jct[k5Jct.length - 1].close = pxJct;
  const framesJct = { '1m': makeCandles(now, 60000, 30, pxJct * 0.995, pxJct * 0.00015), '5m': k5Jct, '15m': k15Jct, '1h': makeCandles(now, 3600000, 64, 0.000600, 0.000004), '4h': makeCandles(now, 14400000, 64, 0.000500, 0.000005) };
  const analysesJct = makeDirectionalAnalyses(framesJct, { '15m': { breakOfStructure: null } });

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r266-tick-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, maxSpreadBps: 13 });
    let jevCalls = 0, ordersSent = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'JCTUSDT', tier: 'ADAY', rank: 8, quoteVolume: 45e6, priceChangePercent: 31 }],
      fetchFrames: async () => framesJct,
      fetchBook: async () => ({ bid: 0.000866, ask: 0.000867, bq: 80000, aq: 80000, receivedAt: now, exchangeAt: now - 30 }),
      commanderMarket: async sym => marketPacket({
        symbol: sym, frames: analysesJct, timingFrames: { '1m': analysesJct['1m'] }, livePrice: pxJct,
        microstructure: { available: true, bid: 0.000866, ask: 0.000867, bq: 80000, aq: 80000, receivedAt: now, exchangeAt: now - 30 }
      }),
      jevCommander: async () => { jevCalls++; return { ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.60, confidence: 0.70 }; },
      transport: {
        async _fetchJson(_m, ep) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'JCTUSDT', status: 'TRADING', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.000001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          ordersSent++;
          return {};
        }
      }
    });

    await sp.scanTick();
    assert.equal(jevCalls, 0, 'JCT sub-penny 11.55 bps tick MUST block BEFORE calling JEV (0 API credits)');
    assert.equal(ordersSent, 0);
    assert.equal(sp.status().universe[0].skipReason, 'GENIS_MAKAS_TICK_ENGELI');

    // Case B: desiredTrail on a wide spread/tick lot places BASABAS stop high enough to clear spread+tick slippage!
    const slipLot = {
      id: 'spSlip', sym: 'ALTUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M',
      mode: 'TEST', qty: 2000, origQty: 2000,
      entryPrice: 0.010000, curPx: 0.010190, curPct: 0.019, bestPct: 0.019, worstPct: 0,
      slPct: 0.020, stopPx: 0.009800, initialStopPx: 0.009800, targetPx: 0.010400,
      spreadBps: 7.0, tickSize: 0.000006, leverage: 10, marginQuote: 18,
      stopPhase: 'KORUMA', status: 'OPEN'
    };
    // R2544.308: zirve +0,95R >= 0,80R oldugu icin Kar Merdiveni stopu zirve karinin %60'ina ceker (IZ_SUREN).
    const trM = sp._test.desiredTrail(slipLot);
    assert.ok(trM);
    assert.equal(trM.phase, 'IZ_SUREN');
    assert.ok(trM.merdiven, 'Kar Merdiveni bagli olmali');
    assert.ok(Math.abs(trM.wantPx - 0.010000 * (1 + 0.6 * 0.019)) < 1e-9, 'merdiven tabani 0,6 x zirve; got ' + trM.wantPx);
    // Merdiven kapaliyken R266 surtunme yastigi aynen calisir.
    sp._test.cikisGolge.merdivenKapali = { at: 1, neden: 'TEST' };
    const tr = sp._test.desiredTrail(slipLot);
    sp._test.cikisGolge.merdivenKapali = null;
    assert.ok(tr);
    assert.equal(tr.phase, 'BASABAS');
    // Required friction extra = spreadPct(0.0007)*1.25 + tickPct(0.0006)*1.50 = 0.001775 -> total >= 0.003175 above entry!
    assert.ok(tr.wantPx >= 0.010000 * (1 + 0.0031), 'wide tick/spread BASABAS must include friction cushion; got ' + tr.wantPx);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.266 (3) Shield 1 & 4: blocks 5m=MIXED+15m=MIXED chop (even Top-3) & unconfirmed counter-HTF reversal (JELLY SHORT / 1000XEC SHORT) while opening all 5 tonight winners', async () => {
  const now = Date.parse('2026-12-06T22:15:10Z');

  // Helper to run single-symbol scenario through createSpartacus
  async function runScenario({ sym, rank, tier, chg24, highPrice = null, frames, analyses, book, tickSize = 0.0001, deriv = null, microState = 'NEUTRAL', buyPct30 = 50, committee = null, snap30 = null, jevResp, top3 = false }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r266-sim-'));
    try {
      writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: false, test: true, live: false, committeeEnabled: true, entryMode: 'SMART_LIMIT', marginQuote: 16, leverage: 12, maxSpreadBps: 13 });
      let ordersSent = 0, lastSide = null;
      const midPx = (book.bid + book.ask) / 2;
      const sp = createSpartacus({
        root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
        credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
        fetchUniverse: async () => [{ symbol: sym, tier, rank, quoteVolume: 120e6, priceChangePercent: chg24, highPrice: highPrice ?? (midPx * 1.05), lowPrice: midPx * 0.45 }],
        fetchFrames: async () => frames,
        fetchBook: async () => book,
        symInfo: async () => ({ tickSize, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize } }),
        streamSnapshotOf: snap30 ? (() => snap30) : undefined,
        goxelCheck: async () => ({ L: { checked: true, ok: true, against: 0, screens: [] }, S: { checked: true, ok: true, against: 0, screens: [] } }),
        committeeVote: async () => committee,
        derivativesOf: async () => deriv || ({ available: true, asOf: now, oi: { delta5mPct: 0.2 }, funding: { ratePct: 0.01, time: now + 7200000 } }),
        microstructureOf: async () => ({ available: true, state: microState, l2DepthUsd: 80000 }),
        liquidationsOf: async () => ({ ws15m: { count: 1 }, semantics: 'OBSERVED_BINANCE_FORCE_ORDER_ONLY' }),
        commanderTradeFlow: async (_s, t) => ({
          available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 30,
          windows: {
            '30s': { buyQuote: buyPct30 * 400, sellQuote: (100 - buyPct30) * 400, buyPct: buyPct30, trades: 45 },
            '120s': { buyQuote: buyPct30 * 1200, sellQuote: (100 - buyPct30) * 1200, buyPct: buyPct30, trades: 150 }
          }
        }),
        commanderMarket: async s => {
          const pkt = marketPacket({ symbol: s, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: midPx, microstructure: { available: true, ...book } });
          pkt.levelMap = { above: [{ p: midPx * 1.08, k: '15m:LIQ_SHORTS' }], below: [{ p: midPx * 0.92, k: '15m:LIQ_LONGS' }] };
          return pkt;
        },
        jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', ...jevResp }),
        transport: {
          async _fetchJson(_m, ep, { params = {} } = {}) {
            if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: sym, filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: String(tickSize) }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
            if (ep === '/fapi/v1/leverageBracket') return [{ symbol: sym, brackets: [{ notionalCap: 25000, initialLeverage: 12 }] }];
            if (ep === '/fapi/v3/positionRisk') return [];
            if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
            if (_m === 'POST' && ep === '/fapi/v1/order') { ordersSent++; lastSide = params.side; return { symbol: sym, orderId: 301, status: 'FILLED', executedQty: params.quantity, avgPrice: String(midPx), clientOrderId: params.newClientOrderId }; }
            return {};
          },
          async placeRunnerStop() { return { ok: true, algoId: 993 }; }
        }
      });
      if (top3) await sp.top3ArenaTick();
      else await sp.scanTick();
      const st = sp.status();
      return { ordersSent, lastSide, skipReason: st.universe[0]?.skipReason || null, blocked: st.telemetry.blocked, jevCalls: st.telemetry.jevCalls, lastError: st.lastError };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  // A) Loser 1: Top-3 5m=MIXED & 15m=MIXED chop (even if Top-3 triggers a candidate) -> MUST block as YAPISIZ_YATAY_TUZAK!
  const pxChop = 0.0515;
  const fChop = {
    '1m': makeCandles(now, 60000, 30, pxChop, 0.00001),
    '5m': makeCandles(now, 300000, 64, pxChop, 0, { chop: true }),
    '15m': makeCandles(now, 900000, 64, pxChop, 0, { chop: true }),
    '1h': makeCandles(now, 3600000, 64, 0.044, 0.00011),
    '4h': makeCandles(now, 14400000, 64, 0.040, 0.00014)
  };
  fChop['5m'][fChop['5m'].length - 1].low = pxChop * 0.985;
  fChop['5m'][fChop['5m'].length - 1].close = pxChop;
  const aChop = makeDirectionalAnalyses(fChop, {
    '5m': { trend: 'MIXED', breakOfStructure: null },
    '15m': { trend: 'MIXED', breakOfStructure: null },
    '1h': { trend: 'UP' }
  });
  const resChop = await runScenario({
    sym: 'ERAUSDT', rank: 2, tier: 'TOP6', chg24: 41.2, frames: fChop, analyses: aChop,
    book: { bid: pxChop, ask: pxChop * 1.0004, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.00001, microState: 'NEUTRAL', buyPct30: 51,
    committee: { majority: 'WAIT', approve: 0, voters: 1, counts: { LONG: 0, SHORT: 0, WAIT: 1 } },
    snap30: { available: true, ageMs: 80, bid: pxChop, ask: pxChop * 1.0004, orderFlow: { windows: { '30s': { buyRatio: 0.60, sellRatio: 0.40, priceMoveBps: 7, trades: 40 } }, tradeClock: { fast: { buyRatio: 0.59, priceMoveBps: 4 }, noiseBps20: 12, intensityRatio: 1.1 } } },
    jevResp: { side: 'LONG', p1R: 0.55, confidence: 0.50 }, top3: false
  });
  assert.equal(resChop.ordersSent, 0);
  assert.equal(resChop.skipReason, 'YAPISIZ_YATAY_TUZAK');

  // B) Loser 2: JELLYJELLYUSDT SHORT TOP3_LIQ_SWEEP_REVERSAL against 1h=UP with weak p1R=0.51 & NEUTRAL micro -> MUST block as TERS_TREND_ZAYIF_DONUS!
  const pxJelly = 0.0418;
  const fJellyRev = {
    '1m': makeCandles(now, 60000, 30, pxJelly, -0.00002),
    '5m': makeCandles(now, 300000, 64, pxJelly + 0.002, -0.00003),
    '15m': makeCandles(now, 900000, 64, 0.036, 0.00009),
    '1h': makeCandles(now, 3600000, 64, 0.030, 0.00018),
    '4h': makeCandles(now, 14400000, 64, 0.025, 0.00022)
  };
  fJellyRev['1m'][fJellyRev['1m'].length - 1].high = pxJelly * 1.012;
  // Closed 15m upper blow-off wick >= 50% sweeping prior highs so TOP3_LIQ_SWEEP_REVERSAL fires SHORT against 1h=UP
  const j15PriorMax = Math.max(...fJellyRev['15m'].slice(-10, -1).map(c => c.high));
  const j15Last = fJellyRev['15m'][fJellyRev['15m'].length - 1];
  j15Last.open = j15PriorMax * 0.996;
  j15Last.close = j15PriorMax * 0.998;
  j15Last.low = j15PriorMax * 0.994;
  j15Last.high = j15PriorMax * 1.015;
  const aJellyRev = makeDirectionalAnalyses(fJellyRev, {
    '5m': { trend: 'DOWN' },
    '15m': { trend: 'MIXED', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'MIXED' }
  });
  const resJellyRev = await runScenario({
    sym: 'JELLYJELLYUSDT', rank: 1, tier: 'TOP6', chg24: 112.0, frames: fJellyRev, analyses: aJellyRev,
    book: { bid: pxJelly, ask: pxJelly * 1.0004, bq: 50000, aq: 50000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.00001, microState: 'NEUTRAL', buyPct30: 47,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.28 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    committee: { majority: 'SHORT', approve: 2, voters: 3, counts: { LONG: 1, SHORT: 2, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 80, bid: pxJelly, ask: pxJelly * 1.0004,
      orderFlow: { windows: { '30s': { buyRatio: 0.34, sellRatio: 0.66, priceMoveBps: -14, trades: 45 } }, tradeClock: { fast: { buyRatio: 0.36, priceMoveBps: -8 }, noiseBps20: 12, intensityRatio: 1.2 }, imbalance: -0.35 },
      depthDynamics: { absorption: { available: true, type: 'ASK_ABSORPTION' } }
    },
    jevResp: { side: 'SHORT', p1R: 0.54, confidence: 0.48 }, top3: true
  });
  assert.equal(resJellyRev.ordersSent, 0);
  assert.equal(resJellyRev.skipReason, 'TERS_TREND_ZAYIF_DONUS');

  // C) Loser 3: 1000XECUSDT SHORT 5M_SWING_3BAR against 1h=UP & committee=WAIT (0/1) -> MUST block as TERS_TREND_ZAYIF_DONUS!
  const pxXec = 0.004954;
  const fXec = {
    '1m': makeCandles(now, 60000, 30, pxXec * 1.004, -pxXec * 0.0001),
    '5m': makeCandles(now, 300000, 64, pxXec * 1.05, -pxXec * 0.0008),
    '15m': makeCandles(now, 900000, 64, pxXec * 0.94, pxXec * 0.0009),
    '1h': makeCandles(now, 3600000, 64, pxXec * 0.85, pxXec * 0.002),
    '4h': makeCandles(now, 14400000, 64, pxXec * 0.80, pxXec * 0.0025)
  };
  fXec['5m'][fXec['5m'].length - 1].high = pxXec * 1.016;
  fXec['5m'][fXec['5m'].length - 1].close = pxXec;
  const aXec = makeDirectionalAnalyses(fXec, {
    '5m': { trend: 'DOWN' },
    '15m': { trend: 'MIXED', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'UP' }
  });
  const resXec = await runScenario({
    sym: '1000XECUSDT', rank: 9, tier: 'ADAY', chg24: 18.0, frames: fXec, analyses: aXec,
    book: { bid: pxXec, ask: pxXec * 1.0002, bq: 90000, aq: 90000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.000001, microState: 'NEUTRAL', buyPct30: 46,
    committee: { majority: 'WAIT', approve: 0, voters: 1, counts: { LONG: 0, SHORT: 0, WAIT: 1 } },
    jevResp: { side: 'SHORT', p1R: 0.54, confidence: 0.50 }, top3: false
  });
  assert.equal(resXec.ordersSent, 0);
  assert.equal(resXec.skipReason, 'TERS_TREND_ZAYIF_DONUS');

  // D) Winner 1: ESPORTSUSDT SHORT (TOP3_PULLBACK_CONTINUATION, DOWN/MIXED/MIXED, CONTINUATION_SUPPORT, spr 3.5 bps) -> MUST OPEN!
  const pxEsp = 0.00858;
  const fEsp = {
    '1m': makeCandles(now, 60000, 30, pxEsp * 1.006, -pxEsp * 0.0002),
    '5m': makeCandles(now, 300000, 64, pxEsp * 1.05, -pxEsp * 0.0008),
    '15m': makeCandles(now, 900000, 64, pxEsp * 1.02, -pxEsp * 0.0003),
    '1h': makeCandles(now, 3600000, 64, pxEsp * 1.01, -pxEsp * 0.0001),
    '4h': makeCandles(now, 14400000, 64, pxEsp, 0.000005)
  };
  fEsp['1m'][fEsp['1m'].length - 1].high = pxEsp * 1.012;
  fEsp['5m'][fEsp['5m'].length - 2].high = pxEsp * 1.008;
  fEsp['5m'][fEsp['5m'].length - 3].high = pxEsp * 1.011;
  fEsp['5m'][fEsp['5m'].length - 1].open = pxEsp * 1.0025;
  fEsp['5m'][fEsp['5m'].length - 1].high = pxEsp * 1.0040;
  fEsp['5m'][fEsp['5m'].length - 1].close = pxEsp;
  fEsp['5m'][fEsp['5m'].length - 1].low = pxEsp * 0.9996;
  const aEsp = makeDirectionalAnalyses(fEsp, {
    '5m': { trend: 'DOWN' },
    '15m': { trend: 'MIXED', breakOfStructure: null },
    '1h': { trend: 'MIXED' },
    '4h': { trend: 'MIXED' }
  });
  const resEsp = await runScenario({
    sym: 'ESPORTSUSDT', rank: 3, tier: 'TOP6', chg24: 45.0, highPrice: pxEsp * 1.12, frames: fEsp, analyses: aEsp,
    book: { bid: pxEsp, ask: pxEsp * 1.00035, bq: 80000, aq: 80000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.000001, microState: 'CONTINUATION_SUPPORT', buyPct30: 38,
    committee: { majority: 'SHORT', approve: 1, voters: 1, counts: { LONG: 0, SHORT: 1, WAIT: 0 } },
    snap30: {
      available: true, ageMs: 80, bid: pxEsp, ask: pxEsp * 1.00035,
      orderFlow: { windows: { '30s': { buyRatio: 0.37, sellRatio: 0.63, priceMoveBps: -12, trades: 55 } }, tradeClock: { fast: { buyRatio: 0.36, priceMoveBps: -6 }, noiseBps20: 10, intensityRatio: 1.2 } }
    },
    jevResp: { side: 'SHORT', p1R: 0.57, confidence: 0.52 }, top3: true
  });
  assert.equal(resEsp.ordersSent, 1, 'ESPORTSUSDT SHORT winner must NOT be blocked; info=' + JSON.stringify({ skip: resEsp.skipReason, blocked: resEsp.blocked, jevCalls: resEsp.jevCalls, lastError: resEsp.lastError }));
  assert.equal(resEsp.lastSide, 'SELL');

  // E) Winner 2: RAYSOLUSDT LONG (5M_SWING_3BAR, DOWN/MIXED/UP/MIXED, 1h=UP, comm=LONG 1/1, spr 1.6 bps) -> MUST OPEN!
  const pxRay = 1.2304;
  const fRay = {
    '1m': makeCandles(now, 60000, 30, pxRay * 0.996, 0.00015),
    '5m': makeCandles(now, 300000, 64, pxRay * 1.01, -0.00015),
    '15m': makeCandles(now, 900000, 64, pxRay * 0.98, 0.0003),
    '1h': makeCandles(now, 3600000, 64, pxRay * 0.90, 0.0018),
    '4h': makeCandles(now, 14400000, 64, pxRay * 0.88, 0.0012)
  };
  fRay['5m'][fRay['5m'].length - 1].low = pxRay * 0.9945;
  fRay['5m'][fRay['5m'].length - 1].close = pxRay;
  const aRay = makeDirectionalAnalyses(fRay, {
    '5m': { trend: 'DOWN' },
    '15m': { trend: 'MIXED', breakOfStructure: null },
    '1h': { trend: 'UP' },
    '4h': { trend: 'MIXED' }
  });
  const resRay = await runScenario({
    sym: 'RAYSOLUSDT', rank: 7, tier: 'ADAY', chg24: 19.5, frames: fRay, analyses: aRay,
    book: { bid: pxRay, ask: pxRay * 1.00016, bq: 80000, aq: 80000, receivedAt: now, exchangeAt: now - 20 },
    tickSize: 0.0001, microState: 'NEUTRAL', buyPct30: 54,
    committee: { majority: 'LONG', approve: 1, voters: 1, counts: { LONG: 1, SHORT: 0, WAIT: 0 } },
    jevResp: { side: 'LONG', p1R: 0.56, confidence: 0.50 }, top3: false
  });
  assert.equal(resRay.ordersSent, 1, 'RAYSOLUSDT LONG winner with 1h=UP & comm=LONG 1/1 must OPEN; got ' + resRay.skipReason);
  assert.equal(resRay.lastSide, 'BUY');
});
