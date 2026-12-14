'use strict';
// R2544.309 GELECEK SİMÜLASYONU: canlı durumdan ileriye doğru yol üretimi; tahmin önce yazılır, gerçek 5 dk mumla sonra puanlanır.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const g = require('../gelecek-sim');
const sp = require('../spartacus');

const SIGMA = 0.002 / Math.sqrt(60); // 20 bps / dk

test('kapalı biçim ile simülasyon uyumlu (itişsiz ve itişli, adım içi köprü düzeltmesi dahil)', () => {
  const kapali0 = g.ilkGecisOlasiligi(Math.log(0.99), Math.log(1.02), 0, SIGMA);
  const sim0 = g.simulate({ px: 1, sigma: SIGMA, mu0: 0, tauSec: Infinity, plans: [{ side: 'LONG', stopPx: 0.99, targetPx: 1.02 }], n: 3000, horizonSec: 48 * 3600, seed: 11 });
  assert.ok(Math.abs(sim0.plans[0].pHedef - kapali0) < 0.03, `itişsiz ${sim0.plans[0].pHedef} vs ${kapali0}`);
  const m = 0.3 * SIGMA * SIGMA / 0.01;
  const kapali1 = g.ilkGecisOlasiligi(Math.log(0.99), Math.log(1.01), m, SIGMA);
  const sim1 = g.simulate({ px: 1, sigma: SIGMA, mu0: m, tauSec: Infinity, plans: [{ side: 'LONG', stopPx: 0.99, targetPx: 1.01 }], n: 3000, horizonSec: 48 * 3600, seed: 12 });
  assert.ok(Math.abs(sim1.plans[0].pHedef - kapali1) < 0.03, `itişli ${sim1.plans[0].pHedef} vs ${kapali1}`);
  assert.ok(kapali1 > 0.6);
  // Simetrik 1R, itişsiz: iki yön yazı-tura
  const s = g.simulate({ px: 1, sigma: SIGMA, plans: [{ side: 'LONG', stopPx: 0.99, targetPx: 1.01 }, { side: 'SHORT', stopPx: 1.01, targetPx: 0.99 }], n: 3000, horizonSec: 24 * 3600, seed: 13 });
  for (const p of s.plans) assert.ok(Math.abs(p.pHedef - 0.5) < 0.04, `${p.side} ${p.pHedef}`);
});

test('likidite avı: üstte short tasfiye kümesi SHORT 1R olasılığını düşürür, LONG\'u yükseltir; alttaki tersini yapar', () => {
  const base = { px: 1, sigma: SIGMA, plans: [{ side: 'SHORT', stopPx: 1.01, targetPx: 0.99 }, { side: 'LONG', stopPx: 0.99, targetPx: 1.01 }], n: 2000, seed: 5 };
  const by = r => Object.fromEntries(r.plans.map(p => [p.side, p.pHedef]));
  const yok = by(g.simulate(base));
  const ust = g.simulate({ ...base, levels: [{ p: 1.005, w: 1 }] });
  const alt = g.simulate({ ...base, levels: [{ p: 0.995, w: 1 }] });
  assert.ok(by(ust).SHORT < yok.SHORT - 0.04, `üst av SHORT ${by(ust).SHORT} vs ${yok.SHORT}`);
  assert.ok(by(ust).LONG > yok.LONG + 0.04);
  assert.ok(by(alt).LONG < yok.LONG - 0.04);
  assert.ok(by(alt).SHORT > yok.SHORT + 0.04);
  assert.ok(ust.ilkAvUstPct > 10 && ust.ilkAvAltPct === 0);
  // Uzak (stop dışı) seviyenin etkisi yakın seviyeden küçüktür
  const uzak = by(g.simulate({ ...base, levels: [{ p: 1.015, w: 1 }] }));
  assert.ok(uzak.SHORT > by(ust).SHORT);
  // Ağırlık: eşit tepe (0,7) tasfiye kümesinden (1) zayıf
  const eqh = by(g.simulate({ ...base, levels: [{ p: 1.005, w: 0.7 }] }));
  assert.ok(eqh.SHORT > by(ust).SHORT && eqh.SHORT < yok.SHORT);
});

