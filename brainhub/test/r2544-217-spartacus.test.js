'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const spLib = require('../spartacus');
const { createJevClient } = require('../jev-decision');

function mkCandles(n, base, step, { sweep = null, volSpike = false, chase = false } = {}) {
  const out = [];
  let px = base;
  for (let i = 0; i < n; i++) {
    const o = px;
    const wave = chase ? step : (i % 3 === 2 ? -step * 0.65 : step * 0.9);
    const c = px + wave;
    let h = Math.max(o, c) * 1.003;
    let l = Math.min(o, c) * 0.997;
    let v = 1000;
    // Plant a genuine confirmed fractal swing pivot (n=2 on both sides) at i = n - 7 for realistic SFP testing
    if (sweep === 'LOW' && i === n - 7) {
      l = Math.min(o, c) * 0.986;
    }
    if (sweep === 'HIGH' && i === n - 7) {
      h = Math.max(o, c) * 1.014;
    }
    if (i === n - 1 && sweep === 'LOW') {
      const pivLow = out[n - 7].low;
      l = pivLow * 0.992;
      const bodyC = pivLow * 1.006;
      out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: pivLow * 1.001, high: bodyC * 1.002, low: l, close: bodyC, volume: volSpike ? 2600 : 1400 });
      px = bodyC; continue;
    }
    if (i === n - 1 && sweep === 'HIGH') {
      const pivHigh = out[n - 7].high;
      h = pivHigh * 1.008;
      const bodyC = pivHigh * 0.994;
      out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: pivHigh * 0.999, high: h, low: bodyC * 0.998, close: bodyC, volume: volSpike ? 2600 : 1400 });
      px = bodyC; continue;
    }
    if (i === n - 1 && volSpike) v = 2600;
    out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: o, high: h, low: l, close: c, volume: v });
    px = c;
  }
  return out;
}

function mkSweep15(side = 'LONG') {
  const long = mkCandles(60, 95, 0.19, { sweep: 'LOW', volSpike: true })
    .map((bar, i) => ({ ...bar, openTime: i * 900000, closeTime: (i + 1) * 900000 - 1 }));
  long[5].high = long.at(-1).close * 1.04;
  return side === 'LONG' ? long : long.map(c => ({ ...c, open: 200 - c.open, high: 200 - c.low, low: 200 - c.high, close: 200 - c.close }));
}

test('R2544.217 SPARTACUS: defaults fail-closed and config clamps margin/leverage/spread', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cfg-'));
  const d = spLib.readConfig(root);
  assert.equal(d.test, false, 'TEST default fail-closed');
  assert.equal(d.live, false, 'LIVE default fail-closed');
  assert.equal(d.longEnabled, true);
  assert.equal(d.shortEnabled, true);
  assert.equal(d.entryMode, 'SMART_LIMIT');

  const legacy = { jevConfMin: 0.38, evMinR: 0.08, marginQuote: 35, leverage: 10 };
  assert.equal(spLib.normalizeConfig(legacy).jevConfMin, 0.04, 'migrate saved R2544.223 default');
  assert.equal(spLib.normalizeConfig({ ...legacy, jevConfMin: 0.50 }).jevConfMin, 0.50, 'keep custom confidence');
  const v2 = spLib.writeConfig(root, legacy);
  assert.equal(spLib.readConfig(root).jevConfMin, 0.38, 'an explicit write in the new schema is preserved');
  assert.equal(v2.evMinR, 0.08);

  const saved = spLib.writeConfig(root, { geriCekilmeR: 0,  marginQuote: 25, leverage: 80, maxPositions: 25, maxSpreadBps: 99, entryMode: 'MARKET', test: true });
  assert.equal(saved.marginQuote, 25);
  assert.equal(saved.leverage, 50, 'leverage clamped to 50');
  assert.equal(saved.maxPositions, 20, 'maxPositions clamped to 20');
  assert.equal(saved.maxSpreadBps, 25, 'maxSpreadBps clamped to 25');
  const custom = spLib.writeConfig(root, { geriCekilmeR: 0,  marginQuote: 120, leverage: 35, maxPositions: 8 });
  assert.equal(custom.marginQuote, 120, 'user exact margin accepted');
  assert.equal(custom.leverage, 35, 'user custom leverage 1-50x accepted');
  assert.equal(custom.maxPositions, 8, 'user custom maxPositions 1-20 accepted');
  assert.equal(saved.entryMode, 'MARKET');
  assert.equal(saved.test, true);
  assert.equal(saved.live, false, 'live stays false unless explicitly set');
  assert.equal(spLib.readConfig(root).marginQuote, 120, 'persisted to disk');
});

test('R2544.217 SPARTACUS: liquidityCheck rejects wide spread, low volume, and thin book', () => {
  const cfg = spLib.normalizeConfig({ maxSpreadBps: 8, minQuoteVolume: 15e6 });
  const wide = spLib.liquidityCheck({ bid: 100, ask: 100.2, bq: 100, aq: 100, quoteVolume: 50e6, notional: 300, cfg });
  assert.equal(wide.ok, false);
  assert.equal(wide.reason, 'SPARTACUS_SPREAD_TOO_WIDE');

  const lowVol = spLib.liquidityCheck({ bid: 100, ask: 100.03, bq: 100, aq: 100, quoteVolume: 5e6, notional: 300, cfg });
  assert.equal(lowVol.ok, false);
  assert.equal(lowVol.reason, 'SPARTACUS_LOW_VOLUME');

  const thin = spLib.liquidityCheck({ bid: 100, ask: 100.03, bq: 0.02, aq: 0.02, quoteVolume: 50e6, notional: 300, cfg });
  assert.equal(thin.ok, false);
  assert.equal(thin.reason, 'SPARTACUS_THIN_BOOK');

  // R2544.219 live fix: tight 1.5 bps altcoin with $40 single-tick BBO MUST pass (not falsely rejected as THIN_BOOK!)
  const tightAlt = spLib.liquidityCheck({ bid: 100, ask: 100.015, bq: 0.4, aq: 0.4, quoteVolume: 35e6, notional: 250, cfg });
  assert.equal(tightAlt.ok, true, 'tight 1.5 bps liquid altcoin passes book check');

  const ok = spLib.liquidityCheck({ bid: 100, ask: 100.03, bq: 50, aq: 50, quoteVolume: 50e6, notional: 300, cfg });
  assert.equal(ok.ok, true);
  assert.ok(ok.spreadBps <= 8);
});

test('R2544.217 SPARTACUS: evaluateCandidate detects symmetrical LONG and SHORT sweep-reclaim setups with RR >= 2', () => {
  const cfg = spLib.normalizeConfig({ longEnabled: true, shortEnabled: true, leverage: 15, minRR: 2.0 });
  const c5L = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15L = mkSweep15();
  const c1hL = mkCandles(36, 90, 0.35);
  const evL = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '5m': { candles: c5L }, '15m': { candles: c15L }, '1h': { candles: c1hL } }, cfg });
  assert.equal(evL.ok, true, 'LONG sweep reclaim detected: ' + JSON.stringify(evL));
  assert.equal(evL.best.side, 'LONG');
  assert.equal(evL.best.setup, 'SWEEP_RECLAIM');
  assert.ok(evL.best.stopPct >= cfg.minStopPct && evL.best.stopPct <= cfg.maxStopPct);
  assert.ok(evL.best.rr >= 2.0);
  assert.ok(evL.best.stopPx < evL.best.px && evL.best.targetPx > evL.best.px);

  const c5S = mkCandles(36, 100, -0.15, { sweep: 'HIGH', volSpike: true });
  const c15S = mkSweep15('SHORT');
  const c1hS = mkCandles(36, 110, -0.35);
  const evS = spLib.evaluateCandidate({ sym: 'ETHUSDT', frames: { '5m': { candles: c5S }, '15m': { candles: c15S }, '1h': { candles: c1hS } }, cfg });
  assert.equal(evS.ok, true, 'SHORT sweep reclaim detected: ' + JSON.stringify(evS));
  assert.equal(evS.best.side, 'SHORT');
  assert.equal(evS.best.setup, 'SWEEP_RECLAIM');
  assert.ok(evS.best.stopPx > evS.best.px && evS.best.targetPx < evS.best.px);

  // Overbought RSI (>= 78) MUST be blocked by anti-chase shield
  const c15Hot = mkCandles(36, 95, 0.5, { chase: true });
  const evHot = spLib.evaluateCandidate({ sym: 'HOTUSDT', frames: { '5m': c5L, '15m': c15Hot, '1h': c1hL }, cfg: spLib.normalizeConfig({ longEnabled: true, shortEnabled: false }) });
  const noFive = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '15m': c15L }, cfg });
  assert.equal(noFive.best.ownerTF, '15m');
  assert.equal(noFive.best.stopPx, evL.best.stopPx);
  const closedAt = c15L.at(-1).closeTime;
  const openCandle = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '15m': c15L }, now: closedAt });
  assert.equal(openCandle.ok, false, 'a forming 15m confirmation cannot authorize entry');
  assert.equal(evHot.ok, false, 'overbought RSI chase MUST be blocked');
});

