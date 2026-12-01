'use strict';
// R2544.213 KOLTUK LİGİ (kullanıcı 01.12: "işe alınan başarılılar daha başarılı olmak için çok çalışmalı; işten atılma tehdidi, yerini kaybetme korkusu;
// alttan gelenlerin de koltuğu kapma isteği"). Koltuğun ölçüsü koltuğa oturduktan SONRAKİ sonuç; JEV'in listesi değişmez; lig gölgede eski listeyle yarışır.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const O = require('../anlik-ordu'), A = require('../anlik-hat');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lig213-'));
// 19 yöntemin asıl / sabit stop / hedef 1 / 60 sn / hemen çalışanları: her biri ayrı aile (yöntem-yön)
const ASIL = O.KURGU.filter(k => /\|ASIL\|SABIT\|H1\|60s\|HEMEN$/.test(k.id)).map(k => k.id);
const V = ASIL.slice(0, 8), C = ASIL.slice(8, 13);
function ofis(dir = tmp()) {
  const box = { now: Date.UTC(2026, 11, 1, 12) }, ev = [];
  const o = O.createOrdu({ market: { get: () => null, signal: () => false }, clock: () => box.now, dataDir: dir, journal: (k, s, p) => ev.push({ k, p }) });
  const T = o._test, trade = (id, net, times = 1, at = box.now) => { for (let i = 0; i < times; i++) T.record(T.KB[id], net, net, 0, at); };
  return { o, T, box, ev, trade, dir };
}
const seatIds = T => T.seats.map(x => x.id);

test('R2544.213 kurallar baştan sabit; 19 ayrı aile var', () => {
  assert.deepEqual(O.LIG, { seats: 8, everyMs: 3600e3, minSeatN: 20, formN: 30, formMinN: 20, minN: 50, freshMs: 24 * 3600e3, maxSwaps: 2, famMax: 2, listeMs: 60e3 });
  assert.equal(ASIL.length, 19); assert.equal(new Set(ASIL.map(id => { const k = O.KURGU.find(x => x.id === id); return k.sig + '_' + k.side; })).size, 19);
});

test('R2544.213 başlangıç: koltuklara eski liste (JEV listesindeki kanıtlanmış 8) oturur; koltuk sonucu sıfırdan; olay akışına yazılır', () => {
  const { o, T, box, ev, trade } = ofis();
  V.forEach((id, i) => trade(id, 1 + i * 0.01, 100));
  assert.deepEqual(new Set(T.listeIds(box.now)), new Set(V));
  const r = o.ligCycle(box.now); assert.equal(r.koltuk, 8);
  assert.deepEqual(new Set(seatIds(T)), new Set(V)); assert.ok(T.seats.every(x => x.n === 0 && x.net === 0 && x.at === box.now));
  assert.equal(T.ligLog[0].type, 'BASLADI'); assert.deepEqual(new Set(T.ligLog[0].ids), new Set(V));
  assert.ok(ev.some(e => e.k === 'ORDU_LIG' && e.p.koltuklar.length === 8));
  assert.equal(o.ligCycle(box.now + 1).olay, 0, 'ikinci tur yeniden oturtmaz');
});

