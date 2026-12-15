'use strict';
// R2544.310: simülasyonun seçilen yön için verdiği olasılık gerçek işleme bağlanır; defter GELECEK lehte / karşı / yoktu diye
// gerçek dolarla ayrılır (kullanıcı 14.12: SAPIEN SHORT'ta JEV 0,60, simülasyon 0,44 dedi, işlem −2,90 $).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sp = require('../spartacus');

function harness(now) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r310-'));
  sp.writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false });
  const s = sp.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
    transport: { async _fetchJson() { return {}; } }
  });
  return { root, s };
}

test('özet: başabaşın üstü lehte, altı karşı; eksik veri null (finite(null) tuzağı yok)', () => {
  const { s } = harness({ t: 1_800_000_000_000 });
  const { gelecekOzet } = s._test;
  const pl = { LONG: { p: 0.54, basabas: 0.5305, evR: 0.02 }, SHORT: { p: 0.4425, basabas: 0.5563, evR: -0.2 } };
  assert.deepEqual(gelecekOzet(pl, 'LONG'), { p: 0.54, basabas: 0.5305, evR: 0.02, lehte: true, surum: 'R2544.310' });
  assert.equal(gelecekOzet(pl, 'SHORT').lehte, false);
  assert.equal(gelecekOzet({ SHORT: { p: null, basabas: 0.55 } }, 'SHORT'), null);
  assert.equal(gelecekOzet({ SHORT: { p: 0.6, basabas: null } }, 'SHORT'), null);
  assert.equal(gelecekOzet(null, 'SHORT'), null);
});

test('sonuç lot açıldıktan sonra gelirse açık lot\'a yazılır; var olan değer ezilmez; başka anahtar etkilenmez', () => {
  const now = { t: 1_800_000_000_000 };
  const { s } = harness(now);
  const { lots, gelecekSonucYaz, gelecekSonuc } = s._test;
  lots.set('a', { id: 'a', sym: 'SAPIENUSDT', side: 'SHORT', status: 'OPEN', mode: 'TEST', gelecekKey: 'SAPIENUSDT:1', gelecek: null });
  lots.set('b', { id: 'b', sym: 'XUSDT', side: 'LONG', status: 'OPEN', mode: 'TEST', gelecekKey: 'XUSDT:1', gelecek: { p: 0.7, basabas: 0.55, lehte: true } });
  lots.set('c', { id: 'c', sym: 'YUSDT', side: 'LONG', status: 'OPEN', mode: 'TEST', gelecekKey: 'YUSDT:9', gelecek: null });
  gelecekSonucYaz('SAPIENUSDT:1', { SHORT: { p: 0.4425, basabas: 0.5563, evR: -0.2 } }, now.t);
  gelecekSonucYaz('XUSDT:1', { LONG: { p: 0.1, basabas: 0.55 } }, now.t);
  assert.equal(lots.get('a').gelecek.lehte, false);
  assert.equal(lots.get('a').gelecek.p, 0.4425);
  assert.equal(lots.get('b').gelecek.p, 0.7, 'ezilmez');
  assert.equal(lots.get('c').gelecek, null);
  assert.ok(gelecekSonuc.has('SAPIENUSDT:1'));
  for (let i = 0; i < 230; i++) gelecekSonucYaz('Z:' + i, {}, now.t);
  assert.ok(gelecekSonuc.size <= 200, 'bellek sınırı');
});

test('defter: gerçek işlemler GELECEK lehte / karşı / yoktu diye dolarla ayrılır', () => {
  const now = { t: 1_800_000_000_000 };
  const { s } = harness(now);
  const { brain } = s._test;
  const base = (id, netUsd, gelecek) => ({ id, mode: 'LIVE', sym: 'AUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', entryAt: new Date(now.t).toISOString(),
    exitAt: new Date(now.t + 60e3).toISOString(), entry: 1, exit: 1, netUsd, grossUsd: netUsd, feeUsd: 0.2, rMultiple: netUsd / 4, why: 'STOP', gelecek });
  brain.record(base('l1', 3, { p: 0.62, basabas: 0.55, lehte: true }));
  brain.record(base('l2', -2.9, { p: 0.4425, basabas: 0.5563, lehte: false }));
  brain.record(base('l3', -1, { p: 0.5, basabas: 0.56, lehte: false }));
  brain.record(base('l4', 1, null));
  const d = brain.digest('LIVE').byGelecek;
  assert.equal(d.GELECEK_LEHTE.n, 1); assert.equal(d.GELECEK_LEHTE.netUsd, 3);
  assert.equal(d.GELECEK_KARSI.n, 2); assert.equal(d.GELECEK_KARSI.netUsd, -3.9);
  assert.equal(d.GELECEK_YOKTU.n, 1);
});

test('kaynak bağlantıları: aday anahtarı, lot alanı, ders alanı, durum ve Office satırı', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /cand\.gelecekKey = sym \+ ':' \+ closedAt;/);
  assert.match(src, /gelecekKey: cand\.gelecekKey \|\| null, gelecek: cand\.gelecekKey \? gelecekOzet\(gelecekSonuc\.get\(cand\.gelecekKey\)\?\.pl, cand\.side\) : null/);
  assert.match(src, /lider: l\.lider \|\| null, gelecek: l\.gelecek \|\| null, makerGiris: l\.makerGiris \|\| null, kovalamaFreni: l\.kovalamaFreni \|\| null,\n      entryAt:/); // R2544.311 ders kaydına maker girişi, R2544.313 kovalama freni
  assert.match(src, /byGelecek: allDig\.byGelecek/);
  assert.match(src, /gelecekSonucYaz\(sym \+ ':' \+ closedAt,/);
  const office = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(office, /gerçek: GELECEK lehte \$\{gg\('GELECEK_LEHTE'\)\} \/ karşı \$\{gg\('GELECEK_KARSI'\)\}/);
});