test('R2544.217 SPARTACUS: loadCleanKnowledge strips empty negative stubs and retains real rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-kb-'));
  fs.writeFileSync(path.join(dir, 'jev-knowledge.json'), JSON.stringify({
    entries: [
      { id: '1', category: 'entry', topic: 'stub1', summary: 'The verified source excerpts contain no information about this topic.', rules: [] },
      { id: '2', category: 'risk', topic: 'stub2', summary: 'No information is provided in the excerpts.', rules: [] },
      { id: '3', category: 'smc', topic: 'liquidity_sweep', summary: 'Wait for stop run below swing low followed by strong close back inside range before LONG entry.', rules: ['Never chase after 2x ATR expansion', 'Place stop beyond sweep wick'] }
    ]
  }));
  const kb = spLib.loadCleanKnowledge(dir);
  assert.equal(kb.total, 3);
  assert.equal(kb.filteredStubs, 2);
  assert.equal(kb.usable, 1);
  assert.equal(kb.entries[0].topic, 'liquidity_sweep');
});

test('R2544.217 SPARTACUS: openLot fixes avgPrice=0 via userTrades fill verification, measures slippage, moves stop safely (new BEFORE cancel), and writes persistent autopsy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-run-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, marginQuote: 20, leverage: 15, entryMode: 'MARKET' });

  const calls = [];
  let algoSeq = 100;
  let nowMs = 1_760_000_000_000;
  const transport = {
    async _fetchJson(method, p, { params = {} } = {}) {
      calls.push({ method, path: p, params });
      if (p === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1', maxQty: '10000' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
      if (p === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
      if (p === '/fapi/v1/leverage') return { leverage: Number(params.leverage) || 15 };
      if (p === '/fapi/v1/order' && params.side === 'BUY') {
        // Simulate Binance MARKET ACK returning avgPrice = 0 (the exact bug that poisoned ANLIK!)
        return { orderId: 501, status: 'FILLED', avgPrice: '0', executedQty: params.quantity };
      }
      if (p === '/fapi/v1/order' && params.side === 'SELL') {
        return { orderId: 502, status: 'FILLED', avgPrice: '102.0', executedQty: params.quantity };
      }
      if (p === '/fapi/v1/userTrades') {
        const hasClose = calls.some(c => c.path === '/fapi/v1/order' && c.params.side === 'SELL');
        const rows = [{ time: nowMs + 10, side: 'BUY', qty: '3', price: '100.15', realizedPnl: '0', commission: '0.15' }];
        if (hasClose) rows.push({ time: nowMs + 5000, side: 'SELL', qty: '3', price: '102.00', realizedPnl: '5.55', commission: '0.153' });
        return rows;
      }
      if (p === '/fapi/v3/positionRisk') return [{ symbol: 'SOLUSDT', positionSide: 'BOTH', positionAmt: '3' }];
      return {};
    },
    async placeRunnerStop({ triggerPrice }) {
      const id = ++algoSeq;
      calls.push({ method: 'ALGO_NEW', id, triggerPrice });
      return { ok: true, algoId: id };
    },
    async cancelAlgoOrder({ algoId }) {
      calls.push({ method: 'ALGO_CANCEL', algoId });
      return { ok: true };
    }
  };

  const journalEvents = [];
  const sp = spLib.createSpartacus({
    root, dataDir, transport,
    credentials: () => ({ apiKey: 'test', apiSecret: 'test' }),
    testMode: () => true, armed: () => true,
    balance: () => ({ ok: true, available: 500 }),
    journal: (kind, sym, payload) => journalEvents.push({ kind, sym, payload }),
    clock: () => nowMs, autoTimers: false
  });

  const cand = { sym: 'SOLUSDT', side: 'LONG', setup: 'SWEEP_RECLAIM', score: 85, px: 100.0, stopPx: 99.0, targetPx: 102.5, stopPct: 0.01, targetPct: 0.025, rr: 2.5 };
  const res = await sp.openLot({ cand, book: { bid: 99.98, ask: 100.00, bq: 50, aq: 50 }, entryStyle: 'MARKET', leverageWant: 15 });
  assert.equal(res.ok, true, 'openLot ok: ' + JSON.stringify(res));
  assert.ok(Math.abs(res.entryPrice - 100.15) < 1e-6, 'avgPrice=0 recovered from userTrades real fill! got=' + res.entryPrice);
  assert.equal(res.slippageBps, 15, 'exact slippage measured in bps (100.00 -> 100.15 = +15 bps)');

  // Price rallies +1.2R -> desiredTrail moves stop to BASABAS; verify NEW algo stop placed BEFORE old algo stop cancelled!
  nowMs += 20_000;
  sp.onPrice('SOLUSDT', 101.40, 101.42, nowMs);
  await sp.manageTick();
  const algoNewIdx = calls.findIndex(c => c.method === 'ALGO_NEW' && c.id === 102);
  const algoCancelIdx = calls.findIndex(c => c.method === 'ALGO_CANCEL' && c.algoId === 101);
  assert.ok(algoNewIdx > -1 && algoCancelIdx > -1 && algoNewIdx < algoCancelIdx, 'new stop MUST be placed BEFORE old stop is cancelled');

  // JEV EXIT_NOW closes position and writes persistent Turkish autopsy
  nowMs += 30_000;
  const ex = await sp.applyJevManage(res.id, 'EXIT_NOW', { now: nowMs, reason: 'TAKE_PROFIT_JEV' });
  assert.equal(ex.ok, true);
  assert.ok(ex.netUsd > 5.0);
  assert.match(ex.autopsyTr, /SOLUSDT LONG/);

  // Verify persistence across restart
  const brain2 = spLib.createSpartacusBrain({ dataDir });
  const dig = brain2.digest('TEST');
  assert.equal(dig.total.n, 1);
  assert.equal(dig.total.avgSlipBps, 15);
  assert.equal(dig.recentAutopsies.length, 1);
  assert.ok(journalEvents.some(e => e.kind === 'SPARTACUS_ACILDI'));
  assert.ok(journalEvents.some(e => e.kind === 'SPARTACUS_STOP_TASINDI'));
  assert.ok(journalEvents.some(e => e.kind === 'SPARTACUS_KAPANDI'));
});

test('R2544.217 SPARTACUS: JEV REJECT blocks entry and sovereignSpartacusEntry / Manage keep packet < 48 kB', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-jev-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 20, leverage: 15 });

  let opened = 0;
  const c5L = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15L = mkSweep15();
  const c1hL = mkCandles(36, 90, 0.35);

  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: c15L.at(-1).close, ask: c15L.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5L, '15m': c15L, '1h': c1hL }),
    jevEntry: async () => ({ ok: true, decision: 'REJECT', reason: 'HTF_SUPPLY_OVERHEAD' }),
    transport: { _fetchJson: async () => { opened++; return {}; } }
  });

  await sp.scanTick();
  assert.equal(opened, 0, 'JEV REJECT MUST block order');
  const st = sp.status();
  assert.equal(st.telemetry.jevRejects, 1);
  assert.equal(st.open.length, 0);

  // Verify JEV client methods exist and parse structured JSON cleanly under 48 kB
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  let capturedBody = null;
  const jev = createJevClient({
    root,
    apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_u, init) => {
      capturedBody = String(init.body || '');
      const payload = capturedBody.includes('SPARTACUS_MANAGE')
        ? { answers: { pos_1: { choice: 'TIGHTEN_PROFIT' } }, usage: { cost: 0.001 } }
        : { answers: { decision: { choice: 'APPROVE', confidence: 0.72 }, p_1r: { probability: 0.68 }, entry_style: { choice: 'SMART_LIMIT' }, leverage: { choice: 'LEV_15' } }, usage: { cost: 0.001 } };
      return {
        ok: true, status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      };
    }
  });
  const eRes = await jev.sovereignSpartacusEntry({
    sym: 'SOLUSDT', candidate: { side: 'LONG', setup: 'SWEEP_RECLAIM', px: 100, stopPx: 99, targetPx: 102.5, stopPct: 0.01, rr: 2.5 },
    evCalibration: { winR: 1.25, minEvR: 0.05, minConfidence: 0.04 }
  });
  assert.equal(eRes.ok, true, 'eRes ok: ' + JSON.stringify(eRes));
  assert.equal(eRes.decision, 'APPROVE');
  assert.equal(eRes.entryStyle, 'SMART_LIMIT');
  assert.match(capturedBody, /p_1r \* 1\.25/);
  assert.match(capturedBody, /Minimum decision confidence: 0\.04/);
  assert.ok(Buffer.byteLength(capturedBody, 'utf8') < 48000, 'JEV entry packet under 48 kB');

  const mRes = await jev.sovereignSpartacusManage({ openPositions: [{ id: 'sp1', sym: 'SOLUSDT', side: 'LONG', pnlR: 1.4 }] });
  assert.equal(mRes.ok, true, 'mRes ok: ' + JSON.stringify(mRes));
  assert.equal(mRes.posActions.length, 1);
  assert.equal(mRes.posActions[0].id, 'sp1');
  assert.equal(mRes.posActions[0].action, 'TIGHTEN');
  assert.ok(Buffer.byteLength(capturedBody, 'utf8') < 48000, 'JEV manage packet under 48 kB');
});

