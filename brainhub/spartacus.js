'use strict';
// R2544.217 SPARTACUS STRATEJİSİ — Tek Ana Beyin & Birleşik Strateji (kullanıcı 01.12 21:40).
// Adli otopsi bulgularını (01.12 163 CANLI işlem −47,03 $) doğrudan kökünden çözer:
//   1. Gizli piyasa kayması (119 işlemde −16,58 $; avgPrice=0 → eski fiyattan yanlış stop/kâr hesabı) -> gerçek dolum doğrulaması + SMART_LIMIT (maker) + likidite/spread kalkanı (<= 8 bps, >= 15M $ hacim).
//   2. Taker ücreti + ince 10 sn gürültüsü (−22,71 $ ücret; toplam sürtünme −0,28 $/işlem) -> 5m/15m yapısal kurulumlar (stop >= %0,55, hedef >= 2R; 10 sn gürültüsü yok).
//   3. Parçalanmış adalar -> 9TF SMC (engine.js) + Fibo (fibo-zones.js) + Grafik Okuma (chart-readout.js) + Mikroyapı + 24s Likidasyon + Goxel 9-Ekran + Ücretsiz Kurul + Temizlenmiş GitHub Bilgi + Kalıcı Birleşik Otopsi Beyni + JEV Son Karar TEK makinede birleşir.
//   4. Çift yönlü (LONG + SHORT), kullanıcının kendi marj ve kaldıracı (sabit kural 1-2; tasfiye her zaman stoptan sonra), zorunlu 60 sn kesmesi yok: başa baş + iz süren stop + JEV HOLD/TIGHTEN/PARTIAL_TP/EXIT_NOW.
//   5. TEST = CANLI (aynı kod yolu); TEST ve CANLI anahtarları varsayılan KAPALI (karar kullanıcıda).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const engine = require('./engine'), chartReadoutLib = require('./chart-readout'), fiboLib = require('./fibo-zones');
const { safeLeverage, filtersOf } = require('./anlik-yurutucu');
const top3Lib = require('./top3-hunter');

const SPARTACUS_VERSION = 'R2544.220-SPARTACUS';
const DEFAULT_CFG = {
  enabled: true,
  test: false,
  live: false,
  longEnabled: true,
  shortEnabled: true,
  jevEnabled: true,
  committeeEnabled: true,
  marginQuote: 15,
  leverage: 10,
  maxPositions: 2,
  entryMode: 'SMART_LIMIT', // SMART_LIMIT (maker limit + 25s TTL) veya MARKET
  maxSpreadBps: 8,
  minQuoteVolume: 15e6,
  minStopPct: 0.0055,
  maxStopPct: 0.035,
  minRR: 2.0,
  scanEverySec: 45,
  manageEverySec: 15,
  cooldownMin: 15
};
const TRAIL = { beAtR: 0.8, beFeeBuf: 0.0015, trailStartR: 1.5, trailGapR: 0.6, tightAtR: 2.5, tightGapR: 0.4, jevTightGapR: 0.3, minStepR: 0.15, curRoomPct: 0.0006, moveCoolMs: 3000, partialFrac: 0.4 };
const SETUP_TYPES = ['SWEEP_RECLAIM', 'FIBO_OTE_PULLBACK', 'OB_FVG_FORMATION', 'SQUEEZE_EXPANSION'];
const STUB_RE = /no information|do not contain information|does not contain|cannot be verified from|no closed-candle formation data|no verifiable/i;

const finite = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const r4 = v => Number.isFinite(Number(v)) ? Number(Number(v).toFixed(4)) : null;
const r2 = v => Number.isFinite(Number(v)) ? Number(Number(v).toFixed(2)) : null;
const rPx = v => { const n = finite(v); if (n === null) return null; const a = Math.abs(n); return Number(n.toFixed(a > 0 && a < 0.1 ? 6 : a < 10 ? 4 : 2)); };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const floorStep = (v, s) => (v > 0 && s > 0 ? Number((Math.floor(v / s + 1e-10) * s).toPrecision(15)) : null);
const tickPx = (v, t, mode) => { if (!(v > 0 && t > 0)) return null; const q = mode === 'down' ? Math.floor(v / t + 1e-10) : Math.ceil(v / t - 1e-10); return Number((q * t).toPrecision(15)); };
const median = arr => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function cfgFile(root) { return path.join(root, 'config', 'spartacus.json'); }
function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: c.enabled !== false,
    test: c.test === true,
    live: c.live === true,
    longEnabled: c.longEnabled !== false,
    shortEnabled: c.shortEnabled !== false,
    jevEnabled: c.jevEnabled !== false,
    committeeEnabled: c.committeeEnabled !== false,
    marginQuote: clamp(finite(c.marginQuote) ?? DEFAULT_CFG.marginQuote, 1, 100000),
    leverage: Math.round(clamp(finite(c.leverage) ?? DEFAULT_CFG.leverage, 1, 50)),
    maxPositions: Math.round(clamp(finite(c.maxPositions) ?? DEFAULT_CFG.maxPositions, 1, 20)),
    entryMode: c.entryMode === 'MARKET' ? 'MARKET' : 'SMART_LIMIT',
    maxSpreadBps: clamp(finite(c.maxSpreadBps) ?? DEFAULT_CFG.maxSpreadBps, 2, 25),
    minQuoteVolume: clamp(finite(c.minQuoteVolume) ?? DEFAULT_CFG.minQuoteVolume, 1e6, 5e8),
    minStopPct: clamp(finite(c.minStopPct) ?? DEFAULT_CFG.minStopPct, 0.003, 0.02),
    maxStopPct: clamp(finite(c.maxStopPct) ?? DEFAULT_CFG.maxStopPct, 0.01, 0.06),
    minRR: clamp(finite(c.minRR) ?? DEFAULT_CFG.minRR, 1.5, 5),
    scanEverySec: Math.round(clamp(finite(c.scanEverySec) ?? DEFAULT_CFG.scanEverySec, 15, 300)),
    manageEverySec: Math.round(clamp(finite(c.manageEverySec) ?? DEFAULT_CFG.manageEverySec, 5, 60)),
    cooldownMin: Math.round(clamp(finite(c.cooldownMin) ?? DEFAULT_CFG.cooldownMin, 1, 120))
  };
}
function readConfig(root) {
  try { return normalizeConfig(JSON.parse(fs.readFileSync(cfgFile(root), 'utf8').replace(/^\uFEFF/, ''))); } catch { return { ...DEFAULT_CFG }; }
}
function writeConfig(root, patch = {}) {
  const next = normalizeConfig({ ...readConfig(root), ...(patch && typeof patch === 'object' ? patch : {}) });
  const f = cfgFile(root); fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
  return next;
}

// ÇARK 6 — Temizlenmiş GitHub Bilgi Süzgeci: jev-knowledge.json içindeki boş "bilgi yok" kırıntılarını eler,
// yalnız doğrulanmış gerçek kuralları beyne ve JEV paketine taşır.
function loadCleanKnowledge(dataDir) {
  if (!dataDir) return { total: 0, usable: 0, filteredStubs: 0, entries: [] };
  const f = path.join(dataDir, 'jev-knowledge.json');
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.entries) ? raw.entries : (Array.isArray(raw?.items) ? raw.items : []));
    const usable = [];
    for (const it of list) {
      const text = String(it?.summary || it?.rule || it?.content || it?.notes || '').trim();
      const title = String(it?.title || it?.topic || it?.pattern || it?.id || '').trim();
      if (!title || text.length < 24 || STUB_RE.test(text)) continue;
      usable.push({ topic: title.slice(0, 60), rule: text.slice(0, 220), source: String(it?.source || it?.repo || 'github').slice(0, 60) });
    }
    return { total: list.length, usable: usable.length, filteredStubs: list.length - usable.length, entries: usable };
  } catch { return { total: 0, usable: 0, filteredStubs: 0, entries: [] }; }
}

// ÇARK 1 — Likidite & Spread Kalkanı: ince coinleri ve yüksek spread'i girişten önce reddeder
// R2544.219 FIX: bookTicker yalnız 1. kademe (tek tik) miktarını verir; 0.5-2 bps sıkı spreadli likit altcoinlerde
// 1. tikte 15-140 $ olması normaldir (ilk 5 tikte 10k+ $ vardır). Yalnız gerçekten ölü tahtayı (<5 $ veya geniş spreadde <25 $) engelle.
function liquidityCheck({ bid, ask, bq = null, aq = null, quoteVolume = null, notional = 150, cfg = DEFAULT_CFG } = {}) {
  if (!(bid > 0 && ask > 0 && ask >= bid)) return { ok: false, reason: 'SPARTACUS_BOOK_MISSING', spreadBps: null };
  const spreadBps = r4(((ask - bid) / ((bid + ask) / 2)) * 1e4);
  if (spreadBps > cfg.maxSpreadBps) return { ok: false, reason: 'SPARTACUS_SPREAD_TOO_WIDE', spreadBps };
  if (quoteVolume !== null && quoteVolume < cfg.minQuoteVolume) return { ok: false, reason: 'SPARTACUS_LOW_VOLUME', spreadBps, quoteVolume };
  const topUsd = (bq > 0 && aq > 0) ? Math.min(bq * bid, aq * ask) : null;
  const minTopUsd = spreadBps <= 4 ? 5 : 25;
  if (topUsd !== null && topUsd < minTopUsd) return { ok: false, reason: 'SPARTACUS_THIN_BOOK', spreadBps, topUsd: r2(topUsd) };
  return { ok: true, spreadBps, topUsd: topUsd !== null ? r2(topUsd) : null };
}

