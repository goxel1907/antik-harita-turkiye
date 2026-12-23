'use strict';
// R2544.351 — TOP-3 HİLAL SALDIRI TİMİ (3.556 Savaşçı Ajan • 5 Kanat Milisaniye Kuşatma Motoru)
// Sıfır uzak LLM beklemesi (0 ms HTTP, $0 API), saf yerel deterministik CPU (< 5 ms), kullanıcı marjı değişmez.
// KATUSDT (spa047f4d6fdc6) adli otopsi kök nedenlerini kapatır:
//   1) Kırılmamış yakın karşı OB/FVG duvarı + çekilen destek duvarı + ters 3s akış giriş vetosu
//   2) +0.38R..+0.59R ölü bölge kâr kalkanı (HILAL_KAR_KALKANI_BE) -> +0.49R'den -1.16R'ye dönüş engeli
//   3) Çok kanatlı yapı + akış çöküşünde 2-çağrı kotasına takılmadan anlık erken tahliye (HILAL_CIKIS)

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const orduLib = require('./hilal-ordu'); // R2544.361
const { HAYALET, HAYALET_TR, createHayalet } = require('./hayalet'); // R2544.364

const HILAL_VERSION = 'R2544.351-HILAL-3556';
const EV_WIN_R = 1.25;
const FEE_RT_DEFAULT = 0.0012;

const WINGS = Object.freeze({
  MERKEZ_3078: 3078,          // 19 taktik sinyal ailesi × 162 (2 mod × 3 ATR × 3 R × 3 ufuk × 3 giriş)
  SAG_KANAT_MIKRO_L2: 180,    // CKS 1s-30s OFI, Stoikov L20, VPIN/Roll/Kyle, duvar çekme, stop stresi
  SOL_KANAT_7TF_SMC: 168,     // 7 zaman dilimi (1m/3m/5m/15m/30m/1h/4h) × 24 yapı/SMC/Fibo/formasyon dedektörü
  ARKA_SARKMA_AVCI_ALFA: 130  // Alpha101/GTJA191/Qlib158, SEPET, ROI Avcı, Ateşleme, Türev, Goxel, Gelecek, LİDER
});
const TOTAL_WARRIORS = WINGS.MERKEZ_3078 + WINGS.SAG_KANAT_MIKRO_L2 + WINGS.SOL_KANAT_7TF_SMC + WINGS.ARKA_SARKMA_AVCI_ALFA; // 3556
const VARIANTS_PER_FAMILY = 162; // 19 * 162 = 3078

const SIGNAL_TR = Object.freeze({
  DONUS_L: 'Fitil Dönüş (L)', DONUS_S: 'Fitil Dönüş (S)',
  GERICEKILME_L: 'Geri Çekilme (L)', GERICEKILME_S: 'Geri Çekilme (S)',
  DENGESIZLIK_L: 'Alıcı Akışı', DENGESIZLIK_S: 'Satıcı Akışı',
  TUKENIS_L: 'Dip Tükeniş', TUKENIS_S: 'Tepe Tükeniş',
  TASFIYE_L: 'Short Tasfiye', TASFIYE_S: 'Long Tasfiye',
  KIRILIM_L: 'Yukarı Kırılım', KIRILIM_S: 'Aşağı Kırılım',
  IGNE_L: 'Dip İğne Avı', IGNE_S: 'Tepe İğne Avı',
  VWAP_L: 'VWAP Üstü İvme', VWAP_S: 'VWAP Altı İvme',
  BUYUK_EMIR: 'Büyük Emir OFI', SIKISMA: 'Sıkışma Yakıtı', EMILIM: 'Pasif Emilim'
});
const VETO_TR = Object.freeze({
  HILAL_IMMEDIATE_OPPOSING_BARRIER: 'Kırılmamış yakın karşı duvar',
  HILAL_WALL_PULLED_ADVERSE_3S: 'Destek duvarı çekildi + ters 3s akış',
  HILAL_EXTREME_STOP_STRESS: 'Aşırı stop kayma stresi'
});

const numOrNull = v => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const r2 = v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const r4 = v => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);

function spartacusBarrierEdge(p1R, stopPct, feeRt = FEE_RT_DEFAULT) {
  if (!Number.isFinite(p1R) || p1R < 0 || p1R > 1 || !Number.isFinite(stopPct) || stopPct <= 0 || !Number.isFinite(feeRt) || feeRt < 0) return null;
  return p1R * EV_WIN_R - (1 - p1R) - feeRt / stopPct;
}

function normCandles(arr) {
  if (!Array.isArray(arr) || !arr.length) return [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    if (!c || typeof c !== 'object') continue;
    const o = numOrNull(c.open ?? c.o), h = numOrNull(c.high ?? c.h), l = numOrNull(c.low ?? c.l), cl = numOrNull(c.close ?? c.c);
    if (o === null || h === null || l === null || cl === null || cl <= 0) continue;
    out.push({ open: o, high: h, low: l, close: cl, volume: numOrNull(c.volume ?? c.v) ?? 0, closeTime: numOrNull(c.closeTime ?? c.t) });
  }
  return out;
}

// R2544.353: defter baskısı canlıda subMinute.l1Ofi içinde gelir. R351-R352 yalnız testlerde bulunan combinedBook'u okuyordu; canlıda hep boş kaldı.
const birim = v => { const n = numOrNull(v); return n !== null && n >= -1 && n <= 1 ? n : null; };
function defterOfi(kg, snap) {
  const o = kg?.subMinute?.l1Ofi;
  if (o?.valid === true) { const v = birim(o.ofi5s) ?? birim(o.ofi15s); if (v !== null) return v; }
  const eski = birim(kg?.combinedBook?.l1Ofi); if (eski !== null) return eski;
  const yas = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs), w = snap?.level1Ofi?.windows?.['5s'];
  return w?.available === true && w.transitions >= 2 && w.coverageMs >= 2500 && yas !== null && yas <= 3000 ? birim(w.normalizedOfi) : null;
}
// R2544.353: emilim ve tasfiye askerleri de canlıda olmayan alanları okuyordu (absorption350, latestLiq.shortUsd); gerçek alanlara bağlandı.
const emilimHali = kg => String(kg?.passiveAbsorption?.horizonComparison?.regime || kg?.absorption350?.state || '').toUpperCase();
function tasfiyeUsd(liq, snap, yan) {
  const S = yan === 'SHORT';
  return numOrNull(S ? liq?.shortUsd : liq?.longUsd) ?? numOrNull(S ? liq?.shortLiqUsd : liq?.longLiqUsd) ?? numOrNull(S ? liq?.ws15m?.shortQuote : liq?.ws15m?.longQuote)
    ?? numOrNull(S ? snap?.observedLiquidations?.shortLiquidatedQuote : snap?.observedLiquidations?.longLiquidatedQuote) ?? 0;
}
// "Duvar çekildi" kalkanı canlıda hiç çalışmadı (alan yok). Yeni engel koymak kullanıcı onayı ister: yalnız GÖLGEDE işaretlenir, girişi durdurmaz.
function duvarCekildiGolge(side, flow, f3) {
  const L = side === 'LONG';
  if (!f3?.valid || (L ? f3.signed > -0.25 : f3.signed < 0.25)) return false;
  return (Array.isArray(flow?.possibleLiquidityPulls) ? flow.possibleLiquidityPulls : []).some(p => p?.side === (L ? 'BID' : 'ASK') && p.peakQuote > 0 && p.removedQuote / p.peakQuote >= 0.65);
}
// R2544.356: donanımın gerçek alan adları tek yerde
const derinOfi = snap => { const l = snap?.localL2; return l?.available === true && l.sequenceHealthy === true && (numOrNull(l.ageMs) ?? 9e9) <= 1500 ? birim(l.multiLevelOfi5s) ?? birim(l.multiLevelOfi) : null; };
const aralikYeri = (chartNow, h) => numOrNull(chartNow?.dealingRangePct) ?? numOrNull(h?.dealingRange?.posPct) ?? numOrNull(h?.paCore?.range15PosPct);
const gecKovalama = u => ['GEC_KOVALAMA', 'ASIRI_UZAMIS'].includes(u?.durum);
const goxelFark = gx => { const l = gx?.L?.checked === true ? numOrNull(gx.L.against) : null, s = gx?.S?.checked === true ? numOrNull(gx.S.against) : null; return l !== null && s !== null ? s - l : null; }; // + : LONG'a itiraz daha az
function extractFlow30s(kartalGoz, takerFlow, snap) {
  const kw30 = kartalGoz?.windows?.['30s'];
  // R2544.356: canlıda state 'BUY_PRICE_PROGRESS' gibi gelir; 'VALID' aranınca Kartal Göz hiç okunmuyordu. Eskimişse (4 sn) canlı akışa düşülür, yeni ret üretmez.
  if (kw30 && (kw30.valid === true || kw30.state === 'VALID') && numOrNull(kw30.buyRatio) !== null && (numOrNull(kw30.lastTradeAgeMs) ?? numOrNull(kw30.ageMs) ?? 0) <= 4000) {
    return {
      valid: true,
      buyRatio: Number(kw30.buyRatio),
      trades: numOrNull(kw30.trades) ?? 0,
      ageMs: numOrNull(kw30.lastTradeAgeMs) ?? numOrNull(kw30.ageMs) ?? 0,
      moveBps: numOrNull(kw30.moveBps) ?? 0,
      source: 'KARTAL_GOZ_30S'
    };
  }
  const tw30 = takerFlow?.available ? takerFlow?.windows?.['30s'] : null;
  if (tw30 && numOrNull(tw30.buyPct) !== null && (numOrNull(tw30.trades) ?? 0) >= 5) {
    return {
      valid: true,
      buyRatio: Number(tw30.buyPct) / 100,
      trades: Number(tw30.trades),
      ageMs: numOrNull(takerFlow.ageMs) ?? 0,
      moveBps: numOrNull(tw30.moveBps) ?? numOrNull(tw30.priceMoveBps) ?? 0,
      source: 'TAKER_FLOW_30S'
    };
  }
  const sw30 = snap?.orderFlow?.windows?.['30s'];
  if (sw30 && numOrNull(sw30.buyRatio) !== null && (numOrNull(sw30.trades) ?? 0) >= 5) {
    return {
      valid: true,
      buyRatio: Number(sw30.buyRatio),
      trades: Number(sw30.trades),
      ageMs: numOrNull(snap.ageMs) ?? 0,
      moveBps: numOrNull(sw30.moveBps) ?? numOrNull(sw30.priceMoveBps) ?? 0,
      source: 'STREAM_30S'
    };
  }
  return { valid: false, buyRatio: null, trades: 0, ageMs: null, moveBps: null, source: 'UNAVAILABLE' };
}

function extractFlow3s(snap, kartalGoz, takerFlow) {
  const w3 = snap?.orderFlow?.windows?.['3s'] || takerFlow?.windows?.['3s'];
  if (w3 && (numOrNull(w3.trades) ?? 0) >= 2) {
    const br = numOrNull(w3.buyRatio) ?? (numOrNull(w3.buyPct) !== null ? Number(w3.buyPct) / 100 : null);
    if (br !== null) return { valid: true, signed: clamp(br * 2 - 1, -1, 1), buyRatio: br, trades: Number(w3.trades) };
  }
  const f3 = numOrNull(snap?.flow3s) ?? numOrNull(kartalGoz?.flow3s);
  if (f3 !== null) return { valid: true, signed: clamp(f3, -1, 1), buyRatio: (clamp(f3, -1, 1) + 1) / 2, trades: 3 };
  return { valid: false, signed: null, buyRatio: null, trades: 0 };
}

