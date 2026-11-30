'use strict';
// R2544.201 (kullanıcı 30.11): "bu kararları beyne iletiyor musun, nerede hata yapıldığını öğrenmesi için; bu zararlar aslında fırsat,
// tam tersi para kazandırır; neden niçini bulmak önemli". TERS = aynı sinyalin tersi aynı anda ölçülür; BEYİN = giriş koşulları + sonuç -> neden.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat');
const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
const srv = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
const jevSrc = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');

function lane(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anlik201-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 10, 30, 13) }, events = [];
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root,
    journal: (k, s, p) => events.push({ k, p }), jevPreauth: async () => ({ ok: true, called: true, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } } }), ...extra });
  return { l, t: l._test, box, root, events };
}

test('R2544.201 TERS çeşitler: her bekleyen-emir çeşidinin aynası var, yön ters, hedef/stop/süre aynı', () => {
  const makers = A.VARIANTS.filter(v => !v.mirrorOf && v.entry === 'MAKER'), mirrors = A.VARIANTS.filter(v => v.mirrorOf);
  assert.equal(mirrors.length, makers.length); assert.ok(mirrors.length >= 9);
  for (const m of mirrors) { const b = A.VARIANTS.find(v => v.k === m.mirrorOf);
    assert.equal(m.k, b.k + '_TERS'); assert.notEqual(m.side, b.side); assert.equal(m.tp, b.tp); assert.equal(m.sl, b.sl); assert.equal(m.max, b.max); assert.equal(m.exp, b.exp); assert.equal(m.sig, b.sig); }
  assert.ok(!A.VARIANTS.some(v => v.mirrorOf && v.entry === 'TAKER'), 'piyasa emirli çeşidin aynası yok');
});

test('R2544.201 aynı sinyalde asıl ve ters AYNI ANDA, kendi dolumu ve ücretiyle; giriş koşulları beyne ve günlüğe yazılır', async () => {
  const { l, t, box, root } = lane(); t.setTop(['XUSDT']);
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); }
  await t.jevRound(); t.tick(box.now);
  t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 50; // asıl LONG dolar
  t.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, box.now); // asıl hedef; ters SHORT dolar ve stop olur
  const st = l.status(), d = st.ters.DENGESIZLIK_L_10S;
  assert.ok(d.asil.n >= 1 && d.asil.netUsd > 0, 'asıl kazandı');
  assert.ok(d.ters.n >= 1 && d.ters.netUsd < 0, 'ters aynı anda ölçüldü ve kaybetti');
  const b = t.brain.DENGESIZLIK_L_10S; assert.ok(b && b.length >= 1, 'kapısız işlem beyne yazıldı');
  assert.equal(b[0].f.spreadBps, 1); assert.equal(b[0].f.defterAlisPay, 0.8571, 'defterde alış payı 300/(300+50)'); assert.equal(b[0].f.jevIzni, true);
  assert.equal(t.brain.DENGESIZLIK_L_10S_TERS[0].f.jevIzni, false, 'ters yönde lider izni yok');
  assert.ok(!Object.keys(t.brain).some(k => !A.VARIANTS.some(v => v.k === k)));
  const file = fs.readdirSync(path.join(root, 'anlik')).find(f => f.startsWith('islemler-'));
  const rows = fs.readFileSync(path.join(root, 'anlik', file), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(rows.every(r => r.f && Number.isFinite(r.f.spreadBps)), 'günlük satırı giriş koşullarını taşır');
  assert.ok(rows.some(r => r.k === 'DENGESIZLIK_L_10S_TERS' && r.side === 'SHORT'));
});

