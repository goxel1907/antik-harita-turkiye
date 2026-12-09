'use strict';
// R2544.272 ERKEN İPTAL (kullanıcı 08.12: "önerin bu ise ve güveniyorsan kur, simüle et"):
// işlem +0,2R kâr görmeden −0,5R zarara inerse borsadaki −1R stopu beklemeden kapanır (TEST = CANLI, bütün hatlar).
// Kesilen her işlemin "kesilmeseydi" sonucu (önce ilk stop mu hedef mi) Binance 1 dk mumlarıyla 4 saate kadar izlenir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, ERKEN_IPTAL, erkenIptalGerekli, erkenIptalSonuc } = require('../spartacus');

const T0 = Date.parse('2026-12-08T10:00:00Z');
function harness({ live = true, klines = null } = {}) {
  const box = { now: T0, px: 100, klineCalls: 0 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r272-'));
  writeConfig(root, { commanderScan: true, test: !live, live, committeeEnabled: false, jevEnabled: false, marginQuote: 30, leverage: 10, maxPositions: 2 });
  const closes = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => !live, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: box.px - 0.01, ask: box.px + 0.01, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: box.px - 0.01, ask: box.px + 0.01, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {}, signed } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return box.qty && !closes.length ? [{ symbol: 'XUSDT', positionSide: 'BOTH', positionAmt: String(box.qty), entryPrice: '100', markPrice: String(box.px) }] : [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') {
          if (params.reduceOnly === 'true' || String(params.newClientOrderId || '').startsWith('SPX')) { closes.push(params); return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(box.px), clientOrderId: params.newClientOrderId }; }
          box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.00' };
        }
        if (ep === '/fapi/v1/userTrades') {
          const q = closes.length ? Number(closes[0].quantity) : 0;
          return closes.length ? [{ time: box.now, side: 'SELL', qty: String(q), price: String(box.px), realizedPnl: String((box.px - 100) * q), commission: '0.03', orderId: 9 }] : [];
        }
        if (ep === '/fapi/v1/klines') { box.klineCalls++; assert.equal(signed, false, 'mum okuması imzasız olmalı'); return klines ? klines(params) : []; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 901 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, closes, root };
}
const cand = { sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.02, targetPct: 0.04 };
const book = { bid: 99.99, ask: 100.01, bq: 500, aq: 500 };
const lotOf = sp => [...sp._test.lots.values()].find(l => l.sym === 'XUSDT');

test('R2544.272 sürüm ve sabit eşikler', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.284-SPARTACUS');
  assert.equal(ERKEN_IPTAL.cutR, 0.5); assert.equal(ERKEN_IPTAL.favR, 0.2); assert.equal(ERKEN_IPTAL.karneMs, 4 * 3600e3);
});

test('R2544.272 kural: +0,2R görmeden −0,5R → kapat; +0,2R görmüşse, −0,49R’de, bayat fiyatta, kısmi kârdan sonra → kapatma', () => {
  const now = T0, base = { status: 'OPEN', slPct: 0.02, priceAt: now - 1000 };
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0.003, curPct: -0.010 }, now), true, '+0,15R tepe, −0,5R şimdi');
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0, curPct: -0.019 }, now), true, 'hiç artıya geçmedi, −0,95R');
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0.004, curPct: -0.015 }, now), false, '+0,2R görmüş: eski plan (−1R stop) sürer');
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0, curPct: -0.0098 }, now), false, '−0,49R');
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0, curPct: -0.012, priceAt: now - 6000 }, now), false, 'fiyat 6 sn bayat');
  assert.equal(erkenIptalGerekli({ ...base, bestPct: 0, curPct: -0.012, partialDone: true }, now), false);
  assert.equal(erkenIptalGerekli({ ...base, status: 'CLOSING', bestPct: 0, curPct: -0.012 }, now), false);
});

test('R2544.272 CANLI uçtan uca: açılış → fiyat −0,5R’ye iner → hızlı döngü ERKEN_IPTAL ile kapatır; ders ve karne yazılır', async () => {
  const { sp, box, closes, root } = harness();
  const r = await sp.openLot({ cand, book }); assert.equal(r.ok, true, r.reason);
  const lot = lotOf(sp); assert.equal(lot.slPct, 0.02);
  box.now += 5000; sp.onPrice('XUSDT', 99.6, 99.62, box.now); // −0,2R
  await sp.manageTick(); assert.equal(closes.length, 0, '−0,2R’de kapanmaz');
  box.now += 5000; box.px = 98.99; sp.onPrice('XUSDT', 98.99, 99.01, box.now); // ≈ −0,5R
  await sp.top3ArenaTick();
  assert.equal(closes.length, 1, 'hızlı (2,5 sn) döngü kapattı'); assert.equal(closes[0].type, 'MARKET'); assert.equal(closes[0].side, 'SELL');
  assert.equal(lotOf(sp), undefined);
  const les = sp._test.brain.all().find(x => x.id === lot.id); assert.equal(les.why, 'ERKEN_IPTAL');
  const st = sp.status().erkenIptal; assert.equal(st.kesilen, 1); assert.equal(st.bekleyen, 1); assert.equal(sp._test.telemetry.erkenIptal, 1);
  const kf = JSON.parse(fs.readFileSync(path.join(root, 'data', 'spartacus', 'erken-iptal-karne.json'), 'utf8'));
  assert.equal(kf.pending.length, 1); assert.equal(kf.pending[0].stop, lot.initialStopPx); assert.equal(kf.pending[0].target, lot.targetPx);
});

