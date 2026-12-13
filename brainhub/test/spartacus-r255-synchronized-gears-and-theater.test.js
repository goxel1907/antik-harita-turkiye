'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  createSpartacus, writeConfig, scoreEarlyTop3Ignition,
  buildTop3ArenaPlans, buildCommanderPlans, computeAdaptiveProfitGuard,
  normalizeConfig, DEFAULT_CFG
} = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, base = 100, step = 0.08, spread = 0.35, lastSpread = null) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const mid = base + i * step;
    const sp = i === count - 1 && lastSpread != null ? lastSpread : spread;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: mid, high: mid + sp, low: mid - sp * 0.5, close: mid + step * 0.6,
      volume: 2000, quoteVolume: 200000, takerBuyQuote: 125000
    };
  });
}

test('R2544.255 server spartacusFetchFrames pulls 1m klines, buildTop3ArenaPlans drops raw 15M_CANDLE, and empty-plan skips JEV/committee at 0ms', async () => {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(srvSrc.includes("wantTfs=['1m','3m','5m','15m']") && srvSrc.includes("upper=['30m','1h','4h']") && srvSrc.includes('wantTfs.push(tf)'), 'refresh short frames and stale upper frames');

  const now = Date.parse('2026-12-06T00:10:00Z');
  // Wide 5m and 15m (>2.5%), NO 1m bars -> buildTop3ArenaPlans MUST return [] instead of falling back to 15M_CANDLE!
  const wide5 = makeCandles(now, 300000, 64, 100, 0.02, 3.2);
  const wide15 = makeCandles(now, 900000, 64, 100, 0.02, 1.8);
  const emptyPlans = buildTop3ArenaPlans({
    sym: 'STRKUSDT', frames: { '5m': wide5, '15m': wide15 },
    book: { bid: 101.2, ask: 101.22, bq: 500, aq: 500 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 15, entryMode: 'MARKET' }),
    uRow: { rank: 1, chg24: 75, highPrice: 103, lowPrice: 60 }, now
  });
  assert.equal(emptyPlans.length, 0, 'no structural 1m/5m/OB geometry -> must NOT invent 15M_CANDLE stop');

  // Same frames WITH 1m bars: unlocks tight 1M_VURKAC_SWING even when 5m/15m are wide
  const bars1m = makeCandles(now, 60000, 30, 101.0, 0.01, 0.25);
  const with1m = buildTop3ArenaPlans({
    sym: 'STRKUSDT', frames: { '1m': bars1m, '5m': wide5, '15m': wide15 },
    book: { bid: 101.2, ask: 101.22, bq: 500, aq: 500 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 15, entryMode: 'MARKET' }),
    uRow: { rank: 1, chg24: 75, highPrice: 103, lowPrice: 60 }, now
  });
  assert.ok(with1m.length >= 1 && with1m[0].stopBasis === '1M_VURKAC_SWING');

  // top3ArenaTick with empty plans (wide >3.5% bars, no 1m) MUST NOT invoke jevCommander or committeeVote!
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r255-nojam-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: true, test: true, live: false, committeeEnabled: true, marginQuote: 15, leverage: 15 });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let jevCalled = 0, commCalled = 0, snapBuy = 0.72;
  const veryWide5 = makeCandles(now, 300000, 64, 100, 0.02, 6.2);
  const veryWide15 = makeCandles(now, 900000, 64, 100, 0.02, 5.5);
  const framesWide = { '5m': veryWide5, '15m': veryWide15, '1h': makeCandles(now, 3600000, 64, 100, 0.05, 1.0), '4h': makeCandles(now, 14400000, 64, 100, 0.05, 1.5) };
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 200e6, priceChangePercent: 75 }],
    fetchFrames: async () => framesWide,
    fetchBook: async () => ({ bid: 101.2, ask: 101.22, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 50 }),
    streamSnapshotOf: () => ({ available: true, ageMs: 100, bid: 101.2, ask: 101.22, orderFlow: { windows: { '30s': { buyRatio: snapBuy, sellRatio: 1 - snapBuy, priceMoveBps: snapBuy > 0.6 ? 25 : 2, trades: 90 } }, tradeClock: { fast: { buyRatio: snapBuy, priceMoveBps: 12 }, noiseBps20: 5, intensityRatio: 2.0 } } }),
    committeeVote: async () => { commCalled++; return { majority: 'WAIT', voters: 5 }; },
    jevCommander: async () => { jevCalled++; return { ok: true, decision: 'WAIT' }; }
  });
  await sp.top3ArenaTick();
  assert.equal(jevCalled, 0, 'empty Top-3 plans must exit before wasting a JEV call');
  assert.equal(commCalled, 0, 'empty Top-3 plans must exit before polling committee models');

  // scanTick when top3ArenaTick is active (lastTickAt != null) & agent not triggered skips blind agent:null Top-3 scans
  snapBuy = 0.50;
  await sp.scanTick();
  assert.equal(jevCalled, 0);
  assert.equal(sp.status().universe[0].skipReason, 'TOP3_AJAN_BEKLENIYOR');
});

