'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, evaluateTop3ArenaSignal, isVerifiedFreshArenaTrigger, expectedFrameClose } = require('../spartacus');

function makeBars(now, tfMs, count, basePx = 100, step = 0.04, amp = 0.22) {
  const closedEnd = expectedFrameClose(
    tfMs === 60000 ? '1m' : tfMs === 180000 ? '3m' : tfMs === 300000 ? '5m' : tfMs === 900000 ? '15m' : tfMs === 3600000 ? '1h' : '4h',
    now
  );
  const lastOpen = closedEnd - tfMs + 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const openTime = lastOpen - (count - 1 - i) * tfMs;
    const closeTime = openTime + tfMs - 1;
    const c = Number((basePx + (i - count / 2) * step).toFixed(4));
    const o = Number((c - step * 0.4).toFixed(4));
    const h = Number((Math.max(o, c) + amp).toFixed(4));
    const l = Number((Math.min(o, c) - amp).toFixed(4));
    out.push({ openTime, closeTime, open: o, high: h, low: l, close: c, volume: 2500, quoteVolume: 250000, takerBuyQuote: 155000 });
  }
  return out;
}

function buildAllFrames(now, px = 100, dir = 1) {
  const step = 0.04 * dir;
  return {
    '1m': makeBars(now, 60000, 40, px, step * 0.25, 0.14),
    '3m': makeBars(now, 180000, 40, px, step * 0.35, 0.18),
    '5m': makeBars(now, 300000, 64, px, step * 0.5, 0.24),
    '15m': makeBars(now, 900000, 64, px, step, 0.36),
    '1h': makeBars(now, 3600000, 64, px, step * 1.4, 0.65),
    '4h': makeBars(now, 14400000, 64, px, step * 1.8, 0.95),
    observations: {
      '1m': { observedAt: now },
      '3m': { observedAt: now },
      '5m': { observedAt: now },
      '15m': { observedAt: now },
      '1h': { observedAt: now },
      '4h': { observedAt: now }
    }
  };
}

function makeCommanderContext(sym, now, px = 100, trend = 'UP') {
  const c5 = expectedFrameClose('5m', now);
  const c15 = expectedFrameClose('15m', now);
  const mkCore = (tf, closeAt) => ({
    available: true, fresh: true, asOf: closeAt, trend,
    close: px, ema20: trend === 'UP' ? px * 0.995 : px * 1.005, ema50: trend === 'UP' ? px * 0.99 : px * 1.01,
    rsi14: trend === 'UP' ? 58 : 42, atr14: px * 0.008, atrPct: 0.8,
    closedCandle: { open: px * 0.998, high: px * 1.004, low: px * 0.996, close: px, closeTime: closeAt },
    patterns: [], orderBlocks: { bullish: [], bearish: [] }, recentFairValueGaps: []
  });
  return {
    symbol: sym,
    coreFrames: { '5m': mkCore('5m', c5), '15m': mkCore('15m', c15) },
    higherContext: { '1h': { trend }, '4h': { trend } },
    timingFrames: {},
    levelMap: { above: [{ p: px * 1.03, k: '15m:RANGE_H' }], below: [{ p: px * 0.97, k: '15m:RANGE_L' }] }
  };
}