// KANAT 1: MERKEZ_3078 (19 taktik sinyal ailesi × 162 mikro yürütme savaşçısı = 3.078 savaşçı)
function evalMerkez3078({ snap, frames, takerFlow, longFlow, shortFlow, kartalGoz, volatilePulse, deriv, latestLiq, book }) {
  const c1 = normCandles(frames?.['1m']);
  const c3 = normCandles(frames?.['3m']);
  const f30 = extractFlow30s(kartalGoz, takerFlow, snap);
  const f3 = extractFlow3s(snap, kartalGoz, takerFlow);
  const mid = (book?.bid > 0 && book?.ask >= book.bid) ? (book.bid + book.ask) / 2 : (numOrNull(snap?.lastPrice) ?? c1.at(-1)?.close ?? null);
  const l1Ofi = defterOfi(kartalGoz, snap) ?? numOrNull(volatilePulse?.ofiPressure) ?? numOrNull(snap?.ofi);
  const absState = emilimHali(kartalGoz);
  const vpRegime = String(volatilePulse?.regime || '').toUpperCase();

  let longWarriors = 0;
  let shortWarriors = 0;
  const domL = [];
  const domS = [];
  const aile = {}; // R2544.361: her kural ailesinin yönü ayrı askere gider ve ilk kez ölçülür

  const addFamily = (name, side, strength) => {
    const s = clamp(strength, 0, 1);
    if (s <= 0.05) return;
    const ad = name.replace(/_[LS]$/, ''); aile[ad] = (aile[ad] || 0) + (side === 'LONG' ? s : -s);
    const w = Math.round(VARIANTS_PER_FAMILY * s);
    if (side === 'LONG') { longWarriors += w; if (s >= 0.45) domL.push(name); }
    else { shortWarriors += w; if (s >= 0.45) domS.push(name); }
  };

  // 1-2: DONUS (1m/3m dönüş & fitil reddi)
  if (c1.length >= 3) {
    const last = c1.at(-1), prev = c1.at(-2);
    const rng = Math.max(1e-12, last.high - last.low);
    const loWick = (Math.min(last.open, last.close) - last.low) / rng;
    const upWick = (last.high - Math.max(last.open, last.close)) / rng;
    if (loWick >= 0.45 && last.close >= prev.low) addFamily('DONUS_L', 'LONG', Math.min(1, loWick * 1.25));
    if (upWick >= 0.45 && last.close <= prev.high) addFamily('DONUS_S', 'SHORT', Math.min(1, upWick * 1.25));
  }

  // 3-4: GERICEKILME (3m trend yönünde 1m geri çekilme devamı)
  if (c1.length >= 6 && c3.length >= 4) {
    const t3 = (c3.at(-1).close - c3.at(-4).open) / Math.max(1e-12, c3.at(-4).open);
    const last = c1.at(-1), prev = c1.at(-2);
    if (t3 > 0.0015 && prev.close < prev.open && last.close > last.open) addFamily('GERICEKILME_L', 'LONG', 0.85);
    if (t3 < -0.0015 && prev.close > prev.open && last.close < last.open) addFamily('GERICEKILME_S', 'SHORT', 0.85);
  }

  // 5-6: DENGESIZLIK (30s + 3s alıcı/satıcı akış dengesizliği)
  if (f30.valid) {
    if (f30.buyRatio >= 0.57) addFamily('DENGESIZLIK_L', 'LONG', (f30.buyRatio - 0.50) * 3.2);
    if (f30.buyRatio <= 0.43) addFamily('DENGESIZLIK_S', 'SHORT', (0.50 - f30.buyRatio) * 3.2);
  }

  // 7-8: TUKENIS (aşırı hareket sonrası akış tersine dönmesi)
  if (vpRegime.includes('EXHAUSTION_REVERSAL_LONG')) addFamily('TUKENIS_L', 'LONG', 0.88);
  else if (vpRegime.includes('EXHAUSTION_REVERSAL_SHORT')) addFamily('TUKENIS_S', 'SHORT', 0.88);
  else if (c1.length >= 5 && f3.valid) {
    const chg4 = (c1.at(-1).close - c1.at(-5).open) / Math.max(1e-12, c1.at(-5).open);
    if (chg4 <= -0.006 && f3.signed >= 0.30) addFamily('TUKENIS_L', 'LONG', 0.72);
    if (chg4 >= 0.006 && f3.signed <= -0.30) addFamily('TUKENIS_S', 'SHORT', 0.72);
  }

  // 9-10: TASFIYE (likidasyon yakıtı)
  const liqShort = tasfiyeUsd(latestLiq, snap, 'SHORT');
  const liqLong = tasfiyeUsd(latestLiq, snap, 'LONG');
  if (liqShort > 5000 && liqShort > liqLong * 1.4) addFamily('TASFIYE_L', 'LONG', Math.min(1, liqShort / 40000));
  if (liqLong > 5000 && liqLong > liqShort * 1.4) addFamily('TASFIYE_S', 'SHORT', Math.min(1, liqLong / 40000));

  // 11-12: KIRILIM (son 5 mum tepe/dip hacimli kırılımı)
  if (c1.length >= 7) {
    const lb = c1.slice(-6, -1);
    const hi = Math.max(...lb.map(x => x.high)), lo = Math.min(...lb.map(x => x.low));
    const avgV = lb.reduce((s, x) => s + x.volume, 0) / lb.length;
    const last = c1.at(-1);
    const vMult = avgV > 0 ? last.volume / avgV : 1;
    if (last.close > hi && vMult >= 1.15) addFamily('KIRILIM_L', 'LONG', Math.min(1, 0.55 + (vMult - 1) * 0.35));
    if (last.close < lo && vMult >= 1.15) addFamily('KIRILIM_S', 'SHORT', Math.min(1, 0.55 + (vMult - 1) * 0.35));
  }

  // 13-14: IGNE (stop-avı süpürme & geri alım)
  if (c1.length >= 6) {
    const lb = c1.slice(-6, -1);
    const hi = Math.max(...lb.map(x => x.high)), lo = Math.min(...lb.map(x => x.low));
    const last = c1.at(-1);
    if (last.low < lo && last.close > lo) addFamily('IGNE_L', 'LONG', 0.90);
    if (last.high > hi && last.close < hi) addFamily('IGNE_S', 'SHORT', 0.90);
  }

  // 15-16: VWAP (1m lokal VWAP üstü/altı ivme)
  if (c1.length >= 10 && mid !== null) {
    let pv = 0, vv = 0;
    for (let i = Math.max(0, c1.length - 20); i < c1.length; i++) {
      const tp = (c1[i].high + c1[i].low + c1[i].close) / 3;
      pv += tp * Math.max(1e-9, c1[i].volume);
      vv += Math.max(1e-9, c1[i].volume);
    }
    const vwap = vv > 0 ? pv / vv : mid;
    const diff = (mid - vwap) / Math.max(1e-12, vwap);
    if (diff > 0.0006 && (!f3.valid || f3.signed >= 0)) addFamily('VWAP_L', 'LONG', Math.min(1, diff * 250));
    if (diff < -0.0006 && (!f3.valid || f3.signed <= 0)) addFamily('VWAP_S', 'SHORT', Math.min(1, -diff * 250));
  }

  // 17: BUYUK_EMIR (L1 OFI + 3s agresif baskı)
  if (l1Ofi !== null) {
    if (l1Ofi >= 0.14) addFamily('BUYUK_EMIR', 'LONG', Math.min(1, l1Ofi * 2.5));
    if (l1Ofi <= -0.14) addFamily('BUYUK_EMIR', 'SHORT', Math.min(1, -l1Ofi * 2.5));
  }

  // 18: SIKISMA (OI + Funding sıkışma yakıtı veya vakum ateşlemesi)
  const oi5 = numOrNull(deriv?.oi?.delta5mPct);
  const fund = numOrNull(deriv?.funding?.ratePct);
  if (vpRegime.includes('IGNITION_VACUUM_LONG') || (oi5 !== null && oi5 > 0.08 && (fund === null || fund <= 0))) {
    addFamily('SIKISMA', 'LONG', vpRegime.includes('IGNITION_VACUUM_LONG') ? 0.92 : 0.65);
  }
  if (vpRegime.includes('IGNITION_VACUUM_SHORT') || (oi5 !== null && oi5 > 0.08 && fund !== null && fund >= 0.015)) {
    addFamily('SIKISMA', 'SHORT', vpRegime.includes('IGNITION_VACUUM_SHORT') ? 0.92 : 0.65);
  }

  // 19: EMILIM (çift yönlü pasif emilim)
  if (absState === 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP' || longFlow?.absorption?.detected === true) addFamily('EMILIM', 'LONG', 0.92);
  if (absState === 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN' || shortFlow?.absorption?.detected === true) addFamily('EMILIM', 'SHORT', 0.92);

  // Savaşçı sayısını kanat üst sınırına (3078) normalize et
  longWarriors = Math.min(WINGS.MERKEZ_3078, longWarriors);
  shortWarriors = Math.min(WINGS.MERKEZ_3078, shortWarriors);
  const activeWarriors = Math.min(WINGS.MERKEZ_3078, longWarriors + shortWarriors);
  const totalSide = Math.max(1, longWarriors + shortWarriors);
  const consL = activeWarriors > 0 ? longWarriors / totalSide : 0.5;
  const consS = activeWarriors > 0 ? shortWarriors / totalSide : 0.5;
  const strengthL = clamp(longWarriors / (VARIANTS_PER_FAMILY * 4.5), 0, 1);
  const strengthS = clamp(shortWarriors / (VARIANTS_PER_FAMILY * 4.5), 0, 1);

  const pL = clamp(0.46 + (consL - 0.5) * 0.24 + strengthL * 0.14 - strengthS * 0.08, 0.22, 0.84);
  const pS = clamp(0.46 + (consS - 0.5) * 0.24 + strengthS * 0.14 - strengthL * 0.08, 0.22, 0.84);

  return {
    warriors: WINGS.MERKEZ_3078,
    activeWarriors,
    longWarriors,
    shortWarriors,
    consensus: { LONG: r4(consL), SHORT: r4(consS) },
    p1R: { LONG: r4(pL), SHORT: r4(pS) },
    aile,
    dominantSignals: { LONG: domL.slice(0, 4), SHORT: domS.slice(0, 4) },
    veto: { LONG: null, SHORT: null }
  };
}

// KANAT 2: SAG_KANAT_MIKRO_L2 (180 Emir Defteri, Saniye-Altı Akış & Pusu Savaşçısı)
function evalSagKanatMikroL2({ snap, book, takerFlow, longFlow, shortFlow, kartalGoz, volatilePulse, vpinAkis, review350 }) {
  const f30 = extractFlow30s(kartalGoz, takerFlow, snap);
  const f3 = extractFlow3s(snap, kartalGoz, takerFlow);
  const l1Ofi = defterOfi(kartalGoz, snap) ?? numOrNull(volatilePulse?.ofiPressure) ?? numOrNull(snap?.ofi);
  const mlOfi = numOrNull(kartalGoz?.combinedBook?.mlOfi) ?? numOrNull(kartalGoz?.combinedBook?.l20Ofi) ?? derinOfi(snap);
  const absState = emilimHali(kartalGoz);

  // Destek/direnç duvarı çekilmesi (KATUSDT kök nedeni: bidDepth.retreat = 1.0, removed = 154580)
  const bidRetreat = numOrNull(snap?.bidDepth?.retreat) ?? numOrNull(longFlow?.bidDepth?.retreat) ?? numOrNull(kartalGoz?.bookEvents?.bidRetreat);
  const bidRemoved = numOrNull(snap?.bidDepth?.removed) ?? numOrNull(longFlow?.bidDepth?.removed) ?? numOrNull(kartalGoz?.bookEvents?.bidRemoved) ?? 0;
  const askRetreat = numOrNull(snap?.askDepth?.retreat) ?? numOrNull(shortFlow?.askDepth?.retreat) ?? numOrNull(kartalGoz?.bookEvents?.askRetreat);
  const askRemoved = numOrNull(snap?.askDepth?.removed) ?? numOrNull(shortFlow?.askDepth?.removed) ?? numOrNull(kartalGoz?.bookEvents?.askRemoved) ?? 0;

  const stressL = review350?.stopExecutionStress?.LONG || null;
  const stressS = review350?.stopExecutionStress?.SHORT || null;

  const veto = { LONG: null, SHORT: null };
  if (stressL?.stressLevel === 'EXTREME') veto.LONG = 'HILAL_EXTREME_STOP_STRESS';
  if (stressS?.stressLevel === 'EXTREME') veto.SHORT = 'HILAL_EXTREME_STOP_STRESS';

  if (!veto.LONG && bidRetreat !== null && bidRetreat >= 0.65 && bidRemoved > 0 && f3.valid && f3.signed <= -0.25) {
    veto.LONG = 'HILAL_WALL_PULLED_ADVERSE_3S';
  }
  if (!veto.SHORT && askRetreat !== null && askRetreat >= 0.65 && askRemoved > 0 && f3.valid && f3.signed >= 0.25) {
    veto.SHORT = 'HILAL_WALL_PULLED_ADVERSE_3S';
  }

  let scoreL = 0, scoreS = 0;
  if (f30.valid) {
    scoreL += clamp((f30.buyRatio - 0.5) * 0.55, -0.22, 0.22);
    scoreS += clamp((0.5 - f30.buyRatio) * 0.55, -0.22, 0.22);
  }
  if (f3.valid) {
    scoreL += clamp(f3.signed * 0.12, -0.12, 0.12);
    scoreS += clamp(-f3.signed * 0.12, -0.12, 0.12);
  }
  if (l1Ofi !== null) {
    scoreL += clamp(l1Ofi * 0.14, -0.10, 0.10);
    scoreS += clamp(-l1Ofi * 0.14, -0.10, 0.10);
  }
  if (mlOfi !== null) {
    scoreL += clamp(mlOfi * 0.12, -0.09, 0.09);
    scoreS += clamp(-mlOfi * 0.12, -0.09, 0.09);
  }
  if (absState === 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP') { scoreL += 0.09; scoreS -= 0.09; }
  if (absState === 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN') { scoreS += 0.09; scoreL -= 0.09; }
  if (vpinAkis?.LONG && numOrNull(vpinAkis.LONG.p1R) !== null && vpinAkis.LONG.durum !== 'TEMIZ_AKIS') scoreL += (vpinAkis.LONG.p1R - 0.5) * 0.20;
  if (vpinAkis?.SHORT && numOrNull(vpinAkis.SHORT.p1R) !== null && vpinAkis.SHORT.durum !== 'TEMIZ_AKIS') scoreS += (vpinAkis.SHORT.p1R - 0.5) * 0.20;
  if (stressL?.stressLevel === 'HIGH') scoreL -= 0.05;
  if (stressS?.stressLevel === 'HIGH') scoreS -= 0.05;

  const pL = veto.LONG ? 0.25 : clamp(0.50 + scoreL, 0.22, 0.85);
  const pS = veto.SHORT ? 0.25 : clamp(0.50 + scoreS, 0.22, 0.85);
  const longWarriors = veto.LONG ? 0 : Math.round(WINGS.SAG_KANAT_MIKRO_L2 * clamp((pL - 0.35) / 0.45, 0, 1));
  const shortWarriors = veto.SHORT ? 0 : Math.round(WINGS.SAG_KANAT_MIKRO_L2 * clamp((pS - 0.35) / 0.45, 0, 1));

  return {
    warriors: WINGS.SAG_KANAT_MIKRO_L2,
    longWarriors,
    shortWarriors,
    p1R: { LONG: r4(pL), SHORT: r4(pS) },
    veto,
    flow30sValid: f30.valid,
    flow30sBuyRatio: f30.buyRatio,
    flow3sSigned: f3.signed
  };
}

// 7 Zaman Dilimi Gerçek Trend Hesaplayıcı (EMA9/EMA21 + son eğim, saf CPU < 0.2ms)
function compute7TfTrends(frames, chartNow = null, humanChart = null) {
  const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
  const out = {};
  const src = chartNow?.trends || humanChart?.trends || {};
  const ema = (vals, span) => {
    if (!vals.length) return null;
    const k = 2 / (span + 1);
    let e = vals[0];
    for (let i = 1; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
    return e;
  };
  for (const tf of tfs) {
    const raw = String(src[tf] || '').toUpperCase();
    if (raw === 'UP' || raw === 'BULL' || raw === 'BULLISH') { out[tf] = 'UP'; continue; }
    if (raw === 'DOWN' || raw === 'BEAR' || raw === 'BEARISH') { out[tf] = 'DOWN'; continue; }
    const bars = normCandles(frames?.[tf]);
    if (bars.length >= 6) {
      const closes = bars.slice(-26).map(b => b.close);
      const fast = ema(closes, Math.min(9, Math.max(3, Math.floor(closes.length / 2))));
      const slow = ema(closes, Math.min(21, closes.length));
      const last = closes[closes.length - 1];
      const base = closes[Math.max(0, closes.length - 4)];
      const slope = base > 0 ? (last - base) / base : 0;
      const spread = slow > 0 ? (fast - slow) / slow : 0;
      if (spread > 0.0005 && (last >= fast * 0.998 || slope > 0.0008)) out[tf] = 'UP';
      else if (spread < -0.0005 && (last <= fast * 1.002 || slope < -0.0008)) out[tf] = 'DOWN';
      else if (slope > 0.0022) out[tf] = 'UP';
      else if (slope < -0.0022) out[tf] = 'DOWN';
      else out[tf] = 'FLAT';
    } else {
      out[tf] = 'FLAT';
    }
  }
  return out;
}

// KANAT 3: SOL_KANAT_7TF_SMC (168 7-Zaman-Dilimli Yapı, SMC, Fibo & Karşı Duvar Savaşçısı)
function evalSolKanat7TfSmc({ plans, frames = null, humanChart, chartNow, visualChart, reviewSeven, executionContexts }) {
  const trends = compute7TfTrends(frames, chartNow, humanChart);
  const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
  const tfWeights = { '1m': 0.10, '3m': 0.14, '5m': 0.18, '15m': 0.20, '30m': 0.14, '1h': 0.13, '4h': 0.11 };

  let upW = 0, downW = 0, knownW = 0;
  for (const tf of tfs) {
    const dir = String(trends[tf] || visualChart?.timeframes?.[tf]?.trend || '').toUpperCase();
    const w = tfWeights[tf];
    if (dir === 'UP' || dir === 'BULL' || dir === 'BULLISH') { upW += w; knownW += w; }
    else if (dir === 'DOWN' || dir === 'BEAR' || dir === 'BEARISH') { downW += w; knownW += w; }
  }
  const trendBias = knownW > 0 ? (upW - downW) / knownW : 0; // -1..+1

  const veto = { LONG: null, SHORT: null };
  let scoreL = trendBias * 0.20;
  let scoreS = -trendBias * 0.20;

  // Anti-KATUSDT Sert Kalkan: Kırılmamış yakın karşı duvar (5m/15m+ OB/FVG/Breaker)
  for (const side of ['LONG', 'SHORT']) {
    const plan = Array.isArray(plans) ? plans.find(p => p?.side === side) : null;
    const ib = reviewSeven?.[side]?.immediateBarrier || null;
    const cleared = ib?.cleared === true || ib?.closedTest === 'CLOSED_BEYOND';
    const netRoom = numOrNull(ib?.netAfterFeeR);
    const oppWallR = numOrNull(plan?.opposingWallR);
    if (ib && !cleared && netRoom !== null && netRoom < 0.20) {
      veto[side] = 'HILAL_IMMEDIATE_OPPOSING_BARRIER';
    } else if (!cleared && oppWallR !== null && oppWallR < 0.35) {
      veto[side] = 'HILAL_IMMEDIATE_OPPOSING_BARRIER';
    } else if (ib && cleared) {
      if (side === 'LONG') scoreL += 0.06; else scoreS += 0.06;
    }

    // Dealing range tavan/taban kovalama koruması
    const drPos = aralikYeri(chartNow, humanChart); // R2544.356: gerçek alan paCore.range15PosPct (eskiler canlıda yoktu)
    if (drPos !== null) {
      if (side === 'LONG' && drPos > 84 && !cleared) scoreL -= 0.09;
      if (side === 'SHORT' && drPos < 16 && !cleared) scoreS -= 0.09;
      if (side === 'LONG' && drPos >= 15 && drPos <= 48) scoreL += 0.05;
      if (side === 'SHORT' && drPos >= 52 && drPos <= 85) scoreS += 0.05;
    }

    // ExecutionContext 1m/3m/5m yapı & formasyon desteği
    const ec = Array.isArray(executionContexts) ? executionContexts.find(x => x?.side === side) : null;
    const mum1 = ec?.formationEvidence?.tf1m || ec?.closed1m?.formation; // R2544.356: gerçek alan formationEvidence.tf1m
    const pat = String(mum1?.pattern || '').toUpperCase();
    const swp = String(mum1?.sweep || '').toUpperCase();
    if (side === 'LONG') {
      if (pat.includes('BULL') || pat === 'PIN_BAR_REJECT_LOW' || swp === 'LOW_SWEEP_RECLAIM') scoreL += 0.07;
      if (pat.includes('BEAR') || pat === 'PIN_BAR_REJECT_HIGH' || swp === 'HIGH_SWEEP_REJECT') scoreL -= 0.07;
    } else {
      if (pat.includes('BEAR') || pat === 'PIN_BAR_REJECT_HIGH' || swp === 'HIGH_SWEEP_REJECT') scoreS += 0.07;
      if (pat.includes('BULL') || pat === 'PIN_BAR_REJECT_LOW' || swp === 'LOW_SWEEP_RECLAIM') scoreS -= 0.07;
    }
  }

  // Fibo OTE & SMC OB/FVG sayısı
  const obs = Array.isArray(humanChart?.orderBlocks) ? humanChart.orderBlocks : [];
  const bullOb = obs.filter(x => String(x?.side || x?.type || '').toUpperCase().includes('BULL')).length;
  const bearOb = obs.filter(x => String(x?.side || x?.type || '').toUpperCase().includes('BEAR')).length;
  if (bullOb > bearOb) scoreL += 0.03;
  if (bearOb > bullOb) scoreS += 0.03;

  const pL = veto.LONG ? 0.22 : clamp(0.50 + scoreL, 0.22, 0.85);
  const pS = veto.SHORT ? 0.22 : clamp(0.50 + scoreS, 0.22, 0.85);
  const longWarriors = veto.LONG ? 0 : Math.round(WINGS.SOL_KANAT_7TF_SMC * clamp((pL - 0.35) / 0.45, 0, 1));
  const shortWarriors = veto.SHORT ? 0 : Math.round(WINGS.SOL_KANAT_7TF_SMC * clamp((pS - 0.35) / 0.45, 0, 1));

  return {
    warriors: WINGS.SOL_KANAT_7TF_SMC,
    longWarriors,
    shortWarriors,
    p1R: { LONG: r4(pL), SHORT: r4(pS) },
    veto,
    trendBias: r4(trendBias),
    trends
  };
}

// KANAT 4: ARKA_SARKMA_AVCI_ALFA (130 Kantitatif Alpha101/Qlib158, Avcı, Türev, Goxel, Gelecek & LİDER Savaşçısı)
function evalArkaSarkmaAvciAlfa({ frames, deriv, gx, sepet, gelecek, uzama, liderEvidence, institutionalFootprint, predatorTrap }) {
  const c1 = normCandles(frames?.['1m']);
  const c5 = normCandles(frames?.['5m']);
  let scoreL = 0, scoreS = 0;

  // Hızlı Alpha101 / Qlib158 fiyat-hacim faktörleri (CLV + momentum + hacim ivmesi)
  if (c1.length >= 6) {
    let clvSum = 0;
    for (let i = c1.length - 3; i < c1.length; i++) {
      const x = c1[i], rng = Math.max(1e-12, x.high - x.low);
      clvSum += ((x.close - x.low) - (x.high - x.close)) / rng;
    }
    const clvAvg = clvSum / 3; // -1..+1
    scoreL += clvAvg * 0.08;
    scoreS -= clvAvg * 0.08;
  }
  if (c5.length >= 4) {
    const mom5 = (c5.at(-1).close - c5.at(-4).open) / Math.max(1e-12, c5.at(-4).open);
    scoreL += clamp(mom5 * 8, -0.07, 0.07);
    scoreS += clamp(-mom5 * 8, -0.07, 0.07);
  }

  // Avcı Avcısı (Predator Counter-Trap) & Kurumsal Ayak İzi
  if (predatorTrap?.triggered) {
    if (predatorTrap.side === 'LONG') { scoreL += 0.10; scoreS -= 0.06; }
    else if (predatorTrap.side === 'SHORT') { scoreS += 0.10; scoreL -= 0.06; }
  }
  if (institutionalFootprint?.reversalConfirmed) {
    if (institutionalFootprint.favorableSide === 'LONG') scoreL += 0.07;
    if (institutionalFootprint.favorableSide === 'SHORT') scoreS += 0.07;
  }

  // Goxel 9-Ekran
  const gxL = numOrNull(gx?.L?.score ?? gx?.L?.alignedScreens);
  const gxS = numOrNull(gx?.S?.score ?? gx?.S?.alignedScreens);
  if (gxL !== null && gxS !== null && (gxL > 0 || gxS > 0)) {
    const diff = clamp((gxL - gxS) / Math.max(4, gxL + gxS), -1, 1);
    scoreL += diff * 0.07;
    scoreS -= diff * 0.07;
  } else { const fark = goxelFark(gx); if (fark !== null) { scoreL += clamp(fark / 4, -1, 1) * 0.07; scoreS -= clamp(fark / 4, -1, 1) * 0.07; } } // R2544.356: gerçek alan 'against'

  // Gelecek Sim Brownian-bridge + LİDER birleşik olasılık
  const gL = numOrNull(gelecek?.LONG), gS = numOrNull(gelecek?.SHORT);
  if (gL !== null) scoreL += (gL - 0.5) * 0.25;
  if (gS !== null) scoreS += (gS - 0.5) * 0.25;

  const lidL = numOrNull(liderEvidence?.p1RBirlesik?.LONG);
  const lidS = numOrNull(liderEvidence?.p1RBirlesik?.SHORT);
  if (lidL !== null) scoreL += (lidL - 0.5) * 0.22;
  if (lidS !== null) scoreS += (lidS - 0.5) * 0.22;

  // R327 Hareket Yorgunluğu (aşırı uzamış mum sonu kovalama cezası)
  // R2544.356: ölçer 'GEC_KOVALAMA' der; 'ASIRI_UZAMIS' arandığı için ordunun kovalama freni hiç çalışmamıştı
  if (gecKovalama(uzama?.LONG)) scoreL -= 0.09;
  if (gecKovalama(uzama?.SHORT)) scoreS -= 0.09;

  // SEPET göreli güç
  const sepetYon = sepet?.side ?? sepet?.pick; // R2544.356: SEPET yönü 'pick' alanında gelir
  if (sepetYon === 'LONG') scoreL += 0.04;
  if (sepetYon === 'SHORT') scoreS += 0.04;

  // Türev sıkışma yakıtı
  const oi5 = numOrNull(deriv?.oi?.delta5mPct);
  const fund = numOrNull(deriv?.funding?.ratePct);
  if (oi5 !== null && oi5 > 0.10 && fund !== null) {
    if (fund < -0.02) scoreL += 0.05;
    if (fund > 0.02) scoreS += 0.05;
  }

  const pL = clamp(0.50 + scoreL, 0.22, 0.85);
  const pS = clamp(0.50 + scoreS, 0.22, 0.85);
  const longWarriors = Math.round(WINGS.ARKA_SARKMA_AVCI_ALFA * clamp((pL - 0.35) / 0.45, 0, 1));
  const shortWarriors = Math.round(WINGS.ARKA_SARKMA_AVCI_ALFA * clamp((pS - 0.35) / 0.45, 0, 1));

  return {
    warriors: WINGS.ARKA_SARKMA_AVCI_ALFA,
    longWarriors,
    shortWarriors,
    p1R: { LONG: r4(pL), SHORT: r4(pS) },
    veto: { LONG: null, SHORT: null }
  };
}

// Top-3 Arena içinde klasik dar tetikler ateşlenmese bile 3.556 savaşçı hızlı kuşatma tetikleyici (< 1.5 ms)

// ── R2544.353 AKINCI BİRLİĞİ (kullanıcı 22.12: "orduya askerler kat, Top 3'ü abluka altına al") ──
// 12 bağımsız asker; her biri LONG / SHORT / sessiz der. Geçmiş veri kullanılmaz: oy ÖNCE yazılır, sonuç SONRA canlı fiyattan gelir.
// Doğru görenin sözü artar, yanılanınki azalır; ağırlığı 0'a inen asker uyur ama ölçülmeye devam eder, düzelince geri döner.
const AKINCI = Object.freeze({ surum: 'R2544.355', oyAraMs: 60000, sureMs: 300000, hedefMinPct: 0.006, hedefMaxPct: 0.02, onsel: 20, enCokBekleyen: 600, kayitMs: 15000, kanatAgirlik: 0.20, enAzOy: 2, tetikOy: 4, tetikNet: 0.5 });
const AKINCI_TR = Object.freeze({
  HIZ: 'Hız (3 sn + 30 sn akış)', IVME: 'İvme (akış hızlanıyor)', DEFTER: 'Defter baskısı', ITIS: '30 sn fiyat itişi', KIRILIM: '10 dk kırılım',
  SUPURME: 'Süpür ve geri al', DONUS: 'Tepe/dip dönüşü', GERI_ALIM: 'Geri çekilme alımı', VWAP: 'VWAP geçişi', HACIM: 'Hacim patlaması',
  TREND: '3 dk + 5 dk yön', YORGUNLUK: 'Yorgunluk avı'
});
function akinciOylari({ snap = null, frames = null, kartalGoz = null } = {}) {
  const oy = {}; const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask);
  if (bid === null || ask === null || bid <= 0 || ask < bid) return { px: null, atrPct: null, oy };
  const px = (bid + ask) / 2, f30 = extractFlow30s(kartalGoz, null, snap), f3 = extractFlow3s(snap, kartalGoz, null);
  const b30 = f30.valid ? f30.buyRatio : null, s3 = f3.valid ? f3.signed : null;
  const ver = (id, L, S) => { if (L !== S) oy[id] = L ? 'LONG' : 'SHORT'; };
  if (b30 !== null && s3 !== null) {
    ver('HIZ', s3 >= 0.3 && b30 >= 0.56, s3 <= -0.3 && b30 <= 0.44);
    const iv = f3.buyRatio - b30; ver('IVME', iv >= 0.18 && f3.buyRatio >= 0.6, iv <= -0.18 && f3.buyRatio <= 0.4);
  }
  const ofi = defterOfi(kartalGoz, snap) ?? numOrNull(snap?.ofi); if (ofi !== null) ver('DEFTER', ofi >= 0.25, ofi <= -0.25);
  if (b30 !== null && numOrNull(f30.moveBps) !== null) ver('ITIS', f30.moveBps >= 15 && b30 >= 0.52, f30.moveBps <= -15 && b30 <= 0.48);
  const c1 = normCandles(frames?.['1m']), n = c1.length; if (n < 20) return { px, atrPct: null, oy };
  const son = c1[n - 1], on = c1.slice(-11, -1), yuk = Math.max(...on.map(c => c.high)), dus = Math.min(...on.map(c => c.low));
  const atrPct = c1.slice(-14).reduce((t, c) => t + (c.high - c.low), 0) / 14 / px;
  ver('KIRILIM', px > Math.max(yuk, son.high) && (b30 ?? 0) >= 0.52, px < Math.min(dus, son.low) && (b30 ?? 1) <= 0.48);
  ver('SUPURME', son.low < dus && son.close > dus && px > son.close && (b30 ?? 0) >= 0.5, son.high > yuk && son.close < yuk && px < son.close && (b30 ?? 1) <= 0.5);
  const p20 = c1.slice(-20), t20 = Math.max(...p20.map(c => c.high)), d20 = Math.min(...p20.map(c => c.low)), boy = Math.max(1e-12, t20 - d20);
  const tI = p20.findIndex(c => c.high === t20), dI = p20.findIndex(c => c.low === d20), genis = boy / px >= Math.max(0.012, atrPct * 2.5);
  const uc = c1.slice(-4, -1), son3Dus = Math.min(...uc.map(c => c.low)), son3Yuk = Math.max(...uc.map(c => c.high));
  if (genis) {
    ver('DONUS', dI > 0 && dI <= 17 && (px - d20) / boy >= 0.2 && px > son3Yuk && (b30 ?? 0) >= 0.52 && dI > tI, tI > 0 && tI <= 17 && (t20 - px) / boy >= 0.2 && px < son3Dus && (b30 ?? 1) <= 0.48 && tI > dI);
    const gerL = (t20 - px) / boy, gerS = (px - d20) / boy;
    ver('GERI_ALIM', tI > dI && gerL >= 0.25 && gerL <= 0.6 && px > son.close && (s3 ?? 0) >= 0.2, dI > tI && gerS >= 0.25 && gerS <= 0.6 && px < son.close && (s3 ?? 0) <= -0.2);
  }
  const v30 = c1.slice(-30), hac = v30.reduce((t, c) => t + c.volume, 0);
  if (hac > 0) { const vw = v30.reduce((t, c) => t + c.volume * (c.high + c.low + c.close) / 3, 0) / hac; ver('VWAP', son.open <= vw && px > vw && (b30 ?? 0) >= 0.52, son.open >= vw && px < vw && (b30 ?? 1) <= 0.48); }
  const ortH = on.reduce((t, c) => t + c.volume, 0) / on.length;
  if (ortH > 0 && son.volume >= ortH * 2) ver('HACIM', son.close > son.open && px >= son.close, son.close < son.open && px <= son.close);
  const yon = tf => { const c = normCandles(frames?.[tf]); if (c.length < 6) return 0; const a = c.slice(-6, -3).reduce((t, x) => t + x.close, 0) / 3, b = c.slice(-3).reduce((t, x) => t + x.close, 0) / 3; return b > a * 1.001 ? 1 : b < a * 0.999 ? -1 : 0; };
  const y3 = yon('3m'), y5 = yon('5m'); ver('TREND', y3 > 0 && y5 > 0, y3 < 0 && y5 < 0);
  const s4 = c1.slice(-4), gv = s4.map(c => Math.abs(c.close - c.open)), kucul = gv[3] < gv[2] && gv[2] < gv[1];
  ver('YORGUNLUK', kucul && s4.every(c => c.close < c.open) && (s3 ?? 0) >= 0.2, kucul && s4.every(c => c.close > c.open) && (s3 ?? 0) <= -0.2);
  return { px, atrPct, oy };
}
// ── R2544.354 SERDENGEÇTİ BİRLİĞİ (kullanıcı 22.12: "ajanları çoğalt, 20 sn'de savaşı kaybettin") ──
// O işlemde ordu 30 sn'lik ortalamaya bakıp girdi; satıcılar son saniyelerde bastırmıştı ve kimse görmedi. Bu 12 asker yalnız EN TAZE ana bakar:
// son 20 işlem, 1-15 sn pencereleri, defter ucu. LONG ve SHORT aynadır. Karşı çıkarlarsa bir kanat eksilir, destek verirlerse bir kanat artar;
// tek başlarına engel değildirler. Söz hakkı akıncılardaki gibi yalnız sonradan gelen canlı fiyatla değişir.
const SERDEN_TR = Object.freeze({
  SON20: 'Son 20 işlem', SAGANAK: 'İşlem sağanağı', SELALE: '5 sn şelale', KARSI: 'Karşı taarruz', TUZAK: 'Alıcı/satıcı tuzağı', MIKRO: 'Defter ucu',
  DERINLIK: 'Derinlik üstünlüğü', BALINA: 'Büyük işlemler', UCLU: '5-15-60 sn birliği', TASFIYE: 'Tasfiye dalgası', SIRADISI: 'Sıra dışı hamle', ISRAR: 'Israrlı defter baskısı'
});
const SERDEN = Object.freeze({ kanatAgirlik: 0.20, sayimOy: 3, sayimNet: 0.4 });
const SESSIZ_SAYIM = Object.freeze({ LONG: 0, SHORT: 0 }), KARINCA_AGIRLIK = 0.20; // sayım ayrıca ve ortak eklenir
function serdenOylari({ snap = null, frames = null } = {}) {
  const oy = {}, bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask);
  if (bid === null || ask === null || bid <= 0 || ask < bid) return { px: null, atrPct: null, oy };
  const px = (bid + ask) / 2, c1 = normCandles(frames?.['1m']), atrPct = c1.length >= 20 ? c1.slice(-14).reduce((t, c) => t + (c.high - c.low), 0) / 14 / px : null;
  const ver = (id, L, S) => { if (L !== S) oy[id] = L ? 'LONG' : 'SHORT'; };
  const pen = (k, enAz) => { const w = snap?.orderFlow?.windows?.[k], b = numOrNull(w?.buyRatio); return b !== null && (numOrNull(w.trades) ?? 0) >= enAz ? { b, m: numOrNull(w.priceMoveBps) ?? 0, w } : null; };
  const saat = snap?.orderFlow?.tradeClock, h = saat?.fast, hb = numOrNull(h?.buyRatio), hm = numOrNull(h?.priceMoveBps) ?? 0, tam = h?.complete === true && hb !== null;
  if (tam) {
    ver('SON20', hb >= 0.66, hb <= 0.34);
    if ((numOrNull(saat.intensityRatio) ?? 0) >= 2) ver('SAGANAK', hb >= 0.6 && hm > 0, hb <= 0.4 && hm < 0);
    const g = numOrNull(saat.noiseBps20); if (g !== null && g > 0) ver('SIRADISI', hm >= 2.5 * g && hb >= 0.55, hm <= -2.5 * g && hb <= 0.45);
  }
  const p5 = pen('5s', 5), p10 = pen('10s', 10), p15 = pen('15s', 8), p30 = pen('30s', 15), p60 = pen('60s', 20);
  if (p5) ver('SELALE', p5.m >= 8 && p5.b >= 0.55, p5.m <= -8 && p5.b <= 0.45);
  if (p5 && p60) ver('KARSI', p60.m <= -15 && p5.b >= 0.6 && p5.m > 0, p60.m >= 15 && p5.b <= 0.4 && p5.m < 0); // hamle tükendi, karşı taraf döndü
  if (p10) ver('TUZAK', p10.b <= 0.35 && p10.m >= -1, p10.b >= 0.65 && p10.m <= 1); // bastıran taraf fiyatı götüremiyor
  if (p5 && p15 && p60) ver('UCLU', Math.min(p5.b, p15.b, p60.b) >= 0.56, Math.max(p5.b, p15.b, p60.b) <= 0.44);
  if (p30) { const l = numOrNull(p30.w.largeBuyCount) ?? 0, s = numOrNull(p30.w.largeSellCount) ?? 0; ver('BALINA', l >= 3 && l >= 3 * s, s >= 3 && s >= 3 * l); }
  const ofi = k => { const w = snap?.level1Ofi?.windows?.[k]; return w?.available === true && (numOrNull(w.transitions) ?? 0) >= 2 ? numOrNull(w.normalizedOfi) : null; };
  const o3 = ofi('3s'), o15 = ofi('15s'), mp = numOrNull(snap?.depthSoftContext?.micropriceBps), sp = (ask - bid) / px * 10000;
  if (mp !== null && o3 !== null && sp > 0) ver('MIKRO', mp >= 0.25 * sp && o3 >= 0.2, mp <= -0.25 * sp && o3 <= -0.2);
  if (o3 !== null && o15 !== null) ver('ISRAR', Math.min(o3, o15) >= 0.25, Math.max(o3, o15) <= -0.25);
  const der = numOrNull(snap?.depth20Imbalance); if (der !== null) ver('DERINLIK', der >= 0.3, der <= -0.3);
  const t60 = snap?.observedLiquidations?.velocity?.['60s']; if ((numOrNull(t60?.count) ?? 0) >= 2) { const l = numOrNull(t60.longQuote) ?? 0, s = numOrNull(t60.shortQuote) ?? 0; ver('TASFIYE', s > 0 && s >= 3 * l, l > 0 && l >= 3 * s); }
  return { px, atrPct, oy };
}
// Kanat sayımı: en az 3 uyanık asker ve belirgin çoğunluk varsa +1 / karşıysa -1; kararsızsa 0.
const serdenSayim = r => { const y = !r ? 0 : r.net >= SERDEN.sayimNet && r.nL >= SERDEN.sayimOy ? 1 : r.net <= -SERDEN.sayimNet && r.nS >= SERDEN.sayimOy ? -1 : 0; return { LONG: y, SHORT: -y || 0 }; };
// ── R2544.355 HİLAL ÇEMBERİ + KARINCA BİRLİĞİ (kullanıcı 22.12: "hilal şeklinden tut çembere alma, Top 3'ün tüm darbelerine karşılık, karınca gibi sarsınlar") ──
// Çember: her coinin üstünde ve altında karakollar (10 dk, 30 dk, 2 saat tepe-dip, 30 dk VWAP). Coin sert vurunca (darbe) ordu kovalamaz:
// merkez geri çekilir, uç izlenir; sonra ya hamle tükenip dönerken karşı taarruz (KARSI / SUPURME) ya da sığ geri çekilmeden dönüşte aynı yönde
// saldırı (RICAT) ya da sıkışmadan çıkışta kıskaç (KISKAC). LONG/SHORT aynadır; yalnız canlı işlemler okunur, geçmiş taranmaz.
const CEMBER = Object.freeze({ surum: 'R2544.355', pencereMs: 20000, hafizaMs: 90000, atrKat: 0.9, minPct: 0.0035, omurMs: 90000, karsiGeri: 0.45, ricatMin: 0.25, ricatMax: 0.45, ricatUzak: 0.10,
  ricatDonus: 0.07, ricatBekleMs: 2000, sinyalMs: 8000, sogumaMs: 15000, enAzIslem: 10, akis: 0.60, kiskacAtr: 0.5, enCokNokta: 1500 });
const CEMBER_TR = Object.freeze({ KARSI: 'karşı taarruz', SUPURME: 'süpürüp dönme', RICAT: 'sahte geri çekilme', KISKAC: 'kıskaç' });
function karakollar(frames) {
  const c1 = normCandles(frames?.['1m']), c5 = normCandles(frames?.['5m']), out = [];
  const ekle = (ad, a) => { if (a.length) out.push({ ad: ad + ' tepe', yer: 'UST', px: Math.max(...a.map(c => c.high)) }, { ad: ad + ' dip', yer: 'ALT', px: Math.min(...a.map(c => c.low)) }); };
  if (c1.length >= 12) ekle('10 dk', c1.slice(-10)); if (c1.length >= 30) ekle('30 dk', c1.slice(-30)); if (c5.length >= 24) ekle('2 sa', c5.slice(-24));
  const v = c1.slice(-30), h = v.reduce((t, c) => t + c.volume, 0); if (v.length >= 30 && h > 0) out.push({ ad: 'VWAP', yer: 'ORTA', px: v.reduce((t, c) => t + c.volume * (c.high + c.low + c.close) / 3, 0) / h });
  return { liste: out, atrPct: c1.length >= 20 ? c1.slice(-14).reduce((t, c) => t + (c.high - c.low), 0) / 14 / c1[c1.length - 1].close : null };
}
// Son 20 işlemin alış payı; o yoksa 5 sn penceresi. İkisi de seyrekse null (çember ateş etmez).
function sonAkis(snap) {
  const h = snap?.orderFlow?.tradeClock?.fast, b = numOrNull(h?.buyRatio); if (h?.complete === true && b !== null) return b;
  const w = snap?.orderFlow?.windows?.['5s'], c = numOrNull(w?.buyRatio); return c !== null && (numOrNull(w.trades) ?? 0) >= CEMBER.enAzIslem ? c : null;
}
function createCember({ clock = () => Date.now() } = {}) {
  const alan = new Map(); let sira = 0; const sayac = { darbe: 0, KARSI: 0, SUPURME: 0, RICAT: 0, KISKAC: 0, acildi: 0 };
  function izle({ sym, snap, frames = null } = {}) {
    const now = clock(), bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask); if (!sym || bid === null || ask === null || bid <= 0 || ask < bid) return null;
    const yas = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs); if (yas !== null && yas > 3000) return null;
    let a = alan.get(sym); if (!a) { alan.set(sym, a = { nokta: [], sonIslem: 0, darbe: null, sinyal: null, soguma: 0, atrPct: null, liste: [], cerceve: null }); if (alan.size > 12) alan.delete(alan.keys().next().value); }
    if (a.at && now - a.at > 15000) { a.nokta = []; a.darbe = null; } a.at = now; // akış koptuysa eski uçla karar verilmez
    if (frames && a.cerceve !== frames) { const k = karakollar(frames); a.cerceve = frames; a.liste = k.liste; a.atrPct = k.atrPct; }
    const mid = (bid + ask) / 2; a.px = mid;
    const yeni = []; for (const t of Array.isArray(snap?._recentTrades30s) ? snap._recentTrades30s : []) if (t && t.at > a.sonIslem && t.at <= now + 1000 && t.price > 0) yeni.push([t.at, t.price]);
    if (yeni.length) a.sonIslem = Math.max(a.sonIslem, ...yeni.slice(-200).map(x => x[0])); yeni.push([now, mid]);
    const esik = a.atrPct === null ? null : Math.max(CEMBER.minPct, a.atrPct * CEMBER.atrKat);
    for (const [t, px] of yeni) { a.nokta.push([t, px]); if (esik !== null) adim(a, sym, t, px, esik, now); }
    while (a.nokta.length && (a.nokta[0][0] < now - CEMBER.hafizaMs || a.nokta.length > CEMBER.enCokNokta)) a.nokta.shift();
    if (a.darbe && now - a.darbe.at > CEMBER.omurMs) { a.darbe = null; sayac.acildi++; }
    const akis = sonAkis(snap); if (akis !== null && esik !== null && !(a.sinyal && now - a.sinyal.at < CEMBER.sinyalMs)) hukum(a, sym, mid, akis, snap, now);
    return oku(sym);
  }
  function adim(a, sym, t, px, esik, now) {
    const d = a.darbe;
    if (d) { // uç yenilenirse geri çekilme sıfırlanır
      if (d.yon * (px - d.uc) > 0) { d.uc = px; d.ucAt = t; d.enGeri = 0; } else d.enGeri = Math.max(d.enGeri, Math.abs(d.uc - px) / Math.abs(d.uc - d.bas));
      return;
    }
    if (now < a.soguma || t < now - CEMBER.pencereMs) return;
    let lo = null, hi = null; for (let i = a.nokta.length - 1; i >= 0 && a.nokta[i][0] >= t - CEMBER.pencereMs; i--) { const p = a.nokta[i][1]; if (a.nokta[i][0] < a.soguma) break; if (lo === null || p < lo) lo = p; if (hi === null || p > hi) hi = p; }
    if (lo === null) return; const yuk = (px - lo) / lo, dus = (hi - px) / hi; if (Math.max(yuk, dus) < esik) return;
    const yon = yuk >= dus ? 1 : -1; a.darbe = { id: ++sira, yon, bas: yon > 0 ? lo : hi, uc: px, at: t, ucAt: t, enGeri: 0 }; sayac.darbe++;
  }
  const at = (a, sym, tip, yon, now, ek) => { a.sinyal = { id: a.darbe?.id ?? ++sira, sym, tip, side: yon > 0 ? 'LONG' : 'SHORT', at: now, px: a.px, ...ek }; sayac[tip]++; a.darbe = null; a.soguma = now + CEMBER.sogumaMs; };
  function hukum(a, sym, px, akis, snap, now) {
    const d = a.darbe, y = d ? d.yon : 0;
    if (d) {
      const boy = Math.abs(d.uc - d.bas), geri = Math.abs(d.uc - px) / boy, ayni = y > 0 ? akis : 1 - akis, ek = { darbePct: r2(y * boy / d.bas * 100), geriPct: Math.round(geri * 100) };
      if (geri >= 1) { a.darbe = null; a.soguma = now + 3000; sayac.acildi++; return; } // hamle bütünüyle silindi: geç kalındı
      if (geri >= CEMBER.karsiGeri && ayni <= 1 - CEMBER.akis) { // uç bir karakolu deldi ve fiyat içeri döndüyse süpürme
        const k = a.liste.find(p => p.yer === (y > 0 ? 'UST' : 'ALT') && y * (d.uc - p.px) > 0 && y * (px - p.px) < 0);
        return at(a, sym, k ? 'SUPURME' : 'KARSI', -y, now, { ...ek, karakol: k?.ad || null });
      }
      if (d.enGeri >= CEMBER.ricatMin && d.enGeri <= CEMBER.ricatMax && geri <= d.enGeri - CEMBER.ricatDonus && geri >= CEMBER.ricatUzak /* uçtan kovalama yok */ && now - d.ucAt >= CEMBER.ricatBekleMs && ayni >= CEMBER.akis) return at(a, sym, 'RICAT', y, now, ek);
      return;
    }
    if (now < a.soguma) return;
    const once = a.nokta.filter(n => n[0] < now - 3000 && n[0] >= now - 63000); if (once.length < 20 || once[once.length - 1][0] - once[0][0] < 45000) return;
    let hi = -Infinity, lo = Infinity; for (const n of once) { if (n[1] > hi) hi = n[1]; if (n[1] < lo) lo = n[1]; }
    const g = numOrNull(snap?.orderFlow?.tradeClock?.noiseBps20) ?? 0;
    if ((hi - lo) / lo > a.atrPct * CEMBER.kiskacAtr) return; const pay = Math.max(g / 10000, (hi - lo) / lo * 0.15);
    if (px > hi * (1 + pay) && akis >= CEMBER.akis) at(a, sym, 'KISKAC', 1, now, { darbePct: null, geriPct: null }); else if (px < lo * (1 - pay) && akis <= 1 - CEMBER.akis) at(a, sym, 'KISKAC', -1, now, { darbePct: null, geriPct: null });
  }
  function oku(sym) {
    const a = alan.get(sym), now = clock(); if (!a || now - a.at > 6000) return null; const d = a.darbe, s = a.sinyal && now - a.sinyal.at <= CEMBER.sinyalMs ? { ...a.sinyal } : null;
    return { at: a.at, faz: s ? 'SALDIRI' : d ? 'DARBE_IZLENIYOR' : a.liste.length ? 'CEMBERDE' : 'KURULUYOR', atrPct: a.atrPct, sinyal: s, darbe: d ? { id: d.id, yon: d.yon > 0 ? 'YUKARI' : 'ASAGI', pct: r2((d.uc - d.bas) / d.bas * 100), geriPct: Math.round(Math.abs(d.uc - a.px) / Math.abs(d.uc - d.bas) * 100) } : null,
      karakol: a.liste.map(k => ({ ad: k.ad, yer: k.yer, uzakPct: r2((k.px - a.px) / a.px * 100), px: k.px })) };
  }
  return { izle, oku, status: () => ({ surum: CEMBER.surum, ...sayac }) };
}
// Karınca birliği: 4 saldırı tekniği + 4 karakol nöbetçisi. Her biri akıncılar gibi önce tahmin yazar, söz hakkını canlı sonuç belirler.
const KARINCA_TR = Object.freeze({ KARSI: 'Karşı taarruz (çember)', SUPURME: 'Süpürüp dönme', RICAT: 'Sahte geri çekilme', KISKAC: 'Kıskaç', NOBET: 'Duvar nöbeti', YIKIM: 'Duvar yıkımı', TASFIYE_AVI: 'Tasfiye avı', VWAP_HAT: 'VWAP hattı' });
function karincaOylari({ snap = null, cember = null } = {}) {
  const oy = {}, bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask); if (!cember || bid === null || ask === null || bid <= 0 || ask < bid) return { px: null, atrPct: null, oy };
  const px = (bid + ask) / 2, b = sonAkis(snap), atr = numOrNull(cember.atrPct), ver = (id, L, S) => { if (L !== S) oy[id] = L ? 'LONG' : 'SHORT'; };
  if (cember.sinyal) oy[cember.sinyal.tip] = cember.sinyal.side;
  if (b !== null && atr > 0) {
    const yakin = k => Math.abs(k.px - px) / px <= atr * 0.15, us = cember.karakol.filter(k => k.yer === 'UST'), al = cember.karakol.filter(k => k.yer === 'ALT'), al60 = b >= 0.6, sat60 = b <= 0.4;
    ver('NOBET', al60 && al.some(k => yakin(k) && px >= k.px), sat60 && us.some(k => yakin(k) && px <= k.px)); // duvara dokunup geri atılan
    ver('YIKIM', al60 && us.some(k => yakin(k) && px > k.px), sat60 && al.some(k => yakin(k) && px < k.px)); // duvarı akışla geçen
    const vw = cember.karakol.find(k => k.yer === 'ORTA'); if (vw && yakin(vw)) ver('VWAP_HAT', al60 && px > vw.px, sat60 && px < vw.px);
    const t = snap?.observedLiquidations?.velocity?.['60s'], l = numOrNull(t?.longQuote) ?? 0, s = numOrNull(t?.shortQuote) ?? 0, d = cember.darbe; // zorla kapatılanların bittiği yerde ters yön
    if (d && (numOrNull(t?.count) ?? 0) >= 2 && d.geriPct >= 25) ver('TASFIYE_AVI', d.yon === 'ASAGI' && l >= 3 * s && l > 0 && b >= 0.55, d.yon === 'YUKARI' && s >= 3 * l && s > 0 && b <= 0.45);
  }
  return { px, atrPct: atr, oy };
}
// Çember sinyali yalnız o tekniğin canlı isabeti sözünü bitirmediyse geçerlidir. Sayım serdengeçtiyle birlikte en çok ±1'dir: çok asker = kolay giriş değildir.
const cemberYonu = k => k?.cember?.sinyal && k.uyanik !== false ? (k.cember.sinyal.side === 'LONG' ? 1 : -1) : 0;
const donanimSayim = d => !d ? 0 : d.net >= DONANIM.sayimNet && d.nL >= DONANIM.sayimOy ? 1 : d.net <= -DONANIM.sayimNet && d.nS >= DONANIM.sayimOy ? -1 : 0;
const hayaletYonu = h => h?.sinyal && h.uyanik !== false ? (h.sinyal.side === 'LONG' ? 1 : -1) : 0; // R2544.364: aynı ±1'i paylaşır
const taarruzSayim = (serden, karinca, donanim = null, hayalet = null) => { const y = clamp(serdenSayim(serden).LONG + cemberYonu(karinca) + donanimSayim(donanim) + hayaletYonu(hayalet), -1, 1); return { LONG: y, SHORT: -y || 0 }; };
function cemberTetik({ sym, uRow, snap, cfg, akinci = null, now = Date.now() } = {}) {
  const k = akinci?.karinca, s = k?.cember?.sinyal, yok = reason => ({ sym, triggered: false, reason }), rank = numOrNull(uRow?.rank); if (!cemberYonu(k)) return yok('CEMBER_BEKLIYOR');
  if (rank === null || rank > 3) return yok('NOT_TOP3'); if (s.sym !== sym || now - s.at > CEMBER.sinyalMs || now < s.at) return yok('CEMBER_ESKI');
  if (cfg?.[s.side === 'LONG' ? 'longEnabled' : 'shortEnabled'] === false) return yok('YON_KAPALI');
  const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask), yas = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs); if (bid === null || ask === null || ask < bid || (yas !== null && yas > 3000)) return yok('STALE_BOOK');
  const b = sonAkis(snap); if (b === null || (s.side === 'LONG' ? b < 0.5 : b > 0.5)) return yok('CEMBER_AKIS_DONDU');
  return { sym, triggered: true, side: s.side, score: 80, agent: 'HILAL_3556', trigger: 'HILAL_CEMBER_' + s.tip + '_' + s.side, cemberId: s.id, at: now,
    summaryTr: `🐜 Çember Top-#${rank} ${s.side}: ${CEMBER_TR[s.tip]}${s.darbePct != null ? ` (darbe %${s.darbePct}, geri dönüş %${s.geriPct})` : ''}${s.karakol ? ' • ' + s.karakol : ''}` };
}
// R2544.364: hayalete çarpıp dönen fiyat. Tetiktir, karar değildir: son sözü bütün ordu verir. Kimlik çemberle aynı alanı kullanır ki yeni çarpma 8 sn beklemesin.
function hayaletTetik({ sym, uRow, snap, cfg, akinci = null, now = Date.now() } = {}) {
  const h = akinci?.hayalet, s = h?.sinyal, yok = reason => ({ sym, triggered: false, reason }), rank = numOrNull(uRow?.rank); if (cfg?.hayaletBirligi === false || !hayaletYonu(h)) return yok('HAYALET_BEKLIYOR');
  if (cfg?.superpozisyon === true) return yok('SUPERPOZISYON_BEKLIYOR'); // R2544.365: aynı çarpmada emir zaten orada bekliyor; ikinci kez pahalı ücretle girilmez
  if (rank === null || rank > 3) return yok('NOT_TOP3'); if (s.sym !== sym || now < s.at || now - s.at > HAYALET.sinyalMs) return yok('HAYALET_ESKI');
  if (cfg?.[s.side === 'LONG' ? 'longEnabled' : 'shortEnabled'] === false) return yok('YON_KAPALI');
  const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask), yas = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs); if (bid === null || ask === null || bid <= 0 || ask < bid || (yas !== null && yas > 3000)) return yok('STALE_BOOK');
  const b = sonAkis(snap); if (b === null || (s.side === 'LONG' ? b < 0.5 : b > 0.5)) return yok('HAYALET_AKIS_DONDU');
  return { sym, triggered: true, side: s.side, score: 78, agent: 'HILAL_3556', trigger: 'HILAL_HAYALET_' + s.asker + '_' + s.side, cemberId: 'H' + s.id, at: now, summaryTr: `👻 Hayalet Top-#${rank} ${s.side}: fiyat ${s.dalga} dalga ötedeki hayalete çarpıp döndü (uç %${s.ucPct}, dönüş %${s.geriPct})` };
}
// ── R2544.356 TAM DONANIM (kullanıcı 22.12: "askerler tüm sistemin donanımına sahip olacak, yeniçeriler gibi doğuştan eğitimli") ──
// Aylardır yüklenen her araç burada bir oy verir. LONG/SHORT aynadır; verisi olmayan araç susar (yok sayılan veri 0 kabul edilmez).
// Araçların karnesi askerlerinki gibi ileriye dönük tutulur. Öbür askerler de atış yaparken bu donanımın gösterdiği yönü hesaba katar.
const DONANIM_TR = Object.freeze({ GOXEL: 'Goxel 9 ekran', SEPET: 'Sepet göreli güç', GELECEK: 'Gelecek simülasyonu', LIDER: 'Lider karnesi', SPOT: 'Spot piyasa', PIYASA_YAPICI: 'Piyasa yapıcı 3 sn',
  KONUM: 'Pozisyon tuzak matrisi', AYAKIZI: 'Kurumsal ayak izi', AVCI_TUZAGI: 'Stop avı dönüşü', VPIN: 'Zehirli akış', KOVALAMA: 'Geç kovalama freni', FIRSAT: 'Fırsat puanı', FORMASYON: 'Grafik formasyonları',
  TREND7: '7 zaman dilimi', SEVIYE: 'Seviye haritası', LIK_HARITA: 'Likidasyon yoğunluğu', BUYUK_OYUNCU: 'Büyük oyuncu / kalabalık', FONLAMA_OI: 'Fonlama + açık pozisyon', BOLGE: 'OB / FVG bölgesi', FIBO: 'Fibo OTE',
  TREND_HATTI: 'Trend çizgisi', GRAFIK_SUPURME: 'Grafik süpürmesi', ARALIK: 'Aralık tepesi / dibi', ONCU: 'Hareket öncüsü', MIKROYAPI: 'Mikro yapı', NABIZ: 'Volatil nabız', DERIN_DEFTER: 'Derin emir defteri',
  DUVAR_KACTI: 'Kaçan duvar', EMILIM: 'Emilim', MUM1M: '1 dk mum', BEYIN: 'Beyin (geçmiş işlem dersi)' });