test('R2544.213 yer değişimi: koltukta 20+ işlem yapmış en kötü, son 30\'u ondan iyi VE artıda en iyi adayla değişir; deneme süresindeki (20 işlemden az) kalır; bayat ve ekside aday giremez; JEV listesi değişmez', () => {
  const { o, T, box, trade } = ofis();
  V.forEach((id, i) => trade(id, 1 + i * 0.01, 100)); o.ligCycle(box.now);
  box.now += 3600e3;
  trade(V[0], -1, 25); trade(V[2], -1, 10); for (const id of V.filter((_, i) => i !== 0 && i !== 2)) trade(id, 1, 25);
  trade(C[0], -1, 30); trade(C[0], 0.5, 30);   // son 30 = +15
  trade(C[1], -1, 30); trade(C[1], 0.3, 30);   // son 30 = +9
  trade(C[2], -0.1, 60);                        // son 30 = -3 (artıda değil)
  trade(C[3], 10, 60, box.now - 25 * 3600e3);   // son 30 = +300 ama 25 saattir çalışmıyor
  const menu0 = o.menu(8, box.now).map(m => m.id);
  const r = o.ligCycle(box.now);
  assert.equal(r.degisim, 1);
  assert.ok(seatIds(T).includes(C[0]) && !seatIds(T).includes(V[0]), 'en kötü koltuk sahibi düştü, en iyi aday oturdu');
  assert.ok(seatIds(T).includes(V[2]), 'deneme süresindeki (10 işlem) koltukta kalır');
  assert.ok(!seatIds(T).includes(C[1]), '+9 aday, +25 giden koltuk sahibini geçemez');
  assert.ok(!seatIds(T).includes(C[3]), 'bayat aday giremez'); assert.ok(!seatIds(T).includes(C[2]), 'ekside aday giremez');
  const [d, g] = T.ligLog.slice(-2);
  assert.deepEqual([d.type, d.id, d.koltuktaN, d.son30Usd, d.yerine], ['DUSTU', V[0], 25, -25, C[0]]);
  assert.deepEqual([g.type, g.id, g.son30Usd, g.neden], ['GIRDI', C[0], 15, 'GECTI']);
  assert.deepEqual(o.menu(8, box.now).map(m => m.id), menu0, 'lig JEV\'in listesini değiştirmez');
  assert.equal(o.ligStatus(box.now).degisim, 1);
});

test('R2544.213 saatte en çok 2 değişim; düşen geri dönebilir (DÜŞTÜ fazı engel değil)', () => {
  const { o, T, box, trade } = ofis();
  V.forEach((id, i) => trade(id, 1 + i * 0.01, 100)); o.ligCycle(box.now);
  box.now += 3600e3; for (const id of V) trade(id, 1, 25); trade(V[0], -1, 30);   // V0 koltuktaki son 30 = -30
  trade(C[0], 0.5, 60); o.ligCycle(box.now); assert.ok(!seatIds(T).includes(V[0]) && seatIds(T).includes(C[0]));
  box.now += 3600e3;
  trade(V[1], -2, 30); trade(V[3], -1, 30); trade(V[2], -1, 25);              // üç koltuk sahibi ekside: -60, -30, -25 (son 30)
  T.st.get(V[0]).phase = 'DUSTU'; trade(V[0], 2, 30);                          // düşen V0 toparlandı: son 30 = +60
  trade(C[4], 1, 60);                                                          // yeni aday +30
  trade(C[1], 0.3, 60);                                                        // aday +9
  const r = o.ligCycle(box.now); assert.equal(r.degisim, 2, 'saatte en çok 2');
  assert.ok(seatIds(T).includes(V[0]), 'düşen geri döndü'); assert.ok(seatIds(T).includes(C[4]));
  assert.ok(!seatIds(T).includes(V[1]) && !seatIds(T).includes(V[3])); assert.ok(seatIds(T).includes(V[2]), 'üçüncü kötü bu tur kalır');
  assert.equal(T.ligLog.filter(e => e.type === 'GIRDI' && e.id === V[0]).length, 1);
});

test('R2544.213 aile sınırı: aynı yöntem-yönden en çok 2 koltuk; ailenin bir üyesi düşerse aynı aileden aday girebilir', () => {
  const { o, T, box, trade } = ofis();
  const F = O.KURGU.filter(k => /^DONUS_L\|ASIL\|(SABIT|OYN1|OYN2)\|H1\|60s\|HEMEN$/.test(k.id)).map(k => k.id); assert.equal(F.length, 3);
  o.ligCycle(box.now); assert.equal(T.seats.length, 0, 'veri yokken koltuk boş kalır (aday yok)');
  const X = ASIL[5], others = ASIL.slice(6, 11), Y = ASIL[12];
  for (const id of [F[0], F[1], X, ...others]) T.seats.push({ id, at: box.now, n: 0, win: 0, net: 0, son: [] });
  trade(X, -1, 25); trade(F[0], 0.2, 25); trade(F[1], 1, 25); for (const id of others) trade(id, 1, 25);
  trade(F[2], 50 / 30, 60); trade(Y, 1 / 3, 60);                              // aynı aileden +50, başka aileden +10
  box.now += 3600e3; const r = o.ligCycle(box.now); assert.equal(r.degisim, 2);
  assert.ok(seatIds(T).includes(Y) && !seatIds(T).includes(X), 'X\'in yerine başka aileden Y (aynı aileden 3. koltuk yok)');
  assert.ok(seatIds(T).includes(F[2]) && !seatIds(T).includes(F[0]), 'F0 düşünce aynı aileden F2 girdi');
  const fam = {}; for (const id of seatIds(T)) { const k = T.KB[id]; fam[k.sig + k.side] = (fam[k.sig + k.side] || 0) + 1; } assert.ok(Object.values(fam).every(n => n <= 2));
  assert.equal(T.ligLog.find(e => e.type === 'DUSTU' && e.id === X).yerine, Y, 'en iyi aday (+50) aynı aileden olduğu için X\'in yerine geçemedi');
  assert.equal(T.ligLog.find(e => e.type === 'DUSTU' && e.id === F[0]).yerine, F[2]);
});