function makeVacuumStream(sym, now, px, side = 'LONG') {
  const isL = side === 'LONG';
  const br = isL ? 0.84 : 0.16;
  const sr = Number((1 - br).toFixed(2));
  const mv = isL ? 24 : -24;
  const ofi = isL ? 0.64 : -0.64;
  return {
    symbol: sym, available: true, ageMs: 80, asOf: now - 80, bookAsOf: now - 80, cvdAsOf: now - 80,
    bid: px - 0.01, ask: px + 0.01, spreadBps: 2,
    orderFlow: {
      windows: {
        '3s': { buyRatio: br, sellRatio: sr, priceMoveBps: isL ? 14 : -14, trades: 28, coverageMs: 2800 },
        '5s': { buyQuote: isL ? 92000 : 14000, sellQuote: isL ? 14000 : 92000, buyRatio: br, sellRatio: sr, priceMoveBps: isL ? 18 : -18, trades: 42, coverageMs: 4800 },
        '15s': { buyQuote: isL ? 210000 : 40000, sellQuote: isL ? 40000 : 210000, buyRatio: isL ? 0.81 : 0.19, sellRatio: isL ? 0.19 : 0.81, priceMoveBps: mv, trades: 110, coverageMs: 14500 },
        '30s': { buyQuote: isL ? 360000 : 90000, sellQuote: isL ? 90000 : 360000, buyRatio: isL ? 0.80 : 0.20, sellRatio: isL ? 0.20 : 0.80, priceMoveBps: isL ? 32 : -32, trades: 185, coverageMs: 29000 },
        '120s': { buyQuote: isL ? 720000 : 320000, sellQuote: isL ? 320000 : 720000, buyRatio: isL ? 0.69 : 0.31, sellRatio: isL ? 0.31 : 0.69, priceMoveBps: isL ? 44 : -44, trades: 420, coverageMs: 118000 }
      },
      tradeClock: { fast: { buyRatio: br, sellRatio: sr, priceMoveBps: isL ? 16 : -16 }, noiseBps20: 7, intensityRatio: 2.5 }
    },
    level1Ofi: {
      windows: {
        '5s': { available: true, normalizedOfi: ofi, imbalance: ofi },
        '15s': { available: true, normalizedOfi: isL ? 0.52 : -0.52, imbalance: isL ? 0.52 : -0.52 },
        '30s': { available: true, normalizedOfi: isL ? 0.42 : -0.42, imbalance: isL ? 0.42 : -0.42 }
      }
    },
    depthDynamics: { available: true, absorption: { available: true, type: 'NONE' } },
    localL2: { available: true, sequenceHealthy: true, ageMs: 80, multiLevelOfi: isL ? 9500 : -9500, bidNotional: isL ? 15000 : 4000, askNotional: isL ? 4000 : 15000, depthImbalance: isL ? 0.58 : -0.58 }
  };
}

