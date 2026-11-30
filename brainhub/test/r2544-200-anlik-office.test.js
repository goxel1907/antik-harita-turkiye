'use strict';
// R2544.200 (kullanıcı 30.11): "Office'e hem CANLI'da hem TEST'te çalışan bir kart, hatlara aç/kapa, kartta grafik istatistik kararlar her bilgi"
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
const srv = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
const A = require('../anlik-hat');
test('R2544.200 Office sunucusu: /live/anlik okunur, yalnız aç/kapa yazılır', () => {
  assert.match(srv, /'\/live\/anlik'/); assert.match(srv, /'\/api\/control\/anlik': '\/live\/anlik'/);
  // R2544.202: aç/kapa + yalnız izinli yürütücü alanları (ayrıntılı sınama r2544-202)
  assert.match(srv, /'\/api\/control\/anlik': b => \{ const e = b\.exec/); assert.match(srv, /\.\.\.\(typeof b\.enabled === 'boolean' \? \{ enabled: b\.enabled \} : \{\}\)/);
  assert.match(srv, /anlik: anlik\?\.ok === true \? scrub\(anlik\.data\) : null/);
});
test('R2544.200 kart: grafik, kapılar, sinyal türleri, JEV/kurul izinleri, son kararlar, son işlemler, akış; her kipte görünür', () => {
  assert.match(html, /<section class="card an-card" id="anlikCard"/);
  for (const x of ['function anChart(series)', 'Kapılar — aynı sinyaller, aynı anda', 'Sinyal türleri —', 'Lider (JEV) ve kurul — izinler', 'Son gölge işlemler', 'Akış ve Goxel'])
    assert.ok(html.includes(x), x);
  assert.match(html, /const keep=new Set\(\['demoBanner','modeBar','walletCard','ccCard','anlikCard',/, 'sıkı görünümde de görünür');
  assert.match(html, /\['anlikCard','ANLIK hat \(5-60 sn\)',1\]/, 'bölüm aç/kapa listesinde');
  assert.match(html, /\['anlik',renderAnlik\]/);
});
test('R2544.200 hat düğmeleri: mod çubuğunda ve HATLAR satırında; ikisi de aynı aç/kapa çağrısı', () => {
  assert.match(html, /<button id="btnLaneAnlik"/); assert.match(html, /onClick\('#btnLaneAnlik',\(\)=>anToggle\(last&&last\.anlik\)\)/);
  assert.match(html, /\+anLaneBtn\(s\)/); assert.match(html, /const a=e\.target\.closest\?\.\('button\[data-anlik\]'\);if\(a\)\{anToggle\(last&&last\.anlik\);return;\}/);
  assert.match(html, /wcPost\('\/api\/control\/anlik',\{enabled:want\}\)/);
});
test('R2544.200 hat: grafik serisi, son işlemler, son kararlar ve CANLI durumu durumda', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anlik200-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 10, 30, 13) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, jevPreauth: async () => ({ ok: true, called: true, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } } }) });
  const t = l._test; t.setTop(['XUSDT']);
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); }
  await t.jevRound(); t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 50; t.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, box.now);
  t.sample(box.now); box.now += 60000; t.sample(box.now);
  const st = l.status();
  assert.equal(st.series.length, 2); assert.ok('JEV_GOXEL' in st.series[0]);
  assert.ok(st.recentTrades.some(x => x.why === 'HEDEF'), 'R2544.201: ters işlemler de listede; en yenisi ters olabilir');
  assert.equal(st.recentDecisions[0].by, 'JEV');
  assert.equal(st.live.available, false); assert.equal(st.live.reason, 'GERCEK_EMIR_YURUTUCUSU_YOK');
});
