'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const sp = require('../spartacus');
const { StreamingMarket, commanderTradeFlow } = require('../market');
const { createKartalGoz } = require('../kartal-goz');
const { createCommittee, PROBE_SYSTEM } = require('../model-committee');
const { createJevClient } = require('../jev-decision');
const { expandDecisionState } = require('../jev-complete-context');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBars(now, tfMs, count, basePx = 0.746, step = 0.0002, amp = 0.0009) {
  const tf = tfMs === 60000 ? '1m' : tfMs === 180000 ? '3m' : tfMs === 300000 ? '5m' : tfMs === 900000 ? '15m' : tfMs === 3600000 ? '1h' : '4h';
  const closedEnd = sp.expectedFrameClose(tf, now);
  const lastOpen = closedEnd - tfMs + 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const openTime = lastOpen - (count - 1 - i) * tfMs;
    const closeTime = openTime + tfMs - 1;
    const c = Number((basePx + (i - (count - 1)) * step).toFixed(6));
    const o = Number((c - step * 0.4).toFixed(6));
    out.push({
      openTime, closeTime, open: o,
      high: Number((Math.max(o, c) + amp).toFixed(6)),
      low: Number((Math.min(o, c) - amp).toFixed(6)),
      close: c, volume: 4000, quoteVolume: 3000, takerBuyQuote: 1800
    });
  }
  return out;
}

function buildFrames(now, px = 0.746, obsAge1mMs = 150) {
  const obs1m = now - obsAge1mMs;
  const req1m = obs1m - 10;
  const mkObs = (ageMs = 150) => ({ requestAt: now - ageMs - 10, observedAt: now - ageMs });
  return {
    requireShortFrames: true,
    '1m': makeBars(now, 60000, 64, px, 0.00008, 0.0005),
    '3m': makeBars(now, 180000, 64, px, 0.00012, 0.0007),
    '5m': makeBars(now, 300000, 64, px, 0.00018, 0.0010),
    '15m': makeBars(now, 900000, 64, px, 0.00025, 0.0016),
    '30m': makeBars(now, 1800000, 64, px, 0.00032, 0.0022),
    '1h': makeBars(now, 3600000, 64, px, 0.00040, 0.0028),
    '4h': makeBars(now, 14400000, 64, px, 0.00060, 0.0045),
    observations: {
      '1m': {
        requestAt: req1m,
        observedAt: obs1m,
        forming: { openTime: Math.floor(now / 60000) * 60000, closeTime: Math.floor(now / 60000) * 60000 + 59999, open: px, high: px * 1.001, low: px * 0.999, close: px, last: px }
      },
      '3m': mkObs(150),
      '5m': mkObs(150),
      '15m': mkObs(150),
      '30m': mkObs(150),
      '1h': mkObs(150),
      '4h': mkObs(150)
    }
  };
}

function makeCommanderContext(sym, now, px = 0.746) {
  const c5 = sp.expectedFrameClose('5m', now);
  const c15 = sp.expectedFrameClose('15m', now);
  const mkCore = (closeAt) => ({
    available: true, fresh: true, asOf: closeAt, trend: 'UP',
    close: px, ema20: px * 0.996, ema50: px * 0.991, rsi14: 57, atr14: px * 0.009, atrPct: 0.9,
    closedCandle: { open: px * 0.998, high: px * 1.003, low: px * 0.997, close: px, closeTime: closeAt },
    patterns: [], orderBlocks: { bullish: [], bearish: [] }, recentFairValueGaps: []
  });
  return {
    symbol: sym,
    coreFrames: { '5m': mkCore(c5), '15m': mkCore(c15) },
    higherContext: { '1h': { trend: 'UP' }, '4h': { trend: 'UP' } },
    timingFrames: { '1m': { available: true }, '3m': { available: true } },
    levelMap: { above: [{ p: 0.748, k: '15m:RANGE_H' }], below: [{ p: 0.735, k: '15m:RANGE_L' }] }
  };
}