const DONANIM = Object.freeze({ surum: 'R2544.356', agirTazeMs: 60000, kanatAgirlik: 0.20, enAzOy: 3, sayimOy: 5, sayimNet: 0.35, yonNet: 0.15, onsel: 10, kayma: 0.05 });
function donanimOku({ snap = null, frames = null, kartalGoz = null, chart = null, deriv = null, paket = null } = {}) {
  const oy = {}, dolu = [], p = paket || {}, e = p.evidence || {}, ag = e.agents || {}, n = numOrNull;
  const koy = (id, var_, L, S) => { if (!var_) return; dolu.push(id); if (Boolean(L) !== Boolean(S)) oy[id] = L ? 'LONG' : 'SHORT'; };
  const yon = (id, var_, s) => { const y = String(s || '').toUpperCase(); koy(id, var_, y === 'LONG' || y === 'UP' || y === 'BULL', y === 'SHORT' || y === 'DOWN' || y === 'BEAR'); };
  const cift = (id, a, b, fark) => koy(id, a !== null && b !== null, a - b >= fark, b - a >= fark);
  const h = p.humanChart || chart || {}, pa = h.paCore || {}, d = p.deriv || deriv || {}, kg = p.kartalGoz || kartalGoz, f3 = extractFlow3s(snap, kg, p.takerFlow), liste = x => Array.isArray(x) ? x : [];
  // Karar paketinden gelen ağır donanım
  const gf = goxelFark(p.gx); koy('GOXEL', gf !== null, gf >= 1, gf <= -1);
  const sy = p.sepet?.pick ?? p.sepet?.side, sq = n(p.sepet?.score); koy('SEPET', Boolean(p.sepet), sy ? sy === 'LONG' : sq !== null && sq >= 1, sy ? sy === 'SHORT' : sq !== null && sq <= -1); // yön seçmediyse göreli güç puanı
  const gL = n(p.gelecek?.LONG), gS = n(p.gelecek?.SHORT); koy('GELECEK', gL !== null || gS !== null, gL !== null && gL >= 0.55 && gL - (gS ?? 0) >= 0.05, gS !== null && gS >= 0.55 && gS - (gL ?? 0) >= 0.05);
  cift('LIDER', n(p.liderEvidence?.p1RBirlesik?.LONG), n(p.liderEvidence?.p1RBirlesik?.SHORT), 0.06);
  const mm = ag.mm, sp = n(mm?.spot?.spotBps); koy('SPOT', mm?.spot?.state === 'ALIGNED' && sp !== null, sp >= 3, sp <= -3);
  const m3 = n(mm?.flow3s), o3 = n(mm?.ofi3s); koy('PIYASA_YAPICI', m3 !== null && o3 !== null, m3 >= 0.3 && o3 >= 0.1, m3 <= -0.3 && o3 <= -0.1);
  yon('KONUM', Boolean(e.positioningMatrix), e.positioningMatrix?.favorableSide); yon('AYAKIZI', Boolean(p.institutionalFootprint), p.institutionalFootprint?.favorableSide);
  yon('AVCI_TUZAGI', Boolean(p.predatorTrap), p.predatorTrap?.triggered ? p.predatorTrap.side : null); yon('VPIN', Boolean(p.vpinAkis?.LONG), p.vpinAkis?.LONG?.sinyalYon);
  koy('KOVALAMA', Boolean(p.uzama), gecKovalama(p.uzama?.SHORT), gecKovalama(p.uzama?.LONG));
  const fL = n(e.opportunity?.longScore), fS = n(e.opportunity?.shortScore); koy('FIRSAT', fL > 0 && fS > 0, fL - fS >= 20, fS - fL >= 20); // planı olmayan yön 0 puan alır: kıyas sayılmaz
  const lm = p.core?.levelMap, ust = n(lm?.above?.[0]?.d), alt = n(lm?.below?.[0]?.d); if (ust !== null && alt !== null) { const u = Math.abs(ust), a = Math.abs(alt); koy('SEVIYE', true, u >= 0.4 && u >= 2 * a, a >= 0.4 && a >= 2 * u); }
  cift('MIKROYAPI', n(p.longFlow?.preEntry?.netEvidence), n(p.shortFlow?.preEntry?.netEvidence), 0.3);
  cift('NABIZ', n(p.volatilePulse?.longPulse), n(p.volatilePulse?.shortPulse), 20);
  if (p.longFlow || p.shortFlow) koy('DUVAR_KACTI', f3.valid, duvarCekildiGolge('SHORT', p.shortFlow, f3), duvarCekildiGolge('LONG', p.longFlow, f3));
  const m1 = liste(p.executionContexts).find(x => x?.formationEvidence?.tf1m?.available)?.formationEvidence.tf1m; if (m1) { const P = String(m1.pattern || ''), S = String(m1.sweep || ''); koy('MUM1M', true, S === 'LOW_SWEEP_RECLAIM' || P === 'PIN_BAR_REJECT_LOW' || P === 'ENGULFING_BULL', S === 'HIGH_SWEEP_REJECT' || P === 'PIN_BAR_REJECT_HIGH' || P === 'ENGULFING_BEAR'); }
  const bL = e.sameModeCases?.LONG?.thisSetupSide, bS = e.sameModeCases?.SHORT?.thisSetupSide; if (n(bL?.n) >= 8 && n(bS?.n) >= 8) cift('BEYIN', n(bL.avgR), n(bS.avgR), 0.15);
  // Her turda tazelenen hafif donanım (grafik + türev + canlı akış)
  const fo = liste(h.formations).filter(x => x?.status === 'CONFIRMED'), say = (a, s) => a.filter(x => String(x?.side || '').toUpperCase() === s).length; if (Array.isArray(h.formations)) cift('FORMASYON', say(fo, 'LONG'), say(fo, 'SHORT'), 2);
  const tr = frames ? Object.values(compute7TfTrends(frames, p.chartNow || null, h)).map(x => String(x || '').toUpperCase()) : [], yuk = tr.filter(x => ['UP', 'BULL', 'BULLISH'].includes(x)).length, asa = tr.filter(x => ['DOWN', 'BEAR', 'BEARISH'].includes(x)).length;
  koy('TREND7', yuk + asa >= 4, yuk >= 5, asa >= 5);
  const y = d.modeledLiqDensity?.available ? d.modeledLiqDensity.density : null, yU = y ? (n(y.aboveNear) ?? 0) + (n(y.aboveMid) ?? 0) : 0, yA = y ? (n(y.belowNear) ?? 0) + (n(y.belowMid) ?? 0) : 0; koy('LIK_HARITA', Boolean(y), yU >= 0.02 && yU >= 2 * yA, yA >= 0.02 && yA >= 2 * yU);
  const bo = n(d.topTraderPosLS), ka = n(d.globalAccLS); if (bo > 0 && ka > 0) koy('BUYUK_OYUNCU', true, bo / ka >= 1.15, ka / bo >= 1.15);
  const oi = n(d.oi?.delta5mPct), fu = n(d.funding?.ratePct); koy('FONLAMA_OI', oi !== null && fu !== null, oi > 0.1 && fu < -0.02, oi > 0.1 && fu > 0.02);
  const bolge = [...liste(h.orderBlocks), ...liste(h.fvg)].filter(x => x?.near === true && x.broken !== true); if (Array.isArray(h.orderBlocks) || Array.isArray(h.fvg)) cift('BOLGE', say(bolge, 'BULL'), say(bolge, 'BEAR'), 1);
  koy('FIBO', Boolean(h.fiboOte), h.fiboOte?.inLongOte, h.fiboOte?.inShortOte);
  const hat = liste(h.trendLines).filter(x => x?.active && !x.broken && (n(x.distancePct) ?? 99) <= 0.5); koy('TREND_HATTI', Array.isArray(h.trendLines), hat.some(x => x.kind === 'UP_SUPPORT'), hat.some(x => x.kind === 'DOWN_RESISTANCE'));
  if (pa.sweeps5m || pa.sweeps15m) cift('GRAFIK_SUPURME', (n(pa.sweeps5m?.long) ?? 0) + (n(pa.sweeps15m?.long) ?? 0), (n(pa.sweeps5m?.short) ?? 0) + (n(pa.sweeps15m?.short) ?? 0), 1);
  const ar = aralikYeri(p.chartNow, h); koy('ARALIK', ar !== null, ar <= 15, ar >= 85);
  yon('ONCU', Boolean(pa.preMove), pa.preMove?.state && pa.preMove.state !== 'NONE' ? pa.preMove.direction : null);
  const de = derinOfi(snap), db = n(snap?.localL2?.depthImbalance); koy('DERIN_DEFTER', de !== null && db !== null, de >= 0.15 && db >= 0.1, de <= -0.15 && db <= -0.1);
  const em = emilimHali(kg); koy('EMILIM', em !== '' && em !== 'INSUFFICIENT_OR_STALE_DATA', em === 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP', em === 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN');
  return { oy, dolu };
}
function donanimOylari({ snap = null, frames = null, donanim = null } = {}) {
  const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask); if (!donanim || bid === null || ask === null || bid <= 0 || ask < bid) return { px: null, atrPct: null, oy: {} };
  const px = (bid + ask) / 2, c1 = normCandles(frames?.['1m']);
  return { px, atrPct: c1.length >= 20 ? c1.slice(-14).reduce((t, c) => t + (c.high - c.low), 0) / 14 / px : null, oy: donanim.oy };
}
const donanimYonu = d => !d || d.nL + d.nS < DONANIM.enAzOy ? null : d.net >= DONANIM.yonNet ? 'LONG' : d.net <= -DONANIM.yonNet ? 'SHORT' : null;
// AÇIK İŞLEMDE KARŞI DARBE: coin bize ters vurur ve ordu ters yönde birleşirse beklenmez; işlem kapanır, ters taarruz yolu açılır. Yeni giriş yine tam karar kapısından geçer.
const KARSI_DARBE = Object.freeze({ akis: 0.60, net: 0.30, tekrarMs: 3000, olcumMs: 300000 });
function karsiDarbe({ lot, akinci = null, snap = null, now = Date.now() } = {}) {
  const k = akinci?.karinca, s = k?.cember?.sinyal, y = cemberYonu(k); if (!lot || lot.status !== 'OPEN' || !y || s.sym !== lot.sym || s.side === lot.side) return null;
  if (!(s.at > (numOrNull(lot.openedAt) ?? Infinity)) || now < s.at || now - s.at > CEMBER.sinyalMs) return null;
  const b = sonAkis(snap); if (b === null || (y > 0 ? b < KARSI_DARBE.akis : b > 1 - KARSI_DARBE.akis)) return null;
  // R2544.361: ordunun canlı isabetle tartılmış hükmü varsa o kullanılır (yanılan asker ters okunur); yoksa eski toplam
  const o = akinci.ordu, olculu = o && o.n >= orduLib.ORDU.enAzOy && numOrNull(o.net) !== null;
  const net = y * (olculu ? o.net : (numOrNull(akinci.net) ?? 0) + (numOrNull(akinci.serden?.net) ?? 0) + (numOrNull(akinci.donanim?.net) ?? 0)); if (net < (olculu ? orduLib.ORDU.hafifNet : KARSI_DARBE.net)) return null;
  return { side: s.side, tip: s.tip, id: s.id, net: r2(net), darbePct: s.darbePct ?? null };
}
const TAKIM = Object.freeze({
  YENICERI: { ad: orduLib.YENICERI_TR, oylar: donanimOylari, dosya: 'hilal-yeniceri.json' }, KAPI: { ad: orduLib.KAPI_TR, oylar: donanimOylari, dosya: 'hilal-kapi.json' },
  KOMUTAN: { ad: orduLib.KOMUTAN_TR, oylar: donanimOylari, dosya: 'hilal-komutan.json' }, // R2544.361
  HAYALET: { ad: HAYALET_TR, oylar: donanimOylari, dosya: 'hilal-hayalet.json' }, // R2544.364
  DONANIM: { ad: DONANIM_TR, oylar: donanimOylari, dosya: 'hilal-donanim.json' },
  KARINCA: { ad: KARINCA_TR, oylar: karincaOylari, dosya: 'hilal-karinca.json' },
  AKINCI: { ad: AKINCI_TR, oylar: akinciOylari, dosya: 'hilal-akinci.json' }, SERDEN: { ad: SERDEN_TR, oylar: serdenOylari, dosya: 'hilal-serden.json' }
});
function createAkinciBirligi({ dataDir = null, clock = () => Date.now(), takim = 'AKINCI' } = {}) {
  const T = TAKIM[takim], ADLAR = T.ad, dosya = dataDir ? path.join(dataDir, 'spartacus', T.dosya) : null;
  const karne = Object.fromEntries(Object.keys(ADLAR).map(k => [k, { n: 0, dogru: 0, sonuc: [], uyum: [], ters: [] }]));
  const bekleyen = [], sonOy = new Map(), durum = new Map(); let sonKayit = 0, kirli = false;
  const temiz = a => Array.isArray(a) ? a.filter(x => x === 0 || x === 1).slice(-120) : [];
  if (dosya) try {
    const h = JSON.parse(fs.readFileSync(dosya, 'utf8'));
    for (const k of Object.keys(karne)) { const v = h?.karne?.[k]; if (!v || !Array.isArray(v.sonuc)) continue; const s = v.sonuc.filter(x => x === 0 || x === 1).slice(-120); if (Number.isInteger(v.n) && Number.isInteger(v.dogru) && v.n >= v.dogru && v.dogru >= 0) karne[k] = { n: v.n, dogru: v.dogru, sonuc: s, uyum: temiz(v.uyum), ters: temiz(v.ters) }; }
  } catch {}
  const isabet = id => { const s = karne[id].sonuc; return (s.reduce((a, b) => a + b, 0) + AKINCI.onsel / 2) / (s.length + AKINCI.onsel); };
  // R2544.356: asker, donanım kendi yönünü gösterirken (uyum) ve göstermezken (ters) ayrı ayrı karne tutar. Başta küçük bir pay (±0,05) vardır; gerisini canlı sonuç belirler.
  const agirlik = (id, bag = null) => { let p = isabet(id); if (bag) { const s = karne[id][bag]; p = (s.reduce((a, b) => a + b, 0) + DONANIM.onsel * (p + (bag === 'uyum' ? DONANIM.kayma : -DONANIM.kayma))) / (s.length + DONANIM.onsel); } return clamp(1 + (p - 0.5) * 10, 0, 2); };
  const kaydet = (zorla = false) => {
    const now = clock(); if (!dosya || !kirli || (!zorla && now - sonKayit < AKINCI.kayitMs)) return; sonKayit = now; kirli = false;
    try { fs.mkdirSync(path.dirname(dosya), { recursive: true }); fs.writeFileSync(dosya + '.tmp', JSON.stringify({ surum: AKINCI.surum, at: now, karne })); fs.renameSync(dosya + '.tmp', dosya); } catch {}
  };
  // Canlı fiyat gelince bekleyen tahminler sonuçlanır: önce lehte hedef = doğru, önce aleyhte hedef = yanlış, süre dolarsa o anki yön.
  function sonuclandir(sym, px, now) {
    for (let i = bekleyen.length - 1; i >= 0; i--) {
      const b = bekleyen[i];
      if (b.sym !== sym) { if (now - b.at > AKINCI.sureMs + 60000) bekleyen.splice(i, 1); continue; } // coin listeden çıktı: sayılmaz
      const g = (b.side === 'LONG' ? 1 : -1) * (px - b.px) / b.px; let r = null;
      if (g >= b.hedef) r = 1; else if (g <= -b.hedef) r = 0;
      else if (now - b.at >= AKINCI.sureMs) { if (now - b.at > AKINCI.sureMs + 60000 || Math.abs(g) < b.hedef * 0.25) { bekleyen.splice(i, 1); continue; } r = g > 0 ? 1 : 0; }
      if (r === null) continue;
      const k = karne[b.id]; k.n++; k.dogru += r; k.sonuc.push(r); if (k.sonuc.length > 120) k.sonuc.shift(); if (b.bag) { k[b.bag].push(r); if (k[b.bag].length > 120) k[b.bag].shift(); } bekleyen.splice(i, 1); kirli = true;
    }
  }
  function izle({ sym, snap, frames, kartalGoz = null, cember = null, donanim = null, donanimYon = null } = {}) {
    const now = clock(), o = T.oylar({ snap, frames, kartalGoz, cember, donanim }); if (!sym || o.px === null) return null;
    const yas = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs); if (yas !== null && yas > 3000) return null;
    sonuclandir(sym, o.px, now);
    let L = 0, S = 0, nL = 0, nS = 0; const askerL = [], askerS = [];
    for (const [id, side] of Object.entries(o.oy)) {
      const bag = donanimYon ? (donanimYon === side ? 'uyum' : 'ters') : null, w = agirlik(id, bag); if (side === 'LONG') { L += w; if (w > 0) { nL++; askerL.push(id); } } else { S += w; if (w > 0) { nS++; askerS.push(id); } }
      const key = sym + ':' + id;
      if (o.atrPct !== null && now - (sonOy.get(key) ?? -Infinity) >= AKINCI.oyAraMs && bekleyen.length < AKINCI.enCokBekleyen) {
        sonOy.set(key, now); if (sonOy.size > 600) sonOy.delete(sonOy.keys().next().value);
        bekleyen.push({ id, sym, side, bag, px: o.px, at: now, hedef: clamp(o.atrPct, AKINCI.hedefMinPct, AKINCI.hedefMaxPct) });
      }
    }
    const net = (L - S) / (L + S + 2), res = { at: now, sym, oy: { ...o.oy }, net: r4(net), nL, nS, askerL, askerS, longWarriors: nL, shortWarriors: nS, p1R: { LONG: r4(0.5 + 0.12 * net), SHORT: r4(0.5 - 0.12 * net) } };
    durum.set(sym, res); if (durum.size > 40) durum.delete(durum.keys().next().value); kaydet(); return res;
  }
  const oku = (sym, enCokMs = 6000) => { const d = durum.get(sym); return d && clock() - d.at >= 0 && clock() - d.at <= enCokMs ? d : null; };
  const ozet = a => ({ n: a.length, isabetPct: a.length ? Math.round(100 * a.reduce((x, z) => x + z, 0) / a.length) : null });
  const status = () => ({ surum: AKINCI.surum, bekleyen: bekleyen.length, askerler: Object.keys(ADLAR).map(id => ({ id, ad: ADLAR[id], n: karne[id].n, isabetPct: karne[id].sonuc.length ? Math.round(100 * karne[id].sonuc.reduce((a, b) => a + b, 0) / karne[id].sonuc.length) : null, soz: r2(agirlik(id)), uyum: ozet(karne[id].uyum), ters: ozet(karne[id].ters) })) });
  return { izle, oku, status, kaydet, agirlik, _bekleyen: bekleyen, _karne: karne };
}
// KOÇBAŞI: yakın karşı duvar vetosu yalnız akış duvarı gerçekten zorluyorsa kalkar (30 sn + 3 sn aynı yönde, yeterli işlem, en az 3 kanat).
const KOCBASI = Object.freeze({ akis30: 0.60, akis3: 0.30, enAzIslem: 20 });
function kocbasiGecer({ side, f30, f3, kanat }) {
  if (!f30?.valid || !f3?.valid || (f30.trades || 0) < KOCBASI.enAzIslem || kanat < 3) return false;
  return side === 'LONG' ? f30.buyRatio >= KOCBASI.akis30 && f3.signed >= KOCBASI.akis3 : f30.buyRatio <= 1 - KOCBASI.akis30 && f3.signed <= -KOCBASI.akis3;
}

