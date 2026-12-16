'use strict';
// R2544.322 CANLI zarar sınırı = kullanıcının rakamı (Office kutusu). Sunucu 5–1000 $ arası kabul ediyordu (R2544.284)
// ama Office'te kutu yoktu; 30 $ sabit kalıyordu. 50 $ marjlı TOP6 lotunun %7 stopu ≈ 35,5 $ ediyor: sınır stoptan önce
// dolup lotu ≈ %5,9'da kapatıyor ve CANLI anahtarını kapatıyordu. Kutu + uyarı eklendi; varsayılan 30 $ aynen, karar kullanıcının.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writeConfig, readConfig } = require('../spartacus');

const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');

function uyariFn() {
  const bas = html.indexOf('(()=>{ // R2544.322');
  assert.ok(bas > 0, 'uyarı bloğu bulunamadı');
  const son = html.indexOf('})()', bas);
  return new Function('cfg', 'sp', 'return ' + html.slice(bas, son + 4) + ';');
}

test('R322 Office: zarar sınırı kutusu kullanıcının rakamını gösterir ve Kaydet ile liveLossLimitUsd olarak gider', () => {
  assert.match(html, /id="spLossLim" type="number" min="5" max="1000" step="any" value="\$\{esc\(cfg\.liveLossLimitUsd\?\?30\)\}"/);
  assert.match(html, /liveLossLimitUsd:Number\(document\.getElementById\('spLossLim'\)\?\.value\)\|\|undefined \/\/ R2544\.322/);
  const off = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
  assert.match(off, /'liveLossLimitUsd', 'top6ModelMarj'\]\) if \(b\[k\] != null/);
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /'maxSpreadBps','liveLossLimitUsd'/);
  assert.match(srv, /'liveLossLimitUsd' in p&&!\(Number\(p\.liveLossLimitUsd\)>=5&&Number\(p\.liveLossLimitUsd\)<=1000\)\)bad\.push\('CANLI zarar sınırı 5-1000 \$'\)/);
});

test('R322 ayar: yeni sınır yazılır, CANLI açıkken liveAt (sayaç başlangıcı) değişmez; 5–1000 dışı kırpılır', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r322-'));
  const t0 = Date.parse('2026-12-16T08:00:00Z');
  const a = writeConfig(root, { live: true }, t0);
  assert.equal(a.liveLossLimitUsd, 30);
  assert.equal(a.liveAt, new Date(t0).toISOString());
  const b = writeConfig(root, { liveLossLimitUsd: 40 }, t0 + 3600e3);
  assert.equal(b.liveLossLimitUsd, 40);
  assert.equal(b.liveAt, a.liveAt, 'sınır değişince sayaç sıfırlanmaz');
  assert.equal(readConfig(root).liveLossLimitUsd, 40);
  assert.equal(writeConfig(root, { liveLossLimitUsd: 2 }).liveLossLimitUsd, 5);
  assert.equal(writeConfig(root, { liveLossLimitUsd: 5000 }).liveLossLimitUsd, 1000);
});

test('R322 uyarı: kalan bütçe 1 TOP6 stopundan azsa sarı uyarı, yeterliyse ya da TOP6 kapalıysa sessiz', () => {
  const f = uyariFn();
  // 16.12 canlı durumu: sınır 30 $, CANLI açıldıktan beri −14,73 $ → kalan 15,27 $; TOP6 50 $ × 10x stop ≈ 35,50 $
  const u1 = f({ live: true, liveLossLimitUsd: 30, top6ModelMarj: 50 }, { zararSiniri: { simdi: { total: -14.7266 } } });
  assert.match(u1, /Kalan CANLI zarar bütçesi 15\.27 \$ &lt; 1 TOP6 stopu ≈ 35\.50 \$/);
  assert.match(u1, /≈ %3\.0 aleyhte kapanır/); // (15,27 − 0,50 ücret) / 500 $ = %2,95
  // yeni CANLI başlangıcı (sayaç sıfır), sınır 30 $ → yine sığmaz: ≈ %5,9
  assert.match(f({ live: true, liveLossLimitUsd: 30, top6ModelMarj: 50 }, { zararSiniri: { simdi: { total: 0 } } }), /≈ %5\.9 aleyhte/);
  // CANLI kapalıyken eski sayaç sayılmaz (açılınca sıfırlanır)
  assert.match(f({ live: false, liveLossLimitUsd: 30, top6ModelMarj: 50 }, { zararSiniri: { simdi: { total: -14.7 } } }), /bütçesi 30\.00 \$/);
  assert.equal(f({ live: true, liveLossLimitUsd: 40, top6ModelMarj: 50 }, { zararSiniri: { simdi: { total: 0 } } }), '');
  assert.equal(f({ live: true, liveLossLimitUsd: 20, top6ModelMarj: 50, top6Model: false }, {}), '');
  assert.match(f({ live: true, liveLossLimitUsd: 40, top6ModelMarj: 100 }, {}), /≈ 71\.00 \$ \(100 \$ × 10x/);
});
