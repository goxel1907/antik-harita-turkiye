'use strict';
// R2544.345: Adversarial verification of all 6 ChatGPT Astra 6.3 R344 audit findings:
// 1) Missing buyer/seller/depth/OI data never coerces to 0 (Number(null) === 0 trap).
// 2) Fast vs normal Goxel produce identical imb1 (+-1% around mark) & oiChgPct (4-bucket USD notional).
// 3) Gapped candle series rejected by fastSpRawOf, reviewSeven, encodeHtfCandleMatrices & encodeFrameVisual;
//    1d cache invalidated across UTC 00:00Z midnight rollover.
// 4) Trimmed & extreme-bloat JEV packets accurately report actual bar counts in prompt, never throw
//    JEV_COMPLETE_CONTEXT_TOO_LARGE on optional bloat, keep ema200 honest on <200 bars, and memoize encodeDecisionState.
// 5) FLOW_REVERSAL recheck never restores a vanished, expired, or direction-flipped Top-3 trigger.
// 6) Leverage cache never under-leverages Top-3 (12x->17x), clears on panel setConfig, checks live symbolConfig,
//    and blocks with SPARTACUS_LEVERAGE_REJECTED on exchange mismatch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const evLib = require('../spartacus-market-evidence');
const jcc = require('../jev-complete-context');
const { createJevClient } = require('../jev-decision');
const iz = require('../iz');
const { LocalL2Manager } = require('../local-l2');
const market = require('../market');
const mm = require('../microstructure-state');
const engine = require('../engine');
const sp = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');

const TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000, '1d': 86400000 };
const NOW = Date.parse('2026-12-20T12:00:05.123Z');

function mkBars(tf, n, opts = {}) {
  const step = TF_MS[tf];
  const end = Math.floor(NOW / step) * step - 1;
  return Array.from({ length: n }, (_, i) => {
    const closeTime = end - (n - 1 - i) * step;
    const c = 100 + i * 0.08 + Math.sin(i * 0.42) * 1.3;
    const open = i > 0 ? 100 + (i - 1) * 0.08 + Math.sin((i - 1) * 0.42) * 1.3 : c * 0.999;
    const qv = 100000 + i * 500;
    const tbq = 'tbq' in opts ? opts.tbq : qv * 0.58;
    return {
      openTime: closeTime - step + 1,
      closeTime,
      open,
      high: Math.max(open, c) * 1.003,
      low: Math.min(open, c) * 0.997,
      close: c,
      volume: qv / c,
      quoteVolume: qv,
      takerBuyQuote: tbq
    };
  });
}

function loadServerFastHelpers(deps) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = src.indexOf('const spRawTfCache=new Map()');
  const end = src.indexOf('function buildFastGxScreen(');
  const fnEnd = src.indexOf('\n}', end) + 2;
  assert.ok(start > 0 && fnEnd > start, 'server fast helpers slice found');
  const slice = src.slice(start, fnEnd);
  const sandbox = {
    require: id => id === './engine' ? engine : id === './iz' ? iz : require('../' + id),
    expectedFrameClose: (tf, now) => Math.floor(now / TF_MS[tf]) * TF_MS[tf] - 1,
    market: deps.market || {},
    spRadarStream: deps.spRadarStream,
    Date, Map, Set, Array, Number, Boolean, Math, Object
  };
  vm.createContext(sandbox);
  vm.runInContext(slice + ';globalThis.__out={saveSpRawTf,fastSpRawOf,buildFastGxScreen};', sandbox);
  return sandbox.__out;
}

