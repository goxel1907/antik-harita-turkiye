'use strict';
// R2544.316 — ROI AVCI (SPARTACUS ajanı). Üç tasarımın ortak çekirdeği (Claude MIKNATIS + Gemini AVCI-ROI + ChatGPT ROI-ATLAS, 15.12.2026):
// Top 6 coininde aşırı gerilme → 15 dk tepe/dibin süpürülmesi (tasfiye patlaması ya da hacim doruğu; açık 1 dk mum dahil) → fiyatın seviyenin içine geri
// yutulması + 60 sn taker akışının dönmesi = dönüş yönünde giriş. İki fazlı mühür: sinyal yalnız JEV nihai hükmüne ulaştığında veya lot açıldığında
// mühürlenir (bayat defter / meşgul komutan yüzünden 20 dk kilitlenmez). Stop iğnenin ötesinde (1m ATR + sigma tamponlu), kaldıraç stoptan hesaplanır
// (10x taban, 20x tavan, tasfiye tamponu), çıkış 3 kademeli ROI merdiveni (%25 / %45 / %30, süreklilik korumalı K2→K3 iz süren stop).
// Saf fonksiyonlar: emir göndermez, ağa çıkmaz. Emir yolu SPARTACUS'un mevcut yürütücüsüdür (R311 maker-first, MARK stop).

const ROI_AVCI = Object.freeze({
  surum: 'R2544.316',
  // Faz 1 — gerilim (kayan 60 dk; 1 saatlik kapanış beklenmez)
  gerilim60: 0.075, gerilim15: 0.045, gerilim60Yan: 0.065,
  // Faz 2 — süpürme
  supurmeBar: 15, supurmeOmurMs: 20 * 60e3,
  likitKat: 2.2, likitMinUsd: 2000, hacimKat: 3.0,
  // Faz 3 — geri yutma
  geriVerme: 0.38, akisMinIslem: 15, akisShort: 0.45, akisLong: 0.55, akisGucluFark: 0.05,
  tetikOmurMs: 45e3, akisYasMs: 12000,
  // Stop / kaldıraç (R2544.316: 1m ATR(14) + sigma5 birleşik tampon [0.0045, 0.016])
  stopTaban: 0.018, stopTavan: 0.055, stopTampon: 0.0045, stopTamponTavan: 0.016, atr1Kat: 0.80, sigmaKat: 0.65,
  bakimMarji: 0.01, tasfiyeTampon: 0.018, riskRoi: 0.45, stopRoiTavan: 0.46,
  levTaban: 10, levTavan: 20,
  // Hedef merdiveni (ROI = marja göre)
  hedefKat: 1.45, kappaCift: 0.62, kappaTek: 0.50, rtMin: 0.50, rtMax: 1.10,
  tp1Min: 0.25, tp1Max: 0.35, tp3Min: 0.75, tp3Max: 1.65, tp3Ek: 0.30,
  paylar: Object.freeze([0.25, 0.45, 0.30]),
  kilitRoi1: 0.04, izOran: 0.60, ucret: 0.0011,
  enUzunMs: 4 * 3600e3, soguma: 15 * 60e3
});

const sayi = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;
const kes = (v, a, b) => Math.max(a, Math.min(b, v));
const yuv = (v, n = 4) => v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** n) / 10 ** n;

function kapaliMumlar(k, now) {
  return (Array.isArray(k) ? k : []).filter(c => c && sayi(c.closeTime) !== null && c.closeTime < now
    && sayi(c.high) > 0 && sayi(c.low) > 0 && sayi(c.open) > 0 && sayi(c.close) > 0);
}