test('R2544.213 boş koltuk da aile sınırına uyar: ailesinden 2 koltuk doluysa sıradaki adaya geçer', () => {
  const { o, T, box, trade } = ofis();
  const F = O.KURGU.filter(k => /^DONUS_L\|ASIL\|(SABIT|OYN1|OYN2)\|H1\|60s\|HEMEN$/.test(k.id)).map(k => k.id);
  o.ligCycle(box.now); for (const id of [F[0], F[1], ...ASIL.slice(5, 10)]) T.seats.push({ id, at: box.now, n: 0, win: 0, net: 0, son: [] });
  trade(F[2], 50 / 30, 60); trade(ASIL[12], 1 / 3, 60);
  o.ligCycle(box.now + 3600e3); assert.equal(T.seats.length, 8); assert.ok(seatIds(T).includes(ASIL[12]) && !seatIds(T).includes(F[2]));
});

test('R2544.213 ekside aday koltuk kapamaz: koltuk sahibi daha kötü olsa da; boş koltuk da ekside adayla dolmaz', () => {
  const { o, T, box, trade } = ofis();
  V.forEach((id, i) => trade(id, 1 + i * 0.01, 100)); o.ligCycle(box.now);
  box.now += 3600e3; for (const id of V) trade(id, 1, 25); trade(V[0], -2, 30);   // V0 koltuktaki son 30 = -60
  trade(C[0], -0.1, 60); trade(C[1], -0.5, 60);                                 // adaylar: -3 ve -15 (V0'dan iyi ama ekside)
  assert.equal(o.ligCycle(box.now).degisim, 0); assert.ok(seatIds(T).includes(V[0]));
  T.retire(V[1]); assert.equal(o.ligCycle(box.now + 3600e3).koltuk, 7, 'boş koltuk ekside adayla dolmaz');
  assert.ok(!seatIds(T).includes(C[0]) && !seatIds(T).includes(C[1]));
});

test('R2544.213 koltuktaki çalışan emekli edilmez; emekli olan koltuktan iner, boş koltuk artıdaki en iyi adayla dolar', () => {
  const { o, T, box, trade } = ofis();
  V.forEach((id, i) => trade(id, 1 + i * 0.01, 100)); o.ligCycle(box.now);
  const B = ASIL[10], U = ASIL[11]; T.seats[7] = { id: B, at: box.now, n: 0, win: 0, net: 0, son: [] };
  trade(B, -1, 200); trade(U, -1.5, 200);
  o.hrCycle(box.now); assert.ok(T.retired.has(U), 'koltukta olmayan kötü emekli'); assert.ok(!T.retired.has(B), 'koltuktaki emekli edilmez');
  T.retire(B); trade(C[4], 2, 60);                                             // +60: koltuk dışında kalan V7'nin son 30'undan (+32) iyi
  o.ligCycle(box.now + 3600e3);
  assert.ok(T.ligLog.some(e => e.type === 'BOSALDI' && e.id === B)); assert.ok(seatIds(T).includes(C[4])); assert.equal(T.seats.length, 8);
  assert.equal(T.ligLog.find(e => e.type === 'GIRDI' && e.id === C[4]).neden, 'BOS_KOLTUK');
});