test('EV ve başabaş: komisyon dar stopta daha çok R yer', () => {
  const r = g.simulate({ px: 1, sigma: SIGMA, plans: [{ side: 'LONG', stopPx: 0.997, targetPx: 1.003 }, { side: 'SHORT', stopPx: 1.02, targetPx: 0.98 }], n: 400, seed: 3 });
  const L = r.plans.find(p => p.side === 'LONG'), S = r.plans.find(p => p.side === 'SHORT');
  assert.equal(L.basabasP, 0.7); // (1 + 0,0012/0,003)/2
  assert.equal(S.basabasP, 0.53);
  assert.ok(Math.abs(L.pHedef + L.pStop + L.pAcik - 1) < 1e-9);
});

test('σ: Parkinson, yalnız kapanmış mum; ham Binance dizisi de okunur; az mumda 5 dk; veri yoksa null', () => {
  const now = 10_000_000;
  const k = Array.from({ length: 30 }, (_, i) => ({ closeTime: now - 1 - (30 - i) * 60000, high: 1.002, low: 1 }));
  const s1 = g.sigmaFromFrames({ '1m': k }, now);
  assert.equal(s1.kaynak, '1m');
  const beklenen = Math.sqrt(Math.log(1.002) ** 2 / (4 * Math.LN2) / 60);
  assert.ok(Math.abs(s1.sigma - beklenen) < 1e-12);
  const acik = [...k, { closeTime: now + 30000, high: 2, low: 0.5 }];
  assert.ok(Math.abs(g.sigmaFromFrames({ '1m': acik }, now).sigma - beklenen) < 1e-12, 'açık mum sayılmaz');
  const ham = k.map(c => [c.closeTime - 59999, '1', String(c.high), String(c.low), '1', '0', c.closeTime]);
  assert.ok(Math.abs(g.sigmaFromFrames({ '1m': ham }, now).sigma - beklenen) < 1e-12);
  const k5 = Array.from({ length: 12 }, (_, i) => ({ closeTime: now - 1 - (12 - i) * 300000, high: 1.004, low: 1 }));
  assert.equal(g.sigmaFromFrames({ '1m': k.slice(0, 5), '5m': k5 }, now).kaynak, '5m');
  assert.equal(g.sigmaFromFrames({}, now), null);
  assert.equal(g.sigmaFromFrames(null, now), null);
});

test('itiş: Kyle λ × net akış; emilimde (akış alış, fiyat düşüş) sıfır; geçersiz pencerede sıfır; finite(null) tuzağı yok', () => {
  const w = (d30, d120, mv, extra = {}) => ({ windows: { '30s': { deltaQuote: d30, ...extra }, '120s': { deltaQuote: d120, priceMoveBps: mv, ...extra } } });
  const up = g.driftFromFlow(w(30000, 100000, 10), SIGMA);
  assert.ok(up.mu0 > 0);
  assert.equal(g.driftFromFlow(w(30000, 100000, -10), SIGMA).mu0, 0, 'emilim');
  assert.ok(g.driftFromFlow(w(-30000, -100000, -10), SIGMA).mu0 < 0);
  assert.equal(g.driftFromFlow(w(30000, 100000, 10, { valid: false }), SIGMA).mu0, 0);
  assert.equal(g.driftFromFlow(w(null, null, null), SIGMA).neden, 'AKIS_YOK');
  assert.equal(g.driftFromFlow(null, SIGMA).mu0, 0);
  // deltaQuote yoksa alış − satış
  const bq = { windows: { '30s': { buyQuote: 50000, sellQuote: 20000 }, '120s': { buyQuote: 150000, sellQuote: 50000, priceMoveBps: 10 } } };
  assert.ok(Math.abs(g.driftFromFlow(bq, SIGMA).mu0 - up.mu0) < 1e-15);
  // Tavan: aşırı akışta itiş 2σ√τ toplam hareketi geçmez
  const asiri = g.driftFromFlow(w(1e12, 1e6, 500), SIGMA);
  assert.ok(Math.abs(asiri.mu0 * g.SIM.tauSec) <= 2 * SIGMA * Math.sqrt(g.SIM.tauSec) + 1e-15);
});

