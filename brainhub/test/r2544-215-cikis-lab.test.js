'use strict';
// R2544.215 ÇIKIŞ LAB (kullanıcı 01.12: "bu duruma bir algoritma ekle; zamanlama kâr odaklı; çıkış, kâr takibi"): Bulgu'nun her sinyali 7 çıkış kuralıyla
// GERÇEKÇİ yürütülür (gecikme, işaret fiyatıyla tetik, karşı fiyattan dolum, ücret) ve aynı işlemler üzerinde karşılaştırılır.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const L = require('../anlik-cikis-lab'), A = require('../anlik-hat');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
function mk(dataDir = null) { const box = { now: 1e12 }, book = { XUSDT: { bid: 100, ask: 100.01 } };
  const o = L.createCikisLab({ market: { get: s => book[s] }, clock: () => box.now, dataDir });
  const at = ms => { box.now += ms; o.tick(box.now); }, set = (bid, ask) => { book.XUSDT = { bid, ask }; };
  return { o, box, book, T: o._test, at, set }; }
const res = (T, id, k) => (T.sigs.has(id) ? T.sigs.get(id).res[k] : T.done()[id - 1]?.r[k]);

test('R2544.215 sabitler baştan belli: gerçekçi yürütme, 7 kural, kanıt eşiği', () => {
  assert.deepEqual(L.EXEC, { inMs: 400, exMs: 150, moveMs: 700, localMs: 1000, fee: 0.0005, notional: 400 });
  assert.deepEqual(L.ORDER, ['SABIT', 'SABIT_SON', 'BASABAS', 'HIZLI_KAR', 'ERKEN_KES', 'IZ_SURE', 'KAR_ZAMAN']); assert.deepEqual(L.KANIT, { minN: 200, minT: 2, keep: 5000 });
  assert.equal(L.RULES.SABIT_SON.trig, 'LAST'); assert.ok(L.ORDER.filter(k => k !== 'SABIT_SON').every(k => L.RULES[k].trig === 'MARK'), 'Binance gibi işaret fiyatı');
});

test('R2544.215 giriş sinyalden 400 ms sonra, o anki karşı fiyattan (SAT = alış fiyatı)', () => {
  const { o, box, T, at, set } = mk(); o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now });
  at(300); assert.equal(T.open.length, 0, 'henüz girmedi'); set(99.9, 99.91); at(100);
  assert.equal(T.open.length, 7); assert.ok(T.open.every(p => p.entry === 99.9));
});

test('R2544.215 hedef: SABIT işaret fiyatı hedefe gelince, SABIT_SON son işlem gelince tetiklenir; ikisi de 150 ms sonra karşı fiyattan dolar (hedef fiyatından değil)', () => {
  const { o, box, T, at, set } = mk(); const id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); // giriş 100
  o.onPrint('XUSDT', 99.19, box.now); set(99.25, 99.26); at(150);
  assert.equal(res(T, id, 'SABIT_SON'), 2.56, 'kâr %0,74 × 400 − 0,4 ücret'); assert.equal(res(T, id, 'SABIT'), undefined, 'son işlem hedefe değdi ama işaret fiyatı değmedi');
  o.onMark('XUSDT', 99.19, box.now); set(99.29, 99.3); at(150); assert.equal(res(T, id, 'SABIT'), 2.4);
  assert.equal(T.agg.SABIT.why.HEDEF, 1);
});

test('R2544.215 stop: işaret fiyatıyla tetiklenir, kaymayla dolar; son işlemdeki iğne işaret fiyatına yansımadıysa SABIT stop olmaz', () => {
  const { o, box, T, at, set } = mk(); const id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400);
  o.onPrint('XUSDT', 100.6, box.now); o.onMark('XUSDT', 100.2, box.now); set(100.3, 100.31); at(150);
  assert.equal(res(T, id, 'SABIT_SON'), -1.64, 'son işlem stopu geçti: 100,31\'den kapandı'); assert.equal(res(T, id, 'SABIT'), undefined);
  o.onMark('XUSDT', 100.41, box.now); set(100.49, 100.5); at(150); assert.equal(res(T, id, 'SABIT'), -2.4, 'stop %0,4 ama dolum %0,5 kayma');
  assert.equal(T.agg.SABIT.why.STOP, 1);
});