test('SPARTACUS sends observed forming candles and market context through the actual JEV request', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-jev-observation-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, jevEnabled: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  const c15 = mkSweep15();
  const signal = c15.at(-1);
  const nextOpen = signal.closeTime + 1;
  let now = nextOpen + 60_000;
  const raw = (bars) => bars.map(c => [c.openTime, c.open, c.high, c.low, c.close, c.volume, c.closeTime, 100_000, 0, 0, 45_000]);
  const forming = [nextOpen, signal.close, signal.close, signal.close * 0.97, signal.close * 0.97, 500, nextOpen + 899_999, 50_000, 0, 0, 20_000];
  const engine = require('../engine');
  const rows = [...raw(c15), forming];
  const observed = { observedAt: now, forming: engine.formingCandle(rows, now) };

  let captured, opened = 0, freshBookCalls = 0;
  const jev = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, init) => {
      captured = init.body;
      return new Response(JSON.stringify({ answers: { decision: { choice: 'REJECT', confidence: 0.6 }, p_1r: { probability: 0.4 } } }));
    }
  });
  const scanner = spLib.createSpartacus({
    root, clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', tier: 'VOLATIL', rank: 14, priceChangePercent: 6, quoteVolume: 80e6, rngPct: 18 }],
    fetchFrames: async () => ({ '15m': c15, observations: { '15m': observed } }),
    fetchBook: async (_sym, opts) => {
      if (opts?.fresh) freshBookCalls++;
      return { bid: signal.close, ask: signal.close * 1.0002, bq: 50, aq: 50 };
    },
    goxelCheck: async () => ({ L: { against: 5 } }),
    derivativesOf: async () => ({ available: true, funding: { basisBps: 7 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 80_000 }),
    liquidationsOf: async () => ({ ws15m: { count: 2 }, semantics: 'OBSERVED_BINANCE_FORCE_ORDER_ONLY' }),
    committeeVote: async () => ({ majority: 'APPROVE', voters: 3 }),
    jevEntry: jev.sovereignSpartacusEntry,
    transport: { _fetchJson: async () => { opened++; return {}; } }
  });
  await scanner.scanTick();
  const record = JSON.parse(captured).state.record;
  const quote = signal.close * 1.0002;
  assert.equal(record.probabilityAnchor.entryPx, quote);
  assert.equal(record.probabilityAnchor.source, 'EXECUTION_QUOTE');
  assert.equal(record.probabilityAnchor.stopPx, Number((quote * (1 - record.candidate.stopPct)).toPrecision(6)));
  assert.ok(JSON.parse(captured).questions.p_1r.instructions.includes('from entry ' + quote));
  assert.equal(record.candidate.closedAt, signal.closeTime);
  assert.equal(record.candidate.structure15m.sweeps.at(-1).sweptAt, signal.closeTime);
  assert.ok(record.candidate.structure15m.sweeps.at(-1).level > signal.low);
  assert.equal(record.evidenceTiming.frames['15m'].forming.changePct, -3);
  assert.equal(record.evidenceTiming.frames['15m'].observedAt, now);
  assert.equal(record.evidenceTiming.frames['15m'].closedStatus, 'CURRENT');
  assert.equal(record.evidenceTiming.frames['5m'].closedStatus, 'MISSING');
  assert.equal(record.candidate.radar.range24Pct, 18);
  assert.equal(record.candidate.radar.quoteVolume24h, 80e6);
  assert.equal(record.derivatives.funding.basisBps, 7);
  assert.equal(record.liquidations.ws15m.count, 2);
  assert.equal(record.goxel.against, 5);
  assert.equal(record.committee.majority, 'APPROVE');
  assert.equal(freshBookCalls, 1);
  assert.equal(scanner.status().jevLive.lastVerdict.requestBytes, Buffer.byteLength(captured, 'utf8'));
  assert.equal(scanner.status().telemetry.jevRejects, 1);
  assert.equal(opened, 0);

  now = nextOpen + 900_010;
  const expired = spLib.spartacusFrameContext({ '15m': c15, observations: { '15m': observed } }, now);
  assert.equal(expired['15m'].closedStatus, 'STALE');
  assert.equal(expired['15m'].forming, null);
  const parsed = spLib.parseSpartacusFrame(rows, nextOpen + 60_000);
  assert.equal(parsed.candles.at(-1).closeTime, signal.closeTime);
  assert.deepEqual(parsed.observation, { ...observed, requestAt: nextOpen + 60_000 });
});

test('SPARTACUS waits for a missing quote without caching a strategic rejection', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-quote-retry-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, committeeEnabled: false });
  const bars = mkSweep15();
  const px = bars.at(-1).close;
  const now = bars.at(-1).closeTime + 30_000;
  let quoteRequests = 0, decisions = 0;
  const scan = spLib.createSpartacus({
    root, clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6 }],
    fetchFrames: async () => ({ '15m': bars, observations: { '15m': { observedAt: now, forming: null } } }),
    fetchBook: async (_sym, options) => {
      if (options?.fresh && ++quoteRequests === 1) return null;
      return { bid: px, ask: px * 1.0002, bq: 100, aq: 100 };
    },
    jevEntry: async () => {
      decisions++;
      return { ok: true, decision: 'REJECT', p1R: 0.3, confidence: 0.6 };
    }
  });
  await scan.scanTick();
  assert.equal(decisions, 0);
  assert.equal(scan.status().telemetry.blocked.SPARTACUS_FRESH_BOOK_MISSING, 1);
  await scan.scanTick();
  assert.equal(decisions, 1);
  assert.equal(scan.status().telemetry.jevRejects, 1);
  assert.equal(scan.status().telemetry.blocked.SPARTACUS_REJECT_COOLDOWN, undefined);
});

test('SPARTACUS rejects invalid market observations and keeps exchange and receipt times distinct', () => {
  const now = 54_060_000;
  const invalid = [54_000_000, '100', null, null, null, '1', 54_899_999, '1', 0, 0, '1'];
  assert.equal(spLib.parseSpartacusFrame([invalid], now).observation.forming, null);
  const crossing = [54_000_000, '100', '102', '99', '101', '1', 54_899_999, '1', 0, 0, '1'];
  const late = spLib.parseSpartacusFrame([crossing], 54_900_001, 54_899_900);
  assert.equal(late.candles.length, 0, 'an interval ending during the REST round trip is unconfirmed');
  assert.equal(late.observation.forming, null, 'the forming observation expired before receipt');
  const row = { symbol: 'SOLUSDT', bidPrice: '100', askPrice: '100.1', bidQty: '5', askQty: '4', time: now - 300 };
  assert.equal(spLib.parseSpartacusBookTicker({ ...row, askPrice: '0' }, 'SOLUSDT', now), null);
  assert.equal(spLib.parseSpartacusBookTicker({ ...row, askPrice: '99' }, 'SOLUSDT', now), null);
  assert.equal(spLib.parseSpartacusBookTicker(row, 'BTCUSDT', now), null);
  assert.deepEqual(spLib.parseSpartacusBookTicker(row, 'SOLUSDT', now), {
    bid: 100, ask: 100.1, bq: 5, aq: 4, exchangeAt: now - 300, receivedAt: now
  });
});