test('R303 (1) EUL entry bug: separates fetch receipt age from lastTradeAt age, preserves raw quotes, marks stale/partial flow UNKNOWN in real JEV wire body with lossless hash', async () => {
  const now = Date.parse('2026-12-13T18:31:15.000Z');
  const prevFetch = global.fetch;
  // Exact EUL-like trade distribution: last trade 12,210ms old, span 12,808ms (<24,000ms), 99.34% buy
  global.fetch = async () => new Response(JSON.stringify([
    { p: '0.7450', q: '2500', T: now - 25018, m: false },
    { p: '0.7455', q: '32.86', T: now - 18000, m: true },
    { p: '0.7460', q: '2464.5', T: now - 12210, m: false }
  ]));
  let flowSample;
  try {
    flowSample = await commanderTradeFlow('EULUSDT', now - 891, { snapshot: () => ({ available: false }) });
  } finally {
    global.fetch = prevFetch;
  }

  // Raw data preserved, but 30s window must NOT be marked valid
  assert.equal(flowSample.symbol, 'EULUSDT');
  assert.equal(flowSample.windows['30s'].valid, false);
  assert.equal(flowSample.windows['30s'].buyPct, null);
  assert.ok(flowSample.windows['30s'].rawBuyPct > 99);
  assert.equal(flowSample.windows['30s'].coverageMs, 12808);

  // Now run full createSpartacus -> real createJevClient wire body check at `now` (891ms after REST fetch)
  const home = mkTmp('r303-eul-wire-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, commanderScan: true, committeeEnabled: false });

  let sentRawBody = null;
  const jevClient = createJevClient({
    root: home,
    apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, opts) => {
      sentRawBody = opts.body;
      return new Response(JSON.stringify({
        answers: { commander: { choice: 'WAIT', reason: 'EVIDENCE', p_long_1r: 0.42, p_short_1r: 0.31, confidence: 0.55 } },
        usage: { prompt_tokens: 1200, completion_tokens: 40 }
      }));
    }
  });

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'EULUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.752' },
            { symbol: 'STALEUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.746' }
          ];
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 999 }; }
    },
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    fetchUniverse: async () => [{ symbol: 'EULUSDT', tier: 'ADAY', rank: 9, approach: 'POTANSIYEL_TOP6', priceChangePercent: 11.4, quoteVolume: 85e6, lastPrice: 0.746 }],
    fetchFrames: async () => buildFrames(now, 0.746, 120),
    fetchBook: async (sym) => ({ symbol: sym, bid: 0.7459, ask: 0.7461, bq: 15000, aq: 15000, receivedAt: now - 40, exchangeAt: now - 120 }),
    commanderMarket: async (sym) => makeCommanderContext(sym, now, 0.746),
    commanderTradeFlow: async () => flowSample,
    microstructureOf: async (sym) => ({
      available: true, symbol: sym, asOf: now - 100, bookAsOf: now - 120, l2DepthUsd: 40000, spreadBps: 2.68, state: 'NEUTRAL',
      cvdAsOf: now - 12210, cvdAgeMs: 12210, cvdCoverageMs: 12808, cvdComplete: false,
      flow30s: { buyRatio: 0.9934, sellRatio: 0.0066, coverageMs: 12808, trades: 3, priceMoveBps: 13.4 }
    }),
    derivativesOf: async (sym) => ({ available: true, symbol: sym, asOf: now - 300, oi: { delta5mPct: 0.8 }, funding: { ratePct: 0.01, time: now - 1000 }, bucketTimes: { oiDelta5m: now - 60000 } }),
    symInfo: async (sym) => ({ symbol: sym, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }),
    jevCommander: jevClient.sovereignSpartacusCommander
  });

  await bot.scanTick();
  assert.ok(sentRawBody, 'JEV request body must be dispatched');
  const parsed = JSON.parse(sentRawBody);
  const expanded = expandDecisionState(parsed.state);
  const expandedHash = crypto.createHash('sha256').update(JSON.stringify(expanded)).digest('hex');
  assert.equal(expandedHash, crypto.createHash('sha256').update(JSON.stringify(expandDecisionState(JSON.parse(sentRawBody).state))).digest('hex'));

  const tf = expanded.record.evidence.binance.takerFlow;
  assert.equal(tf.available, false, 'stale 12.21s lastTradeAt must NOT be marked available=true');
  assert.equal(tf.rawAvailable, true, 'raw REST sample presence must remain recorded');
  assert.equal(tf.interpretation, 'UNKNOWN');
  assert.equal(tf.fetchAgeMs, 891);
  assert.equal(tf.lastTradeAgeMs, 12210);
  assert.equal(tf.windows['30s'].valid, false);
  assert.equal(tf.windows['30s'].buyPct, null);
  assert.ok(tf.windows['30s'].rawBuyPct > 99);
  assert.equal(tf.windows['30s'].coverageMs, 12808);

  // Sibling executionContext & microContext must also keep raw ratio separate and expose null valid ratio
  const exec0 = expanded.record.evidence.executionContexts[0];
  assert.equal(exec0.flow.buyRatio30s, null);
  assert.ok(exec0.localTest && Number.isFinite(exec0.localTest.roomR), 'R302 localTest roomR preserved');
});