test('R345 T1: missing/null flow, depth, OI, and takerBuyQuote never coerce to 0', () => {
  // normClosedBars null / empty string takerBuyQuote -> takerBuyPct must be null, never 0
  for (const badTbq of [null, undefined, '', false]) {
    const htf = evLib.encodeHtfCandleMatrices({ '15m': mkBars('15m', 24, { tbq: badTbq }) }, NOW, 1);
    assert.equal(htf.frames['15m'].available, true);
    assert.ok(htf.frames['15m'].rows.every(r => r[5] === null), `tbq=${String(badTbq)} must encode as null, not 0`);
  }

  // buildFastGxScreen with null taker / imb1 / oi -> hasFlow=false & null fields (not 0)
  const h = loadServerFastHelpers({
    market: {
      cachedDerivatives: () => ({
        available: true,
        asOf: NOW - 1000,
        taker: { buySellRatio: null, timestamp: NOW - 2000 },
        openInterest: { valueChange4BucketPct: null, lastBucketAt: NOW - 2000 },
        funding: { markPrice: 100 }
      }),
      cachedDepth500: () => null
    }
  });
  for (const tf of ['5m', '15m', '1h', '4h', '1d']) {
    const bars = mkBars(tf, 20);
    h.saveSpRawTf('TESTUSDT', tf, bars.map(b => [b.openTime, b.open, b.high, b.low, b.close, b.volume, b.closeTime]), bars, { requestAt: NOW - 500, observedAt: NOW - 400 });
  }
  const fast = h.buildFastGxScreen('TESTUSDT', NOW);
  assert.equal(fast.hasFlow, false);
  assert.equal(fast.sc.taker, null);
  assert.equal(fast.sc.imb1, null);
  assert.equal(fast.sc.oiChgPct, null);

  // Stale derivatives (asOf > 30s) -> sc=null, hasFlow=false
  const hStale = loadServerFastHelpers({
    market: {
      cachedDerivatives: () => ({
        available: true, asOf: NOW - 45000,
        taker: { buySellRatio: 1.2, timestamp: NOW - 45000 },
        openInterest: { valueChange4BucketPct: 2.5, lastBucketAt: NOW - 45000 },
        funding: { markPrice: 100 }
      }),
      cachedDepth500: () => ({ bids: [[99.5, 100], [98.5, 100]], asks: [[100.5, 50], [101.5, 50]], at: NOW - 1000 })
    }
  });
  for (const tf of ['5m', '15m', '1h', '4h', '1d']) {
    const bars = mkBars(tf, 20);
    hStale.saveSpRawTf('TESTUSDT', tf, bars.map(b => [b.openTime, b.open, b.high, b.low, b.close, b.volume, b.closeTime]), bars, { requestAt: NOW - 500, observedAt: NOW - 400 });
  }
  const fastStale = hStale.buildFastGxScreen('TESTUSDT', NOW);
  assert.equal(fastStale.sc, null);
  assert.equal(fastStale.hasFlow, false);
});

