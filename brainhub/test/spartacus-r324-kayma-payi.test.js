'use strict';
// R2544.324 KAYMA PAYI. 16.12 11:44 BASED LONG: aday 17x idi; giriş anında fiyat stopa yaklaşınca stop %0,89'a daraldı ve
// %21 risk tavanı 23x verdi (759 $ pozisyon). 11:55:05'te tek satış emri defteri 1 ms'de stopun %1 altına süpürdü: −2,25R / −15,23 $.
// Artık giriş anındaki Top-3 kaldıraç tavanı = 0,21 / (stop + 0,003): 10x taban, tasfiye sınırı ve marj değişmez.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, KAYMA_PAYI, top3GirisKaldiraci, top3FloorLeverage, TOP3_LEV_FLOOR } = require('../spartacus');

test('R2544.324 formül: BASED %0,89 stop 23x → 17x; pay 0 eski formülle birebir; 10x taban ve tasfiye sınırı korunur', () => {
  assert.match(SPARTACUS_VERSION, /^R2544\.32[4-9]-SPARTACUS$/); // R2544.325+ sürümler kayma payını korur
  assert.deepEqual(KAYMA_PAYI, { surum: 'R2544.324', pay: 0.003 });
  assert.equal(top3FloorLeverage(0.00894), 23, 'eski formül BASED girişinde 23x');
  assert.equal(top3GirisKaldiraci(0.00894), 17, 'kayma paylı 17x (aday anındaki kaldıraç)');
  assert.equal(top3GirisKaldiraci(0.012), 14); assert.equal(top3FloorLeverage(0.012), 17);
  assert.equal(top3GirisKaldiraci(0.0055), 24); assert.equal(top3FloorLeverage(0.0055), 38);
  for (let sp = 0.003; sp <= 0.07; sp += 0.0001) {
    assert.equal(top3GirisKaldiraci(sp, 0), top3FloorLeverage(sp), 'pay 0 → eski formül, stop ' + sp);
    const yeni = top3GirisKaldiraci(sp), eski = top3FloorLeverage(sp);
    if (eski === null) { assert.equal(yeni, null, 'tasfiye yakınsa yine açılmaz, stop ' + sp); continue; }
    assert.ok(yeni >= TOP3_LEV_FLOOR, '10x altı yok, stop ' + sp);
    assert.ok(yeni <= eski, 'pay kaldıracı büyütmez, stop ' + sp);
    if (sp >= 0.0192) assert.equal(yeni, eski, '%1,92 ve üstü stopta etkisiz (eski formül orada zaten 10x), stop ' + sp);
  }
  assert.equal(top3GirisKaldiraci(0), null); assert.equal(top3GirisKaldiraci(null), null);
});

const T0 = Date.parse('2026-12-16T08:44:00Z');
function harness({ brMax = 25, marginQuote = 33, lessons = null } = {}) {
  const box = { now: T0, levCalls: [], orders: [] };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r324-'));
  if (lessons) { const d = path.join(root, 'data', 'spartacus'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'spartacus-lessons.json'), JSON.stringify(lessons)); }
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, jevEnabled: false, marginQuote, leverage: 10, maxPositions: 1 });
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: 0.05101, ask: 0.05102, bq: 500000, aq: 500000, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: 0.05101, ask: 0.05102, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'BASEDUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: brMax }] }];
        if (ep === '/fapi/v3/positionRisk') return box.qty ? [{ symbol: 'BASEDUSDT', positionSide: 'BOTH', positionAmt: String(box.qty) }] : [];
        if (ep === '/fapi/v1/leverage') { box.levCalls.push(Number(params.leverage)); return { symbol: params.symbol, leverage: Number(params.leverage) }; }
        if (ep === '/fapi/v1/order') { box.orders.push(params); box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: '0.05102' }; }
        if (ep === '/fapi/v1/klines') return [];
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 77 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, root };
}
// BASED 16.12 geometrisi: giriş 0,05102, stop 0,05056 (%0,9).
const basedCand = (extra = {}) => ({ sym: 'BASEDUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 0.05102,
  stopPct: (0.05102 - 0.05056) / 0.05102, targetPct: 0.05, stopPx: 0.05056, targetPx: 0.05364, entryReasonTr: 'Top-3 Arena • test', ...extra });