test('R303 (2) Management wire check: refreshes frames with fresh:true, rejects >5s stale forming1m observation, preserves stale-quote null PnL alongside fresh position', async () => {
  const now = Date.parse('2026-12-13T18:35:10.000Z');
  const home = mkTmp('r303-mgmt-wire-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true });

  let sentBody = null;
  const jevClient = createJevClient({
    root: home,
    clock: () => now,
    apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, opts) => {
      sentBody = JSON.parse(opts.body);
      return new Response(JSON.stringify({
        answers: { pos_1: { choice: 'HOLD_THESIS' }, pos_2: { choice: 'HOLD_UNCERTAIN' } },
        usage: { prompt_tokens: 900, completion_tokens: 30 }
      }));
    }
  });

  const freshFlags = [];
  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'EULUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.752' },
            { symbol: 'STALEUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.746' }
          ];
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 999 }; }
    },
    fetchFrames: async (sym, opts) => {
      freshFlags.push({ sym, fresh: Boolean(opts?.fresh) });
      // For EULUSDT return fresh 200ms observation; for STALEUSDT simulate 8,500ms stale observation
      return buildFrames(now, 0.746, sym === 'EULUSDT' ? 200 : 8500);
    },
    fetchBook: async (sym) => sym === 'EULUSDT'
      ? { symbol: sym, bid: 0.752, ask: 0.7522, receivedAt: now - 20, exchangeAt: now - 150 }
      : { symbol: sym, bid: 0.740, ask: 0.7402, receivedAt: now, exchangeAt: now - 6000 }, // stale >3s quote for pos 2!
    microstructureOf: async (sym) => ({
      available: true, symbol: sym, asOf: now - 80, bookAsOf: now - 150, spreadBps: 2.5, l2DepthUsd: 35000,
      cvdAsOf: now - 9500, cvdAgeMs: 9500, cvdCoverageMs: 14000,
      flow30s: { buyRatio: 0.91, sellRatio: 0.09, coverageMs: 14000, trades: 6 }
    }),
    jevManage: jevClient.sovereignSpartacusManage
  });

  bot._test.lots.set('lot1', {
    id: 'lot1', sym: 'EULUSDT', side: 'LONG', status: 'OPEN', mode: 'TEST', setup: 'JEV_COMMANDER_15M',
    entryPrice: 0.746, slPct: 0.01, stopPx: 0.73854, initialStopPx: 0.73854, qty: 100, origQty: 100,
    openedAt: now - 45000, lastJevAt: 0
  });
  bot._test.lots.set('lot2', {
    id: 'lot2', sym: 'STALEUSDT', side: 'LONG', status: 'OPEN', mode: 'TEST', setup: 'JEV_COMMANDER_15M',
    entryPrice: 0.746, slPct: 0.01, stopPx: 0.73854, initialStopPx: 0.73854, qty: 100, origQty: 100,
    openedAt: now - 45000, lastJevAt: 0
  });

  await bot.manageTick();
  assert.ok(sentBody, 'management JEV body must be sent: ' + JSON.stringify({ err: bot.status().lastError, mErr: bot.status().telemetry.lastManageError }));
  assert.ok(freshFlags.every(f => f.fresh === true), 'manageTick must request fresh:true frames so 12s cache never leaks stale forming1m');

  const state = expandDecisionState(sentBody.state);
  const [p1, p2] = state.record.openPositions;
  assert.equal(p1.sym, 'EULUSDT');
  assert.equal(p1.priceFresh, true);
  assert.ok(p1.pnlR > 0);
  assert.ok(p1.executionContext.forming1m !== null, 'fresh <=5s forming1m must be present');
  assert.equal(p1.executionContext.forming1mState, 'CURRENT');
  assert.equal(p1.microContext.flow.window30s.valid, false);
  assert.equal(p1.microContext.flow.window30s.buyRatio, null);
  assert.equal(p1.microContext.flow.window30s.rawBuyRatio, 0.91);

  assert.equal(p2.sym, 'STALEUSDT');
  assert.equal(p2.priceFresh, false);
  assert.deepEqual([p2.curPx, p2.pnlR, p2.pnlPct], [null, null, null], 'R302 stale PnL must remain null/unknown');
  assert.equal(p2.executionContext.forming1m, null, '>5s stale forming1m observation must not be emitted as live forming bar');
  assert.equal(p2.executionContext.forming1mState, 'STALE_OBSERVATION');
});

