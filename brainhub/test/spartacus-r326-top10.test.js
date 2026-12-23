'use strict';
// R2544.326 ATEŞLEME → TOP 10 KARNESİ. Kullanıcı 17.12: "ateşlemeye yakalanan coinlerin kaçı top 10'a girmiş, buna göre istatistik tut,
// office panelinde göster". Top 10 = SPARTACUS'un kendi listesi (24 sa en çok yükselen, 24 sa hacim ≥ 15 M $; canlı Top 3 ile aynı kural).
// Her yakalanan coin ilk tespitten 24 sa izlenir (coin başına sayım); ters yön: Top 10'a yeni giren coinlerin kaçı önceden yakalandı.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../atesleme-ajanlari');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, createLiveTop3Feed } = require('../spartacus');
const root = path.join(__dirname, '..');
const T0 = Date.parse('2026-12-17T06:00:00Z');
const diger = n => Array.from({ length: n }, (_, i) => ({ sym: 'K' + String(i + 1).padStart(2, '0') + 'USDT', px: 1 }));

// Dedektörü gerçek tespit yoluyla (besle) ateşler: 10 dk düz, sonra her 10 sn %0,3 yükseliş + hacim → önce KIVILCIM, sonra ATEŞ
function atesle(d, sym, now, siraFn) {
  let px = 1, qv = 5e6;
  for (let i = 0; i <= 100; i++) {
    now += 10000; if (i > 60) { px *= 1.003; qv += 60000; }
    d.besle(sym, now, px, qv, 5);
    if (siraFn) d.siraIsle(now, siraFn(now, px));
  }
  return { now, px };
}

test('R2544.326 sürüm ve sabit tanım (Top 10 = 24 sa yükselen, hacim ≥ 15 M, 24 sa izleme)', () => {
  assert.match(SPARTACUS_VERSION, /^R2544\.365-SPARTACUS$/);
  assert.equal(A.ATESLEME.surum, 'R2544.326');
  assert.deepEqual(A.ATESLEME.top10, { n: 10, izleMs: 86400000, siraMs: 10000, keep: 400, girenKeep: 300 });
  const o = A.top10Karne([], [], T0);
  assert.match(o.tanim, /Top 10 = 24 sa en çok yükselen, 24 sa hacim ≥ 15 M \$/);
  assert.deepEqual(o.genel, { n: 0, zaten: 0, girdi: 0, girmedi: 0, izleniyor: 0, oranPct: null, girisDkOrtanca: null, girisFiyatOrtanca: null, top3: 0 });
});

test('R2544.326 dedektör: listede olmayan coin yakalanır → 30 dk sonra 5. sıra ile Top 10\'a girer; ters yönde "önceden yakalandı"', () => {
  const d = A.createAteslemeDedektoru({ clock: () => T0 });
  const liste = diger(12);
  assert.equal(d.siraIsle(T0, liste), true, 'temel sıralama');
  assert.equal(d.siraIsle(T0 + 5000, liste), false, '10 sn dolmadan yeniden sıralanmaz');
  const r = atesle(d, 'TSTUSDT', T0, () => liste);
  const k = d._t10.kayit.find(x => x.sym === 'TSTUSDT');
  assert.ok(k, 'kayıt açıldı');
  assert.equal(k.ilkAjan, 'KIVILCIM'); assert.deepEqual(Object.keys(k.ajan).sort(), ['ATES', 'KIVILCIM']);
  assert.equal(k.sira0, null); assert.equal(k.siraVar, true); assert.equal(k.zaten, false); assert.ok(k.tespitN >= 2, 'aynı coinin tekrar tespitleri aynı kayıtta');
  // 30 dk sonra TST 5. sırada
  const t = r.now + 30 * 60e3;
  const yeni = [...liste.slice(0, 4), { sym: 'TSTUSDT', px: r.px * 1.1 }, ...liste.slice(4)];
  assert.equal(d.siraIsle(t, yeni), true);
  assert.equal(k.girisSira, 5); assert.equal(k.enIyiSira, 5); assert.equal(k.girisAt, t);
  assert.ok(Math.abs(k.girisPx - r.px * 1.1) < 1e-9);
  assert.ok(k.ajan.ATES.girisAt === t && k.ajan.KIVILCIM.girisAt === t);
  const o = d.top10Ozet(t);
  assert.equal(o.genel.n, 1); assert.equal(o.genel.girdi, 1); assert.equal(o.genel.oranPct, 100); assert.equal(o.genel.zaten, 0);
  assert.ok(o.genel.girisDkOrtanca >= 30 && o.genel.girisDkOrtanca < 45, String(o.genel.girisDkOrtanca));
  assert.equal(o.byAjan.ATES.girdi, 1); assert.equal(o.byAjan.KIVILCIM.girdi, 1); assert.equal(o.byAjan.IKINCI_DALGA.n, 0);
  assert.equal(o.bySide.LONG.n, 1);
  // ters yön: TST yeni girdi ve önceden yakalanmıştı; K05 listeden 11.'ye düştü, temel listedekiler yeni giren sayılmaz
  assert.equal(o.kapsama.giren, 1); assert.equal(o.kapsama.yakalanan, 1); assert.equal(o.kapsama.oranPct, 100);
  assert.equal(o.sonGiren[0].sym, 'TSTUSDT'); assert.equal(o.sonGiren[0].yakalandi, true); assert.equal(o.sonGiren[0].ilkAjan, 'KIVILCIM');
  assert.equal(o.son[0].sym, 'TSTUSDT'); assert.equal(o.son[0].girisSira, 5); assert.ok(o.son[0].fiyatFark > 0.1);
  // durum() Office'e top10 taşır
  assert.equal(d.durum(t).top10.genel.girdi, 1);
});

