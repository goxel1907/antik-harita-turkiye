'use strict';
// R2544.309 GELECEK SİMÜLASYONU ajanı (kullanıcı 14.12: "geçmiş verilere bakıyorsun; gelecek veriler belli değil, gelecek simülasyonu gerekir").
// Geçmiş işlem sonucu KULLANMAZ. Karar anındaki canlı durumdan önümüzdeki 4 saatin binlerce olası fiyat yolunu üretir ve her plan için
// "stoptan önce +1R hedefe gitme" olasılığını yazar. Tahmin önce yazılır; sonuç gerçek mumla sonra gelir; LİDER Brier ile puanlar.
//
// Model (log fiyat x, başlangıç 0):  dx = μ(t)·dt + σ·dW  +  likidite avı sıçramaları
//   σ      : son 30 kapanmış 1 dk mumdan Parkinson oynaklığı (yoksa son 12 adet 5 dk). Şu anki durumdur, kural sınaması değildir.
//   μ(t)   : akış itişi, μ0·e^(−t/τ). μ0 = λ·F; λ = 120 sn'de fiyatın akış yönündeki hareketi / net akış (Kyle 1985, bps/$),
//            F = son 30 sn net alış-satış ($/sn). Akış ile fiyat ters ise (emilim) λ = 0. τ = 90 sn (itiş hızla söner).
//   avlar  : her alınmamış seviye i (üstte short tasfiye / eşit tepe…, altta long tasfiye / eşit dip…) için av penceresi (Tₐ = 15 dk)
//            içinde avlanma olasılığı q_i = 1 − exp(−κ·w_i·e^(−z_i²/2)), z_i = |ln(L_i/P)| / (σ√Tₐ). MM avı "şimdi" yapar; pencere sonrası av yok. Yakın ve dolu seviye daha çok avlanır
//            (kullanıcının tezi: MM önce likiditeyi alır). Av anında fiyat seviyeye + 5 bps taşmaya sıçrar; seviye tükenir.
//            Fiyat seviyeyi kendisi geçerse de seviye tükenir. κ = 0,7 (önceden sabit): fiyatın dibindeki tam ağırlıklı seviye %50.
//   bariyer: stop ve hedef her adımda; adım içi geçiş Brown köprüsüyle düzeltilir: P = exp(−2(b−x₀)(b−x₁)/(σ²Δt)).
// Çıktı: pHedef, pStop, pAcik, EV (R, komisyon %0,12 gidiş-dönüş düşülmüş) ve başabaş p* = (1 + f/s)/2.
const SIM = Object.freeze({ n: 800, horizonSec: 4 * 3600, stepSec: 15, tauSec: 90, kappa: 0.7, avUfukSec: 900, overshootBps: 5, feePct: 0.0012, maxLevelsPerSide: 6 });
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const r4 = v => (isNum(v) ? Number(v.toFixed(4)) : null);