test('R2544.215 süre: 60 sn dolunca 1 sn gecikmeyle çıkar; ERKEN_KES 15 sn\'de 0,25R kâr görmediyse çıkar, gördüyse kalır', () => {
  let { o, box, T, at, set } = mk(); let id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); const t0 = box.now;
  at(15e3); assert.ok(T.open.find(p => p.rule === 'ERKEN_KES').exitDue, 'kâr görmedi: çıkış planlandı'); at(1000); assert.equal(res(T, id, 'ERKEN_KES'), -0.44, 'giriş 100, çıkış 100,01');
  set(99.9, 99.91); while (box.now - t0 < 60e3) at(250); assert.equal(T.open.find(p => p.rule === 'SABIT').exitWhy, 'SURE'); at(1000); assert.equal(res(T, id, 'SABIT'), -0.04);
  ({ o, box, T, at } = mk()); id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); o.onPrint('XUSDT', 99.85, box.now); at(15e3);
  assert.equal(T.open.find(p => p.rule === 'ERKEN_KES').exitDue, null, '0,25R kâr gördü: kalır');
});

test('R2544.215 başa baş: 1R kârda stop girişin %0,1 üstüne taşınır, 700 ms sonra etkin olur; geri dönüşte kârla çıkar (SABIT açık kalır)', () => {
  const { o, box, T, at, set } = mk(); const id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400);
  o.onPrint('XUSDT', 99.6, box.now); const b = T.open.find(p => p.rule === 'BASABAS'); assert.equal(b.nextStop.lvl, 0.001);
  at(300); o.onMark('XUSDT', 99.95, box.now); assert.equal(b.exitDue, null, 'taşıma henüz etkin değil'); at(400); o.onMark('XUSDT', 99.95, box.now);
  assert.equal(b.exitWhy, 'KAR_STOPU'); set(99.95, 99.96); at(150); assert.equal(res(T, id, 'BASABAS'), -0.24, '%0,04 kâr − 0,4 ücret'); assert.equal(res(T, id, 'SABIT'), undefined);
});

test('R2544.215 iz süren (IZ_SURE): en iyi fiyatın 0,5R gerisinden izler; 60 sn\'de kârda değilse çıkar, kârdaysa en çok 5 dk tutar', () => {
  let { o, box, T, at, set } = mk(); let id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400);
  o.onPrint('XUSDT', 99.2, box.now); const z = T.open.find(p => p.rule === 'IZ_SURE'); assert.ok(Math.abs(z.nextStop.lvl - 0.006) < 1e-12);
  at(800); o.onMark('XUSDT', 99.45, box.now); assert.equal(z.exitWhy, 'KAR_STOPU'); set(99.45, 99.46); at(150); assert.equal(res(T, id, 'IZ_SURE'), 1.76);
  ({ o, box, T, at, set } = mk()); id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); const t0 = box.now;
  while (box.now - t0 < 60e3) at(250); assert.equal(T.open.find(p => p.rule === 'IZ_SURE').exitWhy, 'SURE', '60 sn\'de kârda değil');
  ({ o, box, T, at, set } = mk()); id = o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); const t1 = box.now; set(99.9, 99.92);
  while (box.now - t1 < 61e3) at(250); assert.equal(T.open.find(p => p.rule === 'IZ_SURE').exitDue, null, 'kârda: tutar');
  while (box.now - t1 < 300e3) at(1000); assert.equal(T.open.find(p => p.rule === 'IZ_SURE').exitWhy, 'SURE', 'en çok 5 dk');
});