test('R2544.326 zaten Top 10\'da yakalanan "erken" sayılmaz; 24 sa\'te girmeyen "girmedi"; yakalanmadan giren ters yönde ✖; aynı coin 24 sa\'te bir kez giren', () => {
  const d = A.createAteslemeDedektoru({ clock: () => T0 });
  const base = diger(12);
  d.siraIsle(T0, base);
  // ZZZ 3. sırada iken yakalanır
  const zl = [base[0], base[1], { sym: 'ZZZUSDT', px: 1 }, ...base.slice(2)];
  atesle(d, 'ZZZUSDT', T0, () => zl);
  // YYY 15. sırada yakalanır, hiç Top 10'a girmez
  const yl = [...base, { sym: 'AAAUSDT', px: 1 }, { sym: 'BBBUSDT', px: 1 }, { sym: 'YYYUSDT', px: 1 }];
  const r = atesle(d, 'YYYUSDT', T0 + 3600e3, () => yl);
  const z = d._t10.kayit.find(x => x.sym === 'ZZZUSDT'), y = d._t10.kayit.find(x => x.sym === 'YYYUSDT');
  assert.equal(z.zaten, true); assert.equal(z.sira0, 3); assert.equal(z.girisAt, null);
  assert.equal(y.zaten, false); assert.equal(y.sira0, 15); assert.equal(y.enIyiSira, 15);
  let o = d.top10Ozet(r.now);
  assert.equal(o.genel.zaten, 1); assert.equal(o.genel.izleniyor, 1); assert.equal(o.genel.oranPct, null, 'sonucu belli olmayan orana girmez');
  assert.equal(o.genel.top3, 1, 'ZZZ en iyi 3.');
  // QQQ yakalanmadan Top 10'a girer → ters yönde ✖; düşüp yeniden girmesi 24 sa içinde yeniden sayılmaz
  const ql = [{ sym: 'QQQUSDT', px: 1 }, ...yl];
  d.siraIsle(r.now + 60e3, ql); d.siraIsle(r.now + 120e3, yl); d.siraIsle(r.now + 180e3, ql);
  o = d.top10Ozet(r.now + 180e3);
  const qq = o.sonGiren.filter(g => g.sym === 'QQQUSDT');
  assert.equal(qq.length, 1); assert.equal(qq[0].yakalandi, false); assert.equal(qq[0].sira, 1);
  // 25 sa sonra: YYY girmedi (bitti), ZZZ zaten
  const t25 = T0 + 25 * 3600e3 + 3600e3 + 30 * 60e3;
  d.siraIsle(t25, yl);
  o = d.top10Ozet(t25);
  assert.equal(y.bitti, true); assert.equal(o.genel.girmedi, 1); assert.equal(o.genel.girdi, 0); assert.equal(o.genel.oranPct, 0);
  assert.equal(o.genel.izleniyor, 0);
  // aynı coin 24 sa sonra yeniden yakalanırsa yeni kayıt (yeni bölüm)
  atesle(d, 'YYYUSDT', t25, () => yl);
  assert.equal(d._t10.kayit.filter(x => x.sym === 'YYYUSDT').length, 2);
});