function mulberry32(a) {
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function seedOf(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function normalGen(rng) {
  let spare = null;
  return () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0, v = 0; while (u <= 1e-12) u = rng(); v = rng();
    const m = Math.sqrt(-2 * Math.log(u)); spare = m * Math.sin(2 * Math.PI * v); return m * Math.cos(2 * Math.PI * v);
  };
}

// σ (log, saniye kökü başına): Parkinson tahmincisi σ² = E[ln(H/L)²] / (4 ln 2), yalnız kapanmış mumlar.
function sigmaFromFrames(frames, now = Date.now()) {
  for (const [tf, sec, bars] of [['1m', 60, 30], ['5m', 300, 12]]) {
    const raw = Array.isArray(frames?.[tf]) ? frames[tf] : (Array.isArray(frames?.[tf]?.candles) ? frames[tf].candles : []);
    const k = raw.map(c => (Array.isArray(c) ? { high: Number(c[2]), low: Number(c[3]), closeTime: Number(c[6]) } : c)).filter(c => c && isNum(c.closeTime) && c.closeTime < now && isNum(c.high) && isNum(c.low) && c.low > 0 && c.high >= c.low).slice(-bars);
    if (k.length < Math.min(10, bars)) continue;
    const m = k.reduce((a, c) => a + Math.log(c.high / c.low) ** 2, 0) / k.length;
    const s = Math.sqrt(m / (4 * Math.LN2) / sec);
    if (isNum(s) && s > 0) return { sigma: s, kaynak: tf, mum: k.length };
  }
  return null;
}

// μ0 (log/sn): Kyle λ × net akış hızı. Akış ve fiyat ters yöndeyse (emilim) itiş yok sayılır.
function driftFromFlow(flow, sigma) {
  const w30 = flow?.windows?.['30s'], w120 = flow?.windows?.['120s'];
  const delta = w => (!w || w.valid === false ? null : isNum(w.deltaQuote) ? w.deltaQuote : (isNum(w.buyQuote) && isNum(w.sellQuote) ? w.buyQuote - w.sellQuote : null));
  const d30 = delta(w30), d120 = delta(w120), mv = w120?.valid !== false && isNum(w120?.priceMoveBps) ? w120.priceMoveBps : null;
  if (d30 === null || d120 === null || mv === null || Math.abs(d120) < 1) return { mu0: 0, lambda: null, neden: 'AKIS_YOK' };
  const lambda = Math.max(0, mv * Math.sign(d120)) / Math.abs(d120); // bps / $
  let mu0 = lambda * (d30 / 30) / 1e4; // log / sn
  if (isNum(sigma) && sigma > 0) { const cap = 2 * sigma * Math.sqrt(SIM.tauSec) / SIM.tauSec; mu0 = Math.max(-cap, Math.min(cap, mu0)); }
  return { mu0, lambda: r4(lambda * 1000), neden: null }; // lambda: bps / 1000 $
}

// Seviye ağırlığı türünden: tasfiye kümesi 1, eşit tepe/dip 0,7, yapı seviyesi 0,5, diğer (FVG/OB…) 0,25; birleşik en çok 1,5.
function levelWeight(kind) {
  const toks = String(kind || '').split('+').map(t => t.split(':').pop().toUpperCase()).filter(Boolean);
  if (!toks.length) return 0.25;
  const w = toks.reduce((a, t) => a + (/^LIQ_/.test(t) ? 1 : /^(EQH|EQL)/.test(t) ? 0.7 : /^(PDH|PDL|P20H|P20L|SWING|RANGE|PWH|PWL)/.test(t) ? 0.5 : 0.25), 0);
  return Math.min(1.5, w);
}
function levelsFromMap(levelMap, px) {
  if (!(px > 0)) return [];
  const pick = (arr, dir) => (Array.isArray(arr) ? arr : []).filter(l => isNum(l?.p) && l.p > 0 && dir * (l.p - px) > 0)
    .sort((a, b) => dir * (a.p - b.p)).slice(0, SIM.maxLevelsPerSide).map(l => ({ p: l.p, k: l.k ?? null, w: levelWeight(l.k) }));
  const all = [...(levelMap?.above || []), ...(levelMap?.below || [])];
  return [...pick(all, 1), ...pick(all, -1)];
}

// Çekirdek: ortak yollar, birden çok plan. plans: [{ side, stopPx, targetPx }]
function simulate({ px, sigma, mu0 = 0, tauSec = SIM.tauSec, levels = [], plans = [], n = SIM.n, horizonSec = SIM.horizonSec, stepSec = SIM.stepSec,
  kappa = SIM.kappa, avUfukSec = SIM.avUfukSec, overshootBps = SIM.overshootBps, seed = 1907 } = {}) {
  if (!(px > 0) || !isNum(sigma) || !(sigma > 0)) return null;
  const P = plans.filter(p => (p?.side === 'LONG' || p?.side === 'SHORT') && p.stopPx > 0 && p.targetPx > 0)
    .map(p => ({ side: p.side, ls: Math.log(p.stopPx / px), lt: Math.log(p.targetPx / px) }))
    .filter(p => (p.side === 'LONG' ? p.ls < 0 && p.lt > 0 : p.ls > 0 && p.lt < 0));
  if (!P.length) return null;
  const T = horizonSec, dt = stepSec, steps = Math.ceil(T / dt), sdt = sigma * Math.sqrt(dt), s2dt = sigma * sigma * dt;
  const ov = overshootBps / 1e4;
  const Ta = Math.min(T, Math.max(dt, avUfukSec)), avSteps = Math.max(1, Math.round(Ta / dt));
  const L = levels.filter(l => l.p > 0 && l.w > 0).map(l => {
    const d = Math.log(l.p / px), z = Math.abs(d) / (sigma * Math.sqrt(Ta));
    const q = 1 - Math.exp(-kappa * l.w * Math.exp(-z * z / 2));
    return { d, dir: Math.sign(d), pStep: 1 - Math.pow(1 - q, 1 / avSteps), w: l.w, up: d > 0 };
  });
  const rng = mulberry32(seed), gauss = normalGen(rng);
  const finiteTau = isNum(tauSec) && tauSec > 0;
  const drift = []; for (let i = 0; i < steps; i++) drift.push(finiteTau ? mu0 * tauSec * (Math.exp(-i * dt / tauSec) - Math.exp(-(i + 1) * dt / tauSec)) : mu0 * dt);
  const out = P.map(() => ({ h: 0, s: 0, openSumR: 0, open: 0 }));
  let ustAv = 0, altAv = 0;
  const alive = new Uint8Array(L.length);
  const cross = (b, x0, x1) => { // adım içinde b bariyerine değme
    if ((x0 - b) * (x1 - b) <= 0) return true;
    return rng() < Math.exp(-2 * Math.abs(b - x0) * Math.abs(b - x1) / s2dt);
  };
  for (let path = 0; path < n; path++) {
    alive.fill(1);
    const done = new Uint8Array(P.length); let left = P.length, x = 0, firstUp = false, firstDn = false;
    for (let i = 0; i < steps && left > 0; i++) {
      const x0 = x;
      x += drift[i] + sdt * gauss();
      let jumped = false;
      for (let j = 0; j < L.length; j++) {
        if (!alive[j]) continue;
        const lv = L[j];
        if (lv.dir * (x - lv.d) >= 0) { alive[j] = 0; continue; } // fiyat seviyeyi kendi geçti
        if (!jumped && i < avSteps && rng() < lv.pStep) { x = lv.d + lv.dir * ov; alive[j] = 0; jumped = true; if (lv.up) { if (!firstDn) firstUp = true; } else if (!firstUp) firstDn = true; }
      }
      for (let k = 0; k < P.length; k++) {
        if (done[k]) continue;
        const p = P[k];
        const hitS = jumped ? (p.side === 'LONG' ? x <= p.ls : x >= p.ls) || cross(p.ls, x0, x) : cross(p.ls, x0, x);
        const hitT = !hitS && (jumped ? (p.side === 'LONG' ? x >= p.lt : x <= p.lt) : cross(p.lt, x0, x));
        if (hitS) { out[k].s++; done[k] = 1; left--; } else if (hitT) { out[k].h++; done[k] = 1; left--; }
      }
    }
    if (firstUp) ustAv++; if (firstDn) altAv++;
    for (let k = 0; k < P.length; k++) if (!done[k]) { const p = P[k], m = Math.expm1(x); out[k].open++; out[k].openSumR += (p.side === 'LONG' ? m : -m) / Math.abs(Math.expm1(p.ls)); }
  }
  return {
    n, ilkAvUstPct: Math.round(1000 * ustAv / n) / 10, ilkAvAltPct: Math.round(1000 * altAv / n) / 10,
    plans: P.map((p, k) => {
      const o = out[k], s = Math.abs(Math.expm1(p.ls)), tR = Math.abs(Math.expm1(p.lt)) / s, fR = SIM.feePct / s; // R fiyat oranıyla (log değil)
      const pH = o.h / n, pS = o.s / n, pA = o.open / n;
      return { side: p.side, pHedef: r4(pH), pStop: r4(pS), pAcik: r4(pA), hedefR: r4(tR), stopPct: r4(s * 100),
        evR: r4(pH * tR - pS + (o.open ? o.openSumR / n : 0) - fR), basabasP: r4((1 + fR) / 2) };
    })
  };
}

// Kapalı biçim (sıçramasız, sabit itiş, sonsuz ufuk): P(üst b önce | alt a) — testler ve rapor için.
function ilkGecisOlasiligi(a, b, m, sigma) {
  if (!(a < 0 && b > 0) || !(sigma > 0)) return null;
  if (Math.abs(m) < 1e-15) return -a / (b - a);
  const k = -2 * m / (sigma * sigma), s = x => Math.exp(k * x);
  return (s(0) - s(a)) / (s(b) - s(a));
}

// Ajan: karar anındaki dondurulmuş girdiyle iki yön için p(+1R stoptan önce). 1R hedef = giriş ± |giriş − stop| (gölge karnesiyle aynı olay).
function gelecekAjani({ sym = '', px, plans = [], frames = null, flow = null, levelMap = null, now = Date.now(), n = SIM.n, seed = null } = {}) {
  const sg = sigmaFromFrames(frames, now);
  if (!sg || !(px > 0)) return null;
  const dr = driftFromFlow(flow, sg.sigma);
  const levels = levelsFromMap(levelMap, px);
  const simPlans = (Array.isArray(plans) ? plans : []).filter(p => isNum(p?.px) && isNum(p?.stopPx) && p.px > 0 && p.stopPx > 0)
    .map(p => ({ side: p.side, stopPx: p.stopPx, targetPx: 2 * p.px - p.stopPx, girisPx: p.px }));
  // Planın kendi girişi px'ten farklı olabilir: bariyerler mutlak fiyattır, simülasyon şimdiki fiyattan başlar.
  const res = simulate({ px, sigma: sg.sigma, mu0: dr.mu0, levels, plans: simPlans, n, seed: seed ?? seedOf(sym + ':' + now) });
  if (!res) return null;
  const by = Object.fromEntries(res.plans.map(p => [p.side, p]));
  return {
    LONG: by.LONG ? by.LONG.pHedef : null, SHORT: by.SHORT ? by.SHORT.pHedef : null,
    detay: { surum: 'R2544.309-GELECEK', sigmaBpsDk: r4(sg.sigma * Math.sqrt(60) * 1e4), sigmaKaynak: sg.kaynak, itisBpsDk: r4(dr.mu0 * 60 * 1e4), kyleLambda: dr.lambda,
      seviye: { ust: levels.filter(l => l.p > px).map(l => ({ bps: r4((l.p / px - 1) * 1e4), w: l.w, k: l.k })), alt: levels.filter(l => l.p < px).map(l => ({ bps: r4((l.p / px - 1) * 1e4), w: l.w, k: l.k })) },
      ilkAvUstPct: res.ilkAvUstPct, ilkAvAltPct: res.ilkAvAltPct, planlar: res.plans, yol: n }
  };
}

module.exports = { SIM, mulberry32, seedOf, sigmaFromFrames, driftFromFlow, levelWeight, levelsFromMap, simulate, ilkGecisOlasiligi, gelecekAjani };