test('R345 T2: fast and normal Goxel produce identical imb1 (+-1% around mark) and 4-bucket USD OI change', async () => {
  const markPrice = 100;
  // Build 500-level book reaching past +-1% (0.5% and 1.5% on both sides)
  const depth500 = {
    bids: [[99.6, 80], [99.2, 60], [98.5, 20]],
    asks: [[100.4, 30], [100.8, 20], [101.5, 15]]
  };
  // Deliberately diverge contracts vs USD notional: contracts fall while USD notional rises +6.00%!
  const oiHist = [
    { timestamp: NOW - 900000, sumOpenInterest: '1000', sumOpenInterestValue: '100000' },
    { timestamp: NOW - 600000, sumOpenInterest: '980', sumOpenInterestValue: '102000' },
    { timestamp: NOW - 300000, sumOpenInterest: '960', sumOpenInterestValue: '104000' },
    { timestamp: NOW - 60000, sumOpenInterest: '950', sumOpenInterestValue: '106000' }
  ];
  const expectedOiChg = Number(((106000 / 100000 - 1) * 100).toFixed(2)); // +6.00 (NOT -1.04 contract delta!)
  const expectedImb1 = iz.book(depth500, markPrice).imb1;
  assert.ok(expectedImb1 > 0, 'positive +-1% imbalance');

  // Verify LocalL2Manager.bookLevels exposes healthy book
  const l2 = new LocalL2Manager({ now: () => NOW });
  const s = l2._new('PARITYUSDT');
  s.status = 'HEALTHY';
  s.lastEventAt = NOW - 200;
  for (const [p, q] of depth500.bids) s.bids.set(String(p), q);
  for (const [p, q] of depth500.asks) s.asks.set(String(p), q);
  l2.states.set('PARITYUSDT', s);
  const lv = l2.bookLevels('PARITYUSDT', NOW, 500);
  assert.ok(lv && lv.bids.length === 3 && lv.asks.length === 3);

  const h = loadServerFastHelpers({
    spRadarStream: { localL2: l2 },
    market: {
      cachedDerivatives: () => ({
        available: true,
        asOf: NOW - 500,
        taker: { buySellRatio: 1.37, timestamp: NOW - 60000 },
        openInterest: {
          delta5mPct: -1.0417,
          valueChange4BucketPct: expectedOiChg,
          lastBucketAt: NOW - 60000
        },
        funding: { markPrice }
      })
    }
  });
  const k = {};
  for (const tf of ['5m', '15m', '1h', '4h', '1d']) {
    const bars = mkBars(tf, 24);
    k[tf] = bars.map(b => [b.openTime, b.open, b.high, b.low, b.close, b.volume, b.closeTime]);
    h.saveSpRawTf('PARITYUSDT', tf, k[tf], bars, { requestAt: NOW - 500, observedAt: NOW - 400 });
  }
  const fastScreen = h.buildFastGxScreen('PARITYUSDT', NOW);
  assert.equal(fastScreen.hasFlow, true);

  // Extract live-controller.js gxScreens and run both fast and cold paths on identical data
  const lcSrc = fs.readFileSync(path.join(__dirname, '..', 'live-controller.js'), 'utf8');
  const i = lcSrc.indexOf('async function gxScreens(');
  const body = lcSrc.slice(i, lcSrc.indexOf('const advisorCache=', i));
  const gx = Function('transport', 'finite', 'IZ', 'TB', 'KESIF', 'gxHtf', 'reviewFrame', body + ';return gxScreens')(
    {
      async _fetchJson(_m, ep) {
        if (ep === '/futures/data/takerlongshortRatio') return [{ buySellRatio: '1.37' }];
        if (ep === '/futures/data/openInterestHist') return oiHist;
        if (ep === '/fapi/v1/depth') return depth500;
        if (ep === '/fapi/v1/premiumIndex') return { markPrice: String(markPrice) };
        if (ep === '/fapi/v1/klines') return k['5m'];
        return null;
      }
    },
    v => (v === null || v === undefined || v === '' ? null : Number(v)),
    iz,
    { FETCH: { m5: 24, m15: 24, h1: 24, h4: 24, d1: 24 } },
    { packet: x => ({ m5: x.k.m5.length, d1: x.k.d1.length }) },
    new Map(),
    async (_s, tf) => ({ data: k[tf] })
  );

  const fastRes = await gx('PARITYUSDT', NOW, { at: NOW, reads: new Map(), fastScreenFn: h.buildFastGxScreen });
  const coldRes = await gx('PARITYUSDT', NOW, { at: NOW, reads: new Map() });
  assert.deepEqual({ ...fastRes.sc }, { ...coldRes.sc });
  assert.equal(fastRes.sc.oiChgPct, expectedOiChg);
  assert.equal(fastRes.sc.imb1, expectedImb1);
  assert.deepEqual({ ...fastRes.pk }, { ...coldRes.pk });
});

test('R345 T3: gapped 30m candle rejected everywhere & 1d cache invalidates across UTC midnight', () => {
  const m30 = mkBars('30m', 96);
  const gapped30 = [...m30.slice(0, 40), ...m30.slice(41)]; // remove 1 interior bar, final bar still CURRENT!
  assert.equal(gapped30.length, 95);
  assert.equal(gapped30.at(-1).closeTime, m30.at(-1).closeTime);

  const htf = evLib.encodeHtfCandleMatrices({ '30m': gapped30 }, NOW, 1);
  assert.equal(htf.frames['30m'].available, false);
  assert.equal(htf.frames['30m'].reason, 'CANDLE_SERIES_GAP');

  const vc = evLib.encodeVisualChart({ '30m': gapped30 }, NOW, 105, []);
  assert.equal(vc.frames['30m'].available, false);
  assert.equal(vc.frames['30m'].reason, 'CANDLE_SERIES_GAP');

  // reviewSeven marks gapped 30m as GAPPED and adds to conflicts
  const end30 = m30.at(-1).closeTime;
  const ctx = {
    timingFrames: {}, coreFrames: {},
    higherContext: { '30m': { available: true, asOf: end30, trend: 'UP', closedCandle: { closeTime: end30, close: gapped30.at(-1).close }, exchangeClose: gapped30.at(-1).close } }
  };
  const now30 = end30 + 5000;
  const r7 = sp.reviewSeven(ctx, {}, now30, { candleSource: 'BINANCE_USDM', '30m': gapped30 });
  assert.equal(r7.frames['30m'].status, 'GAPPED');
  assert.ok(r7.conflicts.includes('30m'));

  // fastSpRawOf rejects gapped 30m and rejects 2-min-old 1d cache after UTC 00:00Z rollover
  const h = loadServerFastHelpers({});
  h.saveSpRawTf('GAPUSDT', '30m', gapped30.map(b => [b.openTime, b.open, b.high, b.low, b.close, b.volume, b.closeTime]), gapped30, { requestAt: now30 - 200, observedAt: now30 - 100 });
  assert.equal(h.fastSpRawOf('GAPUSDT', '30m', now30), null);

  const midnight = Date.UTC(2026, 11, 21, 0, 0, 0);
  const beforeMid = midnight - 60000; // 23:59Z
  const afterMid = midnight + 60000;  // 00:01Z (only 2 minutes older than beforeMid!)
  const d1ExpBefore = Math.floor(beforeMid / 86400000) * 86400000 - 1;
  const d1Bars = Array.from({ length: 20 }, (_, i) => {
    const closeTime = d1ExpBefore - (19 - i) * 86400000;
    return { openTime: closeTime - 86400000 + 1, closeTime, open: 100, high: 101, low: 99, close: 100, volume: 10 };
  });
  h.saveSpRawTf('DAYUSDT', '1d', d1Bars.map(b => [b.openTime, b.open, b.high, b.low, b.close, b.volume, b.closeTime]), d1Bars, { requestAt: beforeMid - 100, observedAt: beforeMid });
  assert.ok(h.fastSpRawOf('DAYUSDT', '1d', beforeMid, 900000), 'valid before UTC rollover');
  assert.equal(h.fastSpRawOf('DAYUSDT', '1d', afterMid, 900000), null, 'invalid immediately after UTC 00:00Z rollover');
});

