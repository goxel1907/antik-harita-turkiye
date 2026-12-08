'use strict';
// Qlib Alpha158 gözlem seti (Microsoft Qlib, MIT; Vibe-Trading "Alpha Zoo/qlib158" ile aynı tanım) — JS uyarlaması, Claude 08.12.2026.
// 9 mum (KBAR) + 4 fiyat (OPEN0/HIGH0/LOW0/VWAP0) + 29 kayan işlem × 5 pencere (5,10,20,30,60 mum) = 158.
// Girdi: eskiden yeniye mumlar [{o,h,l,c,v,q}] (q = USDT hacmi → VWAP = q/v). En az 61 mum gerekir.
const W = [5, 10, 20, 30, 60], EPS = 1e-12;
const ROLL = ['ROC', 'MA', 'STD', 'BETA', 'RSQR', 'RESI', 'MAX', 'MIN', 'QTLU', 'QTLD', 'RANK', 'RSV', 'IMAX', 'IMIN', 'IMXD', 'CORR', 'CORD',
  'CNTP', 'CNTN', 'CNTD', 'SUMP', 'SUMN', 'SUMD', 'VMA', 'VSTD', 'WVMA', 'VSUMP', 'VSUMN', 'VSUMD'];
const NAMES = ['KMID', 'KLEN', 'KMID2', 'KUP', 'KUP2', 'KLOW', 'KLOW2', 'KSFT', 'KSFT2', 'OPEN0', 'HIGH0', 'LOW0', 'VWAP0'];
for (const op of ROLL) for (const d of W) NAMES.push(op + d);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const std = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };
function corr(x, y) { const n = x.length, mx = mean(x), my = mean(y); let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null; }
function quantile(a, q) { const s = [...a].sort((x, y) => x - y), p = (s.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p); return s[lo] + (s[hi] - s[lo]) * (p - lo); }
function reg(y) { const n = y.length, xm = (n + 1) / 2, ym = mean(y); let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (i + 1 - xm) * (y[i] - ym); sxx += (i + 1 - xm) ** 2; } const b = sxy / sxx, a = ym - b * xm;
  let ssr = 0, sst = 0; for (let i = 0; i < n; i++) { const f = a + b * (i + 1); ssr += (y[i] - f) ** 2; sst += (y[i] - ym) ** 2; } return { b, r2: sst > 0 ? 1 - ssr / sst : null, resi: y[n - 1] - (a + b * n) }; }
function compute(bars) {
  const L = bars.length; if (L < 61) return null;
  const B = bars[L - 1], o = B.o, h = B.h, l = B.l, c = B.c, rng = h - l + EPS, vwap = B.v > 0 ? B.q / B.v : c;
  const out = [(c - o) / o, (h - l) / o, (c - o) / rng, (h - Math.max(o, c)) / o, (h - Math.max(o, c)) / rng, (Math.min(o, c) - l) / o, (Math.min(o, c) - l) / rng, (2 * c - h - l) / o, (2 * c - h - l) / rng,
    o / c, h / c, l / c, vwap / c];
  const res = {};
  for (const d of W) {
    const w = bars.slice(L - d), cl = w.map(x => x.c), hi = w.map(x => x.h), lo = w.map(x => x.l), vo = w.map(x => x.v);
    const prev = bars.slice(L - d - 1, L - 1), pc = prev.map(x => x.c), pv = prev.map(x => x.v);
    const dc = cl.map((x, i) => x - pc[i]), ad = dc.map(Math.abs), sumAd = ad.reduce((s, x) => s + x, 0) + EPS;
    const dv = vo.map((x, i) => x - pv[i]), adv = dv.map(Math.abs), sumAdv = adv.reduce((s, x) => s + x, 0) + EPS;
    const mx = Math.max(...hi), mn = Math.min(...lo), r = reg(cl);
    let imax = 0, imin = 0; for (let i = 0; i < d; i++) { if (hi[i] >= hi[imax]) imax = i; if (lo[i] <= lo[imin]) imin = i; }
    const cntp = dc.filter(x => x > 0).length / d, cntn = dc.filter(x => x < 0).length / d;
    const sump = dc.reduce((s, x) => s + Math.max(x, 0), 0) / sumAd, sumn = dc.reduce((s, x) => s + Math.max(-x, 0), 0) / sumAd;
    const vsump = dv.reduce((s, x) => s + Math.max(x, 0), 0) / sumAdv, vsumn = dv.reduce((s, x) => s + Math.max(-x, 0), 0) / sumAdv;
    const absRetV = cl.map((x, i) => Math.abs(x / pc[i] - 1) * vo[i]);
    const vNow = B.v + EPS;
    Object.assign(res, {
      ['ROC' + d]: bars[L - 1 - d].c / c, ['MA' + d]: mean(cl) / c, ['STD' + d]: std(cl) / c, ['BETA' + d]: r.b / c, ['RSQR' + d]: r.r2, ['RESI' + d]: r.resi / c,
      ['MAX' + d]: mx / c, ['MIN' + d]: mn / c, ['QTLU' + d]: quantile(cl, 0.8) / c, ['QTLD' + d]: quantile(cl, 0.2) / c,
      ['RANK' + d]: cl.filter(x => x <= c).length / d, ['RSV' + d]: (c - mn) / (mx - mn + EPS), ['IMAX' + d]: (imax + 1) / d, ['IMIN' + d]: (imin + 1) / d, ['IMXD' + d]: (imax - imin) / d,
      ['CORR' + d]: corr(cl, vo.map(x => Math.log(x + 1))), ['CORD' + d]: corr(cl.map((x, i) => x / pc[i]), vo.map((x, i) => Math.log(x / (pv[i] + EPS) + 1))),
      ['CNTP' + d]: cntp, ['CNTN' + d]: cntn, ['CNTD' + d]: cntp - cntn, ['SUMP' + d]: sump, ['SUMN' + d]: sumn, ['SUMD' + d]: sump - sumn,
      ['VMA' + d]: mean(vo) / vNow, ['VSTD' + d]: std(vo) / vNow, ['WVMA' + d]: std(absRetV) / (mean(absRetV) + EPS), ['VSUMP' + d]: vsump, ['VSUMN' + d]: vsumn, ['VSUMD' + d]: vsump - vsumn });
  }
  for (let i = 13; i < NAMES.length; i++) out.push(res[NAMES[i]]);
  return out.map(v => (v === null || v === undefined || !Number.isFinite(v) ? null : v));
}
module.exports = { compute, NAMES };
