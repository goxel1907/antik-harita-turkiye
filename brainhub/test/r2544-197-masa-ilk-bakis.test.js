'use strict';
// R2544.197 (30.11 ölçüm: emir -> ilk masa bakışı ortanca 129 sn): masa ilk 2 dakika hiç bakmıyordu (firstAfterMin 2).
// Sabit kural 10: "Açık işlem girişten itibaren izlenir; bekleme kapısı kurma."
const test = require('node:test'), assert = require('node:assert');
const D = require('../position-desk');
const T = 1794400000000;
test('R2544.197 varsayılan ayarla masa girişten hemen sonra bakar (WAIT_FIRST yok)', () => {
  const cfg = D.readConfig('C:/__yok__');
  assert.equal(cfg.firstAfterMin, 0);
  const r = D.smartDue({ openedAt: T, now: T + 1000, markR: 0, desk: null, gx: null, cfg });
  assert.equal(r.due, true); assert.equal(r.why, 'FIRST_LOOK');
});
test('R2544.197 firstAfterMin:0 açıkça verilince de 2 dk sayılmaz (eski ||2 hatası)', () => {
  assert.equal(D.smartDue({ openedAt: T, now: T + 5000, markR: 0, cfg: { firstAfterMin: 0 } }).why, 'FIRST_LOOK');
  assert.equal(D.smartDue({ openedAt: T, now: T + 5000, markR: 0, cfg: { firstAfterMin: 2 } }).why, 'WAIT_FIRST', 'kullanıcı isterse bekleme yine ayarlanabilir');
});