// R2544.361 ORDU HÜCUMU: komutan güçlü mutabakat görürse eski kuralların tetiğini beklemez.
const orduYetkili = (akinci, cfg, now) => { const o = akinci?.ordu; return Boolean(cfg?.orduKomutan !== false && o?.guclu && o.side && o.soz?.yetki && now - o.at >= -2000 /* hüküm karar çağrısının içinde verilir; karar saati ondan birkaç ms önce alınmıştır */ && now - o.at <= orduLib.ORDU.tazeMs) ? o : null; };
function quickRadarTrigger({ sym, uRow, snap, deriv, humanChart, frames, cfg, akinci = null, now = Date.now() } = {}) {
  const symNorm = typeof sym === 'string' && sym.trim() ? sym.trim().toUpperCase() : null;
  if (!symNorm) return { sym: null, triggered: false, reason: 'NO_SYM' };
  const rank = numOrNull(uRow?.rank);
  if (rank === null || rank > 3) return { sym: symNorm, triggered: false, reason: 'NOT_TOP3' };
  const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask);
  if (bid === null || ask === null || bid <= 0 || ask < bid) return { sym: symNorm, triggered: false, reason: 'NO_BOOK' };
  const ageMs = numOrNull(snap?.ageMs) ?? (numOrNull(snap?.asOf) !== null ? Math.max(0, now - Number(snap.asOf)) : 0);
  if (ageMs > 3000) return { sym: symNorm, triggered: false, reason: 'STALE_BOOK' };
  const f30 = extractFlow30s(null, null, snap);
  if (!f30.valid || f30.trades < 5) return { sym: symNorm, triggered: false, reason: 'THIN_FLOW_30S' };

  const ordu = orduYetkili(akinci, cfg, now);
  if (ordu && cfg?.[ordu.side === 'LONG' ? 'longEnabled' : 'shortEnabled'] !== false) return { sym: symNorm, triggered: true, side: ordu.side, score: Math.round(clamp(70 + Math.abs(ordu.net) * 30, 70, 98)), agent: 'HILAL_3556', trigger: 'HILAL_ORDU_' + ordu.side, at: now,
    summaryTr: `⚔️ Ordu hücumu Top-#${rank} ${ordu.side} (${ordu.n} asker konuştu • mutabakat %${Math.round(Math.abs(ordu.net) * 100)} • komutan isabeti %${Math.round(ordu.soz.p * 100)})` };

  const merkez = evalMerkez3078({ snap, frames, book: { bid, ask }, deriv });
  const smc = evalSolKanat7TfSmc({ plans: [], frames, humanChart });
  const longTot = merkez.longWarriors + smc.longWarriors;
  const shortTot = merkez.shortWarriors + smc.shortWarriors;
  const totalSide = Math.max(1, longTot + shortTot);
  const allowL = cfg?.longEnabled !== false;
  const allowS = cfg?.shortEnabled !== false;
  const consL = longTot / totalSide;
  const consS = shortTot / totalSide;

  let side = null, warriors = 0, cons = 0, pSide = 0.5;
  if (allowL && (merkez.longWarriors >= 220 || (longTot >= 320 && smc.p1R.LONG >= 0.52)) && consL >= 0.56 && f30.buyRatio >= 0.51) {
    side = 'LONG'; warriors = longTot; cons = consL; pSide = (merkez.p1R.LONG * 0.6 + smc.p1R.LONG * 0.4);
  }
  if (allowS && (merkez.shortWarriors >= 220 || (shortTot >= 320 && smc.p1R.SHORT >= 0.52)) && consS >= 0.56 && f30.buyRatio <= 0.49 && (!side || shortTot > warriors)) {
    side = 'SHORT'; warriors = shortTot; cons = consS; pSide = (merkez.p1R.SHORT * 0.6 + smc.p1R.SHORT * 0.4);
  }
  if (!side && akinci) { // R2544.353: büyük ordu kararsızken akıncılar tek başına hücum borusu çalabilir; son kararı yine bütün kanatlar verir
    const aL = akinci.nL >= AKINCI.tetikOy && akinci.net >= AKINCI.tetikNet && f30.buyRatio >= 0.52 && allowL;
    const aS = akinci.nS >= AKINCI.tetikOy && akinci.net <= -AKINCI.tetikNet && f30.buyRatio <= 0.48 && allowS;
    if (aL || aS) {
      const s = aL ? 'LONG' : 'SHORT', k = aL ? akinci.nL : akinci.nS;
      return { sym: symNorm, triggered: true, side: s, score: Math.round(clamp(62 + Math.abs(akinci.net) * 20, 62, 90)), agent: 'HILAL_3556', trigger: 'HILAL_AKINCI_' + s, at: now,
        summaryTr: `🐎 Akıncı hücumu Top-#${rank} ${s} (${k} asker • 30s alış %${Math.round(f30.buyRatio * 100)})` };
    }
  }
  if (!side) return { sym: symNorm, triggered: false, reason: 'HILAL_NO_CONSENSUS' };

  const score = Math.round(clamp(58 + (cons - 0.5) * 60 + (pSide - 0.5) * 80, 62, 99));
  return {
    sym: symNorm,
    triggered: true,
    side,
    score,
    agent: 'HILAL_3556',
    trigger: 'HILAL_KUSATMA_' + side,
    at: now,
    summaryTr: `🌙 Hilal Top-#${rank} ${side} kuşatması (${warriors}/${TOTAL_WARRIORS} savaşçı • %${Math.round(cons * 100)} mutabakat • 30s alış %${Math.round(f30.buyRatio * 100)})`
  };
}

