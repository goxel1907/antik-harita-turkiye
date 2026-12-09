'use strict';
// R2544.285 LİDER (kullanıcı 11.11 + 09.12: "modeller bir sonraki hamleyi kendileri tahmin eder; sistem her tahmini gerçekleşenle
// karşılaştırır, doğru görene söz verir, yanılandan alır; otonom" / "tamam bunu da yap").
// Yöntem: uzman tavsiyesiyle tahmin (Hedge / üstel ağırlıklar) + uyuyan uzmanlar + Fixed Share (piyasa yön değiştirince ağırlık toparlanır).
// Her ajan, incelenen coin için "+1R stoptan önce gelir mi" olasılığı yazar (LONG ve SHORT ayrı). Sonuç gerçek 5 dk mumlarla
// kendiliğinden kapanır (spartacus-shadow-p1r). Kayıp = Brier (p - y)^2. Sabitler önceden sabit: ETA 2, ALPHA 0,02, ısınma 30 tur.
// LİDER emir vermez ve hiçbir girişi engellemez (kural 0.11): birleşik tahmin JEV'e kanıt olarak gider; karar yetkisi kullanıcı onayıyla.
const fs = require('fs'), path = require('path');
const LIDER = Object.freeze({ eta: 2, alpha: 0.02, warmRounds: 30, recentMax: 40 });
const finite = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const r4 = v => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);
const clampP = p => Math.min(0.99, Math.max(0.01, p));

// SEPET sırası → olasılık (önceden sabit eşleme): kendi AL seçimi 0,60, SAT seçimi 0,40; seçmediyse sıraya göre 0,60 … 0,40 doğrusal
function sepetToP(op) {
  if (!op) return null;
  let pl = null;
  if (op.pick === 'LONG') pl = 0.6; else if (op.pick === 'SHORT') pl = 0.4;
  else if (finite(op.rank) !== null && finite(op.of) > 1) pl = 0.6 - 0.2 * ((op.rank - 1) / (op.of - 1));
  if (pl === null) return null;
  return { LONG: r4(pl), SHORT: r4(1 - pl) };
}

// R2544.286 FONLAMA SAATİ ajanı (kaynak: fonlama ödeme saatlerinde bilgili işlem ve fiyat farkı artıyor — afajof.org/management/viewp.php?n=169764;
// R2544.266 gözlemi: ödeme sonrası boşaltma). Hipotezdir; LİDER karnesi ölçer. Sabitler önceden sabit:
// pencere: sonraki ödemeye ≤30 dk ya da 00/08/16 UTC ödemesinden sonra ≤30 dk; |fonlama| ≥ %0,01; ödeyen taraf p = 0,5 − k, alan taraf 0,5 + k,
// k = min(0,10; 0,05 × |fonlama %| / 0,05). Pencere dışında ya da fonlama küçükse ajan susar (null) — uyuyan uzman.
const FONLAMA = Object.freeze({ windowMin: 30, minAbsPct: 0.01, kPer005: 0.05, kMax: 0.10 });
function fonlamaToP({ now = Date.now(), deriv = null } = {}) {
  const f = finite(deriv?.funding?.ratePct);
  if (f === null || Math.abs(f) < FONLAMA.minAbsPct || !(now > 1.5e12)) return null;
  const t = finite(deriv?.funding?.time), H8 = 8 * 3600e3, W = FONLAMA.windowMin * 60e3;
  const nextAt = t !== null && t > now && t - now <= H8 ? t : Math.ceil(now / H8) * H8;
  const toNext = nextAt - now, sinceStd = now - Math.floor(now / H8) * H8;
  const pencere = toNext <= W ? 'ODEME_ONCESI' : (sinceStd <= W ? 'ODEME_SONRASI' : null);
  if (!pencere) return null;
  const k = Math.min(FONLAMA.kMax, FONLAMA.kPer005 * Math.abs(f) / 0.05);
  const payer = f > 0 ? 'LONG' : 'SHORT';
  const out = { LONG: r4(payer === 'LONG' ? 0.5 - k : 0.5 + k), SHORT: r4(payer === 'SHORT' ? 0.5 - k : 0.5 + k) };
  return { ...out, pencere, fonlamaPct: f, dkSonraki: Math.round(toNext / 60e3), dkSonra: Math.round(sinceStd / 60e3) };
}

