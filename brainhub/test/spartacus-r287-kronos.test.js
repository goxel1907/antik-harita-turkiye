'use strict';
// R2544.287 KRONOS ajanı: yerel yan servis; kurulu değilse susar; JEV'i ve girişi beklemez; sonucu LİDER gölge satırına eklenir
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { createKronosAjan, KRONOS_SURUM, KRONOS_PY } = require('../kronos-ajan');

test('R287 sabitler önceden sabit: 32 yol, 24 mum, bağlam 128, T 1, top_p 0,9; ağa çıkmaz', () => {
  assert.equal(KRONOS_SURUM, 'R2544.287-KRONOS');
  assert.match(KRONOS_PY, /SABIT = \{'yol': 32, 'mum': 24, 'T': 1\.0, 'top_p': 0\.9, 'baglam': 128, 'thread': 6, 'enAzMum': 100\}/);
  assert.match(KRONOS_PY, /HF_HUB_OFFLINE', '1'/);
  assert.match(KRONOS_PY, /HTTPServer\(\('127\.0\.0\.1'/);
  assert.match(KRONOS_PY, /p = \(isabet \+ 0,5\) \/ \(N \+ 1\)|round\(\(hit \+ 0\.5\) \/ \(len\(paths\) \+ 1\), 4\)/);
});

test('R287 varsayılan klasör C:\JEV-Brain\kronos (ters bölü kaybolmaz); kurulum gerçekten algılanır', () => {
  const k = createKronosAjan();
  assert.equal(k.durum().kok, path.resolve('C:/JEV-Brain/kronos'));
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'kronos-ajan.js'), 'utf8'), /kok = 'C:[^/]/);
});

test('R287 kurulu değilse susar: servis başlatılmaz, null döner', async () => {
  let spawned = 0;
  const k = createKronosAjan({ aktif: true, kuruluFn: () => false, spawnFn: () => { spawned++; }, getJson: async () => null, postJson: async () => null });
  assert.equal(await k.tahmin({ sym: 'AUSDT', bars: [], plans: {} }), null);
  assert.equal(spawned, 0);
  assert.equal(k.durum().hata, 'KURULU_DEGIL');
  assert.equal(k.durum().kurulu, false);
});

test('R287 servis açıkken tahmin döner; mumu kendisi getirir; plan fiyatları gider', async () => {
  const sent = [];
  const k = createKronosAjan({ aktif: true, kuruluFn: () => true, spawnFn: () => { throw new Error('olmamalı'); },
    getJson: async () => ({ ok: true, surum: KRONOS_SURUM }),
    postJson: async (yol, body) => { sent.push({ yol, body }); return { ok: true, ms: 12000, LONG: 0.41, SHORT: 0.33 }; },
    fetchBars: async sym => (assert.equal(sym, 'AUSDT'), Array.from({ length: 128 }, (_, i) => ({ openTime: i * 300e3, open: 1, high: 1.1, low: 0.9, close: 1, volume: 5, quoteVolume: 5 }))) });
  const r = await k.tahmin({ sym: 'AUSDT', plans: { LONG: { px: 1, stopPx: 0.99 } } });
  assert.deepEqual(r, { LONG: 0.41, SHORT: 0.33, ms: 12000 });
  assert.equal(sent[0].yol, '/tahmin'); assert.equal(sent[0].body.bars.length, 128); assert.deepEqual(sent[0].body.plans.LONG, { px: 1, stopPx: 0.99 });
  assert.equal(k.durum().sayac.ok, 1);
});

test('R287 aynı anda tek istek: meşgulken gelen aday atlanır (kuyruk birikmez)', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const k = createKronosAjan({ aktif: true, kuruluFn: () => true, getJson: async () => ({ ok: true, surum: KRONOS_SURUM }),
    postJson: async () => { await gate; return { ok: true, ms: 1, LONG: 0.5, SHORT: 0.5 }; }, fetchBars: async () => [] });
  const a = k.tahmin({ sym: 'AUSDT' });
  await new Promise(r => setImmediate(r));
  assert.equal(await k.tahmin({ sym: 'BUSDT' }), null);
  release(); assert.ok(await a);
  assert.equal(k.durum().sayac.atlandi, 1);
});