test('SPARTACUS discards a 15m setup that expires before the JEV request or exchange order', async (t) => {
  for (const delay of ['BOOK', 'JEV', 'LEVERAGE']) {
    await t.test(delay, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-candle-boundary-'));
      spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, committeeEnabled: false });
      const bars = mkSweep15();
      const signal = bars.at(-1);
      const boundary = signal.closeTime + 900_001;
      let now = boundary - 500;
      let calls = 0, orders = 0, leverageCalls = 0;
      const scan = spLib.createSpartacus({
        root, clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
        credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
        fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6 }],
        fetchFrames: async () => ({ '15m': bars, observations: { '15m': { observedAt: now, forming: null } } }),
        fetchBook: async (_sym, opts) => {
          if (delay === 'BOOK' && opts?.fresh) now = boundary;
          return { bid: signal.close, ask: signal.close * 1.0002, bq: 100, aq: 100 };
        },
        jevEntry: async () => {
          calls++;
          if (delay === 'JEV') now = boundary;
          return { ok: true, decision: 'APPROVE', p1R: 0.85, confidence: 0.70, entryStyle: 'MARKET_NOW' };
        },
        transport: {
          async _fetchJson(_method, endpoint, { params = {} } = {}) {
            if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{
              symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' },
                { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }]
            }] };
            if (endpoint === '/fapi/v1/leverage') {
              leverageCalls++;
              if (delay === 'LEVERAGE') now = boundary;
              return { leverage: Number(params.leverage) };
            }
            if (endpoint === '/fapi/v1/order') orders++;
            return {};
          }
        }
      });
      await scan.scanTick();
      assert.equal(scan.status().telemetry.blocked.SPARTACUS_CLOSED_15M_STALE, 1);
      assert.equal(calls, delay === 'BOOK' ? 0 : 1);
      assert.equal(leverageCalls, delay === 'LEVERAGE' ? 1 : 0);
      assert.equal(orders, 0);
    });
  }
});

test('R2544.217 SPARTACUS: wiring in server.js, live-controller.js, office-server.js, office.html (TOP card!), manage.ps1 & JEV-DEPLOY.ps1', () => {
  const bh = path.join(__dirname, '..');
  const srv = fs.readFileSync(path.join(bh, 'server.js'), 'utf8');
  const lc = fs.readFileSync(path.join(bh, 'live-controller.js'), 'utf8');
  const osrv = fs.readFileSync(path.join(bh, 'office-dashboard', 'office-server.js'), 'utf8');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  const mps = fs.readFileSync(path.join(bh, 'manage.ps1'), 'utf8');
  const dps = fs.readFileSync(path.join(bh, 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8');

  assert.match(srv, /\/live\/spartacus/);
  assert.match(srv, /createSpartacus/);
  assert.match(lc, /registerSpartacus/);
  assert.match(osrv, /'\/live\/spartacus'/);
  assert.match(osrv, /'\/api\/control\/spartacus': '\/live\/spartacus'/);
  assert.match(mps, /'spartacus\.js'/);
  assert.match(dps, /'spartacus\.js'/);

  // SPARTACUS big master card MUST be at the VERY TOP (before walletCard < anlikCard < ccCard)
  const iSp = html.indexOf('id="spartacusCard"');
  const iWc = html.indexOf('id="walletCard"');
  const iAn = html.indexOf('id="anlikCard"');
  const iCc = html.indexOf('id="ccCard"');
  assert.ok(iSp > 0 && iSp < iWc && iWc < iAn && iAn < iCc, 'card order must be spartacusCard < walletCard < anlikCard < ccCard');
  assert.match(html, /SPARTACUS STRATEJİSİ/);
  assert.match(html, /function renderSpartacus/);
});

test('SPARTACUS fail-closed: Committee can never authorize an entry during JEV outage; mobileStatus projects spartacus', async () => {
  const { mobileStatus } = require('../mobile-status');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fc-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true, marginQuote: 20, leverage: 15, entryMode: 'MARKET' });

  const c5L = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15L = mkSweep15();
  const c1hL = mkCandles(36, 90, 0.35);

  let opened = 0;
  const spNoComm = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: c15L.at(-1).close, ask: c15L.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5L, '15m': c15L, '1h': c1hL }),
    jevEntry: async () => ({ ok: false, reason: 'HTTP_402_NO_CREDITS' }),
    committeeVote: async () => ({ voters: 3, approve: 1, reject: 2, majority: 'REJECT' }),
    transport: { _fetchJson: async () => { opened++; return {}; } }
  });
  await spNoComm.scanTick();
  assert.equal(opened, 0, 'JEV unavailable + committee REJECT MUST block fail-closed');
  assert.equal(spNoComm.status().telemetry.blocked.SPARTACUS_JEV_UNAVAILABLE, 1);

  // A committee approval remains advisory when JEV is unavailable.
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fc2-'));
  spLib.writeConfig(root2, { geriCekilmeR: 0,  enabled: true, test: false, live: false, jevEnabled: true, committeeEnabled: true, marginQuote: 20, leverage: 15 });
  const spCommOk = spLib.createSpartacus({
    root: root2, dataDir: path.join(root2, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: c15L.at(-1).close, ask: c15L.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5L, '15m': c15L, '1h': c1hL }),
    jevEntry: async () => ({ ok: false, reason: 'TIMEOUT' }),
    committeeVote: async () => ({ voters: 3, approve: 2, reject: 1, majority: 'APPROVE' })
  });
  await spCommOk.scanTick();
  const st2 = spCommOk.status();
  assert.equal(st2.telemetry.blocked.SPARTACUS_JEV_UNAVAILABLE, 1);
  assert.equal(st2.telemetry.entriesOpened, 0);

  // mobileStatus projects compact spartacus for Android APK
  const m = mobileStatus({ spartacus: st2 });
  assert.equal(m.mobileFeatures, 'R2544.357');
  assert.ok(m.spartacus && m.spartacus.cfg && m.spartacus.gears.length === 8);
  assert.ok(Array.isArray(m.spartacus.agents) && m.spartacus.agents.length >= 8, 'agents projected to APK');
  assert.ok(Array.isArray(m.spartacus.universe) && m.spartacus.universe.length === 1, 'universe projected to APK');
  assert.ok(m.spartacus.jev && typeof m.spartacus.jev.quote === 'string', 'JEV commander status projected to APK');
  assert.ok(m.spartacus.chart && typeof m.spartacus.chart.ob === 'number', 'human-eye chart summary projected to APK');
  assert.equal(m.spartacus.cfg.marginQuote, 20);
  assert.equal(m.spartacus.cfg.leverage, 15);
  assert.ok(Array.isArray(m.spartacus.decisions) && m.spartacus.decisions.length >= 1);
});

test('R2544.219 SPARTACUS Studio: humanChart extracts OB/FVG/Fibo/trendlines/formations, Top6+Aday radar (no losers), Studio Focus UI & JEV Commander SVG', () => {
  const bh = path.join(__dirname, '..');
  const srv = fs.readFileSync(path.join(bh, 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(srv, /function spartacusFetchUniverse/, 'dedicated Top6 + Aday universe builder');
  assert.match(srv, /tier:'TOP6'/);
  assert.match(srv, /tier:'ADAY'/);
  assert.match(srv, /tableSize=Math\.max\(3,Math\.min\(7,healthyCnt\|\|5\)\)/, 'all healthy free models seated up to 7');
  assert.match(html, /body\.sp-studio-focus/, 'clean Studio focus mode hides redundant legacy cards by default');
  assert.match(html, /function spCommanderSvg\(/, 'fearsome respected JEV Commander SVG portrait');
  assert.match(html, /id="spTvImg"/, 'embedded interactive TradingView-style chart inside SPARTACUS card');

  const c5 = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15 = mkSweep15();
  const ev = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '5m': c5, '15m': c15 }, ticker: { tier: 'ADAY', rank: 8 } });
  assert.ok(ev.humanChart && Array.isArray(ev.humanChart.formations) && Array.isArray(ev.humanChart.orderBlocks) && Array.isArray(ev.humanChart.fvg) && Array.isArray(ev.humanChart.trendLines));
});