test('R2544.255 stops POWERUSDT TRAP_RISK_ELEVATED, XLMUSDT 5m+15m UP short, UNI/ARB rank-50 dinosaurs & unlocks +1.05R profit ratchet', async () => {
  const now = Date.parse('2026-12-06T00:25:00Z');
  // 1) Dinosaur filter rejects +1.89% UNIUSDT / +2.29% ARBUSDT
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'UNIUSDT', priceChangePercent: '1.89', lastPrice: '10', highPrice: '10.1', lowPrice: '9.8' } }).eligible, false);
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'ARBUSDT', priceChangePercent: '2.29', lastPrice: '1.2', highPrice: '1.22', lowPrice: '1.15' } }).eligible, false);
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'LAGGARDUSDT', priceChangePercent: '4.1', lastPrice: '1.2', highPrice: '1.21', lowPrice: '1.1' }, histRows: [{ rank: 52, px: 1.18, qv: 15e6 }, { rank: 50, px: 1.20, qv: 16e6 }] }).eligible, false);

  // 2) buildCommanderPlans: early-ignition candidate is LONG-only and Standard prefers 5M_SWING_3BAR over 15M_CANDLE when 5m is fresh
  const k5 = makeCandles(now, 300000, 64, 100, 0.12, 0.28);
  const k15 = makeCandles(now, 900000, 64, 100, 0.15, 0.35);
  const blockedEarly = {};
  const earlyPlans = buildCommanderPlans({
    sym: 'NEWCOINUSDT', frames: { '5m': k5, '15m': k15 },
    book: { bid: 109.5, ask: 109.52, bq: 500, aq: 500 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 15, maxStopPct: 0.035 }),
    uRow: { approach: 'ERKEN_TOP3_ATESLEME' }, now, blocked: blockedEarly
  });
  assert.equal(blockedEarly.SHORT, 'EARLY_IGNITION_LONG_ONLY');
  if (earlyPlans.length) assert.notEqual(earlyPlans[0].stopBasis, '15M_CANDLE');

  // 3) POWERUSDT replay: TRAP_RISK_ELEVATED blocks execution with SPARTACUS_MICRO_TRAP_RISK
  const framesUp = { '5m': k5, '15m': k15, '1h': makeCandles(now, 3600000, 64, 100, 0.12, 0.5), '4h': makeCandles(now, 14400000, 64, 100, 0.12, 0.7) };
  const analysesUp = Object.fromEntries(Object.entries(framesUp).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxUp = k15.at(-1).close;
  const rootTrap = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r255-trap-'));
  writeConfig(rootTrap, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });
  let trapOrders = 0;
  const spTrap = createSpartacus({
    root: rootTrap, dataDir: path.join(rootTrap, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'POWERUSDT', tier: 'TOP6', rank: 3, quoteVolume: 120e6, priceChangePercent: 56 }],
    fetchFrames: async () => framesUp,
    fetchBook: async () => ({ bid: pxUp, ask: pxUp * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.2 } }),
    microstructureOf: async () => ({ available: true, state: 'TRAP_RISK_ELEVATED', trapReason: 'ASK_WALL_ABSORPTION', l2DepthUsd: 40000 }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 9700, sellQuote: 5500, deltaQuote: 4200, buyPct: 63.9, trades: 149 }, '120s': { buyQuote: 35000, sellQuote: 23000, deltaQuote: 12000, buyPct: 60.8, trades: 518 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesUp, livePrice: pxUp, microstructure: { available: true } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.56, confidence: 0.52, reason: 'FLOW' }),
    transport: { _fetchJson: async (_m, ep) => { if (ep === '/fapi/v1/order') trapOrders++; return {}; } }
  });
  await spTrap.scanTick();
  assert.equal(trapOrders, 0);
  assert.equal(spTrap.status().telemetry.blocked.SPARTACUS_MICRO_TRAP_RISK, 1);

  // 4) XLMUSDT replay: 5m=UP and 15m=UP (even if 1h=MIXED / 4h=DOWN) blocks SHORT via shortIntoRocket
  const rootXlm = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r255-xlm-'));
  writeConfig(rootXlm, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });
  const k5Xlm = makeCandles(now, 300000, 64, 101.9, 0.12, 0.28); // aligned close ~109.53 == pxUp
  const framesXlm = { '5m': k5Xlm, '15m': k15, '1h': makeCandles(now, 3600000, 64, 100, 0, 0.5), '4h': makeCandles(now, 14400000, 64, 120, -0.1, 0.7) };
  const analysesXlm = Object.fromEntries(Object.entries(framesXlm).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const spXlm = createSpartacus({
    root: rootXlm, dataDir: path.join(rootXlm, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'XLMUSDT', tier: 'ADAY', rank: 18, quoteVolume: 80e6, priceChangePercent: 9.0 }],
    fetchFrames: async () => framesXlm,
    fetchBook: async () => ({ bid: pxUp, ask: pxUp * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.1 } }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 40000 }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 12000, sellQuote: 20000, deltaQuote: -8000, buyPct: 37.5, trades: 90 }, '120s': { buyQuote: 50000, sellQuote: 52000, deltaQuote: -2000, buyPct: 49, trades: 300 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesXlm, livePrice: pxUp, microstructure: { available: true } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.58, confidence: 0.67, reason: 'STRUCTURE' })
  });
  await spXlm.scanTick();
  assert.equal(spXlm.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);

  // 5) +1.05R profit ratchet bridges +0.78R..+1.50R dead zone (locks >=32% of peak gain below 22% ROI!)
  const pgRatchet = computeAdaptiveProfitGuard({ lot: { slPct: 0.013, bestPct: 0.015, curPct: 0.014, leverage: 10 }, runtime: null, snap: null, now });
  assert.equal(pgRatchet.minRetainFrac, 0.32);

  // 6) Top-3 Pullback / Zone Structure chooses maker-first SMART_LIMIT
  const rootMaker = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r255-maker-'));
  writeConfig(rootMaker, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });
  const framesDown = {
    '1m': makeCandles(now, 60000, 30, 101.45, -0.05, 0.18),
    '5m': makeCandles(now, 300000, 64, 106.30, -0.10, 0.28),
    '15m': makeCandles(now, 900000, 64, 109.45, -0.15, 0.38),
    '1h': makeCandles(now, 3600000, 64, 112.60, -0.20, 0.55),
    '4h': makeCandles(now, 14400000, 64, 112.60, -0.20, 0.75)
  };
  const analysesDown = Object.fromEntries(Object.entries(framesDown).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const pxDown = framesDown['15m'].at(-1).close;
  let orderTypePlaced = null;
  const spMaker = createSpartacus({
    root: rootMaker, dataDir: path.join(rootMaker, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'UAIUSDT', tier: 'TOP6', rank: 2, quoteVolume: 100e6, priceChangePercent: 35, highPrice: pxDown * 1.15, lowPrice: pxDown * 0.6 }],
    fetchFrames: async () => framesDown,
    fetchBook: async () => ({ bid: pxDown, ask: pxDown * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    streamSnapshotOf: () => ({ available: true, ageMs: 100, bid: pxDown, ask: pxDown * 1.0001, orderFlow: { windows: { '30s': { buyRatio: 0.35, sellRatio: 0.65, priceMoveBps: -14, trades: 50 } } } }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.2 } }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 40000 }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50, windows: { '30s': { buyQuote: 12000, sellQuote: 24000, deltaQuote: -12000, buyPct: 33.3, trades: 70 }, '120s': { buyQuote: 30000, sellQuote: 50000, deltaQuote: -20000, buyPct: 37.5, trades: 200 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analysesDown, timingFrames: { '1m': analysesDown['1m'] }, livePrice: pxDown, microstructure: { available: true, bid: pxDown, ask: pxDown * 1.0001, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.72, confidence: 0.68, reason: 'FLOW' }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'UAIUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 20 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { orderTypePlaced = params.type; return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxDown), clientOrderId: params.newClientOrderId }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 321 }; }
    }
  });
  await spMaker.top3ArenaTick();
  assert.equal(orderTypePlaced, 'LIMIT', 'Top-3 Pullback must default to SMART_LIMIT maker-first instead of paying MARKET taker fee');
});

