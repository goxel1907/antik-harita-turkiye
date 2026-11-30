'use strict';
// R2544.199 (kullanıcı 30.11: "her ikisini de yap, yeni bir akıllı algoritma daha yaz; JEV kararı doğru vermeli, veriler doğru taşınmalı")
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const A = require('../anlik-hat');
const T0 = Date.UTC(2026, 10, 30, 12);
function lane(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anlik199-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: T0 }, J = [];
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, journal: (k, s, p) => J.push({ k, p }), ...extra });
  l._test.setTop(['XUSDT']); return { l, box, J, t: l._test };
}
const book = (t, box, px) => t.onBook({ s: 'XUSDT', b: String(px), a: String(px + 0.01), B: '10', A: '10' }, box.now);
test('R2544.199 tasfiye dalgası dönüşü: LONG tasfiyeleri + %0,4 düşüş + dalga 2 sn durdu -> dönüşte bekleyen ALIŞ', () => {
  const { l, box, t } = lane(); book(t, box, 100);
  for (let i = 0; i < 20; i++) { box.now += 1000; book(t, box, 100 - i * 0.03); }  // 20 sn'de ~%0,6 düşüş
  t.onForce({ o: { s: 'XUSDT', S: 'SELL', ap: '99.6', z: '50' } }, box.now - 6000); t.onForce({ o: { s: 'XUSDT', S: 'SELL', ap: '99.5', z: '80' } }, box.now - 3000);
  t.tick(box.now);
  const pend = l.status().pending; assert.ok(pend >= 1, 'bekleyen alış emri açıldı: ' + pend);
  // dalga sürüyorsa (son tasfiye 1 sn önce) girilmez
  const b = lane(); book(b.t, b.box, 100); for (let i = 0; i < 20; i++) { b.box.now += 1000; book(b.t, b.box, 100 - i * 0.03); }
  b.t.onForce({ o: { s: 'XUSDT', S: 'SELL', ap: '99.6', z: '50' } }, b.box.now - 5000); b.t.onForce({ o: { s: 'XUSDT', S: 'SELL', ap: '99.5', z: '80' } }, b.box.now - 1000);
  b.t.tick(b.box.now); assert.equal(b.l.status().results.KURAL.cesitler.TASFIYE_DONUS_L_60S.iptalEmir + b.l.status().pending, 0, 'dalga bitmeden girmez');
});
test('R2544.199 karne kapısı: söz ancak kendi son işlemleri artıdaysa (en az 10) — eksi karnede kapalı', () => {
  const { l, box, t } = lane();
  // DENGESIZLIK_L_10S için 10 KAZANÇLI kapısız işlem üret
  const imb = () => { for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); } };
  for (let k = 0; k < 10; k++) { imb(); t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 50; t.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, box.now); box.now += 6000; t.tick(box.now); }
  const r1 = l.status().results; assert.ok(r1.KURAL.cesitler.DENGESIZLIK_L_10S.n >= 10);
  assert.ok(r1.KARNE.cesitler.DENGESIZLIK_L_10S.n >= 0);
  imb(); t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); box.now += 50; t.onAgg({ s: 'XUSDT', p: '100.3', q: '1', m: false }, box.now);
  assert.ok(l.status().results.KARNE.cesitler.DENGESIZLIK_L_10S.n >= 1, 'artı karne: söz kazanıldı, karne kapısı girdi');
  // eksi karne
  const b = lane();
  const imb2 = () => { for (let i = 0; i < 12; i++) { b.box.now += 500; b.t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, b.box.now); b.t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, b.box.now); } };
  for (let k = 0; k < 11; k++) { imb2(); b.t.tick(b.box.now); b.t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, b.box.now + 10); b.box.now += 50; b.t.onAgg({ s: 'XUSDT', p: '99.7', q: '1', m: true }, b.box.now); b.box.now += 6000; b.t.tick(b.box.now); }
  assert.equal(b.l.status().results.KARNE.toplam.n, 0, 'eksi karne: söz yok');
});
test('R2544.199 JEV kendi karnesini görür (coin/yön sonucu + kural karnesi + tasfiye akışı) ve seçici olması istenir', async () => {
  let seen = null; const { l, box, t } = lane({ jevPreauth: async a => { seen = a; return { ok: true, called: true, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } } }; } });
  book(t, box, 100); box.now += 1000; book(t, box, 100.1);
  await t.jevRound();
  assert.ok(seen.karne && seen.karne.variants && seen.karne.variants.TASFIYE_DONUS_L_60S, 'kural karnesi gider');
  assert.ok(seen.coins[0].yourRecord && 'long' in seen.coins[0].yourRecord, 'coin/yön kendi sonucu gider');
  assert.ok(seen.coins[0].liquidations10s, 'tasfiye akışı gider');
  const src = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.match(src, /YOU ARE MEASURED: coins\[\]\.yourRecord/); assert.match(src, /Be SELECTIVE/); assert.match(src, /contract:'R2544\.202_ANLIK_PREAUTH',permitSec,fees:\{makerPct:0\.02,takerPct:0\.05\},karne:/);
  assert.equal(l.status().jev.permits[0].by, 'JEV');
});
test('R2544.199 JEV cevap veremezse kurul yedeği izin verir (kimden geldiği kayıtlı); ikisi de veremezse izin yok', async () => {
  const k = lane({ jevPreauth: async () => ({ ok: false, called: true, reason: 'OPENROUTER_402' }), committeePreauth: async () => ({ ok: true, perms: { XUSDT: { long: false, short: true, choice: 'SHORT_OK' } }, voters: 3 }) });
  book(k.t, k.box, 100); await k.t.jevRound();
  const st = k.l.status(); assert.equal(st.jev.byKurul, 1); assert.deepEqual(st.jev.permits.map(p => [p.s, p.by, p.short]), [['XUSDT', 'KURUL', true]]);
  assert.ok(k.J.some(x => x.k === 'ANLIK_JEV_IZIN' && x.p.by === 'KURUL'));
  const n = lane({ jevPreauth: async () => ({ ok: false, called: true, reason: 'X' }), committeePreauth: async () => ({ ok: false, reason: 'KURUL_TOO_FEW_VOTES' }) });
  book(n.t, n.box, 100); await n.t.jevRound(); assert.equal(n.l.status().jev.permits.length, 0); assert.equal(n.l.status().jev.kurulFail, 1);
});
test('R2544.199 kurul oyları coin başına çoğunlukla birleşir; eşitlik = NONE; poll yolu (sağlık kaydı bozulmaz)', async () => {
  const sv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const a = sv.indexOf("const ANLIK_CHOICES="), b = sv.indexOf('const anlik=createAnlikLane(');
  assert.ok(a > 0 && b > a); assert.match(sv.slice(a, b), /deskCommittee\.poll\(\{/);
  const votes = [{ ok: true, vote: { permits: { AUSDT: 'LONG_OK', BUSDT: 'SHORT_OK' } } }, { ok: true, vote: { permits: { AUSDT: 'LONG_OK', BUSDT: 'NONE' } } }, { ok: true, vote: { permits: { AUSDT: 'NONE' } } }];
  const ctx = { deskCommittee: { poll: async () => ({ ok: true, votes }) }, JSON, String, Object, Array, Promise };
  vm.createContext(ctx); vm.runInContext(sv.slice(a, b) + ';this.f=anlikCommitteePreauth;', ctx);
  const r = await ctx.f({ coins: [{ s: 'AUSDT' }, { s: 'BUSDT' }] });
  assert.equal(r.ok, true); assert.equal(r.perms.AUSDT.choice, 'LONG_OK'); assert.equal(r.perms.BUSDT.choice, 'NONE', '1-1 eşitlik = NONE');
});
test('R2544.199 gerçek borsa akışına abonelik: işlem akışıyla birlikte tasfiye akışı (!forceOrder@arr)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'anlik-hat.js'), 'utf8');
  assert.match(src, /'!forceOrder@arr'\]/); assert.match(src, /else if \(d && d\.e === 'forceOrder'\) onForce\(d, clock\(\)\)/);
  assert.deepEqual(A.GATES, ['KURAL', 'GOXEL', 'JEV', 'JEV_GOXEL', 'KARNE', 'JEV_KARNE']);
});
