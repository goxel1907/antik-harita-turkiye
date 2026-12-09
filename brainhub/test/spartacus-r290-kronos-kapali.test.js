'use strict';
// R2544.290 (kullanıcı onayı 09.12 "ok"): KRONOS kapalı. 49 gölge satırı o anki mumlarla yeniden soruldu, Brier 0,38 (yazı-tura 0,25);
// ufku 4 saate uzatmak ya da yalnız sonuçlanan yolları saymak değiştirmedi. Ajan susar, işlemci kullanmaz, eski servis bir kez kapatılır.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { createKronosAjan, KRONOS_AKTIF, KRONOS_KAPALI_NEDEN } = require('../kronos-ajan');

test('R290 KRONOS varsayılan KAPALI: tahmin null, mum çekilmez, servis başlatılmaz; eski servise bir kez /kapat gider', async () => {
  assert.equal(KRONOS_AKTIF, false);
  const posts = [];
  const k = createKronosAjan({ kuruluFn: () => true, spawnFn: () => { throw new Error('servis başlatılmamalı'); },
    getJson: async () => { throw new Error('sağlık sorulmamalı'); }, fetchBars: async () => { throw new Error('mum çekilmemeli'); },
    postJson: async (yol) => { posts.push(yol); return { ok: true }; } });
  assert.equal(await k.tahmin({ sym: 'AUSDT', plans: { LONG: { px: 1, stopPx: 0.99 } } }), null);
  assert.equal(await k.tahmin({ sym: 'BUSDT' }), null);
  assert.deepEqual(posts, ['/kapat']); // yalnız bir kez
  const d = k.durum();
  assert.equal(d.aktif, false); assert.equal(d.hata, 'KAPALI'); assert.equal(d.kapaliNeden, KRONOS_KAPALI_NEDEN);
  assert.match(KRONOS_KAPALI_NEDEN, /Brier 0,38/);
  assert.deepEqual(d.sayac, { istek: 0, ok: 0, hata: 0, atlandi: 0 });
});

test('R290 eski servis kapatılamasa da (bağlantı yok) sessizce null döner', async () => {
  const k = createKronosAjan({ kuruluFn: () => true, postJson: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(await k.tahmin({ sym: 'AUSDT' }), null);
});

test('R290 SPARTACUS bağlantısı kalır (durum Office\'te görünür); kapalıyken gölge satıra KRONOS yazılmaz', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /kronosAjan:createKronosAjan\(\)/);
  const sp = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(sp, /kronosIs\.then\(r => \{ if \(r\) alphaStore\.addAgentP/);
  const office = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(office, /K&&K\.aktif===false\?`🔮 KRONOS: KAPALI/);
});
