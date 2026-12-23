'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { createSpartacus, writeConfig, SPARTACUS_VERSION } = require('../spartacus');
const market = require('../market');
const engine = require('../engine');

function makeCandles(now, tfMs, count, startPx, step) {
  const curBucket = Math.floor(now / tfMs) * tfMs;
  const arr = [];
  for (let i = 0; i < count; i++) {
    const closeTime = curBucket - (count - 1 - i) * tfMs - 1;
    const openTime = closeTime - tfMs + 1;
    const open = startPx + i * step;
    const close = open + step * 0.85;
    const body = Math.max(Math.abs(close - open), open * 0.002);
    arr.push({
      openTime, closeTime, open,
      high: Math.max(open, close) + body * 0.4,
      low: Math.min(open, close) - body * 0.4,
      close,
      volume: 2500 + (i % 7) * 250,
      quoteVolume: 220000 + (i % 7) * 18000,
      takerBuyQuote: 130000 + (i % 7) * 9000
    });
  }
  return arr;
}

test('R2544.265 (1) spartacus.status() strips raw frames from chartsBySym/lastChart while keeping top3Arena cache warm', async () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.370-SPARTACUS');
  const now = Date.parse('2026-12-06T23:10:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r265-payload-'));
  try {
    writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: false, commanderScan: true });
    const syms = Array.from({ length: 16 }, (_, i) => `COIN${i}USDT`);
    const frameMap = {};
    for (const s of syms) {
      frameMap[s] = {
        '1m': makeCandles(now, 60000, 100, 1.0, 0.001),
        '5m': makeCandles(now, 300000, 100, 1.0, 0.002),
        '15m': makeCandles(now, 900000, 100, 1.0, 0.004),
        '1h': makeCandles(now, 3600000, 100, 0.9, 0.006),
        '4h': makeCandles(now, 14400000, 80, 0.8, 0.008)
      };
    }
    let fetchCalls = 0;
    const sp = createSpartacus({
      root,
      clock: () => now,
      modeNow: () => 'TEST',
      armed: () => true,
      fetchUniverse: async () => syms.map((s, idx) => ({
        symbol: s, priceChangePercent: 45 - idx, quoteVolume: 50_000_000, lastPrice: 1.4
      })),
      fetchBookTicker: async sym => ({ bid: 1.399, ask: 1.400, ts: now, symbol: sym }),
      fetchFrames: async sym => {
        fetchCalls++;
        return frameMap[sym];
      },
      commanderDerivatives: async () => ({ available: true, oi: { delta5mPct: 1.2 }, funding: { ratePct: 0.01 }, takerBuySellRatio: 1.1, topTraderPosLS: 1.2 }),
      streamSnapshotOf: sym => ({ available: true, ageMs: 100, bid: 1.399, ask: 1.400, orderFlow: { windows: { '30s': { buyRatio: 0.52, sellRatio: 0.48, priceMoveBps: 1, trades: 20 } } } }),
      jevStatus: () => ({ ok: true, configured: true, remainingUsd: 10 }),
      jevCommander: async () => ({ decision: 'WAIT', reason: 'test wait' })
    });

    await sp.scanTick();
    const st = sp.status();
    const payloadBytes = Buffer.byteLength(JSON.stringify(st), 'utf8');
    assert.ok(payloadBytes < 120_000, `Expected compact status < 120KB, got ${payloadBytes} bytes`);
    assert.equal(st.lastChart?.frames, undefined, 'lastChart must strip internal frames');
    assert.ok(Object.keys(st.chartsBySym || {}).length >= 10, 'chartsBySym populated for scanned coins');
    for (const [sym, rec] of Object.entries(st.chartsBySym)) {
      assert.equal(rec.frames, undefined, `${sym} chartsBySym record must strip internal frames`);
      assert.ok(rec.humanChart, `${sym} retains humanChart telemetry`);
    }

    const callsBeforeArena = fetchCalls;
    await sp.top3ArenaTick();
    assert.equal(fetchCalls, callsBeforeArena, 'top3ArenaTick must still reuse in-memory cachedChart.frames without extra fetches');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R2544.265 (2) /live/spartacus-chart builds exact Office callout levels and preserves R236 liquidation guard', async () => {
  const now = Date.parse('2026-12-06T23:10:00Z');
  const candles = makeCandles(now, 900000, 64, 0.0500, 0.0001);
  candles[candles.length - 1].forming = true;
  const closed = candles.filter(c => c.forming !== true);
  const analysis = engine.structure(closed, '15m');

  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvSrc.indexOf("    if(req.method==='GET'&&u.pathname==='/live/spartacus-chart'){");
  const end = srvSrc.indexOf("    if(req.method==='GET'&&u.pathname==='/live/kesif'){", start);
  assert.ok(start > 0 && end > start, 'server.js exposes GET /live/spartacus-chart');

  let openLot = {
    sym: 'ERAUSDT', side: 'LONG', entry: 0.05145, stop: 0.05056, target: 0.05321, curPx: 0.05120,
    liquidation: { available: true, current: true, source: 'BINANCE_POSITION_RISK_V3', liquidationPrice: 0.04812 }
  };
  const scope = {
    market: { ...market, chartContext: async (sym, tf, bars) => ({ ok: true, symbol: sym, frame: tf, generatedAt: '2026-12-06T23:10:00Z', candles, analysis }) },
    spartacus: { status: () => ({ open: openLot ? [openLot] : [] }) },
    send: (_r, status, data) => ({ status, data }),
    res: {},
    URL
  };
  vm.runInNewContext(srvSrc.match(/const spSabitHedef=.*;/)[0] + 'this.run=async function(req,u){' + srvSrc.slice(start, end) + '}', scope);

  const okRes = await scope.run({ method: 'GET' }, new URL('http://local/live/spartacus-chart?symbol=ERAUSDT&tf=15m&bars=64'));
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.ok, true);
  assert.equal(okRes.data.candles.length, 64);
  const names = new Set(okRes.data.levels.map(l => l.name));
  for (const reqLbl of ['GİRİŞ', 'GÜNCEL SL', 'HEDEF', 'SON MUM FİYATI', 'BORSA LİKİDASYON']) {
    assert.ok(names.has(reqLbl), `Expected level ${reqLbl}`);
  }

  // Stale/wrong-source liquidation must NEVER emit BORSA LİKİDASYON (R236)
  openLot = {
    sym: 'ERAUSDT', side: 'LONG', entry: 0.05145, stop: 0.05056, target: 0.05321, curPx: 0.05120,
    liquidation: { available: true, current: false, source: 'ESTIMATED', liquidationPrice: 0.04812 }
  };
  const staleRes = await scope.run({ method: 'GET' }, new URL('http://local/live/spartacus-chart?symbol=ERAUSDT&tf=15m&bars=64'));
  assert.equal(staleRes.data.levels.some(l => l.name === 'BORSA LİKİDASYON'), false, 'R236: stale/estimated liquidation hidden');

  const offSrv = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
  assert.ok(offSrv.includes("'/live/spartacus-chart'"), 'office-server allows /live/spartacus-chart');
});