test('R2544.201 beyin "neden": ortancadan bölme, iki yarıda en az 8 işlem, belirgin fark; azsa ders yok', () => {
  const { t } = lane(), add = (k, f, net) => (t.brain[k] || (t.brain[k] = [])).push({ f, net });
  for (let i = 0; i < 15; i++) add('DONUS_MAKER_60S', { spreadBps: i < 8 ? 1 : 6 }, i < 8 ? 1 : -1);
  assert.deepEqual(t.nedenler(), {}, '15 işlemle ders yok');
  add('DONUS_MAKER_60S', { spreadBps: 6 }, -1);
  const n = t.nedenler().DONUS_MAKER_60S; assert.ok(n, '16 işlem, 8+8: ders');
  assert.equal(n.isaretler[0].kosul, 'spreadBps'); assert.equal(n.isaretler[0].dusukN, 8); assert.equal(n.isaretler[0].yuksekN, 8);
  assert.equal(n.isaretler[0].farkUsd, -2); assert.equal(n.isaretler[0].ayirma, 'ortanca');
  // evet/hayır (lider izni)
  for (let i = 0; i < 16; i++) add('GERICEKILME_MAKER_60S', { jevIzni: i % 2 === 0, chg10s: 0.1 }, i % 2 === 0 ? 2 : -0.5);
  const g = t.nedenler().GERICEKILME_MAKER_60S.isaretler[0]; assert.equal(g.kosul, 'jevIzni'); assert.equal(g.ayirma, 'evet/hayır'); assert.equal(g.farkUsd, 2.5);
  // küçük fark (gürültü) sayılmaz; tek değerli koşul bölünemez
  for (let i = 0; i < 20; i++) add('TUKENIS_SAT_MAKER_60S', { spreadBps: i % 2 ? 1 : 3, tasfiye10s: 0 }, i % 2 ? 0.1 : -0.1);
  assert.equal(t.nedenler().TUKENIS_SAT_MAKER_60S, undefined);
  // bir yarıda 8'den az işlem: büyük fark olsa da ders yok (3 işlem tesadüf olabilir)
  for (let i = 0; i < 20; i++) add('DONUS_MAKER_10S', { spreadBps: i < 3 ? 0 : 1 }, i < 3 ? 5 : -1);
  assert.equal(t.nedenler().DONUS_MAKER_10S, undefined, '3+17 bölünmesi ders değildir');
});

test('R2544.201 bulgular JEV karnesine, duruma, Office kartına ve olay akışına gider', () => {
  const { l, t } = lane(); for (let i = 0; i < 16; i++) (t.brain.DONUS_MAKER_60S || (t.brain.DONUS_MAKER_60S = [])).push({ f: { chg60s: i }, net: i < 8 ? -1 : 1 });
  const k = t.karneDigest(); assert.ok(k.brain.findings.DONUS_MAKER_60S); assert.equal(k.variants.DONUS_MAKER_60S_TERS.mirrorOf, 'DONUS_MAKER_60S');
  assert.ok(!('mirrorOf' in k.variants.DONUS_MAKER_60S));
  const st = l.status(); assert.ok(st.brain.nedenler.DONUS_MAKER_60S); assert.equal(st.brain.ornek.DONUS_MAKER_60S, 16); assert.ok('DONUS_MAKER_60S' in st.ters);
  assert.ok(!('DONUS_TAKER_60S' in st.ters), 'aynası olmayan çeşit karşılaştırmada yok');
  assert.match(jevSrc, /record\.karne\.brain\.findings/); assert.match(jevSrc, /mirrorOf takes the OPPOSITE side/); assert.match(jevSrc, /contract:'R2544\.202_ANLIK_PREAUTH'/);
  assert.match(html, /Tersi kazandırır mı\? — aynı sinyal, ters yön/); assert.match(html, /Beyin — neden kazanıp kaybediyor\?/);
  assert.match(html, /const anVarName=k=>/); assert.match(html, /ANLIK_DERS:\['s','ANLIK beyni: neden'\]/);
  assert.match(srv, /case 'ANLIK_DERS':/); assert.match(srv, /case 'ANLIK_JEV_IZIN':/);
});

test('R2544.201 ANLIK_DERS olay metni: yön ve fark doğru', () => {
  const m = srv.match(/case 'ANLIK_DERS': return ([^\n]+);\n/); assert.ok(m);
  const fn = new Function('p', 'return ' + m[1]);
  assert.equal(fn({ bulgular: [{ tur: 'DONUS_MAKER_60S', kosul: 'spreadBps', ayirma: 'ortanca', farkUsd: -2, dusukN: 8, yuksekN: 8 }] }), 'DONUS_MAKER_60S: spreadBps düşükken daha iyi (fark 2.00 $/işlem, n8+8)');
  assert.equal(fn({ bulgular: [{ tur: 'G', kosul: 'jevIzni', ayirma: 'evet/hayır', farkUsd: 2.5, dusukN: 8, yuksekN: 8 }] }), 'G: jevIzni evetken daha iyi (fark 2.50 $/işlem, n8+8)');
});
