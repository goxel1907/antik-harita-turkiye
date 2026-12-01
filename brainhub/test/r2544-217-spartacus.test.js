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
    if (i === n - 1 && sweep === 'LOW') {
      const priorMin = Math.min(...out.slice(-13, -1).map(x => x.low));
      l = priorMin * 0.992;
      const bodyC = priorMin * 1.004;
      out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: priorMin * 0.998, high: bodyC * 1.002, low: l, close: bodyC, volume: volSpike ? 2600 : 1100 });
      px = bodyC; continue;
    }
    if (i === n - 1 && sweep === 'HIGH') {
      const priorMax = Math.max(...out.slice(-13, -1).map(x => x.high));
      h = priorMax * 1.008;
      const bodyC = priorMax * 0.996;
      out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: priorMax * 1.002, high: h, low: bodyC * 0.998, close: bodyC, volume: volSpike ? 2600 : 1100 });
      px = bodyC; continue;
    }
    if (i === n - 1 && volSpike) v = 2600;
    out.push({ openTime: i * 300000, closeTime: (i + 1) * 300000 - 1, open: o, high: h, low: l, close: c, volume: v });
    px = c;
  }
  return out;
}

test('R2544.217 SPARTACUS: defaults fail-closed and config clamps margin/leverage/spread', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-cfg-'));
  const d = spLib.readConfig(root);
  assert.equal(d.test, false, 'TEST default fail-closed');
  assert.equal(d.live, false, 'LIVE default fail-closed');
  assert.equal(d.longEnabled, true);
  assert.equal(d.shortEnabled, true);
  assert.equal(d.entryMode, 'SMART_LIMIT');

  const saved = spLib.writeConfig(root, { marginQuote: 25, leverage: 80, maxPositions: 25, maxSpreadBps: 99, entryMode: 'MARKET', test: true });
  assert.equal(saved.marginQuote, 25);
  assert.equal(saved.leverage, 50, 'leverage clamped to 50');
  assert.equal(saved.maxPositions, 20, 'maxPositions clamped to 20');
  assert.equal(saved.maxSpreadBps, 25, 'maxSpreadBps clamped to 25');
  const custom = spLib.writeConfig(root, { marginQuote: 120, leverage: 35, maxPositions: 8 });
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
  const c15L = mkCandles(36, 95, 0.25);
  const c1hL = mkCandles(36, 90, 0.35);
  const evL = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '5m': { candles: c5L }, '15m': { candles: c15L }, '1h': { candles: c1hL } }, cfg });
  assert.equal(evL.ok, true, 'LONG sweep reclaim detected: ' + JSON.stringify(evL));
  assert.equal(evL.best.side, 'LONG');
  assert.equal(evL.best.setup, 'SWEEP_RECLAIM');
  assert.ok(evL.best.stopPct >= cfg.minStopPct && evL.best.stopPct <= cfg.maxStopPct);
  assert.ok(evL.best.rr >= 2.0);
  assert.ok(evL.best.stopPx < evL.best.px && evL.best.targetPx > evL.best.px);

  const c5S = mkCandles(36, 100, -0.15, { sweep: 'HIGH', volSpike: true });
  const c15S = mkCandles(36, 105, -0.25);
  const c1hS = mkCandles(36, 110, -0.35);
  const evS = spLib.evaluateCandidate({ sym: 'ETHUSDT', frames: { '5m': { candles: c5S }, '15m': { candles: c15S }, '1h': { candles: c1hS } }, cfg });
  assert.equal(evS.ok, true, 'SHORT sweep reclaim detected: ' + JSON.stringify(evS));
  assert.equal(evS.best.side, 'SHORT');
  assert.equal(evS.best.setup, 'SWEEP_RECLAIM');
  assert.ok(evS.best.stopPx > evS.best.px && evS.best.targetPx < evS.best.px);

  // Overbought RSI (>= 78) MUST be blocked by anti-chase shield
  const c15Hot = mkCandles(36, 95, 0.5, { chase: true });
  const evHot = spLib.evaluateCandidate({ sym: 'HOTUSDT', frames: { '5m': c5L, '15m': c15Hot, '1h': c1hL }, cfg: spLib.normalizeConfig({ longEnabled: true, shortEnabled: false }) });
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
  spLib.writeConfig(root, { enabled: true, test: true, live: false, marginQuote: 20, leverage: 15, entryMode: 'MARKET' });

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
  spLib.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 20, leverage: 15 });

  let opened = 0;
  const c5L = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15L = mkCandles(36, 95, 0.25);
  const c1hL = mkCandles(36, 90, 0.35);

  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: 100, ask: 100.02, bq: 50, aq: 50 }),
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
      const payload = capturedBody.includes('R2544.217_SPARTACUS_MANAGE')
        ? { answers: { pos_1: { choice: 'TIGHTEN' } }, usage: { cost: 0.001 } }
        : { answers: { decision: { choice: 'APPROVE' }, entry_style: { choice: 'SMART_LIMIT' }, leverage: { choice: 'LEV_15' } }, usage: { cost: 0.001 } };
      return {
        ok: true, status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload)
      };
    }
  });
  const eRes = await jev.sovereignSpartacusEntry({ sym: 'SOLUSDT', candidate: { side: 'LONG', setup: 'SWEEP_RECLAIM', px: 100, stopPx: 99, targetPx: 102.5, stopPct: 0.01, rr: 2.5 } });
  assert.equal(eRes.ok, true, 'eRes ok: ' + JSON.stringify(eRes));
  assert.equal(eRes.decision, 'APPROVE');
  assert.equal(eRes.entryStyle, 'SMART_LIMIT');
  assert.ok(Buffer.byteLength(capturedBody, 'utf8') < 48000, 'JEV entry packet under 48 kB');

  const mRes = await jev.sovereignSpartacusManage({ openPositions: [{ id: 'sp1', sym: 'SOLUSDT', side: 'LONG', pnlR: 1.4 }] });
  assert.equal(mRes.ok, true, 'mRes ok: ' + JSON.stringify(mRes));
  assert.equal(mRes.posActions.length, 1);
  assert.equal(mRes.posActions[0].id, 'sp1');
  assert.equal(mRes.posActions[0].action, 'TIGHTEN');
  assert.ok(Buffer.byteLength(capturedBody, 'utf8') < 48000, 'JEV manage packet under 48 kB');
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