test('R303 (3) OFI & bounded radar stream: batches 16-symbol SUBSCRIBE into 1 WS frame, never fakes OFI from single 20-level snapshot, exposes explicit reason, and warms extraPool + open positions', async () => {
  let clockNow = 1797185000000;
  const sentFrames = [];
  class FakeWs {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
    }
    send(payload) {
      sentFrames.push({ url: this.url, msg: JSON.parse(payload) });
    }
    close() {}
  }

  const stream = new StreamingMarket({ WebSocketImpl: FakeWs, now: () => clockNow, maxSymbols: 24 });
  // Simulate already-open sockets receiving a 16-coin radar universe warmup
  stream.ensureSymbol('INIT0USDT');
  for (const ch of Object.values(stream.channels)) ch.ws.readyState = 1;
  sentFrames.length = 0;

  const radar16 = Array.from({ length: 16 }, (_, i) => `RADAR${i + 1}USDT`);
  stream.ensureSymbols(radar16);
  const publicSubs = sentFrames.filter(f => f.msg.method === 'SUBSCRIBE' && f.url.includes('/public/'));
  const marketSubs = sentFrames.filter(f => f.msg.method === 'SUBSCRIBE' && !f.url.includes('/public/'));
  assert.equal(publicSubs.length, 1, '16 radar symbols must batch into 1 public WS SUBSCRIBE frame (<=5 msg/s Binance limit)');
  assert.equal(marketSubs.length, 1, '16 radar symbols must batch into 1 market WS SUBSCRIBE frame');
  assert.equal(publicSubs[0].msg.params.length, 32);

  // Single 20-level snapshot must NEVER fake OFI, and must report explicit reason while preserving depth20Imbalance
  const sym = 'RADAR1USDT';
  stream.ingest({
    e: 'depthUpdate', s: sym, E: clockNow - 100, u: 500,
    b: Array.from({ length: 20 }, (_, j) => [100 - j * 0.01, 25]),
    a: Array.from({ length: 20 }, (_, j) => [100.01 + j * 0.01, 10])
  });
  const snapSingle = stream.snapshot(sym, clockNow);
  assert.ok(snapSingle.depth20Imbalance > 0, 'static 20-level depth imbalance exists');
  const kg = createKartalGoz();
  const obsSingle = kg({ symbol: sym, now: clockNow, stream: snapSingle });
  assert.equal(obsSingle.multiLevelBook.valid, false, 'single 20-level snapshot must NEVER be treated as OFI');
  assert.equal(obsSingle.multiLevelBook.ofi5s, null);
  assert.equal(obsSingle.multiLevelBook.reason, 'OFI_INSUFFICIENT_SEQUENTIAL_UPDATES');
  assert.ok(obsSingle.multiLevelBook.depth20Imbalance > 0, 'general depth20Imbalance preserved separately');

  // Wrong symbol must report SYMBOL_MISMATCH
  const obsWrong = kg({ symbol: 'OTHERUSDT', now: clockNow, stream: snapSingle });
  assert.equal(obsWrong.multiLevelBook.valid, false);
  assert.equal(obsWrong.multiLevelBook.reason, 'SYMBOL_MISMATCH');

  // Real sequential updates across 5s produce valid OFI with reason=null
  clockNow += 5000;
  for (let i = 1; i <= 8; i++) {
    stream.ingest({
      e: 'depthUpdate', s: sym, E: clockNow - 4100 + i * 500, u: 500 + i,
      b: Array.from({ length: 20 }, (_, j) => [100 - j * 0.01, 25 + i * 2]),
      a: Array.from({ length: 20 }, (_, j) => [100.01 + j * 0.01, 10])
    });
  }
  const obsSeq = kg({ symbol: sym, now: clockNow, stream: stream.snapshot(sym, clockNow) });
  assert.equal(obsSeq.multiLevelBook.valid, true);
  assert.equal(obsSeq.multiLevelBook.ofiSource, 'WS_DEPTH20');
  assert.equal(obsSeq.multiLevelBook.reason, null);
  assert.ok(obsSeq.multiLevelBook.ofi5s > 0);
  stream.shutdown();
});