test('R2544.213 diske yazılır; yeniden açılışta koltuklar, koltuk sonuçları, olaylar ve son 30\'lar korunur; eski dosyada son 30 seçilenlerin oos.last\'ından gelir', () => {
  const a = ofis(); V.forEach((id, i) => a.trade(id, 1 + i * 0.01, 100)); a.o.ligCycle(a.box.now); a.trade(V[1], 0.5, 7); a.o.save(a.box.now);
  const b = ofis(a.dir);
  assert.deepEqual(seatIds(b.T), seatIds(a.T)); assert.equal(b.T.seats.find(x => x.id === V[1]).n, 7); assert.equal(b.T.seats.find(x => x.id === V[1]).net, 3.5);
  assert.equal(b.T.ligLog.length, a.T.ligLog.length); assert.equal(b.o.ligStatus().baslangic, a.o.ligStatus().baslangic);
  assert.deepEqual(b.T.st.get(V[1]).son, a.T.st.get(V[1]).son); assert.equal(b.T.st.get(V[1]).lastAt, a.box.now);
  assert.equal(b.o.ligCycle(b.box.now + 1).olay, 0, 'yeniden oturtmaz');
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'anlik'));
  fs.writeFileSync(path.join(dir, 'anlik', 'ordu-karne.json'), JSON.stringify({ v: { [V[0]]: { n: 40, net: 5, phase: 'TERFI', promotedAt: 1, oos: { n: 3, net: 0.6, best: 0.3, last: [0.1, 0.2, 0.3] } } } }));
  const c = ofis(dir); assert.deepEqual(c.T.st.get(V[0]).son, [0.1, 0.2, 0.3]); assert.deepEqual(c.T.st.get(V[1]).son, []);
});

test('R2544.213 hat: koltuktaki çalışanın işlemi LIG, eski listedekinin LISTE politikasına; LIG sanal cüzdanı 150 $; LIG kapısı seçilince yürütücüye gider; durum Office\'e', () => {
  const root = tmp(); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, exec: { gate: 'LIG', test: true } }));
  assert.equal(A.readConfig(root).exec.gate, 'LIG', 'LIG geçerli yürütücü kapısı');
  const box = { now: Date.UTC(2026, 11, 1, 15) }, calls = [];
  const executor = { open: async o => { calls.push(o); return { ok: true }; }, warm: async () => {}, hasOpen: () => false, status: () => ({ enabled: {}, open: [], stats: {}, skips: {}, recent: [] }) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root, executor }), t = l._test, OT = t.ordu._test;
  const bid = 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN'; for (let i = 0; i < 60; i++) OT.record(OT.KB[bid], 1, 1, 0, box.now);
  t.ordu.ligCycle(box.now); assert.deepEqual(seatIds(OT), [bid], 'eski listenin tek kanıtlı çalışanı oturdu');
  assert.deepEqual(l.status().sanal.cuzdanlar.map(c => [c.id, c.bakiyeUsd]), [['DUAYEN', 150], ['BULGU', 150], ['LIG', 150]]);
  t.setTop(['XUSDT']); for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); } box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  assert.equal(calls.length, 1, 'yalnız koltuktaki çalışan yürütücüye'); assert.equal(calls[0].gate, 'LIG'); assert.equal(calls[0].variant, bid);
  assert.equal(Object.keys(t.wallets.LIG.open).length, 1, 'lig cüzdanı girdi');
  box.now += 61000; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  assert.equal(t.policy.LIG.length, 1); assert.equal(t.policy.LISTE.length, 1); assert.equal(t.wallets.LIG.n, 1);
  const s = l.status().lig; assert.equal(s.koltuklar[0].koltuktaN, 1, 'koltuk sonucu işlemle güncellendi'); assert.equal(s.karsilastirma.LIG.n, 1); assert.equal(s.karsilastirma.LISTE.n, 1);
  assert.equal(s.koltuklar[0].eskiListede, true); assert.match(s.not, /JEV'in listesi değişmez/); assert.equal(s.kurallar.seats, 8);
});