test('seviye ağırlığı ve seviye seçimi', () => {
  assert.equal(g.levelWeight('LIQ_SHORTS'), 1);
  assert.equal(g.levelWeight('1h:EQH'), 0.7);
  assert.equal(g.levelWeight('PDH'), 0.5);
  assert.equal(g.levelWeight('FVG'), 0.25);
  assert.equal(g.levelWeight('LIQ_SHORTS+EQH+PDH'), 1.5);
  assert.equal(g.levelWeight(null), 0.25);
  const L = g.levelsFromMap({ above: [{ p: 1.01, k: 'LIQ_SHORTS' }, { p: 0.99, k: 'X' }], below: [{ p: 0.98, k: 'EQL' }, { p: null }] }, 1);
  assert.deepEqual(L.map(l => [l.p, l.w]), [[1.01, 1], [0.99, 0.25], [0.98, 0.7]]);
});

test('ajan: aynı girdi aynı tahmin (tohum), 1R hedef = giriş ± |giriş − stop|, veri yoksa susar; hız sınırı', () => {
  const now = 10_000_000;
  const k = Array.from({ length: 30 }, (_, i) => ({ closeTime: now - 1 - (30 - i) * 60000, high: 1.003, low: 1 }));
  const inp = { sym: 'XUSDT', px: 1, now, frames: { '1m': k }, plans: [{ side: 'LONG', px: 1, stopPx: 0.99 }, { side: 'SHORT', px: 1, stopPx: 1.01 }],
    flow: { windows: { '30s': { deltaQuote: 20000 }, '120s': { deltaQuote: 60000, priceMoveBps: 8 } } },
    levelMap: { above: [{ p: 1.006, k: 'LIQ_SHORTS' }], below: [{ p: 0.97, k: 'PDL' }] } };
  const t0 = Date.now();
  const a = g.gelecekAjani(inp), b = g.gelecekAjani(inp);
  const ms = (Date.now() - t0) / 2;
  assert.deepEqual(a, b);
  assert.ok(a.LONG > a.SHORT, `üstte av + alış itişi: LONG ${a.LONG} SHORT ${a.SHORT}`);
  assert.equal(a.detay.planlar.find(p => p.side === 'LONG').hedefR, 1);
  assert.equal(a.detay.seviye.ust[0].w, 1);
  assert.ok(ms < 400, `simülasyon ${ms} ms`);
  assert.equal(g.gelecekAjani({ ...inp, frames: {} }), null);
  assert.equal(g.gelecekAjani({ ...inp, plans: [{ side: 'LONG', px: 1, stopPx: null }] }), null);
});

function harness(now) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r309-'));
  sp.writeConfig(root, { commanderScan: true, test: true, live: false, committeeEnabled: false, gelecekCanli: false }); // R2544.311: varsayılan CANLI; bu testler eski otomatik terfi kuralını sınar
  const s = sp.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null,
    transport: { async _fetchJson() { return {}; } }
  });
  return { root, s };
}
const bars = (from, n, fn) => Array.from({ length: n }, (_, i) => { const o = from + i * 300000; return { openTime: o, closeTime: o + 299999, ...fn(i) }; });

