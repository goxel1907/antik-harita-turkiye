'use strict';
// R2544.327 KÂR KORUMA PAKETİ: İLK20 +0,05R eşiği, yapısal muafiyet, 0,60R erken kısmi kâr,
// likidite kaldıracı (marj girdi değil), hareket yorgunluğu kanıtı. Ağ / emir / model çağrısı yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const sp = require('../spartacus');

test('R327 A: ilk20Karar eşiksiz eski davranış korunur, eşikle tek tik yetmez', () => {
  const tr = [{ T: 1001, p: 100.01 }, { T: 1500, p: 99.9 }];
  assert.equal(sp.ilk20Karar(tr, { side: 'LONG', entry: 100, from: 1000, to: 21000 }).durum, 'ARTI_GORDU');
  const esik = sp.ilk20EsikPct(0.012); // %1,2 stop → %0,06
  assert.ok(Math.abs(esik - 0.0006) < 1e-12);
  const r = sp.ilk20Karar(tr, { side: 'LONG', entry: 100, from: 1000, to: 21000, minPct: esik });
  assert.equal(r.durum, 'ARTI_YOK');
  assert.equal(r.esikPct, 0.0006);
  const ok = sp.ilk20Karar([{ T: 1001, p: 100.07 }], { side: 'LONG', entry: 100, from: 1000, to: 21000, minPct: esik });
  assert.equal(ok.durum, 'ARTI_GORDU');
  const sh = sp.ilk20Karar([{ T: 1001, p: 99.93 }], { side: 'SHORT', entry: 100, from: 1000, to: 21000, minPct: esik });
  assert.equal(sh.durum, 'ARTI_GORDU');
  assert.equal(sp.ilk20EsikPct(null), 0);
});

test('R327 E: İLK20 yalnız hızlı geometride, yapısal stoplar muaf', () => {
  assert.equal(sp.ilk20Muaf({ stopBasis: '15M_ZONE_STRUCTURE' }), true);
  assert.equal(sp.ilk20Muaf({ stopBasis: '5M_SWING_3BAR' }), true);
  assert.equal(sp.ilk20Muaf({ stopBasis: '1M_VURKAC_SWING' }), false);
  assert.equal(sp.ilk20Muaf({ stopBasis: 'ATESLEME_STOP_TAVANI' }), false);
  assert.equal(sp.ilk20Muaf({}), false);
});

test('R327 B: erken kısmi kâr 0,60R zirve + 0,40R anlık, bir kez, ROI/TOP6 hariç', () => {
  const base = { status: 'OPEN', slPct: 0.012, partialDone: false };
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.0073, curPct: 0.0049 }), true);
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.0071, curPct: 0.0060 }), false); // zirve 0,59R
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.0090, curPct: 0.0040 }), false); // anlık 0,33R: geri dönmüş
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.009, curPct: 0.006, partialDone: true }), false);
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.009, curPct: 0.006, roiAvci: {} }), false);
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.009, curPct: 0.006, top6Model: {} }), false);
  assert.equal(sp.erkenKismiGerekli({ ...base, bestPct: 0.009, curPct: 0.006, status: 'CLOSED' }), false);
});

test('R327 C: likidite kaldıracı yalnız kaldıraç döner, 10x tabanın altına inmez, veri yoksa null', () => {
  assert.equal(sp.likiditeKaldiraci({}), null);
  // derin defter, dar makas: sınırlama yok denecek kadar yüksek tavan
  const derin = sp.likiditeKaldiraci({ l2DepthUsd: 500000, marginUsd: 33, bid: 1, ask: 1.0001, stopPct: 0.012 });
  assert.ok(derin.lev >= 10);
  assert.equal(derin.depthCap, Math.floor(500000 / (6 * 33)));
  // sığ defter: 33$ marj, 2.500$ derinlik → 12x; taban 10x
  const sig = sp.likiditeKaldiraci({ l2DepthUsd: 2500, marginUsd: 33, bid: 1, ask: 1.0001, stopPct: 0.008 });
  assert.equal(sig.depthCap, 12);
  assert.ok(sig.lev <= 12 && sig.lev >= 10);
  const cokSig = sp.likiditeKaldiraci({ l2DepthUsd: 600, marginUsd: 33 });
  assert.equal(cokSig.lev, 10); // 3x hesaplansa da kullanıcının 10x tabanı
  // geniş makas pay'ı büyütür → tavan küçülür
  const dar = sp.likiditeKaldiraci({ bid: 1, ask: 1.0001, stopPct: 0.006 });
  const genis = sp.likiditeKaldiraci({ bid: 1, ask: 1.003, stopPct: 0.006 });
  assert.ok(genis.lev <= dar.lev);
  assert.ok(!('marginUsd' in derin) && !('marj' in derin)); // marj çıktıda yok: değiştirilemez
});

function mumlar(closes) {
  return closes.map((c, i) => ({ openTime: i * 60000, open: closes[Math.max(0, i - 1)], high: Math.max(c, closes[Math.max(0, i - 1)]) * 1.001, low: Math.min(c, closes[Math.max(0, i - 1)]) * 0.999, close: c, closeTime: i * 60000 + 59999 }));
}

test('R327 yeni strateji: hareket yorgunluğu yön göreli z, geç kovalama / karşı uzama / taze', () => {
  const yatay = mumlar(Array.from({ length: 30 }, (_, i) => 100 + (i % 2 ? 0.1 : -0.1)));
  assert.equal(sp.hareketYorgunlugu(yatay, 'LONG').durum, 'TAZE');
  // CAP tipi: son 10 dk sert düşüş
  const dusus = mumlar([...Array.from({ length: 20 }, () => 100), ...Array.from({ length: 10 }, (_, i) => 100 - (i + 1) * 0.8)]);
  const s = sp.hareketYorgunlugu(dusus, 'SHORT'), l = sp.hareketYorgunlugu(dusus, 'LONG');
  assert.equal(s.durum, 'GEC_KOVALAMA');
  assert.equal(l.durum, 'KARSI_UZAMA');
  assert.equal(s.z, -l.z);
  assert.ok(s.hareket10dkPct < -7);
  assert.equal(sp.hareketYorgunlugu(mumlar([1, 2, 3]), 'LONG').durum, 'VERI_YOK');
  assert.equal(sp.hareketYorgunlugu(null, 'LONG').durum, 'VERI_YOK');
  assert.match(s.semantics, /no veto/);
});

test('R327 sabitleri ve marj sözleşmesi', () => {
  assert.equal(sp.R327.surum, 'R2544.327');
  assert.equal(sp.R327.erkenKismiFrac, 0.5);
  assert.equal(sp.R327.erkenKismiAtR, 0.6);
  assert.equal(sp.R327.ilk20LehteR, 0.05);
});