test('R287 servis yoksa gömülü Python yazılır ve yerel servis başlatılır; eski sürüm kapatılır', async () => {
  const kok = fs.mkdtempSync(path.join(os.tmpdir(), 'kronos-'));
  const calls = [];
  const k = createKronosAjan({ aktif: true, kok, kuruluFn: () => true, getJson: async () => null, postJson: async () => null,
    spawnFn: (exe, args, opt) => { calls.push({ exe, args, opt }); return { on() {}, kill() {} }; } });
  assert.equal(await k.tahmin({ sym: 'AUSDT', bars: [] }), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, path.join(kok, 'venv', 'Scripts', 'python.exe'));
  assert.deepEqual(calls[0].args.slice(1), ['--kok', kok, '--port', '8796']);
  assert.equal(calls[0].opt.env.HF_HUB_OFFLINE, '1');
  assert.equal(fs.readFileSync(path.join(kok, 'kronos-ajan.py'), 'utf8'), KRONOS_PY);
  const kapat = [];
  const k2 = createKronosAjan({ aktif: true, kok, kuruluFn: () => true, getJson: async () => ({ ok: true, surum: 'R2544.286-ESKI' }), postJson: async yol => { kapat.push(yol); return { ok: true }; } });
  assert.equal(await k2.tahmin({ sym: 'AUSDT', bars: [] }), null);
  assert.deepEqual(kapat, ['/kapat']);
});

test('R287 gölge depo: KRONOS tahmini sonuç gelmeden satıra eklenir, sonuçlanmışa eklenmez; LİDER güncellemesine girer', () => {
  const sp = require('../spartacus');
  const seen = [];
  const st = sp.createShadowAndRegretStore({ onResolve: r => seen.push(r) });
  const t0 = Date.UTC(2026, 11, 9, 14, 0, 0);
  st.recordForecasts({ sym: 'AUSDT', closedAt: t0, packedAt: t0, plans: [{ side: 'LONG', px: 100, stopPx: 99 }, { side: 'SHORT', px: 100, stopPx: 101 }],
    forecasts: { LONG: 0.6, SHORT: 0.4 }, agents: { LONG: { JEV: 0.6 }, SHORT: { JEV: 0.4 } } });
  assert.equal(st.addAgentP('AUSDT', t0, 'KRONOS', { LONG: 0.7, SHORT: 0.2 }), 2);
  assert.equal(st.addAgentP('BUSDT', t0, 'KRONOS', { LONG: 0.7 }), 0, 'satır yoksa eklenmez');
  st.resolveWithBars('AUSDT', [{ openTime: t0, closeTime: t0 + 300e3 - 1, open: 100, high: 101.2, low: 99.6, close: 101 }]);
  assert.deepEqual(seen.find(r => r.side === 'LONG').agentP, { JEV: 0.6, KRONOS: 0.7 });
  assert.equal(st.addAgentP('AUSDT', t0, 'KRONOS', { LONG: 0.1 }), 0, 'sonuçlanmış satıra sonradan eklenmez');
});

test('R287 SPARTACUS bağlantısı: JEV ile aynı anda başlar, beklenmez; hiçbir kapıya bağlı değil; durum Office\'e gider', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  const iBas = src.indexOf('const kronosIs = kronosAjan'), iJev = src.indexOf('const jev = await available(jevCommander');
  assert.ok(iBas > 0 && iBas < iJev, 'Kronos JEV çağrısından önce (paralel) başlamalı');
  assert.match(src, /if \(kronosIs\) \{ const rowAt = packedAt; kronosIs\.then\(r => \{ if \(r\) alphaStore\.addAgentP\(sym, closedAt, 'KRONOS', r, rowAt\); \}\)/);
  assert.doesNotMatch(src, /await kronosIs/);
  assert.doesNotMatch(src, /kronos[^\n]*(block\(|return false)/i);
  assert.match(src, /kronos: kronosAjan && typeof kronosAjan\.durum === 'function' \? kronosAjan\.durum\(\) : null/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /kronosAjan:createKronosAjan\(\)/);
  const office = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(office, /🔮 KRONOS/);
});

test('R287 yeni dosya kurulum listelerinde (yoksa çekirdek açılmaz)', () => {
  const deploy = fs.readFileSync(path.join(__dirname, '..', 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8');
  const manage = fs.readFileSync(path.join(__dirname, '..', 'manage.ps1'), 'utf8');
  assert.ok(deploy.includes("'kronos-ajan.js'"));
  assert.ok(manage.includes("'kronos-ajan.js'"));
});
