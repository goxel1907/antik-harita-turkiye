'use strict';
// R2544.204 (kullanıcı 30.11): "JEV karar mekanizması olacak; tüm sistem JEV'e doğru bilgi taşıyacak; JEV ofis çalışanlarının duayeni olacak, son karar onun;
// modeller, sistem, veriler, ücretsiz modeller, Goxel JEV'in dediğini yapacak; buna göre ayarla ve JEV için günlük maliyet hesapla".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), O = require('../anlik-ordu'), { createJevClient, prepareDecisionRequest } = require('../jev-decision.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('office-dashboard/public/office.html'), osrv = read('office-dashboard/office-server.js'), srv = read('server.js');

const facts = i => ({ s: 'C' + i + 'USDT', px: 1.2345, spreadBps: 3.1, chgPct: { s10: 0.1, s60: -0.4, m5: 1.2 }, flowUsd: { buy10s: 12000, sell10s: 8000, buy60s: 90000, sell60s: 70000 }, bookTopUsd: { bid: 30000, ask: 9000 },
  goxel: { ageSec: 20, long: { ok: true, checked: true, against: 1, big: 0, why: null }, short: { ok: false, checked: true, against: 3, big: 1, why: 'alış duvarı' } } });
const MENU = [{ key: 'P1', id: 'IGNE_L|ASIL|OYN2|H1|300s|HEMEN', side: 'LONG', method: 'IGNE_L', mirror: false, holdSec: 300, n: 60, perTradeUsd: 0.6, phase: 'SOZ', firingNow: ['C1'] },
  { key: 'P2', id: 'KIRILIM_S|ASIL|OYN1|H2|60s|TEYIT', side: 'SHORT', method: 'KIRILIM_S', mirror: false, holdSec: 60, n: 80, perTradeUsd: 0.1, phase: 'TERFI', firingNow: [] }];

function jevWith(answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev204-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  const seen = {}; const c = createJevClient({ root, apiKey: 'sk-or-v1-' + 'x'.repeat(40), fetchImpl: async (u, o) => { seen.body = JSON.parse(o.body); return { ok: true, status: 200, text: async () => JSON.stringify({ answers }) }; } });
  return { c, seen };
}

test('R2544.204 varsayılan: kapı JEV DUAYEN (son söz JEV), plan 60 sn\'de bir, 90 sn geçerli', () => {
  const c = A.readConfig(fs.mkdtempSync(path.join(os.tmpdir(), 'd204-'))); assert.equal(c.exec.gate, 'JEV_DUAYEN'); assert.equal(c.jevEverySec, 60); assert.equal(c.permitSec, 90);
});

