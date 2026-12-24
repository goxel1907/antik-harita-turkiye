'use strict';
// R2544.379 FİBO + HACİM BEYNİ: öğrenme, ders sınavı, yeniden açılış, karne, kart.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const BY = require('../fibo-beyin'), K = { BOLGE: [0.5, 0.618, 0.65], HEDEF: [0.236, 0, -0.236, -0.5, -1], DUR: 0.786 }, N = BY.AD.length;
const src = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8'), klasor = () => fs.mkdtempSync(path.join(os.tmpdir(), 'beyin379-'));
let r0 = 7; const rnd = () => (r0 = (r0 * 16807) % 2147483647) / 2147483647, gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(6.283185 * rnd());
const ekran = () => Array.from({ length: N }, (_, j) => (j >= N - 2 ? (rnd() > 0.5 ? 1 : 0) : gauss()));
const F = { y: -1, bir: 100, sifir: 88, boy: 12, t1: 1, t0: 2, anahtar: '-1|1|2', hacim: { bacakKat: 2, cekKat: 0.4 } };

test('başlangıç hafızası: 400 sinyal okunur, 24 Aralık gerçek işlemleri en sonda, beyin 1 saniyeden kısa sürede açılır', () => {
  const T = require('../fibo-beyin-tohum'); assert.ok(T.length >= 400); for (const x of T) { assert.ok(Number.isFinite(x[0])); assert.equal(x[1].length, N); } assert.ok(T.filter(x => x[4] === 'G').length >= 8); assert.equal(T[T.length - 1][4], 'G');
  const t = Date.now(), b = BY.createFiboBeyin({ dir: klasor(), K }), d = b.durum(); assert.ok(Date.now() - t < 1000); assert.equal(d.hafiza.n, 400); assert.equal(d.karne.durum, 'CIRAK'); assert.equal(d.karne.n, 0); assert.ok(JSON.stringify(d).length < 20000); });

test('hep aynı cevabı vermez: hafızadaki sinyallere birden çok farklı karar verir', () => { const b = BY.createFiboBeyin({ dir: klasor(), K }), C = {}; for (const r of b._test.bellek()) { const k = b.tahmin(r.o).karar; C[k] = (C[k] || 0) + 1; } assert.ok(Object.keys(C).length >= 2, JSON.stringify(C)); assert.ok(Math.max(...Object.values(C)) < 380, JSON.stringify(C)); });

test('söz hakkı: tutan yöntem söz alır, rastgele ve ters yöntemin sözü sıfıra yakındır', () => {
  const C = Array.from({ length: 400 }, () => { const a = gauss(), y = a + gauss(); return { d: [a, gauss(), -a, 0], y }; }), w = BY.sozHakki(C); assert.ok(w[0] > 0.6, w.join()); assert.ok(w[1] < 0.15, w.join()); assert.ok(w[2] < 0.05, w.join()); assert.equal(w[3], 0); assert.deepEqual(BY.sozHakki(C.slice(0, 20)), [0, 0, 0, 0]); });

test('gerçek bir ilişki varsa öğrenir: iyi ekrana GİR, kötü ekrana GİRME der', () => {
  const tohum = Array.from({ length: 400 }, () => { const o = ekran(); return [3 * o[3] + gauss(), o]; }), b = BY.createFiboBeyin({ dir: klasor(), K, tohum }); for (let i = 0; i < 120; i++) { const o = ekran(), p = b.tahmin(o), y = 3 * o[3] + gauss(); b._test.ogren({ at: 1e15 + i, o, y, e: p.e, m: p.m }); }
  const iyi = Array(N).fill(0), kotu = Array(N).fill(0); iyi[3] = 1.5; kotu[3] = -1.5; assert.equal(b.tahmin(iyi).karar, 'GIR'); assert.equal(b.tahmin(kotu).karar, 'GIRME'); });

