'use strict';
// R2544.285 LİDER: doğru bilen ajana söz (Hedge + uyuyan uzmanlar + Fixed Share, Brier kaybı)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { createLider, sepetToP, LIDER } = require('../spartacus-lider');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lider285-'));

test('R285 LİDER sabitleri önceden sabit: ETA 2, ALPHA 0,02, ısınma 30', () => {
  assert.equal(LIDER.eta, 2); assert.equal(LIDER.alpha, 0.02); assert.equal(LIDER.warmRounds, 30);
});

test('R285 LİDER doğru bilen ajanın ağırlığı artar, yanılanınki düşer; birleşik tahmin doğruya kayar', () => {
  const l = createLider({});
  for (let i = 0; i < 40; i++) {
    const y = i % 3 === 0 ? 0 : 1;              // gerçek: çoğunlukla +1R geldi
    l.update({ BILEN: y ? 0.8 : 0.2, BILMEYEN: y ? 0.2 : 0.8 }, y, { sym: 'XUSDT', side: 'LONG' });
  }
  const w = l.weights();
  assert.ok(w.BILEN > 0.9, 'bilen ağırlık ' + w.BILEN);
  assert.ok(w.BILMEYEN > 0, 'Fixed Share: yanılan sıfıra inmez (piyasa dönerse toparlanır)');
  const f = l.forecast({ BILEN: 0.8, BILMEYEN: 0.2 });
  assert.ok(f > 0.7, 'birleşik ' + f);
  const st = l.status();
  assert.equal(st.tur, 40); assert.equal(st.isindi, true);
  assert.equal(st.ajanlar[0].id, 'BILEN');
  assert.ok(st.birlesikBrier < 0.1);
});

test('R285 LİDER piyasa yön değiştirince eski yanılan yeniden söz alır (Fixed Share)', () => {
  const l = createLider({});
  for (let i = 0; i < 30; i++) l.update({ A: 0.8, B: 0.2 }, 1);
  const wB1 = l.weights().B;
  for (let i = 0; i < 30; i++) l.update({ A: 0.8, B: 0.2 }, 0);
  assert.ok(l.weights().B > 0.9, 'B toparlandı ' + l.weights().B + ' (önce ' + wB1 + ')');
});

test('R285 LİDER uyuyan uzman: söz almayan ajanın ağırlığı o turdan etkilenmez', () => {
  const l = createLider({});
  l.update({ A: 0.5, B: 0.5, C: 0.5 }, 1);
  const c0 = l.weights().C;
  for (let i = 0; i < 10; i++) l.update({ A: 0.9, B: 0.1 }, 1);
  const w = l.weights();
  assert.ok(w.A > w.B);
  assert.ok(Math.abs(w.C - c0) < 0.05, 'C uyudu ' + c0 + ' → ' + w.C);
});

test('R285 LİDER kalıcı: dosyaya yazar, yeniden açılınca karne sürer; bozuk girdi yok sayılır', () => {
  const d = tmp();
  const a = createLider({ dataDir: d });
  a.update({ JEV: 0.7, TABAN: 0.4 }, 1);
  assert.equal(a.update({}, 1), null);
  assert.equal(a.update({ JEV: 0.6 }, 2), null);
  assert.equal(a.forecast({ JEV: 'x' }), null);
  const b = createLider({ dataDir: d });
  assert.equal(b.status().tur, 1);
  assert.ok(fs.existsSync(path.join(d, 'spartacus', 'spartacus-lider.json')));
});

test('R285 SEPET sırası olasılığa önceden sabit eşlemeyle çevrilir', () => {
  assert.deepEqual(sepetToP({ pick: 'LONG' }), { LONG: 0.6, SHORT: 0.4 });
  assert.deepEqual(sepetToP({ pick: 'SHORT' }), { LONG: 0.4, SHORT: 0.6 });
  assert.deepEqual(sepetToP({ pick: null, rank: 1, of: 11 }), { LONG: 0.6, SHORT: 0.4 });
  assert.deepEqual(sepetToP({ pick: null, rank: 11, of: 11 }), { LONG: 0.4, SHORT: 0.6 });
  assert.equal(sepetToP(null), null);
});

test('R285 SPARTACUS bağlantısı: LİDER kanıt olarak JEV paketinde, engel değil; karne ve kapanış kaydında', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /require\('\.\/spartacus-lider'\)/);
  assert.match(src, /lider:liderEvidence[,}]/); // R2544.289: ardından STOP karnesi gelebilir
  assert.match(src, /agents: liderAgents/);
  assert.match(src, /onResolve: row => \{ if \(row && row\.agentP\) lider\.update/);
  assert.match(src, /byLider: groupBy/);
  assert.match(src, /lider: l\.lider \|\| null/);
  assert.match(src, /if \(liderSnap\) cand\.lider/);
  // LİDER hiçbir girişi engellemez: birleşik olasılığa bakan bir block/return yok
  assert.doesNotMatch(src, /liderSnap[^\n]*(block\(|return false)/);
  assert.doesNotMatch(src, /p1RBirlesik[^\n]*(block\(|return false)/);
  const jevSrc = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.match(jevSrc, /agents\.lider/);
});

test('R285 gölge tahmin deposu: ajan tahminleri kaydedilir, gerçek mumla kapanınca LİDER güncellenir', () => {
  const sp = require('../spartacus');
  assert.equal(typeof sp.createShadowAndRegretStore, 'function', 'depo dışa açık olmalı');
  const seen = [];
  const st = sp.createShadowAndRegretStore({ onResolve: r => seen.push(r) });
  const t0 = Date.UTC(2026, 11, 9, 10, 0, 0);
  st.recordForecasts({ sym: 'AUSDT', closedAt: t0, packedAt: t0, plans: [{ side: 'LONG', px: 100, stopPx: 99 }, { side: 'SHORT', px: 100, stopPx: 101 }],
    forecasts: { LONG: 0.6, SHORT: 0.4 }, agents: { LONG: { JEV: 0.6, SEPET: 0.6 }, SHORT: { JEV: 0.4 } } });
  st.resolveWithBars('AUSDT', [{ openTime: t0, closeTime: t0 + 300e3 - 1, open: 100, high: 101.2, low: 99.6, close: 101 }]);
  assert.equal(seen.length, 2);
  const L = seen.find(r => r.side === 'LONG');
  assert.equal(L.hit1R, true); assert.deepEqual(L.agentP, { JEV: 0.6, SEPET: 0.6 });
  assert.equal(seen.find(r => r.side === 'SHORT').hit1R, false);
});

test('R285 yeni dosya kurulum listelerinde (yoksa çekirdek açılmaz)', () => {
  const deploy = fs.readFileSync(path.join(__dirname, '..', 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8');
  const manage = fs.readFileSync(path.join(__dirname, '..', 'manage.ps1'), 'utf8');
  assert.ok(deploy.includes("'spartacus-lider.js'"));
  assert.ok(manage.includes("'spartacus-lider.js'"));
});
