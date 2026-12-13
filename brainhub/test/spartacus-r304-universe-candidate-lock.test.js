'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const sp = require('../spartacus');

function loadSpartacusFetchUniverse({ tickers, now, histSeed = {} }) {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvSrc.indexOf('async function spartacusFetchUniverse(');
  const end = srvSrc.indexOf('const spFrameCache=new Map()', start);
  assert.ok(start > 0 && end > start, 'spartacusFetchUniverse slice must exist in server.js');
  const code = srvSrc.slice(start, end);

  const spUniverseHistory = new Map(Object.entries(histSeed));
  const ctx = {
    fetch: async () => ({ json: async () => tickers }),
    AbortSignal,
    Date: { now: () => now },
    spUniverseHistory,
    spLastBgScanAt: now,
    scanner: {
      lastScan: () => ({
        cacheAgeMs: 5000,
        gainerLadder: {
          approach: [{ symbol: 'PORTALUSDT', rank: 44, velocity: 12, approach: 'TOP3_CANDIDATE' }],
          rows: [
            { symbol: 'PORTALUSDT', rank: 44, velocity: 15 },
            { symbol: 'SQDUSDT', rank: 10, velocity: 6 }
          ]
        }
      }),
      readPreMoveHits: () => ({}),
      scan: async () => {}
    },
    spRadarStream: { recentMinuteVolumes: () => ({ complete: true, last: 180000, previous: 40000 }) },
    market: { marketStream: { recentMinuteVolumes: () => null } },
    scoreEarlyTop3Ignition: sp.scoreEarlyTop3Ignition,
    scoreInstantVolatility: sp.scoreInstantVolatility
  };
  vm.runInNewContext(code + ';this.fn=spartacusFetchUniverse;', ctx);
  return ctx.fn;
}

test('R304 (1) PORTALUSDT (-22.41%) & BTWUSDT (-0.04%) leak closed: spartacusFetchUniverse locks all 16 slots (TOP6, ADAY, VOLATIL) to positive Top-6 & Top-6 candidate climbers and preserves real 24h rank', async () => {
  const now = Date.parse('2026-12-13T19:20:50.000Z');
  // Build 45 USDT coins: #1..#6 Top6 (+42%..+17%), #7..#26 positive Top-6 candidates (+16%..+3.4%), #27..#43 laggards (+1.5%..-10%), #44 BTWUSDT (-0.04%), #45 PORTALUSDT (-22.41%)
  const tickers = [];
  const top6 = [
    ['ICNTUSDT', 42.18, 128e6],
    ['EDENUSDT', 41.83, 389e6],
    ['1000000MOGUSDT', 33.60, 134e6],
    ['FIGHTUSDT', 18.98, 120e6],
    ['INITUSDT', 18.91, 355e6],
    ['DATAIPUSDT', 16.97, 37e6]
  ];
  for (const [sym, chg, qv] of top6) {
    tickers.push({ symbol: sym, priceChangePercent: String(chg), quoteVolume: String(qv), lastPrice: '1.00', highPrice: '1.12', lowPrice: '0.70' });
  }
  for (let r = 7; r <= 26; r++) {
    const sym = r === 9 ? 'JOEUSDT' : r === 10 ? 'SQDUSDT' : r === 14 ? 'EULUSDT' : r === 19 ? 'FASTCANDUSDT' : `CAND${r}USDT`;
    const chg = Number((16.4 - (r - 7) * 0.65).toFixed(2)); // +16.40% down to +4.05%
    tickers.push({ symbol: sym, priceChangePercent: String(chg), quoteVolume: '65000000', lastPrice: '1.05', highPrice: '1.08', lowPrice: '0.91' });
  }
  for (let r = 27; r <= 43; r++) {
    const chg = Number((1.8 - (r - 27) * 0.6).toFixed(2));
    tickers.push({ symbol: `LAG${r}USDT`, priceChangePercent: String(chg), quoteVolume: '55000000', lastPrice: '1.00', highPrice: '1.09', lowPrice: '0.90' });
  }
  tickers.push({ symbol: 'BTWUSDT', priceChangePercent: '-0.04', quoteVolume: '443190000', lastPrice: '0.1200', highPrice: '0.1450', lowPrice: '0.1050' });
  tickers.push({ symbol: 'PORTALUSDT', priceChangePercent: '-22.41', quoteVolume: '19730000', lastPrice: '0.01444', highPrice: '0.01920', lowPrice: '0.01350' });

  // Give PORTALUSDT (-22.41%) and BTWUSDT (-0.04%) extreme 1m/5m dip-bounce speed so old filter would pick them first!
  // Also give JOEUSDT (real rank #9, +15.1%) and FASTCANDUSDT (real rank #19, +8.6%) real Top-6 candidate instant volatility.
  const histSeed = {
    PORTALUSDT: [
      { at: now - 300000, rank: 45, px: 0.01360, qv: 17e6 },
      { at: now - 60000, rank: 45, px: 0.01390, qv: 18.5e6 }
    ],
    BTWUSDT: [
      { at: now - 300000, rank: 33, px: 0.1140, qv: 410e6 },
      { at: now - 60000, rank: 33, px: 0.1170, qv: 430e6 }
    ],
    JOEUSDT: [
      { at: now - 300000, rank: 11, px: 1.015, qv: 60e6 },
      { at: now - 60000, rank: 9, px: 1.032, qv: 63e6 }
    ],
    FASTCANDUSDT: [
      { at: now - 300000, rank: 22, px: 1.010, qv: 58e6 },
      { at: now - 60000, rank: 19, px: 1.028, qv: 62e6 }
    ]
  };

  const fetchUni = loadSpartacusFetchUniverse({ tickers, now, histSeed });
  const out = await fetchUni({ minQuoteVolume: 15e6 });

  assert.equal(out.length, 16, 'must fill 16 universe slots when 26 positive Top6/candidates exist');
  const syms = out.map(x => x.symbol);
  assert.equal(syms.includes('PORTALUSDT'), false, 'PORTALUSDT (-22.41%) must NEVER enter universe via VOLATIL or gainerLadder');
  assert.equal(syms.includes('BTWUSDT'), false, 'BTWUSDT (-0.04%) must NEVER enter universe');

  for (const row of out) {
    assert.ok(Number(row.priceChangePercent) > 0, `${row.symbol} must be positive 24h gainer, got ${row.priceChangePercent}`);
    assert.ok(row.rank >= 1 && row.rank <= 32, `${row.symbol} must be within Top-6 / Top-6 candidate rank <=32, got #${row.rank}`);
  }

  const volRows = out.filter(x => x.tier === 'VOLATIL');
  assert.equal(volRows.length, 2, '2 VOLATIL slots selected from positive Top-6 candidate pool');
  for (const v of volRows) {
    const expectedRealRank = tickers.findIndex(t => t.symbol === v.symbol) + 1;
    assert.equal(v.rank, expectedRealRank, `${v.symbol} VOLATIL slot must carry real 24h rank #${expectedRealRank}`);
  }
  const joeRow = out.find(x => x.symbol === 'JOEUSDT');
  assert.ok(joeRow && joeRow.rank === 9, 'JOEUSDT real 24h rank (#9) preserved');
});