// ÇARK 2 — 9 Zaman Dilimi Yapı + SMC + Fibo + Grafik Okuma (LONG ve SHORT tam simetrik!)
function normCandles(v) {
  if (!v) return null;
  if (Array.isArray(v)) {
    if (!v.length) return [];
    if (Array.isArray(v[0])) { try { return engine.parseKlines(v, Date.now()); } catch { return null; } }
    return v;
  }
  if (Array.isArray(v.candles)) return v.candles;
  return null;
}
// R2544.220 İNSAN GÖZÜ GRAFİK OKUMA ÖZETİ: tüm formasyonlar, Order Bloklar ({bullish,bearish} + dizi), FVG CE50 (15m+5m),
// Fibo OTE (fibo-zones top/bottom/ote + smcContext dealingRange/oteReference/fibLevels), onaylı trend çizgileri (upSupport/downResistance) ve likidite havuzları
function extractHumanChart(analyzed, fibo, px) {
  const a15 = analyzed?.['15m'] || {}, a5 = analyzed?.['5m'] || {}, a1h = analyzed?.['1h'] || {};
  const patList = (arr, tf) => (Array.isArray(arr) ? arr : []).filter(p => p && (p.name || p.type || p.pattern)).slice(0, 4).map(p => ({
    tf,
    name: String(p.name || p.type || p.pattern),
    side: p.side || p.direction || null,
    status: p.status || p.state || null
  }));
  const formations = [...patList(a15.patterns, '15m'), ...patList(a5.patterns, '5m'), ...patList(a1h.patterns, '1h')].slice(0, 6);

  // engine.js orderBlocks = { bullish:[...], bearish:[...] } (dizi gelirse onu da destekle)
  const flattenObs = (raw, tf) => {
    const arr = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [...(Array.isArray(raw.bullish) ? raw.bullish : []), ...(Array.isArray(raw.bearish) ? raw.bearish : [])] : []);
    return arr.map(o => {
      if (!o || typeof o !== 'object') return null;
      const lo = finite(o.low ?? o.bottom), hi = finite(o.high ?? o.top);
      if (!(lo > 0 && hi > 0)) return null;
      const low = Math.min(lo, hi), high = Math.max(lo, hi);
      const broken = o.broken === true;
      const mid = (low + high) / 2;
      return {
        tf,
        side: String(o.side || o.type || '').toUpperCase().includes('BEAR') ? 'BEAR' : 'BULL',
        low: rPx(low), high: rPx(high),
        state: String(o.state || (broken ? (o.breaker ? 'BROKEN' : 'RECLAIMED') : (o.mitigated ? 'MITIGATED' : 'FRESH'))),
        broken,
        breaker: o.breaker === true,
        near: !broken && px > 0 && px >= low * 0.994 && px <= high * 1.006,
        distancePct: px > 0 ? r2(((px - mid) / px) * 100) : null
      };
    }).filter(Boolean);
  };
  const obSeen = new Set();
  const orderBlocks = [...flattenObs(a15.orderBlocks, '15m'), ...flattenObs(a5.orderBlocks, '5m')]
    .filter(o => { const k = `${o.tf}:${o.side}:${o.low}:${o.high}`; if (obSeen.has(k)) return false; obSeen.add(k); return true; })
    .sort((a, b) => Number(a.broken) - Number(b.broken) || Math.abs(a.distancePct ?? 999) - Math.abs(b.distancePct ?? 999))
    .slice(0, 6);

  // 15m + 5m açık FVG'leri birlikte oku (15m boş olsa bile 5m FVG kaybolmaz)
  const mapFvg = (arr, tf) => (Array.isArray(arr) ? arr : []).map(g => {
    if (!g || typeof g !== 'object') return null;
    const lo = finite(g.low ?? g.bottom), hi = finite(g.high ?? g.top);
    if (!(lo > 0 && hi > 0)) return null;
    const low = Math.min(lo, hi), high = Math.max(lo, hi);
    return {
      tf,
      side: String(g.side || g.direction || '').toUpperCase().includes('BEAR') ? 'BEAR' : 'BULL',
      low: rPx(low), high: rPx(high), ce50: rPx(g.ce50 ?? ((low + high) / 2)),
      near: px > 0 && px >= low * 0.994 && px <= high * 1.006
    };
  }).filter(Boolean);
  const fvg = [...mapFvg(a15.recentFairValueGaps, '15m'), ...mapFvg(a5.recentFairValueGaps, '5m')].slice(0, 4);

  // fibo-zones.js: { side, top, bottom, equilibrium, ote:{from,to}, state } + engine.js smcContext.dealingRange & oteReference
  const smc15 = a15.smcContext || {};
  const dr15 = smc15.dealingRange || {};
  const oteRef = smc15.oteReference || {};
  const fibZones = (Array.isArray(fibo?.zones) ? fibo.zones : []).slice(-4).map(z => {
    if (!z || typeof z !== 'object') return null;
    const zLo = finite(z.bottom ?? z.low), zHi = finite(z.top ?? z.high);
    if (!(zLo > 0 && zHi > 0)) return null;
    const low = Math.min(zLo, zHi), high = Math.max(zLo, zHi);
    const o1 = finite(z.ote?.from), o2 = finite(z.ote?.to);
    const oteLow = (o1 > 0 && o2 > 0) ? Math.min(o1, o2) : null;
    const oteHigh = (o1 > 0 && o2 > 0) ? Math.max(o1, o2) : null;
    const state = z.state ? String(z.state).toUpperCase() : null;
    const active = !state || state === 'WAITING' || state === 'OPEN';
    const inZone = active && px > 0 && px >= low * 0.998 && px <= high * 1.002;
    const inOteBand = active && oteLow !== null && oteHigh !== null && px > 0 && px >= oteLow * 0.998 && px <= oteHigh * 1.002;
    return {
      side: z.side || z.kind || null,
      low: rPx(low), high: rPx(high), eq: rPx(z.equilibrium),
      oteLow: rPx(oteLow), oteHigh: rPx(oteHigh),
      state, inZone, inOte: inOteBand
    };
  }).filter(Boolean);
  const lOteLo = finite(oteRef.longDiscountZone?.low), lOteHi = finite(oteRef.longDiscountZone?.high);
  const sOteLo = finite(oteRef.shortPremiumZone?.low), sOteHi = finite(oteRef.shortPremiumZone?.high);
  const inLongOte = (lOteLo > 0 && lOteHi > 0 && px >= lOteLo * 0.998 && px <= lOteHi * 1.002) || fibZones.some(z => z.side === 'LONG' && (z.inOte || z.inZone));
  const inShortOte = (sOteLo > 0 && sOteHi > 0 && px >= sOteLo * 0.998 && px <= sOteHi * 1.002) || fibZones.some(z => z.side === 'SHORT' && (z.inOte || z.inZone));
  const fibRet = smc15.fibLevels?.retracement || {};

  // engine.js swingStructure.trendLines = { upSupport, downResistance } (projected: { index, price, at }, active: boolean)
  const trendLines = [];
  const addTl = (tf, tlObj) => {
    if (!tlObj || typeof tlObj !== 'object') return;
    for (const k of ['upSupport', 'downResistance', 'support', 'resistance', 'bull', 'bear']) {
      const t = tlObj[k];
      if (!t || typeof t !== 'object') continue;
      const price = finite(t.projected?.price ?? t.currentPrice ?? t.price ?? t.projected);
      if (!(price > 0)) continue;
      const active = t.active !== undefined ? t.active === true : t.broken !== true;
      trendLines.push({
        tf,
        kind: String(t.kind || k),
        price: rPx(price),
        active,
        broken: !active,
        distancePct: px > 0 ? r2(((px - price) / px) * 100) : null
      });
    }
  };
  addTl('15m', a15.swingStructure?.trendLines);
  addTl('5m', a5.swingStructure?.trendLines);
  addTl('1h', a1h.swingStructure?.trendLines);
  trendLines.sort((a, b) => Number(b.active) - Number(a.active) || Math.abs(a.distancePct ?? 999) - Math.abs(b.distancePct ?? 999));

  const liq15 = a15.liquidity || {};
  const ro15 = a15.readout || {}, ro5 = a5.readout || {};
  const st15 = ro15.stretch || {}, st5 = ro5.stretch || {};
  const poolsOf = ro => {
    const p = ro?.pools || {};
    const fmt = arr => (Array.isArray(arr) ? arr : []).slice(0, 2).map(x => ({
      price: rPx(x.price), touches: x.touches ?? null, status: x.status || 'UNSWEPT', distAtr: r2(x.distAtr)
    }));
    return { buySide: fmt(p.buySide), sellSide: fmt(p.sellSide) };
  };
  const pools15 = poolsOf(ro15), pools5 = poolsOf(ro5);
  const candleDig = c => c && typeof c === 'object' ? {
    dir: c.direction || null, bodyPct: r2(c.bodyPct), upperWickPct: r2(c.upperWickPct), lowerWickPct: r2(c.lowerWickPct), rangeAtr: r2(c.rangeAtr)
  } : null;
  const boEvs = [
    ...(Array.isArray(a5.breakoutEvidence?.events) ? a5.breakoutEvidence.events.slice(-2).map(e => ({ tf: '5m', type: e.type || e.outcome || null, direction: e.direction || e.side || null, level: rPx(e.level), source: e.source || null, barsAgo: e.barsAgo ?? null, stillInside: e.stillInside === true })) : []),
    ...(Array.isArray(a15.breakoutEvidence?.events) ? a15.breakoutEvidence.events.slice(-2).map(e => ({ tf: '15m', type: e.type || e.outcome || null, direction: e.direction || e.side || null, level: rPx(e.level), source: e.source || null, barsAgo: e.barsAgo ?? null, stillInside: e.stillInside === true })) : [])
  ].slice(-3);

  return {
    formations,
    orderBlocks,
    fvg,
    fiboOte: {
      zone: dr15.zone || smc15.zone || st15.zone || null,
      bandZone: dr15.bandZone || null,
      positionPct: r2(dr15.positionPct ?? st15.rangePosPct),
      inOte: smc15.inOte === true || inLongOte || inShortOte || fibZones.some(z => z.inZone || z.inOte),
      inLongOte,
      inShortOte,
      zones: fibZones,
      dealingHigh: rPx(dr15.high),
      dealingLow: rPx(dr15.low),
      equilibrium: rPx(dr15.equilibrium),
      fib618: rPx(fibRet['0.618']),
      fib705: rPx(fibRet['0.705']),
      fib786: rPx(fibRet['0.786'])
    },
    trendLines: trendLines.slice(0, 4),
    moneyZones: {
      rangeZone: dr15.zone || st15.zone || null,
      rangePosPct: r2(dr15.positionPct ?? st15.rangePosPct),
      prior20High: rPx(a15.prior20High),
      prior20Low: rPx(a15.prior20Low),
      avwapLow: rPx(st15.avwapLow?.price ?? st5.avwapLow?.price),
      avwapHigh: rPx(st15.avwapHigh?.price ?? st5.avwapHigh?.price),
      ema20Atr: r2(st15.ema20Atr ?? st5.ema20Atr),
      effort: ro15.effort?.state || ro5.effort?.state || 'NONE',
      rsiDiv: ro15.effort?.divergence || ro5.effort?.divergence || null,
      pools: pools15.buySide.length || pools15.sellSide.length ? pools15 : pools5
    },
    wicksAndTraps: {
      m5Candle: candleDig(a5.candle),
      m15Candle: candleDig(a15.candle),
      breakoutTraps: boEvs
    },
    liquidity: {
      equalHigh: rPx(liq15.equalHigh?.price), equalLow: rPx(liq15.equalLow?.price),
      buySide: rPx(a15.buySideLiquidity), sellSide: rPx(a15.sellSideLiquidity),
      lastSweep: liq15.lastSweep || a5.liquidity?.lastSweep || null
    },
    bos: {
      m5: a5.breakOfStructure || a5.swingStructure?.event || null,
      m15: a15.breakOfStructure || a15.swingStructure?.event || null,
      h1: a1h.breakOfStructure || a1h.swingStructure?.event || null
    },
    swingState: {
      m5: a5.swingStructure?.state || null,
      m15: a15.swingStructure?.state || null,
      h1: a1h.swingStructure?.state || null
    },
    squeeze: String(ro5.squeeze?.state || ro15.squeeze?.state || 'OFF').toUpperCase(),
    stretch: String(st5.state || st15.state || 'NORMAL').toUpperCase()
  };
}