test('R2544.213 çekirdek kapı doğrulaması yürütücü kapılarıyla aynı (Office\'ten LIG seçilince reddedilmez)', () => {
  const m = read('server.js').match(/\[('JEV_DUAYEN'[^\]]*)\]\.includes\(ex\.gate\)/); assert.ok(m);
  assert.deepEqual(m[1].split(',').map(x => x.replace(/'/g, '').trim()).sort(), [...A.EXEC_GATES].sort()); assert.ok(A.EXEC_GATES.includes('LIG'));
});

test('R2544.213 Office: lig kutusu cüzdanların hemen altında; sağdaki iki cüzdan yerinde; ligin cüzdanı, karşılaştırma, koltuklar, adaylar, olaylar çizilir', () => {
  const html = read('office-dashboard/public/office.html');
  assert.match(html, /`<div class="an-grid">`\+gerBox\+svBox\+ligBox\+duBox\+/); assert.match(html, /\(sv\.cuzdanlar\|\|\[\]\)\.filter\(c=>c\.id!=='LIG'\)\.map\(walCard\)/);
  assert.ok(html.includes("['LIG','Koltuk Ligi: 8 koltuk, koltuk sonrası sonuçla yer değişir']")); assert.ok(html.includes("LIG:'Koltuk Ligi sanal cüzdanının aynısını yapar'"));
  assert.ok(html.includes("{ok:['JEV_DUAYEN','BULGU','LIG'].includes(ex.gate),")); assert.ok(html.includes("ORDU_LIG:['s','KOLTUK LİGİ: koltuk değişimi']"));
  const src = html.slice(html.indexOf('  const sv=a.sanal,svLine='), html.indexOf('  const du=a.duayen,PLN='));
  const run = new Function('a', 'esc', 'anUsd', 'ofName', 'fmtTime', src + '; return { svBox, ligBox };');
  const w = (id, ad) => ({ id, ad, bakiyeUsd: 151.2, netUsd: 1.2, getiriPct: 0.8, islem: 3, kazananPct: 67, enBuyukDususUsd: 0.4, kullanilanMarjUsd: 15, acik: [], atlanan: {}, son: [], seri: [], baslangicAt: '2026-12-01T12:00:00Z' });
  const k = { n: 12, netUsd: 3.4, enIyiHaricUsd: 1.1, ilkYariUsd: 1, ikinciYariUsd: 2.4, son60Usd: 3.4, gecti: false };
  const a = { sanal: { baslangicUsd: 150, not: 'n', bulguNot: 'b', cuzdanlar: [w('DUAYEN', 'Sol'), w('BULGU', 'Sağ'), w('LIG', 'Koltuk Ligi cüzdanı')] },
    lig: { kurallar: O.LIG, baslangic: '2026-12-01T12:00:00Z', degisim: 3, not: 'gölge', karsilastirma: { LIG: k, LISTE: { ...k, netUsd: -2 } },
      koltuklar: [{ koltuk: 1, id: V[0], oturdu: '2026-12-01T12:00:00Z', koltuktaN: 25, koltuktaNetUsd: 4, koltuktaSon30Usd: 4, eskiListede: false }],
      adaylar: [{ id: C[0], son30Usd: 15, n: 60 }], sonOlaylar: [{ t: 1, type: 'DUSTU', id: V[1], son30Usd: -25 }, { t: 1, type: 'BASLADI', ids: V }] } };
  const r = run(a, String, v => '$' + v, id => 'ad:' + id, () => '12:00');
  assert.ok(r.svBox.includes('Sol') && r.svBox.includes('Sağ') && !r.svBox.includes('Koltuk Ligi cüzdanı'), 'sanal cüzdan kutusunda yalnız sol ve sağ');
  for (const x of ['id="anLig"', '🏆 KOLTUK LİGİ — 1 koltuk', 'Koltuk Ligi cüzdanı', 'Eski liste (JEV listesindeki kanıtlanmış 8', '$-2', 'ad:' + V[0], 'hayır', 'ad:' + C[0], 'koltuğunu kaybetti', 'lig başladı', '8 çalışan', 'koltukta en az 20 işlem', 'Toplam 3 koltuk değişimi'])
    assert.ok(r.ligBox.includes(x), x);
  assert.equal(run({ sanal: null, lig: null }, String, String, String, String).ligBox, '', 'eski çekirdekte kutu çizilmez');
  const ed = require('../office-dashboard/office-server.js').eventDetail;
  assert.match(ed('ORDU_LIG', { olaylar: [{ type: 'DUSTU', id: 'A' }, { type: 'GIRDI', id: 'B' }], koltuklar: [] }), /1 koltuğunu kaybetti • 1 koltuğa oturdu • örn\. B/);
  assert.match(ed('ORDU_LIG', { olaylar: [{ type: 'BASLADI', ids: [] }], koltuklar: V }), /koltuk ligi başladı • 8 koltuk/);
});