test('R304 (2) Defense-in-depth in scanTick & top3ArenaTick: blocks negative 24h or deep-rank (>38) non-candidates with SIRALAMA_DISI_ADAY before any frame fetch, committee, or JEV call', async () => {
  const now = Date.parse('2026-12-13T19:21:00.000Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r304-guard-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, commanderScan: true, committeeEnabled: true });

  let frameCalls = [], commCalls = 0, jevCalls = 0;
  const bot = sp.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    fetchUniverse: async () => [
      { symbol: 'PORTALUSDT', tier: 'VOLATIL', rank: 15, approach: 'VOLATIL_FIRSAT', priceChangePercent: -22.41, quoteVolume: 19.73e6, lastPrice: 0.01444 },
      { symbol: 'BTWUSDT', tier: 'VOLATIL', rank: 16, approach: 'VOLATIL_FIRSAT', priceChangePercent: -0.04, quoteVolume: 443e6, lastPrice: 0.12 },
      { symbol: 'DEEP55USDT', tier: 'ADAY', rank: 55, approach: 'POTANSIYEL_TOP6', priceChangePercent: 3.5, quoteVolume: 50e6, lastPrice: 1.0 }
    ],
    fetchBook: async (sym) => ({ symbol: sym, bid: 1.0, ask: 1.0002, bq: 50000, aq: 50000, receivedAt: now - 10, exchangeAt: now - 30 }),
    fetchFrames: async (sym) => { frameCalls.push(sym); return null; },
    streamSnapshotOf: (sym) => ({
      symbol: sym, available: true, asOf: now - 30, bookAsOf: now - 30, cvdAsOf: now - 30,
      bid: 1.0, ask: 1.0002, spreadBps: 2,
      orderFlow: {
        windows: {
          '5s': { trades: 15, buyRatio: 0.85, priceMoveBps: 18, coverageMs: 4800 },
          '15s': { trades: 35, buyRatio: 0.84, priceMoveBps: 28, coverageMs: 14200 },
          '30s': { trades: 70, buyRatio: 0.82, priceMoveBps: 36, coverageMs: 28500 },
          '120s': { trades: 190, buyRatio: 0.78, priceMoveBps: 65, coverageMs: 115000 }
        },
        tradeClock: { fast: { buyRatio: 0.85, priceMoveBps: 22 }, noiseBps20: 4, intensityRatio: 3.1 }
      }
    }),
    committeeVote: async () => { commCalls++; return null; },
    jevCommander: async () => { jevCalls++; return { ok: true, decision: 'WAIT' }; }
  });

  await bot.scanTick();
  await bot.top3ArenaTick();

  assert.deepEqual(frameCalls, [], 'out-of-ranking coins must be skipped BEFORE fetching klines');
  assert.equal(commCalls, 0);
  assert.equal(jevCalls, 0);
  const st = bot.status();
  assert.equal(st.universe.find(u => u.sym === 'PORTALUSDT')?.skipReason, 'SIRALAMA_DISI_ADAY');
  assert.equal(st.universe.find(u => u.sym === 'BTWUSDT')?.skipReason, 'SIRALAMA_DISI_ADAY');
  assert.equal(st.universe.find(u => u.sym === 'DEEP55USDT')?.skipReason, 'SIRALAMA_DISI_ADAY');
});