function evaluateCandidate({ sym, frames, ticker = null, cfg = DEFAULT_CFG } = {}) {
  const k5 = normCandles(frames?.['5m']), k15 = normCandles(frames?.['15m']), k1h = normCandles(frames?.['1h']), k4h = normCandles(frames?.['4h']);
  if (!sym || !Array.isArray(k5) || k5.length < 25 || !Array.isArray(k15) || k15.length < 25) {
    return { ok: false, reason: 'SPARTACUS_FRAMES_INSUFFICIENT' };
  }
  const analyzed = {};
  for (const [tf, arr] of [['5m', k5], ['15m', k15], ['1h', k1h], ['4h', k4h]]) {
    if (Array.isArray(arr) && arr.length >= 20) { try { analyzed[tf] = engine.structure(arr, tf); } catch {} }
  }
  const last5 = k5[k5.length - 1], prev5 = k5[k5.length - 2];
  const px = finite(ticker?.lastPrice) || finite(last5?.close);
  if (!(px > 0)) return { ok: false, reason: 'SPARTACUS_PRICE_INVALID' };

  const trendOf = (tf, arr) => {
    const a = analyzed?.[tf];
    const b = String(a?.trend || a?.smcContext?.bias || a?.structure?.bias || '').toUpperCase();
    if (b.includes('BULL') || b.includes('UP')) return 'BULLISH';
    if (b.includes('BEAR') || b.includes('DOWN')) return 'BEARISH';
    if (Array.isArray(arr) && arr.length >= 10) {
      const a0 = arr[arr.length - 10].close, a1 = arr[arr.length - 1].close;
      if (a1 > a0 * 1.004) return 'BULLISH'; if (a1 < a0 * 0.996) return 'BEARISH';
    }
    return 'NEUTRAL';
  };
  const bias = { m5: trendOf('5m', k5), m15: trendOf('15m', k15), h1: trendOf('1h', k1h), h4: trendOf('4h', k4h) };
  const fibo = (() => { try { return fiboLib.fiboZones(k15); } catch { return null; } })();
  const rsi15 = (() => { try { const r = engine.rsi(k15.map(c => c.close), 14); return finite(Array.isArray(r) ? r[r.length - 1] : r); } catch { return null; } })();
  const atr5 = (() => { try { const a = fiboLib.atrSeries(k5, 14); return finite(a[a.length - 1]); } catch { return null; } })();
  const atrPct = atr5 && px > 0 ? atr5 / px : 0.004;
  const ro5 = analyzed?.['5m']?.readout || (() => { try { return chartReadoutLib.chartReadout(k5, atr5 || px * 0.004, engine.pivots(k5), '5m'); } catch { return null; } })();
  const humanChart = extractHumanChart(analyzed, fibo, px);

  // Her iki yönü bağımsız değerlendir (LONG + SHORT simetrik; kovalama yok)
  const candidates = [];
  for (const side of ['LONG', 'SHORT']) {
    if (side === 'LONG' && !cfg.longEnabled) continue;
    if (side === 'SHORT' && !cfg.shortEnabled) continue;
    const L = side === 'LONG';
    const ro = ro5;
    const cg = (() => { try { return chartReadoutLib.locationChaseGate({ side, frames: analyzed, price: px }); } catch { return null; } })();
    const chase = cg?.ok === false ? 'HIGH' : String(ro?.stretch?.chaseRisk?.[side] || '').toUpperCase();
    const stretchState = String(ro?.stretch?.state || '').toUpperCase();
    // Kovalama kalkanı: aşırı uzamış harekette kovalama yapılmaz
    if (chase === 'HIGH' || stretchState === 'EXTREME') continue;
    if (L && rsi15 !== null && rsi15 >= 78) continue;
    if (!L && rsi15 !== null && rsi15 <= 22) continue;
    // Büyük zaman dilimi (1h + 4h) İKİSİ BİRDEN sert karşıysa ters yönde girme
    const hardAgainst = L ? (bias.h1 === 'BEARISH' && bias.h4 === 'BEARISH') : (bias.h1 === 'BULLISH' && bias.h4 === 'BULLISH');

    // Yapısal salınım (son 12 adet 5m mumu)
    const win12 = k5.slice(-12);
    const swingLo = Math.min(...win12.map(c => c.low)), swingHi = Math.max(...win12.map(c => c.high));
    const prevLo = Math.min(...k5.slice(-14, -2).map(c => c.low)), prevHi = Math.max(...k5.slice(-14, -2).map(c => c.high));

    // Kurulum 1: SWEEP_RECLAIM — likidite süpürüldü ve geri alındı (fitil + likidite havuzu teyidi)
    const poolSide = L ? (ro?.pools?.sellSide || []) : (ro?.pools?.buySide || []);
    const poolSwept = poolSide.some(p => p && p.status === 'SWEPT_RECLAIMED' && (p.barsAgo ?? 99) <= 4);
    const liqState = poolSwept ? 'SWEPT_RECLAIMED' : (humanChart.liquidity?.lastSweep || 'NONE');
    const wickSweep = L
      ? ((prev5.low < prevLo || last5.low < prevLo) && last5.close > prevLo && last5.close > last5.open)
      : ((prev5.high > prevHi || last5.high > prevHi) && last5.close < prevHi && last5.close < last5.open);
    const sweepHit = wickSweep || (poolSwept && (L ? last5.close > last5.open : last5.close < last5.open));

    // Kurulum 2: FIBO_OTE_PULLBACK — 15m/1h yönünde Fibo/FVG/OB geri çekilme + 5m teyit
    const htfAlign = L ? (bias.m15 === 'BULLISH' || bias.h1 === 'BULLISH') : (bias.m15 === 'BEARISH' || bias.h1 === 'BEARISH');
    const drZone = humanChart.fiboOte.zone;
    const inOte = L ? (humanChart.fiboOte.inLongOte === true) : (humanChart.fiboOte.inShortOte === true);
    const inZone = inOte || (L ? (drZone === 'DISCOUNT' || drZone === 'BELOW_RANGE_EXTENSION') : (drZone === 'PREMIUM' || drZone === 'ABOVE_RANGE_EXTENSION'));
    const confirm5 = L ? (last5.close > last5.open && last5.close > prev5.close) : (last5.close < last5.open && last5.close < prev5.close);
    const fiboHit = htfAlign && !hardAgainst && inZone && confirm5;

    // Kurulum 3: OB_FVG_FORMATION — Order Block veya FVG CE50 bölgesinde formasyon / BOS teyitli tepki
    const obNear = humanChart.orderBlocks.some(o => o.near && !o.broken && (L ? o.side === 'BULL' : o.side === 'BEAR'));
    const fvgNear = humanChart.fvg.some(g => g.near && (L ? g.side === 'BULL' : g.side === 'BEAR'));
    const tlNear = humanChart.trendLines.some(t => t.active && Math.abs(t.distancePct ?? 99) <= 0.8 && (L ? /SUPPORT|BULL/i.test(t.kind) : /RESIST|BEAR/i.test(t.kind)));
    const formAlign = humanChart.formations.some(f => {
      const sd = String(f.side || '').toUpperCase();
      return L ? (sd.includes('BULL') || sd.includes('LONG') || sd.includes('UP')) : (sd.includes('BEAR') || sd.includes('SHORT') || sd.includes('DOWN'));
    });
    const bosUp = v => v === 'UP' || v === 'BOS_UP' || v === 'CHOCH_UP';
    const bosDn = v => v === 'DOWN' || v === 'BOS_DOWN' || v === 'CHOCH_DOWN';
    const bosAlign = L ? (bosUp(humanChart.bos.m5) || bosUp(humanChart.bos.m15)) : (bosDn(humanChart.bos.m5) || bosDn(humanChart.bos.m15));
    const obFvgHit = !hardAgainst && (obNear || fvgNear || tlNear) && (confirm5 || formAlign || bosAlign);

    // Kurulum 4: SQUEEZE_EXPANSION — sıkışma kırılımı + hacim + yön hizası
    const sqState = String(ro?.squeeze?.state || '').toUpperCase();
    const avgVol = win12.slice(0, -1).reduce((a, c) => a + (finite(c.volume) || 0), 0) / Math.max(1, win12.length - 1);
    const volBurst = avgVol > 0 && (finite(last5.volume) || 0) >= avgVol * 1.4;
    const break5 = L ? (last5.close > Math.max(...win12.slice(-6, -1).map(c => c.high)) && last5.close > last5.open)
      : (last5.close < Math.min(...win12.slice(-6, -1).map(c => c.low)) && last5.close < last5.open);
    const squeezeHit = !hardAgainst && (sqState.startsWith('ON') || sqState === 'EXPANDING') && break5 && volBurst;

    const setup = sweepHit ? 'SWEEP_RECLAIM' : (fiboHit ? 'FIBO_OTE_PULLBACK' : (obFvgHit ? 'OB_FVG_FORMATION' : (squeezeHit ? 'SQUEEZE_EXPANSION' : null)));
    if (!setup) continue;

    // Yapısal stop (salınım ötesi + 0.15% tampon; [minStopPct, maxStopPct] aralığında)
    const rawStopPx = L ? swingLo * 0.9985 : swingHi * 1.0015;
    const rawStopPct = Math.abs(px - rawStopPx) / px;
    const stopPct = clamp(Math.max(rawStopPct, atrPct * 1.5), cfg.minStopPct, cfg.maxStopPct);
    const stopPx = L ? px * (1 - stopPct) : px * (1 + stopPct);
    const targetPct = stopPct * cfg.minRR;
    const targetPx = L ? px * (1 + targetPct) : px * (1 - targetPct);

    // Kaldıraç güvenlik kontrolü: tasfiye her zaman stoptan sonra (sabit kural 2 — kullanıcının seçtiği kaldıraç üst sınır)
    const levSafe = safeLeverage(cfg.leverage, stopPct, Math.max(25, cfg.leverage));
    if (!levSafe) continue;

    // Birleşik puan (sıralama için — karar JEV + kural + Goxel + mikroyapıda)
    let score = 50;
    if (setup === 'SWEEP_RECLAIM') score += 15;
    if (setup === 'FIBO_OTE_PULLBACK') score += 12;
    if (setup === 'OB_FVG_FORMATION') score += 13;
    if (htfAlign) score += 12;
    if (!hardAgainst) score += 8;
    if (inZone) score += 8;
    if (obNear || fvgNear) score += 7;
    if (tlNear) score += 5;
    if (formAlign) score += 6;
    if (volBurst) score += 6;
    if (ro?.displacement?.ok) score += 6;

    candidates.push({
      sym, side, setup, score, px: r4(px), stopPx: r4(stopPx), targetPx: r4(targetPx),
      stopPct: r4(stopPct), targetPct: r4(targetPct), rr: r2(targetPct / stopPct),
      safeLev: levSafe, bias, rsi15: r2(rsi15), atrPct: r4(atrPct),
      tier: ticker?.tier || null, rank: ticker?.rank ?? null,
      humanChart,
      readout: { chase: chase || 'LOW', stretch: stretchState || 'NORMAL', squeeze: sqState || 'OFF', liquidity: liqState || 'NONE' }
    });
  }
  if (!candidates.length) return { ok: false, reason: 'SPARTACUS_NO_SETUP', bias, rsi15: r2(rsi15), humanChart };
  candidates.sort((a, b) => b.score - a.score);
  return { ok: true, best: candidates[0], all: candidates, humanChart };
}