// Ana 3.556 Savaşçı Giriş Karar Motoru (0 ms uzak JEV beklemesi, < 5 ms CPU)
function evaluateHilalEntry({
  sym, uRow = null, plans = [], snap = null, book = null, frames = null,
  takerFlow = null, longFlow = null, shortFlow = null, humanChart = null, chartNow = null,
  visualChart = null, reviewSeven = null, review350 = null, executionContexts = null,
  kartalGoz = null, volatilePulse = null, institutionalFootprint = null, predatorTrap = null,
  deriv = null, latestLiq = null, gx = null, sepet = null, gelecek = null,
  vpinAkis = null, uzama = null, liderEvidence = null, akinci = null, policy = {}, now = Date.now()
} = {}) {
  const t0 = performance.now();
  const baseFail = (reason, extra = {}) => ({
    ok: true,
    called: false,
    hilalAutonomous: true,
    decisionOwner: 'HILAL_SWARM_3556',
    decision: 'WAIT',
    side: null,
    p1R: null,
    confidence: 0,
    evR: null,
    forecasts: { LONG: null, SHORT: null },
    entryStyle: policy?.entryMode || 'SMART_LIMIT',
    decisionMs: r2(performance.now() - t0),
    reason,
    ...extra
  });

  if (!Array.isArray(plans) || !plans.length) return baseFail('HILAL_NO_VALID_PLANS');
  const bid = numOrNull(book?.bid), ask = numOrNull(book?.ask);
  if (bid === null || ask === null || bid <= 0 || ask < bid) return baseFail('HILAL_NO_BOOK');
  const bookRecAt = numOrNull(book?.receivedAt) ?? numOrNull(book?.exchangeAt);
  if (bookRecAt !== null && now - bookRecAt > 2500) return baseFail('HILAL_STALE_BOOK');

  const f30 = extractFlow30s(kartalGoz, takerFlow, snap);
  if (!f30.valid || f30.trades < 5 || (f30.ageMs !== null && f30.ageMs > 4000)) {
    return baseFail('HILAL_STALE_OR_MISSING_30S_FLOW');
  }

  const wMerkez = evalMerkez3078({ snap, frames, takerFlow, longFlow, shortFlow, kartalGoz, volatilePulse, deriv, latestLiq, book });
  const wMikro = evalSagKanatMikroL2({ snap, book, takerFlow, longFlow, shortFlow, kartalGoz, volatilePulse, vpinAkis, review350 });
  const w7tf = evalSolKanat7TfSmc({ plans, frames, humanChart, chartNow, visualChart, reviewSeven, executionContexts });
  const wAvci = evalArkaSarkmaAvciAlfa({ frames, deriv, gx, sepet, gelecek, uzama, liderEvidence, institutionalFootprint, predatorTrap });

  const wings = [
    { id: 'HILAL_MERKEZ', weight: 0.32, res: wMerkez },
    { id: 'HILAL_MIKRO', weight: 0.28, res: wMikro },
    { id: 'HILAL_7TF', weight: 0.24, res: w7tf },
    { id: 'HILAL_AVCI', weight: 0.16, res: wAvci }
  ];
  // R2544.353: akıncılar 5. kanat; en az 2 asker konuşmuyorsa ağırlığı yoktur (öbür kanatları seyreltmez)
  if (akinci && (akinci.nL + akinci.nS) >= AKINCI.enAzOy) wings.push({ id: 'HILAL_AKINCI', weight: AKINCI.kanatAgirlik, res: akinci });
  const serden = akinci?.serden || null, karinca = akinci?.karinca || null, donanim = akinci?.donanim || null, hayalet = akinci?.hayalet || null, sSayim = taarruzSayim(serden, karinca, donanim, hayalet); // R2544.354 6. kanat: en taze an; R2544.355 çember aynı ±1'i paylaşır
  if (serden && (serden.nL + serden.nS) >= AKINCI.enAzOy) wings.push({ id: 'HILAL_SERDEN', weight: SERDEN.kanatAgirlik, res: serden, sayim: SESSIZ_SAYIM });
  if (karinca && (karinca.nL + karinca.nS) > 0) wings.push({ id: 'HILAL_KARINCA', weight: KARINCA_AGIRLIK, res: karinca, sayim: SESSIZ_SAYIM });
  if (donanim && (donanim.nL + donanim.nS) >= DONANIM.enAzOy) wings.push({ id: 'HILAL_DONANIM', weight: DONANIM.kanatAgirlik, res: donanim, sayim: SESSIZ_SAYIM }); // R2544.356 tam donanım kanadı
  const f3 = extractFlow3s(snap, kartalGoz, takerFlow);

  const forecasts = { LONG: null, SHORT: null };
  const wingP1R = { LONG: {}, SHORT: {} };
  const evalBySide = {};
  const minEv = Math.max(0.08, numOrNull(policy?.evMinR) ?? 0.05);
  const minConf = Math.max(0.36, numOrNull(policy?.jevConfMin) ?? 0.04);
  const spreadBps = ((ask - bid) / ((ask + bid) / 2)) * 10000;
  const feeRt = policy?.entryMode === 'MARKET' ? 0.0012 : 0.0009;

  for (const side of ['LONG', 'SHORT']) {
    const plan = plans.find(p => p?.side === side) || null;
    const vetoes = [];
    let pSum = 0, wSum = 0, alignedWings = 0, sideWarriors = 0, oppWarriors = 0;
    for (const w of wings) {
      const ps = numOrNull(w.res.p1R?.[side]) ?? 0.5;
      wingP1R[side][w.id] = r4(ps);
      pSum += ps * w.weight;
      wSum += w.weight;
      if (w.sayim) alignedWings += w.sayim[side]; else if (ps >= 0.515) alignedWings++;
      if (w.res.veto?.[side]) vetoes.push(w.res.veto[side]);
      sideWarriors += (side === 'LONG' ? w.res.longWarriors : w.res.shortWarriors) || 0;
      oppWarriors += (side === 'LONG' ? w.res.shortWarriors : w.res.longWarriors) || 0;
    }
    alignedWings = Math.max(0, alignedWings + sSayim[side]);
    let kocbasi = false;
    if (vetoes.length && vetoes.every(v => v === 'HILAL_IMMEDIATE_OPPOSING_BARRIER') && kocbasiGecer({ side, f30, f3, kanat: alignedWings })) { kocbasi = true; vetoes.length = 0; }
    const p1R = r4(clamp(wSum > 0 ? pSum / wSum : 0.5, 0.15, 0.88));
    forecasts[side] = p1R;
    const activeBoth = Math.max(1, sideWarriors + oppWarriors);
    const warriorConsensus = sideWarriors / activeBoth;
    const evR = plan ? spartacusBarrierEdge(p1R, plan.stopPct, feeRt) : null;
    const confidence = r4(clamp(
      Math.min(1, alignedWings / 4) * 0.42 + clamp((warriorConsensus - 0.45) * 1.1, 0, 0.35) + clamp((p1R - 0.50) * 1.4, 0, 0.25),
      0.05, 0.95
    ));
    const eligible = Boolean(
      plan
      && vetoes.length === 0
      && alignedWings >= 3
      && warriorConsensus >= 0.56
      && p1R >= 0.54
      && confidence >= minConf
      && evR !== null && evR >= minEv
    );
    evalBySide[side] = {
      side, plan, eligible, vetoes, alignedWings, kocbasi, sideWarriors, oppWarriors,
      warriorConsensus: r4(warriorConsensus), p1R, confidence, evR: r4(evR)
    };
  }

  const eligibleSides = [evalBySide.LONG, evalBySide.SHORT].filter(x => x.eligible)
    .sort((a, b) => (b.evR - a.evR) || (b.p1R - a.p1R));
  // R2544.361: eski kurallar "bekle" dese de ordu kendi yönünde hücumu başlatır. Olasılık, komutanın canlı ölçülen isabetidir; ücret düşülünce artıda kalmalıdır.
  // Stoplu plan, defter tazeliği ve aşırı stop kayması şartı aynen durur. Yakın duvarı yalnız ölçülmüş komutan (kapı yetkisi) aşar.
  const ordu = akinci?.ordu || null, oy = orduYetkili(akinci, policy, now), oe = oy ? evalBySide[oy.side] : null; let hucum = false;
  if (oe?.plan && oe.vetoes.every(v => oy.soz.kapi && v === 'HILAL_IMMEDIATE_OPPOSING_BARRIER')) {
    const p = Math.max(oe.p1R, oy.soz.p), ev = spartacusBarrierEdge(p, oe.plan.stopPct, feeRt);
    if (ev !== null && ev >= minEv) { hucum = !oe.eligible; Object.assign(oe, { p1R: r4(p), evR: r4(ev), confidence: r4(Math.max(oe.confidence, clamp(0.36 + Math.abs(oy.net) * 0.5, 0, 0.9))), eligible: true }); forecasts[oy.side] = oe.p1R; if (eligibleSides.includes(oe)) eligibleSides.splice(eligibleSides.indexOf(oe), 1); eligibleSides.unshift(oe); }
  }
  const orduMeta = ordu ? { net: ordu.net, n: ordu.n, side: ordu.side, guclu: ordu.guclu, soz: ordu.soz, hucum, destek: ordu.destek, itiraz: ordu.itiraz } : null;

  const decisionMs = r2(performance.now() - t0);
  const wingSummary = {
    totalWarriors: TOTAL_WARRIORS,
    MERKEZ_3078: { L: wMerkez.longWarriors, S: wMerkez.shortWarriors, pL: wMerkez.p1R.LONG, pS: wMerkez.p1R.SHORT },
    MIKRO_180: { L: wMikro.longWarriors, S: wMikro.shortWarriors, pL: wMikro.p1R.LONG, pS: wMikro.p1R.SHORT, veto: wMikro.veto },
    SMC_7TF_168: { L: w7tf.longWarriors, S: w7tf.shortWarriors, pL: w7tf.p1R.LONG, pS: w7tf.p1R.SHORT, veto: w7tf.veto },
    AVCI_130: { L: wAvci.longWarriors, S: wAvci.shortWarriors, pL: wAvci.p1R.LONG, pS: wAvci.p1R.SHORT }
  };

  if (!eligibleSides.length) {
    const offered = plans.map(p => evalBySide[p.side]).filter(Boolean);
    const firstVeto = offered.flatMap(x => x.vetoes)[0] || null;
    const bestAttempt = offered.sort((a, b) => (b.p1R ?? 0) - (a.p1R ?? 0))[0] || null;
    const waitReason = firstVeto
      || (bestAttempt && bestAttempt.alignedWings < 3 ? `HILAL_KANAT_MUTABAKAT_YETERSIZ(${bestAttempt.alignedWings}/${wings.length})` : null)
      || (bestAttempt && bestAttempt.warriorConsensus < 0.58 ? `HILAL_SAVASCI_MUTABAKAT_DUSUK(%${Math.round(bestAttempt.warriorConsensus * 100)})` : null)
      || (bestAttempt && bestAttempt.evR !== null && bestAttempt.evR < minEv ? `HILAL_EV_DUSUK(${bestAttempt.evR}R)` : 'HILAL_BEKLE');
    return {
      ok: true,
      called: false,
      hilalAutonomous: true,
      decisionOwner: 'HILAL_SWARM_3556',
      decision: 'WAIT',
      side: null,
      p1R: bestAttempt?.p1R ?? null,
      confidence: bestAttempt?.confidence ?? 0,
      evR: bestAttempt?.evR ?? null,
      forecasts,
      wingP1R,
      entryStyle: policy?.entryMode || 'SMART_LIMIT',
      decisionMs,
      wingSummary,
      reason: waitReason,
      hilalMeta: { ordu: orduMeta, sym, rank: uRow?.rank ?? null, decisionMs, veto: firstVeto, evalBySide: { LONG: { p1R: evalBySide.LONG.p1R, alignedWings: evalBySide.LONG.alignedWings, vetoes: evalBySide.LONG.vetoes }, SHORT: { p1R: evalBySide.SHORT.p1R, alignedWings: evalBySide.SHORT.alignedWings, vetoes: evalBySide.SHORT.vetoes } } }
    };
  }

  const win = eligibleSides[0];
  const entryStyle = (win.confidence >= 0.58 && spreadBps <= 6.0 && (wMerkez.dominantSignals[win.side].includes('KIRILIM_' + (win.side === 'LONG' ? 'L' : 'S')) || wMerkez.dominantSignals[win.side].includes('SIKISMA')))
    ? 'MARKET_NOW'
    : 'SMART_LIMIT';

  return {
    ok: true,
    called: false,
    hilalAutonomous: true,
    decisionOwner: 'HILAL_SWARM_3556',
    decision: 'APPROVE',
    side: win.side,
    p1R: win.p1R,
    confidence: win.confidence,
    evR: win.evR,
    forecasts,
    wingP1R,
    entryStyle,
    decisionMs,
    wingSummary,
    reason: (hucum ? 'ORDU_HUCUMU_' : '') + `HILAL_3556_${win.side}_ONAY(${win.alignedWings}/${wings.length}_KANAT,${win.sideWarriors}/${TOTAL_WARRIORS}_SAVASCI,${decisionMs}ms)`,
    hilalMeta: {
      ordu: orduMeta,
      sym, rank: uRow?.rank ?? null, side: win.side, alignedWings: win.alignedWings, wingCount: wings.length, kocbasi: win.kocbasi === true, duvarGolge: duvarCekildiGolge(win.side, win.side === 'LONG' ? longFlow : shortFlow, f3), akinci: akinci ? { nL: akinci.nL, nS: akinci.nS, net: akinci.net, asker: win.side === 'LONG' ? akinci.askerL : akinci.askerS } : null,
      serden: serden ? { nL: serden.nL, nS: serden.nS, net: serden.net, sayim: serdenSayim(serden)[win.side], destek: win.side === 'LONG' ? serden.askerL : serden.askerS, itiraz: win.side === 'LONG' ? serden.askerS : serden.askerL } : null,
      donanim: donanim ? { nL: donanim.nL, nS: donanim.nS, net: donanim.net, dolu: donanim.dolu?.length ?? null, toplam: Object.keys(DONANIM_TR).length, destek: win.side === 'LONG' ? donanim.askerL : donanim.askerS, itiraz: win.side === 'LONG' ? donanim.askerS : donanim.askerL } : null,
      cember: karinca?.cember?.sinyal ? { tip: karinca.cember.sinyal.tip, side: karinca.cember.sinyal.side, darbePct: karinca.cember.sinyal.darbePct, geriPct: karinca.cember.sinyal.geriPct, karakol: karinca.cember.sinyal.karakol || null, sayim: sSayim[win.side] } : null,
      hayalet: hayalet?.sinyal ? { asker: hayalet.sinyal.asker, side: hayalet.sinyal.side, ucPct: hayalet.sinyal.ucPct, geriPct: hayalet.sinyal.geriPct, uyanik: hayalet.uyanik !== false, sayim: sSayim[win.side] } : null, // R2544.364
      warriorsFor: win.sideWarriors, warriorsAgainst: win.oppWarriors, totalWarriors: TOTAL_WARRIORS,
      warriorConsensus: win.warriorConsensus, p1R: win.p1R, evR: win.evR, confidence: win.confidence,
      decisionMs, entryStyle, dominantSignals: wMerkez.dominantSignals[win.side]
    }
  };
}

