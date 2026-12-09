'use strict';
// R2544.274 TOP-3 KALDIRAÇ TABANI (kullanıcı 08.12: "10x tabanı kur"): kullanıcı kuralı (CLAUDE.md 0.2) en az 10x.
// R2544.253'ün "1R ≤ marjın %21'i" tavanı stop %2,1'den genişken kaldıracı 10x altına indiriyordu (08.12 08:04 ZETA 9x; CANLI'da 221 işlemin 20'si).
// Artık tavan yalnız 10x'in ÜSTÜNÜ sınırlar; 10x'te tasfiye stopa yakınsa ya da Binance 10x'e izin vermiyorsa işlem açılmaz (10x altı yok).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, computeTop3MaxSafeLeverage, top3FloorLeverage, TOP3_LEV_FLOOR } = require('../spartacus');

const T0 = Date.parse('2026-12-08T05:04:00Z');
function harness({ brMax = 25, refuseFrom = null } = {}) {
  const box = { now: T0, bid: 99.99, ask: 100.01, orders: [], levCalls: [] };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r274-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, jevEnabled: false, marginQuote: 20, leverage: 10, maxPositions: 2, geriCekilmeR: 0.2 });
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: box.bid, ask: box.ask, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: box.bid, ask: box.ask, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: brMax }] }];
        if (ep === '/fapi/v3/positionRisk') return box.qty ? [{ symbol: 'XUSDT', positionSide: 'BOTH', positionAmt: String(box.qty) }] : [];
        if (ep === '/fapi/v1/leverage') {
          box.levCalls.push(Number(params.leverage));
          if (refuseFrom !== null && Number(params.leverage) >= refuseFrom) throw Object.assign(new Error('leverage not valid'), { status: 400 });
          return { symbol: params.symbol, leverage: Number(params.leverage) };
        }
        if (ep === '/fapi/v1/order') { box.orders.push(params); box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(box.ask) }; }
        if (ep === '/fapi/v1/klines') return [];
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 77 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, root };
}
// 08.12 08:04 ZETA'nın geometrisi: plan stopu ≈%3,0; geri çekilme sonrası gerçek stop ≈%2,2 → eski formül 9x verdi.
const zetaCand = () => ({ sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 100, stopPct: 0.03, targetPct: 0.06, stopPx: 97, targetPx: 106, entryReasonTr: 'Top-3 Arena • test' });
async function enterZeta(h) {
  await h.sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow: {}, cand: zetaCand(), signalClosedAt: null, jev: null, evInfo: null, levWant: 6 });
  h.box.now += 39e3; h.box.bid = 99.18; h.box.ask = 99.2; await h.sp._test.geriCekilmeTick(h.box.now);
  return [...h.sp._test.lots.values()][0] || null;
}

test('R2544.274 sürüm ve top3FloorLeverage: 10x altı yok, dar stopta yüksek kaldıraç aynen, 10x\'te tasfiye yakınsa null', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.289-SPARTACUS');
  assert.equal(TOP3_LEV_FLOOR, 10);
  assert.equal(computeTop3MaxSafeLeverage(0.0222), 9, 'eski formül: ZETA gerçek stopu 9x');
  assert.equal(top3FloorLeverage(0.0222), 10, 'yeni: 10x');
  assert.equal(computeTop3MaxSafeLeverage(0.0302), 6, 'eski formül: ZETA plan stopu 6x');
  assert.equal(top3FloorLeverage(0.0302), 10);
  assert.equal(top3FloorLeverage(0.034), 10, 'Top-3 stop tavanında da 10x');
  assert.equal(top3FloorLeverage(0.0055), 38, '10x üstü risk tavanı değişmedi');
  assert.equal(top3FloorLeverage(0.0127), 16);
  assert.equal(top3FloorLeverage(0.09), null, '10x\'te tasfiye stopa yakın → açılmaz');
  assert.equal(top3FloorLeverage(0), null); assert.equal(top3FloorLeverage(null), null);
  for (let sp = 0.004; sp <= 0.034; sp += 0.0005) assert.ok(top3FloorLeverage(sp) >= 10, 'stop ' + sp);
});

test('R2544.274 08:04 ZETA yeniden üretimi: geri çekilme sonrası gerçek stop %2,2 → lot 10x açılır (eskiden 9x)', async () => {
  const h = harness(); const lot = await enterZeta(h);
  assert.ok(lot, 'açıldı');
  const realStop = (99.2 - 97) / 99.2;
  assert.equal(computeTop3MaxSafeLeverage(realStop), 9, 'eski kod bu stopta 9x seçerdi');
  assert.equal(lot.leverage, 10, 'kullanıcı kuralı: en az 10x');
  assert.ok(h.box.levCalls.every(x => x >= 10), 'borsaya 10x altı kaldıraç isteği gitmedi: ' + h.box.levCalls.join(','));
  assert.equal(lot.stopPx, 97, 'stop mutlak fiyatta'); assert.equal(lot.marginQuote, 20, 'marj kullanıcının rakamı');
  const oneR = lot.qty * lot.entryPrice * lot.slPct; assert.ok(oneR > 4.2 && oneR <= 20 * 10 * 0.0222 + 0.05, '1R ≈ 4,4 $: ' + oneR);
});

test('R2544.274 coinin Binance üst sınırı 10x altındaysa (AVAAI 4x) borsa sınırı uygulanır: sinyal düşmez, izin aşılmaz', async () => {
  const h = harness({ brMax: 8 }); const lot = await enterZeta(h);
  assert.ok(lot, 'açıldı (her sinyal girer)'); assert.equal(lot.leverage, 8, 'Binance izni aşılmaz');
  assert.ok(h.box.levCalls.every(x => x === 8), 'yalnız borsa sınırı istendi: ' + h.box.levCalls.join(','));
});

test('R2544.274 borsa 10x ve üstünü reddedip düşük kaldıraç kabul etse de girilmez', async () => {
  const h = harness({ refuseFrom: 10 }); const lot = await enterZeta(h);
  assert.equal(lot, null); assert.equal(h.box.orders.length, 0, 'emir yok');
  assert.ok(h.sp._test.telemetry.blocked.SPARTACUS_LEVERAGE_REJECTED >= 1);
});

test('R2544.274 kaynak: plan kurucu ve komutan kaldıraç döngüsü 10x tabanlı', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /const safeLev = top3FloorLeverage\(stopPct\);/);
  assert.match(src, /filter\(x => x <= wantLev && x >= levFloor\)/);
  assert.match(src, /ackLev >= levFloor && ackLev <= wantLev/);
  assert.match(src, /if \(brMax && brMax < TOP3_LEV_FLOOR\) levFloor = brMax;/);
  assert.doesNotMatch(src, /16, 15, 13, 12, 10, 8, 7, 6, 5, 4, 3\]/, 'eski 10x altı basamaklar kalktı');
});
