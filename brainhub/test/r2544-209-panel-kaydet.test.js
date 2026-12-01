'use strict';
// R2544.209 (kullanıcı 01.12): "panelde marj / poz / kaldıraç değiştirmek istediğimde panel yenileniyor, Kaydet yapılmıyor".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
const { createAnlikExecutor } = require('../anlik-yurutucu');

test('R2544.209 yazarken yürütücü satırı yeniden çizilmez: odakta ya da kaydedilmemiş değişiklik varsa eski satır korunur; Kaydet sonrası temizlenir', () => {
  assert.match(html, /<div class="an-ex" id="anExBar" role="group"/);
  assert.match(html, /keepBar=!!\(ex&&oldBar&&\(oldBar\.dataset\.dirty==='1'\|\|oldBar\.contains\(document\.activeElement\)\)\);/);
  assert.match(html, /el\.innerHTML=top\+anGuide\(a,s\)\+\(keepBar\?'<div id="anExBarSlot"><\/div>':exBar\)\+/);
  assert.match(html, /if\(keepBar\)\{const sl=document\.getElementById\('anExBarSlot'\);if\(sl\)sl\.replaceWith\(oldBar\);\}/);
  assert.match(html, /nb\.oninput=\(\)=>\{nb\.dataset\.dirty='1';[^}]*sv\.textContent='Kaydet • kaydedilmedi';\}\};/);
  assert.match(html, /const b=document\.getElementById\('anExBar'\);if\(b\)\{delete b\.dataset\.dirty;/, 'başarılı kayıttan sonra satır sunucu değerleriyle yenilenir');
});

test('R2544.209 "JEV en çok" kaydedilen gerçek değeri gösterir (durum raporunda maxLeverage)', () => {
  const ex = createAnlikExecutor({ transport: {}, readExec: () => ({ gate: 'JEV_DUAYEN', marginQuote: 20, maxPositions: 5, leverage: 10, maxLeverage: 20 }), autoTimers: false });
  const s = ex.status(); assert.equal(s.maxLeverage, 20); assert.equal(s.marginQuote, 20);
  assert.match(html, /value="\$\{ex\.maxLeverage\?\?25\}"/);
});