test('R2544.324 giriş: BASED geometrisinde lot 17x açılır (eski formül 23x), marj kullanıcının rakamı, kayıt eski kaldıracı taşır', async () => {
  const h = harness();
  const r = await h.sp.openLot({ cand: basedCand(), book: { bid: 0.05101, ask: 0.05102, bq: 500000, aq: 500000 } });
  const lot = [...h.sp._test.lots.values()][0];
  assert.ok(lot, 'lot açıldı: ' + JSON.stringify(r));
  assert.equal(top3FloorLeverage(basedCand().stopPct), 23, 'eski formül 23x verirdi');
  assert.equal(lot.leverage, 16, 'kayma paylı kaldıraç + R2544.327 makas payı (1 tik ≈ 2 bps → 17x→16x)');
  assert.ok(h.box.levCalls.every(x => x <= 16 && x >= 10), 'borsaya 17x üstü istenmedi: ' + h.box.levCalls.join(','));
  assert.equal(lot.marginQuote, 33, 'marj kullanıcının rakamı');
  assert.ok(Math.abs(lot.qty * lot.entryPrice - 33 * 16) < 1, 'pozisyon ≈ 33 × 16 = 528 $ (marj değişmedi): ' + lot.qty * lot.entryPrice);
  assert.deepEqual(lot.kaymaPayi, { surum: 'R2544.324', payPct: 0.3, stopPct: 0.009, eskiLev: 23, istenenLev: 16, lev: 16 });
});

test('R2544.324 borsa üst sınırı (12x) payın altındaysa borsa sınırı; geniş stopta (%2,5) 10x değişmez', async () => {
  let h = harness({ brMax: 12 });
  await h.sp.openLot({ cand: basedCand(), book: { bid: 0.05101, ask: 0.05102, bq: 500000, aq: 500000 } });
  let lot = [...h.sp._test.lots.values()][0];
  assert.equal(lot.leverage, 12); assert.equal(lot.kaymaPayi.eskiLev, 12, 'eski formül de borsa sınırında: pay etkisiz');
  h = harness();
  const genis = basedCand({ stopPct: 0.025, stopPx: 0.04974 });
  await h.sp.openLot({ cand: genis, book: { bid: 0.05101, ask: 0.05102, bq: 500000, aq: 500000 } });
  lot = [...h.sp._test.lots.values()][0];
  assert.equal(lot.leverage, 10); assert.equal(lot.kaymaPayi.eskiLev, 10);
});

test('R2544.324 karne: payın küçülttüğü kapanışlarda gerçek net ile eski kaldıraçla net yan yana, marja oranla en kötü', () => {
  const k = (id, extra) => ({ id, mode: 'LIVE', sym: 'BASEDUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, why: 'STOP',
    fillsVerified: true, marginQuote: 33, exitAt: '2026-12-16T08:55:11.369Z', ...extra });
  const h = harness({ lessons: [
    k('a', { leverage: 17, netUsd: -11.26, rMultiple: -2.25, kaymaPayi: { surum: 'R2544.324', payPct: 0.3, stopPct: 0.009, eskiLev: 23, istenenLev: 17, lev: 17 } }),
    k('b', { leverage: 14, netUsd: 7, rMultiple: 1.2, why: 'KAR_STOPU', kaymaPayi: { surum: 'R2544.324', payPct: 0.3, stopPct: 0.012, eskiLev: 17, istenenLev: 14, lev: 14 } }),
    k('c', { leverage: 10, netUsd: -6, rMultiple: -1, kaymaPayi: { surum: 'R2544.324', payPct: 0.3, stopPct: 0.025, eskiLev: 10, istenenLev: 10, lev: 10 } }),
    k('d', { leverage: 10, netUsd: 3, rMultiple: 0.5 }),
    k('e', { mode: 'TEST', leverage: 17, netUsd: -5, rMultiple: -1, kaymaPayi: { surum: 'R2544.324', payPct: 0.3, stopPct: 0.009, eskiLev: 23, istenenLev: 17, lev: 17 } })
  ] });
  const st = h.sp.status(), kay = st.kaymaPayi;
  assert.equal(kay.surum, 'R2544.324'); assert.equal(kay.payPct, 0.3);
  assert.equal(kay.LIVE.n, 3, 'payı kaydı olan 3 CANLI işlem (d payısız)'); assert.equal(kay.LIVE.kucultulen, 2);
  assert.equal(kay.LIVE.gercekUsd, -4.26);
  assert.equal(kay.LIVE.eskiKaldiracUsd, Math.round((-11.26 * 23 / 17 + 7 * 17 / 14) * 100) / 100, 'eski ≈ net × eskiLev / lev');
  assert.equal(kay.LIVE.enKotuMarjPct, Math.round(-11.26 / 33 * 10000) / 100); assert.equal(kay.LIVE.eskiEnKotuMarjPct, Math.round(-11.26 * 23 / 17 / 33 * 10000) / 100);
  assert.equal(kay.LIVE.son[0].sym, 'BASEDUSDT'); assert.equal(kay.TEST.kucultulen, 1, 'TEST ayrı sayılır');
  assert.equal(st.byKayma.PAY_KUCULTTU.n, 3); assert.equal(st.byKayma.PAY_ETKISIZ.n, 1); assert.equal(st.byKayma.PAY_YOK.n, 1);
});
