'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { openStore } = require('../store');

test('R2544.390 defter açılışta bir kez okunur; sonraki sorgu yalnız yeni satırı ekler', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'defter390-')), a = openStore(root);
  for (let i = 0; i < 5; i++) a.journal('POSITION_CLOSED', 'AAAUSDT', { i });
  a.journal('BASKA_KAYIT', 'AAAUSDT', { i: 9 }); a.db.close();
  const b = openStore(root);
  assert.equal(b.warmOffice(), 5);
  const once = b.officeRecords(); b.journal('POSITION_CLOSED', 'BBBUSDT', { i: 6 });
  const sonra = b.officeRecords(); assert.equal(sonra.length, 6);
  assert.ok(once.every(x => sonra.includes(x)), 'ilk okunan satırlar yeniden okunmaz');
  b.db.close();
});
test('R2544.390 boş defterde de açılır', () => {
  const s = openStore(fs.mkdtempSync(path.join(os.tmpdir(), 'defter390-'))); assert.equal(s.warmOffice(), 0); s.db.close();
});
test('R2544.390 çekirdek defteri kapıyı açmadan önce okur, okuma hatası açılışı durdurmaz', () => {
  const k = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), i = k.indexOf('store.warmOffice()'), d = k.indexOf('server.listen(PORT,HOST');
  assert.ok(i > 0 && d > i); assert.match(k.slice(i - 80, d), /try\{.*store\.warmOffice\(\).*catch/s);
});