test('R2544.220 SPARTACUS: real engine/fibo field names (OB object, fibo top/bottom/ote, upSupport/downResistance), MoneyZone/Wicks, Binance derivatives/WS warm & zero-freeze live chart', async () => {
  // 1) Real engine.js + fibo-zones.js shapes MUST extract non-null OB, Fibo OTE, Trendlines, MoneyZones & Wicks/Traps
  const analyzed = {
    '15m': {
      orderBlocks: {
        bullish: [{ side: 'BULL', low: 98.5, high: 99.8, state: 'FRESH', broken: false, breaker: false }],
        bearish: [{ side: 'BEAR', low: 104.0, high: 105.2, state: 'MITIGATED', broken: false, breaker: false }]
      },
      recentFairValueGaps: [],
      smcContext: {
        dealingRange: { low: 95, high: 105, equilibrium: 100, positionPct: 32, zone: 'DISCOUNT', bandZone: 'DISCOUNT' },
        oteReference: { longDiscountZone: { low: 97.1, high: 98.8 }, shortPremiumZone: { low: 101.2, high: 102.9 } },
        fibLevels: { retracement: { '0.618': 98.82, '0.705': 97.95, '0.786': 97.14 } }
      },
      swingStructure: {
        state: 'BULLISH', event: 'BOS_UP',
        trendLines: {
          upSupport: { kind: 'UP_SUPPORT', active: true, projected: { index: 79, price: 99.1, at: 1700000000000 } },
          downResistance: { kind: 'DOWN_RESISTANCE', active: false, projected: { index: 79, price: 103.5, at: 1700000000000 } }
        }
      },
      prior20High: 105, prior20Low: 95,
      buySideLiquidity: 105, sellSideLiquidity: 95,
      candle: { direction: 'BULL', bodyPct: 55, upperWickPct: 10, lowerWickPct: 35, rangeAtr: 1.2 },
      breakoutEvidence: { events: [{ side: 'DOWN', level: 95, source: 'PRIOR20_LOW', outcome: 'WICK_REJECTION' }] },
      readout: {
        stretch: { state: 'NORMAL', zone: 'DISCOUNT', rangePosPct: 32, avwapLow: { price: 99.0 }, avwapHigh: { price: 102.4 }, ema20Atr: -0.4 },
        effort: { state: 'DOWN_EXHAUSTION', divergence: 'BULLISH_RSI' },
        pools: { buySide: [{ price: 105, touches: 3, status: 'UNSWEPT', distAtr: 2.1 }], sellSide: [{ price: 98.2, touches: 2, status: 'SWEPT_RECLAIMED', distAtr: -0.3 }] }
      }
    },
    '5m': {
      orderBlocks: { bullish: [], bearish: [] },
      recentFairValueGaps: [{ side: 'BULL', low: 99.0, high: 99.6, ce50: 99.3 }],
      candle: { direction: 'BULL', bodyPct: 62, upperWickPct: 8, lowerWickPct: 30, rangeAtr: 1.1 }
    },
    '1h': { breakOfStructure: 'UP', swingStructure: { state: 'BULLISH', event: 'BOS_UP' } }
  };
  const fibo = {
    zones: [{ side: 'LONG', top: 100.2, bottom: 98.0, equilibrium: 99.1, ote: { from: 98.5, to: 99.4 }, state: 'WAITING' }]
  };
  const hc = spLib.extractHumanChart(analyzed, fibo, 99.2);
  assert.equal(hc.orderBlocks.length, 2, 'must flatten engine.js {bullish,bearish} orderBlocks');
  assert.equal(hc.orderBlocks[0].near, true, 'price 99.2 must be near BULL OB 98.5-99.8');
  assert.equal(hc.fvg.length, 1, 'must fall through to 5m FVG when 15m FVG array is empty');
  assert.equal(hc.fiboOte.zones.length, 1);
  assert.equal(hc.fiboOte.zones[0].low, 98);
  assert.equal(hc.fiboOte.zones[0].high, 100.2);
  assert.equal(hc.fiboOte.inOte, true, 'price 99.2 inside active LONG Fibo OTE 98.5-99.4');
  assert.equal(hc.fiboOte.zone, 'DISCOUNT');
  assert.equal(hc.fiboOte.fib618, 98.82);
  assert.equal(hc.trendLines.length, 2, 'must extract engine.js upSupport & downResistance');
  assert.equal(hc.trendLines[0].kind, 'UP_SUPPORT');
  assert.equal(hc.trendLines[0].price, 99.1);
  assert.equal(hc.trendLines[0].active, true);
  assert.equal(hc.moneyZones.avwapLow, 99);
  assert.equal(hc.moneyZones.effort, 'DOWN_EXHAUSTION');
  assert.equal(hc.wicksAndTraps.m5Candle.lowerWickPct, 30);
  assert.equal(hc.wicksAndTraps.breakoutTraps.length, 1);

  // 2) scanTick warms universe symbols and forwards Binance derivatives to Committee & JEV
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r220-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: false, live: false, jevEnabled: true, committeeEnabled: true });
  const warmed = [];
  let commDeriv = null, jevDeriv = null;
  const c5 = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15 = mkSweep15();
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'),
    testMode: () => true, armed: () => false, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 6 }],
    fetchBook: async () => ({ bid: c15.at(-1).close, ask: c15.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5, '15m': c15 }),
    warmSymbol: sym => warmed.push(sym),
    derivativesOf: async () => ({ available: true, oi: { delta5mPct: 1.45 }, funding: { ratePct: 0.01 } }),
    committeeVote: async p => { commDeriv = p.derivatives; return { voters: 4, approve: 3, reject: 1, majority: 'APPROVE', votes: [] }; },
    jevEntry: async p => { jevDeriv = p.derivatives; return { ok: true, decision: 'APPROVE', p1R: 0.65, confidence: 0.30, entryStyle: 'SMART_LIMIT' }; }
  });
  await sp.scanTick();
  assert.deepEqual(warmed, ['SOLUSDT']);
  assert.equal(commDeriv?.oi?.delta5mPct, 1.45, 'committee receives Binance OI/Funding derivatives');
  assert.equal(jevDeriv?.funding?.ratePct, 0.01, 'JEV receives Binance OI/Funding derivatives');
  assert.equal(sp.status().lastChart?.derivatives?.oi?.delta5mPct, 1.45);

  // 3) Static contract checks: server.js ensureSymbol (not broken .ensure), office.html zero-freeze keepTv & offscreen preloader, office-server PNG cache
  const bh = path.join(__dirname, '..');
  const srv = fs.readFileSync(path.join(bh, 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  const osrv = fs.readFileSync(path.join(bh, 'office-dashboard', 'office-server.js'), 'utf8');
  assert.match(srv, /market\.marketStream\?\.ensureSymbol\?\./, 'must call ensureSymbol on marketStream');
  assert.match(srv, /async function spartacusDerivatives/);
  assert.match(srv, /function spartacusMicrostructure/);
  assert.match(html, /const oldTv=document\.getElementById\('spTvBox'\),keepTv=!!oldTv;/, 'live chart box MUST never be destroyed on 5s refresh');
  assert.match(html, /const pre=new Image\(\);/, 'live chart MUST preload PNG offscreen');
  assert.match(osrv, /chartPngCache/, 'office-server caches /api/chart PNG for 15s');
});