test('R2544.272 +0,2R gören işlem −0,6R’de bile erken kapanmaz (eski plan); TEST kipi CANLI ile aynı davranır', async () => {
  for (const live of [true, false]) {
    const { sp, box, closes } = harness({ live });
    assert.equal((await sp.openLot({ cand, book })).ok, true);
    box.now += 3000; sp.onPrice('XUSDT', 100.45, 100.47, box.now); // +0,22R
    box.now += 3000; box.px = 98.8; sp.onPrice('XUSDT', 98.8, 98.82, box.now); // −0,6R
    await sp.manageTick(); await sp.top3ArenaTick();
    assert.equal(closes.length, 0, (live ? 'CANLI' : 'TEST') + ': +0,2R görmüş işlem erken iptale düşmez');
    const h2 = harness({ live });
    assert.equal((await h2.sp.openLot({ cand, book })).ok, true);
    h2.box.now += 3000; h2.box.px = 98.9; h2.sp.onPrice('XUSDT', 98.9, 98.92, h2.box.now);
    await h2.sp.manageTick();
    assert.equal(h2.closes.length, 1, (live ? 'CANLI' : 'TEST') + ': yönetim döngüsü de kapatır');
  }
});

test('R2544.272 karne: kesimden sonra plan önce stopa değdi → fark artı (erken iptal kazandırdı); 5 dk’dan önce tekrar sorgulanmaz', async () => {
  const kl = (from, rows) => rows.map((r, i) => [from + i * 60000, String(r[0]), String(r[1]), String(r[2]), String(r[0])]);
  const h = harness({ klines: p => kl(Number(p.startTime), [[99, 99.2, 98.6], [98.6, 98.7, 97.9], [97.9, 98, 97.5]]) });
  assert.equal((await h.sp.openLot({ cand, book })).ok, true);
  const lot = lotOf(h.sp);
  h.box.now += 3000; h.box.px = 98.99; h.sp.onPrice('XUSDT', 98.99, 99.01, h.box.now); await h.sp.manageTick();
  const it = h.sp._test.erkenKarne.pending[0]; assert.ok(it, 'karne bekliyor');
  h.box.now += 60e3; await h.sp.top3ArenaTick(); assert.equal(h.box.klineCalls, 0, '5 dk dolmadan sorgu yok');
  h.box.now += 5 * 60e3; await h.sp.top3ArenaTick(); assert.equal(h.box.klineCalls, 1);
  const st = h.sp.status().erkenIptal;
  assert.equal(st.cozulen, 1); assert.equal(st.stopOlacakti, 1); assert.equal(st.bekleyen, 0);
  const d = h.sp._test.erkenKarne.done[0];
  const planGross = (lot.initialStopPx - 100) * it.qty;
  assert.equal(d.sonuc, 'STOP'); assert.equal(d.planGrossUsd, Math.round(planGross * 1e4) / 1e4);
  assert.ok(d.farkUsd > 0, 'kesim (−0,5R) stoptan (−1R) iyi');
  assert.equal(st.netEtkiUsd, Math.round(d.farkUsd * 100) / 100);
  const again = harness({}); assert.equal(again.sp.status().erkenIptal.kesilen, 0, 'başka klasör temiz');
  const reopened = createSpartacus({ root: path.dirname(path.dirname(h.root + '/x')), dataDir: path.join(h.root, 'data'), clock: () => h.box.now, autoTimers: false, testMode: () => false, armed: () => true, fetchUniverse: async () => [], fetchFrames: async () => null });
  assert.equal(reopened.status().erkenIptal.cozulen, 1, 'karne yeniden açılışta korunur');
});

test('R2544.272 karne sonuç fonksiyonu: hedef önce, aynı mumda ikisi (HEDEF sayılır), 4 saat dolunca açık kalan, eksik veri', () => {
  const it = { side: 'LONG', entry: 100, stop: 98, target: 104, qty: 3, exitAt: T0, grossUsd: -3.03 };
  const row = (t, h, l, c) => [t, String(c), String(h), String(l), String(c)];
  const hedef = erkenIptalSonuc(it, [row(T0, 100, 98.5, 99), row(T0 + 60e3, 104.2, 99, 104)], T0 + 120e3);
  assert.deepEqual([hedef.sonuc, hedef.dk, hedef.planGrossUsd, hedef.farkUsd], ['HEDEF', 1, 12, -15.03]);
  assert.equal(erkenIptalSonuc(it, [row(T0, 104.5, 97.5, 100)], T0 + 60e3).sonuc, 'HEDEF', 'aynı mumda ikisi: kuralın lehine yazılmaz');
  assert.equal(erkenIptalSonuc(it, [row(T0, 101, 99, 100)], T0 + 60e3), null, 'henüz belli değil');
  const acik = erkenIptalSonuc(it, [row(T0, 101, 99, 100.5)], T0 + 4 * 3600e3);
  assert.deepEqual([acik.sonuc, acik.planGrossUsd], ['ACIK', 1.5]);
  const sh = erkenIptalSonuc({ ...it, side: 'SHORT', stop: 102, target: 96, grossUsd: -3 }, [row(T0, 102.1, 99.5, 101)], T0 + 60e3);
  assert.deepEqual([sh.sonuc, sh.planGrossUsd, sh.farkUsd], ['STOP', -6, 3]);
  assert.equal(erkenIptalSonuc({ ...it, target: null }, [], T0).sonuc, 'VERI_YOK');
});

test('R2544.272 Office: 6. Erken İptal kartı ve çıkış etiketi', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /ERKEN_IPTAL:'erken iptal \(\+0,2R görmeden −0,5R\)'/);
  assert.match(html, /name:'6\. Erken İptal'/);
  assert.match(html, /stopOlacakti\?\?0\} stop \/ \$\{e\.hedefeGidecekti\?\?0\} hedef/);
  assert.match(html, /7 dişli sırayla çalışır/);
  assert.match(html, /\.sp-stage-track\{display:grid;grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
});
