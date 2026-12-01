'use strict';
// R2544.207 (kullanıcı 01.12): "kötü giden çalışanların yerine karnesi en iyi çalışanların ayarlarından türeyen daha liyakatli yeni çalışanlar işe alınsın;
// her yeni çalışan sıfırdan ölçülür; liyakatli ve özgeçmişi iyi olduğu için en az 20-30 işlemden sonra JEV'in listesine aday olur".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const O = require('../anlik-ordu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('office-dashboard/public/office.html'), jev = read('jev-decision.js');

const PARENT = 'EMILIM_L|TERS|OYN2|H2|300s|HEMEN', PARENT2 = 'TASFIYE_L|TERS|OYN2|H2|300s|HEMEN';
function office(extra = {}) {
  const ev = [], o = O.createOrdu({ market: { get: () => null, signal: () => false }, journal: (k, s, p) => ev.push({ k, p }), ...extra }), st = o._test.st, set = (id, s) => Object.assign(st.get(id), s);
  set(PARENT, { n: 1100, net: 450, win: 500 }); set(PARENT2, { n: 300, net: 280, win: 150 });
  const bad = O.KURGU.filter(k => k.giris === 'HEMEN' && !k.id.startsWith('EMILIM') && !k.id.startsWith('TASFIYE')).slice(0, 30).map(k => k.id);
  bad.forEach((id, i) => set(id, { n: 300, net: -50 - i, win: 80 })); set(bad[0], { phase: 'SOZ', net: -900 }); // EN KÖTÜSÜ SÖZ: yine de emekli olmaz
  return { o, st, set, bad, ev };
}

test('R2544.207 işe alım turu: en kötüler emekli, yerine en iyilerden TEK ayarı değişmiş yeni çalışan; SÖZ emekli olmaz; özgeçmiş ebeveynin karnesi', () => {
  const { o, bad, ev } = office(); const r = o.hrCycle(1e12);
  assert.equal(r.alinan, 20); assert.equal(r.emekli, 20, 'ofis küçülmez: alınan kadar emekli');
  const retired = o._test.retired; assert.ok(!retired.has(bad[0]), 'SÖZ emekli olmaz'); assert.ok(retired.has(bad[29]), 'en kötü emekli'); assert.ok(!retired.has(PARENT));
  for (const h of o._test.hires) { const p = o._test.KB[h.cv.parent], a = h.id.split('|'), b = p.id.split('|');
    assert.equal([2, 3, 4, 5].filter(i => a[i] !== b[i]).length, 1, 'tek ayar değişir: ' + h.id); assert.notEqual(h.giris, 'BEKLE'); assert.equal(h.sig, p.sig); assert.equal(h.side, p.side);
    assert.ok([PARENT, PARENT2].includes(h.cv.parent)); assert.ok(h.cv.parentPerTradeUsd > 0); assert.equal(o._test.st.get(h.id).n, 0, 'sıfırdan ölçülür'); }
  assert.equal(new Set(o._test.hires.map(h => h.id)).size, 20, 'aynı çalışan iki kez alınmaz');
  assert.ok(ev.some(e => e.k === 'ORDU_ISE_ALIM' && e.p.alinan.length === 20 && e.p.emekli.length === 20));
  assert.equal(o.status().ik.iseAlinan, 20); assert.equal(o.status().kurgu, 3078, 'aktif çalışan sayısı aynı');
});

test('R2544.207 iyi ebeveyn yoksa kimse emekli edilmez (yerine alınamayacak çalışan atılmaz)', () => {
  const o = O.createOrdu({ market: { get: () => null, signal: () => false } }), st = o._test.st;
  for (const k of O.KURGU.slice(0, 30)) Object.assign(st.get(k.id), { n: 300, net: -20, win: 80 });
  assert.deepEqual(o.hrCycle(1e12), { alinan: 0, emekli: 0 });
});