test('ders: yalnız yazıldıktan SONRA gelen 60 sinyalle karara bağlanır; tutan doğrulanır, tutmayan silinir', () => {
  const dene = etki => { let now = 1e12; const tohum = Array.from({ length: 400 }, () => { const o = ekran(); return [2 * Math.sign(o[2]) + gauss(), o]; }), b = BY.createFiboBeyin({ dir: klasor(), K, tohum, clock: () => now }), D = () => b._test.D().dersler.find(x => x.ad === 'cvd240'); assert.equal(D().durum, 'SINAMADA'); assert.equal(D().ust.n + D().alt.n, 0);
    const o0 = ekran(); b._test.ogren({ at: now - 5, o: o0, y: 1, e: {}, m: 0 }); assert.equal(D().ust.n + D().alt.n, 0, 'dersten önceki sinyal sayılmaz'); for (let i = 0; i < 59; i++) { now += 1000; const o = ekran(); b._test.ogren({ at: now, o, y: etki * Math.sign(o[2]) + gauss(), e: {}, m: 0 }); assert.equal(D().durum, 'SINAMADA'); } now += 1000; b._test.ogren({ at: now, o: ekran(), y: 0, e: {}, m: 0 }); return D().durum; };
  assert.equal(dene(2), 'DOGRULANDI'); assert.equal(dene(0), 'CURUDU'); assert.equal(dene(-2), 'CURUDU'); });

test('giriş ekranı: yetersiz mumda boş kalır, oluşan mum yalnız akış ölçüsüne girer', () => {
  const m = n => Array.from({ length: n }, (_, i) => [i * 3e5, 10, 11, 9, 10 + Math.sin(i / 5), 100, 70]), o = BY.ozellik({ b5: m(2), b15: [], dk: 5, tur: 'BOLGE', f: F }); assert.equal(o.cvd15, null); assert.equal(o.rsiTf, null); assert.equal(o.hac15, null); const p = BY.ozellik({ b5: m(300), b15: [], olusan5: [300 * 3e5, 10, 10, 10, 10, 300, 0], dk: 5, tur: 'TEPKI', f: F }); assert.ok(Math.abs(p.cvd15 - (3 * 40 - 300) / 600) < 1e-9); assert.equal(p.hac15, 1); assert.equal(p.tepki, 1); assert.ok(p.rsiTf > 0 && p.rsiTf < 100); });

test('yeniden açılış: açık izleme kaybolmaz, kapalı kalınan dakikalar borsadan okunur, çift kayıt olmaz', async () => {
  const dir = klasor(); let now = 1.8e12; const mk = sorgu => BY.createFiboBeyin({ dir, K, clock: () => now, sorgu, boyut: () => 500 }), bekle = () => new Promise(r => setTimeout(r, 20)), a = mk(null); a.sinyal({ s: 'AUSDT', dk: 5, f: F, parca: [0, 1, 2], tur: 'TEPKI', uc: 95, sinir: 0.07 }); await bekle(); a.fiyat('AUSDT', 94, 94, now += 1000); a.kaydet();
  now += 10 * 6e4; const cag = [], sorgu = async () => ({}); sorgu.mum1 = async (s, t) => { cag.push(t); return [[t, 94, 95, 90.5, 91, 1, 1], [t + 6e4, 91, 101, 91, 100, 1, 1]]; }; const b = mk(sorgu); assert.equal(b.izleniyorMu('AUSDT'), true); assert.equal(b.sinyal({ s: 'AUSDT', dk: 5, f: F, parca: [0], tur: 'TEPKI', uc: 95, sinir: 0.07 }), null); b.fiyat('AUSDT', 91, 91, now); await bekle(); assert.equal(cag.length, 1); const s = b.durum().son[0]; assert.equal(s.hedef, 1); assert.equal(s.cikis, 'STOP'); assert.equal(b.izleniyorMu('AUSDT'), false); const c = mk(null); assert.equal(c.durum().hafiza.canli, 1); assert.equal(c.durum().acik.length, 0); assert.equal(c.durum().karne.n, 1); });