test('R2544.204 JEV duayen sorusu: coin başına girme / menüdeki çalışanı izle / şimdi gir; kurula soru; cevap plana ve izne çevrilir; paket 48 kB altında', async () => {
  const coins = Array.from({ length: 10 }, (_, i) => facts(i + 1));
  const { c, seen } = jevWith({ coin_1: { choice: 'P1' }, coin_2: { choice: 'LONG_NOW_300S' }, coin_3: { choice: 'NONE' }, coin_4: { choice: 'P9' }, coin_5: { choice: 'SHORT_NOW_60S' }, ask_committee: { choice: 'C2' } });
  const r = await c.sovereignAnlikDuayen({ coins, menu: MENU, planSec: 90, karne: { yourPlans: { n: 0 } } });
  assert.equal(r.ok, true); const q = seen.body.questions;
  assert.deepEqual(Object.keys(q.coin_1.criteria), ['NONE', 'P1', 'P2', 'LONG_NOW_60S', 'LONG_NOW_300S', 'SHORT_NOW_60S', 'SHORT_NOW_300S']);
  assert.match(q.coin_1.criteria.P1, /FIRING NOW here/, 'tetikteki çalışan o coinde işaretli'); assert.doesNotMatch(q.coin_2.criteria.P1, /FIRING NOW/);
  assert.ok(q.ask_committee.criteria.C2.includes('C2USDT')); assert.equal(seen.body.state.record.contract, 'R2544.212_ANLIK_DUAYEN'); assert.match(seen.body.state.description, /FINAL decision maker/);
  assert.deepEqual(r.plans.C1USDT, { choice: 'P1', kind: 'IZLE', side: 'LONG', id: 'IGNE_L|ASIL|OYN2|H1|300s|HEMEN', leverage: null });
  assert.deepEqual(r.plans.C2USDT, { choice: 'LONG_NOW_300S', kind: 'SIMDI', side: 'LONG', id: 'JEV_SIMDI_L|300s', leverage: null });
  assert.deepEqual(r.plans.C5USDT, { choice: 'SHORT_NOW_60S', kind: 'SIMDI', side: 'SHORT', id: 'JEV_SIMDI_S|60s', leverage: null }); /* R2544.208: kaldıraç cevabı yoksa null */
  assert.equal(r.plans.C3USDT.choice, 'NONE'); assert.equal(r.plans.C4USDT, undefined, 'menüde olmayan seçim yok sayılır');
  assert.deepEqual(r.perms.C1USDT, { long: true, short: false, choice: 'LONG_OK' }); assert.deepEqual(r.perms.C3USDT, { long: false, short: false, choice: 'NONE' }); assert.equal(r.ask, 'C2USDT');
  const pr = prepareDecisionRequest(seen.body); assert.equal(pr.ok, true); assert.ok(Buffer.byteLength(pr.serialized) < 48000, 'boyut ' + Buffer.byteLength(pr.serialized));
});

function lane(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lane204-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 10, 30, 21) }, opens = [], events = [], asked = [];
  const executor = { open: async a => { opens.push(a); return { ok: true }; }, warm: async () => {}, hasOpen: () => false, status: () => ({ enabled: {}, open: [], recent: [], stats: {}, skips: {} }) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor, journal: (k, s, p) => events.push({ k, p }),
    committeePreauth: async a => { asked.push(a.coins.map(c => c.s)); return { ok: true, perms: { XUSDT: { long: false, short: true } } }; }, ...extra });
  const t = l._test; t.setTop(['XUSDT']);
  const feed = () => { for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); } };
  return { l, t, box, opens, events, asked, feed };
}

test('R2544.204 hat: "şimdi gir" planı hemen açılır ve yürütücüye JEV_DUAYEN kapısıyla gider; kurul yalnız JEV sorunca sorulur, görüşü bir sonraki tura eklenir', async () => {
  const { l, t, box, opens, events, asked, feed } = lane({ jevDuayen: async () => ({ ok: true, plans: { XUSDT: { choice: 'LONG_NOW_60S', kind: 'SIMDI', side: 'LONG', id: 'JEV_SIMDI_L|60s' } }, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } }, ask: 'XUSDT', costUsd: 0.0004 }) });
  feed(); await t.jevRound();
  const o = opens.find(a => a.variant === 'JEV_SIMDI_L|60s'); assert.ok(o, 'JEV\'in kendi girişi yürütücüye gitti'); assert.equal(o.gate, 'JEV_DUAYEN'); assert.equal(o.side, 'LONG'); assert.equal(o.maxMs, 60000);
  assert.ok(events.some(e => e.k === 'ANLIK_DUAYEN_PLAN' && e.p.plans[0] === 'X:LONG_NOW_60S'));
  await new Promise(r => setImmediate(r)); assert.deepEqual(asked, [['XUSDT']], 'kurul yalnız JEV\'in sorduğu coin için');
  const f = t.ordu && l.status().duayen; assert.equal(f.kurul[0].s, 'XUSDT'); assert.equal(f.kurul[0].short, true);
  box.now += 61000; t.onBook({ s: 'XUSDT', b: '100.2', a: '100.21', B: '300', A: '50' }, box.now); t.tick(box.now); // süre doldu
  const k = l.status().duayen; assert.equal(k.karne.n, 1, 'JEV planının sonucu JEV\'in karnesine döndü'); assert.equal(k.karne.byKind.NOW.n, 1);
  assert.equal(k.jevKendisi.find(r => r.id === 'JEV_SIMDI_L|60s').n, 1); assert.equal(k.maliyet.cagri, 1); assert.ok(Math.abs(k.maliyet.gunlukTahminUsd - 0.0004 * 1440) < 1e-6, 'günlük maliyet = çağrı başı × 1440');
});