// ÇARK 4 — Birleşik Kalıcı Otopsi Beyni: tüm gerçek/TEST Spartacus derslerini diske yazar,
// yeniden başlatmada asla silinmez; kurulum/yön/coin/kayma karnesi çıkarır ve her kapanışta otopsi yazar.
function createSpartacusBrain({ dataDir = null, clock = () => Date.now() } = {}) {
  const dir = dataDir ? path.join(dataDir, 'spartacus') : null;
  const lessonsFile = dir ? path.join(dir, 'spartacus-lessons.json') : null;
  let lessons = [];
  if (lessonsFile) {
    try { const a = JSON.parse(fs.readFileSync(lessonsFile, 'utf8')); if (Array.isArray(a)) lessons = a.slice(-1000); } catch {}
  }
  function save() {
    if (!lessonsFile) return;
    try { fs.mkdirSync(path.dirname(lessonsFile), { recursive: true }); fs.writeFileSync(lessonsFile + '.tmp', JSON.stringify(lessons)); fs.renameSync(lessonsFile + '.tmp', lessonsFile); } catch {}
  }
  function legacyCounts() {
    if (!dataDir) return { top3: 0, zirve5: 0, anlik: 0 };
    let top3 = 0, zirve5 = 0, anlik = 0;
    try { const t = JSON.parse(fs.readFileSync(path.join(dataDir, 'top3-hunter-state.json'), 'utf8')); top3 = (t.lessons || []).length; zirve5 = (t.z5?.lessons || []).length; } catch {}
    try { const a = JSON.parse(fs.readFileSync(path.join(dataDir, 'anlik', 'anlik-dersler.json'), 'utf8')); anlik = Array.isArray(a) ? a.length : 0; } catch {}
    return { top3, zirve5, anlik };
  }
  function buildAutopsy(rec) {
    const r = finite(rec.rMultiple) ?? 0, mfe = finite(rec.mfeR) ?? 0, slip = finite(rec.slippageBps) ?? 0;
    const verdict = (rec.netUsd || 0) > 0 ? 'WIN' : 'LOSS';
    let diagnosis = 'Normal sonuç';
    if (verdict === 'LOSS' && mfe >= 0.8) diagnosis = `Kârdan zarara döndü (en iyi +${mfe.toFixed(2)}R görüldü; kâr kilidi gecikmiş olabilir)`;
    else if (verdict === 'LOSS' && Math.abs(slip) >= 12) diagnosis = `Giriş kayması yüksek (${slip.toFixed(1)} bps) — likidite/limit eşiği sıkılaştırılmalı`;
    else if (verdict === 'LOSS' && (rec.goxelAgainst || 0) >= 2) diagnosis = `Goxel aleyhteyken girildi (${rec.goxelAgainst} ekran karşı)`;
    else if (verdict === 'LOSS') diagnosis = `Yapısal geçersizlik (${rec.why || 'STOP'}) — ${rec.setup || '?'} ${rec.side}`;
    else if (verdict === 'WIN' && rec.why === 'KAR_STOPU') diagnosis = `Kâr takibi kazandırdı (+${r.toFixed(2)}R, en iyi +${mfe.toFixed(2)}R)`;
    else if (verdict === 'WIN' && rec.why === 'JEV_CIK') diagnosis = `JEV kârda çıkardı (+${r.toFixed(2)}R)`;
    else diagnosis = `Temiz kazanç (${rec.why || 'HEDEF'}, +${r.toFixed(2)}R)`;
    return { verdict, diagnosis, lineTr: `${rec.sym} ${rec.side} (${rec.setup}) ${rec.mode}: ${verdict === 'WIN' ? '+' : ''}${Number(rec.netUsd || 0).toFixed(2)} $ (${r > 0 ? '+' : ''}${r.toFixed(2)}R) • ${diagnosis}` };
  }
  function record(rec) {
    if (!rec || !rec.id || lessons.some(x => x.id === rec.id)) return null;
    const auto = buildAutopsy(rec);
    const row = { ...rec, verdict: auto.verdict, diagnosis: auto.diagnosis, autopsyTr: auto.lineTr, recordedAt: clock() };
    lessons.push(row);
    if (lessons.length > 1000) lessons.splice(0, lessons.length - 1000);
    save();
    return row;
  }
  function statsOf(arr) {
    const n = arr.length; if (!n) return { n: 0, winPct: null, grossUsd: 0, feeUsd: 0, netUsd: 0, sumR: 0, avgR: null, medR: null, exBestUsd: 0, h1Usd: 0, h2Usd: 0, avgSlipBps: null };
    const nets = arr.map(x => Number(x.netUsd) || 0), rs = arr.map(x => finite(x.rMultiple)).filter(v => v !== null);
    const slips = arr.map(x => finite(x.slippageBps)).filter(v => v !== null);
    const sum = a => a.reduce((p, q) => p + q, 0), h = Math.floor(n / 2), best = Math.max(...nets);
    return {
      n, winPct: Math.round(100 * nets.filter(v => v > 0).length / n),
      grossUsd: r2(sum(arr.map(x => Number(x.grossUsd) || 0))), feeUsd: r2(sum(arr.map(x => Number(x.feeUsd) || 0))),
      netUsd: r2(sum(nets)), sumR: r2(sum(rs)), avgR: rs.length ? r4(sum(rs) / rs.length) : null, medR: rs.length ? r4(median(rs)) : null,
      exBestUsd: r2(sum(nets) - Math.max(0, best)), h1Usd: r2(sum(nets.slice(0, h))), h2Usd: r2(sum(nets.slice(h))),
      avgSlipBps: slips.length ? r2(sum(slips) / slips.length) : null
    };
  }
  function digest(mode = null) {
    const arr = mode ? lessons.filter(x => x.mode === mode) : lessons;
    const groupBy = fn => {
      const m = {}; for (const x of arr) { const k = fn(x) || 'DIGER'; (m[k] || (m[k] = [])).push(x); }
      return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, statsOf(v)]));
    };
    return {
      total: statsOf(arr),
      bySide: groupBy(x => x.side),
      bySetup: groupBy(x => x.setup),
      byExit: groupBy(x => x.why),
      recentAutopsies: arr.slice(-10).reverse().map(x => ({ id: x.id, at: x.exitAt, mode: x.mode, sym: x.sym, side: x.side, setup: x.setup, why: x.why, netUsd: x.netUsd, rMultiple: x.rMultiple, slippageBps: x.slippageBps, autopsyTr: x.autopsyTr })),
      legacy: legacyCounts()
    };
  }
  function jevContext(sym, side, setup) {
    const all = digest();
    const coinRows = lessons.filter(x => x.sym === sym).slice(-10);
    const setupRows = lessons.filter(x => x.setup === setup && x.side === side);
    return {
      overall: all.total,
      thisSetupSide: statsOf(setupRows),
      thisCoin: statsOf(coinRows),
      last5: lessons.slice(-5).map(x => ({ sym: x.sym, side: x.side, setup: x.setup, why: x.why, r: x.rMultiple, net: x.netUsd, slipBps: x.slippageBps, diag: x.diagnosis }))
    };
  }
  return { record, digest, jevContext, all: () => lessons, statsOf };
}