test('R2544.207 yeni çalışan işlem yapar, emekli yapmaz; stop çarpanı (ör. 1,5× oynaklık) uygulanır', () => {
  const now = Date.UTC(2026, 11, 1, 12), x = { bid: 100, ask: 100.01, mids: [{ t: now - 61e3, m: 100 }, { t: now - 30e3, m: 101 }, { t: now, m: 100.005 }] };
  const o = O.createOrdu({ market: { get: () => x, signal: (sig, side) => sig === 'EMILIM' && side === 'LONG' } }), st = o._test.st;
  Object.assign(st.get(PARENT), { n: 1100, net: 450, win: 500 });
  const old = 'EMILIM_L|TERS|OYN1|H1|60s|HEMEN'; Object.assign(st.get(old), { n: 300, net: -90, win: 80 });
  const child = { ...o._test.KB[PARENT], stop: 'OYN1.5', id: 'EMILIM_L|TERS|OYN1.5|H2|300s|HEMEN', cv: { parent: PARENT, parentN: 1100, parentPerTradeUsd: 0.41 }, hiredAt: now };
  assert.equal(o._test.addHire(child), true); o._test.retire(old); o.tick(now, ['XUSDT']);
  const lots = o._test.pos.get('XUSDT'); assert.ok(lots.has(child.id), 'yeni çalışan girdi'); assert.ok(!lots.has(old), 'emekli girmedi');
  const d = lots.get(child.id).d, v60 = (101 - 100.005) / 100.005; /* 61 sn önceki 100 pencerenin dışında */ assert.ok(Math.abs(d - v60 * 1.5) < 1e-9, 'stop = 1,5 × son 60 sn aralığı');
});

test('R2544.207 JEV\'in listesi: kanıtlanmış en iyi 8 + en çok 4 yeni (en az 30 işlem, özgeçmişiyle); yeni çalışan kanıtlanmışın yerini kapmaz', () => {
  const { o, st } = office(); o.hrCycle(1e12); const hs = o._test.hires;
  for (let i = 0; i < 12; i++) Object.assign(st.get(O.KURGU.filter(k => k.giris === 'HEMEN')[100 + i * 7].id), { n: 80, net: 8 + i, win: 40 });
  Object.assign(st.get(hs[0].id), { n: 30, net: 60, win: 20 }); Object.assign(st.get(hs[1].id), { n: 29, net: 90, win: 20 }); Object.assign(st.get(hs[2].id), { n: 35, net: 5, win: 20 });
  const m = o.menu(8), yeni = m.filter(x => x.newHire);
  assert.equal(m.filter(x => !x.newHire).length, 8, '8 kanıtlanmış yerinde'); assert.deepEqual(yeni.map(x => x.id), [hs[0].id, hs[2].id], '30 işlem ve üstü yeni çalışanlar, işlem başına göre');
  assert.ok(!m.some(x => x.id === hs[1].id), '29 işlem: henüz değil'); assert.equal(yeni[0].cv.parent, hs[0].cv.parent, 'özgeçmiş JEV\'e gider');
  assert.deepEqual(m.map(x => x.key), m.map((_, i) => 'P' + (i + 1)));
});

test('R2544.207 kalıcı: işe alınanlar, emekliler ve İK kaydı diske yazılır, yeniden açılışta geri gelir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ik207-'));
  const a = office({ dataDir: dir }); a.o.hrCycle(1e12); a.o.save(1e12);
  const b = O.createOrdu({ market: { get: () => null, signal: () => false }, dataDir: dir });
  assert.equal(b._test.hires.length, 20); assert.equal(b._test.retired.size, 20); assert.equal(b.status().ik.sonOlaylar.length, 40);
  assert.ok(b._test.KB[b._test.hires[0].id].cv, 'özgeçmiş korunur');
});

test('R2544.207 JEV talimatı yeni çalışanı ve özgeçmişini anlatır; Office İK bölümü ve menüde "yeni" + özgeçmiş', () => {
  assert.match(jev, /newHire=true are NEW employees hired from the best ones with one setting changed \(cv = their parent\\'s record/); assert.match(jev, /\.slice\(0,12\);\n    const state=\{description:'JEV ANLIK DUAYEN/);
  for (const x of ['👔 İK: işe alınan', 'en iyi yeni çalışanlar', 'özgeçmiş (ebeveyn)', "${m.newHire?'<b>yeni</b> • ':''}", 'kanıtlanmış en iyi 8 + en çok 4 yeni']) assert.ok(html.includes(x), x);
  assert.match(html, /ORDU_ISE_ALIM:\['s','Scalper ofisi: işe alım \/ emeklilik'\]/);
});
