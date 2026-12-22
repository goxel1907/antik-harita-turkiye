'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const engine = require('../engine');
const { marketPacket } = require('../jev-market-packet');
const { createSpartacus, writeConfig, SPARTACUS_VERSION } = require('../spartacus');

function makeCandles(now, tfMs, count, base, step, wickFn = null) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const out = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const open = base + i * step;
    const close = open + step * 0.72;
    const w = wickFn
      ? wickFn(i, open, close)
      : { hi: Math.abs(step) * 0.4 + base * 0.0014, lo: Math.abs(step) * 0.4 + base * 0.0014 };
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

function makeIgnitionSnap({ bid, ask, dir = 'LONG', buy30 = null, ofi = null, acc = null, quiet = false, absorbType = 'NONE' } = {}) {
  const L = dir === 'LONG';
  const b5 = quiet ? (L ? 0.51 : 0.49) : (L ? 0.84 : 0.16);
  const b15 = quiet ? (L ? 0.505 : 0.495) : (L ? 0.80 : 0.20);
  const b30 = buy30 !== null ? buy30 : (quiet ? (L ? 0.50 : 0.50) : (L ? 0.76 : 0.24));
  const b120 = L ? 0.54 : 0.46;
  const imb = ofi !== null ? ofi : (quiet ? 0.02 : (L ? 0.55 : -0.55));
  const mv = quiet ? (L ? 2 : -2) : (L ? 16 : -16);
  const fastRatio = acc !== null ? clampRatio(b30 + acc) : b5;
  return {
    available: true,
    ageMs: 50,
    bid,
    ask,
    orderFlow: {
      windows: {
        '5s': { buyQuote: b5 * 50000, sellQuote: (1 - b5) * 50000, buyRatio: b5, sellRatio: 1 - b5, priceMoveBps: mv * 0.6, trades: 28 },
        '15s': { buyQuote: b15 * 100000, sellQuote: (1 - b15) * 100000, buyRatio: b15, sellRatio: 1 - b15, priceMoveBps: mv, trades: 65 },
        '30s': { buyQuote: b30 * 150000, sellQuote: (1 - b30) * 150000, buyRatio: b30, sellRatio: 1 - b30, priceMoveBps: mv * 1.4, trades: 110 },
        '120s': { buyQuote: b120 * 300000, sellQuote: (1 - b120) * 300000, buyRatio: b120, sellRatio: 1 - b120, priceMoveBps: mv * 0.4, trades: 280 }
      },
      tradeClock: { fast: { buyRatio: fastRatio, priceMoveBps: mv * 0.5 }, noiseBps20: 6, intensityRatio: 1.8 }
    },
    level1Ofi: { windows: { '5s': { imbalance: imb }, '15s': { imbalance: imb * 0.85 }, '30s': { imbalance: imb * 0.7 } } },
    depthDynamics: { available: true, absorption: { available: true, type: absorbType } },
    localL2: { multiLevelOfi: imb * 15000, bidNotional: L ? 12000 : 5000, askNotional: L ? 5000 : 12000, depthImbalance: imb }
  };
}