test('R2544.221 SPARTACUS V2: BREAK_RETEST_15M, Committee evidence, JEV p1R EV gate, 30s drift abort, auto +1.2R partial & Office detailed entry/exit ledger', async () => {
  // 1) BREAK_RETEST_15M clean detection (prev15 breaks prior20 high, last15 retests & holds with volume)
  const k15 = [];
  for (let i = 0; i < 36; i++) {
    const o = 100 + (i % 4) * 0.2;
    k15.push({ openTime: i * 900000, closeTime: (i + 1) * 900000 - 1, open: o, high: o + 0.5, low: o - 0.4, close: o + 0.1, volume: 1000 });
  }
  const p20Hi = Math.max(...k15.slice(-22, -2).map(x => x.high));
  k15[0].high = 105;
  // prev15 breaks p20Hi, last15 retests p20Hi and closes strong above with 1.5x vol
  k15[k15.length - 2] = { openTime: 34 * 900000, closeTime: 35 * 900000 - 1, open: p20Hi - 0.2, high: p20Hi + 0.9, low: p20Hi - 0.3, close: p20Hi + 0.7, volume: 1800 };
  k15[k15.length - 1] = { openTime: 35 * 900000, closeTime: 36 * 900000 - 1, open: p20Hi + 0.2, high: p20Hi + 1.1, low: p20Hi - 0.05, close: p20Hi + 0.95, volume: 1600 };
  const k5 = mkCandles(36, p20Hi, 0.05);
  const evBr = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '5m': k5, '15m': k15 }, cfg: spLib.normalizeConfig({ longEnabled: true, shortEnabled: false }) });
  assert.equal(evBr.ok, true, 'BREAK_RETEST_15M detected: ' + JSON.stringify(evBr));
  assert.equal(evBr.best.setup, 'BREAK_RETEST_15M');
  assert.equal(evBr.best.side, 'LONG');
  assert.ok(evBr.best.entryReasonTr && evBr.best.entryReasonTr.includes('15m S/R'));

  // 2) Unanimous disagreement from committee, Goxel and L2 reaches JEV.
  const root1 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v2-comm-'));
  spLib.writeConfig(root1, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true });
  let jevCalled = 0;
  let sent;
  const spComm = spLib.createSpartacus({
    root: root1, dataDir: path.join(root1, 'data'), testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: k15.at(-1).close, ask: k15.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': k5, '15m': k15 }),
    goxelCheck: async () => ({ L: { checked: true, ok: false, against: 5 } }),
    microstructureOf: async () => ({ state: 'TRAP_RISK_HIGH', l2DepthUsd: 5000 }),
    committeeVote: async () => ({ voters: 3, approve: 0, reject: 3, majority: 'REJECT', votes: [] }),
    jevEntry: async packet => { sent = packet; jevCalled++; return { ok: true, decision: 'APPROVE', p1R: 0.70, confidence: 0.80 }; }
  });
  await spComm.scanTick();
  assert.equal(jevCalled, 1, 'unanimous Committee disagreement reaches JEV as evidence');
  assert.equal(spComm.status().telemetry.evGate.passed, 1);
  assert.equal(sent.candidate.ownerTF, '15m');
  assert.equal(sent.goxel.against, 5);
  assert.equal(sent.microstructure.state, 'TRAP_RISK_HIGH');
  assert.equal(sent.committee.reject, 3);

  // 3) JEV Negative Expected Value (p1R = 0.45) blocks entry even when decision=APPROVE
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v2-ev-'));
  spLib.writeConfig(root2, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: false, evMinR: 0.05 });
  const spEv = spLib.createSpartacus({
    root: root2, dataDir: path.join(root2, 'data'), testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: k15.at(-1).close, ask: k15.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': k5, '15m': k15 }),
    jevEntry: async () => ({ ok: true, decision: 'APPROVE', p1R: 0.45, confidence: 0.70 })
  });
  await spEv.scanTick();
  assert.equal(spEv.status().telemetry.blocked.SPARTACUS_NEGATIVE_EV, 1, 'p1R=0.45 MUST fail EV gate');
  assert.equal(spEv.status().telemetry.evGate.evOnly, 1);

  // Reproduce the low-confidence approval using the exact legacy settings read path.
  const root224 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v224-entry-'));
  fs.mkdirSync(path.join(root224, 'config'));
  fs.writeFileSync(path.join(root224, 'config', 'spartacus.json'), JSON.stringify({ geriCekilmeR: 0, 
    live: true, committeeEnabled: false, jevConfMin: 0.38, marginQuote: 35, leverage: 10
  }));
  const entryOrders = [], protectiveStops = [];
  let edgeOnWire;
  const sp224 = spLib.createSpartacus({
    root: root224, testMode: () => false, armed: () => true, autoTimers: false,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }), credentialsReady: () => true,
    fetchUniverse: async () => ['SOLUSDT', 'ATUSDT'].map(symbol => ({ symbol, quoteVolume: 19e6 })),
    fetchBook: async sym => ({ bid: evBr.best.px, ask: evBr.best.px * (sym === 'SOLUSDT' ? 1.0005 : 1.002), bq: 2, aq: 2 }),
    fetchFrames: async () => ({ '5m': k5, '15m': k15 }),
    jevEntry: async ({ evCalibration }) => {
      edgeOnWire = evCalibration;
      return { ok: true, decision: 'APPROVE', p1R: 0.52, confidence: 0.06, entryStyle: 'SMART_LIMIT' };
    },
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{
          symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' },
            { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }]
        }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (endpoint === '/fapi/v1/order') {
          entryOrders.push({ method, ...params });
          return { executedQty: params.quantity, avgPrice: String(evBr.best.px) };
        }
        return {};
      },
      async placeRunnerStop(stop) { protectiveStops.push(stop); return { ok: true, algoId: 23 }; }
    }
  });
  for (let i = 0; i < 16; i++) await sp224.scanTick();
  const st224 = sp224.status();
  assert.equal(entryOrders.length, 1, 'the saved legacy default must not choke the qualified approval');
  assert.equal(entryOrders[0].side, 'BUY');
  assert.equal(protectiveStops.length, 1);
  assert.ok(protectiveStops[0].triggerPrice < evBr.best.px);
  assert.equal(st224.telemetry.evGate.passed, 1);
  assert.equal(st224.telemetry.entriesOpened, 1);
  assert.equal(st224.telemetry.blocked.SPARTACUS_SPREAD_TOO_WIDE, 16);
  assert.equal(st224.universe[1].skipReason, 'SPARTACUS_SPREAD_TOO_WIDE');
  assert.equal(st224.recentDecisions[0].action, 'OPEN');
  assert.deepEqual(edgeOnWire, { winR: 1.25, minEvR: 0.05, minConfidence: 0.04 });
  assert.equal(st224.open[0].marginQuote, 35);
  assert.equal(st224.open[0].leverage, 10);

  const mirror = bars => bars.map(c => ({ ...c, open: 200 - c.open, high: 200 - c.low, low: 200 - c.high, close: 200 - c.close }));
  const shortFrames = { '5m': mirror(k5), '15m': mirror(k15) };
  const shortCandidate = spLib.evaluateCandidate({ sym: 'ETHUSDT', frames: shortFrames }).best;
  assert.equal(shortCandidate?.side, 'SHORT');
  const shortRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v224-short-'));
  spLib.writeConfig(shortRoot, { geriCekilmeR: 0,  live: true, committeeEnabled: false, entryMode: 'MARKET' });
  const shortOrders = [], shortStops = [];
  let shortConfidence = 0.03;
  const shortLane = spLib.createSpartacus({
    root: shortRoot, testMode: () => false, armed: () => true, autoTimers: false,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }), credentialsReady: () => true,
    fetchUniverse: async () => [{ symbol: 'ETHUSDT', rank: 18, quoteVolume: 19e6 }],
    fetchFrames: async () => shortFrames,
    fetchBook: async () => ({ bid: shortCandidate.px * 0.9998, ask: shortCandidate.px * 1.0002, bq: 5, aq: 5 }),
    jevEntry: async () => ({ ok: true, decision: 'APPROVE', p1R: 0.56, confidence: shortConfidence, entryStyle: 'MARKET_NOW' }),
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{
          symbol: 'ETHUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1' },
            { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }]
        }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (endpoint === '/fapi/v1/order') {
          shortOrders.push({ method, ...params });
          return { orderId: 221349, clientOrderId: params.newClientOrderId, symbol: params.symbol, side: params.side, executedQty: params.quantity, avgPrice: String(shortCandidate.px) };
        }
        return {};
      },
      async placeRunnerStop(stop) { shortStops.push(stop); return { ok: true, algoId: 24 }; }
    }
  });
  await shortLane.scanTick();
  assert.equal(shortLane.status().telemetry.evGate.confidenceOnly, 1);
  assert.equal(shortOrders.length, 0);
  shortConfidence = 0.04;
  await shortLane.scanTick();
  assert.equal(shortOrders.length, 1);
  assert.equal(shortOrders[0].side, 'SELL');
  assert.equal(shortOrders[0].type, 'MARKET');
  assert.ok(shortStops[0].triggerPrice > shortCandidate.px);

  // 4) Pre-order 30s price drift guard aborts chased entry (>25 bps jump after JEV approval)
  const root3 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v2-drift-'));
  spLib.writeConfig(root3, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: false, maxDriftBps: 25 });
  let bookCalls = 0, ordersPlaced = 0;
  const basePx = k15.at(-1).close;
  const spDrift = spLib.createSpartacus({
    root: root3, dataDir: path.join(root3, 'data'), testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => {
      bookCalls++;
      const px = bookCalls === 1 ? basePx : basePx * 1.0045; // +45 bps chase!
      return { bid: px, ask: px * 1.0002, bq: 50, aq: 50 };
    },
    fetchFrames: async () => ({ '5m': k5, '15m': k15 }),
    jevEntry: async () => ({ ok: true, decision: 'APPROVE', p1R: 0.68, confidence: 0.75 }),
    transport: { _fetchJson: async () => { ordersPlaced++; return {}; } }
  });
  await spDrift.scanTick();
  assert.equal(ordersPlaced, 0, '45 bps chased price MUST abort before order');
  assert.equal(spDrift.status().telemetry.blocked.SPARTACUS_PRICE_DRIFT_STALE, 1);

  // 5) Contract checks: server.js buildMarketMakerEvidence + 16-coin VOLATIL universe, jev-decision p_1r, office.html detailed entry/exit ledger #spTradesBox
  const bh = path.join(__dirname, '..');
  const srv = fs.readFileSync(path.join(bh, 'server.js'), 'utf8');
  const jevSrc = fs.readFileSync(path.join(bh, 'jev-decision.js'), 'utf8');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(srv, /buildMarketMakerEvidence/, 'server wires market-maker-evidence into SPARTACUS');
  assert.match(srv, /tier:'VOLATIL'/, 'server expands universe with top volatile opportunities');
  assert.match(jevSrc, /p_1r:\{type:'noul'/, 'JEV entry asks calibrated p_1r probability');
  assert.match(jevSrc, /chartPulse/, 'JEV manage receives live chartPulse');
  assert.match(html, /id="spTradesBox"/, 'Office renders detailed SPARTACUS entry/exit ledger');
  assert.match(html, /Ayrıntılı SPARTACUS Giriş &amp; Çıkış Defteri/);
});

