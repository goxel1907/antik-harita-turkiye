'use strict';
// R2544.315 — ROI AVCI (SPARTACUS ajanı). Üç tasarımın ortak çekirdeği (Claude MIKNATIS + Gemini AVCI-ROI + ChatGPT ROI-ATLAS, 15.12.2026):
// Top 6 coininde aşırı gerilme → 15 dk tepe/dibin süpürülmesi (tasfiye patlaması ya da hacim doruğu) → fiyatın seviyenin içine geri
// yutulması + 60 sn taker akışının dönmesi = dönüş yönünde giriş. Stop iğnenin ötesinde (yapısal), kaldıraç stoptan hesaplanır
// (10x taban, 20x tavan, tasfiye tamponu), çıkış 3 kademeli ROI merdiveni (%25 / %45 / %30).
// Saf fonksiyonlar: emir göndermez, ağa çıkmaz. Emir yolu SPARTACUS'un mevcut yürütücüsüdür (R311 maker-first, MARK stop).
// Kanıt durumu (kural F): giriş kuralı geçmiş veriyle kanıtlanmadı; karne CANLI işlemlerden tutulur.

const ROI_AVCI = Object.freeze({
  surum: 'R2544.315',
  // Faz 1 — gerilim (kayan 60 dk; 1 saatlik kapanış beklenmez)
  gerilim60: 0.075, gerilim15: 0.045, gerilim60Yan: 0.065,
  // Faz 2 — süpürme
  supurmeBar: 15, supurmeOmurMs: 20 * 60e3,
  likitKat: 2.2, likitMinUsd: 2000, hacimKat: 3.0,
  // Faz 3 — geri yutma
  geriVerme: 0.38, akisMinIslem: 15, akisShort: 0.45, akisLong: 0.55, akisGucluFark: 0.05,
  tetikOmurMs: 45e3, akisYasMs: 12000,
  // Stop / kaldıraç
  stopTaban: 0.018, stopTavan: 0.055, stopTampon: 0.004, sigmaKat: 0.65,
  bakimMarji: 0.01, tasfiyeTampon: 0.018, riskRoi: 0.45, stopRoiTavan: 0.46,
  levTaban: 10, levTavan: 20,
  // Hedef merdiveni (ROI = marja göre)
  hedefKat: 1.45, kappaCift: 0.62, kappaTek: 0.50, rtMin: 0.50, rtMax: 1.10,
  tp1Min: 0.25, tp1Max: 0.35, tp3Min: 0.75, tp3Max: 1.65, tp3Ek: 0.30,
  paylar: Object.freeze([0.25, 0.45, 0.30]),
  kilitRoi1: 0.04, izOran: 0.5, ucret: 0.0011,
  enUzunMs: 4 * 3600e3, soguma: 15 * 60e3
});

const sayi = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
const kes = (v, a, b) => Math.max(a, Math.min(b, v));
const yuv = (v, n = 4) => v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** n) / 10 ** n;

function kapaliMumlar(k, now) {
  return (Array.isArray(k) ? k : []).filter(c => c && sayi(c.closeTime) !== null && c.closeTime < now
    && sayi(c.high) > 0 && sayi(c.low) > 0 && sayi(c.open) > 0 && sayi(c.close) > 0);
}

function gerilim(k1, mid) {
  if (!(mid > 0) || k1.length < 60) return null;
  const o60 = k1[k1.length - 60].open, o15 = k1[k1.length - 15].open;
  return { a60: mid / o60 - 1, a15: mid / o15 - 1 };
}

function sigma5(k5) {
  const s = k5.slice(-13);
  if (s.length < 6) return null;
  const r = [];
  for (let i = 1; i < s.length; i++) r.push(s[i].close / s[i - 1].close - 1);
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, r.length - 1));
}