test('R2544.326 sıralama bilinmiyorsa (akış yeni açıldı) tespitteki sıra "?" (siraVar false), sonradan giriş yine sayılır', () => {
  const d = A.createAteslemeDedektoru({ clock: () => T0 });
  const r = atesle(d, 'NEWUSDT', T0, null);
  const k = d._t10.kayit.find(x => x.sym === 'NEWUSDT');
  assert.equal(k.siraVar, false); assert.equal(k.sira0, null); assert.equal(k.zaten, false);
  d.siraIsle(r.now + 60e3, diger(12));
  d.siraIsle(r.now + 120e3, [{ sym: 'NEWUSDT', px: 2 }, ...diger(12)]);
  assert.equal(k.girisSira, 1);
  const o = d.top10Ozet(r.now + 120e3);
  assert.equal(o.genel.girdi, 1); assert.equal(o.son[0].siraVar, false);
  assert.equal(o.kapsama.giren, 1, 'ilk sıralama temel; ikincide giren sayılır');
});

test('R2544.326 kalıcı kayıt: canlı akış sıralamayı 10 sn\'de bir kurar, istatistiği dosyaya yazar; yeniden açılışta istatistik kaybolmaz', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r326-'));
  const dosya = path.join(dir, 'data', 'spartacus', 'atesleme-top10.json');
  let now = T0;
  const f = createLiveTop3Feed({ WebSocketImpl: null, fetchImpl: null, clock: () => now, ateslemeKayit: dosya });
  const others = Array.from({ length: 12 }, (_, i) => ({ s: 'K' + String(i + 1).padStart(2, '0') + 'USDT', c: '1', q: String(20e6), P: String(30 - i) }));
  let px = 1, qv = 5e6;
  for (let i = 0; i <= 120; i++) {
    now += 10000; if (i > 60) { px *= 1.003; qv += 60000; }
    f.ingestArray([...others, { s: 'TSTUSDT', c: String(px), q: String(qv), P: '5' }], now);
  }
  let s = f.snapshot();
  assert.equal(s.atesleme.top10.genel.n, 1, JSON.stringify(s.atesleme.top10.genel));
  assert.equal(s.atesleme.top10.son[0].sira0, null, 'TST hacmi 15 M altında: listede yok');
  assert.ok(fs.existsSync(dosya), 'en geç 60 sn\'de bir yazılır');
  // TST hacmi 15 M'yi geçer ve 24 sa %60 ile 1. sıraya çıkar
  for (let i = 0; i < 3; i++) { now += 10000; f.ingestArray([...others, { s: 'TSTUSDT', c: String(px * 1.05), q: String(25e6), P: '60' }], now); }
  s = f.snapshot();
  assert.equal(s.atesleme.top10.genel.girdi, 1); assert.equal(s.atesleme.top10.son[0].girisSira, 1);
  assert.equal(s.atesleme.top10.kapsama.yakalanan, 1);
  f.stop();
  const kayit = JSON.parse(fs.readFileSync(dosya, 'utf8'));
  assert.equal(kayit.surum, 'R2544.326'); assert.equal(kayit.kayit[0].sym, 'TSTUSDT'); assert.equal(kayit.kayit[0].girisSira, 1);
  // yeniden açılış: istatistik geri gelir; ilk sıralama temel (listede olanlar yeniden "giren" sayılmaz)
  const f2 = createLiveTop3Feed({ WebSocketImpl: null, fetchImpl: null, clock: () => now, ateslemeKayit: dosya });
  assert.equal(f2.snapshot().atesleme.top10.genel.girdi, 1);
  now += 10000; f2.ingestArray([...others, { s: 'TSTUSDT', c: String(px), q: String(25e6), P: '60' }], now);
  assert.equal(f2.snapshot().atesleme.top10.kapsama.giren, 1);
  // bozuk dosya akışı durdurmaz
  fs.writeFileSync(dosya, '{bozuk');
  const f3 = createLiveTop3Feed({ WebSocketImpl: null, fetchImpl: null, clock: () => now, ateslemeKayit: dosya });
  assert.equal(f3.snapshot().atesleme.top10.genel.n, 0);
});

test('R2544.326 SPARTACUS durumu Office\'e top10 taşır; sunucu kalıcı dosyayı bağlar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r326b-'));
  writeConfig(dir, { commanderScan: false, test: true, live: false, jevEnabled: false, marginQuote: 33, leverage: 10 });
  const sp = createSpartacus({ root: dir, dataDir: path.join(dir, 'data'), clock: () => T0, autoTimers: false, testMode: () => true, armed: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null });
  const top10 = A.top10Karne([{ sym: 'NOTUSDT', ilkAt: T0, ilkAjan: 'ATES', ilkSide: 'LONG', ilkPx: 1, sira0: null, siraVar: true, zaten: false, ajan: { ATES: { at: T0, px: 1, zaten: false, girisAt: T0 + 1800e3 } },
    tespitN: 3, girisAt: T0 + 1800e3, girisPx: 1.2, girisSira: 2, enIyiSira: 1, bitti: false }], [], T0 + 3600e3);
  sp._test.top3ArenaState.atesleme = { izlenen: 700, aktif: [], son: [], karne: {}, top10 };
  const st = sp._test.ateslemeStatus();
  assert.equal(st.top10.genel.girdi, 1); assert.equal(st.top10.son[0].sym, 'NOTUSDT');
  const srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(srv, /createLiveTop3Feed\(\{minQuoteVolume:15e6,ateslemeKayit:require\('path'\)\.join\(ROOT,'data','spartacus','atesleme-top10\.json'\)(?:,sizmaKayit:[^\n]*?)?\}\)/);
});

