'use strict';
// R2544.273 GERİ ÇEKİLME GİRİŞİ (kullanıcı 08.12: "önerini kur … 4 saat TEST … her varyasyonu dene"):
// JEV onayından sonra hemen girilmez; fiyat 0,2R daha iyiye gelirse girilir, 5 dk'da gelmezse atlanır. Stop/hedef mutlak fiyatta kalır.
// Her sinyalde bütün varyantlar (HEMEN, 0,10…0,30R; 5 / 15 dk) gerçek 1 dk fiyat yolunda gölgede ölçülür.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, GERI_CEKILME, geriCekilmeFiyati, geriCekilmeVaryantlari, computeTop3MaxSafeLeverage } = require('../spartacus');

const T0 = Date.parse('2026-12-08T04:00:10Z');
function harness({ geriCekilmeR = 0.2, klines = null } = {}) {
  const box = { now: T0, bid: 99.99, ask: 100.01, orders: [], klineCalls: 0 };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r273-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, jevEnabled: false, marginQuote: 20, leverage: 10, maxPositions: 2, geriCekilmeR });
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: box.bid, ask: box.ask, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: box.sbid ?? box.bid, ask: box.sask ?? box.ask, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {}, signed } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return box.qty ? [{ symbol: 'XUSDT', positionSide: 'BOTH', positionAmt: String(box.qty) }] : [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { box.orders.push(params); box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(box.ask) }; }
        if (ep === '/fapi/v1/klines') { box.klineCalls++; assert.equal(signed, false); return klines ? klines(params) : []; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 77 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, root };
}
const cand = () => ({ sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', px: 100, stopPct: 0.02, targetPct: 0.04, stopPx: 98, targetPx: 104, entryReasonTr: 'JEV Komutan • test' });
const approve = (sp, uRow = {}) => sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow, cand: cand(), signalClosedAt: null, jev: { decision: 'APPROVE', confidence: 0.5 }, evInfo: { p1R: 0.56, evR: 0.2, confidence: 0.5 }, levWant: 10 });

test('R2544.273 sürüm, sabitler ve geri çekilme fiyatı', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.286-SPARTACUS');
  assert.equal(GERI_CEKILME.kR, 0.2); assert.equal(GERI_CEKILME.waitMs, 300e3); assert.equal(GERI_CEKILME.varyantlar.length, 8);
  assert.equal(geriCekilmeFiyati('LONG', 100, 98, 0.2), 99.6); assert.equal(geriCekilmeFiyati('SHORT', 100, 102, 0.25), 100.5);
  assert.equal(geriCekilmeFiyati('LONG', 0, 98, 0.2), null);
});

test('R2544.273 JEV onayı → hemen emir YOK, geri çekilme bekler; coin meşgul sayılır; fiyat gelince mutlak stop/hedefle açılır', async () => {
  const { sp, box } = harness(); const uRow = {};
  await approve(sp, uRow);
  assert.equal(box.orders.length, 0, 'onaydan hemen sonra emir gitmez'); assert.equal(uRow.skipReason, 'GERI_CEKILME_BEKLIYOR');
  assert.equal(sp.hasOpen('XUSDT'), true, 'bekleyen coin taramada yeniden JEV’e gitmez');
  const p = sp._test.geriCekilme.pending.get('XUSDT'); assert.equal(p.base, 100.01); assert.equal(p.lp, geriCekilmeFiyati('LONG', 100.01, 98, 0.2));
  assert.equal(sp.status().geriCekilme.bekleyen.length, 1);
  box.now += 30e3; box.bid = 99.7; box.ask = 99.72; await sp._test.geriCekilmeTick(box.now);
  assert.equal(box.orders.length, 0, '0,14R düşüş yetmez');
  box.now += 30e3; box.bid = 99.58; box.ask = 99.6; await sp._test.geriCekilmeTick(box.now);
  assert.ok(box.orders.length >= 1, 'geri çekilmede emir gitti');
  const lot = [...sp._test.lots.values()].find(l => l.sym === 'XUSDT');
  assert.ok(lot, 'lot açıldı'); assert.equal(lot.stopPx, 98, 'stop mutlak yapı fiyatında kaldı'); assert.equal(lot.targetPx, 104, 'hedef mutlak fiyatta kaldı');
  assert.ok(lot.slPct < 0.02 && lot.slPct > 0.015, 'risk küçüldü: ' + lot.slPct);
  assert.deepEqual([lot.geriCekilme.kR, lot.geriCekilme.beklemeSn], [0.2, 60]); assert.match(lot.entryReasonTr, /geri çekilme 0.2R \(60 sn\)/);
  const st = sp.status().geriCekilme; assert.equal(st.sayac.dolan, 1); assert.equal(st.sayac.kayit, 1); assert.equal(st.bekleyen.length, 0);
});