test('R2544.204 hat: "çalışanı izle" planı yalnız o çalışanın tetiği o coinde gelince uygulanır; başka çalışan plan sayılmaz', async () => {
  const id = 'DENGESIZLIK_L|ASIL|SABIT|H1|60s|HEMEN';
  const { t, box, opens, feed } = lane({ jevDuayen: async () => ({ ok: true, plans: { XUSDT: { choice: 'P1', kind: 'IZLE', side: 'LONG', id } }, perms: { XUSDT: { long: true, short: false } }, ask: null }) });
  feed(); await t.jevRound(); assert.equal(opens.length, 0, 'plan geldi ama tetik turu yok: emir yok');
  t.tick(box.now); const mine = opens.filter(a => a.gate === 'JEV_DUAYEN'); assert.deepEqual(mine.map(a => a.variant), [id], 'yalnız JEV\'in seçtiği çalışan');
  assert.equal(t.plan.get('XUSDT').used, 1);
  box.now += 70000; t.tick(box.now); /* lot süreden kapandı, 60 sn bekleme başladı */ box.now += 61000; feed(); t.tick(box.now);
  assert.equal(opens.filter(a => a.gate === 'JEV_DUAYEN').length, 1, 'plan süresi (90 sn) dolunca uygulanmaz');
});

test('R2544.204 JEV cevap veremezse kurul yalnız izin verir, plan vermez (son söz JEV\'in)', async () => {
  const { l, t, opens, feed } = lane({ jevDuayen: async () => ({ ok: false, called: true, reason: 'OPENROUTER_402' }),
    committeePreauth: async () => ({ ok: true, perms: { XUSDT: { long: true, short: false } }, plans: { XUSDT: { choice: 'LONG_NOW_60S', kind: 'SIMDI', side: 'LONG', id: 'JEV_SIMDI_L|60s' } } }) });
  feed(); await t.jevRound();
  assert.equal(l.status().jev.byKurul, 1); assert.equal(t.plan.size, 0); assert.equal(opens.filter(a => a.gate === 'JEV_DUAYEN').length, 0);
});