function clampRatio(v) {
  return Math.max(0.05, Math.min(0.95, v));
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
  buyPct120 = 55,
  trades120 = 300,
  conflictingWindows = false,
  committee = null,
  snapFn = null,
  wsLiq15m = null,
  levelMap = null,
  jevResp,
  top3 = true
}) {
  const now = nowOverride ?? (frames['15m'].at(-1).closeTime + 250000);
  const freshBook = { ...book, receivedAt: now, exchangeAt: now - 30 };
  const midPx = (freshBook.bid + freshBook.ask) / 2;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sp-r270-${sym.toLowerCase()}-`));
  try {
    writeConfig(root, { geriCekilmeR: 0, 
      commanderScan: true,
      top3IgnitionEnabled: false,
      live: true,
      test: false,
      committeeEnabled: Boolean(committee),
      entryMode: 'SMART_LIMIT',
      marginQuote: 40,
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
        highPrice: highPrice ?? midPx * 1.08,
        lowPrice: midPx * 0.65
      }],
      fetchFrames: async () => frames,
      fetchBook: async () => freshBook,
      symInfo: async () => ({ tickSize, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize } }),
      streamSnapshotOf: snapFn || undefined,
      goxelCheck: async () => ({ L: { checked: true, ok: true, against: 0, screens: [] }, S: { checked: true, ok: true, against: 0, screens: [] } }),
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
          '30s': { buyQuote: buyPct30 * 250, sellQuote: (100 - buyPct30) * 250, buyPct: buyPct30, trades: trades30 },
          '120s': { buyQuote: buyPct120 * 1200, sellQuote: (100 - buyPct120) * 1200, buyPct: buyPct120, trades: trades120 }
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
            return { symbol: sym, orderId: 2701, status: 'FILLED', executedQty: params.quantity, avgPrice: String(midPx), clientOrderId: params.newClientOrderId };
          }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 8801 }; },
        async cancelAlgoOrder() { return { ok: true }; }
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

test('R2544.270 (1) PULSE_VACUUM persistence & anti-blowoff chase: blocks ESP/SKYAI/CKB traps while keeping healthy SKYAI winner open', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.356-SPARTACUS');
  const now = Date.parse('2026-12-07T15:29:53Z');
  const curBucket15 = Math.floor(now / 900000) * 900000;

  // 1) #59 ESPUSDT LONG (-$9.30, 57s stop): 30s decayed to 55.5% (<66%), dead OFI, r15=102 blowoff top -> VAKUM_SONDU_GEC_GIRIS
  const pxEsp = 0.1268;
  const fEsp = {
    '1m': makeCandles(now, 60000, 30, pxEsp * 0.96, pxEsp * 0.0013),
    '5m': makeCandles(now, 300000, 64, pxEsp * 0.90, pxEsp * 0.0015),
    '15m': makeCandles(now, 900000, 64, pxEsp * 0.84, pxEsp * 0.0024),
    '1h': makeCandles(now, 3600000, 64, pxEsp * 0.78, pxEsp * 0.0030),
    '4h': makeCandles(now, 14400000, 64, pxEsp * 0.72, pxEsp * 0.0035),
    observations: { '15m': { observedAt: now, forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BULL', changePct: 2.56, last: pxEsp } } }
  };
  const aEsp = makeDirectionalAnalyses(fEsp, { '5m': { trend: 'UP' }, '15m': { trend: 'UP' }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  let espCalls = 0;
  const espFixture = {
    now,
    sym: 'ESPUSDT',
    chg24: 45,
    highPrice: pxEsp * 1.01,
    frames: fEsp,
    analyses: aEsp,
    book: { bid: 0.12676, ask: 0.12683, bq: 40000, aq: 40000 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 2.85 }, funding: { ratePct: -0.044, time: now + 7200000 } },
    buyPct30: 55.5,
    trades30: 610,
    buyPct120: 52.05,
    trades120: 3018,
    committee: { voters: 1, tableSize: 7, counts: { LONG: 1, SHORT: 0, WAIT: 0 }, majority: 'LONG' },
    snapFn: () => (++espCalls <= 3
      ? makeIgnitionSnap({ bid: 0.12676, ask: 0.12683, dir: 'LONG' })
      : makeIgnitionSnap({ bid: 0.12676, ask: 0.12683, dir: 'LONG', buy30: 0.555, ofi: 0.04, quiet: true })),
    jevResp: { side: 'LONG', p1R: 0.61, confidence: 0.70 },
    top3: true
  };
  // A single vanished tick must now fail BEFORE JEV. Also keep the original post-confirmation guard case.
  const vanished=await runLiveScenario({...espFixture,snapFn:()=>++espCalls===1
    ? makeIgnitionSnap({bid:0.12676,ask:0.12683,dir:'LONG'})
    : makeIgnitionSnap({bid:0.12676,ask:0.12683,dir:'LONG',buy30:0.555,ofi:0.04,quiet:true})});
  assert.equal(vanished.ordersSent,0);assert.equal(vanished.jevCalls,0);
  espCalls=0;
  const resEsp=await runLiveScenario(espFixture);
  assert.equal(resEsp.ordersSent, 0);
  assert.equal(resEsp.skipReason, 'VAKUM_SONDU_GEC_GIRIS');

  // 2) #55 SKYAIUSDT LONG (-$8.77): 30s=67% (>=66) & 120s=61% yet stream flipped to BALANCED_FLOW + m15=BEAR + r15>=85 + OI=-1.0% + f15=+1.83% -> TEPE_DIP_KOVALAMA_ENGELI
  const pxSky = 0.0379;
  const fSky = {
    '1m': makeCandles(now, 60000, 30, pxSky * 0.96, pxSky * 0.0012),
    '5m': makeCandles(now, 300000, 64, pxSky * 0.90, pxSky * 0.0015),
    '15m': makeCandles(now, 900000, 64, pxSky * 0.84, pxSky * 0.0022),
    '1h': makeCandles(now, 3600000, 64, pxSky * 0.78, pxSky * 0.0028),
    '4h': makeCandles(now, 14400000, 64, pxSky * 0.92, pxSky * 0.0005),
    observations: { '15m': { observedAt: now, forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BULL', changePct: 1.83, last: pxSky } } }
  };
  const last15Sky = fSky['15m'][fSky['15m'].length - 1];
  last15Sky.open = pxSky * 1.004;
  last15Sky.close = pxSky * 0.999;
  last15Sky.high = last15Sky.open * 1.002;
  last15Sky.low = last15Sky.close * 0.998;
  const aSky = makeDirectionalAnalyses(fSky, { '5m': { trend: 'UP' }, '15m': { trend: 'UP', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  let skyCalls = 0;
  const resSkyTrap = await runLiveScenario({
    now,
    sym: 'SKYAIUSDT',
    chg24: 55,
    highPrice: pxSky * 1.03,
    frames: fSky,
    analyses: aSky,
    book: { bid: 0.0379, ask: 0.03793, bq: 80000, aq: 40000 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -1.0 }, funding: { ratePct: -0.02, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT_STRONG',
    buyPct30: 67.0,
    trades30: 165,
    buyPct120: 60.94,
    trades120: 609,
    snapFn: () => (++skyCalls <= 3
      ? makeIgnitionSnap({ bid: 0.0379, ask: 0.03793, dir: 'LONG' })
      : makeIgnitionSnap({ bid: 0.0379, ask: 0.03793, dir: 'LONG', buy30: 0.67, ofi: 0.12, quiet: true })),
    jevResp: { side: 'LONG', p1R: 0.57, confidence: 0.56 },
    top3: true
  });
  assert.equal(resSkyTrap.ordersSent, 0);
  assert.equal(resSkyTrap.skipReason, 'TEPE_DIP_KOVALAMA_ENGELI');

  // 3) #49 CKBUSDT SHORT (-$8.13): 30s=41.15% (>34%), dead OFI (+0.011), r5=0 floor chase -> VAKUM_SONDU_GEC_GIRIS
  const pxCkb = 0.001617;
  const fCkb = {
    '1m': makeCandles(now, 60000, 30, pxCkb * 1.03, -pxCkb * 0.0010),
    '5m': makeCandles(now, 300000, 64, pxCkb * 1.08, -pxCkb * 0.0012),
    '15m': makeCandles(now, 900000, 64, pxCkb * 1.12, -pxCkb * 0.0018),
    '1h': makeCandles(now, 3600000, 64, pxCkb * 0.95, pxCkb * 0.0008),
    '4h': makeCandles(now, 14400000, 64, pxCkb * 0.90, pxCkb * 0.0010),
    observations: { '15m': { observedAt: now, forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BEAR', changePct: -2.14, last: pxCkb } } }
  };
  const aCkb = makeDirectionalAnalyses(fCkb, { '5m': { trend: 'DOWN' }, '15m': { trend: 'MIXED' }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  let ckbCalls = 0;
  const resCkb = await runLiveScenario({
    now,
    sym: 'CKBUSDT',
    chg24: 22,
    highPrice: pxCkb * 1.15,
    frames: fCkb,
    analyses: aCkb,
    book: { bid: 0.0016166, ask: 0.0016173, bq: 500000, aq: 500000 },
    tickSize: 0.000001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.07 }, funding: { ratePct: -0.01, time: now + 7200000 } },
    buyPct30: 41.15,
    trades30: 237,
    buyPct120: 40.5,
    trades120: 906,
    committee: { voters: 1, tableSize: 7, counts: { LONG: 0, SHORT: 1, WAIT: 0 }, majority: 'SHORT' },
    snapFn: () => (++ckbCalls <= 3
      ? makeIgnitionSnap({ bid: 0.0016166, ask: 0.0016173, dir: 'SHORT' })
      : makeIgnitionSnap({ bid: 0.0016166, ask: 0.0016173, dir: 'SHORT', buy30: 0.41, ofi: 0.011, quiet: true })),
    jevResp: { side: 'SHORT', p1R: 0.59, confidence: 0.62 },
    top3: true
  });
  assert.equal(resCkb.ordersSent, 0);
  assert.equal(resCkb.skipReason, 'VAKUM_SONDU_GEC_GIRIS');

  // 4) #51 SKYAIUSDT LONG (+$10.51 winner): healthy 72.83% 30s, 55.6% 120s, m15=BULL, OFI=+0.14, 44.2 bps overhead room -> OPENS!
  const pxSkyWin = 0.036655;
  const fSkyWin = {
    '1m': makeCandles(now, 60000, 30, pxSkyWin * 0.96, pxSkyWin * 0.00135),
    '5m': makeCandles(now, 300000, 64, pxSkyWin * 0.90, pxSkyWin * 0.00165),
    '15m': makeCandles(now, 900000, 64, pxSkyWin * 0.84, pxSkyWin * 0.00265),
    '1h': makeCandles(now, 3600000, 64, pxSkyWin * 0.78, pxSkyWin * 0.0030),
    '4h': makeCandles(now, 14400000, 64, pxSkyWin * 0.92, pxSkyWin * 0.0005),
    observations: { '15m': { observedAt: now, forming: { openTime: curBucket15, closeTime: curBucket15 + 899999, direction: 'BULL', changePct: 1.47, last: pxSkyWin } } }
  };
  const aSkyWin = makeDirectionalAnalyses(fSkyWin, { '5m': { trend: 'MIXED' }, '15m': { trend: 'UP', breakOfStructure: 'UP' }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const resSkyWin = await runLiveScenario({
    now,
    sym: 'SKYAIUSDT',
    chg24: 48,
    highPrice: pxSky * 1.10,
    frames: fSkyWin,
    analyses: aSkyWin,
    book: { bid: 0.03665, ask: 0.03666, bq: 80000, aq: 40000 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.29 }, funding: { ratePct: -0.02, time: now + 7200000 } },
    microState: 'CONTINUATION_SUPPORT',
    buyPct30: 72.83,
    trades30: 102,
    buyPct120: 55.6,
    trades120: 467,
    snapFn: () => makeIgnitionSnap({ bid: 0.03665, ask: 0.03666, dir: 'LONG', buy30: 0.73, ofi: 0.14 }),
    jevResp: { side: 'LONG', p1R: 0.54, confidence: 0.54 },
    top3: true
  });
  assert.equal(resSkyWin.ordersSent, 1, 'Healthy #51 SKYAIUSDT winner must open; skip=' + resSkyWin.skipReason);
});

test('R2544.270 (2) Dual-window flow, fake high-range pullback, bear-15m chop & unabsorbed counter-HTF sweep', async () => {
  const now = Date.parse('2026-12-07T14:42:56Z');

  // 1) #48 ICNTUSDT LONG (-$6.54): 30s=45.59%, 120s=48.86% (both opposing without absorption) -> CIFT_PENCERE_TERS_AKIS
  const pxIcnt = 0.2765;
  const fIcnt = {
    '1m': makeCandles(now, 60000, 30, pxIcnt * 0.97, pxIcnt * 0.0008),
    '5m': makeCandles(now, 300000, 64, pxIcnt * 0.94, pxIcnt * 0.0009),
    '15m': makeCandles(now, 900000, 64, pxIcnt * 0.90, pxIcnt * 0.0012),
    '1h': makeCandles(now, 3600000, 64, pxIcnt * 0.85, pxIcnt * 0.0018),
    '4h': makeCandles(now, 14400000, 64, pxIcnt * 0.95, pxIcnt * 0.0002)
  };
  const aIcnt = makeDirectionalAnalyses(fIcnt, { '5m': { trend: 'UP' }, '15m': { trend: 'UP' }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const resIcnt = await runLiveScenario({
    now,
    sym: 'ICNTUSDT',
    chg24: 18,
    frames: fIcnt,
    analyses: aIcnt,
    book: { bid: 0.2765, ask: 0.2766, bq: 50000, aq: 50000 },
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.13 }, funding: { ratePct: -0.01, time: now + 7200000 } },
    buyPct30: 45.59,
    trades30: 106,
    buyPct120: 48.86,
    trades120: 284,
    jevResp: { side: 'LONG', p1R: 0.60, confidence: 0.52 },
    top3: false
  });
  assert.equal(resIcnt.ordersSent, 0);
  assert.equal(resIcnt.skipReason, 'CIFT_PENCERE_TERS_AKIS');

  // 2) #53 PIEVERSEUSDT LONG (-$8.51): PULLBACK_LONG via real 5m bull FVG near price at r15>=78, r5>=72, no 15m BOS, OFI<=0.02 & ab=3.4 bps -> SAHTE_GERI_CEKILME_TEPE
  const pxPie = 4.577;
  const fPie = {
    '1m': makeCandles(now, 60000, 30, pxPie * 0.97, pxPie * 0.0009),
    '5m': makeCandles(now, 300000, 64, pxPie * 0.92, pxPie * 0.0012),
    '15m': makeCandles(now, 900000, 64, pxPie * 0.85, pxPie * 0.0022),
    '1h': makeCandles(now, 3600000, 64, pxPie * 0.78, pxPie * 0.0026),
    '4h': makeCandles(now, 14400000, 64, pxPie * 0.72, pxPie * 0.0030)
  };
  // Carve genuine unmitigated 5m bull FVG around pxPie so engine.structure detects recentFairValueGaps -> nearBullZone = true
  fPie['5m'][60] = { ...fPie['5m'][60], open: pxPie * 0.990, high: pxPie * 0.993, low: pxPie * 0.989, close: pxPie * 0.992 };
  fPie['5m'][61] = { ...fPie['5m'][61], open: pxPie * 0.992, high: pxPie * 1.004, low: pxPie * 0.991, close: pxPie * 1.003 };
  fPie['5m'][62] = { ...fPie['5m'][62], open: pxPie * 1.001, high: pxPie * 1.003, low: pxPie * 0.998, close: pxPie * 0.999 };
  fPie['5m'][63] = { ...fPie['5m'][63], open: pxPie * 0.999, high: pxPie * 1.0005, low: pxPie * 0.9985, close: pxPie * 0.9995 };
  const aPie = makeDirectionalAnalyses(fPie, { '5m': { trend: 'UP' }, '15m': { trend: 'UP', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  const resPie = await runLiveScenario({
    now,
    sym: 'PIEVERSEUSDT',
    chg24: 28,
    highPrice: pxPie * 1.05,
    frames: fPie,
    analyses: aPie,
    book: { bid: 4.576, ask: 4.578, bq: 10000, aq: 10000 },
    tickSize: 0.0001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.20 }, funding: { ratePct: -0.01, time: now + 7200000 } },
    buyPct30: 59.0,
    trades30: 1300,
    buyPct120: 55.47,
    trades120: 5658,
    snapFn: () => makeIgnitionSnap({ bid: 4.576, ask: 4.578, dir: 'LONG', buy30: 0.59, ofi: -0.02, quiet: true }),
    levelMap: { above: [{ p: 4.577 * 1.00034, k: '15m:LIQ_SHORTS' }], below: [{ p: 4.577 * 0.94, k: '15m:LIQ_LONGS' }] },
    jevResp: { side: 'LONG', p1R: 0.58, confidence: 0.62 },
    top3: true
  });
  assert.equal(resPie.ordersSent, 0);
  assert.equal(resPie.skipReason, 'SAHTE_GERI_CEKILME_TEPE');

  // 3) #37 DOGEUSDT LONG (-$3.70): r15>=74, 5m=MIXED, 15m=MIXED, m15Candle=BEAR, WAIT(0/1), ofi=-0.0424 -> ZIRVE_YORULMA_TUZAGI
  const pxDoge = 0.145;
  const fDoge = {
    '1m': makeCandles(now, 60000, 30, pxDoge * 0.97, pxDoge * 0.0009),
    '5m': makeCandles(now, 300000, 64, pxDoge * 0.94, pxDoge * 0.0009),
    '15m': makeCandles(now, 900000, 64, pxDoge * 0.89, pxDoge * 0.0017),
    '1h': makeCandles(now, 3600000, 64, pxDoge * 0.85, pxDoge * 0.0019),
    '4h': makeCandles(now, 14400000, 64, pxDoge * 0.95, pxDoge * 0.0003)
  };
  const last15Doge = fDoge['15m'][fDoge['15m'].length - 1];
  last15Doge.open = pxDoge * 1.004;
  last15Doge.close = pxDoge * 0.999;
  last15Doge.high = last15Doge.open * 1.002;
  last15Doge.low = last15Doge.close * 0.998;
  const aDoge = makeDirectionalAnalyses(fDoge, { '5m': { trend: 'MIXED' }, '15m': { trend: 'MIXED', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'MIXED' } });
  const resDoge = await runLiveScenario({
    now,
    sym: 'DOGEUSDT',
    chg24: 11,
    frames: fDoge,
    analyses: aDoge,
    book: { bid: 0.14498, ask: 0.14502, bq: 100000, aq: 100000 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: 0.26 }, funding: { ratePct: 0.01, time: now + 7200000 } },
    buyPct30: 85.8,
    trades30: 40,
    buyPct120: 73.53,
    trades120: 144,
    committee: { voters: 1, tableSize: 7, counts: { LONG: 0, SHORT: 0, WAIT: 1 }, majority: 'WAIT' },
    snapFn: () => makeIgnitionSnap({ bid: 0.14498, ask: 0.14502, dir: 'LONG', buy30: 0.50, ofi: -0.0424, quiet: true }),
    jevResp: { side: 'LONG', p1R: 0.54, confidence: 0.58 },
    top3: false
  });
  assert.equal(resDoge.ordersSent, 0);
  assert.equal(resDoge.skipReason, 'ZIRVE_YORULMA_TUZAGI');

  // 4) #38 POWERUSDT SHORT (-$9.47): SWEEP_REVERSAL_SHORT against 1h/4h UP, m15/m5 BULL, 120s=53%, ofi=+0.06, NO ask absorption -> TERS_TREND_ZAYIF_DONUS
  const pxPow = 0.17045;
  const upperSweepWick = (i, o, c) => (i >= 62 ? { hi: o * 0.012, lo: o * 0.002 } : { hi: o * 0.002, lo: o * 0.002 });
  const fPow = {
    '1m': makeCandles(now, 60000, 30, pxPow * 0.99, pxPow * 0.0002),
    '5m': makeCandles(now, 300000, 64, pxPow * 0.94, pxPow * 0.0009, upperSweepWick),
    '15m': makeCandles(now, 900000, 64, pxPow * 0.88, pxPow * 0.0018, upperSweepWick),
    '1h': makeCandles(now, 3600000, 64, pxPow * 0.80, pxPow * 0.0025),
    '4h': makeCandles(now, 14400000, 64, pxPow * 0.72, pxPow * 0.0035)
  };
  // Force fresh 5m upper sweep raid without turning m5/m15 candle BEAR
  const b5p = fPow['5m'][fPow['5m'].length - 1];
  const prior6Max = Math.max(...fPow['5m'].slice(-7, -1).map(c => c.high));
  b5p.open = prior6Max * 0.992;
  b5p.close = prior6Max * 0.995;
  b5p.high = prior6Max * 1.009;
  b5p.low = b5p.open * 0.999;
  const aPow = makeDirectionalAnalyses(fPow, { '5m': { trend: 'MIXED' }, '15m': { trend: 'MIXED', breakOfStructure: null }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
  const resPow = await runLiveScenario({
    now,
    sym: 'POWERUSDT',
    chg24: 38,
    highPrice: prior6Max * 1.01,
    frames: fPow,
    analyses: aPow,
    book: { bid: 0.17044, ask: 0.17046, bq: 80000, aq: 80000 },
    tickSize: 0.00001,
    deriv: { available: true, asOf: now, oi: { delta5mPct: -0.28 }, funding: { ratePct: -0.01, time: now + 7200000 } },
    buyPct30: 41.0,
    trades30: 523,
    buyPct120: 53.01,
    trades120: 3287,
    wsLiq15m: { count: 2, longQuote: 0, shortQuote: 12000 },
    committee: { voters: 1, tableSize: 7, counts: { LONG: 0, SHORT: 0, WAIT: 1 }, majority: 'WAIT' },
    snapFn: () => ({
      ...makeIgnitionSnap({ bid: 0.17044, ask: 0.17046, dir: 'SHORT', buy30: 0.41, ofi: 0.06, acc: -0.02, quiet: true }),
      orderFlow: {
        windows: {
          '5s': { buyQuote: 49000, sellQuote: 51000, buyRatio: 0.49, sellRatio: 0.51, priceMoveBps: -2, trades: 20 },
          '15s': { buyQuote: 94000, sellQuote: 106000, buyRatio: 0.47, sellRatio: 0.53, priceMoveBps: -4, trades: 50 },
          '30s': { buyQuote: 123000, sellQuote: 177000, buyRatio: 0.41, sellRatio: 0.59, priceMoveBps: -8, trades: 120 },
          '120s': { buyQuote: 318000, sellQuote: 282000, buyRatio: 0.53, sellRatio: 0.47, priceMoveBps: 5, trades: 300 }
        },
        tradeClock: { fast: { buyRatio: 0.48, priceMoveBps: -2 }, noiseBps20: 8, intensityRatio: 1.4 }
      },
      observedLiquidations: { longLiquidatedQuote: 0, shortLiquidatedQuote: 12000 }
    }),
    jevResp: { side: 'SHORT', p1R: 0.55, confidence: 0.48 },
    top3: true
  });
  assert.equal(resPow.ordersSent, 0);
  assert.equal(resPow.skipReason, 'TERS_TREND_ZAYIF_DONUS');
});

test('R2544.270 (3) Whipsaw opposite-side STOP cooldown (12m), post-climax re-chase lock (30m) & post-win quality bar (12m)', async () => {
  let now = Date.parse('2026-12-07T15:00:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r270-cd-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: false, live: true, test: false, committeeEnabled: true, marginQuote: 40, leverage: 12, cooldownMin: 15 });
    const px = 1.0;
    const buildFrames = t => ({
      '1m': makeCandles(t, 60000, 30, px * 0.96, px * 0.0012),
      '5m': makeCandles(t, 300000, 64, px * 0.90, px * 0.0015),
      '15m': makeCandles(t, 900000, 64, px * 0.84, px * 0.0024),
      '1h': makeCandles(t, 3600000, 64, px * 0.78, px * 0.0028),
      '4h': makeCandles(t, 14400000, 64, px * 0.72, px * 0.0032)
    });
    let curSym = 'PEPE2USDT';
    const sp = createSpartacus({
      root,
      dataDir: path.join(root, 'data'),
      clock: () => now,
      autoTimers: false,
      testMode: () => false,
      armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: curSym, tier: 'VOLATIL', rank: 5, quoteVolume: 80e6, priceChangePercent: 30, highPrice: px * 1.10, lowPrice: px * 0.70 }],
      fetchFrames: async () => buildFrames(now),
      fetchBook: async () => ({ bid: px, ask: px * 1.0002, bq: 80000, aq: 80000, receivedAt: now, exchangeAt: now - 30 }),
      symInfo: async () => ({ tickSize: 0.0001, lotStep: 1, minQty: 1, minNotional: 5, instrument: { tickSize: 0.0001 } }),
      goxelCheck: async () => ({ L: { checked: true, ok: true, against: 0, screens: [] }, S: { checked: true, ok: true, against: 0, screens: [] } }),
      committeeVote: async () => null,
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.4 }, funding: { ratePct: -0.01, time: now + 7200000 } }),
      microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 80000 }),
      liquidationsOf: async () => ({ ws15m: { count: 0, longQuote: 0, shortQuote: 0 }, semantics: 'OBSERVED_BINANCE_FORCE_ORDER_ONLY' }),
      commanderTradeFlow: async (_s, t) => ({
        available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 30,
        windows: {
          '30s': { buyQuote: 5200, sellQuote: 4800, buyPct: 52, trades: 60 },
          '120s': { buyQuote: 12000, sellQuote: 12500, buyPct: 49, trades: 200 }
        }
      }),
      commanderMarket: async s => {
        const curA = makeDirectionalAnalyses(buildFrames(now), { '5m': { trend: 'UP' }, '15m': { trend: 'UP' }, '1h': { trend: 'UP' }, '4h': { trend: 'UP' } });
        const pkt = marketPacket({ symbol: s, frames: curA, timingFrames: { '1m': curA['1m'] }, livePrice: px, microstructure: { available: true, bid: px, ask: px * 1.0002 } });
        pkt.levelMap = { above: [{ p: px * 1.06, k: '15m:LIQ_SHORTS' }], below: [{ p: px * 0.94, k: '15m:LIQ_LONGS' }] };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.57, confidence: 0.54 }),
      transport: {
        async _fetchJson(_m, ep, { params = {} } = {}) {
          if (ep === '/fapi/v1/userTrades' && params.symbol === 'ZETAUSDT') {
            return [{ orderId: 901, time: now, side: 'SELL', qty: '9000', price: '0.0454', realizedPnl: '12.60', commission: '0.38' }];
          }
          if (ep === '/fapi/v1/exchangeInfo') {
            return {
              symbols: ['PEPE2USDT', 'ZETAUSDT', 'POWERUSDT'].map(s => ({
                symbol: s,
                status: 'TRADING',
                filters: [
                  { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
                  { filterType: 'PRICE_FILTER', tickSize: '0.0001' },
                  { filterType: 'MIN_NOTIONAL', notional: '5' }
                ]
              }))
            };
          }
          if (ep === '/fapi/v1/leverageBracket') return [{ symbol: curSym, brackets: [{ notionalCap: 25000, initialLeverage: 17 }] }];
          if (ep === '/fapi/v3/positionRisk') return [];
          return {};
        },
        async placeRunnerStop() { return { ok: true }; },
        async cancelAlgoOrder() { return { ok: true }; }
      }
    });

    // A) Opposite-side STOP whipsaw cooldown: finalize POWERUSDT SHORT STOP -> 4m later LONG openLot blocked by 12m cooldown
    await sp._test.finalize({
      id: 'pow-short-stop', sym: 'POWERUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'LIVE',
      qty: 1000, origQty: 1000, entryPrice: 0.17, stopPx: 0.173, initialStopPx: 0.173, slPct: 0.017,
      leverage: 13, marginQuote: 40, openedAt: now - 300000, tickSize: 0.00001, lotStep: 1
    }, 'STOP');
    now += 4 * 60e3;
    const flipBlock = await sp.openLot({
      cand: { sym: 'POWERUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 0.17, stopPct: 0.017, targetPct: 0.04 },
      book: { bid: 0.17, ask: 0.1701, bq: 50000, aq: 50000 }
    });
    assert.equal(flipBlock.ok, false);
    assert.equal(flipBlock.reason, 'SPARTACUS_COOLDOWN');

    // B) Post-win profit-lock bar: finalize ZETAUSDT +2.30R (+$12.22) win -> 2m later unconfirmed PEPE2USDT LONG blocked by KAR_KORUMA_KALITE_BARAJI
    await sp._test.finalize({
      id: 'zeta-big-win', sym: 'ZETAUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'LIVE',
      qty: 9000, origQty: 9000, entryPrice: 0.044, curPx: 0.0454, bestPct: 0.046, worstPct: -0.004,
      slPct: 0.02, stopPx: 0.04535, initialStopPx: 0.04312, leverage: 10, marginQuote: 40,
      openedAt: now - 1200000, tickSize: 0.00001, lotStep: 1
    }, 'KAR_STOPU');
    now += 2 * 60e3;
    curSym = 'PEPE2USDT';
    await sp.scanTick();
    assert.equal(sp.status().universe[0].skipReason, 'KAR_KORUMA_KALITE_BARAJI');

    // C) Post-climax re-chase cooldown: 15m after ZETAUSDT +2.30R peak, re-chasing ZETAUSDT LONG at r15>=78 blocked -> ZIRVE_SONRASI_TEKRAR_KOVALAMA
    now += 15 * 60e3; // past 12m post-win lock, within 30m climax window on ZETAUSDT
    curSym = 'ZETAUSDT';
    await sp.scanTick();
    assert.equal(sp.status().universe[0].skipReason, 'ZIRVE_SONRASI_TEKRAR_KOVALAMA');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.270 (4) +0.88R mid-ratchet locks real profit on +1.02R RIVERUSDT peak & Golden Baselines remain intact', () => {
  const now = Date.parse('2026-12-07T14:20:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r270-trail-'));
  try {
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, live: false, test: true, jevEnabled: false, marginQuote: 40, leverage: 17 });
    const sp = createSpartacus({
      root,
      dataDir: path.join(root, 'data'),
      clock: () => now,
      autoTimers: false,
      testMode: () => true,
      armed: () => true
    });
    const riverLot = {
      id: 'lot-river-52', sym: 'RIVERUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
      mode: 'LIVE', qty: 1267, origQty: 1267, entryPrice: 0.53665,
      curPx: 0.53665 * 1.0080, curPct: 0.0080, bestPct: 0.01224, worstPct: -0.0006, // +1.02R peak
      slPct: 0.0120, stopPx: 0.5378, initialStopPx: 0.5302, targetPx: 0.5560, stopAlgoId: 901,
      stopPhase: 'BASABAS', stopMoves: 1, partialDone: false, leverage: 17, marginQuote: 40,
      tickSize: 0.0001, lotStep: 1, hedge: false, openedAt: now - 200000, status: 'OPEN'
    };
    const d = sp._test.desiredTrail(riverLot);
    assert.ok(d, '+1.02R peak must activate IZ_SUREN profit lock instead of leaving stop at BASABAS');
    assert.equal(d.phase, 'IZ_SUREN');
    const retainedFrac = (d.wantPx - riverLot.entryPrice) / (riverLot.entryPrice * riverLot.bestPct);
    assert.ok(retainedFrac >= 0.31, `retainedFrac=${retainedFrac} must lock >= 31% of peak gain (~+0.33R)`);

    const goldenSrc = execFileSync('git', ['-C', 'C:\\JEV-Brain\\source', 'rev-parse', 'altin-baslangic-R2544.267'], { encoding: 'utf8' }).trim();
    const goldenApk = execFileSync('git', ['-C', 'C:\\JEV-Brain\\apk-source', 'rev-parse', 'altin-baslangic-apk-9.5.154'], { encoding: 'utf8' }).trim();
    assert.equal(goldenSrc, '722429644016712550a519699fabbcab27e3cc23', 'altin-baslangic-R2544.267 must remain untouched');
    assert.equal(goldenApk, '8fbb1e4858fe8fb7d1095873966a7da6d7a254e3', 'altin-baslangic-apk-9.5.154 must remain untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