test('R2544.215 kâr-zaman (KAR_ZAMAN): 60 sn\'de 0,3R+ kârdaysa hedef kalkar, iz süren stopla tutar; değilse 60 sn\'de çıkar', () => {
  let { o, box, T, at, set } = mk(); o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); const t0 = box.now; set(99.85, 99.86);
  o.onPrint('XUSDT', 99.85, box.now); while (box.now - t0 < 60e3) at(250); const k = T.open.find(p => p.rule === 'KAR_ZAMAN');
  assert.equal(k.extended, true); assert.equal(k.target, null); assert.equal(k.exitDue, null);
  ({ o, box, T, at, set } = mk()); o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400); const t1 = box.now; set(99.95, 99.96);
  while (box.now - t1 < 60e3) at(250); assert.equal(T.open.find(p => p.rule === 'KAR_ZAMAN').exitWhy, 'SURE', '%0,04 kâr < 0,3R');
});

test('R2544.215 eşli karşılaştırma: aynı sinyallerde kural − bugünkü kural; kanıt en az 200 işlem, t ≥ 2, iki yarı ve en iyi hariç artı', () => {
  const { o, T } = mk(); const D = T.done();
  for (let i = 0; i < 240; i++) { const s = i % 2 ? 1 : -1.2; D.push({ at: i, r: { SABIT: s, SABIT_SON: null, BASABAS: s + 0.2 + (i % 3) * 0.01, HIZLI_KAR: i < 150 ? s + 0.5 : null, ERKEN_KES: s, IZ_SURE: s + (i < 120 ? 1 : -0.1), KAR_ZAMAN: s + (i === 0 ? 100 : -0.1) } }); }
  const k = Object.fromEntries(o.karne(400).map(r => [r.kural, r]));
  assert.equal(k.BASABAS.fark.n, 240); assert.equal(k.BASABAS.fark.islemBasiUsd, 0.21); assert.ok(k.BASABAS.fark.t > 2); assert.equal(k.BASABAS.fark.gecti, true); assert.equal(k.BASABAS.kendi.artida, true);
  assert.equal(k.SABIT.kendi.artida, false); assert.equal(k.SABIT.fark, null); assert.equal(k.HIZLI_KAR.fark.n, 150); assert.equal(k.HIZLI_KAR.fark.gecti, false, '200 işlemden az');
  assert.equal(k.ERKEN_KES.fark.t, null, 'fark hep 0'); assert.equal(k.ERKEN_KES.fark.gecti, false);
  assert.ok(k.IZ_SURE.fark.t > 2 && k.IZ_SURE.fark.enIyiHaricUsd > 0 && k.IZ_SURE.fark.ikinciYariUsd < 0); assert.equal(k.IZ_SURE.fark.gecti, false, 'ikinci yarı eksi');
  assert.ok(k.KAR_ZAMAN.fark.enIyiHaricUsd < 0); assert.equal(k.KAR_ZAMAN.fark.gecti, false, 'en iyi işlem hariç eksi');
  assert.equal(o.karne(150).find(r => r.kural === 'BASABAS').fark.islemBasiUsd, 0.0788, 'yürütücünün lot büyüklüğüne ölçeklenir');
});

test('R2544.215 işaret fiyatı akışı gelmezse saniyede bir orta fiyat yaklaşık işaret sayılır (sayısı durumda); diske yazılır ve yeniden açılışta korunur', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab215-')); const { o, box, T, at, set } = mk(dir); o.onSignal({ sym: 'XUSDT', side: 'SHORT', d: 0.004, at: box.now }); at(400);
  set(100.45, 100.46); at(3500); assert.ok(o.status().isaret.yaklasik > 0); assert.ok(T.open.find(p => p.rule === 'SABIT').exitWhy === 'STOP' || T.open.every(p => p.rule !== 'SABIT'));
  for (let i = 0; i < 400; i++) at(1000); assert.equal(T.done().length, 1, 'yedi kural da bitti'); o.save(box.now);
  const b = mk(dir); assert.equal(b.T.done().length, 1); assert.equal(b.o.status().tamamlanan, 1); assert.equal(b.T.agg.SABIT.n, 1);
});