function ortanca(a) {
  const s = a.filter(x => x > 0).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

// Akış penceresi: alış payı (taker). Pencere yoksa son kapanmış 1 dk mumun takerBuyQuote'u yedek kanıt değildir (bayat) → null.
function akisOrani(snap, now) {
  const w = snap?.orderFlow?.windows?.['60s'];
  if (!w || !(sayi(w.trades) >= ROI_AVCI.akisMinIslem)) return null;
  const yas = sayi(snap?.ageMs);
  if (yas !== null && yas > ROI_AVCI.akisYasMs) return null;
  const br = sayi(w.buyRatio);
  if (br !== null) return br;
  const b = sayi(w.buyQuote), s = sayi(w.sellQuote);
  return b !== null && s !== null && b + s > 0 ? b / (b + s) : null;
}

// Süpürme kanıtı: (a) süpürülen tarafın tasfiye patlaması, (b) 1 dk hacim doruğu.
function supurmeKaniti(yon, snap, k1) {
  const ol = snap?.observedLiquidations;
  // market.js: observedLiquidations.velocity = liquidationVelocity().windows ({'10s','60s','300s'}), cascade ayrı alan.
  const v60 = ol?.velocity?.['60s'] ?? ol?.velocity?.windows?.['60s'];
  // Yukarı süpürmede (SHORT kurulumu) short'lar tasfiye olur; aşağı süpürmede (LONG kurulumu) long'lar.
  const anahtar = yon === 'SHORT' ? 'shortQuote' : 'longQuote';
  const toplam15 = sayi(yon === 'SHORT' ? ol?.shortLiquidatedQuote : ol?.longLiquidatedQuote);
  const pencereDk = Math.max(1, (sayi(ol?.coverageMs) > 0 ? ol.coverageMs : (sayi(ol?.windowMs) || 900000)) / 60000); // yeni abonelikte pencere dolmamıştır
  const son60 = sayi(v60?.[anahtar]) || 0;
  const taban = toplam15 !== null ? toplam15 / pencereDk : 0;
  const kaskat = ol?.cascade?.available === true && ol.cascade.type === (yon === 'SHORT' ? 'SHORT_LIQUIDATION_CASCADE' : 'LONG_LIQUIDATION_CASCADE');
  const likit = kaskat || (son60 >= ROI_AVCI.likitMinUsd && son60 >= ROI_AVCI.likitKat * taban);
  const son = k1.at(-1), med = ortanca(k1.slice(-61, -1).map(c => c.quoteVolume));
  const hacim = Boolean(son && med && sayi(son.quoteVolume) >= ROI_AVCI.hacimKat * med);
  return { likit, hacim, likitUsd: yuv(son60, 0), hacimKat: son && med ? yuv(son.quoteVolume / med, 2) : null };
}

// Durum makinesi. st: sembol başına durum nesnesi (çağıran saklar). stopAt: aynı sembol+yönde son tam STOP zamanı (bıçak tutma kilidi).
function tetikDegerlendir(st, { sym, now, mid, k1: k1Ham, k5: k5Ham, snap, stopAt = null } = {}) {
  const bos = durum => ({ sym, at: now, triggered: false, agent: 'ROI_AVCI', durum });
  if (!st || typeof st !== 'object') return bos('DURUM_YOK');
  const k1 = kapaliMumlar(k1Ham, now), k5 = kapaliMumlar(k5Ham, now);
  if (!(mid > 0) || k1.length < 61) return bos('VERI_YOK');
  const g = gerilim(k1, mid);
  const son = k1.at(-1), onceki = k1.slice(-1 - ROI_AVCI.supurmeBar, -1);
  const H15 = Math.max(...onceki.map(c => c.high)), L15 = Math.min(...onceki.map(c => c.low));
  // Süpürme ömrü
  if (st.supurme && now - st.supurme.at > ROI_AVCI.supurmeOmurMs) st.supurme = null;
  // Faz 1 + 2: yeni süpürme başlat ya da ucu güncelle
  const yukari = g.a60 >= ROI_AVCI.gerilim60 || (g.a15 >= ROI_AVCI.gerilim15 && g.a60 >= ROI_AVCI.gerilim60Yan);
  const asagi = g.a60 <= -ROI_AVCI.gerilim60 || (g.a15 <= -ROI_AVCI.gerilim15 && g.a60 <= -ROI_AVCI.gerilim60Yan);
  const sp = st.supurme;
  if (sp && sp.yon === 'SHORT') sp.uc = Math.max(sp.uc, mid, son.high);
  if (sp && sp.yon === 'LONG') sp.uc = Math.min(sp.uc, mid, son.low);
  const yeniSeviye = (yon, seviye) => { st.supurme = { yon, seviye, at: now, uc: yon === 'SHORT' ? Math.max(mid, son.high) : Math.min(mid, son.low), a60: g.a60, a15: g.a15, kanit: { likit: false, hacim: false } }; };
  if (yukari && (mid > H15 || son.high > H15) && (!sp || sp.yon !== 'SHORT' || (sp.atildi && mid > sp.uc0))) yeniSeviye('SHORT', sp?.yon === 'SHORT' && sp.atildi ? Math.max(H15, sp.uc0) : H15);
  else if (asagi && (mid < L15 || son.low < L15) && (!sp || sp.yon !== 'LONG' || (sp.atildi && mid < sp.uc0))) yeniSeviye('LONG', sp?.yon === 'LONG' && sp.atildi ? Math.min(L15, sp.uc0) : L15);
  const s = st.supurme;
  if (!s) return bos(yukari || asagi ? 'SUPURME_BEKLENIYOR' : 'GERILIM_YOK');
  if (s.atildi) return bos('ATESLENDI');
  // Kanıt süpürme süresince birikir (patlama geri yutmadan önce olur)
  const kn = supurmeKaniti(s.yon, snap, k1);
  if (kn.likit) s.kanit.likit = true;
  if (kn.hacim) s.kanit.hacim = true;
  s.kanit.likitUsd = Math.max(s.kanit.likitUsd || 0, kn.likitUsd || 0);
  s.kanit.hacimKat = Math.max(s.kanit.hacimKat || 0, kn.hacimKat || 0);
  // Faz 3 — geri yutma
  const short = s.yon === 'SHORT';
  const icinde = short ? mid < s.seviye : mid > s.seviye;
  const pencere5 = k1.slice(-5);
  const karsiUc = short ? Math.min(...pencere5.map(c => c.low), mid) : Math.max(...pencere5.map(c => c.high), mid);
  const aralik = Math.abs(s.uc - karsiUc);
  const geri = aralik > 0 ? Math.abs(s.uc - mid) / aralik : 0;
  const br = akisOrani(snap, now);
  const akisDondu = br !== null && (short ? br <= ROI_AVCI.akisShort : br >= ROI_AVCI.akisLong);
  if (!(s.kanit.likit || s.kanit.hacim)) return bos('KANIT_BEKLENIYOR');
  if (!icinde || geri < ROI_AVCI.geriVerme) return bos('GERI_YUTMA_BEKLENIYOR');
  if (!akisDondu) return bos('AKIS_BEKLENIYOR');
  if (stopAt !== null && (now - stopAt < ROI_AVCI.soguma || s.at < stopAt)) return bos('BICAK_KILIDI');
  const guclu = short ? br <= ROI_AVCI.akisShort - ROI_AVCI.akisGucluFark : br >= ROI_AVCI.akisLong + ROI_AVCI.akisGucluFark;
  const cift = Boolean(s.kanit.likit && (s.kanit.hacim || guclu));
  s.atildi = true; s.uc0 = s.uc;
  const sig = {
    sym, at: now, triggered: true, side: s.yon, agent: 'ROI_AVCI', trigger: 'AVCI_SUPURME_GERI_YUTMA',
    score: cift ? 88 : 80, kinematicBacked: true,
    roi: { ignePx: s.uc, seviye: s.seviye, a60: yuv(s.a60), a15: yuv(s.a15), sigma5: yuv(sigma5(k5), 5), geri: yuv(geri, 3), akisAlis: yuv(br, 3), cift, kanit: { ...s.kanit }, supurmeAt: s.at },
    summaryTr: `ROI AVCI: ${short ? 'yukarı' : 'aşağı'} süpürme (%${(s.a60 * 100).toFixed(1)}/60 dk) geri yutuldu • ${s.kanit.likit ? 'tasfiye patlaması' : ''}${s.kanit.likit && s.kanit.hacim ? ' + ' : ''}${s.kanit.hacim ? 'hacim doruğu' : ''} • akış alış %${Math.round(br * 100)} → ${s.yon}`
  };
  st.sonSinyal = sig;
  return sig;
}

// JEV öncesi yeniden doğrulama: ateşlenen sinyal ömrü (45 sn) içindeyse aynı kimlikle taze saatle döner.
// mid verilirse fiyat hâlâ seviyenin içinde ve iğnenin berisinde olmalı (geri yutma bozulduysa tetik düşer).
function tetikTaze(st, now, mid = null) {
  const s = st?.sonSinyal;
  if (!s || !(now >= s.at) || now - s.at > ROI_AVCI.tetikOmurMs) return null;
  if (sayi(mid) !== null) {
    const short = s.side === 'SHORT', r = s.roi || {};
    if (short ? !(mid < r.seviye && mid < r.ignePx) : !(mid > r.seviye && mid > r.ignePx)) return null;
  }
  return { ...s, at: now };
}

// ROI motoru. px: giriş referansı (LONG ask / SHORT bid). bracketMax: coinin Binance kaldıraç sınırı (bilinmiyorsa null).
function planHesapla({ side, px, ignePx, a60, sigma5: sg = null, cift = false, levTavan = ROI_AVCI.levTavan, bracketMax = null } = {}) {
  const red = neden => ({ ok: false, neden });
  if (side !== 'LONG' && side !== 'SHORT') return red('YON_YOK');
  if (!(px > 0) || !(ignePx > 0)) return red('FIYAT_YOK');
  const d = side === 'LONG' ? 1 : -1;
  const ters = side === 'SHORT' ? (ignePx - px) / px : (px - ignePx) / px;
  if (!(ters > 0)) return red('IGNE_TERS_TARAFTA');
  const dham = ters + Math.max(ROI_AVCI.stopTampon, ROI_AVCI.sigmaKat * (sayi(sg) || 0));
  if (dham > ROI_AVCI.stopTavan) return red('KOVALAMA');
  const ds = Math.max(dham, ROI_AVCI.stopTaban);
  const lLiq = Math.floor(1 / (ds + ROI_AVCI.bakimMarji + ROI_AVCI.tasfiyeTampon));
  if (lLiq < ROI_AVCI.levTaban) return red('TASFIYE_STOPA_YAKIN');
  const lRisk = Math.floor(ROI_AVCI.riskRoi / ds);
  const br = sayi(bracketMax) > 0 ? Math.floor(bracketMax) : null; // Binance'in izni aşılmaz: coin sınırı 10x altındaysa taban o sınırdır
  const tavan = Math.min(levTavan, br ?? levTavan, lLiq);
  const L = Math.max(br !== null ? Math.min(ROI_AVCI.levTaban, br) : ROI_AVCI.levTaban, Math.min(tavan, lRisk));
  const Rs = L * ds;
  if (Rs > ROI_AVCI.stopRoiTavan) return red('STOP_ROI_TAVANI');
  const kappa = cift ? ROI_AVCI.kappaCift : ROI_AVCI.kappaTek;
  const dt = Math.max(ROI_AVCI.hedefKat * ds, kappa * Math.abs(sayi(a60) || 0));
  const Rt = kes(L * dt, ROI_AVCI.rtMin, ROI_AVCI.rtMax);
  const tp1 = kes(0.5 * Rt, ROI_AVCI.tp1Min, ROI_AVCI.tp1Max);
  const tp3 = kes(Rt + ROI_AVCI.tp3Ek, Math.max(ROI_AVCI.tp3Min, Rt + 0.10), ROI_AVCI.tp3Max);
  const kademeler = [tp1, Rt, tp3].map((roi, i) => ({ adim: i + 1, roi: yuv(roi), m: yuv(roi / L + ROI_AVCI.ucret, 6), pay: ROI_AVCI.paylar[i], px: px * (1 + d * (roi / L + ROI_AVCI.ucret)) }));
  return {
    ok: true, surum: ROI_AVCI.surum, side, px, L, ds: yuv(ds, 6), Rs: yuv(Rs), Rt: yuv(Rt), cift: Boolean(cift),
    stopPx: px * (1 - d * ds), lLiq, lRisk, kademeler, enUzunMs: ROI_AVCI.enUzunMs,
    ozetTr: `ROI merdiveni ${L}x: stop −%${Math.round(Rs * 100)} ROI • K1 +%${Math.round(tp1 * 100)} (%25) • K2 +%${Math.round(Rt * 100)} (%45) • K3 +%${Math.round(tp3 * 100)} (%30, iz süren)`
  };
}

// Merdiveni Binance miktar adımına böler (3 → 2 → 1 parçaya düşer; artık son parçaya eklenir).
function merdivenMiktarlari(toplam, adim = 0.001, enAz = 0.001, paylar = ROI_AVCI.paylar) {
  const dec = s => { const t = String(s); if (t.includes('e-')) return Number(t.split('e-')[1]); const i = t.indexOf('.'); return i < 0 ? 0 : t.length - i - 1; };
  const n = dec(adim), tab = v => Number((Math.floor(v / adim + 1e-9) * adim).toFixed(n));
  const tum = tab(toplam);
  if (!(tum >= enAz)) return [];
  if (tum >= enAz * 3) {
    const q1 = Math.max(enAz, tab(tum * paylar[0])), q2 = Math.max(enAz, tab(tum * paylar[1]));
    const q3 = Number((tum - q1 - q2).toFixed(n));
    if (q3 >= enAz) return [q1, q2, q3];
  }
  if (tum >= enAz * 2) {
    const q1 = Math.max(enAz, tab(tum * 0.4));
    const q2 = Number((tum - q1).toFixed(n));
    if (q2 >= enAz) return [q1, q2];
  }
  return [tum];
}

// Yönetim kararı (saf). lot: { side, entryPrice, leverage, openedAt, bestPct, curPct, slPct, roiAvci: { adim, kademeler } }.
// Dönüş: null | {tip:'KAPAT', neden} | {tip:'KADEME', adim, pay, stopPct, faz} | {tip:'IZ', stopPct}
function yonetimKarari(lot, now) {
  const r = lot?.roiAvci;
  if (!r || !Array.isArray(r.kademeler) || r.kademeler.length < 3) return null;
  const best = sayi(lot.bestPct) || 0, cur = sayi(lot.curPct) || 0, lev = sayi(lot.leverage) || ROI_AVCI.levTaban;
  const [k1, k2, k3] = r.kademeler, adim = sayi(r.adim) || 0;
  if (sayi(lot.openedAt) !== null && now - lot.openedAt >= (sayi(r.enUzunMs) || ROI_AVCI.enUzunMs)) return { tip: 'KAPAT', neden: 'ROI_SURE' };
  if (adim === 0 && best >= k1.m) return { tip: 'KADEME', adim: 1, pay: k1.pay, stopPct: ROI_AVCI.kilitRoi1 / lev + ROI_AVCI.ucret, faz: 'BASABAS' };
  if (adim === 1 && best >= k2.m) return { tip: 'KADEME', adim: 2, pay: k2.pay, stopPct: k1.m, faz: 'IZ_SUREN' };
  if (adim >= 2) {
    if (cur >= k3.m) return { tip: 'KAPAT', neden: 'ROI_HEDEF' };
    if (best > k2.m) return { tip: 'IZ', stopPct: k1.m + ROI_AVCI.izOran * (best - k1.m) };
  }
  return null;
}

// Gerçekleşen net ROI (marja göre): kapanış kaydındaki net $ / marj.
function netRoi(netUsd, marj) {
  return sayi(netUsd) !== null && sayi(marj) > 0 ? yuv(netUsd / marj, 4) : null;
}

module.exports = { ROI_AVCI, tetikDegerlendir, tetikTaze, planHesapla, merdivenMiktarlari, yonetimKarari, netRoi, gerilim, sigma5, supurmeKaniti, akisOrani };