test('R2544.206 menü (R2544.204 düzeltmesi): fazı ne olursa olsun karnesi en iyi, piyasa emirli, en az 50 işlemli çalışanlar; düşen de JEV\'e gider; aynı yöntem-yönden en çok 2; tetikteki coinler', () => {
  const o = O.createOrdu({ market: { get: () => null, signal: () => false } }), st = o._test.st, set = (id, s) => Object.assign(st.get(id), s);
  set('IGNE_L|ASIL|OYN2|H1|300s|HEMEN', { n: 60, net: 30, win: 35, phase: 'SOZ', promotedAt: 1, oos: { n: 25, net: 20, best: 3, last: [] } });
  set('IGNE_L|ASIL|OYN2|H1|60s|HEMEN', { n: 70, net: 10, win: 40 }); set('IGNE_L|ASIL|OYN1|H1|60s|HEMEN', { n: 70, net: 9, win: 40 });
  set('KIRILIM_S|ASIL|OYN1|H2|60s|TEYIT', { n: 80, net: 4, win: 30 }); set('VWAP_L|ASIL|OYN1|H1|60s|BEKLE', { n: 90, net: 50, win: 50 }, 'BEKLE');
  set('EMILIM_L|ASIL|OYN1|H1|60s|HEMEN', { n: 90, net: -5, win: 20 }); set('DONUS_L|ASIL|OYN1|H1|60s|HEMEN', { n: 90, net: 40, win: 50, phase: 'DUSTU' });
  o._test.fired.set('IGNE|LONG|ABCUSDT', Date.now());
  set('GERICEKILME_L|ASIL|OYN1|H1|60s|HEMEN', { n: 40, net: 40, win: 30 }); // 50 işlemden az: menüye girmez
  const m = o.menu(8), ids = m.map(x => x.id);
  assert.equal(ids[0], 'IGNE_L|ASIL|OYN2|H1|300s|HEMEN', 'işlem başı en iyi önce (0,50 $)'); assert.equal(ids[1], 'DONUS_L|ASIL|OYN1|H1|60s|HEMEN', 'düşen ama karnesi iyi olan JEV\'e gider');
  assert.equal(m[1].phase, 'DUSTU', 'fazı JEV görür'); assert.ok(!ids.includes('VWAP_L|ASIL|OYN1|H1|60s|BEKLE'), 'bekleyen emirli yok (yürütücü piyasa emriyle girer)');
  assert.ok(!ids.includes('GERICEKILME_L|ASIL|OYN1|H1|60s|HEMEN'), '50 işlemden az yok'); assert.ok(ids.includes('EMILIM_L|ASIL|OYN1|H1|60s|HEMEN'), 'eksideki de karnesiyle görünür; JEV tartar');
  assert.ok(m.findIndex(x => x.id === 'EMILIM_L|ASIL|OYN1|H1|60s|HEMEN') > m.findIndex(x => x.id === 'KIRILIM_S|ASIL|OYN1|H2|60s|TEYIT'), 'sıra işlem başı karneye göre');
  const bos = O.createOrdu({ market: { get: () => null, signal: () => false } }); Object.assign(bos._test.st.get('DONUS_L|ASIL|SABIT|H1|60s|HEMEN'), { n: 60, net: -3, win: 20, phase: 'DUSTU' });
  assert.equal(bos.menu(8).length, 1, 'SÖZ yokken de menü boş kalmaz');
  assert.ok(m.filter(x => x.method === 'IGNE_L' && x.group === 'ISLEM_BASI').length <= 2, 'her grupta aynı yöntem-yönden en çok 2 (R2544.211)'); assert.ok(m.some(x => x.side === 'SHORT'), 'SAT da var');
  assert.deepEqual(m[0].firingNow, ['ABC']); assert.deepEqual(m.map(x => x.key), m.map((_, i) => 'P' + (i + 1)));
});

test('R2544.204 bağlantı ve Office: sunucu JEV duayeni hatta verir; kapı listesinde ilk JEV duayen; kart planı, menüyü, kurulu, maliyeti gösterir', () => {
  assert.match(srv, /executor:live\.anlikExec,jevDuayen:jev\.sovereignAnlikDuayen,/); assert.match(srv, /\['JEV_DUAYEN','BULGU','KURAL','GOXEL'/); /* R2544.210 BULGU kapısı */
  assert.match(html, /eg=\[\['JEV_DUAYEN','JEV duayen \(son söz JEV\)'\]/);
  for (const x of ['👑 JEV DUAYEN — son karar JEV', 'günlük ≈', 'menü (JEV\'e: kanıtlanmış en iyi 8 + en çok 4 yeni; seçen JEV)', 'JEV kurula sordu', 'JEV kendisi (şimdi gir)', '<b>JEV karar verir</b>']) assert.ok(html.includes(x), x);
  assert.match(html, /ANLIK_DUAYEN_PLAN:\['s','JEV duayen planı'\]/); assert.match(osrv, /case 'ANLIK_DUAYEN_PLAN':/);
});

test('R2544.206 JEV talimatında Claude\'un yönlendirmesi yok: "çoğu coinde NONE doğru" kalktı; üç cevap eşit, kota yok', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8'), i = src.indexOf('async function sovereignAnlikDuayen'), fn = src.slice(i, src.indexOf('async function sovereignZirve5Gate', i));
  assert.doesNotMatch(fn, /NONE is correct for most coins/); assert.doesNotMatch(fn, /Be SELECTIVE/);
  assert.match(fn, /NONE, FOLLOW and NOW are equally valid answers; there is no quota in either direction/);
});