test('R2544.255 office.html renders 5-gear Visual Theater with plain-Turkish guide AND explicit Xx leverage on open cards & table', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /id="spVisualTheater"/, '5-gear visual strategy theater container exists');
  assert.match(html, /function spBuildVisualTheater\(/, 'visual theater renderer exists');
  assert.match(html, /function spGearSvg\(/, 'animated interlocking gear SVG renderer exists');
  assert.match(html, /<th>coin \/ kaldıraç<\/th>/, 'open positions table shows leverage column explicitly');
  assert.match(html, /class="sp-lev-pill"/, 'open table renders prominent Xx leverage pill');

  // Execute SP_POSITION_CHARTS in VM and verify explicit Xx KALDIRAÇ + büyüklük rendering
  const start = html.indexOf('/* SP_POSITION_CHARTS_START */'), end = html.indexOf('/* SP_POSITION_CHARTS_END */');
  assert.ok(start >= 0 && end > start);
  class El {
    constructor() { this.dataset = {}; this.children = []; this.parts = new Map(); this.hidden = false; this.classList = { toggle() {} }; }
    setAttribute(k, v) { this[k] = v; }
    addEventListener() {}
    remove() {}
    querySelector(k) { if (!this.parts.has(k)) this.parts.set(k, new El()); return this.parts.get(k); }
    appendChild(n) { this.children.push(n); n.parentElement = this; return n; }
  }
  const host = new El(), grid = new El();
  const doc = { body: new El(), hidden: true, getElementById: id => id === 'spPositionCharts' ? host : id === 'spPositionChartsGrid' ? grid : null, createElement: () => new El(), addEventListener() {}, removeEventListener() {} };
  const scope = { console, URLSearchParams, AbortController, Date };
  vm.runInNewContext(html.slice(start, end) + ';this.create=spCreatePositionCharts;', scope);
  const ctrl = scope.create({ document: doc, fetch: async () => ({ ok: false }), URL: { createObjectURL: () => '', revokeObjectURL() {} }, Image: class {}, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });
  ctrl.sync([{ id: 'p1', sym: 'STRKUSDT', side: 'LONG', leverage: 19, marginQuote: 15, top3Arena: true, entry: 0.05, initialStop: 0.0493, stop: 0.0502, target: 0.053, curPx: 0.051, origQty: 5700, qty: 5700 }]);
  const card = grid.children[0];
  assert.equal(card.querySelector('.sp-pc-lev').textContent, '19x KALDIRAÇ');
  assert.equal(card.querySelector('.sp-pc-lane').textContent, '⚡ TOP-3 ARENA');
  assert.match(card.querySelector('.sp-pc-levels').textContent, /Kaldıraç: 19x \(Büyüklük: 285 USDT\)/);
  ctrl.dispose();
});