function makeHarness({ nowRef, universeFn, streamFn, framesFn, contextFn, jevFn, onOrder }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r298-radar-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  writeConfig(root, {
    enabled: true, test: true, live: false, jevEnabled: true, commanderScan: true,
    committeeEnabled: false, geriCekilmeR: 0, marginQuote: 20, leverage: 15, maxPositions: 2, entryMode: 'MARKET'
  });
  let orderId = 100;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => nowRef.now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    credentialsReady: () => true,
    fetchUniverse: universeFn,
    fetchFrames: framesFn,
    fetchBook: async (sym) => {
      const s = streamFn(sym);
      const mid = s?.bid > 0 && s?.ask >= s.bid ? (s.bid + s.ask) / 2 : 100;
      return { bid: mid - 0.01, ask: mid + 0.01, bq: 5000, aq: 5000, receivedAt: nowRef.now, exchangeAt: nowRef.now - 20 };
    },
    streamSnapshotOf: streamFn,
    commanderMarket: contextFn,
    microstructureOf: async (_sym, side) => ({
      available: true, asOf: nowRef.now - 50, state: 'CONTINUATION_SUPPORT',
      l2DepthUsd: 45000, spreadBps: 2,
      flow30s: { buyRatio: side === 'LONG' ? 0.78 : 0.22, trades: 120 },
      flow120s: { buyRatio: side === 'LONG' ? 0.68 : 0.32, trades: 360 }
    }),
    derivativesOf: async () => ({ available: true, asOf: nowRef.now - 100, oi: { delta5mPct: 1.8 }, funding: { ratePct: 0.01, time: nowRef.now + 3600000 } }),
    symInfo: async (sym) => ({
      symbol: sym,
      filters: [
        { filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
        { filterType: 'PRICE_FILTER', tickSize: '0.01' },
        { filterType: 'MIN_NOTIONAL', notional: '5' }
      ]
    }),
    jevCommander: jevFn,
    transport: {
      async _fetchJson(_m, url, { params = {} } = {}) {
        if (url.endsWith('exchangeInfo')) {
          return { symbols: [{ symbol: params.symbol || 'TOP1USDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        }
        if (url.endsWith('leverage')) return { leverage: Number(params.leverage) || 15 };
        if (url.endsWith('order')) {
          orderId++;
          if (onOrder) onOrder({ orderId, params, at: nowRef.now });
          return { orderId, clientOrderId: params.newClientOrderId, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: '100' };
        }
        if (url.endsWith('positionRisk')) return [];
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: ++orderId }; }
    }
  });
  return { sp, root };
}

test('Task 1: scanTick preserves verified Top-3 arenaSignal (LONG & SHORT) into reviewWithCommander & JEV packet, blocks stale/duplicate, and prevents dual-path duplicate orders', async () => {
  // Position clock inside last 50s of 15m candle (msLeft15m = 50s < 75s): without realTimeTop3Override, reviewWithCommander skips with 15M_KAPANIS_BEKLENIYOR!
  const base15Close = Date.parse('2026-12-13T06:15:00Z') - 1;
  const nowRef = { now: base15Close - 50000 }; // 50s left in 15m candle
  let activeSide = 'LONG';
  let stale15m = false;
  const jevPackets = [];
  const orders = [];
  let jevDecision = 'WAIT';

  const universe = () => [{
    symbol: 'TOP1USDT', tier: 'TOP6', rank: 1,
    priceChangePercent: 42.5, highPrice: activeSide === 'LONG' ? 105 : 112, lowPrice: 70,
    lastPrice: 100, quoteVolume: 180e6
  }];
  const streamFn = (sym) => makeVacuumStream(sym, nowRef.now, 100, activeSide);
  const framesFn = async () => {
    const t = stale15m ? nowRef.now - 900000 : nowRef.now;
    return buildAllFrames(t, 100, activeSide === 'LONG' ? 1 : -1);
  };
  const contextFn = async (sym) => {
    const t = stale15m ? nowRef.now - 900000 : nowRef.now;
    return makeCommanderContext(sym, t, 100, activeSide === 'LONG' ? 'UP' : 'DOWN');
  };

  const { sp } = makeHarness({
    nowRef,
    universeFn: async () => universe(),
    streamFn,
    framesFn,
    contextFn,
    onOrder: (o) => orders.push(o),
    jevFn: async (req) => {
      jevPackets.push(req);
      if (jevDecision === 'APPROVE') {
        return {
          ok: true, called: true, decision: 'APPROVE', side: activeSide,
          p1R: 0.68, confidence: 0.66, forecasts: { LONG: activeSide === 'LONG' ? 0.68 : 0.2, SHORT: activeSide === 'SHORT' ? 0.68 : 0.2 },
          reason: 'FLOW', entryTrace: { requestId: 'req-' + jevPackets.length, status: 'REPLIED' }
        };
      }
      return {
        ok: true, called: true, decision: 'WAIT', side: null,
        forecasts: { LONG: 0.4, SHORT: 0.4 }, reason: 'WAIT_TEST',
        entryTrace: { requestId: 'req-' + jevPackets.length, status: 'REPLIED' }
      };
    }
  });

  // Activate top3ArenaState.lastTickAt without dispatching yet (commanderScan temporarily off for 1 tick)
  sp.setConfig({ commanderScan: false });
  await sp.top3ArenaTick();
  sp.setConfig({ commanderScan: true });

  // 1) Normal scanTick on LONG Top-3 trigger inside last 50s of 15m candle MUST carry arenaSignal & reach JEV (not drop to TOP3_SCAN_PRIORITY or 15M_KAPANIS_BEKLENIYOR)
  await sp.scanTick();
  assert.equal(jevPackets.length, 1, 'scanTick must deliver verified LONG Top-3 trigger to JEV inside last 50s of 15m candle');
  const pkt1 = jevPackets[0];
  assert.equal(pkt1.sym, 'TOP1USDT');
  assert.equal(pkt1.evidence.top3Arena.suggestedSide, 'LONG');
  assert.equal(pkt1.evidence.top3Arena.trigger, 'PULSE_VACUUM_LONG');
  assert.equal(pkt1.evidence.top3Arena.agent, 'TOP3_PULLBACK_CONTINUATION');
  assert.equal(pkt1.evidence.kartalGoz.symbol, 'TOP1USDT');
  assert.equal(pkt1.evidence.kartalGoz.canVeto, false);

  // 2) Immediate duplicate trigger via top3ArenaTick AND scanTick 3s later in same candle MUST NOT re-call JEV
  nowRef.now += 3000;
  await sp.top3ArenaTick();
  await sp.scanTick();
  assert.equal(jevPackets.length, 1, 'same trigger within duplicate window must not re-call JEV from either path');

  // 3) Same 15m candle, 50s later (>45s cooldown) with a NEW opposite SHORT trigger MUST re-enter JEV via scanTick
  // Move back inside same 15m candle safely: reset to earlier in same 15m candle + 50s progression
  const candleStart = base15Close - 900000 + 1;
  nowRef.now = candleStart + 300000;
  sp._test.top3ArenaState.lastTriggerBySym.clear();
  await sp.scanTick(); // first LONG review in this new 15m candle -> marks reviewedCandles
  const countAfterFirstInCandle = jevPackets.length;
  assert.equal(countAfterFirstInCandle, 2);

  // 50s later in the SAME 15m candle, market flips to verified SHORT trigger -> scanTick must override reviewedCandles and carry SHORT arenaSignal!
  nowRef.now += 50000;
  activeSide = 'SHORT';
  await sp.scanTick();
  assert.equal(jevPackets.length, 3, 'new verified SHORT trigger in same 15m candle must reach JEV via scanTick');
  assert.equal(jevPackets[2].evidence.top3Arena.suggestedSide, 'SHORT');
  assert.ok(jevPackets[2].plans.every(p => p.side === 'SHORT'));

  // 4) Closed 15m freshness rule preserved: stale 15m bars MUST block even with a fresh Top-3 trigger
  nowRef.now += 50000;
  stale15m = true;
  await sp.scanTick();
  assert.equal(jevPackets.length, 3, 'stale 15m closed candle must still block JEV even when Top-3 trigger is active');
  stale15m = false;

  // 5) Dual-path concurrency/back-to-back with JEV APPROVE: must open at most 1 order (zero duplicate calls/orders)
  nowRef.now += 95000;
  activeSide = 'LONG';
  jevDecision = 'APPROVE';
  await Promise.all([sp.top3ArenaTick(), sp.scanTick()]);
  assert.equal(jevPackets.length, 4, 'concurrent top3ArenaTick + scanTick must dispatch only 1 JEV call');
  assert.equal(orders.length, 1, 'concurrent top3ArenaTick + scanTick must place only 1 entry order');
});

test('Task 2: top3ArenaTick extraPool includes ALL ADAY rows (POTANSIYEL_TOP6, SHORT_WINDOW_SURGE, empty approach), deduplicates symbols, and preserves 76 threshold & Top-3 priority', async () => {
  const base15Close = Date.parse('2026-12-13T07:15:00Z') - 1;
  const nowRef = { now: base15Close - 180000 };

  for (const adayApproach of ['POTANSIYEL_TOP6', 'SHORT_WINDOW_SURGE', null]) {
    const jevCalls = [];
    const orders = [];
    // Include duplicate symbol entry in fetchUniverse to verify single-pass deduplication
    const uni = [
      { symbol: 'QUIET1USDT', tier: 'TOP6', rank: 1, priceChangePercent: 55, highPrice: 110, lowPrice: 70, lastPrice: 100, quoteVolume: 200e6 },
      { symbol: 'ADAYSURGEUSDT', tier: 'ADAY', rank: 9, approach: adayApproach, priceChangePercent: 6.4, highPrice: 104, lowPrice: 94, lastPrice: 100, quoteVolume: 90e6 },
      { symbol: 'ADAYSURGEUSDT', tier: 'ADAY', rank: 10, approach: adayApproach, priceChangePercent: 6.4, highPrice: 104, lowPrice: 94, lastPrice: 100, quoteVolume: 90e6 }
    ];
    const { sp } = makeHarness({
      nowRef,
      universeFn: async () => uni,
      streamFn: (sym) => sym === 'ADAYSURGEUSDT'
        ? makeVacuumStream(sym, nowRef.now, 100, 'LONG')
        : { symbol: sym, available: true, ageMs: 80, asOf: nowRef.now - 80, bid: 99.99, ask: 100.01, orderFlow: { windows: { '30s': { buyRatio: 0.5, sellRatio: 0.5, priceMoveBps: 1, trades: 20 } } } },
      framesFn: async () => buildAllFrames(nowRef.now, 100, 1),
      contextFn: async (sym) => makeCommanderContext(sym, nowRef.now, 100, 'UP'),
      onOrder: (o) => orders.push(o),
      jevFn: async (req) => {
        jevCalls.push(req);
        return {
          ok: true, called: true, decision: 'WAIT', side: null,
          forecasts: { LONG: 0.45, SHORT: 0.2 }, reason: 'JEV_FINAL_AUTHORITY',
          entryTrace: { requestId: 'req-aday', status: 'REPLIED' }
        };
      }
    });

    const res = await sp.top3ArenaTick();
    assert.equal(res.ok, true);
    assert.equal(jevCalls.length, 1, `ADAY with approach=${String(adayApproach)} must enter fast radar extraPool once and reach JEV`);
    assert.equal(jevCalls[0].sym, 'ADAYSURGEUSDT');
    assert.equal(jevCalls[0].evidence.radar.tier, 'ADAY');
    assert.equal(orders.length, 0, 'JEV WAIT decision must remain final authority (no order opened)');
  }
});

test('Task 1b: isVerifiedFreshArenaTrigger rejects missing, stale (>15s), future, untriggered, and wrong-symbol triggers', () => {
  const now = 1_700_000_000_000;
  const snap = makeVacuumStream('TOP1USDT', now, 100, 'LONG');
  const sig = evaluateTop3ArenaSignal({ sym: 'TOP1USDT', uRow: { rank: 1, chg24: 45 }, snap, now });
  assert.equal(sig.triggered, true);
  assert.equal(sig.sym, 'TOP1USDT');
  assert.equal(sig.at, now);
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', sig, now + 5000), true);
  assert.equal(isVerifiedFreshArenaTrigger('OTHERUSDT', sig, now + 1000), false, 'wrong symbol must never override');
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', sig, now + 15001), false, 'stale (>15s) trigger must never override');
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', sig, now - 1), false, 'future timestamp must never override');
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', { ...sig, triggered: false }, now), false);
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', { ...sig, side: null }, now), false);
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', { ...sig, agent: '' }, now), false);
  assert.equal(isVerifiedFreshArenaTrigger('TOP1USDT', { ...sig, trigger: null }, now), false);
});

test('Task 2b: Full radar matrix preserves Top 1-3 priority, Top-3 shortlist (.slice(0,3)), 76 score threshold, and maxPositions capacity across TOP6, all 7 ADAY labels, and VOLATIL', async () => {
  const base15Close = Date.parse('2026-12-13T08:15:00Z') - 1;
  const nowRef = { now: base15Close - 240000 };

  // Build 11 distinct rows covering TOP 1-3, TOP 4-6, all 7 ADAY label variants, and VOLATIL.
  // Top 1-3 are quiet; 5 extraPool candidates have active multi-sensor streams with distinct flow strengths so .slice(0,3) leaves 2 outside shortlist, and 1 of the top-3 shortlist scores <76 while top candidate reaches JEV.
  const rows = [
    { symbol: 'TOP1QUSDT', tier: 'TOP6', rank: 1, approach: 'TOP3_LIDER', priceChangePercent: 60, highPrice: 112, lowPrice: 70, lastPrice: 100, quoteVolume: 220e6, mode: 'quiet' },
    { symbol: 'TOP4BUSDT', tier: 'TOP6', rank: 4, approach: 'TOP6_LIDER', priceChangePercent: 25, highPrice: 108, lowPrice: 84, lastPrice: 100, quoteVolume: 150e6, mode: 'strong1' },
    { symbol: 'ADAY1USDT', tier: 'ADAY', rank: 7, approach: 'ERKEN_TOP3_ATESLEME', priceChangePercent: 8, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'quiet' },
    { symbol: 'ADAY2USDT', tier: 'ADAY', rank: 8, approach: 'SIKISMA_PATLAMA_ADAYI', priceChangePercent: 7.5, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'weakPulse' },
    { symbol: 'ADAY3USDT', tier: 'ADAY', rank: 9, approach: 'HIZLA_TIRMANIYOR', priceChangePercent: 7.0, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'sub76' },
    { symbol: 'ADAY4USDT', tier: 'ADAY', rank: 10, approach: 'TOP3_CANDIDATE', priceChangePercent: 6.8, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'rankOut4' },
    { symbol: 'ADAY5USDT', tier: 'ADAY', rank: 11, approach: 'POTANSIYEL_TOP6', priceChangePercent: 6.2, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'strong2' },
    { symbol: 'ADAY6USDT', tier: 'ADAY', rank: 12, approach: 'SHORT_WINDOW_SURGE', priceChangePercent: 5.9, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'strong3' },
    { symbol: 'ADAY7USDT', tier: 'ADAY', rank: 13, approach: null, priceChangePercent: 5.4, highPrice: 105, lowPrice: 95, lastPrice: 100, quoteVolume: 90e6, mode: 'rankOut5' },
    { symbol: 'VOL15USDT', tier: 'VOLATIL', rank: 15, approach: 'VOLATIL_FIRSAT', priceChangePercent: 11.2, highPrice: 108, lowPrice: 92, lastPrice: 100, quoteVolume: 110e6, mode: 'quiet' }
  ];
  const modeBySym = new Map(rows.map(r => [r.symbol, r.mode]));
  const jevDispatched = [];

  const { sp } = makeHarness({
    nowRef,
    universeFn: async () => rows,
    streamFn: (sym) => {
      const m = modeBySym.get(sym);
      if (m === 'strong1' || m === 'strong2' || m === 'strong3') return makeVacuumStream(sym, nowRef.now, 100, 'LONG');
      if (m === 'rankOut4' || m === 'rankOut5') {
        const s = makeVacuumStream(sym, nowRef.now, 100, 'LONG');
        s.orderFlow.windows['5s'].buyRatio = 0.66; s.orderFlow.windows['5s'].sellRatio = 0.34;
        s.orderFlow.windows['15s'].buyRatio = 0.64; s.orderFlow.windows['15s'].sellRatio = 0.36;
        s.orderFlow.windows['30s'].buyRatio = 0.62; s.orderFlow.windows['30s'].sellRatio = 0.38;
        s.orderFlow.tradeClock.fast.buyRatio = 0.64; s.orderFlow.tradeClock.fast.priceMoveBps = 11;
        s.level1Ofi.windows['5s'].normalizedOfi = 0.25; s.level1Ofi.windows['5s'].imbalance = 0.25;
        return s;
      }
      if (m === 'sub76') {
        // Enters extraPool via zVelocity >= 1.5 (zFast = 12/7 = 1.71), makes top-3 shortlist, but evaluateTop3ArenaSignal scores < 76 (rejected by 76 gate!)
        const s = makeVacuumStream(sym, nowRef.now, 100, 'LONG');
        s.orderFlow.windows['5s'].buyRatio = 0.54; s.orderFlow.windows['5s'].sellRatio = 0.46; s.orderFlow.windows['5s'].priceMoveBps = 5;
        s.orderFlow.windows['15s'].buyRatio = 0.54; s.orderFlow.windows['15s'].sellRatio = 0.46; s.orderFlow.windows['15s'].priceMoveBps = 7;
        s.orderFlow.windows['30s'].buyRatio = 0.58; s.orderFlow.windows['30s'].sellRatio = 0.42; s.orderFlow.windows['30s'].priceMoveBps = 9;
        s.orderFlow.tradeClock = { fast: { buyRatio: 0.56, sellRatio: 0.44, priceMoveBps: 12 }, noiseBps20: 7, intensityRatio: 1.3 };
        s.level1Ofi.windows['5s'] = { available: true, normalizedOfi: 0.12, imbalance: 0.12 };
        s.level1Ofi.windows['15s'] = { available: true, normalizedOfi: 0.10, imbalance: 0.10 };
        s.localL2.depthImbalance = 0.10; s.localL2.multiLevelOfi = 800;
        return s;
      }
      return { symbol: sym, available: true, ageMs: 80, asOf: nowRef.now - 80, bid: 99.99, ask: 100.01, orderFlow: { windows: { '30s': { buyRatio: 0.5, sellRatio: 0.5, priceMoveBps: 0, trades: 15 } } } };
    },
    framesFn: async () => buildAllFrames(nowRef.now, 100, 1),
    contextFn: async (sym) => makeCommanderContext(sym, nowRef.now, 100, 'UP'),
    jevFn: async (req) => {
      jevDispatched.push(req.sym);
      return { ok: true, called: true, decision: 'WAIT', forecasts: { LONG: 0.4, SHORT: 0.3 }, entryTrace: { requestId: 'req-m', status: 'REPLIED' } };
    }
  });

  // 1) One radar tick dispatches at most ONE candidate (`dispatched` stops loop; shortlist .slice(0,3) respected)
  const r1 = await sp.top3ArenaTick();
  assert.equal(r1.dispatched, 'TOP4BUSDT');
  assert.deepEqual(jevDispatched, ['TOP4BUSDT']);

  // 2) Next tick 3s later: TOP4BUSDT is on 45s trigger cooldown -> POTANSIYEL_TOP6 (ADAY5USDT) is dispatched next!
  nowRef.now += 3000;
  const r2 = await sp.top3ArenaTick();
  assert.equal(r2.dispatched, 'ADAY5USDT');

  // 3) Next tick 3s later: SHORT_WINDOW_SURGE (ADAY6USDT) is dispatched next!
  nowRef.now += 3000;
  const r3 = await sp.top3ArenaTick();
  assert.equal(r3.dispatched, 'ADAY6USDT');

  // 4) Top-3 priority preserved: if TOP1QUSDT becomes active, Top-3 loop wins BEFORE extraPool!
  nowRef.now += 3000;
  modeBySym.set('TOP1QUSDT', 'strong1');
  const r4 = await sp.top3ArenaTick();
  assert.equal(r4.dispatched, 'TOP1QUSDT');

  // 5) Capacity check: when maxPositions=1 and 1 lot is open, canDispatch=false blocks both Top-3 and extraPool
  sp.setConfig({ maxPositions: 1 });
  sp._test.lots.set('open-1', { id: 'open-1', sym: 'EXISTUSDT', status: 'OPEN', side: 'LONG', top3Arena: true });
  nowRef.now += 50000;
  const beforeCap = jevDispatched.length;
  const r5 = await sp.top3ArenaTick();
  assert.equal(r5.dispatched, null);
  assert.equal(jevDispatched.length, beforeCap, 'full capacity must prevent any radar JEV call');
});


test('R299 commander sends revalidated 1m and 3m with the current trigger or withholds a stale request', async () => {
  for (const outdated of [true, false]) {
    const nowRef = { now: Date.parse('2026-12-13T06:10:35Z') }, sent = [];
    const framesFn = async () => {
      const f = buildAllFrames(nowRef.now,100,1);
      f.requireShortFrames = true;
      for (const [tf,ms] of [['1m',60000],['3m',180000]]) {
        f[tf] = makeBars(nowRef.now,ms,72,100,0.01,0.14);
        f.observations[tf] = {requestAt:nowRef.now-300,observedAt:nowRef.now-50};
      }
      if (outdated) f['1m'].pop();
      return f;
    };
    const {sp} = makeHarness({nowRef,universeFn:async()=>[{symbol:'TOP1USDT',tier:'TOP6',rank:1,
      priceChangePercent:42.5,highPrice:105,lowPrice:70,lastPrice:100,quoteVolume:180e6}],
      streamFn:sym=>makeVacuumStream(sym,nowRef.now,100,'LONG'),framesFn,
      contextFn:async sym=>makeCommanderContext(sym,nowRef.now,100,'UP'),
      jevFn:async req=>{sent.push(req);return {ok:true,called:true,decision:'WAIT',reason:'EVIDENCE'};}});
    sp.setConfig({commanderScan:false}); await sp.top3ArenaTick();
    sp.setConfig({commanderScan:true}); await sp.scanTick();
    assert.equal(sent.length,outdated ? 0 : 1);
    if (outdated) continue;
    assert.equal(sent[0].evidence.top3Arena.suggestedSide,'LONG');
    for (const tf of ['1m','3m']) {
      const frame = sent[0].coreMarketPacket.timingFrames[tf];
      assert.equal(frame.fresh,true);
      assert.equal(frame.asOf,expectedFrameClose(tf,nowRef.now));
    }
  }
});

test('R341 rollover inside approved review: fresh JEV WAIT is final, exactly one recheck and zero orders',async()=>{
  const nowRef={now:Date.parse('2026-12-13T06:10:58Z')},sent=[],orders=[];
  const framesFn=async()=>{
    const f=buildAllFrames(nowRef.now,98.9,1);f.requireShortFrames=true;
    for(const [tf,ms] of [['1m',60000],['3m',180000]]){
      f[tf]=makeBars(nowRef.now,ms,72,100,0.01,0.14);
      f.observations[tf]={requestAt:nowRef.now-300,observedAt:nowRef.now-50};
    }
    return f;
  };
  const {sp}=makeHarness({nowRef,universeFn:async()=>[{symbol:'TOP1USDT',tier:'TOP6',rank:1,priceChangePercent:42.5,highPrice:105,lowPrice:70,lastPrice:100,quoteVolume:180e6}],
    streamFn:sym=>makeVacuumStream(sym,nowRef.now,100,'LONG'),framesFn,onOrder:o=>orders.push(o),
    contextFn:async sym=>makeCommanderContext(sym,nowRef.now,100,'UP'),
    jevFn:async req=>{
      assert.ok(req.plans.some(plan=>plan.side==="LONG"));sent.push(req);if(sent.length>1)return {ok:true,called:true,decision:'WAIT',reason:'EVIDENCE'};
      nowRef.now+=2500;
      return {ok:true,called:true,decision:'APPROVE',side:'LONG',p1R:.68,confidence:.66,forecasts:{LONG:.68,SHORT:.2},reason:'FLOW',entryTrace:{requestId:'r341-t1',status:'REPLIED'}};
    }});
  try{
    sp.setConfig({commanderScan:false});await sp.top3ArenaTick();
    sp.setConfig({commanderScan:true});await sp.scanTick();
    for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(orders.length,0);
    assert.equal(sent.length,2,JSON.stringify([sp.status().recentDecisions,sp.status().lastError,sp.status().telemetry.blocked]));
    assert.equal(sent[1].evidence.reviewSeven.refreshAfter,'SPARTACUS_REVIEW_NEW_CANDLE');
    assert.equal(sent[1].evidence.reviewSeven.frames['1m'].at-sent[0].evidence.reviewSeven.frames['1m'].at,60000);
  }finally{sp.stop()}
});