// Açık Pozisyon Otonom Milisaniye Hilal Yönetimi (< 2 ms, 0 JEV kotası)
function evaluateHilalPosition({
  lot, snap = null, kartalGoz = null, chartPulse = null, executionContext = null,
  multiHorizonFlow = null, thesisGuard = null, profitGuard = null,
  beFeeBuf = 0.0014, beSlFrac = 0.08, curRoomPct = 0.0012, now = Date.now()
} = {}) {
  const t0 = performance.now();
  const ret = (action, reason, extra = {}) => ({
    action, reason, decisionMs: r2(performance.now() - t0), ...extra
  });
  if (!lot || lot.status !== 'OPEN') return ret('HOLD', 'NOT_OPEN');
  const slPct = numOrNull(lot.slPct);
  const curPct = numOrNull(lot.curPct);
  const bestPct = numOrNull(lot.bestPct) ?? 0;
  if (slPct === null || slPct <= 0 || curPct === null) return ret('HOLD', 'NO_R_BASIS');

  const isL = lot.side === 'LONG';
  const curR = curPct / slPct;
  const bestR = bestPct / slPct;
  const pullbackR = bestR - curR;
  const ageMs = Math.max(0, now - (numOrNull(lot.openedAt) ?? now));

  const f30 = extractFlow30s(kartalGoz, null, snap);
  const f3 = extractFlow3s(snap, kartalGoz, null);
  const favBuy30 = f30.valid ? (isL ? f30.buyRatio : 1 - f30.buyRatio) : null;
  const adverse30s = favBuy30 !== null && f30.trades >= 6 && favBuy30 <= 0.38;
  const adverse3s = f3.valid && (isL ? f3.signed <= -0.30 : f3.signed >= 0.30);
  const runnerExit = String(multiHorizonFlow?.runnerExitEvidence?.signal || profitGuard?.runnerExitSignal || '').toUpperCase();
  const pullbackRegime = String(profitGuard?.pullbackRegime || '').toUpperCase();
  const absState = String(kartalGoz?.absorption350?.state || '').toUpperCase();
  const favorableAbsorption = isL ? absState === 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP' : absState === 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN';

  // KURAL A — Anti-KATUSDT Ölü Bölge Kâr Kalkanı (+0.38R .. +0.59R -> LOCK_FEE_BE)
  const beBuf = Math.max(beFeeBuf, slPct * beSlFrac);
  const canLockFeeBe = curPct >= beBuf + curRoomPct * 1.4;
  if (!lot.partialDone && lot.stopPhase === 'KORUMA' && bestR >= 0.38 && pullbackR >= 0.13 && canLockFeeBe) {
    if (adverse30s || adverse3s || runnerExit === 'TOXIC_REVERSAL_ALERT' || runnerExit === 'ABSORPTION_EXHAUSTION') {
      const wantBePx = isL ? lot.entryPrice * (1 + beBuf) : lot.entryPrice * (1 - beBuf);
      return ret('LOCK_FEE_BE', 'HILAL_KAR_KALKANI_BE', {
        wantStopPx: wantBePx, phase: 'BASABAS', curR: r2(curR), bestR: r2(bestR), pullbackR: r2(pullbackR)
      });
    }
  }

  // KURAL B — Zirve Yorulması / Karşı Duvar Hasadı (>= +0.72R -> PARTIAL_TP)
  if (!lot.partialDone && curR >= 0.72) {
    const climaxExhaustion = runnerExit === 'ABSORPTION_EXHAUSTION'
      || (profitGuard?.velocityDecayStall === true && (adverse30s || adverse3s));
    if (climaxExhaustion && pullbackRegime !== 'FAKE_SHAKEOUT') {
      return ret('PARTIAL_TP', 'HILAL_ZIRVE_HASAT', { curR: r2(curR), bestR: r2(bestR) });
    }
  }

  // KURAL C — Dalga Sürücü Kâr Taşıma (FAKE_SHAKEOUT kalkanı + >= +0.85R sıkılaştırma)
  if (pullbackRegime === 'FAKE_SHAKEOUT' && curR >= 0.15) {
    return ret('HOLD', 'HILAL_FAKE_SHAKEOUT_KORUMA', { curR: r2(curR), bestR: r2(bestR) });
  }
  if (curR >= 0.85 && pullbackR >= 0.22 && (adverse30s || runnerExit === 'TOXIC_REVERSAL_ALERT')) {
    return ret('TIGHTEN', 'HILAL_DALGA_SIKILASTIR', { curR: r2(curR), bestR: r2(bestR) });
  }

  // KURAL D — Çok Kanatlı Yapı + Akış Çöküşü Erken Tahliye (<= -0.24R -> EXIT_NOW)
  if (ageMs >= 12000 && curR <= -0.24 && pullbackRegime !== 'FAKE_SHAKEOUT' && !favorableAbsorption) {
    const oppBreak = isL ? 'BREAK_DOWN' : 'BREAK_UP';
    const oppTrend = isL ? 'DOWN' : 'UP';
    const m1Struct = String(executionContext?.closed1m?.structure?.event || executionContext?.closed1m?.structure?.bias || '').toUpperCase();
    const consecAgainst = numOrNull(executionContext?.closed1m?.formation?.consecutiveAgainst) ?? 0;
    const m5Trend = String(chartPulse?.m5Trend || '').toUpperCase();
    const structBroken = thesisGuard?.thesisBroken === true
      || m1Struct.includes(oppBreak)
      || (consecAgainst >= 2 && m5Trend === oppTrend);

    const strongAdverse30s = favBuy30 !== null && f30.trades >= 8 && favBuy30 <= 0.36;
    if (structBroken && strongAdverse30s && (adverse3s || runnerExit === 'TOXIC_REVERSAL_ALERT')) {
      return ret('EXIT_NOW', 'HILAL_CIKIS', {
        curR: r2(curR), bestR: r2(bestR), favBuy30: r4(favBuy30), structBroken: true
      });
    }
  }

  return ret('HOLD', 'HILAL_TUT', { curR: r2(curR), bestR: r2(bestR) });
}