test('R2544.215 hat: Bulgu sinyali laboratuvara gider (diğer çalışanlar değil); işaret fiyatı ayrı abonelikle gelir; durumda ayar karşılaştırması', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lab215h-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 11, 1, 15) }; const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root }), t = l._test; t.setTop(['XUSDT']);
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); } box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); t.tick(box.now);
  let s = l.status().cikisLab; assert.equal(s.sinyal, 1, 'yalnız Bulgu çalışanının sinyali (diğer EMILIM çalışanları değil)'); assert.equal(s.bekleyen, 7);
  t.onMark({ e: 'markPriceUpdate', s: 'XUSDT', p: '100.002' }, box.now); assert.equal(l.status().streams.marks, 1); assert.equal(l.status().cikisLab.isaret.akis, 1);
  box.now += 500; t.tick(box.now); s = l.status().cikisLab; assert.equal(s.acik, 7); assert.equal(s.kalibrasyon.lotUsd, 150); assert.match(s.kalibrasyon.not, /gerçek CANLI/);
  const src = read('anlik-hat.js'); assert.match(src, /params: symbols\.map\(s => s\.toLowerCase\(\) \+ '@markPrice@1s'\), id: 2/); assert.doesNotMatch(src.match(/'@aggTrade'\)[^\n]*id: 1/)[0], /markPrice/, 'işlem aboneliği ayrı kalır');
});

test('R2544.215 kurulum listeleri: yeni dosya hem manage.ps1 hem JEV-DEPLOY.ps1\'de (yoksa kurulumdan sonra çekirdek açılmaz)', () => {
  for (const f of ['manage.ps1', path.join('jev-brain', 'JEV-DEPLOY.ps1')]) assert.ok(read(f).includes("'anlik-yurutucu.js','anlik-cikis-lab.js'"), f);
});

test('R2544.215 Office: ÇIKIŞ LAB kutusu (ayar karşılaştırması, kural tablosu, kanıt) JEV duayen kutusunun altında', () => {
  const html = read('office-dashboard/public/office.html'); assert.match(html, /\+svBox\+ligBox\+duBox\+labBox\+/);
  const src = html.slice(html.indexOf('  const sv=a.sanal,svLine='), html.indexOf('  const du=a.duayen,PLN='));
  const run = new Function('a', 'esc', 'anUsd', 'ofName', 'fmtTime', src + '; return labBox;');
  const kural = (k, extra = {}) => ({ kural: k, ad: L.RULES[k].ad, n: 250, islemBasiUsd: -0.2, kazananPct: 40, ortSureSn: 61.2, kendi: { artida: false }, fark: k === 'SABIT' ? null : { n: 250, islemBasiUsd: 0.05, t: 2.4, ilkYariUsd: 3, ikinciYariUsd: 4, enIyiHaricUsd: 5, gecti: true }, ...extra });
  const lb = { yurutme: L.EXEC, kanit: L.KANIT, isaret: { akis: 120, yaklasik: 3 }, kurallar: L.ORDER.map(k => kural(k)), kalibrasyon: { lotUsd: 150, idealSanal: { n: 784, islemBasiUsd: 0.11 }, gercekciSabit: { n: 250, islemBasiUsd: -0.2 }, gercekCanli: { n: 51, islemBasiUsd: -0.22 } } };
  const h = run({ cikisLab: lb }, String, v => '$' + v, String, String);
  for (const x of ['id="anLab"', '🧪 ÇIKIŞ LAB', '7 çıkış kuralıyla', 'ideal sanal $0.11 (784)', 'gerçekçi model $-0.2 (250)', 'gerçek CANLI $-0.22 (51)', 'karşılaştırma tabanı', 'KAR_ZAMAN', '<b>GEÇTİ</b>', 'işaret fiyatıyla tetiklenir', 'en az 200 eşli işlem', 'akış 120, yaklaşık 3'])
    assert.ok(h.includes(x), x);
  assert.equal(run({ cikisLab: null }, String, String, String, String), '');
});