test('R2544.222 SPARTACUS: high-vol L1 THIN_BOOK fix, live chartsBySym + derivatives/L2/Liq, 2-bar BREAK_RETEST, clean SPARTACUS chart & Office coin-matched chips', async () => {
  // 1) High-volume coin ($85M, spread 6.2 bps, momentary $5.66 L1 tick) MUST pass liquidityCheck (no false THIN_BOOK!)
  const lcHighVol = spLib.liquidityCheck({ bid: 1.0, ask: 1.00062, bq: 5.66, aq: 5.66, quoteVolume: 86e6 });
  assert.equal(lcHighVol.ok, true, 'high-vol $86M coin with momentary $5.66 L1 tick must NOT be false-rejected as THIN_BOOK');
  // Truly dead book with L2 depth < $1500 is still rejected
  const lcDeadL2 = spLib.liquidityCheck({ bid: 1.0, ask: 1.0002, bq: 50, aq: 50, quoteVolume: 86e6, l2DepthUsd: 400 });
  assert.equal(lcDeadL2.ok, false);
  assert.equal(lcDeadL2.reason, 'SPARTACUS_THIN_BOOK');
  const midVolumeBook = { bid: 1, ask: 1.00062, bq: 5.66, aq: 5.66, quoteVolume: 19e6 };
  assert.equal(spLib.liquidityCheck(midVolumeBook).ok, true);
  assert.equal(spLib.liquidityCheck({ ...midVolumeBook, bq: 1 }).reason, 'SPARTACUS_THIN_BOOK');
  assert.equal(spLib.liquidityCheck({ ...midVolumeBook, l2DepthUsd: 400 }).reason, 'SPARTACUS_THIN_BOOK');
  assert.equal(spLib.liquidityCheck({ ...midVolumeBook, cfg: spLib.normalizeConfig({ minQuoteVolume: 20e6 }) }).reason, 'SPARTACUS_LOW_VOLUME');

  // 2) scanTick ALWAYS populates chartsBySym with live derivatives, micro, liq & skipReason (never wipes lastChart!)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v222-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: false, live: false });
  const k5Flat = mkCandles(36, 100, 0.01);
  const k15Flat = mkCandles(36, 100, 0.02);
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), testMode: () => true, armed: () => false, autoTimers: false,
    fetchUniverse: async () => [
      { symbol: 'FIGHTUSDT', tier: 'TOP6', rank: 1, quoteVolume: 650e6, priceChangePercent: 83, lastPrice: k5Flat.at(-1).close },
      { symbol: 'GTLBUSDT', tier: 'TOP6', rank: 3, quoteVolume: 31e6, priceChangePercent: 33, lastPrice: k5Flat.at(-1).close }
    ],
    fetchBook: async () => ({ bid: k5Flat.at(-1).close, ask: k5Flat.at(-1).close * 1.0002, bq: 20, aq: 20 }),
    fetchFrames: async () => ({ '5m': k5Flat, '15m': k15Flat }),
    derivativesOf: async sym => ({ available: true, oi: { delta5mPct: sym === 'FIGHTUSDT' ? 2.4 : -1.1 }, funding: { ratePct: 0.01 }, takerBuySellRatio: 1.15, topTraderPosLS: 1.3 }),
    microstructureOf: sym => ({ available: true, state: 'NEUTRAL', depth20Imbalance: sym === 'FIGHTUSDT' ? 0.18 : -0.09, l2DepthUsd: 25000 }),
    liquidationsOf: sym => ({ events24h: sym === 'FIGHTUSDT' ? 42 : 17, above24h: [], below24h: [] })
  });
  await sp.scanTick();
  const st = sp.status();
  assert.ok(st.chartsBySym && st.chartsBySym.FIGHTUSDT && st.chartsBySym.GTLBUSDT, 'chartsBySym populated for every scanned coin');
  assert.equal(st.chartsBySym.FIGHTUSDT.derivatives?.available, true, 'FIGHTUSDT derivatives populated even without setup');
  assert.equal(st.chartsBySym.GTLBUSDT.derivatives?.oi?.delta5mPct, -1.1, 'GTLBUSDT has its own derivatives');
  assert.equal(st.chartsBySym.FIGHTUSDT.liq?.events24h, 42, '24h liquidations populated on every scan');
  assert.equal(st.lastChart?.derivatives?.available, true, 'lastChart retains live derivatives');
  assert.ok(st.universe[0].skipReason, 'universe row exposes skipReason for full radar transparency');

  // 3) Contract checks: market.js SPARTACUS chart banner, server.js bulk book + HTF cache + source=spartacus, office.html coin-matched chips & spFmtPx
  const bh = path.join(__dirname, '..');
  const mkt = fs.readFileSync(path.join(bh, 'market.js'), 'utf8');
  const srv = fs.readFileSync(path.join(bh, 'server.js'), 'utf8');
  const osrv = fs.readFileSync(path.join(bh, 'office-dashboard', 'office-server.js'), 'utf8');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(mkt, /SPARTACUS FIBO OTE/, 'market.js renders clean SPARTACUS FIBO banner without ZIRVE-5');
  assert.match(srv, /async function spartacusFetchBook/, 'server.js uses bulk bookTicker cache for fast scans');
  assert.match(srv, /spHtfCache/, 'server.js caches 1h/4h klines for 3 minutes');
  assert.match(srv, /isSpartacusChart/, 'server.js supports source=spartacus on /chart/png');
  assert.match(osrv, /source==='spartacus'/, 'office-server forwards source=spartacus to /chart/png');
  assert.match(html, /function spBuildChartMeta/, 'Office chart chips dynamically match selected coin via chartsBySym');
  assert.match(html, /function spFmtPx/, 'Office formats entry/exit/stop prices cleanly');
  assert.match(html, /\.sp-wrap \.an-neg\{color:#ff7582/, 'Office SPARTACUS negative PnL uses high-contrast coral red');
});