test('karne: tahmin önce satıra yazılır, gerçek mumla kapanınca GELECEK karnesi ve LİDER puanlar; dosyaya kalır', () => {
  const t0 = 1_800_000_000_000 - (1_800_000_000_000 % 300000); // 5 dk hizalı
  const now = { t: t0 + 60000 };
  const { root, s } = harness(now);
  const { alphaStore, gelecekStatus } = s._test;
  const plans = [{ side: 'LONG', px: 100, stopPx: 99 }, { side: 'SHORT', px: 100, stopPx: 101 }];
  assert.equal(alphaStore.recordForecasts({ sym: 'AUSDT', closedAt: t0, packedAt: now.t, plans, forecasts: { LONG: 0.5, SHORT: 0.5 }, agents: { LONG: { JEV: 0.5 }, SHORT: { JEV: 0.5 } } }), 2);
  // Simülasyon tahmini sonuçtan ÖNCE yazılır; ikinci kez yazılamaz
  assert.equal(alphaStore.addAgentP('AUSDT', t0, 'GELECEK', { LONG: 0.7, SHORT: 0.3 }, now.t), 2);
  assert.equal(alphaStore.addAgentP('AUSDT', t0, 'GELECEK', { LONG: 0.1, SHORT: 0.9 }, now.t), 0);
  // Gerçek: fiyat 101'e çıkar → LONG HEDEF, SHORT STOP
  now.t = t0 + 3600e3;
  alphaStore.resolveWithBars('AUSDT', bars(t0, 6, i => (i < 2 ? { high: 100.2, low: 99.8 } : { high: 101.2, low: 100.1 })));
  const st = gelecekStatus();
  assert.equal(st.LONG.n, 1); assert.equal(st.LONG.isabetPct, 100); assert.equal(st.LONG.guclu.n, 1);
  assert.equal(st.SHORT.n, 1); assert.equal(st.SHORT.isabetPct, 0); assert.equal(st.SHORT.zayif.n, 1);
  assert.ok(Math.abs(st.LONG.brier - 0.09) < 1e-9);
  assert.equal(st.terfi.terfi, false, '30 sonuçtan önce terfi yok');
  const lid = s._test.lider.status().ajanlar.find(a => a.id === 'GELECEK');
  assert.equal(lid.n, 2);
  const dosya = JSON.parse(fs.readFileSync(path.join(root, 'data', 'spartacus', 'gelecek-sim-karne.json'), 'utf8'));
  assert.equal(dosya.LONG.n, 1); assert.equal(dosya.version, 'R2544.309');
  // Yeniden başlatmada karne kaybolmaz
  const s2 = sp.createSpartacus({ root, dataDir: path.join(root, 'data'), clock: () => now.t, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }), fetchUniverse: async () => [], fetchFrames: async () => ({}), fetchBook: async () => null, transport: { async _fetchJson() { return {}; } } });
  assert.equal(s2._test.gelecekStatus().LONG.n, 1);
  // GELECEK yazmamış satır karneyi bozmaz
  assert.equal(s._test.gelecekKarneIsle({ side: 'LONG', hit1R: true, agentP: { JEV: 0.4 } }), false);
  assert.equal(s._test.gelecekKarneIsle({ side: 'LONG', hit1R: true, agentP: { GELECEK: null } }), false);
});

test('otomatik terfi: ≥ 30 sonuçta Brier JEV\'den ve TABAN\'dan düşükse kanıta girer, değilse girmez', () => {
  const now = { t: 1_800_000_000_000 };
  const { s } = harness(now);
  const { lider, gelecekTerfi } = s._test;
  for (let i = 0; i < 29; i++) lider.update({ GELECEK: 0.8, JEV: 0.5, TABAN: 0.45 }, 1);
  now.t += 61e3;
  assert.equal(gelecekTerfi().terfi, false);
  lider.update({ GELECEK: 0.8, JEV: 0.5, TABAN: 0.45 }, 1);
  now.t += 61e3;
  const t = gelecekTerfi();
  assert.equal(t.terfi, true); assert.equal(t.n, 30); assert.ok(t.brier < t.jevBrier);
  // Karnesi bozulursa kendiliğinden düşer
  for (let i = 0; i < 60; i++) lider.update({ GELECEK: 0.9, JEV: 0.5, TABAN: 0.45 }, 0);
  now.t += 61e3;
  assert.equal(gelecekTerfi().terfi, false);
});

test('kurulum listeleri yeni modülü içerir (yoksa çekirdek açılmaz)', () => {
  const deploy = fs.readFileSync(path.join(__dirname, '..', 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8');
  const manage = fs.readFileSync(path.join(__dirname, '..', 'manage.ps1'), 'utf8');
  assert.ok(deploy.includes("'gelecek-sim.js'"));
  assert.ok(manage.includes("'gelecek-sim.js'"));
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(src.includes("require('./gelecek-sim')"));
  // Karar yolu: terfiden önce JEV öncesi kanıta girmez, tahmin JEV'den sonra setImmediate ile yazılır
  assert.ok(/if \(gelecekTerfi\(\)\?\.terfi\)/.test(src));
  assert.ok(/setImmediate\(\(\) => \{ try \{ const g = gelecekAjani\(simIn\)/.test(src));
});