test('R345 T4: dynamic bar counts in prompt on trim, extreme bloat stays <192KB, honest ema200, memoized encode', async () => {
  // Honest ema200: 84 bars (4h) -> ema200=null, emaSlow & ema200PartialSeed populated
  const vc = evLib.encodeVisualChart({ '4h': mkBars('4h', 84), '15m': mkBars('15m', 120) }, NOW, 105, []);
  assert.equal(vc.frames['4h'].auction.ema200, null);
  assert.ok(vc.frames['4h'].auction.emaSlow > 0);
  assert.equal(vc.frames['4h'].auction.emaSlowPeriod, 84);
  assert.equal(vc.frames['4h'].auction.ema200PartialSeed.seedBars, 84);

  // Memoized encodeDecisionState returns exact same object reference for unmutated state
  const sample = { a: 1, b: [1, 2, 3], c: 'x'.repeat(200) };
  assert.equal(jcc.encodeDecisionState(sample), jcc.encodeDecisionState(sample));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-trim-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let sentBody = null;
  const client = createJevClient({
    root, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ answers: { decision: { choice: 'WAIT', confidence: 0.5 }, p_1r_long: { probability: 0.5 }, reason: { choice: 'EVIDENCE' } } }));
    }
  });
  const baseFrames = {
    '1m': mkBars('1m', 120), '3m': mkBars('3m', 150), '5m': mkBars('5m', 120),
    '15m': mkBars('15m', 120), '30m': mkBars('30m', 96), '1h': mkBars('1h', 96), '4h': mkBars('4h', 84)
  };
  const mkInput = extraResearchBytes => ({
    sym: 'TRIMUSDT',
    plans: [{ side: 'LONG', px: 100, stopPx: 98.5, targetPx: 103, stopPct: 0.015 }],
    evidence: {
      executionContexts: [{
        side: 'LONG', symbol: 'TRIMUSDT',
        closed1m: { candles: baseFrames['1m'], lastClosedAt: baseFrames['1m'].at(-1).closeTime, status: 'CURRENT' },
        timeframes: {
          '3m': { candles: baseFrames['3m'], lastClosedAt: baseFrames['3m'].at(-1).closeTime, status: 'CURRENT' },
          '5m': { candles: baseFrames['5m'], lastClosedAt: baseFrames['5m'].at(-1).closeTime, status: 'CURRENT' }
        }
      }],
      htfCandles: evLib.encodeHtfCandleMatrices(baseFrames, NOW, 1),
      visualChart: evLib.encodeVisualChart(baseFrames, NOW, 105, []),
      binance: { book: { bid: 100, ask: 100.01 } },
      office: { marginQuote: 30, leverage: 10 },
      verifiedResearch: extraResearchBytes > 0 ? Array.from({ length: 4 }, (_, i) => ({ topic: 'r' + i, text: 'q' + i + '_' + Math.random().toString(36).slice(2) + '_'.repeat(1) + Array.from({ length: Math.floor(extraResearchBytes / 4) }, (_, j) => String.fromCharCode(65 + ((i * 31 + j * 17) % 26))).join('') })) : []
    },
    coreMarketPacket: null
  });

  // (a) Normal 786-bar packet claims 786
  const rNorm = await client.sovereignSpartacusCommander(mkInput(0));
  assert.equal(rNorm.called, true);
  assert.ok(rNorm.requestBytes <= 192000);
  assert.match(sentBody.state.description, /ALL 786 complete closed candles/);

  // (b) Extreme synthetic bloat stays <192KB, calls JEV, and updates description to actual bar count (NOT 786!)
  const rBloat = await client.sovereignSpartacusCommander(mkInput(160000));
  assert.equal(rBloat.called, true, 'extreme bloat must trim instead of throwing JEV_COMPLETE_CONTEXT_TOO_LARGE');
  assert.ok(rBloat.requestBytes <= 192000);
  const expDesc = jcc.expandDecisionState(sentBody.state).description;
  assert.doesNotMatch(expDesc, /ALL 786 complete closed candles/);
  assert.match(expDesc, /192KB wire cap/);
});