test('R2544.218 SPARTACUS fail-closed: JEV unavailable blocks unless Committee approves >= 2; mobileStatus projects spartacus', async () => {
  const { mobileStatus } = require('../mobile-status');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fc-'));
  spLib.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true, marginQuote: 20, leverage: 15, entryMode: 'MARKET' });

  const c5L = mkCandles(36, 100, 0.15, { sweep: 'LOW', volSpike: true });
  const c15L = mkCandles(36, 95, 0.25);
  const c1hL = mkCandles(36, 90, 0.35);

  let opened = 0;
  const spNoComm = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: 100, ask: 100.02, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5L, '15m': c15L, '1h': c1hL }),
    jevEntry: async () => ({ ok: false, reason: 'HTTP_402_NO_CREDITS' }),
    committeeVote: async () => ({ voters: 3, approve: 1, reject: 2, majority: 'REJECT' }),
    transport: { _fetchJson: async () => { opened++; return {}; } }
  });
  await spNoComm.scanTick();
  assert.equal(opened, 0, 'JEV unavailable + committee REJECT MUST block fail-closed');
  assert.equal(spNoComm.status().telemetry.blocked.SPARTACUS_JEV_UNAVAILABLE_NO_COMMITTEE_APPROVAL, 1);

  // When JEV is unavailable BUT Committee has >= 2 APPROVE majority -> failover records COMMITTEE_FAILOVER_APPROVE
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fc2-'));
  spLib.writeConfig(root2, { enabled: true, test: false, live: false, jevEnabled: true, committeeEnabled: true, marginQuote: 20, leverage: 15 });
  const spCommOk = spLib.createSpartacus({
    root: root2, dataDir: path.join(root2, 'data'),
    testMode: () => true, armed: () => true, autoTimers: false,
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', quoteVolume: 80e6, priceChangePercent: 5 }],
    fetchBook: async () => ({ bid: 100, ask: 100.02, bq: 50, aq: 50 }),
    fetchFrames: async () => ({ '5m': c5L, '15m': c15L, '1h': c1hL }),
    jevEntry: async () => ({ ok: false, reason: 'TIMEOUT' }),
    committeeVote: async () => ({ voters: 3, approve: 2, reject: 1, majority: 'APPROVE' })
  });
  await spCommOk.scanTick();
  const st2 = spCommOk.status();
  assert.ok(st2.recentDecisions.some(d => d.action === 'COMMITTEE_FAILOVER_APPROVE'), 'committee failover approve recorded');

  // mobileStatus projects compact spartacus for Android APK
  const m = mobileStatus({ spartacus: st2 });
  assert.equal(m.mobileFeatures, 'R2544.219');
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
  const c15 = mkCandles(36, 95, 0.25);
  const ev = spLib.evaluateCandidate({ sym: 'SOLUSDT', frames: { '5m': c5, '15m': c15 }, ticker: { tier: 'ADAY', rank: 8 } });
  assert.ok(ev.humanChart && Array.isArray(ev.humanChart.formations) && Array.isArray(ev.humanChart.orderBlocks) && Array.isArray(ev.humanChart.fvg) && Array.isArray(ev.humanChart.trendLines));
});