test('R2544.225 SPARTACUS leak fixes: JEV reject cooldown prevents nagging, early TIGHTEN blocked (<+0.55R), BR5M disabled, >=40M L1 THIN_BOOK fixed', async () => {
  // 1) Losing BREAK_RETEST_5M removed from active SETUP_TYPES
  assert.equal(spLib.SETUP_TYPES.includes('BREAK_RETEST_5M'), false);

  // 2) L2 depth bypasses momentary L1 dip on liquid coins; dead L2 still rejected
  const lcL2 = spLib.liquidityCheck({ bid: 1.0, ask: 1.0002, bq: 0.95, aq: 0.95, quoteVolume: 55e6, l2DepthUsd: 12000 });
  assert.equal(lcL2.ok, true, 'healthy L2 depth must bypass momentary $0.95 L1 tick');
  const lcDead = spLib.liquidityCheck({ bid: 1.0, ask: 1.0002, bq: 0.2, aq: 0.2, quoteVolume: 55e6 });
  assert.equal(lcDead.ok, false);
  assert.equal(lcDead.reason, 'SPARTACUS_THIN_BOOK');

  // 3) JEV REJECT triggers 15-min per-(sym+side) rejectCooldown so 2nd scan does NOT nag JEV again
  const k15 = [];
  for (let i = 0; i < 36; i++) {
    const o = 100 + (i % 4) * 0.2;
    k15.push({ openTime: i * 900000, closeTime: (i + 1) * 900000 - 1, open: o, high: o + 0.5, low: o - 0.4, close: o + 0.1, volume: 1000 });
  }
  const p20Hi = Math.max(...k15.slice(-22, -2).map(x => x.high));
  k15[0].high = 105;
  k15[k15.length - 2] = { openTime: 34 * 900000, closeTime: 35 * 900000 - 1, open: p20Hi - 0.2, high: p20Hi + 0.9, low: p20Hi - 0.3, close: p20Hi + 0.7, volume: 1800 };
  k15[k15.length - 1] = { openTime: 35 * 900000, closeTime: 36 * 900000 - 1, open: p20Hi + 0.2, high: p20Hi + 1.1, low: p20Hi - 0.05, close: p20Hi + 0.95, volume: 1600 };
  const k5 = mkCandles(36, p20Hi, 0.05);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v225-'));
  spLib.writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: false, cooldownMin: 15 });
  let jevCalls = 0, nowMs = 1_700_000_000_000;
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), testMode: () => true, armed: () => true, autoTimers: false, clock: () => nowMs,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: k15.at(-1).close, ask: k15.at(-1).close * 1.0002, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': k5, '15m': k15 }),
    jevEntry: async () => { jevCalls++; return { ok: true, decision: 'REJECT', p1R: 0.45, confidence: 0.20 }; }
  });
  await sp.scanTick();
  assert.equal(jevCalls, 1);
  nowMs += 45_000; // 45s later: MUST NOT re-call JEV on same rejected setup!
  await sp.scanTick();
  assert.equal(jevCalls, 1, 'JEV reject cooldown must prevent nagging within 15 min');
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_REJECT_COOLDOWN, 1);
  k15.at(-1).closeTime += 900000;
  await sp.scanTick();
  assert.equal(jevCalls, 2, 'a new closed 15m confirmation may be judged without waiting out the previous rejection');

  // 4) Early TIGHTEN at +0.25R is blocked with TIGHTEN_TOO_EARLY (stops choking trades into commissions!)
  const lot = {
    id: 't225', sym: 'USARUSDT', side: 'LONG', setup: 'FIBO_OB_SFP_CONFLUENCE', mode: 'TEST', status: 'OPEN',
    entryPrice: 100, curPx: 100.25, curPct: 0.0025, bestPct: 0.0025, worstPct: 0, slPct: 0.01,
    stopPx: 99.0, initialStopPx: 99.0, targetPx: 102.0, qty: 1, origQty: 1, tickSize: 0.01, lotStep: 0.01, minQty: 0.01,
    leverage: 10, marginQuote: 30, stopAlgoId: 'a1', stopPhase: 'KORUMA', stopMoves: 0, openedAt: nowMs
  };
  sp._test.lots.set(lot.id, lot);
  const earlyRes = await sp.applyJevManage(lot.id, 'TIGHTEN', { now: nowMs + 60000 });
  assert.equal(earlyRes.ok, false);
  assert.equal(earlyRes.reason, 'TIGHTEN_TOO_EARLY');
});

test('R2544.226 SPARTACUS Unified Brain Advisor: reads historical archive lessons (top3/z5/anlik), generates actionable advisories for JEV & Office', () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-v226-brain-'));
  fs.mkdirSync(path.join(tmpData, 'anlik'), { recursive: true });
  fs.writeFileSync(path.join(tmpData, 'top3-hunter-state.json'), JSON.stringify({
    lessons: [
      { symbol: 'WEAKUSDT', side: 'LONG', mode: 'LIVE', rMultiple: -0.9, netPnl: -4.5, verdict: 'LOSS', lessonTr: 'WEAK tepe kovalamada stop oldu' },
      { symbol: 'WEAKUSDT', side: 'LONG', mode: 'LIVE', rMultiple: -0.8, netPnl: -4.0, verdict: 'LOSS', lessonTr: 'WEAK destek tutmadı' },
      { symbol: 'WEAKUSDT', side: 'LONG', mode: 'LIVE', rMultiple: -0.7, netPnl: -3.5, verdict: 'LOSS' },
      { symbol: 'WEAKUSDT', side: 'LONG', mode: 'LIVE', rMultiple: -0.6, netPnl: -3.0, verdict: 'LOSS' },
      { symbol: 'STARUSDT', side: 'SHORT', mode: 'LIVE', rMultiple: 1.2, netPnl: 6.0, verdict: 'WIN', lessonTr: 'STAR direnç dönüşü temiz çalıştı' },
      { symbol: 'STARUSDT', side: 'SHORT', mode: 'LIVE', rMultiple: 0.9, netPnl: 4.5, verdict: 'WIN' },
      { symbol: 'STARUSDT', side: 'SHORT', mode: 'LIVE', rMultiple: 0.8, netPnl: 4.0, verdict: 'WIN' }
    ],
    z5: { lessons: [{ symbol: 'STARUSDT', side: 'SHORT', mode: 'LIVE', rMultiple: 0.7, netPnl: 3.5, verdict: 'WIN' }] }
  }));
  fs.writeFileSync(path.join(tmpData, 'anlik', 'anlik-dersler.json'), JSON.stringify([
    { symbol: 'WEAKUSDT', side: 'LONG', mode: 'TEST', rMultiple: -0.5, netPnl: -1.0, verdict: 'LOSS' }
  ]));
  const brain = spLib.createSpartacusBrain({ dataDir: tmpData });
  const setup = 'SWEEP_RECLAIM';
  brain.record({ id: 'space', fillsVerified:true, exitQuantityComplete:true, sym: 'SPACEUSDT', side: 'LONG', setup, mode: 'LIVE', netUsd: -3.3473, rMultiple: -0.8453, mfeR: 0.54, maeR: -0.95, feeUsd: 0.30, qty: 3, entry: 100, marginQuote: 30, leverage: 10, slPct: 0.0132, why: 'JEV_CIK' });
  brain.record({ id: 'aria', fillsVerified:true, exitQuantityComplete:true, sym: 'ARIAUSDT', side: 'SHORT', setup: 'FIBO_OB_SFP_CONFLUENCE', mode: 'LIVE', netUsd: 1.1841, rMultiple: 0.3326, mfeR: 0.55, feeUsd: 0.40, why: 'STOP' });
  brain.record({ id: 'paper', sym: 'WEAKUSDT', side: 'LONG', setup, mode: 'TEST', netUsd: 100, rMultiple: 10 });
  brain.record({ id: 'missing-fill', sym: 'WEAKUSDT', side: 'LONG', setup, mode: 'LIVE', netUsd: 0, fillsVerified: false });
  const restored = spLib.createSpartacusBrain({ dataDir: tmpData });
  const ctxWeak = restored.jevContext('WEAKUSDT', 'LONG', setup, 'LIVE');
  assert.equal(ctxWeak.archive.counts.total, 9);
  assert.equal(ctxWeak.archive.liveOverall, undefined);
  assert.equal(ctxWeak.archive.thisSideLive, undefined);
  assert.ok(ctxWeak.archive.coinLessons.some(x => x.source === 'TOP3' && x.mode === 'LIVE'));
  assert.ok(!ctxWeak.advisories.some(a => a.includes('WEAKUSDT') || a.includes('STARUSDT')));
  assert.equal(ctxWeak.overall.n, 2);
  assert.ok(ctxWeak.cases.some(x => x.sym === 'ARIAUSDT' && x.netR > 0));
  const loss = ctxWeak.cases.find(x => x.sym === 'SPACEUSDT');
  assert.equal(loss.netR, -0.8453);
  assert.equal(loss.hypothesis.estimatedNetRAtThreshold, 0.4242);
  assert.match(loss.hypothesis.premise, /assumes a fill/);

  const bh = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(bh, 'office-dashboard', 'public', 'office.html'), 'utf8');
  const jevSrc = fs.readFileSync(path.join(bh, 'jev-decision.js'), 'utf8');
  assert.match(html, /id="spBrainAdv"/, 'Office renders Unified Brain advisories card');
  assert.match(jevSrc, /brain\.advisories/, 'JEV prompt explicitly references brain.advisories');
});