test('R2544.273 5 dk’da gelmezse atlanır (DOLMADI); önce stop seviyesine inerse iptal (STOP_ONCE); emir gitmez', async () => {
  const a = harness(); await approve(a.sp);
  a.box.now += 299e3; await a.sp._test.geriCekilmeTick(a.box.now); assert.equal(a.sp._test.geriCekilme.pending.size, 1);
  a.box.now += 2e3; await a.sp._test.geriCekilmeTick(a.box.now);
  assert.equal(a.sp._test.geriCekilme.pending.size, 0); assert.equal(a.sp._test.geriCekilme.sayac.dolmadi, 1); assert.equal(a.box.orders.length, 0);
  assert.equal(a.sp.hasOpen('XUSDT'), false, 'atlanınca coin serbest');
  assert.equal(a.sp._test.geriCekilme.karne[0].canli.durum, 'DOLMADI');
  const b = harness(); await approve(b.sp);
  b.box.now += 20e3; b.box.bid = 97.9; b.box.ask = 97.92; await b.sp._test.geriCekilmeTick(b.box.now);
  assert.equal(b.box.orders.length, 0, 'stop altına gap: girilmez'); assert.equal(b.sp._test.geriCekilme.sayac.stopOnce, 1);
});

test('R2544.273 düzeltme: akış tetik verse de taze defter limitin üstündeyse girilmez, bekleme sürer (TEST 04:23 BLESS)', async () => {
  const { sp, box } = harness(); await approve(sp);
  box.now += 20e3; box.sbid = 99.5; box.sask = 99.52; await sp._test.geriCekilmeTick(box.now); // akış: dip; taze defter: 99,99/100,01
  assert.equal(box.orders.length, 0, 'teyitsiz tetikte emir yok'); assert.equal(sp._test.geriCekilme.pending.size, 1, 'bekleme sürüyor');
  assert.equal(sp._test.geriCekilme.sayac.teyitsiz, 1); assert.equal(sp._test.geriCekilme.sayac.engel, 0);
  box.now += 20e3; box.bid = 99.55; box.ask = 99.57; box.sbid = undefined; box.sask = undefined; await sp._test.geriCekilmeTick(box.now);
  assert.ok(box.orders.length >= 1, 'taze defter de limitte: girildi'); assert.equal(sp._test.geriCekilme.sayac.dolan, 1);
});