// R2544.316: o an oluşmakta olan açık 1 dk mumu yakalar (dakika içi iğne ucu ve hacim patlaması kaçmaz).
function sonAcikMum(k, now) {
  if (!Array.isArray(k) || sayi(now) === null) return null;
  for (let i = k.length - 1; i >= 0; i--) {
    const c = k[i];
    if (!c || sayi(c.closeTime) === null) continue;
    if (c.closeTime < now) break;
    const ot = sayi(c.openTime);
    if ((ot === null || ot <= now) && sayi(c.high) > 0 && sayi(c.low) > 0 && sayi(c.open) > 0 && sayi(c.close) > 0) return c;
  }
  return null;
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

// R2544.316: 1 dk True Range ortalaması (fiyata oranla) — fitil ötesi stop tamponunu anlık oynaklığa uyarlar.
function atr1mOran(k1, px, periyot = 14) {
  if (!Array.isArray(k1) || k1.length < periyot + 1 || !(px > 0)) return null;
  const dilim = k1.slice(-(periyot + 1));
  let toplam = 0;
  for (let i = 1; i < dilim.length; i++) {
    const c = dilim[i], p = dilim[i - 1];
    toplam += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return (toplam / periyot) / px;
}

function ortanca(a) {
  const s = a.filter(x => x > 0).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

// Akış penceresi: alış payı (taker). Pencere yoksa veya yaş belirsiz/bayatsa null döner.
function akisOrani(snap, _now) {
  const w = snap?.orderFlow?.windows?.['60s'];
  if (!w || !(sayi(w.trades) >= ROI_AVCI.akisMinIslem)) return null;
  const yas = sayi(snap?.ageMs);
  if (yas === null || yas < 0 || yas > ROI_AVCI.akisYasMs) return null;
  const br = sayi(w.buyRatio);
  if (br !== null) return br >= 0 && br <= 1 ? br : null;
  const b = sayi(w.buyQuote), s = sayi(w.sellQuote);
  if (b !== null && s !== null && b >= 0 && s >= 0 && b + s > 0) {
    const oran = b / (b + s);
    return oran >= 0 && oran <= 1 ? oran : null;
  }
  return null;
}

// Süpürme kanıtı: (a) süpürülen tarafın tasfiye patlaması, (b) 1 dk (kapalı veya açık mum) hacim doruğu.
function supurmeKaniti(yon, snap, k1, acik1 = null, supurmeAt = null) {
  const ol = snap?.observedLiquidations;
  const liqAsOf = sayi(ol?.asOf);
  const liqZamanUyumlu = supurmeAt === null || liqAsOf === null || liqAsOf >= supurmeAt - 60000;
  const v60 = ol?.velocity?.['60s'] ?? ol?.velocity?.windows?.['60s'];
  const anahtar = yon === 'SHORT' ? 'shortQuote' : 'longQuote';
  const toplam15 = sayi(yon === 'SHORT' ? ol?.shortLiquidatedQuote : ol?.longLiquidatedQuote);
  const pencereDk = Math.max(1, (sayi(ol?.coverageMs) > 0 ? ol.coverageMs : (sayi(ol?.windowMs) || 900000)) / 60000);
  const son60 = liqZamanUyumlu ? (sayi(v60?.[anahtar]) || 0) : 0;
  const taban = toplam15 !== null ? toplam15 / pencereDk : 0;
  const kaskat = liqZamanUyumlu && ol?.cascade?.available === true
    && ol.cascade.type === (yon === 'SHORT' ? 'SHORT_LIQUIDATION_CASCADE' : 'LONG_LIQUIDATION_CASCADE');
  const likit = Boolean(kaskat || (son60 >= ROI_AVCI.likitMinUsd && son60 >= ROI_AVCI.likitKat * taban));
  const son = k1.at(-1), med = ortanca(k1.slice(-61, -1).map(c => c.quoteVolume));
  const sonUyumlu = son && (supurmeAt === null || sayi(son.closeTime) === null || son.closeTime >= supurmeAt - 60000);
  const acikUyumlu = acik1 && (supurmeAt === null || sayi(acik1.closeTime) === null || acik1.closeTime >= supurmeAt);
  const qKapali = sonUyumlu ? (sayi(son.quoteVolume) || 0) : 0;
  const qAcik = acikUyumlu ? (sayi(acik1.quoteVolume) || 0) : 0;
  const enYuksekQ = Math.max(qKapali, qAcik);
  const hacim = Boolean(med && enYuksekQ >= ROI_AVCI.hacimKat * med);
  return { likit, hacim, likitUsd: yuv(son60, 0), hacimKat: med && enYuksekQ > 0 ? yuv(enYuksekQ / med, 2) : null };
}

// R2544.316 (ROI-ATLAS Faz B gölge gözlemi, Kural 0.11 uyumlu: VETO YOK, yalnız kanıt/telemetri):
// 5 sn / 15 sn akış etkisi, Level-1 OFI ve yerel L2 emilim (absorption) sinyali.
function reaksiyonGozlemi(yon, snap) {
  const short = yon === 'SHORT';
  const w5 = snap?.orderFlow?.windows?.['5s'], w15 = snap?.orderFlow?.windows?.['15s'];
  const l1Ofi5 = sayi(snap?.level1Ofi?.windows?.['5s']?.imbalance) ?? sayi(snap?.level1Ofi?.windows?.['5s']?.ofi);
  const l2Ofi5 = sayi(snap?.localL2?.multiLevelOfi5s);
  const br5 = sayi(w5?.buyRatio), br15 = sayi(w15?.buyRatio);
  const i5 = br5 !== null ? yuv(short ? 0.5 - br5 : br5 - 0.5, 4) : null;
  const i15 = br15 !== null ? yuv(short ? 0.5 - br15 : br15 - 0.5, 4) : null;
  const absSide = snap?.localL2?.absorption?.side || 'NONE';
  const emilimLehte = (short && absSide === 'ASK') || (!short && absSide === 'BID');
  return {
    i5, i15, ofi5s: l2Ofi5 ?? l1Ofi5 ?? null,
    emilim: absSide, emilimGuven: sayi(snap?.localL2?.absorption?.confidence),
    etiket: emilimLehte ? 'EMILIM_LEHTE' : (i5 !== null && i5 > 0.05 ? 'AKIS_BOSALMA_LEHTE' : 'NOTR')
  };
}

// Durum makinesi. st: sembol başına durum nesnesi (çağıran saklar). stopAt: aynı sembol+yönde son tam STOP zamanı (bıçak tutma kilidi).
// R2544.316: tetikDegerlendir sinyali üretir ama s.atildi mührünü VURMAZ; mühür yalnız tetikMuhurle(st) ile JEV hükmünde veya lot açılışında vurulur.
function tetikDegerlendir(st, { sym, now, mid, k1: k1Ham, k5: k5Ham, snap, stopAt = null } = {}) {
  const bos = durum => ({ sym, at: now, triggered: false, agent: 'ROI_AVCI', durum });
  if (!st || typeof st !== 'object') return bos('DURUM_YOK');
  const k1 = kapaliMumlar(k1Ham, now), k5 = kapaliMumlar(k5Ham, now);
  if (!(mid > 0) || k1.length < 61) return bos('VERI_YOK');
  const acik1 = sonAcikMum(k1Ham, now) || sonAcikMum( snap?.forming1m ? [snap.forming1m] : null, now );
  const g = gerilim(k1, mid);
  const son = k1.at(-1), onceki = k1.slice(-1 - ROI_AVCI.supurmeBar, -1);
  const H15 = Math.max(...onceki.map(c => c.high)), L15 = Math.min(...onceki.map(c => c.low));
  const tepeAday = acik1 ? Math.max(mid, son.high, acik1.high) : Math.max(mid, son.high);
  const dipAday = acik1 ? Math.min(mid, son.low, acik1.low) : Math.min(mid, son.low);
  // Süpürme ömrü
  if (st.supurme && now - st.supurme.at > ROI_AVCI.supurmeOmurMs) { st.supurme = null; st.sonSinyal = null; }
  // Faz 1 + 2: yeni süpürme başlat ya da ucu güncelle
  const yukari = g.a60 >= ROI_AVCI.gerilim60 || (g.a15 >= ROI_AVCI.gerilim15 && g.a60 >= ROI_AVCI.gerilim60Yan);
  const asagi = g.a60 <= -ROI_AVCI.gerilim60 || (g.a15 <= -ROI_AVCI.gerilim15 && g.a60 <= -ROI_AVCI.gerilim60Yan);
  const sp = st.supurme;
  if (sp && sp.yon === 'SHORT') {
    const acikUc = acik1 && (sayi(acik1.closeTime) === null || acik1.closeTime >= sp.at) ? acik1.high : mid;
    const sonUc = son.closeTime >= sp.at - 60000 ? son.high : mid;
    sp.uc = Math.max(sp.uc, mid, sonUc, acikUc);
    if (st.sonSinyal && st.sonSinyal.sweepId === sp.id && sp.uc > st.sonSinyal.roi.ignePx) st.sonSinyal.roi.ignePx = sp.uc;
  }
  if (sp && sp.yon === 'LONG') {
    const acikUc = acik1 && (sayi(acik1.closeTime) === null || acik1.closeTime >= sp.at) ? acik1.low : mid;
    const sonUc = son.closeTime >= sp.at - 60000 ? son.low : mid;
    sp.uc = Math.min(sp.uc, mid, sonUc, acikUc);
    if (st.sonSinyal && st.sonSinyal.sweepId === sp.id && sp.uc < st.sonSinyal.roi.ignePx) st.sonSinyal.roi.ignePx = sp.uc;
  }
  const yeniSeviye = (yon, seviye) => {
    st.supurme = {
      id: `${sym}:${yon}:${now}`, yon, seviye, at: now,
      uc: yon === 'SHORT' ? tepeAday : dipAday,
      a60: g.a60, a15: g.a15, kanit: { likit: false, hacim: false }, atildi: false
    };
    st.sonSinyal = null;
  };
  if (yukari && tepeAday > H15 && (!sp || sp.yon !== 'SHORT' || (sp.atildi && mid > sp.uc0))) yeniSeviye('SHORT', sp?.yon === 'SHORT' && sp.atildi ? Math.max(H15, sp.uc0) : H15);
  else if (asagi && dipAday < L15 && (!sp || sp.yon !== 'LONG' || (sp.atildi && mid < sp.uc0))) yeniSeviye('LONG', sp?.yon === 'LONG' && sp.atildi ? Math.min(L15, sp.uc0) : L15);
  const s = st.supurme;
  if (!s) return bos(yukari || asagi ? 'SUPURME_BEKLENIYOR' : 'GERILIM_YOK');
  if (s.atildi) return bos('ATESLENDI');
  // Kanıt süpürme süresince birikir (patlama geri yutmadan önce olur; açık 1 dk mum hacmi dahil)
  const kn = supurmeKaniti(s.yon, snap, k1, acik1, s.at);
  if (kn.likit) s.kanit.likit = true;
  if (kn.hacim) s.kanit.hacim = true;
  s.kanit.likitUsd = Math.max(s.kanit.likitUsd || 0, kn.likitUsd || 0);
  s.kanit.hacimKat = Math.max(s.kanit.hacimKat || 0, kn.hacimKat || 0);
  // Faz 3 — geri yutma
  const short = s.yon === 'SHORT';
  const icinde = short ? mid < s.seviye : mid > s.seviye;
  const berisinde = short ? mid < s.uc : mid > s.uc;
  // Aktif mühürsüz aday penceresi kontrolü: 45 sn ömür içinde fiyat geçerliyse tekrar sayım yapmadan BEKLIYOR döner (tetikTaze yeniden dener);
  // ömür dolduysa veya fiyat seviyenin dışına taştıysa aday temizlenir (20 dk ATESLENDI kilidine düşmez!).
  if (st.sonSinyal && st.sonSinyal.sweepId === s.id) {
    if (now > st.sonSinyal.expiresAt || !icinde || !berisinde) st.sonSinyal = null;
    else return bos('BEKLIYOR');
  }
  const pencere5 = acik1 ? [...k1.slice(-4), acik1] : k1.slice(-5);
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
  const sg5 = yuv(sigma5(k5), 5), atr1 = yuv(atr1mOran(k1, mid, 14), 5);
  const supurmeSuresiSn = yuv(Math.max(0, (now - s.at) / 1000), 1);
  const akisIslemSayisi = sayi(snap?.orderFlow?.windows?.['60s']?.trades);
  const reaksiyon = reaksiyonGozlemi(s.yon, snap);
  const sig = {
    sym, sweepId: s.id, createdAt: now, expiresAt: now + ROI_AVCI.tetikOmurMs, at: now,
    triggered: true, side: s.yon, agent: 'ROI_AVCI', trigger: 'AVCI_SUPURME_GERI_YUTMA',
    score: cift ? 88 : 80, kinematicBacked: true,
    roi: {
      sweepId: s.id, ignePx: s.uc, seviye: s.seviye, a60: yuv(s.a60), a15: yuv(s.a15),
      sigma5: sg5, atr1, geri: yuv(geri, 3), akisAlis: yuv(br, 3), cift,
      kanit: { ...s.kanit }, supurmeAt: s.at, supurmeSuresiSn, akisIslemSayisi, reaksiyon
    },
    summaryTr: `ROI AVCI: ${short ? 'yukarı' : 'aşağı'} süpürme (%${(s.a60 * 100).toFixed(1)}/60 dk) geri yutuldu • ${s.kanit.likit ? 'tasfiye patlaması' : ''}${s.kanit.likit && s.kanit.hacim ? ' + ' : ''}${s.kanit.hacim ? 'hacim doruğu' : ''} • akış alış %${Math.round(br * 100)} → ${s.yon}`
  };
  st.sonSinyal = sig;
  return sig;
}

// R2544.316 iki fazlı mühür: sinyal yalnız JEV'e gerçekten ulaşıp nihai karar aldığında veya lot açıldığında mühürlenir.
function tetikMuhurle(st, neden = 'JEV_KARAR', now = Date.now()) {
  if (!st || typeof st !== 'object' || !st.supurme) return false;
  st.supurme.atildi = true;
  st.supurme.uc0 = st.supurme.uc;
  st.supurme.muhurNeden = neden;
  st.supurme.muhurAt = now;
  st.sonSinyal = null;
  return true;
}

// JEV öncesi yeniden doğrulama: createdAt / expiresAt sabit kalır (sonsuz ömür uzatma yok);
// ömür (45 sn) içindeyse ve fiyat hâlâ seviyenin içinde + iğnenin berisindeyse taze doğrulama saatiyle döner.
function tetikTaze(st, now, mid = null) {
  const s = st?.sonSinyal;
  if (!s || st?.supurme?.atildi) return null;
  const created = sayi(s.createdAt) ?? s.at;
  const expires = sayi(s.expiresAt) ?? (created + ROI_AVCI.tetikOmurMs);
  if (!(now >= created) || now > expires) return null;
  if (sayi(mid) !== null) {
    const short = s.side === 'SHORT', r = s.roi || {};
    if (short ? !(mid < r.seviye && mid < r.ignePx) : !(mid > r.seviye && mid > r.ignePx)) return null;
  }
  return { ...s, createdAt: created, expiresAt: expires, at: now, verifiedAt: now };
}

// ROI motoru. px: giriş referansı (LONG ask / SHORT bid). bracketMax: coinin Binance kaldıraç sınırı (bilinmiyorsa null).
function planHesapla({ side, px, ignePx, a60, sigma5: sg = null, atr1 = null, cift = false, levTavan = ROI_AVCI.levTavan, bracketMax = null } = {}) {
  const red = neden => ({ ok: false, neden });
  if (side !== 'LONG' && side !== 'SHORT') return red('YON_YOK');
  if (!(px > 0) || !(ignePx > 0)) return red('FIYAT_YOK');
  const d = side === 'LONG' ? 1 : -1;
  const ters = side === 'SHORT' ? (ignePx - px) / px : (px - ignePx) / px;
  if (!(ters > 0)) return red('IGNE_TERS_TARAFTA');
  const tampon = kes(
    Math.max(ROI_AVCI.stopTampon, ROI_AVCI.atr1Kat * (sayi(atr1) || 0), ROI_AVCI.sigmaKat * (sayi(sg) || 0)),
    ROI_AVCI.stopTampon,
    ROI_AVCI.stopTamponTavan
  );
  const dham = ters + tampon;
  if (dham > ROI_AVCI.stopTavan) return red('KOVALAMA');
  const ds = Math.max(dham, ROI_AVCI.stopTaban);
  const lLiq = Math.floor(1 / (ds + ROI_AVCI.bakimMarji + ROI_AVCI.tasfiyeTampon));
  if (lLiq < ROI_AVCI.levTaban) return red('TASFIYE_STOPA_YAKIN');
  const lRisk = Math.floor(ROI_AVCI.riskRoi / ds);
  const br = sayi(bracketMax) > 0 ? Math.floor(bracketMax) : null;
  const tavan = Math.min(levTavan, br ?? levTavan, lLiq);
  const L = Math.max(br !== null ? Math.min(ROI_AVCI.levTaban, br) : ROI_AVCI.levTaban, Math.min(tavan, lRisk));
  const Rs = L * ds;
  if (Rs > ROI_AVCI.stopRoiTavan) return red('STOP_ROI_TAVANI');
  const kappa = cift ? ROI_AVCI.kappaCift : ROI_AVCI.kappaTek;
  const dt = Math.max(ROI_AVCI.hedefKat * ds, kappa * Math.abs(sayi(a60) || 0));
  const Rt = kes(L * dt, ROI_AVCI.rtMin, ROI_AVCI.rtMax);
  const tp1 = kes(0.5 * Rt, ROI_AVCI.tp1Min, ROI_AVCI.tp1Max);
  const tp3 = kes(Rt + ROI_AVCI.tp3Ek, Math.max(ROI_AVCI.tp3Min, Rt + 0.10), ROI_AVCI.tp3Max);
  const kademeler = [tp1, Rt, tp3].map((roi, i) => ({
    adim: i + 1, roi: yuv(roi), m: yuv(roi / L + ROI_AVCI.ucret, 6), pay: ROI_AVCI.paylar[i],
    px: px * (1 + d * (roi / L + ROI_AVCI.ucret))
  }));
  // R2544.316 gölge beklenti hesabı (Kural 0.11 uyumlu: veto üretmez, yalnız karne ve JEV bağlamına yazılır)
  const p0 = cift ? 0.55 : 0.47;
  const beklenenKazancRoi = ROI_AVCI.paylar[0] * tp1 + ROI_AVCI.paylar[1] * Rt + ROI_AVCI.paylar[2] * tp3;
  const ucretRoi = L * ROI_AVCI.ucret;
  const pGereken = yuv((Rs + ucretRoi) / Math.max(1e-6, beklenenKazancRoi + Rs), 4);
  const golge = {
    p0, pGereken,
    deltaPStarSaf: yuv(p0 * beklenenKazancRoi - (1 - p0) * Rs - ucretRoi, 4),
    tampon: yuv(tampon, 6), atr1: sayi(atr1), sigma5: sayi(sg), cift: Boolean(cift)
  };
  return {
    ok: true, surum: ROI_AVCI.surum, side, px, L, ds: yuv(ds, 6), Rs: yuv(Rs), Rt: yuv(Rt), cift: Boolean(cift),
    stopPx: px * (1 - d * ds), lLiq, lRisk, kademeler, enUzunMs: ROI_AVCI.enUzunMs, golge,
    ozetTr: `ROI merdiveni ${L}x: stop −%${Math.round(Rs * 100)} ROI • K1 +%${Math.round(tp1 * 100)} (%25) • K2 +%${Math.round(Rt * 100)} (%45) • K3 +%${Math.round(tp3 * 100)} (%30, iz süren)`
  };
}

// R2544.316: gerçek dolum fiyatı (entryPx) ve gerçekleşen kaldıraç (lev) belli olduğunda kademe yüzdeleri ve fiyatları yeniden ölçeklenir.
function dolumdanYenidenHesapla(roiAvci, { side, entryPx, lev, stopPx } = {}) {
  if (!roiAvci || !Array.isArray(roiAvci.kademeler) || !(entryPx > 0)) return roiAvci;
  const L = sayi(lev) > 0 ? lev : (sayi(roiAvci.L) || ROI_AVCI.levTaban);
  const d = side === 'LONG' ? 1 : -1;
  const ds = sayi(stopPx) > 0 ? yuv(Math.abs(entryPx - stopPx) / entryPx, 6) : roiAvci.ds;
  const Rs = ds !== null ? yuv(L * ds) : roiAvci.Rs;
  const kademeler = roiAvci.kademeler.map((k, i) => {
    const roi = sayi(k.roi) ?? 0.30;
    const m = yuv(roi / L + ROI_AVCI.ucret, 6);
    return { adim: k.adim || (i + 1), roi: yuv(roi), m, pay: sayi(k.pay) ?? ROI_AVCI.paylar[i] ?? 0.3, px: entryPx * (1 + d * m) };
  });
  return { ...roiAvci, surum: ROI_AVCI.surum, L, ds, Rs, kademeler };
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

// Yönetim kararı (saf).
// R2544.316: (1) K1/K2 MARKET kademesi yalnız ANLIK uygulanabilir kâr (cur >= k.m) eşikteyken tetiklenir (geri çekilmiş fiyatta kötü dolum önlenir);
// (2) K2→K3 iz süren stop k1.m noktasından süreklilikle başlar: k1.m + 0.60 * (best - k2.m) (sıçrama yok).
function yonetimKarari(lot, now) {
  const r = lot?.roiAvci;
  if (!r || !Array.isArray(r.kademeler) || r.kademeler.length < 3) return null;
  const best = sayi(lot.bestPct) || 0, cur = sayi(lot.curPct) || 0, lev = sayi(lot.leverage) || ROI_AVCI.levTaban;
  const [k1, k2, k3] = r.kademeler, adim = sayi(r.adim) || 0;
  if (sayi(lot.openedAt) !== null && now - lot.openedAt >= (sayi(r.enUzunMs) || ROI_AVCI.enUzunMs)) return { tip: 'KAPAT', neden: 'ROI_SURE' };
  if (adim === 0 && cur >= k1.m) return { tip: 'KADEME', adim: 1, pay: k1.pay, stopPct: ROI_AVCI.kilitRoi1 / lev + ROI_AVCI.ucret, faz: 'BASABAS' };
  if (adim === 1 && cur >= k2.m) return { tip: 'KADEME', adim: 2, pay: k2.pay, stopPct: k1.m, faz: 'IZ_SUREN' };
  if (adim >= 2) {
    if (cur >= k3.m) return { tip: 'KAPAT', neden: 'ROI_HEDEF' };
    if (best > k2.m) return { tip: 'IZ', stopPct: k1.m + ROI_AVCI.izOran * (best - k2.m) };
  }
  return null;
}

// Gerçekleşen net ROI (marja göre): kapanış kaydındaki net $ / marj.
function netRoi(netUsd, marj) {
  return sayi(netUsd) !== null && sayi(marj) > 0 ? yuv(netUsd / marj, 4) : null;
}

// R2544.316: Kumulatif Net ROI (Sn), Bernoulli SPRT ve atlanan kalkan karşı-olgusal (counterfactual) karnesi.
// Yalnız danışma/gözlem amaçlıdır (Kural 0.11: kullanıcı ayarını veya lot sayısını kendiliğinden değiştirmez).
function karneHesapla(kayitlar = []) {
  const kalkanAdlari = ['TERS_TREND', 'KURUMSAL_AKIS', 'GIRIS_KALKANI', 'MIKRO_TUZAK'];
  const kalkanKarne = Object.fromEntries(kalkanAdlari.map(k => [k, { keserdiN: 0, keserdiUsd: 0, kesmezdiN: 0, kesmezdiUsd: 0 }]));
  const gecerli = (Array.isArray(kayitlar) ? kayitlar : []).filter(x => x && x.roiAvci && sayi(x.netUsd) !== null);
  let netToplam = 0, sn = 0, kazanan = 0, sprtS = 0;
  const p0 = 0.40, p1 = 0.58;
  const llrWin = Math.log(p1 / p0), llrLoss = Math.log((1 - p1) / (1 - p0));
  const sprtUst = yuv(Math.log((1 - 0.10) / 0.10), 4), sprtAlt = yuv(Math.log(0.10 / (1 - 0.10)), 4);
  for (const x of gecerli) {
    const u = sayi(x.netUsd) || 0;
    const marj = sayi(x.marginQuote) > 0 ? x.marginQuote : 40;
    const r = sayi(x.roiAvci?.netRoi) !== null ? x.roiAvci.netRoi : (u / marj);
    netToplam += u;
    sn += r;
    if (u > 0) { kazanan++; sprtS += llrWin; } else { sprtS += llrLoss; }
    const atlanan = new Set(Array.isArray(x.roiAvci?.kalkan) ? x.roiAvci.kalkan.map(item => typeof item === 'string' ? item : item?.ad).filter(Boolean) : []);
    for (const ad of kalkanAdlari) {
      if (atlanan.has(ad)) { kalkanKarne[ad].keserdiN++; kalkanKarne[ad].keserdiUsd = yuv(kalkanKarne[ad].keserdiUsd + u, 2); }
      else { kalkanKarne[ad].kesmezdiN++; kalkanKarne[ad].kesmezdiUsd = yuv(kalkanKarne[ad].kesmezdiUsd + u, 2); }
    }
  }
  const n = gecerli.length;
  const winPct = n ? Math.round((100 * kazanan) / n) : null;
  const kumulatifNetRoi = yuv(sn, 4);
  const sprt = yuv(sprtS, 4);
  let durum = 'VERI_TOPLANIYOR';
  if (n >= 30 && kumulatifNetRoi >= 2.50 && winPct >= 45) durum = '2_LOTA_UYGUN';
  else if ((n >= 15 && kumulatifNetRoi <= -1.35) || (n >= 8 && sprt <= sprtAlt)) durum = 'ROI_KARNE_ALT_SINIR';
  else if (n >= 10) durum = 'IZLENIYOR';
  return {
    n, kazanan, winPct, netUsd: yuv(netToplam, 2),
    kumulatifNetRoi, ortNetRoi: n ? yuv(sn / n, 4) : null,
    sprtS: sprt, sprtAlt, sprtUst, durum, kalkanKarne
  };
}

module.exports = {
  ROI_AVCI, tetikDegerlendir, tetikMuhurle, tetikTaze, planHesapla, dolumdanYenidenHesapla,
  merdivenMiktarlari, yonetimKarari, netRoi, karneHesapla, gerilim, sigma5, atr1mOran,
  sonAcikMum, supurmeKaniti, akisOrani, reaksiyonGozlemi
};
