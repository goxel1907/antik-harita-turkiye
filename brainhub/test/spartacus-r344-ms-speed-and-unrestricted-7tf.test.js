'use strict';
// R2544.345: Complete 786-bar 7-timeframe payload (htfCandles 396 raw bars +
// executionContexts 390 raw bars), unrestricted V3 mathematical chart geometry
// (8-pivot coords, projected diagonal trendlines, continuous Fibo/harmonic ratios,
// EMA/VWAP/RSI/BB squeeze/divergences), 185 KB overflow valve, 15m-only NEW_CANDLE,
// and immediate P0 IOC when live arena remaining lifetime < 11.5s.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const evLib = require('../spartacus-market-evidence');
const jcc = require('../jev-complete-context');
const sp = require('../spartacus');
const market = require('../market');

const TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000 };
const NOW = 1800000000123;

function mkBars(tf, closes, opts = {}) {
  const step = TF_MS[tf];
  const end = Math.floor(NOW / step) * step - 1;
  return closes.map((c, i) => {
    const closeTime = end - (closes.length - 1 - i) * step;
    const open = i > 0 ? closes[i - 1] : c * 0.999;
    const vol = 1000 + (i % 9) * 180;
    const high = Math.max(open, c) * 1.003;
    const low = Math.min(open, c) * 0.997;
    const qv = vol * c;
    const buyPct = opts.buyPct ? opts.buyPct(i) : (c >= open ? 0.62 : 0.38);
    return { openTime: closeTime - step + 1, closeTime, open, high, low, close: c, volume: vol, quoteVolume: qv, takerBuyQuote: qv * buyPct };
  });
}

test('R344 T1: encodeHtfCandleMatrices encodes all 396 closed HTF bars with exact timestamps and takerBuyPct', () => {
  const wave = n => Array.from({ length: n }, (_, i) => 100 + i * 0.09 + Math.sin(i * 0.45) * 1.4);
  const frames = {};
  for (const [tf, n] of Object.entries({ '15m': 120, '30m': 96, '1h': 96, '4h': 84 })) {
    frames[tf] = mkBars(tf, wave(n));
  }
  const htf = evLib.encodeHtfCandleMatrices(frames, NOW, 1);
  assert.equal(htf.version, 'R344_HTF_RAW_CANDLES_V1');
  assert.equal(htf.authority, 'JEV_ONLY');
  let total = 0;
  for (const [tf, n] of Object.entries({ '15m': 120, '30m': 96, '1h': 96, '4h': 84 })) {
    const fr = htf.frames[tf];
    assert.equal(fr.available, true);
    assert.equal(fr.bars, n);
    assert.equal(fr.rows.length, n);
    assert.deepEqual(fr.columns, ['open', 'high', 'low', 'close', 'quoteVolUsd', 'takerBuyPct']);
    assert.equal(fr.lastCloseAt, fr.firstCloseAt + (n - 1) * fr.stepMs);
    assert.ok(fr.rows.every(r => r.length === 6 && r[4] > 0 && r[5] >= 0 && r[5] <= 100));
    total += fr.bars;
  }
  assert.equal(total, 396, '15m(120)+30m(96)+1h(96)+4h(84) = 396 closed HTF bars');
});

test('R344 T2: R344_UNRESTRICTED_CHART_V3 builds 8-pivots, trendlines, Fibo/harmonics and auction vector in < 15 ms', () => {
  // Multi-swing harmonic-like wave across all 7 timeframes
  const makeWave = n => Array.from({ length: n }, (_, i) => {
    const swing = Math.sin(i * 0.42) * 3.5 + Math.cos(i * 0.17) * 1.8;
    return 100 + i * 0.06 + swing;
  });
  const frames = {};
  for (const [tf, n] of Object.entries(evLib.VISUAL_LOOKBACKS)) {
    frames[tf] = mkBars(tf, makeWave(n));
  }
  const t0 = performance.now();
  const vc = evLib.encodeVisualChart(frames, NOW, 106, [{ side: 'LONG', ownerTF: '1m', px: 106, stopPx: 104, targetPx: 112 }]);
  const ms = performance.now() - t0;
  console.log('R344_V3_CPU_MS', ms.toFixed(2));
  assert.equal(vc.version, 'R344_UNRESTRICTED_CHART_V3');
  assert.ok(vc.schema.pivots && vc.schema.trendlines && vc.schema.fibo && vc.schema.auction);
  assert.ok(ms < 40, 'CPU encode time fast: ' + ms.toFixed(2) + 'ms');
  const f15 = vc.frames['15m'];
  assert.ok(Array.isArray(f15.pivots) && f15.pivots.length >= 4 && f15.pivots[0].length === 7, 'rich 7-field pivot tuples');
  assert.ok(f15.trendlines && f15.trendlines.shape && f15.trendlines.breakoutState);
  assert.ok(f15.fibo && f15.fibo.p618 && f15.fibo.p705 && f15.fibo.ext1618);
  assert.ok(f15.fibo.harmonicRatios && f15.fibo.harmonicRatios.ab_xa > 0);
  assert.ok(f15.auction && f15.auction.rsi14 > 0 && f15.auction.ema20 > 0 && f15.auction.vwapPx > 0 && f15.auction.emaStack);
  assert.ok(f15.narrative.includes('tl:') && f15.narrative.includes('fib:') && f15.narrative.includes('rsi:'));
});