// ANA MAKİNE — createSpartacus(): tüm çarkları (Evren + 9TF SMC/Fibo + Mikroyapı/Likidasyon + Goxel + Kurul + GitHub Bilgi + Beyin + JEV + Akıllı Yürütücü) birbirine bağlar.
function createSpartacus({
  root, dataDir = null, transport = null, credentials = () => null, credentialsReady = c => !!c,
  armed = () => false, testMode = () => true, topUp = async () => {}, symbolBusy = () => false,
  fetchFrames = null, fetchBook = null, fetchUniverse = null, goxelCheck = null,
  microstructureOf = null, liquidationsOf = null, derivativesOf = null, warmSymbol = null, committeeVote = null, committeeStatus = null,
  jevEntry = null, jevManage = null, jevStatus = null, balance = () => null,
  journal = () => {}, recordLearning = () => {}, log = () => {}, clock = () => Date.now(), autoTimers = true
} = {}) {
  const dir = dataDir ? path.join(dataDir, 'spartacus') : null;
  if (dir) try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const openFile = dir ? path.join(dir, 'spartacus-open.json') : null;
  let cfg = readConfig(root);
  const brain = createSpartacusBrain({ dataDir, clock });
  const lots = new Map(), inflight = new Set(), cooldown = new Map(), recentDecisions = [];
  let filters = { at: 0, map: null }, hedge = { at: 0, mode: null, v: false };
  let timers = [], scanning = false, managing = false, lastPosCheck = 0, lastError = null;
  let lastUniverse = [], lastChart = null, lastCommittee = null, lastJevVerdict = null;
  let knowledge = loadCleanKnowledge(dataDir);
  const telemetry = {
    startedAt: clock(), scans: 0, lastScanAt: null, lastUniverseCount: 0, setupsFound: 0,
    blocked: {}, jevCalls: 0, jevOk: 0, jevRejects: 0, committeeCalls: 0, goxelChecks: 0,
    stopMoves: 0, partialTps: 0, entriesOpened: 0, makerFills: 0, marketFills: 0
  };
  if (openFile) try { const a = JSON.parse(fs.readFileSync(openFile, 'utf8')); if (Array.isArray(a)) for (const l of a) if (l && l.id && l.sym) lots.set(l.id, { ...l, status: 'OPEN' }); } catch {}
  const saveOpen = () => { if (openFile) try { fs.writeFileSync(openFile + '.tmp', JSON.stringify([...lots.values()])); fs.renameSync(openFile + '.tmp', openFile); } catch {} };
  const modeNow = () => (testMode() ? 'TEST' : 'LIVE');
  const enabledNow = c => (modeNow() === 'TEST' ? c.test : c.live);
  const block = (reason, sym = null, detail = null) => {
    telemetry.blocked[reason] = (telemetry.blocked[reason] || 0) + 1;
    if (sym) pushDecision({ at: clock(), sym, action: 'SKIP', reason, detail });
    return { ok: false, reason };
  };
  const pushDecision = d => { recentDecisions.push(d); while (recentDecisions.length > 30) recentDecisions.shift(); };
  const call = (m, ep, params, signed = true) => transport._fetchJson(m, ep, { params, credentials: credentials(), signed });

  async function symInfo(sym) {
    const now = clock();
    if (!filters.map || now - filters.at > 600e3) {
      const info = await transport._fetchJson('GET', '/fapi/v1/exchangeInfo');
      const m = new Map(); for (const si of Array.isArray(info?.symbols) ? info.symbols : []) m.set(si.symbol, filtersOf(si));
      filters = { at: now, map: m };
    }
    return filters.map.get(sym) || null;
  }
  async function hedgeMode() {
    const now = clock(), mode = modeNow();
    if (hedge.mode !== mode || now - hedge.at > 600e3) {
      const r = await call('GET', '/fapi/v1/positionSide/dual', {});
      hedge = { at: now, mode, v: r?.dualSidePosition === true };
    }
    return hedge.v;
  }
  async function setLeverageSafe(sym, wantLev) {
    for (const lev of [...new Set([wantLev, ...[35, 25, 20, 15, 12, 10, 5, 3, 1].filter(x => x < wantLev)])]) {
      try { const a = await call('POST', '/fapi/v1/leverage', { symbol: sym, leverage: String(lev) }); if (finite(a?.leverage) === lev) return lev; } catch {}
    }
    return null;
  }
  // BUG #1 FIX: Gerçek dolum fiyatını borsadan doğrula (avgPrice=0 iken eski sinyal fiyatına düşme!)
  async function verifyEntryFill(sym, side, openedAt, fallbackPx) {
    try {
      const tr = await call('GET', '/fapi/v1/userTrades', { symbol: sym, startTime: String(Math.floor(openedAt - 2000)), limit: '20' });
      const wantSide = side === 'LONG' ? 'BUY' : 'SELL';
      let qSum = 0, vSum = 0;
      for (const t of Array.isArray(tr) ? tr : []) {
        if (finite(t.time) < openedAt - 2000 || String(t.side).toUpperCase() !== wantSide) continue;
        const q = finite(t.qty) || 0, p = finite(t.price) || 0;
        qSum += q; vSum += q * p;
      }
      if (qSum > 0) return vSum / qSum;
    } catch {}
    return fallbackPx;
  }

  // Giriş yürütmesi: SMART_LIMIT (maker 0.02%, sıfır kayma; 25 sn dolmazsa iptal) veya MARKET (gerçek dolum doğrulamalı)
  async function openLot({ cand, book, goxel = null, micro = null, liq = null, committee = null, jev = null, entryStyle = null, leverageWant = null } = {}) {
    cfg = readConfig(root);
    const mode = modeNow();
    if (!enabledNow(cfg)) return block(mode === 'TEST' ? 'SPARTACUS_TEST_OFF' : 'SPARTACUS_LIVE_OFF', cand?.sym);
    if (!armed()) return block('LIVE_NOT_ARMED', cand?.sym);
    const creds = credentials(); if (!credentialsReady(creds)) return block('BINANCE_CREDENTIALS_REQUIRED', cand?.sym);
    if (!cand || !['LONG', 'SHORT'].includes(cand.side) || !(cand.px > 0) || !(cand.stopPct > 0)) return block('SPARTACUS_INPUT_INVALID', cand?.sym);
    if (lots.size + inflight.size >= cfg.maxPositions) return block('SPARTACUS_MAX_POSITIONS', cand.sym);
    if (inflight.has(cand.sym) || [...lots.values()].some(l => l.sym === cand.sym) || symbolBusy(cand.sym)) return block('SPARTACUS_SYMBOL_BUSY', cand.sym);
    const lastCd = cooldown.get(cand.sym) || 0;
    if (clock() - lastCd < cfg.cooldownMin * 60e3) return block('SPARTACUS_COOLDOWN', cand.sym);

    inflight.add(cand.sym); const t0 = clock();
    try {
      const wantLev = safeLeverage(finite(leverageWant) ?? cfg.leverage, cand.stopPct, cfg.leverage);
      if (!wantLev) return block('SPARTACUS_STOP_LIQ_TOO_CLOSE', cand.sym);
      const f = await symInfo(cand.sym); if (!f || !(f.lotStep > 0 && f.tickSize > 0)) return block('SPARTACUS_SYMBOL_INFO_MISSING', cand.sym);
      const lev = await setLeverageSafe(cand.sym, wantLev); if (!lev) return block('SPARTACUS_LEVERAGE_REJECTED', cand.sym);
      const notional = cfg.marginQuote * lev;
      const liqOk = liquidityCheck({ bid: book?.bid, ask: book?.ask, bq: book?.bq, aq: book?.aq, notional, cfg });
      if (!liqOk.ok) return block(liqOk.reason, cand.sym, liqOk);

      const L = cand.side === 'LONG', refPx = L ? book.ask : book.bid;
      const qty = floorStep(notional / refPx, f.lotStep);
      if (!(qty > 0) || qty < f.minQty || (f.maxQty && qty > f.maxQty) || qty * refPx < f.minNotional) return block('SPARTACUS_QTY_INVALID', cand.sym);
      if (mode === 'TEST') { try { await topUp(cfg.marginQuote); } catch {} }

      const hm = await hedgeMode(), id = 'sp' + crypto.randomBytes(6).toString('hex');
      const useLimit = (entryStyle || cfg.entryMode) === 'SMART_LIMIT';
      let entry = null, fillType = 'MARKET';

      if (useLimit) {
        // R2544.219 FIX: IOC limit at bid/ask never fills; cap slippage at +8 bps across the spread so it fills immediately WITHOUT runaway market slippage!
        const limitPx = tickPx(L ? book.ask * 1.0008 : book.bid * 0.9992, f.tickSize, L ? 'up' : 'down');
        try {
          entry = await call('POST', '/fapi/v1/order', {
            symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? cand.side : 'BOTH',
            type: 'LIMIT', timeInForce: 'IOC', price: String(limitPx), quantity: String(qty),
            newClientOrderId: 'SPL' + id, newOrderRespType: 'RESULT'
          });
          if (finite(entry?.executedQty) > 0) fillType = 'LIMIT';
        } catch {}
      }
      if (!(finite(entry?.executedQty) > 0)) {
        // Akıllı limit dolmadıysa ve piyasa seçildiyse (veya fallback izni varsa)
        if (useLimit && entryStyle !== 'MARKET_NOW') return block('SPARTACUS_LIMIT_UNFILLED', cand.sym);
        try {
          entry = await call('POST', '/fapi/v1/order', {
            symbol: cand.sym, side: L ? 'BUY' : 'SELL', positionSide: hm ? cand.side : 'BOTH',
            type: 'MARKET', quantity: String(qty), newClientOrderId: 'SPM' + id, newOrderRespType: 'RESULT'
          });
          fillType = 'MARKET';
        } catch (e) { lastError = String(e?.message || e).slice(0, 120); return block('SPARTACUS_ENTRY_REJECTED', cand.sym, lastError); }
      }

      const executed = finite(entry?.executedQty);
      if (!(executed > 0)) return block('SPARTACUS_FILL_UNCLEAR', cand.sym);

      // BUG #1 FIX: Gerçek dolum fiyatını borsadan doğrula ve kaymayı (bps) kaydet!
      let ep = finite(entry?.avgPrice) > 0 ? finite(entry.avgPrice) : null;
      if (!(ep > 0)) ep = await verifyEntryFill(cand.sym, cand.side, t0, refPx);
      const slippageBps = r2((L ? (ep - refPx) / refPx : (refPx - ep) / refPx) * 1e4);

      // Stopu GERÇEK dolum fiyatından hesapla ve borsaya koy (stopsuz lot asla yaşamaz)
      const stopPx = tickPx(L ? ep * (1 - cand.stopPct) : ep * (1 + cand.stopPct), f.tickSize, L ? 'down' : 'up');
      const stop = await transport.placeRunnerStop({ symbol: cand.sym, side: cand.side, hedgeMode: hm, quantity: executed, triggerPrice: stopPx, clientAlgoId: 'SPS' + id, credentials: creds });
      const lot = {
        id, sym: cand.sym, side: cand.side, setup: cand.setup, mode, qty: executed, origQty: executed,
        entryPrice: ep, signalPx: refPx, slippageBps, spreadBps: liqOk.spreadBps,
        stopPx, initialStopPx: stopPx, targetPx: tickPx(L ? ep * (1 + cand.targetPct) : ep * (1 - cand.targetPct), f.tickSize, L ? 'up' : 'down'),
        stopAlgoId: stop.ok ? stop.algoId : null, tickSize: f.tickSize, lotStep: f.lotStep, minQty: f.minQty,
        hedge: hm, leverage: lev, marginQuote: cfg.marginQuote, slPct: cand.stopPct, tpPct: cand.targetPct,
        fillType, openedAt: clock(), bestPx: ep, bestPct: 0, worstPct: 0, curPx: ep, curPct: 0,
        stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, lastMoveAt: 0, lastJev: jev ? { action: 'APPROVE', at: clock() } : null,
        goxelAgainst: goxel?.against ?? null, bias: cand.bias, status: 'OPEN'
      };
      if (!stop.ok) {
        lots.set(id, lot);
        const cr = await closeLot(lot, 'STOP_KONAMADI');
        journal('SPARTACUS_STOP_IPTAL', cand.sym, { id, mode, side: cand.side, stop: stop.reason || null, close: cr });
        return { ok: false, reason: 'SPARTACUS_STOP_FAILED', orderPlaced: true };
      }
      lots.set(id, lot); saveOpen();
      telemetry.entriesOpened++; if (fillType === 'LIMIT') telemetry.makerFills++; else telemetry.marketFills++;
      pushDecision({ at: clock(), sym: cand.sym, side: cand.side, setup: cand.setup, action: 'OPEN', fillType, ep, stopPx, leverage: lev, slippageBps });
      journal('SPARTACUS_ACILDI', cand.sym, { id, mode, side: cand.side, setup: cand.setup, fillType, qty: executed, entry: ep, stop: stopPx, leverage: lev, marginQuote: cfg.marginQuote, slippageBps, spreadBps: liqOk.spreadBps, latencyMs: clock() - t0 });
      return { ok: true, id, entryPrice: ep, slippageBps, fillType };
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); return block('SPARTACUS_OPEN_ERROR', cand.sym, lastError); }
    finally { inflight.delete(cand.sym); }
  }

  // Güvenli stop taşıma: ÖNCE yeni stop, onaylanırsa eski stop iptal; asla genişlemez!
  async function moveStop(l, wantPx, phase, reason) {
    if (!l || l.status !== 'OPEN' || !(wantPx > 0)) return { ok: false, reason: 'STOP_MOVE_INVALID' };
    const L = l.side === 'LONG', tick = finite(l.tickSize) || (await symInfo(l.sym))?.tickSize;
    const px = tick > 0 ? tickPx(wantPx, tick, L ? 'down' : 'up') : r4(wantPx);
    if (!(px > 0)) return { ok: false, reason: 'STOP_MOVE_TICK_INVALID' };
    if (L ? px <= l.stopPx : px >= l.stopPx) return { ok: false, reason: 'STOP_NOT_TIGHTER' };
    const refPx = finite(l.curPx) > 0 ? finite(l.curPx) : l.entryPrice;
    if (L ? px >= refPx * (1 - TRAIL.curRoomPct) : px <= refPx * (1 + TRAIL.curRoomPct)) return { ok: false, reason: 'STOP_TOO_CLOSE_TO_PRICE' };
    const creds = credentials(); if (!credentialsReady(creds)) return { ok: false, reason: 'BINANCE_CREDENTIALS_REQUIRED' };
    const nextIdx = (l.stopMoves || 0) + 1, oldAlgo = l.stopAlgoId;
    const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.qty, triggerPrice: px, clientAlgoId: 'SPS' + l.id + 'm' + nextIdx, credentials: creds });
    if (!ns || !ns.ok) { lastError = 'spStopMove: ' + String(ns?.reason || 'FAILED').slice(0, 80); return { ok: false, reason: ns?.reason || 'STOP_MOVE_FAILED' }; }
    if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
    const oldPx = l.stopPx; l.stopPx = px; l.stopAlgoId = ns.algoId; l.stopPhase = phase || l.stopPhase; l.stopMoves = nextIdx; l.lastMoveAt = clock(); telemetry.stopMoves++; saveOpen();
    journal('SPARTACUS_STOP_TASINDI', l.sym, { id: l.id, mode: l.mode, side: l.side, from: oldPx, to: px, phase: l.stopPhase, reason, bestR: r2((l.bestPct || 0) / l.slPct) });
    return { ok: true, stopPx: px, phase: l.stopPhase };
  }

  // Kısmi kâr alma (kalan lot yeni miktarda stopla korunmaya devam eder)
  async function partialTakeProfit(l, reason = 'JEV_PARTIAL') {
    if (!l || l.status !== 'OPEN' || l.partialDone) return { ok: false, reason: 'PARTIAL_NOT_ELIGIBLE' };
    const partQty = floorStep(l.qty * TRAIL.partialFrac, l.lotStep || 0.001);
    const remQty = floorStep(l.qty - (partQty || 0), l.lotStep || 0.001);
    if (!(partQty > 0) || !(remQty > 0) || remQty < (l.minQty || 0)) return { ok: false, reason: 'PARTIAL_QTY_TOO_SMALL' };
    try {
      await call('POST', '/fapi/v1/order', {
        symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH',
        type: 'MARKET', quantity: String(partQty), ...(l.hedge ? {} : { reduceOnly: 'true' }),
        newClientOrderId: 'SPP' + l.id, newOrderRespType: 'RESULT'
      });
    } catch (e) { return { ok: false, reason: String(e?.message || e).slice(0, 100) }; }
    l.qty = remQty; l.partialDone = true; telemetry.partialTps++;
    // Kalan miktar için başa baş stop güncelle
    const L = l.side === 'LONG', bePx = L ? l.entryPrice * (1 + TRAIL.beFeeBuf) : l.entryPrice * (1 - TRAIL.beFeeBuf);
    await moveStop(l, bePx, 'BASABAS', reason).catch(() => null);
    saveOpen();
    journal('SPARTACUS_KISMI_KAR', l.sym, { id: l.id, mode: l.mode, side: l.side, closedQty: partQty, remQty, reason });
    return { ok: true, closedQty: partQty, remQty };
  }

  async function closeLot(l, why) {
    if (!l || l.status !== 'OPEN') return { ok: false, reason: 'SPARTACUS_ALREADY_CLOSING' };
    l.status = 'CLOSING'; l.lastTry = clock();
    let gone = false, err = null;
    try {
      await call('POST', '/fapi/v1/order', {
        symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH',
        type: 'MARKET', quantity: String(l.qty), ...(l.hedge ? {} : { reduceOnly: 'true' }),
        newClientOrderId: 'SPX' + l.id, newOrderRespType: 'RESULT'
      });
    } catch (e) { const code = Number(e?.body?.code ?? e?.code); if (code === -2022) gone = true; else err = String(e?.message || e).slice(0, 120); }
    if (err) { l.status = 'OPEN'; l.closeError = err; lastError = err; saveOpen(); return { ok: false, reason: err }; }
    return finalize(l, gone ? 'BORSA' : why);
  }

  async function finalize(l, why) {
    let gross = 0, fee = 0, exitQty = 0, exitVal = 0;
    try {
      const tr = await call('GET', '/fapi/v1/userTrades', { symbol: l.sym, startTime: String(Math.floor(l.openedAt - 2000)), limit: '100' });
      const exitSide = l.side === 'LONG' ? 'SELL' : 'BUY';
      for (const t of Array.isArray(tr) ? tr : []) {
        if (finite(t.time) < l.openedAt - 2000) continue;
        gross += finite(t.realizedPnl) || 0; fee += finite(t.commission) || 0;
        if (String(t.side).toUpperCase() === exitSide) { exitQty += finite(t.qty) || 0; exitVal += (finite(t.qty) || 0) * (finite(t.price) || 0); }
      }
    } catch (e) { lastError = 'spUserTrades: ' + String(e?.message || e).slice(0, 80); }
    const exit = exitQty > 0 ? exitVal / exitQty : null, L = l.side === 'LONG';
    if (why === 'BORSA' && exit) {
      if ((l.stopMoves || 0) > 0 && (l.stopPhase === 'BASABAS' || l.stopPhase === 'IZ_SUREN') && (L ? exit >= l.entryPrice * 0.999 : exit <= l.entryPrice * 1.001)) why = 'KAR_STOPU';
      else why = 'STOP';
    }
    if (l.stopAlgoId !== null && l.stopAlgoId !== undefined) await transport.cancelAlgoOrder({ algoId: l.stopAlgoId, credentials: credentials() }).catch(() => null);
    const net = gross - fee, riskUsd = (l.marginQuote * l.leverage) * (l.slPct || 0.01);
    const rMult = riskUsd > 0 ? r4(net / riskUsd) : null;
    const now = clock();
    const rec = {
      id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, fillType: l.fillType,
      entryAt: new Date(l.openedAt).toISOString(), exitAt: new Date(now).toISOString(),
      sec: Math.round((now - l.openedAt) / 100) / 10, entry: l.entryPrice, exit: r4(exit),
      qty: l.origQty || l.qty, leverage: l.leverage, marginQuote: l.marginQuote, slPct: l.slPct,
      slippageBps: l.slippageBps, spreadBps: l.spreadBps, goxelAgainst: l.goxelAgainst,
      mfeR: r2((l.bestPct || 0) / (l.slPct || 0.01)), maeR: r2((l.worstPct || 0) / (l.slPct || 0.01)),
      why, grossUsd: r4(gross), feeUsd: r4(fee), netUsd: r4(net), rMultiple: rMult
    };
    lots.delete(l.id); cooldown.set(l.sym, now); saveOpen();
    if (dir) try { fs.appendFileSync(path.join(dir, 'spartacus-' + new Date(now).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify(rec) + '\n'); } catch {}
    const lesson = brain.record(rec);
    journal('SPARTACUS_KAPANDI', l.sym, { ...rec, autopsyTr: lesson?.autopsyTr || null });
    try { recordLearning('SPARTACUS_LESSON', l.sym, { ...rec, setup: 'SPARTACUS_' + l.setup, outcomePct: exit && l.entryPrice ? ((L ? exit - l.entryPrice : l.entryPrice - exit) / l.entryPrice) * 100 : null, authority: 'SPARTACUS_BRAIN' }); } catch {}
    return { ok: true, ...rec, autopsyTr: lesson?.autopsyTr || null };
  }

  function onPrice(sym, bid, ask, now = clock()) {
    const s = String(sym || '').toUpperCase();
    for (const l of lots.values()) {
      if (l.status !== 'OPEN' || l.sym !== s) continue;
      const L = l.side === 'LONG', px = L ? finite(bid) : finite(ask); if (!(px > 0) || !(l.entryPrice > 0)) continue;
      const pct = L ? (px - l.entryPrice) / l.entryPrice : (l.entryPrice - px) / l.entryPrice;
      l.curPx = px; l.curPct = pct; l.priceAt = now;
      if (pct > (l.bestPct || 0)) { l.bestPct = pct; l.bestPx = px; }
      if (pct < (l.worstPct || 0)) { l.worstPct = pct; }
    }
  }
  function desiredTrail(l) {
    if (!l || !(l.slPct > 0) || !(l.entryPrice > 0)) return null;
    const bestR = (l.bestPct || 0) / l.slPct;
    let lvlPct = null, phase = null;
    if (bestR >= TRAIL.trailStartR) {
      const gap = bestR >= TRAIL.tightAtR ? TRAIL.tightGapR : TRAIL.trailGapR;
      lvlPct = Math.max(TRAIL.beFeeBuf, (l.bestPct || 0) - gap * l.slPct); phase = 'IZ_SUREN';
    } else if (bestR >= TRAIL.beAtR) {
      lvlPct = TRAIL.beFeeBuf; phase = 'BASABAS';
    }
    if (lvlPct === null) return null;
    const L = l.side === 'LONG', curStopPct = L ? (l.stopPx - l.entryPrice) / l.entryPrice : (l.entryPrice - l.stopPx) / l.entryPrice;
    const step = lvlPct - curStopPct;
    if (step <= 1e-9 || (phase === l.stopPhase && step < TRAIL.minStepR * l.slPct)) return null;
    return { wantPx: L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct), phase };
  }

  async function applyJevManage(id, action, { now = clock(), reason = null } = {}) {
    const l = lots.get(id); if (!l || l.status !== 'OPEN') return { ok: false, reason: 'LOT_NOT_OPEN' };
    const act = String(action || '').toUpperCase();
    if (!['HOLD', 'TIGHTEN', 'PARTIAL_TP', 'EXIT_NOW'].includes(act)) return { ok: false, reason: 'JEV_ACTION_INVALID' };
    l.lastJev = { action: act, at: now, reason: reason || null }; saveOpen();
    if (act === 'EXIT_NOW') return closeLot(l, 'JEV_CIK');
    if (act === 'PARTIAL_TP') return partialTakeProfit(l, 'JEV_PARTIAL');
    if (act === 'TIGHTEN') {
      const L = l.side === 'LONG', curPct = l.curPct || 0, gap = TRAIL.jevTightGapR * l.slPct;
      const lvlPct = curPct > TRAIL.beFeeBuf ? Math.max(TRAIL.beFeeBuf, curPct - gap) : (curPct - gap);
      return moveStop(l, L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct), lvlPct >= TRAIL.beFeeBuf ? 'IZ_SUREN' : 'JEV_SIKI', 'JEV_TIGHTEN');
    }
    return { ok: true, action: 'HOLD' };
  }

  async function manageTick() {
    if (managing || !lots.size) return; managing = true;
    try {
      const now = clock();
      for (const l of [...lots.values()]) {
        if (l.status !== 'OPEN') continue;
        if (typeof fetchBook === 'function') { try { const b = await fetchBook(l.sym); if (b && b.bid > 0 && b.ask > 0) onPrice(l.sym, b.bid, b.ask, now); } catch {} }
        if (now - (l.lastMoveAt || 0) >= TRAIL.moveCoolMs) { const d = desiredTrail(l); if (d) await moveStop(l, d.wantPx, d.phase, 'KAR_TAKIP'); }
      }
      if (lots.size && transport && now - lastPosCheck >= 3000) {
        lastPosCheck = now;
        try {
          const rows = await call('GET', '/fapi/v3/positionRisk', {});
          if (Array.isArray(rows)) for (const l of [...lots.values()]) {
            if (l.status !== 'OPEN' || clock() - l.openedAt < 3000) continue;
            const amt = rows.filter(r => r.symbol === l.sym && (!l.hedge || r.positionSide === l.side)).reduce((a, r) => a + (finite(r.positionAmt) || 0), 0);
            if (!(l.side === 'LONG' ? amt > 0 : amt < 0)) { l.status = 'CLOSING'; await finalize(l, 'BORSA'); }
          }
        } catch (e) { lastError = 'spPosRisk: ' + String(e?.message || e).slice(0, 80); }
      }
      // JEV açık pozisyon yönetimi (60 sn'de bir; bekleme kapısı yok)
      cfg = readConfig(root);
      if (cfg.jevEnabled && typeof jevManage === 'function' && lots.size) {
        const due = [...lots.values()].filter(l => l.status === 'OPEN' && now - (l.lastJev?.at || 0) >= 55e3);
        if (due.length) {
          const openList = due.map(l => ({
            id: l.id, sym: l.sym, side: l.side, setup: l.setup, ageSec: Math.round((now - l.openedAt) / 1000),
            entry: l.entryPrice, curPx: l.curPx, stopPx: l.stopPx, stopPhase: l.stopPhase, partialDone: l.partialDone,
            pnlPct: r2((l.curPct || 0) * 100), pnlR: r2((l.curPct || 0) / l.slPct), mfeR: r2((l.bestPct || 0) / l.slPct),
            slippageBps: l.slippageBps
          }));
          telemetry.jevCalls++;
          try {
            const res = await jevManage({ openPositions: openList, brain: brain.digest().total });
            if (res && res.ok) {
              telemetry.jevOk++;
              for (const act of res.posActions || []) await applyJevManage(act.id, act.action, { now: clock() });
            }
          } catch {}
        }
      }
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); }
    finally { managing = false; }
  }

  // Ana Tarama Çarkı: Evren -> Likidite -> 9TF SMC/Fibo/Grafik -> Mikroyapı/Likidasyon/Goxel -> Kurul -> GitHub Bilgi + Beyin -> JEV -> Yürütücü
  async function scanTick() {
    cfg = readConfig(root);
    if (!cfg.enabled || scanning) return { ok: true, skipped: true };
    if (typeof fetchUniverse !== 'function' || typeof fetchFrames !== 'function') return { ok: true, skipped: true, reason: 'NO_FEED' };
    scanning = true; telemetry.scans++; telemetry.lastScanAt = clock();
    try {
      knowledge = loadCleanKnowledge(dataDir);
      const uni = await fetchUniverse(cfg);
      const list = (Array.isArray(uni) ? uni : []).slice(0, 12);
      telemetry.lastUniverseCount = list.length;
      if (!list.length) return { ok: true, scanned: 0 };
      const uniRows = list.map((it, idx) => ({
        sym: String(it?.symbol || it || '').toUpperCase(),
        tier: it?.tier || (idx < 6 ? 'TOP6' : 'ADAY'),
        rank: finite(it?.rank) ?? (idx + 1),
        chg24: finite(it?.priceChangePercent) !== null ? r2(Number(it.priceChangePercent)) : null,
        volM: finite(it?.quoteVolume) !== null ? r2(Number(it.quoteVolume) / 1e6) : null,
        velocity: finite(it?.velocity),
        approach: it?.approach || null,
        spreadBps: null, setup: null, side: null, formations: 0
      }));
      lastUniverse = uniRows;
      // R2544.220: tüm aday evreni WebSocket emir defteri / aggTrade / forceOrder akışına önceden abone et
      if (typeof warmSymbol === 'function') {
        for (const u of uniRows) if (/^[A-Z0-9]{1,28}USDT$/.test(u.sym)) { try { warmSymbol(u.sym); } catch {} }
      }

      for (let idx = 0; idx < list.length; idx++) {
        const item = list[idx], uRow = uniRows[idx];
        const sym = uRow.sym;
        if (!/^[A-Z0-9]{1,28}USDT$/.test(sym)) continue;
        if (lots.size + inflight.size >= cfg.maxPositions) break;
        if (hasOpen(sym) || symbolBusy(sym) || (clock() - (cooldown.get(sym) || 0) < cfg.cooldownMin * 60e3)) continue;

        const book = typeof fetchBook === 'function' ? await fetchBook(sym).catch(() => null) : null;
        if (book) {
          const lc = liquidityCheck({ bid: book.bid, ask: book.ask, bq: book.bq, aq: book.aq, quoteVolume: finite(item?.quoteVolume), notional: cfg.marginQuote * cfg.leverage, cfg });
          uRow.spreadBps = lc.spreadBps;
          if (!lc.ok) { block(lc.reason, sym, lc); continue; }
        }
        const frames = await fetchFrames(sym).catch(() => null);
        const ev = evaluateCandidate({ sym, frames, ticker: item, cfg });
        if (ev?.humanChart) {
          uRow.formations = (ev.humanChart.formations || []).length;
          if (!lastChart || ev.ok || idx === 0) lastChart = { sym, at: clock(), tier: uRow.tier, rank: uRow.rank, humanChart: ev.humanChart };
        }
        if (!ev.ok) continue;
        telemetry.setupsFound++;
        const cand = ev.best;
        uRow.setup = cand.setup; uRow.side = cand.side;
        lastChart = { sym, at: clock(), tier: uRow.tier, rank: uRow.rank, side: cand.side, setup: cand.setup, humanChart: cand.humanChart };

        // Çark 3: Goxel 9-ekran + Mikroyapı + Likidasyon kalkanı
        let gx = null;
        if (typeof goxelCheck === 'function') {
          try { const g = await goxelCheck(sym); telemetry.goxelChecks++; gx = cand.side === 'LONG' ? g?.L : g?.S; } catch {}
        }
        if (gx && gx.checked === true && ((gx.against ?? 0) >= 3 || (gx.ok === false && (gx.big ?? 0) >= 1))) {
          block('SPARTACUS_GOXEL_OPPOSED', sym, { side: cand.side, against: gx.against, big: gx.big }); continue;
        }
        const micro = typeof microstructureOf === 'function' ? await Promise.resolve(microstructureOf(sym, cand.side)).catch(() => null) : null;
        if (String(micro?.state || '').toUpperCase() === 'TRAP_RISK_HIGH') {
          block('SPARTACUS_MICRO_TRAP', sym, { side: cand.side, state: micro.state, why: micro.trapReason || null }); continue;
        }
        const liq = typeof liquidationsOf === 'function' ? await Promise.resolve(liquidationsOf(sym, cand.px)).catch(() => null) : null;
        const deriv = typeof derivativesOf === 'function' ? await Promise.resolve(derivativesOf(sym)).catch(() => null) : null;
        lastChart = { sym, at: clock(), tier: uRow.tier, rank: uRow.rank, side: cand.side, setup: cand.setup, humanChart: cand.humanChart, derivatives: deriv, micro, liq };

        // Çark 5: Ücretsiz kurul oyu — tüm sağlıklı & tutarlı modeller masada!
        let comm = null;
        if (cfg.committeeEnabled && typeof committeeVote === 'function') {
          try {
            telemetry.committeeCalls++;
            comm = await committeeVote({ sym, cand, gx, micro, liq, derivatives: deriv });
            if (comm) lastCommittee = { at: clock(), sym, side: cand.side, setup: cand.setup, ...comm };
          } catch {}
        }

        // Çark 7: JEV Ana Beyin Son Kararı (sabit kural 4: JEV "girme" derse ASLA açılmaz!)
        let jev = null, entryStyle = cfg.entryMode, levWant = cfg.leverage;
        if (cfg.jevEnabled && typeof jevEntry === 'function') {
          telemetry.jevCalls++;
          const brainCtx = brain.jevContext(sym, cand.side, cand.setup);
          const kbSlice = knowledge.entries.slice(0, 6);
          try {
            jev = await jevEntry({ sym, candidate: cand, book, goxel: gx, microstructure: micro, liquidations: liq, derivatives: deriv, committee: comm, brain: brainCtx, knowledge: kbSlice, userSettings: { marginQuote: cfg.marginQuote, leverage: cfg.leverage, entryMode: cfg.entryMode } });
          } catch (e) { jev = { ok: false, reason: String(e?.message || e).slice(0, 100) }; }
          if (jev && jev.ok) {
            telemetry.jevOk++;
            lastJevVerdict = { at: clock(), sym, side: cand.side, setup: cand.setup, decision: jev.decision, entryStyle: jev.entryStyle, reason: jev.reason || null };
            if (jev.decision === 'REJECT') {
              telemetry.jevRejects++;
              block('SPARTACUS_JEV_REJECTED', sym, { side: cand.side, setup: cand.setup, why: jev.reason || null });
              continue;
            }
            if (jev.entryStyle === 'MARKET_NOW' || jev.entryStyle === 'SMART_LIMIT') entryStyle = jev.entryStyle;
            if (finite(jev.leverage) >= 1 && finite(jev.leverage) <= cfg.leverage) levWant = finite(jev.leverage);
          } else {
            // R2544.218 Fail-Closed: JEV cevap veremezse (kredi/ağ) kör açılmaz; yalnız Kurul APPROVE çoğunluğu (en az 2 oy) varsa geçer.
            lastJevVerdict = { at: clock(), sym, side: cand.side, setup: cand.setup, decision: 'UNAVAILABLE', reason: jev?.reason || 'NO_RESPONSE' };
            const commOk = cfg.committeeEnabled && comm && comm.majority === 'APPROVE' && (comm.approve || 0) >= 2;
            if (!commOk) {
              block('SPARTACUS_JEV_UNAVAILABLE_NO_COMMITTEE_APPROVAL', sym, { side: cand.side, setup: cand.setup, jevErr: jev?.reason || 'NO_RESPONSE', comm: comm || null });
              continue;
            }
            pushDecision({ at: clock(), sym, side: cand.side, setup: cand.setup, action: 'COMMITTEE_FAILOVER_APPROVE', score: cand.score, reason: 'JEV cevapsız • Kurul çoğunluğu onayladı (' + comm.approve + '/' + comm.voters + ')' });
          }
        }

        // Giriş yürütmesi (TEST = CANLI; anahtar kapalıysa yalnız karar kaydedilir, emir gitmez)
        if (!enabledNow(cfg) || !armed()) {
          pushDecision({ at: clock(), sym, side: cand.side, setup: cand.setup, action: 'SHADOW_SIGNAL', score: cand.score, jev: jev?.decision || 'NO_JEV', reason: !enabledNow(cfg) ? 'ANAHTAR_KAPALI' : 'IZIN_YOK' });
          continue;
        }
        const bNow = book || { bid: cand.px, ask: cand.px };
        await openLot({ cand, book: bNow, goxel: gx, micro, liq, committee: comm, jev, entryStyle, leverageWant: levWant });
      }
      return { ok: true, scanned: list.length };
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); return { ok: false, error: lastError }; }
    finally { scanning = false; }
  }

  function hasOpen(sym) { const s = String(sym || '').toUpperCase(); return inflight.has(s) || [...lots.values()].some(l => l.sym === s); }
  function start() {
    if (!autoTimers || timers.length) return;
    timers = [
      setInterval(() => { manageTick().catch(() => {}); }, Math.max(5000, cfg.manageEverySec * 1000)),
      setInterval(() => { scanTick().catch(() => {}); }, Math.max(15000, cfg.scanEverySec * 1000))
    ];
    for (const t of timers) t.unref?.();
    setTimeout(() => { scanTick().catch(() => {}); }, 8000).unref?.();
  }
  function stop() { for (const t of timers) clearInterval(t); timers = []; }

  function status() {
    cfg = readConfig(root);
    const now = clock(), mode = modeNow();
    let hesap = null; try { hesap = balance(); } catch {}
    const testDig = brain.digest('TEST'), liveDig = brain.digest('LIVE'), allDig = brain.digest();
    let commTable = null; try { commTable = typeof committeeStatus === 'function' ? committeeStatus() : null; } catch {}
    let jevSt = null; try { jevSt = typeof jevStatus === 'function' ? jevStatus() : null; } catch {}
    const top6Cnt = lastUniverse.filter(x => x.tier === 'TOP6').length;
    const adayCnt = lastUniverse.filter(x => x.tier === 'ADAY').length;
    const healthyModels = commTable?.healthy ?? 0;
    const totalModels = commTable?.total ?? 0;
    const gears = [
      { id: 'EVREN', ad: 'Top 6 + Aday Avı & Likidite', ok: telemetry.scans > 0 || cfg.enabled, ozet: `Top 6 (${top6Cnt}) + Aday (${adayCnt}) • tarama ${telemetry.scans} • spread ≤ ${cfg.maxSpreadBps} bps • hacim ≥ ${Math.round(cfg.minQuoteVolume / 1e6)}M $` },
      { id: 'SMC', ad: 'İnsan Gözü Grafik • OB • FVG • Fibo • Trend', ok: true, ozet: `LONG ${cfg.longEnabled ? 'AÇIK' : 'KAPALI'} • SHORT ${cfg.shortEnabled ? 'AÇIK' : 'KAPALI'} • kurulum ${telemetry.setupsFound} • min ${cfg.minRR}R` },
      { id: 'MIKRO', ad: 'Goxel 9-Ekran • Mikroyapı • Tasfiye', ok: true, ozet: `Goxel ${telemetry.goxelChecks} okuma • tuzak/karşı engel ${(telemetry.blocked.SPARTACUS_GOXEL_OPPOSED || 0) + (telemetry.blocked.SPARTACUS_MICRO_TRAP || 0)}` },
      { id: 'KURUL', ad: 'Ücretsiz Model Masası', ok: cfg.committeeEnabled && (healthyModels > 0 || totalModels === 0), ozet: cfg.committeeEnabled ? `masada ${healthyModels}/${totalModels} sağlıklı model • oy turu ${telemetry.committeeCalls}` : 'kapalı' },
      { id: 'GITHUB', ad: 'GitHub Bilgi Süzgeci', ok: knowledge.usable > 0, ozet: `${knowledge.usable} aktif kural (${knowledge.filteredStubs} boş kırıntı elendi)` },
      { id: 'JEV', ad: 'JEV Komutanı (Son Karar)', ok: cfg.jevEnabled && (jevSt?.ok !== false) && (telemetry.jevCalls === 0 || telemetry.jevOk > 0), ozet: cfg.jevEnabled ? `çağrı ${telemetry.jevCalls} • cevap ${telemetry.jevOk} • ret ${telemetry.jevRejects}` : 'kapalı' },
      { id: 'KAR', ad: 'Kâr Takibi & Gerçek Dolum', ok: true, ozet: `${cfg.entryMode === 'SMART_LIMIT' ? 'Akıllı Limit (maker)' : 'Piyasa'} • stop taşıma ${telemetry.stopMoves} • kısmi kâr ${telemetry.partialTps}` },
      { id: 'BEYIN', ad: 'Kalıcı Otopsi Beyni', ok: true, ozet: `${allDig.total.n} Spartacus dersi • geçmiş arşiv ${allDig.legacy.top3 + allDig.legacy.zirve5 + allDig.legacy.anlik} ders` }
    ];
    const jevQuote = !cfg.jevEnabled ? 'JEV komuta yetkisi kapalı — yalnız deterministik kurallar devrede.'
      : lots.size > 0 ? `Savaş alanında ${lots.size} açık pozisyon var — her 60 sn izliyorum, kârı koruyorum, bozulanı keserim.`
      : lastJevVerdict?.decision === 'APPROVE' ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} ONAYLANDI (${lastJevVerdict.entryStyle}).`
      : lastJevVerdict?.decision === 'REJECT' ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} REDDEDİLDİ — sermayeyi korudum.`
      : lastJevVerdict?.decision === 'UNAVAILABLE' ? `JEV bağlantısı kesintide (${lastJevVerdict.reason}) — Kurul çoğunluğu olmadan emir yasak.`
      : (enabledNow(cfg) && armed()) ? `Top 6 + Top 1-2-3 adayları taranıyor — OB, FVG, Fibo ve formasyon teyidi olmadan tek kuruş riske atmam.`
      : `Komuta hazır bekliyor — yetki verildiğinde Top 6 + Aday avı başlar.`;
    const agents = [
      { id: 'TARAYICI', rol: 'Top 6 + Aday Keşif Ajanı', durum: scanning ? 'TARIYOR' : (cfg.enabled ? 'AKTIF' : 'KAPALI'), not: `${top6Cnt} Top-6 + ${adayCnt} yükselen aday • ${telemetry.scans} tur` },
      { id: 'GRAFIK', rol: 'İnsan Gözü Grafik Okuyucu', durum: lastChart ? 'AKTIF' : 'HAZIR', not: lastChart ? `${lastChart.sym}: ${(lastChart.humanChart?.formations || []).length} formasyon • ${(lastChart.humanChart?.orderBlocks || []).length} OB • ${(lastChart.humanChart?.fvg || []).length} FVG • ${(lastChart.humanChart?.trendLines || []).length} trend` : 'ilk tarama bekleniyor' },
      { id: 'GOXEL', rol: 'Goxel 9-Ekran Gözcüsü', durum: 'AKTIF', not: `${telemetry.goxelChecks} okuma • ${telemetry.blocked.SPARTACUS_GOXEL_OPPOSED || 0} karşı giriş engellendi` },
      { id: 'MIKRO', rol: 'Mikroyapı & Tasfiye Bekçisi', durum: 'AKTIF', not: `${telemetry.blocked.SPARTACUS_MICRO_TRAP || 0} tuzak engellendi` },
      { id: 'KURUL', rol: 'Ücretsiz Model Masası', durum: cfg.committeeEnabled ? (healthyModels > 0 ? 'AKTIF' : 'UYARI') : 'KAPALI', not: `${healthyModels}/${totalModels} sağlıklı & tutarlı model masada` },
      { id: 'GITHUB', rol: 'GitHub Strateji Arşivcisi', durum: knowledge.usable > 0 ? 'AKTIF' : 'UYARI', not: `${knowledge.usable} doğrulanmış kural aktif` },
      { id: 'JEV', rol: 'JEV — SPARTACUS Komutanı', durum: cfg.jevEnabled ? (jevSt?.budgetBlocked ? 'BUTCE' : jevSt?.configured === false ? 'ANAHTAR_YOK' : 'AKTIF') : 'KAPALI', not: jevSt?.remainingUsd != null ? `kalan bütçe ${Number(jevSt.remainingUsd).toFixed(3)} $ • ${telemetry.jevOk}/${telemetry.jevCalls} karar` : `${telemetry.jevOk}/${telemetry.jevCalls} karar` },
      { id: 'YURUTUCU', rol: 'Akıllı Emir & Kâr Takip Ajanı', durum: lots.size > 0 ? 'POZ_YONETIYOR' : (enabledNow(cfg) && armed() ? 'HAZIR' : 'BEKLEMEDE'), not: `açık ${lots.size}/${cfg.maxPositions} • ${cfg.marginQuote} $ × ${cfg.leverage}x • ${cfg.entryMode}` },
      { id: 'BEYIN', rol: 'Birleşik Otopsi & Öğrenme Beyni', durum: 'AKTIF', not: `${allDig.total.n} Spartacus otopsisi • ${allDig.legacy.top3 + allDig.legacy.zirve5 + allDig.legacy.anlik} arşiv dersi` }
    ];
    return {
      ok: true, version: SPARTACUS_VERSION, mode, armed: armed() === true,
      activeNow: enabledNow(cfg) && armed() === true, config: cfg, hesap,
      gears, agents,
      universe: lastUniverse,
      lastChart,
      committeeTable: { ...(commTable || { healthy: 0, total: 0, models: [] }), lastVote: lastCommittee },
      jevLive: { ...(jevSt || {}), quote: jevQuote, lastVerdict: lastJevVerdict, calls: telemetry.jevCalls, okCalls: telemetry.jevOk, rejects: telemetry.jevRejects },
      knowledge: { total: knowledge.total, usable: knowledge.usable, filteredStubs: knowledge.filteredStubs },
      telemetry: { ...telemetry, minutes: r2((now - telemetry.startedAt) / 60000) },
      open: [...lots.values()].map(l => ({
        id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, fillType: l.fillType,
        entry: l.entryPrice, curPx: l.curPx, stop: l.stopPx, target: l.targetPx, qty: l.qty, leverage: l.leverage, marginQuote: l.marginQuote,
        sec: Math.round((now - l.openedAt) / 100) / 10, pnlPct: r2((l.curPct || 0) * 100),
        pnlR: r2((l.curPct || 0) / (l.slPct || 0.01)), mfeR: r2((l.bestPct || 0) / (l.slPct || 0.01)),
        slippageBps: l.slippageBps, stopPhase: l.stopPhase, stopMoves: l.stopMoves, partialDone: l.partialDone,
        lastJev: l.lastJev, stopOnExchange: l.stopAlgoId !== null
      })),
      stats: { TEST: testDig.total, LIVE: liveDig.total, ALL: allDig.total },
      legacy: allDig.legacy,
      bySide: allDig.bySide, bySetup: allDig.bySetup, byExit: allDig.byExit,
      recentAutopsies: allDig.recentAutopsies, recentDecisions: recentDecisions.slice(-15).reverse(),
      lastError
    };
  }

  return {
    start, stop, status, scanTick, manageTick, openLot, closeLot, onPrice, applyJevManage, hasOpen,
    readConfig: () => readConfig(root), setConfig: patch => { cfg = writeConfig(root, patch); return cfg; },
    _test: { lots, brain, desiredTrail, moveStop, partialTakeProfit, finalize, telemetry, loadCleanKnowledge: () => loadCleanKnowledge(dataDir) }
  };
}

module.exports = {
  createSpartacus, createSpartacusBrain, evaluateCandidate, extractHumanChart, liquidityCheck, loadCleanKnowledge,
  readConfig, writeConfig, normalizeConfig, DEFAULT_CFG, TRAIL, SETUP_TYPES, SPARTACUS_VERSION
};