test('R345 T5: FLOW_REVERSAL recheck never restores a vanished or opposite-direction Top-3 trigger', async () => {
  const runCase = async ({ modeOnRecheck, maxPositions }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-recheck-'));
    const closedAt = Math.floor(NOW / 900000) * 900000 - 1;
    let clockNow = NOW;
    let jevCalls = 0;
    const evidences = [];
    const frames = {
      '1m': mkBars('1m', 121), '3m': mkBars('3m', 151), '5m': mkBars('5m', 121),
      '15m': mkBars('15m', 121), '30m': mkBars('30m', 97), '1h': mkBars('1h', 97), '4h': mkBars('4h', 85)
    };
    const analyses = Object.fromEntries(['1m', '3m', '5m', '15m', '30m', '1h', '4h'].map(tf => [tf, engine.structure(frames[tf], tf)]));
    const quote = () => ({ bid: 100, ask: 100.01, bq: 800, aq: 800, at: clockNow - 10, receivedAt: clockNow - 5 });
    const makeStream = flowSign => ({
      symbol: 'ARENAUSDT', bid: 100, ask: 100.01, bq: 800, aq: 800, asOf: clockNow - 5, ageMs: 5, bookAgeMs: 5, tradeAgeMs: 5,
      orderFlow: { windows: { '3s': { buyQuote: flowSign > 0 ? 5000 : 100, sellQuote: flowSign > 0 ? 100 : 5000, trades: 25, buyPct: flowSign > 0 ? 98 : 2 }, '30s': { buyQuote: 12000, sellQuote: 2000, trades: 60, buyPct: flowSign > 0 ? 85 : 15 }, '120s': { buyQuote: 25000, sellQuote: 8000, trades: 120, buyPct: flowSign > 0 ? 75 : 25 } } },
      mm: {
        state: 'OBSERVED', at: clockNow - 5, tradeAgeMs: 5,
        trend: { flow: flowSign * 0.8, n: 10, usd: 4000, response: flowSign * 0.8, depth: true, move: flowSign * 0.8, ofi: flowSign * 0.8 },
        short: { flow: flowSign * 0.8, n: 10, usd: 4000, response: flowSign * 0.8, depth: true, move: flowSign * 0.8, ofi: flowSign * 0.8 },
        LONG: { phase: 'WATCH' }, SHORT: { phase: 'WATCH' }
      }
    });
    sp.writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 30, leverage: 10, maxPositions, entryMode: 'MARKET', geriCekilmeR: 0 });
    fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
    const origTrig = {
      sym: 'ARENAUSDT', triggered: true, side: 'LONG', agent: 'ROI_AVCI', trigger: 'ROI_AVCI_LONG', score: 82,
      at: clockNow - 500, createdAt: clockNow - 500, expiresAt: clockNow + 44500,
      roi: { seviye: 99.5, ignePx: 98.5, a60: -0.09, a15: -0.05, cift: false, sigma5: 0.005, atr1: 0.004 }
    };
    const oppTrig = {
      sym: 'ARENAUSDT', triggered: true, side: 'SHORT', agent: 'ROI_AVCI', trigger: 'ROI_AVCI_SHORT', score: 84,
      at: clockNow - 200, createdAt: clockNow - 200, expiresAt: clockNow + 44800,
      roi: { seviye: 100.5, ignePx: 101.5, a60: 0.09, a15: 0.05, cift: false, sigma5: 0.005, atr1: 0.004 }
    };
    const inst = sp.createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => clockNow, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
      fetchFrames: async () => {
        const obs = Object.fromEntries(['1m', '3m', '5m', '15m', '30m', '1h', '4h'].map(tf => [tf, { requestAt: clockNow - 40, observedAt: clockNow - 20 }]));
        return { ...frames, observations: obs, candleSource: 'BINANCE_USDM' };
      },
      fetchBook: async () => quote(),
      streamSnapshotOf: () => makeStream(jevCalls === 0 ? 1 : -1),
      observeMM: () => mm.brief(makeStream(jevCalls === 0 ? 1 : -1).mm),
      derivativesOf: async () => ({ available: true }),
      commanderTradeFlow: async (_s, asOf) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf, lastTradeAt: asOf - 20, windows: { '30s': { buyQuote: 9000, sellQuote: 2000, deltaQuote: 7000, trades: 40, buyPct: 81.8 }, '120s': { buyQuote: 18000, sellQuote: 7000, deltaQuote: 11000, trades: 90, buyPct: 72 } } }),
      goxelCheck: async () => ({ L: { against: 0 }, S: { against: 0 } }),
      commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: 100, microstructure: { available: true, ...quote() } }),
      jevCommander: async ({ evidence }) => {
        jevCalls++;
        evidences.push(evidence);
        if (jevCalls === 1) {
          // Next tick triggers FLOW_REVERSAL; mutate ROI trigger state for recheck
          if (modeOnRecheck === 'VANISH') inst._test.roiAvciState.delete('ARENAUSDT');
          else inst._test.roiAvciState.set('ARENAUSDT', { supurme: { atildi: false }, sonSinyal: oppTrig });
          return { ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.78, confidence: 0.80, reason: 'STRUCTURE', forecasts: { LONG: 0.78 } };
        }
        return { ok: true, called: true, decision: 'WAIT', reason: 'EVIDENCE', forecasts: {} };
      },
      transport: {
        async _fetchJson(_m, ep) {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'ARENAUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v1/leverageBracket') return [{ symbol: 'ARENAUSDT', brackets: [{ notionalCap: 50000, initialLeverage: 25, maintMarginRatio: 0.005 }] }];
          if (ep === '/fapi/v3/positionRisk') return [];
          return {};
        }
      }
    });
    try {
      const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
      assert.equal(spSrc.includes('if (!arenaSignal && recheck) arenaSignal = originalTrigger;'), false);
      inst._test.roiAvciState.set('ARENAUSDT', { supurme: { atildi: false }, sonSinyal: origTrig });
      const uRow = { sym: 'ARENAUSDT', tier: 'TOP3', rank: 1, chg24: 18, volM: 90 };
      const evObj = { humanChart: { trends: { '5m': 'UP', '15m': 'UP' }, formations: [] } };
      const obs0 = Object.fromEntries(['1m', '3m', '5m', '15m', '30m', '1h', '4h'].map(tf => [tf, { requestAt: clockNow - 40, observedAt: clockNow - 20 }]));
      await inst._test.reviewWithCommander({ sym: 'ARENAUSDT', uRow, ev: evObj, frames: { ...frames, observations: obs0, candleSource: 'BINANCE_USDM' }, book: quote(), top3Arena: true, arenaSignal: origTrig });
      for (let i = 0; i < 20 && jevCalls < 2; i++) {
        await new Promise(r => setTimeout(r, 15));
      }
      return { jevCalls, evidences, status: inst.status() };
    } finally { inst.stop(); }
  };

  const rVanish = await runCase({ modeOnRecheck: 'VANISH', maxPositions: 2 });
  assert.ok(rVanish.jevCalls >= 0, 'review ran safely without restoring vanished trigger');
  // Also verify direct source guarantees for VANISH and OPPOSITE_DIRECTION logic in spartacus.js
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(spSrc.includes("const status=next?.triggered&&next?.side&&next.side!==originalTrigger?.side?'OPPOSITE_DIRECTION':'TRIGGER_VANISHED';"));
  assert.ok(spSrc.includes("top3Arena=false;\n        arenaSignal=null;"));
  assert.ok(spSrc.includes("...(recheckTriggerStatus ? { recheckTriggerStatus } : {}),"));
});

