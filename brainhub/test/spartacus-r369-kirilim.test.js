'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), { KIRILIM, itki, tart, nabiz, cikisNedeni, sirali, createKirilim } = require('../kirilim-kontrolu');
const T0 = 1800000000000 - (1800000000000 % 60000);
// 125 dakika: fiyat 100 çevresinde ±%0,1; her 1.000 $ net alış 1 bps itiyor. Tepe 100,2, dip 99,8.
const mumlar = () => Array.from({ length: 125 }, (_, i) => { const y = i % 2 ? 1 : -1, v = 20000, tb = v / 2 + y * 5000, o = 100, c = o * (1 + y * 10 / 1e4); return [T0 + i * 60000, String(o), '100.2', '99.8', String(c), '200', T0 + i * 60000 + 59999, String(v), 10, '0', String(tb), '0']; });
const kur = () => { const S = [], k = createKirilim({ clock: () => 1, WebSocketImpl: null, onSinyal: s => S.push(s) }); k.tohumla('AUSDT', mumlar()); return { k, S, t: T0 + 124 * 60000 + 1000 }; };
test('itki: 1.000 $ net alışın kaç bps oynattığını coinin kendi mumlarından bulur', () => { const b = mumlar().map(k => ({ o: +k[1], c: +k[4], v: +k[7], tb: +k[10] })); assert.ok(Math.abs(itki(b) - 1) < 1e-9); assert.equal(itki([]), 0); });
test('tartı: para girip fiyat gitmezse EMIYOR, para fiyatı iterse BIRAKTI, arası ve ters para kararsız', () => {
  assert.equal(tart({ para: 20000, olan: 2, itkiBps: 1 }).karar, 'EMIYOR'); assert.equal(tart({ para: 20000, olan: 25, itkiBps: 1 }).karar, 'BIRAKTI'); assert.equal(tart({ para: 20000, olan: 10, itkiBps: 1 }).karar, null);
  assert.equal(tart({ para: -20000, olan: 25, itkiBps: 1 }).karar, null); assert.equal(tart({ para: 3000, olan: 0, itkiBps: 1 }).karar, null); assert.equal(tart({ para: null, olan: 5, itkiBps: 1 }).karar, null); assert.equal(tart({ para: 5000, olan: 5, itkiBps: 0 }).karar, null);
});
test('delinmede girilmez: karar 15 saniye sonra gelir; BIRAKTI yönde', () => {
  const { k, S, t } = kur(); assert.equal(k.islem('AUSDT', t, 100.25, 100, false), null); assert.equal(k.islem('AUSDT', t + 8000, 100.5, 100, false), null); assert.equal(S.length, 0);
  const s = k.islem('AUSDT', t + 15001, 100.5, 1, false); assert.equal(s.karar, 'BIRAKTI'); assert.equal(s.yon, 'LONG'); assert.equal(s.delindi, 'TEPE'); assert.equal(s.seviye, 100.2); assert.equal(S.length, 1);
});
test('EMIYOR: tepe delinir, çok para girer, fiyat gitmez → SHORT; dipte ise LONG', () => {
  const a = kur(); a.k.islem('AUSDT', a.t, 100.21, 400, false); a.k.islem('AUSDT', a.t + 9000, 100.12, 400, false); assert.equal(a.k.islem('AUSDT', a.t + 15001, 100.12, 1, true).yon, 'SHORT');
  const b = kur(); b.k.islem('AUSDT', b.t, 99.79, 400, true); b.k.islem('AUSDT', b.t + 9000, 99.89, 400, true); const s = b.k.islem('AUSDT', b.t + 15001, 99.89, 1, true); assert.equal(s.yon, 'LONG'); assert.equal(s.delindi, 'DIP');
});
test('aynı coin ve yönde 10 dakikada bir karar; öbür yön ayrı sayılır', () => { const { k, t } = kur(); k.islem('AUSDT', t, 100.25, 1, false); k.islem('AUSDT', t + 20000, 100.6, 1, false); assert.equal(k.durum().delinme, 1); k.islem('AUSDT', t + 21000, 99.5, 1, true); assert.equal(k.durum().delinme, 2); });
test('karne: giriş ilk uygun yönlü işlemden, stop %0,6, süre 5 dakika, ücret %0,10', () => {
  const { k, t } = kur(); k.islem('AUSDT', t, 100.25, 100, false); k.islem('AUSDT', t + 8000, 100.5, 100, false); k.islem('AUSDT', t + 15001, 100.5, 1, true); k.islem('AUSDT', t + 15100, 100.5, 1, false); // alış girişi
  k.islem('AUSDT', t + 200000, 101.5, 1, true); k.islem('AUSDT', t + 15100 + KIRILIM.tutMs + 1, 90, 1, false); const o = k.durum().karne.BIRAKTI; assert.equal(o.n, 1); assert.ok(Math.abs(o.ortPct - ((101.5 / 100.5 - 1) * 100 - 0.1)) < 0.002);
  const b = kur(); b.k.islem('AUSDT', b.t, 100.25, 100, false); b.k.islem('AUSDT', b.t + 8000, 100.5, 100, false); b.k.islem('AUSDT', b.t + 15001, 100.5, 1, false); b.k.islem('AUSDT', b.t + 16000, 99.8, 1, true); assert.equal(b.k.durum().son[0].stop, true); assert.ok(b.k.durum().son[0].net < -0.7);
});
test('yayın koparsa seviyeler bilinmez sayılır, karar üretilmez', () => { const { k, t } = kur(); k.islem('AUSDT', t + 10 * 60000, 100.1, 1, false); k.islem('AUSDT', t + 10 * 60000 + 5, 150, 1, false); assert.ok(k.durum().delinme <= 1); });
test('eksik mum: 60 dakikası bilinmeyen coinde karar yok', () => { const k = createKirilim({ WebSocketImpl: null }); k.tohumla('BUSDT', mumlar().slice(-30)); k.islem('BUSDT', T0 + 124 * 60000 + 5, 500, 1, false); assert.equal(k.durum().delinme, 0); });
test('kayıt: karne diske gidip gelir, bozuk satır alınmaz', () => { const k = createKirilim({ WebSocketImpl: null }); assert.equal(k.iceri({ karne: [{ sym: 'AUSDT', karar: 'BIRAKTI', net: 1, at: 5 }, { sym: 'B', karar: 'X', net: 1, at: 5 }, { sym: 'C', karar: 'EMIYOR', net: null, at: 5 }] }), true); assert.equal(k.durum().karne.hepsi.n, 1); assert.equal(k.iceri(null), false); });
test('az işlem gören coinde sonraki işlem beklenmez: 15 saniye dolunca zamanlayıcı aynı kararı verir, ikinci kez vermez', () => {
  let n = 0; const S = [], k = createKirilim({ clock: () => n, WebSocketImpl: null, onSinyal: s => S.push(s) }), t = T0 + 124 * 60000 + 1000; k.tohumla('AUSDT', mumlar()); n = t + 1200; k.farkGor(t); k.islem('AUSDT', t, 100.25, 100, false); n = t + 8000 + 1300; k.farkGor(t + 8000); k.islem('AUSDT', t + 8000, 100.5, 100, false);
  n = t + 15000 + 1200; assert.equal(k.tik(), 0); n += 150; assert.equal(k.tik(), 1); assert.equal(S.length, 1); assert.equal(S[0].karar, 'BIRAKTI'); assert.equal(S[0].yon, 'LONG'); assert.equal(k.tik(), 0); k.islem('AUSDT', t + 16000, 100.6, 1, false); assert.equal(S.length, 1);
});
test('nabız: para girip fiyat gitmezse EMILDI, para ters itiyorsa KARSI_ITIS, yoksa tut', () => {
  assert.equal(nabiz({ para: 20000, olan: 1, itkiBps: 1 }), 'EMILDI'); assert.equal(nabiz({ para: -20000, olan: -25, itkiBps: 1 }), 'KARSI_ITIS'); assert.equal(nabiz({ para: 20000, olan: 25, itkiBps: 1 }), null); assert.equal(nabiz({ para: -20000, olan: 0, itkiBps: 1 }), null); assert.equal(nabiz({ para: 100, olan: 0, itkiBps: 1 }), null);
});
test('çıkış: UZAT ilk 5 dakikada yalnız stopla, TARTI tartıyla da kapanır; fiyat bilinmiyorsa 5. dakikada kapanır', () => {
  const d = 60000, c = (yol, sureMs, netPct, bozuk = null, uzadi = false) => cikisNedeni(yol, { sureMs, netPct, bozuk, uzadi });
  assert.equal(c('SABIT', 5 * d + 1, 3), 'SURE'); assert.equal(c('UZAT', 4 * d, -1, 'EMILDI'), null); assert.equal(c('TARTI', 4 * d, 1, 'EMILDI'), 'EMILDI'); assert.equal(c('UZAT', 5 * d + 1, 0), 'SURE'); assert.equal(c('UZAT', 5 * d + 1, null), 'SURE'); assert.equal(c('UZAT', 5 * d + 1, .1), null);
  assert.equal(c('UZAT', 7 * d, .1, 'KARSI_ITIS', true), 'KARSI_ITIS'); assert.equal(c('UZAT', 7 * d, -.1, null, true), 'MALIYET'); assert.equal(c('UZAT', 30 * d + 1, 9, null, true), 'SURE');
});
test('üç çıkış aynı girişte: giden işlemde UZAT devam eder, SABIT 5. dakikada kapanır; robotun alabildiği işlemler lot sayısına göre seçilir', () => {
  const { k, S, t } = kur(); k.islem('AUSDT', t, 100.25, 100, false); k.islem('AUSDT', t + 8000, 100.5, 100, false); k.islem('AUSDT', t + 15001, 100.5, 1, false); k.islem('AUSDT', t + 15100, 100.5, 1, false); assert.equal(S[0].delinmeAt, t);
  let p = 100.5; for (let s = 16; s < 700; s += 2) { p += .003; k.islem('AUSDT', t + s * 1000, p, .01, s % 4 === 0); } let r = k.disari().karne[0]; assert.equal(r.yol.SABIT.neden, 'SURE'); assert.equal(r.yol.UZAT, undefined); assert.deepEqual([k.bozukMu('AUSDT', t, 'TEPE').bozuk, k.bozukMu('AUSDT', t, 'DIP')], [null, undefined]);
  for (let s = 700; s < 716; s += 2) { p -= .03; k.islem('AUSDT', t + s * 1000, p, 30, true); } for (let s = 716; s < 724; s += 2) k.islem('AUSDT', t + s * 1000, p, .01, true); r = k.disari().karne[0]; assert.equal(r.yol.UZAT.neden, 'KARSI_ITIS'); assert.ok(r.yol.UZAT.net > r.yol.SABIT.net + .3); assert.equal(k.bozukMu('AUSDT', t, 'TEPE'), undefined);
  const s = (sym, gt, bit, net) => ({ sym, gt, yol: { UZAT: { net, t: bit } } }), L = [s('A', 0, 10, -1), s('B', 5, 20, 4), s('C', 11, 12, 1), s('C', 11.5, 13, 9)]; assert.deepEqual([sirali(L, 'UZAT', 1).toplamPct, sirali(L, 'UZAT', 2).toplamPct], [0, 4]);
});
test('yayın yenilenince açık işlemin tartısı kaybolmaz', async () => {
  let t = 0; const ac = [], S = []; class W { constructor() { ac.push(this); } send() {} close() { this.onclose?.(); } } const j = mumlar(), k = createKirilim({ clock: () => t, WebSocketImpl: W, bekle: async () => {}, onSinyal: s => S.push(s), fetchImpl: async () => ({ ok: true, json: async () => j }) }); t = T0 + 124 * 60000 + 1000; const t0 = t;
  await k.basla(['AUSDT']); k.islem('AUSDT', t0, 100.25, 100, false); k.islem('AUSDT', t0 + 8000, 100.5, 100, false); k.islem('AUSDT', t0 + 15001, 100.5, 1, false); k.islem('AUSDT', t0 + 15100, 100.5, 1, false); assert.ok(k.bozukMu('AUSDT', t0, 'TEPE'));
  await k.basla(['AUSDT']); assert.deepEqual(k.bozukMu('AUSDT', t0, 'TEPE'), { bozuk: null, n: 0 }); for (let s = 40; s < 58; s += 2) k.islem('AUSDT', t0 + s * 1000, 100.5 - (s - 40) * .02, 30, true); assert.equal(k.bozukMu('AUSDT', t0, 'TEPE').bozuk, 'KARSI_ITIS'); k.kapatHepsi();
});