test('R2544.273 düzeltme 2: Top-3 geri çekilme girişinde kaldıraç PLAN stopuyla hesaplanır (pozisyon ikiye katlanmaz)', async () => {
  const { sp, box } = harness();
  await sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow: {}, cand: { ...cand(), lane: 'TOP3_ARENA', top3Arena: true }, signalClosedAt: null, jev: null, evInfo: null, levWant: 10 });
  box.now += 20e3; box.bid = 99.58; box.ask = 99.6; await sp._test.geriCekilmeTick(box.now);
  const lot = [...sp._test.lots.values()][0]; assert.ok(lot, 'açıldı');
  const planStop = (100.01 - 98) / 100.01, newStop = (99.6 - 98) / 99.6;
  assert.ok(computeTop3MaxSafeLeverage(newStop) > computeTop3MaxSafeLeverage(planStop), 'kısa stop formülde daha yüksek kaldıraç verirdi');
  assert.equal(lot.leverage, Math.min(computeTop3MaxSafeLeverage(planStop), 25), 'kaldıraç plan stopuyla');
  assert.ok(Math.abs(lot.geriCekilme.planStopPct - planStop) < 1e-9);
  // düzeltme 2b: plan stopu genişse (formül < 10x) ama gerçek stop 10x'e izin veriyorsa 10x tabanı korunur (TEST 05:15 BB 9x)
  const w = harness();
  await w.sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow: {}, cand: { ...cand(), lane: 'TOP3_ARENA', top3Arena: true, stopPx: 97.7, stopPct: 0.023 }, signalClosedAt: null, jev: null, evInfo: null, levWant: 10 });
  w.box.now += 20e3; w.box.bid = 99.48; w.box.ask = 99.5; await w.sp._test.geriCekilmeTick(w.box.now);
  const wl = [...w.sp._test.lots.values()][0]; assert.ok(wl, 'açıldı');
  assert.ok(computeTop3MaxSafeLeverage((100.01 - 97.7) / 100.01) < 10, 'plan stopu formülde 10x altı');
  assert.equal(wl.leverage, 10, '10x tabanı');
});

test('R2544.273 düzeltme 3: tetikte geçici engel (geniş makas) → sinyal düşmez, 5 sn sonra yeniden denenir; kalıcı değil (TEST 05:11 HANA)', async () => {
  const { sp, box } = harness(); await approve(sp);
  box.now += 20e3; box.bid = 99.4; box.ask = 99.6; await sp._test.geriCekilmeTick(box.now); // 20 bps makas > 8 bps
  assert.equal(box.orders.length, 0); assert.equal(sp._test.geriCekilme.pending.size, 1, 'bekleme sürüyor'); assert.equal(sp._test.geriCekilme.sayac.gecici, 1); assert.equal(sp._test.geriCekilme.sayac.engel, 0);
  box.now += 2e3; box.bid = 99.58; await sp._test.geriCekilmeTick(box.now); assert.equal(box.orders.length, 0, '5 sn dolmadan yeniden denenmez');
  box.now += 4e3; await sp._test.geriCekilmeTick(box.now);
  assert.ok(box.orders.length >= 1, 'makas daralınca girildi'); assert.equal(sp._test.geriCekilme.sayac.dolan, 1);
  assert.equal(sp._test.geriCekilme.karne[0].canli.tekrar, 1);
});

test('R2544.273 ayar 0 → eski davranış (onaydan hemen sonra emir); SHORT da simetrik bekler', async () => {
  const z = harness({ geriCekilmeR: 0 }); await approve(z.sp);
  assert.ok(z.box.orders.length >= 1, 'geriCekilmeR=0 hemen girer'); assert.equal(z.sp._test.geriCekilme.pending.size, 0);
  const s = harness();
  await s.sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow: {}, cand: { ...cand(), side: 'SHORT', stopPx: 102, targetPx: 96, stopPct: 0.02, targetPct: 0.04 }, signalClosedAt: null, jev: null, evInfo: null, levWant: 10 });
  const p = s.sp._test.geriCekilme.pending.get('XUSDT'); assert.equal(p.base, 99.99); assert.equal(p.lp, geriCekilmeFiyati('SHORT', 99.99, 102, 0.2));
  s.box.now += 10e3; s.box.bid = 100.41; s.box.ask = 100.43; await s.sp._test.geriCekilmeTick(s.box.now);
  const lot = [...s.sp._test.lots.values()][0]; assert.ok(lot, 'SHORT geri çekilmede açıldı'); assert.equal(lot.stopPx, 102); assert.equal(lot.targetPx, 96);
});