test('çırak → akıl hocası: 100 canlı sinyal dolmadan ve GİRME dedikleri gerçekten zarar çıkmadan yetki almaz; bozulursa kaybeder', () => {
  const kos = (n, f) => { const b = BY.createFiboBeyin({ dir: klasor(), K }), B = b._test.biten, gec = []; for (let i = 0; i < n; i++) { const [karar, y] = f(i); B.push({ karar, y, usd: y * 5, dogru: true, e: {} }); b._test.yetkiBak(); gec.push(b.hocaMi()); } return gec; }, iyi = i => (i % 3 ? ['GIR', 1.5 + gauss()] : ['GIRME', -1.5 + gauss()]), sans = i => (i % 3 ? ['GIR', 0.3 + 2 * gauss()] : ['GIRME', 0.3 + 2 * gauss()]);
  const g = kos(150, iyi); assert.equal(g[98], false, '99 sinyalde yetki yok'); assert.equal(g[99], true); assert.equal(g[149], true); assert.equal(kos(200, sans).some(Boolean), false); assert.equal(kos(200, i => ['GIR', 2 + gauss()]).some(Boolean), false, 'hep GİR diyen denetleyici olamaz'); assert.equal(kos(120, i => (i % 12 ? ['GIR', 1] : ['GIRME', -3])).some(Boolean), false, '20 GİRME dolmadan olmaz');
  const h = kos(300, i => (i < 100 ? iyi(i) : i % 3 ? ['GIR', gauss()] : ['GIRME', 1.5 + gauss()])); assert.equal(h[99], true); assert.equal(h[299], false, 'üstünlük bozulunca yetki düşer'); });

test('yetki yeniden açılışta korunur ve karta yazılır', () => { const dir = klasor(), b = BY.createFiboBeyin({ dir, K }); b._test.D().yetki = { hoca: true, at: 5, n: 100, son: { girme: 30, t: 3 } }; b.kaydet(); const c = BY.createFiboBeyin({ dir, K }); assert.equal(c.hocaMi(), true); assert.equal(c.durum().karne.durum, 'HOCA'); });

test('karar anında internet beklenmez: açık pozisyon ve fonlama önceden okunur', async () => { let n = 0, now = 1.8e12; const b = BY.createFiboBeyin({ dir: klasor(), K, clock: () => now, sorgu: async () => { n++; return { oi1s: 0.01, oi4s: 0.02, fon: 0.0001 }; } }); assert.equal(await b.ekHazirla('AUSDT'), true); assert.equal(await b.ekHazirla('AUSDT'), false); assert.equal(n, 1); const r = b.sinyal({ s: 'AUSDT', dk: 5, f: F, parca: [0], tur: 'BOLGE', uc: 94, sinir: 0.07 }); assert.ok(r.karar, 'karar aynı anda hazır'); assert.equal(r.o[BY.AD.indexOf('oi1s')], 0.01); assert.equal(n, 1); now += 5 * 6e4; assert.equal(b.ekGerek('AUSDT'), true); });

test('kurulum: beyin dosyaları iki listede, kartta Beyin bölümü ve düğmesi var, beyin emir gönderemez', () => {
  for (const p of ['manage.ps1', 'jev-brain/JEV-DEPLOY.ps1']) for (const f of ['fibo-beyin.js', 'fibo-beyin-tohum.js']) assert.ok(src(p).includes(`'${f}'`), p + ' ' + f); const h = src('office-dashboard/public/office.html'); assert.ok(h.includes('id="fbBeyin"')); assert.ok(h.includes('fbBeyinYaz(p.beyin,c)') && h.includes('data-fb="hoca"')); const b = src('fibo-beyin.js'); assert.ok(!/fapi\/v1\/order|placeRunner|credentials|apiKey/.test(b)); });