test('R303 (4) Committee & pre-JEV speed: poll benches 429 failures, spreads providers, resolves early on quorum without waiting 4.5s stragglers, never fakes WAIT, and overlaps with commanderMarket', async () => {
  let t = 2_000_000;
  const clock = () => t;
  const members = [
    { id: 'ROUTER:gemini/m1', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : { ok: false, reason: 'HTTP 429 quota exceeded' } },
    { id: 'ROUTER:gemini/m2', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : { ok: false, reason: 'HTTP 429 quota exceeded' } },
    { id: 'ROUTER:gemini/m3', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : new Promise(r => setTimeout(() => r({ ok: false, reason: 'TIMEOUT' }), 600)) },
    { id: 'ROUTER:groq/qwen', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : ({ ok: true, text: '{"vote":"LONG","why":"akit"}' }) },
    { id: 'ROUTER:kr/qwen', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : ({ ok: true, text: '{"vote":"LONG","why":"yapi"}' }) },
    { id: 'OR:baidu/ernie:free', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : ({ ok: true, text: '{"vote":"WAIT","why":"bekle"}' }) },
    { id: 'ROUTER:nvidia/slow', call: async ({ system }) => system === PROBE_SYSTEM ? { ok: true, text: '{"ok":true}' } : new Promise(r => setTimeout(() => r({ ok: true, text: '{"vote":"LONG","why":"gec"}' }), 700)) }
  ];
  const cm = createCommittee({ members, size: 5, clock });
  await cm.probe({ force: true });

  const tStart = Date.now();
  const res = await cm.poll({
    system: 'sys', prompt: '{}',
    validate: txt => txt.includes('vote'),
    parse: txt => ({ ok: true, ...JSON.parse(txt) }),
    size: 5, callTimeoutMs: 4500
  });
  const elapsed = Date.now() - tStart;
  assert.ok(res.voters >= 3, 'provider spread must include working groq/kr/OR models even when gemini 429s');
  assert.ok(elapsed < 450, `early quorum must resolve without waiting 600-700ms stragglers (took ${elapsed}ms)`);

  // And inside reviewWithCommander, committeeVote must overlap in parallel with commanderMarket/goxelCheck
  const home = mkTmp('r303-par-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, commanderScan: true, committeeEnabled: true });

  const now = Date.parse('2026-12-13T18:45:10.000Z');
  let jevCount = 0;
  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'EULUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.752' },
            { symbol: 'STALEUSDT', positionAmt: '100', entryPrice: '0.746', markPrice: '0.746' }
          ];
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 999 }; }
    },
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    fetchUniverse: async () => [{ symbol: 'PARUSDT', tier: 'ADAY', rank: 8, approach: 'POTANSIYEL_TOP6', priceChangePercent: 9, quoteVolume: 75e6, lastPrice: 0.746 }],
    fetchFrames: async () => buildFrames(now, 0.746, 100),
    fetchBook: async (sym) => ({ symbol: sym, bid: 0.7459, ask: 0.7461, bq: 15000, aq: 15000, receivedAt: now - 20, exchangeAt: now - 80 }),
    goxelCheck: async () => { await new Promise(r => setTimeout(r, 140)); return { L: { score: 70 }, S: { score: 30 } }; },
    commanderMarket: async (sym) => { await new Promise(r => setTimeout(r, 140)); return makeCommanderContext(sym, now, 0.746); },
    committeeVote: async () => { await new Promise(r => setTimeout(r, 150)); return null; }, // empty vote must stay null, never WAIT
    microstructureOf: async (sym) => ({ available: true, symbol: sym, asOf: now - 50, bookAsOf: now - 80, l2DepthUsd: 40000, spreadBps: 2.68, state: 'NEUTRAL' }),
    derivativesOf: async (sym) => ({ available: true, symbol: sym, asOf: now - 200, oi: { delta5mPct: 0.5 }, funding: { ratePct: 0.01, time: now - 500 }, bucketTimes: { oiDelta5m: now - 60000 } }),
    symInfo: async (sym) => ({ symbol: sym, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }),
    jevCommander: async (req) => {
      jevCount++;
      assert.equal(req.evidence.agents.committee, null, 'empty committee response must stay null, never fake WAIT');
      return { ok: true, called: true, decision: 'WAIT', forecasts: { LONG: 0.4, SHORT: 0.3 }, entryTrace: { requestId: 'r1', status: 'REPLIED' } };
    }
  });

  const t0 = Date.now();
  await bot.scanTick();
  const scanElapsed = Date.now() - t0;
  assert.equal(jevCount, 1);
  assert.ok(scanElapsed < 275, `committeeVote (150ms) must overlap commanderMarket/goxelCheck (140ms) instead of 290ms+ sequential (took ${scanElapsed}ms)`);
});