test('R2544.273 varyant karnesi: sinyal dakikası atlanır, dolum için fiyat limitin ötesine geçmeli, HEMEN dahil 8 varyant', () => {
  const it = { side: 'LONG', at: T0, base: 100, stopAbs: 98, targetAbs: 104, notional: 200 };
  const m0 = Math.floor(T0 / 60000) * 60000, row = (i, h, l, c) => [m0 + i * 60000, String(c), String(h), String(l), String(c)];
  const kl = [row(0, 100, 99.0, 99.5), row(1, 100.2, 99.75, 99.9), row(2, 99.9, 99.55, 99.7), row(3, 104.3, 99.7, 104)];
  const v = geriCekilmeVaryantlari(it, kl, T0 + 5 * 60e3);
  assert.equal(v.HEMEN.sonuc, 'HEDEF'); assert.equal(v.HEMEN.netUsd, Math.round((200 / 100 * 4 - 0.2) * 1e4) / 1e4);
  assert.equal(v['0.10R/5dk'].durum, 'DOLDU'); assert.equal(v['0.10R/5dk'].dolumPx, 99.8);
  assert.equal(v['0.20R/5dk'].durum, 'DOLDU'); assert.equal(v['0.20R/5dk'].dolumPx, 99.6, 'sinyal dakikasındaki 99,0 sayılmadı; 99,55 < 99,6');
  assert.equal(v['0.25R/5dk'].durum, 'BEKLIYOR', '99,5’e daha gelmedi, 5 dk henüz dolmadı');
  const v2 = geriCekilmeVaryantlari(it, kl.concat([row(4, 104.5, 103, 104), row(5, 105, 104, 104.5), row(6, 105, 104, 104.5)]), T0 + 8 * 60e3);
  assert.equal(v2['0.25R/5dk'].durum, 'DOLMADI'); assert.equal(v2['0.30R/15dk'].durum, 'BEKLIYOR');
  const stopSame = geriCekilmeVaryantlari(it, [row(0, 100, 100, 100), row(1, 100, 97.9, 98.5)], T0 + 2 * 60e3);
  assert.equal(stopSame['0.20R/5dk'].sonuc, 'STOP', 'dolum mumunda stop: temkinli STOP');
  const both = geriCekilmeVaryantlari(it, [row(0, 100, 100, 100), row(1, 99.9, 99.5, 99.7), row(2, 104.5, 97.9, 100)], T0 + 3 * 60e3);
  assert.equal(both['0.20R/5dk'].sonuc, 'STOP', 'sonraki mumda hem stop hem hedef: STOP sayılır (lehimize yazılmaz)');
  assert.equal(both.HEMEN.sonuc, 'STOP');
});

test('R2544.273 karne tik’i 6 dk sonra mumları okur, sonuçlar status’ta varyant varyant toplanır, dosyaya yazılır', async () => {
  const m0 = Math.floor(T0 / 60000) * 60000;
  const h = harness({ klines: () => [[m0, '100', '100', '99', '99.5'], [m0 + 60e3, '99.9', '100', '99.5', '99.9'], [m0 + 120e3, '104', '104.4', '99.8', '104']] });
  await approve(h.sp);
  h.box.now += 5.5 * 60e3; await h.sp._test.gcKarneTick(h.box.now); assert.equal(h.box.klineCalls, 0, '6 dk (bekleme penceresi) dolmadan okunmaz');
  h.box.now += 1.5 * 60e3; await h.sp._test.gcKarneTick(h.box.now); assert.equal(h.box.klineCalls, 1);
  const st = h.sp.status().geriCekilme;
  assert.equal(st.varyantlar.HEMEN.sonuclanan, 1); assert.ok(st.varyantlar.HEMEN.netUsd > 0); assert.equal(st.varyantlar['0.20R/5dk'].dolan, 1);
  assert.ok(st.enIyi && st.enIyi.netUsd > 0);
  const f = JSON.parse(fs.readFileSync(path.join(h.root, 'data', 'spartacus', 'geri-cekilme-karne.json'), 'utf8'));
  assert.equal(f.version, 'R2544.273'); assert.ok(f.karne.length >= 1);
});

test('R2544.273 Office: 7. Geri Çekilme kartı, 7 sütun, açıklama', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /name:'7\. Geri Çekilme Girişi'/);
  assert.match(html, /\$\{c\.dolan\?\?0\}\/\$\{c\.kayit\?\?0\} doldu/);
  assert.match(html, /grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(html, /girişi kovalamaz, 0,2R geri çekilmeyi bekler/);
});
