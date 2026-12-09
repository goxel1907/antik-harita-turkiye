'use strict';
// R2544.286 FONLAMA SAATİ ajanı: ödeme saatine yakın ödeyen taraf aleyhine olasılık; pencere dışında susar; giriş engellemez
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { fonlamaToP, FONLAMA } = require('../spartacus-lider');
const U = (h, m = 0) => Date.UTC(2026, 11, 9, h, m);

test('R286 sabitler önceden sabit: pencere 30 dk, en az %0,01, k = 0,05 × |f|/0,05, tavan 0,10', () => {
  assert.deepEqual({ ...FONLAMA }, { windowMin: 30, minAbsPct: 0.01, kPer005: 0.05, kMax: 0.10 });
});

test('R286 ödeme öncesi: pozitif fonlamada LONG (ödeyen) aleyhine', () => {
  const r = fonlamaToP({ now: U(7, 45), deriv: { funding: { ratePct: 0.05, time: U(8) } } });
  assert.equal(r.pencere, 'ODEME_ONCESI'); assert.equal(r.LONG, 0.45); assert.equal(r.SHORT, 0.55); assert.equal(r.dkSonraki, 15);
});

test('R286 ödeme sonrası: negatif fonlamada SHORT (ödeyen) aleyhine; tavan 0,10', () => {
  const r = fonlamaToP({ now: U(16, 10), deriv: { funding: { ratePct: -0.4, time: U(0, 0) + 86400e3 } } });
  assert.equal(r.pencere, 'ODEME_SONRASI'); assert.equal(r.SHORT, 0.4); assert.equal(r.LONG, 0.6);
});

test('R286 pencere dışında, fonlama küçükken ya da veri yokken susar', () => {
  assert.equal(fonlamaToP({ now: U(12, 0), deriv: { funding: { ratePct: 0.2, time: U(16) } } }), null);
  assert.equal(fonlamaToP({ now: U(7, 50), deriv: { funding: { ratePct: 0.005, time: U(8) } } }), null);
  assert.equal(fonlamaToP({ now: U(7, 50), deriv: null }), null);
});

test('R286 bağlantı: FONLAMA yalnız LİDER ajanı; hiçbir giriş kapısına bağlı değil', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /fonP = fonlamaToP\(\{ now: clock\(\), deriv \}\)/);
  assert.match(src, /if \(fonP\) a\.FONLAMA = fonP\[side\]/);
  assert.doesNotMatch(src, /fonP[^\n]*(block\(|return false)/);
});