function createLider({ dataDir = null, clock = () => Date.now() } = {}) {
  const file = dataDir ? path.join(dataDir, 'spartacus', 'spartacus-lider.json') : null;
  let st = { w: {}, n: {}, loss: {}, hits: {}, rounds: 0, comb: { n: 0, loss: 0 }, recent: [] };
  if (file) { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j.w === 'object') st = { ...st, ...j }; } catch {} }
  const save = () => { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(st)); fs.renameSync(file + '.tmp', file); } catch {} };
  const ids = () => Object.keys(st.w);
  function ensure(id) {
    if (st.w[id] !== undefined) return;
    const k = ids(), mean = k.length ? k.reduce((a, x) => a + st.w[x], 0) / k.length : 1;
    st.w[id] = mean; st.n[id] = 0; st.loss[id] = 0; st.hits[id] = 0; normalize();
  }
  function normalize() { const k = ids(), s = k.reduce((a, x) => a + st.w[x], 0); if (s > 0) for (const x of k) st.w[x] /= s; }
  const awakeOf = agentP => Object.entries(agentP || {}).map(([id, p]) => [id, finite(p)]).filter(([, p]) => p !== null).map(([id, p]) => [id, clampP(p)]);
  // birleşik tahmin: yalnız söz alan (uyanık) ajanlar, ağırlıklarıyla; bilinmeyen ajan ortalama ağırlıkla başlar
  function forecast(agentP) {
    const aw = awakeOf(agentP); if (!aw.length) return null;
    const k = ids(), mean = k.length ? k.reduce((a, x) => a + st.w[x], 0) / k.length : 1;
    let sw = 0, sp = 0; for (const [id, p] of aw) { const w = st.w[id] ?? mean; sw += w; sp += w * p; }
    return sw > 0 ? r4(sp / sw) : null;
  }
  function update(agentP, y, meta = {}) {
    const aw = awakeOf(agentP); if (!aw.length || (y !== 0 && y !== 1)) return null;
    const comb = forecast(agentP);
    for (const [id] of aw) ensure(id);
    const before = aw.reduce((a, [id]) => a + st.w[id], 0);
    for (const [id, p] of aw) { const l = (p - y) ** 2; st.w[id] *= Math.exp(-LIDER.eta * l); st.n[id]++; st.loss[id] += l; if ((p >= 0.5) === (y === 1)) st.hits[id]++; }
    const after = aw.reduce((a, [id]) => a + st.w[id], 0);
    if (after > 0) for (const [id] of aw) st.w[id] *= before / after; // uyuyan uzmanlar: söz almayanın payı değişmez
    const k = ids(), mean = k.reduce((a, x) => a + st.w[x], 0) / k.length;
    for (const x of k) st.w[x] = (1 - LIDER.alpha) * st.w[x] + LIDER.alpha * mean; // Fixed Share
    normalize();
    st.rounds++; if (comb !== null) { st.comb.n++; st.comb.loss += (comb - y) ** 2; }
    st.recent.unshift({ at: new Date(clock()).toISOString(), sym: meta.sym || null, side: meta.side || null, y, comb, p: Object.fromEntries(aw) });
    if (st.recent.length > LIDER.recentMax) st.recent.length = LIDER.recentMax;
    save(); return { comb, y };
  }
  function weights() { return Object.fromEntries(ids().map(x => [x, r4(st.w[x])])); }
  function status() {
    const table = ids().map(id => ({ id, w: r4(st.w[id]), n: st.n[id] || 0, brier: st.n[id] ? r4(st.loss[id] / st.n[id]) : null, isabetPct: st.n[id] ? Math.round(100 * st.hits[id] / st.n[id]) : null }))
      .sort((a, b) => b.w - a.w);
    return { surum: 'R2544.285-LIDER', yontem: 'Hedge + uyuyan uzmanlar + Fixed Share (Brier)', sabitler: LIDER, tur: st.rounds, isindi: st.rounds >= LIDER.warmRounds,
      birlesikBrier: st.comb.n ? r4(st.comb.loss / st.comb.n) : null, birlesikN: st.comb.n, ajanlar: table, son: st.recent.slice(0, 10) };
  }
  function forJev() {
    const s = status();
    return { rounds: s.tur, warm: s.isindi, weights: Object.fromEntries(s.ajanlar.slice(0, 6).map(a => [a.id, a.w])), brier: Object.fromEntries(s.ajanlar.slice(0, 6).filter(a => a.n).map(a => [a.id, a.brier])) };
  }
  return { forecast, update, weights, status, forJev, isWarm: () => st.rounds >= LIDER.warmRounds };
}
module.exports = { createLider, sepetToP, fonlamaToP, FONLAMA, LIDER };