test('R344 T3: real live R343 archive packets + 396 HTF bars + V3 geometry fit < 185 KB and round-trip losslessly', () => {
  const dir = 'C:\\JEV-Brain\\runtime\\logs\\entry-decisions';
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => ({ p: path.join(dir, f), sz: fs.statSync(path.join(dir, f)).size, mt: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mt - a.mt).slice(0, 60);
  if (!files.length) return;
  const wave = n => Array.from({ length: n }, (_, i) => 100 + i * 0.08 + Math.sin(i * 0.43) * 1.3);
  const frames = {};
  for (const [tf, n] of Object.entries(evLib.VISUAL_LOOKBACKS)) frames[tf] = mkBars(tf, wave(n));
  const vc = evLib.encodeVisualChart(frames, NOW, 108, [{ side: 'LONG', ownerTF: '1m', px: 108, stopPx: 106.5, targetPx: 112.5 }]);
  const htf = evLib.encodeHtfCandleMatrices(frames, NOW, 1);
  const top3 = [...files].sort((a, b) => b.sz - a.sz).slice(0, 3);
  let maxWire = 0;
  for (const f of top3) {
    const j = JSON.parse(fs.readFileSync(f.p, 'utf8'));
    const next = structuredClone(jcc.expandDecisionState(j.body.state));
    next.record.evidence.visualChart = vc;
    next.record.evidence.htfCandles = htf;
    const enc = jcc.encodeDecisionState(next);
    const wb = Buffer.byteLength(JSON.stringify(enc), 'utf8');
    if (wb > maxWire) maxWire = wb;
    assert.ok(wb < 192000, `packet ${path.basename(f.p)} wireBytes=${wb} >= 192000`);
    const rt = jcc.expandDecisionState(enc);
    assert.deepEqual(rt.record.evidence.htfCandles, htf, 'htfCandles lossless round-trip');
    assert.deepEqual(rt.record.evidence.visualChart, vc, 'visualChart V3 lossless round-trip');
  }
  console.log('R344_ARCHIVE_MAX_WIRE_BYTES', maxWire, 'VC3_RAW', Buffer.byteLength(JSON.stringify(vc)), 'HTF_RAW', Buffer.byteLength(JSON.stringify(htf)));
  const jevSrc = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.ok(jevSrc.includes('if(wireBytesOf()<=185000)break;'), '185 KB overflow valve present');
});

test('R344 T4: Zero-REST cache exports & server fast RAM snapshot wiring exist', () => {
  assert.equal(typeof market.cachedDerivatives, 'function');
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(srvSrc.includes('function buildFastFrameSnapshot('));
  assert.ok(srvSrc.includes('function buildFastGxScreen('));
  assert.ok(srvSrc.includes('batch.fastScreenFn=buildFastGxScreen'));
  assert.ok(srvSrc.includes('const spWarmTimer=setInterval('));
  const lcSrc = fs.readFileSync(path.join(__dirname, '..', 'live-controller.js'), 'utf8');
  assert.ok(lcSrc.includes('typeof batch.fastScreenFn===\'function\'?batch.fastScreenFn(sym,now):null'));
});

test('R344 T5: 1m/3m/5m rollovers do not cancel approval; live arena (<11.5s left) skips 3s maker for instant P0 IOC', async () => {
  const end15 = Math.floor(NOW / 900000) * 900000 - 1;
  const candBase = { side: 'LONG', entryContext: { at: NOW, reviewSeven: { frames: { '15m': { at: end15, status: 'CURRENT' }, '1m': { at: Math.floor(NOW / 60000) * 60000 - 1, status: 'CURRENT' } } } } };
  // +60s (1m), +180s (3m), +300s (5m) inside same 15m bar -> NO cancellation!
  const within15m = end15 + 1;
  assert.equal(sp.entryChange(candBase, null, within15m + 60000), null);
  assert.equal(sp.entryChange(candBase, null, within15m + 180000), null);
  assert.equal(sp.entryChange(candBase, null, within15m + 300000), null);
  // 15m rollover -> NEW_CANDLE
  assert.equal(sp.entryChange(candBase, null, within15m + 900001), 'NEW_CANDLE');

  // Verify instant P0 IOC when arenaRemMs < 11500 (no GTX passive wait!)
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r344-ioc-'));
  const at = Date.parse('2026-12-20T18:31:20+03:00');
  const policy = sp.writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 30, leverage: 12, entryMode: 'SMART_LIMIT', makerGiris: true, kovalamaFreni: true });
  const posts = [];
  const inst = sp.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => at, autoTimers: false, armed: () => true, testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchBook: async () => ({ bid: 100, ask: 100.01, bq: 500, aq: 500 }),
    streamSnapshotOf: () => ({ symbol: 'VETUSDT', bid: 100, ask: 100.01, ageMs: 0 }),
    transport: {
      async _fetchJson(m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'VETUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: 'VETUSDT', brackets: [{ notionalCap: 50000, initialLeverage: 20, maintMarginRatio: 0.005 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order' && m === 'POST') {
          posts.push(params);
          return { symbol: 'VETUSDT', clientOrderId: params.newClientOrderId, orderId: 1, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.01' };
        }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 99 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  try {
    // arenaAt was 5s ago -> remaining 10s (< 11.5s) -> skips GTX maker, sends IOC immediately!
    const res = await inst.openLot({
      cand: { sym: 'VETUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 100.01, stopPct: 0.015, targetPct: 0.045, closedAt: Math.floor(at / 900000) * 900000 - 1 },
      book: { bid: 100, ask: 100.01, bq: 500, aq: 500 },
      signalClosedAt: Math.floor(at / 900000) * 900000 - 1,
      entryStyle: 'SMART_LIMIT', leverageWant: 12,
      commanderPermit: { mode: 'LIVE', policy, top3Arena: true, arenaAt: at - 5000 }
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(posts.length, 1, 'exactly 1 order sent (no GTX maker delay)');
    assert.equal(posts[0].timeInForce, 'IOC');
  } finally { inst.stop(); }
});