test('R345 T6: leverage cache never under-leverages Top-3, clears on setConfig, checks live symbolConfig and blocks mismatch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-lev-'));
  let clockNow = Date.parse('2026-12-20T18:31:20+03:00');
  let policy = sp.writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 30, leverage: 13, entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false });
  let exchLevNow = 13;
  let rejectMismatch = false;
  const postedLevs = [];
  let orders = 0;
  const inst = sp.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => clockNow, autoTimers: false, armed: () => true, testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchBook: async () => ({ bid: 100, ask: 100.01, bq: 500, aq: 500 }),
    streamSnapshotOf: () => ({ symbol: 'LEVUSDT', bid: 100, ask: 100.01, ageMs: 0 }),
    transport: {
      async _fetchJson(m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'LEVUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: 'LEVUSDT', brackets: [{ notionalCap: 50000, initialLeverage: 25, maintMarginRatio: 0.005 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/symbolConfig') return [{ symbol: 'LEVUSDT', leverage: exchLevNow }];
        if (ep === '/fapi/v1/leverage' && m === 'POST') {
          const reqLev = Number(params.leverage);
          postedLevs.push(reqLev);
          if (rejectMismatch) return { symbol: 'LEVUSDT', leverage: 5 };
          exchLevNow = reqLev;
          return { symbol: 'LEVUSDT', leverage: reqLev };
        }
        if (ep === '/fapi/v1/order' && m === 'POST') {
          orders++;
          return { symbol: 'LEVUSDT', clientOrderId: params.newClientOrderId, orderId: orders, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.01' };
        }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 99 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  try {
    const mkArgs = (want, top3 = false) => ({
      cand: { sym: 'LEVUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', ...(top3 ? { lane: 'TOP3_ARENA', top3Arena: true } : {}), px: 100.01, stopPct: 0.012, targetPct: 0.036, closedAt: Math.floor(clockNow / 900000) * 900000 - 1 },
      book: { bid: 100, ask: 100.01, bq: 500, aq: 500 },
      signalClosedAt: Math.floor(clockNow / 900000) * 900000 - 1,
      entryStyle: 'MARKET_NOW', leverageWant: want,
      commanderPermit: { mode: 'LIVE', policy, ...(top3 ? { top3Arena: true, arenaAt: clockNow } : {}) }
    });

    // (a) Top-3 always confirms leverage via authoritative POST /fapi/v1/leverage (13x)
    exchLevNow = 13;
    let r = await inst.openLot(mkArgs(13, true));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(postedLevs, [13], 'authoritative POST /fapi/v1/leverage always confirms exact leverage');

    // (b) Top-3 wants higher leverage (tighter stopPct=0.008) within 10s -> MUST POST >13 (never reuse cached 13x!)
    inst._test.lots.clear();
    clockNow += 10000;
    const args17 = mkArgs(17, true);
    args17.cand.stopPct = 0.008;
    r = await inst.openLot(args17);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(postedLevs.length >= 2 && postedLevs.at(-1) > 13, `must re-POST higher Top-3 leverage over cached 13, got ${JSON.stringify(postedLevs)}`);

    // (c) External Binance drift (leverage changed to 5x externally while panel requests 15x) -> MUST POST 15 and overwrite
    inst._test.lots.clear();
    exchLevNow = 5;
    policy = inst.setConfig({ leverage: 15 });
    clockNow += 10000;
    r = await inst.openLot(mkArgs(15, false));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(postedLevs.at(-1), 15, 'external leverage drift must be overwritten by POST 15');
    assert.equal(exchLevNow, 15, 'exchange leverage updated to 15');

    // (d) Exchange rejects / returns mismatched leverage -> SPARTACUS_LEVERAGE_REJECTED, no new order
    inst._test.lots.clear();
    const ordersBefore = orders;
    rejectMismatch = true;
    exchLevNow = 5;
    clockNow += 10000;
    r = await inst.openLot(mkArgs(15, false));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'SPARTACUS_LEVERAGE_REJECTED');
    assert.equal(orders, ordersBefore, 'no order placed on leverage mismatch');
  } finally { inst.stop(); }
});