test('R2544.326 Office: ATEŞLEME kartında TOP 10 KARNESİ (özet, ajan, ters yön, son coinler tablosu); tespit yokken de görünür; kaçışlı', () => {
  const html = fs.readFileSync(path.join(root, 'office-dashboard', 'public', 'office.html'), 'utf8');
  const m1 = html.match(/function spAtesTop10\(T\)\{[\s\S]*?\n\}\n/), m2 = html.match(/function spAteslemeKart\(sp\)\{[\s\S]*?\n\}\n/);
  assert.ok(m1 && m2);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const { kart, t10 } = new Function('esc', m1[0] + m2[0] + '; return { kart: spAteslemeKart, t10: spAtesTop10 };')(esc);
  const kayit = [
    { sym: 'NOTUSDT', ilkAt: T0, ilkAjan: 'ATES', ilkSide: 'LONG', ilkPx: 1, sira0: null, siraVar: true, zaten: false, ajan: { ATES: { at: T0, px: 1, zaten: false, girisAt: T0 + 1800e3 } }, tespitN: 3, girisAt: T0 + 1800e3, girisPx: 1.2, girisSira: 2, enIyiSira: 1, bitti: false },
    { sym: 'CLOUSDT', ilkAt: T0, ilkAjan: 'ATES', ilkSide: 'SHORT', ilkPx: 1, sira0: 1, siraVar: true, zaten: true, ajan: { ATES: { at: T0, px: 1, zaten: true, girisAt: null } }, tespitN: 1, girisAt: null, girisPx: null, girisSira: null, enIyiSira: 1, bitti: false },
    { sym: 'SIR<x>USDT', ilkAt: T0, ilkAjan: 'IKINCI_DALGA', ilkSide: 'SHORT', ilkPx: 1, sira0: 40, siraVar: true, zaten: false, ajan: { IKINCI_DALGA: { at: T0, px: 1, zaten: false, girisAt: null } }, tespitN: 1, girisAt: null, girisPx: null, girisSira: null, enIyiSira: 30, bitti: true }];
  const T = A.top10Karne(kayit, [{ sym: 'NOTUSDT', at: T0 + 1800e3, sira: 2, yakalandi: true, onceDk: 30 }, { sym: 'B2USDT', at: T0, sira: 4, yakalandi: false }], T0 + 3600e3);
  const out = t10(T);
  assert.match(out, /ATEŞLEME → TOP 10 KARNESİ/);
  assert.match(out, /Yakalanan <b>3<\/b> coin/);
  assert.match(out, /zaten Top 10'daydı <b>1<\/b>/);
  assert.match(out, /sonradan Top 10'a girdi 1\/2 \(%50\)/);
  assert.match(out, /girenlerde ortanca <b>30 dk<\/b> sonra, fiyat <b>\+%20,0<\/b>/);
  assert.match(out, /Top 10'a yeni giren coin <b>2<\/b> • ATEŞLEME'nin önceden yakaladığı <b>1<\/b> \(%50\)/);
  assert.match(out, /NOT 2\. ✅, B2 4\. ✖/);
  assert.match(out, /<td><b>NOT<\/b><\/td>/); assert.match(out, /30 dk sonra girdi \(2\.\)/); assert.match(out, /zaten Top 10/); assert.match(out, /24 sa\\?'te girmedi/);
  assert.match(out, /SIR&lt;x&gt;/, 'coin adı kaçışlı'); assert.doesNotMatch(out, /SIR<x>/);
  assert.match(out, /ATEŞ: 2 coin, zaten 1, girdi 1\/1 \(%100\)/);
  assert.equal(t10(null), '');
  // tespit yokken (boşta kart) de karne görünür
  assert.match(kart({ atesleme: { acik: true, kart: [], golgeKarne: {}, gercek: {}, top10: T } }), /class="sp-ates idle"[\s\S]*TOP 10 KARNESİ/);
  assert.match(html, /\.sp-t10box\{/);
});
