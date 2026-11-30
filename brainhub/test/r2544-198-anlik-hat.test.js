'use strict';
// R2544.198 ANLIK HAT (gölge): kullanıcı 30.11 "gerçek orada: koordine modeller, Goxel, veriler, JEV ne yapacak onu ölçmemiz lazım".
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat');
const src = fs.readFileSync(path.join(__dirname, '..', 'anlik-hat.js'), 'utf8');
const T0 = Date.UTC(2026, 10, 30, 10);
function lane(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anlik-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: T0 }, J = [];
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: path.join(root, 'data'), journal: (k, s, p) => J.push({ k, p }), ...extra });
  l._test.setTop(['XUSDT']);
  return { l, box, J, root };
}
// 6 sn'lik bir pencerede 3 kat alış dengesizliği + alıcı baskısı -> DENGESIZLIK_L sinyali
function feedImbalance(t, box) {
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); }
}
test('R2544.198 emir yolu YOK: modül borsa emri / imzalı uç / taşıyıcı içermez', () => {
  assert.ok(!/fapi\/v1\/order|_signedRequest|placeOrder|newOrder|transport\./i.test(src), 'emir kodu yok');
  const st = lane().l.status(); assert.equal(st.shadow, true); assert.equal(st.orders, false);
});
test('R2544.198 dört kapı aynı sinyali ayrı ölçer: KURAL girer; JEV/Goxel izni yokken JEV, GOXEL, JEV_GOXEL girmez', () => {
  const { l, box } = lane(), t = l._test; feedImbalance(t, box); t.tick(box.now);
  t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 100); // fiyat bekleyen alış emrinin İÇİNDEN geçti -> maker dolum
  const s1 = l.status(); assert.equal(s1.open > 0, true);
  box.now += 200; t.onAgg({ s: 'XUSDT', p: '100.2', q: '1', m: false }, box.now); // hedef (+%0,15) içinden geçti
  const r = l.status().results;
  assert.ok(r.KURAL.cesitler.DENGESIZLIK_L_10S.n >= 1, 'kapısız işlem oldu');
  for (const g of ['GOXEL', 'JEV', 'JEV_GOXEL']) assert.equal(r[g].toplam.n, 0, g + ' izinsiz girmedi');
});
test('R2544.198 JEV + Goxel izni TAZE iken koordineli kapı girer; izin süresi dolunca girmez', () => {
  const { l, box } = lane(), t = l._test;
  t.perm.set('XUSDT', { long: true, short: false, at: box.now }); t.gx.set('XUSDT', { at: box.now, L: { ok: true, checked: true }, S: { ok: false, checked: true } });
  feedImbalance(t, box); t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 50);
  box.now += 100; t.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, box.now);
  const r = l.status().results; assert.ok(r.JEV_GOXEL.toplam.n >= 1 && r.JEV.toplam.n >= 1 && r.GOXEL.toplam.n >= 1);
  assert.equal(r.JEV_GOXEL.cesitler.DENGESIZLIK_S_10S.n, 0, 'SHORT izni yok');
  // 151 sn sonra JEV izni bayat
  const { l: l2, box: b2 } = lane(), t2 = l2._test;
  t2.perm.set('XUSDT', { long: true, short: true, at: b2.now - 151000 }); t2.gx.set('XUSDT', { at: b2.now, L: { ok: true, checked: true }, S: { ok: true, checked: true } });
  feedImbalance(t2, b2); t2.tick(b2.now); assert.equal(l2.status().pending + l2.status().open > 0, true);
  t2.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, b2.now + 50); b2.now += 100; t2.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, b2.now);
  assert.equal(l2.status().results.JEV.toplam.n, 0, 'bayat izinle girmez');
});
test('R2544.198 maker dolumu iyimser değil: fiyat emre yalnız DOKUNURSA dolmaz; süre dolunca iptal sayılır', () => {
  const { l, box } = lane(), t = l._test; feedImbalance(t, box); t.tick(box.now);
  t.onAgg({ s: 'XUSDT', p: '100', q: '1', m: true }, box.now + 10); // emir 100'de, fiyat 100 -> içinden geçmedi
  box.now += 4000; t.tick(box.now);
  assert.ok(l.status().results.KURAL.cesitler.DENGESIZLIK_L_10S.iptalEmir >= 1); assert.equal(l.status().results.KURAL.cesitler.DENGESIZLIK_L_10S.n, 0);
});
test('R2544.198 ücret: maker giriş + maker hedef = %0,04; stop/süre taker; net = brüt - ücret', () => {
  const { l, box } = lane(), t = l._test; feedImbalance(t, box); t.tick(box.now);
  t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 50; t.onAgg({ s: 'XUSDT', p: '100.2', q: '1', m: false }, box.now);
  const c = l.status().results.KURAL.cesitler.DENGESIZLIK_L_10S; assert.equal(c.n, 1);
  assert.ok(Math.abs(c.ucretUsd - 0.16) < 0.005, 'ücret ~ 400 x %0,02 x 2 = 0,16 $: ' + c.ucretUsd);
  assert.ok(Math.abs(c.netUsd - (c.brutUsd - c.ucretUsd)) < 1e-3);
});
test('R2544.198 JEV cevap veremezse izin YOK (güvenli taraf) ve kayda yazılır; cevap verirse izinler kurulur', async () => {
  const fail = lane({ jevPreauth: async () => ({ ok: false, called: true, reason: 'OPENROUTER_402' }) });
  feedImbalance(fail.l._test, fail.box); await fail.l._test.jevRound();
  assert.equal(fail.l.status().jev.fail, 1); assert.equal(fail.l.status().jev.permits.length, 0); assert.ok(fail.J.some(x => x.k === 'ANLIK_JEV_IZIN_YOK'));
  let seen = null; const okL = lane({ jevPreauth: async a => { seen = a; return { ok: true, called: true, perms: { XUSDT: { long: false, short: true, choice: 'SHORT_OK' } } }; } });
  feedImbalance(okL.l._test, okL.box); await okL.l._test.jevRound();
  assert.equal(seen.coins[0].s, 'XUSDT'); assert.ok(seen.coins[0].flowUsd && seen.coins[0].bookTopUsd, 'JEV coinin canlı akışını görür');
  const p = okL.l.status().jev.permits; assert.deepEqual(p.map(x => [x.s, x.long, x.short]), [['XUSDT', false, true]]);
});
test('R2544.198 JEV ön izin sorusu: coin başına 4 seçenek, paket 48 kB altında; cevap izinlere çevrilir', async () => {
  const J = require('../jev-decision.js');
  const coins = Array.from({ length: 10 }, (_, i) => ({ s: 'C' + i + 'USDT', px: 1.2345, spreadBps: 3.1, chgPct: { s10: 0.1, s60: -0.4, m5: 1.2 }, flowUsd: { buy10s: 12000, sell10s: 8000, buy60s: 90000, sell60s: 70000 }, bookTopUsd: { bid: 30000, ask: 9000 },
    goxel: { ageSec: 20, long: { ok: true, checked: true, against: 1, big: 0, why: null }, short: { ok: false, checked: true, against: 3, big: 1, why: 'alış duvarı' } } }));
  const src2 = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.match(src2, /async function sovereignAnlikPreauth\(\{coins=\[\],permitSec=150,karne=null\}=\{\}\)/); // R2544.199 karne
  assert.match(src2, /criteria:\{LONG_OK:'Only long scalps[^']*',SHORT_OK:'[^']*',BOTH_OK:'[^']*',NONE:'No scalping on this coin now\.'\}/);
  const body = { model: 'm', state: { description: 'x'.repeat(1500), record: { contract: 'R2544.198_ANLIK_PREAUTH', coins } }, questions: Object.fromEntries(coins.map((c, i) => ['coin_' + (i + 1), { type: 'choice', instructions: c.s, criteria: { LONG_OK: 'a', SHORT_OK: 'b', BOTH_OK: 'c', NONE: 'd' } }])) };
  const pr = J.prepareDecisionRequest(body); assert.equal(pr.ok, true); assert.ok(Buffer.byteLength(pr.serialized) < 48000, 'boyut ' + Buffer.byteLength(pr.serialized));
});
test('R2544.198 çekirdeğe bağlı: server /live/anlik, Goxel okuması live-controller\'dan, kurulum listelerinde', () => {
  const sv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), lc = fs.readFileSync(path.join(__dirname, '..', 'live-controller.js'), 'utf8');
  assert.match(sv, /createAnlikLane\(\{root:ROOT,jevPreauth:jev\.sovereignAnlikPreauth,goxelCheck:s=>live\.anlikGoxel\(s\)/);
  assert.match(sv, /u\.pathname==='\/live\/anlik'/);
  assert.match(lc, /anlikGoxel:async sym=>\{[^\n]*KESIF\.goxelEntry\('LONG',sc,pk\),S:KESIF\.goxelEntry\('SHORT',sc,pk\)/);
  for (const f of ['manage.ps1', path.join('jev-brain', 'JEV-DEPLOY.ps1')]) assert.ok(fs.readFileSync(path.join(__dirname, '..', f), 'utf8').includes("'anlik-hat.js'"), f);
});