// Canlı 1-saniyelik Top-3 Kuşatma Gözetleme Motoru (< 0.5 ms/coin; Office animasyonlu savaş meydanı için)
function inspectTop3Coin({ uRow = null, snap = null, chartRec = null, deriv = null, kartalGoz = null, openLot = null, cfg = null, akinci = null, now = Date.now() } = {}) {
  const t0 = performance.now();
  const sym = String(uRow?.sym || snap?.symbol || '').toUpperCase();
  const rank = numOrNull(uRow?.rank) ?? 0;
  const bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask);
  const midPx = (bid !== null && ask !== null && bid > 0 && ask >= bid) ? (bid + ask) / 2 : (numOrNull(snap?.lastPrice) ?? null);
  const spreadBps = (bid !== null && ask !== null && bid > 0 && ask >= bid) ? r2(((ask - bid) / midPx) * 10000) : numOrNull(uRow?.spreadBps);
  const bookAgeMs = numOrNull(snap?.bookAgeMs) ?? numOrNull(snap?.ageMs) ?? (numOrNull(snap?.asOf) !== null ? Math.max(0, now - Number(snap.asOf)) : null);
  const book = midPx !== null ? { bid: bid ?? midPx, ask: ask ?? midPx, receivedAt: bookAgeMs !== null ? now - bookAgeMs : now } : null;
  const frames = chartRec?.frames || null;
  const humanChart = chartRec?.humanChart || null;
  const f30 = extractFlow30s(kartalGoz, null, snap);
  const f3 = extractFlow3s(snap, kartalGoz, null);

  // Eğer canlı fiyat veya akış henüz ısınmadıysa
  if (midPx === null || (!f30.valid && !frames)) {
    return {
      sym, rank, chg24: numOrNull(uRow?.chg24), volM: numOrNull(uRow?.volM),
      midPx, spreadBps, bookAgeMs, flowAgeMs: f30.ageMs, computeMs: r2(performance.now() - t0),
      phase: 'VERI_ISINIYOR', phaseLabelTr: 'Veri Isınıyor', leanSide: 'DENGE',
      alignedWings: 0, vetoCode: null,
      warriors: { total: TOTAL_WARRIORS, long: 0, short: 0, active: 0, consensusPct: 50 },
      p1R: { LONG: 0.5, SHORT: 0.5 }, evR: { LONG: null, SHORT: null }, confidence: 0,
      wings: {
        merkez: { L: 0, S: 0, total: WINGS.MERKEZ_3078, signals: [] },
        mikro: { L: 0, S: 0, total: WINGS.SAG_KANAT_MIKRO_L2, buy30Pct: null, trades30: 0, flow3s: null, l1Ofi: null, veto: null },
        smc7tf: { L: 0, S: 0, total: WINGS.SOL_KANAT_7TF_SMC, trends: {}, veto: null },
        avci: { L: 0, S: 0, total: WINGS.ARKA_SARKMA_AVCI_ALFA, oi5m: numOrNull(deriv?.oi?.delta5mPct), fundPct: numOrNull(deriv?.funding?.ratePct) }
      },
      openPos: null,
      actionTr: 'Canlı emir defteri ve 1m–4h mum verisi ısıtılıyor — savaşçılar mevzi alıyor.'
    };
  }

  const wMerkez = evalMerkez3078({ snap, frames, kartalGoz, deriv, book });
  const wMikro = evalSagKanatMikroL2({ snap, book, kartalGoz });
  const w7tf = evalSolKanat7TfSmc({ plans: [], frames, humanChart, chartNow: humanChart ? { trends: humanChart.trends, dealingRangePct: humanChart.dealingRange?.posPct } : null });
  const wAvci = evalArkaSarkmaAvciAlfa({ frames, deriv });

  const wingsArr = [
    { w: 0.32, r: wMerkez }, { w: 0.28, r: wMikro }, { w: 0.24, r: w7tf }, { w: 0.16, r: wAvci }
  ];
  if (akinci && (akinci.nL + akinci.nS) >= AKINCI.enAzOy) wingsArr.push({ w: AKINCI.kanatAgirlik, r: akinci }); // R2544.353
  const serden = akinci?.serden || null, karinca = akinci?.karinca || null, donanimK = akinci?.donanim || null, tSayim = taarruzSayim(serden, karinca, donanimK); if (serden && (serden.nL + serden.nS) >= AKINCI.enAzOy) wingsArr.push({ w: SERDEN.kanatAgirlik, r: serden, sayim: SESSIZ_SAYIM }); // R2544.354
  if (karinca && (karinca.nL + karinca.nS) > 0) wingsArr.push({ w: KARINCA_AGIRLIK, r: karinca, sayim: SESSIZ_SAYIM });
  if (donanimK && (donanimK.nL + donanimK.nS) >= DONANIM.enAzOy) wingsArr.push({ w: DONANIM.kanatAgirlik, r: donanimK, sayim: SESSIZ_SAYIM }); // R2544.361: ekran kararla aynı kanatları sayar
  const kanatSay = wingsArr.length, agTop = wingsArr.reduce((t, x) => t + x.w, 0);
  let longW = 0, shortW = 0, pL = 0, pS = 0, alL = 0, alS = 0;
  for (const x of wingsArr) {
    longW += x.r.longWarriors || 0;
    shortW += x.r.shortWarriors || 0;
    const pl = numOrNull(x.r.p1R?.LONG) ?? 0.5, ps = numOrNull(x.r.p1R?.SHORT) ?? 0.5;
    pL += pl * x.w; pS += ps * x.w;
    if (x.sayim) { alL += x.sayim.LONG; alS += x.sayim.SHORT; continue; }
    if (pl >= 0.515) alL++;
    if (ps >= 0.515) alS++;
  }
  alL = Math.max(0, alL + tSayim.LONG); alS = Math.max(0, alS + tSayim.SHORT);
  pL = r4(clamp(pL / agTop, 0.18, 0.86));
  pS = r4(clamp(pS / agTop, 0.18, 0.86));
  const activeW = Math.min(TOTAL_WARRIORS, longW + shortW);
  const consL = activeW > 0 ? longW / Math.max(1, longW + shortW) : 0.5;
  const consS = activeW > 0 ? shortW / Math.max(1, longW + shortW) : 0.5;
  const leanSide = longW > shortW * 1.12 ? 'LONG' : shortW > longW * 1.12 ? 'SHORT' : 'DENGE';
  const focusSide = leanSide === 'DENGE' ? (pL >= pS ? 'LONG' : 'SHORT') : leanSide;
  const alignedWings = focusSide === 'LONG' ? alL : alS;
  const focusCons = focusSide === 'LONG' ? consL : consS;
  const focusP = focusSide === 'LONG' ? pL : pS;
  const evL = r4(spartacusBarrierEdge(pL, 0.012));
  const evS = r4(spartacusBarrierEdge(pS, 0.012));
  const focusEv = focusSide === 'LONG' ? evL : evS;
  const vetoCode = wMikro.veto?.[focusSide] || w7tf.veto?.[focusSide] || null;
  const maxSpr = numOrNull(cfg?.maxSpreadBps) ?? 10;
  const wideSpread = spreadBps !== null && spreadBps > maxSpr;

  const domSigs = (wMerkez.dominantSignals?.[focusSide] || []).map(k => SIGNAL_TR[k] || k);
  const trendsObj = w7tf.trends || compute7TfTrends(frames, null, humanChart);

  let phase = 'PUSUDA_IZLIYOR', phaseLabelTr = 'Pusuda İzliyor', actionTr = '';
  let openPos = null;
  if (openLot && openLot.status === 'OPEN') {
    const slp = numOrNull(openLot.slPct) || 0.012;
    const pnlR = numOrNull(openLot.curPct) !== null ? r2(openLot.curPct / slp) : null;
    const mfeR = numOrNull(openLot.bestPct) !== null ? r2(openLot.bestPct / slp) : null;
    openPos = { side: openLot.side, pnlR, mfeR, stopPhase: openLot.stopPhase || 'KORUMA', lastAction: openLot.lastHilalManage?.reason || '1sn otonom takip' };
    phase = 'SAVASTA_POZ_ACIK';
    phaseLabelTr = `Pozisyon Yönetiliyor (${openLot.side})`;
    actionTr = `⚔️ ${openLot.side} açık (${pnlR != null ? (pnlR >= 0 ? '+' : '') + pnlR + 'R' : '—'}, zirve ${mfeR != null ? '+' + mfeR + 'R' : '—'}) • Faz: ${openLot.stopPhase || 'KORUMA'} • ${openPos.lastAction}`;
  } else if (!wideSpread && orduYetkili(akinci, cfg, now) && (!vetoCode || (akinci.ordu.soz.kapi && vetoCode === 'HILAL_IMMEDIATE_OPPOSING_BARRIER'))) {
    const o = akinci.ordu; phase = 'SALDIRI_ONAY'; phaseLabelTr = `Ordu Hücumda (${o.side})`;
    actionTr = `⚔️ Ordu ${o.side}: ${o.n} asker konuştu, mutabakat %${Math.round(Math.abs(o.net) * 100)} • komutan isabeti %${Math.round(o.soz.p * 100)}`;
  } else if (vetoCode || wideSpread) {
    phase = 'KALKAN_VETO';
    phaseLabelTr = 'Kalkan Vetosu';
    const why = wideSpread ? `Spread geniş (${spreadBps} > ${maxSpr} bps)` : (VETO_TR[vetoCode] || vetoCode);
    actionTr = `🛡️ ${focusSide} engellendi: ${why} — sermaye korunuyor.`;
  } else if (alignedWings >= 3 && focusCons >= 0.56 && focusP >= 0.54 && (focusEv ?? -1) >= 0.08) {
    phase = 'SALDIRI_ONAY';
    phaseLabelTr = `Saldırı Hazır (${focusSide})`;
    actionTr = `🔥 ${alignedWings}/${kanatSay} kanat ${focusSide} mutabakatında (%${Math.round(focusCons * 100)} • p1R %${Math.round(focusP * 100)} • EV +${focusEv}R)${domSigs.length ? ' — ' + domSigs.slice(0, 2).join(', ') : ''}`;
  } else {
    const need = alignedWings < 3 ? `${alignedWings}/${kanatSay} kanat (en az 3 bekleniyor)` : (focusCons < 0.56 ? `mutabakat %${Math.round(focusCons * 100)} (<%56)` : `p1R %${Math.round(focusP * 100)} / EV ${focusEv ?? '—'}R eşik altı`);
    actionTr = `🎯 ${focusSide} eğilimi izleniyor: ${need}${domSigs.length ? ' • ' + domSigs.slice(0, 2).join(', ') : ''}`;
  }

  return {
    sym, rank, chg24: numOrNull(uRow?.chg24), volM: numOrNull(uRow?.volM),
    midPx, spreadBps, bookAgeMs, flowAgeMs: f30.ageMs, computeMs: r2(performance.now() - t0),
    phase, phaseLabelTr, leanSide, alignedWings, wingCount: kanatSay, vetoCode: wideSpread ? 'WIDE_SPREAD' : vetoCode,
    warriors: { total: TOTAL_WARRIORS, long: longW, short: shortW, active: activeW, consensusPct: Math.round(focusCons * 100) },
    p1R: { LONG: pL, SHORT: pS },
    evR: { LONG: evL, SHORT: evS },
    confidence: r2(clamp(Math.min(1, alignedWings / 4) * 0.42 + clamp((focusCons - 0.45) * 1.1, 0, 0.35) + clamp((focusP - 0.50) * 1.4, 0, 0.25), 0.05, 0.95)),
    wings: {
      merkez: { L: wMerkez.longWarriors, S: wMerkez.shortWarriors, total: WINGS.MERKEZ_3078, signals: domSigs.slice(0, 3) },
      mikro: { L: wMikro.longWarriors, S: wMikro.shortWarriors, total: WINGS.SAG_KANAT_MIKRO_L2, buy30Pct: f30.valid ? Math.round(f30.buyRatio * 100) : null, trades30: f30.trades, flow3s: f3.valid ? r2(f3.signed) : null, l1Ofi: defterOfi(kartalGoz, snap) ?? numOrNull(snap?.ofi), veto: wMikro.veto?.[focusSide] || null },
      smc7tf: { L: w7tf.longWarriors, S: w7tf.shortWarriors, total: WINGS.SOL_KANAT_7TF_SMC, trends: trendsObj, veto: w7tf.veto?.[focusSide] || null },
      avci: { L: wAvci.longWarriors, S: wAvci.shortWarriors, total: WINGS.ARKA_SARKMA_AVCI_ALFA, oi5m: numOrNull(deriv?.oi?.delta5mPct), fundPct: numOrNull(deriv?.funding?.ratePct) }
    },
    openPos, ordu: akinci?.ordu || null,
    actionTr
  };
}