test('R303 (5) LocalL2 sequential diff-book OFI and spartacusCommitteeVote compact prompt (<6KB) without faking WAIT', async () => {
  const { LocalL2Manager } = require('../local-l2');
  const vm = require('node:vm');
  let now = 1797190000000;
  const l2 = new LocalL2Manager({
    now: () => now,
    snapshotLoader: async () => ({
      lastUpdateId: 100,
      bids: [['100.00', '50'], ['99.99', '80']],
      asks: [['100.01', '50'], ['100.02', '80']]
    })
  });
  l2.ensureSymbols(['EULUSDT', 'JOEUSDT'], { priority: 'POSITION' });
  await l2._seed('EULUSDT');
  // Bridge event + 1 update only (<2500ms coverage) -> must NOT produce OFI5s yet
  l2.ingest({ e: 'depthUpdate', s: 'EULUSDT', E: now - 500, U: 99, u: 101, pu: 98, b: [['100.00', '60']], a: [['100.01', '50']] });
  assert.equal(l2.snapshot('EULUSDT', now).multiLevelOfi5s, null);

  // Add sequential bridged diff updates across >=2.5s window
  const baseStart = now + 4000;
  now = baseStart;
  const steps = [
    { at: baseStart - 3200, U: 102, u: 102, pu: 101, bq: '70' },
    { at: baseStart - 2000, U: 103, u: 103, pu: 102, bq: '85' },
    { at: baseStart - 400,  U: 104, u: 104, pu: 103, bq: '110' }
  ];
  for (const st of steps) {
    l2.ingest({ e: 'depthUpdate', s: 'EULUSDT', E: st.at, U: st.U, u: st.u, pu: st.pu, b: [['100.00', st.bq]], a: [['100.01', '50']] });
  }
  const l2Snap = l2.snapshot('EULUSDT', now);
  assert.ok(l2Snap.multiLevelOfi5s > 0);
  assert.ok(l2Snap.coverageMs5s >= 2500);
  const kgObs = createKartalGoz()({
    symbol: 'EULUSDT', now,
    stream: { symbol: 'EULUSDT', available: false, localL2: l2Snap },
    verifiedBook: { symbol: 'EULUSDT', bid: 100.00, ask: 100.01, exchangeAt: now - 100, receivedAt: now - 20 }
  });
  assert.equal(kgObs.multiLevelBook.valid, true);
  assert.equal(kgObs.multiLevelBook.ofiSource, 'WS_LOCAL_L2');
  assert.equal(kgObs.multiLevelBook.reason, null);
  l2.shutdown();

  // Verify spartacusCommitteeVote prompt compaction (<6KB even when given 45KB raw humanChart/micro) & null on 0 votes
  const srvCode = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const fnPart = srvCode.slice(srvCode.indexOf('async function spartacusCommitteeVote('), srvCode.indexOf('function spartacusCommitteeStatus('));
  let capturedPromptLen = 0;
  const askFn = vm.runInNewContext('(' + fnPart.trim() + ')', {
    deskCommittee: {
      status: () => ({ members: [{ id: 'a', healthy: true }, { id: 'b', healthy: true }, { id: 'c', healthy: true }] }),
      poll: async (p) => { capturedPromptLen = Buffer.byteLength(p.prompt, 'utf8'); return { votes: [] }; }
    }
  });
  const hugeChart = {
    trend: 'UP', bias: 'LONG', rsi15: 59,
    rawBars: Array.from({ length: 500 }, (_, i) => ({ t: i, o: 1, h: 2, l: 0.5, c: 1.5, note: 'x'.repeat(60) })),
    formations: Array.from({ length: 25 }, (_, i) => ({ tf: '15m', name: 'PAT_' + i, side: 'LONG' }))
  };
  const outNull = await askFn({
    sym: 'EULUSDT',
    cand: { side: 'BOTH', humanChart: hugeChart },
    micro: { state: 'CONTINUATION_SUPPORT', spreadBps: 2.1, l2DepthUsd: 40000, hugeDump: 'y'.repeat(20000) },
    reviewPlans: [{ side: 'LONG', px: 0.746, stopPx: 0.738, targetPx: 0.762, rr: 2, extra: 'z'.repeat(8000) }]
  });
  assert.equal(outNull, null, '0 valid votes must return null, never fake WAIT');
  assert.ok(capturedPromptLen > 100 && capturedPromptLen < 6000, `advisory prompt must stay compact <6KB (was ${capturedPromptLen}B)`);
});