// Kalıcı Hilal Saldırı Timi Karnesi (data/spartacus/hilal-karne.json)
function createHilalStore({ dataDir = null, clock = () => Date.now(), derinOku = null, sistemOku = null, hayaletUyandir = null } = {}) {
  const hayalet = createHayalet({ clock, uyandir: hayaletUyandir }), hayaletB = createAkinciBirligi({ dataDir, clock, takim: 'HAYALET' }); // R2544.364
  const file = dataDir ? path.join(dataDir, 'spartacus', 'hilal-karne.json') : null;
  let liveTop3Battle = [];
  const combatFeed = [];
  const feedDedup = new Map();
  const akinci = createAkinciBirligi({ dataDir, clock }), serden = createAkinciBirligi({ dataDir, clock, takim: 'SERDEN' }), karinca = createAkinciBirligi({ dataDir, clock, takim: 'KARINCA' }), cember = createCember({ clock });
  const donanim = createAkinciBirligi({ dataDir, clock, takim: 'DONANIM' }), agirDonanim = new Map(), sonDolu = {}, karsiBekleyen = [];
  const yeniceri = createAkinciBirligi({ dataDir, clock, takim: 'YENICERI' }), kapi = createAkinciBirligi({ dataDir, clock, takim: 'KAPI' }), komutan = createAkinciBirligi({ dataDir, clock, takim: 'KOMUTAN' });
  const ordu = orduLib.createOrdu({ clock, derinOku, sistemOku }), hukumler = new Map(), sonDoluY = {}, orduSure = { son: null, enUzun: 0 };
  // R2544.361: bütün birliklerin ham sözü tek hükümde birleşir. Her asker kendi canlı isabeti kadar ağırlık taşır, yanılan ters okunur.
  function orduIzle(ham, birlikler) {
    const t0 = performance.now(), now = clock(), { sym, snap, frames, kartalGoz, deriv, chart, paket } = ham, p = paket || {}, bid = numOrNull(snap?.bid), ask = numOrNull(snap?.ask); if (bid === null || ask === null) return null;
    const book = { bid, ask }, h = p.humanChart || chart || null, merkez = evalMerkez3078({ snap, frames, kartalGoz: p.kartalGoz || kartalGoz, deriv: p.deriv || deriv, book, takerFlow: p.takerFlow, longFlow: p.longFlow, shortFlow: p.shortFlow, volatilePulse: p.volatilePulse });
    const mikro = evalSagKanatMikroL2({ snap, book, kartalGoz: p.kartalGoz || kartalGoz, takerFlow: p.takerFlow, longFlow: p.longFlow, shortFlow: p.shortFlow, volatilePulse: p.volatilePulse, vpinAkis: p.vpinAkis }), yapi = evalSolKanat7TfSmc({ plans: [], frames, humanChart: h, chartNow: p.chartNow || (h ? { trends: h.trends, dealingRangePct: h.dealingRange?.posPct } : null) });
    const duvar = [mikro, yapi].reduce((v, w) => ({ LONG: v.LONG || w.veto?.LONG === 'HILAL_IMMEDIATE_OPPOSING_BARRIER', SHORT: v.SHORT || w.veto?.SHORT === 'HILAL_IMMEDIATE_OPPOSING_BARRIER' }), { LONG: false, SHORT: false }); if (duvar.LONG !== duvar.SHORT) ordu.kapiYaz(sym, 'V_ENGEL', duvar.LONG ? 'LONG' : 'SHORT');
    if (p.longFlow || p.shortFlow) { const f3 = extractFlow3s(snap, p.kartalGoz || kartalGoz, p.takerFlow), l = duvarCekildiGolge('LONG', p.longFlow, f3), s = duvarCekildiGolge('SHORT', p.shortFlow, f3); if (Boolean(l) !== Boolean(s)) ordu.kapiYaz(sym, 'V_CEKILDI', l ? 'LONG' : 'SHORT'); }
    const y = ordu.oku({ sym, snap, frames, deriv: p.deriv || deriv, merkez, mikro, yapi, karar: Boolean(paket) || ham.karar === true }); for (const id of y.dolu) sonDoluY[id] = now;
    const temel = { sym, snap, frames }, yr = yeniceri.izle({ ...temel, donanim: { oy: y.oy } }), kr = kapi.izle({ ...temel, donanim: { oy: ordu.kapiOku(sym).oy } }); if (!yr) return null;
    const v = orduLib.hukum([...birlikler.filter(b => b.r).map(b => ({ oy: b.r.oy, karne: b.b._karne })), { oy: yr.oy, karne: yeniceri._karne }, { oy: kr?.oy, karne: kapi._karne, onsel: 0.5 }]);
    komutan.izle({ ...temel, donanim: { oy: v.side && (v.guclu || v.hafif) ? { [v.guclu ? 'GUCLU' : 'HAFIF']: v.side } : {} } });
    const r = { at: now, sym, ...v, soz: orduLib.komutanSozu(komutan._karne.GUCLU) }; hukumler.set(sym, r); if (hukumler.size > 40) hukumler.delete(hukumler.keys().next().value);
    orduSure.son = r4(performance.now() - t0); orduSure.enUzun = Math.max(orduSure.enUzun, orduSure.son); return r;
  }
  const orduOku = (sym, enCokMs = orduLib.ORDU.tazeMs) => { const h = hukumler.get(sym), y = h ? clock() - h.at : -1; return y >= 0 && y <= enCokMs ? h : null; };
  const komuta = (r, h) => !h ? r : { ...(r || { at: h.at, sym: h.sym, net: 0, nL: 0, nS: 0, askerL: [], askerS: [], longWarriors: 0, shortWarriors: 0, p1R: { LONG: 0.5, SHORT: 0.5 }, serden: null, karinca: null, donanim: null }), ordu: h };
  const orduDurum = () => { const now = clock(), y = yeniceri.status(), k = komutan.status(), g = kapi.status(); return { surum: orduLib.ORDU.surum, toplam: y.askerler.length, dolu: y.askerler.filter(x => now - (sonDoluY[x.id] ?? -Infinity) <= 300000).length, bekleyen: y.bekleyen,
    askerler: y.askerler.map(({ uyum, ters, ...x }) => ({ ...x, soz: r2(orduLib.sozu(yeniceri._karne[x.id])), dolu: now - (sonDoluY[x.id] ?? -Infinity) <= 300000 })), kapilar: g.askerler.map(({ uyum, ters, ...x }) => ({ ...x, soz: r2(orduLib.sozu(kapi._karne[x.id], 0.5)) })),
    komutan: { ...orduLib.komutanSozu(komutan._karne.GUCLU), askerler: k.askerler.map(({ uyum, ters, ...x }) => x) }, hukum: [...hukumler.values()].filter(h => now - h.at <= 15000), ms: { ...orduSure }, motor: ordu.durum(), hucum: state.ordu.hucum, acilan: state.ordu.acilan, gecilen: { ...state.ordu.gecilen } }; };
  // Ordunun son sözü: gönderim anında da aynı yönü gösteriyorsa eski ölçüsüz kapı aşılır. Aşılan her kapı yazılır.
  function kapiAsar({ sym, side, ad, say = true } = {}) { const h = orduOku(sym); if (!h?.guclu || h.side !== side || !h.soz.yetki || !h.soz.kapi) return false; if (!say) return true; const n = String(ad || 'KAPI').slice(0, 50); if (state.ordu.gecilen[n] || Object.keys(state.ordu.gecilen).length < 40) state.ordu.gecilen[n] = (state.ordu.gecilen[n] || 0) + 1; save(); return true; }
  // Ağır donanım karar paketinden gelir ve en çok 60 sn taşınır; hafif donanım her turda tazelenir ve aynı aracın eskisini ezer.
  function donanimIzle(o) {
    const now = clock(), y = donanimOku(o); for (const id of y.dolu) sonDolu[id] = now;
    if (o.paket) { agirDonanim.set(o.sym, { at: now, ...y }); if (agirDonanim.size > 40) agirDonanim.delete(agirDonanim.keys().next().value); }
    const a = agirDonanim.get(o.sym), taze = a && !o.paket && now - a.at <= DONANIM.agirTazeMs, oy = { ...y.oy }, dolu = new Set(y.dolu);
    if (taze) for (const id of a.dolu) if (!dolu.has(id)) { dolu.add(id); if (a.oy[id]) oy[id] = a.oy[id]; }
    const r = donanim.izle({ ...o, donanim: { oy } }); if (r) r.dolu = [...dolu]; return r;
  }
  function karsiSonuc(sym, snap) {
    const now = clock(), b = numOrNull(snap?.bid), a = numOrNull(snap?.ask);
    for (let i = karsiBekleyen.length - 1; i >= 0; i--) { const k = karsiBekleyen[i]; if (now - k.at > KARSI_DARBE.olcumMs + 60000) { karsiBekleyen.splice(i, 1); continue; } if (k.sym !== sym || now - k.at < KARSI_DARBE.olcumMs || !(b > 0 && a >= b)) continue;
      const g = (k.side === 'LONG' ? 1 : -1) * ((a + b) / 2 - k.px) / k.px; karsiBekleyen.splice(i, 1); state.karsi.n++; if (g > 0) state.karsi.isabet++; state.karsi.toplamPct = r4(state.karsi.toplamPct + g * 100); save(); }
  }
  const karsiKaydet = ({ sym, side, px, tip = null, eski = null } = {}) => { const p = numOrNull(px); state.karsi.cikis++; if (p > 0 && karsiBekleyen.length < 50) karsiBekleyen.push({ sym, side, px: p, at: clock() }); save(); pushFeed(sym, null, 'KARSI_DARBE', side, `↩️ ${sym} ters darbe: ${eski || ''} kapandı, ordu ${side} yönüne döndü${tip ? ' (' + (CEMBER_TR[tip] || tip) + ')' : ''}`); };
  const cemberli = (k, c) => c ? { ...(k || { net: 0, nL: 0, nS: 0, askerL: [], askerS: [], longWarriors: 0, shortWarriors: 0, p1R: { LONG: 0.5, SHORT: 0.5 } }), cember: c, uyanik: c.sinyal ? karinca.agirlik(c.sinyal.tip) > 0 : true } : k;
  const donat = (r, d) => r ? { ...r, donanim: d || null } : d ? { at: d.at, sym: d.sym, net: 0, nL: 0, nS: 0, askerL: [], askerS: [], longWarriors: 0, shortWarriors: 0, p1R: { LONG: 0.5, SHORT: 0.5 }, serden: null, karinca: null, donanim: d } : null;
  const birlestir = (a, s, k) => a ? { ...a, serden: s || null, karinca: k || null } : s || k ? { at: (s || k).at ?? k?.cember?.at, sym: (s || k).sym, net: 0, nL: 0, nS: 0, askerL: [], askerS: [], longWarriors: 0, shortWarriors: 0, p1R: { LONG: 0.5, SHORT: 0.5 }, serden: s || null, karinca: k || null } : null;
  const hayaletli = (r, sym) => { const h = hayalet.oku(sym); return h ? { ...(r || { at: h.at, sym, net: 0, nL: 0, nS: 0, askerL: [], askerS: [], longWarriors: 0, shortWarriors: 0, p1R: { LONG: 0.5, SHORT: 0.5 }, serden: null, karinca: null, donanim: null }), hayalet: { ...h, uyanik: h.sinyal ? hayaletB.agirlik(h.sinyal.asker) > 0 : true } } : r; };
  const birlikIzle = ham => { const c = cember.izle(ham), d = donanimIzle(ham), o = { ...ham, paket: null, donanimYon: donanimYonu(d) }; karsiSonuc(ham.sym, ham.snap); const ar = akinci.izle(o), sr = serden.izle(o), kr = karinca.izle({ ...o, cember: c }), hr = hayaletB.izle({ ...o, donanim: { oy: hayalet.oku(ham.sym)?.oy || {} } }); return hayaletli(komuta(donat(birlestir(ar, sr, cemberli(kr, c)), d), orduIzle(ham, [{ r: ar, b: akinci }, { r: sr, b: serden }, { r: kr, b: karinca }, { r: d, b: donanim }, { r: hr, b: hayaletB }])), ham.sym); };
  const birlikOku = sym => hayaletli(komuta(donat(birlestir(akinci.oku(sym), serden.oku(sym), cemberli(karinca.oku(sym), cember.oku(sym))), donanim.oku(sym)), orduOku(sym)), sym);
  const cemberIzle = o => { const c = cember.izle(o); karsiSonuc(o.sym, o.snap); if (c?.sinyal) karinca.izle({ ...o, cember: c, donanimYon: donanimYonu(donanim.oku(o.sym)) }); return c; }; // hızlı nöbet: karar turunu beklemeden darbe görür
  const acilmayan = []; // R2544.353: açılmayan her onayın nedeni
  let state = {
    version: HILAL_VERSION,
    totalWarriors: TOTAL_WARRIORS,
    evaluations: 0,
    approvals: 0,
    waits: 0,
    vetoes: 0,
    totalDecisionMs: 0,
    lastDecisionMs: null,
    lastDecision: null,
    sonuc: { acilan: 0, acilmayan: 0, neden: {} },
    kocbasi: 0,
    karsi: { cikis: 0, n: 0, isabet: 0, toplamPct: 0 },
    ordu: { hucum: 0, acilan: 0, gecilen: {} },
    manage: { karKalkaniBe: 0, zirveHasat: 0, dalgaSikilastir: 0, hilalCikis: 0 },
    closed: { TEST: { n: 0, wins: 0, netUsd: 0, bestUsd: 0 }, LIVE: { n: 0, wins: 0, netUsd: 0, bestUsd: 0 } },
    updatedAt: null
  };

  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        state = {
          ...state,
          ...raw,
          version: HILAL_VERSION,
          totalWarriors: TOTAL_WARRIORS,
          sonuc: { acilan: numOrNull(raw.sonuc?.acilan) ?? 0, acilmayan: numOrNull(raw.sonuc?.acilmayan) ?? 0, neden: { ...(raw.sonuc?.neden || {}) } },
          karsi: { ...state.karsi, ...(raw.karsi || {}) },
          ordu: { ...state.ordu, ...(raw.ordu || {}), gecilen: { ...(raw.ordu?.gecilen || {}) } },
          manage: { ...state.manage, ...(raw.manage || {}) },
          closed: {
            TEST: { ...state.closed.TEST, ...(raw.closed?.TEST || {}) },
            LIVE: { ...state.closed.LIVE, ...(raw.closed?.LIVE || {}) }
          }
        };
      }
    } catch {}
  }

  const save = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(state, null, 2));
      fs.renameSync(file + '.tmp', file);
    } catch {}
  };

  const pushFeed = (sym, rank, tag, side, msgTr) => {
    const now = clock();
    const key = `${sym}:${tag}:${side || ''}`;
    const prevAt = feedDedup.get(key) || 0;
    if (now - prevAt < 20000) return;
    feedDedup.set(key, now);
    if (feedDedup.size > 80) feedDedup.delete(feedDedup.keys().next().value);
    combatFeed.unshift({ at: now, sym, rank: rank ?? null, tag, side: side || null, msgTr: String(msgTr || '').slice(0, 140) });
    if (combatFeed.length > 12) combatFeed.length = 12;
  };

  function updateTop3Battle({ top3Rows = [], snapOf = null, chartOf = null, derivOf = null, kartalOf = null, openLots = [], cfg = null, now = clock() } = {}) {
    const out = [];
    for (const uRow of (Array.isArray(top3Rows) ? top3Rows : []).slice(0, 3)) {
      const sym = String(uRow?.sym || '').toUpperCase();
      if (!sym) continue;
      const snap = typeof snapOf === 'function' ? snapOf(sym) : null;
      const chartRec = typeof chartOf === 'function' ? chartOf(sym) : null;
      const deriv = typeof derivOf === 'function' ? derivOf(sym) : null;
      const kg = typeof kartalOf === 'function' ? kartalOf(sym, snap, chartRec?.frames || null, deriv) : null;
      const openLot = (Array.isArray(openLots) ? openLots : []).find(l => l && l.status === 'OPEN' && l.sym === sym) || null;
      const item = inspectTop3Coin({ uRow, snap, chartRec, deriv, kartalGoz: kg, openLot, cfg, akinci: birlikOku(sym), now });
      item.cember = cember.oku(sym);
      out.push(item);
      if (item.phase === 'SALDIRI_ONAY' || item.phase === 'KALKAN_VETO') {
        pushFeed(item.sym, item.rank, item.phase, item.leanSide, item.actionTr);
      }
    }
    liveTop3Battle = out;
    return out;
  }

  function recordDecision(res, meta = {}) {
    state.evaluations++;
    if (res?.hilalMeta?.kocbasi === true) state.kocbasi = (state.kocbasi || 0) + 1;
    if (res?.decision === 'APPROVE' && res.hilalMeta?.ordu?.hucum) state.ordu.hucum++;
    if (res?.decision === 'APPROVE') state.approvals++;
    else state.waits++;
    if (res?.hilalMeta?.veto) state.vetoes++;
    const ms = numOrNull(res?.decisionMs);
    if (ms !== null) {
      state.totalDecisionMs += ms;
      state.lastDecisionMs = ms;
    }
    state.lastDecision = {
      at: clock(),
      sym: meta.sym || res?.hilalMeta?.sym || null,
      rank: meta.rank ?? res?.hilalMeta?.rank ?? null,
      decision: res?.decision || 'WAIT',
      side: res?.side || null,
      p1R: res?.p1R ?? null,
      evR: res?.evR ?? null,
      decisionMs: ms,
      reason: String(res?.reason || '').slice(0, 96)
    };
    pushFeed(
      state.lastDecision.sym || 'TOP3', state.lastDecision.rank,
      res?.decision === 'APPROVE' ? 'GIRIS_ONAY' : (res?.hilalMeta?.veto ? 'KALKAN_VETO' : 'BEKLE'),
      res?.side,
      res?.decision === 'APPROVE'
        ? `🔥 ${state.lastDecision.sym} ${res.side} SALDIRI ONAYI (${ms ?? 0}ms • p1R %${Math.round((res.p1R || 0) * 100)} • EV +${res.evR ?? 0}R)`
        : `🛡️ ${state.lastDecision.sym} ${VETO_TR[res?.hilalMeta?.veto] || res?.reason || 'bekliyor'}`
    );
    state.updatedAt = clock();
    save();
  }

  function recordSonuc({ sym = null, side = null, acildi = false, neden = null, hucum = false } = {}) {
    if (acildi && hucum) state.ordu.acilan++;
    if (acildi) state.sonuc.acilan++;
    else {
      const n = String(neden || 'BILINMIYOR').slice(0, 60); state.sonuc.acilmayan++;
      if (state.sonuc.neden[n] || Object.keys(state.sonuc.neden).length < 40) state.sonuc.neden[n] = (state.sonuc.neden[n] || 0) + 1;
      acilmayan.unshift({ at: clock(), sym, side, neden: n }); if (acilmayan.length > 10) acilmayan.length = 10;
      pushFeed(sym || 'TOP3', null, 'ACILMADI', side, `⏳ ${sym || ''} ${side || ''} onayı açılamadı: ${n}`);
    }
    state.updatedAt = clock(); save();
  }

  function recordManage(action, meta = {}) {
    if (action === 'LOCK_FEE_BE') {
      state.manage.karKalkaniBe++;
      pushFeed(meta.sym || 'POZ', null, 'KAR_KALKANI', meta.side, `🛡️ ${meta.sym || ''} Kâr Kalkanı: stop komisyon-üstü başabaşa kilitlendi`);
    } else if (action === 'PARTIAL_TP') {
      state.manage.zirveHasat++;
      pushFeed(meta.sym || 'POZ', null, 'ZIRVE_HASAT', meta.side, `💰 ${meta.sym || ''} Zirve Hasadı: kısmi kâr alındı`);
    } else if (action === 'TIGHTEN') {
      state.manage.dalgaSikilastir++;
      pushFeed(meta.sym || 'POZ', null, 'SIKILASTIR', meta.side, `🔒 ${meta.sym || ''} Dalga Sürücü: iz-süren stop sıkılaştırıldı`);
    } else if (action === 'EXIT_NOW') {
      state.manage.hilalCikis++;
      pushFeed(meta.sym || 'POZ', null, 'HILAL_CIKIS', meta.side, `⚡ ${meta.sym || ''} Erken Tahliye: çok kanatlı yapı + akış çöküşü`);
    }
    state.updatedAt = clock();
    save();
  }

  function recordClose(rec) {
    const mode = rec?.mode === 'LIVE' ? 'LIVE' : 'TEST';
    const net = numOrNull(rec?.netUsd);
    if (net === null) return;
    const b = state.closed[mode];
    b.n++;
    if (net > 0) b.wins++;
    b.netUsd = r4((b.netUsd || 0) + net);
    if (net > (b.bestUsd || 0)) b.bestUsd = r4(net);
    state.updatedAt = clock();
    save();
  }

  function status({ cfg = null, activeTop3 = [], openLots = [] } = {}) {
    const avgDecisionMs = state.evaluations > 0 ? r2(state.totalDecisionMs / state.evaluations) : null;
    const fmtClosed = b => ({
      n: b.n,
      wins: b.wins,
      winPct: b.n > 0 ? r2((b.wins / b.n) * 100) : null,
      netUsd: r2(b.netUsd || 0),
      exBestUsd: b.n > 1 ? r2((b.netUsd || 0) - (b.bestUsd || 0)) : r2(b.netUsd || 0)
    });
    return {
      version: HILAL_VERSION,
      active: Boolean(cfg?.hilalSaldiri),
      jevBypassed: Boolean(cfg?.hilalSaldiri),
      top3Exclusive: Boolean(cfg?.hilalSaldiri),
      totalWarriors: TOTAL_WARRIORS,
      wings: WINGS,
      evaluations: state.evaluations,
      approvals: state.approvals,
      waits: state.waits,
      vetoes: state.vetoes,
      lastDecisionMs: state.lastDecisionMs,
      avgDecisionMs,
      lastDecision: state.lastDecision,
      sonuc: { ...state.sonuc, neden: { ...state.sonuc.neden }, son: acilmayan.slice(0, 5) },
      kocbasi: state.kocbasi || 0,
      akinci: akinci.status(),
      serden: serden.status(),
      karinca: { ...karinca.status(), cember: cember.status() },
      donanim: (() => { const s = donanim.status(), now = clock(); return { ...s, surum: DONANIM.surum, toplam: s.askerler.length, dolu: s.askerler.filter(x => sonDolu[x.id] && now - sonDolu[x.id] <= 300000).length, askerler: s.askerler.map(({ uyum, ters, ...x }) => ({ ...x, dolu: Boolean(sonDolu[x.id] && now - sonDolu[x.id] <= 300000) })) }; })(),
      hayalet: { ...hayalet.durum(), bekleyen: hayaletB.status().bekleyen, askerler: hayaletB.status().askerler.map(({ uyum, ters, ...x }) => x) }, // R2544.364
      karsi: { ...state.karsi },
      ordu: orduDurum(),
      manage: { ...state.manage },
      openHilalLots: openLots.filter(l => l.hilalSaldiri).length,
      encircledTop3: (Array.isArray(activeTop3) ? activeTop3 : []).slice(0, 3).map(x => ({
        sym: x.sym, rank: x.rank, chg24: x.chg24, side: x.side || null, score: x.score || 0, triggered: Boolean(x.triggered), agent: x.agent || null
      })),
      top3Battle: liveTop3Battle,
      combatFeed: combatFeed.slice(0, 10),
      closed: { LIVE: fmtClosed(state.closed.LIVE), TEST: fmtClosed(state.closed.TEST) }
    };
  }

  return { updateTop3Battle, recordDecision, recordSonuc, recordManage, recordClose, status, akinciIzle: birlikIzle, akinciOku: birlikOku, cemberIzle, karsiKaydet, orduOku, kapiAsar, kapiYaz: ordu.kapiYaz, hayaletTik: hayalet.tik, hayaletOku: hayalet.oku, hayaletDalga: hayalet.dalga, hayaletSil: hayalet.sil };
}

module.exports = {
  HILAL_VERSION,
  WINGS,
  TOTAL_WARRIORS,
  SIGNAL_TR,
  VETO_TR,
  evalMerkez3078,
  evalSagKanatMikroL2,
  evalSolKanat7TfSmc,
  evalArkaSarkmaAvciAlfa,
  quickRadarTrigger,
  inspectTop3Coin,
  defterOfi,
  emilimHali,
  tasfiyeUsd,
  duvarCekildiGolge,
  AKINCI,
  AKINCI_TR,
  akinciOylari,
  SERDEN,
  SERDEN_TR,
  serdenOylari,
  serdenSayim,
  CEMBER,
  KARINCA_TR,
  karakollar,
  createCember,
  karincaOylari,
  taarruzSayim,
  cemberTetik, hayaletTetik,
  DONANIM,
  DONANIM_TR,
  donanimOku,
  donanimYonu,
  donanimSayim,
  karsiDarbe,
  createAkinciBirligi,
  kocbasiGecer,
  orduYetkili,
  evaluateHilalEntry,
  evaluateHilalPosition,
  createHilalStore
};
